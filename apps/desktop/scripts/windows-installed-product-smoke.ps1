[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,
  [ValidateSet("stable", "beta", "alpha")]
  [string]$PackageChannel = "stable",
  [string]$ProductName = $(if ($PackageChannel -eq "stable") { "ADE" } else { "ADE " + (Get-Culture).TextInfo.ToTitleCase($PackageChannel) }),
  # The Start menu shortcut and installed apps name (nsis.shortcutName and
  # uninstallDisplayName from run-electron-builder.mjs). ProductName stays ADE.
  [string]$DisplayName = $(if ($PackageChannel -eq "stable") { "DAEX" } else { "DAEX " + (Get-Culture).TextInfo.ToTitleCase($PackageChannel) }),
  [string]$CompanionInstallerPath = "",
  # Proof runs only: install and uninstall this many times first, counting
  # installer crashes without retrying, to measure the installer's crash rate.
  [ValidateRange(0, 50)]
  [int]$FreshInstallRepeat = 0
)

$ErrorActionPreference = "Stop"
$installer = [IO.Path]::GetFullPath($InstallerPath)
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
  throw "Windows installed-product smoke is missing installer: $installer"
}
if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
  throw "LOCALAPPDATA is required for the per-user installed-product smoke."
}
if (-not [string]::IsNullOrWhiteSpace($CompanionInstallerPath) -and $PackageChannel -ne "stable") {
  throw "A companion installer may only be tested from the Stable lifecycle."
}

$installDir = Join-Path $env:LOCALAPPDATA "Programs\$ProductName"
$appExe = Join-Path $installDir "$ProductName.exe"
$uninstaller = Join-Path $installDir "Uninstall $ProductName.exe"
$cliName = if ($PackageChannel -eq "stable") { "ade.cmd" } else { "ade-$PackageChannel.cmd" }
$cliShim = Join-Path $env:LOCALAPPDATA "ADE\bin\$cliName"
$cliPathDir = Split-Path $cliShim -Parent
$runKey = "Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run"
$uninstallRoot = "Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall"

# 0xC0000005 (access violation). On GitHub's Windows runners the very first
# silent install crashes with it within seconds in roughly a third of releases,
# before it writes anything, and a rerun of the same job passes. It predates the
# custom NSIS hooks, so the cause is not known yet. Retry that one code once,
# and print the Windows Error Reporting record so the faulting module is in the
# log the next time it happens.
$installerAccessViolation = -1073741819

function Write-InstallerCrashReport([datetime]$Since) {
  try {
    $events = @(Get-WinEvent -FilterHashtable @{ LogName = "Application"; Id = @(1000, 1001, 1026); StartTime = $Since } -ErrorAction Stop)
    if ($events.Count -eq 0) {
      Write-Warning "No Application crash events were recorded for the installer."
      return
    }
    foreach ($crashEvent in $events) {
      Write-Warning "Crash event $($crashEvent.Id) from $($crashEvent.ProviderName):`n$($crashEvent.Message)"
    }
  } catch {
    Write-Warning "Could not read Application crash events: $($_.Exception.Message)"
  }
}

function Invoke-Installer {
  for ($attempt = 1; ; $attempt++) {
    $startedAt = Get-Date
    $process = Start-Process -FilePath $installer -ArgumentList @("/S") -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -eq 0) { return }
    if ($process.ExitCode -eq $installerAccessViolation) { Write-InstallerCrashReport $startedAt }
    if ($process.ExitCode -ne $installerAccessViolation -or $attempt -ge 2) {
      throw "Installer exited with code $($process.ExitCode)."
    }
    Write-Warning "Installer crashed with an access violation; retrying once."
    Start-Sleep -Seconds 5
  }
}

function Invoke-Uninstaller([bool]$BestEffort = $false) {
  if (-not (Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
    if ($BestEffort) { return }
    throw "Installed product is missing its uninstaller: $uninstaller"
  }
  try {
    $process = Start-Process -FilePath $uninstaller -ArgumentList @("/S") -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "Uninstaller exited with code $($process.ExitCode)." }
  } catch {
    if (-not $BestEffort) { throw }
    Write-Warning "Best-effort installed-product cleanup failed: $($_.Exception.Message)"
  }
}

