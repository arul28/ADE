import { execFile, spawn, spawnSync, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_ADE_RELEASE_REPO,
  RELEASE_CHECKSUMS_ASSET,
  RELEASE_DOWNLOAD_TIMEOUT_MS,
  detectRuntimeTargetResult,
  downloadReleaseAsset,
  fetchReleaseManifestJson,
  pickRuntimeReleaseAssetNames,
  readSha256SumsFile,
  releaseAssetUrl,
  runtimeBinaryAssetName,
  runtimeNativeArchiveAssetName,
  sha256File,
} from "../lib/releaseAssets";
import { resolveTrustedWindowsTool } from "../lib/trustedWindowsTools";
import {
  BETA_FEED_MANIFEST_URL,
  parseReleaseManifest,
  updateTrackLabel,
  updateTrackOfVersion,
  type UpdateTrack,
} from "../../../desktop/src/shared/updateTrack";
import { resolveSelectedUpdateTrack } from "../services/runtime/updateTrackStore";
import { ensureDaexCommandBesideBinary, keepDaexLinkOnlyIfItAnswers } from "../services/runtime/daexCommand";
import { applyWindowsDesktopUpdate } from "./windowsDesktopRescue";
import { resolveMachineAdeLayout, resolveReachableMachineDesktopBridgeSocketPath } from "../services/projects/machineLayout";
import { lastFailurePathForMachine } from "../../../desktop/src/main/services/runtime/lastFailureStore";
import { clearBrainStopIntent, noteBrainStopIntent } from "../../../desktop/src/main/services/runtime/liveTurnProjects";
import { BRAND } from "../../../desktop/src/shared/brand";
import {
  announceUpdateTransitionToLocalBrain,
  type UpdateTransitionAnnouncement,
} from "../services/runtime/localBrainUpdateAnnouncement";
import { stripCliNamePrefix } from "../../../desktop/src/shared/cliCommandNames";

type BrainUpdateExecFile = (
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number },
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

const execFileAsync = promisify(execFile) as BrainUpdateExecFile;

const DEFAULT_RELEASE_REPO = DEFAULT_ADE_RELEASE_REPO;
const CHECKSUMS_ASSET = RELEASE_CHECKSUMS_ASSET;
const UPDATE_STATUS_FILE = "update-status.json";
const UPDATE_USER_AGENT = `${BRAND.NAME} brain updater`;
/** How long an install waits for the brain to tell everyone it is updating. */
const UPDATE_ANNOUNCE_BUDGET_MS = 1_500;

export class BrainUpdateUsageError extends Error {}

export type BrainUpdateState =
  | "idle"
  | "staging"
  | "staged"
  | "applying"
  | "restarting"
  | "succeeded"
  | "failed";

export type BrainUpdateStatus = {
  state: BrainUpdateState;
  updatedAt: string;
  message: string;
  version: string | null;
  currentVersion?: string | null;
  target: string | null;
  binaryPath: string | null;
  runtimePath: string | null;
  pid?: number;
  error?: string;
};

type BrainUpdateManifest = {
  version: string;
  repo: string;
  target: string;
  adeHome: string;
  binaryPath: string;
  runtimeTargetDir: string;
  stagedRuntimeRoot: string;
  stagedBinaryPath: string;
  nativeArchivePath: string;
  restartService: boolean;
  createdAt: string;
};

type BrainUpdateOptions = {
  action: "run" | "status" | "check" | "apply-staged";
  repo: string;
  version: string;
  installDir: string | null;
  dryRun: boolean;
  foreground: boolean;
  restartService: boolean;
  manifestPath: string | null;
};

export type BrainUpdateDeps = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  currentVersion?: string;
  now?: () => Date;
  tmpDir?: () => Promise<string>;
  downloadFile?: (url: string, outPath: string) => Promise<void>;
  execFile?: BrainUpdateExecFile;
  spawnDetached?: (command: string, args: string[], options: SpawnOptions) => void;
  runCommand?: typeof runCommand;
  /** Where macOS looks for the installed ADE app. */
  applicationsDirs?: readonly string[];
  /** Reads the Beta feed's `beta.json` (null for a 404). Injected in tests. */
  fetchBetaManifest?: () => Promise<unknown | null>;
  /**
   * Tells the local brain an install is about to stop it, or that one was
   * called off (`announceUpdateTransitionToLocalBrain`). Injected in tests.
   */
  announceUpdateTransition?: (
    socketPath: string,
    announcement: UpdateTransitionAnnouncement,
  ) => Promise<unknown>;
};

/**
 * "latest" on the Beta track is the build the Beta feed names. It never falls
 * back to the stable release: a machine that chose Beta must not be moved to
 * Stable because a feed read failed, and the reverse holds too. A pinned
 * `--version` is used as given.
 */
async function resolveRequestedBrainVersion(
  options: BrainUpdateOptions,
  deps: BrainUpdateDeps,
  env: NodeJS.ProcessEnv,
): Promise<{ version: string; track: UpdateTrack }> {
  const track = resolveSelectedUpdateTrack(deps.currentVersion ?? null, env);
  if (options.version !== "latest" || options.repo !== DEFAULT_RELEASE_REPO) {
    return { version: options.version, track };
  }
  // A switch whose install did not land leaves the choice on one track and
  // the running build on the other. "latest" there would cross tracks without
  // the database check the desktop runs, so it is refused.
  const runningTrack = deps.currentVersion ? updateTrackOfVersion(deps.currentVersion) : track;
  if (runningTrack !== track) {
    throw new Error(
      `This machine's switch to ${updateTrackLabel(track)} didn't finish. Finish it in ${BRAND.NAME} › Settings › General, or pass --version.`,
    );
  }
  if (track !== "beta") return { version: options.version, track };
  let raw: unknown | null;
  try {
    raw = await (deps.fetchBetaManifest ?? (() => fetchReleaseManifestJson(BETA_FEED_MANIFEST_URL)))();
  } catch (error) {
    throw new Error(
      `Could not read the Beta feed (${error instanceof Error ? error.message : String(error)}). This machine follows Beta, so nothing was changed. Try again later.`,
    );
  }
  if (raw === null) {
    throw new Error("There is no Beta build right now. This machine follows Beta, so nothing was changed.");
  }
  const manifest = parseReleaseManifest(raw);
  if (!manifest || manifest.track !== "beta") {
    throw new Error("The Beta feed has no usable build right now. This machine follows Beta, so nothing was changed.");
  }
  return { version: manifest.tag, track };
}

