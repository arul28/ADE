import { BRAND } from "../../../shared/brand";
import { isSandboxUnsupportedFailureText, type ChatErrorPresentation } from "../../../shared/chatErrorPresentation";

export type CursorSdkChatMode = "agent" | "ask" | "plan";
export type CursorSdkApprovalPolicy = "on-request" | "read-only" | "never";
export type CursorSdkAgentMode = "agent" | "plan";

export type CursorSdkErrorDetail = {
  message?: string;
  code?: string;
  status?: number;
  isRetryable?: boolean;
  requestId?: string;
  operation?: string;
  endpoint?: string;
  name?: string;
  /** The server's retry hint (`CursorSdkError.retryAfterMs`, @cursor/sdk 1.5+). */
  retryAfterMs?: number;
  /** Unix seconds when the rate-limit window resets (`RateLimitError.rateLimit.reset`, `X-RateLimit-Reset`). */
  rateLimitReset?: number;
};

/**
 * When a Cursor rate limit lifts (ms), from the error's retry hint
 * (`retryAfterMs`) or its `X-RateLimit-Reset` (@cursor/sdk 1.5.2
 * `RateLimitError`), or null when it carries neither or both are past. The
 * usage-limit auto-continue reads it (`usageLimitResetAtMs`).
 */
export function cursorSdkRateLimitResetAtMs(
  detail: Pick<CursorSdkErrorDetail, "retryAfterMs" | "rateLimitReset"> | null | undefined,
  now: number = Date.now(),
): number | null {
  const waitMs = detail?.retryAfterMs != null && detail.retryAfterMs > 0
    ? detail.retryAfterMs
    : detail?.rateLimitReset != null
      ? detail.rateLimitReset * 1000 - now
      : null;
  if (waitMs == null || !Number.isFinite(waitMs) || waitMs <= 0) return null;
  return now + waitMs;
}

/**
 * "Cursor's limit resets in about 5 minutes." from a rate-limit error's retry
 * hint or reset time, or null when it carries neither. Relative on purpose: the
 * chat may be read on another machine in another time zone.
 */
export function cursorSdkRateLimitResetText(
  detail: Pick<CursorSdkErrorDetail, "retryAfterMs" | "rateLimitReset"> | null | undefined,
  now: number = Date.now(),
): string | null {
  const resetAt = cursorSdkRateLimitResetAtMs(detail, now);
  if (resetAt == null) return null;
  const waitMs = resetAt - now;
  const minutes = Math.ceil(waitMs / 60_000);
  const hours = Math.round(waitMs / 3_600_000);
  const days = Math.round(waitMs / 86_400_000);
  const when = waitMs < 60_000
    ? "in under a minute"
    : minutes < 90
      ? `in about ${minutes} minute${minutes === 1 ? "" : "s"}`
      : hours < 36
        ? `in about ${hours} hours`
        : `in about ${days} days`;
  return `Cursor's limit resets ${when}.`;
}

export type CursorSdkErrorKind = "auth" | "rate_limit" | "network" | "busy" | "not_found" | "configuration" | "mcp_policy" | "worker_exit" | "unknown";

export type CursorSdkPermissionPolicy = {
  chatMode: CursorSdkChatMode;
  approvalPolicy: CursorSdkApprovalPolicy;
  /**
   * The session runs under ADE's `full-auto` permission mode. This is a
   * permission-mode marker only: it separates full-auto sessions into their own
   * worker pool and labels logs. It deliberately does NOT map onto the Cursor
   * SDK's `local.force` — that option expires an active run, which is a
   * recovery action, not a permission level. See `forceExpireActiveRun`.
   */
  fullAuto: boolean;
  hardGuards: boolean;
  /**
   * An external embedder asked to withhold the user's own MCP configuration
   * from this chat. Cursor has no "managed servers only" switch, so this rides
   * a trimmed `local.settingSources`. Optional so every existing policy literal
   * stays valid and unchanged.
   */
  strictMcpConfig?: boolean;
  /**
   * Cursor Auto-review for local tool calls (`local.autoReview`). Backs ADE's
   * middle-trust `agent` mode. This is a boolean on `local`, not an SDK `mode`
   * value — never pass `"auto"` as `AgentOptions.mode` (only `"agent"` | `"plan"`).
   */
  autoReview: boolean;
  /**
   * Local-only built-in tool allowlist (`AgentOptions.tools`). Omitted means
   * the SDK default toolset. The SDK does not persist this: pass it again on
   * every `resumeAgent`. Combining `tools` with `cloud` throws
   * `ConfigurationError` — never set this on cloud create.
   */
  tools?: readonly string[];
  /**
   * Local-only built-in tool denylist (`AgentOptions.disallowedTools`). Deny
   * wins when combined with `tools`. Same local-only / resume / no-cloud rules
   * as `tools`.
   */
  disallowedTools?: readonly string[];
};

