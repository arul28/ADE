/**
 * Wire types for the DAEX machine-scoped chat surface.
 *
 * PROVENANCE — every type in this file is a hand-copied subset of DAEX's own
 * shared contracts. The package deliberately does NOT import across the repo
 * boundary (`apps/desktop/src/shared/**`) so it builds and publishes on its
 * own. When the engine contract moves, this file moves with it:
 *
 *   - `AgentChatEventEnvelope`, `AgentChatEvent`, `AgentChatSessionSummary`,
 *     `AgentChatCreateArgs`, `AgentChatSendArgs`, `AgentChatSteerArgs`,
 *     `AgentChatModelCatalog*`, permission-mode unions
 *       <- apps/desktop/src/shared/types/chat.ts
 *   - the runtime's internal wire shapes (`BufferedEvent`, the
 *     `personalChats.call` envelope, `ade/initialize`) live in `wireTypes.ts`
 *
 * The event union in `chat.ts` has ~60 members and grows every release, so it
 * is modelled here as an open record with a `type` discriminant plus narrowed
 * shapes for the members an SDK consumer actually renders. Unknown members
 * pass through untouched rather than being dropped or failing a parse.
 */

import type {
  InstructionsCapability,
  PermissionCapability,
  SettingSourcesCapability,
} from "./hostConfig.js";

/** Known provider ids for autocomplete; provider strings remain open for newer runtimes. */
export type DaexProvider =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity"
  | (string & {});

export type AgentChatSessionStatus = "active" | "idle" | "ended";

/** Collaboration mode accepted by the Codex app-server for an active turn/start. */
export type AgentChatCodexCollaborationMode = "default" | "plan";

export type AgentChatPermissionMode =
  | "default"
  | "auto"
  | "plan"
  | "edit"
  | "full-auto"
  | "config-toml";

export type AgentChatClaudePermissionMode =
  | "default"
  | "auto"
  | "plan"
  | "acceptEdits"
  | "bypassPermissions";

export type AgentChatCodexApprovalPolicy =
  | "untrusted"
  | "on-request"
  | "on-failure"
  | "auto-review"
  | "never";

export type AgentChatCodexSandbox =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type AgentChatOpenCodePermissionMode =
  | "plan"
  | "edit"
  | "auto"
  | "full-auto"
  | "config-toml";

export type AgentChatDroidPermissionMode =
  | "read-only"
  | "auto-low"
  | "auto-medium"
  | "auto-high"
  | "agi";

/** Meta Muse Code's own approval modes (MSP `ApprovalMode`), most cautious first. */
export type AgentChatMusePermissionMode =
  | "denyUnmatched"
  | "promptUnmatched"
  | "onRequest"
  | "allowAll";

/**
 * Which on-disk configuration layers a provider loads for a thread.
 *
 * `"none"` is the default for SDK threads and is what every 0.1.x thread got.
 * The four values are sent verbatim; the engine decides what each one means per
 * provider, and reports the answer on {@link AgentChatSessionSummary}.
 */
export type AgentChatSettingSources = "none" | "project" | "user" | "all";

/** Host instructions for one thread, in the normalized wire form. */
export type AgentChatInstructions = {
  mode: "append" | "replace";
  text: string;
};

/**
 * How completely a provider honoured a host configuration request.
 *
 * The same three-value vocabulary the MCP report uses, for the same reason:
 * four of the six providers cannot do the thing exactly, and a report that said
 * only "applied" would be a lie for most embedders.
 *
 *   - `"applied"` — the provider received the value through a first-class
 *     channel of its own.
 *   - `"best-effort"` — DAEX reached the same outcome through a mechanism it
 *     already owns (a prompt prefix, a containment root), and `detail` names
 *     what that costs.
 *   - `"ignored"` — the provider has no switch for it and the value did not
 *     reach the model. `detail` says so.
 */
export type AgentChatHostConfigLevel = "applied" | "best-effort" | "ignored";

/**
 * Which of one MCP server's tools reach the model. Bare tool names, as the
 * server lists them (`"search"`, not `"mcp__docs__search"`). Names are not
 * secrets: the thread store keeps them.
 *
 * Not every provider can enforce both, and a filter a provider cannot enforce
 * is refused (`invalid_option`) at open, `updateMcpServers` and `setModel` —
 * never dropped:
 *
 * | provider | `allowedTools` | `disallowedTools` |
 * | --- | --- | --- |
 * | codex | yes (`enabled_tools`) | yes (`disabled_tools`) |
 * | claude | refused | yes (removed from the model's context) |
 * | every other provider | refused | refused |
 *
 * Needs a runtime advertising `capabilities.personalChats.mcpToolFilters`;
 * an older one would drop the fields, so the SDK refuses to send them there.
 */
export type McpToolFilter = {
  /** Only these tools reach the model. Never empty. */
  allowedTools?: string[];
  /** These tools never reach the model. Applied after `allowedTools`. */
  disallowedTools?: string[];
};

