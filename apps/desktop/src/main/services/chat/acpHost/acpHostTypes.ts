/**
 * Dialect descriptors for the shared ACP host.
 *
 * One host speaks the protocol. Each provider supplies a descriptor that names
 * its spawn plan, its quirks, and its capabilities. The host never branches on
 * a provider id. It reads the descriptor.
 *
 * ## The requiresBehavior invariant
 *
 * A capability that a dialect declares must carry the function that performs
 * it. The type system enforces this in two ways.
 *
 * 1. `AcpCapability<T>` is a union. The present branch demands `behavior`. The
 *    absent branch forbids it. You cannot write `{ declared: true }` alone.
 * 2. The style fields that pair with a capability (`closeStyle`, `loadPolicy`)
 *    are discriminants of contract unions. A dialect that says
 *    `closeStyle: "close_request"` must supply `closeSession.behavior`. A
 *    dialect that says `closeStyle: "kill_process"` must not. Every dialect
 *    reads usage, so `usage` always carries its reader.
 *
 * A wrong pairing is a compile error, not a runtime surprise.
 */

import type {
  AcpAvailableCommand,
  AcpContentBlock,
  AcpInitializeResponse,
  AcpMcpServer,
  AcpPromptResponse,
  AcpPromptUsage,
  AcpSessionConfigOption,
  AcpSessionId,
  AcpSessionUpdate,
  AcpUsageUpdate,
} from "./acpProtocolTypes";
import type { AcpProviderId } from "../../../../shared/acpProviderMetadata";
import type { AgentChatPlanUsage, AgentChatSubagentTranscriptMessage, AgentChatUsageAccount } from "../../../../shared/types";
import type { SkillDeliveryMechanism } from "../../skills/skillDelivery";
export { ACP_PROVIDER_IDS, type AcpProviderId } from "../../../../shared/acpProviderMetadata";

/** Settings shows a preview label. Pickers show every provider the same way. */
export type AcpProviderTier = "first_class" | "preview";

// ── Capability declarations ──────────────────────────────────────────────────

export type AcpAbsentCapability = { readonly declared: false };
export type AcpPresentCapability<TBehavior> = {
  readonly declared: true;
  readonly behavior: TBehavior;
};

/**
 * A capability is either absent, or present with the behavior that performs it.
 * There is no third shape.
 */
export type AcpCapability<TBehavior> = AcpAbsentCapability | AcpPresentCapability<TBehavior>;

/** The single absent value. It is assignable to any `AcpCapability<T>`. */
export const capabilityAbsent: AcpAbsentCapability = { declared: false };

/** Declare a capability together with the behavior that performs it. */
export function capability<TBehavior>(behavior: TBehavior): AcpPresentCapability<TBehavior> {
  return { declared: true, behavior };
}

/** Read the behavior of a capability, or `null` when the dialect omits it. */
export function behaviorOf<TBehavior>(entry: AcpCapability<TBehavior>): TBehavior | null {
  return entry.declared ? entry.behavior : null;
}

// ── Style enumerations ───────────────────────────────────────────────────────

/**
 * How to stop a running turn.
 *
 * Grok, Qwen, Kimi, and Devin answer a `session/cancel` REQUEST with
 * -32601 on every version checked and accept the same call as a notification.
 * A request that meets -32601 falls back to the notification, so a wrong style
 * still stops the turn.
 */
export type AcpCancelStyle = "request" | "notification";

/**
 * How to end a session.
 *
 * `kill_process` means the agent has no `session/close`. Qwen 0.22.3/0.24.0/
 * 0.25.0 is in that group: it does not advertise close and answers -32601.
 * Each such chat owns its own process and the host ends the chat by ending the
 * process.
 * Kimi advertises and implements close on 0.39.1 and 2.1.1, so it is
 * `close_request`.
 */
export type AcpCloseStyle = "close_request" | "kill_process";

/**
 * How to rejoin an existing agent session.
 *
 * `resume_preferred` — try `session/resume` first, then `session/load`.
 * `load_only`        — only `session/load` exists.
 * `never`            — start a new agent session every time.
 */
export type AcpLoadPolicy = "resume_preferred" | "load_only" | "never";

// ── Behavior signatures ──────────────────────────────────────────────────────

export type AcpSpawnPlan = {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  /**
   * A per-launch temp directory ADE owns (`allocateAcpScratchDir`). The
   * connection creates it before the spawn and deletes it when the process
   * exits; the dialect points the agent's TMPDIR/TEMP at it.
   */
  scratchDir?: string;
};

export type AcpSpawnContext = {
  /** Absolute path of ADE's pinned agent entry (or the dev/test override). */
  binaryPath: string;
  /**
   * Arguments the entry needs before the agent's own: Qwen's pin is a Node
   * plus a script, so this is `[<cli-entry.js>]`. Empty for a native binary.
   */
  binaryArgs?: readonly string[];
  /**
   * The pin's named sibling files, absolute (`harness` for Antigravity's
   * `localharness_external`). Absent for a developer override.
   */
  binaryFiles?: Readonly<Record<string, string>>;
  /** Lane worktree. Becomes both the process cwd and the session cwd. */
  cwd: string;
  /** Environment to build on. Usually `process.env`. */
  baseEnv: NodeJS.ProcessEnv;
  /** Provider-native model token, when the user picked one. */
  modelId?: string | null;
  /** Provider-native reasoning effort token, when the provider takes one. */
  reasoningEffort?: string | null;
  /** ADE abstract permission mode, already mapped by the caller. */
  permissionMode?: string | null;
  /** Config home directory to export, when the provider honors one. */
  configHome?: string | null;
  /**
   * An ADE-OWNED settings file to point the provider at, so it discovers ADE's
   * bundled agent skills natively.
   *
   * Never the provider's own config home — ADE does not write those (see
   * `docs/features/agents/README.md`). The caller writes the file and hands its
   * path here; a dialect whose agent has no such hook ignores it.
   */
  adeSkillDefaultsPath?: string | null;
};

