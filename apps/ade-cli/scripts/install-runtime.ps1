[CmdletBinding()]
param(
  [string]$Version = $(if ($env:ADE_VERSION) { $env:ADE_VERSION } else { "latest" }),
  [string]$Repo = $(if ($env:ADE_RELEASE_REPO) { $env:ADE_RELEASE_REPO } else { "arul28/DAEX" }),
  [string]$AssetDirectory = $env:ADE_RELEASE_ASSET_DIR,
  [string]$InstallDir = $env:ADE_INSTALL_DIR,
  [string]$AdeHome = $env:ADE_HOME,
  [switch]$NoService,
  # `irm ... | iex` cannot take parameters, so the env var is the only way to
  # opt out on the one-liner we actually promote.
  [switch]$NoPath = ($env:ADE_INSTALL_NO_PATH -eq "1"),
  [switch]$NoPrompt
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Fail([string]$Message) {
  throw "ade install: $Message"
}

function Resolve-AssetUrl([string]$Name) {
  if ($Version -eq "latest") {
    return "https://github.com/$Repo/releases/latest/download/$Name"
  }
  return "https://github.com/$Repo/releases/download/$Version/$Name"
}

# Only these first two steps live in PowerShell -- everything after the runtime
# exists on disk is handed to `ade setup`, which renders the remaining steps and
# the summary once, in TypeScript, for both platforms.
$script:StepAnsi = $false
try {
  # IsErrorRedirected, not IsOutputRedirected: the progress line and step lines
  # are written to [Console]::Error, so stderr is the stream that decides
  # whether an in-place redraw is safe.
  $script:StepAnsi = [Console]::IsErrorRedirected -eq $false -and $Host.UI.SupportsVirtualTerminal
} catch {
  $script:StepAnsi = $false
}
$script:DownloadedBytes = 0
$script:ActiveLine = $false
# Started here so the summary's elapsed time covers the whole install, not just
# the `ade setup` half that renders it.
$script:InstallStopwatch = [Diagnostics.Stopwatch]::StartNew()

function Format-AdeBytes([double]$Bytes) {
  if ($Bytes -lt 1MB) { return "{0:N0} KB" -f ($Bytes / 1KB) }
  if ($Bytes -lt 1GB) { return "{0:N1} MB" -f ($Bytes / 1MB) }
  return "{0:N1} GB" -f ($Bytes / 1GB)
}

function Write-AdeBanner {
  Write-Host ""
  Write-Host '  ____'
  Write-Host ' |  _ \  __ _   ___ __  __'
  Write-Host ' | | | |/ _` | / _ \\ \/ /'
  Write-Host ' | |_| | (_| ||  __/ >  <'
  Write-Host ' |____/ \__,_| \___|/_/\_\'
  Write-Host ""
}

# Clears the in-place progress line before any static output, so a completed
# step never prints on top of a half-drawn bar.
function Clear-AdeActiveLine {
  if (-not $script:ActiveLine) { return }
  $script:ActiveLine = $false
  if ($script:StepAnsi) {
    [Console]::Error.Write("`r" + (" " * 78) + "`r")
  }
}

function Write-AdeStep([string]$Symbol, [string]$Label, [string]$Detail) {
  Clear-AdeActiveLine
  [Console]::Error.WriteLine(("  {0} {1} {2}" -f $Symbol, $Label.PadRight(20), $Detail).TrimEnd())
}

function Write-AdeProgress([string]$Label, [double]$Received, [double]$Total) {
  if (-not $script:StepAnsi) { return }
  if ($Total -gt 0) {
    $fraction = [Math]::Max(0.0, [Math]::Min(1.0, $Received / $Total))
    $filled = [int][Math]::Round($fraction * 12)
    $bar = ("#" * $filled) + ("." * (12 - $filled))
    $line = "  {0}  {1,3}%  {2} - {3}/{4}" -f $bar, [int]($fraction * 100), $Label,
      (Format-AdeBytes $Received), (Format-AdeBytes $Total)
  } else {
    $line = "  > {0} - {1}" -f $Label, (Format-AdeBytes $Received)
  }
  if ($line.Length -gt 78) { $line = $line.Substring(0, 78) }
  [Console]::Error.Write("`r" + $line.PadRight(78))
  $script:ActiveLine = $true
}

# Streams the body so a 118 MB download reports bytes instead of sitting silent.
# `Invoke-WebRequest` cannot do this here: the script sets
# $ProgressPreference = SilentlyContinue (required, or its own progress bar
# corrupts the console under `irm | iex`), which also suppresses any feedback.
function Download-Asset(
  [string]$Name,
  [string]$Destination,
  [string]$ProgressLabel = ""
) {
  if (-not [string]::IsNullOrWhiteSpace($AssetDirectory)) {
    $source = Join-Path ([IO.Path]::GetFullPath($AssetDirectory)) $Name
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
      Fail "missing local runtime asset: $Name"
    }
    Copy-Item -LiteralPath $source -Destination $Destination -Force
    return
  }
  $url = Resolve-AssetUrl $Name
  if (-not $url.StartsWith("https://", [StringComparison]::OrdinalIgnoreCase)) {
    Fail "refusing non-HTTPS runtime asset URL: $url"
  }
  if ([string]::IsNullOrWhiteSpace($ProgressLabel)) {
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Destination
    return
  }

  Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
  # The Add-Type above is allowed to fail quietly, but the type resolution below
  # is not: under $ErrorActionPreference = "Stop" it throws from inside the main
  # install try block, so a host without the assembly would take the ROLLBACK
  # path instead of just losing its progress bar. Degrade to a plain download.
  if (-not ("System.Net.Http.HttpClient" -as [type])) {
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Destination
    $script:DownloadedBytes += (Get-Item -LiteralPath $Destination).Length
    return
  }

  $client = [Net.Http.HttpClient]::new()
  try {
    $client.Timeout = [TimeSpan]::FromMinutes(30)
    $response = $client.GetAsync($url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).
      GetAwaiter().GetResult()
    try {
      if (-not $response.IsSuccessStatusCode) {
        if ([int]$response.StatusCode -eq 404 -and $Version -ne "latest") {
          Fail "could not download DAEX $Version. Check that it is a published release: https://github.com/$Repo/releases"
        }
        Fail "download failed for $Name (HTTP $([int]$response.StatusCode))"
      }
      $total = if ($response.Content.Headers.ContentLength) {
        [double]$response.Content.Headers.ContentLength
      } else { 0 }
      # Not $input: that is PowerShell's automatic pipeline enumerator, and
      # assigning to it shadows the real one for the rest of the scope.
      $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
      $output = [IO.File]::Create($Destination)
      try {
        $buffer = [byte[]]::new(1MB)
        $received = 0.0
        $lastReport = [Environment]::TickCount
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
          $output.Write($buffer, 0, $read)
          $received += $read
          # Throttled: redrawing on every 1 MB chunk costs more than the socket.
          if (([Environment]::TickCount - $lastReport) -ge 100) {
            $lastReport = [Environment]::TickCount
            Write-AdeProgress $ProgressLabel $received $total
          }
        }
        Write-AdeProgress $ProgressLabel $received $total
        $script:DownloadedBytes += $received
      } finally {
        $output.Dispose()
        $stream.Dispose()
      }
    } finally {
      $response.Dispose()
    }
  } finally {
    $client.Dispose()
  }
}