/**
 * Per-thread MCP server definition. Mirrors `AgentChatMcpServerConfig` on the
 * engine side (unit 1). Passing these sets `mcpServers` on the create call;
 * `loadUserMcpServers: false` additionally sets `strictMcpConfig: true`.
 */
export type McpServerConfig =
  | ({ type: "http" | "sse"; url: string; headers?: Record<string, string> } & McpToolFilter)
  | ({
      type: "stdio";
      command: string;
      args?: string[];
      env?: Record<string, string>;
    } & McpToolFilter);

/**
 * What the provider could actually do with a caller's MCP request.
 *
 * Mirrors `AgentChatMcpCapability` in chat.ts. Only DAEX's Claude adapter can
 * enforce strict mode outright; the rest are best-effort with a named residual.
 * A server whose transport the provider has no client for (SSE on Codex, Pi,
 * Muse and Antigravity) is refused by the runtime rather than silently dropped
 * from the thread.
 *
 * Read `strictRequested` FIRST, then `level`. `level` and `residual` describe
 * strict mode, so they only make a claim when strict mode was requested; on a
 * delivery-only thread (`loadUserMcpServers: true`) the user's own config loads
 * by design and no level value means "only my tools are loaded".
 *
 * Given `strictRequested`, `level` is the field to branch on, and `"enforced"`
 * is the ONLY value that means "nothing but the servers I supplied". Treating
 * `"best-effort"` as a synonym is the mistake this type exists to prevent —
 * four of the six providers report it, so an embedder that branches on
 * truthiness rather than on the level will overpromise for most of its users.
 *
 * Surface `residual` when it is non-null: "your servers are loaded, and so is
 * X" is a materially different guarantee from "only yours". The residual text
 * comes from the provider adapter and names the specific leak, so it is safe
 * to show verbatim.
 */
export type McpCapabilityReport = {
  /**
   * What strict mode achieved — meaningful ONLY when `strictRequested` is true.
   * Read that field first.
   */
  level: "enforced" | "best-effort" | "unsupported";
  /**
   * How the provider implemented the request, for logs and support threads.
   *
   * Describes ENFORCEMENT when `strictRequested` is true, and DELIVERY (how the
   * supplied servers were handed to the provider) when it is false.
   */
  mechanism: string;
  /**
   * What strict mode could NOT exclude, or null when nothing leaked through.
   *
   * Always null when `strictRequested` is false: nothing was asked to be
   * excluded, so nothing leaked.
   */
  residual: string | null;
  /**
   * Whether this thread asked DAEX to withhold the user's and project's own MCP
   * config — i.e. `loadUserMcpServers: false`, explicitly or by supplying
   * `mcpServers` without opting back in.
   *
   * THE FIRST FIELD TO READ. When it is false the caller asked for delivery
   * only: the user's own MCP config loads by design, and `level` makes no
   * isolation claim at all — treating `level === "enforced"` as "only my tools
   * are loaded" on a delivery-only thread would be exactly backwards.
   *
   * An older runtime that predates the field omits it, and the SDK reports
   * false rather than guessing. That is the conservative direction: it
   * understates isolation instead of promising one that was never verified.
   */
  strictRequested: boolean;
  /**
   * False when the provider has no MCP surface and supplied servers were
   * dropped.
   *
   * PREFER `level`. On a current runtime this is effectively always true —
   * `create` refuses the only case that would make it false — so branching on
   * it tells you nothing that `level` does not tell you better. It is retained
   * because it is part of the published shape, not because it is useful.
   *
   * Older runtimes additionally returned false for a strict-only request
   * (strict mode with no servers) that had in fact been enforced, which made
   * `!delivered` read a success as a failure. Anything keyed on this field
   * against a pre-fix runtime is suspect; `level === "unsupported"` is the
   * check that was always correct.
   */
  delivered: boolean;
};

/**
 * File attachment reference accepted by `send` and `steer`.
 *
 * Only the path crosses the wire; bytes never do. The runtime reads the file
 * itself, on the host machine, when the provider needs its contents.
 *
 * WHERE THE PATH MAY LIVE. The runtime resolves an attachment against the
 * thread's working directory and refuses an absolute path it cannot place, so
 * a send whose attachment names a file outside what the runtime accepts throws
 * rather than dropping the file quietly. Pass paths the host obtained from its
 * own file dialog or drop handler, not strings a model produced.
 */
export type AgentChatFileRef = {
  path: string;
  name?: string;
  mimeType?: string;
  bytes?: number;
  /**
   * How the provider receives the file.
   *
   * `"image"` sends the bytes as an image the model can see (Claude and Codex
   * both take image input). `"file"` sends a path hint the model can open with
   * its own tools. When absent, the SDK fills it in before sending with the
   * runtime's own rule, exported as `inferAttachmentType(path, mimeType)`: any
   * `image/*` `mimeType` is an image; otherwise the extension of `path`
   * decides (`.bmp .gif .heic .heif .ico .jpeg .jpg .png .svg .tif .tiff
   * .webp` are images), and everything else is `"file"`. Before 0.3 the field
   * did not exist and every image arrived as a path hint.
   */
  type?: "file" | "image";
  /**
   * Whether the runtime may read the file's bytes. Defaults to true.
   *
   * `false` is REFERENCE-ONLY: the runtime never opens the file, never copies
   * it to a staging directory, and hands the model the path alone — even for an
   * image. Use it for files that must not be downloaded as a side effect, such
   * as a macOS File Provider placeholder, where reading the bytes hydrates the
   * whole file from the cloud.
   *
   * An older runtime ignores the field and reads the bytes as before; the SDK
   * cannot detect that from here, so treat reference-only as a request until
   * your runtime is at least the SDK's supported minimum
   * (`SUPPORTED_RUNTIME_RANGE`).
   */
  hydrate?: boolean;
};

