/**
 * One ADE chat, on one ACP session.
 *
 * This is the seam W4 wires into. It owns the order of operations that the
 * dialects and the spec demand, so no caller has to remember them:
 *
 *   acquire connection (pool)
 *     -> initialize                     (done by the pool)
 *     -> attach update, permission, and extension-notification handlers
 *     -> session/new | session/resume | session/load
 *     -> post-session-new notifications (Grok's auto-mode neutralizer)
 *     -> prompt / cancel / prompt ...
 *     -> close (session/close, or process kill)
 *
 * ## Cancel accounting
 *
 * ADE records that it cancelled and reports the turn as interrupted, whatever
 * `stopReason` the agent returns. Some agents report a cancelled turn as
 * `end_turn`, and Grok only accepts cancel as a notification,
 * so there is no reply to read. The client-side flag is the only honest source.
 *
 * The verdict is taken once, when the `session/prompt` result arrives. The
 * telemetry reads after it can take up to half a second; a Stop pressed during
 * them meets an agent that has already finished, so it neither marks the turn
 * interrupted nor sends `session/cancel` to the idle agent. `turnAnswered`
 * tells the caller it is in that window, so its own Stop can leave the
 * finished turn alone too.
 *
 * ## Replay suppression
 *
 * `session/load` makes the agent replay the whole conversation as
 * `session/update` notifications. ADE already holds that transcript. Replaying
 * it would duplicate every row. So updates are dropped while the load call is
 * in flight, and only then.
 *
 * ## Supervision
 *
 * The host also decides, per turn, whether the approval cards it renders are
 * real. See `acpSupervisionGuard.ts`: writes with no `session/request_permission`
 * in an ask-style mode mean the agent gated itself, and the user is told once.
 *
 * ## Telemetry
 *
 * Context samples, the dialect's extension notifications, and the provider's
 * local usage ledger feed one `AcpTurnTelemetry` per session
 * (`acpTurnTelemetry.ts`). A turn's `outcome.done` is the set of `done` fields
 * ADE stamps on the turn: totals, context occupancy, request count, provider
 * cost, the served model, the paying account, plan units, and helper agents'
 * usage. The local ledger read and the wait for a post-turn `usage_update` are
 * each bounded to a quarter second, and neither can fail the turn.
 */

import { randomUUID } from "node:crypto";
import type { AgentChatEvent } from "../../../../shared/types";
import type { Logger } from "../../logging/logger";
import { getErrorMessage, settleWithin } from "../../shared/utils";
import {
  AcpConnectionClosedError,
  AcpRpcError,
  type AcpConnection,
} from "./acpConnection";
import {
  behaviorOf,
  type AcpDialect,
  type AcpLocalUsageReader,
  type AcpSlashCommand,
  type AcpTurnFailure,
  type AcpUsageSample,
} from "./acpHostTypes";
import { createAcpEventTranslator, usageSampleToEvents, type AcpEventTranslator } from "./acpEventTranslator";
import { createAcpTurnTelemetry, type AcpDoneTelemetry } from "./acpTurnTelemetry";
import {
  createAcpPermissionBridge,
  type AcpPendingPermission,
  type AcpPermissionBridge,
} from "./acpPermissionBridge";
import {
  createAcpSupervisionGuard,
  type AcpSupervisionGuard,
} from "./acpSupervisionGuard";
import {
  ACP_METHOD,
  ACP_RPC_RESOURCE_NOT_FOUND,
  hasAcpLoadSessionCapability,
  hasAcpSessionCapability,
  normalizeAcpConfigOptions,
  type AcpAgentCapabilities,
  type AcpContentBlock,
  type AcpMcpServer,
  type AcpNewSessionResponse,
  type AcpPromptResponse,
  type AcpPromptUsage,
  type AcpSessionConfigOption,
  type AcpStopReason,
} from "./acpProtocolTypes";
import { acpSessionPool, type AcpPooledConnection, type AcpSessionPool } from "./acpSessionPool";

/** A turn is bounded by the user, not by a timer. Cancel is the way out. */
const ACP_PROMPT_NO_TIMEOUT = 0;
/**
 * How long after DAEX stops a background task a report turn for it is still
 * cancelled. Grok reported a killed task about 2 s after the kill (1.0.92,
 * Windows); the window covers a slow kill without catching a much later turn.
 */
const ACP_REPORT_TURN_WINDOW_MS = 60_000;

/** Longest the turn end waits for a post-turn `usage_update` (Kimi). */
export const ACP_SETTLED_USAGE_WAIT_MS = 250;

/** Longest the turn end waits for the provider's local usage ledger. */
export const ACP_LOCAL_USAGE_DEADLINE_MS = 250;

export type AcpSessionEntryMode = "new" | "resume" | "load";

/**
 * True when a rejoin failed because the agent no longer knows the session.
 * The spec's answer is -32002 (resource not found). Kimi answers -32602
 * (invalid params) with "Unknown sessionId", which is the same verdict: an
 * invalid-params answer counts only when its words name the session.
 */
export function isAcpRejoinSessionMissing(error: unknown): boolean {
  if (!(error instanceof AcpRpcError)) return false;
  if (error.code === ACP_RPC_RESOURCE_NOT_FOUND) return true;
  if (error.code !== -32602) return false;
  // The agent's own words, without ADE's "ACP session/resume failed (…)"
  // prefix: the method name says "session" on every such failure.
  const agentWords = getErrorMessage(error).replace(/^ACP \S+ failed \(-?\d+\):\s*/, "");
  return /\b(?:unknown|invalid|no such) session(?:[ _]?id)?\b|\bsession(?:[ _]?id)?\b[^\n]{0,60}\b(?:not found|does not exist)\b/i
    .test(agentWords);
}

export type AcpSessionEntryPlan = {
  mode: AcpSessionEntryMode;
  /** True when the host must drop the updates the entry call produces. */
  suppressReplay: boolean;
  /** Why this mode was chosen. Diagnostics and tests. */
  reason: string;
};

/**
 * Decide how to enter a session.
 *
 * Prefer `session/resume` when the dialect advertises it. Fall back to
 * `session/load`, and suppress its replay when ADE already holds a transcript.
 * Start fresh when there is no id, or when the dialect cannot rejoin at all.
 */
