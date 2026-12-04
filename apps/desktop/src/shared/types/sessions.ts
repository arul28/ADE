// ---------------------------------------------------------------------------
// Terminal session types
// ---------------------------------------------------------------------------

import type {
  AgentChatPermissionMode,
  AgentChatClaudePermissionMode,
  AgentChatCodexApprovalPolicy,
  AgentChatCodexConfigSource,
  AgentChatCodexSandbox,
  AgentChatCliLaunchProvider,
  AgentChatCrossMachineHandoffRecord,
  AgentChatCrossMachineBatchMoveApproval,
  AgentChatDroidPermissionMode,
  AgentChatMusePermissionMode,
  AgentChatDevinPermissionMode,
  AgentChatModelHandoff,
  AgentChatSpawnKind,
  AgentChatUsageLimitResume,
  WorkBoardColumn,
  WorkBoardMoveTarget,
  AgentChatRemoteWorkUse,
} from "./chat";
import type { ClaudePromptCache } from "../claudePromptCache";
import type { SessionToolUse } from "../sessionToolUse";
import type { SessionActivePrWatch } from "../prWatch";
import type { ModelId } from "./core";
import type { LaneLinearIssue, LaneType } from "./lanes";
import type { SessionBackgroundWork } from "../sessionCanonicalState";

/**
 * Fixed activity labels for a live turn. ADE detects them from the turn's tool
 * calls (`source: "detected"`); an agent can also report one through
 * `ade chat activity` (`source: "agent"`). They never change the parent phase.
 */
export const SESSION_ACTIVITY_VALUES = [
  "planning",
  "exploring",
  "implementing",
  "testing",
  "debugging",
  "reviewing",
  "shipping",
  "monitoring",
] as const;

/**
 * Activities only ADE sets, never an agent: `recording` shows while a
 * recording the chat owns is running, in place of the detected activity, and
 * the detected one comes back when it stops. `ade chat activity` does not
 * accept these.
 */
export const SESSION_SYSTEM_ACTIVITY_VALUES = ["recording", "compacting", "compaction_failed"] as const;

export type SessionActivityValue =
  | (typeof SESSION_ACTIVITY_VALUES)[number]
  | (typeof SESSION_SYSTEM_ACTIVITY_VALUES)[number];

/** Who set the session-card substatus: the agent itself, or ADE's tool-call detector. */
export type SessionActivitySource = "agent" | "detected";

/**
 * One atomically persisted activity for the session-card substatus.
 * `updatedAt` is when the session ENTERED this activity, not when it was last
 * confirmed, so the row's elapsed reads "Testing 3m" for three minutes of tests.
 */
export type SessionActivityReport = {
  contextTokens?: number;
  failDetail?: string;
  value: SessionActivityValue;
  source: SessionActivitySource;
  updatedAt: string;
  /** When this value was reported in the current turn; `updatedAt` remains the entry-time anchor. */
  reportedAt?: string;
};

/**
 * One agent SDK process a session currently owns.
 *
 * Deliberately thin: a pid and when it started is enough to answer "what is
 * this chat holding open, and for how long", which is the question `ps` was
 * being used for. Command lines and environments are not reported — they carry
 * paths and flags that have no business on a status surface.
 */
export type RuntimeProcessSummary = {
  pid: number;
  /** ISO instant ADE spawned it. */
  startedAt: string;
};

export type TerminalSessionStatus = "running" | "completed" | "failed" | "disposed" | "detached";

export type TerminalToolType =
  | "shell"
  | "claude"
  | "codex"
  | "cursor-cli"
  | "droid"
  | "opencode"
  | "pi"
  | "muse"
  | "claude-orchestrated"
  | "codex-orchestrated"
  | "opencode-orchestrated"
  | "codex-chat"
  | "claude-chat"
  | "opencode-chat"
  | "cursor"
  | "droid-chat"
  | "pi-chat"
  | "muse-chat"
  // ACP providers: tracked CLI terminal, then the ADE chat runtime.
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity"
  | "qwen-chat"
  | "kimi-chat"
  | "grok-chat"
  | "copilot-chat"
  | "devin-chat"
  | "antigravity-chat"
  | "aider"
  | "continue"
  | "other";

export type TrackedAgentCliToolType =
  | "claude"
  | "codex"
  | "cursor-cli"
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
  | "claude-orchestrated"
  | "codex-orchestrated"
  | "opencode-orchestrated";

export const PTY_SEND_PRE_DELIVERY_ERROR_CODE = "pty_send_pre_delivery" as const;

export function isPtySendPreDeliveryError(
  error: unknown,
): error is Error & { code: typeof PTY_SEND_PRE_DELIVERY_ERROR_CODE } {
  return error instanceof Error
    && "code" in error
    && error.code === PTY_SEND_PRE_DELIVERY_ERROR_CODE;
}

/**
 * Is this terminal running an agent CLI ADE tracks?
 *
 * "Tracked" buys the session the whole agent-CLI apparatus: TUI turn markers,
 * resume-target capture, scheduled turns, spawn lineage — and a safety
 * behaviour that is easy to miss, because it is about what *stops*: a tracked
 * launch is refused when the disk is exhausted.
 *
 * Must stay in step with `TrackedAgentCliToolType` above.
 */
export function isTrackedAgentCliToolType(
  toolType: TerminalToolType | null | undefined,
): toolType is TrackedAgentCliToolType {
  return toolType === "claude"
    || toolType === "codex"
    || toolType === "cursor-cli"
    || toolType === "droid"
    || toolType === "opencode"
    || toolType === "pi"
    || toolType === "muse"
    || toolType === "qwen"
    || toolType === "kimi"
    || toolType === "grok"
    || toolType === "copilot"
    || toolType === "devin"
    || toolType === "antigravity"
    || toolType === "claude-orchestrated"
    || toolType === "codex-orchestrated"
    || toolType === "opencode-orchestrated";
}

export type TerminalRuntimeState = "running" | "waiting-input" | "idle" | "exited" | "killed";

