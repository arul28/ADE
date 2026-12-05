import {
  isMachineScopeRootPath,
  isMachineScopeOlderBrainError,
  MACHINE_SCOPE_PROJECT_ID,
  MACHINE_SCOPE_ROOT_PATH,
  THIS_COMPUTER_MACHINE_SCOPE_UPDATE_MESSAGE,
} from "../../../shared/machineScope";
import { BOTS_SCOPE_PROJECT_ID, BOTS_SCOPE_ROOT_PATH, isBotsScopeRootPath } from "../../../shared/botScreen";
import { appControlFrameDemandParams, type AppControlFrameDemand } from "../../../shared/appControlFrameDemand";
import type { RemotePtyDataFilter } from "../pty/ptyDataSubscriptions";
import { readWindowsProcessImages } from "../android/androidEmulatorImage";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { materializeAppImageRuntime } from "./appImageRuntime";
import { runningAppImagePath } from "../native/runningAppImage";
import type { ServiceManagerResult } from "../../../../../ade-cli/src/serviceManager/common";
import { isAdeRuntimeNamedPipePath } from "../../../shared/adeRuntimeIpc";
import { DESKTOP_CLIENT_NAMES } from "../../../shared/runtimeClientNames";
import { actionWaitsWhileRunning } from "../../../shared/adeActionAccess";
import { signalChildProcessTree } from "../shared/utils";
import { terminateProcessTreeAsync } from "../shared/processExecution";
import {
  isRuntimeProtocolCompatible,
  parseRuntimeLastWedge,
  parseRuntimePublishHealth,
  parseRuntimeUnplannedRestart,
} from "../../../shared/adeRuntimeProtocol";
import type {
  RemoteRuntimeActionRequest,
  RemoteRuntimeActionResult,
  RemoteRuntimeBufferedEvent,
  RemoteRuntimeProjectRecord,
  RemoteRuntimeStreamEventsRequest,
  RemoteRuntimeStreamEventsResult,
} from "../../../shared/types/remoteRuntime";
import { isRemoteRuntimeEventCategory } from "../../../shared/types/remoteRuntime";
import type {
  AdeActionRegistryEntry,
  LocalRuntimeStatus,
  RuntimeActivitySummary,
  SyncCloudRelayStatus,
  SyncDeviceRecord,
  SyncDeviceRuntimeState,
  SyncGetStatusArgs,
  SyncPeerDeviceType,
  SyncRoleSnapshot,
} from "../../../shared/types";
import { isBackgroundItemBlocked } from "../../../shared/types/core";
import { APP_FALLBACK_REFUSED_FAILURES, appFallbackReason, type AppFallbackReason } from "./appFallbackPolicy";
import {
  resolveMachineAdeLayout,
  resolveMachineEndpointNames,
  resolveReachableMachineRuntimeSocketPath,
} from "../../../../../ade-cli/src/services/projects/machineLayout";
import { resolveMovedProjectRoot } from "../../../../../ade-cli/src/services/projects/projectMove/moveJournal";
import { requestAdeRuntimeShutdown } from "../../../../../ade-cli/src/serviceManager/runtimeShutdownRequest";
import {
  SYSTEM_PROJECT_REGISTRATION,
  type ProjectRegistrationIntent,
  type ProjectRegistrationSource,
} from "../../../../../ade-cli/src/services/projects/projectRegistry";
import { RuntimeRpcClient, type RuntimeRpcTransport } from "../remoteRuntime/runtimeRpcClient";
import { coerceProjects } from "../remoteRuntime/remoteBootstrap";
import type { Logger } from "../logging/logger";
import {
  getRuntimeServiceStatus,
  getRuntimeServiceStatusAsync,
  type ServiceManagerStatusResult,
} from "../../../../../ade-cli/src/serviceManager";
import { ADE_RUNTIME_SERVICE_NAME as RUNTIME_SERVICE_NAME, isPidAlive } from "../../../../../ade-cli/src/serviceManager/common";
import { readWindowsServicePidRecord } from "../../../../../ade-cli/src/serviceManager/installWindows";
import { RUNTIME_SERVICE_START_WAIT_MS } from "../../../../../ade-cli/src/serviceManager/runtimeServiceBudgets";
import { buildPackagedRuntimeNodePath, type PackagedRuntimeNodePathOptions } from "../runtime/packagedNodePath";
import { readLastFailure } from "../runtime/lastFailureStore";
import { withTimeout } from "../shared/withTimeout";
import { readProcessStartTimeMs } from "../processes/processStartTime";
import { askOlderBrainToShutDown, decideOlderBrainRetirement } from "./olderBrainRetirement";
import type { AdeRecoveryErrorCode } from "../../../shared/types/recovery";
import {
  LOCAL_RELEASE_BUILD_OUTPUT_RUNTIME_MESSAGE,
  LOCAL_RUNTIME_UPDATE_IN_PROGRESS_MESSAGE,
  isRemoteServiceConnectionDropped,
  isRemoteServiceMethodFailure,
} from "../../../shared/runtimeErrors";
import type { RuntimeHealthSnapshot } from "../../../shared/types/storage";
import { isReplaySafeAdeAction } from "../../../shared/adeActionAccess";
import { runtimeActionReplyError } from "../../../shared/runtimeActionReplyError";
import { expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { codedError, parseCodedErrorMessage, PROJECT_FOLDER_TOO_SLOW_CODE } from "../../../shared/codedError";
import {
  LOCAL_RUNTIME_ACTION_REGISTRY_TIMEOUT_MS,
  LOCAL_RUNTIME_ACTIVITY_SUMMARY_TIMEOUT_MS,
  LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS,
  LOCAL_RUNTIME_PROJECT_TIMEOUT_MS,
  LOCAL_RUNTIME_STARTUP_CONNECT_MAX_MS,
  LOCAL_RUNTIME_SYNC_TIMEOUT_MS,
  localRuntimeActionTimeoutMs,
  localRuntimeSourceCliStartupConnectMaxMs,
} from "./localRuntimeTimeoutPolicy";
import { callerReportsFailureParam, isInCapturedIpcCall } from "../../sentry/ipcCallScope";
import { addSentryBreadcrumb } from "../../../shared/sentry/capture";
import { forwardSignalToSentry } from "../../../shared/sentry/logBridge";
import { BRAND } from "../../../shared/brand";
import { defaultHomeSpellings } from "../../../shared/adeDirNames";

/** The machine scope as a project record, so the per-root calls reach it unchanged. */
const MACHINE_SCOPE_PROJECT_RECORD: RemoteRuntimeProjectRecord = {
  projectId: MACHINE_SCOPE_PROJECT_ID,
  rootPath: MACHINE_SCOPE_ROOT_PATH,
  displayName: "This computer",
  addedAt: 0,
  lastOpenedAt: 0,
  gitOriginUrl: null,
};
/** This computer's bots scope as a project record (a scout's own screen pin). */
const BOTS_SCOPE_PROJECT_RECORD: RemoteRuntimeProjectRecord = {
  projectId: BOTS_SCOPE_PROJECT_ID,
  rootPath: BOTS_SCOPE_ROOT_PATH,
  displayName: BRAND.BOTS_NAME,
  addedAt: 0,
  lastOpenedAt: 0,
  gitOriginUrl: null,
};
const SLOW_ACTION_THRESHOLD_MS = 500;
/**
 * A slow action that keeps being slow (a status poll every few seconds) says
 * everything the first time: it is a warn once per action in this window,
 * with how many it left at info since, which stay in the local log.
 */
const SLOW_ACTION_WARN_INTERVAL_MS = 10 * 60_000;
const RUNTIME_HEALTH_WINDOW_MS = 24 * 60 * 60_000;
// Disk scans and project-health checks are slow by design, and Settings →
// Health runs them when it opens. Counting them made the page report its own
// scans as the service being slow.
const RUNTIME_HEALTH_EXCLUDED_DOMAINS: ReadonlySet<string> = new Set(["storage", "project_health"]);
const LOCAL_RUNTIME_STARTUP_PROBE_TIMEOUT_MS = 2_000;
const LOCAL_RUNTIME_STARTUP_RETRY_MS = 250;
// Ring-cap the in-memory slow-action window so a sustained slow-call storm can
// never grow this array without bound (the very failure mode we are surfacing).
const RUNTIME_HEALTH_MAX_SAMPLES = 5_000;

type LocalRuntimeConnection = {
  client: RuntimeRpcClient;
  child: ChildProcess | null;
  socketPath: string;
};

/** A call that was slow, or one that failed with its `domain.action` and error message. */
type HealthSample =
  | { at: number; failed: false; totalMs: number }
  | { at: number; failed: true; action: string; error: string };

/** How many failing actions the health snapshot names, most frequent first. */
const RUNTIME_HEALTH_TOP_FAILURES = 5;

type RuntimeEventNotification = {
  subscriptionId: string;
  projectId: string;
  event: RemoteRuntimeBufferedEvent;
  eventEpoch: string | null;
};

type RuntimeServiceManagerOutput = {
  ok: boolean | null;
  path: string | null;
  message: string | null;
  /** The installer left a live brain that has not answered yet; see `ServiceManagerResult.starting`. */
  starting: boolean;
  /** The installer actually (re)started the service child; see `ServiceManagerResult.restarted`. */
  restarted: boolean;
  /** The installer's typed failure stage; see `ServiceManagerResult.failureStep`. */
  failureStep: string | null;
};

/**
 * Outcome of one `serve --install-service` / `serve --uninstall-service` child
 * run. `timedOut` is its own variant because the child was killed before it
 * could say anything: there is no exit code or output to interpret.
 */
type ServiceManagerCommandResult =
  | { timedOut: true }
  | {
    timedOut: false;
    code: number | null;
    stdout: string;
    stderr: string;
    parsed: RuntimeServiceManagerOutput | null;
  };

type LocalRuntimeConnectionPoolOptions = {
  disableSync?: boolean;
  preferServiceRepair?: boolean;
  /**
   * Off-main-thread service-status probe. Defaults to
   * {@link defaultQueryServiceStatusAsync}. This is the only probe seam: the
   * status probe is never allowed to run synchronously on the main thread.
   */
  queryServiceStatusAsync?: () => Promise<ServiceManagerStatusResult>;
  /** Test seam: bound on `serve --install-service`. Defaults to the module constant. */
  serviceInstallTimeoutMs?: number;
  onRuntimeStatusChange?: (status: LocalRuntimeStatus) => void;
  /**
   * Invoked when the pool enters or leaves isolated (no-sync fallback) mode.
   * "isolated" fires once per degradation, "primary" once per recovery.
   */
  onRuntimeModeChange?: (mode: "primary" | "isolated") => void;
};

/** Brain lifecycle steps an error report keeps (`diagnosticSnapshot().history`). */
const BRAIN_HISTORY_LIMIT = 25;

type LocalRuntimeNodePathOptions = PackagedRuntimeNodePathOptions;

const LOCAL_RUNTIME_SERVICE_UNINSTALL_TIMEOUT_MS = 20_000;
// `serve --install-service` does an unload → reap → load handover, so it is
// allowed longer than the uninstall — but never forever: a wedged installer
// used to pin `serviceInstallPromise` and block every later install.
// Must cover the installer's own waits: the shared handover budget
// (RUNTIME_SERVICE_HANDOVER_TIMEOUT_MS, 30 s) plus one blocking probe overrun,
// predecessor termination and the launchctl round-trips. A child killed at
// this deadline reads as a failed install even when launchd's replacement is
// coming up, so the budget errs long.
const LOCAL_RUNTIME_SERVICE_INSTALL_TIMEOUT_MS = RUNTIME_SERVICE_START_WAIT_MS;
/**
 * How long a freshly (re)installed service gets to answer on the socket before
 * the desktop gives up on it.
 *
 * The same size as the install budget, and spent *after* it rather than
 * instead of it: `tryRepairServiceConnection` runs the install first and then
 * this connect loop, so a brain the installer returned as `starting` gets a
 * second full window to come up (and one `createConnection` can therefore stay
 * pending for up to about twice RUNTIME_SERVICE_START_WAIT_MS).
 */
const LOCAL_RUNTIME_SERVICE_REPAIR_CONNECT_TIMEOUT_MS = RUNTIME_SERVICE_START_WAIT_MS;
/**
 * How long `drain()` waits for work already in flight before teardown.
 *
 * Bounded on purpose: the point is to let a call that is already inside a
 * connect/repair settle instead of being killed by teardown, not to hold quit
 * hostage to a brain that is never going to answer. Past this the shutdown
 * sequence proceeds and `dispose()` tears the pool down under whatever is left,
 * exactly as it did before — so a wedged runtime still costs a bounded delay.
 */
const LOCAL_RUNTIME_DRAIN_TIMEOUT_MS = 2_000;

/**
 * The pool's own "used after quit started" invariant (disposed, or admission
 * closed), told apart from errors the runtime returns.
 */
class LocalRuntimePoolClosedError extends Error {}
/**
 * How long quit gives this desktop's own brain to exit after it is asked to
 * shut down, on Windows, before the brain is force-killed. The request and the
 * wait share this one budget. 3 s is the quit budget the user approved for the
 * round-4 Windows fixes. See `stopOwnedRuntimeCooperatively`.
 */
const LOCAL_RUNTIME_QUIT_BRAIN_BUDGET_MS = 3_000;
/** Runs beside quit's 2 s telemetry flush, so a brain that exits on SIGTERM costs nothing extra. */
const LOCAL_RUNTIME_QUIT_POSIX_BRAIN_BUDGET_MS = 2_000;
const LOCAL_RUNTIME_STATUS_REFRESH_TIMEOUT_MS = 2_000;
// The Windows service probe itself costs ~2.1s (two PowerShell spawns), so the
// off-thread child needs generous headroom before it is treated as unanswerable.
const LOCAL_RUNTIME_SERVICE_STATUS_TIMEOUT_MS = 15_000;
// How old a cached service-health snapshot may be when a status read finds it.
// Windows probes are expensive (~14 child processes each), so while the pool is
// connected to the machine service's own brain a snapshot is kept for the long
// window instead; see `serviceHealthReadMaxAgeMs`.
const SERVICE_HEALTH_READ_MAX_AGE_MS = 2_000;
/**
 * An unreadable service status is read once more after this long before the
 * window falls back to a brain of its own: a cold PowerShell or a supervisor
 * between two restarts reads as "unreadable" for a moment.
 */
const SERVICE_STATUS_UNREADABLE_RECHECK_MS = 3_000;
const SERVICE_HEALTH_STEADY_MAX_AGE_MS = 5 * 60_000;
const PLACEHOLDER_RUNTIME_VERSION = "0.0.0";
const LOCAL_RUNTIME_OUTPUT_LINE_MAX_CHARS = 4_000;
const LOCAL_RUNTIME_OUTPUT_BUFFER_MAX_CHARS = 16_000;
const COALESCED_LOCAL_RUNTIME_ACTIONS = new Set([
  "chat.listSessions",
  // Exact duplicate destructive requests share one in-flight result. This is
  // not a retry: mutations still have maxAttempts=1, and different arguments
  // or sequential invocations remain independent.
  "lane.archive",
  "lane.delete",
  "lane.unarchive",
  "layout.get",
  "project_config.get",
  "pty.resize",
  "session.list",
  "tiling_tree.get",
]);

/**
 * Collapse the equivalent spellings of one Windows named pipe onto a single
 * comparison key.
 *
 * Win32 accepts `/` and `\` interchangeably in a pipe path and matches pipe
 * names case-insensitively, so `\\.\pipe\ade-runtime-stable-abc`,
 * `//./pipe/ade-runtime-stable-abc`, and `\\.\pipe\ADE-Runtime-Stable-ABC` all
 * address the *same* pipe. `isAdeRuntimeNamedPipePath` already encodes that by
 * accepting both separator forms after lowercasing.
 *
 * This value is a comparison key ONLY. It is deliberately not a valid
 * substitute for the caller's address: callers keep using the original
 * `socketPath` to connect, listen, probe, log, and report, so the lowercasing
 * here can never reach a real endpoint.
 */
function namedPipeComparisonKey(socketPath: string): string {
  return socketPath.trim().replace(/\//g, "\\").toLowerCase();
}

function normalizeComparableSocketPath(socketPath: string): string {
  if (socketPath.startsWith("tcp://")) return socketPath;
  if (isAdeRuntimeNamedPipePath(socketPath)) return namedPipeComparisonKey(socketPath);
  // POSIX socket paths stay case-sensitive: `/tmp/ADE.sock` and `/tmp/ade.sock`
  // are genuinely different files.
  return path.resolve(socketPath);
}

/**
 * The stable/alpha/beta runtime endpoints for this user, so the primary-socket
 * guard also refuses to spawn an app-owned brain onto a *sibling* channel's
 * endpoint.
 *
 * Derived through `resolveMachineAdeLayout` rather than hand-built, because the
 * endpoint is a filesystem socket on macOS/Linux but a per-user named pipe on
 * Windows. Hardcoding `~/.ade{,-alpha,-beta}/sock/ade.sock` made this set
 * unmatchable on Windows, silently disabling the cross-channel half of the
 * guard there.
 */
function defaultChannelRuntimeSocketPaths(): Set<string> {
  // `windowsChannelIdentity` prefers ADE_RUNTIME_SERVICE_NAME / ADE_PACKAGE_CHANNEL
  // over the channel inferred from the home directory name. Both must be dropped
  // while enumerating, or this process's own channel would pin all three homes to
  // a single pipe and the other two channels would drop out of the set.
  const {
    ADE_RUNTIME_SERVICE_NAME: _ignoredServiceName,
    ADE_PACKAGE_CHANNEL: _ignoredPackageChannel,
    ...channelEnv
  } = process.env;
  // Every name each channel's brain answers on: on Windows that includes the
  // pipe names an older ADE derived (`resolveMachineEndpointNames`).
  // Both names of each channel's home (DAEX-WINDOW: the old names until the window ends).
  return new Set([...defaultHomeSpellings(null), ...defaultHomeSpellings("alpha")].flatMap((home) =>
    resolveMachineEndpointNames({
      ...channelEnv,
      ADE_HOME: home,
    }).runtime
  ).map(normalizeComparableSocketPath));
}

/**
 * The machine brain endpoint to dial: the env override, else this machine's
 * brain name, or on Windows an older pipe name when only an older brain
 * listens on one (`resolveReachableMachineRuntimeSocketPath`).
 */
function machineRuntimeSocketPathToDial(): string {
  return process.env.ADE_RUNTIME_SOCKET_PATH?.trim() || resolveReachableMachineRuntimeSocketPath();
}

function isPrimaryMachineRuntimeSocketPath(
  socketPath: string,
  layoutSocketPath: string,
): boolean {
  const normalizedSocketPath = normalizeComparableSocketPath(socketPath);
  if (normalizedSocketPath === normalizeComparableSocketPath(layoutSocketPath)) {
    return true;
  }
  return defaultChannelRuntimeSocketPaths().has(normalizedSocketPath);
}

function primaryRuntimeSpawnBlockedMessage(socketPath: string): string {
  return (
    `${BRAND.NAME} runtime is unavailable at ${socketPath}; refusing to spawn an app-owned brain ` +
    `on a primary channel socket. Start or repair the ${BRAND.NAME} background service instead.`
  );
}

function codedRecoveryError(message: string, code: AdeRecoveryErrorCode): Error & { code: AdeRecoveryErrorCode } {
  return Object.assign(new Error(message), { code });
}

function probeSocketHasOwner(socketPath: string, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    const finish = (owned: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(owned);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function stableActionValue(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stableActionValue);
  const record = value as Record<string, unknown>;
  return Object.keys(record)
    .sort()
    .reduce<Record<string, unknown>>((next, key) => {
      const item = record[key];
      if (item !== undefined) next[key] = stableActionValue(item);
      return next;
    }, {});
}

function coalescedLocalRuntimeActionKey(
  rootPath: string,
  request: RemoteRuntimeActionRequest,
): string | null {
  const actionKey = `${request.domain}.${request.action}`;
  if (!COALESCED_LOCAL_RUNTIME_ACTIONS.has(actionKey)) return null;
  return JSON.stringify({
    rootPath: path.resolve(rootPath),
    domain: request.domain,
    action: request.action,
    arg: stableActionValue(request.arg),
    args: stableActionValue(request.args),
    argsList: stableActionValue(request.argsList),
    // A call the desktop reports must not share a promise with one it does not.
    callerReportsFailure: isInCapturedIpcCall(),
  });
}

function isSameProjectRegistrationIntent(
  left: ProjectRegistrationIntent,
  right: ProjectRegistrationIntent,
): boolean {
  return left.catalogVisibility === right.catalogVisibility
    && left.registrationSource === right.registrationSource;
}

function cachedProjectSatisfiesRegistration(
  project: RemoteRuntimeProjectRecord,
  registration: ProjectRegistrationIntent,
): boolean {
  // The default runtime-auto registration is only an internal lookup: callers
  // need a projectId so they can route an action. Any cached registration for
  // the same normalized root already satisfies that requirement. In
  // particular, do not overwrite a foreground recent/desktop registration
  // with system/runtime-auto on every action — that metadata ping-pong forced a
  // fresh projects.add in front of PTY writes after project switches.
  if (
    isSameProjectRegistrationIntent(registration, SYSTEM_PROJECT_REGISTRATION)
  ) {
    return true;
  }

  return project.catalogVisibility === registration.catalogVisibility
    && project.registrationSource === registration.registrationSource;
}

export function buildLocalRuntimeServeArgs(
  cliPath: string,
  socketPath: string,
  options: { disableSync?: boolean } = {},
): string[] {
  const args = [cliPath, "serve", "--socket", socketPath];
  if (options.disableSync) args.push("--no-sync");
  return args;
}

export function buildLocalRuntimeNodePath(options: LocalRuntimeNodePathOptions = {}): string | undefined {
  return buildPackagedRuntimeNodePath({
    ...options,
    resourcesPath: options.resourcesPath ?? process.resourcesPath,
  });
}

export function buildLocalRuntimeNodeEnv(
  appVersion: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  nodePathOptions: Omit<LocalRuntimeNodePathOptions, "existingNodePath"> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    ADE_DEFAULT_ROLE: "cto",
    ELECTRON_RUN_AS_NODE: "1",
    ADE_CLI_VERSION: appVersion,
  };
  // The desktop owns this runtime as the human/operator surface. A development
  // app can itself be launched from an agent-bound ADE terminal, but that
  // caller context must not leak into the child daemon and silently clamp every
  // desktop RPC connection back down to the agent role.
  delete env.ADE_CHAT_SESSION_ID;
  delete env.ADE_RUN_ID;
  delete env.ADE_STEP_ID;
  delete env.ADE_ATTEMPT_ID;
  delete env.ADE_OWNER_ID;
  const nodePath = buildLocalRuntimeNodePath({ ...nodePathOptions, existingNodePath: baseEnv.NODE_PATH });
  if (nodePath) env.NODE_PATH = nodePath;
  return env;
}

type RuntimeOutputStreamName = "stdout" | "stderr";

/** The last stderr of each brain this process spawned, for a boot that fails before it answers. */
const spawnedRuntimeStderrTails = new WeakMap<ChildProcess, string>();
const SPAWNED_RUNTIME_STDERR_TAIL_CHARS = 400;

export function createLocalRuntimeOutputLogger(args: {
  logger: Logger;
  socketPath: string;
  pid: number | null;
  stream: RuntimeOutputStreamName;
}): { push: (chunk: Buffer | string) => void; flush: () => void } {
  let pending = "";
  const event = args.stream === "stderr" ? "local_runtime.stderr" : "local_runtime.stdout";
  const log = args.stream === "stderr" ? args.logger.warn.bind(args.logger) : args.logger.info.bind(args.logger);

  const emitLine = (rawLine: string, partial: boolean) => {
    if (!rawLine) return;
    const truncated = rawLine.length > LOCAL_RUNTIME_OUTPUT_LINE_MAX_CHARS;
    log(event, {
      socketPath: args.socketPath,
      pid: args.pid,
      line: truncated ? rawLine.slice(0, LOCAL_RUNTIME_OUTPUT_LINE_MAX_CHARS) : rawLine,
      ...(truncated ? { truncated: true, originalChars: rawLine.length } : {}),
      ...(partial ? { partial: true } : {}),
    });
  };

  const flushCompleteLines = () => {
    while (true) {
      const newlineIndex = pending.indexOf("\n");
      if (newlineIndex < 0) break;
      const line = pending.slice(0, newlineIndex);
      pending = pending.slice(newlineIndex + 1);
      emitLine(line, false);
    }
    if (pending.length > LOCAL_RUNTIME_OUTPUT_BUFFER_MAX_CHARS) {
      emitLine(pending, true);
      pending = "";
    }
  };

  return {
    push(chunk) {
      pending += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      pending = pending.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      flushCompleteLines();
    },
    flush() {
      emitLine(pending, true);
      pending = "";
    },
  };
}

/** A `.ts` CLI boots through tsx; a bundled `.cjs` does not. */
function isSourceCliScriptPath(cliPath: string): boolean {
  return /\.[cm]?tsx?$/i.test(cliPath);
}

export function resolveCliScriptPath(): string {
  const override = process.env.ADE_CLI_JS?.trim();
  if (override) return path.resolve(override);

  const candidates = [
    path.join(process.resourcesPath ?? "", "ade-cli", "cli.cjs"),
    path.join(app.getAppPath(), "..", "ade-cli", "dist", "cli.cjs"),
    path.resolve(process.cwd(), "..", "ade-cli", "dist", "cli.cjs"),
  ];
  return candidates.find((candidate) => {
    try {
      return Boolean(candidate) && fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? path.resolve(process.cwd(), "..", "ade-cli", "dist", "cli.cjs");
}

/**
 * Shapes a `runtime service-status --json` payload back into the typed result
 * the in-process probe returns. Anything unparseable is rejected by the caller
 * rather than coerced, so a broken child never invents a "not installed" state.
 */
export function parseRuntimeServiceStatusJson(stdout: string): ServiceManagerStatusResult | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.ok !== "boolean" || record.action !== "status") return null;
  const nullableBool = (value: unknown): boolean | null =>
    typeof value === "boolean" ? value : null;
  const nullableString = (value: unknown): string | null =>
    typeof value === "string" ? value : null;
  return {
    ok: record.ok,
    serviceName: typeof record.serviceName === "string" ? record.serviceName : RUNTIME_SERVICE_NAME,
    action: "status",
    installed: nullableBool(record.installed),
    running: nullableBool(record.running),
    path: nullableString(record.path),
    message: typeof record.message === "string" ? record.message : "",
    ...(typeof record.backgroundItem === "string"
      ? { backgroundItem: record.backgroundItem as ServiceManagerStatusResult["backgroundItem"] }
      : {}),
  } as ServiceManagerStatusResult;
}

/**
 * Service-health probe that never blocks the Electron main thread.
 *
 * On macOS the in-process probe runs its `launchctl` reads with `execFile`
 * (the sync reads cost about 13 ms of main thread, inside the first window's
 * wait for its session at launch). On Linux it is a single `systemctl` call,
 * so it stays exactly as it was. On Windows the same probe costs two
 * `powershell.exe -Command Get-ScheduledTask` spawns; measured on a Windows 11
 * host that is 1,045-1,089 ms each, and `spawnSync` blocks the main thread —
 * which stalls the window message pump, so window drags and unrelated clicks
 * visibly freeze. There it runs in the CLI child process instead, which
 * executes the identical `getRuntimeServiceStatus()` code path.
 */
export async function defaultQueryServiceStatusAsync(): Promise<ServiceManagerStatusResult> {
  if (process.platform !== "win32") return await getRuntimeServiceStatusAsync();
  const cliPath = resolveCliScriptPath();
  const stdout = await new Promise<string | null>((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [cliPath, "runtime", "service-status", "--json"], {
        env: buildLocalRuntimeNodeEnv(process.env.ADE_CLI_VERSION ?? PLACEHOLDER_RUNTIME_VERSION),
        stdio: ["ignore", "pipe", "ignore"],
        detached: false,
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }
    let out = "";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish(null);
    }, LOCAL_RUNTIME_SERVICE_STATUS_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (out.length < LOCAL_RUNTIME_OUTPUT_BUFFER_MAX_CHARS) out += chunk.toString("utf8");
    });
    child.once("error", () => finish(null));
    // The exit code is not the answer — the payload is. `ade runtime
    // service-status --json` exits 1 for every `ok: false` status (supervisor
    // query failure, unreadable scheduled task or Run key), and those carry the
    // diagnostic the About panel needs; some even report `installed: true`.
    // Discarding them here reported "unsupported" for a service that is
    // installed but unreadable. `parseRuntimeServiceStatusJson` is the gate: it
    // rejects anything that is not a status payload, so a child that died
    // without printing one still falls through to the synthesised result.
    child.once("close", () => finish(out));
  });
  const parsed = stdout ? parseRuntimeServiceStatusJson(stdout) : null;
  if (parsed) return parsed;
  // The child could not answer (missing CLI, timeout, unparseable output).
  // Report that honestly instead of falling back to a blocking in-process
  // probe: an "unknown" service health is already a state the callers handle.
  return {
    ok: false,
    serviceName: RUNTIME_SERVICE_NAME,
    action: "status",
    installed: null,
    running: null,
    path: null,
    message: `${BRAND.NAME} background service status could not be read in this session.`,
  } as ServiceManagerStatusResult;
}