/**
 * One transcript event. The `type` field is the discriminant; the remaining
 * fields are provider- and type-specific and are preserved verbatim.
 */
export type AgentChatEvent = {
  type: string;
  [key: string]: unknown;
};

/**
 * Which provider raised a pending input request.
 *
 * `"acp"` covers all four ACP dialects, because the permission round trip is
 * one method there. `"ade"` is a request DAEX staged itself.
 */
/**
 * Who raised a pending input. The ACP harnesses (Qwen, Kimi, Grok, Copilot,
 * Devin, Antigravity) all report `"acp"`, not their own name.
 */
export type PendingInputSource =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "acp"
  | "ade";

/**
 * What the provider is asking for.
 *
 * `"approval"` and `"permissions"` are the two approval-shaped kinds — a
 * yes/no on an action the model wants to take. The other four want prose or a
 * choice, and `DaexThread.approve` cannot answer them: render them read-only.
 */
export const PENDING_INPUT_KINDS = [
  "approval",
  "question",
  "structured_question",
  "permissions",
  "plan_approval",
  "model_selection",
] as const;

export type PendingInputKind = (typeof PENDING_INPUT_KINDS)[number];

export type PendingInputOption = {
  label: string;
  value: string;
  description?: string;
  recommended?: boolean;
  preview?: string;
  previewFormat?: "markdown" | "html";
};

export type PendingInputQuestion = {
  id: string;
  header?: string;
  question: string;
  options?: PendingInputOption[] | null;
  multiSelect?: boolean;
  allowsFreeform?: boolean;
  isSecret?: boolean;
  defaultAssumption?: string | null;
  impact?: string | null;
};

/**
 * One unresolved request the provider is blocked on.
 *
 * Mirrors `PendingInputRequest` in chat.ts. Returned by the `pendingInputs`
 * action and mapped to the SDK's {@link ApprovalRequest} shape before it
 * reaches a caller.
 */
export type PendingInputRequest = {
  requestId: string;
  itemId?: string;
  source: PendingInputSource;
  kind: PendingInputKind;
  title?: string | null;
  description?: string | null;
  questions: PendingInputQuestion[];
  allowsFreeform: boolean;
  blocking: boolean;
  canProceedWithoutAnswer: boolean;
  options?: PendingInputOption[];
  providerMetadata?: Record<string, unknown>;
  autoResolutionMs?: number | null;
  turnId?: string | null;
};

/** The stop modes personal-chat callers can request. */
export type AgentChatStopMode =
  | "stop_only"
  | "stop_and_clear"
  | "stop_and_background"
  | "stop_and_clear_and_background"
  | "stop_and_clear_and_children"
  | "stop_everything_and_children";

export type AgentChatInterruptArgs = { sessionId: string; mode?: AgentChatStopMode };
export type AgentChatStopTaskArgs = { sessionId: string; taskId: string };
export type AgentChatCancelSteerArgs = { sessionId: string; steerId: string; requireQueued?: boolean };
export type AgentChatEditSteerArgs = { sessionId: string; steerId: string; text: string };
export type AgentChatMoveSteerArgs = { sessionId: string; steerId: string; toIndex: number };
export type AgentChatDispatchSteerArgs = {
  sessionId: string;
  steerId: string;
  mode: "inline" | "interrupt";
};
export type AgentChatCancelDispatchedSteerArgs = { sessionId: string; steerId: string };
export type AgentChatRestoreCancelledQueueArgs = { sessionId: string; recoveryId: string };
export type AgentChatRecoverTurnArgs = {
  sessionId: string;
  turnId: string;
  action: "wait" | "nudge" | "retry_same_runtime" | "restart_resume";
};
export type AgentChatResolveUnprocessedMessageArgs = {
  sessionId: string;
  steerId: string;
  action: "run_next" | "dismiss";
};
export type AgentChatRespondToInputArgs = {
  sessionId: string;
  itemId: string;
  decision?: "accept" | "accept_for_session" | "decline" | "cancel";
  answers?: Record<string, string | string[]>;
  responseText?: string | null;
};
export type AgentChatResumeUsageLimitNowArgs = { sessionId: string };
export type AgentChatContinueUsageLimitOnAlternateArgs = { sessionId: string };
export type AgentChatSwitchAccountArgs = { sessionId: string; instanceId: string };
export type AgentChatSlashCommand = {
  name: string;
  description: string;
  argumentHint?: string;
  source: "sdk" | "local";
  kind?: "command" | "skill" | "mcp";
  origin?: "project" | "user" | "plugin" | "provider";
  server?: string;
};

