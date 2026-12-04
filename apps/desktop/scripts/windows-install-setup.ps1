[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallDir,
  [Parameter(Mandatory = $true)]
  [string]$AppExecutableName,
  [ValidateSet("stable", "beta", "alpha")]
  [string]$PackageChannel = "stable",
  # An in-place update (the NSIS installer runs with --updated). Only the
  # terminal shim is refreshed here. The background service is the desktop
  # app's job on its first launch after an update (`runUpdateTransaction`
  # reinstalls, restarts and verifies it), so reading its status and starting it
  # here as well cost 27s of every update (measured: service_status_read 9.1s,
  # brain_start 18.2s) before ADE could reopen, only to be redone. A failure in
  # an update is logged and rolled back but never fails the installer: see the
  # end of the catch block below.
  [switch]$Updating
)

$ErrorActionPreference = "Stop"

function Restore-ProcessValue([string]$Name, [string]$Value, [bool]$WasPresent) {
  [Environment]::SetEnvironmentVariable($Name, $(if ($WasPresent) { $Value } else { $null }), "Process")
}

# Runs the CLI with its stderr dropped and returns its stdout as one string.
# Windows PowerShell 5.1 turns a redirected native stderr line into a
# terminating error under "Stop"; a warning the CLI prints must not fail the
# install, so the preference is "Continue" in this scope only. The exit code
# decides: $LASTEXITCODE is still the CLI's when this returns.
function Invoke-CliQuiet([string[]]$Arguments) {
  $ErrorActionPreference = "Continue"
  & $cliWrapper @Arguments 2>$null | Out-String
}