function Read-Checksum([string]$ManifestPath, [string]$AssetName) {
  $foundChecksums = @()
  foreach ($line in Get-Content -LiteralPath $ManifestPath -ErrorAction Stop) {
    if ($line -match '^([a-fA-F0-9]{64})\s+\*?(.+)$') {
      $candidate = [IO.Path]::GetFileName($Matches[2].Trim())
      if ([string]::Equals($candidate, $AssetName, [StringComparison]::Ordinal)) {
        $foundChecksums += $Matches[1].ToLowerInvariant()
      }
    }
  }
  if ($foundChecksums.Count -ne 1) {
    Fail "checksum manifest must contain exactly one entry for $AssetName"
  }
  return $foundChecksums[0]
}

function Test-ChecksumListed([string]$ManifestPath, [string]$AssetName) {
  foreach ($line in Get-Content -LiteralPath $ManifestPath -ErrorAction Stop) {
    if ($line -match '^([a-fA-F0-9]{64})\s+\*?(.+)$') {
      if ([string]::Equals([IO.Path]::GetFileName($Matches[2].Trim()), $AssetName, [StringComparison]::Ordinal)) {
        return $true
      }
    }
  }
  return $false
}

function Verify-Checksum([string]$ManifestPath, [string]$AssetName, [string]$FilePath) {
  $expected = Read-Checksum $ManifestPath $AssetName
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash.ToLowerInvariant()
  if (-not [string]::Equals($expected, $actual, [StringComparison]::Ordinal)) {
    Fail "checksum mismatch for $AssetName"
  }
}

# Prompting is only safe when a real console is attached. `irm | iex` keeps the
# console on stdin (the script text arrives over the pipeline, not stdin), so
# Read-Host works there; CI and redirected-stdin hosts must fall through to the
# printed follow-up commands instead.
function Test-AdeInteractive {
  if ($NoPrompt) { return $false }
  if ($env:ADE_INSTALL_NO_PROMPT -eq "1") { return $false }
  try {
    if (-not [Environment]::UserInteractive) { return $false }
    if ([Console]::IsInputRedirected) { return $false }
  } catch {
    return $false
  }
  return $true
}

