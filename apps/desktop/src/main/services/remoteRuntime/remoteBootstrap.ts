import crypto from "node:crypto";
import { readChatLaunchKindsCapability } from "../../../shared/chatLaunch";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client, ConnectConfig, SFTPWrapper } from "ssh2";
import type { ProjectIcon } from "../../../shared/types/core";
import { DESKTOP_CLIENT_NAMES } from "../../../shared/runtimeClientNames";
import { compareTextInsensitive } from "../../../shared/formatting";
import type {
  RemoteRuntimeCapabilities,
  RemoteRuntimeConnectResult,
  RemoteRuntimeMachineProjectCapability,
  RemoteRuntimeProjectRecord,
  RemoteRuntimeTarget,
  RemoteRuntimeTargetRoute,
  RemoteRuntimeUpdateBlock,
  RemoteRuntimeUpdateInstallMode,
} from "../../../shared/types/remoteRuntime";
import type { DesktopPairedMachineCredentials } from "../../../shared/types/pairedRuntime";
import { RemoteRuntimeConnectError } from "../../../shared/types/remoteRuntime";
import { readUpdateBlockHolders } from "../../../shared/updateBlock";
import {
  bundledRuntimeBinaryFileName,
  bundledRuntimeNativeArchiveFileName,
} from "../../../../../ade-cli/src/lib/releaseAssets";
import { RuntimeRpcClient } from "./runtimeRpcClient";
import {
  isRemoteBrainNotRunningError,
  isSshCommandRefusedError,
  openRuntimeStartingBrain,
  posixBrainStartCommand,
  remoteBrainNotRunningConnectError,
  windowsBrainStartCommand,
  type RemoteBrainStartOutcome,
  type RemoteConnectIntent,
} from "./remoteBrainStart";
import { markExpected } from "../../../shared/expectedError";
import { RUNTIME_SERVICE_START_WAIT_MS } from "../../../../../ade-cli/src/serviceManager/runtimeServiceBudgets";
import { connectSshWithRoute, execSsh, execSshWithInput, openSshRuntimeTransport, type ConnectedSshRoute, type OpenSshResolvedConfig } from "./sshTransport";
import { routeKey } from "./routeUtils";
import { ACCOUNT_PROJECT_ID_PATTERN } from "../../../shared/accountProject";
import { syncEndpointForHost } from "./pairedRuntimeRoutes";
import { generateDesktopDpopKeyPair, type DesktopPairedMachineStore } from "./syncPairedMachineStore";
import {
  normalizeRemoteTargetRoutes,
  type RemoteTargetRegistry,
} from "./remoteTargetRegistry";
import {
  RemoteSidecarFetchError,
  resolveRemoteRuntimeSidecars,
  type RemoteSidecarDeps,
} from "./remoteSidecarCache";
import { BRAND } from "../../../shared/brand";
import { stripCliNamePrefix } from "../../../shared/cliCommandNames";

export function normalizeRemoteArch(raw: string): {
  platform: "darwin" | "linux";
  arch: "arm64" | "x64";
  label: string;
} {
  const lower = raw.toLowerCase();
  const platform = lower.includes("darwin")
    ? "darwin"
    : lower.includes("linux")
      ? "linux"
      : null;
  const arch = lower.includes("arm64") || lower.includes("aarch64")
    ? "arm64"
    : lower.includes("x86_64") || lower.includes("amd64")
      ? "x64"
      : null;
  if (!platform || !arch) {
    const detectedPlatform = raw.trim() || "unknown";
    throw new RemoteRuntimeConnectError({
      kind: "unsupported_os",
      message: `Unsupported remote ${BRAND.NAME} service platform: ${detectedPlatform}. Supported targets are macOS/Linux on arm64 or x64, and Windows 10 22H2/Windows 11 on x64.`,
      detail: detectedPlatform,
    });
  }
  return { platform, arch, label: `${platform}-${arch}` };
}

export function normalizeRuntimeVersion(raw: string): string | null {
  const version = stripCliNamePrefix(raw.trim()).trim();
  return version || null;
}

const PLACEHOLDER_RUNTIME_VERSION = "0.0.0";

export function selectRemoteRuntimeVersion(args: {
  markerVersion: string | null;
  executableVersion: string | null;
}): string | null {
  if (args.executableVersion && args.executableVersion !== PLACEHOLDER_RUNTIME_VERSION) {
    return args.executableVersion;
  }
  return args.markerVersion ?? args.executableVersion;
}