export function resolveAcpSessionEntry(args: {
  dialect: AcpDialect;
  existingSessionId: string | null;
  adeHasTranscript: boolean;
  /** Handshake capabilities. Omit only for dialect-only planning tests. */
  agentCapabilities?: AcpAgentCapabilities | null;
}): AcpSessionEntryPlan {
  if (!args.existingSessionId) {
    return { mode: "new", suppressReplay: false, reason: "no stored session id" };
  }
  if (args.dialect.loadPolicy === "never") {
    return { mode: "new", suppressReplay: false, reason: "dialect cannot rejoin a session" };
  }
  const agentSupportsResume = args.agentCapabilities === undefined
    ? args.dialect.resumeSession.declared
    : hasAcpSessionCapability(args.agentCapabilities, "resume");
  const agentSupportsLoad = args.agentCapabilities === undefined
    ? args.dialect.loadSession.declared
    : hasAcpLoadSessionCapability(args.agentCapabilities);
  if (
    args.dialect.loadPolicy === "resume_preferred"
    && args.dialect.resumeSession.declared
    && agentSupportsResume
  ) {
    return { mode: "resume", suppressReplay: false, reason: "agent advertises session/resume" };
  }
  if (!args.dialect.loadSession.declared || !agentSupportsLoad) {
    return {
      mode: "new",
      suppressReplay: false,
      reason: "agent does not advertise a supported session rejoin method",
    };
  }
  return {
    mode: "load",
    suppressReplay: args.adeHasTranscript,
    reason: args.adeHasTranscript
      ? "session/load replays history ADE already holds"
      : "session/load is the only rejoin method",
  };
}

export type AcpTurnOutcome = {
  stopReason: AcpStopReason | null;
  /**
   * True when ADE cancelled, the agent reported a cancel, or the caller's
   * `isInterrupted` answered true, all read when the prompt result arrived.
   */
  interrupted: boolean;
  usage: AcpUsageSample | null;
  /**
   * Set when the agent answered the turn as finished but it failed upstream
   * (`dialect.turnOutcome`). Never set on an interrupted turn.
   */
  failure?: AcpTurnFailure | null;
  /** Events derived from the prompt result. Publish them after the stream. */
  events: AgentChatEvent[];
  /**
   * The `done` fields the host owns: usage totals and context, provider cost,
   * served model, account, plan units, and confidence. Spread into `done`.
   */
  done: AcpDoneTelemetry;
};

export type AcpSessionCallbacks = {
  /** Publish these chat events, in order. Never batches across a turn. */
  onEvents: (events: AgentChatEvent[]) => void;
  /** Raise a permission card. Answer through `pending.select` or `.cancel`. */
  onPermissionRequested: (pending: AcpPendingPermission) => void;
  /** The permission request settled. Drop the card. */
  onPermissionSettled: (requestId: string, outcome: "selected" | "cancelled" | "closed") => void;
  /** The advertised slash command list changed. */
  onSlashCommands?: (commands: AcpSlashCommand[]) => void;
  /** The agent reported session config options or a mode change. */
  onConfigOptions?: (snapshot: { options: AcpSessionConfigOption[]; currentModeId: string | null }) => void;
  /** The agent reported its own session title. */
  onSessionInfo?: (info: { title: string | null; updatedAt: string | null; meta?: Record<string, unknown> | null }) => void;
  /** The agent process went away. The session is dead. */
  onProcessExit?: (detail: { code: number | null; signal: string | null; stderrTail: string }) => void;
};

export type AcpSession = {
  readonly providerId: AcpDialect["providerId"];
  readonly dialect: AcpDialect;
  /** The agent's session id. Persist it; it is how a chat is resumed. */
  readonly sessionId: string;
  readonly entryPlan: AcpSessionEntryPlan;
  readonly connection: AcpConnection;
  /** Session modes and config options the entry call reported. */
  readonly initialConfigOptions: AcpSessionConfigOption[];
  readonly initialModeId: string | null;
  /**
   * The system-prompt text the entry call carried (`systemPromptAppend`), or
   * null when the dialect has no such channel or there was none to send.
   */
  readonly systemPromptAppended: string | null;
  /**
   * True once ADE has published the "this agent gates itself" notice. The
   * caller persists it so a runtime restart does not repeat the line.
   */
  readonly unsupervised: boolean;
  /**
   * True from the moment the running turn's `session/prompt` result arrives
   * until `prompt()` returns or throws; false otherwise, including while the
   * agent is still working and after a prompt that failed before any answer.
   * In that window the agent is idle and the turn's verdict is taken, so a
   * Stop has nothing to stop.
   */
  readonly turnAnswered: boolean;

  /** Run one turn. Resolves when the agent stops and the turn's telemetry is read. */
  prompt(args: AcpPromptArgs): Promise<AcpTurnOutcome>;
  /**
   * True when a message sent now could join the running turn: the dialect has
   * a `midTurnMessage`, the agent advertised it, it has not refused one on
   * this session, and the turn's prompt is out with no answer yet.
   */
  readonly midTurnAvailable: boolean;
  /**
   * Send a message into the running turn (`dialect.midTurnMessage`). Resolves
   * `delivered: false` without sending when `midTurnAvailable` is false, and
   * on any refusal the agent answers at once; the caller then stages it.
   * `onLateRefusal` runs when a `prompt`-style send fails after it resolved
   * delivered (its answer comes with the turn's), so the caller can restage.
   */
  sendMidTurn(args: AcpMidTurnArgs): Promise<AcpMidTurnResult>;
  /**
   * Stop the running turn. Answers every open permission request first. Once
   * the agent has answered the prompt it is idle: no `session/cancel` is sent,
   * and the turn's `interrupted` verdict is already taken.
   */
  cancel(reason: string): Promise<void>;
  /**
   * DAEX stopped these background tasks. A turn the agent starts on its own to
   * report one of them (`dialect.backgroundReportTurn`) in the next minute is
   * cancelled before the model answers its own kill notice. A turn DAEX
   * prompted is never cancelled. No-op for a dialect without the reader.
   */
  dropReportTurnsFor(taskIds: readonly string[]): void;
  /**
   * Set one session config option, when the dialect supports it. Resolves with
   * the option set the agent reported back, or `[]` when it reported none.
   */
  setConfigOption(args: { configId: string; value: string | boolean }): Promise<AcpSessionConfigOption[]>;
  /**
   * Standard `session/set_mode`, for an agent build that answers
   * `session/set_config_option` with -32601.
   */
  setMode(modeId: string): Promise<void>;
  /**
   * Record the model that ADE put on the session, for an agent that accepted
   * the change without reporting its option set (Kimi's `session/set_config_option`).
   * A turn whose provider names no served
   * model then falls back to this model, not to the one the entry call
   * reported.
   */
  noteCurrentModel(modelId: string): void;
  /** End the session and release the pooled connection. Idempotent. */
  close(reason: string): Promise<void>;
};

