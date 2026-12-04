[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallDir,
  [string]$AppExecutableName = "",
  [string]$PackageChannel = "stable",
  [string]$AdeHome = "",
  [string]$CliBinDir = "",
  [switch]$SkipServiceRemoval,
  [switch]$SkipUserPathUpdate,
  [switch]$SkipProtocolRemoval,
  # A newer ADE is replacing this install in place (the NSIS uninstaller runs
  # with --updated). Only the background service is stopped, so nothing respawns
  # a brain from the folder being replaced. The terminal shim, the user PATH
  # entry, the ade:// protocol and file associations all stay: the new version
  # rewrites them seconds later, and tearing them down here cost a PATH
  # broadcast plus a walk of HKCU\Software\Classes on every update.
  [switch]$Updating
)

$ErrorActionPreference = "Stop"

function Remove-TrailingDirectorySeparators([string]$Value) {
  $root = [System.IO.Path]::GetPathRoot($Value)
  $minimumLength = if ($null -eq $root) { 0 } else { $root.Length }
  while (
    $Value.Length -gt $minimumLength -and
    ($Value.EndsWith("\", [System.StringComparison]::Ordinal) -or
      $Value.EndsWith("/", [System.StringComparison]::Ordinal))
  ) {
    $Value = $Value.Substring(0, $Value.Length - 1)
  }
  return $Value
}

function Resolve-NormalizedPath([string]$Value) {
  $fullPath = [System.IO.Path]::GetFullPath($Value)
  if (-not ("Ade.Windows.PathNormalization" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace Ade.Windows {
  public static class PathNormalization {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetLongPathName(
      string shortPath, StringBuilder longPath, uint bufferLength);
  }
}
"@ | Out-Null
  }

  # GetFullPath resolves relative segments but does not consistently expand
  # DOS 8.3 names under Windows PowerShell. GetLongPathName makes an existing
  # path compare identically whether NSIS, Node, or the user supplied its short
  # or long spelling. Nonexistent paths retain their normalized full spelling.
  $buffer = New-Object System.Text.StringBuilder 32768
  $length = [Ade.Windows.PathNormalization]::GetLongPathName(
    $fullPath,
    $buffer,
    [uint32]$buffer.Capacity
  )
  if ($length -gt 0 -and $length -lt $buffer.Capacity) {
    $fullPath = $buffer.ToString()
  }
  return Remove-TrailingDirectorySeparators $fullPath
}

function Test-CliShimOwnedByInstall(
  [string]$ShimPath,
  [string]$ExpectedCliDir,
  [string[]]$ExpectedWrapperNames
) {
  $contents = Get-Content -LiteralPath $ShimPath -Raw -ErrorAction Stop
  foreach ($line in ($contents -split "`r?`n")) {
    $match = [System.Text.RegularExpressions.Regex]::Match(
      $line,
      '^\s*"(?<target>[^"]+\.cmd)"\s+%\*\s*$',
      [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    )
    if (-not $match.Success) { continue }

    $targetPath = $match.Groups["target"].Value
    $targetName = [System.IO.Path]::GetFileName($targetPath)
    if (-not ($ExpectedWrapperNames | Where-Object {
      [string]::Equals($_, $targetName, [System.StringComparison]::OrdinalIgnoreCase)
    })) { continue }

    try {
      $targetDir = Resolve-NormalizedPath ([System.IO.Path]::GetDirectoryName($targetPath))
      if ([string]::Equals(
        $targetDir,
        $ExpectedCliDir,
        [System.StringComparison]::OrdinalIgnoreCase
      )) {
        return $true
      }
    } catch {
      # An invalid command target is not owned by this installation.
    }
  }
  return $false
}

# The extensionless Git Bash command install-path.cmd writes next to a `.cmd`
# shim: one `exec '<packaged bin>/ade' "$@"` line. Owned when that target is
# this install's packaged `ade`.
function Test-GitBashShimOwnedByInstall(
  [string]$ShimPath,
  [string]$ExpectedCliDir
) {
  $contents = Get-Content -LiteralPath $ShimPath -Raw -ErrorAction Stop
  foreach ($line in ($contents -split "`r?`n")) {
    $match = [System.Text.RegularExpressions.Regex]::Match(
      $line,
      '^\s*exec\s+''(?<target>(?:[^'']|''\\'''')+)''\s+"\$@"\s*$'
    )
    if (-not $match.Success) { continue }
    $targetPath = $match.Groups["target"].Value.Replace("'\''", "'").Replace("/", "\")
    if (-not [string]::Equals([System.IO.Path]::GetFileName($targetPath), "ade", [System.StringComparison]::OrdinalIgnoreCase)) {
      continue
    }
    try {
      $targetDir = Resolve-NormalizedPath ([System.IO.Path]::GetDirectoryName($targetPath))
      if ([string]::Equals($targetDir, $ExpectedCliDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $true
      }
    } catch {
      # An invalid command target is not owned by this installation.
    }
  }
  return $false
}

function Restore-EnvironmentValue([string]$Name, [string]$Value, [bool]$WasPresent) {
  if ($WasPresent) {
    [System.Environment]::SetEnvironmentVariable($Name, $Value, "Process")
  } else {
    [System.Environment]::SetEnvironmentVariable($Name, $null, "Process")
  }
}

function Send-EnvironmentChanged {
  try {
    if (-not ("Ade.Windows.EnvironmentBroadcast" -as [type])) {
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace Ade.Windows {
  public static class EnvironmentBroadcast {
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(
      IntPtr hWnd, uint message, UIntPtr wParam, string lParam,
      uint flags, uint timeout, out UIntPtr result);
  }
}
"@
    }
    $result = [UIntPtr]::Zero
    [void][Ade.Windows.EnvironmentBroadcast]::SendMessageTimeout(
      [IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$result)
  } catch {
    Write-Warning "The user PATH was cleaned, but running shells may need to be restarted."
  }
}

# Stable registers both link schemes (`ade://` and `daex://`); each is removed
# only while it still opens this install.
function Remove-OwnedStableProtocolRegistration([string]$ExpectedExecutablePath) {
  foreach ($scheme in @("ade", "daex")) {
    Remove-OwnedProtocolRegistration $scheme $ExpectedExecutablePath
  }
}

function Remove-OwnedProtocolRegistration([string]$Scheme, [string]$ExpectedExecutablePath) {
  $protocolRoot = "Registry::HKEY_CURRENT_USER\Software\Classes\$Scheme"
  $commandKey = Join-Path $protocolRoot "shell\open\command"
  if (-not (Test-Path -LiteralPath $commandKey)) { return }
  try {
    $command = [string](Get-Item -LiteralPath $commandKey -ErrorAction Stop).GetValue("")
    if ([string]::IsNullOrWhiteSpace($command)) { return }
    $normalizedExpected = Resolve-NormalizedPath $ExpectedExecutablePath
    $quotedExecutable = [Text.RegularExpressions.Regex]::Match($command, '^\s*"(?<exe>[^"]+\.exe)"')
    if (-not $quotedExecutable.Success) { return }
    $registeredExecutable = Resolve-NormalizedPath $quotedExecutable.Groups["exe"].Value
    if ([string]::Equals(
      $registeredExecutable,
      $normalizedExpected,
      [StringComparison]::OrdinalIgnoreCase
    )) {
      Remove-Item -LiteralPath $protocolRoot -Recurse -Force -ErrorAction Stop
    }
  } catch {
    throw "DAEX could not remove its owned ${Scheme}:// protocol registration: $($_.Exception.Message)"
  }
}

function Restore-FileAssociationDefaults([string]$Channel) {
  $ownedClass = if ($Channel -eq "stable") { "com.ade.desktop.files" } else { "com.ade.desktop.$Channel.files" }
  $fallbackClasses = @(
    "com.ade.desktop.files",
    "com.ade.desktop.beta.files",
    "com.ade.desktop.alpha.files"
  ) | Where-Object {
    $_ -ne $ownedClass -and (Test-Path -LiteralPath "Registry::HKEY_CURRENT_USER\Software\Classes\$_")
  }
  $fallbackClass = @($fallbackClasses)[0]
  $classesRoot = "Registry::HKEY_CURRENT_USER\Software\Classes"
  if (-not (Test-Path -LiteralPath $classesRoot)) { return }
  foreach ($extensionKey in Get-ChildItem -LiteralPath $classesRoot -ErrorAction Stop | Where-Object { $_.PSChildName.StartsWith(".") }) {
    $currentDefault = [string]$extensionKey.GetValue("")
    if (-not [string]::Equals($currentDefault, $ownedClass, [StringComparison]::OrdinalIgnoreCase)) { continue }
    Set-Item -LiteralPath $extensionKey.PSPath -Value $(if ($fallbackClass) { $fallbackClass } else { "" }) -ErrorAction Stop
  }
}

function Get-ShortSha256([string]$Value) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
    return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace("-", "").Substring(0, 12).ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Get-ChannelServiceName([string]$Channel) {
  if ($Channel -eq "stable") { "com.ade.runtime" } else { "com.ade.runtime.$Channel" }
}

function Get-ChannelLauncherPath([string]$AdeHome, [string]$Channel) {
  Join-Path $AdeHome "runtime\brain-service-$(Get-ShortSha256 (Get-ChannelServiceName $Channel)).ps1"
}

function Get-ChannelLauncherPaths([string]$AdeHome, [string]$Channel) {
  $primary = Get-ChannelLauncherPath $AdeHome $Channel
  $paths = [System.Collections.Generic.List[string]]::new()
  $paths.Add($primary)
  # DAEX-WINDOW: after `~/.ade` moves to `~/.daex` (leaving `.ade` as a junction),
  # a startup entry or supervisor left by 1.2.137 still names the `.ade` spelling
  # of this channel's default home. Accept that exact twin spelling so updates
  # and uninstalls stop and remove it instead of refusing ownership.
  if ($Channel -eq "stable" -or $Channel -eq "alpha") {
    $userProfile = [System.Environment]::GetFolderPath("UserProfile")
    $currentHome = Resolve-NormalizedPath (Join-Path $userProfile $(if ($Channel -eq "stable") { ".daex" } else { ".daex-$Channel" }))
    $legacyHome = Resolve-NormalizedPath (Join-Path $userProfile $(if ($Channel -eq "stable") { ".ade" } else { ".ade-$Channel" }))
    $normalizedHome = Resolve-NormalizedPath $AdeHome
    if ([System.String]::Equals($normalizedHome, $currentHome, [System.StringComparison]::OrdinalIgnoreCase)) {
      $paths.Add((Get-ChannelLauncherPath $legacyHome $Channel))
    } elseif ([System.String]::Equals($normalizedHome, $legacyHome, [System.StringComparison]::OrdinalIgnoreCase)) {
      $paths.Add((Get-ChannelLauncherPath $currentHome $Channel))
    }
  }
  return @($paths)
}

function Test-CommandMentionsLauncher([string]$Command, [string[]]$LauncherPaths) {
  if ([string]::IsNullOrWhiteSpace($Command)) { return $false }
  foreach ($candidate in $LauncherPaths) {
    if ($Command.IndexOf($candidate, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $true
    }
  }
  return $false
}

# An update must not proceed while a supervisor for this channel still runs: it
# lives in System32's powershell.exe, so the installer's install-folder sweep
# never stops it, and it would start the brain again from the folder being
# replaced. Unlike an uninstall, which finishes whatever is left running, this
# finds every supervisor by its launcher (a missing PID record hides none),
# stops each tree, and fails the update if one survives.
function Stop-ChannelSupervisorsForUpdate([string]$AdeHome, [string]$Channel) {
  $launcherPaths = Get-ChannelLauncherPaths $AdeHome $Channel
  $findSupervisors = {
    @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction Stop | Where-Object {
      Test-CommandMentionsLauncher ([string]$_.CommandLine) $launcherPaths
    })
  }
  foreach ($supervisor in (& $findSupervisors)) {
    & taskkill.exe /PID ([string]$supervisor.ProcessId) /T /F | Out-Null
  }
  # A supervisor that is already gone makes taskkill exit nonzero; whether one
  # survived is answered below, not by that exit code.
  $global:LASTEXITCODE = 0
  $deadline = (Get-Date).AddSeconds(5)
  while (($survivors = & $findSupervisors).Count -gt 0) {
    if ((Get-Date) -gt $deadline) {
      throw "DAEX could not stop its background service for the update (PID $(($survivors | ForEach-Object { $_.ProcessId }) -join ', '))."
    }
    Start-Sleep -Milliseconds 200
  }
}

function Remove-ChannelStartupWithoutPackagedCli(
  [string]$AdeHome,
  [string]$Channel
) {
  $serviceName = Get-ChannelServiceName $Channel
  $baseUserName = $env:USERNAME
  if ([string]::IsNullOrWhiteSpace($baseUserName)) {
    throw "DAEX could not resolve the current Windows user for startup cleanup."
  }
  $userName = if ([string]::IsNullOrWhiteSpace($env:USERDOMAIN) -or $baseUserName.Contains("\")) {
    $baseUserName
  } else {
    "$($env:USERDOMAIN)\$baseUserName"
  }
  $identity = "$($serviceName.ToLowerInvariant())`0$($userName.ToLowerInvariant())"
  $taskName = "ADE Runtime ($Channel-$(Get-ShortSha256 $identity))"
  $launcherPaths = Get-ChannelLauncherPaths $AdeHome $Channel

  foreach ($candidateLauncher in $launcherPaths) {
    $pidPath = "$candidateLauncher.pid.json"
    if (-not (Test-Path -LiteralPath $pidPath -PathType Leaf)) { continue }
    try {
      $record = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
      $supervisorPid = [int]$record.supervisorPid
      if ($supervisorPid -gt 0) {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $supervisorPid" -ErrorAction SilentlyContinue
        if ($process -and (Test-CommandMentionsLauncher ([string]$process.CommandLine) $launcherPaths)) {
          # Best effort: the supervisor may already be gone, and taskkill exits
          # nonzero when it is. This is the only native command in the script and
          # nothing after it resets `$LASTEXITCODE`, so leaving it set would make
          # the uninstall cleanup report failure for a process that is already
          # stopped - exactly the state it wanted.
          & taskkill.exe /PID $supervisorPid /T /F | Out-Null
          $killExitCode = $LASTEXITCODE
          $global:LASTEXITCODE = 0
          # Best effort is not the same as unsaid. An uninstall must not refuse
          # to finish over a process it could not stop - the PID record and the
          # launcher are removed either way - but a supervisor that is STILL
          # running after the kill is the one case worth a line, because the
          # user is about to be told the product was removed.
          if ($killExitCode -ne 0) {
            $survivor = Get-CimInstance Win32_Process -Filter "ProcessId = $supervisorPid" -ErrorAction SilentlyContinue
            if ($survivor -and (Test-CommandMentionsLauncher ([string]$survivor.CommandLine) $launcherPaths)) {
              Write-Warning "DAEX could not stop its background service (PID $supervisorPid). Sign out or restart to finish removing it."
            }
          }
        }
      }
    } catch {
      Write-Warning "DAEX could not verify its stale startup PID record: $($_.Exception.Message)"
    }
  }

  $runKey = "Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run"
  if (Test-Path -LiteralPath $runKey) {
    $key = Get-Item -LiteralPath $runKey -ErrorAction Stop
    $command = [string]$key.GetValue($taskName, "")
    if (-not [string]::IsNullOrWhiteSpace($command)) {
      if (-not (Test-CommandMentionsLauncher $command $launcherPaths)) {
        throw "DAEX refused to remove a startup entry that is not owned by this channel."
      }
      Remove-ItemProperty -LiteralPath $runKey -Name $taskName -ErrorAction Stop
    }
  }

  foreach ($scheduledTaskName in @($taskName, $(if ($Channel -eq "stable") { "ADE Runtime" }))) {
    if ([string]::IsNullOrWhiteSpace($scheduledTaskName)) { continue }
    $task = Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction SilentlyContinue
    if ($task) {
      $actionText = [string](($task.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join " ")
      if (Test-CommandMentionsLauncher $actionText $launcherPaths) {
        Stop-ScheduledTask -InputObject $task -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -InputObject $task -Confirm:$false -ErrorAction Stop
      }
    }
  }
  foreach ($candidateLauncher in $launcherPaths) {
    Remove-Item -LiteralPath "$candidateLauncher.pid.json" -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $candidateLauncher -Force -ErrorAction SilentlyContinue
  }
}

# Same line format as windows-install-setup.ps1 writes to the same file, so an
# update's uninstall and install halves read as one timeline. Best effort only.
function Write-AdeUninstallStep([string]$Step, [double]$Seconds, [string]$Detail) {
  try {
    $logDir = Join-Path $channelAdeHome "runtime"
    if (-not (Test-Path -LiteralPath $logDir -PathType Container)) { return }
    $line = "{0} uninstall-cleanup {1} {2:N2}s {3}" -f `
      ([DateTime]::UtcNow.ToString("o")), $Step, $Seconds, $Detail
    Add-Content -LiteralPath (Join-Path $logDir "install-steps.log") -Value $line -Encoding UTF8
  } catch {
    # Best effort only.
  }
}

$resolvedInstallDir = Resolve-NormalizedPath $InstallDir
$normalizedPackageChannel = $PackageChannel.Trim().ToLowerInvariant()
if (@("stable", "alpha", "beta") -notcontains $normalizedPackageChannel) {
  throw "Unsupported DAEX package channel: $PackageChannel"
}
function Resolve-ChannelAdeHome([string]$Channel) {
  $userProfile = [System.Environment]::GetFolderPath("UserProfile")
  if ($Channel -eq "beta") {
    $daexBeta = Join-Path $userProfile ".daex-beta"
    if (Test-Path -LiteralPath $daexBeta -PathType Container) {
      $betaItem = Get-Item -LiteralPath $daexBeta -Force -ErrorAction SilentlyContinue
      if ($betaItem -and -not ($betaItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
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
    $primaryIsReal = $primaryItem -and -not ($primaryItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
    $legacyIsReal = $legacyItem -and -not ($legacyItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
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

$channelAdeHome = if ([string]::IsNullOrWhiteSpace($AdeHome)) {
  Resolve-ChannelAdeHome $normalizedPackageChannel
} else {
  Resolve-NormalizedPath $AdeHome
}
$cleanupMode = if ($Updating) { "updating" } else { "uninstall" }

if (-not $SkipServiceRemoval) {
  $serviceRemovalTimer = [Diagnostics.Stopwatch]::StartNew()
  $normalizedAppExecutableName = [System.IO.Path]::GetFileName($AppExecutableName)
  if (
    [string]::IsNullOrWhiteSpace($normalizedAppExecutableName) -or
    -not [string]::Equals($normalizedAppExecutableName, $AppExecutableName, [System.StringComparison]::Ordinal) -or
    -not $normalizedAppExecutableName.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)
  ) {
    throw "The installer did not provide a valid DAEX executable name."
  }

  $appExe = Join-Path $resolvedInstallDir $normalizedAppExecutableName
  $cliPath = Join-Path $resolvedInstallDir "resources\ade-cli\cli.cjs"
  if ($Updating) {
    # The app already took its startup entry down before quitting
    # (`autoUpdate.runtime_service_uninstalled_before_install`); what is left is
    # to stop a supervisor that could respawn the brain from this folder. The
    # validated PowerShell path does exactly that, without starting ADE.exe as
    # Node to run the CLI, which measured 10.2s of every update.
    Stop-ChannelSupervisorsForUpdate $channelAdeHome $normalizedPackageChannel
    Remove-ChannelStartupWithoutPackagedCli $channelAdeHome $normalizedPackageChannel
  } elseif ((Test-Path -LiteralPath $appExe -PathType Leaf) -and (Test-Path -LiteralPath $cliPath -PathType Leaf)) {
    $electronRunAsNodePresent = Test-Path Env:ELECTRON_RUN_AS_NODE
    $electronRunAsNode = $env:ELECTRON_RUN_AS_NODE
    $disableCliInstallPresent = Test-Path Env:ADE_DISABLE_CLI_AUTO_INSTALL
    $disableCliInstall = $env:ADE_DISABLE_CLI_AUTO_INSTALL
    $daexDisableCliInstallPresent = Test-Path Env:DAEX_DISABLE_CLI_AUTO_INSTALL
    $daexDisableCliInstall = $env:DAEX_DISABLE_CLI_AUTO_INSTALL
    $packageChannelPresent = Test-Path Env:ADE_PACKAGE_CHANNEL
    $previousPackageChannel = $env:ADE_PACKAGE_CHANNEL
    $daexPackageChannelPresent = Test-Path Env:DAEX_PACKAGE_CHANNEL
    $previousDaexPackageChannel = $env:DAEX_PACKAGE_CHANNEL
    $adeHomePresent = Test-Path Env:ADE_HOME
    $previousAdeHome = $env:ADE_HOME
    $daexHomePresent = Test-Path Env:DAEX_HOME
    $previousDaexHome = $env:DAEX_HOME
    $nodePathPresent = Test-Path Env:NODE_PATH
    $previousNodePath = $env:NODE_PATH
    try {
      $env:ELECTRON_RUN_AS_NODE = "1"
      $env:ADE_DISABLE_CLI_AUTO_INSTALL = "1"
      $env:ADE_PACKAGE_CHANNEL = $normalizedPackageChannel
      $env:ADE_HOME = $channelAdeHome
      Remove-Item Env:DAEX_DISABLE_CLI_AUTO_INSTALL -ErrorAction SilentlyContinue
      Remove-Item Env:DAEX_PACKAGE_CHANNEL -ErrorAction SilentlyContinue
      Remove-Item Env:DAEX_HOME -ErrorAction SilentlyContinue
      $resourcesDir = Join-Path $resolvedInstallDir "resources"
      $nodePathEntries = @(
        (Join-Path $resourcesDir "app.asar.unpacked\node_modules")
        (Join-Path $resourcesDir "app.asar\node_modules")
        if (-not [string]::IsNullOrWhiteSpace($previousNodePath)) { $previousNodePath }
      )
      $env:NODE_PATH = $nodePathEntries -join [System.IO.Path]::PathSeparator
      $cleanupProcess = Start-Process `
        -FilePath $appExe `
        -ArgumentList @("`"$cliPath`"", "serve", "--uninstall-service") `
        -WindowStyle Hidden `
        -Wait `
        -PassThru
      if ($cleanupProcess.ExitCode -ne 0) {
        throw "The DAEX background service cleanup command exited with code $($cleanupProcess.ExitCode)."
      }
    } finally {
      Restore-EnvironmentValue "ELECTRON_RUN_AS_NODE" $electronRunAsNode $electronRunAsNodePresent
      Restore-EnvironmentValue "ADE_DISABLE_CLI_AUTO_INSTALL" $disableCliInstall $disableCliInstallPresent
      Restore-EnvironmentValue "DAEX_DISABLE_CLI_AUTO_INSTALL" $daexDisableCliInstall $daexDisableCliInstallPresent
      Restore-EnvironmentValue "ADE_PACKAGE_CHANNEL" $previousPackageChannel $packageChannelPresent
      Restore-EnvironmentValue "DAEX_PACKAGE_CHANNEL" $previousDaexPackageChannel $daexPackageChannelPresent
      Restore-EnvironmentValue "ADE_HOME" $previousAdeHome $adeHomePresent
      Restore-EnvironmentValue "DAEX_HOME" $previousDaexHome $daexHomePresent
      Restore-EnvironmentValue "NODE_PATH" $previousNodePath $nodePathPresent
    }
  } else {
    Write-Warning "The packaged DAEX executable or CLI is missing; removing only validated per-user startup state."
    Remove-ChannelStartupWithoutPackagedCli $channelAdeHome $normalizedPackageChannel
  }
  Write-AdeUninstallStep "service_removal" $serviceRemovalTimer.Elapsed.TotalSeconds "ok mode=$cleanupMode"
}

if ($Updating) {
  exit 0
}

if ([string]::IsNullOrWhiteSpace($CliBinDir)) {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw "LOCALAPPDATA is unavailable; DAEX cannot safely locate its terminal command."
  }
  $CliBinDir = Join-Path $env:LOCALAPPDATA "ADE\bin"
}

$resolvedCliBinDir = Resolve-NormalizedPath $CliBinDir
$packagedCliDir = Resolve-NormalizedPath (Join-Path $resolvedInstallDir "resources\ade-cli\bin")
$expectedWrapperNames = @("ade.cmd")
if ($normalizedPackageChannel -ne "stable") {
  $expectedWrapperNames += "ade-$normalizedPackageChannel.cmd"
}
# `daex` is the command's name and `ade` its alias: install-path.cmd writes
# both shims (daex.cmd beside ade.cmd, both running this install's packaged
# ade wrapper), so both are this install's to remove. The packaged daex twins
# count as this install's wrappers too.
$expectedWrapperNames += @($expectedWrapperNames | ForEach-Object { "daex" + $_.Substring(3) })
$shimFilters = @("ade*.cmd", "daex*.cmd")
if (Test-Path -LiteralPath $resolvedCliBinDir -PathType Container) {
  foreach ($shim in @($shimFilters | ForEach-Object { Get-ChildItem -LiteralPath $resolvedCliBinDir -Filter $_ -File -ErrorAction Stop })) {
    if (Test-CliShimOwnedByInstall $shim.FullName $packagedCliDir $expectedWrapperNames) {
      Remove-Item -LiteralPath $shim.FullName -Force -ErrorAction Stop
    }
  }
  # The extensionless Git Bash command install-path.cmd writes next to a
  # `.cmd`. Removed by its own scan, not only beside a `.cmd`: a partial
  # uninstall (or an older uninstaller) can leave it behind with no `.cmd`,
  # and then it stays on PATH pointing into an uninstalled app. Ownership is
  # still this install's packaged wrapper, under this channel's names.
  $expectedGitBashNames = @(
    $expectedWrapperNames | ForEach-Object { [System.IO.Path]::GetFileNameWithoutExtension($_) }
  )
  foreach ($gitBashShim in @(@("ade*", "daex*") | ForEach-Object { Get-ChildItem -LiteralPath $resolvedCliBinDir -Filter $_ -File -ErrorAction Stop })) {
    if ($gitBashShim.Extension -ne "") { continue }
    if ($expectedGitBashNames -notcontains $gitBashShim.Name) { continue }
    if (Test-GitBashShimOwnedByInstall $gitBashShim.FullName $packagedCliDir) {
      Remove-Item -LiteralPath $gitBashShim.FullName -Force -ErrorAction Stop
    }
  }
}

$remainingAdeShims = @(
  if (Test-Path -LiteralPath $resolvedCliBinDir -PathType Container) {
    $shimFilters | ForEach-Object { Get-ChildItem -LiteralPath $resolvedCliBinDir -Filter $_ -File -ErrorAction Stop }
  }
)

if ($remainingAdeShims.Count -eq 0 -and -not $SkipUserPathUpdate) {
  $currentPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
  $entries = if ([string]::IsNullOrWhiteSpace($currentPath)) {
    @()
  } else {
    @($currentPath -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  }
  $keptEntries = @($entries | Where-Object {
    try {
      (Resolve-NormalizedPath $_) -ne $resolvedCliBinDir
    } catch {
      $true
    }
  })
  if ($keptEntries.Count -ne $entries.Count) {
    $nextPath = if ($keptEntries.Count -eq 0) { $null } else { $keptEntries -join ";" }
    [System.Environment]::SetEnvironmentVariable("Path", $nextPath, "User")
    Send-EnvironmentChanged
  }
}

if ($remainingAdeShims.Count -eq 0 -and (Test-Path -LiteralPath $resolvedCliBinDir -PathType Container)) {
  $remainingFiles = @(Get-ChildItem -LiteralPath $resolvedCliBinDir -Force -ErrorAction Stop)
  if ($remainingFiles.Count -eq 0) {
    Remove-Item -LiteralPath $resolvedCliBinDir -Force -ErrorAction Stop
  }
}

Restore-FileAssociationDefaults $normalizedPackageChannel

if (-not $SkipProtocolRemoval -and $normalizedPackageChannel -eq "stable" -and -not [string]::IsNullOrWhiteSpace($AppExecutableName)) {
  Remove-OwnedStableProtocolRegistration (Join-Path $resolvedInstallDir $AppExecutableName)
}

# The update window's working folder (windowsInstallProgress.ts). Only on a real
# uninstall: an update is about to use it.
if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
  $updateProgressDir = Join-Path $env:LOCALAPPDATA "ADE\update-progress-$normalizedPackageChannel"
  if (Test-Path -LiteralPath $updateProgressDir -PathType Container) {
    Remove-Item -LiteralPath $updateProgressDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# The capture helper registers NOTHING that survives it: its WH_KEYBOARD_LL hook
# dies with the process, and it writes no registry keys, no services and no
# startup entries. The one thing it can leave behind is a directory of PNGs in
# %TEMP%, when ADE was killed between a capture and the main process's own purge.
# Removed by exact name, never by wildcard, and only when every remaining entry
# is one of our own `capture-*.png` files.
# The directory is per channel (`ade-capture-stable`, `-beta`, `-alpha`), so
# each known channel is checked by exact name. Still never a wildcard, and still
# only when every remaining entry is one of our own `capture-*.png` files.
$captureTempRoots = @()
if (-not [string]::IsNullOrWhiteSpace($env:TEMP)) {
  foreach ($channel in @("stable", "beta", "alpha")) {
    $captureTempRoots += (Join-Path $env:TEMP ("ade-capture-" + $channel))
  }
  # The helper's own last resort when the host passes no directory. The host
  # always does, but a crash between launch and the first shot can leave this
  # behind, and an uninstall that skips it leaves a directory nobody owns.
  $captureTempRoots += (Join-Path $env:TEMP "ade-capture-fallback")
}
foreach ($captureTempDir in $captureTempRoots) {
  if (-not (Test-Path -LiteralPath $captureTempDir -PathType Container)) { continue }
  $strayEntries = @(Get-ChildItem -LiteralPath $captureTempDir -Force -ErrorAction SilentlyContinue)
  $foreignEntries = @($strayEntries | Where-Object { $_.PSIsContainer -or $_.Name -notlike "capture-*.png" })
  if ($foreignEntries.Count -eq 0) {
    Remove-Item -LiteralPath $captureTempDir -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Warning "Leaving $captureTempDir in place; it holds files DAEX did not create."
  }
}