export type AgentChatInterruptResult = {
  mode: AgentChatStopMode;
  cancelledQueuedCount: number;
  stoppedChildChatCount?: number;
  recoveryId?: string;
  recoveryExpiresAt?: string;
};
export type AgentChatStopTaskResult = {
  sessionId: string;
  taskId: string;
  stopped: boolean;
  reason?: string;
};
export type AgentChatRecoverTurnResult = {
  action: AgentChatRecoverTurnArgs["action"];
  turnId: string;
  status: "waiting" | "nudged" | "retrying" | "resumed";
};
export type AgentChatResolveUnprocessedMessageResult = {
  steerId: string;
  action: AgentChatResolveUnprocessedMessageArgs["action"];
  status: "completed" | "already_completed";
  replacementMessageId?: string;
};
export type AgentChatSwitchAccountResult =
  | { ok: true; instanceId: string }
  | { ok: false; reason: "busy" | "signed_out" | "failed"; message: string };
export type AgentChatUsageLimitResult =
  | { ok: true; turnId: string | null }
  | { ok: true; sessionId: string }
  | { ok: false; reason: string; message: string };

/** Runtime-derived controls available for a provider. */
export type ProviderCapabilities = {
  permissionModes: AgentChatPermissionMode[];
  reasoningEfforts: string[];
  fastMode: boolean;
  multipleAccounts: boolean;
  signIn: "cli-login" | "device-code" | "api-key" | "none";
  apiKeys: boolean;
  presets: boolean;
  mcp: "full" | "partial" | "none";
};

/**
 * A thread's usage-limit state, as the runtime publishes it on
 * `session_meta_updated.usageLimitResume` (a copy of
 * `AgentChatUsageLimitResume`). The runtime republishes the whole value on
 * every transition and sends null when the limit clears.
 */
export type UsageLimitResume = {
  state: "armed" | "resuming" | "paused" | "opted_out" | "no_reset" | (string & {});
  provider: DaexProvider;
  /** When the resume prompt is sent (reset + buffer). Null when unknown. */
  fireAt: string | null;
  /** The reset the provider published. Null when unknown. */
  resetAt: string | null;
  /** Turn that hit the limit. */
  turnId: string | null;
  updatedAt: string;
  /** Another signed-in account with room, chosen by the runtime. */
  alternateAccount?: { instanceId: string; label: string } | null;
  [key: string]: unknown;
};

/** The client `usageLimit` event: one thread's limit state changed. */
export type UsageLimitEvent = {
  /** Thread key; empty when the session is not one this client opened by key. */
  key: string;
  sessionId: string;
  provider: DaexProvider;
  /** The current state, or null when the limit cleared. */
  status: UsageLimitResume | null;
};

/** Result of the `pendingInputs` action. */
export type PendingInputsResult = {
  requests: PendingInputRequest[];
};

/** The narrowed members most consumers actually branch on. */
export type KnownAgentChatEvent =
  | {
      type: "user_message";
      text: string;
      displayText?: string;
      messageId?: string;
      turnId?: string;
      steerId?: string;
      deliveryState?: "queued" | "accepted" | "processed" | "unprocessed" | "delivered" | "inline" | "failed";
      attachments?: AgentChatFileRef[];
    }
  | { type: "user_message_resolution"; steerId: string; action: "run_next" | "dismiss"; state: "completed"; replacementMessageId?: string }
  | { type: "queue_reordered"; steerIds: string[] }
  | {
    type: "queue_recovery";
    recoveryId: string;
    state: "available" | "restored" | "expired";
    messageCount: number;
    /** On `restored`: the messages put back in the queue. */
    restoredSteers?: Array<{ steerId: string; text: string; attachments?: AgentChatFileRef[] }>;
  }
  | { type: "text"; text: string; messageId?: string; turnId?: string }
  | { type: "reasoning"; text?: string; turnId?: string }
  | { type: "tool_call"; tool: string; args: unknown; itemId: string; turnId?: string }
  | { type: "tool_result"; tool: string; result: unknown; itemId?: string; turnId?: string }
  | { type: "tokens"; [key: string]: unknown }
  | { type: "context_usage"; [key: string]: unknown }
  | { type: "codex_token_usage"; [key: string]: unknown }
  | {
      /**
       * The provider is blocked and wants a decision. Answer it with
       * `thread.approve(itemId, …)`.
       *
       * AN UNANSWERED REQUEST BLOCKS THE TURN. There is no timeout anywhere in
       * the runtime: the turn stays parked until `approve()` or `interrupt()`.
       * A host that receives this event and renders nothing has a chat that
       * looks frozen, so render a card for every one of them.
       */
      type: "approval_request";
      itemId: string;
      logicalItemId?: string;
      kind: "command" | "file_change" | "tool_call";
      description: string;
      turnId?: string;
      detail?: unknown;
      /**
       * The finer-grained kind. `"question"` and the other prose kinds ride
       * this event because `kind` has no word for a question — they cannot be
       * answered with approve/decline, so render them read-only.
       */
      requestKind?: PendingInputKind;
    }
  | {
      /** An `approval_request` with this `itemId` is settled. Upgrade the card. */
      type: "pending_input_resolved";
      itemId: string;
      resolution: "accepted" | "declined" | "cancelled";
      answers?: Record<string, string | string[]>;
      turnId?: string;
    }
  | { type: "status"; [key: string]: unknown }
  | { type: "error"; [key: string]: unknown }
  | {
      type: "budget_exceeded";
      budget: { maxCostUsd?: number; maxTokens?: number };
      usage: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        complete?: boolean;
        contextWindow?: number;
        costUsd?: number;
      };
      turnId?: string;
      resumed?: boolean;
    }
  | { type: "done"; [key: string]: unknown };

