import { captureWorkerFailure } from "../../sentry/workerFailures";
import type { ProviderCompactionSettings } from "../../../shared/compactionSettings";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Logger } from "../logging/logger";
import { pathKey } from "../shared/pathCompare";
import { terminateChildProcessTree } from "../shared/utils";
import {
  PI_SDK_CREDENTIAL_SETTLE_MS,
  PI_SDK_PROTOCOL_VERSION,
  parsePiSdkWorkerResponse,
  parsePiSdkWorkerRequest,
  piSdkSignInRefusalFromDetail,
  validatePiSdkWorkerRequest,
  validatePiSdkWorkerResult,
  type JsonValue,
  type PiSdkAccount,
  type PiSdkCompactPayload,
  type PiSdkContextUsage,
  type PiSdkForkPayload,
  type PiSdkForkResult,
  type PiSdkModelRef,
  type PiSdkPackageLocation,
  type PiSdkPromptPayload,
  type PiSdkImage,
  type PiSdkLoginPayload,
  type PiSdkReady,
  type PiSdkRewindPayload,
  type PiSdkRewindPoint,
  type PiSdkRewindResult,
  type PiSdkUiNoticePayload,
  type PiSdkUiRequestPayload,
  type PiSdkUiResponsePayload,
  type PiSdkWorkerInit,
  type PiSdkWorkerRequest,
} from "./piSdkProtocol";
import { buildPiWorkerEnvironment, type PiWorkerActivityScope } from "./piSdkEnvironment";
import { pinnedToolSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { startSdkWorker } from "./sdkWorkerProcess";
import { notePiSignInRefused } from "../ai/piSignInRefusals";

export type PiSdkBridge = {
  onEvent: ((event: JsonValue) => void) | null;
  onLifecycle: ((event: string, requestId?: string, detail?: JsonValue) => void) | null;
  onError: ((error: Error, operation?: string, requestId?: string) => void) | null;
  onReady: ((ready: PiSdkReady) => void) | null;
  /**
   * The worker is blocked on a human answer. Reply with `respondToUi`.
   *
   * When no handler is installed the pool answers `ok: false` immediately, so
   * an unattended worker fails closed instead of hanging a turn.
   */
  onUiRequest: ((requestId: string, payload: PiSdkUiRequestPayload) => void) | null;
  onUiNotice: ((payload: PiSdkUiNoticePayload) => void) | null;
  /** The worker settled a request itself; drop the card raised for it. */
  onUiCancel: ((requestId: string) => void) | null;
};

type PiSdkRequestType = PiSdkWorkerRequest["type"];
type PiSdkRequestPayload<K extends PiSdkRequestType> =
  Extract<PiSdkWorkerRequest, { type: K }> extends { payload?: infer P } ? P : never;
type PiSdkRequestArgs<K extends PiSdkRequestType> = K extends
  | "init"
  | "send"
  | "steer"
  | "follow_up"
  | "set_model"
  | "set_thinking"
  | "login"
  | "ui_response"
  | "fork"
  | "rewind"
  ? [payload: PiSdkRequestPayload<K>]
  : K extends "compact" | "abort"
    ? [payload?: PiSdkRequestPayload<K>]
    : [];
type PiSdkRequestResult<K extends PiSdkRequestType> = K extends "init" | "set_model" | "set_thinking"
  ? PiSdkReady
  : K extends "models"
    ? JsonValue[]
    : K extends "auth"
      ? JsonValue
    : K extends "context_usage"
      ? PiSdkContextUsage | null
    : K extends "fork"
      ? PiSdkForkResult
    : K extends "rewind_points"
      ? PiSdkRewindPoint[]
    : K extends "rewind"
      ? PiSdkRewindResult
    : JsonValue | undefined;

export type PiSdkPooled = {
  process: ChildProcess;
  bridge: PiSdkBridge;
  ready: PiSdkReady | null;
  sessionFile: string | null;
  sessionId: string | null;
  currentModel: JsonValue | null;
  account: PiSdkAccount | null;
  version: string | null;
  availableModels: JsonValue[];
  request: <K extends PiSdkRequestType>(type: K, ...args: PiSdkRequestArgs<K>) => Promise<PiSdkRequestResult<K>>;
  sendPrompt: (payload: PiSdkPromptPayload) => Promise<unknown>;
  steer: (prompt: string, images?: PiSdkImage[]) => Promise<unknown>;
  followUp: (prompt: string, images?: PiSdkImage[]) => Promise<unknown>;
  /**
   * `clearQueue`: also drop the steers Pi still holds, which its `abort()`
   * keeps; `clearedSteers` says how many it dropped.
   */
  abort: (options?: { clearQueue?: boolean }) => Promise<{ clearedSteers: number }>;
  setModel: (modelRef: PiSdkModelRef) => Promise<PiSdkReady>;
  /** Null resets this session to Pi's default level without writing Pi's settings. */
  setThinking: (thinkingLevel: string | null) => Promise<PiSdkReady>;
  compact: (payload?: PiSdkCompactPayload) => Promise<unknown>;
  /** Pi's live context reading, or null when Pi has none (after a compaction, or no known window). */
  getContextUsage: () => Promise<PiSdkContextUsage | null>;
  requestModels: () => Promise<JsonValue[]>;
  requestAuth: () => Promise<JsonValue>;
  /**
   * Run Pi's native sign-in for one provider. Deliberately untimed: a device
   * code flow legitimately takes minutes. Use `cancelLogin` to stop it.
   */
  login: (payload: PiSdkLoginPayload) => Promise<JsonValue | undefined>;
  cancelLogin: () => void;
  /**
   * Copy a native Pi session's history into a new session file in this
   * worker's cwd and session store, cut at `entryId` or, when omitted, at the
   * source's last finished turn. Reads the source without writing it, so the
   * source may be live and mid-turn in another worker. Works on any
   * initialized worker, including an `inventoryOnly` one; this worker's own
   * session is untouched. Open the result by acquiring a worker with
   * `session: { sessionFile, sessionId }` (and `readOnly: true` for a side
   * chat).
   */
  fork: (payload: PiSdkForkPayload) => Promise<PiSdkForkResult>;
  /** The prompts on the live session's active branch, root first (`rewind`'s points). */
  rewindPoints: () => Promise<PiSdkRewindPoint[]>;
  /** Move the live session back to just before one of `rewindPoints`, in place. Between turns only. */
  rewind: (payload: PiSdkRewindPayload) => Promise<PiSdkRewindResult>;
  /** Answer a `onUiRequest`. Fire-and-forget; the worker owns the waiter. */
  respondToUi: (requestId: string, response: PiSdkUiResponsePayload) => void;
  dispose: () => void;
  /** Resolves only after the worker process has actually exited. */
  waitForExit: () => Promise<void>;
};

export type AcquirePiSdkConnectionArgs = PiSdkPackageLocation & {
  /** Stable for the lifetime of the ADE chat session. */
  poolKey: string;
  cwd: string;
  agentDir: string;
  sessionRoot?: string | null;
  sessionStorageDir?: string | null;
  modelRef?: PiSdkModelRef | null;
  thinkingLevel?: string | null;
  systemPrompt?: string | null;
  skillsEnv?: Record<string, string>;
  inventoryOnly?: boolean;
  session?: PiSdkWorkerInit["session"];
  tools?: string[];
  noTools?: PiSdkWorkerInit["noTools"];
  extensions?: boolean;
  compaction?: ProviderCompactionSettings;
  cacheWarming?: PiSdkWorkerInit["cacheWarming"];
  askUserTool?: boolean;
  approvalTools?: string[];
  /** Tools that cannot change the workspace only; see `PiSdkWorkerInit.readOnly`. */
  readOnly?: boolean;
  /** Pi's MCP support for this session; see `PiSdkWorkerInit.mcp`. Carries registry secrets: IPC only. */
  mcp?: PiSdkWorkerInit["mcp"];
  /** Usually process.env; never put auth.json or API keys in this payload. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Passed only when this chat can run the session-scoped ADE activity command. */
  activityScope?: PiWorkerActivityScope | null;
  logger?: Logger;
};

type PendingRpc = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  type: PiSdkWorkerRequest["type"];
  timer: NodeJS.Timeout | null;
};