/** Explicit settle pin. Cleared on activity with `settled_at`. */
export type SessionSettleOverride = "settled" | "active";

/**
 * Why a snoozed session woke. Persisted on `terminal_sessions.woke_reason` so
 * the row can show a "woke" marker explaining itself until the user visits it.
 *   "timer"         — the snooze window elapsed (DERIVED from snoozed_until),
 *   "needs_you"     — a pending approval / input request appeared,
 *   "error"         — a session error strictly newer than snoozed_at,
 *   "turn_complete" — a running turn finished,
 *   "manual"        — the user woke it by hand.
 */
export const SESSION_WAKE_REASONS = [
  "timer",
  "needs_you",
  "error",
  "turn_complete",
  "manual",
] as const;

export type SessionWakeReason = typeof SESSION_WAKE_REASONS[number];

/**
 * The one parser for a settle-override value crossing a boundary — IPC args,
 * sync-command JSON, CLI flags, a SQLite text column.
 *
 * Callers previously hand-rolled this four times with three different
 * behaviors: the registry and sync parsers were case-sensitive and threw, while
 * the service lowercased and silently returned null — so `"Settled"` was
 * rejected over IPC but accepted underneath it, and a typo like `"activ"`
 * silently CLEARED a pin instead of failing. Returning `undefined` for
 * unrecognized input lets throwing call sites keep their own error message
 * while non-throwing ones can no longer mistake garbage for "clear".
 *
 * `"clear"` / `"none"` / `""` / null are the explicit clear sentinels — iOS
 * sends the string because JSON null is not representable in its arg dict.
 */
export function parseSessionSettleOverride(
  value: unknown,
): SessionSettleOverride | null | undefined {
  if (value == null) return null;
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (text === "" || text === "clear" || text === "none") return null;
  if (text === "settled" || text === "active") return text;
  return undefined;
}

export type TerminalResumeProvider =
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
  | "antigravity";

export type TerminalResumeTargetKind = "session" | "thread";

export type TerminalResumeLaunchConfig = {
  permissionMode?: AgentChatPermissionMode | null;
  droidPermissionMode?: AgentChatDroidPermissionMode | null;
  musePermissionMode?: AgentChatMusePermissionMode | null;

  devinPermissionMode?: AgentChatDevinPermissionMode | null;
  model?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  /** "ultrafast" when a Codex CLI launched with Fast set to Ultrafast. */
  fastTier?: "ultrafast" | null;
  /** @deprecated Use fastMode. Accepted for resume metadata written before the fast-mode rename. */
  codexFastMode?: boolean | null;
  claudePermissionMode?: AgentChatClaudePermissionMode | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
  codexSandbox?: AgentChatCodexSandbox | null;
  codexConfigSource?: AgentChatCodexConfigSource | null;
  /**
   * Provider account ("instance") this tracked CLI launched under, for
   * `claude` and `codex` only. A resume re-resolves it through the machine
   * instance store so the terminal lands in the same account; an id that no
   * longer names an account silently falls back to the provider's default.
   */
  instanceId?: string | null;
  /**
   * Saved harness preset this tracked CLI launched under. A resume re-resolves
   * it through the account's preset list and this machine's key store, so the
   * terminal comes back on the same brain; a preset that no longer exists falls
   * back to the harness's own sign-in rather than stranding the session.
   */
  presetId?: string | null;
  /** Stored API credential this tracked CLI launched under, when no preset. */
  credentialId?: string | null;
  /**
   * ADE route home (`provider-homes/route/<id>`) to resume in, when Import
   * found the session there but could not name the route again. Set only
   * when no instance, preset or key is. A resume runs the CLI in that home on
   * its own sign-in; a home that is gone falls back to the default one.
   */
  routeHomeId?: string | null;
};

export type TerminalResumeMetadata = {
  provider: TerminalResumeProvider;
  targetKind: TerminalResumeTargetKind;
  targetId: string | null;
  launch: TerminalResumeLaunchConfig;
  /**
   * Mirror of `launch.instanceId`, so a reader that only holds the metadata
   * (not the rebuilt launch) can still name the account. Writers set both.
   */
  instanceId?: string | null;
  /**
   * Mirror of `launch.presetId` / `launch.credentialId`, so a reader holding
   * only the metadata can name the preset without rebuilding the launch.
   */
  presetId?: string | null;
  credentialId?: string | null;
  /** Chat that spawned this tracked CLI session, independent of terminal ownership. */
  orchestrationParentSessionId?: string;
  /**
   * Agent chat that launched this CLI session when there is no orchestration
   * parent. Passive fact only: it does not nest, wake, or cap permissions.
   */
  launchedBySessionId?: string;
  /** Cosmetic/reporting relationship declared by the spawning chat. */
  spawnKind?: AgentChatSpawnKind;
  importedFrom?: {
    provider: TerminalResumeProvider;
    targetId: string;
    mode: "resume" | "fork";
    importedAt?: string | null;
  } | null;
  // Legacy aliases kept for compatibility with existing helpers and stored rows.
  target?: string | null;
  permissionMode?: AgentChatPermissionMode | null;
};

export type TrackedCliResumeProvider = TerminalResumeProvider;
export type TrackedCliResumeMetadata = TerminalResumeMetadata;

/** A chat's live goal, projected onto its row so lists can show it. */
export type SessionActiveGoal = {
  /** The chat's provider id. Older brains send only "codex" or "claude" (Copilot's goal rode as "claude"). */
  provider: string;
  objective: string;
  /** `active` or `paused` (`ChatGoalStatus`); older brains send Codex's own words (`usage_limited`). */
  status: string;
};