export function shouldUploadBundledRuntime(args: {
  localBinaryAvailable: boolean;
  executableVersion: string | null;
  markerVersion?: string | null;
  appVersion: string;
  localBinarySha256?: string | null;
  remoteBinarySha256?: string | null;
  remoteBinaryMatchesLocal?: boolean | null;
}): boolean {
  if (!args.localBinaryAvailable) return false;
  const installedVersion = selectRemoteRuntimeVersion({
    markerVersion: args.markerVersion ?? null,
    executableVersion: args.executableVersion,
  });
  if (installedVersion !== args.appVersion) return true;
  if (args.remoteBinaryMatchesLocal != null) {
    return !args.remoteBinaryMatchesLocal;
  }
  if (args.localBinarySha256) {
    return args.remoteBinarySha256 !== args.localBinarySha256;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const MACHINE_PROJECT_CAPABILITIES = [
  "browseDirectories",
  "getDetail",
  "getWorkSummary",
  "getDefaultParentDir",
  "handoffStoragePreflight",
  "create",
  "clone",
  "listMyGitHubRepos",
] as const satisfies readonly RemoteRuntimeMachineProjectCapability[];

// Capabilities with a fallback or a clear refusal: normalized like the rest,
// but a host without them is not worth a compatibility warning. The action
// itself names the update (`removeCopy` falls back to an entry-only remove).
const OPTIONAL_MACHINE_PROJECT_CAPABILITIES = [
  "setIcon",
  "removeCopy",
  "copySize",
  "accountList",
] as const satisfies readonly RemoteRuntimeMachineProjectCapability[];

// A capability in neither list is dropped from every host's answer, so the
// desktop never uses it: this fails to compile until each one is listed.
type UnlistedMachineProjectCapability = Exclude<
  RemoteRuntimeMachineProjectCapability,
  (typeof MACHINE_PROJECT_CAPABILITIES)[number] | (typeof OPTIONAL_MACHINE_PROJECT_CAPABILITIES)[number]
>;
const everyMachineProjectCapabilityListed: [UnlistedMachineProjectCapability] extends [never] ? true : never = true;
void everyMachineProjectCapabilityListed;

type RemoteRuntimeInitializeInfo = {
  version: string | null;
  /** The machine's installed desktop app version; null with no app or from an older brain. */
  desktopAppVersion: string | null;
  /** See `RemoteRuntimeConnectResult.hostStartedAt`. */
  hostStartedAt: number | null;
  /** See `RemoteRuntimeConnectResult.hostUpdateBlock`. */
  hostUpdateBlock: RemoteRuntimeUpdateBlock | null;
  updateInstallMode?: RemoteRuntimeUpdateInstallMode;
  downloadUrl?: string | null;
  packageChannel: string | null;
  capabilities: RemoteRuntimeCapabilities;
  compatibilityWarnings: string[];
};

type OpenSshUploadConfig = Pick<ConnectConfig, "host" | "port" | "username"> &
  Partial<Pick<OpenSshResolvedConfig, "identityFile" | "knownHostsPath" | "hostAliases">>;

export function validateRemoteRuntimeInitializeResult(args: {
  result: unknown;
  expectedVersion: string | null;
  expectedLayout?: RemoteRuntimeLayout;
}): RemoteRuntimeInitializeInfo {
  if (!isRecord(args.result)) {
    throw new Error(`Remote ${BRAND.NAME} service returned an invalid initialize response.`);
  }
  const runtimeInfo = isRecord(args.result.runtimeInfo) ? args.result.runtimeInfo : {};
  const capabilities = isRecord(args.result.capabilities) ? args.result.capabilities : {};
  // The launch kinds it runs; absent from an older brain (cloudLaneLaunchService's hand-off check).
  const chatLaunchKinds = readChatLaunchKindsCapability(capabilities);
  if (runtimeInfo.multiProject !== true || capabilities.projects !== true) {
    throw new Error(`Remote ${BRAND.NAME} service does not support multi-project mode. Update the ${BRAND.NAME} service on that machine.`);
  }
  const machineProjects = isRecord(capabilities.machineProjects)
    ? capabilities.machineProjects
    : {};
  const normalizedMachineProjects: RemoteRuntimeCapabilities["machineProjects"] = {};
  for (const capability of [...MACHINE_PROJECT_CAPABILITIES, ...OPTIONAL_MACHINE_PROJECT_CAPABILITIES]) {
    normalizedMachineProjects[capability] = machineProjects[capability] === true;
  }
  const version = typeof runtimeInfo.version === "string" && runtimeInfo.version.trim()
    ? runtimeInfo.version.trim()
    : null;
  const compatibilityWarnings: string[] = [];
  // Version-only skew is not a fault. The Connections row already has both
  // versions and formats a quiet note there. Do not push a string the UI then
  // has to sniff back out of the yellow warning list.
  const missing = MACHINE_PROJECT_CAPABILITIES.filter((capability) => machineProjects[capability] !== true);
  if (missing.length) {
    compatibilityWarnings.push(
      `Remote ${BRAND.NAME} service is missing project capabilities: ${missing.join(", ")}. Some remote project actions will ask you to update ${BRAND.NAME} on that machine.`,
    );
  }
  const packageChannel = typeof runtimeInfo.packageChannel === "string" && runtimeInfo.packageChannel.trim()
    ? runtimeInfo.packageChannel.trim()
    : null;
  const expectedChannel = args.expectedLayout?.channel ?? null;
  if (expectedChannel && packageChannel && packageChannel !== expectedChannel) {
    compatibilityWarnings.push(
      `Connected to ${BRAND.NAME} ${packageChannel} runtime from ${BRAND.NAME} ${expectedChannel}; compatible RPC features remain available.`,
    );
  }
  const desktopAppVersion = typeof runtimeInfo.desktopAppVersion === "string" && runtimeInfo.desktopAppVersion.trim()
    ? runtimeInfo.desktopAppVersion.trim()
    : null;
  const updateInstallMode = runtimeInfo.updateInstallMode === "in_place" || runtimeInfo.updateInstallMode === "manual_download" || runtimeInfo.updateInstallMode === "runtime_only"
    ? runtimeInfo.updateInstallMode : undefined;
  const downloadUrl = typeof runtimeInfo.downloadUrl === "string" ? runtimeInfo.downloadUrl : null;
  // Wall-clock age only: `uptimeMs` stops while the computer sleeps, so an older
  // brain's start cannot be told from a restart (`hostUpdateFacts.ts`).
  const startedAgoMs = typeof runtimeInfo.startedAgoMs === "number" && Number.isFinite(runtimeInfo.startedAgoMs) && runtimeInfo.startedAgoMs >= 0
    ? runtimeInfo.startedAgoMs
    : null;
  return {
    version,
    desktopAppVersion,
    hostStartedAt: startedAgoMs == null ? null : Date.now() - startedAgoMs,
    hostUpdateBlock: readHostUpdateBlock(runtimeInfo.lastUpdateBlock),
    updateInstallMode,
    downloadUrl,
    packageChannel,
    capabilities: {
      projects: true,
      machineProjects: normalizedMachineProjects,
      ...(capabilities.clientSendDedupe === true ? { clientSendDedupe: true } : {}),
      ...(capabilities.threadCommentClientDedupe === true ? { threadCommentClientDedupe: true } : {}),
      ...(capabilities.agentCliTypeNow === true ? { agentCliTypeNow: true } : {}),
      ...(capabilities.ptyDataFilter === true ? { ptyDataFilter: true } : {}),
      ...(capabilities.chatAttachmentParts === true ? { chatAttachmentParts: true } : {}),
      ...(capabilities.backgroundActionJobs === true ? { backgroundActionJobs: true } : {}),
      ...(capabilities.chatCreateAndSend === true ? { chatCreateAndSend: true } : {}),
      ...(capabilities.machineScope === true ? { machineScope: true } : {}),
      ...(capabilities.machineScope === true && Array.isArray(capabilities.machineScopeDomains)
        ? { machineScopeDomains: capabilities.machineScopeDomains.filter((domain): domain is string => typeof domain === "string") }
        : {}),
      ...(chatLaunchKinds.length ? { chatLaunchKinds } : {}),
    },
    compatibilityWarnings,
  };
}

/** `runtimeInfo.lastUpdateBlock` (`SyncHostUpdateBlock`), or null when absent or malformed. */
function readHostUpdateBlock(value: unknown): RemoteRuntimeUpdateBlock | null {
  if (!isRecord(value)) return null;
  const ageMs = typeof value.ageMs === "number" && Number.isFinite(value.ageMs) && value.ageMs >= 0 ? value.ageMs : null;
  if (ageMs == null) return null;
  return {
    at: Date.now() - ageMs,
    targetVersion: typeof value.targetVersion === "string" && value.targetVersion.trim() ? value.targetVersion.trim() : null,
    holders: readUpdateBlockHolders(value.holders),
  };
}

type RemoteRuntimeChannel = "alpha" | null;

type WindowsRemotePlatform = {
  platform: "win32";
  arch: "x64";
  label: "win32-x64";
  productName: string;
  displayVersion: string;
  buildNumber: number;
  userProfile: string;
};

type DetectedRemotePlatform = ReturnType<typeof normalizeRemoteArch> | WindowsRemotePlatform;

const WINDOWS_REMOTE_DETECTION_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$cv = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$service = Get-Service -Name 'sshd' -ErrorAction SilentlyContinue
[ordered]@{
  platform = 'win32'
  arch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  productName = [string]$cv.ProductName
  displayVersion = [string]$cv.DisplayVersion
  buildNumber = [int]$cv.CurrentBuildNumber
  userProfile = [Environment]::GetFolderPath('UserProfile')
  sshdStatus = if ($service) { [string]$service.Status } else { 'Missing' }
} | ConvertTo-Json -Compress
`;

export function encodeWindowsPowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export function windowsPowerShellCommand(script: string): string {
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodeWindowsPowerShellCommand(script)}`;
}

export function parseWindowsRemoteDetection(raw: string): WindowsRemotePlatform {
  let value: unknown;
  try {
    value = JSON.parse(raw.trim());
  } catch (error) {
    throw new Error("Windows OpenSSH returned invalid platform metadata.", { cause: error });
  }
  if (!isRecord(value)) throw new Error("Windows OpenSSH returned invalid platform metadata.");
  const productName = typeof value.productName === "string" ? value.productName.trim() : "";
  const displayVersion = typeof value.displayVersion === "string" ? value.displayVersion.trim() : "";
  const buildNumber = typeof value.buildNumber === "number" ? value.buildNumber : Number(value.buildNumber);
  const userProfile = typeof value.userProfile === "string" ? value.userProfile.trim() : "";
  const archRaw = typeof value.arch === "string" ? value.arch.trim().toLowerCase() : "";
  const sshdStatus = typeof value.sshdStatus === "string" ? value.sshdStatus.trim().toLowerCase() : "";
  if (sshdStatus === "missing") {
    throw new Error("Windows OpenSSH Server is not installed. Install OpenSSH Server, start the sshd service, and allow it through Windows Firewall before reconnecting.");
  }
  if (productName.toLowerCase().includes("server")) {
    throw new RemoteRuntimeConnectError({
      kind: "unsupported_os",
      message: `Unsupported remote ${BRAND.NAME} service platform: ${productName}. Windows v1 supports Windows 10 22H2 and Windows 11 x64, not Windows Server.`,
      detail: productName,
    });
  }
  if (archRaw !== "x64" && archRaw !== "amd64") {
    throw new RemoteRuntimeConnectError({
      kind: "unsupported_os",
      message: `Unsupported remote ${BRAND.NAME} service architecture: ${archRaw || "unknown"}. Windows v1 supports x64 only; ARM64 and WSL are not supported.`,
      detail: archRaw || "unknown",
    });
  }
  if (!productName.toLowerCase().includes("windows") || !Number.isInteger(buildNumber) || buildNumber < 19045) {
    throw new RemoteRuntimeConnectError({
      kind: "unsupported_os",
      message: `Unsupported remote ${BRAND.NAME} service platform: ${productName || "Windows"} build ${Number.isFinite(buildNumber) ? buildNumber : "unknown"}. Windows v1 requires Windows 10 22H2 (build 19045) or Windows 11 x64.`,
      detail: `${productName || "Windows"} ${displayVersion} build ${Number.isFinite(buildNumber) ? buildNumber : "unknown"}`.trim(),
    });
  }
  if (!path.win32.isAbsolute(userProfile)) {
    throw new Error("Windows OpenSSH did not report an absolute user profile path.");
  }
  return {
    platform: "win32",
    arch: "x64",
    label: "win32-x64",
    productName,
    displayVersion,
    buildNumber,
    userProfile: path.win32.normalize(userProfile),
  };
}

async function detectRemotePlatform(client: Client): Promise<DetectedRemotePlatform> {
  const uname = await execSsh(client, "uname -sm");
  if (uname.code === 0 && !/(?:mingw|msys|cygwin|windows_nt)/iu.test(uname.stdout)) {
    return normalizeRemoteArch(uname.stdout.trim());
  }
  const windows = await execSsh(client, windowsPowerShellCommand(WINDOWS_REMOTE_DETECTION_SCRIPT));
  if (windows.code !== 0) {
    throw new Error(
      windows.stderr.trim()
      || "Unable to detect the remote platform. On Windows, install and start OpenSSH Server and ensure Windows PowerShell 5.1 is available to the SSH account.",
    );
  }
  return parseWindowsRemoteDetection(windows.stdout);
}

type RemoteRuntimeLayout = {
  channel: RemoteRuntimeChannel;
  homeDirName: ".ade" | ".ade-alpha";
  homeDirExpr: string;
  binDirExpr: string;
  binDirRelative: string;
  runtimeDirExpr: string;
  runtimeDirRelative: string;
  socketExpr: string;
  binaryExpr: string;
  binaryRelative: string;
  versionExpr: string;
  sha256Expr: string;
  agentSkillsDirExpr: string;
  agentSkillsSha256Expr: string;
  ptyHostWorkerExpr: string;
  ptyHostWorkerSha256Expr: string;
  /**
   * Where the remote brain finds the Mac Desktop driver: it walks up from its
   * own binary to `resources/native`, so beside `bin/ade` is the one place a
   * brain at `bin/ade` looks without any environment variable.
   */
  macDesktopDriverExpr: string;
  macDesktopDriverSha256Expr: string;
  /** The demo-video engine, beside the driver for the same reason. */
  adeMediaExpr: string;
  adeMediaSha256Expr: string;
  /** The simulator helper (iOS simulators, the phone viewer), beside the driver too. */
  simHelperExpr: string;
  simHelperSha256Expr: string;
};

function normalizeRemoteRuntimeChannel(value: unknown): RemoteRuntimeChannel {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return normalized === "alpha" ? normalized : null;
}

export function resolveRemoteRuntimeLayout(env: NodeJS.ProcessEnv = process.env): RemoteRuntimeLayout {
  const channel = normalizeRemoteRuntimeChannel(env.ADE_PACKAGE_CHANNEL);
  // Beta is an update track of the normal install and lives in the Stable home.
  // DAEX-WINDOW: the old home name, because the remote machine may run a
  // runtime from before the folder rename; on a new one it is the link to
  // `~/.daex`. Switch to `.daex` / `.daex-alpha` when the window ends.
  const homeDirName = channel === "alpha" ? ".ade-alpha" : ".ade";
  const homeDirExpr = `$HOME/${homeDirName}`;
  const binDirExpr = `${homeDirExpr}/bin`;
  const runtimeDirExpr = `${homeDirExpr}/runtime`;
  return {
    channel,
    homeDirName,
    homeDirExpr,
    binDirExpr,
    binDirRelative: `${homeDirName}/bin`,
    runtimeDirExpr,
    runtimeDirRelative: `${homeDirName}/runtime`,
    socketExpr: `${homeDirExpr}/sock/ade.sock`,
    binaryExpr: `${binDirExpr}/ade`,
    binaryRelative: `${homeDirName}/bin/ade`,
    versionExpr: `${binDirExpr}/ade.version`,
    sha256Expr: `${binDirExpr}/ade.sha256`,
    agentSkillsDirExpr: `${homeDirExpr}/agent-skills`,
    agentSkillsSha256Expr: `${homeDirExpr}/agent-skills.sha256`,
    ptyHostWorkerExpr: `${runtimeDirExpr}/ptyHostWorker.cjs`,
    ptyHostWorkerSha256Expr: `${runtimeDirExpr}/ptyHostWorker.cjs.sha256`,
    macDesktopDriverExpr: `${binDirExpr}/resources/native/ade-desktop-driver`,
    macDesktopDriverSha256Expr: `${binDirExpr}/resources/native/ade-desktop-driver.sha256`,
    adeMediaExpr: `${binDirExpr}/resources/native/ade-media`,
    adeMediaSha256Expr: `${binDirExpr}/resources/native/ade-media.sha256`,
    simHelperExpr: `${binDirExpr}/resources/native/ade-sim-helper`,
    simHelperSha256Expr: `${binDirExpr}/resources/native/ade-sim-helper.sha256`,
  };
}

export function resolveRemoteRuntimeLayoutCandidates(env: NodeJS.ProcessEnv = process.env): RemoteRuntimeLayout[] {
  const preferred = resolveRemoteRuntimeLayout(env);
  const candidateEnvs: NodeJS.ProcessEnv[] = [
    {},
    { ADE_PACKAGE_CHANNEL: "alpha" } as NodeJS.ProcessEnv,
  ];
  const candidates = [preferred, ...candidateEnvs.map((candidateEnv) => resolveRemoteRuntimeLayout(candidateEnv))];
  const seen = new Set<string>();
  return candidates.filter((layout) => {
    if (seen.has(layout.homeDirName)) return false;
    seen.add(layout.homeDirName);
    return true;
  });
}

/** Whether the runtime's environment forbids installing a login service (`ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1`). */
function remoteRuntimeServiceInstallDisabled(layout: RemoteRuntimeLayout, disableRuntimeServiceInstall: boolean | undefined): boolean {
  return Boolean(layout.channel || disableRuntimeServiceInstall);
}

export function buildRemoteRuntimeEnvironmentPrefix(args: {
  archLabel: string;
  nativeDepsReady: boolean;
  layout?: RemoteRuntimeLayout;
  disableRuntimeServiceInstall?: boolean;
  ptyHostWorkerReady?: boolean;
  ptyHostWorkerNodePath?: string | null;
  ptyHostWorkerCommandExpr?: string | null;
}): string {
  const layout = args.layout ?? resolveRemoteRuntimeLayout();
  const parts = [
    `ADE_HOME="${layout.homeDirExpr}"`,
    `PATH="${layout.binDirExpr}:$HOME/.local/bin:$HOME/.npm-global/bin${"${PATH:+:$PATH}"}"`,
    `ADE_DEFAULT_ROLE="cto"`,
  ];
  if (layout.channel) {
    parts.push(`ADE_PACKAGE_CHANNEL="${layout.channel}"`);
  }
  if (remoteRuntimeServiceInstallDisabled(layout, args.disableRuntimeServiceInstall)) {
    parts.push("ADE_DISABLE_RUNTIME_SERVICE_INSTALL=1");
  }
  if (args.nativeDepsReady) {
    parts.push(`NODE_PATH="${layout.runtimeDirExpr}/${args.archLabel}/node_modules${"${NODE_PATH:+:$NODE_PATH}"}"`);
  }
  if (args.ptyHostWorkerReady) {
    if (args.ptyHostWorkerNodePath) {
      parts.push(`ADE_PTY_HOST_WORKER_PATH="${layout.ptyHostWorkerExpr}"`);
      parts.push(`ADE_PTY_HOST_WORKER_NODE=${shellQuote(args.ptyHostWorkerNodePath)}`);
    } else if (args.ptyHostWorkerCommandExpr) {
      parts.push(`ADE_PTY_HOST_WORKER_COMMAND="${args.ptyHostWorkerCommandExpr}"`);
    }
  }
  return `${parts.join(" ")} `;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function bundledRuntimePath(resourcesPath: string, archLabel: string): string | null {
  const binaryName = bundledRuntimeBinaryFileName(archLabel);
  const candidates = [
    path.join(resourcesPath, "runtime", binaryName),
    path.join(resourcesPath, "app.asar.unpacked", "runtime", binaryName),
    path.resolve(process.cwd(), "resources", "runtime", binaryName),
  ];
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

function bundledNativeDepsPath(resourcesPath: string, archLabel: string): string | null {
  const archiveName = bundledRuntimeNativeArchiveFileName(archLabel);
  const candidates = [
    path.join(resourcesPath, "runtime", archiveName),
    path.join(resourcesPath, "app.asar.unpacked", "runtime", archiveName),
    path.resolve(process.cwd(), "resources", "runtime", archiveName),
  ];
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

/**
 * The runtime binary + native dependency archive to install on the remote.
 *
 * Desktop bundles carry only their own build's sidecar, so provisioning a
 * machine of a different platform/arch falls back to this release's published
 * assets (verified against its SHA256SUMS, cached per version). A remote that
 * already runs a usable ADE never blocks on that fetch; a first-time
 * provisioning that cannot get bytes does.
 */
export async function resolveBootstrapRuntimeSidecars(args: {
  resourcesPath: string;
  archLabel: string;
  appVersion: string;
  remoteRuntimeVersion: string | null;
  bundledBinary: string | null;
  sidecarDeps?: RemoteSidecarDeps;
}): Promise<{ binaryPath: string | null; nativeDepsPath: string | null }> {
  const bundledNativeDeps = bundledNativeDepsPath(args.resourcesPath, args.archLabel);
  if (args.bundledBinary) {
    return { binaryPath: args.bundledBinary, nativeDepsPath: bundledNativeDeps };
  }
  // The remote already runs exactly what this desktop would install. Skipping
  // here keeps steady-state reconnects entirely offline.
  if (args.remoteRuntimeVersion && args.remoteRuntimeVersion === args.appVersion) {
    return { binaryPath: null, nativeDepsPath: null };
  }
  try {
    const resolved = await resolveRemoteRuntimeSidecars({
      archLabel: args.archLabel,
      appVersion: args.appVersion,
      bundledBinaryPath: null,
      bundledNativeDepsPath: bundledNativeDeps,
    }, args.sidecarDeps);
    return { binaryPath: resolved.binaryPath, nativeDepsPath: resolved.nativeDepsPath };
  } catch (error) {
    const fetchError = error instanceof RemoteSidecarFetchError ? error : null;
    // Checksum failures are never survivable: refuse rather than install bytes
    // that do not match what the release published.
    const survivable = fetchError !== null
      && fetchError.kind !== "checksum"
      && (fetchError.kind === "unavailable" || Boolean(args.remoteRuntimeVersion));
    if (!survivable) throw error;
    console.warn("remote_runtime.sidecar_fetch_failed", {
      arch: args.archLabel,
      appVersion: args.appVersion,
      kind: fetchError.kind,
      url: fetchError.url,
      detail: fetchError.message,
    });
    return { binaryPath: null, nativeDepsPath: null };
  }
}

function bundledPtyHostWorkerPath(resourcesPath: string, localBinaryPath: string | null): string | null {
  const candidates = [
    path.join(resourcesPath, "ade-cli", "ptyHostWorker.cjs"),
    path.join(resourcesPath, "app.asar.unpacked", "ade-cli", "ptyHostWorker.cjs"),
  ];
  if (localBinaryPath) {
    const localBinaryDir = path.dirname(localBinaryPath);
    const desktopRuntimeDir = path.resolve(process.cwd(), "resources", "runtime");
    const repoRuntimeDir = path.resolve(process.cwd(), "apps", "desktop", "resources", "runtime");
    if (localBinaryDir === desktopRuntimeDir) {
      candidates.push(path.resolve(process.cwd(), "../ade-cli/dist/ptyHostWorker.cjs"));
    }
    if (localBinaryDir === repoRuntimeDir) {
      candidates.push(path.resolve(process.cwd(), "apps/ade-cli/dist/ptyHostWorker.cjs"));
    }
  }
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

/**
 * A native macOS helper this app ships (`ade-desktop-driver`, `ade-media`,
 * `ade-sim-helper`),
 * from the same resources directory as the runtime binary it uploads
 * (`<resources>/runtime/<binary>` beside `<resources>/native/<name>`). Both are
 * universal macOS binaries, so one file serves an arm64 or x64 Mac.
 */
function bundledNativeHelperPath(resourcesPath: string, localBinaryPath: string | null, name: string): string | null {
  const candidates = [path.join(resourcesPath, "native", name)];
  if (localBinaryPath) {
    candidates.push(path.join(path.dirname(path.dirname(localBinaryPath)), "native", name));
  }
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

function bundledAgentSkillsPath(resourcesPath: string, localBinaryPath: string | null): string | null {
  const candidates = [
    path.join(resourcesPath, "agent-skills"),
    path.join(resourcesPath, "app.asar.unpacked", "agent-skills"),
  ];
  if (localBinaryPath) {
    candidates.push(path.resolve(path.dirname(localBinaryPath), "..", "agent-skills"));
  }
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isDirectory();
    } catch {
      return false;
    }
  }) ?? null;
}

type LocalArtifactHashCacheEntry = {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  sha256: string;
};

const localArtifactHashCache = new Map<string, LocalArtifactHashCacheEntry>();

function hashLocalFile(localPath: string): string {
  const stat = fs.statSync(localPath);
  const cached = localArtifactHashCache.get(localPath);
  if (
    cached &&
    cached.size === stat.size &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs
  ) {
    return cached.sha256;
  }
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(localPath)).digest("hex");
  localArtifactHashCache.set(localPath, {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    sha256,
  });
  return sha256;
}

function hashRuntimeBinary(localPath: string): string {
  return hashLocalFile(localPath);
}

function fileSizeBytes(localPath: string): number {
  return fs.statSync(localPath).size;
}

type LocalAgentSkillFile = {
  localPath: string;
  relativePath: string;
  sha256: string;
};

function listLocalAgentSkillFiles(root: string): LocalAgentSkillFile[] {
  const files: LocalAgentSkillFile[] = [];
  const visit = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((left, right) => compareTextInsensitive(left.name, right.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        files.push({
          localPath: fullPath,
          relativePath: path.relative(root, fullPath).split(path.sep).join("/"),
          sha256: hashLocalFile(fullPath),
        });
      }
    }
  };
  visit(root);
  return files.sort((left, right) => compareTextInsensitive(left.relativePath, right.relativePath));
}

function hashAgentSkillsDirectory(files: readonly LocalAgentSkillFile[]): string {
  const hash = crypto.createHash("sha256");
  for (const file of files) {
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(file.sha256);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function shellPathSegment(segment: string): string {
  return /^[A-Za-z0-9._-]+$/.test(segment) ? segment : shellQuote(segment);
}

function remoteChildExpr(rootExpr: string, relativePath: string): string {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean).map(shellPathSegment);
  return [rootExpr.replace(/\/+$/, ""), ...parts].join("/");
}

function remoteUploadTempSuffix(): string {
  return `upload-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.tmp`;
}

function remoteUploadAppendCommand(remoteFileExpr: string): string {
  return [
    "umask 077",
    `cat >> ${remoteFileExpr} & ade_upload_pid=$!`,
    `( sleep ${REMOTE_ARTIFACT_UPLOAD_WATCHDOG_SECONDS}; kill "$ade_upload_pid" >/dev/null 2>&1 ) & ade_upload_watchdog=$!`,
    "wait \"$ade_upload_pid\"",
    "ade_upload_status=$?",
    "kill \"$ade_upload_watchdog\" >/dev/null 2>&1 || true",
    "wait \"$ade_upload_watchdog\" 2>/dev/null || true",
    "exit \"$ade_upload_status\"",
  ].join("; ");
}

async function execSshOrThrow(client: Client, command: string, fallback: string): Promise<void> {
  const result = await execSsh(client, command);
  if (result.code === 0) return;
  throw new Error(result.stderr.trim() || result.stdout.trim() || fallback);
}

async function resolveRemoteUploadPath(client: Client, remoteFileExpr: string): Promise<string> {
  const result = await execSsh(client, `printf '%s' ${remoteFileExpr}`);
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `Unable to resolve remote ${BRAND.NAME} service artifact path.`);
  }
  const remotePath = result.stdout.trim();
  if (!remotePath) {
    throw new Error(`Remote ${BRAND.NAME} service artifact path resolved to an empty value.`);
  }
  return remotePath;
}