# Appends one timing line per install step to <ADE_HOME>/runtime/install-steps.log.
#
# The installer is the one part of an ADE update that leaves no account of
# itself: electron-builder's common.nsh sets `ShowInstDetails nevershow`, NSIS
# writes no log, and the desktop app is not running, so the minutes between
# `autoUpdate.quit_and_install` and the new version's first event could only be
# attributed by reading file mtimes afterwards. These lines close that gap.
#
# Never fatal, and never a reason an install fails: a step that cannot write its
# own timing still did its work.
function Write-AdeInstallStep([string]$Step, [double]$Seconds, [string]$Detail = "") {
  try {
    if ([string]::IsNullOrWhiteSpace($env:ADE_HOME)) { return }
    $logDir = Join-Path $env:ADE_HOME "runtime"
    if (-not (Test-Path -LiteralPath $logDir -PathType Container)) {
      New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }
    $line = "{0} install-setup {1} {2:N2}s{3}" -f `
      ([DateTime]::UtcNow.ToString("o")), $Step, $Seconds, $(if ($Detail) { " $Detail" } else { "" })
    Add-Content -LiteralPath (Join-Path $logDir "install-steps.log") -Value $line -Encoding UTF8
  } catch {
    # Best effort only.
  }
}

# Runs one install step, timing it, and records how long it took either way.
#
# A native command that exits nonzero does NOT throw, not even under
# `$ErrorActionPreference = "Stop"` -- every caller here checks $LASTEXITCODE
# itself, right after this returns. So the exit code is read here too: a step
# that failed must not be logged as "ok", or the log we added to attribute a slow
# or broken install would be the one thing lying about it. Only cmdlets run
# between the body and that read, so $LASTEXITCODE still belongs to the body when
# the caller sees it.
function Invoke-AdeTimedStep([string]$Step, [scriptblock]$Body) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try {
    & $Body
    $sw.Stop()
    $exit = $LASTEXITCODE
    if (($exit -is [int]) -and ($exit -ne 0)) {
      Write-AdeInstallStep $Step $sw.Elapsed.TotalSeconds "failed exit=$exit"
    } else {
      Write-AdeInstallStep $Step $sw.Elapsed.TotalSeconds "ok"
    }
  } catch {
    $sw.Stop()
    Write-AdeInstallStep $Step $sw.Elapsed.TotalSeconds "failed"
    throw
  }
}

function Get-ShortSha256([string]$Value) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace("-", "").Substring(0, 12).ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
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

function Stop-BrainProcessPreservingStartup([string]$HomePath, [string]$Channel) {
  $serviceName = if ($Channel -eq "stable") { "com.ade.runtime" } else { "com.ade.runtime.$Channel" }
  $launcherName = "runtime\brain-service-$(Get-ShortSha256 $serviceName).ps1"
  $launcherPaths = [System.Collections.Generic.List[string]]::new()
  $launcherPaths.Add((Join-Path $HomePath $launcherName))
  if ($Channel -eq "stable" -or $Channel -eq "alpha") {
    $userProfile = [Environment]::GetFolderPath("UserProfile")
    $currentHome = [IO.Path]::GetFullPath((Join-Path $userProfile $(if ($Channel -eq "stable") { ".daex" } else { ".daex-$Channel" }))).TrimEnd("\")
    $legacyHome = [IO.Path]::GetFullPath((Join-Path $userProfile $(if ($Channel -eq "stable") { ".ade" } else { ".ade-$Channel" }))).TrimEnd("\")
    $normalizedHome = [IO.Path]::GetFullPath($HomePath).TrimEnd("\")
    if ([string]::Equals($normalizedHome, $currentHome, [StringComparison]::OrdinalIgnoreCase)) {
      $launcherPaths.Add((Join-Path $legacyHome $launcherName))
    } elseif ([string]::Equals($normalizedHome, $legacyHome, [StringComparison]::OrdinalIgnoreCase)) {
      $launcherPaths.Add((Join-Path $currentHome $launcherName))
    }
  }
  $launcherPathArray = @($launcherPaths)
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    $_.Name -match '^powershell(?:\.exe)?$' -and
      (Test-CommandMentionsLauncher ([string]$_.CommandLine) $launcherPathArray)
  })) {
    & taskkill.exe /PID ([string]$process.ProcessId) /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "Could not restore the previous stopped DAEX brain state."
    }
  }
}

$resolvedInstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd("\")
$normalizedExecutableName = [IO.Path]::GetFileName($AppExecutableName)
if (-not [string]::Equals($normalizedExecutableName, $AppExecutableName, [StringComparison]::Ordinal) -or
    -not $normalizedExecutableName.EndsWith(".exe", [StringComparison]::OrdinalIgnoreCase)) {
  throw "The installer did not provide a valid DAEX executable name."
}

$appExe = Join-Path $resolvedInstallDir $normalizedExecutableName
$cliRoot = Join-Path $resolvedInstallDir "resources\ade-cli"
$cliName = if ($PackageChannel -eq "stable") { "ade.cmd" } else { "ade-$PackageChannel.cmd" }
$cliWrapper = Join-Path $cliRoot "bin\$cliName"
$pathInstaller = Join-Path $cliRoot "install-path.cmd"
$cleanupScript = Join-Path $cliRoot "windows-uninstall-cleanup.ps1"
$cliTarget = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
  throw "LOCALAPPDATA is unavailable; DAEX cannot safely install its terminal command."
} else {
  Join-Path $env:LOCALAPPDATA "ADE\bin\$cliName"
}
$cliTargetExisted = Test-Path -LiteralPath $cliTarget -PathType Leaf
$previousCliTargetBytes = if ($cliTargetExisted) { [IO.File]::ReadAllBytes($cliTarget) } else { $null }
# install-path.cmd also writes the `daex` twins (daex.cmd and the Git Bash
# daex beside it); a rollback puts them back as they were too.
$daexShimTargets = @(
  (Join-Path (Split-Path $cliTarget -Parent) ("daex" + $cliName.Substring(3))),
  (Join-Path (Split-Path $cliTarget -Parent) ("daex" + [IO.Path]::GetFileNameWithoutExtension($cliName).Substring(3)))
)
$previousDaexShimBytes = @{}
foreach ($daexShimTarget in $daexShimTargets) {
  if (Test-Path -LiteralPath $daexShimTarget -PathType Leaf) {
    $previousDaexShimBytes[$daexShimTarget] = [IO.File]::ReadAllBytes($daexShimTarget)
  }
}
$previousUserPath = [Environment]::GetEnvironmentVariable("Path", "User")

foreach ($required in @($appExe, $cliWrapper, $pathInstaller, $cleanupScript, (Join-Path $cliRoot "cli.cjs"))) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "The packaged DAEX install is incomplete: missing $required"
  }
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

$saved = @{}
foreach ($name in @(
  "ADE_BIN", "ADE_HOME", "DAEX_HOME", "ADE_PACKAGE_CHANNEL", "DAEX_PACKAGE_CHANNEL",
  "ADE_DESKTOP_APP_NAME", "DAEX_DESKTOP_APP_NAME",
  "ADE_DISABLE_CLI_AUTO_INSTALL", "DAEX_DISABLE_CLI_AUTO_INSTALL",
  "ELECTRON_RUN_AS_NODE", "NODE_PATH"
)) {
  $saved[$name] = @{ Present = Test-Path "Env:$name"; Value = [Environment]::GetEnvironmentVariable($name, "Process") }
}

$previousServiceInstalled = $false
$previousServiceRunning = $false
$serviceStateKnown = $false

try {
  $env:ADE_BIN = $cliWrapper
  $env:ADE_PACKAGE_CHANNEL = $PackageChannel
  $env:ADE_DESKTOP_APP_NAME = [IO.Path]::GetFileNameWithoutExtension($normalizedExecutableName)
  $env:ADE_DISABLE_CLI_AUTO_INSTALL = "1"
  $env:ELECTRON_RUN_AS_NODE = "1"
  Remove-Item Env:DAEX_HOME -ErrorAction SilentlyContinue
  Remove-Item Env:DAEX_PACKAGE_CHANNEL -ErrorAction SilentlyContinue
  Remove-Item Env:DAEX_DESKTOP_APP_NAME -ErrorAction SilentlyContinue
  Remove-Item Env:DAEX_DISABLE_CLI_AUTO_INSTALL -ErrorAction SilentlyContinue
  $env:ADE_HOME = Resolve-ChannelAdeHome $PackageChannel
  $resourcesDir = Join-Path $resolvedInstallDir "resources"
  $nodePathEntries = @(
    (Join-Path $resourcesDir "app.asar.unpacked\node_modules")
    (Join-Path $resourcesDir "app.asar\node_modules")
    if (-not [string]::IsNullOrWhiteSpace($saved.NODE_PATH.Value)) { $saved.NODE_PATH.Value }
  )
  $env:NODE_PATH = $nodePathEntries -join [IO.Path]::PathSeparator

  if ($Updating) {
    Invoke-AdeTimedStep "path_shim_install" { & $pathInstaller $cliTarget }
    if ($LASTEXITCODE -ne 0) {
      throw "The DAEX terminal command installer exited with code $LASTEXITCODE."
    }
    return
  }

  $serviceStatusJson = $null
  Invoke-AdeTimedStep "service_status_read" {
    $script:serviceStatusJson = Invoke-CliQuiet @("serve", "--service-status", "--json")
  }
  if ($LASTEXITCODE -ne 0) {
    throw "The DAEX per-user brain startup state could not be read before setup."
  }
  try {
    $serviceStatus = $serviceStatusJson | ConvertFrom-Json -ErrorAction Stop
  } catch {
    throw "The DAEX per-user brain startup state was invalid before setup."
  }
  if ($serviceStatus.installed -isnot [bool]) {
    throw "The DAEX per-user brain startup state was incomplete before setup."
  }
  if ($serviceStatus.running -isnot [bool]) {
    throw "The DAEX per-user brain running state was incomplete before setup."
  }
  $previousServiceInstalled = $serviceStatus.installed
  $previousServiceRunning = $serviceStatus.running
  $serviceStateKnown = $true

  Invoke-AdeTimedStep "path_shim_install" { & $pathInstaller $cliTarget }
  if ($LASTEXITCODE -ne 0) {
    throw "The DAEX terminal command installer exited with code $LASTEXITCODE."
  }
  # `brain start`, NOT `serve --install-service`: the latter registers the
  # service at whatever ADE_DEFAULT_ROLE happens to be, which is unset here,
  # so the brain came up as role `agent` and refused the desktop app and the
  # phone (role `cto`) until the app re-registered it. `brain start` pins
  # `cto`, the same as `install-runtime.ps1`.
  Invoke-AdeTimedStep "brain_start" { & $cliWrapper brain start }
  if ($LASTEXITCODE -ne 0) {
    throw "The DAEX per-user brain startup installer exited with code $LASTEXITCODE."
  }
} catch {
  $setupError = $_
  $rollbackErrors = [Collections.Generic.List[string]]::new()
  if ($serviceStateKnown) {
    # Restoring an installed service goes through `brain start` for the same
    # `cto` reason as the install step above.
    if ($previousServiceInstalled) {
      Invoke-CliQuiet @("brain", "start") | Out-Null
    } else {
      Invoke-CliQuiet @("serve", "--uninstall-service") | Out-Null
    }
    if ($LASTEXITCODE -ne 0) {
      $rollbackErrors.Add("could not restore the previous brain startup state (exit $LASTEXITCODE)")
    } elseif ($previousServiceInstalled -and -not $previousServiceRunning) {
      try {
        Stop-BrainProcessPreservingStartup $env:ADE_HOME $PackageChannel
      } catch {
        $rollbackErrors.Add($_.Exception.Message)
      }
    }
  }
  try {
    if ($cliTargetExisted) {
      $cliTargetParent = Split-Path $cliTarget -Parent
      New-Item -ItemType Directory -Path $cliTargetParent -Force | Out-Null
      [IO.File]::WriteAllBytes($cliTarget, $previousCliTargetBytes)
    } else {
      Remove-Item -LiteralPath $cliTarget -Force -ErrorAction SilentlyContinue
    }
  } catch {
    $rollbackErrors.Add("could not restore the previous terminal shim: $($_.Exception.Message)")
  }
  foreach ($daexShimTarget in $daexShimTargets) {
    try {
      if ($previousDaexShimBytes.ContainsKey($daexShimTarget)) {
        [IO.File]::WriteAllBytes($daexShimTarget, $previousDaexShimBytes[$daexShimTarget])
      } else {
        Remove-Item -LiteralPath $daexShimTarget -Force -ErrorAction SilentlyContinue
      }
    } catch {
      $rollbackErrors.Add("could not restore the previous daex terminal shim: $($_.Exception.Message)")
    }
  }
  try {
    $currentUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not [string]::Equals($currentUserPath, $previousUserPath, [StringComparison]::Ordinal)) {
      [Environment]::SetEnvironmentVariable("Path", $previousUserPath, "User")
    }
  } catch {
    $rollbackErrors.Add("could not restore the previous user PATH: $($_.Exception.Message)")
  }
  $failureMessage = if ($rollbackErrors.Count -gt 0) {
    "DAEX setup failed ($($setupError.Exception.Message)) and compensation failed: $($rollbackErrors -join '; ')"
  } else {
    $setupError.Exception.Message
  }
  # An update must not abort here. The new files are already in place and the
  # update flow has already stopped and removed the background service, so an
  # abort leaves no brain and no ADE window: the installer does not relaunch
  # the app after Abort. Exiting 0 lets it relaunch, and the relaunched app's
  # update transaction reinstalls the service. The terminal command was rolled
  # back above; the reason is logged for the next diagnostic report.
  if ($Updating) {
    # The previous shim could not be put back either, so the command may be
    # half-written. The relaunched app rewrites it when this request exists
    # (adeCliAutoInstall.ts), even on a machine whose one-time install already
    # ran; it removes the request once the rewrite succeeds.
    if ($rollbackErrors.Count -gt 0) {
      try {
        # The relaunched app inherits the updater's environment, so it looks
        # under a custom ADE_HOME when one was set; this script replaced that
        # value with the channel default above.
        $repairHome = if (-not [string]::IsNullOrWhiteSpace($saved.DAEX_HOME.Value)) {
          $saved.DAEX_HOME.Value
        } elseif (-not [string]::IsNullOrWhiteSpace($saved.ADE_HOME.Value)) {
          $saved.ADE_HOME.Value
        } else {
          $env:ADE_HOME
        }
        $repairDir = Join-Path $repairHome "runtime"
        New-Item -ItemType Directory -Path $repairDir -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $repairDir "cli-shim-repair-request") -Value $failureMessage -Encoding UTF8
      } catch {
        $failureMessage = "$failureMessage; could not request a repair: $($_.Exception.Message)"
      }
    }
    Write-AdeInstallStep "update_continues" 0 "terminal command not refreshed: $failureMessage"
    Write-Warning "DAEX could not refresh its terminal command during the update; continuing so DAEX can reopen. $failureMessage"
    exit 0
  }
  if ($rollbackErrors.Count -gt 0) {
    throw $failureMessage
  }
  throw $setupError
} finally {
  foreach ($name in $saved.Keys) {
    Restore-ProcessValue $name $saved[$name].Value $saved[$name].Present
  }
}