export type TerminalSessionSummary = {
  id: string;
  /** A row built from an ADE Cloud computer's saved chats, because the computer isn't connected. */
  cloudSavedCopy?: boolean;
  laneId: string;
  laneName: string;
  /** The lane's kind, so a screen shows the main checkout as "Main checkout" (`sessionLaneDisplayName`); an older brain sends none. */
  laneType?: LaneType | null;
  ptyId: string | null;
  ownerPid?: number | null;
  ownerProcessStartedAt?: string | null;
  tracked: boolean;
  pinned: boolean;
  manuallyNamed?: boolean;
  goal: string | null;
  /** The chat's live goal (Codex `thread/goal`, Claude `/goal`); absent when none. */
  activeGoal?: SessionActiveGoal | null;
  toolType: TerminalToolType | null;
  /** Completed model/provider transitions for an ADE chat, oldest first. */
  modelHandoffHistory?: AgentChatModelHandoff[];
  /** The chat's latest move to another machine (banner, menu, Work-row chip). */
  crossMachineHandoff?: AgentChatCrossMachineHandoffRecord | null;
  /** A batch move waiting for the person to approve it in this caller chat. */
  crossMachineBatchApproval?: AgentChatCrossMachineBatchMoveApproval | null;
  /**
   * The model this chat is currently running, projected from
   * `AgentChatSessionSummary` so a session ROW can name it without opening the
   * chat. `modelId` is the canonical registry id when the provider's answer
   * resolved to one; `model` is the provider's own raw string and is always the
   * fallback. Both optional: a CLI/shell row has no model at all, and a chat
   * whose provider reported nothing must render nothing rather than a guess.
   *
   * Display sites resolve these through `formatSubagentModelLabel`, never by
   * printing the id — a raw `claude-opus-5` is not what a human should read.
   */
  model?: string | null;
  modelId?: ModelId;
  title: string;
  status: TerminalSessionStatus;
  startedAt: string;
  endedAt: string | null;
  archivedAt?: string | null;
  exitCode: number | null;
  transcriptPath: string;
  headShaStart: string | null;
  headShaEnd: string | null;
  lastOutputPreview: string | null;
  /**
   * ISO timestamp of the session's most recent output/activity
   * (terminal_sessions.last_output_at). Null when it has never produced output;
   * optional so optimistic/partial UI constructions need not supply it. The DB
   * boundary normalizes it to a valid ISO string or null, and consumers treat
   * undefined/null/empty identically, so the extra state is harmless.
   * Used to detect sessions that are old *and untouched*, vs. old-but-active.
   */
  lastActivityAt?: string | null;
  /** Start of the current chat turn. Unlike lastActivityAt, output does not move it. */
  currentTurnStartedAt?: string | null;
  summary: string | null;
  runtimeState: TerminalRuntimeState;
  /** Open-work reads include closing terminals until their process tree exits. */
  ptyExitPending?: boolean;
  pendingInputItemId?: string | null;
  /** Live-only Codex steering pip. Never persisted. */
  steeringInput?: boolean;
  /** Live-only Codex async-question pip. Never persisted; never blocks. */
  asyncQuestion?: boolean;
  /**
   * Live-only: a tracked agent CLI waits on its provider's sign-in on the
   * terminal's machine. The pane shows the sign-in strip or card; the row
   * reads "Sign in needed". Never persisted.
   */
  signInNeeded?: TerminalSignInNeed | null;
  /**
   * Live-only: a tracked agent CLI at its prompt, or an open chat, that has
   * not run a turn yet. The row reads "Ready", not "Done": it has finished
   * nothing. Never persisted.
   */
  awaitingFirstPrompt?: boolean;
  /**
   * A resting chat or tracked CLI whose last turn was stopped. The row reads
   * "Stopped", not "Done", as the transcript says Interrupted. Not a column: a
   * chat keeps it in its saved state, a CLI on its live terminal (the CLI's
   * process ends with the brain).
   */
  lastTurnInterrupted?: boolean;
  /**
   * Settled-lifecycle columns (terminal_sessions.settled_at / status_note /
   * attention_requested_at / attention_message / last_turn_failed_at). All
   * optional for migration tolerance; nullable-ISO semantics match
   * lastActivityAt. settledAt presence = the settled tier (activity clears it
   * at the write site). statusNote is the agent-authored glanceable status line,
   * trimmed to at most 72 characters — agents are asked to aim for 6 words or
   * fewer (and it is used as the outcome once settled).
   * attentionRequestedAt/-Message carry an
   * `ade chat ask` escalation for chat sessions. lastTurnFailedAt marks a chat
   * turn that died on a runtime/API error (cleared on next turn start).
   */
  settledAt?: string | null;
  statusNote?: string | null;
  /** Optional for older peers and project databases that predate this report. */
  activityStatus?: SessionActivityReport | null;
  /** Host timestamp of the latest activity report set or explicit clear. */
  activityStatusChangedAt?: string | null;
  attentionRequestedAt?: string | null;
  attentionMessage?: string | null;
  /** Auditable owner of the current explicit attention declaration. */
  attentionSource?: SessionAttentionSource | null;
  lastTurnFailedAt?: string | null;
  /**
   * Tri-state settle override (terminal_sessions.settle_override). Optional for
   * migration tolerance; null/undefined both mean "no override". Unlike
   * `settledAt` this is an explicit lifecycle control.
   */
  settleOverride?: SessionSettleOverride | null;
  /** Auditable owner/policy that declared the current settled state. */
  settleSource?: SessionSettleSource | null;
  /** Jev's last-turn completion probability; only high-confidence positives surface as a settle nudge. */
  settleNudgeTurnId?: string | null;
  settleNudgeDoneProbability?: number | null;
  /** The turn whose suggestion the user dismissed by settling or un-settling. */
  settleNudgeDismissedTurnId?: string | null;
  /**
   * Snooze is a synced VISIBILITY OVERLAY, never a lifecycle phase — it does
   * not touch `canonicalSessionState()`, only where the UI files the row.
   * `snoozedUntil` is the derived-expiry deadline (there is no scheduler: every
   * surface compares it to now via `isSessionSnoozed`). `snoozedAt` is when the
   * snooze was taken and is load-bearing for early wake — an error is only a
   * hand-raise when it is strictly newer than `snoozedAt`, otherwise the error
   * you snoozed on top of would instantly re-wake the row. Nullable-ISO
   * semantics match `settledAt` / `lastActivityAt`.
   */
  snoozedUntil?: string | null;
  snoozedAt?: string | null;
  /**
   * "Woke" marker: set when a snooze is cleared, so the UI can explain why the
   * row came back. `wokeAt` is nullable-ISO; the UI clears both on visit
   * (`sessionService.clearWokeMarker`).
   */
  wokeAt?: string | null;
  wokeReason?: SessionWakeReason | null;
  resumeCommand: string | null;
  resumeMetadata?: TerminalResumeMetadata | null;
  chatIdleSinceAt?: string | null;
  /** Claude chats: the chat's prompt cache after its last turn. */
  chatPromptCache?: ClaudePromptCache | null;
  /** Earliest armed, unpaused scheduled wake for chat-backed sessions. */
  nextWakeAt?: string | null;
  /** The chat's live PR watches, projected from the chat summary. Absent when none. */
  activePrWatch?: SessionActivePrWatch;
  /** The chat's `awaitingOwnWorkAt`: its last reply said it waits on its own work. */
  awaitingOwnWorkAt?: string | null;
  /**
   * Deprecated mirror of `usageLimitResume.fireAt`, published only for the
   * `armed` and `resuming` states. Old iOS builds read it; new clients read
   * `usageLimitResume`.
   */
  usageLimitParkedUntil?: string | null;
  /**
   * Host-computed usage-limit resume state — the one thing every client renders
   * the resume pill and the session-list label from. Null when no usage limit
   * is live for this chat.
   */
  usageLimitResume?: AgentChatUsageLimitResume | null;
  /** Current ADE-chat mode, projected for desktop Work-row presentation only. */
  chatActivityMode?: "planning" | null;
  /** Live-turn open work, projected from the chat summary (`turnOpenWorkCount`). */
  turnOpenWorkCount?: number;
  /** Authoritative provider-reported background tasks still running after the foreground turn. */
  activeBackgroundTaskCount?: number;
  /**
   * The same live work split into working vs monitoring
   * (`classifyBackgroundWorkKind`). `activeBackgroundTaskCount` stays the total
   * so the mobile roster and push publisher keep reading one number.
   */
  backgroundWork?: SessionBackgroundWork;
  /**
   * ISO instant the live background work began. The elapsed shown beside
   * "Background work" counts from here rather than from `lastActivityAt`, which
   * every provider frame refreshes and which therefore reported a job that had
   * run for hours as seconds old.
   */
  backgroundWorkSince?: string | null;
  /** Agent SDK processes this session owns right now. See `AgentChatSessionSummary`. */
  runtimeProcesses?: RuntimeProcessSummary[];
  /** First tag mirrored from the backing Claude SDK session pointer. */
  claudeTag?: string | null;
  /**
   * Provider account ("instance") this row's session runs under, for `claude`
   * and `codex` only. Absent means the provider's default account.
   */
  instanceId?: string | null;
  /** Saved harness preset this row's session runs under, when there is one. */
  presetId?: string | null;
  /** Stored API credential this row's session runs under, when there is one. */
  credentialId?: string | null;
  /** Owner session id for attached terminals, historically a parent chat id and now also a tracked CLI session id. */
  chatSessionId?: string | null;
  /**
   * Spawn lineage for chat- and tracked CLI-backed sessions, projected from the
   * chat record or CLI resume metadata.
   * `orchestrationParentSessionId` marks work spawned by another chat; `spawnKind`
   * is the spawner-declared relationship (subagent/peer) the sidebar renders as
   * a pill and uses to count a spawner's live children. Both optional
   * for migration tolerance.
   */
  orchestrationParentSessionId?: string;
  /**
   * Agent chat that launched this session when it has no orchestration parent.
   * A passive fact for attribution: it does not nest, wake, or cap permissions.
   */
  launchedBySessionId?: string;
  spawnKind?: AgentChatSpawnKind;
  /** The chat's side chat (`shared/sideChat.ts`), while it has one. Drives the session card's side-chat mark. */
  sideChatSessionId?: string;
  /** Other machines the chat ran commands on (`ade shell start --machine`); their shells join the terminal tool. */
  remoteWork?: AgentChatRemoteWorkUse[];
  /**
   * The tools this session uses now (`shared/sessionToolUse.ts`): live uses
   * only, from the brain that runs the session. Absent when none. Every "tool
   * in use" mark reads this.
   */
  toolUse?: SessionToolUse[];
  /**
   * Sent only by brains older than the tool-use record: the machines in
   * `remoteWork` the current turn uses. Read only by `sessionToolUseOf`, so a
   * row from such a brain keeps its other-machine mark.
   */
  remoteWorkActiveMachineKeys?: string[];
  /**
   * Identity key of the spawn parent, when the parent is an IDENTITY
   * session rather than an ordinary chat (today the only one is the CTO, whose
   * key is `"cto"`). Stamped host-side by `chatSessionProjection`, never derived
   * in a renderer: identity rows are filtered out of every session roster, so a
   * renderer cannot see the parent to ask it.
   *
   * Absent — not null — for the overwhelmingly common case of a chat with no
   * parent or an ordinary chat parent, so "absent" is the single no-op value.
   */
  parentIdentityKey?: string | null;
  /** The scout whose chat started this one (`parentIdentityKey` is then `cto`); absent for a project's CTO. */
  parentBotId?: string | null;
  /** Cursor Cloud agent id when this chat is a live view of a cloud agent. */
  cursorCloudAgentId?: string | null;
  /**
   * `"cloud"` or `"local"`. When present it wins over a leftover
   * `cursorCloudAgentId`, matching `cursorSessionRunsInCloud`.
   */
  cursorRuntime?: "local" | "cloud" | null;
};