export type AcpMidTurnArgs = {
  /** The message as text: what an `ext`-style send carries. */
  text: string;
  /** The message as prompt blocks (attachments included): what a `prompt`-style send carries. */
  blocks: AcpContentBlock[];
  /** True when the message carries attachments an `ext`-style send cannot. */
  hasAttachments: boolean;
  onLateRefusal?: (reason: string) => void;
  /**
   * A `drain`-style message the agent never asked for before a Stop ended the
   * turn. It reached no one: the caller re-stages it or reports it dropped.
   * Never runs for a `prompt` or `ext` send, which the agent already received.
   */
  onDropped?: () => void;
};

export type AcpMidTurnResult = { delivered: true } | { delivered: false; reason: string };

export type AcpPromptArgs = {
  turnId: string;
  blocks: AcpContentBlock[];
  /**
   * The caller's own stop flag, read once, synchronously, when the prompt
   * result arrives, and folded into `outcome.interrupted`. A stop the caller
   * records after that moment does not change the outcome. A pure read: the
   * session may skip it, and `turnAnswered` is how the caller learns the
   * agent answered.
   */
  isInterrupted?: () => boolean;
};

export type OpenAcpSessionArgs = {
  dialect: AcpDialect;
  /** Lane worktree. Becomes the session cwd. */
  cwd: string;
  /** Already built by `dialect.buildSpawnPlan`. */
  spawnPlan: Parameters<AcpSessionPool["acquire"]>[0]["spawnPlan"];
  /** Unique per ADE chat. Drives the private pool key for Kimi. */
  sessionToken: string;
  /** Provider session id ADE stored for this chat, when it has one. */
  existingSessionId?: string | null;
  /**
   * Abstract ACP permission mode this session opened with. The supervision
   * guard needs it to know whether the user was promised a prompt at all.
   */
  permissionMode?: string | null;
  /**
   * Verdict of a provider-specific pre-session gate, when one applies.
   * `ok: false` means ADE could not confirm the agent will ask before it
   * writes; the session still runs, and the guard says so out loud.
   */
  supervisionPreflight?: { ok: boolean; detail?: string } | null;
  /**
   * True when this chat already showed the unsupervised notice in an earlier
   * run. Keeps the once-per-session promise across a runtime restart.
   */
  supervisionAlreadyNotified?: boolean;
  /** True when ADE can already render this chat's history. */
  adeHasTranscript?: boolean;
  /**
   * The provider-native model token ADE launched the agent with, when the user
   * picked one. It is the requested model the turn's `servedModel` is compared
   * against, so a turn served by the model it asked for reports none.
   */
  requestedModelId?: string | null;
  /** MCP servers to offer. The caller already removed anything unsafe. */
  mcpServers?: AcpMcpServer[];
  /**
   * Text for the agent's system prompt, sent with the entry call when the
   * dialect has `systemPromptMeta`; ignored otherwise.
   */
  systemPromptAppend?: string | null;
  /**
   * Skill folders the agent loads for this session through the dialect's
   * `nativeSkillDirs` channel; ignored when it has none.
   */
  nativeSkillDirs?: readonly string[] | null;
  callbacks: AcpSessionCallbacks;
  logger?: Logger;
  pool?: AcpSessionPool;
  /** The provider's login generation, part of the pool key (`AcpPoolKeyParts.loginGeneration`). */
  loginGeneration?: number;
  /** Test seam, forwarded to the pool and then to the connection. */
  spawnOverride?: Parameters<AcpSessionPool["acquire"]>[0]["spawnOverride"];
  handshakeTimeoutMs?: number;
  idleTtlMs?: number;
  /** Test seam. How long to wait for a post-turn `usage_update`. */
  settledUsageWaitMs?: number;
};

/** JSON-RPC "internal error": the agent failed the call itself. */
const ACP_RPC_INTERNAL_ERROR = -32603;

/**
 * The agent's process exited while it rejoined the stored session: that
 * session takes the agent down with it, so it is not tried again. Thrown only
 * for a dialect with `loadFailureOpensNewSession`.
 */
class AcpRejoinCrashedError extends Error {
  readonly mode: AcpSessionEntryMode;

  constructor(mode: AcpSessionEntryMode, cause: unknown) {
    super(`The agent exited during session/${mode}: ${getErrorMessage(cause)}`);
    this.name = "AcpRejoinCrashedError";
    this.mode = mode;
  }
}

/**
 * Open a session: rejoin the stored one when there is one, else a new one.
 *
 * A stored session the agent cannot give back opens a new session, which
 * `entryPlan.mode === "new"` tells the caller (it then carries the earlier
 * turns over and stores the new id): the agent has no such session (-32002).
 * A dialect with `loadFailureOpensNewSession` also gives the id up when its
 * `session/load` failed with an internal error (a session it cannot read) or
 * its process exited during the rejoin. That last one leaves no process, so
 * the new session opens on a fresh one, once: a failure there is the open's
 * failure, and the dead id is never tried again. Every other dialect keeps
 * the stored id and fails the open with the agent's error.
 */
export async function openAcpSession(args: OpenAcpSessionArgs): Promise<AcpSession> {
  try {
    return await openAcpSessionOnce(args, null);
  } catch (error) {
    if (!(error instanceof AcpRejoinCrashedError)) throw error;
    args.logger?.warn("agent_chat.acp_rejoin_crashed_opening_new", {
      provider: args.dialect.providerId,
      mode: error.mode,
      error: error.message,
    });
    // No stored id: this open can only be `session/new`, so it cannot land here again.
    return openAcpSessionOnce(
      { ...args, existingSessionId: null },
      `agent exited during session/${error.mode}; opened a new session on a fresh process`,
    );
  }
}