# Prompting, desktop-installer discovery and its SHA-512 verification all moved
# into `ade setup` (apps/ade-cli/src/commands/setup*.ts) so Windows and macOS
# share one implementation. This script now owns only what has to happen before
# the `ade` binary exists on disk.

function Get-ShortSha256([string]$Value) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace("-", "").Substring(0, 12).ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Stop-ServiceProcessPreservingRegistration([string]$HomePath) {
  $launcherPath = Join-Path $HomePath "runtime\brain-service-$(Get-ShortSha256 'com.ade.runtime').ps1"
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    $_.Name -match '^powershell(?:\.exe)?$' -and
      ([string]$_.CommandLine).IndexOf($launcherPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
  })) {
    & taskkill.exe /PID ([string]$process.ProcessId) /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Fail "could not restore the previous stopped DAEX brain state"
    }
  }
}

function Set-ProcessRuntimeEnvironment([string]$HomePath, [string]$RuntimePath) {
  $env:ADE_HOME = $HomePath
  $env:ADE_PACKAGE_CHANNEL = "stable"
  $env:ADE_RUNTIME_ROOT = $RuntimePath
  $env:ADE_RUNTIME_NODE_MODULES = Join-Path $RuntimePath "node_modules"
  $env:NODE_PATH = if ([string]::IsNullOrWhiteSpace($script:PreviousNodePath)) {
    $env:ADE_RUNTIME_NODE_MODULES
  } else {
    "$($env:ADE_RUNTIME_NODE_MODULES)$([IO.Path]::PathSeparator)$script:PreviousNodePath"
  }
}