/**
 * `linear`: a Linear inbox item (mention, comment, assignment) about the lane's issue.
 * `turn_end_question`: ADE read a question at the end of a turn the agent closed
 * while background work kept running, and raised the hand the agent did not
 * (`main/services/chat/turnEndAsk.ts`). It behaves exactly like `agent_explicit`.
 * `cli_prompt`: Jev identified a high-confidence input prompt in an idle CLI
 * terminal screen.
 */
export type SessionAttentionSource = "agent_explicit" | "provider_structured" | "user" | "linear" | "turn_end_question" | "cli_prompt";

/**
 * Result of a Work-board drag.
 *
 * `changed: false` means the card was already in that column and nothing was
 * written — no message, and nothing to undo. Otherwise `moveId` addresses the
 * staged move until `undoExpiresAt`, after which the message is dispatched and
 * the move is final. `message` is the exact text the agent will receive, or
 * null for the moves that are a status write only.
 */
export type SessionBoardMoveResult = {
  ok: boolean;
  sessionId: string;
  from: WorkBoardColumn;
  to: WorkBoardMoveTarget;
  changed: boolean;
  moveId: string | null;
  message?: string | null;
  undoExpiresAt: string | null;
  /**
   * Why the host refused the move, when it did (`ok: false`).
   *
   * `pending_input`: a structured provider card is still waiting on an answer.
   * Clearing the attention columns would not resolve it — the card would stay
   * in Needs you while the toast claimed the card had moved — and answering the
   * provider on the user's behalf is not something a drag may do. Present only
   * on a refusal, so a caller can say what happened instead of falling back to
   * the "it is already there" wording that a `changed: false` no-op carries.
   *
   * `turn_running`: a drop on Done while the chat is working. A working chat
   * cannot be settled; it can be once its turn ends.
   */
  reason?: "pending_input" | "turn_running";
};