async function openAcpSessionOnce(args: OpenAcpSessionArgs, freshReason: string | null): Promise<AcpSession> {
  const { dialect, callbacks } = args;
  const pool = args.pool ?? acpSessionPool;

  const leased: AcpPooledConnection = await pool.acquire({
    dialect,
    spawnPlan: args.spawnPlan,
    poolEnvKeys: dialect.poolEnvKeys,
    sessionToken: args.sessionToken,
    ...(args.loginGeneration !== undefined ? { loginGeneration: args.loginGeneration } : {}),
    ...(args.logger ? { logger: args.logger } : {}),
    ...(args.idleTtlMs !== undefined ? { idleTtlMs: args.idleTtlMs } : {}),
    ...(args.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: args.handshakeTimeoutMs } : {}),
    ...(args.spawnOverride ? { spawnOverride: args.spawnOverride } : {}),
  });
  const connection = leased.connection;
  const agentCapabilities = connection.initializeResult?.agentCapabilities ?? {};
  const effectiveMcpServers = filterMcpServers(dialect, args.mcpServers ?? [], agentCapabilities.mcpCapabilities ?? null);

  let sessionId = "";
  let suppressUpdates = false;
  let closed = false;
  let cancelRequested = false;
  /**
   * Where the running turn is. `prompting`: from the `session/prompt` send
   * until its result or failure arrives. `answered`: from the result until
   * `prompt()` exits. `idle` otherwise, including after a failed prompt.
   */
  let turnPhase: "idle" | "preparing" | "prompting" | "answered" = "idle";
  /** Set once the agent refused a mid-turn message on this session. */
  let midTurnRefused = false;
  const midTurnOffered = (): boolean => Boolean(
    dialect.midTurnMessage
    && !midTurnRefused
    && dialect.midTurnMessage.advertised(connection.initializeResult ?? null),
  );
  /** Messages held for an agent that asks for them itself (`style: "drain"`), oldest first. */
  let drainWaiting: Array<{
    text: string;
    blocks: AcpContentBlock[];
    onLateRefusal?: (reason: string) => void;
    onDropped?: () => void;
  }> = [];
  /** The turn ended with messages the agent never asked for: hand them back to be sent after it. */
  const returnUndrained = (): void => {
    const left = drainWaiting;
    drainWaiting = [];
    // A closing session takes its messages with it.
    if (closed) return;
    // A Stop ends the turn the message was meant for, but unlike a
    // `prompt`-style send the agent never read it: the caller decides.
    if (cancelRequested) {
      for (const message of left) message.onDropped?.();
      return;
    }
    for (const message of left) message.onLateRefusal?.(`The turn ended before ${dialect.displayName} took the message.`);
  };
  const unsubscribers: Array<() => void> = [];

  /** `session/cancel` in the dialect's style. Never throws. */
  const sendSessionCancel = async (): Promise<void> => {
    if (dialect.cancelStyle === "notification") {
      connection.notify(ACP_METHOD.sessionCancel, { sessionId });
      return;
    }
    try {
      await connection.request(ACP_METHOD.sessionCancel, { sessionId }, { timeoutMs: 10_000 });
    } catch (error) {
      // An agent that does not implement the request form still stops when it
      // sees the notification. Fall back rather than fail the cancel.
      if (error instanceof AcpRpcError && error.isMethodNotFound) {
        connection.notify(ACP_METHOD.sessionCancel, { sessionId });
        return;
      }
      args.logger?.warn("agent_chat.acp_cancel_failed", {
        provider: dialect.providerId,
        error: getErrorMessage(error),
      });
    }
  };

  /**
   * Background tasks DAEX stopped, with when (`dropReportTurnsFor`). A turn
   * the agent starts on its own to report one of them is cancelled at once:
   * the person stopped it, and the agent has nothing to answer.
   */
  const stoppedTaskIds = new Map<string, number>();
  const cancelReportTurn = (method: string, params: unknown): void => {
    const reportTurn = dialect.backgroundReportTurn;
    if (!reportTurn || !stoppedTaskIds.size || closed || suppressUpdates) return;
    const taskId = reportTurn.read(method, params);
    if (!taskId) return;
    const stoppedAt = stoppedTaskIds.get(taskId);
    if (stoppedAt === undefined) return;
    stoppedTaskIds.delete(taskId);
    if (Date.now() - stoppedAt > ACP_REPORT_TURN_WINDOW_MS) return;
    // DAEX's own prompt is out and not being stopped: the agent's running turn
    // is the person's, and a cancel would end it. Leave the report alone.
    if (turnPhase === "prompting" && !cancelRequested) return;
    args.logger?.info("agent_chat.acp_report_turn_cancelled", { provider: dialect.providerId, taskId });
    void sendSessionCancel();
  };
  if (dialect.backgroundReportTurn) {
    for (const method of dialect.backgroundReportTurn.methods) {
      if (method === ACP_METHOD.sessionUpdate) continue;
      unsubscribers.push(connection.onNotification(method, (params) => {
        const target = params && typeof params === "object" ? (params as { sessionId?: unknown }).sessionId : null;
        if (typeof target === "string" && target !== sessionId) return;
        cancelReportTurn(method, params);
      }));
    }
  }

  const publish = (events: AgentChatEvent[]): void => {
    if (events.length) callbacks.onEvents(events);
  };

  /** What the agent said about the session when it opened it (an account tier). */
  let entryResponseMeta: Readonly<Record<string, unknown>> | null = null;
  const requestedModelToken = args.requestedModelId?.trim() || null;
  const plainModelId = (raw: string): string => dialect.modelIdFromAgent ? dialect.modelIdFromAgent(raw) : raw;
  const telemetry = createAcpTurnTelemetry({
    providerId: dialect.providerId,
    inferCompaction: dialect.inferCompaction,
    requestedModelId: requestedModelToken ? plainModelId(requestedModelToken) : null,
    modelIdFromAgent: plainModelId,
    providerLabel: dialect.displayName,
    ...(dialect.servedModelMismatchNote ? { servedModelMismatchNote: dialect.servedModelMismatchNote } : {}),
    hasLocalUsage: dialect.localUsage.declared,
    readAccount: () => dialect.readAccount({ env: args.spawnPlan.env, sessionMeta: entryResponseMeta }),
    ...(args.logger ? { logger: args.logger } : {}),
  });

  /** The agent's `model` config option is the model it reports running. */
  const noteAgentConfigOptions = (options: AcpSessionConfigOption[]): void => {
    const model = options.find((option) => option.id === "model");
    if (typeof model?.value !== "string" || !model.value.length) return;
    telemetry.noteSignal({ kind: "current_model", modelId: plainModelId(model.value) });
  };

  // Kimi sends its `usage_update` after the prompt result. `prompt` parks a
  // resolver here while it waits for that one sample.
  let settledUsageWaiter: (() => void) | null = null;
  let settledUsageSeen = false;
  let settledUsageMissed = false;

  const trackSubagents = dialect.subagentTracker?.() ?? null;
  // The agent's compact command under DAEX's name (`dialect.compactCommand`).
  const compactCommand = dialect.compactCommand;
  const onSlashCommands = callbacks.onSlashCommands && compactCommand
    ? (commands: AcpSlashCommand[]) => callbacks.onSlashCommands!(
      commands.some((command) => command.name === "compact")
        ? commands
        : commands.map((command) => (command.name === compactCommand ? { ...command, name: "compact" } : command)),
    )
    : callbacks.onSlashCommands;
  const translator: AcpEventTranslator = createAcpEventTranslator({
    readUsage: (update) => dialect.usage.behavior({ usageUpdate: update }),
    includeSlashCommand: dialect.includeSlashCommand,
    ...(dialect.echoRemoteUserMessages ? { echoRemoteUserMessages: true } : {}),
    callbacks: {
      ...(onSlashCommands ? { onSlashCommands } : {}),
      onConfigOptions: (snapshot) => {
        noteAgentConfigOptions(snapshot.options);
        callbacks.onConfigOptions?.(snapshot);
      },
      ...(callbacks.onSessionInfo ? { onSessionInfo: callbacks.onSessionInfo } : {}),
      onUsage: (sample) => {
        if (sample.contextUsedTokens === undefined || !sample.contextWindowTokens) return;
        // An inferred compaction publishes before the sample that revealed it.
        publish(telemetry.noteContextSample({ used: sample.contextUsedTokens, size: sample.contextWindowTokens }));
        settledUsageSeen = true;
        settledUsageWaiter?.();
      },
      onTelemetry: (signal) => telemetry.noteSignal(signal),
    },
  });

  const supervisionPermissionMode = dialect.supervisionPermissionMode
    ? dialect.supervisionPermissionMode(args.permissionMode)
    : args.permissionMode;
  const supervision: AcpSupervisionGuard = createAcpSupervisionGuard({
    providerLabel: dialect.displayName,
    permissionMode: supervisionPermissionMode ?? null,
    ...(args.supervisionPreflight && !args.supervisionPreflight.ok
      ? { preflightUnverified: true }
      : {}),
    ...(args.supervisionAlreadyNotified ? { alreadyNotified: true } : {}),
  });

  /** Publish any supervision notice the guard produced. At most one, ever. */
  const publishSupervision = (events: AgentChatEvent[]): void => {
    if (events.length) callbacks.onEvents(events);
  };

  const permissionBridge: AcpPermissionBridge = createAcpPermissionBridge({
    callbacks: {
      onPermissionRequested: (pending) => {
        // Counted before the card is raised. Whether the user answers is the
        // user's business; what matters is that the agent asked at all.
        supervision.notePermissionRequest();
        callbacks.onPermissionRequested(pending);
      },
      onPermissionSettled: callbacks.onPermissionSettled,
    },
  });

  unsubscribers.push(
    connection.onSessionUpdate((notification) => {
      if (suppressUpdates) return;
      if (sessionId && notification.sessionId && notification.sessionId !== sessionId) return;
      if (stoppedTaskIds.size && dialect.backgroundReportTurn?.methods.includes(ACP_METHOD.sessionUpdate)) {
        cancelReportTurn(ACP_METHOD.sessionUpdate, notification.update);
      }
      const update = dialect.normalizeSessionUpdate
        ? dialect.normalizeSessionUpdate(notification.update)
        : notification.update;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        supervision.noteToolCall(update.kind);
      }
      const events = translator.translate(update);
      if (events.length) callbacks.onEvents(events);
      // Subagents the agent runs as tool calls (`dialect.subagentTracker`).
      if (trackSubagents) for (const signal of trackSubagents(update)) publish(telemetry.noteSignal(signal));
    }),
  );

  unsubscribers.push(
    connection.onRequest(
      ACP_METHOD.sessionRequestPermission,
      (params) => permissionBridge.handleRequest(params),
      {
        // A pooled ACP process can own several protocol sessions. Reverse
        // requests carry their session id, so never let chat B's permission
        // bridge answer a request that belongs to chat A.
        matches: (params) => {
          if (!params || typeof params !== "object" || Array.isArray(params)) return false;
          const requestSessionId = (params as { sessionId?: unknown }).sessionId;
          return typeof requestSessionId === "string" && requestSessionId === sessionId;
        },
      },
    ),
  );

  // An agent that pulls mid-turn messages asks at each safe point of its turn
  // (Qwen's `craft/drainMidTurnQueue`, which it stops asking for after a
  // -32601). It gets what waits, and an empty list outside a running turn.
  const drain = dialect.midTurnMessage?.style === "drain" ? dialect.midTurnMessage : null;
  if (drain) {
    unsubscribers.push(
      connection.onRequest(
        drain.method,
        async () => {
          if (turnPhase !== "prompting" || cancelRequested || !drainWaiting.length) return drain.answer([]);
          const taken = drainWaiting;
          drainWaiting = [];
          return drain.answer(taken.map(({ text, blocks }) => ({ text, blocks })));
        },
        {
          matches: (params) => {
            if (!params || typeof params !== "object" || Array.isArray(params)) return false;
            const requestSessionId = (params as { sessionId?: unknown }).sessionId;
            return typeof requestSessionId === "string" && requestSessionId === sessionId;
          },
        },
      ),
    );
  }

  for (const [method, read] of Object.entries(dialect.extensionNotifications)) {
    unsubscribers.push(
      connection.onNotification(method, (params) => {
        if (suppressUpdates) return;
        const { sessionId: target, signals } = read(params);
        // A pooled process carries other chats' sessions. A payload that names
        // a session belongs to that session only; a nameless one is
        // process-wide (Grok's model catalog).
        if (target && target !== sessionId) return;
        for (const signal of signals) publish(telemetry.noteSignal(signal));
      }),
    );
  }

  /** The agent's process exited (not a connection DAEX closed). */
  let processExited = false;
  unsubscribers.push(
    connection.onExit((exit) => {
      processExited = true;
      permissionBridge.rejectAll("the agent process exited");
      callbacks.onProcessExit?.({ code: exit.code, signal: exit.signal, stderrTail: exit.stderrTail });
    }),
  );

  let entryPlan = resolveAcpSessionEntry({
    dialect,
    existingSessionId: args.existingSessionId ?? null,
    adeHasTranscript: args.adeHasTranscript ?? false,
    agentCapabilities,
  });
  if (freshReason) entryPlan = { ...entryPlan, reason: freshReason };

  let initialConfigOptions: AcpSessionConfigOption[] = [];
  let initialModeId: string | null = null;
  const systemPromptAppend = args.systemPromptAppend?.trim() || null;
  const entryMeta = systemPromptAppend && dialect.systemPromptMeta ? dialect.systemPromptMeta(systemPromptAppend) : null;
  const skillDirs = args.nativeSkillDirs?.length && dialect.nativeSkillDirs ? args.nativeSkillDirs : null;
  const skillMeta = skillDirs ? dialect.nativeSkillDirs?.meta?.(skillDirs) ?? null : null;
  const skillParams = skillDirs ? dialect.nativeSkillDirs?.params?.(skillDirs) ?? null : null;
  const callMeta = entryMeta || skillMeta ? { ...skillMeta, ...entryMeta } : null;
  const withEntryMeta = <T extends object>(params: T): T => (callMeta ? { ...params, _meta: callMeta } : params);

  const openNewSession = async (): Promise<void> => {
    const response = await connection.request<AcpNewSessionResponse>(ACP_METHOD.sessionNew, withEntryMeta({
      cwd: args.cwd,
      mcpServers: effectiveMcpServers,
      ...skillParams,
    }));
    sessionId = response.sessionId;
    entryResponseMeta = metaRecord(response._meta);
    initialConfigOptions = normalizeAcpConfigOptions(response.configOptions ?? []);
    initialModeId = response.modes?.currentModeId ?? null;
    for (const notification of dialect.postSessionNewNotifications({ sessionId })) {
      connection.notify(notification.method, { sessionId, ...notification.params });
    }
  };

  try {
    let mode = entryPlan.mode;
    /** The last rejoin method tried on this process, when it fell back to `session/new`. */
    let rejoinMode: AcpSessionEntryMode | null = null;
    while (mode !== "new") {
      rejoinMode = mode;
      const storedId = args.existingSessionId as string;
      const behavior =
        mode === "resume"
          ? behaviorOf(dialect.resumeSession)
          : behaviorOf(dialect.loadSession);
      if (!behavior) {
        throw new Error(`${dialect.displayName} declares ${mode} but supplies no behavior.`);
      }
      const call = behavior({ sessionId: storedId, cwd: args.cwd, mcpServers: effectiveMcpServers });
      suppressUpdates = entryPlan.suppressReplay;
      try {
        const response = await connection.request<AcpNewSessionResponse>(call.method, withEntryMeta(call.params));
        sessionId = response.sessionId ?? storedId;
        entryResponseMeta = metaRecord(response._meta);
        initialConfigOptions = normalizeAcpConfigOptions(response.configOptions ?? []);
        initialModeId = response.modes?.currentModeId ?? null;
        break;
      } catch (error) {
        // The process died on the stored session (a crash, the transport
        // broke with it, or it answered with an error and then exited). For a
        // dialect that opts in, rejoining again would crash again: give up
        // the id and open a new session on a fresh process. Asked before the
        // unreadable-load check, which needs a live process to fall back on.
        // Others keep the id and fail the open.
        if (dialect.loadFailureOpensNewSession === true && (processExited || !connection.isAlive())) {
          throw new AcpRejoinCrashedError(mode, error);
        }
        // The agent has no such session: it never persisted one that did not
        // finish a turn, or its store was cleared. There is nothing left to
        // rejoin, so open a new session rather than leave the chat unopenable.
        // For a dialect that opts in, a load that failed inside the agent
        // (-32603) is the last rejoin method and reads the same: a session it
        // cannot read gives the same answer every time, and keeping its id
        // would fail every send.
        const loadUnreadable = dialect.loadFailureOpensNewSession === true
          && mode === "load"
          && error instanceof AcpRpcError
          && error.code === ACP_RPC_INTERNAL_ERROR
          && connection.isAlive();
        if (isAcpRejoinSessionMissing(error) || loadUnreadable) {
          args.logger?.warn("agent_chat.acp_rejoin_session_missing", {
            provider: dialect.providerId,
            mode,
            error: getErrorMessage(error),
          });
          entryPlan = { mode: "new", suppressReplay: false, reason: `agent has no stored session for ${mode}` };
          mode = "new";
          continue;
        }
        // A resume the agent refused for another reason gets one try with
        // session/load when the agent offers it. Antigravity answers a resume
        // of a session it cannot read with -32603 "…; retry, or load it with
        // session/load" (1.5.19 and 1.5.20), and its load gives the verdict:
        // the session, or -32002 when it is gone or belongs to another app.
        const loadAvailable = mode === "resume"
          && error instanceof AcpRpcError
          && dialect.loadSession.declared
          && hasAcpLoadSessionCapability(agentCapabilities);
        if (!loadAvailable) throw error;
        args.logger?.warn("agent_chat.acp_resume_failed_trying_load", {
          provider: dialect.providerId,
          error: getErrorMessage(error),
        });
        const adeHasTranscript = args.adeHasTranscript ?? false;
        entryPlan = {
          mode: "load",
          suppressReplay: adeHasTranscript,
          reason: "session/resume failed; session/load is the other rejoin method",
        };
        mode = "load";
      } finally {
        suppressUpdates = false;
      }
    }
    if (mode === "new") {
      try {
        await openNewSession();
      } catch (error) {
        // A rejoin that fell back to `session/new` on the same process, and
        // the process died under it (agy answered the load with -32603 and
        // then exited): open once on a fresh process, as a crash during the
        // rejoin does. The fresh open has no stored id, so it cannot come back.
        const processGone = processExited || !connection.isAlive() || error instanceof AcpConnectionClosedError;
        if (dialect.loadFailureOpensNewSession === true && rejoinMode && processGone) {
          throw new AcpRejoinCrashedError(rejoinMode, error);
        }
        throw error;
      }
    }
  } catch (error) {
    for (const unsubscribe of unsubscribers) unsubscribe();
    permissionBridge.rejectAll("the session could not be opened");
    leased.release();
    throw error;
  }

  noteAgentConfigOptions(initialConfigOptions);
  const localUsageBehavior = behaviorOf(dialect.localUsage);
  const localUsage: AcpLocalUsageReader | null = localUsageBehavior
    ? localUsageBehavior({ sessionId, env: args.spawnPlan.env })
    : null;

  const settledUsageWaitMs = args.settledUsageWaitMs ?? ACP_SETTLED_USAGE_WAIT_MS;
  /**
   * Wait for the one `usage_update` an agent sends after the turn settles.
   * Once a wait times out (Kimi skips a model outside its catalog), later
   * turns stop waiting until a `usage_update` shows up again.
   */
  const waitForSettledUsage = async (): Promise<void> => {
    if (!dialect.usageUpdateAfterTurn || telemetry.turnHasContextSample) return;
    if (settledUsageMissed && !settledUsageSeen) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        settledUsageWaiter = null;
        settledUsageMissed = true;
        settledUsageSeen = false;
        resolve();
      }, settledUsageWaitMs);
      settledUsageWaiter = () => {
        clearTimeout(timer);
        settledUsageWaiter = null;
        resolve();
      };
    });
  };

  const detach = () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers.length = 0;
  };

  const session: AcpSession = {
    providerId: dialect.providerId,
    dialect,
    sessionId,
    entryPlan,
    connection,
    initialConfigOptions,
    initialModeId,
    systemPromptAppended: entryMeta ? systemPromptAppend : null,
    get unsupervised() {
      return supervision.unsupervised;
    },
    get turnAnswered() {
      return turnPhase === "answered";
    },

    get midTurnAvailable() {
      return midTurnOffered() && turnPhase === "prompting" && !cancelRequested;
    },

    sendMidTurn: async ({ text, blocks, hasAttachments, onLateRefusal, onDropped }) => {
      const midTurn = dialect.midTurnMessage;
      if (!midTurn || !midTurnOffered()) {
        return { delivered: false, reason: `${dialect.displayName} does not take a message into the running turn.` };
      }
      // Only while the turn's prompt is out: once the agent has answered, a
      // second prompt would start a turn DAEX is not following.
      if (turnPhase !== "prompting" || cancelRequested) {
        return { delivered: false, reason: "The turn is ending." };
      }
      if (midTurn.style === "drain") {
        // Held until the agent asks; one it never asks for goes back at the turn's end.
        drainWaiting.push({
          text,
          blocks,
          ...(onLateRefusal ? { onLateRefusal } : {}),
          ...(onDropped ? { onDropped } : {}),
        });
        if (midTurn.sendNowMethod) {
          // Ask it to come for the message now. Best-effort: on a refusal the
          // message still waits for the next safe point.
          void connection.request(midTurn.sendNowMethod, { sessionId }, { timeoutMs: 10_000 }).catch((error: unknown) => {
            args.logger?.warn("agent_chat.acp_mid_turn_send_now_failed", {
              provider: dialect.providerId,
              method: midTurn.sendNowMethod,
              error: getErrorMessage(error),
            });
          });
        }
        return { delivered: true };
      }
      if (midTurn.style === "ext") {
        if (hasAttachments) return { delivered: false, reason: "Attachments can't join the running turn." };
        try {
          await connection.request(midTurn.method, midTurn.params({ sessionId, text }), { timeoutMs: 10_000 });
          return { delivered: true };
        } catch (error) {
          if (error instanceof AcpRpcError && error.isMethodNotFound) midTurnRefused = true;
          args.logger?.warn("agent_chat.acp_mid_turn_refused", {
            provider: dialect.providerId,
            method: midTurn.method,
            error: getErrorMessage(error),
          });
          return { delivered: false, reason: getErrorMessage(error) };
        }
      }
      // A concurrent `session/prompt`: the agent folds it into the running
      // turn, and its answer comes when that turn ends. Not awaited; written
      // now, so a refusal the agent sends later is the only failure left.
      void connection.request<AcpPromptResponse>(
        ACP_METHOD.sessionPrompt,
        { sessionId, prompt: blocks },
        { timeoutMs: ACP_PROMPT_NO_TIMEOUT },
      ).catch((error: unknown) => {
        // A Stop ends the turn the message joined; nothing to restage.
        if (cancelRequested) return;
        if (error instanceof AcpRpcError) midTurnRefused = true;
        args.logger?.warn("agent_chat.acp_mid_turn_refused", {
          provider: dialect.providerId,
          method: ACP_METHOD.sessionPrompt,
          error: getErrorMessage(error),
        });
        onLateRefusal?.(getErrorMessage(error));
      });
      return { delivered: true };
    },

    prompt: async ({ turnId, blocks, isInterrupted }) => {
      // DAEX's `/compact` under the agent's own name (`dialect.compactCommand`).
      const lead = blocks[0];
      if (compactCommand && lead?.type === "text" && /^\/compact(?:\s|$)/i.test(lead.text.trim())) {
        blocks = [{ ...lead, text: lead.text.trim().replace(/^\/compact/i, `/${compactCommand}`) }, ...blocks.slice(1)];
      }
      cancelRequested = false;
      translator.beginTurn(turnId);
      telemetry.beginTurn(turnId);
      try {
        try {
          localUsage?.beginTurn();
        } catch (error) {
          args.logger?.warn("agent_chat.acp_local_usage_mark_failed", {
            provider: dialect.providerId,
            error: getErrorMessage(error),
          });
        }
        permissionBridge.setTurnId(turnId);
        // A preflight verdict was reached before the caller owned this runtime,
        // so its notice waits for the first turn to have a live event path.
        publishSupervision(supervision.drainQueued(turnId));
        let response: AcpPromptResponse | null = null;
        let interrupted = false;
        // A Stop while the dialect prepares its outcome check is kept, and
        // the prompt is then never sent.
        turnPhase = "preparing";
        const outcomeCheck = dialect.turnOutcome
          ? await dialect.turnOutcome({ sessionId, env: args.spawnPlan.env }).catch(() => null)
          : null;
        turnPhase = cancelRequested ? "idle" : "prompting";
        try {
          if (cancelRequested) {
            interrupted = true;
          } else {
            response = await connection.request<AcpPromptResponse>(
              ACP_METHOD.sessionPrompt,
              { sessionId, prompt: blocks },
              { timeoutMs: ACP_PROMPT_NO_TIMEOUT },
            );
            turnPhase = "answered";
            // The verdict, taken once, the moment the agent answered. Client-side
            // accounting: an agent can report `end_turn` for a turn ADE cancelled,
            // so the agent's word is not the deciding one. A Stop pressed during
            // the telemetry reads below found a finished turn and changes nothing.
            interrupted = cancelRequested || response?.stopReason === "cancelled" || isInterrupted?.() === true;
          }
        } finally {
          if (turnPhase === "prompting") turnPhase = "idle";
          // Every open permission request belongs to the turn that just ended.
          permissionBridge.cancelAll("the turn ended");
          permissionBridge.setTurnId(null);
          // A failed or cancelled turn can still have written files, so the
          // supervision verdict is taken on every exit, not just the happy one.
          publishSupervision(supervision.endTurn(turnId));
        }

        let failure = outcomeCheck && !interrupted
          ? await outcomeCheck(response).catch(() => null)
          : null;
        // One resume on the same native session. Antigravity reports a
        // transient edge 404 after the model answered; the agent's own
        // `continue` prompt gets the turn back without the user retyping.
        if (
          failure?.resumeWith !== undefined
          && !interrupted
          && !cancelRequested
          && isInterrupted?.() !== true
        ) {
          try {
            permissionBridge.setTurnId(turnId);
            turnPhase = "prompting";
            const resumed = await connection.request<AcpPromptResponse>(
              ACP_METHOD.sessionPrompt,
              { sessionId, prompt: [textPromptBlock(failure.resumeWith)] },
              { timeoutMs: ACP_PROMPT_NO_TIMEOUT },
            );
            turnPhase = "answered";
            interrupted = cancelRequested || resumed?.stopReason === "cancelled" || isInterrupted?.() === true;
            // The resumed prompt's tokens belong to the same turn.
            response = {
              ...resumed,
              usage: mergeAcpPromptUsage(response?.usage, resumed?.usage),
            };
            failure = outcomeCheck && !interrupted
              ? await outcomeCheck(resumed).catch(() => null)
              : null;
          } finally {
            if (turnPhase === "prompting") turnPhase = "idle";
            permissionBridge.cancelAll("the turn ended");
            permissionBridge.setTurnId(null);
            publishSupervision(supervision.endTurn(turnId));
          }
        }
        await waitForSettledUsage();
        const usage = readPromptUsage(dialect, response);
        const local = localUsage
          ? await settleWithin(
            // A later tick, so the deadline is armed before a reader that does
            // work in its synchronous prefix starts it.
            Promise.resolve().then(() => localUsage.finishTurn()),
            ACP_LOCAL_USAGE_DEADLINE_MS,
            null,
          )
          : null;
        const turnTelemetry = telemetry.finishTurn({ promptUsage: usage, local });
        // The prompt result's `tokens` row is the fallback meter. A turn that
        // produced an exact context sample keeps that sample on the meter.
        const events = [
          ...(usage && !telemetry.turnHasContextSample ? usageSampleToEvents(usage, turnId) : []),
          ...turnTelemetry.events,
        ];
        return {
          stopReason: response?.stopReason ?? null,
          interrupted,
          usage,
          failure,
          events,
          done: turnTelemetry.done,
        };
      } finally {
        // On every exit, a failed prompt included: nothing that arrives
        // between turns may carry this turn's id.
        if (turnPhase === "answered" || turnPhase === "preparing") turnPhase = "idle";
        returnUndrained();
        translator.endTurn();
        telemetry.endTurn();
      }
    },

    cancel: async (reason: string) => {
      // Answer the open cards first. A permission request that outlives its
      // turn blocks the agent even after the cancel lands.
      permissionBridge.cancelAll(reason);
      // An agent that already answered the prompt is idle. The turn's verdict
      // is taken, and a cancel would reach an agent with nothing to stop.
      if (turnPhase === "preparing") {
        cancelRequested = true;
        return;
      }
      if (turnPhase !== "prompting") return;
      cancelRequested = true;
      await sendSessionCancel();
    },

    dropReportTurnsFor: (taskIds: readonly string[]) => {
      if (!dialect.backgroundReportTurn || closed) return;
      const now = Date.now();
      for (const [taskId, stoppedAt] of stoppedTaskIds) {
        if (now - stoppedAt > ACP_REPORT_TURN_WINDOW_MS) stoppedTaskIds.delete(taskId);
      }
      for (const taskId of taskIds) if (taskId) stoppedTaskIds.set(taskId, now);
    },

    setConfigOption: async ({ configId, value }) => {
      const behavior = behaviorOf(dialect.sessionConfig);
      if (!behavior) {
        throw new Error(`${dialect.displayName} does not accept session config options.`);
      }
      const call = behavior({ sessionId, configId, value });
      const response = await connection.request<{ configOptions?: unknown } | null>(call.method, call.params);
      // Grok, Qwen, and Kimi answer with the whole option set as it
      // stands after the change.
      const options = normalizeAcpConfigOptions(response?.configOptions ?? []);
      noteAgentConfigOptions(options);
      return options;
    },

    setMode: async (modeId: string) => {
      await connection.request(ACP_METHOD.sessionSetMode, { sessionId, modeId });
    },

    noteCurrentModel: (modelId: string) => {
      const model = modelId.trim();
      if (model) telemetry.noteSignal({ kind: "current_model", modelId: plainModelId(model) });
    },

    close: async (reason: string) => {
      if (closed) return;
      closed = true;
      drainWaiting = [];
      permissionBridge.cancelAll(reason);
      const closeBehavior = hasAcpSessionCapability(agentCapabilities, "close")
        ? behaviorOf(dialect.closeSession)
        : null;
      if (closeBehavior) {
        const call = closeBehavior({ sessionId });
        try {
          await connection.request(call.method, call.params, { timeoutMs: 10_000 });
        } catch (error) {
          args.logger?.warn("agent_chat.acp_close_failed", {
            provider: dialect.providerId,
            error: getErrorMessage(error),
          });
        }
        detach();
        leased.release();
        return;
      }
      // No `session/close` was advertised by this agent. A shared process must
      // stay alive for its other sessions; only a private process is safe to
      // evict here, after the agent's own close when it has one.
      if (dialect.oneProcessPerSession && dialect.closeBeforeKill) {
        const call = dialect.closeBeforeKill({ sessionId });
        try {
          await connection.request(call.method, call.params, { timeoutMs: 5_000 });
        } catch (error) {
          args.logger?.warn("agent_chat.acp_close_before_kill_failed", {
            provider: dialect.providerId,
            error: getErrorMessage(error),
          });
        }
      }
      detach();
      if (dialect.oneProcessPerSession) leased.evict(reason);
      else leased.release();
    },
  };

  return session;
}