export type AcpResumeBehavior = (args: {
  sessionId: AcpSessionId;
  cwd: string;
  mcpServers: AcpMcpServer[];
}) => { method: string; params: Record<string, unknown> };

export type AcpLoadBehavior = (args: {
  sessionId: AcpSessionId;
  cwd: string;
  mcpServers: AcpMcpServer[];
}) => { method: string; params: Record<string, unknown> };

export type AcpCloseBehavior = (args: {
  sessionId: AcpSessionId;
}) => { method: string; params: Record<string, unknown> };

export type AcpSessionConfigBehavior = (args: {
  sessionId: AcpSessionId;
  configId: string;
  value: string | boolean;
}) => { method: string; params: Record<string, unknown> };

/** Provider-native model selection when it is not a config option. */
export type AcpModelSelectionBehavior = (args: {
  sessionId: AcpSessionId;
  modelId: string;
}) => { method: string; params: Record<string, unknown> };

/**
 * How ADE's reasoning effort reaches an open session, for an agent that takes
 * it as a session config option.
 */
export type AcpReasoningEffortOption = {
  /** The config option id that carries the effort. */
  readonly configId: string;
  /**
   * Turn an effort the user picked into the agent's value. `null` out means
   * the agent has no such level, and ADE sends nothing.
   */
  readonly toAgentValue: (effort: string) => string | null;
  /**
   * The agent's own value that clears a session-scoped effort (Qwen's
   * `default`). ADE sends it for every clear, also when the session does not
   * list it. When this is absent, a clear puts back the value that the
   * session reported when it opened, if the session still offers it.
   */
  readonly resetValue?: string;
  /**
   * Send the value even when the session advertises no choices for the
   * option. Off by default: Kimi hides `thinking` for a model without
   * thinking control, and a value sent anyway can fail the session start.
   */
  readonly sendWhenUnadvertised?: boolean;
  /**
   * True when a failed set (not an invalid-params rejection) must stop the
   * session start and invalidate the runtime (Qwen). Otherwise ADE logs the
   * failure, and the session keeps its own value.
   */
  readonly failClosed?: boolean;
  /**
   * The spawn flag that carries the same effort for a build whose session
   * does not advertise the option (Grok before 1.0.40). A change to this
   * flag alone does not restart a session that advertises the option: the
   * config option already moved that session.
   */
  readonly spawnFlag?: string;
};

/**
 * Normalized usage sample. `null` means the payload carried nothing usable, and
 * the host emits no usage event for it.
 *
 * `inputTokens` is the UNCACHED input. Cache reads and cache writes are their
 * own fields and are never inside `inputTokens`, so `input + cacheRead +
 * cacheWrite` is the whole input side. Grok's turn totals and Qwen report an
 * inclusive input count; their readers subtract the cache first.
 */
export type AcpUsageSample = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  /** Context tokens already occupied. */
  contextUsedTokens?: number;
  /** Context window size. */
  contextWindowTokens?: number;
  costUsd?: number;
  /** Model requests the payload covers, when the provider counts them. */
  requestCount?: number;
  /** Model that produced these tokens, when the payload names it. */
  servedModel?: string;
};

// ── Telemetry signals ────────────────────────────────────────────────────────

/** Token split for one subagent. `inputTokens` is uncached, as above. */
export type AcpSubagentUsage = Omit<AcpUsageSample, "contextUsedTokens" | "contextWindowTokens" | "servedModel"> & {
  toolUses?: number;
  durationMs?: number;
};

/**
 * A provider fact the host folds into chat events and the turn's `done`
 * telemetry. Dialects turn their extension notifications into these, so the
 * host never parses a provider's private payload itself.
 */
export type AcpTelemetrySignal =
  /** One model request finished. `usage.contextUsedTokens` is its input side. */
  | { kind: "request_usage"; usage: AcpUsageSample }
  /** The provider's own totals for the whole turn. */
  | { kind: "turn_usage"; usage: AcpUsageSample }
  /**
   * The model the agent was asked to run, and the context window of each model
   * it knows. `currentModelId` is the requested model, not a served one.
   */
  | { kind: "model_catalog"; currentModelId: string | null; contextWindows: Record<string, number> }
  /** The model the agent reports it is running now. */
  | { kind: "current_model"; modelId: string }
  | {
      kind: "subagent_started";
      agentId: string;
      agentType?: string;
      model?: string;
      description?: string;
    }
  | {
      kind: "subagent_finished";
      agentId: string;
      status: "completed" | "failed" | "stopped";
      summary?: string;
      model?: string;
      usage: AcpSubagentUsage;
    }
  /**
   * A command the agent moved to the background (Grok's `task_backgrounded`).
   * `taskId` is the agent's own id, the one `backgroundTaskStop` takes.
   */
  | {
      kind: "background_task_started";
      taskId: string;
      toolCallId?: string;
      command?: string;
    }
  | {
      kind: "background_task_finished";
      taskId: string;
      status: "completed" | "failed" | "stopped";
      summary?: string;
    }
  | {
      kind: "compaction";
      state: "started" | "completed" | "failed";
      /** Provider id of the compaction, when it gives one. */
      compactionId?: string;
      preTokens?: number;
      postTokens?: number;
      failReason?: "interrupted";
    };