type PoolEntry = {
  ref: number;
  generation: number;
  pooled: PiSdkPooled;
  activityScope: PiWorkerActivityScope | null;
};

let generationCounter = 0;
const pools = new Map<string, PoolEntry>();
/**
 * Every worker that reached the pool, by generation, until it exits. A holder
 * whose worker already left the pool (it failed, or a newer generation
 * replaced it) still waits for that worker's exit on release.
 */
const workersByGeneration = new Map<number, PiSdkPooled>();
const pendingInits = new Map<string, Promise<PiSdkPooled>>();
const departingWorkers = new Map<string, Promise<void>>();
const STALE_INIT_RETRY_LIMIT = 2;
const DISPOSE_GRACE_MS = 1_500;
/**
 * The latest a stopped worker is killed: the grace, or, once it says Pi is
 * saving credentials, that wait plus the grace. Waits on its exit use this.
 */
export const PI_SDK_WORKER_EXIT_BOUND_MS = PI_SDK_CREDENTIAL_SETTLE_MS + DISPOSE_GRACE_MS;
/**
 * How long a shutdown waits for stopped workers still saving Pi credentials
 * (`waitForPiSdkCredentialWrites`). It fits inside the brain's 3 s Windows
 * quit budget (`LOCAL_RUNTIME_QUIT_BRAIN_BUDGET_MS`) with room for the rest
 * of its teardown.
 */