/**
 * Result of reversing a Work-board drag, discriminated on `ok`.
 *
 * A refusal carries WHY — the message already went out, the host no longer
 * knows about the move at all (it restarted between the drag and the undo), or
 * the row moved on under the undo window and there is nothing left of the move
 * to take back. Those are different facts and the caller says different things
 * about them, so they are not collapsed into one boolean.
 */
export type SessionBoardMoveUndoResult =
  | {
    ok: false;
    sessionId: string;
    moveId: string;
    reason: "already_dispatched" | "unknown_move" | "session_advanced";
  }
  | {
    ok: true;
    sessionId: string;
    moveId: string;
    from: WorkBoardColumn;
    to: WorkBoardMoveTarget;
    reversed: true;
  };
export type SessionSettleSource = "agent_explicit" | "user" | "pr_merge" | "operator";

/**
 * A session the person would call done: settled, archived, or its process
 * finished. A detached session is still alive somewhere, so it is not done.
 */
export function isTerminalSessionDone(
  row: { settledAt?: unknown; archivedAt?: unknown; status?: unknown },
): boolean {
  return Boolean(row.settledAt) || Boolean(row.archivedAt)
    || row.status === "completed" || row.status === "failed" || row.status === "disposed";
}

/**
 * When a live session came to rest after a clean turn (the Work row's "Done"),
 * or null while it works, waits on someone, still runs background work or a
 * PR watch, or its last turn failed. Prefers the chat's own "idle since" (the
 * end of its last turn); else its last activity. A chat rests between turns,
 * so a caller that wants "finished the work it was given" compares this with
 * when it handed the work over.
 */
export function sessionRestedAt(row: {
  status?: unknown;
  runtimeState?: unknown;
  pendingInputItemId?: unknown;
  attentionRequestedAt?: unknown;
  lastTurnFailedAt?: unknown;
  activeBackgroundTaskCount?: unknown;
  turnOpenWorkCount?: unknown;
  activePrWatch?: unknown;
  chatIdleSinceAt?: unknown;
  lastActivityAt?: unknown;
}): string | null {
  if (row.status !== "running" || row.runtimeState !== "idle") return null;
  if (row.pendingInputItemId || row.attentionRequestedAt || row.lastTurnFailedAt) return null;
  if (Number(row.activeBackgroundTaskCount ?? 0) > 0 || Number(row.turnOpenWorkCount ?? 0) > 0 || row.activePrWatch) return null;
  for (const at of [row.chatIdleSinceAt, row.lastActivityAt]) {
    if (typeof at === "string" && at) return at;
  }
  return null;
}

export type TerminalSessionDetail = TerminalSessionSummary & {
  // Reserved for future expansion (goal/tool templates, derived deltas, etc.)
};

export type ClaudeSessionPointer = {
  sessionId: string;
  laneId: string;
  laneName: string;
  chatSessionId: string | null;
  title: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
};

export type WindowsShellKind = "powershell" | "cmd" | "git-bash";

/** The chat that started an agent CLI, and how it reports back to that chat. */
export type AgentSpawnLineage = { parentChatSessionId: string; spawnKind: AgentChatSpawnKind | null };