function nowIso(deps: BrainUpdateDeps): string {
  return (deps.now?.() ?? new Date()).toISOString();
}

/** The published target list and its normalization live in `lib/releaseAssets.ts`. */
export function detectRuntimeTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = os.arch(),
): string {
  const detected = detectRuntimeTargetResult(platform, arch);
  if (detected.ok) return detected.target;
  if (detected.reason === "unsupported-target") {
    throw new BrainUpdateUsageError(`Unsupported ${BRAND.NAME} runtime target: ${detected.target}.`);
  }
  throw new BrainUpdateUsageError(
    `${BRAND.NAME} brain update is supported on macOS/Linux arm64/x64 and Windows x64 runtimes; got ${platform}/${arch}.`,
  );
}

export function brainUpdateAssetUrl(repo: string, version: string, assetName: string): string {
  const trimmedRepo = repo.trim();
  const trimmedVersion = version.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(trimmedRepo)) {
    throw new BrainUpdateUsageError(`${BRAND.NAME} brain update --repo must be in owner/repo form.`);
  }
  if (trimmedVersion && trimmedVersion !== "latest" && !/^v?[A-Za-z0-9_.-]+$/.test(trimmedVersion)) {
    throw new BrainUpdateUsageError(`${BRAND.NAME} brain update --version must be a release tag such as v1.2.13.`);
  }
  return releaseAssetUrl(trimmedRepo, trimmedVersion, assetName);
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    throw new BrainUpdateUsageError(`${BRAND.NAME} brain update ${flag} requires a value.`);
  }
  return value;
}

function parseBrainUpdateArgs(rest: string[], env: NodeJS.ProcessEnv): BrainUpdateOptions {
  const args = [...rest];
  if (args[0] === "update") args.shift();
  let action: BrainUpdateOptions["action"] = "run";
  let repo = env.ADE_RELEASE_REPO?.trim() || DEFAULT_RELEASE_REPO;
  let version = env.ADE_VERSION?.trim() || "latest";
  let installDir: string | null = null;
  let dryRun = false;
  let foreground = false;
  let restartService = true;
  let manifestPath: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === "status") {
      action = "status";
      continue;
    }
    if (arg === "check") {
      action = "check";
      dryRun = true;
      continue;
    }
    if (arg === "--repo") {
      repo = readValue(args, i, arg);
      i += 1;
      continue;
    }
    if (arg.startsWith("--repo=")) {
      repo = arg.slice("--repo=".length);
      continue;
    }
    if (arg === "--version") {
      version = readValue(args, i, arg);
      i += 1;
      continue;
    }
    if (arg.startsWith("--version=")) {
      version = arg.slice("--version=".length);
      continue;
    }
    if (arg === "--install-dir") {
      installDir = readValue(args, i, arg);
      i += 1;
      continue;
    }
    if (arg.startsWith("--install-dir=")) {
      installDir = arg.slice("--install-dir=".length);
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--foreground") {
      foreground = true;
      continue;
    }
    if (arg === "--no-restart") {
      restartService = false;
      continue;
    }
    if (arg === "--apply-staged") {
      action = "apply-staged";
      manifestPath = readValue(args, i, arg);
      i += 1;
      continue;
    }
    if (arg.startsWith("--apply-staged=")) {
      action = "apply-staged";
      manifestPath = arg.slice("--apply-staged=".length);
      continue;
    }
    throw new BrainUpdateUsageError(`Unknown ${BRAND.NAME} brain update option: ${arg}`);
  }

  return {
    action,
    repo,
    version,
    installDir,
    dryRun,
    foreground,
    restartService,
    manifestPath,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function readManifest(manifestPath: string): BrainUpdateManifest {
  const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  if (!isRecord(parsed)) {
    throw new BrainUpdateUsageError(`Invalid ${BRAND.NAME} brain update manifest.`);
  }
  const manifest = parsed as Record<string, unknown>;
  const stringField = (key: keyof BrainUpdateManifest): string => {
    const value = manifest[key];
    if (typeof value !== "string" || !value) {
      throw new BrainUpdateUsageError(`Invalid ${BRAND.NAME} brain update manifest: missing ${key}.`);
    }
    return value;
  };
  return {
    // A manifest written from `--version` output may carry the command name
    // (`ade 1.2.3`, or `daex 1.2.3` from a build that printed it).
    version: stripCliNamePrefix(stringField("version")),
    repo: stringField("repo"),
    target: stringField("target"),
    adeHome: stringField("adeHome"),
    binaryPath: stringField("binaryPath"),
    runtimeTargetDir: stringField("runtimeTargetDir"),
    stagedRuntimeRoot: stringField("stagedRuntimeRoot"),
    stagedBinaryPath: stringField("stagedBinaryPath"),
    nativeArchivePath: stringField("nativeArchivePath"),
    restartService: manifest.restartService !== false,
    createdAt: stringField("createdAt"),
  };
}

function updateStatusPath(runtimeDir: string): string {
  return path.join(runtimeDir, UPDATE_STATUS_FILE);
}

async function writeBrainUpdateStatus(
  runtimeDir: string,
  status: BrainUpdateStatus,
): Promise<void> {
  await fsp.mkdir(runtimeDir, { recursive: true });
  const target = updateStatusPath(runtimeDir);
  const tmp = `${target}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(status, null, 2)}\n`, "utf8");
  await fsp.rename(tmp, target);
}