/** Event types the SDK routes to the `usage` channel of `DaexThread.on`. */
export const USAGE_EVENT_TYPES = [
  "tokens",
  "context_usage",
  "codex_token_usage",
] as const;

/** Event types the SDK routes to the `status` channel of `DaexThread.on`. */
export const STATUS_EVENT_TYPES = [
  "status",
  "done",
  "error",
  "turn_health",
  "session_meta_updated",
  "interrupt_receipt",
  "capabilities_changed",
  "budget_exceeded",
] as const;

/**
 * The `status` envelope the SDK synthesizes when the runtime goes away.
 *
 * A runtime that exits mid-turn emits nothing — the process that would have
 * sent `done` or `error` is gone — so without this every subscriber stayed
 * "running" forever. Every live thread receives one of these, on the `status`
 * and `event` channels, when the client sees the runtime exit or its socket
 * drop. `synthetic: true` marks it as the SDK's own; the runtime never sends
 * that key. It is not in the durable transcript, so `history()` never
 * returns it.
 */
export type SyntheticRuntimeLostStatusEvent = {
  type: "status";
  /**
   * `"failed"`, the runtime's own word for a turn that ended badly, so a
   * subscriber that already maps `turnStatus` needs no new case. Tell it apart
   * from a runtime-sent failure by `synthetic: true`.
   */
  turnStatus: "failed";
  message: string;
  synthetic: true;
};

/**
 * Emitted on a thread's `status` channel after `setModel` replaced its
 * capability reports.
 *
 * A switch across providers can move a policy from `"enforced"` to
 * `"best-effort"`, and a host that read the reports once at open would keep
 * showing the old guarantee. Synthesized by the SDK, never by the runtime.
 */
export type CapabilitiesChangedEvent = {
  type: "capabilities_changed";
  synthetic: true;
} & ThreadCapabilities;

/**
 * The four capability reports a thread carries, as one object.
 *
 * Returned by `setModel` and carried by `capabilities_changed`. Each report
 * keeps its own null rule — see the matching field on `DaexThread`.
 */
export type ThreadCapabilities = {
  mcpCapability: McpCapabilityReport | null;
  permissionCapability: PermissionCapability | null;
  instructionsCapability: InstructionsCapability | null;
  settingSourcesCapability: SettingSourcesCapability | null;
};

/**
 * What a thread's model resolved to, as the runtime reports it.
 *
 * The runtime resolves aliases, CLI-wrapped ids, and ids a CLI update retired,
 * so this can differ from the id the host passed. Render `displayName` rather
 * than the raw id whenever it is non-null.
 */
export type ThreadModelSelection = {
  /** Catalog model id now bound to the thread. */
  modelId: string;
  /** Provider group that id resolved into — authoritative, not inferred. */
  provider: string;
  /** Provider-native model token. */
  model: string;
  /**
   * The catalog's display name for `modelId`, or null when the catalog does
   * not list it (a retired model, or a catalog that has not loaded).
   */
  displayName: string | null;
};

/**
 * One page of a thread's durable transcript, newest page first.
 *
 * Returned by `DaexThread.historyPage`. `events` are in transcript order
 * (oldest first) within the page.
 */
export type ThreadHistoryPage = {
  events: AgentChatEventEnvelope[];
  /** True when older events exist before this page. */
  hasMore: boolean;
  /**
   * Pass as `beforeSequence` to read the page before this one. Null when
   * `hasMore` is false — including the case where the transcript's envelopes
   * carry no `sequence`, which cannot be paged by sequence at all.
   */
  nextBeforeSequence: number | null;
};

/** Raw result of the runtime's `getEventHistoryPage` action. */
export type AgentChatEventHistoryPage = {
  sessionId: string;
  events: AgentChatEventEnvelope[];
  startOffset: number;
  hasMore: boolean;
  sessionFound: boolean;
  unavailable?: boolean;
  [key: string]: unknown;
};