function openSftp(client: Client): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(sftp);
    });
  });
}

async function uploadSftpFile(
  client: Client,
  localPath: string,
  remoteFileExpr: string,
  totalBytes: number,
): Promise<void> {
  const remotePath = await resolveRemoteUploadPath(client, remoteFileExpr);
  await uploadSftpResolvedFile(client, localPath, remotePath, totalBytes);
}

async function uploadSftpResolvedFile(
  client: Client,
  localPath: string,
  remotePath: string,
  totalBytes: number,
): Promise<void> {
  const sftp = await openSftp(client);
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let transferredBytes = 0;
      let timeout: NodeJS.Timeout | null = null;
      let idleTimeout: NodeJS.Timeout | null = null;

      const uploadProgressSuffix = (): string =>
        transferredBytes > 0 ? ` after ${transferredBytes} transferred bytes` : "";

      const clearTimers = (): void => {
        if (timeout) {
          clearTimeout(timeout);
          timeout = null;
        }
        if (idleTimeout) {
          clearTimeout(idleTimeout);
          idleTimeout = null;
        }
      };

      const closeSftp = (destroy: boolean): void => {
        try {
          if (destroy) sftp.destroy();
          else sftp.end();
        } catch {}
      };

      const settle = (error?: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (error) {
          closeSftp(true);
          reject(error);
          return;
        }
        resolve();
      };

      const resetIdleTimer = (): void => {
        if (idleTimeout) clearTimeout(idleTimeout);
        idleTimeout = setTimeout(() => {
          settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact with SFTP: no transfer progress for ${REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
        }, REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS);
        idleTimeout.unref?.();
      };

      timeout = setTimeout(() => {
        settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact with SFTP after ${REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
      }, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
      timeout.unref?.();
      resetIdleTimer();

      sftp.fastPut(localPath, remotePath, {
        concurrency: 4,
        chunkSize: 256 * 1024,
        fileSize: totalBytes,
        mode: 0o600,
        step: (total) => {
          transferredBytes = total;
          resetIdleTimer();
        },
      }, (error) => {
        if (error) {
          settle(new Error(`Unable to upload ${BRAND.NAME} service artifact with SFTP${uploadProgressSuffix()}: ${error.message}`));
          return;
        }
        settle(null);
      });
    });
  } finally {
    try {
      sftp.end();
    } catch {}
  }
}

function remoteSha256Expr(fileExpr: string): string {
  return `(command -v shasum >/dev/null 2>&1 && shasum -a 256 ${fileExpr} || sha256sum ${fileExpr}) | awk '{print $1}'`;
}

function remoteFileMatchesCommand(fileExpr: string, expectedSize: number, expectedSha256: string): string {
  return [
    `test "$(wc -c < ${fileExpr} | tr -d '[:space:]')" = ${shellQuote(String(expectedSize))}`,
    `test "$(${remoteSha256Expr(fileExpr)})" = ${shellQuote(expectedSha256)}`,
  ].join(" && ");
}

const REMOTE_PREFLIGHT_MARKER_PREFIX = "__ade_remote_preflight_";

function remotePreflightSection(field: string, command: string): string {
  return `printf '\\n${REMOTE_PREFLIGHT_MARKER_PREFIX}${field}__\\n'; ${command}`;
}

function parseRemotePreflightSections(stdout: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const pattern = /^__ade_remote_preflight_([a-z0-9_]+)__$/gm;
  const matches = Array.from(stdout.matchAll(pattern));
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]!;
    const field = match[1]!;
    const start = match.index! + match[0].length;
    const end = matches[index + 1]?.index ?? stdout.length;
    sections[field] = stdout.slice(start, end).replace(/^\r?\n/u, "").trim();
  }
  return sections;
}

async function readRemoteRuntimeIdentity(
  client: Client,
  layout: RemoteRuntimeLayout,
): Promise<{
  markerVersion: string | null;
  executableVersion: string | null;
  remoteBinarySha256: string | null;
}> {
  const result = await execSsh(client, [
    remotePreflightSection("marker_version", `cat ${layout.versionExpr} 2>/dev/null || true`),
    remotePreflightSection("marker_sha256", `cat ${layout.sha256Expr} 2>/dev/null || true`),
    remotePreflightSection("executable_version", `test -x ${layout.binaryExpr} && ${layout.binaryExpr} --version 2>/dev/null || true`),
  ].join("; "));
  const sections = parseRemotePreflightSections(result.stdout);
  return {
    markerVersion: normalizeRuntimeVersion(sections.marker_version ?? ""),
    executableVersion: normalizeRuntimeVersion(sections.executable_version ?? ""),
    remoteBinarySha256: sections.marker_sha256 || null,
  };
}

async function readRemoteRuntimeSupportStatus(args: {
  client: Client;
  layout: RemoteRuntimeLayout;
  archLabel: string;
  appVersion: string;
  checkNativeDeps: boolean;
  checkPtyHostWorker: boolean;
  localPtyHostWorkerSha256: string | null;
  /** Only for a macOS remote; null skips the check. */
  localMacDesktopDriverSha256?: string | null;
  /** Only for a macOS remote; null skips the check. */
  localAdeMediaSha256?: string | null;
  /** Only for a macOS remote; null skips the check. */
  localSimHelperSha256?: string | null;
}): Promise<{
  nativeDepsReady: boolean;
  nodePath: string | null;
  ptyHostWorkerReady: boolean;
  macDesktopDriverReady: boolean;
  adeMediaReady: boolean;
  simHelperReady: boolean;
}> {
  const sections = [
    remotePreflightSection("node_path", "command -v node || true"),
  ];
  if (args.checkNativeDeps) {
    sections.push(remotePreflightSection("native_deps_ready", [
      `test -d ${args.layout.runtimeDirExpr}/${args.archLabel}/node_modules`,
      `test "$(cat ${args.layout.runtimeDirExpr}/${args.archLabel}/.ade-version 2>/dev/null)" = ${shellQuote(args.appVersion)}`,
      "echo ok",
    ].join(" && ") + " || true"));
  }
  if (args.checkPtyHostWorker && args.localPtyHostWorkerSha256) {
    sections.push(remotePreflightSection("pty_host_worker_ready", [
      `test -f ${args.layout.ptyHostWorkerExpr}`,
      `test "$(cat ${args.layout.ptyHostWorkerSha256Expr} 2>/dev/null)" = ${shellQuote(args.localPtyHostWorkerSha256)}`,
      "echo ok",
    ].join(" && ") + " || true"));
  }
  if (args.localMacDesktopDriverSha256) {
    sections.push(remotePreflightSection("mac_desktop_driver_ready", [
      `test -x ${args.layout.macDesktopDriverExpr}`,
      `test "$(cat ${args.layout.macDesktopDriverSha256Expr} 2>/dev/null)" = ${shellQuote(args.localMacDesktopDriverSha256)}`,
      "echo ok",
    ].join(" && ") + " || true"));
  }
  if (args.localAdeMediaSha256) {
    sections.push(remotePreflightSection("ade_media_ready", [
      `test -x ${args.layout.adeMediaExpr}`,
      `test "$(cat ${args.layout.adeMediaSha256Expr} 2>/dev/null)" = ${shellQuote(args.localAdeMediaSha256)}`,
      "echo ok",
    ].join(" && ") + " || true"));
  }
  if (args.localSimHelperSha256) {
    sections.push(remotePreflightSection("sim_helper_ready", [
      `test -x ${args.layout.simHelperExpr}`,
      `test "$(cat ${args.layout.simHelperSha256Expr} 2>/dev/null)" = ${shellQuote(args.localSimHelperSha256)}`,
      "echo ok",
    ].join(" && ") + " || true"));
  }
  const result = await execSsh(args.client, sections.join("; "));
  const parsed = parseRemotePreflightSections(result.stdout);
  const nodePath = parsed.node_path?.split(/\r?\n/u)[0]?.trim() || null;
  return {
    nativeDepsReady: parsed.native_deps_ready === "ok",
    nodePath,
    ptyHostWorkerReady: parsed.pty_host_worker_ready === "ok",
    macDesktopDriverReady: parsed.mac_desktop_driver_ready === "ok",
    adeMediaReady: parsed.ade_media_ready === "ok",
    simHelperReady: parsed.sim_helper_ready === "ok",
  };
}

type RemoteInstallDiskSpace = {
  freeBytes: number;
  requiredBytes: number;
};

const REMOTE_INSTALL_MARGIN_BYTES = 64 * 1024 * 1024;

function formatInstallMegabytes(bytes: number): string {
  return `${Math.max(0, Math.round(bytes / (1024 * 1024)))} MB`;
}

function diskFullConnectError(args: {
  detail: string;
  diskSpace?: RemoteInstallDiskSpace | null;
  cause?: unknown;
}): RemoteRuntimeConnectError {
  const space = args.diskSpace;
  const message = space
    ? `The remote machine is out of disk space (${formatInstallMegabytes(space.freeBytes)} free; ${BRAND.NAME} needs about ${formatInstallMegabytes(space.requiredBytes)} to install its runtime). Free up space and try again.`
    : "The remote machine is out of disk space. Free up space and try again.";
  return new RemoteRuntimeConnectError({
    kind: "disk_full",
    message,
    detail: args.detail,
    ...(space
      ? { freeBytes: space.freeBytes, requiredBytes: space.requiredBytes }
      : {}),
  }, args.cause);
}

function isDiskFullError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    if (typeof current === "object") {
      const record = current as {
        code?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      if (record.code === "ENOSPC") return true;
      if (
        typeof record.message === "string" &&
        /\bENOSPC\b|No space left on device/i.test(record.message)
      ) {
        return true;
      }
      current = record.cause;
      continue;
    }
    if (/\bENOSPC\b|No space left on device/i.test(String(current))) {
      return true;
    }
    break;
  }
  return false;
}

/**
 * The SSH server's refusal, in words a person can act on. Expected: it is the
 * server's configuration or limits, not a defect in ADE.
 */
function sshCommandRefusedConnectError(error: unknown, step: string): RemoteRuntimeConnectError {
  const raw = error instanceof Error ? error.message : String(error);
  return markExpected(new RemoteRuntimeConnectError({
    kind: "generic",
    message:
      `${BRAND.NAME} signed in over SSH, but the SSH server refused to run a command while ${BRAND.NAME} was ${step}. `
      + "The server may limit how many commands one connection can run (sshd MaxSessions), "
      + "restrict this account to a fixed command or shell, or be unable to start new processes for it. "
      + "Check that you can run a command with `ssh <user>@<host> true`, then press Try again.",
    detail: `While ${step}: ${raw}`,
  }, error), "environment");
}

function normalizeBootstrapConnectError(
  error: unknown,
  diskSpace: RemoteInstallDiskSpace | null,
  step: string,
): unknown {
  if (error instanceof RemoteRuntimeConnectError) return error;
  if (isSshCommandRefusedError(error)) return sshCommandRefusedConnectError(error, step);
  if (!isDiskFullError(error)) return error;
  return diskFullConnectError({
    detail: error instanceof Error ? error.message : String(error),
    diskSpace,
    cause: error,
  });
}

function parseAvailableDiskKilobytes(stdout: string): number | null {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const fields = lines[index]!.split(/\s+/u);
    if (fields.length < 6) continue;
    const availableKb = Number.parseInt(fields[3]!, 10);
    if (Number.isSafeInteger(availableKb) && availableKb >= 0) {
      return availableKb;
    }
  }
  return null;
}