function Remove-TrailingDirectorySeparators([string]$Value) {
  $root = [IO.Path]::GetPathRoot($Value)
  $minimumLength = if ($null -eq $root) { 0 } else { $root.Length }
  while ($Value.Length -gt $minimumLength -and ($Value.EndsWith("\") -or $Value.EndsWith("/"))) {
    $Value = $Value.Substring(0, $Value.Length - 1)
  }
  return $Value
}

function Install-UserPath([string]$Directory) {
  $normalized = Remove-TrailingDirectorySeparators ([IO.Path]::GetFullPath($Directory))
  $current = [Environment]::GetEnvironmentVariable("Path", "User")
  $entries = if ([string]::IsNullOrWhiteSpace($current)) { @() } else {
    @($current -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  }
  foreach ($entry in $entries) {
    try {
      if ([string]::Equals(
        (Remove-TrailingDirectorySeparators ([IO.Path]::GetFullPath($entry))),
        $normalized,
        [StringComparison]::OrdinalIgnoreCase
      )) { return }
    } catch {}
  }
  $next = if ($entries.Count -eq 0) { $normalized } else { "$normalized;$current" }
  [Environment]::SetEnvironmentVariable("Path", $next, "User")
  try {
    if (-not ("Ade.RuntimeInstaller.EnvironmentBroadcast" -as [type])) {
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace Ade.RuntimeInstaller {
  public static class EnvironmentBroadcast {
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(
      IntPtr hWnd, uint message, UIntPtr wParam, string lParam,
      uint flags, uint timeout, out UIntPtr result);
  }
}
"@ | Out-Null
    }
    $result = [UIntPtr]::Zero
    [void][Ade.RuntimeInstaller.EnvironmentBroadcast]::SendMessageTimeout(
      [IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$result)
  } catch {
    Write-Warning "DAEX was added to PATH, but running shells may need to be restarted."
  }
}

if ($env:PROCESSOR_ARCHITECTURE -notmatch '^(AMD64|x86_64)$' -and
    $env:PROCESSOR_ARCHITEW6432 -notmatch '^(AMD64|x86_64)$') {
  Fail "Windows x64 is required"
}
if ($Repo -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$') {
  Fail "ADE_RELEASE_REPO must be in owner/repo form"
}
if ($Version -ne "latest" -and $Version -notmatch '^v?[A-Za-z0-9_.-]+$') {
  Fail "ADE_VERSION must be latest or a release tag such as v1.2.13"
}
# Releases are tagged "v1.2.129"; a bare "1.2.129" means the same release.
if ($Version -match '^[0-9]') { $Version = "v$Version" }
if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) {
  Fail "tar.exe is required; install current Windows updates and retry"
}

if ([string]::IsNullOrWhiteSpace($AdeHome)) {
  $AdeHome = Join-Path ([Environment]::GetFolderPath("UserProfile")) ".ade"
}
$AdeHome = [IO.Path]::GetFullPath($AdeHome)
if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Join-Path $AdeHome "bin"
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir)

$target = "win32-x64"
$runtimeDir = Join-Path $AdeHome "runtime\$target"
$destinationBinary = Join-Path $InstallDir "ade.exe"
# $TEMP holds downloads and nothing else. The staged runtime, the runtime
# backup, the staged binary copy and the binary backup all live next to what
# they replace, under the ADE home. Two reasons, and both have bitten the POSIX
# installer this now mirrors (scripts/install-runtime.sh):
#   - promoting and restoring have to be same-directory renames. `Move-Item`
#     across volumes is a copy plus a delete, and %TEMP% is routinely on a
#     different volume from the user profile (redirected TEMP, a RAM disk, a
#     roaming profile), so a half-copied ade.exe or runtime tree is the broken
#     install this block exists to prevent;
#   - AppLocker and most EDR agents block execution out of %TEMP% outright, so
#     a preflight staged there fails on every managed corporate machine. The
#     binary is not the only thing that has to be executable: it loads the
#     .node modules NODE_PATH points at, and those come out of the runtime
#     archive. Staging the runtime under the ADE home is what makes the
#     preflight test the same files the promoted install will load.
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("ade-install-" + [Guid]::NewGuid().ToString("N"))
$downloadedBinary = Join-Path $tempRoot "ade.exe"
$stagedArchive = Join-Path $tempRoot "native.tar.gz"
$checksumManifest = Join-Path $tempRoot "SHA256SUMS"
$stagedRuntime = "$runtimeDir.new"
$backupRuntime = "$runtimeDir.previous"
$pendingBinary = Join-Path $InstallDir "ade.new.exe"
$backupBinary = Join-Path $InstallDir "ade.bak.exe"
$script:PreviousNodePath = $env:NODE_PATH
$previousEnvironment = @{
  ADE_HOME = $env:ADE_HOME
  ADE_PACKAGE_CHANNEL = $env:ADE_PACKAGE_CHANNEL
  ADE_RUNTIME_ROOT = $env:ADE_RUNTIME_ROOT
  ADE_RUNTIME_NODE_MODULES = $env:ADE_RUNTIME_NODE_MODULES
  NODE_PATH = $env:NODE_PATH
}
$previousServiceWasStopped = $false
$previousServiceWasRunning = $false
$promotedBinary = $false
# $promotedBinary only says the new ade.exe was renamed into place. Whether it
# can actually start is a separate fact, and the window between the two is
# exactly where an abort must put the previous binary back -- so the cleanup
# gates on this flag, not on the rename. Mirrors `promoted_binary` in
# scripts/install-runtime.sh, which is set only once the check has passed.
$binaryVerified = $false
$promotedRuntime = $false
$preserveTempForRecovery = $false
$installSucceeded = $false
# "staged" until the new binary is promoted, "installed" afterwards. The two
# stages leave the machine in different states, and a message that describes
# the wrong one sends a user looking for damage that is not there.
$installStage = "staged"

# Plain, stage-aware note about what is on disk after a failed install. Mirrors
# `die_runtime_unusable` in scripts/install-runtime.sh.
function Write-AdeInstallStateNote(
  [string]$Stage,
  [bool]$RestoredPreviousBinary,
  [string]$BinaryPath
) {
  Clear-AdeActiveLine
  if ($Stage -eq "staged") {
    if (Test-Path -LiteralPath $BinaryPath -PathType Leaf) {
      [Console]::Error.WriteLine("ade install: your existing DAEX at $BinaryPath was not touched.")
    } else {
      [Console]::Error.WriteLine("ade install: nothing was left installed at $BinaryPath.")
    }
  } elseif ($RestoredPreviousBinary) {
    [Console]::Error.WriteLine("ade install: the DAEX you already had was put back, so nothing is broken.")
  } elseif (Test-Path -LiteralPath $BinaryPath -PathType Leaf) {
    # The rollback is best effort, so the disk is the only thing worth
    # believing here: if it could not remove the binary that just failed, the
    # broken one is still what runs, and saying "nothing was left installed"
    # sends the user looking in the wrong place.
    [Console]::Error.WriteLine("ade install: the DAEX at $BinaryPath is the one that just failed to start.")
  } else {
    [Console]::Error.WriteLine("ade install: nothing was left installed at $BinaryPath.")
  }
  [Console]::Error.WriteLine(
    "ade install: next: run the installer again; if it fails the same way, open an issue at https://github.com/$Repo/issues with the error below.")
}

try {
  # The install dir and the runtime's parent are created up front now: the
  # staged runtime and the staged binary copy live inside them, not in %TEMP%.
  New-Item -ItemType Directory -Force -Path $InstallDir, (Split-Path $runtimeDir -Parent), $tempRoot | Out-Null
  # Leftovers from an install that was killed before its cleanup ran. A backup
  # is put back before it is deleted: if the earlier run died between the two
  # renames, that backup is the machine's only copy, and deleting it outright
  # is how a retry would turn a recoverable abort into no install at all.
  Remove-Item -LiteralPath $stagedRuntime -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $pendingBinary -Force -ErrorAction SilentlyContinue
  if ((Test-Path -LiteralPath $backupRuntime) -and -not (Test-Path -LiteralPath $runtimeDir)) {
    Move-Item -LiteralPath $backupRuntime -Destination $runtimeDir -Force -ErrorAction SilentlyContinue
  }
  if ((Test-Path -LiteralPath $backupBinary -PathType Leaf) -and
      -not (Test-Path -LiteralPath $destinationBinary -PathType Leaf)) {
    Move-Item -LiteralPath $backupBinary -Destination $destinationBinary -Force -ErrorAction SilentlyContinue
  }
  # Each backup is dropped only once the thing it backs up is actually on disk.
  # The restores above are best effort, and deleting a backup whose restore
  # silently failed is what would turn a recoverable abort into no install.
  if (Test-Path -LiteralPath $runtimeDir) {
    Remove-Item -LiteralPath $backupRuntime -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $destinationBinary -PathType Leaf) {
    Remove-Item -LiteralPath $backupBinary -Force -ErrorAction SilentlyContinue
  }
  New-Item -ItemType Directory -Force -Path $stagedRuntime | Out-Null
  Write-AdeBanner
  Write-Host "  Installing DAEX to $AdeHome"
  Write-Host ""
  # The checksums first: they name the assets this release published.
  # Releases publish the runtime as daex-<target>; one published before the
  # DAEX names has only ade-<target> (a -Version install of an older release).
  # DAEX-OLD-RELEASES: keep the ade-* branch while -Version installs of
  # releases from before the rename are supported; not a window-end deletion.
  Download-Asset "SHA256SUMS" $checksumManifest
  $assetBase = "daex-$target"
  if (-not (Test-ChecksumListed $checksumManifest "$assetBase.exe") -and (Test-ChecksumListed $checksumManifest "ade-$target.exe")) {
    $assetBase = "ade-$target"
  }
  $binaryAsset = "$assetBase.exe"
  $nativeAsset = "$assetBase.native.tar.gz"
  Download-Asset $binaryAsset $downloadedBinary "DAEX runtime"
  Download-Asset $nativeAsset $stagedArchive "Native dependencies"
  Verify-Checksum $checksumManifest $binaryAsset $downloadedBinary
  Verify-Checksum $checksumManifest $nativeAsset $stagedArchive

  & tar.exe -xzf $stagedArchive -C $stagedRuntime
  if ($LASTEXITCODE -ne 0) { Fail "failed to extract $nativeAsset" }
  if (-not (Test-Path -LiteralPath (Join-Path $stagedRuntime "node_modules") -PathType Container)) {
    Fail "native dependency archive is missing node_modules"
  }

  # The preflight copy lands in $InstallDir, not %TEMP% -- see the note above.
  # ade.new.exe is the scratch name the promotion below renames from, and the
  # finally already removes it, so this costs nothing but the copy.
  Copy-Item -LiteralPath $downloadedBinary -Destination $pendingBinary -Force

  # Preflight before anything is promoted: the new binary against the staged
  # runtime, both under the ADE home. A download that cannot even print its
  # version never replaces ade.exe, so the previous install is still there and
  # still working.
  Set-ProcessRuntimeEnvironment $AdeHome $stagedRuntime
  & $pendingBinary --version | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "downloaded DAEX runtime failed its version check" }

  if ((Test-Path -LiteralPath $destinationBinary -PathType Leaf) -and -not $NoService) {
    Set-ProcessRuntimeEnvironment $AdeHome $runtimeDir
    $serviceStatusJson = (& $destinationBinary serve --service-status --json 2>$null | Out-String)
    if ($LASTEXITCODE -ne 0) { Fail "existing DAEX brain service state could not be read before update" }
    try {
      $serviceStatus = $serviceStatusJson | ConvertFrom-Json -ErrorAction Stop
    } catch {
      Fail "existing DAEX brain service returned invalid status before update"
    }
    if ($serviceStatus.installed -isnot [bool]) {
      Fail "existing DAEX brain service returned incomplete status before update"
    }
    if ($serviceStatus.running -isnot [bool]) {
      Fail "existing DAEX brain service returned incomplete running state before update"
    }
    if ($serviceStatus.installed) {
      $previousServiceWasRunning = $serviceStatus.running
      & $destinationBinary serve --uninstall-service | Out-Null
      if ($LASTEXITCODE -ne 0) { Fail "existing DAEX brain service could not be stopped for update" }
      $previousServiceWasStopped = $true
    }
  }

  # Every move below is a same-directory rename: $runtimeDir.new/.previous sit
  # beside $runtimeDir, and ade.new.exe/ade.bak.exe beside ade.exe. Nothing
  # crosses a volume, so nothing can be half-copied.
  if (Test-Path -LiteralPath $runtimeDir) {
    Move-Item -LiteralPath $runtimeDir -Destination $backupRuntime
  }
  Move-Item -LiteralPath $stagedRuntime -Destination $runtimeDir
  $promotedRuntime = $true
  # Promote the binary last, and only by rename -- of the very copy the
  # preflight above just ran, so a truncated write can never be what ends up at
  # ade.exe.
  if (Test-Path -LiteralPath $destinationBinary -PathType Leaf) {
    Move-Item -LiteralPath $destinationBinary -Destination $backupBinary
  }
  Move-Item -LiteralPath $pendingBinary -Destination $destinationBinary
  $promotedBinary = $true
  $installStage = "installed"

  Set-ProcessRuntimeEnvironment $AdeHome $runtimeDir
  & $destinationBinary --version | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "installed DAEX runtime failed its version check" }
  # The new binary has now proved it runs, so the cleanup below must stop
  # treating ade.exe as unverified and rolling the backup back over it.
  $binaryVerified = $true
  if (-not $NoService) {
    # `brain start`, NOT `serve --install-service`. The latter registers the
    # service at whatever ADE_DEFAULT_ROLE happens to be, and in a fresh install
    # that is unset, so the machine brain came up as role `agent`. `ade connect`
    # runs at `cto`, and an `agent` brain can never serve a `cto` caller -- so
    # sign-in failed on every clean install, on Windows and macOS alike.
    # `brain start` pins `cto` internally, matching what the desktop app spawns
    # and what it refuses to attach to anything else.
    & $destinationBinary brain start | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "DAEX installed, but its per-user brain service could not be registered" }
  }
  # `daex` is the command's name and `ade` its permanent alias. The binary
  # stays ade.exe (released `ade brain update`s replace it by that name), and
  # two tiny commands beside it run it as `daex`: daex.cmd for cmd and
  # PowerShell, and an extensionless `daex` for Git Bash, which never tries
  # .cmd and keeps a multi-line argument whole. Both name ade.exe by their own
  # folder, so every later update of ade.exe is also daex's. A daex.cmd that is
  # someone else's (it does not name ade.exe) is left alone. Best effort:
  # `ade` already works.
  try {
    $daexCmd = Join-Path $InstallDir "daex.cmd"
    $daexCmdOwned = -not (Test-Path -LiteralPath $daexCmd) -or ((Get-Content -LiteralPath $daexCmd -Raw -ErrorAction Stop) -match 'ade\.exe')
    if ($daexCmdOwned) {
      $daexCmdBody = "@echo off`r`nsetlocal`r`nrem cmd.exe ends a command at its first line feed; the CLI reads this marker to warn.`r`nset `"ADE_CLI_VIA_CMD=1`"`r`n`"%~dp0ade.exe`" %*`r`nexit /b %ERRORLEVEL%`r`n"
      [IO.File]::WriteAllText($daexCmd, $daexCmdBody, [Text.UTF8Encoding]::new($false))
    }
    $daexSh = Join-Path $InstallDir "daex"
    if (-not (Test-Path -LiteralPath $daexSh) -or ((Get-Content -LiteralPath $daexSh -Raw -ErrorAction Stop) -match 'ade\.exe')) {
      [IO.File]::WriteAllText($daexSh, "#!/bin/sh`nexec `"`$(dirname -- `"`$0`")/ade.exe`" `"`$@`"`n", [Text.UTF8Encoding]::new($false))
    }
  } catch {
    Write-Warning "Could not add the daex command beside $destinationBinary ($($_.Exception.Message)); ade still works."
  }
  if (-not $NoPath) { Install-UserPath $InstallDir }

  Write-AdeStep "+" "DAEX runtime" $destinationBinary
  Write-AdeStep "+" "Native dependencies" $runtimeDir
  $installSucceeded = $true
} catch {
  $installError = $_
  $rollbackErrors = [Collections.Generic.List[string]]::new()
  if ($promotedBinary -and -not $NoService -and (Test-Path -LiteralPath $destinationBinary -PathType Leaf)) {
    try {
      Set-ProcessRuntimeEnvironment $AdeHome $runtimeDir
      & $destinationBinary serve --uninstall-service 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) { $rollbackErrors.Add("new brain service cleanup exited with code $LASTEXITCODE") }
    } catch { $rollbackErrors.Add("new brain service cleanup failed: $($_.Exception.Message)") }
  }
  $restoredPreviousBinary = $false
  try {
    if ($promotedBinary) { Remove-Item -LiteralPath $destinationBinary -Force -ErrorAction Stop }
    if (Test-Path -LiteralPath $backupBinary -PathType Leaf) {
      Move-Item -LiteralPath $backupBinary -Destination $destinationBinary -Force -ErrorAction Stop
      $restoredPreviousBinary = $true
    }
  } catch { $rollbackErrors.Add("binary restore failed: $($_.Exception.Message)") }
  try {
    if ($promotedRuntime) { Remove-Item -LiteralPath $runtimeDir -Recurse -Force -ErrorAction Stop }
    if (Test-Path -LiteralPath $backupRuntime) {
      Move-Item -LiteralPath $backupRuntime -Destination $runtimeDir -Force -ErrorAction Stop
    }
  } catch { $rollbackErrors.Add("native runtime restore failed: $($_.Exception.Message)") }
  if ($previousServiceWasStopped -and (Test-Path -LiteralPath $destinationBinary -PathType Leaf)) {
    try {
      Set-ProcessRuntimeEnvironment $AdeHome $runtimeDir
      # Same `cto` reasoning as the install path above: restoring the previous
      # service through `serve --install-service` would put it back at role
      # `agent`, leaving the user rolled back onto a brain their own `ade
      # connect` cannot talk to.
      & $destinationBinary brain start | Out-Null
      if ($LASTEXITCODE -ne 0) {
        $rollbackErrors.Add("previous brain service restore exited with code $LASTEXITCODE")
      } elseif (-not $previousServiceWasRunning) {
        Stop-ServiceProcessPreservingRegistration $AdeHome
      }
    } catch { $rollbackErrors.Add("previous brain service restore failed: $($_.Exception.Message)") }
  }
  if ($rollbackErrors.Count -gt 0) {
    $preserveTempForRecovery = $true
    Write-AdeInstallStateNote $installStage $restoredPreviousBinary $destinationBinary
    throw "DAEX runtime install failed ($($installError.Exception.Message)); rollback also failed: $($rollbackErrors -join '; '). Recovery files were retained at $tempRoot, $backupBinary and $backupRuntime"
  }
  Write-AdeInstallStateNote $installStage $restoredPreviousBinary $destinationBinary
  throw $installError
} finally {
  foreach ($name in $previousEnvironment.Keys) {
    [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], "Process")
  }
  if (-not $preserveTempForRecovery) {
    # Scratch state only: the downloads, the staged runtime and the staged
    # binary copy. The two backups go too, but only after the window in which
    # either is the machine's only copy -- an abort (Ctrl-C, a throw between
    # the two renames) between moving the old one aside and moving the new one
    # in would otherwise leave the machine with nothing installed.
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $pendingBinary -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $stagedRuntime -Recurse -Force -ErrorAction SilentlyContinue
    # The binary first, because whether the old binary goes back decides
    # whether the old runtime has to go back with it. What is at ade.exe
    # between its rename and its version check is an unverified binary, so an
    # abort in that window restores the backup over it -- Test-Path alone would
    # see a file there and leave the broken one installed.
    $restoredOldBinary = $false
    if (-not $binaryVerified -and (Test-Path -LiteralPath $backupBinary -PathType Leaf)) {
      try {
        Move-Item -LiteralPath $backupBinary -Destination $destinationBinary -Force -ErrorAction Stop
        $restoredOldBinary = $true
      } catch {}
    }
    # Before the runtime is promoted its backup is the machine's only runtime,
    # so it goes back if nothing is at $runtimeDir.
    if (-not $promotedRuntime) {
      if ((Test-Path -LiteralPath $backupRuntime) -and -not (Test-Path -LiteralPath $runtimeDir)) {
        try {
          Move-Item -LiteralPath $backupRuntime -Destination $runtimeDir -Force -ErrorAction Stop
        } catch {}
      }
    }
    # After it is promoted, the old binary having just gone back is what makes
    # the old runtime needed again: an old ade.exe against the new native
    # sidecar is the broken install this whole block exists to prevent.
    if ($promotedRuntime -and $restoredOldBinary) {
      if (Test-Path -LiteralPath $backupRuntime) {
        try {
          Remove-Item -LiteralPath $runtimeDir -Recurse -Force -ErrorAction SilentlyContinue
          Move-Item -LiteralPath $backupRuntime -Destination $runtimeDir -Force -ErrorAction Stop
        } catch {}
      }
    }
    # Same rule as the pre-install repair above: a backup is only scratch once
    # what it backs up is on disk again. The restores are best effort, so a
    # failed one must keep its backup rather than have it deleted underneath.
    if (Test-Path -LiteralPath $runtimeDir) {
      Remove-Item -LiteralPath $backupRuntime -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($binaryVerified -or $restoredOldBinary) {
      Remove-Item -LiteralPath $backupBinary -Force -ErrorAction SilentlyContinue
    }
  }
}