export type AgentChatEventEnvelope = {
  sessionId: string;
  timestamp: string;
  event: AgentChatEvent;
  sequence?: number;
  /**
   * Mirrors `AgentChatEventEnvelope["provenance"]` in DAEX's `shared/types/chat.ts`,
   * NARROWED on purpose: only the keys an SDK consumer can act on are named.
   *
   * DAEX stamps more than this — orchestration routing (`targetKind`,
   * `sourceSessionId`, `attemptId`, `stepKey`, `laneId`, `runId`), fork shape
   * (`replayFork`), and other DAEX-only metadata. These describe surfaces this
   * package does not have: a sidecar drives its own thread with the `agent`
   * role, so it is never the orchestrator reading routing keys or DAEX metadata.
   * Naming them here would advertise surfaces that do not exist.
   *
   * The index signature is what makes that narrowing safe rather than lossy:
   * the runtime is downloaded and can be newer than the SDK, so every key DAEX
   * stamps still arrives and still reads, typed `unknown`. Add a key to the
   * named set only when this package grows a use for it.
   */
  provenance?: {
    messageId?: string;
    providerMessageId?: string;
    threadId?: string | null;
    role?: "user" | "orchestrator" | "worker" | "agent" | null;
    [key: string]: unknown;
  };
};

export type AgentChatSessionSummary = {
  sessionId: string;
  laneId: string;
  provider: string;
  model: string;
  title?: string | null;
  reasoningEffort?: string | null;
  permissionMode?: AgentChatPermissionMode;
  /** Accepted Codex app-server collaboration mode, when a live runtime reports one. */
  codexEffectiveCollaborationMode?: AgentChatCodexCollaborationMode;
  /** True when a live Codex runtime confirms there is no accepted turn mode. */
  codexEffectiveCollaborationModeWasCleared?: boolean;
  status: AgentChatSessionStatus;
  startedAt: string;
  endedAt: string | null;
  archivedAt?: string | null;
  lastActivityAt: string;
  lastOutputPreview: string | null;
  summary: string | null;
  awaitingInput?: boolean;
  /**
   * The working directory the runtime actually bound the session to, echoed
   * back in its own spelling. Present only when one was requested.
   *
   * This is the canonical answer: the engine resolves the path before it
   * stores it, so a symlinked or differently-cased spelling of one directory
   * comes back as one string. A client that records the caller's spelling
   * instead reports a resume mismatch on a `cwd` that never changed.
   */
  requestedCwd?: string | null;
  /** Catalog model id the session is bound to, when the runtime reports one. */
  modelId?: string;
  /** Present only when the chat was created with an MCP request. */
  mcpCapability?: McpCapabilityReport;
  /**
   * True while MCP servers sent mid-turn wait for that turn to end.
   * `mcpCapability` still describes the servers the running turn has.
   */
  mcpServersPending?: boolean;
  /**
   * Present only when the chat was created with `instructions`. Absent means
   * nothing was requested — NOT that the request was dropped.
   */
  instructionsCapability?: {
    level: AgentChatHostConfigLevel;
    mode: "append" | "replace";
    mechanism: string;
    detail: string | null;
  } | null;
  /** Present only when the chat was created with `settingSources`. */
  settingSourcesCapability?: {
    level: AgentChatHostConfigLevel;
    value: AgentChatSettingSources;
    mechanism: string;
    detail: string | null;
  } | null;
  /** Present only when the chat was created with a permission policy. */
  permissionCapability?: {
    level: "enforced" | "best-effort" | "unsupported";
    mechanism: string;
    residual: string | null;
  } | null;
  [key: string]: unknown;
};

/** Result shape of `personalChats.call` action `getEventHistory`. */
export type AgentChatEventHistorySnapshot = {
  events: AgentChatEventEnvelope[];
  truncated: boolean;
  hasOlderHistory?: boolean;
  [key: string]: unknown;
};

export type AgentChatModelInfo = {
  id: string;
  displayName: string;
  description?: string | null;
  isDefault: boolean;
  defaultReasoningEffort?: string | null;
  reasoningEfforts?: Array<{ effort: string; description: string }>;
  [key: string]: unknown;
};

export type AgentChatModelCatalogModel = AgentChatModelInfo & {
  runtimeModelId: string;
  provider: string;
  providerKey: string;
  groupKey: string;
  isAvailable: boolean;
  connected?: boolean;
  requiresConfiguration?: boolean;
  stale?: boolean;
};

export type AgentChatModelCatalogSubsection = {
  key: string;
  label: string;
  models: AgentChatModelCatalogModel[];
};

export type AgentChatModelCatalogProvider = {
  key: string;
  displayName: string;
  badgeColor: string;
  modelCount: number;
  subsections: AgentChatModelCatalogSubsection[];
};

export type AgentChatModelCatalogGroup = {
  key: string;
  displayName: string;
  providers: AgentChatModelCatalogProvider[];
};

export type AgentChatModelCatalog = {
  groups: AgentChatModelCatalogGroup[];
  fetchedAt: string;
  stale?: boolean;
};