export type PtyCreateArgs = {
  sessionId?: string;
  /** Allow callers to pre-assign a new session id instead of only resuming an existing tracked session. */
  allowNewSessionId?: boolean;
  /** Allow an explicit absolute cwd outside the selected lane worktree. */
  allowExternalCwd?: boolean;
  /** Session that owns this attached terminal, when launched from chat/CLI UI or App Control. */
  chatSessionId?: string | null;
  /**
   * Agent chat that launched this tracked agent CLI with no orchestration
   * parent. Merged into whatever resume metadata the launch resolves (passed or
   * parsed from the command); see `TerminalResumeMetadata.launchedBySessionId`.
   */
  launchedBySessionId?: string | null;
  /**
   * `"agent"` when App Control started this shell, for a chat or chatless.
   * Such a shell is deleted once it is dead and nobody typed into it, and a
   * relaunch reuses it; see `agentShellCleanup`. Omitted means a plain shell.
   */
  launchedBy?: "agent";
  /**
   * With `sessionId` naming an ended shell: run a brand-new process in that
   * row instead of resuming it. The row's start time is now, and a process
   * that dies at once records its own failure rather than restoring the
   * earlier end state the way a resume does. App Control's relaunch.
   */
  freshRun?: boolean;
  /** Parent chat lineage to export to a spawned agent CLI process. */
  spawnLineage?: AgentSpawnLineage | null;
  laneId: string;
  cwd?: string;
  cols: number;
  rows: number;
  title: string;
  tracked?: boolean;
  toolType?: TerminalToolType | null;
  startupCommand?: string;
  /**
   * Shell-specific variants of startupCommand. On Windows the PTY selects the
   * entry only after a native shell has spawned, so fallback shell selection
   * cannot accidentally receive another shell's syntax.
   */
  windowsStartupCommands?: Partial<Record<WindowsShellKind, string>>;
  startupDelayMs?: number;
  /** Optional input to send to the PTY after the process starts. */
  initialInput?: string;
  initialInputDelayMs?: number;
  initialInputReadyTimeoutMs?: number;
  /** When true, create rejects if initialInput cannot be delivered. */
  awaitInitialInput?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /**
   * Fresh provider-launch intent that must be materialized by the runtime
   * which owns the lane. This keeps shell choice, skill roots, home paths, and
   * path-list delimiters native to a pinned remote host.
   */
  runtimeCliLaunch?: {
    provider: AgentChatCliLaunchProvider;
    permissionMode: AgentChatPermissionMode;
    droidPermissionMode?: AgentChatDroidPermissionMode | null;
    musePermissionMode?: AgentChatMusePermissionMode | null;

    devinPermissionMode?: AgentChatDevinPermissionMode | null;
    sessionId?: string;
    model?: string | null;
    reasoningEffort?: string | null;
    fastMode?: boolean | null;
    /** Codex only: "ultrafast" asks for Ultrafast when Fast is on. */
    fastTier?: "ultrafast" | null;
    initialPrompt?: string | null;
    /**
     * Provider account ("instance") to launch under, for `claude` and `codex`
     * only. The runtime that owns the lane resolves it against its own machine
     * instance store — the id travels, the config path does not.
     */
    instanceId?: string;
    /**
     * Saved harness preset the tracked CLI launches under. The runtime that
     * owns the lane resolves it against its own account settings and key store
     * — the id travels, the resolved environment does not.
     */
    presetId?: string;
    /** Stored API credential to launch under, when no preset is named. */
    credentialId?: string;
  };
  /** Optional provider continuation metadata to persist for externally imported sessions. */
  resumeMetadata?: TerminalResumeMetadata | null;
  /**
   * Linear issues to attach to this session before the process spawns, so the
   * CLI agent inherits `ADE_LINEAR_ISSUE_IDS` + `ADE_LINEAR_CONTEXT_FILE` and
   * can read/update its issue through `ade linear` (no Linear MCP/creds needed).
   */
  linearIssues?: LaneLinearIssue[];
  /**
   * Main-process only: the launch command already carries the first prompt
   * (Codex's trailing argument, a resume with the message), so the turn it
   * starts counts as submitted even though no Enter is typed.
   */
  promptSubmittedAtLaunch?: boolean;
  /**
   * Main-process only: `TrackedCliLaunchCommand.promptInArgs`, spread in by a
   * caller that built the launch itself (DAEX's RPC and sync launches).
   * `create` turns it into `promptSubmittedAtLaunch`.
   */
  promptInArgs?: boolean;
  /**
   * Main-process only: a reopen of a CLI whose conversation holds no turn yet
   * (it never got a prompt), so its idle row reads "Ready", not "Done".
   */
  reopenNeverPrompted?: boolean;
  /**
   * Main-process only: DAEX's guidance for a CLI that reads it from a custom
   * instructions directory (`TrackedCliLaunchCommand.customInstructions`).
   */
  customInstructions?: string;
  /**
   * The `--settings` overlay a Droid launch line writes
   * (`TrackedCliLaunchCommand.droidSettings`). The PTY host merges DAEX's MCP
   * servers into a private copy and makes the line copy it instead; a launch
   * without it starts with no DAEX MCP servers.
   */
  droidSettings?: Record<string, unknown>;
  /**
   * Main-process only: the person's first prompt for a CLI launch built
   * outside `runtimeCliLaunch` (DAEX's RPC and sync launches). It names the
   * session when the launch carries it in argv or behind DAEX's guidance.
   */
  firstPrompt?: string;
};

export type PtyCreateResult = {
  ptyId: string;
  sessionId: string;
  pid: number | null;
};

/**
 * Why a tracked agent CLI waits on its sign-in (`TerminalSessionSummary.signInNeeded`).
 * - `no-login`: the machine's disk shows no sign-in, so DAEX did not start the CLI;
 * - `signed-out-screen`: the CLI started and drew its signed-out screen;
 * - `refused`: the CLI refused the first message on its sign-in.
 */
export type TerminalSignInNeed = {
  provider: TerminalResumeProvider;
  reason: "no-login" | "signed-out-screen" | "refused";
  /** DAEX holds the launch's first message and sends it once, after the sign-in. */
  holdsFirstMessage: boolean;
  since: string;
};

/**
 * Ends a sign-in wait on the terminal's machine. `signed-in`: the CLI starts
 * (or starts again) and the held first message goes in once. `open-anyway`:
 * the CLI starts as it is (a setup the disk read cannot see), or keeps its own
 * signed-out screen to sign in there.
 */
export type PtyReleaseSignInHoldArgs = {
  sessionId: string;
  action: "signed-in" | "open-anyway";
};

export type PtyReleaseSignInHoldResult = {
  /** False when the session no longer waits (already released, or gone). */
  released: boolean;
};

export type PtyDisposeArgs = {
  ptyId: string;
  sessionId?: string;
  /** Return a process-exit receipt before a caller changes the worktree. */
  confirmProcessExit?: boolean;
};

export type PtyDisposeResult = {
  disposed: boolean;
  reason: "disposed" | "orphaned" | "missing" | "not-running" | "session-mismatch" | "owned-by-peer" | "already-disposed";
  /** A missing receipt means the runtime did not confirm the process tree exited. */
  processTreeExited?: boolean;
};

/**
 * Text for a running tracked agent CLI (the Work input box, a phone, the web),
 * typed at its prompt only while the prompt is free: never over a turn that is
 * still running, and never into a CLI whose process has ended.
 */