export function isLocalChannelBuildOutputPath(targetPath: string): boolean {
  const normalized = path.resolve(targetPath);
  const parts = normalized.split(path.sep).filter(Boolean);
  for (let index = 0; index < parts.length - 2; index += 1) {
    if (
      parts[index] === "apps" &&
      parts[index + 1] === "desktop" &&
      /^release-[^/\\]+$/.test(parts[index + 2] ?? "")
    ) {
      return true;
    }
  }
  return false;
}

export function shouldAutoInstallRuntimeServiceFromPath(targetPath: string): boolean {
  if (process.env.ADE_ALLOW_LOCAL_RELEASE_SERVICE_INSTALL === "1") return true;
  return !isLocalChannelBuildOutputPath(targetPath);
}

export function localReleaseBuildOutputRuntimeBlock(targetPath: string): { cliPath: string; message: string } | null {
  const cliPath = path.resolve(targetPath);
  if (shouldAutoInstallRuntimeServiceFromPath(cliPath)) return null;
  return {
    cliPath,
    message: LOCAL_RELEASE_BUILD_OUTPUT_RUNTIME_MESSAGE,
  };
}

function openSocketTransport(socketPath: string, timeoutMs = 3_000): Promise<RuntimeRpcTransport> {
  return new Promise((resolve, reject) => {
    const socket = isAdeRuntimeNamedPipePath(socketPath)
      ? net.createConnection(socketPath)
      : net.createConnection({ path: socketPath });
    let settled = false;
    let connected = false;
    let closed = false;
    let lastError: Error | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`Timed out connecting to ${BRAND.NAME} service socket: ${socketPath}`));
    }, timeoutMs);
    const closeCallbacks = new Set<() => void>();
    const errorCallbacks = new Set<(error: Error) => void>();
    const fail = (error: Error) => {
      if (!connected) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
        return;
      }
      lastError = error;
      for (const callback of [...errorCallbacks]) {
        try {
          callback(error);
        } catch {
          // Disconnect observers must not turn a socket reset into a process crash.
        }
      }
    };
    socket.on("error", fail);
    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      connected = true;
      clearTimeout(timer);
      socket.on("close", () => {
        closed = true;
        for (const callback of [...closeCallbacks]) {
          try {
            callback();
          } catch {
            // Disconnect observers must not turn a socket close into a process crash.
          }
        }
      });
      resolve({
        onData(callback) {
          socket.on("data", (chunk) => {
            try {
              callback(Buffer.from(chunk));
            } catch {
              socket.destroy();
            }
          });
        },
        onClose(callback) {
          closeCallbacks.add(callback);
          if (closed) queueMicrotask(callback);
        },
        onError(callback) {
          errorCallbacks.add(callback);
          const error = lastError;
          if (error) queueMicrotask(() => callback(error));
        },
        write(data) {
          socket.write(data);
        },
        close() {
          socket.end();
        },
      });
    });
  });
}

type LocalRuntimeConnectionStats = {
  connects: number;
  disconnects: number;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  projectReregistrations: number;
};

function readsChatCreateAndSendCapability(initializeResult: unknown): boolean {
  if (!initializeResult || typeof initializeResult !== "object") return false;
  const capabilities = (initializeResult as { capabilities?: unknown }).capabilities;
  return Boolean(capabilities && typeof capabilities === "object"
    && (capabilities as { chatCreateAndSend?: unknown }).chatCreateAndSend === true);
}

function readsPtyDataFilterCapability(initializeResult: unknown): boolean {
  if (!initializeResult || typeof initializeResult !== "object") return false;
  const capabilities = (initializeResult as { capabilities?: unknown }).capabilities;
  return Boolean(capabilities && typeof capabilities === "object"
    && (capabilities as { ptyDataFilter?: unknown }).ptyDataFilter === true);
}

function localPtyDataIdsSignature(ids: string[] | null): string | null {
  return ids ? ids.join("\0") : null;
}

export function readLocalRuntimeInfo(value: unknown): {
  version: string | null;
  buildHash: string | null;
  defaultRole: string | null;
  pid: number | null;
  syncPort: number | null;
  publishHealth: LocalRuntimeStatus["publishHealth"];
  lastWedge: LocalRuntimeStatus["lastWedge"];
  lastUnplannedRestart: LocalRuntimeStatus["lastUnplannedRestart"];
  minCompatibleProtocol: number | null;
  protocolVersion: number | null;
} {
  const empty = {
    version: null,
    buildHash: null,
    defaultRole: null,
    pid: null,
    syncPort: null,
    publishHealth: null,
    lastWedge: null,
    lastUnplannedRestart: null,
    minCompatibleProtocol: null,
    protocolVersion: null,
  } satisfies ReturnType<typeof readLocalRuntimeInfo>;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return empty;
  }
  const runtimeInfo = (value as { runtimeInfo?: unknown }).runtimeInfo;
  if (!runtimeInfo || typeof runtimeInfo !== "object" || Array.isArray(runtimeInfo)) {
    return empty;
  }
  const info = runtimeInfo as Record<string, unknown>;
  const version = info.version;
  const buildHash = info.buildHash;
  const defaultRole = info.defaultRole;
  const pid = info.pid;
  const syncPort = info.syncPort;
  const parsedPublishHealth = parseRuntimePublishHealth(info.publishHealth);
  const minCompatibleProtocol = info.minCompatibleProtocol;
  const protocolVersion = info.protocolVersion;
  return {
    version: typeof version === "string" && version.trim() ? version.trim() : null,
    buildHash: typeof buildHash === "string" && buildHash.trim() ? buildHash.trim() : null,
    defaultRole: typeof defaultRole === "string" && defaultRole.trim() ? defaultRole.trim() : null,
    pid: typeof pid === "number" && Number.isFinite(pid) && pid > 0 ? Math.floor(pid) : null,
    syncPort:
      typeof syncPort === "number"
      && Number.isInteger(syncPort)
      && syncPort > 0
      && syncPort <= 65_535
        ? syncPort
        : null,
    publishHealth:
      parsedPublishHealth
        ? {
            state: parsedPublishHealth.state,
            failingSinceMs: parsedPublishHealth.failingSinceMs,
            lastLegDurations: parsedPublishHealth.lastLegDurations,
            lastHttpStatus: parsedPublishHealth.lastHttpStatus ?? null,
            lastHttpReason: parsedPublishHealth.lastHttpReason ?? null,
            failedLeg: parsedPublishHealth.failedLeg ?? null,
          }
        : null,
    lastWedge: parseRuntimeLastWedge(info.lastWedge),
    lastUnplannedRestart: parseRuntimeUnplannedRestart(info.lastUnplannedRestart),
    minCompatibleProtocol:
      typeof minCompatibleProtocol === "number"
      && Number.isInteger(minCompatibleProtocol)
      && minCompatibleProtocol > 0
        ? minCompatibleProtocol
        : null,
    protocolVersion:
      typeof protocolVersion === "number"
      && Number.isInteger(protocolVersion)
      && protocolVersion > 0
        ? protocolVersion
        : null,
  };
}

/**
 * Longest an update window may suppress opportunistic repair on its own.
 *
 * The window is opened by the updater and closed when its transaction
 * settles, but a transaction that never settles must not disable recovery for
 * the rest of the session, so the window also expires by itself.
 */
export const LOCAL_RUNTIME_UPDATE_WINDOW_MAX_MS = 120_000;

/**
 * How long each `ade brain update` state counts as "an update owns the
 * service". Bounded so a crashed updater that never writes its last state
 * cannot keep this desktop from ever repairing the service again.
 */
const BRAIN_UPDATE_IN_FLIGHT_MS: Readonly<Record<string, number>> = {
  staged: 2 * 60_000,
  applying: 5 * 60_000,
  restarting: 5 * 60_000,
  // Written right after the restart is REQUESTED; the new brain may not have
  // bound the socket yet.
  succeeded: 60_000,
};

/**
 * The state `ade brain update` (or a remote "Update & restart" that ran it)
 * left in `<adeHome>/runtime/update-status.json`, when it is recent enough to
 * still own the service. Null otherwise, and on any read or parse failure.
 */
function readInFlightBrainUpdate(
  runtimeDir: string,
  nowMs: number = Date.now(),
): { state: string; version: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(runtimeDir, "update-status.json"), "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const state = typeof record.state === "string" ? record.state : "";
  const windowMs = BRAIN_UPDATE_IN_FLIGHT_MS[state];
  if (!windowMs) return null;
  const updatedAtMs = typeof record.updatedAt === "string" ? Date.parse(record.updatedAt) : Number.NaN;
  if (!Number.isFinite(updatedAtMs)) return null;
  const ageMs = nowMs - updatedAtMs;
  // A timestamp from the future is a clock step, not a fresh update.
  if (ageMs < 0 || ageMs > windowMs) return null;
  return { state, version: typeof record.version === "string" ? record.version : null };
}

/** Told to callers whose connect attempt was refused while an update runs. */
export { LOCAL_RUNTIME_UPDATE_IN_PROGRESS_MESSAGE };

const SERVICE_REPAIR_BACKOFF_MS = [0, 5_000, 15_000, 30_000, 60_000] as const;

/**
 * How long to wait before the next opportunistic service repair, given how
 * many have already run since the service last answered compatibly.
 *
 * The first repair is immediate, because genuine recovery has to be fast: a
 * user whose brain just died waits for exactly one install. Every repair after
 * that buys less and costs a CLI process, so they spread out and stop at one a
 * minute. A machine whose runtime keeps answering with the wrong identity —
 * the shape an update leaves behind — used to get one installer per connect
 * attempt, which is one per failing action poll.
 */
export function serviceRepairBackoffMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 0), SERVICE_REPAIR_BACKOFF_MS.length - 1);
  return SERVICE_REPAIR_BACKOFF_MS[index];
}

/**
 * What the machine endpoint said about itself, plus what this app expected to
 * hear. `probeMachineRuntimeIdentity` below answers this shape so the update
 * transaction can check the identity of the service that answered instead of
 * trusting a bare `ok`.
 */
export type MachineRuntimeIdentity = {
  /** The pool's own compatibility verdict for the runtime that answered. */
  ok: boolean;
  version: string | null;
  buildHash: string | null;
  pid: number | null;
  /** Build hash of the CLI this app ships, when it can be computed. */
  expectedBuildHash: string | null;
  /** True when a NEWER protocol-compatible brain answered; never bounce it. */
  compatibleNewer: boolean;
  detail: string;
};

/**
 * How long a recorded identity mismatch may be trusted to still name a real
 * process.
 *
 * A pid alone does not identify a process: the OS recycles pid numbers, so a
 * long-lived record eventually points at something unrelated. On POSIX the
 * start-time check below is the real guard and this is a second one; on Windows
 * there is no `ps`, so this age limit is the only guard there. Ten minutes is
 * far longer than an update's restart step and far shorter than the window in
 * which a busy machine wraps its pid space.
 */
const RUNTIME_IDENTITY_MISMATCH_MAX_AGE_MS = 10 * 60_000;

function isRuntimePidAlive(pid: number | null): boolean {
  if (pid == null || !Number.isFinite(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else. Both
    // platforms report a gone process as ESRCH.
    return (error as NodeJS.ErrnoException | null)?.code === "EPERM";
  }
}

export function computeLocalRuntimeBuildHash(cliPath = resolveCliScriptPath()): string | null {
  try {
    const content = fs.readFileSync(cliPath);
    return createHash("sha256").update(content).digest("hex");
  } catch {
    return null;
  }
}

function isCompatibleRuntimeVersion(args: {
  runtimeVersion: string | null;
  appVersion: string;
  runtimeBuildHash: string | null;
  expectedBuildHash: string | null;
}): boolean {
  if (!args.runtimeVersion) return true;
  if (args.runtimeVersion === args.appVersion) return true;
  return (
    args.runtimeVersion === PLACEHOLDER_RUNTIME_VERSION &&
    args.expectedBuildHash != null &&
    args.runtimeBuildHash === args.expectedBuildHash
  );
}

export function compareRuntimeVersionStrings(left: string | null, right: string | null): number | null {
  if (!left?.trim() || !right?.trim()) return null;
  const parse = (value: string): { core: number[]; prerelease: string[] } | null => {
    const withoutBuild = value.trim().replace(/^v/i, "").split("+")[0] ?? "";
    const match = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/.exec(withoutBuild);
    if (!match) return null;
    return {
      core: match[1].split(".").map((part) => Number.parseInt(part, 10)),
      prerelease: match[2] ? match[2].split(".") : [],
    };
  };
  const comparePrereleaseIdentifier = (a: string, b: string): number => {
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) - Number(b);
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a.localeCompare(b);
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;
  const length = Math.max(leftParts.core.length, rightParts.core.length, 3);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts.core[index] ?? 0;
    const b = rightParts.core[index] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  if (leftParts.prerelease.length === 0 && rightParts.prerelease.length > 0) return 1;
  if (leftParts.prerelease.length > 0 && rightParts.prerelease.length === 0) return -1;
  const prereleaseLength = Math.max(leftParts.prerelease.length, rightParts.prerelease.length);
  for (let index = 0; index < prereleaseLength; index += 1) {
    const a = leftParts.prerelease[index];
    const b = rightParts.prerelease[index];
    if (a == null && b == null) return 0;
    if (a == null) return -1;
    if (b == null) return 1;
    const comparison = comparePrereleaseIdentifier(a, b);
    if (comparison > 0) return 1;
    if (comparison < 0) return -1;
  }
  return 0;
}

type LocalRuntimeVersionSkewState = LocalRuntimeStatus["versionSkew"]["state"];

class LocalRuntimeCompatibilityError extends Error {
  readonly pid: number | null;
  readonly runtimeVersion: string | null;
  readonly runtimeBuildHash: string | null;
  readonly runtimeDefaultRole: string | null;
  readonly skewState: LocalRuntimeVersionSkewState;
  constructor(
    message: string,
    runtimeInfo: {
      pid?: number | null;
      version?: string | null;
      buildHash?: string | null;
      defaultRole?: string | null;
    } = {},
    skewState: LocalRuntimeVersionSkewState = "unknown",
  ) {
    super(message);
    this.name = "LocalRuntimeCompatibilityError";
    this.pid = runtimeInfo.pid ?? null;
    this.runtimeVersion = runtimeInfo.version ?? null;
    this.runtimeBuildHash = runtimeInfo.buildHash ?? null;
    this.runtimeDefaultRole = runtimeInfo.defaultRole ?? null;
    this.skewState = skewState;
  }
}

function closeRuntimeClient(client: RuntimeRpcClient): void {
  try {
    client.close();
  } catch {}
}

/** 0xC000026B: Windows would not start a process because the session is logging off. */
const WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF = 0xC000026B;

// The brain's answer for a project id its registry does not hold. The id is
// the brain's own hash of the folder; this pool caches it per folder, so a
// brain that drops or re-keys the record leaves the pool sending a dead id on
// every call (ADE-DESKTOP-2P and eight sibling issues, one Windows window).
const UNKNOWN_PROJECT_ID_PATTERN = /Unknown projectId: (project_[0-9a-f]+)/;

/** How often one folder may be registered again after the brain forgot its id. */
const STALE_PROJECT_REREGISTER_INTERVAL_MS = 30_000;

/** The project id an error says the brain does not know, or null. */
function unknownProjectIdInError(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return UNKNOWN_PROJECT_ID_PATTERN.exec(message)?.[1] ?? null;
}

// Socket-level codes that mean the connection went away mid-call. Read from
// `Error.code`, never from message text, so a forwarded application message
// that happens to mention ECONNRESET cannot buy itself a retry.
const LOCAL_RUNTIME_TRANSPORT_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ENOTCONN",
]);

export function isLocalRuntimeConnectionDropped(error: Error): boolean {
  // A `Remote DAEX service method X failed (code …)` error is the daemon's own
  // JSON-RPC reply: the socket answered, so whatever went wrong is the brain's,
  // not the transport's. This is checked first and wins, because a brain-side
  // message can quote a transport sentence verbatim — and retrying a brain-side
  // failure would re-run a non-idempotent action against a healthy daemon.
  if (isRemoteServiceMethodFailure(error.message)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === "string" && LOCAL_RUNTIME_TRANSPORT_ERROR_CODES.has(code)) return true;
  // The RPC client surfaces a dropped/closed daemon socket with its sentinel
  // messages (see RuntimeRpcClient.failConnection). A drop happens whenever the
  // daemon restarts or is recycled — e.g. when a desktop rebuild changes the
  // expected build hash and the running daemon is deemed incompatible.
  return isRemoteServiceConnectionDropped(error.message);
}

/**
 * Signal an owned `ade serve` daemon and everything it started.
 *
 * A runtime daemon is not a leaf: it spawns its own `node` children (agent
 * runners, the brain, tool subprocesses). `child.kill()` signals exactly one
 * pid. On POSIX that at least leaves the orphans reparented to init and
 * reachable by group signal; on Windows there is no process group and no
 * reaping parent, so every grandchild survives indefinitely and keeps holding
 * the runtime named pipe -- which is how `ade serve` trees were observed still
 * alive hours after the process that owned them exited.
 *
 * `signalChildProcessTree` is the repo's existing answer to this (process-group
 * signal on POSIX, `taskkill /T` on Windows, same helper `ptyService` and
 * `agentChatService` use), and it falls back to a direct `child.kill()` if the
 * tree signal fails.
 */
function signalRuntimeChildProcess(child: ChildProcess | null, signal: NodeJS.Signals): void {
  if (!child?.pid) return;
  try {
    signalChildProcessTree(child, signal);
  } catch {}
}

async function unlinkSocketIfNotListening(socketPath: string): Promise<void> {
  if (isAdeRuntimeNamedPipePath(socketPath)) return;
  try {
    const transport = await openSocketTransport(socketPath, 150);
    transport.close();
    return;
  } catch {}
  try {
    fs.unlinkSync(socketPath);
  } catch {}
}

function disposeOwnedRuntimeChild(
  child: ChildProcess | null,
  socketPath: string,
  options: { unlinkSocket?: boolean } = {},
): void {
  if (!child?.pid) return;
  let settled = false;
  let cleanupTimer: NodeJS.Timeout | null = null;
  const cleanup = () => {
    if (settled) return;
    settled = true;
    if (cleanupTimer) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    if (options.unlinkSocket) {
      void unlinkSocketIfNotListening(socketPath);
    }
  };
  child.once("exit", cleanup);
  signalRuntimeChildProcess(child, "SIGTERM");
  cleanupTimer = setTimeout(() => {
    signalRuntimeChildProcess(child, "SIGKILL");
    const unlinkTimer = setTimeout(cleanup, 250);
    unlinkTimer.unref?.();
  }, 2_000);
  cleanupTimer.unref?.();
}

/** Node's record that the child exited. Once it has, the pid is reaped and must not be signalled. */
function hasChildExited(child: ChildProcess): boolean {
  return (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;
}

/**
 * Resolves `true` when `child` exits and `false` when `timeoutMs` passes first.
 * Never rejects. The timer is unref'd like the other bounded waits in this file.
 */
function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasChildExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, Math.max(0, timeoutMs));
    timer.unref?.();
    child.once("exit", onExit);
  });
}

async function waitForSocket(socketPath: string, timeoutMs = 10_000): Promise<void> {
  const startedAt = Date.now();
  let lastError: Error | null = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const transport = await openSocketTransport(socketPath, 500);
      transport.close();
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError ?? new Error(`${BRAND.NAME} service socket did not become available: ${socketPath}`);
}

export function parseRuntimeServiceManagerOutput(output: string): RuntimeServiceManagerOutput | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  return {
    ok: typeof record.ok === "boolean" ? record.ok : null,
    path: typeof record.path === "string" && record.path.trim() ? record.path.trim() : null,
    message: typeof record.message === "string" && record.message.trim() ? record.message.trim() : null,
    starting: record.starting === true,
    restarted: record.restarted === true,
    failureStep: typeof record.failureStep === "string" && record.failureStep.trim() ? record.failureStep.trim() : null,
  };
}