export type CursorSdkModelParameterValue = {
  id: string;
  value: string;
};

export type CursorSdkHookDecision =
  | {
      permission: "allow";
    }
  | {
      permission: "deny";
      user_message: string;
      agent_message: string;
    };

export type CursorSdkHookRequest = {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  cwd: string;
  raw: unknown;
  toolInput?: unknown;
  risk: "read" | "write" | "shell" | "network" | "task" | "unknown";
  reason?: string | null;
};

export type CursorSdkWorkerInit = {
  sessionId: string;
  laneRoot: string;
  /** Project root that owns `.ade/attachments`. Used by the lane path guard. */
  projectRoot: string;
  userHomeDir: string;
  stateRoot: string;
  socketPath: string;
  modelSdkId: string;
  modelParams?: CursorSdkModelParameterValue[];
  apiKey?: string | null;
  agentId?: string | null;
  agentName?: string | null;
  policy: CursorSdkPermissionPolicy;
  /**
   * Inline MCP servers (the CTO lease, caller-injected servers). The worker
   * sends them with each local send, never on the agent: Cursor checks an
   * agent's own servers against the team MCP policy on every run, even when a
   * send replaces them, so a server left on the agent could never be dropped.
   */
  mcpServers?: Record<string, unknown>;
  /**
   * Extra Cursor workspace roots (`LocalAgentOptions.dirs`) that carry ADE's
   * bundled agent skills as `<root>/.agents/skills/<name>/SKILL.md`.
   *
   * The main process materializes the shim and passes the root here; the worker
   * never derives it. `ADE_HOME` is on the worker env denylist, and the worker
   * runs with `HOME` rewritten to the Cursor state home, so it cannot resolve
   * the ADE-owned shim location on its own.
   */
  agentSkillDirs?: string[];
  /**
   * Register ADE's `preCompact` hook so Cursor's compactions reach chat as
   * provider-reported events. On unless this is `false` or the worker env sets
   * `ADE_CURSOR_PRECOMPACT_HOOK=0`.
   */
  preCompactHook?: boolean;
};

/**
 * `sdk_event` type the worker posts for a Cursor compaction, seen through the
 * stream's `summary` messages or the `preCompact` hook. It rides the SDK
 * message channel so the main process maps it next to the stream it interleaves
 * with.
 */
export const CURSOR_SDK_COMPACTION_EVENT = "ade_cursor_compaction";

export type CursorSdkCompactionWireEvent = {
  type: typeof CURSOR_SDK_COMPACTION_EVENT;
  phase: "started" | "completed" | "failed";
  /** 1-based compaction count within the run. */
  seq: number;
  trigger: "manual" | "auto";
  /** Context occupancy Cursor reported when it decided to compact. */
  contextTokens?: number;
  contextWindowSize?: number;
  contextUsagePercent?: number;
  model?: string;
  durationMs?: number;
  failReason?: "interrupted" | "provider_error";
  /** The model could not write a summary, so Cursor saved a shortened copy of the chat instead. */
  fallback?: boolean;
  /** What closed it: Cursor's summary message, the next stream event, or the run ending. */
  closedBy?: "summary" | "next_event" | "run_end";
};

/**
 * `sdk_event` type the worker posts for a running shell call's output, read
 * from the SDK's `shell-tool-call-delta` updates (`onDelta`) and joined by
 * `createCursorSdkShellOutputBuffer`. Live only: the finished call's output is
 * what the chat stores.
 */
export const CURSOR_SDK_SHELL_OUTPUT_EVENT = "ade_cursor_shell_output";

export type CursorSdkShellOutputWireEvent = {
  type: typeof CURSOR_SDK_SHELL_OUTPUT_EVENT;
  call_id: string;
  /** stdout and stderr in the order they arrived. */
  text: string;
};

/**
 * Set on a forwarded `status` event once a `summary` message or the
 * `preCompact` hook reported a compaction in the run, so the text-matching
 * compaction fallback stays quiet.
 */
export const CURSOR_SDK_COMPACTION_SIGNAL_MARK = "adePreCompactHook";

/** Set on the result of a `/compact` that did not run, with the reason. */
export const CURSOR_SDK_COMPACT_SKIPPED_KEY = "adeCompactSkipped";

export type CursorSdkCompactSkipped = "empty" | "cut_off_run";

export function readCursorSdkCompactSkipped(result: unknown): CursorSdkCompactSkipped | null {
  const value = result && typeof result === "object"
    ? (result as Record<string, unknown>)[CURSOR_SDK_COMPACT_SKIPPED_KEY]
    : null;
  return value === "empty" || value === "cut_off_run" ? value : null;
}

/** Key of the per-turn telemetry the worker attaches to a local run result. */
export const CURSOR_SDK_TURN_TELEMETRY_KEY = "adeTurnTelemetry";