/**
 * Read one extension notification. `sessionId` is the protocol session the
 * payload names, or `null` when it is process-wide (Grok's model catalog). The
 * host drops a payload that names another session on a pooled process.
 */
export type AcpExtensionNotificationReader = (params: unknown) => {
  sessionId: string | null;
  signals: AcpTelemetrySignal[];
};

/** What a provider's local usage store says about one finished turn. */
export type AcpLocalTurnUsage = {
  /** Main-agent totals for the turn, read back from the store. */
  usage?: AcpUsageSample;
  requestCount?: number;
  servedModel?: string;
  planUsage?: AgentChatPlanUsage[];
  /** Account facts the store rows carry, when they beat the config read. */
  account?: AgentChatUsageAccount;
  /**
   * Compactions the provider's store recorded during the turn. A provider that
   * sends no ACP compaction update leaves its store as the only signal.
   * `preTokens` is the context that was summarised. The store has no post
   * figure: the request's output is the summary alone, not the context that
   * follows.
   */
  compactions?: Array<{ preTokens?: number }>;
  subagents: Array<{
    agentId: string;
    /** Display name, when the store names the helper (Qwen `source`). */
    label?: string;
    parentToolCallId?: string;
    model?: string;
    usage: AcpSubagentUsage;
  }>;
};

/**
 * Per-session reader for a provider's own on-disk usage ledger (Qwen's
 * `token-usage-*.jsonl`). Read-only, always.
 */
export type AcpLocalUsageReader = {
  /**
   * Called right before `session/prompt`. Marks where this turn's rows start.
   * It sits in front of the prompt, so it must never wait on a lock or a
   * database: a timestamp or one file-size stat, nothing more.
   */
  beginTurn(): void;
  /**
   * Called after the prompt result. Reads the rows this turn wrote. Never
   * throws, never blocks the event loop waiting on a lock, and resolves `null`
   * when the store is missing, locked, or empty.
   */
  finishTurn(): Promise<AcpLocalTurnUsage | null>;
};

export type AcpLocalUsageBehavior = (args: {
  /** The agent's protocol session id. Both ledgers key on it. */
  sessionId: AcpSessionId;
  /** The spawn plan's environment, so config homes resolve like the spawn. */
  env: NodeJS.ProcessEnv;
}) => AcpLocalUsageReader;

/**
 * Read who pays for this provider's turns from local, non-secret config. Never
 * a network call and never a token value; unknown fields stay out.
 */
export type AcpAccountReader = (args: {
  env: NodeJS.ProcessEnv;
  /** The `_meta` of the agent's `session/new` (or resume/load) answer, when it sent one. */
  sessionMeta?: Readonly<Record<string, unknown>> | null;
}) => AgentChatUsageAccount;

/**
 * A turn the agent answered as finished that actually failed upstream.
 * `usage_limit` is a quota or rate limit (`resetAt` when the agent named
 * one); `provider_error` is any other API error. `message` is the agent's own
 * words for an API error, never a token or a prompt.
 */
export type AcpTurnFailure = {
  kind: "usage_limit" | "provider_error";
  message: string;
  code: string | null;
  retryable: boolean;
  /** ISO instant the limit lifts, when the agent said. */
  resetAt: string | null;
  /**
   * The native session can carry on: the host resends this prompt once before
   * failing the turn. Only a transient error after the model answered sets it.
   */
  resumeWith?: string;
};

/** What background work reports. `agent_reply` is a reply written outside any turn. */
export type AcpBackgroundEvent =
  | {
    kind: "subagent_started";
    taskId: string;
    label: string;
    description: string;
    agentType: string | null;
    parentToolUseId: string | null;
  }
  | { kind: "subagent_progress"; taskId: string; summary: string; lastToolName: string | null }
  | { kind: "subagent_result"; taskId: string; status: "completed" | "stopped"; summary: string }
  /** What the agent did outside any turn, oldest first. */
  | { kind: "agent_activity"; items: AcpBackgroundItem[] };

export type AcpBackgroundItem =
  | { kind: "thinking"; text: string }
  | { kind: "text"; text: string }
  | {
    kind: "tool";
    toolCallId: string;
    name: string;
    input: unknown;
    status: "completed" | "failed" | "interrupted";
    output: string;
  }
  /** A tool call held for the user's approval, which the agent asks for at the next prompt. */
  | { kind: "waiting"; toolCallId: string; name: string; title: string };

export type AcpBackgroundWork = {
  /** A prompt is about to start: report what was written while idle. */
  turnStarting(): void;
  /** The prompt answered: report the turn's launches, then watch them. */
  turnEnded(): void;
  /** True while something it watches is still running, or a held tool still waits. */
  hasOpenWork(): boolean;
  /** Work still running in the background: open subagents and tools (a held tool is not running). */
  runningCount(): number;
  /** The runtime is going away. Open work is reported stopped. */
  dispose(): void;
};

/** One question an agent's question tool asks; its answer is the next message. */
export type AcpAsyncQuestion = {
  question: string;
  options: Array<{ label: string; recommended?: boolean }>;
  multiSelect: boolean;
};

/** Reads one turn's real outcome after `session/prompt` answers. Never throws. */
export type AcpTurnOutcomeCheck = (response: AcpPromptResponse | null) => Promise<AcpTurnFailure | null>;

/**
 * Read one usage payload. The host calls it with a `usage_update` as each one
 * arrives, and with the `session/prompt` result when the turn ends; a reader
 * returns `null` for the payload its agent does not use (Grok has no
 * `usage_update`).
 */