function serviceHealthState(
  status: ServiceManagerStatusResult,
): LocalRuntimeStatus["serviceHealth"]["state"] {
  if (!status.ok) return status.installed == null ? "unsupported" : "error";
  if (status.installed === false) return "not_installed";
  if (status.running === true) return "running";
  if (status.installed === true) return "installed";
  return "unknown";
}

const APP_CONTROL_FRAME_DEMAND_TIMEOUT_MS = 5_000;

/**
 * How long a switch back to an already-open project waits for the brain's
 * refusal check. A healthy brain answers in about a millisecond; a frozen one
 * is not waited for.
 */
const OPEN_TAB_REFUSAL_CHECK_TIMEOUT_MS = 1_500;

export class LocalRuntimeConnectionPool {
  private disposed = false;
  private stopping = false;
  private connection: Promise<LocalRuntimeConnection> | null = null;
  private activeConnection: LocalRuntimeConnection | null = null;
  /** Folders the brain answered `project_folder_too_slow` for (see `isKnownRefused`). */
  private readonly refusedRoots = new Set<string>();
  private activeClient: RuntimeRpcClient | null = null;
  /** Connections whose brain advertised `chatCreateAndSend` in its initialize answer. */
  private readonly chatCreateAndSendClients = new WeakSet<RuntimeRpcClient>();
  /** Connections whose brain advertised `ptyDataFilter` in its initialize answer. */
  private readonly ptyDataFilterClients = new WeakSet<RuntimeRpcClient>();
  private activeRuntimePid: number | null = null;
  private activeRuntimeSyncPort: number | null = null;
  private activeRuntimePublishHealth: LocalRuntimeStatus["publishHealth"] = null;
  private activeRuntimeLastWedge: LocalRuntimeStatus["lastWedge"] = null;
  private activeRuntimeLastUnplannedRestart: LocalRuntimeStatus["lastUnplannedRestart"] = null;
  /** One-shot re-reads after connecting to a brain that just came back from a crash (its counts settle). */
  private restartFactRefreshTimers: ReturnType<typeof setTimeout>[] = [];
  private ownedRuntimeChild: ChildProcess | null = null;
  /** The endpoint belongs to the child, even after its active connection resets. */
  private ownedRuntimeSocketPath: string | null = null;
  private appFallback: LocalRuntimeStatus["appFallback"] = null;
  private appFallbackHandoverPending: LocalRuntimeStatus["appFallback"] = null;
  /** Set while an install runs in place of the fallback it stopped. */
  private appFallbackStoppedForInstall: AppFallbackReason | null = null;
  private isolatedRecoveryTimer: NodeJS.Timeout | null = null;
  private isolatedModeActive = false;
  /** The last incompatible brain the primary-socket probe met; see `retireOlderPrimaryBrain`. */
  private lastPrimaryProbeMismatch: { socketPath: string; error: LocalRuntimeCompatibilityError } | null = null;
  /** Pids this desktop already asked to shut down. Each brain is asked once. */
  private readonly retiredOlderBrainPids = new Set<number>();
  private readonly loggedOlderBrainRefusals = new Set<string>();
  private lastIsolatedServiceRepairMs = 0;
  // How many opportunistic service repairs have run since the machine service
  // last answered compatibly, and when the last one started. Together they are
  // the backoff: see `serviceRepairBackoffMs`.
  private serviceRepairAttempts = 0;
  private lastServiceRepairAtMs = 0;
  // The last runtime that answered the machine endpoint with the wrong
  // identity. The update transaction reads it to tell "a new brain answered"
  // apart from "a new brain answered AND the old one is still running".
  private lastRuntimeIdentityMismatch: {
    pid: number | null;
    version: string | null;
    buildHash: string | null;
    observedAt: string;
    /**
     * OS-reported start time of `pid` when the mismatch was recorded, so a
     * recycled pid number cannot pass for the process that answered. Null when
     * the platform cannot tell (Windows, or `ps` unavailable).
     */
    startedAtMs: number | null;
  } | null = null;
  // Wall clock after which an update window stops suppressing repair. Zero
  // means no update is being applied.
  private updateWindowUntilMs = 0;
  /** Logs a brain update's window once, not on every connect attempt inside it. */
  private loggedBrainUpdateWindow = false;
  /** The newest brain lifecycle steps, oldest first, for error reports. */
  private readonly brainHistory: Array<Record<string, unknown>> = [];
  private readonly coalescedActionCalls = new Map<string, Promise<RemoteRuntimeActionResult>>();
  /** Every action call still running, coalesced or not, for `drain()`. */
  private readonly inFlightActionCalls = new Set<Promise<unknown>>();
  private readonly projectsByRoot = new Map<string, RemoteRuntimeProjectRecord>();
  /** When a folder was last registered again because the brain forgot its id. */
  private readonly staleProjectReregisteredAtByRoot = new Map<string, number>();
  /** Connection history for error reports (`diagnosticSnapshot`). */
  private readonly connectionStats: LocalRuntimeConnectionStats = {
    connects: 0,
    disconnects: 0,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    projectReregistrations: 0,
  };
  private readonly projectRegistrationsByRoot = new Map<string, {
    acceptsMatchingWaiters: boolean;
    intent: ProjectRegistrationIntent;
    promise: Promise<RemoteRuntimeProjectRecord>;
  }>();
  /** ISO time of the first install attempt since the last successful connect; see `runServiceInstallBestEffort`. */
  private serviceStartupStreakStartedAt: string | null = null;
  private serviceInstallStatus: LocalRuntimeStatus["serviceInstall"] = {
    state: "not_attempted",
    attempted: false,
    path: null,
    message: "Background service installation has not run in this session.",
    exitCode: null,
    updatedAt: null,
  };
  private serviceHealthStatus: LocalRuntimeStatus["serviceHealth"] = {
    state: "unknown",
    installed: null,
    running: null,
    path: null,
    message: "Background service status has not been checked in this session.",
    checkedAt: null,
  };
  private versionSkewStatus: LocalRuntimeStatus["versionSkew"] = {
    state: "none",
    appVersion: null,
    runtimeVersion: null,
    message: null,
    updatedAt: null,
  };
  private serviceHealthCheckedAtMs = 0;
  private serviceInstallPromise: Promise<void> | null = null;
  private serviceHealthRefreshPromise: Promise<void> | null = null;
  // Wall clock at which the in-flight probe started. A caller can only join
  // that probe when it began recently enough to satisfy its own `maxAgeMs`.
  // Null while the probe is queued and has not begun: it will ask after any
  // caller that joins it, so every caller may join it.
  private serviceHealthRefreshStartedAtMs: number | null = 0;
  // Bumped whenever the service or the connection under it changes through the
  // pool; see `bumpServiceStateGeneration`.
  private serviceStateGeneration = 0;
  // The generation the probe behind the cached snapshot began under. Only the
  // current generation may serve that snapshot, or be joined while it runs.
  private serviceHealthSnapshotGeneration = 0;
  // The brain client the last probe started under, while the pool was steady on
  // it; null when it was not. Only a snapshot taken under the client that is
  // still connected may serve the long window; see `serviceHealthReadMaxAgeMs`.
  private serviceHealthSteadyClient: RuntimeRpcClient | null = null;
  private runtimeStatusRefreshPromise: Promise<void> | null = null;
  /** The last status pushed to the windows, serialized; a refresh that matches it pushes nothing. */
  private lastEmittedRuntimeStatus: string | null = null;
  // Rolling 24 h aggregate of slow (>500 ms) and of failed daemon action calls.
  // Feeds the machine-level runtime-health diagnostic surfaced in Settings.
  private healthSamples: HealthSample[] = [];
  /** `domain.action` → when it last logged slow at warn, and how many it logged at info since. */
  private readonly slowActionWarns = new Map<string, { at: number; quieted: number }>();
  /** Lanes whose App Control frames this desktop's windows show. */
  private appControlFrameLanes: AppControlFrameDemand = [];
  /**
   * projectId → the client that project's event subscriptions run on, and how
   * many are live. Several subscriptions to one project share a connection;
   * the project stops being declared only when the last one ends.
   */
  private readonly frameDemandClients = new Map<string, { client: RuntimeRpcClient; refs: number }>();
  /** Told of each new brain connection (`onConnected`). */
  private readonly connectedListeners = new Set<() => void>();

  constructor(
    private readonly appVersion: string,
    private readonly logger: Logger,
    private readonly options: LocalRuntimeConnectionPoolOptions = {},
  ) {}

  async ensureRunning(): Promise<void> {
    await this.connect();
  }

  getStatus(): LocalRuntimeStatus {
    // Read-only status must never wait on (or block for) the service probe:
    // this runs on every `app.getInfo`/status poll and the Windows probe costs
    // ~2.1s. Kick a background refresh and answer from cache.
    void this.refreshServiceHealth(this.serviceHealthReadMaxAgeMs());
    return this.statusSnapshot();
  }

  /**
   * For a surface the person just opened to read service health (About): probe
   * now when the cached answer is older than the read window, and resolve once
   * it has landed, so the next status read sees the new answer. Not for polls.
   */
  refreshServiceHealthForView(): Promise<void> {
    return this.refreshServiceHealth(SERVICE_HEALTH_READ_MAX_AGE_MS);
  }

  /**
   * For a recovery or a report that chooses what to do from service health. It
   * joins a probe already running only when that probe began within the 2 s read
   * window and in the current service-state generation, and otherwise queues one
   * probe behind it that every later caller shares. So the answer is never the
   * five-minute steady snapshot, and never a probe from before an install, repair,
   * connect, disconnect or mode change. It never probes with
   * `maxAgeMs: 0`: the recovery screen polls this every 2 s, and a probe per call
   * queued behind a ~4 s probe would grow without bound. `getStatus` is the read
   * for polls; `getFreshStatus` is the poll behind `app.getInfo`.
   */
  async getStatusAfterServiceProbe(): Promise<LocalRuntimeStatus> {
    await this.refreshServiceHealth(SERVICE_HEALTH_READ_MAX_AGE_MS);
    return this.statusSnapshot();
  }

  /**
   * How old a cached service-health snapshot a read may serve before it probes
   * again. Only `steadyWindowApplies` gets the long window; everything else
   * (disconnected, connecting, an app-owned fallback, an install in flight, a
   * failed probe) keeps the 2 s window.
   */
  private serviceHealthReadMaxAgeMs(): number {
    return this.steadyWindowApplies() ? SERVICE_HEALTH_STEADY_MAX_AGE_MS : SERVICE_HEALTH_READ_MAX_AGE_MS;
  }

  /**
   * Whether the cached snapshot may be read through the long window: connected
   * to the brain client the snapshot was taken under, and that brain is the
   * machine service's own (see `isServiceHealthSteady`). On every platform: the
   * macOS and Linux probe is cheaper than Windows', but it is a `spawnSync` on
   * the main thread, and status polls asked for one every few seconds while
   * the app sat idle. A brain that goes away clears `activeClient`, which ends
   * the window, and a surface that shows service health still probes on open
   * (`refreshServiceHealthForView`).
   */
  private steadyWindowApplies(): boolean {
    return this.isServiceHealthSteady()
      && this.serviceHealthSteadyClient === this.activeClient;
  }

  /**
   * Connected to the brain this pool expects: the machine service's own, not an
   * app-owned fallback or an isolated runtime, with no service install running
   * and no failed probe waiting to be retried. The pool has no heartbeat; a brain
   * that goes away clears `activeClient` in `onDisconnect`, and that is the
   * signal this reads.
   */
  private isServiceHealthSteady(): boolean {
    return this.activeClient !== null
      && !this.isolatedModeActive
      && this.appFallback === null
      && this.serviceInstallPromise === null
      && this.serviceHealthStatus.state !== "error";
  }

  private runtimeMode(): LocalRuntimeStatus["runtimeMode"] {
    return this.isolatedModeActive ? "isolated" : this.appFallback ? "app_fallback" : "primary";
  }

  private statusSnapshot(): LocalRuntimeStatus {
    return {
      connectionState: this.activeClient
        ? "connected"
        : this.connection
          ? "connecting"
          : "idle",
      pid: this.activeRuntimePid,
      syncPort: this.activeRuntimeSyncPort,
      publishHealth: this.activeRuntimePublishHealth
        ? {
            ...this.activeRuntimePublishHealth,
            lastLegDurations: { ...this.activeRuntimePublishHealth.lastLegDurations },
          }
        : null,
      lastWedge: this.activeRuntimeLastWedge ? { ...this.activeRuntimeLastWedge } : null,
      lastUnplannedRestart: this.activeRuntimeLastUnplannedRestart ? { ...this.activeRuntimeLastUnplannedRestart } : null,
      runtimeMode: this.runtimeMode(),
      appFallback: this.appFallback ? { ...this.appFallback } : null,
      versionSkew: { ...this.versionSkewStatus },
      serviceInstall: { ...this.serviceInstallStatus },
      serviceHealth: { ...this.serviceHealthStatus },
    };
  }

  async getFreshStatus(): Promise<LocalRuntimeStatus> {
    await this.refreshRuntimeDiagnostics();
    return this.getStatus();
  }

  /**
   * A brain that came back from a crash counts the chats and CLI sessions it
   * continued during its first seconds, after this window connected. Two
   * one-shot re-reads pick up the counts for the restart banner; nothing
   * polls. Only while the restart is young.
   */
  private scheduleRestartFactRefresh(restart: LocalRuntimeStatus["lastUnplannedRestart"]): void {
    for (const timer of this.restartFactRefreshTimers) clearTimeout(timer);
    this.restartFactRefreshTimers = [];
    if (!restart) return;
    const ageMs = Date.now() - Date.parse(restart.ts);
    if (!Number.isFinite(ageMs) || ageMs > 3 * 60_000) return;
    for (const delayMs of [12_000, 45_000]) {
      const timer = setTimeout(() => {
        this.restartFactRefreshTimers = this.restartFactRefreshTimers.filter((entry) => entry !== timer);
        void this.refreshRuntimeDiagnostics();
      }, delayMs);
      timer.unref?.();
      this.restartFactRefreshTimers.push(timer);
    }
  }