export type CursorSdkTurnTelemetry = {
  /** Cursor login email, from `Cursor.me()` or a hook payload's `user_email`. */
  accountEmail?: string;
  /** Concrete model a hook payload named while an `auto` selection ran. */
  servedModel?: string;
};

/** What the worker returns from `agent.getUsage` when Cursor refuses it for the account. */
export type CursorSdkUsageUnavailableResult = { adeUsageUnavailable: "feature_unavailable" };

export const CURSOR_SDK_USAGE_UNAVAILABLE: CursorSdkUsageUnavailableResult = {
  adeUsageUnavailable: "feature_unavailable",
};

/**
 * `Agent.getUsage` answers `[feature_unavailable] This feature is not available
 * for your account` on plans without the usage API. That is a capability, not
 * a failure.
 */
export function isCursorSdkFeatureUnavailableText(...texts: Array<string | null | undefined>): boolean {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  return joined.includes("feature_unavailable") || joined.includes("not available for your account");
}

/**
 * A local Cursor agent's goal, read after a run from its latest checkpoint
 * (@cursor/sdk 1.5.2 `ConversationStateStructure.goalState`, written by the
 * model's `create_goal` / `update_goal` tools). The SDK's stream drops those
 * tool calls, so the checkpoint is the only place DAEX can see the goal.
 */
export type CursorSdkGoalReading = {
  goalId: string | null;
  objective: string;
  /** Cursor's `GoalStatus`, lower-cased. */
  status: "active" | "paused" | "complete" | "cleared" | "unspecified";
  /** How many times Cursor continued the goal after a turn ended. */
  continuationCount: number | null;
  activeDurationMs: number | null;
};

const CURSOR_GOAL_STATUS_BY_NUMBER: ReadonlyArray<CursorSdkGoalReading["status"]> = [
  "unspecified",
  "active",
  "paused",
  "complete",
  "cleared",
];