export type AcpUsageBehavior = (input: {
  /** A `session/update` `usage_update`. */
  usageUpdate?: AcpUsageUpdate;
  /** The `session/prompt` result. */
  promptResponse?: AcpPromptResponse;
  /** Convenience alias of `promptResponse.usage`. */
  promptUsage?: AcpPromptUsage | null;
}) => AcpUsageSample | null;

/**
 * Filter and rewrite the MCP servers ADE would inject.
 *
 * Return an empty array to inject nothing. The host NEVER offers the
 * Codex-signed computer-use server to an ACP provider, so a dialect only sees
 * servers that are already safe to consider.
 */
export type AcpMcpInjectionBehavior = (args: {
  servers: AcpMcpServer[];
  agentSupportsHttp: boolean;
  agentSupportsSse: boolean;
}) => AcpMcpServer[];

/** Turn an ADE image attachment into a prompt content block. */
export type AcpImagePromptBehavior = (args: {
  base64Data: string;
  mimeType: string;
  uri?: string | null;
}) => AcpContentBlock;

// ── Contract unions ──────────────────────────────────────────────────────────

/** `close_request` demands a close builder. `kill_process` forbids one. */
export type AcpCloseContract =
  | {
      readonly closeStyle: "close_request";
      readonly closeSession: AcpPresentCapability<AcpCloseBehavior>;
    }
  | { readonly closeStyle: "kill_process"; readonly closeSession: AcpAbsentCapability };

/** The load policy decides which of the two rejoin builders must exist. */
export type AcpLoadContract =
  | {
      readonly loadPolicy: "never";
      readonly resumeSession: AcpAbsentCapability;
      readonly loadSession: AcpAbsentCapability;
    }
  | {
      readonly loadPolicy: "load_only";
      readonly resumeSession: AcpAbsentCapability;
      readonly loadSession: AcpPresentCapability<AcpLoadBehavior>;
    }
  | {
      readonly loadPolicy: "resume_preferred";
      readonly resumeSession: AcpPresentCapability<AcpResumeBehavior>;
      readonly loadSession: AcpPresentCapability<AcpLoadBehavior>;
    };

// ── Session id persistence ───────────────────────────────────────────────────

export type AcpSessionIdPersistence = {
  /**
   * True when the launcher can choose the session id. Kimi cannot: the host
   * must read the id the agent reports and store it.
   */
  assignableAtLaunch: boolean;
  /**
   * Directory that holds the provider's own session files, relative to the
   * config home. W4 uses it for the disk-adopt capture that Kimi needs.
   * `null` means the provider reports its id on the wire and needs no capture.
   */
  sessionsDirName: string | null;
  /** Shape of the ids the provider mints. Diagnostics only. */
  idShape: "uuid" | "ulid" | "opaque";
};

// ── Outbound setup notifications ─────────────────────────────────────────────

export type AcpOutboundNotification = { method: string; params: Record<string, unknown> };

// ── Auth probe ───────────────────────────────────────────────────────────────

export type AcpAuthProbe = {
  /**
   * `authenticate` method id to send. `null` means "use the first method the
   * agent advertised in its `initialize` response".
   */
  methodId: string | null;
  /**
   * Command to print when the probe fails, or `null` when the agent has no
   * terminal login and ADE signs it in itself (`signInHint` says where).
   */
  loginCommand: string | null;
  /** Where to sign in when there is no `loginCommand`. */
  signInHint?: string;
  /**
   * False when the probe must never send `authenticate`: every method the
   * agent advertises is an interactive browser sign-in (Antigravity), so the
   * probe only checks `session/new`.
   */
  probeMayAuthenticate?: boolean;
  /** Environment keys that also authenticate the provider. */
  apiKeyEnvVars: readonly string[];
};

/**
 * How an agent takes a message into its running turn.
 *
 * - `prompt`: a second `session/prompt` sent while the first runs joins that
 *   turn (Devin, when `initialize` advertises
 *   `_meta["cognition.ai/midTurnPrompts"]`; Devin's SDK `postMessage`). Its
 *   response arrives with the running turn's, so it is not awaited; a later
 *   error is reported through `onLateRefusal`.
 * - `ext`: an extension request the agent answers at once, text only (Grok's
 *   undocumented `_x.ai/interject { sessionId, text }`). Any error is a
 *   refusal, and "method not found" stops further tries on this session.
 * - `drain`: the agent asks the client for waiting messages with a reverse
 *   request at each safe point of the turn (Qwen's `craft/drainMidTurnQueue`
 *   between tool calls). DAEX holds the message until the agent asks; one the
 *   turn ends without taking is reported through `onLateRefusal`.
 *
 * `advertised` reads the agent's `initialize` answer; false means the agent
 * build does not offer it and nothing is sent.
 */
export type AcpMidTurnMessage =
  | {
    readonly style: "prompt";
    readonly advertised: (initialize: AcpInitializeResponse | null) => boolean;
  }
  | {
    readonly style: "ext";
    readonly method: string;
    readonly params: (args: { sessionId: AcpSessionId; text: string }) => Record<string, unknown>;
    readonly advertised: (initialize: AcpInitializeResponse | null) => boolean;
  }
  | {
    readonly style: "drain";
    /** The reverse request the agent sends; its params carry `sessionId`. */
    readonly method: string;
    /** The answer that hands the agent these messages (an empty list when none wait). */
    readonly answer: (messages: ReadonlyArray<{ text: string; blocks: AcpContentBlock[] }>) => Record<string, unknown>;
    /**
     * A request (`{ sessionId }`) asking the agent to drain now rather than at
     * its next safe point (Qwen's `craft/midTurnSendNow`). Advisory: an agent
     * without it still drains at the next safe point.
     */
    readonly sendNowMethod?: string;
    readonly advertised: (initialize: AcpInitializeResponse | null) => boolean;
  };