export const PI_SDK_SHUTDOWN_CREDENTIAL_WAIT_MS = 2_000;
/** How long after its stop a worker has to say it is saving credentials before a shutdown stops waiting on it. */
const SETTLING_NOTICE_MS = 400;

type StoppingWorker = {
  stopRequestedAt: number;
  settling: boolean;
  /** Set by the first shutdown wait on this worker; no later wait goes past it. */
  waitDeadline?: number;
  /** Resolves when the worker reports `settling_credentials`. */
  settlingNotice: Promise<void>;
  noteSettling: () => void;
};
/** Workers asked to stop that have not exited yet. */
const stoppingWorkers = new Map<PiSdkPooled, StoppingWorker>();

function createStoppingWorker(): StoppingWorker {
  let resolveNotice: () => void = () => {};
  const state: StoppingWorker = {
    stopRequestedAt: Date.now(),
    settling: false,
    settlingNotice: new Promise<void>((resolve) => { resolveNotice = resolve; }),
    noteSettling: () => {
      state.settling = true;
      resolveNotice();
    },
  };
  return state;
}

/**
 * Shutdown's wait for Pi credential writes (an OAuth refresh may already have
 * spent the old single-use refresh token). Waits for every stopped worker that
 * reported `settling_credentials` to exit, and for one that has not reported
 * yet, until {@link SETTLING_NOTICE_MS} after its stop or its exit. All of it
 * within `timeoutMs`. Returns at once when no stopped worker is still running,
 * so a quit with nothing pending is not held. Never rejects.
 *
 * Callers stop the workers first (release every connection); on Windows a
 * worker dies with its parent, so the parent must not exit before this.
 */
export async function waitForPiSdkCredentialWrites(timeoutMs: number = PI_SDK_SHUTDOWN_CREDENTIAL_WAIT_MS): Promise<void> {
  const now = Date.now();
  const stopping = [...stoppingWorkers].filter(([worker]) => isAlive(worker));
  if (!stopping.length) return;
  const timers: NodeJS.Timeout[] = [];
  const after = (ms: number): Promise<void> => new Promise((resolve) => { timers.push(setTimeout(resolve, Math.max(0, ms))); });
  try {
    await Promise.all(stopping.map(([worker, state]) => {
      // One budget per worker, however many project runtimes shut down in turn.
      state.waitDeadline ??= now + timeoutMs;
      if (state.waitDeadline <= now) return undefined;
      const exit = worker.waitForExit();
      const settlingOrNot = state.settling
        ? Promise.resolve(true)
        : Promise.race([
          state.settlingNotice.then(() => true),
          after(state.stopRequestedAt + SETTLING_NOTICE_MS - now).then(() => false),
        ]);
      return Promise.race([exit, after(state.waitDeadline - now), settlingOrNot.then((settling) => (settling ? exit : undefined))]);
    }));
  } finally {
    for (const timer of timers) clearTimeout(timer);
  }
}
/**
 * How long each request may take, and whether missing that deadline means the
 * worker is wedged (`fatal`: the connection is torn down) or only that this one
 * answer is late (the caller just gets the rejection).
 */