function cursorGoalNumber(value: unknown): number | null {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/**
 * The goal in a checkpoint (a proto message, or its JSON form), or null when
 * the checkpoint holds none. Cursor keeps a cleared goal in the state with
 * status CLEARED, so a reader treats `cleared` as no goal.
 */
export function cursorSdkGoalFromCheckpoint(checkpoint: unknown): CursorSdkGoalReading | null {
  if (!checkpoint || typeof checkpoint !== "object") return null;
  const state = checkpoint as Record<string, unknown>;
  const goal = state.goalState ?? state.goal_state;
  if (!goal || typeof goal !== "object") return null;
  const record = goal as Record<string, unknown>;
  const objective = typeof record.objective === "string" ? record.objective.trim() : "";
  if (!objective) return null;
  const rawStatus = record.status;
  const status: CursorSdkGoalReading["status"] = (() => {
    const index = cursorGoalNumber(rawStatus);
    if (index != null) return CURSOR_GOAL_STATUS_BY_NUMBER[index] ?? "unspecified";
    const word = String(rawStatus ?? "").trim().toLowerCase().replace(/^goal_status_/, "");
    return (CURSOR_GOAL_STATUS_BY_NUMBER as readonly string[]).includes(word)
      ? word as CursorSdkGoalReading["status"]
      : "unspecified";
  })();
  const goalId = record.goalId ?? record.goal_id;
  return {
    goalId: typeof goalId === "string" && goalId.trim() ? goalId.trim() : null,
    objective,
    status,
    continuationCount: cursorGoalNumber(record.continuationCount ?? record.continuation_count),
    activeDurationMs: cursorGoalNumber(record.activeDurationMs ?? record.active_duration_ms),
  };
}

/**
 * Worker-IPC image reference. Prefer `path` or `url` — never put multi-megabyte
 * screenshot bytes on this object. The worker materializes `{ data, mimeType }`
 * for `@cursor/sdk` locally. `data` remains for tests and tiny inline cases.
 * Path images include `rootPath` so the worker re-opens through the same
 * attachment sandbox the main process used to use.
 */
export type CursorSdkUserImage =
  | { path: string; mimeType: string; rootPath: string }
  | { data: string; mimeType: string }
  | { url: string };

export type CursorSdkSendPrompt = {
  promptText: string;
  images?: CursorSdkUserImage[];
  modelSdkId?: string | null;
  modelParams?: CursorSdkModelParameterValue[];
  /**
   * Maps to the SDK's `local.force` ("expire the currently active persisted
   * run before starting this message as a new follow-up run"). Set only on
   * ADE's automatic recovery re-send, where the previous run may still be
   * registered as active on a thread that stopped answering. Normal sends must
   * never set it — expiring a genuinely running turn would drop its output.
   */
  forceExpireActiveRun?: boolean;
  idempotencyKey?: string | null;
  mode?: CursorSdkAgentMode;
  /** Run `agent.summarize()` instead of sending `promptText` (ADE's `/compact`). */
  summarize?: boolean;
  /**
   * Start this prompt on a brand-new local agent instead of continuing the
   * worker's current conversation.
   *
   * Chat never sets this: a chat turn is a follow-up by definition. One-shot
   * callers (titles, status lines, commit messages, PR descriptions) share one
   * warm worker per workspace, so without a reset every later one-shot would
   * carry the previous one-shot's prompt and answer in its context. The worker
   * closes the previous agent before it creates the replacement.
   */
  resetConversation?: boolean;
  /**
   * Inline MCP servers this chat already learned its Cursor team policy
   * blocks. The worker leaves them out up front, so a new worker for the same
   * chat does not fail a start on them again.
   */
  skipInlineMcpServers?: string[];
};

export type CursorSdkCloudRepoOverride = {
  url: string;
  startingRef?: string | null;
  prUrl?: string | null;
};

export type CursorSdkCloudSendStreamPayload = {
  apiKey?: string | null;
  promptText: string;
  images?: CursorSdkUserImage[];
  modelSdkId?: string | null;
  modelParams?: CursorSdkModelParameterValue[];
  idempotencyKey?: string | null;
  mode?: CursorSdkAgentMode;
  repoUrl: string;
  startingRef?: string | null;
  prUrl?: string | null;
  workOnCurrentBranch?: boolean;
  autoCreatePR?: boolean;
  skipReviewerRequest?: boolean;
  envType?: "cloud" | "pool" | "machine" | null;
  envName?: string | null;
  sessionId?: string | null;
  laneId?: string | null;
  projectId?: string | null;
  linearIssueId?: string | null;
  envVars?: Record<string, string> | null;
};

export type CursorSdkCloudFollowupPayload = {
  apiKey?: string | null;
  agentId: string;
  promptText: string;
  images?: CursorSdkUserImage[];
  modelSdkId?: string | null;
  modelParams?: CursorSdkModelParameterValue[];
  idempotencyKey?: string | null;
  mode?: CursorSdkAgentMode;
};

export type CursorSdkCloudRunCancelPayload = {
  apiKey?: string | null;
  agentId: string;
  runId: string;
};

export type CursorSdkCloudArtifactDescriptor = {
  path: string;
  sizeBytes: number;
  updatedAt: string;
};

export type CursorSdkCloudArtifactDownloadResult = {
  path: string;
  contents: string;
  mimeType: string | null;
  sizeBytes: number;
};

export type CursorSdkCloudRunStartedResult = {
  agentId: string;
  runId: string;
  agentName?: string | null;
  modelSdkId?: string | null;
  status?: string;
};

/**
 * What `Run.steer()` did with a message pushed into a live local run.
 *
 * `complete_delivered` means the turn took ownership: the host must drop its
 * staged row. `revert_to_followup` means the turn refused it and the host still
 * owns it, so it has to go out as an ordinary next-turn message.
 *
 * `unsupported` is ADE's own third value, not the SDK's, and it is
 * diagnostics-only: every caller treats it exactly as `revert_to_followup`. The
 * distinction exists so a log line can tell a missing steer channel from a live
 * refusal. Do not add a branch for it.
 */
export type CursorSdkSteerOutcome = "complete_delivered" | "revert_to_followup" | "unsupported";

export type CursorSdkWorkerRequest =
  | { type: "init"; requestId: string; payload: CursorSdkWorkerInit }
  | { type: "send"; requestId: string; payload: CursorSdkSendPrompt }
  | { type: "policy_update"; requestId: string; payload: CursorSdkPermissionPolicy }
  | { type: "cancel"; requestId: string }
  | {
    type: "steer";
    requestId: string;
    /** `cloudRunId`: steer that Cursor Cloud run instead of the local one. */
    payload: { text: string; cloudRunId?: string | null };
  }
  | { type: "dispose"; requestId: string }
  | { type: "catalog.models"; requestId: string; payload: { apiKey?: string | null } }
  | { type: "catalog.repositories"; requestId: string; payload: { apiKey?: string | null } }
  | {
      type: "cloud.agents.list";
      requestId: string;
      payload: { apiKey?: string | null; includeArchived?: boolean; limit?: number; cursor?: string | null };
    }
  | {
      type: "cloud.runs.list";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; limit?: number; cursor?: string | null };
    }
  | {
      type: "cloud.run.get";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; runId: string };
    }
  | {
      type: "cloud.agent.get";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string };
    }
  | {
      type: "cloud.agent.archive";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string };
    }
  | {
      type: "cloud.agent.unarchive";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string };
    }
  | {
      type: "cloud.agent.delete";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string };
    }
  | {
      type: "cloud.send.stream";
      requestId: string;
      payload: CursorSdkCloudSendStreamPayload;
    }
  | {
      type: "cloud.followup";
      requestId: string;
      payload: CursorSdkCloudFollowupPayload;
    }
  | {
      type: "cloud.run.cancel";
      requestId: string;
      payload: CursorSdkCloudRunCancelPayload;
    }
  | {
      type: "cloud.run.attach";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; runId: string };
    }
  | {
      type: "cloud.run.conversation";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; runId: string };
    }
  | {
      type: "cloud.artifacts.list";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string };
    }
  | {
      type: "cloud.artifacts.download";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; path: string };
    }
  | {
      type: "agent.getUsage";
      requestId: string;
      payload: { apiKey?: string | null; agentId: string; runId?: string | null };
    }
  | { type: "hook_response"; requestId: string; payload: CursorSdkHookDecision };