/** Flattened, SDK-facing model row. */
export type ModelCatalogEntry = {
  /** Canonical DAEX registry id — this is what `ThreadOpenOptions.model` takes. */
  id: string;
  displayName: string;
  /**
   * The provider group this model belongs to. One of the six
   * {@link DaexProvider} values for every model this SDK can open a thread on;
   * typed open because the runtime's catalog is downloaded and can list a
   * provider group newer than this SDK.
   *
   * Because it is open, `ThreadOpenOptions.provider` (typed `DaexProvider`) will
   * not take it without narrowing. Narrow it with `isSupportedProvider` — an
   * SDK export since 0.4 — rather than a cast:
   *
   *   if (!isSupportedProvider(entry.provider)) return;
   *   daex.threads.open(key, { provider: entry.provider, model: entry.id });
   */
  provider: DaexProvider | (string & {});
  /** Provider-native model ref DAEX sends under the hood. */
  runtimeModelId: string;
  isDefault: boolean;
  isAvailable: boolean;
  connected: boolean;
  requiresConfiguration: boolean;
  reasoningEfforts: string[];
  defaultReasoningEffort: string | null;
  description: string | null;
};

/**
 * Per-provider installation, authentication and availability roll-up.
 *
 * READ `source` FIRST. It is the field that says how much the rest of the
 * record is worth:
 *
 *   - `"probed"` — the runtime resolved the binary the provider would actually
 *     spawn, ran `--version`, and looked at the credential files the CLI itself
 *     uses. `installed`, `binaryPath`, `version` and `authenticated` are real
 *     measurements.
 *   - `"derived"` — the runtime is older than the `providers.status` RPC, so
 *     everything here comes from the model catalog. `installed` is
 *     `modelCount > 0`, the three probe fields are null, and a UI should say
 *     "not detected" rather than "not installed".
 */
export type ProviderStatus = {
  provider: string;
  displayName: string;
  /**
   * A usable binary or package was found.
   *
   * On a derived record this is `modelCount > 0`, which answers a different
   * question — "does DAEX know models for this provider" — so do not present it
   * as a filesystem fact unless `source` is `"probed"`.
   */
  installed: boolean;
  /** Absolute path the runtime would spawn. Null when not found or derived. */
  binaryPath: string | null;
  /** Verbatim first line of `--version`. Null on a timeout, or when derived. */
  version: string | null;
  /**
   * Credentials the CLI can use were found.
   *
   * On a probed record this is a credential-file check. On a derived one it
   * means "the catalog resolved at least one connected model", which a stale
   * catalog can report after the credential expired — `stale` carries that.
   */
  authenticated: boolean;
  /** How, when the probe could tell: subscription, api-key, oauth, unknown. */
  authMethod?: string | null;
  /** Remediation DAEX supplies. Null on a derived record. */
  installCommand: string | null;
  loginCommand: string | null;
  docsUrl: string | null;
  /** True when at least one model is usable right now. */
  available: boolean;
  /** True when every usable path needs setup first. */
  requiresConfiguration: boolean;
  modelCount: number;
  /**
   * True when something behind this verdict was served from the cache rather
   * than probed on this call: a cached model catalog, or a cached probe record.
   * It does not mean the record is past the runtime's TTL — a record inside the
   * TTL is served from the cache and is stale by this definition.
   */
  stale: boolean;
  /** How this record was produced. Read this before trusting the rest. */
  source: "probed" | "derived";
  /** ISO timestamp of the probe, or of the derivation. */
  checkedAt: string;
  /** Human-readable note from the probe, when it had one. */
  detail?: string | null;
  /** Provider controls, present only when the runtime advertises them. */
  capabilities?: ProviderCapabilities;
  /** Config-home isolation used by this runtime, when it can report it. */
  isolation?: "isolated" | "shared";
};

/**
 * One provider record as the `providers.status` RPC sends it.
 *
 * NOT a `Partial<ProviderStatus>`. `ProviderStatus` is this SDK's OUTPUT type
 * and carries four fields only the model catalog can answer — `available`,
 * `requiresConfiguration`, `modelCount` and the `"derived"` half of `source` —
 * which the probe never sends and `mergeProviderStatus` deliberately takes from
 * the catalog instead. Declaring them here would admit members that never
 * occur.
 *
 * Every field is optional and widely typed on purpose: this is untrusted wire
 * data, and `mergeProviderStatus` re-reads each one through its own guard. The
 * shape is the one documented in `docs/features/sdk/README.md`.
 */
export type ProviderStatusProbeRecord = {
  provider?: string;
  displayName?: string;
  installed?: boolean;
  binaryPath?: string | null;
  version?: string | null;
  authenticated?: boolean;
  authMethod?: string | null;
  installCommand?: string | null;
  loginCommand?: string | null;
  docsUrl?: string | null;
  source?: "probed";
  stale?: boolean;
  checkedAt?: string;
  detail?: string | null;
  capabilities?: ProviderCapabilities;
  isolation?: "isolated" | "shared";
};

/** Result of the `providers.status` machine RPC. */
export type ProviderStatusRpcResult = {
  checkedAt: string;
  providers: Record<string, ProviderStatusProbeRecord>;
};