async function preflightRemoteInstallDiskSpace(args: {
  client: Client;
  layout: RemoteRuntimeLayout;
  binaryBytes: number;
  nativeArchiveBytes: number;
}): Promise<RemoteInstallDiskSpace | null> {
  const requiredBytes =
    args.binaryBytes + args.nativeArchiveBytes * 3 + REMOTE_INSTALL_MARGIN_BYTES;
  try {
    const result = await execSsh(
      args.client,
      `mkdir -p ${args.layout.homeDirExpr} && df -kP ${args.layout.homeDirExpr}`,
    );
    if (result.code !== 0) {
      console.warn("remote_runtime.disk_preflight_failed", {
        detail: result.stderr.trim() || result.stdout.trim(),
      });
      return null;
    }
    const availableKb = parseAvailableDiskKilobytes(result.stdout);
    if (availableKb == null) {
      console.warn("remote_runtime.disk_preflight_unparsable", {
        output: result.stdout.slice(0, 500),
      });
      return null;
    }
    const diskSpace = {
      freeBytes: availableKb * 1024,
      requiredBytes,
    };
    if (diskSpace.freeBytes < diskSpace.requiredBytes) {
      throw diskFullConnectError({
        detail: `Remote disk preflight reported ${diskSpace.freeBytes} bytes free and ${diskSpace.requiredBytes} bytes required.`,
        diskSpace,
      });
    }
    return diskSpace;
  } catch (error) {
    if (error instanceof RemoteRuntimeConnectError) throw error;
    console.warn("remote_runtime.disk_preflight_failed", {
      detail: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

const REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS = 10 * 60_000;
const REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS = 45_000;
const REMOTE_ARTIFACT_UPLOAD_WATCHDOG_SECONDS = Math.ceil(
  REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS / 1000,
) + 30;
const REMOTE_ARTIFACT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
const REMOTE_ARTIFACT_UPLOAD_NO_PROGRESS_RETRIES = 2;

export function formatOpenSshSpawnError(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && "code" in error
    ? String((error as NodeJS.ErrnoException).code ?? "")
    : "";
  if (platform === "win32" && (code === "ENOENT" || /spawn\s+ssh\s+enoent/i.test(message))) {
    return [
      "Windows OpenSSH Client is unavailable.",
      "Install it from Settings > System > Optional Features > OpenSSH Client",
      `or run \`Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0\` in an elevated PowerShell window, then restart ${BRAND.NAME}.`,
    ].join(" ");
  }
  return `SSH upload process failed: ${message}`;
}

function openSshArgsForRoute(
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  remoteCommand: string,
): string[] {
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
  ];
  const knownHostsPath = connectedConfig?.knownHostsPath?.trim();
  if (knownHostsPath) {
    args.push(
      "-o",
      `UserKnownHostsFile=${knownHostsPath}`,
      "-o",
      "GlobalKnownHostsFile=/dev/null",
    );
  }
  const identityFile =
    connectedConfig?.identityFile?.trim() || target.sshKeyPath?.trim();
  if (identityFile) args.push("-i", identityFile);
  const port = connectedConfig?.port ?? route.port ?? target.port;
  if (port) args.push("-p", String(port));
  const user = connectedConfig?.username?.trim() || target.sshUser?.trim();
  const host = connectedConfig?.host?.trim() || route.hostname;
  args.push(user ? `${user}@${host}` : host);
  args.push(remoteCommand);
  return args;
}

async function writeTemporaryUploadChunk(chunk: Buffer): Promise<{ path: string; remove: () => Promise<void> }> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ade-remote-upload-"));
  const filePath = path.join(dir, "chunk.bin");
  await fs.promises.writeFile(filePath, chunk, { mode: 0o600 });
  return {
    path: filePath,
    remove: () => fs.promises.rm(dir, { recursive: true, force: true }),
  };
}

async function uploadSshChunk(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  remoteFileExpr: string,
  chunk: Buffer,
  committedBytes: number,
): Promise<void> {
  try {
    await uploadSshChunkViaConnectedClient(client, remoteFileExpr, chunk, committedBytes);
    return;
  } catch (error) {
    if ((error as { wroteToChannel?: boolean }).wroteToChannel) {
      throw error;
    }
    try {
      await uploadSshChunkViaOpenSsh(target, route, connectedConfig, remoteFileExpr, chunk, committedBytes);
    } catch (fallbackError) {
      const primaryMessage = error instanceof Error ? error.message : String(error);
      const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      throw new Error(`Unable to upload ${BRAND.NAME} service artifact over the existing SSH session: ${primaryMessage}; OpenSSH fallback failed: ${fallbackMessage}`);
    }
  }
}

async function uploadSshChunkViaConnectedClient(
  client: Client,
  remoteFileExpr: string,
  chunk: Buffer,
  committedBytes: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let wroteToChannel = false;
    let stderr = "";
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
    let timeout: NodeJS.Timeout | null = null;
    let idleTimeout: NodeJS.Timeout | null = null;
    let channelRef: { close?: () => void; destroy?: () => void } | null = null;

    const uploadProgressSuffix = (): string =>
      committedBytes > 0 ? ` after ${committedBytes} committed bytes` : "";

    const markError = (error: Error): Error => {
      (error as Error & { wroteToChannel?: boolean }).wroteToChannel = wroteToChannel;
      return error;
    };

    const clearTimers = (): void => {
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      if (idleTimeout) {
        clearTimeout(idleTimeout);
        idleTimeout = null;
      }
    };

    const closeChannel = (): void => {
      try {
        channelRef?.close?.();
      } catch {}
      try {
        channelRef?.destroy?.();
      } catch {}
    };

    const settle = (error?: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (error) {
        closeChannel();
        reject(markError(error));
        return;
      }
      resolve();
    };

    const resetIdleTimer = (): void => {
      if (idleTimeout) clearTimeout(idleTimeout);
      idleTimeout = setTimeout(() => {
        settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact: no remote chunk completion for ${REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
      }, REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS);
      idleTimeout.unref?.();
    };

    timeout = setTimeout(() => {
      settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact after ${REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
    }, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
    timeout.unref?.();
    resetIdleTimer();

    client.exec(remoteUploadAppendCommand(remoteFileExpr), (error, channel) => {
      if (error) {
        settle(new Error(`SSH upload channel failed${uploadProgressSuffix()}: ${error.message}`));
        return;
      }
      channelRef = channel as unknown as { close?: () => void; destroy?: () => void };
      channel.resume();
      channel.stderr?.on("data", (data: Buffer | string) => {
        stderr += data.toString();
      });
      channel.on("exit", (code: number | null, signal: string | null) => {
        exitCode = typeof code === "number" ? code : null;
        exitSignal = signal ?? null;
      });
      channel.on("error", (channelError: Error) => {
        settle(new Error(`SSH upload channel failed${uploadProgressSuffix()}: ${channelError.message}`));
      });
      channel.on("close", () => {
        if (exitCode && exitCode !== 0) {
          const detail = stderr.trim() || `remote command exited with code ${exitCode}`;
          settle(new Error(`Unable to upload ${BRAND.NAME} service artifact: ${detail}`));
          return;
        }
        if (exitSignal) {
          const detail = stderr.trim() || `remote command exited with signal ${exitSignal}`;
          settle(new Error(`Unable to upload ${BRAND.NAME} service artifact: ${detail}`));
          return;
        }
        settle(null);
      });
      const finishWrite = (): void => {
        try {
          channel.end();
        } catch (writeError) {
          settle(new Error(`SSH upload channel failed${uploadProgressSuffix()}: ${writeError instanceof Error ? writeError.message : String(writeError)}`));
        }
      };
      wroteToChannel = true;
      if (!channel.write(chunk)) {
        channel.once("drain", finishWrite);
      } else {
        finishWrite();
      }
    });
  });
}

async function uploadSshChunkViaOpenSsh(
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  remoteFileExpr: string,
  chunk: Buffer,
  committedBytes: number,
): Promise<void> {
  const chunkFile = await writeTemporaryUploadChunk(chunk);
  const chunkHandle = await fs.promises.open(chunkFile.path, "r");
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const child = spawn("ssh", openSshArgsForRoute(target, route, connectedConfig, remoteUploadAppendCommand(remoteFileExpr)), {
        stdio: [chunkHandle.fd, "ignore", "pipe"],
        windowsHide: true,
      });
      let stderr = "";
      let timeout: NodeJS.Timeout | null = null;
      let idleTimeout: NodeJS.Timeout | null = null;

      const uploadProgressSuffix = (): string =>
        committedBytes > 0 ? ` after ${committedBytes} committed bytes` : "";

      const clearTimers = (): void => {
        if (timeout) {
          clearTimeout(timeout);
          timeout = null;
        }
        if (idleTimeout) {
          clearTimeout(idleTimeout);
          idleTimeout = null;
        }
      };

      const resetIdleTimer = (): void => {
        if (idleTimeout) clearTimeout(idleTimeout);
        idleTimeout = setTimeout(() => {
          settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact: no remote chunk completion for ${REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
        }, REMOTE_ARTIFACT_UPLOAD_IDLE_TIMEOUT_MS);
        idleTimeout.unref?.();
      };

      const settle = (error?: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (error) {
          try { child.kill("SIGKILL"); } catch {}
          reject(error);
          return;
        }
        resolve();
      };

      timeout = setTimeout(() => {
        settle(new Error(`Timed out uploading ${BRAND.NAME} service artifact after ${REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS}ms${uploadProgressSuffix()}.`));
      }, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
      timeout.unref?.();
      resetIdleTimer();

      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });
      child.on("error", (error) => {
        settle(new Error(`${formatOpenSshSpawnError(error)}${uploadProgressSuffix()}`));
      });
      child.on("close", (code, signal) => {
        if (code && code !== 0) {
          const detail = stderr.trim() || `ssh exited with code ${code}`;
          settle(new Error(`Unable to upload ${BRAND.NAME} service artifact: ${detail}`));
          return;
        }
        if (signal) {
          const detail = stderr.trim() || `ssh exited with signal ${signal}`;
          settle(new Error(`Unable to upload ${BRAND.NAME} service artifact: ${detail}`));
          return;
        }
        settle(null);
      });
    });
  } finally {
    await chunkHandle.close().catch(() => undefined);
    await chunkFile.remove();
  }
}

async function uploadSshFileInChunks(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  localPath: string,
  remoteFileExpr: string,
  totalBytes: number,
): Promise<void> {
  const readRemoteBytes = async (): Promise<number> => {
    const result = await execSsh(client, `wc -c < ${remoteFileExpr} | tr -d '[:space:]'`);
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || `Unable to read remote ${BRAND.NAME} service artifact upload size.`);
    }
    const value = Number.parseInt(result.stdout.trim(), 10);
    if (!Number.isFinite(value) || value < 0 || value > totalBytes) {
      throw new Error(`Remote ${BRAND.NAME} service artifact upload reported invalid size ${result.stdout.trim() || "<empty>"}.`);
    }
    return value;
  };
  const file = await fs.promises.open(localPath, "r");
  try {
    const buffer = Buffer.allocUnsafe(REMOTE_ARTIFACT_UPLOAD_CHUNK_BYTES);
    let committedBytes = 0;
    let noProgressRetries = 0;
    while (committedBytes < totalBytes) {
      const targetBytes = Math.min(REMOTE_ARTIFACT_UPLOAD_CHUNK_BYTES, totalBytes - committedBytes);
      const { bytesRead } = await file.read(buffer, 0, targetBytes, committedBytes);
      if (bytesRead <= 0) {
        throw new Error(`Unable to read ${BRAND.NAME} service artifact after ${committedBytes} bytes.`);
      }
      try {
        await uploadSshChunk(client, target, route, connectedConfig, remoteFileExpr, buffer.subarray(0, bytesRead), committedBytes);
      } catch (error) {
        const remoteBytes = await readRemoteBytes();
        if (remoteBytes > committedBytes) {
          committedBytes = remoteBytes;
          noProgressRetries = 0;
          continue;
        }
        noProgressRetries += 1;
        if (noProgressRetries <= REMOTE_ARTIFACT_UPLOAD_NO_PROGRESS_RETRIES) {
          continue;
        }
        throw error;
      }
      const remoteBytes = committedBytes + bytesRead;
      const actualRemoteBytes = await readRemoteBytes();
      if (actualRemoteBytes !== remoteBytes) {
        if (actualRemoteBytes > committedBytes) {
          committedBytes = actualRemoteBytes;
          noProgressRetries = 0;
          continue;
        }
        throw new Error(`Uploaded ${BRAND.NAME} service artifact stopped at ${actualRemoteBytes} bytes.`);
      }
      committedBytes = remoteBytes;
      noProgressRetries = 0;
    }
  } finally {
    await file.close();
  }
}

async function uploadSshFile(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  localPath: string,
  remoteFileExpr: string,
): Promise<void> {
  const totalBytes = fileSizeBytes(localPath);
  const prepareRemoteFile = async (): Promise<void> => {
    await execSshOrThrow(
      client,
      `rm -f ${remoteFileExpr} && umask 077 && : > ${remoteFileExpr} && chmod 600 ${remoteFileExpr}`,
      `Unable to prepare remote ${BRAND.NAME} service artifact upload.`,
    );
  };

  await prepareRemoteFile();
  try {
    await uploadSftpFile(client, localPath, remoteFileExpr, totalBytes);
    return;
  } catch (sftpError) {
    await prepareRemoteFile();
    try {
      await uploadSshFileInChunks(client, target, route, connectedConfig, localPath, remoteFileExpr, totalBytes);
    } catch (streamError) {
      const sftpMessage = sftpError instanceof Error ? sftpError.message : String(sftpError);
      const streamMessage = streamError instanceof Error ? streamError.message : String(streamError);
      throw new Error(`Unable to upload ${BRAND.NAME} service artifact with SFTP: ${sftpMessage}; SSH stream fallback failed: ${streamMessage}`);
    }
  }
}

async function uploadRuntimeBinary(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  layout: RemoteRuntimeLayout,
  localPath: string,
  appVersion: string,
  localBinarySha256: string,
): Promise<void> {
  const tempSuffix = remoteUploadTempSuffix();
  const tempExpr = `${layout.binaryExpr}.${tempSuffix}`;
  await execSshOrThrow(
    client,
    `mkdir -p ${layout.binDirExpr} && chmod 700 ${layout.binDirExpr}`,
    `Unable to create the remote ${BRAND.NAME} service directory.`,
  );
  try {
    await uploadSshFile(client, target, route, connectedConfig, localPath, tempExpr);
    await execSshOrThrow(client, [
      remoteFileMatchesCommand(tempExpr, fileSizeBytes(localPath), localBinarySha256),
      `chmod +x ${tempExpr}`,
      `mv -f ${tempExpr} ${layout.binaryExpr}`,
      `printf '%s\\n' ${shellQuote(appVersion)} > ${layout.versionExpr}`,
      `printf '%s\\n' ${shellQuote(localBinarySha256)} > ${layout.sha256Expr}`,
      `chmod 600 ${layout.versionExpr}`,
      `chmod 600 ${layout.sha256Expr}`,
    ].join(" && "), `Uploaded ${BRAND.NAME} service did not pass size and checksum verification.`);
  } catch (error) {
    await execSsh(client, `rm -f ${tempExpr}`).catch(() => undefined);
    throw error;
  }
}

async function uploadNativeDepsBundle(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  layout: RemoteRuntimeLayout,
  archLabel: string,
  localPath: string,
  appVersion: string,
): Promise<void> {
  const localSha256 = hashRuntimeBinary(localPath);
  const remoteArchiveExpr = `${layout.runtimeDirExpr}/ade-${archLabel}.native.tar.gz`;
  const tempSuffix = remoteUploadTempSuffix();
  const tempExpr = `${remoteArchiveExpr}.${tempSuffix}`;
  await execSshOrThrow(
    client,
    `mkdir -p ${layout.runtimeDirExpr}`,
    `Unable to create the remote ${BRAND.NAME} native dependency directory.`,
  );
  try {
    await uploadSshFile(client, target, route, connectedConfig, localPath, tempExpr);
  } catch (error) {
    await execSsh(client, `rm -f ${tempExpr}`).catch(() => undefined);
    throw error;
  }
  try {
    const extract = await execSsh(
      client,
      [
        remoteFileMatchesCommand(tempExpr, fileSizeBytes(localPath), localSha256),
        `mv -f ${tempExpr} ${remoteArchiveExpr}`,
        `rm -rf ${layout.runtimeDirExpr}/${archLabel}`,
        `mkdir -p ${layout.runtimeDirExpr}/${archLabel}`,
        `tar -xzf ${remoteArchiveExpr} -C ${layout.runtimeDirExpr}/${archLabel}`,
        `printf '%s\\n' ${shellQuote(appVersion)} > ${layout.runtimeDirExpr}/${archLabel}/.ade-version`,
      ].join(" && "),
      { timeoutMs: REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS },
    );
    if (extract.code !== 0) {
      throw new Error(extract.stderr.trim() || `Unable to unpack ${BRAND.NAME} service native dependencies on the remote machine.`);
    }
  } catch (error) {
    await execSsh(
      client,
      `rm -f ${tempExpr} ${remoteArchiveExpr}; rm -rf ${layout.runtimeDirExpr}/${archLabel}`,
      { timeoutMs: 30_000 },
    ).catch(() => undefined);
    throw error;
  }
}

async function uploadBundledAgentSkills(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  layout: RemoteRuntimeLayout,
  localRoot: string,
): Promise<void> {
  const files = listLocalAgentSkillFiles(localRoot);
  const directorySha256 = hashAgentSkillsDirectory(files);
  const remoteStatus = await execSsh(
    client,
    `test -d ${layout.agentSkillsDirExpr} && test "$(cat ${layout.agentSkillsSha256Expr} 2>/dev/null)" = ${shellQuote(directorySha256)} && echo ok || true`,
  );
  if (remoteStatus.stdout.trim() === "ok") return;

  const stagingExpr = `${layout.agentSkillsDirExpr}.${remoteUploadTempSuffix()}`;
  try {
    await execSshOrThrow(
      client,
      `rm -rf ${stagingExpr} && mkdir -p ${stagingExpr}`,
      `Unable to prepare remote ${BRAND.NAME} agent skills upload.`,
    );
    const createdDirs = new Set<string>([""]);
    for (const file of files) {
      const relativeDir = path.posix.dirname(file.relativePath);
      if (relativeDir !== "." && !createdDirs.has(relativeDir)) {
        await execSshOrThrow(
          client,
          `mkdir -p ${remoteChildExpr(stagingExpr, relativeDir)}`,
          `Unable to create remote ${BRAND.NAME} agent skills directory.`,
        );
        createdDirs.add(relativeDir);
      }
      const remoteFileExpr = remoteChildExpr(stagingExpr, file.relativePath);
      const tempExpr = `${remoteFileExpr}.${remoteUploadTempSuffix()}`;
      try {
        await uploadSshFile(client, target, route, connectedConfig, file.localPath, tempExpr);
        await execSshOrThrow(
          client,
          [
            remoteFileMatchesCommand(tempExpr, fileSizeBytes(file.localPath), file.sha256),
            `mv -f ${tempExpr} ${remoteFileExpr}`,
          ].join(" && "),
          `Uploaded ${BRAND.NAME} agent skill did not pass size and checksum verification.`,
        );
      } catch (error) {
        await execSsh(client, `rm -f ${tempExpr}`).catch(() => undefined);
        throw error;
      }
    }
    await execSshOrThrow(
      client,
      [
        `rm -rf ${layout.agentSkillsDirExpr}`,
        `mv -f ${stagingExpr} ${layout.agentSkillsDirExpr}`,
        `printf '%s\\n' ${shellQuote(directorySha256)} > ${layout.agentSkillsSha256Expr}`,
        `chmod 600 ${layout.agentSkillsSha256Expr}`,
      ].join(" && "),
      `Unable to finalize remote ${BRAND.NAME} agent skills upload.`,
    );
  } catch (error) {
    await execSsh(client, `rm -rf ${stagingExpr}`).catch(() => undefined);
    throw error;
  }
}