export type AgentCliTypeArgs = {
  sessionId: string;
  text: string;
  /**
   * When the CLI is mid-turn, the host keeps the text in its saved send queue
   * and types it once the prompt is free, instead of answering `deferred`.
   * For callers that keep no queue of their own (the phone, the web).
   */
  holdUntilFree?: boolean;
  /**
   * The caller's id for this text. A second call with the same id (another
   * window sending the same queued item, a retry) gets the first call's
   * answer instead of typing the text again.
   */
  clientMessageId?: string;
  /**
   * `free` (the default): typed only at a free prompt, as above. `now`:
   * typed into the CLI's input at once and submitted, like the person's own
   * keys. Only older desktops send `now` (their terminal's local line); the
   * host still reads it for them.
   */
  when?: "now" | "free";
  /** Who sent it (`sessionInputOrigin`), stamped by the preload. */
  inputOrigin?: unknown;
};

/**
 * `delivered`: typed and submitted. `deferred`: nothing typed, the CLI is
 * mid-turn (or run by another ADE runtime); try again later. `held`: nothing
 * typed yet, the host types it when the prompt is free. `ended`: the CLI's
 * process is gone, so nothing was typed (continue the session instead).
 */
export type AgentCliTypeOutcome = "delivered" | "deferred" | "held" | "ended";

export type AgentCliTypeResult = {
  outcome: AgentCliTypeOutcome;
  /**
   * `delivered` only: typed at once, with no wait for a free prompt, because
   * ADE cannot read this CLI's prompt (`agentCliReadsFreePrompt`). A client
   * says so, since the CLI may have been mid-turn.
   */
  typedAtOnce?: true;
};

export type PtySendToSessionArgs = {
  sessionId: string;
  text: string;
  cols?: number | null;
  rows?: number | null;
  model?: string | null;
  reasoningEffort?: string | null;
  fastMode?: boolean | null;
  permissionMode?: AgentChatPermissionMode | null;
  codexApprovalPolicy?: AgentChatCodexApprovalPolicy | null;
  codexSandbox?: AgentChatCodexSandbox | null;
  codexConfigSource?: AgentChatCodexConfigSource | null;
};

export type PtyResumeSessionArgs = Omit<PtySendToSessionArgs, "text">;

export type PtySendToSessionResult = PtyCreateResult & {
  session: TerminalSessionSummary | null;
  resumed: boolean;
  reusedExistingRuntime: boolean;
};

export type PtyResumeSessionResult = PtySendToSessionResult;

/** Relaunch a tracked agent CLI in its own row, resuming its conversation, with new launch settings or account. */
export type PtyRestartAgentCliArgs = PtyResumeSessionArgs & {
  /** Provider account to relaunch under (Claude and Codex). Saved on the row. */
  instanceId?: string | null;
  /** Refuse, after the settings are checked, while the CLI is mid-turn instead of stopping it. */
  requireIdle?: boolean;
};

export type PtyRestartAgentCliResult = PtyResumeSessionResult & {
  /** True when a running CLI process was stopped first. */
  stoppedProcess: boolean;
};

export type AgentCliInterruptResult = {
  /** Whether a CLI process is running in the terminal. */
  live: boolean;
  /** False when the CLI sat at a free prompt, so nothing was pressed. */
  interrupted: boolean;
  /** The provider's cancel key that was pressed, e.g. "esc". */
  key: string | null;
};

export type PtyDataEvent = {
  ptyId: string;
  sessionId: string;
  projectRoot?: string;
  data: string;
  /**
   * True when `data` is an authoritative terminal snapshot that must replace
   * the renderer's current xterm state instead of being appended.
   */
  replace?: boolean;
  /**
   * Transcript end offset (UTF-8 bytes) after this chunk was appended. null
   * when the transcript can no longer mirror the stream (untracked session,
   * transcript writes disabled, or the transcript byte cap was reached).
   */
  offset?: number | null;
  /**
   * True when `data` is SerializeAddon current-screen CSI (including alt-screen
   * enter). Replacing hydrates must write it verbatim — transcript-grid
   * normalization strips 1049h and can leave the pane blank.
   */
  screen?: boolean;
};

export type PtyExitEvent = {
  ptyId: string;
  sessionId: string;
  projectRoot?: string;
  exitCode: number | null;
};

export type ChatTerminalSession = {
  terminalId: string;
  ptyId: string | null;
  chatSessionId: string | null;
  laneId: string;
  laneName: string;
  title: string;
  toolType: TerminalToolType | null;
  goal: string | null;
  status: TerminalSessionStatus;
  runtimeState: TerminalRuntimeState;
  active: boolean;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  pid: number | null;
  resumeCommand: string | null;
  resumeMetadata?: TerminalResumeMetadata | null;
  lastOutputPreview: string | null;
  summary: string | null;
};

export type ChatTerminalListArgs = {
  chatSessionId?: string | null;
  laneId?: string | null;
  limit?: number | null;
  /** Archived shells are left out unless this is true. Read one by id any time. */
  includeArchived?: boolean | null;
};

export type ChatTerminalReadArgs = {
  terminalId?: string | null;
  ptyId?: string | null;
  chatSessionId?: string | null;
  maxBytes?: number | null;
  since?: number | null;
};

export type ChatTerminalReadResult = {
  terminalId: string;
  data: string;
  nextSince: number;
  /** The terminal's state when read (older brains omit it). */
  status?: TerminalSessionStatus;
  /** Its exit code once it ended; null while it runs or when unknown. */
  exitCode?: number | null;
};

export type ChatTerminalWriteArgs = {
  terminalId?: string | null;
  ptyId?: string | null;
  chatSessionId?: string | null;
  data: string;
  /**
   * The person typed this, not an agent. Claims an agent-started
   * shell for the user so the dead-shell cleanup leaves it alone.
   */
  fromUser?: boolean;
  /**
   * `data` ends in the Enter that submits it (`daex terminal write --submit`).
   * An agent CLI gets the text first and the Enter as its own keystroke after
   * its settle delay, the way DAEX types a message into a CLI; in one write a
   * TUI can take the Enter as a line break. A shell gets it as one write.
   */
  submit?: boolean;
};