export function readBrainUpdateStatus(env: NodeJS.ProcessEnv = process.env): BrainUpdateStatus {
  const layout = resolveMachineAdeLayout(env);
  const statusPath = updateStatusPath(layout.runtimeDir);
  try {
    const parsed = JSON.parse(fs.readFileSync(statusPath, "utf8")) as unknown;
    if (isRecord(parsed) && typeof parsed.state === "string") {
      return parsed as BrainUpdateStatus;
    }
  } catch {}
  return {
    state: "idle",
    updatedAt: new Date(0).toISOString(),
    message: `No ${BRAND.NAME} brain update has run on this machine.`,
    version: null,
    target: null,
    binaryPath: null,
    runtimePath: null,
  };
}

async function defaultUpdateStagingDir(runtimeDir: string): Promise<string> {
  const updatesDir = path.join(runtimeDir, "updates");
  await fsp.mkdir(updatesDir, { recursive: true });
  return await fsp.mkdtemp(path.join(updatesDir, "update-"));
}

async function defaultDownloadFile(url: string, outPath: string): Promise<void> {
  await downloadReleaseAsset(url, outPath, {
    userAgent: UPDATE_USER_AGENT,
    timeoutMs: RELEASE_DOWNLOAD_TIMEOUT_MS,
  });
}

function runCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string; timeout?: number } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    windowsHide: true,
    ...(options.timeout ? { timeout: options.timeout } : {}),
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

export type BrainServiceRestartResult = ReturnType<typeof runCommand>;

export function requestBrainServiceRestart(
  args: {
    command: string;
    commandArgs: string[];
    env?: NodeJS.ProcessEnv;
  },
  run: typeof runCommand = runCommand,
): BrainServiceRestartResult {
  return run(
    args.command,
    [...args.commandArgs, "--install-service"],
    {
      env: {
        ...(args.env ?? process.env),
        ADE_ALLOW_RUNTIME_SERVICE_SELF_MUTATION: "1",
      },
    },
  );
}

/**
 * What a `serve --install-service` that failed says. It prints its result as
 * JSON, so the status shows the message, not the raw object.
 */
function serviceCommandFailure(result: BrainServiceRestartResult, fallback: string): string {
  // The JSON result names the failure; stderr can hold only a notice (the proxy line).
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    const message = parsed && typeof parsed === "object" ? (parsed as { message?: unknown }).message : null;
    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // Not JSON: stderr or the output is the message.
  }
  return result.stderr || result.stdout || fallback;
}

export function requestBrainServiceStop(
  args: {
    command: string;
    commandArgs: string[];
    env?: NodeJS.ProcessEnv;
  },
  run: typeof runCommand = runCommand,
): BrainServiceRestartResult {
  return run(
    args.command,
    [...args.commandArgs, "--uninstall-service"],
    {
      env: {
        ...(args.env ?? process.env),
        ADE_ALLOW_RUNTIME_SERVICE_SELF_MUTATION: "1",
      },
    },
  );
}

export function requestBrainServiceStatus(
  args: {
    command: string;
    commandArgs: string[];
    env?: NodeJS.ProcessEnv;
  },
  run: typeof runCommand = runCommand,
): BrainServiceRestartResult & { installed: boolean | null } {
  const result = run(
    args.command,
    [...args.commandArgs, "--service-status", "--json"],
    { env: args.env ?? process.env },
  );
  let installed: boolean | null = null;
  if (result.status === 0) {
    try {
      const parsed = JSON.parse(result.stdout) as { installed?: unknown };
      installed = typeof parsed.installed === "boolean" ? parsed.installed : null;
    } catch {
      installed = null;
    }
  }
  return { ...result, installed };
}

function installedRuntimeBinaryName(target: string): string {
  return target.startsWith("win32-") ? "ade.exe" : "ade";
}

function runtimeNodeModulesPath(runtimeRoot: string): string {
  return path.join(runtimeRoot, "node_modules");
}

function runtimeSidecarEnv(
  baseEnv: NodeJS.ProcessEnv,
  runtimeRoot: string,
): NodeJS.ProcessEnv {
  const nodePath = runtimeNodeModulesPath(runtimeRoot);
  return {
    ...baseEnv,
    ADE_RUNTIME_ROOT: runtimeRoot,
    ADE_RUNTIME_NODE_MODULES: nodePath,
    NODE_PATH: baseEnv.NODE_PATH ? `${nodePath}${path.delimiter}${baseEnv.NODE_PATH}` : nodePath,
  };
}

async function verifySha256(filePath: string, expectedHex: string, label: string): Promise<void> {
  const actual = await sha256File(filePath);
  if (actual !== expectedHex.toLowerCase()) {
    throw new Error(`${BRAND.NAME} brain update checksum mismatch for ${label}: expected ${expectedHex}, got ${actual}.`);
  }
}

async function verifyDownloadedAssetChecksums(args: {
  checksumPath: string;
  binaryName: string;
  binaryPath: string;
  nativeArchiveName: string;
  nativeArchivePath: string;
}): Promise<void> {
  const sums = readSha256SumsFile(args.checksumPath);
  const binarySum = sums.get(args.binaryName);
  const nativeArchiveSum = sums.get(args.nativeArchiveName);
  if (!binarySum) {
    throw new Error(`${BRAND.NAME} brain update checksum file is missing ${args.binaryName}.`);
  }
  if (!nativeArchiveSum) {
    throw new Error(`${BRAND.NAME} brain update checksum file is missing ${args.nativeArchiveName}.`);
  }
  await verifySha256(args.binaryPath, binarySum, args.binaryName);
  await verifySha256(args.nativeArchivePath, nativeArchiveSum, args.nativeArchiveName);
}