/**
 * An extension request that stops one subagent by the id its spawn update
 * carried. `refusal` reads the answer: null when it stopped, else why not.
 * `lookup` is for an agent whose stop takes its own task id rather than the
 * row's (Qwen's task list, found by the spawning tool call's id): its answer
 * is read by `find`, and what it found reaches `params` as `found`.
 */
export type AcpSubagentStop = {
  readonly method: string;
  readonly params: (args: {
    sessionId: AcpSessionId;
    subagentId: string;
    found: Readonly<Record<string, unknown>> | null;
  }) => Record<string, unknown>;
  readonly refusal: (result: unknown) => string | null;
  readonly lookup?: {
    readonly method: string;
    readonly params: (args: { sessionId: AcpSessionId }) => Record<string, unknown>;
    readonly find: (result: unknown, subagentId: string) => Readonly<Record<string, unknown>> | null;
    /** Why there is nothing to stop when `find` finds nothing. */
    readonly notFound: string;
  };
};

/**
 * Stop all the background work the agent runs for one session, for the Stop
 * choices that end it (the profile's `stop.background`). `trackedTaskIds` are
 * the background tasks this chat saw start and not finish
 * (`background_task_started`); `request` is a time-bounded extension request on
 * the chat's connection. One task that will not stop is reported in `failed`,
 * never thrown; a failed list call may throw, and the caller logs it.
 */
export type AcpStopAllBackground = (args: {
  sessionId: AcpSessionId;
  trackedTaskIds: readonly string[];
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Called with the agent's own task ids before their stop calls go out. */
  stopping?: (taskIds: readonly string[]) => void;
}) => Promise<{ stopped: string[]; failed: Array<{ taskId: string; reason: string }> }>;

/** See `AcpDialect.backgroundReportTurn`. */
export type AcpBackgroundReportTurn = {
  readonly methods: readonly string[];
  readonly read: (method: string, params: unknown) => string | null;
};

/**
 * Subagent rows read from the agent's own tool calls, for an agent that runs
 * a subagent as a tool and sends no subagent notification (Qwen's `agent`
 * tool). One tracker per session: it sees every normalized `session/update`
 * and returns the start and finish signals of the subagents it names.
 */
export type AcpSubagentTracker = (update: AcpSessionUpdate) => AcpTelemetrySignal[];

/**
 * Read one subagent's own transcript from the agent, for the Subagents
 * panel's transcript view (`chat.getSubagentTranscript`). `subagentId` is the
 * row's id, as the start signal carried it. `request` is a time-bounded
 * extension request on this chat's connection. Called on demand only (the
 * user opens the row), never on a timer; an answer the dialect cannot read is
 * `[]`.
 */
export type AcpSubagentTranscript = (args: {
  sessionId: AcpSessionId;
  subagentId: string;
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  signal?: AbortSignal;
}) => Promise<AgentChatSubagentTranscriptMessage[]>;

/**
 * A subagent's own transcript read from what the agent stores on the chat's
 * machine (Antigravity's conversation logs), with no session to ask. It reads
 * the same while the subagent runs, after it finished, and with the chat's
 * agent process closed. `subagentId` is the row's agent or task id; `[]` when
 * it names nothing this reader serves.
 */
export type AcpStoredSubagentTranscript = (args: {
  subagentId: string;
  signal?: AbortSignal;
}) => Promise<AgentChatSubagentTranscriptMessage[]>;

/** The session's goal as the agent reads it back; `null`: no goal is set. */
export type AcpGoalReading = {
  objective: string;
  /** The agent's own status word (`chatGoalStatusFromProvider` maps it). */
  status: string;
  updatedAtMs: number | null;
  lastReason: string | null;
} | null;

/**
 * Read the session's goal back from the agent, for an agent whose `/goal`
 * command keeps a status it can be asked for. DAEX reads it when
 * `changedNotification` arrives and after each turn: an event and a turn end,
 * never a timer. `read` returns `undefined` for an answer it cannot read,
 * which leaves the goal DAEX recorded from its own `/goal` as it is.
 */
export type AcpGoalStatus = {
  readonly method: string;
  readonly params: (args: { sessionId: AcpSessionId }) => Record<string, unknown>;
  readonly read: (result: unknown) => AcpGoalReading | undefined;
  /** The agent's "goal changed" notification (exact wire name), or null when it sends none. */
  readonly changedNotification: string | null;
};

/**
 * Pause, resume or clear the agent's goal with its own control call, which
 * works while a turn runs (Qwen's `qwen/control/session/goal/control` and
 * `goal/clear`), instead of a `/goal …` message that waits for the turn.
 * Throws the agent's refusal.
 */
export type AcpGoalControl = (args: {
  sessionId: AcpSessionId;
  op: "pause" | "resume" | "clear";
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}) => Promise<void>;

/** One point an agent can roll its session back to: the start of one prompt. */
export type AcpRewindPoint = {
  /** The fields `executeParams` sends back to name this point. */
  readonly ref: Readonly<Record<string, unknown>>;
  /** When that prompt started (epoch ms), when the agent says. */
  readonly startedAtMs: number | null;
  /** The prompt's place in the agent's session, 0-based, when the agent says. */
  readonly promptIndex: number | null;
  readonly filesChanged: number | null;
  readonly insertions: number | null;
  readonly deletions: number | null;
};