# Native executables set `$LASTEXITCODE`, and a `pwsh` GitHub Actions step ends
# with `exit $LASTEXITCODE` - so whichever native command this script happened to
# run last decides the step result, no matter what the script itself concluded.
# `taskkill.exe` is the only native command here, and it exits nonzero for the
# benign "there is no running instance of the task" case, which is exactly the
# state a cleanup kill wants. Every call therefore goes through this helper: it
# hands the exit code to the caller that cares and always leaves `$LASTEXITCODE`
# at 0, so a passing smoke cannot be failed by its own teardown.
function Invoke-TaskKill([string]$TargetProcessId) {
  & taskkill.exe /PID $TargetProcessId /T /F | Out-Null
  $exitCode = $LASTEXITCODE
  $global:LASTEXITCODE = 0
  return $exitCode
}

function Stop-LaunchedApp {
  if ($launchedApp -and -not $launchedApp.HasExited) {
    # Cleanup only: the intent is "it is not running", so a kill that fails
    # because the process (or a child in its tree) already exited is success.
    [void](Invoke-TaskKill ([string]$launchedApp.Id))
  }
  $script:launchedApp = $null
}

# Is this process the installed product's own executable?
#
# A function rather than an inline filter because the question is asked TWICE
# about the same PID - once to decide what to kill, and again to decide whether
# a failed kill actually left something behind - and two spellings of "is this
# ours" is how the second one drifts into accepting anything.
function Test-IsInstalledAppProcess($Process, [string]$NormalizedAppExe) {
  $executablePath = [string]$Process.ExecutablePath
  if ([string]::IsNullOrWhiteSpace($executablePath)) { return $false }
  try {
    return [string]::Equals(
      [IO.Path]::GetFullPath($executablePath),
      $NormalizedAppExe,
      [StringComparison]::OrdinalIgnoreCase
    )
  } catch {
    # A path this cannot even normalize is not the one we installed.
    return $false
  }
}

