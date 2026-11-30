import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { ProductAnalyticsService } from "../analytics/productAnalyticsService";
import {
  PROJECT_FOLDER_MISSING_COPY,
  RECOVERY_COPY,
  REPAIR_STEP_LABELS,
  REPAIR_STEP_ORDER,
  stateForCode,
  type AdeLastFailureReport,
  type AdeRecoveryErrorCode,
  type ProjectDataProblem,
  type ProjectDataRestoreResult,
  type ProjectDataStatus,
  type ProjectRecoveryDiagnosis,
  type ProjectRepairReport,
  type RepairStepId,
  type RepairStepResult,
} from "../../../shared/types/recovery";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import {
  ProjectRegistry,
  forgetLocalProjectDatabaseIdentity,
  isLocalProjectDataMissing,
  readLocalProjectDatabaseIdentity,
} from "../../../../../ade-cli/src/services/projects/projectRegistry";
import { normalizeProjectRootPath } from "../../../../../ade-cli/src/services/projects/projectRoots";
import {
  RUNTIME_SERVICE_START_WAIT_MS,
  RUNTIME_SERVICE_YOUNG_BRAIN_MS,
} from "../../../../../ade-cli/src/serviceManager/runtimeServiceBudgets";
import type { Logger } from "../logging/logger";
import type { LocalRuntimeConnectionPool } from "../localRuntime/localRuntimeConnectionPool";
import { RuntimeRpcClient, type RuntimeRpcTransport } from "../remoteRuntime/runtimeRpcClient";
import { isBackgroundItemBlocked } from "../../../shared/types/core";
import { readJsonWithRecovery } from "../state/durableFile";
import {
  classifySqliteOpenError,
  openKvDb,
  openReadonlyDatabase,
  runQuickCheck,
} from "../state/kvDb";
import { readVolumeSpace } from "../storage/volume";
import { pathsEqual } from "../shared/pathCompare";
import { findTrashedProjectData, forgetTrashLookup, restoreTrashedProjectData } from "./projectDataTrash";
import { isLocalReleaseBuildOutputError } from "../../../shared/runtimeErrors";
import { DESKTOP_CLIENT_NAMES } from "../../../shared/runtimeClientNames";
import { clearLastFailure, readLastFailure } from "./lastFailureStore";
import { BRAND } from "../../../shared/brand";
import { currentProjectAdeDir } from "../../../shared/adeDirNames";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const FRESH_FAILURE_MS = 5 * 60 * 1_000;
// How long a restarted brain gets to rebind the machine endpoint, shared by
// `repair()`'s restart_service step and `restartBrain()`. Generous on purpose:
// the installer reports a live-but-slow brain as `starting`, and this wait is
// where such a brain gets the rest of its time. It used to be 20s, which on a
// cold or slow machine expired against a healthy brain and turned into
// "didn't restart — try again".
const BRAIN_RESTART_TIMEOUT_MS = RUNTIME_SERVICE_START_WAIT_MS;
// A brain whose install/restart began less than this long ago and that is not
// answering yet is presumed to still be starting, not stuck.
const BRAIN_STARTING_WINDOW_MS = RUNTIME_SERVICE_YOUNG_BRAIN_MS;

const STEP_LABELS = REPAIR_STEP_LABELS;

const BACKGROUND_BLOCKED_NEXT_ACTION =
  `Your Mac is blocking ${BRAND.NAME}. Open System Settings, go to General, then Login Items, and turn on ${BRAND.NAME} under "Allow in the Background".`;

// The recovery screen offers Restart ADE as the next rung; this only says to take it.
const RESTART_AND_RETRY = `Restart ${BRAND.NAME} next. It starts the background service fresh.`;

const STEP_ORDER = REPAIR_STEP_ORDER;

const REPAIR_MIN_FREE_BYTES = (dbSize: number): number => Math.max(GIB, dbSize + 512 * MIB);
// Advice = repair gate + margin, so following the advice always satisfies repair.
const RECOMMENDED_FREE_BYTES = (dbSize: number): number => REPAIR_MIN_FREE_BYTES(dbSize) + GIB;

type SpaceStats = { bavail: number | bigint; bsize: number | bigint };
type QuickCheckResult = { healthy: boolean | null; detail: string };
type ChatCounts = { total: number; needingAttention: number };

/**
 * Which stage of the shared brain-restart sequence lost, if any. The sequence
 * reports the stage rather than the copy, because its two callers say
 * different things about the same stage: `repair()` speaks in repair steps and
 * `restartBrain()` throws.
 */
type BrainRestartOutcome =
  | { ok: true }
  /** The endpoint never came back inside the restart budget. */
  | { ok: false; reason: "unreachable" }
  /** macOS refused to start the agent (Login Items → Allow in the Background). */
  | { ok: false; reason: "background_blocked"; detail: string }
  | {
    ok: false;
    /**
     * "install_skipped" is its own reason because the installer declined on
     * purpose — nothing restarted and nothing is broken — so it needs copy of
     * its own rather than the installer's log line.
     */
    reason: "restart_error" | "install_skipped" | "ping_error";
    detail: string;
  };

export type ProjectRecoveryConnectionPool = Pick<
  LocalRuntimeConnectionPool,
  "getStatus" | "getStatusAfterServiceProbe" | "installServiceBestEffort" | "uninstallServiceBestEffort" | "callSync" | "ensureProject" | "callActionForRoot" | "removeProject"
>;