export type CursorSdkRuntime = "local" | "cloud";

export type CursorSdkWorkerResponse =
  | { type: "response"; requestId: string; ok: true; result?: unknown }
  | {
      type: "response";
      requestId: string;
      ok: false;
      error: string;
      errorCode?: string;
      errorDetail?: CursorSdkErrorDetail;
    }
  | { type: "ready"; agentId: string; modelSdkId: string; transport: "sdk" }
  | {
      type: "run_started";
      agentId: string;
      runId: string;
      modelSdkId?: string | null;
      modelParams?: CursorSdkModelParameterValue[];
      runtime?: CursorSdkRuntime;
      requestId?: string;
      sdkRequestId?: string;
    }
  | {
      type: "sdk_event";
      event: unknown;
      runtime?: CursorSdkRuntime;
      runId?: string;
      agentId?: string;
      requestId?: string;
      sdkRequestId?: string;
      errorDetail?: CursorSdkErrorDetail;
    }
  | {
      type: "run_result";
      result: unknown;
      runtime?: CursorSdkRuntime;
      runId?: string;
      agentId?: string;
      requestId?: string;
      sdkRequestId?: string;
      /**
       * Terminal run error detail read from the SDK run/result/store when a run
       * ends in ERROR. Cursor stream status events often carry no reason, so the
       * worker surfaces it here for logging + classification.
       */
      errorCode?: string;
      errorDetail?: CursorSdkErrorDetail;
      /**
       * Local runs only: the agent's goal from its latest checkpoint after the
       * run (`cursorSdkGoalFromCheckpoint`); null when it has none. Absent when
       * the read failed or the run was on Cursor Cloud.
       */
      goal?: CursorSdkGoalReading | null;
    }
  | {
      type: "run_status";
      runtime: CursorSdkRuntime;
      agentId: string;
      runId: string;
      status: string;
      requestId?: string;
      sdkRequestId?: string;
    }
  | { type: "hook_request"; requestId: string; request: CursorSdkHookRequest }
  /**
   * The hook that asked for `requestId` went away before ADE answered: the gate
   * script stopped waiting, or Cursor killed it. Nothing can use the answer, so
   * ADE retires the approval card instead of leaving it pending.
   */
  | { type: "hook_abandoned"; requestId: string }
  /**
   * The local agent's transport retry changed state (`local.onConnectionStateChange`,
   * @cursor/sdk 1.4.2+). `reconnecting` comes after the SDK's stall detector
   * gave up on the attempt; `connected` once the retried attempt makes progress.
   * A healthy run never sends either.
   */
  | {
      type: "connection_state";
      runtime: "local";
      state: "connected" | "reconnecting";
      attempt?: number;
      agentId?: string;
      runId?: string;
    }
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; message: string; detail?: unknown };

/**
 * True when an error string looks like a transport/network failure (HTTP/2
 * stream resets, dropped sockets, connection refused/timeouts) rather than a
 * model- or policy-level error. Callers use this to mark an error as
 * a transport failure. Matches on substrings so it works against both thrown
 * Error messages and the SDK run store's `errorCode` text (e.g.
 * "[internal] Stream closed with error code NGHTTP2_INTERNAL_ERROR").
 */
export function isCursorSdkTransportErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return lower.includes("nghttp2")
    || lower.includes("http/2")
    || lower.includes("econnreset")
    || lower.includes("econnrefused")
    || lower.includes("etimedout")
    // `[internal] write ECANCELED` / `EPIPE` / `write after end` are the
    // socket-side cousins of an NGHTTP2 reset: the SDK's write to the agent
    // stream was cancelled or the pipe was torn down under it. They poison the
    // server-side agent thread the same way, so they must classify as
    // transport failures rather than leaking raw internals into chat.
    || lower.includes("ecanceled")
    || lower.includes("epipe")
    || lower.includes("write after end")
    || lower.includes("socket hang up")
    || lower.includes("stream closed with error");
}