/**
 * Roll the session, and (unless `restoresFiles` is false) the files its
 * prompts changed, back to the start of one prompt through the agent's own
 * checkpoints. One contract for every ACP
 * agent that has them (Qwen's rewind snapshots, Grok's rewind points); DAEX
 * reaches it through `chat.rewindFiles`, the same action and confirm dialog
 * other providers use. Called between turns only.
 */
export type AcpRewind = {
  /**
   * False when the agent's rewind cuts only the conversation and leaves the
   * files its later prompts changed as they are (Grok 1.0.92). DAEX then
   * restores those files from Git itself after the rewind (`planGitFileRewind`).
   * Default true.
   */
  readonly restoresFiles?: boolean;
  readonly listMethod: string;
  readonly listParams: (args: { sessionId: AcpSessionId }) => Record<string, unknown>;
  /** The points, any order; an unreadable answer is `[]`. */
  readonly readPoints: (result: unknown) => AcpRewindPoint[];
  /**
   * The agent's own preview of one point, for an agent whose list carries no
   * file counts (Devin's `_cognition.ai/revert/preview`): the files it would
   * put back and their line counts. Read for the confirm dialog only; an
   * answer it cannot read is `null`, and the dialog shows the list's counts.
   */
  readonly preview?: {
    readonly method: string;
    readonly params: (args: { sessionId: AcpSessionId; point: AcpRewindPoint }) => Record<string, unknown>;
    readonly read: (result: unknown) => { files: string[]; insertions: number; deletions: number } | null;
  };
  readonly executeMethod: string;
  readonly executeParams: (args: { sessionId: AcpSessionId; point: AcpRewindPoint }) => Record<string, unknown>;
  /** The files restored and the ones that failed; `error` when the agent did not rewind. */
  readonly readResult: (result: unknown) => { restored: string[]; failed: string[]; error: string | null };
};

// ── The descriptor ───────────────────────────────────────────────────────────