async function uploadPtyHostWorker(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  layout: RemoteRuntimeLayout,
  localPath: string,
  localSha256: string,
): Promise<void> {
  const tempSuffix = remoteUploadTempSuffix();
  const tempExpr = `${layout.ptyHostWorkerExpr}.${tempSuffix}`;
  await execSshOrThrow(
    client,
    `mkdir -p ${layout.runtimeDirExpr}`,
    `Unable to create the remote ${BRAND.NAME} runtime artifact directory.`,
  );
  try {
    await uploadSshFile(client, target, route, connectedConfig, localPath, tempExpr);
    await execSshOrThrow(client, [
      remoteFileMatchesCommand(tempExpr, fileSizeBytes(localPath), localSha256),
      `mv -f ${tempExpr} ${layout.ptyHostWorkerExpr}`,
      `printf '%s\\n' ${shellQuote(localSha256)} > ${layout.ptyHostWorkerSha256Expr}`,
      `chmod 600 ${layout.ptyHostWorkerExpr}`,
      `chmod 600 ${layout.ptyHostWorkerSha256Expr}`,
    ].join(" && "), `Uploaded ${BRAND.NAME} PTY host worker did not pass size and checksum verification.`);
  } catch (error) {
    await execSsh(client, `rm -f ${tempExpr}`).catch(() => undefined);
    throw error;
  }
}

/**
 * Installs a native macOS helper beside the remote brain: the Mac Desktop
 * driver, the `ade-media` demo engine or the simulator helper.
 *
 * Uploaded only when its checksum differs from what is there. For the driver
 * that is not an optimisation: macOS ties Screen Recording and Accessibility
 * grants to the binary's code hash, so every needless re-upload of an ad-hoc
 * signed driver would silently take the remote Mac's grants away. It is not
 * re-signed for the same reason — the shipped signature is what the grants
 * were given to.
 */
async function uploadNativeHelper(
  client: Client,
  target: RemoteRuntimeTarget,
  route: ConnectedSshRoute,
  connectedConfig: OpenSshUploadConfig | null | undefined,
  layout: RemoteRuntimeLayout,
  helper: {
    /** For error messages: "Mac Desktop driver", "demo engine". */
    label: string;
    remoteExpr: string;
    remoteSha256Expr: string;
    localPath: string;
    localSha256: string;
  },
): Promise<void> {
  const tempExpr = `${helper.remoteExpr}.${remoteUploadTempSuffix()}`;
  await execSshOrThrow(
    client,
    `mkdir -p ${layout.binDirExpr}/resources/native`,
    `Unable to create the remote ${helper.label} directory.`,
  );
  try {
    await uploadSshFile(client, target, route, connectedConfig, helper.localPath, tempExpr);
    await execSshOrThrow(client, [
      remoteFileMatchesCommand(tempExpr, fileSizeBytes(helper.localPath), helper.localSha256),
      `chmod 755 ${tempExpr}`,
      `mv -f ${tempExpr} ${helper.remoteExpr}`,
      `printf '%s\\n' ${shellQuote(helper.localSha256)} > ${helper.remoteSha256Expr}`,
      `chmod 600 ${helper.remoteSha256Expr}`,
    ].join(" && "), `Uploaded ${helper.label} did not pass size and checksum verification.`);
  } catch (error) {
    await execSsh(client, `rm -f ${tempExpr}`).catch(() => undefined);
    throw error;
  }
}

async function signUploadedRuntimeBinaryIfNeeded(client: Client, layout: RemoteRuntimeLayout, platform: string): Promise<void> {
  if (platform !== "darwin") return;
  const signed = await execSsh(client, `codesign --force --sign - ${layout.binaryExpr}`);
  if (signed.code !== 0) {
    throw new Error(
      signed.stderr.trim() ||
      signed.stdout.trim() ||
      `Uploaded ${BRAND.NAME} service could not be signed on the remote computer.`,
    );
  }
}

function runtimeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type RemoteRuntimeFailurePhase =
  | "rpc_launch"
  | "rpc_initialize"
  | "capability_negotiation";

function runtimeAttemptDetail(args: {
  layout: RemoteRuntimeLayout;
  phase: RemoteRuntimeFailurePhase;
  error: unknown;
}): string {
  return `${args.layout.homeDirName} [${args.phase}]: ${runtimeErrorMessage(args.error)}`;
}

function remoteRuntimeRpcCommand(layout: RemoteRuntimeLayout, runtimeEnvPrefix: string, binaryExpr: string): string {
  // Use the channel's explicit socket so a freshly uploaded helper CLI does not
  // treat the desktop-owned brain as a build-hash mismatch and recycle it.
  return `${runtimeEnvPrefix}${binaryExpr} --socket ${layout.socketExpr} rpc --stdio`;
}

function platformDeviceName(): string {
  const hostname = os.hostname().trim();
  return hostname ? `${BRAND.NAME} Desktop on ${hostname}` : `${BRAND.NAME} Desktop`;
}

function isSshPairingHostIdentity(value: unknown): value is DesktopPairedMachineCredentials["hostIdentity"] {
  if (!isRecord(value)) return false;
  return typeof value.deviceId === "string" && Boolean(value.deviceId.trim())
    && typeof value.siteId === "string" && Boolean(value.siteId.trim())
    && typeof value.name === "string" && Boolean(value.name.trim())
    && ["macOS", "linux", "windows", "iOS", "unknown"].includes(String(value.platform))
    && ["desktop", "phone", "vps", "browser", "unknown"].includes(String(value.deviceType));
}

async function upgradeSshTargetToPairedCredentials(args: {
  ssh: Client;
  layout: RemoteRuntimeLayout;
  runtimeEnvPrefix: string;
  binaryExpr: string;
  appVersion: string;
  connectedRoute: RemoteRuntimeTargetRoute;
  store: DesktopPairedMachineStore;
  commandOverride?: string;
}): Promise<DesktopPairedMachineCredentials> {
  const keys = generateDesktopDpopKeyPair();
  const deviceId = crypto.randomUUID();
  const siteId = crypto.randomUUID();
  const deviceName = platformDeviceName();
  const request = {
    version: 1,
    device: {
      id: deviceId,
      siteId,
      name: deviceName,
      platform: process.platform === "darwin"
        ? "macOS"
        : process.platform === "win32"
          ? "windows"
          : process.platform === "linux"
            ? "linux"
            : "unknown",
      type: "desktop",
      dpopPublicKey: keys.publicKey,
      capabilities: ["rpcChannel", "portForward"],
      appVersion: args.appVersion,
    },
  };
  const command = args.commandOverride
    ?? `${args.runtimeEnvPrefix}${args.binaryExpr} --socket ${args.layout.socketExpr} --json sync pair-device --json-stdin`;
  const result = await execSshWithInput(
    args.ssh,
    command,
    JSON.stringify(request),
    { timeoutMs: 30_000 },
  );
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || "SSH pairing command failed.");
  }
  let response: unknown;
  try {
    response = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("SSH pairing command returned invalid JSON.", { cause: error });
  }
  if (!isRecord(response) || response.version !== 1 || !isSshPairingHostIdentity(response.machine)) {
    throw new Error("SSH pairing command returned an invalid machine identity.");
  }
  const pairing = isRecord(response.pairing) ? response.pairing : {};
  const sync = isRecord(response.sync) ? response.sync : {};
  const pairedDeviceId = typeof pairing.pairedDeviceId === "string" ? pairing.pairedDeviceId.trim() : "";
  const secret = typeof pairing.secret === "string" ? pairing.secret.trim() : "";
  const port = typeof sync.port === "number" && Number.isInteger(sync.port) && sync.port > 0 && sync.port <= 65_535
    ? sync.port
    : null;
  if (pairedDeviceId !== deviceId || !secret || port == null) {
    throw new Error("SSH pairing command returned invalid device credentials or sync port.");
  }
  const endpointHosts = new Set<string>([args.connectedRoute.hostname]);
  if (Array.isArray(sync.addressCandidates)) {
    for (const candidate of sync.addressCandidates) {
      if (!isRecord(candidate) || typeof candidate.host !== "string" || !candidate.host.trim()) continue;
      endpointHosts.add(candidate.host.trim());
    }
  }
  const endpoints = [...endpointHosts].flatMap((host) => {
    try {
      return [syncEndpointForHost(host, port)];
    } catch {
      return [];
    }
  });
  if (endpoints.length === 0) throw new Error("SSH pairing command returned no usable sync endpoint.");
  const createdAt = new Date().toISOString();
  return args.store.save({
    version: 1,
    hostIdentity: response.machine,
    machineKey: null,
    deviceId,
    siteId,
    deviceName,
    secret,
    dpopPrivateKey: keys.privateKey,
    dpopPublicKey: keys.publicKey,
    endpoints,
    relayUrl: null,
    endpointStates: endpoints.map((endpoint) => ({ endpoint, lastSucceededAt: null })),
    createdAt,
    updatedAt: createdAt,
  });
}

/**
 * How long a runtime started over SSH gets to answer `ade/initialize` and the
 * first `projects.list`. The process starts cold on the other machine, so this
 * is the wait any caller gives a brain endpoint to come up
 * (RUNTIME_SERVICE_START_WAIT_MS).
 */
const SSH_RUNTIME_HANDSHAKE_TIMEOUT_MS = RUNTIME_SERVICE_START_WAIT_MS;

async function openValidatedRuntimeClient(args: {
  ssh: Client;
  command: string;
  appVersion: string;
  expectedVersion: string | null;
  expectedLayout?: RemoteRuntimeLayout;
}): Promise<{ client: RuntimeRpcClient; initializeInfo: RemoteRuntimeInitializeInfo }> {
  let transport: Awaited<ReturnType<typeof openSshRuntimeTransport>>;
  try {
    transport = await openSshRuntimeTransport(args.ssh, args.command);
  } catch (error) {
    throw new Error(`RPC launch failed: ${runtimeErrorMessage(error)}`, { cause: error });
  }
  const client = new RuntimeRpcClient(transport);
  try {
    let initializeResult: unknown;
    try {
      initializeResult = await client.initialize(
        DESKTOP_CLIENT_NAMES.remote,
        args.appVersion,
        { timeoutMs: SSH_RUNTIME_HANDSHAKE_TIMEOUT_MS },
      );
    } catch (error) {
      throw new Error(`RPC initialization failed: ${runtimeErrorMessage(error)}`, { cause: error });
    }
    let initializeInfo: RemoteRuntimeInitializeInfo;
    try {
      initializeInfo = validateRemoteRuntimeInitializeResult({
        result: initializeResult,
        expectedVersion: args.expectedVersion,
        expectedLayout: args.expectedLayout,
      });
    } catch (error) {
      throw new Error(`Capability negotiation failed: ${runtimeErrorMessage(error)}`, { cause: error });
    }
    return { client, initializeInfo };
  } catch (error) {
    client.close();
    throw error;
  }
}

function runtimeFailurePhase(error: unknown): RemoteRuntimeFailurePhase {
  const message = runtimeErrorMessage(error);
  if (/^RPC launch failed:/i.test(message)) return "rpc_launch";
  if (/^Capability negotiation failed:/i.test(message)) return "capability_negotiation";
  return "rpc_initialize";
}

async function cleanupStaleRemoteUploadArtifacts(
  client: Client,
  layout: RemoteRuntimeLayout,
): Promise<void> {
  // Exact temp paths are removed by every upload catch path. This bounded
  // sweep handles artifacts left behind when the SSH session itself dies
  // before cleanup can execute, without racing another in-flight upload.
  await execSsh(client, [
    `find ${layout.binDirExpr} ${layout.runtimeDirExpr} -type f -name '*.upload-*.tmp' -mmin +10 -delete 2>/dev/null || true`,
    `find ${layout.homeDirExpr} -maxdepth 1 -type d -name 'agent-skills.upload-*.tmp' -mmin +10 -exec rm -rf {} + 2>/dev/null || true`,
  ].join("; ")).catch(() => undefined);
}

export function coerceProjectIcon(value: unknown): ProjectIcon | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const dataUrl = typeof record.dataUrl === "string" ? record.dataUrl : null;
  const sourcePath = typeof record.sourcePath === "string" ? record.sourcePath : null;
  const mimeType = typeof record.mimeType === "string" ? record.mimeType : null;
  if (dataUrl === null && sourcePath === null && mimeType === null) return null;
  return { dataUrl, sourcePath, mimeType };
}

export function coerceProjects(value: unknown): RemoteRuntimeProjectRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const projectId = typeof record.projectId === "string" ? record.projectId : "";
    const rootPath = typeof record.rootPath === "string" ? record.rootPath : "";
    if (!projectId || !rootPath) return [];
    return [{
      projectId,
      rootPath,
      displayName: typeof record.displayName === "string" ? record.displayName : path.basename(rootPath),
      addedAt: typeof record.addedAt === "number" ? record.addedAt : 0,
      lastOpenedAt: typeof record.lastOpenedAt === "number" ? record.lastOpenedAt : 0,
      gitOriginUrl: typeof record.gitOriginUrl === "string" ? record.gitOriginUrl : null,
      catalogVisibility:
        record.catalogVisibility === "recent" || record.catalogVisibility === "system"
          ? record.catalogVisibility
          : undefined,
      registrationSource:
        record.registrationSource === "desktop" ||
        record.registrationSource === "mobile" ||
        record.registrationSource === "cli-explicit" ||
        record.registrationSource === "runtime-auto" ||
        record.registrationSource === "test"
          ? record.registrationSource
          : undefined,
      ...(typeof record.exists === "boolean" ? { exists: record.exists } : {}),
      ...(record.isMain === true ? { isMain: true } : {}),
      ...(record.holdsCto === true ? { holdsCto: true } : {}),
      ...(typeof record.accountProjectId === "string" && ACCOUNT_PROJECT_ID_PATTERN.test(record.accountProjectId)
        ? { accountProjectId: record.accountProjectId }
        : {}),
      ...(typeof record.githubRepoId === "number" && Number.isSafeInteger(record.githubRepoId) && record.githubRepoId > 0
        ? { githubRepoId: record.githubRepoId }
        : {}),
      icon: coerceProjectIcon(record.icon),
    }];
  });
}


export function markRemoteTargetRouteSucceeded(args: {
  target: RemoteRuntimeTarget;
  route: RemoteRuntimeTargetRoute;
  nowMs: number;
}): RemoteRuntimeTargetRoute[] {
  const routes = normalizeRemoteTargetRoutes({
    hostname: args.target.hostname,
    port: args.target.port,
    routes: args.target.routes,
  });
  const successKey = routeKey(args.route);
  let matched = false;
  const updated = routes.map((route) => {
    if (routeKey(route) !== successKey) return route;
    matched = true;
    return {
      ...route,
      source:
        route.source === "manual" && args.route.source !== "manual"
          ? args.route.source
          : route.source,
      lastSucceededAt: args.nowMs,
    };
  });
  if (!matched) {
    updated.push({ ...args.route, lastSucceededAt: args.nowMs });
  }
  return updated;
}

type WindowsRemoteRuntimeLayout = {
  channelLayout: RemoteRuntimeLayout;
  adeHome: string;
  binDir: string;
  runtimeDir: string;
  binary: string;
  versionMarker: string;
  sha256Marker: string;
  nativeDir: string;
  nativeVersionMarker: string;
  ptyHostWorker: string;
  ptyHostWorkerSha256: string;
  agentSkillsDir: string;
  agentSkillsSha256: string;
};