function metaRecord(meta: unknown): Readonly<Record<string, unknown>> | null {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null;
}

function filterMcpServers(
  dialect: AcpDialect,
  servers: AcpMcpServer[],
  mcpCapabilities: { http?: boolean; sse?: boolean } | null,
): AcpMcpServer[] {
  const behavior = behaviorOf(dialect.mcpInjection);
  // No MCP injection capability means inject nothing. Silence is the safe
  // default: an agent that receives a server it cannot reach fails the session.
  if (!behavior) return [];
  return behavior({
    servers,
    agentSupportsHttp: mcpCapabilities?.http === true,
    agentSupportsSse: mcpCapabilities?.sse === true,
  });
}

/** Both prompts of a resumed turn, field by field; the later `_meta` wins. */
function mergeAcpPromptUsage(
  first: AcpPromptUsage | null | undefined,
  second: AcpPromptUsage | null | undefined,
): AcpPromptUsage | null {
  if (!first) return second ?? null;
  if (!second) return first;
  const sum = (a: number | null | undefined, b: number | null | undefined): number | undefined => {
    const left = typeof a === "number" && Number.isFinite(a) ? a : undefined;
    const right = typeof b === "number" && Number.isFinite(b) ? b : undefined;
    return left === undefined ? right : right === undefined ? left : left + right;
  };
  return {
    totalTokens: sum(first.totalTokens, second.totalTokens),
    inputTokens: sum(first.inputTokens, second.inputTokens),
    outputTokens: sum(first.outputTokens, second.outputTokens),
    thoughtTokens: sum(first.thoughtTokens, second.thoughtTokens) ?? null,
    cachedReadTokens: sum(first.cachedReadTokens, second.cachedReadTokens) ?? null,
    cachedWriteTokens: sum(first.cachedWriteTokens, second.cachedWriteTokens) ?? null,
    ...(second._meta !== undefined
      ? { _meta: second._meta }
      : first._meta !== undefined
        ? { _meta: first._meta }
        : {}),
  };
}

function readPromptUsage(dialect: AcpDialect, response: AcpPromptResponse | null): AcpUsageSample | null {
  if (!response) return null;
  return dialect.usage.behavior({ promptResponse: response, promptUsage: response.usage ?? null });
}

/** Build a plain text prompt block. The common case. */
export function textPromptBlock(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}

/** Mint a turn id when the caller has none. */
export function newAcpTurnId(): string {
  return randomUUID();
}