export function isCursorSdkBackoffErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return lower.includes("resource_exhausted")
    || lower.includes("resource exhausted")
    || lower.includes("rate_limited")
    || lower.includes("rate limited")
    || lower.includes("rate limit")
    || lower.includes("too many requests")
    || lower.includes("enhance_your_calm")
    || lower.includes("enhance your calm")
    || lower.includes("usage limits exceeded")
    || lower.includes("quota exceeded")
    || lower.includes("slow down")
    || lower.includes("back off")
    || isHttp429Text(lower);
}

/**
 * HTTP 429 named as a status ("HTTP 429", "status code 429", "code: 429",
 * "error 429"), never the digits inside another number: a Windows worker exit
 * reads "Cursor SDK worker exited (4294967295)", which a bare substring check
 * took for a rate limit.
 */
const HTTP_429_PATTERN = /(?:\bhttps?(?:\/[\d.]+)?|\bstatus(?:\s*code)?|\bcode|\berror)\W{0,3}429(?![\d.])/i;

function isHttp429Text(text: string | null | undefined): boolean {
  return Boolean(text) && HTTP_429_PATTERN.test(text ?? "");
}

/**
 * The Cursor worker process died or its IPC channel closed under a request.
 * The pool's own wording (`cursorSdkPool.ts`), so this is not a guess at
 * Cursor's text.
 */
export function isCursorSdkWorkerExitText(...texts: Array<string | null | undefined>): boolean {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  return joined.includes("cursor sdk worker exited (")
    || joined.includes("cursor sdk worker ipc channel is closed");
}

/** Card for a Cursor worker that stopped under a turn. */
export function presentCursorSdkWorkerExit(args: {
  message?: string | null;
  detail?: string | null;
}): ChatErrorPresentation {
  const technical = [args.message, args.detail]
    .map((line) => line?.trim())
    .filter((line, index, all): line is string => Boolean(line) && all.indexOf(line) === index)
    .join("\n");
  return {
    title: "Cursor stopped",
    body: "The Cursor worker stopped unexpectedly.",
    nextAction: "Send again to continue.",
    ...(technical ? { technicalDetail: technical } : {}),
  };
}

/**
 * Cursor's plan has no usage left for the chosen model ("You're out of usage.
 * Switch to Auto, or ask your admin to increase your limit"). It is a usage
 * limit, not a backoff: retrying the same model fails again at once, so it is
 * kept out of `isCursorSdkBackoffErrorText`, which the worker retries on.
 */
export function isCursorSdkUsageExhaustedText(text: string | null | undefined): boolean {
  if (!text) return false;
  const lower = text.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  return lower.includes("out of usage")
    || lower.includes("increase your limit")
    || lower.includes("usage limits exceeded");
}

/**
 * The exact text the Cursor SDK surfaces for an expired short-lived access
 * token. Kept here so the matcher, the bridge's fallback and the terminal
 * copy all read one greppable literal.
 */
export const CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT =
  "Authentication error If you are logged in, try logging out and back in.";

/**
 * The two halves of that sentence, split around the clause the SDK sometimes
 * reflows and stripped of the trailing period — matching both independently is
 * what keeps the check robust to the request-id suffix and to casing, without
 * widening it to "authentication error" alone.
 */
const STALE_ACCESS_TOKEN_FRAGMENTS = CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT
  .toLowerCase()
  .replace(/\.$/, "")
  .split(" if you are ");

/**
 * True for the one auth failure ADE can fix on its own: the SDK's short-lived
 * access token (exchanged once per executor from the user API key) expired
 * mid-session, and the SDK only re-exchanges on a Connect `Unauthenticated`
 * fault — never on this in-stream shape. Every later send on the same worker
 * then fails instantly with the identical text until the worker is replaced.
 *
 * Deliberately narrow: it must not match a genuinely bad API key ("Invalid API
 * key", 401/403), where retrying on a fresh worker would fail the same way.
 * The SDK spells this one exactly, as the error message and often again as the
 * structured `code`:
 *   "Authentication error If you are logged in, try logging out and back in."
 */
export function isCursorSdkStaleAccessTokenText(
  ...texts: Array<string | null | undefined>
): boolean {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  if (!joined) return false;
  return STALE_ACCESS_TOKEN_FRAGMENTS.every((fragment) => joined.includes(fragment));
}

/** One turn's suppressed stale-token failure, kept so it can be re-thrown. */
export type CursorSdkStaleTokenFailure = {
  turnId: string;
  message: string;
  code?: string;
  requestId?: string;
};

/**
 * Reads the worker's synthetic terminal `status: ERROR` event as a stale-token
 * failure, or returns null when it is any other error. One pass over
 * `adeErrorCode` / `adeErrorDetail` yields both the decision and the payload,
 * so the caller never re-reads the same four fields to build one.
 */