export type AcpDialectBase = {
  readonly providerId: AcpProviderId;
  readonly displayName: string;
  readonly tier: AcpProviderTier;

  /** Executable names to look for, in order of preference. */
  readonly binaryNames: readonly string[];

  /** Build the process spawn plan. Pure: no file system reads, no spawns. */
  readonly buildSpawnPlan: (context: AcpSpawnContext) => AcpSpawnPlan;

  /** Map ADE's abstract mode to the provider's native config value. */
  readonly nativeModeValue?: (mode: string) => string;

  /** Map ADE's requested mode to the posture the supervision guard should enforce. */
  readonly supervisionPermissionMode?: (mode: string | null | undefined) => string | null | undefined;

  /**
   * Whether failure to apply the native mode must abort runtime setup: always,
   * or only for the native modes this names (a mode whose fallback would be
   * broader than the one picked).
   */
  readonly modeSetupRequired?: boolean | ((nativeModeValue: string) => boolean);

  /**
   * True when the agent has no full-access mode of its own: ADE's Full access
   * opens it in an asking mode and ADE answers every permission request.
   */
  readonly hostAnswersFullAccess?: boolean;

  /**
   * The `_meta` that adds text to the agent's system prompt, for an agent
   * with that channel. ADE's lane guidance then rides `session/new`,
   * `session/resume` and `session/load` (sent again on each, since the agent
   * does not keep it) instead of the first user turn.
   */
  readonly systemPromptMeta?: (append: string) => Record<string, unknown>;

  /**
   * How this agent loads extra skill folders for one session, for DAEX's
   * bundled skills (`nativeSkillDirs` on the session). `meta` rides every
   * entry call's `_meta` (merged with `systemPromptMeta`); `params` are
   * top-level fields of `session/new` only, for an agent that keeps a
   * session's folders across `session/load` and `session/resume`. Absent: the
   * agent has no such channel, and DAEX's prose fallback applies.
   */
  readonly nativeSkillDirs?: {
    readonly mechanism: SkillDeliveryMechanism;
    readonly meta?: (dirs: readonly string[]) => Record<string, unknown>;
    readonly params?: (dirs: readonly string[]) => Record<string, unknown>;
  };

  /**
   * For an agent that reports an upstream failure (a quota, an API error) as
   * a normal `end_turn`: taken before each prompt, it returns the check that
   * reads the turn's real outcome once the prompt answers. `null` when the
   * agent's evidence cannot be read; the turn is then judged as usual.
   */
  readonly turnOutcome?: (args: {
    sessionId: string;
    /** The spawn env, for an agent whose log lives under a configurable home (`KIMI_CODE_HOME`). */
    env?: NodeJS.ProcessEnv;
  }) => Promise<AcpTurnOutcomeCheck | null>;

  /**
   * Correct an agent's known protocol quirks in one `session/update` before
   * ADE reads it. Pure, and returns the update unchanged when nothing applies.
   */
  readonly normalizeSessionUpdate?: (update: AcpSessionUpdate) => AcpSessionUpdate;

  /**
   * The agent's question tool, when its answer is simply the next user
   * message: returns the questions a tool call asks, or null for any other
   * tool. ADE shows them as a question card whose answer it sends.
   */
  readonly asyncQuestions?: (toolName: string, args: unknown) => AcpAsyncQuestion[] | null;

  /**
   * Work the agent goes on doing after a turn ends (background subagents)
   * that ADE learns of outside ACP. Created once per runtime.
   */
  readonly backgroundWork?: (args: {
    sessionId: string;
    emit: (events: AcpBackgroundEvent[]) => void;
  }) => AcpBackgroundWork;

  /** The agent's read tool opens binary files (PDF, video) from a path. */
  readonly readsBinaryAttachments?: boolean;

  /**
   * A message sent while a turn runs that joins the running turn, when this
   * agent has a way to take one (`AcpSession.sendMidTurn`). Absent: a
   * message waits for the next turn on DAEX's queue. The provider profile's
   * `steer.inline` row states the same decision for the UI.
   */
  readonly midTurnMessage?: AcpMidTurnMessage;

  /**
   * The agent's own name for DAEX's `/compact`, when it is not `compact`
   * (Qwen's `compress`). The host lists that command as `compact`, so the
   * Compact control and the menu read one name, and sends a `/compact …`
   * prompt under the agent's name.
   */
  readonly compactCommand?: string;

  /**
   * Stop one subagent the agent reported (`chat.stopTask` on a helper row),
   * when the agent has a call for it. Absent: no per-subagent stop.
   */
  readonly subagentStop?: AcpSubagentStop;

  /**
   * Stop one background task the agent reported (`background_task_started`),
   * when its stop call is not the subagent one (Grok's `_x.ai/task/kill`).
   * `subagentId` carries the task id. Absent: such a row has no Stop.
   */
  readonly backgroundTaskStop?: AcpSubagentStop;

  /**
   * Stop all the agent's background work for a Stop that ends it
   * (`AcpStopAllBackground`). Absent: the Stop menu's background choices stay
   * off. The profile's `stop.background` row states the same decision.
   */
  readonly stopAllBackground?: AcpStopAllBackground;

  /**
   * How the agent announces a turn it starts on its own to report that a
   * background task ended (Grok's auto-wake, Qwen's notification drain). Both
   * also start one for a task the user stopped, and the model then answers
   * its own kill notice. DAEX cancels such a turn when it reports a task DAEX
   * just stopped (`AcpSession.dropReportTurnsFor`), and never any other turn.
   * `methods` are the notifications to read (`session/update` reads the
   * update payload); `read` returns the task id the turn reports, or null.
   * Absent: the agent never starts a turn of its own for a stopped task, or
   * DAEX cannot tell it apart.
   */
  readonly backgroundReportTurn?: AcpBackgroundReportTurn;

  /** A fresh `AcpSubagentTracker` for each session, when subagents ride the agent's tool calls or their `_meta`. */
  readonly subagentTracker?: () => AcpSubagentTracker;

  /**
   * A subagent's own transcript (`AcpSubagentTranscript`). Absent: the row
   * shows what its start and end signals carried. The profile's
   * `subagents.canViewFullTranscript` states the same decision for the UI.
   */
  readonly subagentTranscript?: AcpSubagentTranscript;

  /**
   * A subagent's own transcript read from the agent's stored files, not a
   * session (`AcpStoredSubagentTranscript`). Asked before `subagentTranscript`
   * and with no live runtime too. The profile's
   * `subagents.canViewFullTranscript` states the same decision for the UI.
   */
  readonly storedSubagentTranscript?: AcpStoredSubagentTranscript;

  /**
   * Rewind to an earlier prompt through the agent's own checkpoints
   * (`chat.rewindFiles`). Absent: the agent has none. The profile's
   * `rewind` row states the same decision for the UI.
   */
  readonly rewind?: AcpRewind;

  /**
   * Read the goal's status back from the agent (`AcpGoalStatus`). Absent: the
   * goal card shows what DAEX sent. The profile's `goals.status` row says
   * `reported` exactly when this is present.
   */
  readonly goalStatus?: AcpGoalStatus;

  /**
   * Pause, resume and clear the goal at once, during a turn too
   * (`AcpGoalControl`). Absent: those go as `/goal …` between turns. The
   * profile's `goals.controlsDuringTurn` row says the same.
   */
  readonly goalControl?: AcpGoalControl;

  readonly cancelStyle: AcpCancelStyle;

  /**
   * Environment keys that must match before two chats share one process. Add a
   * key here only when a different value changes how the agent behaves. Adding
   * a per-chat key would defeat pooling completely.
   */
  readonly poolEnvKeys: readonly string[];

  /**
   * True when a session may not share a process with another session. The host
   * gives such a dialect a private pool key, so eviction never crosses chats.
   */
  readonly oneProcessPerSession: boolean;

  /**
   * For an agent with no `session/close` whose process ends with the chat: the
   * request that closes the session first, so the agent saves it before the
   * kill (Qwen's `qwen/control/session/close`). Bounded; a failure still kills.
   */
  readonly closeBeforeKill?: (args: { sessionId: AcpSessionId }) => { method: string; params: Record<string, unknown> };

  /**
   * Never advertise `fs` unless this is true. Grok proxies binary reads through
   * the text file system and corrupts assets, so it stays false there. It is
   * false for every dialect today; the flag exists so a future dialect can opt
   * in explicitly rather than by omission.
   */
  readonly advertiseFsCapability: boolean;

  /** Advertise the `terminal` client capability at `initialize`. */
  readonly advertiseTerminalCapability: boolean;

  /** Extra `_meta` to stamp on the `initialize` request. */
  readonly initializeMeta: Readonly<Record<string, unknown>> | null;

  /**
   * Client capabilities an agent turns on only when the client opts in, sent
   * as `clientCapabilities._meta` at `initialize` (Devin's
   * `cognition.ai/revert`). Absent: no `_meta`.
   */
  readonly clientCapabilityMeta?: Readonly<Record<string, unknown>>;

  /** Identity ADE reports as the client. */
  readonly clientInfo: { name: string; title: string; version: string };

  /**
   * Notifications to send right after `session/new` succeeds. Grok needs one
   * here to switch off the auto-approve mode it reads from the user's Claude
   * settings file.
   */
  readonly postSessionNewNotifications: (args: {
    sessionId: AcpSessionId;
  }) => AcpOutboundNotification[];

  /**
   * Return true to show a slash command in ADE's picker. Some agents advertise
   * commands that only their own terminal UI can run. Those commands reach the
   * model as plain text if a user picks them, so they are filtered out here.
   */
  readonly includeSlashCommand: (command: AcpAvailableCommand) => boolean;

  /**
   * Extension notifications that carry telemetry, keyed by the exact method
   * name. Grok's usage, model catalog, subagents, and compaction all ride
   * these. A reader returns no signals for a payload it does not recognize,
   * which is how Grok's spinner hint on the same method stays silent.
   */
  readonly extensionNotifications: Readonly<Record<string, AcpExtensionNotificationReader>>;

  /** Reads `usage_update` and the prompt result. Every dialect reads usage. */
  readonly usage: AcpPresentCapability<AcpUsageBehavior>;

  /** Reader for the provider's own on-disk usage ledger, when it keeps one. */
  readonly localUsage: AcpCapability<AcpLocalUsageBehavior>;

  /** Who pays for this provider's turns, from local non-secret config. */
  readonly readAccount: AcpAccountReader;

  /**
   * True when the agent reports context size but never reports a compaction.
   * The host then infers one from a sharp drop in `usage_update.used`.
   */
  readonly inferCompaction: boolean;

  /**
   * True when the agent sends its `usage_update` only after the turn settles,
   * after the `session/prompt` result. The host waits briefly for it so the
   * turn's context figure is this turn's, not the last one's.
   */
  readonly usageUpdateAfterTurn: boolean;

  /**
   * Turn a model id the agent reports (config option, extension notification)
   * into the plain model name. Absent means the id is already plain.
   */
  readonly modelIdFromAgent?: (raw: string) => string;

  /**
   * One short line that explains why this agent can serve a model other than
   * the one ADE asked for. It follows the served-model notice.
   */
  readonly servedModelMismatchNote?: string;

  /**
   * Config option that carries the model when the dialect selects it through a
   * config option rather than `session/set_model`. Defaults to `model`; Devin
   * Cloud names it `devin_version`.
   */
  readonly modelConfigOptionId?: string;

  /**
   * True when user messages the agent reports outside an ADE-dispatched turn
   * are real messages ADE has not seen: a replayed history on first attach, or
   * a message someone sent from the provider's own web app. Inside an ADE turn
   * they are the echo of ADE's own send and stay dropped.
   */
  readonly echoRemoteUserMessages?: boolean;

  /**
   * True when a stored session the agent cannot rejoin is safe to give up for
   * a new one: its `session/load` failed inside the agent (-32603), or its
   * process exited during the rejoin. Off by default, because the stored
   * session may still be good (a Devin Cloud session is paid, remote work), so
   * the error is the open's error and the id is kept. A session the agent says
   * it has not got (-32002) opens a new one for every dialect.
   */
  readonly loadFailureOpensNewSession?: boolean;

  /** Absent when the agent takes no reasoning effort through a config option. */
  readonly reasoningEffortOption?: AcpReasoningEffortOption;

  readonly sessionIdPersistence: AcpSessionIdPersistence;

  readonly authProbe: AcpAuthProbe;

  /**
   * One line per known hole, for the first-use degradation note. Keep each line
   * short, factual, and about behavior the user can see.
   */
  readonly degradationNotes: readonly string[];

  /** Optional mode-specific degradation note, emitted only for that mode. */
  readonly degradationNoteForMode?: (permissionMode: string | null | undefined) => string | null;

  /**
   * Optional model-specific degradation note (the provider's model token),
   * read at each send, so a switch onto that model shows it then.
   */
  readonly degradationNoteForModel?: (modelToken: string | null) => string | null;

  /**
   * Optional note for a send that carries an audio file the agent cannot
   * take, shown only on such a send (never as a first-use note).
   */
  readonly audioAttachmentNote?: string;

  /** Optional capabilities. Present ones carry their behavior. */
  readonly sessionConfig: AcpCapability<AcpSessionConfigBehavior>;
  readonly modelSelection: AcpCapability<AcpModelSelectionBehavior>;
  readonly mcpInjection: AcpCapability<AcpMcpInjectionBehavior>;
  readonly imagePrompts: AcpCapability<AcpImagePromptBehavior>;

  /**
   * Session config option ids this dialect sets. When `mode` is in the list,
   * the agent takes ADE's permission posture through that option. Grok lists
   * only `model` and `reasoning_effort`, because its posture rides spawn flags.
   */
  readonly configOptionIds: readonly string[];
};

export type AcpDialect = AcpDialectBase & AcpCloseContract & AcpLoadContract;

/**
 * Identity helper that pins a descriptor to the `AcpDialect` contract at its
 * definition site. Without it a dialect file only fails to typecheck where it
 * is consumed, which hides the error from the file that caused it.
 */
export function defineAcpDialect<const T extends AcpDialect>(dialect: T): T {
  return dialect;
}

// ── Host-facing callbacks ────────────────────────────────────────────────────

export type AcpSlashCommand = {
  name: string;
  description: string;
  /** Hint text the agent supplies for a command that takes an argument. */
  inputHint: string | null;
};

export type AcpConfigOptionSnapshot = {
  options: AcpSessionConfigOption[];
  currentModeId: string | null;
  availableModeIds: string[];
};

/** Exhaustiveness guard. Replaces a switch default. */
export function assertNever(value: never, label: string): never {
  throw new Error(`${label}: unexpected value ${JSON.stringify(value)}`);
}