  private async refreshRuntimeDiagnostics(): Promise<void> {
    if (this.runtimeStatusRefreshPromise) {
      await this.runtimeStatusRefreshPromise;
      return;
    }
    const client = this.activeClient;
    if (!client) return;
    const refresh = (async () => {
      try {
        const value = await client.call("runtime/info", {}, {
          timeoutMs: LOCAL_RUNTIME_STATUS_REFRESH_TIMEOUT_MS,
        });
        if (this.activeClient !== client) return;
        const runtimeInfo = readLocalRuntimeInfo(value);
        if (runtimeInfo.version == null && runtimeInfo.pid == null) return;
        this.activeRuntimePid = runtimeInfo.pid;
        this.activeRuntimeSyncPort = runtimeInfo.syncPort;
        this.activeRuntimePublishHealth = runtimeInfo.publishHealth;
        this.activeRuntimeLastWedge = runtimeInfo.lastWedge;
        this.activeRuntimeLastUnplannedRestart = runtimeInfo.lastUnplannedRestart;
        // `app.getInfo` asks for this every 15 s from each window. A status the
        // same as the last one pushed is not a change: pushing it again would
        // wake every window's status listeners for nothing. Any other change
        // since that push (service health, skew, mode) still goes out here.
        this.emitRuntimeStatusChange({ onlyIfChanged: true });
      } catch (error) {
        this.logger.debug("local_runtime.status_refresh_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })().finally(() => {
      if (this.runtimeStatusRefreshPromise === refresh) {
        this.runtimeStatusRefreshPromise = null;
      }
    });
    this.runtimeStatusRefreshPromise = refresh;
    await refresh;
  }

  private emitRuntimeStatusChange(options: { onlyIfChanged?: boolean } = {}): void {
    const snapshot = this.statusSnapshot();
    const serialized = JSON.stringify(snapshot);
    if (options.onlyIfChanged && serialized === this.lastEmittedRuntimeStatus) return;
    this.lastEmittedRuntimeStatus = serialized;
    try {
      this.options.onRuntimeStatusChange?.(snapshot);
    } catch (error) {
      this.logger.warn("local_runtime.status_listener_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Hears each new connection to this computer's brain: the first one, and
   * every reconnect after the brain restarted or the socket dropped. The pool
   * reconnects on its own schedule (the next call that needs the brain); this
   * only reports it, so a machine-level stream can subscribe again.
   */
  onConnected(listener: () => void): () => void {
    this.connectedListeners.add(listener);
    return () => {
      this.connectedListeners.delete(listener);
    };
  }

  /** True while a connection to the brain is open. */
  hasLiveConnection(): boolean {
    const client = this.activeClient;
    return client != null && !client.isClosed();
  }

  /**
   * One machine-level event stream on this computer's brain: no project, so
   * its notifications carry `projectId: null`. `subscribeMethod` answers
   * `{ subscriptionId }`; the returned `close` stops it with
   * `unsubscribeMethod`. `onEnded` runs once when the connection under a live
   * stream drops; a stream whose subscribe failed rejects instead. Connects as
   * any call does.
   */
  async subscribeMachineEvents(
    request: { subscribeMethod: string; unsubscribeMethod: string; params?: Record<string, unknown> },
    onEvent: (payload: Record<string, unknown>) => void,
    onEnded: () => void,
  ): Promise<() => void> {
    // The open connection as it is: a listener of `onConnected` runs inside the
    // connect, before the pool's pending connection settles.
    const active = this.activeClient;
    const client = active && !active.isClosed() ? active : (await this.connect()).client;
    return await subscribeToMachineRuntimeEvents(client, request, onEvent, onEnded);
  }

  private notifyConnected(): void {
    for (const listener of [...this.connectedListeners]) {
      try {
        listener();
      } catch (error) {
        this.logger.warn("local_runtime.connected_listener_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * Whether the connected brain runs `chat.createSessionAndSend`. False with
   * no connection or an older brain: the caller then makes two calls.
   */
  supportsChatCreateAndSend(): boolean {
    const client = this.activeClient;
    return client != null && !client.isClosed() && this.chatCreateAndSendClients.has(client);
  }

  getRuntimeProcessIds(): number[] {
    const pids = [
      this.activeRuntimePid,
      this.activeConnection?.child?.pid,
      this.ownedRuntimeChild?.pid,
    ].filter((pid): pid is number => (
      typeof pid === "number" && Number.isFinite(pid) && pid > 0 && pid !== process.pid
    ));
    return Array.from(new Set(pids));
  }

  /** Whether this slow call warns, and how many slow calls of it were logged at info since the last warn. */
  private quietRepeatedSlowAction(key: string, atMs: number): { warn: boolean; since: number } {
    const last = this.slowActionWarns.get(key);
    if (last && atMs - last.at < SLOW_ACTION_WARN_INTERVAL_MS) {
      last.quieted += 1;
      return { warn: false, since: 0 };
    }
    // Action names are fixed in code, so the map stays small.
    this.slowActionWarns.set(key, { at: atMs, quieted: 0 });
    return { warn: true, since: last?.quieted ?? 0 };
  }

  private recordHealthSample(domain: string, sample: HealthSample): void {
    if (RUNTIME_HEALTH_EXCLUDED_DOMAINS.has(domain)) return;
    this.healthSamples.push(sample);
    // Keep the window bounded on both age and count.
    const horizon = sample.at - RUNTIME_HEALTH_WINDOW_MS;
    if (this.healthSamples.length > RUNTIME_HEALTH_MAX_SAMPLES || this.healthSamples[0]!.at < horizon) {
      this.healthSamples = this.healthSamples.filter((entry) => entry.at >= horizon);
      if (this.healthSamples.length > RUNTIME_HEALTH_MAX_SAMPLES) {
        this.healthSamples = this.healthSamples.slice(-RUNTIME_HEALTH_MAX_SAMPLES);
      }
    }
  }

  /**
   * A call that failed for good: counted once, after its last attempt, so a
   * dropped connection a retry recovered is not a failure. A refusal the brain
   * marks expected (not found, signed out, declined) is the action answering,
   * not the service failing, and is not counted.
   */
  private recordFailedAction(request: RemoteRuntimeActionRequest, error: Error): void {
    if (expectedErrorKind(error)) return;
    this.recordHealthSample(request.domain, {
      at: Date.now(),
      failed: true,
      action: `${request.domain}.${request.action}`,
      error: error.message.slice(0, 200),
    });
  }

  getRuntimeHealth(nowMs: number = Date.now()): RuntimeHealthSnapshot {
    const horizon = nowMs - RUNTIME_HEALTH_WINDOW_MS;
    const recent = this.healthSamples.filter((sample) => sample.at >= horizon);
    // Prune while we are here so idle pools do not retain a stale window.
    this.healthSamples = recent;
    // A failed call is counted once, as failed, however long it took: a
    // timeout is a failure first.
    const slow = recent.filter((sample) => !sample.failed);
    let p95: number | null = null;
    if (slow.length > 0) {
      const sorted = slow.map((sample) => sample.totalMs).sort((left, right) => left - right);
      // Nearest-rank p95: index ceil(0.95*n)-1, clamped into range.
      const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
      p95 = sorted[rank]!;
    }
    // Which calls failed, so the count can say what it counts. Samples are in
    // time order, so the last error seen for an action is its newest.
    const failures = new Map<string, { action: string; count: number; lastError: string | null }>();
    for (const sample of recent) {
      if (!sample.failed) continue;
      const entry = failures.get(sample.action) ?? { action: sample.action, count: 0, lastError: null };
      entry.count += 1;
      entry.lastError = sample.error;
      failures.set(sample.action, entry);
    }
    return {
      slowActions24h: slow.length,
      slowActionP95Ms: p95,
      failedActions24h: recent.length - slow.length,
      failedActionsTop: [...failures.values()]
        .sort((left, right) => right.count - left.count)
        .slice(0, RUNTIME_HEALTH_TOP_FAILURES),
      sampledAt: new Date(nowMs).toISOString(),
    };
  }

  noteServiceInstallSkipped(message: string): void {
    this.serviceInstallStatus = {
      state: "skipped",
      attempted: false,
      path: null,
      message,
      exitCode: null,
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Refresh the cached service-health snapshot when it is older than
   * `maxAgeMs`. Concurrent callers share one probe: without that, a status poll
   * and a failing connect would each start their own child.
   *
   * Staleness contract: callers that only *read* health (`getStatus`) accept a
   * snapshot up to their read window old (`serviceHealthReadMaxAgeMs`) and never
   * wait; callers that choose a recovery or a report from it wait for a probe
   * within the read window, through `getStatusAfterServiceProbe`; the install
   * and repair path asks with `maxAgeMs: 0`. The cache ages out by time, and it
   * is also invalidated by the service-state generation: a snapshot or a running
   * probe from an earlier generation is never served, because an install, repair,
   * connect, disconnect or mode change since then may have made it describe a
   * service that is gone. Otherwise "fresh" is enforced on the probe itself: a
   * caller joins a probe only if it has not begun yet, or it *started* within its
   * `maxAgeMs`. A `maxAgeMs: 0` caller therefore never adopts a probe that began
   * before the install/repair it is asking about — it queues its own behind a
   * probe that is running, and joins one that has not started.
   */
  private refreshServiceHealth(maxAgeMs = SERVICE_HEALTH_READ_MAX_AGE_MS): Promise<void> {
    const requestedAtMs = Date.now();
    const generation = this.serviceStateGeneration;
    const inFlight = this.serviceHealthRefreshPromise;
    const inFlightStartedAtMs = this.serviceHealthRefreshStartedAtMs;
    // Strictly greater: `Date.now()` has millisecond granularity, so a probe
    // that started in the same tick as a `maxAgeMs: 0` call may still have
    // asked before the install it is being questioned about. At any other
    // `maxAgeMs` this only moves the boundary by a millisecond.
    // Checked before the cache age: a probe still running has not landed, so
    // the cache holds the answer from before it, and a caller inside its window
    // must wait for that probe rather than read the older snapshot.
    const joinable = inFlightStartedAtMs === null
      || (this.serviceHealthSnapshotGeneration === generation && inFlightStartedAtMs > requestedAtMs - maxAgeMs);
    if (inFlight && joinable) return inFlight;
    if (this.serviceHealthSnapshotGeneration === generation && requestedAtMs - this.serviceHealthCheckedAtMs < maxAgeMs) {
      return Promise.resolve();
    }
    const applyStatus = (status: ServiceManagerStatusResult) => {
      this.serviceHealthStatus = {
        state: serviceHealthState(status),
        installed: status.installed,
        running: status.running,
        path: status.path,
        message: status.message,
        checkedAt: new Date().toISOString(),
        backgroundItem: status.backgroundItem ?? null,
      };
    };
    const applyError = (error: unknown) => {
      this.serviceHealthStatus = {
        state: "error",
        installed: null,
        running: null,
        path: null,
        message: error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString(),
      };
      this.logger.warn("local_runtime.service_status_failed", {
        error: this.serviceHealthStatus.message,
      });
    };
    const runProbe = () => {
      // Stamped when the probe actually starts — not when it was queued — so a
      // later caller judges it by the state it can really observe. Holding the
      // cache timestamp here too keeps a probe in flight from being re-armed by
      // the age check while it runs.
      this.serviceHealthRefreshStartedAtMs = Date.now();
      this.serviceHealthCheckedAtMs = this.serviceHealthRefreshStartedAtMs;
      this.serviceHealthSnapshotGeneration = this.serviceStateGeneration;
      this.serviceHealthSteadyClient = this.isServiceHealthSteady() ? this.activeClient : null;
      return (this.options.queryServiceStatusAsync ?? defaultQueryServiceStatusAsync)()
        .then(applyStatus, applyError);
    };
    // A probe queued behind another has not begun, so it reads as not started
    // until `runProbe` runs: every caller that arrives meanwhile joins it.
    this.serviceHealthRefreshStartedAtMs = null;
    // An in-flight probe that started too early for this caller cannot answer
    // it, but running both at once would mean two probe children: queue behind
    // it instead. Its outcome is its own caller's to observe, so a rejection
    // there must not skip this probe.
    const refresh: Promise<void> = (inFlight ? inFlight.catch(() => {}).then(runProbe) : runProbe())
      .finally(() => {
        // Time the cache from when the answer landed, not from when the probe
        // started, so a slow probe cannot immediately re-arm itself.
        this.serviceHealthCheckedAtMs = Date.now();
        if (this.serviceHealthRefreshPromise === refresh) this.serviceHealthRefreshPromise = null;
      });
    this.serviceHealthRefreshPromise = refresh;
    return refresh;
  }

  /**
   * The service or the connection to it changed through the pool: a service
   * child started or settled, or the pool connected, disconnected or changed
   * runtime mode. A probe that began under an older generation may describe the
   * service as it was, so from now on no read joins a probe that began before
   * this, or takes its snapshot. The next read queues one probe, and the reads
   * after it share that probe.
   */
  private bumpServiceStateGeneration(): void {
    this.serviceStateGeneration += 1;
  }

  /** Moves the brain client the pool is connected to. A change of client is a connection change. */
  private setActiveClient(client: RuntimeRpcClient | null): void {
    if (this.activeClient === client) return;
    const previous = this.activeClient;
    this.activeClient = client;
    this.bumpServiceStateGeneration();
    const now = new Date().toISOString();
    if (client) {
      this.connectionStats.connects += 1;
      this.connectionStats.lastConnectedAt = now;
    } else if (previous) {
      this.connectionStats.disconnects += 1;
      this.connectionStats.lastDisconnectedAt = now;
    }
    // A step in the trail of the next error: a failure right after the brain
    // changed is read differently from one in a steady connection.
    addSentryBreadcrumb("brain", client ? "brain.connected" : "brain.disconnected", {
      connects: this.connectionStats.connects,
      runtimeMode: this.runtimeMode(),
      previousPid: this.activeRuntimePid,
    }, client ? "info" : "warning");
  }

  /**
   * The brain connection as an error report describes it: the status the UI
   * shows, the connection history, and the project id this window holds for
   * each folder, so a report of "Unknown projectId" names which folder it was.
   */
  diagnosticSnapshot(): Record<string, unknown> {
    const status = this.statusSnapshot();
    return {
      connectionState: status.connectionState,
      runtimeMode: status.runtimeMode,
      pid: status.pid,
      appVersion: this.appVersion,
      serviceHealth: status.serviceHealth.state,
      versionSkew: status.versionSkew,
      lastWedge: status.lastWedge,
      ...this.connectionStats,
      projects: [...this.projectsByRoot.entries()].map(([rootPath, project]) => ({ rootPath, projectId: project.projectId })),
      history: [...this.brainHistory],
    };
  }

  /**
   * One step in the brain's story for the next error report: which brain
   * connected (pid, version, build), each disconnect, repair and install, and
   * the update windows. A report about a restart shows what led up to it
   * without the user's log files. Never sent on its own.
   */
  private noteBrainHistory(event: string, detail: Record<string, unknown> = {}): void {
    this.brainHistory.push({ at: new Date().toISOString(), event, ...detail });
    if (this.brainHistory.length > BRAIN_HISTORY_LIMIT) this.brainHistory.shift();
  }

  /**
   * Installs (or reinstalls) the service login item, coalescing concurrent
   * callers onto one child process.
   *
   * `forceRestart` does not coalesce onto a plain install: a background install
   * may skip entirely, or may have spawned before the user asked for a restart,
   * so returning its promise would report success without restarting anything.
   * A forced call instead queues behind whatever is in flight and then runs its
   * own forcing install, and becomes the promise later callers coalesce onto.
   */
  async installServiceBestEffort(options: { forceRestart?: boolean } = {}): Promise<void> {
    const inFlight = this.serviceInstallPromise;
    if (inFlight && !options.forceRestart) return inFlight;
    const install: Promise<void> = (inFlight
      // The queued-behind install ran to settle the earlier caller; its outcome
      // is that caller's to report, so failures do not skip the forced run.
      ? inFlight.catch(() => {}).then(() => this.runServiceInstallBestEffort(options))
      : this.runServiceInstallBestEffort(options)
    )
      // Awaited inside the install promise, so an install queued behind this
      // one cannot start while the restored fallback is claiming the socket.
      .finally(() => this.restoreAppFallbackAfterFailedInstall())
      .finally(() => {
        if (this.serviceInstallPromise === install) this.serviceInstallPromise = null;
      });
    this.serviceInstallPromise = install;
    return install;
  }

  /** Settles once any service install already running has finished. */
  async waitForServiceInstall(): Promise<void> {
    await this.serviceInstallPromise?.catch(() => undefined);
  }

  /**
   * Stop and remove the per-user service login item by spawning
   * `serve --uninstall-service` — the same child-process boundary the
   * installer uses; desktop never imports ade-cli service-manager code
   * directly. Throws when the uninstall reports failure so the repair flow
   * does not proceed to exclusive database work with a brain still running.
   */
  async uninstallServiceBestEffort(): Promise<void> {
    const cliPath = resolveCliScriptPath();
    let result: ServiceManagerCommandResult;
    try {
      result = await this.runServiceManagerCommand({
        cliPath,
        flag: "--uninstall-service",
        // A hung `serve --uninstall-service` (e.g. a stuck login-item removal)
        // must not leave the repair flow waiting forever; the timeout kills the
        // child so this throws instead of silently proceeding to exclusive
        // database work.
        timeoutMs: LOCAL_RUNTIME_SERVICE_UNINSTALL_TIMEOUT_MS,
      });
    } catch (error) {
      this.logger.warn("local_runtime.service_uninstall_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    if (result.timedOut) {
      const message = `${BRAND.NAME} service login item removal timed out.`;
      this.logger.warn("local_runtime.service_uninstall_failed", { cliPath, reason: "timeout", message });
      throw new Error(message);
    }
    const { code, stdout: output, stderr: errorOutput, parsed } = result;
    if (code !== 0 || parsed?.ok === false) {
      const message = parsed?.message || errorOutput || output || `${BRAND.NAME} service login item removal failed.`;
      this.logger.warn("local_runtime.service_uninstall_failed", { cliPath, exitCode: code, message });
      throw new Error(message);
    }
    this.serviceInstallStatus = {
      state: "not_attempted",
      attempted: false,
      path: parsed?.path ?? cliPath,
      message: parsed?.message || output || `${BRAND.NAME} service login item was removed.`,
      exitCode: code,
      updatedAt: new Date().toISOString(),
    };
    this.logger.info("local_runtime.service_uninstall_succeeded", { cliPath, exitCode: code });
  }

  /**
   * Runs one `serve <flag>` service-manager child process — the child-process
   * boundary desktop uses instead of importing ade-cli service-manager code —
   * and reports what it did. Install and uninstall share every mechanic here
   * (spawn, output accumulation, single-settle latch, timeout kill, output
   * parse) and differ only in the policy they apply to the result.
   *
   * Rejects when the child cannot be spawned. Resolves `{ timedOut: true }`
   * once the deadline passes, having killed the child, so neither caller can
   * wait forever: a wedged installer used to pin `serviceInstallPromise` and
   * block every later install.
   *
   * `windowsHide` lives here rather than at the call sites so neither caller
   * can flash a console window on Windows by forgetting it.
   */
  private async runServiceManagerCommand(options: {
    cliPath: string;
    executable?: string;
    flag: "--install-service" | "--uninstall-service";
    timeoutMs: number;
    env?: NodeJS.ProcessEnv;
  }): Promise<ServiceManagerCommandResult> {
    return await new Promise<ServiceManagerCommandResult>((resolve, reject) => {
      // The service starts changing as the child starts: a probe that began
      // before this may describe it as it was.
      this.bumpServiceStateGeneration();
      const child = spawn(options.executable ?? process.execPath, options.executable ? ["serve", options.flag] : [options.cliPath, "serve", options.flag], {
        env: options.env ?? buildLocalRuntimeNodeEnv(this.appVersion),
        stdio: ["ignore", "pipe", "pipe"],
        detached: false,
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill("SIGKILL"); } catch { /* child may already be gone */ }
        resolve({ timedOut: true });
      }, options.timeoutMs);
      timer.unref?.();
      child.stdout?.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const output = stdout.trim();
        resolve({
          timedOut: false,
          code,
          stdout: output,
          stderr: stderr.trim(),
          parsed: parseRuntimeServiceManagerOutput(output),
        });
      });
    }).finally(() => {
      // The service was just installed or removed, so a snapshot taken before
      // this settled may no longer describe it: the next read probes again.
      this.serviceHealthSteadyClient = null;
      this.bumpServiceStateGeneration();
    });
  }

  /** Puts the AppImage's service back on its durable standalone runtime, after an aborted update. */
  async reinstallStandaloneService(): Promise<ServiceManagerResult> {
    await this.installServiceBestEffort();
    const { state, path: servicePath, message } = this.serviceInstallStatus;
    return { ok: state === "installed", serviceName: "ade", action: "install", path: servicePath, message: message ?? "" };
  }

  private async runServiceInstallBestEffort(options: { forceRestart?: boolean } = {}): Promise<void> {
    const cliPath = resolveCliScriptPath();
    const releaseBuildBlock = localReleaseBuildOutputRuntimeBlock(cliPath);
    if (releaseBuildBlock) {
      this.serviceInstallStatus = {
        state: "skipped",
        attempted: false,
        path: releaseBuildBlock.cliPath,
        message: releaseBuildBlock.message,
        exitCode: null,
        updatedAt: new Date().toISOString(),
      };
      this.logger.warn("local_runtime.service_install_skipped", {
        cliPath: releaseBuildBlock.cliPath,
        reason: "local_release_build_output",
        message: releaseBuildBlock.message,
      });
      return;
    }
    const socketPath = machineRuntimeSocketPathToDial();
    const runningProbe = await this.probeRuntimeCompatibility(socketPath);
    const runningCompatibilityError = runningProbe?.error ?? null;
    if (
      !runningCompatibilityError
      && runningProbe
      && (runningProbe.compatibleNewer
        || (process.platform === "linux" && !options.forceRestart && !this.appFallback))
    ) {
      this.clearVersionSkewStatus(runningProbe.runtimeInfo.version);
      this.serviceInstallStatus = {
        state: "skipped",
        attempted: false,
        path: cliPath,
        message: runningProbe.compatibleNewer
          ? `Skipped ${BRAND.NAME} service install because the newer running brain is protocol-compatible.`
          : `Skipped ${BRAND.NAME} service install because a compatible brain is already running.`,
        exitCode: null,
        updatedAt: new Date().toISOString(),
      };
      this.logger.info("local_runtime.service_install_skipped", {
        cliPath,
        socketPath,
        reason: runningProbe.compatibleNewer ? "compatible_newer_runtime" : "compatible_running_linux_runtime",
        runtimeVersion: runningProbe.runtimeInfo.version,
        appVersion: this.appVersion,
        runtimePid: runningProbe.runtimeInfo.pid,
      });
      return;
    }
    if (runningCompatibilityError?.skewState === "runtime_newer") {
      this.noteCompatibilityError(runningCompatibilityError);
      this.serviceInstallStatus = {
        state: "skipped",
        attempted: false,
        path: cliPath,
        message: `Skipped ${BRAND.NAME} service install because a newer ${BRAND.NAME} brain is already running.`,
        exitCode: null,
        updatedAt: new Date().toISOString(),
      };
      this.logger.warn("local_runtime.service_install_skipped", {
        cliPath,
        socketPath,
        reason: "preserve_running_runtime",
        skewState: runningCompatibilityError.skewState,
        runtimeVersion: runningCompatibilityError.runtimeVersion,
        appVersion: this.appVersion,
        runtimePid: runningCompatibilityError.pid,
      });
      return;
    }
    let forceRestart = options.forceRestart === true;
    let standalone: Awaited<ReturnType<typeof materializeAppImageRuntime>> | null = null;
    if (runningAppImagePath()) {
      // Never replace files under a live brain unless it is being replaced:
      // a forced install restarts it right after, and the staged update swaps
      // its files atomically. A brain older than this image can't serve it, so
      // it goes too (a person swapped the AppImage by hand). The normal update
      // handoff stops the brain before the new app launches; any other brain
      // that answers is preserved.
      if (runningCompatibilityError?.skewState === "runtime_older") forceRestart = true;
      // The app's own fallback brain runs from this image, not those files, and
      // the install below is what replaces it.
      if (!forceRestart && !this.appFallback && (runningProbe || getRuntimeServiceStatus().running === true)) {
        this.serviceInstallStatus = {
          state: "skipped", attempted: false, path: cliPath,
          message: "A brain is already running; its runtime was left unchanged.",
          exitCode: null, updatedAt: new Date().toISOString(),
        };
        return;
      }
      try {
        standalone = await materializeAppImageRuntime(this.appVersion);
      } catch (error) {
        this.logger.warn("local_runtime.appimage_runtime_prepare_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        this.serviceInstallStatus = {
          state: "failed", attempted: true, path: cliPath,
          message: `Could not prepare the AppImage brain: ${error instanceof Error ? error.message : String(error)}`,
          exitCode: null, updatedAt: new Date().toISOString(),
        };
        return;
      }
    }
    if (this.appFallback) this.appFallbackHandoverPending = this.appFallback;
    // No installer reaps the fallback: systemd only reaps its supervised child,
    // and the launchd and Windows sweeps skip `--no-sync` brains. Release the
    // primary socket before the service brain needs it.
    if (this.appFallback) {
      const child = this.ownedRuntimeChild;
      const reason = this.appFallback.reason;
      if (child && !await this.stopAppFallbackForServiceInstall(child)) return;
      this.appFallbackStoppedForInstall = reason;
      // The child's exit usually clears this; a fallback whose child the pool
      // no longer owns must not stay reported as running.
      this.clearAppFallback("stopped");
    }
    // The streak start, not this attempt's start: installs recur (connect
    // failures re-run them, isolated recovery re-runs them every 60s), and a
    // brain that has not answered since the FIRST of those attempts is what
    // recovery needs to age. The streak resets when a connection succeeds.
    if (this.serviceStartupStreakStartedAt == null) {
      this.serviceStartupStreakStartedAt = new Date().toISOString();
    }
    const attemptStartedAt = this.serviceStartupStreakStartedAt;
    this.serviceInstallStatus = {
      state: "installing",
      attempted: true,
      path: cliPath,
      message: `Installing the ${BRAND.NAME} service login item.`,
      exitCode: null,
      // This transition is happening now; `attemptStartedAt` is the streak
      // marker and the only field that reaches back to the first attempt.
      updatedAt: new Date().toISOString(),
      attemptStartedAt,
    };
    let result: ServiceManagerCommandResult;
    try {
      result = await this.runServiceManagerCommand({
        cliPath,
        executable: standalone?.binary,
        flag: "--install-service",
        // Mirrors the uninstall guard: a wedged `serve --install-service` must
        // not leave the install pending forever — that pins
        // `serviceInstallPromise` and blocks every later install, and leaves
        // Repair spinning.
        timeoutMs: this.options.serviceInstallTimeoutMs ?? LOCAL_RUNTIME_SERVICE_INSTALL_TIMEOUT_MS,
        env: {
          ...(standalone?.env ?? buildLocalRuntimeNodeEnv(this.appVersion)),
          ...(forceRestart ? { ADE_FORCE_RUNTIME_SERVICE_RESTART: "1" } : {}),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.serviceInstallStatus = {
        state: "failed",
        attempted: true,
        path: cliPath,
        message,
        exitCode: null,
        updatedAt: new Date().toISOString(),
        attemptStartedAt,
      };
      this.logger.warn("local_runtime.service_install_failed", { error: message });
      return;
    }
    if (result.timedOut) {
      const message = `${BRAND.NAME} service login item installation timed out.`;
      this.serviceInstallStatus = {
        state: "failed",
        attempted: true,
        path: cliPath,
        message,
        exitCode: null,
        updatedAt: new Date().toISOString(),
        attemptStartedAt,
      };
      this.logger.warn("local_runtime.service_install_failed", { cliPath, reason: "timeout", message });
      return;
    }
    const { code, stdout: output, stderr: errorOutput, parsed } = result;
    const failed = code !== 0 || parsed?.ok === false;
    const statusPath = parsed ? parsed.path : cliPath;
    const payload = {
      cliPath,
      servicePath: parsed?.path ?? null,
      exitCode: code,
      stdout: output || null,
      stderr: errorOutput || null,
    };
    if (!failed) {
      this.serviceInstallStatus = {
        state: "installed",
        attempted: true,
        path: statusPath,
        message: parsed?.message || output || `${BRAND.NAME} service login item is installed.`,
        exitCode: code,
        updatedAt: new Date().toISOString(),
        starting: parsed?.starting === true,
        restarted: parsed?.restarted === true,
        attemptStartedAt,
      };
      this.logger.info(
        parsed?.starting ? "local_runtime.service_install_starting" : "local_runtime.service_install_succeeded",
        payload,
      );
      this.noteBrainHistory("install_succeeded", {
        restarted: parsed?.restarted === true,
        starting: parsed?.starting === true,
        message: this.serviceInstallStatus.message?.slice(0, 300) ?? null,
      });
    } else {
      this.serviceInstallStatus = {
        state: "failed",
        attempted: true,
        path: statusPath,
        message: parsed?.message || errorOutput || output || `${BRAND.NAME} service login item installation failed.`,
        exitCode: code,
        updatedAt: new Date().toISOString(),
        attemptStartedAt,
        failureStep: parsed?.failureStep ?? null,
      };
      this.logger.warn("local_runtime.service_install_failed", payload);
      this.noteBrainHistory("install_failed", {
        exitCode: code,
        failureStep: parsed?.failureStep ?? null,
        message: this.serviceInstallStatus.message?.slice(0, 300) ?? null,
      });
    }
  }

  async ensureProject(
    rootPath: string,
    registration: ProjectRegistrationIntent = SYSTEM_PROJECT_REGISTRATION,
  ): Promise<RemoteRuntimeProjectRecord> {
    // This computer's own settings: the brain's machine scope, never registered.
    if (isMachineScopeRootPath(rootPath)) return MACHINE_SCOPE_PROJECT_RECORD;
    // This computer's bots scope (a scout's own screen): never registered either.
    if (isBotsScopeRootPath(rootPath)) return BOTS_SCOPE_PROJECT_RECORD;
    const normalizedRoot = path.resolve(rootPath);
    while (true) {
      this.assertNotDisposed();
      const pending = this.projectRegistrationsByRoot.get(normalizedRoot);
      if (pending) {
        if (
          pending.acceptsMatchingWaiters
          && isSameProjectRegistrationIntent(pending.intent, registration)
        ) {
          return await pending.promise;
        }
        pending.acceptsMatchingWaiters = false;
        await pending.promise.catch(() => undefined);
        continue;
      }

      const cached = this.projectsByRoot.get(normalizedRoot);
      if (cached && cachedProjectSatisfiesRegistration(cached, registration)) {
        return cached;
      }

      // A caller still holding a project's folder from before a move (a tab,
      // a chat pane) reaches the project at its new folder.
      const movedRoot = resolveMovedProjectRoot(normalizedRoot);
      if (movedRoot !== normalizedRoot) return await this.ensureProject(movedRoot, registration);

      const registrationPromise = this.registerProject(normalizedRoot, registration);
      const nextPending = {
        acceptsMatchingWaiters: true,
        intent: { ...registration },
        promise: registrationPromise,
      };
      this.projectRegistrationsByRoot.set(normalizedRoot, nextPending);
      void registrationPromise.then(
        () => {
          if (this.projectRegistrationsByRoot.get(normalizedRoot) === nextPending) {
            this.projectRegistrationsByRoot.delete(normalizedRoot);
          }
        },
        () => {
          if (this.projectRegistrationsByRoot.get(normalizedRoot) === nextPending) {
            this.projectRegistrationsByRoot.delete(normalizedRoot);
          }
        },
      );
      return await registrationPromise;
    }
  }

  private async registerProject(
    normalizedRoot: string,
    registration: ProjectRegistrationIntent,
  ): Promise<RemoteRuntimeProjectRecord> {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const entry = await this.connect();
      this.assertNotDisposed();
      if (entry.client.isClosed()) {
        const error = new Error(`Remote ${BRAND.NAME} service connection closed.`);
        this.logger.warn("local_runtime.ensure_project_connection_dropped", {
          rootPath: normalizedRoot,
          socketPath: entry.socketPath,
          attempt,
          willRetry: attempt < 2 && !this.isShuttingDown(),
          error: error.message,
        });
        this.resetActiveConnection(entry);
        lastError = error;
        if (attempt < 2 && !this.isShuttingDown()) continue;
        throw error;
      }

      try {
        const project = await entry.client.call(
          "projects.add",
          // This pool keeps a project's id and origin, never its icon (the
          // window asks for icons on its own). An older brain ignores the flag.
          { rootPath: normalizedRoot, ...registration, withoutIcon: true },
          { timeoutMs: LOCAL_RUNTIME_PROJECT_TIMEOUT_MS },
        );
        this.assertNotDisposed();
        const record = coerceProjects([project])[0];
        if (!record) throw new Error(`Local ${BRAND.NAME} service did not return a project record.`);
        this.projectsByRoot.set(normalizedRoot, record);
        return record;
      } catch (error) {
        const projectError = error instanceof Error ? error : new Error(String(error));
        if (!isLocalRuntimeConnectionDropped(projectError)) {
          throw projectError;
        }
        this.logger.warn("local_runtime.ensure_project_connection_dropped", {
          rootPath: normalizedRoot,
          socketPath: entry.socketPath,
          attempt,
          willRetry: attempt < 2 && !this.isShuttingDown(),
          error: projectError.message,
        });
        this.resetActiveConnection(entry);
        lastError = projectError;
        if (attempt < 2 && !this.isShuttingDown()) continue;
        throw projectError;
      }
    }

    // Unreachable: the loop always returns or throws on the final attempt.
    // Required here only for TypeScript's control-flow narrowing.
    throw lastError ?? new Error(`Local ${BRAND.NAME} service did not return a project record.`);
  }

  /**
   * Removes the project from the brain and drops this pool's cached record of
   * it, so the next `ensureProject` registers it again instead of handing out
   * a project id the brain no longer knows.
   */
  async removeProject(rootPath: string, projectId: string): Promise<void> {
    const normalizedRoot = path.resolve(rootPath);
    this.projectsByRoot.delete(normalizedRoot);
    const entry = await this.connect();
    await entry.client.call("projects.remove", { projectId }, { timeoutMs: LOCAL_RUNTIME_PROJECT_TIMEOUT_MS });
    this.projectsByRoot.delete(normalizedRoot);
  }

  /**
   * The brain answered "Unknown projectId" for the id this pool handed out for
   * `rootPath`. Drop that cached record so the next `ensureProject` registers
   * the folder again and gets the id the brain knows now. Returns whether the
   * caller should retry once: the brain refused before running anything, so a
   * retry is safe for every action. Rate-limited per folder, so a brain that
   * keeps refusing a fresh registration costs one re-registration per window
   * of time, not one per poll.
   */
  private dropStaleProjectRecord(rootPath: string, project: RemoteRuntimeProjectRecord, error: unknown): boolean {
    if (project === MACHINE_SCOPE_PROJECT_RECORD) {
      // Never registered, so never re-registered. A brain older than this app
      // looks the scope up as a project: say what to do instead.
      if (isMachineScopeOlderBrainError(error)) throw markExpected(new Error(THIS_COMPUTER_MACHINE_SCOPE_UPDATE_MESSAGE), "environment");
      return false;
    }
    if (unknownProjectIdInError(error) !== project.projectId) return false;
    // `ensureProject` caches a moved project under its new folder; follow the
    // same redirect so the record dropped is the one that was handed out.
    let normalizedRoot = path.resolve(rootPath);
    for (let hop = 0; hop < 8; hop += 1) {
      const movedRoot = resolveMovedProjectRoot(normalizedRoot);
      if (movedRoot === normalizedRoot) break;
      normalizedRoot = movedRoot;
    }
    // A call that was in flight beside the one that recovered: the record it
    // used is already dropped or replaced, so it retries against the new one.
    // Compared by object, because a fresh registration returns the same id
    // (the id is a hash of the folder).
    if (this.projectsByRoot.get(normalizedRoot) !== project) return true;
    const now = Date.now();
    const lastAt = this.staleProjectReregisteredAtByRoot.get(normalizedRoot) ?? 0;
    if (now - lastAt < STALE_PROJECT_REREGISTER_INTERVAL_MS) return false;
    this.staleProjectReregisteredAtByRoot.set(normalizedRoot, now);
    this.projectsByRoot.delete(normalizedRoot);
    this.connectionStats.projectReregistrations += 1;
    return true;
  }

  /** Run `call` with the folder's project id, registering it again once if the brain forgot it. */
  private async withRegisteredProject<T>(
    rootPath: string,
    call: (project: RemoteRuntimeProjectRecord) => Promise<T>,
  ): Promise<T> {
    const project = await this.ensureProject(rootPath);
    try {
      return await call(project);
    } catch (error) {
      if (!this.dropStaleProjectRecord(rootPath, project, error)) throw error;
      const fresh = await this.ensureProject(rootPath);
      // The id the brain hands out now. A different one from the id that was
      // refused means the folder's id changed; the same one means the brain
      // had lost the folder from its list.
      this.logger.warn("local_runtime.project_reregistered", {
        rootPath,
        refusedProjectId: project.projectId,
        projectId: fresh.projectId,
        idChanged: fresh.projectId !== project.projectId,
        runtimePid: this.activeRuntimePid,
      });
      return await call(fresh);
    }
  }

  /** The brain's id for a folder this pool registered, without asking the brain. */
  private knownProjectRef(rootPath: string): { projectId: string } | { rootPath: string } {
    const normalizedRoot = path.resolve(rootPath);
    const projectId = this.projectsByRoot.get(normalizedRoot)?.projectId;
    return projectId ? { projectId } : { rootPath: normalizedRoot };
  }

  /**
   * Throws the brain's `project_folder_too_slow` refusal when it refuses this
   * folder, before this process reads the folder itself (a cold open).
   *
   * Sent by path only: a brain from before the method answers a path-only
   * call at once ("requires projectId") instead of opening the project to
   * route it. A failed connection propagates, as the registration that
   * follows would fail the same way, so the brain is dialed once; any other
   * failure of the call is left to the open that follows.
   */
  async assertProjectOpenable(rootPath: string): Promise<void> {
    const entry = await this.connect();
    await this.throwOpenRefusal(entry, rootPath, LOCAL_RUNTIME_PROJECT_TIMEOUT_MS);
  }

  /**
   * The same check, asking only a brain this pool is already connected to,
   * briefly, and failing for nothing but the refusal: for a switch, which a
   * brain frozen on some other folder must not hold up, and before a cold
   * open reads the folder. True when the brain answered that it may open, so
   * the open need not ask again.
   */
  async assertProjectOpenableIfConnected(rootPath: string): Promise<boolean> {
    const entry = this.activeConnection;
    if (!entry) return false;
    return await this.throwOpenRefusal(entry, rootPath, OPEN_TAB_REFUSAL_CHECK_TIMEOUT_MS);
  }

  /**
   * Ask `projects.checkOpen`; rethrow only its `project_folder_too_slow`
   * refusal. True when the brain answered that the folder may open.
   */
  private async throwOpenRefusal(entry: LocalRuntimeConnection, rootPath: string, timeoutMs: number): Promise<boolean> {
    const root = path.resolve(rootPath);
    try {
      await entry.client.call("projects.checkOpen", { rootPath: root }, { timeoutMs });
      this.refusedRoots.delete(root);
      return true;
    } catch (error) {
      const parsed = parseCodedErrorMessage(error);
      if (parsed.code !== PROJECT_FOLDER_TOO_SLOW_CODE) return false;
      this.refusedRoots.add(root);
      throw markExpected(codedError(parsed.message, PROJECT_FOLDER_TOO_SLOW_CODE), "environment");
    }
  }

  /**
   * Whether the brain refused this folder the last time this process asked
   * (cleared by an answer that it may open, or a retry). This process's own
   * readers of a project folder (the recent-projects list) skip it.
   */
  isKnownRefused(rootPath: string): boolean {
    return this.refusedRoots.has(path.resolve(rootPath));
  }

  /** Forget the brain's refusal of this folder (`projects.retryOpen`), so the next open tries. */
  async retryProjectOpen(rootPath: string): Promise<void> {
    const entry = await this.connect();
    await entry.client.call("projects.retryOpen", this.knownProjectRef(rootPath), {
      timeoutMs: LOCAL_RUNTIME_PROJECT_TIMEOUT_MS,
    });
    this.refusedRoots.delete(path.resolve(rootPath));
  }

  async setProjectCatalogVisibility(
    rootPath: string,
    catalogVisibility: "recent" | "system",
    registrationSource: ProjectRegistrationSource,
  ): Promise<RemoteRuntimeProjectRecord | null> {
    const normalizedRoot = path.resolve(rootPath);
    const entry = await this.connect();
    const value = await entry.client.call(
      "projects.setCatalogVisibility",
      { rootPath: normalizedRoot, catalogVisibility, registrationSource },
      { timeoutMs: LOCAL_RUNTIME_PROJECT_TIMEOUT_MS },
    );
    const record = coerceProjects([value])[0] ?? null;
    if (record) {
      this.projectsByRoot.set(normalizedRoot, record);
    } else {
      this.projectsByRoot.delete(normalizedRoot);
    }
    return record;
  }

  /**
   * The brain's registered projects. `timeoutMs` bounds the read for a caller
   * behind an IPC timer, so its own catch runs instead of that timer; without
   * it the read keeps the client's default.
   */
  async projects(options: { timeoutMs?: number } = {}): Promise<RemoteRuntimeProjectRecord[]> {
    const entry = await this.connect();
    return coerceProjects(options.timeoutMs !== undefined
      ? await entry.client.call("projects.list", {}, { timeoutMs: options.timeoutMs })
      : await entry.client.call("projects.list", {}));
  }

  async activitySummary(): Promise<RuntimeActivitySummary> {
    // Explicitly bounded: see LOCAL_RUNTIME_ACTIVITY_SUMMARY_TIMEOUT_MS. The
    // client's ten-minute default is a work budget for real work, and counting
    // in-memory turns is not that — it is the keep-awake poll's clock.
    return await this.callSync<RuntimeActivitySummary>(
      "runtime.activitySummary",
      {},
      { timeoutMs: LOCAL_RUNTIME_ACTIVITY_SUMMARY_TIMEOUT_MS },
    );
  }

  /**
   * The brain's raw `runtime.updateImpact` reply: what restarting this
   * machine's ADE would stop. Unparsed, because an older brain answers
   * differently. Bounded like `activitySummary`: it reads live turns from
   * memory, and the dialog asking must not wait on a wedged brain.
   */
  async updateImpact(): Promise<unknown> {
    return await this.callSync<unknown>(
      "runtime.updateImpact",
      {},
      { timeoutMs: LOCAL_RUNTIME_ACTIVITY_SUMMARY_TIMEOUT_MS },
    );
  }

  async syncStatusForRoot(
    rootPath: string,
    args: SyncGetStatusArgs = {},
    options: { timeoutMs?: number } = {},
  ): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.getStatus", {
      includeTransferReadiness: args.includeTransferReadiness === true,
      forceTransferReadiness: args.forceTransferReadiness === true,
    }, options);
  }

  async refreshSyncDiscoveryForRoot(rootPath: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.refreshDiscovery");
  }

  async syncDevicesForRoot(rootPath: string): Promise<SyncDeviceRuntimeState[]> {
    return await this.callSyncForRoot<SyncDeviceRuntimeState[]>(rootPath, "sync.listDevices");
  }

  async updateSyncLocalDeviceForRoot(
    rootPath: string,
    args: { name?: string; deviceType?: SyncPeerDeviceType },
  ): Promise<SyncDeviceRecord> {
    return await this.callSyncForRoot<SyncDeviceRecord>(rootPath, "sync.updateLocalDevice", args);
  }

  async forgetSyncDeviceForRoot(rootPath: string, deviceId: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.forgetDevice", { deviceId });
  }

  async syncPinForRoot(rootPath: string): Promise<{ pin: string | null }> {
    return await this.callSyncForRoot<{ pin: string | null }>(rootPath, "sync.getPin");
  }

  async setSyncPinForRoot(rootPath: string, pin: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.setPin", { pin });
  }

  async generateSyncPinForRoot(rootPath: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.generatePin");
  }

  async clearSyncPinForRoot(rootPath: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.clearPin");
  }

  async syncRuntimeNameForRoot(rootPath: string): Promise<{ runtimeName: string | null }> {
    return await this.callSyncForRoot<{ runtimeName: string | null }>(rootPath, "sync.getRuntimeName");
  }

  async setSyncRuntimeNameForRoot(rootPath: string, name: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.setRuntimeName", { name });
  }

  async clearSyncRuntimeNameForRoot(rootPath: string): Promise<SyncRoleSnapshot> {
    return await this.callSyncForRoot<SyncRoleSnapshot>(rootPath, "sync.clearRuntimeName");
  }

  async syncCloudRelayStatusForRoot(rootPath: string): Promise<SyncCloudRelayStatus> {
    return await this.callSyncForRoot<SyncCloudRelayStatus>(rootPath, "sync.getCloudRelayStatus");
  }

  async callSync<T>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    const entry = await this.connect();
    return await entry.client.call(method, params, options) as T;
  }

  async callAttention<T>(
    action: string,
    args: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    // An Attention snapshot poll that inherits the ten-minute runtime budget
    // pins the renderer on "syncing" long after the account stream has wedged.
    // Callers behind an IPC timer pass what is left of their own budget.
    const timeoutMs = options.timeoutMs !== undefined
      && Number.isFinite(options.timeoutMs)
      && options.timeoutMs > 0
      ? Math.min(LOCAL_RUNTIME_SYNC_TIMEOUT_MS, Math.trunc(options.timeoutMs))
      : LOCAL_RUNTIME_SYNC_TIMEOUT_MS;
    return await this.callSync<T>(
      "attention.call",
      { action, args },
      { timeoutMs },
    );
  }

  async callActionForRoot(
    rootPath: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult> {
    // A call that arrives after quit starts is a caller bug and keeps the
    // invariant error. A call admitted before that ends with the connection
    // the quit closed under it, which is what really happened to it.
    this.assertNotDisposed();
    try {
      return await this.callActionForRootAdmitted(rootPath, request);
    } catch (error) {
      if (error instanceof LocalRuntimePoolClosedError) {
        throw new Error(`Remote ${BRAND.NAME} service connection closed because ${BRAND.NAME} is quitting.`);
      }
      throw error;
    }
  }

  private async callActionForRootAdmitted(
    rootPath: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult> {
    const coalescedKey = coalescedLocalRuntimeActionKey(rootPath, request);
    if (!coalescedKey) return await this.trackInFlightAction(this.callActionForRootUncoalesced(rootPath, request));

    const existing = this.coalescedActionCalls.get(coalescedKey);
    if (existing) return await existing;

    const actionCall = this.trackInFlightAction(this.callActionForRootUncoalesced(rootPath, request))
      .finally(() => {
        if (this.coalescedActionCalls.get(coalescedKey) === actionCall) {
          this.coalescedActionCalls.delete(coalescedKey);
        }
      });
    this.coalescedActionCalls.set(coalescedKey, actionCall);
    return await actionCall;
  }

  private trackInFlightAction<T>(call: Promise<T>): Promise<T> {
    this.inFlightActionCalls.add(call);
    const forget = (): void => {
      this.inFlightActionCalls.delete(call);
    };
    call.then(forget, forget);
    return call;
  }

  /**
   * Quit has started: admission is closed or the pool is gone. A connection
   * that drops now drops because of the quit, so a retry could only reach a
   * pool that refuses it.
   */
  private isShuttingDown(): boolean {
    return this.disposed || this.stopping;
  }

  private async callActionForRootUncoalesced(
    rootPath: string,
    request: RemoteRuntimeActionRequest,
  ): Promise<RemoteRuntimeActionResult> {
    // A dropped daemon connection (restart / build-hash recycle) is transient:
    // the next connect() reconnects to the live daemon. Retry a replay-safe call
    // once so the renderer never sees a raw "connection closed" for a refresh.
    let maxAttempts = isReplaySafeAdeAction(request.domain, request.action) ? 2 : 1;
    let lastError: Error | null = null;
    let reregisteredStaleProject = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const tStart = Date.now();
      let project: RemoteRuntimeProjectRecord;
      let tProject: number;
      let entry: LocalRuntimeConnection;
      try {
        project = await this.ensureProject(rootPath);
        tProject = Date.now();
        entry = await this.connect();
        // The cached connection may already be dead (daemon recycled since the
        // last call). Reconnecting before sending is safe for any action because
        // nothing has been written to the socket yet.
        if (entry.client.isClosed()) {
          this.resetActiveConnection(entry);
          entry = await this.connect();
        }
      } catch (error) {
        // A retry that cannot reach the service ends the call: count it. A
        // first attempt that cannot connect is the connect path's to report.
        if (lastError) this.recordFailedAction(request, error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
      const tConnect = Date.now();
      const actionCallOptions = {
        timeoutMs: localRuntimeActionTimeoutMs(request.domain, request.action),
        // Past that budget the brain is asked whether it still runs work (not
        // a replay-safe read), and the call waits while it does
        // (`shared/runningRequests.ts`).
        ...(actionWaitsWhileRunning(request.domain, request.action) ? { waitWhileRunning: true } : {}),
      };
      let value: unknown = undefined;
      let callError: Error | null = null;
      try {
        value = await entry.client.call(
          "ade/actions/call",
          {
            projectId: project.projectId,
            name: "run_ade_action",
            ...callerReportsFailureParam(),
            arguments: {
              domain: request.domain,
              action: request.action,
              ...(request.args ? { args: request.args } : {}),
              ...(Object.prototype.hasOwnProperty.call(request, "arg") ? { arg: request.arg } : {}),
              ...(request.argsList ? { argsList: request.argsList } : {}),
            },
          },
          actionCallOptions,
        );
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const record = value as Record<string, unknown>;
          if (record.ok === false) {
            // The reply's code, expected mark and the brain's top frames ride
            // on the rebuilt error (`runtimeActionReplyError.ts`).
            throw runtimeActionReplyError(record.error, `Local ${BRAND.NAME} service action failed.`);
          }
        }
      } catch (error) {
        callError = error instanceof Error ? error : new Error(String(error));
      } finally {
        const tCall = Date.now();
        const totalMs = tCall - tStart;
        if (totalMs > SLOW_ACTION_THRESHOLD_MS || callError) {
          // A failure is counted where it is thrown, after its last attempt.
          if (!callError) this.recordHealthSample(request.domain, { at: tCall, failed: false, totalMs });
          const slowMeta = {
            domain: request.domain,
            action: request.action,
            totalMs,
            ensureProjectMs: tProject - tStart,
            connectMs: tConnect - tProject,
            daemonCallMs: tCall - tConnect,
            timeoutMs: actionCallOptions?.timeoutMs ?? null,
            error: callError?.message ?? null,
            attempt,
          };
          // A failed call always warns; a call that was only slow warns once
          // per action per window.
          const quieted = callError ? null : this.quietRepeatedSlowAction(`${request.domain}.${request.action}`, tCall);
          if (quieted === null || quieted.warn) {
            this.logger.warn("local_runtime.action_slow", quieted?.since ? { ...slowMeta, quietedSince: quieted.since } : slowMeta);
          } else {
            this.logger.info("local_runtime.action_slow", slowMeta);
          }
        }
        if (callError && isLocalRuntimeConnectionDropped(callError)) {
          this.logger.warn("local_runtime.action_connection_dropped", {
            domain: request.domain,
            action: request.action,
            socketPath: entry.socketPath,
            totalMs,
            attempt,
            willRetry: attempt < maxAttempts && !this.isShuttingDown(),
          });
          this.resetActiveConnection(entry);
        }
      }

      if (callError) {
        // During quit the dropped connection is the answer: it reaches the
        // caller as "connection closed", not as the disposed pool a retry
        // would run into (ADE-DESKTOP-2P/1D/2Z).
        if (
          isLocalRuntimeConnectionDropped(callError) &&
          attempt < maxAttempts &&
          !this.isShuttingDown()
        ) {
          lastError = callError;
          continue;
        }
        // The brain forgot the id this pool cached for the folder. It refused
        // before running the action, so any action may run once more against
        // the id a fresh registration returns.
        if (!reregisteredStaleProject && this.dropStaleProjectRecord(rootPath, project, callError)) {
          reregisteredStaleProject = true;
          maxAttempts = Math.max(maxAttempts, attempt + 1);
          lastError = callError;
          continue;
        }
        this.recordFailedAction(request, callError);
        throw callError;
      }

      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        return {
          domain: typeof record.domain === "string" ? record.domain : request.domain,
          action: typeof record.action === "string" ? record.action : request.action,
          result: record.result,
          statusHints: record.statusHints && typeof record.statusHints === "object" && !Array.isArray(record.statusHints)
            ? record.statusHints as Record<string, unknown>
            : {},
        };
      }

      return {
        domain: request.domain,
        action: request.action,
        result: value,
        statusHints: {},
      };
    }

    // Loop only falls through here after exhausting retries on a dropped
    // connection (it returns or throws on every other path).
    const finalError = lastError ?? new Error(`Local ${BRAND.NAME} service action failed.`);
    this.recordFailedAction(request, finalError);
    throw finalError;
  }

  async listActionRegistryForRoot(rootPath: string): Promise<AdeActionRegistryEntry[]> {
    const value = await this.withRegisteredProject(rootPath, async (project) => {
      const entry = await this.connect();
      return await entry.client.call("ade/actions/call", {
        projectId: project.projectId,
        name: "list_ade_actions",
        ...callerReportsFailureParam(),
        arguments: { domain: "all" },
      }, { timeoutMs: LOCAL_RUNTIME_ACTION_REGISTRY_TIMEOUT_MS });
    });
    return normalizeAdeActionRegistry(value);
  }

  async streamEventsForRoot(
    rootPath: string,
    request: RemoteRuntimeStreamEventsRequest = {},
  ): Promise<RemoteRuntimeStreamEventsResult> {
    const value = await this.withRegisteredProject(rootPath, async (project) => {
      const entry = await this.connect();
      return await entry.client.call(
        "ade/actions/call",
        {
          projectId: project.projectId,
          name: "stream_events",
          ...callerReportsFailureParam(),
          arguments: {
            cursor: clampCursor(request.cursor),
            limit: clampLimit(request.limit),
            ...(isRemoteRuntimeEventCategory(request.category) ? { category: request.category } : {}),
          },
        },
        { timeoutMs: LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS },
      );
    });

    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      if (record.ok === false) {
        const error = record.error && typeof record.error === "object" && !Array.isArray(record.error)
          ? record.error as Record<string, unknown>
          : {};
        throw new Error(typeof error.message === "string" ? error.message : `Local ${BRAND.NAME} service event stream failed.`);
      }

      const eventEpoch = typeof record.eventEpoch === "string" && record.eventEpoch.trim()
        ? record.eventEpoch.trim()
        : null;
      return {
        events: Array.isArray(record.events)
          ? record.events.map(normalizeBufferedEvent).filter((event): event is RemoteRuntimeBufferedEvent => event != null)
          : [],
        nextCursor: typeof record.nextCursor === "number" && Number.isFinite(record.nextCursor)
          ? Math.max(0, Math.floor(record.nextCursor))
          : clampCursor(request.cursor),
        hasMore: record.hasMore === true,
        ...(eventEpoch ? { eventEpoch } : {}),
        ...(record.gap === true ? { gap: true } : {}),
        ...(typeof record.oldestCursor === "number" && Number.isFinite(record.oldestCursor)
          ? { oldestCursor: Math.max(0, Math.floor(record.oldestCursor)) }
          : {}),
      };
    }

    return {
      events: [],
      nextCursor: clampCursor(request.cursor),
      hasMore: false,
    };
  }

  async subscribeEventsForRoot(
    rootPath: string,
    request: RemoteRuntimeStreamEventsRequest = {},
    onEvent: (event: RemoteRuntimeBufferedEvent, eventEpoch?: string | null) => void,
    onEnded?: () => void,
    onSubscribed?: (result: RemoteRuntimeStreamEventsResult) => void,
    options?: { ptyDataFilter?: RemotePtyDataFilter },
  ): Promise<() => void> {
    const project = await this.ensureProject(rootPath);
    const entry = await this.connect();
    // The subscription asks for frames. Saying first which lanes are actually
    // shown keeps the brain from treating this as a client from before frame
    // demand and streaming every lane's screencast until the declaration lands.
    const held = this.frameDemandClients.get(project.projectId);
    // A different client is a reconnect: the old connection's subscriptions are gone with it.
    const holder = held?.client === entry.client ? held : { client: entry.client, refs: 0 };
    holder.refs += 1;
    this.frameDemandClients.set(project.projectId, holder);
    const release = (): void => {
      holder.refs -= 1;
      if (holder.refs <= 0 && this.frameDemandClients.get(project.projectId) === holder) {
        this.frameDemandClients.delete(project.projectId);
        // The brain keeps this connection's demand until told otherwise; with
        // no subscription left, nothing here paints the project's frames.
        void this.declareAppControlFrameDemand(holder.client, project.projectId, []);
      }
    };
    let unsubscribe: () => void;
    try {
      await this.declareAppControlFrameDemand(entry.client, project.projectId);
      unsubscribe = await subscribeToRuntimeEvents(
        entry.client,
        project.projectId,
        request,
        onEvent,
        onEnded,
        onSubscribed,
        this.ptyDataFilterClients.has(entry.client) ? options?.ptyDataFilter : undefined,
        options?.ptyDataFilter,
      );
    } catch (error) {
      options?.ptyDataFilter?.markReady();
      release();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      unsubscribe();
      release();
    };
  }

  /**
   * Which lanes' App Control frames this desktop shows, across its windows.
   * The brain streams a lane's screencast only while something shows it.
   */
  setAppControlFrameLanes(lanes: AppControlFrameDemand): void {
    this.appControlFrameLanes = lanes;
    for (const [projectId, { client }] of this.frameDemandClients) {
      void this.declareAppControlFrameDemand(client, projectId);
    }
  }

  private async declareAppControlFrameDemand(
    client: RuntimeRpcClient,
    projectId: string,
    demand: AppControlFrameDemand = this.appControlFrameLanes,
  ): Promise<void> {
    await client.call(
      "appControl.setFrameDemand",
      appControlFrameDemandParams(projectId, demand),
      // A subscription waits on this, so a slow brain costs it at most this long.
      { timeoutMs: APP_CONTROL_FRAME_DEMAND_TIMEOUT_MS },
    ).catch(() => {
      // An older brain has no demand and streams every lane, as before; a
      // closed client is replaced on the next subscription.
    });
  }

  async callSyncForRoot<T>(
    rootPath: string,
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    return await this.withRegisteredProject(rootPath, async (project) => {
      const entry = await this.connect();
      // The transport clock starts here, after registration and connect.
      return await entry.client.call(method, {
        ...params,
        projectId: project.projectId,
      }, { timeoutMs: options.timeoutMs ?? LOCAL_RUNTIME_SYNC_TIMEOUT_MS }) as T;
    });
  }

  /**
   * Settle the calls that are already in flight, so teardown does not land on
   * top of them.
   *
   * `dispose()` is synchronous and terminal, so a call that was admitted while
   * the pool was alive and is still parked in a connect or a service repair is
   * answered with "the pool is disposed" the moment it resumes — an internal
   * invariant, thrown at a caller that did nothing wrong. The caller cannot act
   * on it, and in a packaged build it reaches Sentry as a defect. The honest
   * teardown order is: stop the producers (the renderer's windows, whose polls
   * are what keep arriving), let what is already in flight finish, and only then
   * dispose.
   *
   * Bounded and never rejecting: a brain that never answers must not hold quit.
   * Whatever is still running when the budget expires is torn down by the
   * `dispose()` that follows, exactly as before.
   */
  async drain(options: { timeoutMs?: number } = {}): Promise<void> {
    const inFlight: Array<Promise<unknown>> = [];
    if (this.connection) inFlight.push(this.connection);
    for (const registration of this.projectRegistrationsByRoot.values()) {
      inFlight.push(registration.promise);
    }
    // Uncoalesced calls too: a status poll the renderer sent just before its
    // window closed is still in flight, and settling it here is what keeps
    // it from meeting the teardown.
    for (const call of this.inFlightActionCalls) {
      inFlight.push(call);
    }
    if (inFlight.length === 0) return;
    const timeoutMs = Math.max(0, options.timeoutMs ?? LOCAL_RUNTIME_DRAIN_TIMEOUT_MS);
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        // `allSettled` on purpose: a call that fails is still a call that has
        // settled, and its failure belongs to its own caller.
        Promise.allSettled(inFlight),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Quit on Windows: ask this desktop's own brain to shut down, and force-kill
   * it if it is still running when the budget runs out, or at once if it does
   * not acknowledge the request.
   *
   * Windows has no deliverable SIGTERM, so `dispose()`'s signal is a
   * `TerminateProcess` that skips the brain's shutdown hooks: the SQLite/CRDT
   * flush, chat and terminal teardown, the socket cleanup. The brain's
   * `shutdown` RPC runs the same `finish()` its SIGTERM handler runs, so it is
   * asked first, over the endpoint recorded when that child was spawned.
   *
   * Scope: only the child this pool spawned (`ownedRuntimeChild`), which is
   * local by construction. The request goes out only after the child's recorded
   * endpoint reports that child's pid, so a service brain on another socket is
   * never asked to stop. The request and wait share the 3 s budget. The method
   * always resolves, so quit cannot hang here. A brain that has already exited
   * is not waited for.
   *
   * POSIX is unchanged. `dispose()` still sends SIGTERM there, which the brain
   * already handles cooperatively.
   *
   * `closeAdmission` defaults to true for app quit. An updater handoff passes
   * false because the app may remain open if the installer does not take over.
   */
  /**
   * The last act of a forced quit. The kill `dispose()` schedules is a timer,
   * and that timer dies with this process, so a brain ignoring SIGTERM would
   * outlive the app.
   */
  killOwnedRuntimeNow(): void {
    const child = this.ownedRuntimeChild;
    if (child && !hasChildExited(child)) signalRuntimeChildProcess(child, "SIGKILL");
  }

  async stopOwnedRuntimeCooperatively(options: { closeAdmission?: boolean } = {}): Promise<void> {
    if (process.platform !== "win32") {
      // The kill timer `dispose()` leaves behind dies with this process, so a
      // brain ignoring SIGTERM would outlive quit. An updater handoff keeps its
      // brain; it may yet stay open.
      if (options.closeAdmission === false) return;
      const owned = this.ownedRuntimeChild;
      if (!owned || owned.pid == null || hasChildExited(owned)) return;
      this.stopping = true;
      this.clearIsolatedRecoveryTimer();
      signalRuntimeChildProcess(owned, "SIGTERM");
      if (!(await waitForChildExit(owned, LOCAL_RUNTIME_QUIT_POSIX_BRAIN_BUDGET_MS))) {
        this.logger.warn("local_runtime.quit_brain_force_stopped", { pid: owned.pid, acknowledged: false });
        signalRuntimeChildProcess(owned, "SIGKILL");
      }
      return;
    }
    const child = this.ownedRuntimeChild;
    if (!child || child.pid == null || hasChildExited(child)) return;
    // Normal quit closes admission synchronously, before waiting on the shutdown
    // RPC. The updater leaves admission open in case the install handoff fails
    // and the app keeps running.
    if (options.closeAdmission !== false) this.stopping = true;
    this.clearIsolatedRecoveryTimer();
    const pid = child.pid;
    const deadline = Date.now() + LOCAL_RUNTIME_QUIT_BRAIN_BUDGET_MS;
    try {
      const socketPath = this.ownedRuntimeSocketPath
        ?? this.activeConnection?.socketPath
        ?? resolveMachineAdeLayout().socketPath;
      const acknowledged = await requestAdeRuntimeShutdown({
        pid,
        socketPath,
        timeoutMs: LOCAL_RUNTIME_QUIT_BRAIN_BUDGET_MS,
      }).then((result) => result.requested, () => false);
      if (acknowledged) await waitForChildExit(child, deadline - Date.now());
      if (hasChildExited(child)) {
        this.logger.info("local_runtime.quit_brain_exited", { pid, acknowledged });
        return;
      }
      this.logger.warn("local_runtime.quit_brain_force_stopped", { pid, acknowledged });
      // Clear the slot first, so `dispose()` does not signal this handle a second time.
      if (this.ownedRuntimeChild === child) {
        this.ownedRuntimeChild = null;
        this.ownedRuntimeSocketPath = null;
      }
      if (process.platform === "win32") {
        // Quit exits right after this resolves. On Windows the tree kill is
        // asynchronous and the direct kill follows it, so wait for both
        // (and briefly for the exit) before the app may leave.
        await terminateProcessTreeAsync(child, "SIGTERM");
        await waitForChildExit(child, 1_000);
      }
      disposeOwnedRuntimeChild(child, socketPath);
    } catch (error) {
      // Not rethrown: quit goes on, and `dispose()` still force-kills the brain.
      this.logger.warn("local_runtime.quit_brain_stop_failed", {
        pid,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearIsolatedRecoveryTimer();
    this.markIsolatedMode(false, { notify: false });
    this.clearAppFallback("stopped");
    const ownedChild = this.ownedRuntimeChild;
    const ownedSocket = this.ownedRuntimeSocketPath
      ?? this.activeConnection?.socketPath
      ?? resolveMachineAdeLayout().socketPath;
    const pending = this.connection;
    this.connection = null;
    this.activeConnection = null;
    this.setActiveClient(null);
    this.activeRuntimePid = null;
    this.activeRuntimeSyncPort = null;
    this.activeRuntimePublishHealth = null;
    this.activeRuntimeLastWedge = null;
    this.activeRuntimeLastUnplannedRestart = null;
    this.ownedRuntimeChild = null;
    this.ownedRuntimeSocketPath = null;
    disposeOwnedRuntimeChild(ownedChild, ownedSocket);
    this.projectsByRoot.clear();
    this.staleProjectReregisteredAtByRoot.clear();
    this.projectRegistrationsByRoot.clear();
    void pending?.then((entry) => {
      try { entry.client.close(); } catch {}
      if (entry.child !== ownedChild) disposeOwnedRuntimeChild(entry.child, entry.socketPath);
    }).catch(() => {});
  }

  private async connect(
    create: () => Promise<LocalRuntimeConnection> = () => this.createConnection(),
  ): Promise<LocalRuntimeConnection> {
    this.assertNotDisposed();
    if (this.connection) {
      const entry = await this.connection;
      this.assertNotDisposed();
      return entry;
    }
    const connection = create().then((entry) => {
      if (this.connection === connection) {
        this.activeConnection = entry;
      }
      return entry;
    }).catch((error) => {
      if (this.connection === connection) {
        this.connection = null;
        this.activeConnection = null;
        this.setActiveClient(null);
        this.activeRuntimePid = null;
        this.activeRuntimeSyncPort = null;
        this.activeRuntimePublishHealth = null;
        this.activeRuntimeLastWedge = null;
        this.activeRuntimeLastUnplannedRestart = null;
      }
      throw error;
    });
    this.connection = connection;
    const entry = await connection;
    this.assertNotDisposed();
    return entry;
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new LocalRuntimePoolClosedError("Local runtime connection pool is disposed.");
    }
    if (this.stopping) {
      throw new LocalRuntimePoolClosedError("Local runtime connection pool is stopping.");
    }
  }

  private isCurrentConnection(entry: LocalRuntimeConnection): boolean {
    return this.activeClient === entry.client || this.activeConnection?.client === entry.client;
  }

  private clearConnectionIfCurrent(entry: LocalRuntimeConnection): boolean {
    if (!this.isCurrentConnection(entry)) return false;
    this.connection = null;
    this.activeConnection = null;
    this.setActiveClient(null);
    this.activeRuntimePid = null;
    this.activeRuntimeSyncPort = null;
    this.activeRuntimePublishHealth = null;
    this.activeRuntimeLastWedge = null;
    this.activeRuntimeLastUnplannedRestart = null;
    this.projectsByRoot.clear();
    this.staleProjectReregisteredAtByRoot.clear();
    return true;
  }

  private noteCompatibilityError(error: LocalRuntimeCompatibilityError): void {
    this.versionSkewStatus = {
      state: error.skewState,
      appVersion: this.appVersion,
      runtimeVersion: error.runtimeVersion,
      message: error.message,
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * No skew to report. `runtimeVersion` stays the brain's real version when it
   * is known: a compatible newer brain is accepted without a skew, and About
   * and "This machine" must still show what it runs, not this app's version.
   */
  private clearVersionSkewStatus(runtimeVersion: string | null = null): void {
    this.versionSkewStatus = {
      state: "none",
      appVersion: this.appVersion,
      runtimeVersion: runtimeVersion?.trim() || null,
      message: null,
      updatedAt: new Date().toISOString(),
    };
  }

  private isCompatibleNewerRuntime(
    runtimeInfo: ReturnType<typeof readLocalRuntimeInfo>,
  ): boolean {
    return compareRuntimeVersionStrings(runtimeInfo.version, this.appVersion) === 1
      && isRuntimeProtocolCompatible(runtimeInfo);
  }

  private noteRuntimeIdentityMismatch(
    runtimeInfo: ReturnType<typeof readLocalRuntimeInfo>,
  ): void {
    const previous = this.lastRuntimeIdentityMismatch;
    // A failing action poll re-runs this on every attempt. Spawning `ps` each
    // time buys nothing: the same pid answering with the same build is the same
    // process, so keep the start time already read and refresh only when it was
    // observed.
    const sameProcess = previous != null
      && previous.pid === runtimeInfo.pid
      && previous.buildHash === runtimeInfo.buildHash;
    // A cached null is a FAILED probe (`ps` timed out, or the pid was already
    // gone), not a fact about the process — keeping it forever would disable
    // the recycled-pid guard for that record. Re-probe a null at most once per
    // 30 s so a transient failure heals without paying a spawn per poll.
    const reuseCached = sameProcess
      && (previous.startedAtMs != null
        || Date.now() - Date.parse(previous.observedAt) < 30_000);
    const startedAtMs = reuseCached
      ? previous.startedAtMs
      : runtimeInfo.pid == null
        ? null
        : readProcessStartTimeMs(runtimeInfo.pid);
    this.lastRuntimeIdentityMismatch = {
      pid: runtimeInfo.pid,
      version: runtimeInfo.version,
      buildHash: runtimeInfo.buildHash,
      observedAt: new Date().toISOString(),
      startedAtMs,
    };
  }

  /**
   * The pre-update runtime that answered with the wrong identity, if it is
   * still running. Read by the update transaction: a replacement brain
   * answering the socket does not prove the old one died, and a survivor keeps
   * the machine-wide sync-host lease that makes the new one useless.
   *
   * A bare "is this pid alive?" is not enough to answer that. The OS recycles
   * pid numbers, so an unrelated process that inherited the number would be
   * reported as the surviving brain — and the update transaction would spend
   * both of its restarts and then report a successful update as failed. So the
   * record has to still name the SAME process: same start time on POSIX, and
   * young enough to be believable on every platform.
   */
  getStaleMismatchedRuntime(): { pid: number; version: string | null } | null {
    const mismatch = this.lastRuntimeIdentityMismatch;
    if (!mismatch?.pid) return null;
    // A newer brain is never "stale". The desktop is allowed to run beside one
    // and an update must not go looking for it to kill.
    if (compareRuntimeVersionStrings(mismatch.version, this.appVersion) === 1) return null;
    const observedAtMs = Date.parse(mismatch.observedAt);
    if (
      !Number.isFinite(observedAtMs)
      || Date.now() - observedAtMs > RUNTIME_IDENTITY_MISMATCH_MAX_AGE_MS
    ) {
      return null;
    }
    if (!isRuntimePidAlive(mismatch.pid)) return null;
    // Null on either side means the platform could not tell, and the age check
    // above is then the only guard. A reading on both sides that disagrees is
    // a recycled pid: a different process now holds the number.
    const startedAtMs = readProcessStartTimeMs(mismatch.pid);
    if (
      mismatch.startedAtMs != null
      && startedAtMs != null
      && startedAtMs !== mismatch.startedAtMs
    ) {
      return null;
    }
    return { pid: mismatch.pid, version: mismatch.version };
  }

  private runtimeCompatibilityError(
    socketPath: string,
    runtimeInfo: ReturnType<typeof readLocalRuntimeInfo>,
  ): LocalRuntimeCompatibilityError | null {
    const expectedBuildHash = computeLocalRuntimeBuildHash();
    let acceptedNewerRuntime = false;
    if (!isCompatibleRuntimeVersion({
      runtimeVersion: runtimeInfo.version,
      appVersion: this.appVersion,
      runtimeBuildHash: runtimeInfo.buildHash,
      expectedBuildHash,
    })) {
      this.logger.info("local_runtime.version_mismatch_detected", {
        socketPath,
        runtimeVersion: runtimeInfo.version,
        appVersion: this.appVersion,
        runtimeBuildHash: runtimeInfo.buildHash,
        expectedBuildHash,
        runtimePid: runtimeInfo.pid,
      });
      const comparison = compareRuntimeVersionStrings(runtimeInfo.version, this.appVersion);
      if (this.isCompatibleNewerRuntime(runtimeInfo)) {
        acceptedNewerRuntime = true;
        this.logger.info("local_runtime.newer_brain_accepted", {
          socketPath,
          runtimeVersion: runtimeInfo.version,
          appVersion: this.appVersion,
          runtimePid: runtimeInfo.pid,
          minCompatibleProtocol: runtimeInfo.minCompatibleProtocol,
          protocolVersion: runtimeInfo.protocolVersion,
        });
      } else {
        this.noteRuntimeIdentityMismatch(runtimeInfo);
        return new LocalRuntimeCompatibilityError(
          `${BRAND.NAME} service version ${runtimeInfo.version} does not match desktop version ${this.appVersion}.`,
          runtimeInfo,
          comparison == null || comparison === 0
            ? "unknown"
            : comparison > 0
              ? "runtime_newer"
              : "runtime_older",
        );
      }
    }
    // A standalone Linux brain (install.sh, or the AppImage's durable copy) has
    // no bundled CLI file to hash. Its version already matched above.
    const standaloneLinuxBrain = process.platform === "linux" && runtimeInfo.buildHash == null;
    if (!acceptedNewerRuntime && !standaloneLinuxBrain && expectedBuildHash && runtimeInfo.buildHash !== expectedBuildHash) {
      this.logger.info("local_runtime.build_mismatch_detected", {
        socketPath,
        runtimeBuildHash: runtimeInfo.buildHash,
        expectedBuildHash,
        runtimePid: runtimeInfo.pid,
      });
      this.noteRuntimeIdentityMismatch(runtimeInfo);
      return new LocalRuntimeCompatibilityError(
        `${BRAND.NAME} service build does not match the packaged desktop runtime.`,
        runtimeInfo,
        "build_mismatch",
      );
    }
    if (runtimeInfo.defaultRole !== "cto") {
      this.logger.info("local_runtime.role_mismatch_detected", {
        socketPath,
        runtimeDefaultRole: runtimeInfo.defaultRole,
        expectedDefaultRole: "cto",
        runtimePid: runtimeInfo.pid,
      });
      return new LocalRuntimeCompatibilityError(
        `${BRAND.NAME} service default role ${runtimeInfo.defaultRole ?? "missing"} does not match desktop role cto.`,
        runtimeInfo,
        "role_mismatch",
      );
    }
    return null;
  }

  /**
   * Side-effect-free identity probe of the machine's background service: does
   * it answer on the machine endpoint, is it running code this app can talk to,
   * and who exactly answered? The same compatibility rules the pool connects by
   * decide `ok`, so a service still running the pre-update build reads
   * unhealthy here.
   *
   * `ok` alone cannot answer "did this update leave the right runtime
   * behind?": a socket that answers correctly a second after a mismatched
   * runtime answered on it is the shape of a replacement brain standing beside
   * a survivor. The caller needs the version, the build hash and the pid to
   * tell those apart, so the probe reports them.
   *
   * Platform-agnostic: the endpoint is whatever `resolveMachineAdeLayout`
   * reports, which is a unix socket on macOS/Linux and a named pipe on Windows.
   */
  async probeMachineRuntimeIdentity(): Promise<MachineRuntimeIdentity> {
    const socketPath = machineRuntimeSocketPathToDial();
    const expectedBuildHash = computeLocalRuntimeBuildHash();
    const probe = await this.probeRuntimeCompatibility(socketPath);
    if (!probe) {
      return {
        ok: false,
        version: null,
        buildHash: null,
        pid: null,
        expectedBuildHash,
        compatibleNewer: false,
        detail: `No answer from the background service at ${socketPath}.`,
      };
    }
    const { version, buildHash, pid } = probe.runtimeInfo;
    const base = {
      version,
      buildHash,
      pid,
      expectedBuildHash,
      compatibleNewer: probe.compatibleNewer,
    };
    if (probe.error) {
      return { ...base, ok: false, detail: probe.error.message };
    }
    return {
      ...base,
      ok: true,
      detail: version ? `Background service is running ${version}.` : "",
    };
  }

  /**
   * Suppresses opportunistic service repair while an update is being applied.
   *
   * During an update the desktop and the background service are deliberately
   * out of step: the updater removes the service, swaps the app, reinstalls
   * and restarts. Every one of those moments looks to the pool exactly like a
   * broken machine, so the pool used to answer them the way it answers a
   * broken machine — by reinstalling the service the updater had just removed,
   * once per connect attempt. That restarted the OLD brain mid-update and left
   * it running beside the new one. The updater owns this window; the pool
   * waits it out instead of fighting it.
   */
  beginUpdateWindow(reason: string, maxMs = LOCAL_RUNTIME_UPDATE_WINDOW_MAX_MS): void {
    this.updateWindowUntilMs = Date.now() + Math.max(0, maxMs);
    this.logger.info("local_runtime.update_window_started", { reason, maxMs });
    this.noteBrainHistory("update_window_started", { reason });
  }

  endUpdateWindow(reason: string): void {
    if (this.updateWindowUntilMs === 0) return;
    this.updateWindowUntilMs = 0;
    this.logger.info("local_runtime.update_window_ended", { reason });
    this.noteBrainHistory("update_window_ended", { reason });
  }

  private isUpdateWindowActive(): boolean {
    // A brain update this app did not start -- `ade brain update`, or
    // "Update & restart" pressed on another machine -- removes and restarts the
    // service the same way. Repairing into that window re-registers this app's
    // own runtime over the one just installed (2026-10-05: the Mac Studio's
    // open app put 1.2.90 back 10 ms after the updater finished 1.2.91).
    const brainUpdate = readInFlightBrainUpdate(resolveMachineAdeLayout().runtimeDir);
    if (brainUpdate) {
      if (!this.loggedBrainUpdateWindow) {
        this.loggedBrainUpdateWindow = true;
        this.logger.info("local_runtime.brain_update_in_flight", brainUpdate);
      }
      return true;
    }
    this.loggedBrainUpdateWindow = false;
    if (this.updateWindowUntilMs === 0) return false;
    if (Date.now() < this.updateWindowUntilMs) return true;
    this.updateWindowUntilMs = 0;
    this.logger.warn("local_runtime.update_window_expired", {});
    return false;
  }

  private async probeRuntimeCompatibility(socketPath: string): Promise<{
    error: LocalRuntimeCompatibilityError | null;
    runtimeInfo: ReturnType<typeof readLocalRuntimeInfo>;
    compatibleNewer: boolean;
  } | null> {
    let client: RuntimeRpcClient | null = null;
    try {
      const transport = await openSocketTransport(socketPath);
      client = new RuntimeRpcClient(transport);
      const initializeResult = await client.initialize(DESKTOP_CLIENT_NAMES.serviceInstallProbe, this.appVersion);
      const runtimeInfo = readLocalRuntimeInfo(initializeResult);
      return {
        error: this.runtimeCompatibilityError(socketPath, runtimeInfo),
        runtimeInfo,
        compatibleNewer: this.isCompatibleNewerRuntime(runtimeInfo),
      };
    } catch {
      return null;
    } finally {
      if (client) closeRuntimeClient(client);
    }
  }

  // Drop a stale/closed cached connection so the next connect() reconnects.
  // This does not dispose the owned child or unlink the socket: a dropped
  // connection is often a daemon that has already been replaced (e.g.
  // build-hash recycle), and a fresh daemon may have rebound the same socket —
  // tearing it down would kill the healthy replacement.
  private resetActiveConnection(entry: LocalRuntimeConnection): void {
    this.clearConnectionIfCurrent(entry);
    closeRuntimeClient(entry.client);
  }

  private clearAppFallback(event: "stopped" | "handed_over"): void {
    const fallback = this.appFallback;
    if (!fallback) return;
    this.appFallback = null;
    this.bumpServiceStateGeneration();
    this.logger.info(`local_runtime.app_fallback_${event}`, {
      reason: fallback.reason,
      since: fallback.since,
    });
    this.emitRuntimeStatusChange();
  }

  private noteServiceHandover(): void {
    const fallback = this.appFallbackHandoverPending ?? this.appFallback;
    if (fallback) {
      this.logger.info("local_runtime.app_fallback_handed_over", {
        reason: fallback.reason,
        since: fallback.since,
        servicePid: this.activeRuntimePid,
      });
      this.appFallbackHandoverPending = null;
    }
    this.clearAppFallback("handed_over");
  }

  /**
   * A Fix it that stopped the fallback and then failed must not leave the
   * person with less than they had: start the fallback again, without a
   * second install attempt.
   */
  private async restoreAppFallbackAfterFailedInstall(): Promise<void> {
    const reason = this.appFallbackStoppedForInstall;
    this.appFallbackStoppedForInstall = null;
    // "installed" includes a service brain that is still starting: it holds
    // the socket, so the fallback must not reclaim it. Should that brain die,
    // the next connect starts the fallback by itself.
    if (
      !reason
      || this.disposed
      || this.stopping
      || this.serviceInstallStatus.state === "installed"
      || this.connection
    ) return;
    const socketPath = machineRuntimeSocketPathToDial();
    try {
      await this.connect(() => this.startAppFallback(socketPath, reason));
    } catch (error) {
      this.logger.warn("local_runtime.app_fallback_restore_failed", {
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async stopAppFallbackForServiceInstall(child: ChildProcess): Promise<boolean> {
    const socketPath = this.activeConnection?.socketPath ?? resolveMachineAdeLayout().socketPath;
    const exited = new Promise<boolean>((resolve) => {
      if (child.exitCode != null || child.signalCode != null) return resolve(true);
      child.once("exit", () => resolve(true));
      setTimeout(() => resolve(false), 3_000).unref?.();
    });
    disposeOwnedRuntimeChild(child, socketPath, { unlinkSocket: true });
    if (await exited) return true;
    this.serviceInstallStatus = {
      state: "failed",
      attempted: true,
      path: null,
      message: `${BRAND.NAME} could not stop its temporary brain before starting the background service.`,
      exitCode: null,
      updatedAt: new Date().toISOString(),
      failureStep: "predecessor_exit",
    };
    return false;
  }

  /**
   * Runs the brain as a desktop-owned child with sync off, on the primary
   * socket the service could not take. Probes first: the installer may have
   * lost a race with a late service start.
   */
  private async startAppFallback(socketPath: string, reason: AppFallbackReason): Promise<LocalRuntimeConnection> {
    const lateService = await this.tryConnect(socketPath);
    if (lateService) return lateService;
    if (await probeSocketHasOwner(socketPath)) {
      throw codedRecoveryError(
        `${BRAND.NAME}'s background service still owns the runtime socket but is not responding.`,
        "socket_owned_by_other",
      );
    }
    const child = this.spawnRuntime(socketPath, { ...this.options, disableSync: true });
    try {
      const client = await this.connectSpawnedRuntime(socketPath, child);
      this.appFallbackHandoverPending = null;
      this.appFallback = { reason, since: new Date().toISOString() };
      this.bumpServiceStateGeneration();
      this.logger.warn("local_runtime.app_fallback_started", {
        socketPath, pid: child.pid ?? null, reason,
      });
      this.emitRuntimeStatusChange();
      return { client, child, socketPath };
    } catch (error) {
      disposeOwnedRuntimeChild(child, socketPath, { unlinkSocket: true });
      throw error;
    }
  }

  /**
   * "The service status could not be read" before a fallback: read it once
   * more after `SERVICE_STATUS_UNREADABLE_RECHECK_MS`, and keep that reason
   * only if it is still unreadable, nothing owns the socket, and no service
   * brain for this channel is running or starting (the Windows supervisor's
   * pid record). Otherwise the reason the second read gives, or none. Bounded
   * by the wait plus one status read.
   */
  private async recheckUnreadableServiceStatus(socketPath: string): Promise<AppFallbackReason | null> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, SERVICE_STATUS_UNREADABLE_RECHECK_MS);
    });
    this.assertNotDisposed();
    const reread = await withTimeout(this.refreshServiceHealth(0).then(() => true), LOCAL_RUNTIME_SERVICE_STATUS_TIMEOUT_MS + 1_000);
    const reason = reread
      ? appFallbackReason({ serviceInstall: this.serviceInstallStatus, serviceHealth: this.serviceHealthStatus })
      : "service_status_unreadable";
    if (reason !== "service_status_unreadable") return reason;
    if (await probeSocketHasOwner(socketPath)) return null;
    if (process.platform === "win32") {
      const record = readWindowsServicePidRecord();
      if (record && await windowsServiceRecordIsLive(record)) {
        this.logger.info("local_runtime.app_fallback_skipped_service_alive", {
          supervisorPid: record.supervisorPid,
          runtimePid: record.runtimePid,
        });
        return null;
      }
    }
    return reason;
  }

  private async createConnection(): Promise<LocalRuntimeConnection> {
    const layout = resolveMachineAdeLayout();
    const socketPath = machineRuntimeSocketPathToDial();
    const existing = await this.tryConnect(socketPath);
    if (existing) return existing;
    // The probe above can spend seconds on an unreachable endpoint, and a quit
    // can land inside it. Everything past this point starts a runtime, an
    // installer child, or both, and neither may outlive the pool: a torn-down
    // pool that keeps going leaves an orphaned brain nobody will reap, and the
    // caller learns about the shutdown only after the work was done.
    this.assertNotDisposed();

    // An update deliberately removes the service before swapping the app, so
    // a missing endpoint during the window is the update working, not a
    // machine to recover. Repairing it here reinstalls what the updater
    // removed and starts a pre-update brain that then outlives the update.
    if (this.isUpdateWindowActive()) {
      this.logger.info("local_runtime.connect_deferred_for_update", {
        socketPath,
        reason: "missing",
      });
      throw new Error(LOCAL_RUNTIME_UPDATE_IN_PROGRESS_MESSAGE);
    }

    const repaired = await this.tryRepairServiceConnection(socketPath, "missing");
    if (repaired) return repaired;

    const releaseBuildBlock = this.releaseBuildOutputRuntimeBlock();
    if (releaseBuildBlock) {
      this.logger.warn("local_runtime.release_build_runtime_blocked", {
        cliPath: releaseBuildBlock.cliPath,
        socketPath,
        reason: "missing",
        message: releaseBuildBlock.message,
      });
      throw new Error(releaseBuildBlock.message);
    }

    if (isPrimaryMachineRuntimeSocketPath(socketPath, layout.socketPath)) {
      const lastFailure = readLastFailure({ kind: "machine" });
      await this.refreshServiceHealth(0);
      let fallbackReason = appFallbackReason({
        serviceInstall: this.serviceInstallStatus,
        serviceHealth: this.serviceHealthStatus,
      });
      if (fallbackReason === "service_status_unreadable" && this.options.preferServiceRepair) {
        fallbackReason = await this.recheckUnreadableServiceStatus(socketPath);
      }
      if (
        this.options.preferServiceRepair
        && fallbackReason
        && this.serviceHealthStatus.running !== true
        && !this.isUpdateWindowActive()
        && !(lastFailure && APP_FALLBACK_REFUSED_FAILURES.has(lastFailure.code))
      ) {
        return this.startAppFallback(socketPath, fallbackReason);
      }
      const message = this.options.preferServiceRepair
        ? `${BRAND.NAME} service repair did not restore the runtime endpoint at ${socketPath}; ` +
          "refusing to spawn an app-owned sync-enabled brain on the primary service socket."
        : primaryRuntimeSpawnBlockedMessage(socketPath);
      this.logger.warn(this.options.preferServiceRepair
        ? "local_runtime.service_repair_fallback_blocked"
        : "local_runtime.primary_runtime_spawn_blocked", {
        socketPath,
        message,
        serviceState: this.serviceInstallStatus.state,
        serviceMessage: this.serviceInstallStatus.message,
        preferServiceRepair: this.options.preferServiceRepair === true,
      });
      const crashLooping = lastFailure != null && lastFailure.count >= 3;
      let recoveryCode: AdeRecoveryErrorCode;
      if (lastFailure && APP_FALLBACK_REFUSED_FAILURES.has(lastFailure.code)) {
        recoveryCode = lastFailure.code;
      } else if (isBackgroundItemBlocked({
        serviceInstall: this.serviceInstallStatus,
        serviceHealth: this.serviceHealthStatus,
      })) {
        // Ahead of "not installed": the install "failed" only because macOS
        // refused to start what it installed, and saying "not installed"
        // sends the person to a Repair that cannot change the answer.
        recoveryCode = "background_item_blocked";
      } else if (
        // A service its manager reports as running is installed, even when
        // the last install attempt failed: the endpoint check below says
        // whether it answers. "Not installed" there sent the person to a
        // Repair that had just failed (ADE-DESKTOP-61, Windows).
        this.serviceHealthStatus.running !== true
        && (
          this.serviceInstallStatus.state === "failed"
          || this.serviceHealthStatus.state === "not_installed"
        )
      ) {
        recoveryCode = "brain_not_installed";
      } else if (!await probeSocketHasOwner(socketPath)) {
        recoveryCode = "socket_stale_no_owner";
      } else {
        // Service/supervisor state is not endpoint identity.
        recoveryCode = "socket_owned_by_other";
      }
      const crashLoopDetail = crashLooping && lastFailure
        ? ` Secondary recovery code: brain_crash_looping (${lastFailure.count} consecutive failures since ${lastFailure.firstAt}).`
        : "";
      const reportDetail = lastFailure?.detail
        ? ` Last recorded failure: ${lastFailure.detail}`
        : "";
      // What the service manager said, so a report shows why no fallback ran.
      const install = this.serviceInstallStatus;
      // The installer's own reason for a failed install; it used to reach only the log.
      const installReason = install.state === "failed" && install.message
        ? ` Installer said: ${install.message.trim().slice(0, 300)}`
        : "";
      const serviceDetail = ` Service: install ${install.state}${install.failureStep ? ` at ${install.failureStep}` : ""}, `
        + `health ${this.serviceHealthStatus.state}${this.serviceHealthStatus.running == null ? "" : `, running ${this.serviceHealthStatus.running}`}.`
        + installReason;
      const recoveryError = codedRecoveryError(
        `${BRAND.NAME}'s background service could not open this project. Technical details: ${message}${serviceDetail}${crashLoopDetail}${reportDetail}`,
        recoveryCode,
      );
      // "Allow in the Background" is off for ADE: a macOS setting the person
      // changes, which the recovery screen names. Every other code (a service
      // that runs but does not answer, a failed install, a stale socket) is
      // not known to be the machine's, so it stays reported.
      throw recoveryCode === "background_item_blocked" && !crashLooping
        ? markExpected(recoveryError, "environment")
        : recoveryError;
    }

    const child = this.spawnRuntime(socketPath);
    try {
      const client = await this.connectSpawnedRuntime(socketPath, child);
      return { client, child, socketPath };
    } catch (error) {
      disposeOwnedRuntimeChild(child, socketPath, { unlinkSocket: true });
      throw error;
    }
  }

  private async tryConnect(socketPath: string): Promise<LocalRuntimeConnection | null> {
    try {
      const client = await this.connectClient(socketPath, { isMachineService: true });
      const child = this.activeRuntimePid === this.ownedRuntimeChild?.pid ? this.ownedRuntimeChild : null;
      if (!child) this.noteServiceHandover();
      if (!child) {
        this.ownedRuntimeChild = null;
        this.ownedRuntimeSocketPath = null;
      }
      return { client, child, socketPath };
    } catch (error) {
      if (error instanceof LocalRuntimeCompatibilityError) {
        this.noteCompatibilityError(error);
        if (error.skewState === "runtime_newer") {
          this.logger.warn("local_runtime.newer_brain_preserved", {
            socketPath,
            appVersion: this.appVersion,
            runtimeVersion: error.runtimeVersion,
            runtimePid: error.pid,
            message: error.message,
          });
          return await this.startIsolatedRuntime(socketPath, error);
        }
        // Mid-update the endpoint is expected to answer on the old build for a
        // moment. Neither repairing nor starting an isolated runtime helps
        // there, and both add a brain the update then has to clean up.
        if (this.isUpdateWindowActive()) {
          this.logger.info("local_runtime.connect_deferred_for_update", {
            socketPath,
            reason: "incompatible",
            runtimePid: error.pid,
            runtimeVersion: error.runtimeVersion,
          });
          throw new Error(LOCAL_RUNTIME_UPDATE_IN_PROGRESS_MESSAGE);
        }
        const repaired = await this.tryRepairServiceConnection(socketPath, "incompatible", error);
        if (repaired) return repaired;
        const releaseBuildBlock = this.releaseBuildOutputRuntimeBlock();
        if (releaseBuildBlock) {
          this.logger.warn("local_runtime.release_build_runtime_blocked", {
            cliPath: releaseBuildBlock.cliPath,
            socketPath,
            reason: "incompatible",
            message: releaseBuildBlock.message,
            runtimePid: error.pid,
            runtimeVersion: error.runtimeVersion,
            runtimeBuildHash: error.runtimeBuildHash,
            runtimeDefaultRole: error.runtimeDefaultRole,
          });
          throw new Error(releaseBuildBlock.message);
        }
        return await this.startIsolatedRuntime(socketPath, error);
      }
      this.logger.debug("local_runtime.connect_existing_failed", {
        socketPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async tryRepairServiceConnection(
    socketPath: string,
    reason: "missing" | "incompatible",
    compatibilityError?: LocalRuntimeCompatibilityError,
  ): Promise<LocalRuntimeConnection | null> {
    if (!this.options.preferServiceRepair) return null;
    if (this.isUpdateWindowActive()) {
      this.logger.info("local_runtime.service_repair_suppressed", {
        socketPath,
        reason,
        cause: "update_in_progress",
      });
      return null;
    }
    const now = Date.now();
    const backoffMs = serviceRepairBackoffMs(this.serviceRepairAttempts);
    const sinceLastMs = now - this.lastServiceRepairAtMs;
    if (this.serviceRepairAttempts > 0 && sinceLastMs < backoffMs) {
      this.logger.info("local_runtime.service_repair_throttled", {
        socketPath,
        reason,
        attempts: this.serviceRepairAttempts,
        sinceLastMs,
        nextAttemptInMs: backoffMs - sinceLastMs,
      });
      return null;
    }
    // A repair is the longest thing this pool does: an install child plus a
    // connect loop, together about twice RUNTIME_SERVICE_START_WAIT_MS. A quit
    // that lands on one used to leave it running — reinstalling the login item
    // and reconnecting a brain the app is no longer there to use. Stop it
    // before the first side effect rather than after the last.
    this.assertNotDisposed();
    this.serviceRepairAttempts += 1;
    this.lastServiceRepairAtMs = now;
    this.logger.info("local_runtime.service_repair_attempt", {
      socketPath,
      reason,
      attempt: this.serviceRepairAttempts,
      pid: compatibilityError?.pid ?? null,
      message: compatibilityError?.message ?? null,
    });
    this.noteBrainHistory("repair_attempt", { reason, attempt: this.serviceRepairAttempts, pid: compatibilityError?.pid ?? null });
    // Searchable across machines in Sentry Logs, never an issue: a repair is
    // how ADE recovers, and one alone is not a failure.
    forwardSignalToSentry("local_runtime.service_repair_attempt", { reason, attempt: this.serviceRepairAttempts }, reason);
    // A compatibility failure means the service is RUNNING with the wrong
    // identity — an older Alpha/Beta build, or one left behind by an update.
    // The installer is idempotent: when the launchd plist/systemd unit is
    // unchanged and the service answers, it returns "already installed and
    // running" without restarting anything. A plain install here would
    // therefore early-return and leave the wrong brain in place, and the
    // connect loop below would time out into isolated no-sync mode. Only a
    // forcing install (`ADE_FORCE_RUNTIME_SERVICE_RESTART=1`) replaces a live,
    // responsive brain. A genuinely missing endpoint has nothing to replace, so
    // it stays a plain install.
    await this.installServiceBestEffort({ forceRestart: reason === "incompatible" });
    const installStatus = this.serviceInstallStatus;
    if (installStatus.state !== "installed") {
      this.logger.warn("local_runtime.service_repair_skipped", {
        socketPath,
        reason,
        serviceState: installStatus.state,
        message: installStatus.message,
      });
      return null;
    }
    // The service was just (re)installed: the stale brain may still be dying
    // and the replacement child still binding the socket. A single connect
    // attempt lands in that churn window and strands this desktop on an
    // isolated no-sync runtime, so keep retrying — through connect failures
    // AND through compatibility errors from the not-yet-replaced old brain —
    // until the repaired service is actually reachable. The budget covers a
    // brain the installer reported as `starting`: launchd/the supervisor owns
    // it and it will answer, so waiting is right and restarting it is not.
    const deadline = Date.now() + LOCAL_RUNTIME_SERVICE_REPAIR_CONNECT_TIMEOUT_MS;
    let lastError: unknown = null;
    for (;;) {
      // Outside the `try` on purpose: the catch below exists to absorb connect
      // failures and keep retrying, so a disposed pool would be retried until
      // the deadline instead of stopping here.
      this.assertNotDisposed();
      try {
        await waitForSocket(socketPath, 2_000);
        const client = await this.connectClient(socketPath, { isMachineService: true });
        const child = this.activeRuntimePid === this.ownedRuntimeChild?.pid ? this.ownedRuntimeChild : null;
        if (!child) this.noteServiceHandover();
        if (!child) {
          this.ownedRuntimeChild = null;
          this.ownedRuntimeSocketPath = null;
        }
        return { client, child, socketPath };
      } catch (error) {
        lastError = error;
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
    }
    if (lastError instanceof LocalRuntimeCompatibilityError) {
      this.logger.warn("local_runtime.service_repair_connect_failed", {
        socketPath,
        reason,
        error: lastError.message,
        runtimePid: lastError.pid,
        runtimeVersion: lastError.runtimeVersion,
        runtimeBuildHash: lastError.runtimeBuildHash,
        runtimeDefaultRole: lastError.runtimeDefaultRole,
      });
      return null;
    }
    this.logger.warn("local_runtime.service_repair_connect_failed", {
      socketPath,
      reason,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
    return null;
  }

  private isolatedRuntimeSocketPath(primarySocketPath: string): string {
    const buildHash = computeLocalRuntimeBuildHash()?.slice(0, 12) ?? "runtime";
    const version = this.appVersion.replace(/[^a-zA-Z0-9_.-]+/g, "-") || "version";
    const socketKey = createHash("sha256").update(`${version}:${buildHash}`).digest("hex").slice(0, 8);
    const runtimeName = `i-${socketKey}.sock`;
    if (isAdeRuntimeNamedPipePath(primarySocketPath)) {
      return `${primarySocketPath}-${version}-${buildHash}`;
    }
    const dir = path.dirname(primarySocketPath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
    return path.join(dir, runtimeName);
  }

  private async startIsolatedRuntime(
    primarySocketPath: string,
    reason: LocalRuntimeCompatibilityError,
  ): Promise<LocalRuntimeConnection> {
    const socketPath = this.isolatedRuntimeSocketPath(primarySocketPath);
    this.logger.warn("local_runtime.incompatible_preserved", {
      primarySocketPath,
      isolatedSocketPath: socketPath,
      pid: reason.pid,
      reason: reason.message,
    });
    try {
      const client = await this.connectClient(socketPath, { preserveVersionSkew: true });
      this.ownedRuntimeChild = null;
      this.ownedRuntimeSocketPath = null;
      this.scheduleIsolatedRuntimeRecovery(primarySocketPath);
      return { client, child: null, socketPath };
    } catch (error) {
      if (error instanceof LocalRuntimeCompatibilityError) {
        throw error;
      }
      this.logger.debug("local_runtime.connect_isolated_failed", {
        socketPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await unlinkSocketIfNotListening(socketPath);
    const child = this.spawnRuntime(socketPath, { ...this.options, disableSync: true });
    try {
      const client = await this.connectSpawnedRuntime(socketPath, child, {
        preserveVersionSkew: true,
      });
      this.scheduleIsolatedRuntimeRecovery(primarySocketPath);
      return { client, child, socketPath };
    } catch (error) {
      disposeOwnedRuntimeChild(child, socketPath, { unlinkSocket: true });
      throw error;
    }
  }

  // An isolated no-sync runtime is a degraded last resort: the desktop loses
  // mobile sync and the channel brain's shared state for the whole session.
  // Keep probing the primary socket and migrate back the moment a compatible
  // brain is reachable; consumers recover through the normal disconnect path,
  // exactly as they do when a brain is recycled on a build-hash mismatch.
  private scheduleIsolatedRuntimeRecovery(primarySocketPath: string): void {
    this.markIsolatedMode(true);
    if (this.isolatedRecoveryTimer) return;
    const timer = setInterval(() => {
      void this.tryRecoverFromIsolatedRuntime(primarySocketPath);
    }, 20_000);
    timer.unref?.();
    this.isolatedRecoveryTimer = timer;
  }

  private clearIsolatedRecoveryTimer(): void {
    if (!this.isolatedRecoveryTimer) return;
    clearInterval(this.isolatedRecoveryTimer);
    this.isolatedRecoveryTimer = null;
  }

  private markIsolatedMode(active: boolean, options: { notify?: boolean } = {}): void {
    if (this.isolatedModeActive === active) return;
    this.isolatedModeActive = active;
    this.bumpServiceStateGeneration();
    if (options.notify === false) return;
    try {
      this.options.onRuntimeModeChange?.(active ? "isolated" : "primary");
    } catch (error) {
      this.logger.warn("local_runtime.runtime_mode_listener_failed", {
        mode: active ? "isolated" : "primary",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.emitRuntimeStatusChange();
  }

  private async tryRecoverFromIsolatedRuntime(primarySocketPath: string): Promise<void> {
    const entry = this.activeConnection;
    if (!entry || entry.socketPath === primarySocketPath) {
      this.clearIsolatedRecoveryTimer();
      // No active isolated connection: either we reconnected to the primary
      // socket through the normal path (a real recovery worth announcing) or
      // the connection is simply gone (stay quiet).
      this.markIsolatedMode(false, { notify: entry != null });
      return;
    }
    this.lastPrimaryProbeMismatch = null;
    if (!(await this.probeCompatibleRuntime(primarySocketPath))) {
      await this.retireOlderPrimaryBrain(primarySocketPath);
      if (this.versionSkewStatus.state === "runtime_newer") {
        this.logger.info("local_runtime.isolated_recovery_waiting_for_desktop_update", {
          primarySocketPath,
          appVersion: this.versionSkewStatus.appVersion,
          runtimeVersion: this.versionSkewStatus.runtimeVersion,
        });
        return;
      }
      // The probe alone can never succeed when the service (re)install failed:
      // nothing is going to bind a compatible brain to the primary socket. Keep
      // re-attempting the install (cooled down) so a transient launchctl
      // failure does not strand this desktop in no-sync mode forever.
      await this.retryServiceInstallForIsolatedRecovery();
      return;
    }
    this.logger.info("local_runtime.isolated_recovery", {
      primarySocketPath,
      isolatedSocketPath: entry.socketPath,
    });
    // Confirm the isolated connection is still current BEFORE tearing down the
    // recovery timer. If a connection swap raced during the probe above, bail
    // with the timer intact so the next tick re-evaluates — clearing the timer
    // first would strand us in "isolated" mode with no further recovery.
    if (!this.clearConnectionIfCurrent(entry)) return;
    this.clearIsolatedRecoveryTimer();
    this.markIsolatedMode(false);
    this.clearVersionSkewStatus();
    closeRuntimeClient(entry.client);
    if (this.ownedRuntimeChild === entry.child) {
      this.ownedRuntimeChild = null;
      this.ownedRuntimeSocketPath = null;
    }
    disposeOwnedRuntimeChild(entry.child, entry.socketPath, { unlinkSocket: true });
  }

  /**
   * Ask an older brain that holds the machine socket to shut down, so the
   * installed service can start the current one. The guards and the reason
   * live in `olderBrainRetirement.ts`; this reads the pool's state for them.
   * Each brain is asked at most once per session.
   */
  private async retireOlderPrimaryBrain(primarySocketPath: string): Promise<void> {
    const mismatch = this.lastPrimaryProbeMismatch;
    this.lastPrimaryProbeMismatch = null;
    if (!mismatch || mismatch.socketPath !== primarySocketPath) return;
    const { error } = mismatch;
    const logFields = {
      socketPath: primarySocketPath,
      runtimePid: error.pid,
      runtimeVersion: error.runtimeVersion,
      runtimeDefaultRole: error.runtimeDefaultRole,
      appVersion: this.appVersion,
    };
    const refuse = (reason: string): void => {
      // The recovery tick runs every 20 s; one line per brain and reason.
      const logKey = `${error.pid ?? "none"}:${reason}`;
      if (this.loggedOlderBrainRefusals.has(logKey)) return;
      this.loggedOlderBrainRefusals.add(logKey);
      this.logger.info("local_runtime.older_brain_left_running", { ...logFields, reason });
    };
    const quitOrUpdateRefusal = (): string | null => {
      if (this.disposed || this.stopping) return "quitting";
      return this.isUpdateWindowActive() ? "update_in_progress" : null;
    };
    const decision = decideOlderBrainRetirement({
      skewState: error.skewState,
      runtimeVersion: error.runtimeVersion,
      appVersion: this.appVersion,
      pid: error.pid,
      preferServiceRepair: this.options.preferServiceRepair === true,
      serviceInstalled: this.serviceInstallStatus.state === "installed",
      quitting: this.disposed || this.stopping,
      updateInProgress: this.isUpdateWindowActive(),
      ownPids: [this.ownedRuntimeChild?.pid, this.activeRuntimePid],
      alreadyAsked: (pid) => this.retiredOlderBrainPids.has(pid),
      isAlive: isRuntimePidAlive,
    }, compareRuntimeVersionStrings);
    if (decision.action === "skip") return;
    if (decision.action === "refuse") return refuse(decision.reason);
    // Recorded before the ancestry lookup, which reads the whole process table
    // (PowerShell on Windows): it must not repeat on every tick.
    this.retiredOlderBrainPids.add(decision.pid);
    const result = await askOlderBrainToShutDown({
      pid: decision.pid,
      socketPath: primarySocketPath,
      recheck: quitOrUpdateRefusal,
    });
    if (!result.requested) return refuse(result.reason);
    this.logger.warn("local_runtime.older_brain_shutdown_requested", logFields);
  }

  private async retryServiceInstallForIsolatedRecovery(): Promise<void> {
    if (!this.options.preferServiceRepair) return;
    if (this.isUpdateWindowActive()) {
      this.logger.info("local_runtime.service_repair_suppressed", {
        reason: "isolated_recovery",
        cause: "update_in_progress",
      });
      return;
    }
    if (this.serviceInstallStatus.state === "skipped" || this.serviceInstallStatus.state === "installing") return;
    const now = Date.now();
    if (now - this.lastIsolatedServiceRepairMs < 60_000) return;
    this.lastIsolatedServiceRepairMs = now;
    this.logger.info("local_runtime.isolated_recovery_service_reinstall", {
      serviceState: this.serviceInstallStatus.state,
      serviceMessage: this.serviceInstallStatus.message,
    });
    // The same signal as a regular repair, so Sentry sees a repair that keeps
    // going every minute and not one that stopped after the first try.
    this.noteBrainHistory("repair_attempt", { reason: "isolated_recovery", serviceState: this.serviceInstallStatus.state });
    forwardSignalToSentry(
      "local_runtime.service_repair_attempt",
      { reason: "isolated_recovery", serviceState: this.serviceInstallStatus.state },
      "isolated_recovery",
    );
    // The probe above just failed, so whatever owns the primary endpoint is not
    // usable — either absent or answering with the wrong identity. A plain
    // install can early-return "already running" on the responsive-but-wrong
    // case and leave the desktop isolated forever, so this recovery always
    // asks the installer to restart.
    await this.installServiceBestEffort({ forceRestart: true });
  }

  // Compatibility check with no side effects on pool state, safe to run while
  // another connection is active.
  private async probeCompatibleRuntime(socketPath: string): Promise<boolean> {
    let client: RuntimeRpcClient | null = null;
    try {
      const transport = await openSocketTransport(socketPath);
      client = new RuntimeRpcClient(transport);
      const initializeResult = await client.initialize(DESKTOP_CLIENT_NAMES.localProbe, this.appVersion);
      const runtimeInfo = readLocalRuntimeInfo(initializeResult);
      const error = this.runtimeCompatibilityError(socketPath, runtimeInfo);
      this.lastPrimaryProbeMismatch = error ? { socketPath, error } : null;
      return error == null;
    } catch {
      this.lastPrimaryProbeMismatch = null;
      return false;
    } finally {
      if (client) closeRuntimeClient(client);
    }
  }

  private releaseBuildOutputRuntimeBlock(): { cliPath: string; message: string } | null {
    return localReleaseBuildOutputRuntimeBlock(resolveCliScriptPath());
  }

  /**
   * Clears the service-install streak marker, but only when the connection
   * that just succeeded is the machine background service.
   *
   * The streak answers "how long has the machine service been failing to
   * answer", and recovery ages a `brain_starting` verdict off it. Connecting
   * to an app-owned runtime — the isolated one, or a spawned primary — proves
   * nothing about the service: it is what the desktop falls back to *because*
   * the service did not answer. Clearing the marker there made the next
   * isolated-recovery install (every 60s) restart the streak from now, so a
   * service broken for an hour kept reporting a brand-new attempt and kept
   * reading as a brain that is merely starting.
   */
  private noteConnectedRuntime(isMachineService: boolean): void {
    if (!isMachineService) return;
    this.serviceStartupStreakStartedAt = null;
    // The service answered on compatible code, so the repair budget starts
    // over: the next real breakage gets its immediate first install.
    this.serviceRepairAttempts = 0;
    this.lastServiceRepairAtMs = 0;
    // Connecting to a compatible runtime does not prove the mismatched one
    // died — that is the whole shape this record exists to report — so it is
    // dropped only once the process behind it is actually gone.
    if (this.lastRuntimeIdentityMismatch && !isRuntimePidAlive(this.lastRuntimeIdentityMismatch.pid)) {
      this.lastRuntimeIdentityMismatch = null;
    }
  }

  private async connectClient(
    socketPath: string,
    options: {
      preserveVersionSkew?: boolean;
      /** True only for the machine service endpoint; gates the streak reset. */
      isMachineService?: boolean;
      expectedPid?: number | null;
      connectTimeoutMs?: number;
      initializeTimeoutMs?: number;
    } = {},
  ): Promise<RuntimeRpcClient> {
    const transport = await openSocketTransport(socketPath, options.connectTimeoutMs);
    const client = new RuntimeRpcClient(transport);
    let initializeResult: unknown;
    try {
      initializeResult = await client.initialize(DESKTOP_CLIENT_NAMES.local, this.appVersion, {
        timeoutMs: options.initializeTimeoutMs,
      });
    } catch (error) {
      closeRuntimeClient(client);
      throw error;
    }
    const runtimeInfo = readLocalRuntimeInfo(initializeResult);
    if (readsChatCreateAndSendCapability(initializeResult)) this.chatCreateAndSendClients.add(client);
    if (readsPtyDataFilterCapability(initializeResult)) this.ptyDataFilterClients.add(client);
    if (options.expectedPid != null && runtimeInfo.pid !== options.expectedPid) {
      closeRuntimeClient(client);
      throw new Error(
        `${BRAND.NAME} service socket is still owned by runtime PID ${runtimeInfo.pid ?? "unknown"}; ` +
        `waiting for spawned runtime PID ${options.expectedPid}.`,
      );
    }
    const compatibilityError = this.runtimeCompatibilityError(socketPath, runtimeInfo);
    if (compatibilityError) {
      closeRuntimeClient(client);
      throw compatibilityError;
    }
    if (!options.preserveVersionSkew) {
      this.clearVersionSkewStatus(runtimeInfo.version);
    }
    this.setActiveClient(client);
    // The machine endpoint can be answered by the app's own child (the
    // fallback brain binds it when the service is down); that is not the service.
    const machineService = options.isMachineService === true && runtimeInfo.pid !== this.ownedRuntimeChild?.pid;
    this.noteConnectedRuntime(machineService);
    this.noteBrainHistory("connected", {
      pid: runtimeInfo.pid,
      version: runtimeInfo.version,
      buildHash: runtimeInfo.buildHash,
      machineService,
    });
    this.activeRuntimePid = runtimeInfo.pid;
    this.activeRuntimeSyncPort = runtimeInfo.syncPort;
    this.activeRuntimePublishHealth = runtimeInfo.publishHealth;
    this.activeRuntimeLastWedge = runtimeInfo.lastWedge;
    this.activeRuntimeLastUnplannedRestart = runtimeInfo.lastUnplannedRestart;
    this.emitRuntimeStatusChange();
    this.scheduleRestartFactRefresh(runtimeInfo.lastUnplannedRestart);
    this.notifyConnected();
    client.onDisconnect((error) => {
      if (this.activeClient !== client && this.activeConnection?.client !== client) return;
      this.logger.warn("local_runtime.disconnected", {
        socketPath,
        error: error.message,
      });
      this.noteBrainHistory("disconnected", { pid: this.activeRuntimePid, error: error.message.slice(0, 300) });
      this.connection = null;
      this.activeConnection = null;
      this.setActiveClient(null);
      this.activeRuntimePid = null;
      this.activeRuntimeSyncPort = null;
      this.activeRuntimePublishHealth = null;
      this.activeRuntimeLastWedge = null;
      this.activeRuntimeLastUnplannedRestart = null;
      this.projectsByRoot.clear();
      this.staleProjectReregisteredAtByRoot.clear();
      this.emitRuntimeStatusChange();
    });
    return client;
  }

  private async connectSpawnedRuntime(
    socketPath: string,
    child: ChildProcess,
    options: { preserveVersionSkew?: boolean } = {},
  ): Promise<RuntimeRpcClient> {
    // A source CLI boots through tsx; a bundled `cli.cjs` keeps the shorter
    // budget. Classify the child's own argv, not a second resolution.
    const startupConnectMaxMs = (child.spawnargs ?? []).some(isSourceCliScriptPath)
      ? localRuntimeSourceCliStartupConnectMaxMs(process.platform)
      : LOCAL_RUNTIME_STARTUP_CONNECT_MAX_MS;
    const deadline = Date.now() + startupConnectMaxMs;
    let lastError: Error | null = null;
    while (Date.now() < deadline) {
      if (child.exitCode != null || child.signalCode != null) {
        // How it ended and the last thing it wrote: a brain that dies at boot
        // says why only there.
        const stderrTail = spawnedRuntimeStderrTails.get(child)?.trim();
        const exited = new Error(
          `Spawned ${BRAND.NAME} runtime PID ${child.pid ?? "unknown"} exited before becoming ready ` +
          `(${child.signalCode ? `signal ${child.signalCode}` : `exit code ${child.exitCode}`}).` +
          (lastError ? ` Last connection error: ${lastError.message}` : "") +
          (stderrTail ? ` Last output: ${stderrTail}` : ""),
        );
        // Windows refused to start it because the person is signing out or
        // shutting down (STATUS_DLL_INIT_FAILED_LOGOFF): nothing in the brain
        // ran (ADE-DESKTOP-E8). Every other exit stays a report.
        // The code can arrive as the unsigned DWORD or as its signed int32.
        if (
          process.platform === "win32"
          && child.exitCode !== null
          && (child.exitCode >>> 0) === WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF
        ) {
          throw markExpected(exited, "environment");
        }
        throw exited;
      }
      const remainingMs = Math.max(1, deadline - Date.now());
      const probeTimeoutMs = Math.min(LOCAL_RUNTIME_STARTUP_PROBE_TIMEOUT_MS, remainingMs);
      try {
        return await this.connectClient(socketPath, {
          ...options,
          expectedPid: child.pid ?? null,
          connectTimeoutMs: probeTimeoutMs,
          initializeTimeoutMs: probeTimeoutMs,
        });
      } catch (error) {
        // A compatibility error here is about OUR child and nothing else: the
        // `expectedPid` check above runs first and throws a different error when
        // the socket is still owned by someone else, so reaching this branch
        // means the runtime that answered IS the process we just spawned. Its
        // version, build hash, and role cannot change while we poll, so retrying
        // only burns the whole deadline (10s, or 30s on Windows or from source) and then
        // discards the typed error, and with it the pid, runtimeVersion, and
        // runtimeBuildHash the caller needs to explain the skew or start an
        // isolated runtime. Fail fast and keep the type.
        if (error instanceof LocalRuntimeCompatibilityError) throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
      }
      const retryDelayMs = Math.min(
        LOCAL_RUNTIME_STARTUP_RETRY_MS,
        Math.max(0, deadline - Date.now()),
      );
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
    throw new Error(
      `Timed out waiting for spawned ${BRAND.NAME} runtime PID ${child.pid ?? "unknown"} at ${socketPath}.` +
      (lastError ? ` Last connection error: ${lastError.message}` : ""),
    );
  }

  private spawnRuntime(
    socketPath: string,
    options: { disableSync?: boolean } = this.options,
  ): ChildProcess {
    // The one place a brain is started, and the one place a disposed pool must
    // never reach. Every caller — the primary connect, the app fallback, and
    // the isolated-recovery tick — can be in flight across a quit, and a child
    // spawned after `dispose()` has already run is one this pool no longer owns
    // (its `ownedRuntimeChild` slot was cleared) and will never reap.
    this.assertNotDisposed();
    const cliPath = resolveCliScriptPath();
    const args = buildLocalRuntimeServeArgs(cliPath, socketPath, options);
    this.logger.info("local_runtime.spawn", { cliPath, socketPath, disableSync: options.disableSync === true });
    const env = buildLocalRuntimeNodeEnv(this.appVersion);
    env.ADE_RUNTIME_PARENT_PID = String(process.pid);
    const buildHash = computeLocalRuntimeBuildHash(cliPath);
    if (buildHash) env.ADE_RUNTIME_BUILD_HASH = buildHash;
    const child = spawn(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Put the daemon in its own process group on POSIX so disposal can signal
      // the whole tree with `process.kill(-pid)` instead of just the daemon --
      // the same convention `spawnAsync` in shared/utils already uses. Windows
      // has no process groups here; `signalChildProcessTree` uses `taskkill /T`.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.ownedRuntimeChild = child;
    this.ownedRuntimeSocketPath = socketPath;
    const outputBase = {
      logger: this.logger,
      socketPath,
      pid: typeof child.pid === "number" ? child.pid : null,
    };
    const stdoutLogger = createLocalRuntimeOutputLogger({ ...outputBase, stream: "stdout" });
    const stderrLogger = createLocalRuntimeOutputLogger({ ...outputBase, stream: "stderr" });
    child.stdout?.on("data", stdoutLogger.push);
    child.stderr?.on("data", stderrLogger.push);
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = `${spawnedRuntimeStderrTails.get(child) ?? ""}${String(chunk)}`;
      spawnedRuntimeStderrTails.set(child, text.slice(-SPAWNED_RUNTIME_STDERR_TAIL_CHARS));
    });
    const flushOutput = (): void => {
      stdoutLogger.flush();
      stderrLogger.flush();
    };
    child.once("close", () => {
      flushOutput();
    });
    const clearCurrentChildState = (): void => {
      if (this.ownedRuntimeChild !== child) return;
      const client = this.activeClient;
      this.ownedRuntimeChild = null;
      this.ownedRuntimeSocketPath = null;
      this.clearAppFallback("stopped");
      this.connection = null;
      this.activeConnection = null;
      this.setActiveClient(null);
      this.activeRuntimePid = null;
      this.activeRuntimeSyncPort = null;
      this.activeRuntimePublishHealth = null;
      this.activeRuntimeLastWedge = null;
      this.activeRuntimeLastUnplannedRestart = null;
      this.projectsByRoot.clear();
      this.staleProjectReregisteredAtByRoot.clear();
      if (client) closeRuntimeClient(client);
      this.emitRuntimeStatusChange();
    };
    child.once("exit", (code, signal) => {
      flushOutput();
      this.logger.warn("local_runtime.exited", { code, signal, pid: outputBase.pid, socketPath });
      this.noteBrainHistory("app_brain_exited", { code, signal, pid: outputBase.pid ?? null });
      clearCurrentChildState();
    });
    child.once("error", (error) => {
      flushOutput();
      this.logger.warn("local_runtime.spawn_failed", { error: error.message, pid: outputBase.pid, socketPath });
      clearCurrentChildState();
    });
    return child;
  }
}

function clampCursor(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function clampLimit(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(1000, Math.floor(value)))
    : 100;
}

function normalizeBufferedEvent(value: unknown): RemoteRuntimeBufferedEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "number" || !Number.isFinite(record.id)) return null;
  if (typeof record.timestamp !== "string") return null;
  if (!isRemoteRuntimeEventCategory(record.category)) return null;
  const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
    ? record.payload as Record<string, unknown>
    : {};
  return {
    id: Math.max(0, Math.floor(record.id)),
    timestamp: record.timestamp,
    category: record.category,
    payload,
  };
}

function normalizeAdeActionRegistry(value: unknown): AdeActionRegistryEntry[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Local ${BRAND.NAME} service did not return an action registry.`);
  }
  const record = value as Record<string, unknown>;
  if (record.ok === false) {
    const error = record.error && typeof record.error === "object" && !Array.isArray(record.error)
      ? record.error as Record<string, unknown>
      : {};
    throw new Error(typeof error.message === "string" ? error.message : `Local ${BRAND.NAME} service action registry lookup failed.`);
  }
  const rawActions = Array.isArray(record.actions) ? record.actions : null;
  if (!rawActions) {
    throw new Error(`Local ${BRAND.NAME} service did not return an action registry.`);
  }

  const grouped = new Map<string, Map<string, { name: string; description?: string }>>();
  for (const raw of rawActions) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const action = raw as Record<string, unknown>;
    const domain = typeof action.domain === "string" && action.domain.trim() ? action.domain.trim() : null;
    const name = typeof action.action === "string" && action.action.trim() ? action.action.trim() : null;
    if (!domain || !name) continue;
    const description = typeof action.description === "string" && action.description.trim()
      ? action.description.trim()
      : undefined;
    let actions = grouped.get(domain);
    if (!actions) {
      actions = new Map();
      grouped.set(domain, actions);
    }
    actions.set(name, description ? { name, description } : { name });
  }

  return Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, actions]) => ({
      domain,
      actions: Array.from(actions.values()).sort((a, b) => a.name.localeCompare(b.name)),
    }));
}

async function subscribeToRuntimeEvents(
  client: RuntimeRpcClient,
  projectId: string,
  request: RemoteRuntimeStreamEventsRequest,
  onEvent: (event: RemoteRuntimeBufferedEvent, eventEpoch?: string | null) => void,
  onEnded?: () => void,
  onSubscribed?: (result: RemoteRuntimeStreamEventsResult) => void,
  ptyDataFilter?: RemotePtyDataFilter,
  requestedPtyDataFilter?: RemotePtyDataFilter,
): Promise<() => void> {
  if (requestedPtyDataFilter && !ptyDataFilter) requestedPtyDataFilter.markReady();
  const initialPtyDataIds = ptyDataFilter?.current() ?? null;
  const pendingNotifications: RuntimeEventNotification[] = [];
  let closed = false;
  let subscriptionId: string | null = null;

  const removeNotificationListener = client.onNotification("runtime/event", (params) => {
    if (closed) return;
    const notification = normalizeRuntimeEventNotification(params);
    if (!notification || notification.projectId !== projectId) return;
    if (subscriptionId == null) {
      pendingNotifications.push(notification);
      return;
    }
    if (notification.subscriptionId === subscriptionId) {
      onEvent(notification.event, notification.eventEpoch);
    }
  });
  const removeDisconnectListener = client.onDisconnect(() => {
    if (closed) return;
    closed = true;
    if (ptyDataFilter) {
      ptyDataFilter.onChange = null;
      ptyDataFilter.markReady();
    }
    removeNotificationListener();
    onEnded?.();
  });

  try {
    const value = await client.call("runtimeEvents.subscribe", {
      projectId,
      cursor: clampCursor(request.cursor),
      limit: clampLimit(request.limit),
      // This desktop IS the App Control viewer for its own machine, and the
      // frames travel a local socket, so it opts in to the high-volume stream
      // the runtime withholds by default. The remote pool deliberately does
      // not — see `subscribeToRuntimeEvents` in `remoteConnectionPool`.
      includeHighVolumeEvents: true,
      ...(isRemoteRuntimeEventCategory(request.category) ? { category: request.category } : {}),
      ...(typeof request.replay === "boolean" ? { replay: request.replay } : {}),
      ...(initialPtyDataIds ? { ptyDataIds: initialPtyDataIds } : {}),
    }, { timeoutMs: LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS });
    subscriptionId = readSubscriptionId(value);
    if (ptyDataFilter && !closed) {
      const id = subscriptionId;
      let sent = localPtyDataIdsSignature(initialPtyDataIds);
      const inFlight = new Map<string | null, Promise<void>>();
      ptyDataFilter.onChange = (ptyIds) => {
        const signature = localPtyDataIdsSignature(ptyIds);
        if (closed) return Promise.resolve();
        if (signature === sent) return inFlight.get(signature) ?? Promise.resolve();
        const previous = sent;
        sent = signature;
        const call: Promise<void> = client.call("runtimeEvents.setPtyDataFilter", {
          subscriptionId: id,
          ptyDataIds: ptyIds,
        }, { timeoutMs: LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS }).then(
          () => undefined,
          (error: unknown) => {
            if (sent === signature) sent = previous;
            throw error;
          },
        );
        inFlight.set(signature, call);
        const settleInFlight = () => {
          if (inFlight.get(signature) === call) inFlight.delete(signature);
        };
        void call.then(settleInFlight, settleInFlight);
        return call;
      };
      void ptyDataFilter.onChange(ptyDataFilter.current())
        .catch(() => undefined)
        .finally(() => ptyDataFilter.markReady());
    }
    onSubscribed?.(normalizeRuntimeEventsSubscribeResult(value, request.cursor));
    for (const notification of pendingNotifications) {
      if (closed) break;
      if (notification.subscriptionId === subscriptionId) {
        onEvent(notification.event, notification.eventEpoch);
      }
    }
  } catch (error) {
    closed = true;
    if (ptyDataFilter) {
      ptyDataFilter.onChange = null;
      ptyDataFilter.markReady();
    }
    removeNotificationListener();
    removeDisconnectListener();
    throw error;
  }

  return () => {
    if (closed) return;
    closed = true;
    if (ptyDataFilter) {
      ptyDataFilter.onChange = null;
      ptyDataFilter.markReady();
    }
    removeNotificationListener();
    removeDisconnectListener();
    const id = subscriptionId;
    if (id != null) {
      void client.call("runtimeEvents.unsubscribe", { subscriptionId: id }).catch(() => {});
    }
  };
}

/**
 * `subscribeToRuntimeEvents` for a stream with no project: notifications with
 * `projectId: null` and this stream's id. A notification that lands before the
 * subscribe answers is held until the id is known, then delivered.
 */
async function subscribeToMachineRuntimeEvents(
  client: RuntimeRpcClient,
  request: { subscribeMethod: string; unsubscribeMethod: string; params?: Record<string, unknown> },
  onEvent: (payload: Record<string, unknown>) => void,
  onEnded: () => void,
): Promise<() => void> {
  const pending: Array<{ subscriptionId: string; payload: Record<string, unknown> }> = [];
  let subscriptionId: string | null = null;
  let subscribed = false;
  let closed = false;

  const removeNotificationListener = client.onNotification("runtime/event", (params) => {
    if (closed || !params || typeof params !== "object" || Array.isArray(params)) return;
    const record = params as Record<string, unknown>;
    if (record.projectId != null) return;
    const id = typeof record.subscriptionId === "string" ? record.subscriptionId : null;
    const event = normalizeBufferedEvent(record.event);
    if (!id || !event) return;
    if (subscriptionId == null) {
      pending.push({ subscriptionId: id, payload: event.payload });
      return;
    }
    if (id === subscriptionId) onEvent(event.payload);
  });
  const removeDisconnectListener = client.onDisconnect(() => {
    if (closed) return;
    closed = true;
    removeNotificationListener();
    // Before the subscribe answers, its call fails with the connection and says so.
    if (subscribed) onEnded();
  });

  try {
    const value = await client.call(request.subscribeMethod, request.params ?? {}, {
      timeoutMs: LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS,
    });
    subscriptionId = readSubscriptionId(value);
    if (closed) throw new Error("The brain connection closed before the event stream started.");
    subscribed = true;
    for (const held of pending.splice(0)) {
      if (closed) break;
      if (held.subscriptionId === subscriptionId) onEvent(held.payload);
    }
  } catch (error) {
    closed = true;
    removeNotificationListener();
    removeDisconnectListener();
    throw error;
  }

  return () => {
    if (closed) return;
    closed = true;
    removeNotificationListener();
    removeDisconnectListener();
    const id = subscriptionId;
    if (id != null) {
      void client.call(request.unsubscribeMethod, { subscriptionId: id }).catch(() => {});
    }
  };
}

function normalizeRuntimeEventsSubscribeResult(
  value: unknown,
  fallbackCursor: number | undefined,
): RemoteRuntimeStreamEventsResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      events: [],
      nextCursor: clampCursor(fallbackCursor),
      hasMore: false,
    };
  }
  const record = value as Record<string, unknown>;
  const eventEpoch = typeof record.eventEpoch === "string" && record.eventEpoch.trim()
    ? record.eventEpoch.trim()
    : null;
  return {
    events: [],
    nextCursor: typeof record.nextCursor === "number" && Number.isFinite(record.nextCursor)
      ? Math.max(0, Math.floor(record.nextCursor))
      : clampCursor(fallbackCursor),
    hasMore: record.hasMore === true,
    ...(eventEpoch ? { eventEpoch } : {}),
    ...(record.gap === true ? { gap: true } : {}),
    ...(typeof record.oldestCursor === "number" && Number.isFinite(record.oldestCursor)
      ? { oldestCursor: Math.max(0, Math.floor(record.oldestCursor)) }
      : {}),
  };
}

function readSubscriptionId(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${BRAND.NAME} service event subscription did not return a subscription id.`);
  }
  const id = (value as Record<string, unknown>).subscriptionId;
  if (typeof id !== "string" || !id.trim()) {
    throw new Error(`${BRAND.NAME} service event subscription did not return a subscription id.`);
  }
  return id.trim();
}

function normalizeRuntimeEventNotification(value: unknown): RuntimeEventNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const subscriptionId = typeof record.subscriptionId === "string" && record.subscriptionId.trim()
    ? record.subscriptionId.trim()
    : null;
  const projectId = typeof record.projectId === "string" ? record.projectId : "";
  const event = normalizeBufferedEvent(record.event);
  const eventEpoch = typeof record.eventEpoch === "string" && record.eventEpoch.trim()
    ? record.eventEpoch.trim()
    : null;
  if (subscriptionId == null || !projectId || !event) return null;
  return { subscriptionId, projectId, event, eventEpoch };
}

/**
 * Whether the Windows supervisor record names a running supervisor or brain.
 * Windows has no process start times and a crashed supervisor leaves its
 * record behind, so a live pid counts only while its image is still the
 * supervisor's powershell or the brain's runtime; an image that cannot be
 * read counts as live, so ADE never starts a second brain on a guess.
 */
async function windowsServiceRecordIsLive(record: { supervisorPid: number; runtimePid?: number | null }): Promise<boolean> {
  const pids = [record.supervisorPid, record.runtimePid].filter((pid): pid is number => typeof pid === "number" && pid > 0 && isPidAlive(pid));
  if (pids.length === 0) return false;
  const images = await readWindowsProcessImages(pids);
  if (!images) return true;
  return pids.some((pid) => /^(powershell|pwsh|node|daex|ade)(\.exe)?$/iu.test(images.get(pid) ?? ""));
}