async function extractArchiveToDirectory(
  archivePath: string,
  targetDir: string,
  deps: BrainUpdateDeps,
): Promise<void> {
  await fsp.mkdir(targetDir, { recursive: true });
  // A bare "tar" on Windows resolves through PATH, which a caller controls; pin
  // it to System32's bsdtar so the extraction path cannot be shimmed.
  const platform = deps.platform ?? process.platform;
  const tarCommand = platform === "win32" ? resolveTrustedWindowsTool("tar") : "tar";
  const result = (deps.runCommand ?? runCommand)(tarCommand, ["-xzf", archivePath, "-C", targetDir]);
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `Failed to extract ${BRAND.NAME} native runtime dependencies.`);
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isNodeErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

async function promoteStagedNativeRuntime(manifest: BrainUpdateManifest): Promise<string | null> {
  if (!(await pathExists(path.join(manifest.stagedRuntimeRoot, "node_modules")))) {
    throw new Error(`Staged ${BRAND.NAME} native runtime dependencies are missing node_modules.`);
  }

  const parent = path.dirname(manifest.runtimeTargetDir);
  const backupPath = path.join(parent, `.${path.basename(manifest.runtimeTargetDir)}.previous-${process.pid}`);
  await fsp.mkdir(parent, { recursive: true });
  await fsp.rm(backupPath, { recursive: true, force: true });

  let hasBackup = false;
  try {
    await fsp.rename(manifest.runtimeTargetDir, backupPath);
    hasBackup = true;
  } catch (error) {
    if (!isNodeErrnoException(error) || error.code !== "ENOENT") {
      throw error;
    }
  }

  try {
    await fsp.rename(manifest.stagedRuntimeRoot, manifest.runtimeTargetDir);
    return hasBackup ? backupPath : null;
  } catch (error) {
    if (hasBackup) {
      try {
        await fsp.rename(backupPath, manifest.runtimeTargetDir);
      } catch (restoreError) {
        throw new Error(
          `${BRAND.NAME} native runtime promotion failed (${error instanceof Error ? error.message : String(error)}); `
          + `restoring the previous runtime also failed: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}. `
          + `Recovery files remain at ${backupPath}.`,
          { cause: error },
        );
      }
    }
    throw error;
  }
}

async function rollbackPromotedNativeRuntime(
  manifest: BrainUpdateManifest,
  backupPath: string | null,
): Promise<void> {
  await fsp.rm(manifest.runtimeTargetDir, { recursive: true, force: true });
  if (backupPath) {
    await fsp.rename(backupPath, manifest.runtimeTargetDir);
  }
}

const WINDOWS_DEFERRED_STAGING_CLEANUP = [
  "$ErrorActionPreference='SilentlyContinue';",
  "$target=$env:ADE_BRAIN_UPDATE_CLEANUP_DIR;",
  "$parentPid=[int]$env:ADE_BRAIN_UPDATE_CLEANUP_PARENT_PID;",
  "Wait-Process -Id $parentPid -ErrorAction SilentlyContinue;",
  "for ($attempt=0; $attempt -lt 20; $attempt++) {",
  "  Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue;",
  "  if (-not (Test-Path -LiteralPath $target)) { exit 0 }",
  "  Start-Sleep -Milliseconds 500;",
  "}",
  "exit 1;",
].join(" ");

function isPathInside(parentPath: string, candidatePath: string): boolean {
  const relative = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function cleanupAppliedUpdateStaging(
  stagingDir: string,
  deps: BrainUpdateDeps,
): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const execPath = deps.execPath ?? process.execPath;
  if (platform === "win32" && isPathInside(stagingDir, execPath)) {
    (deps.spawnDetached ?? spawnDetached)(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_DEFERRED_STAGING_CLEANUP],
      {
        env: {
          ...(deps.env ?? process.env),
          ADE_BRAIN_UPDATE_CLEANUP_DIR: stagingDir,
          ADE_BRAIN_UPDATE_CLEANUP_PARENT_PID: String(process.pid),
        },
      },
    );
    return;
  }
  await fsp.rm(stagingDir, { recursive: true, force: true });
}