export function resolveWindowsRemoteRuntimeLayout(
  userProfile: string,
  env: NodeJS.ProcessEnv = process.env,
): WindowsRemoteRuntimeLayout {
  if (!path.win32.isAbsolute(userProfile)) {
    throw new Error("Windows OpenSSH did not report an absolute user profile path.");
  }
  const channelLayout = resolveRemoteRuntimeLayout(env);
  const adeHome = path.win32.join(path.win32.normalize(userProfile), channelLayout.homeDirName);
  const binDir = path.win32.join(adeHome, "bin");
  const runtimeDir = path.win32.join(adeHome, "runtime");
  const nativeDir = path.win32.join(runtimeDir, "win32-x64");
  return {
    channelLayout,
    adeHome,
    binDir,
    runtimeDir,
    binary: path.win32.join(binDir, "ade.exe"),
    versionMarker: path.win32.join(binDir, "ade.version"),
    sha256Marker: path.win32.join(binDir, "ade.sha256"),
    nativeDir,
    nativeVersionMarker: path.win32.join(nativeDir, ".ade-version"),
    ptyHostWorker: path.win32.join(runtimeDir, "ptyHostWorker.cjs"),
    ptyHostWorkerSha256: path.win32.join(runtimeDir, "ptyHostWorker.cjs.sha256"),
    agentSkillsDir: path.win32.join(adeHome, "agent-skills"),
    agentSkillsSha256: path.win32.join(adeHome, "agent-skills.sha256"),
  };
}

export function windowsSftpPath(nativePath: string): string {
  const normalized = path.win32.normalize(nativePath);
  const match = /^([a-z]):\\(.*)$/i.exec(normalized);
  if (!match) throw new Error(`Windows SFTP requires an absolute drive-letter path: ${nativePath}`);
  return `/${match[1].toUpperCase()}:/${match[2].replace(/\\/g, "/")}`;
}

function powerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function execWindowsPowerShellJson<T>(
  client: Client,
  script: string,
  params: Record<string, unknown>,
  fallback: string,
  timeoutMs = 30_000,
): Promise<T> {
  const result = await execSshWithInput(
    client,
    windowsPowerShellCommand(script),
    JSON.stringify(params),
    { timeoutMs },
  );
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || fallback);
  }
  const output = result.stdout.trim();
  if (!output) return undefined as T;
  try {
    return JSON.parse(output) as T;
  } catch (error) {
    throw new Error(`${fallback} Windows PowerShell returned invalid JSON.`, { cause: error });
  }
}

const WINDOWS_ENSURE_DIRECTORIES_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
foreach ($directory in $p.directories) {
  [IO.Directory]::CreateDirectory([string]$directory) | Out-Null
}
@{ ok = $true } | ConvertTo-Json -Compress
`;

const WINDOWS_RUNTIME_IDENTITY_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$binary = [string]$p.binary
$pathBinary = $null
if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
  $candidate = Get-Command ade.exe, ade -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($candidate) { $pathBinary = [string]$candidate.Source }
}
$selected = if (Test-Path -LiteralPath $binary -PathType Leaf) { $binary } else { $pathBinary }
$version = $null
if ($selected) {
  $versionOutput = & $selected '--version' 2>$null | Out-String
  if ($LASTEXITCODE -eq 0) { $version = $versionOutput.Trim() }
}
@{
  selectedBinary = $selected
  executableVersion = $version
  markerVersion = if (Test-Path -LiteralPath $p.versionMarker) { [IO.File]::ReadAllText([string]$p.versionMarker).Trim() } else { $null }
  markerSha256 = if (Test-Path -LiteralPath $p.sha256Marker) { [IO.File]::ReadAllText([string]$p.sha256Marker).Trim().ToLowerInvariant() } else { $null }
  actualSha256 = if ($selected) { (Get-FileHash -LiteralPath $selected -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
} | ConvertTo-Json -Compress
`;

const WINDOWS_FINALIZE_FILE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$file = Get-Item -LiteralPath $p.temp -ErrorAction Stop
if ($file.Length -ne [int64]$p.size) { throw "Uploaded file size mismatch." }
$hash = (Get-FileHash -LiteralPath $p.temp -Algorithm SHA256).Hash.ToLowerInvariant()
if ($hash -ne ([string]$p.sha256).ToLowerInvariant()) { throw "Uploaded file checksum mismatch." }
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName([string]$p.destination)) | Out-Null
Move-Item -LiteralPath $p.temp -Destination $p.destination -Force
if ($p.markerPath) { [IO.File]::WriteAllText([string]$p.markerPath, [string]$p.markerValue + [Environment]::NewLine) }
@{ ok = $true; sha256 = $hash } | ConvertTo-Json -Compress
`;

const WINDOWS_NATIVE_DEPS_STATUS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
@{ ready = (Test-Path -LiteralPath $p.nodeModules -PathType Container) -and (Test-Path -LiteralPath $p.versionMarker -PathType Leaf) -and ([IO.File]::ReadAllText([string]$p.versionMarker).Trim() -eq [string]$p.version) } | ConvertTo-Json -Compress
`;

const WINDOWS_INSTALL_NATIVE_DEPS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$archive = Get-Item -LiteralPath $p.temp -ErrorAction Stop
if ($archive.Length -ne [int64]$p.size) { throw "Native dependency archive size mismatch." }
$hash = (Get-FileHash -LiteralPath $p.temp -Algorithm SHA256).Hash.ToLowerInvariant()
if ($hash -ne ([string]$p.sha256).ToLowerInvariant()) { throw "Native dependency archive checksum mismatch." }
$tar = Get-Command tar.exe -ErrorAction SilentlyContinue
if (-not $tar) { throw "Windows tar.exe is unavailable. Install the Windows tar component before reconnecting." }
if (Test-Path -LiteralPath $p.staging) { Remove-Item -LiteralPath $p.staging -Recurse -Force }
[IO.Directory]::CreateDirectory([string]$p.staging) | Out-Null
& $tar.Source '-xzf' $p.temp '-C' $p.staging
if ($LASTEXITCODE -ne 0) { throw "Unable to unpack ${BRAND.NAME} native dependencies." }
if (-not (Test-Path -LiteralPath (Join-Path $p.staging 'node_modules') -PathType Container)) { throw "${BRAND.NAME} native dependency archive did not contain node_modules." }
if (Test-Path -LiteralPath $p.destination) { Remove-Item -LiteralPath $p.destination -Recurse -Force }
Move-Item -LiteralPath $p.staging -Destination $p.destination -Force
[IO.File]::WriteAllText([string]$p.versionMarker, [string]$p.version + [Environment]::NewLine)
Remove-Item -LiteralPath $p.temp -Force
@{ ok = $true; sha256 = $hash } | ConvertTo-Json -Compress
`;

const WINDOWS_FREE_SPACE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$root = [IO.Path]::GetPathRoot([string]$p.path)
$drive = [IO.DriveInfo]::new($root)
@{ availableBytes = [int64]$drive.AvailableFreeSpace } | ConvertTo-Json -Compress
`;