const REQUEST_TIMEOUTS: Partial<Record<PiSdkRequestType, { ms: number; fatal: boolean }>> = {
  init: { ms: 30_000, fatal: true },
  models: { ms: 30_000, fatal: true },
  auth: { ms: 15_000, fatal: true },
  // A best-effort meter sample; a slow one must not cost the chat its worker.
  context_usage: { ms: 2_000, fatal: false },
  set_model: { ms: 30_000, fatal: true },
  set_thinking: { ms: 15_000, fatal: true },
  abort: { ms: 10_000, fatal: true },
  // Local file work only. A failed or slow fork must not cost the worker it ran on.
  fork: { ms: 30_000, fatal: false },
  rewind_points: { ms: 15_000, fatal: false },
  // Pi's own tree navigation without a summary: a leaf move and one appended entry.
  rewind: { ms: 30_000, fatal: false },
};
const moduleDir = typeof __dirname === "string" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

function resolveWorkerPath(): string {
  const candidates = [
    path.join(moduleDir, "piSdkWorker.cjs"),
    path.join(process.cwd(), "dist", "main", "piSdkWorker.cjs"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

function isAlive(pooled: PiSdkPooled): boolean {
  return pooled.process.exitCode == null && !pooled.process.killed && pooled.process.connected !== false;
}

export function isPiSdkPooledAlive(pooled: PiSdkPooled): boolean {
  return isAlive(pooled);
}

function workerError(operation: string, message: string, detail?: JsonValue): Error {
  const error = new Error(`Pi SDK ${operation} failed: ${message || "unknown error"}`) as Error & { piSdkDetail?: JsonValue };
  if (detail !== undefined) error.piSdkDetail = detail;
  return error;
}

function applyReady(pooled: PiSdkPooled, value: PiSdkReady): void {
  pooled.ready = value;
  pooled.sessionFile = value.sessionFile;
  pooled.sessionId = value.sessionId;
  pooled.currentModel = value.currentModel;
  pooled.account = value.account ?? null;
  pooled.version = value.version;
  pooled.availableModels = value.availableModels;
}

function normalizedActivityScope(scope: PiWorkerActivityScope | null | undefined): PiWorkerActivityScope | null {
  if (!scope) return null;
  return {
    cliPath: pathKey(scope.cliPath),
    chatSessionId: scope.chatSessionId,
    ...(scope.runtimeSocketPath ? { runtimeSocketPath: pathKey(scope.runtimeSocketPath) } : {}),
  };
}

function sameActivityScope(
  left: PiWorkerActivityScope | null | undefined,
  right: PiWorkerActivityScope | null | undefined,
): boolean {
  const normalizedLeft = normalizedActivityScope(left);
  const normalizedRight = normalizedActivityScope(right);
  return normalizedLeft?.cliPath === normalizedRight?.cliPath
    && normalizedLeft?.chatSessionId === normalizedRight?.chatSessionId
    && normalizedLeft?.runtimeSocketPath === normalizedRight?.runtimeSocketPath;
}

function disposePiSdkPoolEntry(poolKey: string, entry: PoolEntry): Promise<void> {
  if (pools.get(poolKey) === entry) pools.delete(poolKey);
  const departing = departingWorkers.get(poolKey);
  if (departing) return departing;
  entry.pooled.dispose();
  const exit = entry.pooled.waitForExit().finally(() => {
    if (departingWorkers.get(poolKey) === exit) departingWorkers.delete(poolKey);
  });
  departingWorkers.set(poolKey, exit);
  return exit;
}

async function waitForDepartingPiSdkWorker(poolKey: string): Promise<void> {
  await departingWorkers.get(poolKey);
}

export async function acquirePiSdkConnection(
  args: AcquirePiSdkConnectionArgs,
): Promise<{ pooled: PiSdkPooled; generation: number }> {
  if (!args.poolKey.trim()) throw new Error("Pi SDK poolKey must be non-empty.");
  for (let retries = 0; ; retries += 1) {
    const existing = pools.get(args.poolKey);
    if (existing && isAlive(existing.pooled)) {
      if (sameActivityScope(existing.activityScope, args.activityScope)) {
        existing.ref += 1;
        return { pooled: existing.pooled, generation: existing.generation };
      }
      await disposePiSdkPoolEntry(args.poolKey, existing);
    }
    if (existing && !isAlive(existing.pooled)) {
      await disposePiSdkPoolEntry(args.poolKey, existing);
    }
    await waitForDepartingPiSdkWorker(args.poolKey);

    let owner = false;
    let init = pendingInits.get(args.poolKey);
    if (!init) {
      owner = true;
      init = createPiSdkConnection(args).finally(() => pendingInits.delete(args.poolKey));
      pendingInits.set(args.poolKey, init);
    }
    const pooled = await init;
    const entry = pools.get(args.poolKey);
    if (!entry || entry.pooled !== pooled || !isAlive(pooled)
      || !sameActivityScope(entry.activityScope, args.activityScope)) {
      if (owner) throw new Error("Pi SDK worker was disposed during initialization.");
      if (retries >= STALE_INIT_RETRY_LIMIT) throw new Error("Pi SDK worker initialization did not settle after retries.");
      continue;
    }
    if (!owner) entry.ref += 1;
    return { pooled: entry.pooled, generation: entry.generation };
  }
}

export const acquirePiSdkWorker = acquirePiSdkConnection;

function createPiSdkConnection(args: AcquirePiSdkConnectionArgs): Promise<PiSdkPooled> {
  const initPayload: PiSdkWorkerInit = {
    protocolVersion: PI_SDK_PROTOCOL_VERSION,
    ...(args.packageDir ? { packageDir: args.packageDir } : {}),
    ...(args.packageRoot ? { packageRoot: args.packageRoot } : {}),
    ...(args.packageEntry ? { packageEntry: args.packageEntry } : {}),
    cwd: args.cwd,
    agentDir: args.agentDir,
    sessionRoot: args.sessionRoot ?? null,
    sessionStorageDir: args.sessionStorageDir ?? null,
    modelRef: args.modelRef ?? null,
    thinkingLevel: args.thinkingLevel ?? null,
    systemPrompt: args.systemPrompt ?? null,
    ...(args.skillsEnv ? { skillsEnv: args.skillsEnv } : {}),
    ...(args.inventoryOnly ? { inventoryOnly: true } : {}),
    ...(args.session ? { session: args.session } : {}),
    ...(args.tools ? { tools: args.tools } : {}),
    ...(args.noTools ? { noTools: args.noTools } : {}),
    ...(args.extensions ? { extensions: true } : {}),
    ...(args.compaction ? { compaction: args.compaction } : {}),
    ...(args.cacheWarming ? { cacheWarming: args.cacheWarming } : {}),
    ...(args.askUserTool ? { askUserTool: true } : {}),
    ...(args.approvalTools?.length ? { approvalTools: args.approvalTools } : {}),
    ...(args.readOnly ? { readOnly: true } : {}),
    ...(args.mcp ? { mcp: args.mcp } : {}),
  };
  const initMessage: PiSdkWorkerRequest = { protocolVersion: PI_SDK_PROTOCOL_VERSION, type: "init", requestId: randomUUID(), payload: initPayload };
  const validationError = validatePiSdkWorkerRequest(initMessage);
  if (validationError) return Promise.reject(new Error(validationError));

  const child = startSdkWorker({
    worker: "pi",
    workerPath: resolveWorkerPath,
    argv: [],
    cwd: args.cwd,
    // Environment inheritance preserves Pi's normal provider credential
    // resolution. Credentials themselves never cross the ADE IPC payload.
    // Enforce the Pi environment boundary at the process boundary as well as
    // at production call sites. Tests and future inventory callers cannot
    // accidentally inherit ADE capability/session variables.
    // ADE's pinned Pi never checks for its own update; the worker's env is an
    // allowlist, so the switch is added after it.
    env: { ...buildPiWorkerEnvironment(args.baseEnv ?? process.env, args.agentDir, args.activityScope), ...pinnedToolSelfUpdateEnv("pi") },
  });
  const pending = new Map<string, PendingRpc>();
  let disposeTimer: NodeJS.Timeout | null = null;
  let killTimer: NodeJS.Timeout | null = null;
  let disposing = false;
  let lastStderr = "";
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const bridge: PiSdkBridge = { onEvent: null, onLifecycle: null, onError: null, onReady: null, onUiRequest: null, onUiNotice: null, onUiCancel: null };
  let terminalFailure: ((error: Error) => void) | null = null;

  const ipcClosed = (): Error => new Error("Pi SDK worker IPC channel is closed.");
  const normalizeError = (error: unknown): Error => error instanceof Error ? error : new Error(String(error));
  const rememberStderr = (chunk: unknown): void => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (text.trim()) lastStderr = `${lastStderr}\n${text.trim()}`.slice(-4_000);
  };
  const exitedError = (code: number | null, signal: NodeJS.Signals | null): Error => {
    const detail = lastStderr.trim().replace(/\s+/g, " ");
    return new Error(`Pi SDK worker exited (${code ?? signal ?? "unknown"}).${detail ? ` ${detail}` : ""}`);
  };
  const send = (message: PiSdkWorkerRequest, onError?: (error: Error) => void): boolean => {
    if (child.exitCode != null || child.killed || child.connected === false) {
      onError?.(ipcClosed());
      return false;
    }
    try {
      child.send(message, (error) => { if (error) onError?.(normalizeError(error)); });
      return true;
    } catch (error) {
      onError?.(normalizeError(error));
      return false;
    }
  };
  const clearPendingTimer = (waiter: PendingRpc): void => {
    if (!waiter.timer) return;
    clearTimeout(waiter.timer);
    waiter.timer = null;
  };
  const rejectPending = (error: Error): void => {
    for (const waiter of pending.values()) {
      clearPendingTimer(waiter);
      waiter.reject(error);
    }
    pending.clear();
  };
  const removeFromPools = (): void => {
    for (const [key, entry] of pools) if (entry.pooled === pooled) pools.delete(key);
  };
  const escalate = (): void => {
    if (child.exitCode != null || child.killed) return;
    killTimer = terminateChildProcessTree(child, killTimer);
  };
  let credentialGraceExtended = false;
  let stopRequested = false;
  /**
   * Every stop (release, restart, quit, a wedged worker) asks the worker to
   * dispose and kills it after the grace. One that reports Pi saving
   * credentials gets the longer bound instead (`settling_credentials`). Only
   * the first stop arms the kill, so a later one cannot shorten that bound.
   */
  const stopWorker = (): void => {
    if (stopRequested) return;
    stopRequested = true;
    if (child.exitCode == null && !child.killed) stoppingWorkers.set(worker, createStoppingWorker());
    if (!send({ protocolVersion: PI_SDK_PROTOCOL_VERSION, type: "dispose", requestId: randomUUID() })) {
      escalate();
      return;
    }
    disposeTimer = setTimeout(escalate, DISPOSE_GRACE_MS);
    disposeTimer.unref();
  };
  const worker: PiSdkPooled = {
    process: child,
    bridge,
    ready: null,
    sessionFile: null,
    sessionId: null,
    currentModel: null,
    account: null,
    version: null,
    availableModels: [],
    request: <K extends PiSdkRequestType>(type: K, ...args: PiSdkRequestArgs<K>) => {
      const requestId = randomUUID();
      const payload = args[0];
      return new Promise<PiSdkRequestResult<K>>((resolve, reject) => {
        const waiter: PendingRpc = {
          resolve: (value) => resolve(value as PiSdkRequestResult<K>),
          reject,
          type,
          timer: null,
        };
        pending.set(requestId, waiter);
        const timeout = REQUEST_TIMEOUTS[type];
        if (timeout) {
          waiter.timer = setTimeout(() => {
            if (pending.get(requestId) !== waiter) return;
            pending.delete(requestId);
            const error = new Error(`Pi SDK ${type} request timed out after ${timeout.ms}ms.`);
            clearPendingTimer(waiter);
            waiter.reject(error);
            if (timeout.fatal) terminalFailure?.(error);
          }, timeout.ms);
          waiter.timer.unref();
        }
        const message = { protocolVersion: PI_SDK_PROTOCOL_VERSION, type, requestId, ...(payload === undefined ? {} : { payload }) } as PiSdkWorkerRequest;
        const sent = send(message, (error) => {
          const waiter = pending.get(requestId);
          if (!waiter) return;
          pending.delete(requestId);
          clearPendingTimer(waiter);
          waiter.reject(error);
        });
        if (!sent && pending.delete(requestId)) {
          clearPendingTimer(waiter);
          reject(ipcClosed());
        }
      });
    },
    sendPrompt: (payload) => worker.request("send", payload),
    steer: (prompt, images) => worker.request("steer", { prompt, ...(images?.length ? { images } : {}) }),
    followUp: (prompt, images) => worker.request("follow_up", { prompt, ...(images?.length ? { images } : {}) }),
    abort: async (options) => {
      const answer = await worker.request("abort", options?.clearQueue ? { clearQueue: true } : undefined);
      const cleared = answer && typeof answer === "object" && !Array.isArray(answer) ? answer.clearedSteers : null;
      return { clearedSteers: typeof cleared === "number" && cleared > 0 ? cleared : 0 };
    },
    setModel: async (modelRef) => {
      const value = await worker.request("set_model", { modelRef });
      applyReady(worker, value);
      return value;
    },
    setThinking: async (thinkingLevel) => {
      const value = await worker.request("set_thinking", { thinkingLevel });
      applyReady(worker, value);
      return value;
    },
    compact: (payload) => worker.request("compact", payload),
    getContextUsage: () => worker.request("context_usage"),
    requestModels: async () => {
      const value = await worker.request("models");
      worker.availableModels = value;
      if (worker.ready) worker.ready = { ...worker.ready, availableModels: value };
      return value;
    },
    requestAuth: () => worker.request("auth"),
    login: (payload) => worker.request("login", payload),
    fork: (payload) => worker.request("fork", payload),
    rewindPoints: () => worker.request("rewind_points"),
    rewind: (payload) => worker.request("rewind", payload),
    cancelLogin: () => {
      send({ protocolVersion: PI_SDK_PROTOCOL_VERSION, type: "login_cancel", requestId: randomUUID() });
    },
    respondToUi: (requestId, response) => {
      // The worker keys its waiter by this id, so the reply reuses it rather
      // than opening a request of its own.
      send({ protocolVersion: PI_SDK_PROTOCOL_VERSION, type: "ui_response", requestId, payload: response });
    },
    waitForExit: () => exitPromise,
    dispose: () => {
      disposing = true;
      for (const waiter of pending.values()) {
        clearPendingTimer(waiter);
        waiter.reject(new Error("Pi SDK worker disposed."));
      }
      pending.clear();
      stopWorker();
    },
  };

  child.stdout?.on("data", (chunk) => args.logger?.debug("agent_chat.pi_sdk_worker_stdout", { text: String(chunk).trim() }));
  child.stderr?.on("data", (chunk) => {
    rememberStderr(chunk);
    args.logger?.warn("agent_chat.pi_sdk_worker_stderr", { text: String(chunk).trim() });
  });
  child.on("message", (raw: unknown) => {
    const message = parsePiSdkWorkerResponse(raw);
    if (!message) {
      args.logger?.warn("agent_chat.pi_sdk_worker_invalid_message", { message: "Rejected malformed worker response." });
      terminalFailure?.(new Error("Pi SDK worker sent a malformed response."));
      return;
    }
    if (message.type === "response") {
      const waiter = pending.get(message.requestId);
      if (!waiter) return;
      pending.delete(message.requestId);
      clearPendingTimer(waiter);
      if (message.ok) {
        const resultError = validatePiSdkWorkerResult(waiter.type, message.result);
        if (resultError) {
          const error = workerError(waiter.type, resultError);
          waiter.reject(error);
          terminalFailure?.(error);
        } else {
          waiter.resolve(message.result);
        }
      } else {
        const error = workerError(waiter.type, message.error, message.detail);
        // A provider inside Pi refused its saved sign-in: the status stops
        // calling it signed in until auth.json changes.
        const refusal = piSdkSignInRefusalFromDetail(message.detail);
        if (refusal) notePiSignInRefused(path.join(args.agentDir, "auth.json"), refusal);
        waiter.reject(error);
        // A provider/request error is recoverable; the worker remains usable
        // for auth failures and model changes. Only malformed protocol data
        // or a timeout invalidates the process.
      }
      return;
    }
    if (message.type === "ready") {
      const initPending = [...pending.values()].some((waiter) => waiter.type === "init");
      if (worker.ready !== null || !initPending) {
        terminalFailure?.(new Error("Pi SDK worker sent an unsolicited ready message."));
        return;
      }
      applyReady(worker, message.ready);
      bridge.onReady?.(message.ready);
      return;
    }
    if (message.type === "ui_request") {
      if (!bridge.onUiRequest) {
        // Nothing can render this card, so answer immediately. Blocking a Pi
        // callback on a listener that does not exist would hang the turn.
        worker.respondToUi(message.requestId, { ok: false, error: "No DAEX surface is available to answer this request." });
        return;
      }
      bridge.onUiRequest(message.requestId, message.payload);
      return;
    }
    if (message.type === "ui_notice") {
      bridge.onUiNotice?.(message.payload);
      return;
    }
    if (message.type === "ui_cancel") {
      bridge.onUiCancel?.(message.requestId);
      return;
    }
    if (message.type === "sdk_event") {
      bridge.onEvent?.(message.event);
      return;
    }
    if (message.type === "lifecycle") {
      if (message.event === "settling_credentials") stoppingWorkers.get(worker)?.noteSettling();
      if (message.event === "settling_credentials" && disposeTimer && !credentialGraceExtended) {
        credentialGraceExtended = true;
        clearTimeout(disposeTimer);
        disposeTimer = setTimeout(escalate, PI_SDK_WORKER_EXIT_BOUND_MS);
        disposeTimer.unref();
      }
      bridge.onLifecycle?.(message.event, message.requestId, message.detail);
      return;
    }
    if (message.type === "error") {
      bridge.onError?.(workerError(message.operation, message.error, message.detail), message.operation, message.requestId);
      return;
    }
    if (message.type === "log") {
      const level = message.level === "error" ? "warn" : message.level;
      args.logger?.[level]?.("agent_chat.pi_sdk_worker_log", { message: message.message, detail: message.detail });
      captureWorkerFailure("pi", message);
    }
  });
  child.on("error", (error) => {
    rejectPending(normalizeError(error));
    removeFromPools();
  });
  child.on("exit", (code, signal) => {
    stoppingWorkers.delete(worker);
    resolveExit();
    if (disposeTimer) clearTimeout(disposeTimer);
    if (killTimer) clearTimeout(killTimer);
    disposeTimer = null;
    killTimer = null;
    const error = exitedError(code, signal);
    rejectPending(error);
    removeFromPools();
    if (!disposing) bridge.onError?.(error, "worker");
  });

  const pooled = worker;
  let failed = false;
  terminalFailure = (error: Error): void => {
    if (failed || disposing) return;
    failed = true;
    disposing = true;
    rejectPending(error);
    removeFromPools();
    bridge.onError?.(error, "worker");
    // Through the dispose: a timed-out `models` may be Pi waiting on a slow
    // token refresh. A worker that does not answer is still killed at the grace.
    stopWorker();
  };
  return (async () => {
    try {
      const result = await pooled.request("init", initPayload);
      applyReady(pooled, result);
      const generation = ++generationCounter;
      pools.set(args.poolKey, {
        ref: 1,
        generation,
        pooled,
        activityScope: normalizedActivityScope(args.activityScope),
      });
      workersByGeneration.set(generation, pooled);
      void pooled.waitForExit().then(() => workersByGeneration.delete(generation));
      return pooled;
    } catch (error) {
      pooled.dispose();
      await pooled.waitForExit();
      throw error;
    }
  })();
}

/** Calls `onDisposed` once `worker` has exited, or now when there is no worker to wait for. */
function settleAfterExit(worker: PiSdkPooled | undefined, onDisposed: (() => void) | undefined): void {
  if (!onDisposed) return;
  if (!worker) {
    onDisposed();
    return;
  }
  void worker.waitForExit().finally(onDisposed);
}

/**
 * Release one holder's claim on a pooled worker. `onDisposed` runs on every
 * path, once this holder's worker is gone or kept only by another holder, so
 * a caller that waits for it (the Pi restart wait) never waits for an exit
 * that is not coming.
 */
export function releasePiSdkConnection(poolKey: string, generation?: number, onDisposed?: () => void): void {
  const entry = pools.get(poolKey);
  if (!entry || (generation !== undefined && generation !== entry.generation)) {
    // This holder's worker already left the pool: it failed, or a newer
    // generation replaced it. Nothing else can reach it, so stop one that is
    // still running, and settle when it exits.
    const retired = generation !== undefined ? workersByGeneration.get(generation) : undefined;
    if (retired && isAlive(retired)) retired.dispose();
    settleAfterExit(retired, onDisposed);
    return;
  }
  entry.ref = Math.max(0, entry.ref - 1);
  if (entry.ref > 0) {
    // Another holder keeps the worker running. This holder's claim ends now.
    onDisposed?.();
    return;
  }
  pools.delete(poolKey);
  entry.pooled.dispose();
  settleAfterExit(entry.pooled, onDisposed);
}

export const releasePiSdkWorker = releasePiSdkConnection;

/** Useful to callers that need to validate an IPC-shaped request in tests. */
export { parsePiSdkWorkerRequest };