async function applyStagedBrainUpdate(
  manifestPath: string,
  deps: BrainUpdateDeps,
): Promise<Record<string, unknown>> {
  const manifest = readManifest(manifestPath);
  if (manifest.target === "win32-x64" && !manifest.restartService) {
    throw new BrainUpdateUsageError(
      `${BRAND.NAME} brain update --no-restart is not supported on Windows because replacing the running executable requires re-registering its per-user startup service.`,
    );
  }
  const stagingDir = path.dirname(manifestPath);
  const runtimeDir = path.dirname(manifest.runtimeTargetDir);
  const statusBase = {
    version: manifest.version,
    target: manifest.target,
    binaryPath: manifest.binaryPath,
    runtimePath: manifest.runtimeTargetDir,
    pid: process.pid,
  };
  const result = (
    ok: boolean,
    applied: boolean,
    restarted: boolean,
    message: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    ok,
    action: "update",
    applied,
    restarted,
    ...extra,
    version: manifest.version,
    target: manifest.target,
    binaryPath: manifest.binaryPath,
    runtimePath: manifest.runtimeTargetDir,
    message,
  });
  const writeStatus = (state: BrainUpdateState, message: string, error?: string) =>
    writeBrainUpdateStatus(runtimeDir, {
      ...statusBase,
      state,
      updatedAt: nowIso(deps),
      message,
      error,
    });
  const cleanupStagingDir = () => cleanupAppliedUpdateStaging(stagingDir, deps);
  const cleanupStagingAfterSuccess = async (successMessage: string): Promise<string> => {
    try {
      await cleanupStagingDir();
      return successMessage;
    } catch (error) {
      const cleanupError = error instanceof Error ? error.message : String(error);
      const warningMessage = `${successMessage} Staging cleanup could not complete: ${cleanupError}. Remove ${stagingDir} manually.`;
      await writeStatus("succeeded", warningMessage).catch(() => undefined);
      return warningMessage;
    }
  };
  const platform = deps.platform ?? process.platform;
  const baseEnv = deps.env ?? process.env;
  let windowsServiceStopped = false;
  let windowsServiceWasInstalled = false;
  const serviceEnv = () => ({
    ...runtimeSidecarEnv(baseEnv, manifest.runtimeTargetDir),
    ADE_HOME: manifest.adeHome,
  });
  /**
   * Each stop of the brain below is this update, which the person (or their
   * remote request) accepted: the brain keeps its work for the next start,
   * and the continue cap starts again (`recordPlannedBrainStop`).
   */
  const updatedBrainIntentTarget = {
    runtimeDir: path.dirname(lastFailurePathForMachine({ ADE_HOME: manifest.adeHome })),
    socketPath: resolveMachineAdeLayout({ ...baseEnv, ADE_HOME: manifest.adeHome }, platform).socketPath,
  };
  const noteAcceptedUpdateStop = () => noteBrainStopIntent("accepted_update", updatedBrainIntentTarget);
  /** The stop did not happen: a later plain restart must not start the cap again. */
  const clearAcceptedUpdateStop = () => clearBrainStopIntent(updatedBrainIntentTarget);
  /**
   * Every device and the account directory hear "updating" from the brain
   * before it stops, instead of a plain disconnect. Bounded and best effort:
   * with no brain listening (a standalone or offline update) it just returns.
   */
  const announceUpdateTransition = deps.announceUpdateTransition ?? announceUpdateTransitionToLocalBrain;
  const announceInstall = async (): Promise<void> => {
    await announceUpdateTransition(updatedBrainIntentTarget.socketPath, {
      kind: "installing",
      targetVersion: manifest.version,
      budgetMs: UPDATE_ANNOUNCE_BUDGET_MS,
    }).catch(() => undefined);
  };
  /** The stop did not happen: the brain is still here, so it is not updating. */
  const announceInstallCalledOff = async (): Promise<void> => {
    await announceUpdateTransition(updatedBrainIntentTarget.socketPath, {
      kind: "cleared",
      budgetMs: UPDATE_ANNOUNCE_BUDGET_MS,
    }).catch(() => undefined);
  };
  const restartRolledBackWindowsService = (): string | null => {
    if (!windowsServiceStopped || !windowsServiceWasInstalled || platform !== "win32") return null;
    const rollbackRestart = requestBrainServiceRestart(
      {
        command: manifest.binaryPath,
        commandArgs: ["serve"],
        env: serviceEnv(),
      },
      deps.runCommand ?? runCommand,
    );
    if (rollbackRestart.status === 0) return null;
    return serviceCommandFailure(rollbackRestart, `${BRAND.NAME} brain service rollback restart failed.`);
  };

  // The staged binary is this release's code, already checked against the
  // release checksums and run once for `--version`. Service changes made before
  // the swap go through it rather than the runtime on disk, which may be a
  // build whose service checks are broken.
  const stagedServiceCommand = {
    command: manifest.stagedBinaryPath,
    commandArgs: ["serve"],
    env: { ...runtimeSidecarEnv(baseEnv, manifest.stagedRuntimeRoot), ADE_HOME: manifest.adeHome },
  };

  // Why the desktop app was left alone, carried into every status this update
  // writes so a runtime-only update says so.
  let desktopAppSkipped: string | null = null;
  const withAppNote = (message: string) =>
    desktopAppSkipped ? `${message} The ${BRAND.NAME} app was left alone because ${desktopAppSkipped}.` : message;
  // macOS: the app updated (or already matched) and its runtime now runs the
  // service. The standalone `ade` is still brought to the same version, as a
  // command only: the service stays on the app.
  let macAppOutcome: string | null = null;
  try {
    if (platform === "darwin") {
      // Loaded here: the brain imports this module at startup for its restart
      // helper, and the app half is only needed by an update.
      const { applyMacDesktopUpdate, defaultApplicationsDirs } = await import("./macDesktopUpdate");
      const mac = await applyMacDesktopUpdate({
        targetVersion: manifest.version,
        repo: manifest.repo,
        arch: manifest.target.split("-")[1] ?? os.arch(),
        stagingDir,
        env: baseEnv,
        restartService: manifest.restartService,
        applicationsDirs: deps.applicationsDirs ?? defaultApplicationsDirs(),
        run: deps.runCommand ?? runCommand,
        downloadFile: deps.downloadFile ?? defaultDownloadFile,
        requestAppUpdate: async (targetVersion) => {
          const { requestDesktopAppUpdate } = await import("../services/runtime/desktopAppUpdateBridge");
          return await requestDesktopAppUpdate({
            socketPath: baseEnv.ADE_DESKTOP_BRIDGE_SOCKET_PATH?.trim()
              || resolveReachableMachineDesktopBridgeSocketPath({ ...baseEnv, ADE_HOME: manifest.adeHome }, platform),
            targetVersion,
          });
        },
        stopService: async () => {
          await announceInstall();
          noteAcceptedUpdateStop();
          const stop = requestBrainServiceStop(stagedServiceCommand, deps.runCommand ?? runCommand);
          if (stop.status !== 0) {
            clearAcceptedUpdateStop();
            await announceInstallCalledOff();
          }
          return { ok: stop.status === 0, message: stop.stderr || stop.stdout || `exit ${stop.status}` };
        },
        writeStatus,
      });
      if ("runtimeOnly" in mac) {
        desktopAppSkipped = mac.runtimeOnly;
      } else {
        const { ok, applied, message } = mac.finished;
        // Nothing to bring along: a failed app update changed nothing, and
        // without a standalone `ade` there is no command to update.
        if (!ok || !(await pathExists(manifest.binaryPath))) {
          return result(ok, applied, applied, ok ? await cleanupStagingAfterSuccess(message) : message, applied ? { desktopAppUpdated: true } : {});
        }
        macAppOutcome = message;
      }
    }
    if (platform === "win32") {
      const windows = await applyWindowsDesktopUpdate({
        targetVersion: manifest.version,
        repo: manifest.repo,
        stagingDir,
        env: baseEnv,
        downloadFile: deps.downloadFile ?? defaultDownloadFile,
        stopService: async () => {
          await announceInstall();
          noteAcceptedUpdateStop();
          const stop = requestBrainServiceStop(stagedServiceCommand, deps.runCommand ?? runCommand);
          if (stop.status !== 0) {
            clearAcceptedUpdateStop();
            await announceInstallCalledOff();
          }
          return { ok: stop.status === 0, message: stop.stderr || stop.stdout || `exit ${stop.status}` };
        },
        writeStatus,
      });
      if ("runtimeOnly" in windows) {
        desktopAppSkipped = windows.runtimeOnly;
      } else {
        const { ok, applied, message } = windows.finished;
        return result(ok, applied, applied, ok ? await cleanupStagingAfterSuccess(message) : message, applied ? { desktopAppUpdated: true } : {});
      }
    }
    await writeStatus("applying", withAppNote(`Applying staged ${BRAND.NAME} brain runtime update.`));
    if (platform === "win32" && await pathExists(manifest.binaryPath)) {
      const statusResult = requestBrainServiceStatus(stagedServiceCommand, deps.runCommand ?? runCommand);
      if (statusResult.status !== 0 || statusResult.installed === null) {
        throw new Error(
          statusResult.stderr || statusResult.stdout || `${BRAND.NAME} brain service state could not be read before replacing the Windows runtime.`,
        );
      }
      windowsServiceWasInstalled = statusResult.installed;
      await announceInstall();
      noteAcceptedUpdateStop();
      const stopResult = requestBrainServiceStop(stagedServiceCommand, deps.runCommand ?? runCommand);
      if (stopResult.status !== 0) {
        clearAcceptedUpdateStop();
        await announceInstallCalledOff();
        throw new Error(
          stopResult.stderr || stopResult.stdout || `${BRAND.NAME} brain service could not be stopped before replacing the Windows runtime.`,
        );
      }
      windowsServiceStopped = true;
    }
    await fsp.mkdir(path.dirname(manifest.binaryPath), { recursive: true });
    await fsp.mkdir(path.dirname(manifest.runtimeTargetDir), { recursive: true });
    const replacementPath = path.join(
      path.dirname(manifest.binaryPath),
      `.${path.basename(manifest.binaryPath)}.updating-${process.pid}`,
    );
    const binaryBackupPath = path.join(
      path.dirname(manifest.binaryPath),
      `.${path.basename(manifest.binaryPath)}.previous-${process.pid}`,
    );
    let nativeBackupPath: string | null = null;
    let nativePromoted = false;
    let binaryBackedUp = false;
    let binaryPromoted = false;
    const rollbackPromotedAssets = async () => {
      const rollbackErrors: string[] = [];
      const attempt = async (label: string, action: () => Promise<void>) => {
        try {
          await action();
        } catch (error) {
          rollbackErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      await attempt("staged binary cleanup", () => fsp.rm(replacementPath, { force: true }));
      if (binaryPromoted) {
        await attempt("new binary removal", () => fsp.rm(manifest.binaryPath, { force: true }));
      }
      if (binaryBackedUp) {
        await attempt("previous binary restoration", () => fsp.rename(binaryBackupPath, manifest.binaryPath));
      }
      if (nativePromoted) {
        await attempt(
          "previous native runtime restoration",
          () => rollbackPromotedNativeRuntime(manifest, nativeBackupPath),
        );
      }
      if (rollbackErrors.length > 0) {
        throw new Error(rollbackErrors.join("; "));
      }
    };
    const discardPromotedBackups = async () => {
      await fsp.rm(binaryBackupPath, { force: true }).catch(() => undefined);
      if (nativeBackupPath) {
        await fsp.rm(nativeBackupPath, { recursive: true, force: true }).catch(() => undefined);
      }
    };
    await fsp.copyFile(manifest.stagedBinaryPath, replacementPath);
    await fsp.chmod(replacementPath, 0o755);
    try {
      nativeBackupPath = await promoteStagedNativeRuntime(manifest);
      nativePromoted = true;
      await fsp.rm(binaryBackupPath, { force: true });
      try {
        await fsp.rename(manifest.binaryPath, binaryBackupPath);
        binaryBackedUp = true;
      } catch (error) {
        if (!isNodeErrnoException(error) || error.code !== "ENOENT") {
          throw error;
        }
      }
      await fsp.rename(replacementPath, manifest.binaryPath);
      binaryPromoted = true;
    } catch (error) {
      try {
        await rollbackPromotedAssets();
      } catch (rollbackError) {
        throw new Error(
          `${BRAND.NAME} runtime asset promotion failed (${error instanceof Error ? error.message : String(error)}); `
          + `rollback also failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}. `
          + `Recovery files were retained beside ${manifest.binaryPath} and ${manifest.runtimeTargetDir}.`,
          { cause: error },
        );
      }
      throw error;
    }
    // `daex` beside the standalone `ade`, for installs made before the
    // rename (install.sh and install.ps1 write it now). Best effort, never throws.
    const daexAlias = ensureDaexCommandBesideBinary(manifest.binaryPath);
    if (daexAlias.error) {
      process.stderr.write(`DAEX: cli.daex_alias_failed ${JSON.stringify({ binaryPath: manifest.binaryPath, error: daexAlias.error })}\n`);
    }
    // An update to a release from before the DAEX names (`--version 1.2.137`)
    // would leave a `daex` link that answers "Unknown command": remove it.
    try {
      if (!keepDaexLinkOnlyIfItAnswers(manifest.binaryPath, runtimeSidecarEnv(process.env, manifest.runtimeTargetDir))) {
        process.stderr.write(`DAEX: cli.daex_alias_unsupported ${JSON.stringify({ binaryPath: manifest.binaryPath, version: manifest.version })}\n`);
      }
    } catch (error) {
      process.stderr.write(`DAEX: cli.daex_alias_check_failed ${JSON.stringify({ binaryPath: manifest.binaryPath, error: error instanceof Error ? error.message : String(error) })}\n`);
    }

    if (macAppOutcome != null) {
      const successMessage = `${macAppOutcome} The standalone runtime at ${manifest.binaryPath} is on ${manifest.version} too.`;
      await writeStatus("succeeded", successMessage);
      await discardPromotedBackups();
      const message = await cleanupStagingAfterSuccess(successMessage);
      return result(true, true, manifest.restartService, message, { desktopAppUpdated: true });
    }

    if (!manifest.restartService) {
      const successMessage = withAppNote(`${BRAND.NAME} brain runtime updated. Service restart was skipped.`);
      await writeStatus("succeeded", successMessage);
      await discardPromotedBackups();
      const message = await cleanupStagingAfterSuccess(successMessage);
      return result(true, true, false, message);
    }

    await writeStatus("restarting", `Restarting ${BRAND.NAME} brain service with the updated runtime.`);
    const env = serviceEnv();
    await announceInstall();
    noteAcceptedUpdateStop();
    const restart = requestBrainServiceRestart(
      {
        command: manifest.binaryPath,
        commandArgs: ["serve"],
        env,
      },
      deps.runCommand ?? runCommand,
    );
    if (restart.status !== 0) {
      clearAcceptedUpdateStop();
      // Whichever brain answers now (the old one, or the rolled-back service
      // below) is not updating.
      await announceInstallCalledOff();
      const message = serviceCommandFailure(restart, `${BRAND.NAME} brain service restart failed.`);
      let rollbackMessage = "Update was rolled back.";
      try {
        await rollbackPromotedAssets();
      } catch (error) {
        rollbackMessage = `Rollback failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      const rollbackRestartError = restartRolledBackWindowsService();
      const failureMessage = withAppNote(`${message} ${rollbackMessage}${
        rollbackRestartError ? ` Previous Windows service restart also failed: ${rollbackRestartError}` : ""
      }`);
      await writeStatus("failed", failureMessage, failureMessage);
      return result(false, false, false, failureMessage);
    }

    const successMessage = withAppNote(`${BRAND.NAME} brain updated and service restart requested.`);
    await writeStatus("succeeded", successMessage);
    await discardPromotedBackups();
    const message = await cleanupStagingAfterSuccess(successMessage);
    return result(true, true, true, message);
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    // The app half already landed: say so, so the failed command is not read
    // as an app and brain left apart.
    const baseMessage = macAppOutcome
      ? `${macAppOutcome} Bringing the standalone daex at ${manifest.binaryPath} along failed: ${failure}`
      : failure;
    const rollbackRestartError = restartRolledBackWindowsService();
    const message = withAppNote(rollbackRestartError
      ? `${baseMessage} Previous Windows service restart also failed: ${rollbackRestartError}`
      : baseMessage);
    await writeStatus("failed", message, message).catch(() => undefined);
    return result(false, false, false, message);
  }
}

async function describeMacDesktopAppForPlan(
  env: NodeJS.ProcessEnv,
  deps: BrainUpdateDeps,
): Promise<{ state: "none" | "channel" | "unreadable" | "found"; path: string | null; version: string | null; note: string }> {
  const { defaultApplicationsDirs, findMacDesktopApp } = await import("./macDesktopUpdate");
  const lookup = findMacDesktopApp({
    env,
    applicationsDirs: deps.applicationsDirs ?? defaultApplicationsDirs(),
  });
  switch (lookup.state) {
    case "found":
      return {
        state: "found",
        path: lookup.app.appPath,
        version: lookup.app.version,
        note: `The ${BRAND.NAME} app at ${lookup.app.appPath} (${lookup.app.version}) is updated to the same version, and the background service runs its runtime.`,
      };
    case "channel":
      return { state: "channel", path: null, version: null, note: `${lookup.appName} has no update feed and is left alone.` };
    case "unreadable":
      return { state: "unreadable", path: lookup.appPath, version: null, note: `The version of ${lookup.appPath} can't be read, so the update would change nothing.` };
    default:
      return { state: "none", path: null, version: null, note: `No ${BRAND.NAME} app is installed; only the brain is updated.` };
  }
}

function spawnDetached(command: string, args: string[], options: SpawnOptions): void {
  const child = spawn(command, args, {
    ...options,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

export async function runBrainUpdateCommand(
  rest: string[],
  deps: BrainUpdateDeps = {},
): Promise<Record<string, unknown>> {
  const env = deps.env ?? process.env;
  const options = parseBrainUpdateArgs(rest, env);
  if (options.action === "status") {
    return {
      ok: true,
      action: "update-status",
      status: readBrainUpdateStatus(env),
    };
  }
  if (options.action === "apply-staged") {
    if (!options.manifestPath) {
      throw new BrainUpdateUsageError(`${BRAND.NAME} brain update --apply-staged requires a manifest path.`);
    }
    return applyStagedBrainUpdate(options.manifestPath, deps);
  }

  const resolvedVersion = await resolveRequestedBrainVersion(options, deps, env);
  options.version = resolvedVersion.version;

  const layout = resolveMachineAdeLayout(env, deps.platform ?? process.platform);
  const target = detectRuntimeTarget(deps.platform ?? process.platform, deps.arch ?? os.arch());
  if (target === "win32-x64" && !options.restartService) {
    throw new BrainUpdateUsageError(
      `${BRAND.NAME} brain update --no-restart is not supported on Windows because replacing the running executable requires re-registering its per-user startup service.`,
    );
  }
  // The DAEX names. A release published before them carries only the ADE
  // names; the download below reads which from the release's SHA256SUMS.
  const binaryUrl = brainUpdateAssetUrl(options.repo, options.version, runtimeBinaryAssetName(target));
  const nativeArchiveUrl = brainUpdateAssetUrl(options.repo, options.version, runtimeNativeArchiveAssetName(target));
  const checksumUrl = brainUpdateAssetUrl(options.repo, options.version, CHECKSUMS_ASSET);
  const installDir = path.resolve(options.installDir ?? layout.binDir);
  const binaryPath = path.join(installDir, installedRuntimeBinaryName(target));
  const runtimeTargetDir = path.join(layout.runtimeDir, target);
  const currentVersion = deps.currentVersion ?? null;
  // On a Mac with the ADE app, the app moves with the brain (see
  // macDesktopUpdate.ts); the plan names it so a check says so up front.
  const desktopApp = target.startsWith("darwin-") ? await describeMacDesktopAppForPlan(env, deps) : null;
  const summary = {
    ok: true,
    action: options.action === "check" ? "update-check" : "update",
    dryRun: options.dryRun,
    repo: options.repo,
    requestedVersion: options.version,
    track: resolvedVersion.track,
    currentVersion,
    target,
    binaryUrl,
    nativeArchiveUrl,
    checksumUrl,
    binaryPath,
    runtimePath: runtimeTargetDir,
    restartService: options.restartService,
    ...(desktopApp ? { desktopApp } : {}),
  };

  if (options.dryRun) {
    return {
      ...summary,
      message: `${BRAND.NAME} brain update check passed. Runtime assets are available at the listed release URLs.${desktopApp?.note ? ` ${desktopApp.note}` : ""}`,
    };
  }

  await writeBrainUpdateStatus(layout.runtimeDir, {
    state: "staging",
    updatedAt: nowIso(deps),
    message: `Downloading ${BRAND.NAME} brain runtime update.`,
    version: options.version,
    currentVersion,
    target,
    binaryPath,
    runtimePath: runtimeTargetDir,
    pid: process.pid,
  });

  try {
    const tmpDir = await (deps.tmpDir ?? (() => defaultUpdateStagingDir(layout.runtimeDir)))();
    const stagedBinaryPath = path.join(tmpDir, installedRuntimeBinaryName(target));
    const checksumPath = path.join(tmpDir, CHECKSUMS_ASSET);
    const stagedRuntimeRoot = path.join(tmpDir, "runtime", target);
    const download = deps.downloadFile ?? defaultDownloadFile;
    // The checksums first: they name the assets this release published
    // (`daex-<target>`, or `ade-<target>` for a release before the DAEX names).
    await download(checksumUrl, checksumPath);
    const assetNames = pickRuntimeReleaseAssetNames(readSha256SumsFile(checksumPath), target);
    const nativeArchivePath = path.join(tmpDir, assetNames.nativeArchive);
    await download(brainUpdateAssetUrl(options.repo, options.version, assetNames.binary), stagedBinaryPath);
    await download(brainUpdateAssetUrl(options.repo, options.version, assetNames.nativeArchive), nativeArchivePath);
    await verifyDownloadedAssetChecksums({
      checksumPath,
      binaryName: assetNames.binary,
      binaryPath: stagedBinaryPath,
      nativeArchiveName: assetNames.nativeArchive,
      nativeArchivePath,
    });
    await fsp.chmod(stagedBinaryPath, 0o755);
    await extractArchiveToDirectory(nativeArchivePath, stagedRuntimeRoot, deps);
    const exec = deps.execFile ?? execFileAsync;
    const versionResult = await exec(stagedBinaryPath, ["--version"], {
      env: {
        ...runtimeSidecarEnv(env, stagedRuntimeRoot),
        ADE_CLI_VERSION: "",
      },
      timeout: 30_000,
    });
    const stagedVersion = stripCliNamePrefix(String(versionResult.stdout ?? "").trim()) || options.version;
    const manifest: BrainUpdateManifest = {
      version: stagedVersion,
      repo: options.repo,
      target,
      adeHome: layout.adeDir,
      binaryPath,
      runtimeTargetDir,
      stagedRuntimeRoot,
      stagedBinaryPath,
      nativeArchivePath,
      restartService: options.restartService,
      createdAt: nowIso(deps),
    };
    const manifestPath = path.join(tmpDir, "manifest.json");
    await fsp.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await writeBrainUpdateStatus(layout.runtimeDir, {
      state: "staged",
      updatedAt: nowIso(deps),
      message: `${BRAND.NAME} brain update staged. Applying in a detached helper.`,
      version: stagedVersion,
      currentVersion,
      target,
      binaryPath,
      runtimePath: runtimeTargetDir,
      pid: process.pid,
    });

    if (options.foreground) {
      return await applyStagedBrainUpdate(manifestPath, deps);
    }

    const helperEnv = {
      ...runtimeSidecarEnv(env, stagedRuntimeRoot),
      ADE_HOME: layout.adeDir,
      ADE_ALLOW_RUNTIME_SERVICE_SELF_MUTATION: "1",
      ADE_BRAIN_UPDATE_APPLY: "1",
    };
    (deps.spawnDetached ?? spawnDetached)(
      stagedBinaryPath,
      ["brain", "update", "--apply-staged", manifestPath],
      { env: helperEnv },
    );
    return {
      ...summary,
      dryRun: false,
      stagedVersion,
      detached: true,
      statusPath: updateStatusPath(layout.runtimeDir),
      message:
        `${BRAND.NAME} brain update staged. The current connection may disconnect while the helper restarts the brain service.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeBrainUpdateStatus(layout.runtimeDir, {
      state: "failed",
      updatedAt: nowIso(deps),
      message,
      version: options.version,
      currentVersion,
      target,
      binaryPath,
      runtimePath: runtimeTargetDir,
      pid: process.pid,
      error: message,
    }).catch(() => undefined);
    throw error;
  }
}