async function windowsUploadVerifiedFile(args: {
  ssh: Client;
  localPath: string;
  destination: string;
  markerPath?: string;
  markerValue?: string;
}): Promise<void> {
  const temp = `${args.destination}.tmp-${crypto.randomBytes(8).toString("hex")}`;
  await execWindowsPowerShellJson(args.ssh, WINDOWS_ENSURE_DIRECTORIES_SCRIPT, {
    directories: [path.win32.dirname(temp)],
  }, `Unable to prepare the Windows ${BRAND.NAME} upload directory.`);
  try {
    await uploadSftpResolvedFile(args.ssh, args.localPath, windowsSftpPath(temp), fileSizeBytes(args.localPath));
    await execWindowsPowerShellJson(args.ssh, WINDOWS_FINALIZE_FILE_SCRIPT, {
      temp,
      destination: args.destination,
      size: fileSizeBytes(args.localPath),
      sha256: hashLocalFile(args.localPath),
      markerPath: args.markerPath ?? null,
      markerValue: args.markerValue ?? null,
    }, `Uploaded Windows ${BRAND.NAME} artifact did not pass size and checksum verification.`, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
  } catch (error) {
    await execWindowsPowerShellJson(args.ssh, String.raw`
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      Remove-Item -LiteralPath $p.path -Force -ErrorAction SilentlyContinue
      @{ ok = $true } | ConvertTo-Json -Compress
    `, { path: temp }, `Unable to clean up a partial Windows ${BRAND.NAME} upload.`).catch(() => undefined);
    throw error;
  }
}

function windowsRuntimeEnvironmentScript(args: {
  layout: WindowsRemoteRuntimeLayout;
  nativeDepsReady: boolean;
  ptyHostWorkerReady: boolean;
}): string {
  const assignments = [
    `$env:ADE_HOME = ${powerShellLiteral(args.layout.adeHome)}`,
    `$env:ADE_DEFAULT_ROLE = 'cto'`,
    `$env:PATH = ${powerShellLiteral(`${args.layout.binDir};`)} + $env:PATH`,
  ];
  if (args.layout.channelLayout.channel) {
    assignments.push(`$env:ADE_PACKAGE_CHANNEL = ${powerShellLiteral(args.layout.channelLayout.channel)}`);
  }
  if (args.nativeDepsReady) {
    assignments.push(`$env:NODE_PATH = ${powerShellLiteral(path.win32.join(args.layout.nativeDir, "node_modules"))}`);
  }
  if (args.ptyHostWorkerReady) {
    assignments.push(`$env:ADE_PTY_HOST_WORKER_PATH = ${powerShellLiteral(args.layout.ptyHostWorker)}`);
    assignments.push(`$env:ADE_PTY_HOST_WORKER_COMMAND = ${powerShellLiteral(args.layout.binary)}`);
  }
  return assignments.join("\n");
}

export function windowsRuntimeRpcCommand(args: {
  layout: WindowsRemoteRuntimeLayout;
  nativeDepsReady: boolean;
  ptyHostWorkerReady: boolean;
  pairDevice?: boolean;
}): string {
  const commandArgs = args.pairDevice
    ? "'--json', 'sync', 'pair-device', '--json-stdin'"
    : "'rpc', '--stdio'";
  return windowsPowerShellCommand(String.raw`
$ErrorActionPreference = 'Stop'
${windowsRuntimeEnvironmentScript(args)}
& ${powerShellLiteral(args.layout.binary)} ${commandArgs}
exit $LASTEXITCODE
`);
}

type WindowsRuntimeIdentity = {
  selectedBinary: string | null;
  executableVersion: string | null;
  markerVersion: string | null;
  markerSha256: string | null;
  actualSha256: string | null;
};

async function readWindowsRuntimeIdentity(
  ssh: Client,
  layout: WindowsRemoteRuntimeLayout,
): Promise<WindowsRuntimeIdentity> {
  return execWindowsPowerShellJson<WindowsRuntimeIdentity>(ssh, WINDOWS_RUNTIME_IDENTITY_SCRIPT, {
    binary: layout.binary,
    versionMarker: layout.versionMarker,
    sha256Marker: layout.sha256Marker,
  }, `Unable to inspect the Windows ${BRAND.NAME} runtime.`);
}

async function bootstrapWindowsRemoteRuntime(args: {
  request: Parameters<typeof bootstrapRemoteRuntime>[0];
  ssh: Client;
  connectedRoute: ConnectedSshRoute;
  platform: WindowsRemotePlatform;
}): Promise<{ client: RuntimeRpcClient; result: RemoteRuntimeConnectResult; ssh: Client }> {
  const { request, ssh, connectedRoute, platform } = args;
  const preferredLayout = resolveWindowsRemoteRuntimeLayout(platform.userProfile);
  let layout = preferredLayout;
  let identity = await readWindowsRuntimeIdentity(ssh, layout);
  const bundledBinary = bundledRuntimePath(request.resourcesPath, platform.label);
  const localPtyHostWorker = bundledPtyHostWorkerPath(request.resourcesPath, bundledBinary);
  const localAgentSkillsRoot = bundledAgentSkillsPath(request.resourcesPath, bundledBinary);
  const installedVersion = selectRemoteRuntimeVersion({
    markerVersion: identity.markerVersion,
    executableVersion: normalizeRuntimeVersion(identity.executableVersion ?? ""),
  });
  const sidecars = await resolveBootstrapRuntimeSidecars({
    resourcesPath: request.resourcesPath,
    archLabel: platform.label,
    appVersion: request.appVersion,
    remoteRuntimeVersion: installedVersion,
    bundledBinary,
    sidecarDeps: request.sidecarDeps,
  });
  const localBinary = sidecars.binaryPath;
  const localBinarySha256 = localBinary ? hashRuntimeBinary(localBinary) : null;
  const localNativeDeps = sidecars.nativeDepsPath;
  const shouldUploadRuntime = Boolean(localBinary && localBinarySha256 && shouldUploadBundledRuntime({
    localBinaryAvailable: true,
    executableVersion: normalizeRuntimeVersion(identity.executableVersion ?? ""),
    markerVersion: identity.markerVersion,
    appVersion: request.appVersion,
    localBinarySha256,
    remoteBinarySha256: identity.actualSha256,
    remoteBinaryMatchesLocal: identity.actualSha256 === localBinarySha256,
  }));
  const uploadBytes = (shouldUploadRuntime && localBinary ? fileSizeBytes(localBinary) : 0)
    + (localNativeDeps ? fileSizeBytes(localNativeDeps) : 0)
    + (localPtyHostWorker ? fileSizeBytes(localPtyHostWorker) : 0);
  if (uploadBytes > 0) {
    const disk = await execWindowsPowerShellJson<{ availableBytes: number }>(
      ssh,
      WINDOWS_FREE_SPACE_SCRIPT,
      { path: layout.adeHome },
      `Unable to inspect free disk space on the Windows ${BRAND.NAME} runtime.`,
    );
    const requiredBytes = uploadBytes + REMOTE_INSTALL_MARGIN_BYTES;
    if (!Number.isFinite(disk.availableBytes) || disk.availableBytes < requiredBytes) {
      throw new RemoteRuntimeConnectError({
        kind: "disk_full",
        message: `${BRAND.NAME} needs more free disk space on the Windows machine before it can install the remote runtime.`,
        detail: `Required ${formatInstallMegabytes(requiredBytes)}; available ${formatInstallMegabytes(Number(disk.availableBytes) || 0)}.`,
      });
    }
  }
  if (shouldUploadRuntime && localBinary) {
    await windowsUploadVerifiedFile({
      ssh,
      localPath: localBinary,
      destination: layout.binary,
      markerPath: layout.versionMarker,
      markerValue: request.appVersion,
    });
    await execWindowsPowerShellJson(ssh, String.raw`
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      [IO.File]::WriteAllText([string]$p.path, [string]$p.value + [Environment]::NewLine)
      @{ ok = $true } | ConvertTo-Json -Compress
    `, { path: layout.sha256Marker, value: localBinarySha256 }, `Unable to record the Windows ${BRAND.NAME} runtime checksum.`);
    identity = await readWindowsRuntimeIdentity(ssh, layout);
  }
  if (!identity.selectedBinary) {
    throw new Error(`${BRAND.NAME} is not installed on the Windows machine and no bundled ade-win32-x64.exe is available. Rebuild the desktop runtime resources, or install the standalone Windows ${BRAND.NAME} runtime and reconnect.`);
  }
  layout = { ...layout, binary: identity.selectedBinary };
  const runtimeVersion = selectRemoteRuntimeVersion({
    markerVersion: identity.markerVersion,
    executableVersion: normalizeRuntimeVersion(identity.executableVersion ?? ""),
  });
  if (localBinary && runtimeVersion !== request.appVersion) {
    throw new Error(`Uploaded Windows ${BRAND.NAME} runtime version mismatch: expected ${request.appVersion}, got ${runtimeVersion ?? "unknown"}.`);
  }

  let nativeDepsReady = false;
  if (localNativeDeps) {
    const nativeStatus = await execWindowsPowerShellJson<{ ready: boolean }>(ssh, WINDOWS_NATIVE_DEPS_STATUS_SCRIPT, {
      nodeModules: path.win32.join(layout.nativeDir, "node_modules"),
      versionMarker: layout.nativeVersionMarker,
      version: request.appVersion,
    }, `Unable to inspect Windows ${BRAND.NAME} native dependencies.`);
    if (!nativeStatus.ready) {
      const suffix = crypto.randomBytes(8).toString("hex");
      const temp = path.win32.join(layout.runtimeDir, `ade-win32-x64.native.tar.gz.tmp-${suffix}`);
      const staging = `${layout.nativeDir}.tmp-${suffix}`;
      await execWindowsPowerShellJson(ssh, WINDOWS_ENSURE_DIRECTORIES_SCRIPT, {
        directories: [layout.runtimeDir],
      }, `Unable to prepare the Windows ${BRAND.NAME} native dependency directory.`);
      try {
        await uploadSftpResolvedFile(ssh, localNativeDeps, windowsSftpPath(temp), fileSizeBytes(localNativeDeps));
        await execWindowsPowerShellJson(ssh, WINDOWS_INSTALL_NATIVE_DEPS_SCRIPT, {
          temp,
          staging,
          destination: layout.nativeDir,
          versionMarker: layout.nativeVersionMarker,
          version: request.appVersion,
          size: fileSizeBytes(localNativeDeps),
          sha256: hashLocalFile(localNativeDeps),
        }, `Unable to install Windows ${BRAND.NAME} native dependencies.`, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
      } catch (error) {
        await execWindowsPowerShellJson(ssh, String.raw`
          $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
          Remove-Item -LiteralPath $p.temp -Force -ErrorAction SilentlyContinue
          Remove-Item -LiteralPath $p.staging -Recurse -Force -ErrorAction SilentlyContinue
          @{ ok = $true } | ConvertTo-Json -Compress
        `, { temp, staging }, `Unable to clean up Windows ${BRAND.NAME} native dependency staging.`).catch(() => undefined);
        throw error;
      }
    }
    nativeDepsReady = true;
  }

  let ptyHostWorkerReady = false;
  if (localPtyHostWorker) {
    const workerSha256 = hashLocalFile(localPtyHostWorker);
    const status = await execWindowsPowerShellJson<{ ready: boolean }>(ssh, String.raw`
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      $ready = (Test-Path -LiteralPath $p.path -PathType Leaf) -and ((Get-FileHash -LiteralPath $p.path -Algorithm SHA256).Hash.ToLowerInvariant() -eq ([string]$p.sha256).ToLowerInvariant())
      @{ ready = $ready } | ConvertTo-Json -Compress
    `, { path: layout.ptyHostWorker, sha256: workerSha256 }, `Unable to inspect the Windows ${BRAND.NAME} PTY worker.`);
    if (!status.ready) {
      await windowsUploadVerifiedFile({
        ssh,
        localPath: localPtyHostWorker,
        destination: layout.ptyHostWorker,
        markerPath: layout.ptyHostWorkerSha256,
        markerValue: workerSha256,
      });
    }
    ptyHostWorkerReady = true;
  }

  if (localAgentSkillsRoot) {
    const files = listLocalAgentSkillFiles(localAgentSkillsRoot);
    const directorySha256 = hashAgentSkillsDirectory(files);
    const status = await execWindowsPowerShellJson<{ ready: boolean }>(ssh, String.raw`
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      $ready = (Test-Path -LiteralPath $p.directory -PathType Container) -and (Test-Path -LiteralPath $p.marker -PathType Leaf) -and ([IO.File]::ReadAllText([string]$p.marker).Trim() -eq [string]$p.sha256)
      @{ ready = $ready } | ConvertTo-Json -Compress
    `, { directory: layout.agentSkillsDir, marker: layout.agentSkillsSha256, sha256: directorySha256 }, `Unable to inspect Windows ${BRAND.NAME} agent skills.`);
    if (!status.ready) {
      const staging = `${layout.agentSkillsDir}.tmp-${crypto.randomBytes(8).toString("hex")}`;
      await execWindowsPowerShellJson(ssh, WINDOWS_ENSURE_DIRECTORIES_SCRIPT, { directories: [staging] }, `Unable to prepare Windows ${BRAND.NAME} agent skills.`);
      for (const file of files) {
        await windowsUploadVerifiedFile({
          ssh,
          localPath: file.localPath,
          destination: path.win32.join(staging, ...file.relativePath.split("/")),
        });
      }
      await execWindowsPowerShellJson(ssh, String.raw`
        $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
        if (Test-Path -LiteralPath $p.destination) { Remove-Item -LiteralPath $p.destination -Recurse -Force }
        Move-Item -LiteralPath $p.staging -Destination $p.destination -Force
        [IO.File]::WriteAllText([string]$p.marker, [string]$p.sha256 + [Environment]::NewLine)
        @{ ok = $true } | ConvertTo-Json -Compress
      `, { staging, destination: layout.agentSkillsDir, marker: layout.agentSkillsSha256, sha256: directorySha256 }, `Unable to finalize Windows ${BRAND.NAME} agent skills.`, REMOTE_ARTIFACT_UPLOAD_TIMEOUT_MS);
    }
  }

  const runtimeCommand = windowsRuntimeRpcCommand({ layout, nativeDepsReady, ptyHostWorkerReady });
  let opened: Awaited<ReturnType<typeof openValidatedRuntimeClient>>;
  try {
    opened = await openValidatedRuntimeClient({
      ssh,
      command: runtimeCommand,
      appVersion: request.appVersion,
      expectedVersion: localBinary ? request.appVersion : null,
      expectedLayout: layout.channelLayout,
    });
  } catch (error) {
    // `ade rpc --stdio` here has no `--socket`, so the relay starts a brain
    // itself; this is a brain it could not start or reach.
    if (!isRemoteBrainNotRunningError(error)) throw error;
    throw remoteBrainNotRunningConnectError(
      windowsBrainStartCommand({ adeHome: layout.adeHome, channel: layout.channelLayout.channel, binary: layout.binary }),
      runtimeErrorMessage(error),
      error,
      null,
      false,
    );
  }
  const projects = coerceProjects(await opened.client.call("projects.list", {}, { timeoutMs: SSH_RUNTIME_HANDSHAKE_TIMEOUT_MS }));
  const connectedAt = Date.now();
  let pairedCredentials: DesktopPairedMachineCredentials | null = null;
  const compatibilityWarnings = [...opened.initializeInfo.compatibilityWarnings];
  if (request.pairedStore && request.target.transport !== "paired") {
    try {
      pairedCredentials = await upgradeSshTargetToPairedCredentials({
        ssh,
        layout: layout.channelLayout,
        runtimeEnvPrefix: "",
        binaryExpr: "",
        commandOverride: windowsRuntimeRpcCommand({ layout, nativeDepsReady, ptyHostWorkerReady, pairDevice: true }),
        appVersion: request.appVersion,
        connectedRoute,
        store: request.pairedStore,
      });
    } catch (error) {
      console.warn("remote_runtime.ssh_pairing_upgrade_failed", { detail: runtimeErrorMessage(error) });
      compatibilityWarnings.push(`Connected, but ${BRAND.NAME} couldn't save the faster reconnect method. You can keep using this machine now and reconnect later to try again.`);
    }
  }
  const updated = request.registry.update(request.target.id, {
    lastSeenArch: platform.label,
    runtimeBinaryVersion: opened.initializeInfo.version ?? runtimeVersion ?? installedVersion,
    lastConnectedAt: connectedAt,
    routes: markRemoteTargetRouteSucceeded({ target: request.target, route: connectedRoute, nowMs: connectedAt }),
    ...(pairedCredentials ? {
      transport: "paired" as const,
      pairedMachine: { hostIdentity: pairedCredentials.hostIdentity.deviceId, machineKey: pairedCredentials.machineKey ?? null },
    } : {}),
  });
  const host = connectedRoute.hostname.includes(":") && !connectedRoute.hostname.startsWith("[")
    ? `[${connectedRoute.hostname}]`
    : connectedRoute.hostname;
  return {
    client: opened.client,
    ssh,
    result: {
      target: updated,
      arch: platform.label,
      version: opened.initializeInfo.version ?? runtimeVersion,
      appVersion: opened.initializeInfo.desktopAppVersion,
      hostStartedAt: opened.initializeInfo.hostStartedAt,
      hostUpdateBlock: opened.initializeInfo.hostUpdateBlock,
      updateInstallMode: opened.initializeInfo.updateInstallMode,
      downloadUrl: opened.initializeInfo.downloadUrl,
      route: { kind: "ssh", endpoint: `${host}:${connectedRoute.port ?? request.target.port ?? 22}` },
      capabilities: opened.initializeInfo.capabilities,
      compatibilityWarnings,
      projects,
    },
  };
}

export async function bootstrapRemoteRuntime(args: {
  target: RemoteRuntimeTarget;
  registry: RemoteTargetRegistry;
  resourcesPath: string;
  appVersion: string;
  pairedStore?: DesktopPairedMachineStore;
  /** Test seam for the release-asset sidecar fetch (transport + cache root). */
  sidecarDeps?: RemoteSidecarDeps;
  /**
   * Who asked for this connect, and whether it was given up (the target was
   * disconnected or removed). Only a person's connect may start the brain.
   */
  connect: RemoteConnectIntent;
}): Promise<{ client: RuntimeRpcClient; result: RemoteRuntimeConnectResult; ssh: Client }> {
  const {
    client: ssh,
    route: connectedRoute,
    config: connectedConfig,
    openSshConfig,
  } = await connectSshWithRoute(args.target);
  const uploadConnectionConfig = openSshConfig ?? connectedConfig;
  let installDiskSpace: RemoteInstallDiskSpace | null = null;
  // What ADE was doing, for an error that would otherwise name only the SSH
  // library's sentence ("Unable to exec").
  let step = "checking the machine's system";
  try {
    const arch = await detectRemotePlatform(ssh);
    if (arch.platform === "win32") {
      step = `setting up ${BRAND.NAME} on Windows`;
      return await bootstrapWindowsRemoteRuntime({ request: args, ssh, connectedRoute, platform: arch });
    }
    step = `checking which ${BRAND.NAME} is installed`;
    const preferredLayout = resolveRemoteRuntimeLayout();
    let layout = preferredLayout;
    let runtimeLayoutFallbackReason: string | null = null;
    const identity = await readRemoteRuntimeIdentity(ssh, layout);
    let markedRuntimeVersion = identity.markerVersion;
    let remoteBinarySha256 = identity.remoteBinarySha256;
    let executableRuntimeVersion = identity.executableVersion;
    let runtimeVersion = selectRemoteRuntimeVersion({
      markerVersion: markedRuntimeVersion,
      executableVersion: executableRuntimeVersion,
    });
    const bundledBinary = bundledRuntimePath(args.resourcesPath, arch.label);
    const localPtyHostWorker = bundledPtyHostWorkerPath(args.resourcesPath, bundledBinary);
    const localPtyHostWorkerSha256 = localPtyHostWorker ? hashRuntimeBinary(localPtyHostWorker) : null;
    const localMacDesktopDriver = arch.platform === "darwin"
      ? bundledNativeHelperPath(args.resourcesPath, bundledBinary, "ade-desktop-driver")
      : null;
    const localMacDesktopDriverSha256 = localMacDesktopDriver ? hashLocalFile(localMacDesktopDriver) : null;
    const localAdeMedia = arch.platform === "darwin"
      ? bundledNativeHelperPath(args.resourcesPath, bundledBinary, "ade-media")
      : null;
    const localAdeMediaSha256 = localAdeMedia ? hashLocalFile(localAdeMedia) : null;
    const localSimHelper = arch.platform === "darwin"
      ? bundledNativeHelperPath(args.resourcesPath, bundledBinary, "ade-sim-helper")
      : null;
    const localSimHelperSha256 = localSimHelper ? hashLocalFile(localSimHelper) : null;
    const localAgentSkillsRoot = bundledAgentSkillsPath(args.resourcesPath, bundledBinary);
    let remoteBinaryMatchesLocal: boolean | null = null;

    if (!bundledBinary && !executableRuntimeVersion) {
      for (const candidateLayout of resolveRemoteRuntimeLayoutCandidates().filter((candidate) => candidate.homeDirName !== layout.homeDirName)) {
        const candidateIdentity = await readRemoteRuntimeIdentity(ssh, candidateLayout);
        const candidateExecutableVersion = candidateIdentity.executableVersion;
        if (!candidateExecutableVersion) continue;
        layout = candidateLayout;
        executableRuntimeVersion = candidateExecutableVersion;
        markedRuntimeVersion = candidateIdentity.markerVersion;
        remoteBinarySha256 = candidateIdentity.remoteBinarySha256;
        runtimeVersion = selectRemoteRuntimeVersion({
          markerVersion: markedRuntimeVersion,
          executableVersion: executableRuntimeVersion,
        });
        runtimeLayoutFallbackReason = `Using remote runtime home ${layout.homeDirName} because ${preferredLayout.homeDirName} did not contain a ${BRAND.NAME} service for ${arch.label}.`;
        break;
      }
    }

    const sidecars = await resolveBootstrapRuntimeSidecars({
      resourcesPath: args.resourcesPath,
      archLabel: arch.label,
      appVersion: args.appVersion,
      remoteRuntimeVersion: runtimeVersion,
      bundledBinary,
      sidecarDeps: args.sidecarDeps,
    });
    const localBinary = sidecars.binaryPath;
    const localBinarySha256 = localBinary ? hashRuntimeBinary(localBinary) : null;
    const nativeDepsBundle = sidecars.nativeDepsPath;

    let runtimeUploaded = false;
    if (localBinary && localBinarySha256 && runtimeVersion === args.appVersion) {
      if (arch.platform === "darwin") {
        if (remoteBinarySha256 === localBinarySha256) {
          const binarySignatureCheck = await execSsh(
            ssh,
            `codesign --verify ${layout.binaryExpr} >/dev/null 2>&1 && echo ok || true`,
          );
          remoteBinaryMatchesLocal = binarySignatureCheck.stdout.trim() === "ok";
        } else {
          remoteBinaryMatchesLocal = false;
        }
      } else {
        const binaryContentCheck = await execSsh(
          ssh,
          `${remoteFileMatchesCommand(layout.binaryExpr, fileSizeBytes(localBinary), localBinarySha256)} && echo ok || true`,
        );
        remoteBinaryMatchesLocal = binaryContentCheck.stdout.trim() === "ok";
      }
    }

    const shouldUploadRuntime = Boolean(localBinary && localBinarySha256 && shouldUploadBundledRuntime({
      localBinaryAvailable: true,
      executableVersion: executableRuntimeVersion,
      markerVersion: markedRuntimeVersion,
      appVersion: args.appVersion,
      localBinarySha256,
      remoteBinarySha256,
      remoteBinaryMatchesLocal,
    }));

    const supportStatus = await readRemoteRuntimeSupportStatus({
      client: ssh,
      layout,
      archLabel: arch.label,
      appVersion: args.appVersion,
      checkNativeDeps: Boolean(nativeDepsBundle),
      checkPtyHostWorker: Boolean(localPtyHostWorkerSha256),
      localPtyHostWorkerSha256,
      localMacDesktopDriverSha256,
      localAdeMediaSha256,
      localSimHelperSha256,
    });
    const shouldUploadNativeDeps = Boolean(
      nativeDepsBundle &&
      (shouldUploadRuntime || !supportStatus.nativeDepsReady),
    );
    if (shouldUploadRuntime || shouldUploadNativeDeps) {
      await cleanupStaleRemoteUploadArtifacts(ssh, layout);
    }
    if (shouldUploadRuntime || shouldUploadNativeDeps) {
      installDiskSpace = await preflightRemoteInstallDiskSpace({
        client: ssh,
        layout,
        binaryBytes:
          shouldUploadRuntime && localBinary ? fileSizeBytes(localBinary) : 0,
        nativeArchiveBytes:
          shouldUploadNativeDeps && nativeDepsBundle
            ? fileSizeBytes(nativeDepsBundle)
            : 0,
      });
    }

    const uploadBundledRuntime = async (): Promise<void> => {
      if (!localBinary || !localBinarySha256) return;
      await uploadRuntimeBinary(ssh, args.target, connectedRoute, uploadConnectionConfig, layout, localBinary, args.appVersion, localBinarySha256);
      await signUploadedRuntimeBinaryIfNeeded(ssh, layout, arch.platform);
      runtimeUploaded = true;
      runtimeVersion = args.appVersion;
    };

    step = `installing ${BRAND.NAME} (copying its files)`;
    if (shouldUploadRuntime) {
      await uploadBundledRuntime();
    }

    const ensureNativeDepsReady = async (forceUpload: boolean): Promise<boolean> => {
      if (!nativeDepsBundle) return false;
      const shouldUploadNativeDeps = forceUpload || !supportStatus.nativeDepsReady;
      if (shouldUploadNativeDeps) {
        await uploadNativeDepsBundle(ssh, args.target, connectedRoute, uploadConnectionConfig, layout, arch.label, nativeDepsBundle, args.appVersion);
      }
      return true;
    };

    let nativeDepsReady = await ensureNativeDepsReady(runtimeUploaded);

    let ptyHostWorkerNodePath: string | null = null;
    let ptyHostWorkerCommandExpr: string | null = null;
    const ensurePtyHostWorkerReady = async (forceUpload: boolean): Promise<boolean> => {
      ptyHostWorkerNodePath = supportStatus.nodePath;
      if (!ptyHostWorkerNodePath) {
        ptyHostWorkerCommandExpr = layout.binaryExpr;
        return true;
      }
      if (!localPtyHostWorker || !localPtyHostWorkerSha256) return false;
      const shouldUploadPtyHostWorker = forceUpload || !supportStatus.ptyHostWorkerReady;
      if (shouldUploadPtyHostWorker) {
        await uploadPtyHostWorker(
          ssh,
          args.target,
          connectedRoute,
          uploadConnectionConfig,
          layout,
          localPtyHostWorker,
          localPtyHostWorkerSha256,
        );
      }
      return true;
    };

    const ptyHostWorkerReady = await ensurePtyHostWorkerReady(runtimeUploaded);

    // A missing driver costs this machine Mac Desktop, not the connection: say
    // so as a warning and carry on.
    let macDesktopDriverWarning: string | null = null;
    if (localMacDesktopDriver && localMacDesktopDriverSha256 && !supportStatus.macDesktopDriverReady) {
      try {
        await uploadNativeHelper(ssh, args.target, connectedRoute, uploadConnectionConfig, layout, {
          label: "Mac Desktop driver",
          remoteExpr: layout.macDesktopDriverExpr,
          remoteSha256Expr: layout.macDesktopDriverSha256Expr,
          localPath: localMacDesktopDriver,
          localSha256: localMacDesktopDriverSha256,
        });
      } catch (error) {
        macDesktopDriverWarning = `Mac Desktop is not available on this machine: ${BRAND.NAME} could not install its driver (${runtimeErrorMessage(error)}).`;
      }
    }

    // Likewise the demo engine: without it this machine's recordings are
    // filed as their raw files, so it is a warning, not a failed connection.
    let adeMediaWarning: string | null = null;
    if (localAdeMedia && localAdeMediaSha256 && !supportStatus.adeMediaReady) {
      try {
        await uploadNativeHelper(ssh, args.target, connectedRoute, uploadConnectionConfig, layout, {
          label: "demo engine",
          remoteExpr: layout.adeMediaExpr,
          remoteSha256Expr: layout.adeMediaSha256Expr,
          localPath: localAdeMedia,
          localSha256: localAdeMediaSha256,
        });
      } catch (error) {
        adeMediaWarning = `Demo videos recorded on this machine will be filed without edits: ${BRAND.NAME} could not install its demo engine (${runtimeErrorMessage(error)}).`;
      }
    }

    // And the simulator helper: without it this Mac cannot drive or stream
    // its iOS simulators, which costs those features, not the connection.
    let simHelperWarning: string | null = null;
    if (localSimHelper && localSimHelperSha256 && !supportStatus.simHelperReady) {
      try {
        await uploadNativeHelper(ssh, args.target, connectedRoute, uploadConnectionConfig, layout, {
          label: "simulator helper",
          remoteExpr: layout.simHelperExpr,
          remoteSha256Expr: layout.simHelperSha256Expr,
          localPath: localSimHelper,
          localSha256: localSimHelperSha256,
        });
      } catch (error) {
        simHelperWarning = `iOS simulators on this machine are not available: ${BRAND.NAME} could not install its simulator helper (${runtimeErrorMessage(error)}).`;
      }
    }

    // A layout other than the preferred one is another install: never ours to
    // install a service for. The channel's own rule is in the helper.
    const serviceInstallDisabled = remoteRuntimeServiceInstallDisabled(
      layout,
      layout.homeDirName !== preferredLayout.homeDirName,
    );
    let runtimeEnvPrefix = buildRemoteRuntimeEnvironmentPrefix({
      archLabel: arch.label,
      nativeDepsReady,
      layout,
      disableRuntimeServiceInstall: serviceInstallDisabled,
      ptyHostWorkerReady,
      ptyHostWorkerNodePath,
      ptyHostWorkerCommandExpr,
    });

    const verifyUploadedRuntime = async (): Promise<void> => {
      const uploadedVersionCheck = await execSsh(ssh, `${runtimeEnvPrefix}${layout.binaryExpr} --version`);
      const uploadedVersion = normalizeRuntimeVersion(uploadedVersionCheck.stdout);
      if (uploadedVersionCheck.code !== 0 || !uploadedVersion) {
        throw new Error(
          uploadedVersionCheck.stderr.trim()
          || `Uploaded ${BRAND.NAME} service did not report a version on the remote machine.`,
        );
      }
      if (uploadedVersion !== args.appVersion) {
        throw new Error(`Uploaded ${BRAND.NAME} service version mismatch: expected ${args.appVersion}, got ${uploadedVersion}.`);
      }
      runtimeVersion = uploadedVersion;
    };

    step = `checking the installed ${BRAND.NAME}`;
    if (runtimeUploaded) {
      await verifyUploadedRuntime();
    }

    const ensureAgentSkillsReady = async (targetLayout: RemoteRuntimeLayout): Promise<void> => {
      if (!localAgentSkillsRoot) return;
      await uploadBundledAgentSkills(
        ssh,
        args.target,
        connectedRoute,
        uploadConnectionConfig,
        targetLayout,
        localAgentSkillsRoot,
      );
    };

    if (!runtimeVersion) {
      const pathVersionCheck = await execSsh(ssh, `${runtimeEnvPrefix}ade --version || true`);
      runtimeVersion = normalizeRuntimeVersion(pathVersionCheck.stdout);
      if (!runtimeVersion) {
        throw new Error(`${BRAND.NAME} service is not installed on the remote machine and no bundled ${BRAND.NAME} service is available for ${arch.label}.`);
      }
    }

    step = `installing ${BRAND.NAME} (copying agent skills)`;
    await ensureAgentSkillsReady(layout);

    step = `starting ${BRAND.NAME}`;
    const command = localBinary || runtimeUploaded
      ? remoteRuntimeRpcCommand(layout, runtimeEnvPrefix, layout.binaryExpr)
      : remoteRuntimeRpcCommand(layout, runtimeEnvPrefix, "ade");
    let openedRuntime: Awaited<ReturnType<typeof openValidatedRuntimeClient>> | null = null;
    const expectedVersion = localBinary || runtimeUploaded ? args.appVersion : null;
    const openRuntime = () => openValidatedRuntimeClient({
      ssh,
      command,
      appVersion: args.appVersion,
      expectedVersion,
      expectedLayout: layout,
    });
    const brainStartCommand = posixBrainStartCommand({
      homeDirExpr: layout.homeDirExpr,
      channel: layout.channel,
      binaryExpr: localBinary || runtimeUploaded ? layout.binaryExpr : "ade",
      runtimeEnvPrefix,
    });
    // A brain is started only on a connect the person asked for, for the
    // install this app targets, where the environment allows a service install.
    const mayStartBrain = args.connect.initiatedBy === "user"
      && !runtimeLayoutFallbackReason
      && !serviceInstallDisabled;
    let brainStart: RemoteBrainStartOutcome | null = null;
    try {
      openedRuntime = await openRuntimeStartingBrain({
        openRuntime,
        startBrain: mayStartBrain
          ? (timeoutMs) => execSsh(ssh, brainStartCommand.exec, { timeoutMs })
          : null,
        isAbandoned: args.connect.isAbandoned,
        onStart: (outcome) => {
          // While the start runs, a failure is the start's; after it, the
          // connect is back to starting ADE.
          brainStart = outcome;
          step = outcome ? `starting ${BRAND.NAME}` : `starting the ${BRAND.NAME} brain`;
        },
      });
    } catch (error) {
      const attempted = [{
        layout: layout.homeDirName,
        phase: runtimeFailurePhase(error),
        error,
      }];
      for (const candidateLayout of resolveRemoteRuntimeLayoutCandidates().filter((candidate) => candidate.homeDirName !== layout.homeDirName)) {
        const candidateVersionCheck = await execSsh(
          ssh,
          `test -x ${candidateLayout.binaryExpr} && ${candidateLayout.binaryExpr} --version || true`,
        );
        const candidateRuntimeVersion = normalizeRuntimeVersion(candidateVersionCheck.stdout);
        if (!candidateRuntimeVersion) continue;
        const candidateNativeDepsCheck = await execSsh(
          ssh,
          `test -d ${candidateLayout.runtimeDirExpr}/${arch.label}/node_modules && echo ok || true`,
        );
        const candidateRuntimeEnvPrefix = buildRemoteRuntimeEnvironmentPrefix({
          archLabel: arch.label,
          nativeDepsReady: candidateNativeDepsCheck.stdout.trim() === "ok",
          layout: candidateLayout,
          disableRuntimeServiceInstall: true,
        });
        const candidateCommand = remoteRuntimeRpcCommand(candidateLayout, candidateRuntimeEnvPrefix, "ade");
        try {
          await ensureAgentSkillsReady(candidateLayout);
          openedRuntime = await openValidatedRuntimeClient({
            ssh,
            command: candidateCommand,
            appVersion: args.appVersion,
            expectedVersion: null,
            expectedLayout: candidateLayout,
          });
          runtimeLayoutFallbackReason = `This machine is using another installed ${BRAND.NAME} version. Some features may behave differently.`;
          layout = candidateLayout;
          runtimeEnvPrefix = candidateRuntimeEnvPrefix;
          runtimeVersion = candidateRuntimeVersion;
          break;
        } catch (candidateError) {
          attempted.push({
            layout: candidateLayout.homeDirName,
            phase: runtimeFailurePhase(candidateError),
            error: candidateError,
          });
        }
      }
      if (!openedRuntime) {
        // The first attempt is the install this app targets; the rest are other
        // channels' installs tried as a fallback. Say which is which, so the
        // reader does not mistake a missing beta install for the real failure.
        const detail = attempted.map((attempt, index) => {
          const line = runtimeAttemptDetail({
            layout: resolveRemoteRuntimeLayoutCandidates().find(
              (candidate) => candidate.homeDirName === attempt.layout,
            ) ?? layout,
            phase: attempt.phase,
            error: attempt.error,
          });
          return index === 0 ? line : `Also tried ${line}`;
        }).join("\n");
        if (isSshCommandRefusedError(attempted[0]?.error)) {
          throw sshCommandRefusedConnectError(attempted[0]!.error, step);
        }
        if (isRemoteBrainNotRunningError(attempted[0]?.error)) {
          throw remoteBrainNotRunningConnectError(
            brainStartCommand.display,
            detail,
            error,
            brainStart,
            !runtimeLayoutFallbackReason && !serviceInstallDisabled,
          );
        }
        throw new RemoteRuntimeConnectError({
          kind: "generic",
          message: `${BRAND.NAME} couldn't connect to this machine. Check that ${BRAND.NAME} is open there, then press Try again.`,
          detail,
        }, error);
      }
    }
    if (!openedRuntime) {
      throw new Error(`${BRAND.NAME} couldn't connect to this machine. Check that ${BRAND.NAME} is open there, then press Try again.`);
    }
    const { client, initializeInfo } = openedRuntime;
    const projects = coerceProjects(await client.call("projects.list", {}, { timeoutMs: SSH_RUNTIME_HANDSHAKE_TIMEOUT_MS }));
    const connectedAt = Date.now();
    const compatibilityWarnings = [...initializeInfo.compatibilityWarnings];
    if (macDesktopDriverWarning) compatibilityWarnings.push(macDesktopDriverWarning);
    if (adeMediaWarning) compatibilityWarnings.push(adeMediaWarning);
    if (simHelperWarning) compatibilityWarnings.push(simHelperWarning);
    if (runtimeLayoutFallbackReason) {
      compatibilityWarnings.push(runtimeLayoutFallbackReason);
    } else if (layout.homeDirName !== preferredLayout.homeDirName) {
      compatibilityWarnings.push(
        `Using remote runtime home ${layout.homeDirName} instead of ${preferredLayout.homeDirName}.`,
      );
    }
    let pairedCredentials: DesktopPairedMachineCredentials | null = null;
    if (args.pairedStore && args.target.transport !== "paired") {
      try {
        pairedCredentials = await upgradeSshTargetToPairedCredentials({
          ssh,
          layout,
          runtimeEnvPrefix,
          binaryExpr: layout.binaryExpr,
          appVersion: args.appVersion,
          connectedRoute,
          store: args.pairedStore,
        });
      } catch (error) {
        console.warn("remote_runtime.ssh_pairing_upgrade_failed", {
          detail: runtimeErrorMessage(error),
        });
        compatibilityWarnings.push(
          `Connected, but ${BRAND.NAME} couldn't save the faster reconnect method. You can keep using this machine now and reconnect later to try again.`,
        );
      }
    }
    const updated = args.registry.update(args.target.id, {
      lastSeenArch: arch.label,
      runtimeBinaryVersion: initializeInfo.version ?? runtimeVersion,
      lastConnectedAt: connectedAt,
      routes: markRemoteTargetRouteSucceeded({
        target: args.target,
        route: connectedRoute,
        nowMs: connectedAt,
      }),
      ...(pairedCredentials
        ? {
            transport: "paired" as const,
            pairedMachine: {
              hostIdentity: pairedCredentials.hostIdentity.deviceId,
              machineKey: pairedCredentials.machineKey ?? null,
            },
          }
        : {}),
    });
    return {
      client,
      ssh,
      result: {
        target: updated,
        arch: arch.label,
        version: initializeInfo.version ?? runtimeVersion,
        appVersion: initializeInfo.desktopAppVersion,
        updateInstallMode: initializeInfo.updateInstallMode,
        downloadUrl: initializeInfo.downloadUrl,
        route: {
          kind: "ssh",
          endpoint: (() => {
            const host = connectedRoute.hostname.includes(":")
              && !connectedRoute.hostname.startsWith("[")
              ? `[${connectedRoute.hostname}]`
              : connectedRoute.hostname;
            return `${host}:${connectedRoute.port ?? args.target.port ?? 22}`;
          })(),
        },
        capabilities: initializeInfo.capabilities,
        compatibilityWarnings,
        projects,
      },
    };
  } catch (error) {
    ssh.end();
    throw normalizeBootstrapConnectError(error, installDiskSpace, step);
  }
}

export async function ensureRemoteProject(
  client: RuntimeRpcClient,
  rootPath: string,
  registration: {
    catalogVisibility: "recent" | "system";
    registrationSource: "desktop" | "mobile" | "cli-explicit" | "runtime-auto" | "test";
  } = { catalogVisibility: "system", registrationSource: "runtime-auto" },
): Promise<RemoteRuntimeProjectRecord> {
  const project = await client.call("projects.add", { rootPath, ...registration });
  const records = coerceProjects([project]);
  if (!records[0]) throw new Error(`Remote ${BRAND.NAME} service did not return a project record.`);
  return records[0];
}