# ---------------------------------------------------------------------------
# Onboarding. Runs only after a fully successful install, and outside the
# install's try/catch so nothing here can trigger a rollback of a good install.
#
# Everything past this point -- agent CLIs, account, desktop app, end-to-end
# verification and the closing summary -- is `ade setup`. That is the same
# implementation the macOS installer hands off to, written once in TypeScript
# and unit-tested, so the two platforms cannot drift the way they had (macOS
# had a download progress bar here; Windows silently downloaded a gigabyte).
# ---------------------------------------------------------------------------
if ($installSucceeded) {
  $onboardingPreviousEnvironment = @{
    ADE_HOME = $env:ADE_HOME
    ADE_PACKAGE_CHANNEL = $env:ADE_PACKAGE_CHANNEL
    ADE_RUNTIME_ROOT = $env:ADE_RUNTIME_ROOT
    ADE_RUNTIME_NODE_MODULES = $env:ADE_RUNTIME_NODE_MODULES
    NODE_PATH = $env:NODE_PATH
  }

  try {
    # `ade setup` needs the runtime sidecar environment; the install's finally
    # deliberately restored the caller's copy, so re-apply it just for this
    # child process and put it back afterwards.
    Set-ProcessRuntimeEnvironment $AdeHome $runtimeDir

    $runtimeVersion = ""
    try {
      # Collapsed to one line, matching the sh side's `tr -d '\r\n'`: any stray
      # warning line ahead of the version would otherwise embed a newline in the
      # summary's step detail and break its layout.
      $runtimeVersion = (((& $destinationBinary --version) -join " ") -replace '\s+', " ").Trim()
    } catch {
      $runtimeVersion = ""
    }

    $setupArgs = @(
      "setup",
      "--continue",
      "--runtime-path", $destinationBinary,
      "--native-path", $runtimeDir,
      "--elapsed-ms", ([string][int]$script:InstallStopwatch.ElapsedMilliseconds),
      "--downloaded-bytes", ([string][int64]$script:DownloadedBytes)
    )
    if (-not [string]::IsNullOrWhiteSpace($runtimeVersion)) {
      $setupArgs += @("--runtime-version", $runtimeVersion)
    }
    # No console means no prompts: `ade setup` falls through to printing the
    # follow-up commands instead of blocking on a read that can never return.
    if (-not (Test-AdeInteractive)) { $setupArgs += "--no-prompt" }

    # stdout/stderr are inherited on purpose: the step lines, the prompts and
    # the summary are meant for this console.
    & $destinationBinary @setupArgs
  } catch {
    Write-Warning "Setup did not finish ($($_.Exception.Message)). Run 'daex setup' to try again."
  } finally {
    foreach ($name in $onboardingPreviousEnvironment.Keys) {
      [Environment]::SetEnvironmentVariable($name, $onboardingPreviousEnvironment[$name], "Process")
    }
  }

  # Only this script knows whether it edited the user PATH, so the "new
  # terminal" note belongs here rather than in the shared summary. With -NoPath
  # nothing was added and a new terminal would buy the user nothing.
  if (-not $NoPath) {
    Write-Host ""
    # Single-quoted: a backtick inside a double-quoted PowerShell string is an
    # escape character, so "`ade`" would emit a BEL instead of the word.
    Write-Host '  daex (and ade) are on your PATH in new terminals. This one still needs a restart.'
  }

  # `ade setup`'s exit code is deliberately not propagated. Reaching here means
  # the runtime is installed and the brain is registered, which is all this
  # script promises; the steps `ade setup` owns past that are enhancement, and
  # several are documented non-fatal (the brain re-fetches the agent CLIs on
  # every `ade serve`). Propagating it failed whole Dockerfiles and CI
  # provisioning runs over a flaky fetch. The summary tells the human what is
  # left, and `ade setup` still exits non-zero when a person runs it directly.
  exit 0
}