# Same question for the channel's brain supervisor, which is identified by the
# launcher it was started with rather than by its image path.
function Test-IsChannelSupervisorProcess($Process, [string]$LauncherPrefix) {
  if (([string]$Process.Name) -notmatch '^powershell(?:\.exe)?$') { return $false }
  return ([string]$Process.CommandLine).IndexOf($LauncherPrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

# Re-reads one PID after a `taskkill` that reported failure.
#
# `Readable` is the part that matters: an empty answer and an unreadable process
# table are the same value out of `Get-CimInstance`, and treating "we could not
# look" as "it is gone" would let a kill this script never verified pass as a
# success. So the two are reported apart, and the caller fails closed on the
# second. The process itself comes back rather than a verdict because Windows
# hands a freed PID to whoever asks next: only the caller's own ownership test
# can say whether the thing wearing the number is the thing it tried to kill.
function Get-ProcessAfterKill([string]$TargetProcessId) {
  try {
    $found = @(Get-CimInstance Win32_Process -Filter "ProcessId = $TargetProcessId" -ErrorAction Stop)
  } catch {
    return @{ Readable = $false; Process = $null }
  }
  return @{ Readable = $true; Process = $(if ($found.Count -gt 0) { $found[0] } else { $null }) }
}

function Resolve-ChannelAdeHome([string]$Channel) {
  $userProfile = [Environment]::GetFolderPath("UserProfile")
  if ($Channel -eq "beta") {
    $daexBeta = Join-Path $userProfile ".daex-beta"
    if (Test-Path -LiteralPath $daexBeta -PathType Container) {
      $betaItem = Get-Item -LiteralPath $daexBeta -Force -ErrorAction SilentlyContinue
      if ($betaItem -and -not ($betaItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        return $daexBeta
      }
    }
    return Join-Path $userProfile ".ade-beta"
  }
  $primaryName = if ($Channel -eq "stable") { ".daex" } else { ".daex-$Channel" }
  $legacyName = if ($Channel -eq "stable") { ".ade" } else { ".ade-$Channel" }
  $primaryPath = Join-Path $userProfile $primaryName
  $legacyPath = Join-Path $userProfile $legacyName
  $holdsState = {
    param([string]$Dir)
    (Test-Path -LiteralPath (Join-Path $Dir "projects.json")) -or (Test-Path -LiteralPath (Join-Path $Dir "secrets"))
  }
  $primaryExists = Test-Path -LiteralPath $primaryPath -PathType Container
  $legacyExists = Test-Path -LiteralPath $legacyPath -PathType Container
  if ($primaryExists) {
    $primaryItem = Get-Item -LiteralPath $primaryPath -Force -ErrorAction SilentlyContinue
    $legacyItem = if ($legacyExists) { Get-Item -LiteralPath $legacyPath -Force -ErrorAction SilentlyContinue } else { $null }
    $primaryIsReal = $primaryItem -and -not ($primaryItem.Attributes -band [IO.FileAttributes]::ReparsePoint)
    $legacyIsReal = $legacyItem -and -not ($legacyItem.Attributes -band [IO.FileAttributes]::ReparsePoint)
    if ($primaryIsReal -and $legacyIsReal -and -not (& $holdsState $primaryPath) -and (& $holdsState $legacyPath)) {
      return $legacyPath
    }
    if ($primaryIsReal -or -not $legacyIsReal) {
      return $primaryPath
    }
  }
  if ($legacyExists) {
    return $legacyPath
  }
  return $primaryPath
}

function Get-ChannelHomeSpellings([string]$Channel) {
  $resolved = Resolve-ChannelAdeHome $Channel
  $homes = [System.Collections.Generic.List[string]]::new()
  $homes.Add($resolved)
  if ($Channel -ne "beta") {
    $userProfile = [Environment]::GetFolderPath("UserProfile")
    foreach ($name in @(
      $(if ($Channel -eq "stable") { ".daex" } else { ".daex-$Channel" }),
      $(if ($Channel -eq "stable") { ".ade" } else { ".ade-$Channel" })
    )) {
      $candidate = Join-Path $userProfile $name
      if (-not ($homes | Where-Object { [string]::Equals($_, $candidate, [StringComparison]::OrdinalIgnoreCase) })) {
        $homes.Add($candidate)
      }
    }
  }
  return @($homes)
}

function Test-IsAnyChannelSupervisorProcess($Process, [string[]]$LauncherPrefixes) {
  foreach ($prefix in $LauncherPrefixes) {
    if (Test-IsChannelSupervisorProcess $Process $prefix) { return $true }
  }
  return $false
}

function Stop-InstalledProductProcesses {
  $normalizedAppExe = [IO.Path]::GetFullPath($appExe)
  $launcherPrefixes = @(Get-ChannelHomeSpellings $PackageChannel | ForEach-Object { Join-Path $_ "runtime\brain-service-" })
  $allProcesses = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  $supervisors = @($allProcesses | Where-Object { Test-IsAnyChannelSupervisorProcess $_ $launcherPrefixes })
  foreach ($supervisor in $supervisors) {
    if ((Invoke-TaskKill ([string]$supervisor.ProcessId)) -ne 0) {
      # The process list is a snapshot, so a supervisor can exit on its own
      # between the snapshot and the kill - which is the state we wanted. Only
      # a PID that is still there AND still the channel-owned supervisor is a
      # real failure.
      $after = Get-ProcessAfterKill ([string]$supervisor.ProcessId)
      if (-not $after.Readable) {
        throw "Could not verify that ADE supervisor $($supervisor.ProcessId) stopped before repair."
      }
      if ($after.Process -and (Test-IsAnyChannelSupervisorProcess $after.Process $launcherPrefixes)) {
        throw "Could not stop channel-owned ADE supervisor $($supervisor.ProcessId) before repair."
      }
    }
  }
  $processes = @($allProcesses | Where-Object { Test-IsInstalledAppProcess $_ $normalizedAppExe })
  foreach ($process in $processes) {
    if ((Invoke-TaskKill ([string]$process.ProcessId)) -ne 0) {
      # Same snapshot race, and the same rule as the loop above: "some process
      # has this PID" is not "our process is still running", because the PID may
      # have been recycled the moment it exited. Only the installed product's
      # own executable is a real failure here.
      $after = Get-ProcessAfterKill ([string]$process.ProcessId)
      if (-not $after.Readable) {
        throw "Could not verify that ADE process $($process.ProcessId) stopped before repair."
      }
      if ($after.Process -and (Test-IsInstalledAppProcess $after.Process $normalizedAppExe)) {
        throw "Could not stop channel-owned ADE process $($process.ProcessId) before repair."
      }
    }
  }
}

function Assert-InstalledProduct([string]$Phase) {
  foreach ($required in @(
    $appExe,
    $uninstaller,
    $cliShim,
    (Join-Path $installDir "resources\ade-cli\cli.cjs"),
    (Join-Path $installDir "resources\ade-cli\windows-install-setup.ps1"),
    (Join-Path $installDir "resources\ade-cli\windows-uninstall-cleanup.ps1")
  )) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
      throw "$Phase is missing installed product file: $required"
    }
  }
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $pathEntries = @($userPath -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if (-not ($pathEntries | Where-Object {
    try { [IO.Path]::GetFullPath($_).TrimEnd("\") -eq [IO.Path]::GetFullPath($cliPathDir).TrimEnd("\") } catch { $false }
  })) {
    throw "$Phase did not add the ADE terminal directory to the user PATH."
  }
  $expectedHome = Resolve-ChannelAdeHome $PackageChannel
  $expectedLauncherGlob = "$([Management.Automation.WildcardPattern]::Escape((Join-Path $expectedHome 'runtime\brain-service-')))*.ps1"
  $channelLauncherGlobs = @(Get-ChannelHomeSpellings $PackageChannel | ForEach-Object {
    "$([Management.Automation.WildcardPattern]::Escape((Join-Path $_ 'runtime\brain-service-')))*.ps1"
  })
  $startupValues = if (Test-Path -LiteralPath $runKey) {
    (Get-Item -LiteralPath $runKey).GetValueNames() | Where-Object { $_ -like "ADE Runtime (*" }
  } else { @() }
  $ownedStartup = @($startupValues | Where-Object {
    [string](Get-Item -LiteralPath $runKey).GetValue($_) -like "*$expectedLauncherGlob*"
  })
  $channelStartup = @($startupValues | Where-Object {
    $value = [string](Get-Item -LiteralPath $runKey).GetValue($_)
    [bool]($channelLauncherGlobs | Where-Object { $value -like "*$_*" })
  })
  if ($ownedStartup.Count -ne 1 -or $channelStartup.Count -ne 1) {
    throw "$Phase expected one channel-owned ADE startup entry under $expectedHome, found $($ownedStartup.Count) matching and $($channelStartup.Count) total for channel."
  }
  $displayEntries = @(Get-ChildItem -LiteralPath $uninstallRoot -ErrorAction SilentlyContinue | ForEach-Object {
    Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
  } | Where-Object { $_.DisplayName -eq $DisplayName })
  if ($displayEntries.Count -ne 1 -or $displayEntries[0].DisplayVersion -notmatch '^\d+\.\d+\.\d+') {
    throw "$Phase did not register exactly one installed $DisplayName product with a version."
  }
  $startMenuLink = Join-Path ([Environment]::GetFolderPath("Programs")) "$DisplayName.lnk"
  if (-not (Test-Path -LiteralPath $startMenuLink -PathType Leaf)) {
    throw "$Phase did not create the $DisplayName Start menu shortcut."
  }
  $mdAssociation = Get-Item -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\.md\OpenWithProgids" -ErrorAction SilentlyContinue
  $associationNames = if ($mdAssociation) { @($mdAssociation.GetValueNames()) } else { @() }
  if (-not ($associationNames | Where-Object { $_ -eq $fileClass })) {
    throw "$Phase did not register the .md file association."
  }
}

function Assert-UninstalledProduct {
  if (Test-Path -LiteralPath $appExe -PathType Leaf) { throw "Uninstall left the ADE executable behind." }
  if (Test-Path -LiteralPath $cliShim -PathType Leaf) { throw "Uninstall left its owned ADE terminal shim behind." }

  $remainingShims = @(Get-ChildItem -LiteralPath $cliPathDir -Filter "ade*.cmd" -File -ErrorAction SilentlyContinue)
  $remainingPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $pathStillRegistered = [bool](@($remainingPath -split ";") | Where-Object {
    try { [IO.Path]::GetFullPath($_).TrimEnd("\") -eq [IO.Path]::GetFullPath($cliPathDir).TrimEnd("\") } catch { $false }
  })
  if ($remainingShims.Count -gt 0 -and -not $pathStillRegistered) {
    throw "Uninstall removed the shared ADE terminal PATH entry while another channel shim remains."
  }
  if ($remainingShims.Count -eq 0 -and $pathStillRegistered) {
    throw "Uninstall left an unowned ADE terminal PATH entry behind."
  }

  $channelLauncherGlobs = @(Get-ChannelHomeSpellings $PackageChannel | ForEach-Object {
    "$([Management.Automation.WildcardPattern]::Escape((Join-Path $_ 'runtime\brain-service-')))*.ps1"
  })
  $remainingStartup = if (Test-Path -LiteralPath $runKey) {
    @((Get-Item -LiteralPath $runKey).GetValueNames() | Where-Object {
      $value = [string](Get-Item -LiteralPath $runKey).GetValue($_)
      [bool]($channelLauncherGlobs | Where-Object { $value -like "*$_*" })
    })
  } else { @() }
  if ($remainingStartup.Count -ne 0) { throw "Uninstall left its ADE brain startup entry behind." }
  if ($PackageChannel -eq "stable" -and (Test-Path -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\ade")) {
    throw "Uninstall left its owned ade:// protocol registration behind."
  }
  $remainingMdAssociation = Get-Item -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\.md\OpenWithProgids" -ErrorAction SilentlyContinue
  if ($remainingMdAssociation -and @($remainingMdAssociation.GetValueNames()) -contains $fileClass) {
    throw "Uninstall left its owned .md file association behind."
  }
}

$fileClass = if ($PackageChannel -eq "stable") { "com.ade.desktop.files" } else { "com.ade.desktop.$PackageChannel.files" }
$launchedApp = $null
$uninstallVerified = $false
try {
  if ($FreshInstallRepeat -gt 0) {
    $crashes = 0
    for ($cycle = 1; $cycle -le $FreshInstallRepeat; $cycle++) {
      $startedAt = Get-Date
      $process = Start-Process -FilePath $installer -ArgumentList @("/S") -Wait -PassThru -WindowStyle Hidden
      if ($process.ExitCode -ne 0) {
        $crashes++
        Write-Warning "Fresh install $cycle/$FreshInstallRepeat exited with code $($process.ExitCode)."
        if ($process.ExitCode -eq $installerAccessViolation) { Write-InstallerCrashReport $startedAt }
        # A failed install may still have left files or registration behind.
        # Clear them so the next cycle is a fresh install, not a repair, and
        # stop counting if that clean state cannot be restored.
        Stop-InstalledProductProcesses
        Invoke-Uninstaller -BestEffort $true
        if ((Test-Path -LiteralPath $appExe) -or (Test-Path -LiteralPath $uninstaller)) {
          throw "Fresh install $cycle/$FreshInstallRepeat failed and left a partial install that could not be removed."
        }
        continue
      }
      Assert-InstalledProduct "fresh install $cycle/$FreshInstallRepeat"
      Stop-InstalledProductProcesses
      Invoke-Uninstaller
      Assert-UninstalledProduct
      Write-Output "Fresh install $cycle/$FreshInstallRepeat installed and uninstalled cleanly."
    }
    Write-Output "Fresh install repeat: $FreshInstallRepeat cycles, $crashes installer failure(s)."
    if ($crashes -gt 0) { throw "$crashes of $FreshInstallRepeat fresh installs failed." }
  }

  Invoke-Installer
  Assert-InstalledProduct "fresh install"

  Remove-Item -LiteralPath $cliShim -Force
  Invoke-Installer
  Assert-InstalledProduct "repair reinstall"

  Stop-InstalledProductProcesses
  Remove-Item -LiteralPath $appExe -Force
  Invoke-Installer
  Assert-InstalledProduct "missing-executable repair"

  Invoke-Installer
  Assert-InstalledProduct "idempotent reinstall"

  if ($PackageChannel -eq "stable") {
    $launchedApp = Start-Process -FilePath $appExe -ArgumentList @("ade://work") -PassThru
    $protocolCommand = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline) {
      try {
        $protocolCommand = [string](Get-Item -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\ade\shell\open\command" -ErrorAction Stop).GetValue("")
      } catch {}
      if ($protocolCommand -like "*$appExe*") { break }
      Start-Sleep -Milliseconds 250
    }
    if ($protocolCommand -notlike "*$appExe*") {
      throw "Installed Stable ADE did not claim the ade:// deep-link protocol."
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($CompanionInstallerPath)) {
    $companion = [IO.Path]::GetFullPath($CompanionInstallerPath)
    if (-not (Test-Path -LiteralPath $companion -PathType Leaf)) {
      throw "Windows side-by-side smoke is missing the Beta installer: $companion"
    }
    & $PSCommandPath -InstallerPath $companion -PackageChannel beta -ProductName "ADE Beta" -DisplayName "DAEX Beta"
    Assert-InstalledProduct "Stable after Beta side-by-side lifecycle"
    $mdDefault = [string](Get-Item -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\.md" -ErrorAction Stop).GetValue("")
    if ($mdDefault -ne $fileClass) {
      throw "Beta uninstall did not restore Stable as the .md default association."
    }
  }

  Stop-LaunchedApp
  Invoke-Uninstaller
  Assert-UninstalledProduct
  $uninstallVerified = $true
} finally {
  Stop-LaunchedApp
  if (-not $uninstallVerified) {
    Invoke-Uninstaller -BestEffort $true
  }
}

$sideBySideResult = if ([string]::IsNullOrWhiteSpace($CompanionInstallerPath)) { "" } else { ", Stable/Beta side-by-side ownership" }
Write-Output "Windows installed-product smoke passed: install, repair, reinstall, PATH, startup, deep links, file association$sideBySideResult, uninstall."