export type ChatTerminalResizeArgs = {
  terminalId?: string | null;
  ptyId?: string | null;
  chatSessionId?: string | null;
  cols: number;
  rows: number;
};

export type ChatTerminalSignalArgs = {
  terminalId?: string | null;
  ptyId?: string | null;
  chatSessionId?: string | null;
  signal: "SIGINT" | "SIGTERM" | "SIGKILL";
};

export type ChatTerminalActiveForChatArgs = {
  chatSessionId: string;
};

export type ChatTerminalReattachArgs = {
  chatSessionId: string;
  cols?: number | null;
  rows?: number | null;
};

export type ChatTerminalReattachResult = {
  terminalId: string;
  ptyId: string;
  pid: number | null;
  relaunched: boolean; // false when the existing PTY was already live
};

export type TerminalSnapshotCell = {
  text: string;
  fg: number | null;
  bg: number | null;
  fgMode: "default" | "palette" | "rgb";
  bgMode: "default" | "palette" | "rgb";
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strikethrough?: boolean;
};

export type TerminalSnapshotRow = {
  cells: TerminalSnapshotCell[];
  text: string;
  wrapped: boolean;
};

export type TerminalSerializedSnapshot = {
  version: 1;
  terminalId: string;
  cols: number;
  rows: number;
  capturedAt: string;
  status: TerminalSessionStatus;
  runtimeState: TerminalRuntimeState;
  bufferType: "normal" | "alternate";
  cursorX: number;
  cursorY: number;
  baseY: number;
  viewportY: number;
  serialized: string;
  /**
   * Current-screen CSI (`serialize({ scrollback: 0 })`). Distinct from
   * `serialized`, which includes normal-buffer scrollback and can exceed the
   * 256k mobile hydrate cap. Optional so older on-disk snapshots still parse.
   */
  screenSerialized?: string;
  visibleRows: TerminalSnapshotRow[];
};

/**
 * Current-screen paint for mobile/web hydrate. Unlike the on-disk serialized
 * snapshot this omits `visibleRows` (a 375×53 cell grid is >1 MiB) and is the
 * CSI SerializeAddon output of the live headless xterm, including alt-screen
 * enter when the PTY is on the alternate buffer.
 */
export type TerminalScreenSnapshot = {
  cols: number;
  rows: number;
  bufferType: "normal" | "alternate";
  serialized: string;
};

export type ChatTerminalPreviewArgs = {
  terminalId?: string | null;
  chatSessionId?: string | null;
  maxBytes?: number | null;
};

export type ChatTerminalPreviewResult = {
  terminalId: string;
  session: ChatTerminalSession;
  source: "snapshot" | "transcript" | "empty";
  snapshot: TerminalSerializedSnapshot | null;
  transcript: string | null;
  capturedAt: string;
};

export type TerminalSessionChangedEvent = {
  sessionId: string;
  reason: "meta-updated" | "deleted" | "created";
};

export type ListSessionsArgs = {
  laneId?: string;
  status?: TerminalSessionStatus;
  limit?: number | null;
  toolTypes?: TerminalToolType[];
  /**
   * Only the sessions attached to this chat (`chat_session_id`) — the chat
   * actions pane lists a chat's shells through it. Archived rows are the
   * caller's to filter, unless `includeArchived` is false.
   */
  chatSessionId?: string;
  /**
   * `false` leaves archived rows out before `limit` is applied. Omitted keeps
   * them, as before. Without it a page of the newest rows can be mostly
   * archived shells, and a caller that drops them afterwards (another
   * machine's Work list) gets a short page that misses live chats.
   */
  includeArchived?: boolean;
  /** For lane work checks, exclude ended sessions and include side chats. */
  openOnly?: boolean;
  /**
   * Caps settled rows on their own. When set, every unsettled row comes back
   * (up to `limit`) and at most this many settled ones fill what is left, so
   * a page cannot drop a chat that is still working just because newer chats
   * were settled. Older brains ignore it and return the plain newest page.
   */
  settledLimit?: number;
};

/**
 * How a list read treats a host that cannot answer. Web clients resolve an
 * unanswered list to `[]` by default. `authoritative` rejects instead, and never
 * answers from an earlier list, so a caller can tell "no rows" from "no answer".
 */
export type ListSessionsOptions = {
  authoritative?: boolean;
};

/**
 * How a single-session read treats a host that cannot answer. Web clients resolve
 * an unanswered read to `null` by default, which reads like "no such session".
 * `authoritative` rejects instead, so `null` only ever means the row is gone.
 */
export type GetSessionOptions = {
  authoritative?: boolean;
};

export type DeleteSessionArgs = {
  sessionId: string;
};

export type UpdateSessionMetaArgs = {
  sessionId: string;
  pinned?: boolean;
  manuallyNamed?: boolean;
  title?: string;
  goal?: string | null;
  toolType?: TerminalToolType | null;
  resumeCommand?: string | null;
  resumeMetadata?: TerminalResumeMetadata | null;
  /**
   * Migrate the session to a different lane. Used by identity sessions (CTO /
   * worker) that must remain pinned to the canonical primary lane even if
   * they were previously persisted against a foreign lane.
   */
  laneId?: string;
};

export type ReadTranscriptTailArgs = {
  sessionId: string;
  maxBytes?: number;
  raw?: boolean;
};

export type SessionDeltaSummary = {
  sessionId: string;
  laneId: string;
  startedAt: string;
  endedAt: string | null;
  headShaStart: string | null;
  headShaEnd: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  touchedFiles: string[];
  failureLines: string[];
  computedAt: string | null;
};

// Settlement-blocker types were removed along with `session.settleSelfSession`;
// the rationale lives with the action itself, in services/adeActions/registry.ts.

export type SessionLifecycleSettings = {
  autoSettleLaneSessionsOnPrMerge: boolean;
  /**
   * After a lane's chats have all been settled for five minutes, power off the
   * simulators and emulators those chats started, stop their dev servers and
   * give up the Mac Desktop control they held. One setting per machine, off by default.
   */
  releaseLaneResourcesOnSettle?: boolean;
};