export function readCursorSdkStaleTokenFailure(
  event: unknown,
  turnId: string,
): CursorSdkStaleTokenFailure | null {
  const record = (event && typeof event === "object" ? event : null) as Record<string, unknown> | null;
  if (!record) return null;
  const detail = (record.adeErrorDetail && typeof record.adeErrorDetail === "object"
    ? record.adeErrorDetail
    : null) as Record<string, unknown> | null;
  const readString = (value: unknown): string | null => (
    typeof value === "string" && value.trim().length ? value.trim() : null
  );
  const errorCode = readString(record.adeErrorCode);
  const eventMessage = readString(record.message);
  const detailMessage = readString(detail?.message);
  const detailCode = readString(detail?.code);
  const requestId = readString(detail?.requestId);
  if (!isCursorSdkStaleAccessTokenText(errorCode, eventMessage, detailMessage, detailCode)) {
    return null;
  }
  return {
    turnId,
    message: detailMessage ?? errorCode ?? CURSOR_SDK_STALE_ACCESS_TOKEN_TEXT,
    ...(detailCode ? { code: detailCode } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

/** `agent.summarize()` on an agent with no saved conversation yet. */
export function isCursorSdkNothingToSummarizeText(text: string | null | undefined): boolean {
  return /no saved conversation to summarize/i.test(text ?? "");
}

export function isCursorSdkBusyErrorText(text: string | null | undefined): boolean {
  const lower = text?.toLowerCase() ?? "";
  return lower.includes("agent_busy")
    || lower.includes("agent busy")
    || lower.includes("already has an active run")
    // The local store's wording, which has no "an".
    || lower.includes("already has active run")
    || lower.includes("active run in progress")
    || lower.includes("already running another task");
}

/**
 * `@cursor/sdk` 1.5+ fails the local agent with `InlineMcpServersBlockedError`
 * when the Cursor team's MCP policy refuses a server passed in `mcpServers`,
 * which is how ADE hands Cursor its own tools. The text is
 * "Inline mcpServers were rejected by team MCP policy and were not started:
 * <name> (<reason>): <message>".
 */
export function isCursorSdkInlineMcpBlockedText(...texts: Array<string | null | undefined>): boolean {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  return joined.includes("inlinemcpserversblockederror")
    || joined.includes("inline mcpservers were rejected by team mcp policy");
}

const INLINE_MCP_BLOCKED_ERROR_NAME = "InlineMcpServersBlockedError";
const INLINE_MCP_BLOCKED_LIST_MARKER = "were not started:";

/** Server names from the SDK's text, `<name> (<reason>): <message>` joined by "; ". */
function parseCursorSdkInlineMcpBlockedNames(text: string): string[] {
  const at = text.indexOf(INLINE_MCP_BLOCKED_LIST_MARKER);
  if (at < 0) return [];
  const list = text.slice(at + INLINE_MCP_BLOCKED_LIST_MARKER.length);
  const names: string[] = [];
  for (const match of list.matchAll(/(?:^|;)\s*([^;()\n]+?)\s+\([^()\n]*\):/g)) {
    const name = match[1]?.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The inline MCP servers a Cursor team policy blocked, read from a failed
 * send: the SDK's `InlineMcpServersBlockedError` (often the `cause` of an
 * `UnknownAgentError`) lists them in `servers`, and its message names them
 * too. Null when the error is not that refusal; an empty list when it is but
 * names no server the caller could match.
 */
export function readCursorSdkBlockedInlineMcpServers(error: unknown): string[] | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let blocked = false;
  const fromText: string[] = [];
  for (let depth = 0; depth < 8 && current != null && !seen.has(current); depth += 1) {
    seen.add(current);
    if (typeof current === "string") {
      if (isCursorSdkInlineMcpBlockedText(current)) {
        blocked = true;
        fromText.push(...parseCursorSdkInlineMcpBlockedNames(current));
      }
      break;
    }
    if (typeof current !== "object") break;
    const record = current as { name?: unknown; message?: unknown; servers?: unknown; cause?: unknown };
    if (record.name === INLINE_MCP_BLOCKED_ERROR_NAME && Array.isArray(record.servers)) {
      const names = record.servers.flatMap((server: unknown) => {
        const name = server && typeof server === "object" ? (server as { name?: unknown }).name : server;
        return typeof name === "string" && name.trim() ? [name.trim()] : [];
      });
      if (names.length) return [...new Set(names)];
      blocked = true;
    }
    const message = typeof record.message === "string" ? record.message : "";
    if (record.name === INLINE_MCP_BLOCKED_ERROR_NAME || isCursorSdkInlineMcpBlockedText(message)) {
      blocked = true;
      fromText.push(...parseCursorSdkInlineMcpBlockedNames(message));
    }
    current = record.cause;
  }
  return blocked ? [...new Set(fromText)] : null;
}

/**
 * `sdk_event` type the worker posts once a Cursor turn started without the
 * inline MCP servers a team policy blocked. The main process shows the chat's
 * one notice for them and asks later sends to skip them.
 */
export const CURSOR_SDK_INLINE_MCP_OMITTED_EVENT = "ade_cursor_inline_mcp_omitted";

export type CursorSdkInlineMcpOmittedWireEvent = {
  type: typeof CURSOR_SDK_INLINE_MCP_OMITTED_EVENT;
  servers: string[];
};

/** Inline servers minus the skipped names, or undefined when none is left. */
export function withoutCursorSdkInlineMcpServers(
  servers: Record<string, unknown> | null | undefined,
  skip: Iterable<string>,
): Record<string, unknown> | undefined {
  if (!servers) return undefined;
  const skipped = new Set(skip);
  const kept = Object.entries(servers).filter(([name]) => !skipped.has(name));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * Sends a Cursor turn with the inline MCP servers it should carry. When a team
 * MCP policy refuses the start, it sends once more without the servers the
 * refusal names (all inline servers when it names none this turn sent). The
 * SDK names every blocked server in one refusal, so one retry is enough; a
 * second refusal, or one with nothing left to drop, is thrown as it came.
 *
 * `newlyBlocked` is set only once the retry started, so a retry that fails for
 * another reason leaves the next turn to find the block, and say so, again.
 */
export async function sendCursorSdkSkippingBlockedInlineMcp<T>(args: {
  servers: Record<string, unknown> | null | undefined;
  skip: Iterable<string>;
  send: (servers: Record<string, unknown> | undefined, retry: { omitted: string[] } | null) => Promise<T>;
}): Promise<{ result: T; newlyBlocked: string[] }> {
  const skip = new Set(args.skip);
  const first = withoutCursorSdkInlineMcpServers(args.servers, skip);
  try {
    return { result: await args.send(first, null), newlyBlocked: [] };
  } catch (error) {
    const named = readCursorSdkBlockedInlineMcpServers(error);
    if (named === null || !first) throw error;
    const matched = Object.keys(first).filter((name) => named.includes(name));
    const omitted = matched.length ? matched : Object.keys(first);
    const result = await args.send(withoutCursorSdkInlineMcpServers(first, omitted), { omitted });
    return { result, newlyBlocked: omitted };
  }
}

/**
 * The line a Cursor agent gets on a turn whose inline MCP servers were left
 * out, so instructions that name their tools do not send it looking for them.
 */
export function cursorSdkOmittedInlineMcpPromptNote(servers: readonly string[]): string {
  return `Note from ${BRAND.NAME}: your Cursor team's MCP policy blocks the MCP server${servers.length === 1 ? "" : "s"} ${servers.join(", ")}, so ${servers.length === 1 ? "it was" : "they were"} not started and ${servers.length === 1 ? "its" : "their"} tools are not available in this chat. Do not try to call them; if a task needs them, tell the user.`;
}

/** Card for a chat Cursor refused to start because team policy blocked ADE's tools. */
export function presentCursorSdkInlineMcpBlocked(args: {
  message?: string | null;
  detail?: string | null;
}): ChatErrorPresentation {
  const technical = [args.message, args.detail]
    .map((line) => line?.trim())
    .filter((line, index, all): line is string => Boolean(line) && all.indexOf(line) === index)
    .join("\n");
  return {
    title: `Cursor blocked ${BRAND.NAME}'s tools`,
    body: `Your Cursor team's MCP policy blocked the tools ${BRAND.NAME} gives this chat, so Cursor did not start it.`,
    nextAction: "Ask a Cursor team admin to allow these MCP servers, or use another provider for this chat.",
    ...(technical ? { technicalDetail: technical } : {}),
  };
}

export function classifyCursorSdkErrorText(
  ...texts: Array<string | null | undefined>
): CursorSdkErrorKind {
  const joined = texts.filter(Boolean).join("\n").toLowerCase();
  if (!joined) return "unknown";
  // First: the policy's own reason is quoted in the text and can contain any
  // word the matchers below look for ("forbidden", "network", "429").
  if (isCursorSdkInlineMcpBlockedText(joined)) return "mcp_policy";
  if (isCursorSdkBusyErrorText(joined)) return "busy";
  if (isCursorSdkBackoffErrorText(joined) || isCursorSdkUsageExhaustedText(joined)) return "rate_limit";
  if (isCursorSdkTransportErrorText(joined)) return "network";
  // After the backoff and transport checks, so a worker that died of a real
  // rate limit or a dropped stream (named in its stderr) keeps that card.
  if (isCursorSdkWorkerExitText(joined)) return "worker_exit";
  if (
    joined.includes("agent_not_found")
    || joined.includes("agent not found")
    || joined.includes("not found (operation=agent.resume")
  ) {
    return "not_found";
  }
  if (
    joined.includes("unauthorized")
    || joined.includes("forbidden")
    || joined.includes("authentication")
    || joined.includes("invalid api key")
  ) {
    return "auth";
  }
  if (isSandboxUnsupportedFailureText(joined)) return "configuration";
  return "unknown";
}