export type ProjectRecoveryServiceDeps = {
  adeHome: string;
  logger: Logger;
  connectionPool: ProjectRecoveryConnectionPool;
  socketPath?: string;
  statfs?: (targetPath: string) => Promise<SpaceStats>;
  databaseSize?: (dbPath: string) => Promise<number>;
  probeSocket?: (socketPath: string, timeoutMs: number) => Promise<boolean>;
  pingEndpoint?: (socketPath: string, timeoutMs: number) => Promise<boolean>;
  waitForSocketState?: (socketPath: string, reachable: boolean, timeoutMs: number) => Promise<boolean>;
  stopService?: () => Promise<void> | void;
  quickCheck?: (dbPath: string) => Promise<QuickCheckResult>;
  openDatabase?: typeof openKvDb;
  classifyOpenError?: typeof classifySqliteOpenError;
  readFailureReports?: (projectRoot: string) => Promise<{
    project: AdeLastFailureReport | null;
    machine: AdeLastFailureReport | null;
  }>;
  clearFailureReports?: (projectRoot: string) => Promise<void>;
  readChatCounts?: (projectRoot: string) => Promise<ChatCounts>;
  socketExists?: (socketPath: string) => boolean;
  /**
   * Fires when a diagnosis settles on a state the user cannot work through —
   * everything except `healthy` and the transient `brain_starting`. Automatic
   * diagnostics listens here; the callback owns its own budget, so a screen
   * that re-diagnoses on every poll costs nothing.
   *
   * Carries only what the one listener uses. `state` is derivable from `code`
   * and was passed unused, which is how a notification callback turns into a
   * second, informal copy of the diagnosis type.
   */
  onTerminalDiagnosis?: (input: {
    code: AdeRecoveryErrorCode;
    projectRoot: string;
  }) => void;
  now?: () => number;
  /**
   * What happened to an open project's database file while ADE had it open:
   * it disappeared, or another file took its place. Known even when the
   * registry has lost its record that the database existed.
   */
  openProjectDataProblem?: (projectRoot: string) => ProjectDataProblem | null;
  /**
   * Whether the project's folder is still a Git repository (a `.git` in it or
   * above it). Not set: the diagnosis does not ask.
   */
  isGitRepository?: (projectRoot: string) => boolean;
  /** Closes this window's open copy of the project, so a fresh start reopens it clean. */
  closeProject?: (projectRoot: string) => Promise<void>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toSafeBytes(value: number | bigint): number {
  const numberValue = typeof value === "bigint" ? Number(value) : value;
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : 0;
}

function freeBytes(stats: SpaceStats): number {
  return toSafeBytes(stats.bavail) * toSafeBytes(stats.bsize);
}

function newestFailure(
  project: AdeLastFailureReport | null,
  machine: AdeLastFailureReport | null,
): AdeLastFailureReport | null {
  if (!project) return machine;
  if (!machine) return project;
  const projectAt = Date.parse(project.at);
  const machineAt = Date.parse(machine.at);
  return !Number.isFinite(machineAt) || projectAt >= machineAt ? project : machine;
}

function isFreshFailure(report: AdeLastFailureReport | null, now: number): boolean {
  if (!report) return false;
  const at = Date.parse(report.at);
  return Number.isFinite(at) && now >= at && now - at <= FRESH_FAILURE_MS;
}

function diagnosisCopy(state: ProjectRecoveryDiagnosis["state"]): Pick<
  ProjectRecoveryDiagnosis,
  "headline" | "body" | "canAutoRepair"
> {
  const copy = RECOVERY_COPY[state] ?? RECOVERY_COPY.unknown_failure;
  return { headline: copy.headline, body: copy.body, canAutoRepair: copy.canAutoRepair };
}

function humanGb(bytes: number): string {
  const gb = Math.max(1, Math.ceil(bytes / GIB));
  return `${gb} GB`;
}

/**
 * User-facing copy for a restart the installer deliberately declined to run.
 *
 * The skips exist to protect a newer, protocol-compatible brain that is
 * already running — forcing past them would downgrade it — so the honest
 * remedy is to relaunch ADE, not to retry. The installer's own message is a
 * log line ("Skipped ADE service install because…") and never becomes the
 * sentence a person reads; the release-build block is the exception, since it
 * is already written as instructions.
 */
function skippedRestartCopy(installerMessage: string): string {
  if (isLocalReleaseBuildOutputError(installerMessage)) return installerMessage;
  return `A newer version of ${BRAND.NAME} is already running. Restart ${BRAND.NAME} to switch to it.`;
}

function socketConnectOptions(socketPath: string): net.NetConnectOpts {
  if (!socketPath.startsWith("tcp://")) return { path: socketPath };
  const url = new URL(socketPath);
  return { host: url.hostname, port: Number(url.port) };
}

async function connectSocket(socketPath: string, timeoutMs: number): Promise<net.Socket> {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(socketConnectOptions(socketPath));
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Connection timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function defaultProbeSocket(socketPath: string, timeoutMs: number): Promise<boolean> {
  try {
    const socket = await connectSocket(socketPath, timeoutMs);
    socket.destroy();
    return true;
  } catch {
    return false;
  }
}

async function defaultPingEndpoint(socketPath: string, timeoutMs: number): Promise<boolean> {
  let socket: net.Socket | null = null;
  let client: RuntimeRpcClient | null = null;
  try {
    socket = await connectSocket(socketPath, timeoutMs);
    const connectedSocket = socket;
    const transport: RuntimeRpcTransport = {
      onData: (callback) => connectedSocket.on("data", callback),
      onClose: (callback) => connectedSocket.on("close", callback),
      onError: (callback) => connectedSocket.on("error", callback),
      write: (data) => connectedSocket.write(data),
      close: () => connectedSocket.end(),
    };
    client = new RuntimeRpcClient(transport, timeoutMs);
    await client.initialize(DESKTOP_CLIENT_NAMES.recovery, "0.0.0");
    const result = await client.call("ping", {}, { timeoutMs });
    return Boolean(result && typeof result === "object" && (result as { pong?: unknown }).pong === true);
  } catch {
    return false;
  } finally {
    client?.close();
    socket?.destroy();
  }
}

async function defaultWaitForSocketState(
  socketPath: string,
  reachable: boolean,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await defaultProbeSocket(socketPath, 500) === reachable) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  return false;
}

async function defaultDatabaseSize(dbPath: string): Promise<number> {
  try {
    return (await fs.promises.stat(dbPath)).size;
  } catch {
    return 0;
  }
}

async function defaultQuickCheck(dbPath: string): Promise<QuickCheckResult> {
  if (!fs.existsSync(dbPath)) return { healthy: true, detail: "No project data file exists yet." };
  let db: ReturnType<typeof openReadonlyDatabase> | null = null;
  try {
    db = openReadonlyDatabase(dbPath);
    return runQuickCheck(db);
  } catch (error) {
    return { healthy: false, detail: errorMessage(error) };
  } finally {
    try { db?.close(); } catch { /* read-only close is best effort */ }
  }
}

function isPersistedChatState(value: unknown): value is {
  continuityRecovery?: { state?: unknown };
} {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

async function defaultReadChatCounts(projectRoot: string): Promise<ChatCounts> {
  const dir = path.join(currentProjectAdeDir(projectRoot), "cache", "chat-sessions");
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return { total: 0, needingAttention: 0 };
  }
  const sessionFiles = names.filter((name) => name.endsWith(".json"));
  let needingAttention = 0;
  for (const name of sessionFiles) {
    const recovered = readJsonWithRecovery(path.join(dir, name), isPersistedChatState);
    if (recovered.value?.continuityRecovery?.state === "required") needingAttention += 1;
  }
  return { total: sessionFiles.length, needingAttention };
}

export class ProjectRecoveryService {
  private readonly socketPath: string;
  private readonly statfs: (targetPath: string) => Promise<SpaceStats>;
  private readonly databaseSize: (dbPath: string) => Promise<number>;
  private readonly probeSocket: (socketPath: string, timeoutMs: number) => Promise<boolean>;
  private readonly pingEndpoint: (socketPath: string, timeoutMs: number) => Promise<boolean>;
  private readonly waitForSocketState: (socketPath: string, reachable: boolean, timeoutMs: number) => Promise<boolean>;
  private readonly stopService: () => Promise<void> | void;
  private readonly quickCheck: (dbPath: string) => Promise<QuickCheckResult>;
  private readonly openDatabase: typeof openKvDb;
  private readonly classifyOpenError: typeof classifySqliteOpenError;
  private readonly readFailureReports: NonNullable<ProjectRecoveryServiceDeps["readFailureReports"]>;
  private readonly clearFailureReports: NonNullable<ProjectRecoveryServiceDeps["clearFailureReports"]>;
  private readonly readChatCounts: (projectRoot: string) => Promise<ChatCounts>;
  private readonly socketExists: (socketPath: string) => boolean;
  private readonly now: () => number;
  /** Set for the whole of `repair()`; see `restartBrain()` for why. */
  private repairInFlight = false;
  /**
   * Settled-either-way handle on an in-flight `restartBrain()`. The flag above
   * only closes one direction (a restart started after repair began); a repair
   * started *during* a restart must wait for the install to finish, or that
   * install can bind a replacement brain to the socket while repair owns the
   * database.
   */
  private restartInFlight: Promise<void> | null = null;

  constructor(private readonly deps: ProjectRecoveryServiceDeps) {
    this.socketPath = deps.socketPath ?? resolveMachineAdeLayout({ ...process.env, ADE_HOME: deps.adeHome }).socketPath;
    this.statfs = deps.statfs ?? (async (targetPath) => {
      const volume = readVolumeSpace(targetPath);
      if (!volume) throw new Error(`Could not measure available storage for ${targetPath}.`);
      return { bavail: volume.freeBytes, bsize: 1 };
    });
    this.databaseSize = deps.databaseSize ?? defaultDatabaseSize;
    this.probeSocket = deps.probeSocket ?? defaultProbeSocket;
    this.pingEndpoint = deps.pingEndpoint ?? defaultPingEndpoint;
    this.waitForSocketState = deps.waitForSocketState ?? defaultWaitForSocketState;
    // Stop = spawn `serve --uninstall-service` via the pool's child-process
    // boundary; desktop must never import ade-cli service-manager code.
    this.stopService = deps.stopService ?? (() => deps.connectionPool.uninstallServiceBestEffort());
    this.quickCheck = deps.quickCheck ?? defaultQuickCheck;
    this.openDatabase = deps.openDatabase ?? openKvDb;
    this.classifyOpenError = deps.classifyOpenError ?? classifySqliteOpenError;
    this.readFailureReports = deps.readFailureReports ?? (async (projectRoot) => ({
      project: readLastFailure({ kind: "project", projectRoot }),
      machine: readLastFailure({ kind: "machine", env: { ...process.env, ADE_HOME: deps.adeHome } }),
    }));
    this.clearFailureReports = deps.clearFailureReports ?? (async (projectRoot) => {
      clearLastFailure({ kind: "project", projectRoot });
      clearLastFailure({ kind: "machine", env: { ...process.env, ADE_HOME: deps.adeHome } });
    });
    this.readChatCounts = deps.readChatCounts ?? defaultReadChatCounts;
    this.socketExists = deps.socketExists ?? fs.existsSync;
    this.now = deps.now ?? Date.now;
  }

  private async storage(projectRoot: string): Promise<{ free: number; dbSize: number }> {
    const dbPath = path.join(currentProjectAdeDir(projectRoot), "ade.db");
    const [projectStats, homeStats, dbSize] = await Promise.all([
      this.statfs(projectRoot),
      this.statfs(this.deps.adeHome),
      this.databaseSize(dbPath),
    ]);
    return { free: Math.min(freeBytes(projectStats), freeBytes(homeStats)), dbSize };
  }

  /**
   * Whether an endpoint a probe found a listener on belongs to this machine's
   * own service child rather than to another copy of ADE.
   *
   * A service brain is the only thing that binds the primary channel socket
   * while launchd (or the Windows supervisor) reports the service running, and
   * the install's own `starting` flag marks that same child: it is set when the
   * installer left a live replacement that had not answered yet. So "the
   * endpoint is reachable and the service is running" identifies the owner
   * without a second handshake.
   *
   * This is what keeps `socket_owned_by_other` honest. That state means a
   * *different copy* of ADE holds the endpoint; it is the only state whose copy
   * offers no repair and tells the person to quit the other copy, so reporting
   * it for ADE's own brain strands exactly the failure repair exists for.
   */
  private serviceOwnsEndpoint(
    status: ReturnType<ProjectRecoveryConnectionPool["getStatus"]>,
  ): boolean {
    return status.serviceHealth.running === true || status.serviceInstall.starting === true;
  }

  /**
   * Install the service, wait for the machine endpoint to come back, then ping
   * it — the one verified brain-restart sequence, shared by `repair()`'s
   * restart_service/verify_endpoint steps and by `restartBrain()`.
   *
   * `force` is more than the install flag. A forced restart is the only caller
   * that actually asked for a restart, so an install that resolves having
   * skipped is a failure for it; `repair()` tolerates a skip, because a
   * protocol-compatible brain that is already running satisfies its step.
   */
  private async restartServiceAndWait(force: boolean): Promise<BrainRestartOutcome> {
    try {
      await this.deps.connectionPool.installServiceBestEffort(force ? { forceRestart: true } : {});
      const installed = this.deps.connectionPool.getStatus().serviceInstall;
      if (installed.state === "failed" && installed.failureStep === "background_item_blocked") {
        // Waiting out the restart budget for a brain macOS will not start
        // only delays the one sentence that helps.
        return { ok: false, reason: "background_blocked", detail: installed.message?.trim() ?? "" };
      }
      if (force) {
        // `installServiceBestEffort` never rejects and can resolve having
        // skipped the install entirely, hence the status check.
        const install = this.deps.connectionPool.getStatus().serviceInstall;
        if (install.state !== "installed") {
          return {
            ok: false,
            reason: install.state === "skipped" ? "install_skipped" : "restart_error",
            detail: install.message?.trim() ?? "",
          };
        }
      }
      if (!await this.waitForSocketState(this.socketPath, true, BRAIN_RESTART_TIMEOUT_MS)) {
        return { ok: false, reason: "unreachable" };
      }
    } catch (error) {
      return { ok: false, reason: "restart_error", detail: errorMessage(error) };
    }
    try {
      // Bound the ping: RuntimeRpcClient's default is 10 minutes, and a brain
      // that binds the socket but never answers would otherwise park both this
      // call and any `repair()` waiting on it for that whole window.
      await this.deps.connectionPool.callSync("ping", {}, { timeoutMs: BRAIN_RESTART_TIMEOUT_MS });
    } catch (error) {
      return { ok: false, reason: "ping_error", detail: errorMessage(error) };
    }
    return { ok: true };
  }

  /** A repair or a brain restart is running; quitting or stopping now would cut it off. */
  isRecovering(): boolean {
    return this.repairInFlight || this.restartInFlight != null;
  }

  /**
   * Machine-scoped brain restart for the "Repair" button. Only the main
   * process can observe when the replacement brain is actually answering, so
   * the renderer awaits this instead of sleeping and hoping.
   *
   * Throws so the caller's error path fires, and rejects outright while a
   * `repair()` is running: repair stops the service and then does exclusive
   * database work, and reinstalling the brain underneath it would put a writer
   * back on the database mid-check (see the invariant on
   * `uninstallServiceBestEffort`). Repair wins; the button can be pressed again
   * after it finishes.
   */
  async restartBrain(): Promise<void> {
    if (this.repairInFlight) throw new Error("Recovery is already running.");
    const restart = this.restartServiceAndWait(true);
    // Never-rejecting handle so `repair()` can await it without inheriting a
    // restart failure; the real outcome is still thrown to this caller below.
    const settled = restart.then(() => undefined, () => undefined);
    this.restartInFlight = settled;
    void settled.then(() => {
      if (this.restartInFlight === settled) this.restartInFlight = null;
    });
    const outcome = await restart;
    if (outcome.ok) return;
    switch (outcome.reason) {
      case "install_skipped":
        throw new Error(skippedRestartCopy(outcome.detail));
      case "unreachable":
        throw new Error(`${BRAND.NAME}'s background service didn't start again after the restart.`);
      case "background_blocked":
        throw new Error(BACKGROUND_BLOCKED_NEXT_ACTION);
      default:
        throw new Error(outcome.detail.trim() || `${BRAND.NAME}'s background service couldn't restart.`);
    }
  }

  /**
   * The project ADE could not reopen at launch because its data was missing.
   * Kept until the data is back or a fresh start, so a window that loads
   * late, or reloads, still learns about it.
   */
  private startupProjectDataMissingRoot: string | null = null;

  noteStartupProjectDataMissing(projectRoot: string): void {
    this.startupProjectDataMissingRoot = path.resolve(projectRoot);
  }

  /** Whether this project's ADE data is missing or was swapped while open. */
  projectDataStatus(projectRoot: string): ProjectDataStatus | null {
    const root = path.resolve(projectRoot);
    const open = this.deps.openProjectDataProblem?.(root) ?? null;
    if (open) return { projectRoot: root, status: open };
    if (isLocalProjectDataMissing(root)) return { projectRoot: root, status: "missing" };
    return null;
  }

  /** The project that could not reopen at launch, while its data is still missing. */
  startupProjectDataStatus(): ProjectDataStatus | null {
    const root = this.startupProjectDataMissingRoot;
    if (!root) return null;
    if (isLocalProjectDataMissing(root)) return { projectRoot: root, status: "missing" };
    this.startupProjectDataMissingRoot = null;
    return null;
  }

  /**
   * Lets go of every open copy of the project: this window's context, and the
   * background service's (removing the project disposes it; the reopen
   * registers it again). Both may hold a paused handle on the old file.
   */
  private async releaseProject(
    projectRoot: string,
    events: { closeFailed: string; runtimeRemoveFailed: string },
  ): Promise<void> {
    try {
      await this.deps.closeProject?.(projectRoot);
    } catch (error) {
      this.deps.logger.warn(events.closeFailed, { projectRoot, error: errorMessage(error) });
    }
    const record = new ProjectRegistry().findByRootPath(projectRoot);
    if (!record) return;
    try {
      await this.deps.connectionPool.removeProject(projectRoot, record.projectId);
    } catch (error) {
      this.deps.logger.warn(events.runtimeRemoveFailed, { projectRoot, error: errorMessage(error) });
    }
  }

  private clearStartupProblem(projectRoot: string): void {
    if (this.startupProjectDataMissingRoot && pathsEqual(this.startupProjectDataMissingRoot, projectRoot)) {
      this.startupProjectDataMissingRoot = null;
    }
  }

  /**
   * Puts a trashed `.ade` back, merging into any `.ade` that reappeared
   * meanwhile (from git, or written by ADE while the data was gone).
   */
  async restoreProjectData(projectRoot: string): Promise<ProjectDataRestoreResult> {
    const normalizedRoot = normalizeProjectRootPath(projectRoot);
    if (!fs.existsSync(normalizedRoot)) {
      return { restored: false, reason: PROJECT_FOLDER_MISSING_COPY.refusal };
    }
    const target = currentProjectAdeDir(normalizedRoot);
    if (fs.existsSync(path.join(target, "ade.db"))) {
      return { restored: false, reason: `This project already has ${BRAND.NAME} data, so nothing was moved.` };
    }
    forgetTrashLookup(normalizedRoot);
    const source = findTrashedProjectData(normalizedRoot, readLocalProjectDatabaseIdentity(normalizedRoot));
    if (!source) {
      return { restored: false, reason: `${BRAND.NAME} couldn't find this project's data in the Trash anymore.` };
    }
    try {
      await restoreTrashedProjectData(source, target, this.deps.logger);
    } catch (error) {
      this.deps.logger.warn("project.data_restore_failed", { projectRoot: normalizedRoot, error: errorMessage(error) });
      return { restored: false, reason: `${BRAND.NAME} couldn't move the folder back. Put it back from the Trash yourself, then choose Try again.` };
    } finally {
      forgetTrashLookup(normalizedRoot);
    }
    this.deps.logger.info("project.data_restored", { projectRoot: normalizedRoot });
    // Only after the files are back: releasing drops the project's record,
    // and a failed restore must keep it so the next open still refuses to
    // create empty data. Closing the paused handles now is safe. For a copy
    // from another volume's Trash the file at the path is not the one the
    // handle opened, and SQLite's pager skips its closing checkpoint then
    // (SQLITE_FCNTL_HAS_MOVED; checked by hand with a pending write-ahead log,
    // which stayed untouched). A moved-back file is the very file the handle
    // opened, so its closing checkpoint writes that file's own committed
    // pages into it. If the background service fails to let go, its old
    // handle stays paused by the identity guard and cannot write either.
    await this.releaseProject(normalizedRoot, {
      closeFailed: "project.data_restore_close_failed",
      runtimeRemoveFailed: "project.data_restore_runtime_remove_failed",
    });
    this.clearStartupProblem(normalizedRoot);
    return { restored: true };
  }

  /**
   * Lets the project open with new ADE data. Nothing is deleted: the old data
   * stays wherever it went, and only ADE's memory that it existed is cleared.
   */
  async startFresh(projectRoot: string): Promise<void> {
    const normalizedRoot = normalizeProjectRootPath(projectRoot);
    if (!fs.existsSync(normalizedRoot)) {
      // Starting fresh here would recreate a folder the person moved or
      // deleted, or that lives on a drive that is not plugged in.
      throw new Error(PROJECT_FOLDER_MISSING_COPY.refusal);
    }
    await this.releaseProject(normalizedRoot, {
      closeFailed: "project.start_fresh_close_failed",
      runtimeRemoveFailed: "project.start_fresh_runtime_remove_failed",
    });
    forgetLocalProjectDatabaseIdentity(normalizedRoot);
    // An empty `.ade` is what a first open expects. Without it a project whose
    // `.ade` folder is gone still reads as missing data, whether or not the
    // background service managed to drop its record above.
    fs.mkdirSync(currentProjectAdeDir(normalizedRoot), { recursive: true });
    this.clearStartupProblem(normalizedRoot);
    this.deps.logger.info("project.started_fresh", { projectRoot: normalizedRoot });
  }

  async diagnose(projectRoot: string): Promise<ProjectRecoveryDiagnosis> {
    const normalizedRoot = path.resolve(projectRoot);
    // Ahead of everything else, and cheap: the screen polls this while the
    // person puts the folder back, and nothing else here can help until then.
    const openDataStatus = this.deps.openProjectDataProblem?.(normalizedRoot) ?? null;
    // No automatic diagnostics report here: a folder the person moved or
    // deleted is their action, not a fault in ADE.
    const projectFolderGone = !fs.existsSync(normalizedRoot);
    if (openDataStatus === "missing" || projectFolderGone || isLocalProjectDataMissing(normalizedRoot)) {
      const projectFolderMissing = projectFolderGone;
      const trashed = projectFolderMissing
        ? null
        : findTrashedProjectData(normalizedRoot, readLocalProjectDatabaseIdentity(normalizedRoot));
      return {
        state: "data_missing",
        code: "project_data_missing",
        ...diagnosisCopy("data_missing"),
        ...(projectFolderMissing
          ? {
              headline: PROJECT_FOLDER_MISSING_COPY.headline,
              body: PROJECT_FOLDER_MISSING_COPY.body,
              projectFolderMissing: true,
            }
          : {}),
        restoreAvailable: Boolean(trashed),
        technicalDetail: [
          `projectData=${currentProjectAdeDir(normalizedRoot)} missing`,
          `trashCandidate=${trashed ?? "none"}`,
        ].join("\n"),
      };
    }
    if (openDataStatus === "replaced") {
      return {
        state: "data_replaced",
        code: "db_path_changed",
        ...diagnosisCopy("data_replaced"),
        technicalDetail: `projectData=${path.join(currentProjectAdeDir(normalizedRoot), "ade.db")} replaced while open`,
      };
    }
    // ADE's data is there but the repository is not: its `.git` folder was
    // moved or deleted. Nothing here can repair that.
    if (this.deps.isGitRepository && !this.deps.isGitRepository(normalizedRoot)) {
      return {
        state: "not_git_repository",
        code: "project_not_git_repository",
        ...diagnosisCopy("not_git_repository"),
        technicalDetail: `gitDir=${path.join(normalizedRoot, ".git")} missing`,
      };
    }
    const dbPath = path.join(currentProjectAdeDir(normalizedRoot), "ade.db");
    // Service health decides the diagnosis, so the probe is awaited with these
    // reads: its answer is at most one 2 s read window old, never the steady snapshot.
    const [{ free, dbSize }, failures, serviceStatus] = await Promise.all([
      this.storage(normalizedRoot),
      this.readFailureReports(normalizedRoot),
      this.deps.connectionPool.getStatusAfterServiceProbe(),
    ]);
    const latestFailure = newestFailure(failures.project, failures.machine);
    const freshFailure = isFreshFailure(latestFailure, this.now()) ? latestFailure : null;
    const socketReachable = await this.probeSocket(this.socketPath, 750);
    const endpointHealthy = socketReachable && await this.pingEndpoint(this.socketPath, 1_500);
    const installStartedAt = Date.parse(serviceStatus.serviceInstall.attemptStartedAt ?? "");
    // Time-bounded on purpose: the installer's `starting` flag alone would keep
    // a brain that wedged during boot reading as "starting" forever.
    //
    // Deliberately not gated on `!socketReachable`: the brain binds its RPC
    // socket before it can answer `ade/initialize`, so there is a real window
    // where the socket accepts connections and the ping still fails. Requiring
    // an unreachable socket made that window impossible to classify as
    // starting, and it fell through to "another program owns this" instead.
    // A negative age means the recorded attempt is in the future -- a clock
    // that moved backwards after it was written. Only the upper bound was
    // checked, so such a stamp read as "always inside the window" and
    // suppressed repair until the clock caught up with it.
    const startupAgeMs = this.now() - installStartedAt;
    const brainStarting =
      serviceStatus.serviceHealth.running === true
      && Number.isFinite(installStartedAt)
      && startupAgeMs >= 0
      && startupAgeMs < BRAIN_STARTING_WINDOW_MS;
    const dbCheck = endpointHealthy
      ? { healthy: null, detail: "Project data check skipped because the background service is using it." }
      : await this.quickCheck(dbPath);
    // A recorded sync-host failure says phone sync could not start. It says
    // nothing about whether the desktop can reach this brain, and the brain
    // deliberately keeps that record until sync really comes up — so a brain
    // that is bound, answering, and healthy routinely carries a fresh
    // `sync_host` failure. Repairing on it would kill a brain doing its job.
    // It stays in `lastFailure` and the technical detail either way.
    const actionableFailure =
      freshFailure && endpointHealthy && freshFailure.component === "sync_host" ? null : freshFailure;
    const technicalParts = [
      `freeBytes=${free}`,
      `dbSize=${dbSize}`,
      `socketPath=${this.socketPath}`,
      `socketReachable=${socketReachable}`,
      `endpointHealthy=${endpointHealthy}`,
      `serviceInstall=${serviceStatus.serviceInstall.state}${serviceStatus.serviceInstall.starting ? " (starting)" : ""}`,
      `serviceHealth=${serviceStatus.serviceHealth.state}`,
      ...(serviceStatus.serviceHealth.backgroundItem
        ? [`backgroundItem=${serviceStatus.serviceHealth.backgroundItem}`]
        : []),
      ...(serviceStatus.serviceInstall.failureStep
        ? [`serviceInstallFailureStep=${serviceStatus.serviceInstall.failureStep}`]
        : []),
      // launchctl's (or the Windows installer's) own words for a failed
      // install. Only ever in the fold: the screen names the cause in plain words.
      ...(serviceStatus.serviceInstall.state === "failed" && serviceStatus.serviceInstall.message?.trim()
        ? [`serviceInstallMessage=${serviceStatus.serviceInstall.message.trim()}`]
        : []),
      `database=${dbCheck.detail}`,
      ...(latestFailure ? [`lastFailure=${latestFailure.code}: ${latestFailure.message}${latestFailure.detail ? ` (${latestFailure.detail})` : ""}`] : []),
    ];

    // Service state alone cannot identify a socket owner. In particular, the
    // Windows supervisor can remain running while another process owns the
    // per-user pipe. Only a successful ADE ping establishes endpoint identity.
    const endpointOwnedByOwnService = socketReachable && endpointHealthy;

    let state: ProjectRecoveryDiagnosis["state"];
    let code: AdeRecoveryErrorCode;
    if (free < GIB) {
      state = "disk_full";
      code = "disk_full";
    } else if (
      actionableFailure
      && actionableFailure.code === "socket_owned_by_other"
      && endpointOwnedByOwnService
    ) {
      // A recorded "another copy of ADE owns the endpoint" cannot be true while
      // this machine's own service is running. What it describes is a brain
      // that is up and not answering, which is the crash loop its own count
      // already tells us about.
      state = "brain_crash_looping";
      code = "brain_crash_looping";
    } else if (actionableFailure) {
      state = stateForCode(actionableFailure.code);
      code = actionableFailure.code;
    } else if (dbCheck.healthy === false) {
      state = "db_repair_needed";
      code = "db_integrity";
    } else if (endpointHealthy) {
      state = "healthy";
      code = "unknown";
    } else if (brainStarting) {
      // Ahead of the owner, crash-loop and stale-socket branches: a brain that
      // the installer just started (or reported as still starting) and that
      // launchd/the supervisor shows running is booting, not broken. Repair
      // here would only kill it and start its clock over, and a socket it has
      // bound but cannot answer on yet is this brain's, not a stranger's.
      state = "brain_starting";
      code = "unknown";
    } else if (endpointOwnedByOwnService) {
      // Reachable, own service running, and it did not answer `ping`: a brain
      // that is up and not working. Saying "another copy of ADE is open" would
      // send the person to quit a copy that is not there, on the one screen
      // that offers no repair.
      state = "brain_crash_looping";
      code = "brain_crash_looping";
    } else if (socketReachable) {
      state = "socket_owned_by_other";
      code = "socket_owned_by_other";
    } else if (isBackgroundItemBlocked(serviceStatus)) {
      // Ahead of every repairable state: macOS will not start the brain until
      // the person turns ADE back on under Login Items, and a repair that
      // reinstalls the agent only reruns the install that just failed.
      state = "background_blocked";
      code = "background_item_blocked";
    } else if (serviceStatus.serviceHealth.installed === false) {
      state = "brain_not_installed";
      code = "brain_not_installed";
    } else if (latestFailure?.code === "brain_crash_looping" || (latestFailure?.count ?? 0) >= 3) {
      state = "brain_crash_looping";
      code = "brain_crash_looping";
    } else if (this.socketExists(this.socketPath)) {
      state = "socket_stale_no_owner";
      code = "socket_stale_no_owner";
    } else if (serviceStatus.serviceHealth.installed === true && serviceStatus.serviceHealth.running === false) {
      // Installed and stopped with no crash on record. This used to read as
      // "keeps stopping", which sent people hunting for a crash that never
      // happened — the brain simply never started.
      state = "brain_not_running";
      code = "brain_not_running";
    } else {
      state = "unknown_failure";
      code = "unknown";
    }

    if (state !== "healthy" && state !== "brain_starting") {
      try {
        this.deps.onTerminalDiagnosis?.({ code, projectRoot: normalizedRoot });
      } catch {
        // A listener must never cost the user their diagnosis.
      }
    }

    const required = RECOMMENDED_FREE_BYTES(dbSize);
    return {
      state,
      code,
      ...diagnosisCopy(state),
      ...(state === "disk_full" || state === "insufficient_headroom"
        ? { requiresFreeSpaceBytes: required, freeBytes: free }
        : {}),
      ...(latestFailure ? { lastFailure: latestFailure } : {}),
      technicalDetail: technicalParts.join("\n"),
    };
  }

  async repair(
    projectRoot: string,
    opts: { onStep?: (step: RepairStepResult) => void } = {},
  ): Promise<ProjectRepairReport> {
    // Held across the whole run so a renderer-triggered `restartBrain()`
    // cannot reinstall the brain while the steps below own the database.
    this.repairInFlight = true;
    try {
      // A restart that started before the flag was set is not covered by it:
      // let its install finish before repair stops the service and takes the
      // database. Never fails repair — this is the user's last resort, so the
      // wait is bounded and repair proceeds regardless of how the restart ends.
      // Repair's own stop_service step is what actually guarantees exclusivity;
      // this wait only avoids racing an install that is already underway.
      if (this.restartInFlight) {
        await Promise.race([
          this.restartInFlight,
          new Promise<void>((resolve) => setTimeout(resolve, BRAIN_RESTART_TIMEOUT_MS)),
        ]);
      }
      return await this.runRepair(projectRoot, opts);
    } finally {
      this.repairInFlight = false;
    }
  }

  private async runRepair(
    projectRoot: string,
    opts: { onStep?: (step: RepairStepResult) => void },
  ): Promise<ProjectRepairReport> {
    const normalizedRoot = path.resolve(projectRoot);
    // Repair opens the database, which would create an empty replacement for
    // data that is only missing (or recreate a folder that is gone). The
    // recovery screen offers restore instead.
    const projectFolderPresent = fs.existsSync(normalizedRoot);
    if (!projectFolderPresent || isLocalProjectDataMissing(normalizedRoot)) {
      return {
        ok: false,
        steps: [],
        dbHealthy: null,
        chatsTotal: null,
        chatsNeedingAttention: null,
        filesRemoved: 0,
        failureCode: "project_data_missing",
        nextAction: projectFolderPresent
          ? `This project's ${BRAND.NAME} data is missing. Restore it from the Trash or start fresh instead.`
          : PROJECT_FOLDER_MISSING_COPY.refusal,
      };
    }
    const dbPath = path.join(currentProjectAdeDir(normalizedRoot), "ade.db");
    const steps: RepairStepResult[] = [];
    let dbHealthy: boolean | null = null;
    let chatsTotal: number | null = null;
    let chatsNeedingAttention: number | null = null;
    let serviceMayBeUninstalled = false;

    const addStep = (id: RepairStepId, status: RepairStepResult["status"], detail?: string): void => {
      const step = { id, label: STEP_LABELS[id], status, ...(detail ? { detail } : {}) };
      steps.push(step);
      opts.onStep?.(step);
    };
    const fail = async (
      id: RepairStepId,
      failureCode: AdeRecoveryErrorCode,
      nextAction: string,
      detail: string,
    ): Promise<ProjectRepairReport> => {
      if (serviceMayBeUninstalled) {
        await this.deps.connectionPool.installServiceBestEffort();
        serviceMayBeUninstalled = false;
      }
      addStep(id, "failed", detail);
      for (const skippedId of STEP_ORDER.slice(STEP_ORDER.indexOf(id) + 1)) {
        addStep(skippedId, "skipped", "Not run because an earlier step needs attention.");
      }
      return {
        ok: false,
        steps,
        dbHealthy,
        chatsTotal,
        chatsNeedingAttention,
        filesRemoved: 0,
        failureCode,
        nextAction,
      };
    };

    let storage: { free: number; dbSize: number };
    try {
      storage = await this.storage(normalizedRoot);
    } catch (error) {
      return fail("check_space", "unknown", `${BRAND.NAME} couldn't check the free space on this computer. Make sure the project folder is still there, then try again.`, errorMessage(error));
    }
    const requiredSpace = REPAIR_MIN_FREE_BYTES(storage.dbSize);
    if (storage.free < requiredSpace) {
      return fail(
        "check_space",
        storage.free < GIB ? "disk_full" : "insufficient_headroom",
        `Free up about ${humanGb(requiredSpace - storage.free)} on this computer, then try again.`,
        `Available ${storage.free} bytes; repair requires ${requiredSpace} bytes.`,
      );
    }
    addStep("check_space", "ok", `${humanGb(storage.free)} available.`);

    const socketReachable = await this.probeSocket(this.socketPath, 750);
    if (socketReachable) {
      let isAdeEndpoint = false;
      try {
        isAdeEndpoint = await this.pingEndpoint(this.socketPath, 1_500);
      } catch (error) {
        return fail("stop_service", "unknown", `Quit any other copy of ${BRAND.NAME}, then try again.`, errorMessage(error));
      }
      // A failed identity check used to end repair here. But `ping` is also
      // what a brain that is wedged or crash-looping cannot answer, and the
      // only lever repair has over the endpoint is this machine's own service
      // — so refusing to stop on a failed ping stranded exactly the brain
      // repair exists to clear, behind a screen that offers no repair and
      // says to quit a copy of ADE that is not there. When the machine's own
      // service is the plausible owner, stop it and let the release check
      // below decide: an endpoint that survives that is genuinely someone
      // else's.
      // Read probe-first: whether the service owns this endpoint decides if repair stops it.
      const serviceCouldOwnEndpoint = this.serviceOwnsEndpoint(
        await this.deps.connectionPool.getStatusAfterServiceProbe(),
      );
      if (!isAdeEndpoint && !serviceCouldOwnEndpoint) {
        return fail(
          "stop_service",
          "socket_owned_by_other",
          `Quit any other copy of ${BRAND.NAME}, then try again.`,
          `The machine endpoint is owned by a process that did not identify itself as ${BRAND.NAME}.`,
        );
      }
      let stopped = false;
      try {
        serviceMayBeUninstalled = true;
        await this.stopService();
        stopped = await this.waitForSocketState(this.socketPath, false, 10_000);
      } catch (error) {
        return fail("stop_service", "brain_crash_looping", RESTART_AND_RETRY, errorMessage(error));
      }
      if (!stopped) {
        return fail(
          "stop_service",
          "socket_owned_by_other",
          `Quit any other copy of ${BRAND.NAME}, then try again.`,
          isAdeEndpoint
            ? `${BRAND.NAME} could not verify exclusive access to the project data.`
            : `The machine endpoint did not identify itself as ${BRAND.NAME}, and stopping ${BRAND.NAME}'s background service did not release it.`,
        );
      }
      addStep(
        "stop_service",
        "ok",
        isAdeEndpoint
          ? "The previous background service stopped."
          : `${BRAND.NAME}'s background service stopped and released the endpoint.`,
      );
    } else {
      addStep("stop_service", "ok", "No running background service was found.");
    }

    let dbCheck: QuickCheckResult;
    try {
      dbCheck = await this.quickCheck(dbPath);
    } catch (error) {
      return fail(
        "validate_database",
        "db_integrity",
        `This project's ${BRAND.NAME} data is damaged. Your code is fine. Send a report so we can help.`,
        errorMessage(error),
      );
    }
    dbHealthy = dbCheck.healthy;
    if (dbCheck.healthy === false) {
      return fail(
        "validate_database",
        "db_integrity",
        `This project's ${BRAND.NAME} data is damaged. Your code is fine. Send a report so we can help.`,
        dbCheck.detail,
      );
    }
    addStep("validate_database", "ok", dbCheck.detail);

    try {
      const db = await this.openDatabase(dbPath, this.deps.logger);
      db.close();
      dbHealthy = true;
      addStep("resolve_migrations", "ok", "Interrupted saves were finished safely.");
    } catch (error) {
      const classified = this.classifyOpenError(error, { path: dbPath });
      const failureCode = classified === "unknown" ? "unknown" : classified;
      const nextAction = classified === "migration_unknown_state"
        ? `${BRAND.NAME} found data it doesn't recognize from an interrupted save. Nothing was deleted. Send a report so we can help.`
        : classified === "disk_full" || classified === "insufficient_headroom"
          ? "Free up more space on this computer, then try again."
          : "Nothing was deleted. Send a report so we can help.";
      return fail("resolve_migrations", failureCode, nextAction, errorMessage(error));
    }

    const restart = await this.restartServiceAndWait(false);
    serviceMayBeUninstalled = restart.ok;
    if (!restart.ok && restart.reason === "background_blocked") {
      return fail("restart_service", "background_item_blocked", BACKGROUND_BLOCKED_NEXT_ACTION, restart.detail);
    }
    if (!restart.ok && restart.reason !== "ping_error") {
      return restart.reason === "unreachable"
        ? fail(
          "restart_service",
          "brain_crash_looping",
          RESTART_AND_RETRY,
          `The background service did not become reachable within ${Math.round(BRAIN_RESTART_TIMEOUT_MS / 1_000)} seconds.`,
        )
        : fail("restart_service", "brain_not_installed", RESTART_AND_RETRY, restart.detail);
    }
    addStep("restart_service", "ok", "The background service restarted.");

    if (!restart.ok) {
      return fail("verify_endpoint", "brain_crash_looping", RESTART_AND_RETRY, restart.detail);
    }
    addStep("verify_endpoint", "ok", "The background service answered.");

    try {
      await this.deps.connectionPool.ensureProject(normalizedRoot);
      await this.deps.connectionPool.callActionForRoot(normalizedRoot, {
        domain: "lane",
        action: "list",
        args: { includeArchived: false, includeStatus: false },
      });
      addStep("verify_project_rpc", "ok", `${BRAND.NAME} opened this project's data.`);
    } catch (error) {
      return fail("verify_project_rpc", "unknown", "Choose Try again to open the project again.", errorMessage(error));
    }

    try {
      const counts = await this.readChatCounts(normalizedRoot);
      chatsTotal = counts.total;
      chatsNeedingAttention = counts.needingAttention;
      addStep("reconcile_chats", "ok", `${counts.total} chats checked; ${counts.needingAttention} need attention.`);
    } catch (error) {
      return fail("reconcile_chats", "unknown", `Open ${BRAND.NAME} again. Your chats were not deleted.`, errorMessage(error));
    }

    await this.clearFailureReports(normalizedRoot);
    return {
      ok: true,
      steps,
      dbHealthy,
      chatsTotal,
      chatsNeedingAttention,
      filesRemoved: 0,
    };
  }
}

export function createProjectRecoveryService(deps: ProjectRecoveryServiceDeps): ProjectRecoveryService {
  return new ProjectRecoveryService(deps);
}

/**
 * The Repair button's brain restart, with its one coarse analytics fact.
 * Every Repair (the banner's and the quit prompt's) goes through here, so each
 * is counted. The 1 h dedupe bounds a frustrated click-loop to ≤24 events/day.
 */
export async function restartBrainForRepair(
  service: Pick<ProjectRecoveryService, "restartBrain">,
  analytics: Pick<ProductAnalyticsService, "capture"> | null | undefined,
): Promise<void> {
  const capture = (outcome: "completed" | "failed") => {
    analytics?.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "brain_repair", outcome },
      projectId: null,
      dedupeKey: `brain_repair:${outcome}`,
      minimumIntervalMs: 60 * 60 * 1_000,
    });
  };
  try {
    await service.restartBrain();
  } catch (error) {
    capture("failed");
    throw error;
  }
  capture("completed");
}