export type ThreadSummary = {
  /** Stable caller-chosen key. Null for chats created outside the SDK. */
  key: string | null;
  sessionId: string;
  provider: string;
  model: string;
  title: string | null;
  status: AgentChatSessionStatus;
  startedAt: string;
  lastActivityAt: string;
  /** The same instant as `lastActivityAt`, under the name list UIs sort by. */
  updatedAt: string;
  archived: boolean;
  /**
   * What the thread's model resolved to, with the catalog's display name.
   * Null when the runtime reported no model at all.
   */
  modelSelection: ThreadModelSelection | null;
};

export type DoctorReport = {
  ok: boolean;
  /**
   * Version of this SDK package. Reported alongside the runtime version
   * because a mismatched pair is the first thing to check when an embedder's
   * chat misbehaves: the two ship on separate cadences, and the SDK is the
   * half that lives inside the embedder's own build.
   */
  sdkVersion: string;
  binary: {
    path: string;
    /** Version string reported by `<binary> --version`, when it answered. */
    version: string | null;
    source: "option" | "path" | "download" | "cache";
    /**
     * Whether THIS client verified the binary against a published SHA256SUMS.
     *
     * False is not an accusation — a caller-supplied `binaryPath`, an `ade`
     * found on PATH, and a reuse of an earlier download are all unverified by
     * this client because it did not fetch them. It is only meaningful as
     * "provenance was checked here", which is what an operator wants to know
     * when auditing where the running binary came from.
     */
    checksumVerified: boolean;
  };
  /**
   * Runtime provenance: which of the five resolution steps produced the binary,
   * where its native modules came from, and whether the OS considers it signed.
   *
   * `binary` above is the 0.1.x view and keeps its four `source` values.
   * `source` and `signature` here are the two fields to put in a support
   * bundle: together they separate "the app is running the runtime we signed
   * and shipped" from "the app quietly downloaded one on this machine", which
   * is the difference an embedder cannot otherwise see.
   */
  runtime: {
    /**
     * `"packaged"` is an explicit runtime whose options came from
     * `resolvePackagedRuntime()` — the copy inside the host's own signed app
     * bundle. `"explicit"` is any other caller-pinned `binaryPath`.
     */
    source:
      | "explicit"
      | "packaged"
      | "bundled-package"
      | "cached-download"
      | "path"
      | "downloaded"
      | "attached";
    binaryPath: string;
    version: string | null;
    /** `ADE_RUNTIME_ROOT` as spawned, or null when the install carries its own. */
    runtimeRoot: string | null;
    /** `ADE_RUNTIME_NODE_MODULES` as spawned. */
    nodeModulesPath: string | null;
    /**
     * macOS and Windows only. Null on Linux, in attach mode, and whenever the
     * check could not run — "not known", never "not signed".
     *
     * `accepted` on macOS is Gatekeeper's verdict on the outermost `.app` the
     * runtime is embedded in (a nested binary assessed alone is always
     * "rejected" as not an app), and null when it cannot be judged. Only
     * `accepted: false` means the OS refused it.
     */
    signature: { signed: boolean; authority?: string; accepted?: boolean | null } | null;
    /** True only when THIS client downloaded a runtime during its lifetime. */
    downloadedThisSession: boolean;
    checksumVerified: boolean;
    /**
     * Whether the runtime's self-reported version is inside the range this SDK
     * supports (`SUPPORTED_RUNTIME_RANGE`).
     *
     * An unsupported runtime still connects: features it lacks are detected
     * and degrade with a logged line. Pass `requireCompatibleRuntime: true` to
     * `createDaexChat` to refuse it instead. A dev build (`0.0.0`, or no version
     * at all) counts as supported and says so in `note`.
     */
    compatibility: RuntimeCompatibility;
  };
  socket: {
    path: string;
    connected: boolean;
    /** Runtime info from the `ade/initialize` result, when the runtime sent it. */
    runtimeVersion: string | null;
    pid: number | null;
  };
  events: {
    mode: "push" | "drain" | "unavailable";
    /** Buffer epoch last observed; a change means the runtime restarted. */
    epoch: string | null;
    gapsRecovered: number;
  };
  providers: Record<string, ProviderStatus>;
  logins: {
    mode: "isolated" | "machine" | "attached";
    perProvider: Record<string, "isolated" | "shared" | "unknown">;
  };
  threads: { tracked: number; live: number };
  /** Most recent errors the client recorded, newest last. Capped. */
  recentErrors: Array<{ at: string; scope: string; message: string }>;
};

/** The result of comparing a runtime's version with `SUPPORTED_RUNTIME_RANGE`. */
export type RuntimeCompatibility = {
  supported: boolean;
  /** The range this SDK build supports, e.g. `">=1.2.81 <2.0.0"`. */
  range: string;
  /** What the runtime reported on `ade/initialize`, or null when it sent none. */
  version: string | null;
  /** Why a version counted as supported without being checked, when it did. */
  note: string | null;
};


export type Unsubscribe = () => void;

// Pre-DAEX names, kept as deprecated aliases so code written against the
// `@ade-dev` packages keeps compiling. Remove them in a future major version.
/** @deprecated Use {@link DaexProvider}. */
export type AdeProvider = DaexProvider;
