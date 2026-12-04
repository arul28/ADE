import { isRestartResumeScheduleId } from "../../../shared/chatAutoResume";
import {
  collapseActivityPhaseRows,
  mergeReasoningFragment,
  mergeReasoningTextFragments,
  type ActivityPhaseMergeMeta,
} from "../../../shared/chatActivityPhase";
import type { AgentChatEvent, AgentChatEventEnvelope, AgentChatScheduledWorkStatus, AgentChatSpawnKind, AgentChatStopSource, AgentChatWorkflowProgress, CodexWebSearchResult } from "../../../shared/types";
import {
  deriveSubagentCardName,
  isAgentChatWorkflowProgress,
  isBackgroundShellCommand,
  isGenericSubagentName,
  isRealSubagent,
  longerSubagentText,
  normalizeSubagentLifecycleEvent,
  preferSubagentSummary,
  preferredSubagentAgentType,
  subagentAgentKey,
  SUBAGENT_PLACEHOLDER_SUMMARY,
  isSubagentPlaceholderSummary,
  type NormalizedSubagentLifecycleEvent,
} from "../../../shared/chatSubagents";
import { backgroundCommandLabel } from "../../../shared/chatScheduledWork";
import { readWorkflowScriptPlan } from "../../../shared/chatWorkflowScript";
import { redactCommandLine } from "../../../shared/secretRedaction";
import {
  assistantMessageReactionKey,
  isCtoLearnedChange,
  isCtoReactionEmoji,
  normalizeChatReactionEmoji,
  normalizeChatReactionPart,
  userMessageReactionKey,
} from "../../../shared/types/chat";
import { sceneRowIdentity } from "../../../shared/chatScene";
import { markdownEndsInsideCode } from "../../../shared/markdownUnclosedCode";
import { adeCardProgressTotal, adeCardRowKey } from "../../../shared/adeCard";
import {
  contextCompactMergeKey,
  isContextCompactionChatEvent,
  mergeNormalizedContextCompact,
  normalizeContextCompactEvent,
  toContextCompactChatEvent,
} from "../../../shared/contextCompaction";
import {
  hostSleepNoticeMergeKey,
  isHostResumedNoticeEvent,
  isHostSleepNoticeEvent,
  type HostSleepNoticeShape,
} from "../../../shared/hostSleepNotice";
import { isLegacyProviderRetryNotice } from "../../../shared/providerRetryPresentation";
import { isDroppedSteerDeliveryState, isSettledSteerDeliveryState, isSteerDeliveringNotice } from "../../../shared/chatTranscript";
import { groupStoppedSubagentResultCards, subagentResultKey, subagentSpawnKey } from "./chatSubagentCardGrid";
import { groupedEnvelopeTurnId } from "./chatTranscriptTurnFolds";
import { computerUseEntryWroteImage } from "./chatComputerUseRows";
import { imageViewLocalPath } from "../../../shared/chatImageUrls";
import { foldSpawnCompletionLines, readSpawnCompletionChildId, type SpawnCompletionSibling } from "./spawnCompletionLines";
import { foldQuietNoticeLines, type QuietNoticeSibling } from "./quietNoticeLines";
import { foldSelfHealedFailures } from "./selfHealedFailureLines";
import {
  isChatTaskListEvent,
  reduceChatTaskList,
  type ChatTaskListSnapshot,
} from "../../../shared/chatTaskList";
import {
  classifyTurnFoldEvent,
  inferTurnEndTurnId,
  isForeignTurnEnd,
  snapshotTurnEnd,
  type TurnFold,
  type TurnEndSnapshot,
  type TurnEndStatus,
} from "../../../shared/chatTurnFold";

export type ChatWorkLogStatus = "running" | "completed" | "failed" | "interrupted";
export type ChatWorkLogEntryKind = "tool" | "command" | "file_change" | "web_search" | "hook";
export type ChatWorkLogEntryTone = "tool" | "info" | "error";

export type ChatLocalhostUrl = {
  url: string;
  href: string;
  host: string;
  port: number | null;
};

export type ChatWorkLogFileChange = {
  path: string;
  kind: Extract<AgentChatEvent, { type: "file_change" }>["kind"];
  additions: number;
  deletions: number;
  diff: string;
};

export type ChatWorkLogEntry = {
  id: string;
  createdAt: string;
  label: string;
  detail?: string;
  command?: string;
  changedFiles?: ReadonlyArray<ChatWorkLogFileChange>;
  tone: ChatWorkLogEntryTone;
  status: ChatWorkLogStatus;
  entryKind: ChatWorkLogEntryKind;
  toolName?: string;
  mcp?: NonNullable<Extract<AgentChatEvent, { type: "tool_call" }>["mcp"]>;
  args?: unknown;
  result?: unknown;
  output?: string;
  /** Characters cut from the front of a long live `output` (`LIVE_WORK_LOG_OUTPUT_MAX_CHARS`). */
  outputOmittedChars?: number;
  /** The command event's `outputMode`, read by the merge into an earlier row and not kept. */
  outputMode?: "whole" | "tail";
  localUrls?: ReadonlyArray<ChatLocalhostUrl>;
  cwd?: string;
  query?: string;
  action?: string;
  actions?: NonNullable<Extract<AgentChatEvent, { type: "web_search" }>["actions"]>;
  /** Structured web-search results (max 8), rendered as compact external links. */
  results?: NonNullable<Extract<AgentChatEvent, { type: "web_search" }>["results"]>;
  /** Result count before the producer capped `results` — drives the "+N more" line. */
  resultsTotal?: number;
  itemId?: string;
  turnId?: string;
  parentItemId?: string;
  /**
   * Images the agent opened that this computer-use action wrote (its
   * screenshot, or the picture its observation saved), folded into its line
   * instead of drawing rows of their own (`foldImageViewIntoAction`).
   * Render-side only.
   */
  imageViews?: CodexImageViewRenderEvent[];
};

type HiddenTranscriptEvent =
  | Extract<AgentChatEvent, { type: "activity" }>
  | Extract<AgentChatEvent, { type: "step_boundary" }>
  | Extract<AgentChatEvent, { type: "tool_call" }>
  | Extract<AgentChatEvent, { type: "tool_result" }>
  | Extract<AgentChatEvent, { type: "command" }>
  | Extract<AgentChatEvent, { type: "file_change" }>
  | Extract<AgentChatEvent, { type: "web_search" }>
  | Extract<AgentChatEvent, { type: "reasoning" }>
  | Extract<AgentChatEvent, { type: "pending_input_resolved" }>
  | Extract<AgentChatEvent, { type: "tokens" }>
  | Extract<AgentChatEvent, { type: "api_retry" }>
  | Extract<AgentChatEvent, { type: "codex_moderation_metadata" }>
  // Answer citations feed Sources, the turn chip, and the fold count only.
  | Extract<AgentChatEvent, { type: "sources" }>
  // Token usage drives the chat-column-bottom token footer; inline transcript
  // rows would be duplicate noise.
  | Extract<AgentChatEvent, { type: "codex_token_usage" }>;

type ChatTranscriptVisibleEvent = Exclude<AgentChatEvent, HiddenTranscriptEvent>;

export type RenderReasoningEvent = Extract<AgentChatEvent, { type: "reasoning" }> & {
  /** First fragment's timestamp; the row's own timestamp is the latest one. */
  startTimestamp?: string;
  /**
   * Set only on an activity-phase merge (thought → tool → thought): when the
   * LAST merged thinking run started. The live timer counts from here, and a
   * finished row shows no duration because its span also covers tool work.
   */
  latestStartTimestamp?: string;
  /**
   * Set only by `mergeAdjacentThoughtRows` (chatThoughtRuns.ts): the drawn
   * Thought row stands for these rows, the first of which lends its key.
   */
  thoughtMemberKeys?: string[];
  /**
   * The merged row's duration: every member's measured duration summed, or
   * null when any member has none. Read only when `thoughtMemberKeys` is set.
   */
  thoughtRunDurationSeconds?: number | null;
};

type WorkLogRenderEvent = {
  type: "work_log_entry";
  entry: ChatWorkLogEntry;
  collapseKey?: string;
};

export type ChatWorkLogGroupEvent = {
  type: "work_log_group";
  entries: ChatWorkLogEntry[];
  summary?: string;
  toolUseIds?: string[];
  turnId?: string | null;
  /**
   * Desktop timeline only: a run of computer-use actions that is not the
   * turn's last one, so all of its rows draw compact
   * (`arrangeComputerUseRuns`).
   */
  computerUseCompact?: boolean;
};

export type ChatActivityBundleItem = {
  key: string;
  timestamp: string;
  event: Extract<AgentChatEvent, { type: "scheduled_work_update" }>;
};

export type ChatActivityBundleEvent = {
  type: "activity_bundle";
  items: ChatActivityBundleItem[];
  turnId?: string | null;
};

type SubagentCardStatus = "running" | "completed" | "stopped" | "failed";
type SubagentCardTerminalStatus = Exclude<SubagentCardStatus, "running">;

/**
 * Anchor row for a real subagent, pushed once where the agent started and then
 * mutated IN PLACE (new object, same key) as progress arrives. When the agent
 * ends, this same row becomes its {@link SubagentResultCardRenderEvent}: same
 * position, same key. The thread keeps one card per agent.
 * Row key: `subagent-spawn:${agentKey}`.
 */
export type SubagentSpawnAnchorRenderEvent = {
  type: "subagent_spawn_anchor";
  agentKey: string;
  description: string;
  agentType: string | null;
  /** Explicit provider for spawned ADE chats; absent for runtime-native tasks. */
  provider: string | null;
  /** The model and effort the agent reported, shown on the card's meta line. */
  model?: string | null;
  reasoningEffort?: string | null;
  /**
   * Explicit display name from the lifecycle events (Claude Task `name`, Codex
   * nickname, Cursor label). The card title comes from
   * `deriveSubagentCardName` over description, label, and agentType.
   */
  label?: string | null;
  background: boolean;
  status: "running";
  /** Last meaningful progress summary (placeholder summaries never displace a real one). */
  statusLine: string | null;
  lastToolName: string | null;
  toolCount: number | null;
  startedAt: string;
  /** A reopened card has no settled end or prior result. */
  endedAt?: null;
  resultSummary?: null;
  /**
   * Spawned-ADE-chat navigation. Set only when the source lifecycle event carried
   * a `chat:<id>` taskId (a spawned peer/subagent chat, not a runtime-native
   * subagent). The whole card becomes a button that navigates to this session.
   */
  childSessionId: string | null;
  /** Provider task id for the per-task stop control; null when this card navigates. */
  taskId: string | null;
  /** Cosmetic relationship + completion-report policy; null for runtime-native subagents. */
  spawnKind: AgentChatSpawnKind | null;
  /** A spawned ADE chat that started read-only: a background helper. */
  readOnly?: boolean;
  /**
   * The agent's first start is not in the loaded transcript: the card came
   * from a result or a resumed start whose spawn sits in an older page.
   */
  startNotLoaded?: boolean;
  /** Best-effort parent label (parent's description/agentType); null/absent if unknown. */
  parentLabel?: string | null;
  /** Claude dynamic-workflow snapshot, when this card is a workflow task. */
  workflowProgress?: AgentChatWorkflowProgress | null;
  /** The workflow's `meta.name`, when this card is a workflow task. */
  workflowName?: string | null;
};

/**
 * The script a dynamic workflow ran, as the Workflow tool call carried it.
 * One row in the transcript, above the workflow's own card: the script is the
 * run's plan (`meta.name`, `meta.phases`), and reading it is the only way to
 * see what a run was asked to do when the provider never publishes live phase
 * telemetry (`workflow_progress`).
 */
export type WorkflowScriptRenderEvent = {
  type: "workflow_script";
  /** `meta.name` from the script, when it parses. */
  name: string | null;
  /** The phases the script declares, in order. Planned, not live. */
  phases: ReadonlyArray<string>;
  lines: number;
  script: string;
  /** The Workflow tool call this script came from. */
  itemId: string | null;
};

/**
 * A settled agent's card. Normally the agent's spawn row converted IN PLACE,
 * so it keeps the spawn's position and its `subagent-spawn:${agentKey}` key.
 * Only when the window holds no spawn row for the agent (its start sits in an
 * unloaded older page) is the card appended where the result arrives, under
 * `subagent-result:${agentKey}`. Either way it is mutated in place if a richer
 * summary arrives later. Jumps that name `subagent-result:${agentKey}` resolve
 * to whichever key the card holds (`subagentCardRowKeyCandidates`).
 */

export type SubagentResultCardRenderEvent = {
  type: "subagent_result_card";
  agentKey: string;
  /** Task title, carried so the stopped-group card can label each folded agent. */
  description: string | null;
  /** Agent type and explicit label, carried for the card name (`deriveSubagentCardName`). */
  agentType?: string | null;
  /** Explicit provider for spawned ADE chats; absent for runtime-native tasks. */
  provider?: string | null;
  /** The model and effort the agent reported, shown on the card's meta line. */
  model?: string | null;
  reasoningEffort?: string | null;
  background?: boolean;
  label?: string | null;
  status: SubagentCardTerminalStatus;
  summaryPreview: string | null;
  error: string | null;
  startedAt: string | null;
  endedAt: string;
  durationMs: number | null;
  totalTokens: number | null;
  toolUseCount: number | null;
  worktreeBranch: string | null;
  worktreePath: string | null;
  parentLabel: string | null;
  /** WHO stopped this agent; "unknown" for an event that did not say. */
  stopSource: AgentChatStopSource;
  /** Plain clause naming the cause of a non-user stop. */
  stopReason: string | null;
  /** Last thing this agent was observed doing before it ended. */
  lastActivity: string | null;
  /** True when a real report had already landed before the stop. */
  resultLanded: boolean;
  /**
   * Spawned-ADE-chat navigation, carried over from the running card so a
   * settled child chat stays openable. Null for runtime-native subagents.
   */
  childSessionId: string | null;
  /** Cosmetic relationship; null for runtime-native subagents. */
  spawnKind: AgentChatSpawnKind | null;
  /** A spawned ADE chat that started read-only: a background helper. */
  readOnly?: boolean;
  /**
   * The agent's first start is not in the loaded transcript: the card came
   * from a result or a resumed start whose spawn sits in an older page.
   */
  startNotLoaded?: boolean;
  /**
   * Provider task id, carried over from the running card so a settled card can
   * still be recognized (stop, workflow grouping). Optional: older stored
   * events and hand-built fixtures predate it.
   */
  taskId?: string | null;
  /** Claude dynamic-workflow snapshot, when this card is a workflow task. */
  workflowProgress?: AgentChatWorkflowProgress | null;
  /** The workflow's `meta.name`, when this card is a workflow task. */
  workflowName?: string | null;
};

/** One folded agent inside a {@link SubagentStoppedGroupEvent}. */
export type SubagentStoppedGroupItem = {
  agentKey: string;
  title: string;
  /** What it was doing when it ended; null when nothing was ever observed. */
  lastActivity: string | null;
  /**
   * Whether this agent's report had already landed. A folded row that says
   * only "stopped" hides the difference between work that was lost and work
   * that was finished and then discarded by the fold.
  */
  resultLanded: boolean;
};

/**
 * Why a run of subagents all ended at once. Only same-cause runs fold together:
 * "12 agents stopped" is a useful sentence exactly when the twelve share one
 * explanation, and a lie the moment they do not.
 */
export type SubagentStoppedGroupCause = "interrupt" | "usage_limit";

/**
 * A run of more than `SUBAGENT_CARD_GRID_MAX_COLUMNS` consecutive subagent
 * result cards that all ended for the same reason with no report, folded into
 * one calm card so a mass stop (a dozen — or fifty — agents) renders as a
 * single line instead of a wall of identical cards.
 * Produced by the second-layer grouping pass; never emitted by the first-layer
 * collapse. Row key: `subagent-stopped-group:${cause}:${firstAgentKey}`.
 */
export type SubagentStoppedGroupEvent = {
  type: "subagent_stopped_group";
  cause: SubagentStoppedGroupCause;
  /**
   * Who stopped the run. Only `user` earns "when you interrupted"; every other
   * source has to name itself, because an ADE restart and a sibling brain
   * taking the chat over both used to render as the reader's own doing.
   */
  stopSource: AgentChatStopSource;
  /** Plain clause rendered after "N agents stopped: " for a non-user stop. */
  stopReason: string | null;
  count: number;
  items: SubagentStoppedGroupItem[];
  /**
   * Row keys of the folded result cards (`subagent-spawn:<agentKey>` for a card
   * that settled in place, `subagent-result:<agentKey>` for one appended without
   * its spawn). A jump or event anchor that names one of them lands on this
   * group row.
   */
  memberKeys: string[];
};

/**
 * The whole in-thread presence of a backgrounded shell command: ONE quiet
 * one-liner, pushed where the job started and mutated in place through to its
 * terminal state (no spawn/result cards, and never a second row).
 *
 * It used to be a finish-only chip, so a job that ran for minutes left the
 * thread completely silent while the sidebar flipped to a duration-less
 * "Working" — the two together read as a stalled turn. Showing the line from
 * the start costs no extra rows (the terminal update reuses this one) and gives
 * the run somewhere to point at.
 *
 * TWO producers feed this one row type, and they must land on the SAME key or a
 * mixed transcript renders the job twice:
 *   - the live Claude runtime, which reports background shells as
 *     `scheduled_work_update {kind:"background_task"}` (see
 *     `emitClaudeBackgroundTaskUpdate`) — this is the only producer a running
 *     app actually emits;
 *   - legacy `subagent_*` lifecycle events carrying `taskType: background`,
 *     which is all that older persisted transcripts contain.
 *
 * Row key: `background-chip:${agentKey}` — unchanged from the finish-chip era on
 * purpose; the virtualizer's measuredHeights are keyed by it.
 *
 * Modelled as a union so "running ⇒ no outcome yet" is enforced by the type
 * rather than by a comment on four independently-nullable fields.
 */
export type BackgroundJobLineRenderEvent = {
  type: "background_job_line";
  agentKey: string;
  label: string;
  startedAt: string | null;
  /** Provider task id when ADE can stop this job via `stopTask`. */
  taskId?: string | null;
} & (
  | { status: "running" }
  | {
      status: SubagentCardTerminalStatus;
      /** Null when the producer reports no exit code (the live runtime does not). */
      exitCode: number | null;
      /** Wall-clock between the job's first and last row update. */
      durationMs: number | null;
    }
);

/** One job inside a {@link BackgroundJobGroupRenderEvent}: the line row it stands for. */
export type BackgroundJobGroupMember = {
  key: string;
  timestamp: string;
  event: BackgroundJobLineRenderEvent;
};

/**
 * A run of 2+ consecutive background job lines, whatever their labels and
 * statuses, drawn as ONE compact row (`$ 5 background jobs · 1 running · 3 done
 * · 1 failed ›`) that expands inline to one line per job. Five separate job
 * lines in a row filled a viewport with rules; the chat actions pane already
 * lists each job, so the thread only needs the fact that they ran.
 *
 * Produced by `groupBackgroundJobRuns` (`chatBackgroundJobRuns.ts`) on the
 * drawn rows, after the presentation filter and before the turn fold, so rows
 * the timeline never draws cannot split a run and the fold sees one row. The
 * row key is the FIRST member's own row key (like `subagent_card_grid`), so a
 * lone job line that gains a neighbour stays mounted and keeps its measured
 * height. Never emitted by the collapse pass.
 */
export type BackgroundJobGroupRenderEvent = {
  type: "background_job_group";
  members: BackgroundJobGroupMember[];
  /**
   * Every member's row key, first to last. A job's row key is fixed at first
   * sighting, so the turn fold's turn-end snapshot, jumps, and scroll memory
   * resolve a member through these.
   */
  memberKeys: string[];
};

export type ScheduledWakeDividerRenderEvent = {
  type: "scheduled_wake_divider";
  scheduleId: string;
  kind: "wakeup" | "cron" | "loop";
  reason: string | null;
  firedAt: string;
  late: boolean;
  turnId?: string;
};

/**
 * Header row rendered above a completion message delivered when a spawned
 * `subagent` finished (`user_message.metadata.spawnCompletion`). Carries the
 * child session id so the row's `[open ›]` affordance navigates to the child.
 * Row key: `spawn-wake:${childSessionId}:${childTurnId || steerId || turnId || sequence}`.
 */
export type SpawnWakeDividerRenderEvent = {
  type: "spawn_wake_divider";
  childSessionId: string;
  childTitle: string;
  spawnKind: AgentChatSpawnKind;
  status: "completed" | "failed" | "stopped";
  summary: string | null;
  /** Set when the child ran on another machine than this chat. */
  childMachineName?: string;
  /**
   * A DAEX scout's answer to this chat's ask (`metadata.botReply`): the row
   * draws that scout's face instead of the subagent mark.
   */
  bot?: { botId: string; look: { animal: string; color: string } | null };
  turnId?: string;
};

/** One member of a {@link SubagentCardGridEvent}: the card row as the collapse built it. */
export type SubagentCardGridMember = {
  key: string;
  timestamp: string;
  event: SubagentSpawnAnchorRenderEvent | SubagentResultCardRenderEvent;
};

/**
 * A run of 2+ consecutive subagent cards of ANY state (running, finished,
 * failed, stopped), drawn side by side as one grid row. Cards settle in place,
 * so a grid keeps its cards and their order while agents finish one by one.
 * Produced by {@link groupSubagentCardGrids} on the presented rows, before the
 * turn fold.
 *
 * Row key: the FIRST member's own row key. A lone card renders through the
 * same grid component, so a second card joining keeps the first mounted, and
 * the row keeps its measured height (a side-by-side row is about as tall as
 * one card).
 */
export type SubagentCardGridEvent = {
  type: "subagent_card_grid";
  members: SubagentCardGridMember[];
  /** Member row keys, first to last (`members[0].key` is the row key). */
  memberKeys: string[];
};

/**
 * The one row a finished turn's intermediate work folds into
 * (`Worked for 4m 12s · 18 tools`). Presentation only and produced last, by
 * {@link applyChatTranscriptTurnFolds}: nothing persists it, no emitter produces
 * it, and no grouping pass sees it. Row key: `turn-fold:${turnId}`.
 */
export type TurnFoldRenderEvent = {
  type: "turn_fold";
  foldId: string;
  turnId: string;
  /** Row key of the turn's `done` row (duration, tools, and files are keyed by it). */
  turnEndKey: string;
  status: TurnEndStatus;
  /** Rows hidden while the fold is closed. */
  hiddenCount: number;
  subagentCount: number;
  /** Background jobs in the span, and how many failed (`· 5 jobs (1 failed)`). */
  jobCount?: number;
  failedJobCount?: number;
};

/**
 * The one row a run of self-paced wake-up checks folds into (every check but
 * the latest). Presentation only, produced after the turn fold by
 * `applyWakeChains`. Row key: `wake-chain:${firstTurnId}`.
 */
export type WakeChainRenderEvent = {
  type: "wake_chain";
  chainId: string;
  checkCount: number;
  firstAt: string;
  lastAt: string;
};

/** Presentation only: marks where rows that arrived while the reader was away begin. */
export type NewSinceDividerRenderEvent = {
  type: "new_since_divider";
  sinceMs: number;
};

export type TurnDiagnosticsEvent = Extract<AgentChatEvent, { type: "turn_diagnostics" }>;
export type TurnRecoveryReceiptEvent = Extract<AgentChatEvent, { type: "turn_recovery" | "codex_turn_recovery" }>;

/**
 * ONE "Turn details" row per turn: every `turn_diagnostics` snapshot and the
 * recovery receipt (`turn_recovery` / legacy `codex_turn_recovery`) of that
 * turn. Produced by the collapse pass only. Codex emits diagnostics under two
 * keys — its session-startup key (MCP startup, before the turn has an id) and
 * the turn id — so the id-less snapshot joins the details row of the window it
 * arrived in (see {@link upsertTurnDetailsRow}); keying by the emitter's key
 * drew two "Turn details" rows for one turn.
 *
 * Row key: `turn-details:<turnId>`, or the first event's own row key when the
 * first contribution had no turn id. Both are identity-based, so a replay
 * assigns the same key.
 */
export type TurnDetailsRenderEvent = {
  type: "turn_details";
  /** The turn these details belong to, once any contribution named it. */
  turnId?: string;
  /** Latest cumulative diagnostics snapshot per emitter key, first-seen order. */
  diagnostics: ReadonlyArray<{ source: string; event: TurnDiagnosticsEvent }>;
  /** The turn's latest recovery receipt; the provider-neutral shape wins over the Codex alias. */
  recovery: TurnRecoveryReceiptEvent | null;
};

/**
 * The chat's ONE task list (see `shared/chatTaskList.ts`). Every `plan` and
 * `todo_update` that writes the list moves this single row to where that event
 * landed — the row is removed from its old position and appended, keeping its
 * key — so the thread shows exactly one task list, at the turn of its latest
 * update. A list that is cleared removes the row.
 *
 * Row key: `task-list:<sessionId>` ({@link taskListRowKey}).
 */
export type TaskListRenderEvent = {
  type: "task_list";
  list: ChatTaskListSnapshot;
  /** Turn of the event that last moved the row, for fold-window membership. */
  turnId?: string;
};

export const TASK_LIST_ROW_KEY_PREFIX = "task-list:";

export function taskListRowKey(sessionId: string): string {
  return `${TASK_LIST_ROW_KEY_PREFIX}${sessionId}`;
}

export function isTaskListRowKey(key: string): boolean {
  return key.startsWith(TASK_LIST_ROW_KEY_PREFIX);
}

/** What a Turn details row adds up to: summed checks, integrations deduped by name. */
export function summarizeTurnDetails(event: TurnDetailsRenderEvent): {
  moderationChecks: number;
  integrations: Array<{ integration: string; message?: string | null }>;
} {
  let moderationChecks = 0;
  const integrations = new Map<string, { integration: string; message?: string | null }>();
  for (const { event: diagnostics } of event.diagnostics) {
    moderationChecks += Math.max(0, diagnostics.moderationChecks ?? 0);
    for (const failure of diagnostics.optionalIntegrationFailures ?? []) {
      const previous = integrations.get(failure.integration);
      integrations.set(failure.integration, failure.message ? failure : previous ?? failure);
    }
  }
  return { moderationChecks, integrations: [...integrations.values()] };
}

export type ChatTranscriptRenderEvent =
  | ChatTranscriptVisibleEvent
  | RenderReasoningEvent
  | WorkLogRenderEvent
  | SubagentSpawnAnchorRenderEvent
  | SubagentResultCardRenderEvent
  | WorkflowScriptRenderEvent
  | BackgroundJobLineRenderEvent
  | ScheduledWakeDividerRenderEvent
  | SpawnWakeDividerRenderEvent
  | TurnDetailsRenderEvent
  | TaskListRenderEvent;

export type ChatTranscriptRenderEnvelope = {
  key: string;
  timestamp: string;
  event: ChatTranscriptRenderEvent;
  /**
   * How many folded events this row stands for. Set only for `spawn_completed`
   * notices (the adjacency fold, then `foldSpawnCompletionLines`), which the
   * line renders as a trailing `×N`.
   * Render-side only: nothing persists it and no emitter produces it.
   */
  repeatCount?: number;
  /**
   * Later `codex_image_view` events folded into this one by adjacency, oldest
   * first. A run of screenshots the agent looked at reads as one strip, not one
   * row per file. Render-side only, like `repeatCount`.
   */
  imageViewSiblings?: CodexImageViewRenderEvent[];
  /**
   * Other children's `spawn_completed` rows drawn on this one's line, in
   * transcript order. Set only by `foldSpawnCompletionLines`. Render-side
   * only, like `repeatCount`.
   */
  spawnCompletionSiblings?: SpawnCompletionSibling[];
  /**
   * Other receipts drawn on this line's `+N`, in transcript order. Set only by
   * `foldQuietNoticeLines`. Render-side only, like `repeatCount`.
   */
  quietNoticeSiblings?: QuietNoticeSibling[];
  /**
   * Copied off the source envelope's `provenance.timestampSynthetic`. True when
   * `timestamp` is an ordering placeholder with no provider time behind it; the
   * row still sorts on it but must not show it as a clock (subagent drill-in).
   */
  timestampSynthetic?: boolean;
  /**
   * What names this row on disk for a scene drawn in it.
   *
   * Derived here, from the row's own event and key, because row identity is a
   * property of the row: the renderer had been recomputing it at the point of
   * use, which put the one function whose answer is a FILE NAME in the project
   * — stable across every rebuild of the transcript, or the scene re-runs and
   * re-files on every reopen — in a component's render body. See
   * {@link sceneRowIdentity}.
   *
   * Optional only because the row builders below construct envelopes literally;
   * every row that leaves this module through a collapse entry point has been
   * stamped, so a reader may treat an absent one as "this row cannot hold a
   * scene" rather than "not computed yet".
   */
  sceneScopeKey?: string;
};

export type ChatTranscriptGroupedEnvelope = {
  key: string;
  timestamp: string;
  event:
    | ChatTranscriptRenderEvent
    | ChatWorkLogGroupEvent
    | ChatActivityBundleEvent
    | SubagentStoppedGroupEvent
    | SubagentCardGridEvent
    | BackgroundJobGroupRenderEvent
    | TurnFoldRenderEvent
    | WakeChainRenderEvent
    | NewSinceDividerRenderEvent;
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `repeatCount`. */
  repeatCount?: number;
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `imageViewSiblings`. */
  imageViewSiblings?: CodexImageViewRenderEvent[];
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `spawnCompletionSiblings`. */
  spawnCompletionSiblings?: SpawnCompletionSibling[];
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `quietNoticeSiblings`. */
  quietNoticeSiblings?: QuietNoticeSibling[];
  /**
   * On a `done` row: the turn ended at a usage limit, so its turn-end line
   * says so and the error row is not drawn. Set only by `foldTurnFailureRows`.
   * Render-side only, like `repeatCount`.
   */
  endedAtUsageLimit?: boolean;
  /**
   * On a failed turn's `done` row: the turn's failure line already says what
   * went wrong, so the turn-end line does not say "failed" again. Set only by
   * `foldTurnFailureRows`. Render-side only.
   */
  failureShown?: boolean;
  /**
   * On a failure line: what the turn's later errors said, folded into this
   * one line's Details. Set only by `foldTurnFailureRows`. Render-side only.
   */
  failureNotes?: string[];
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `timestampSynthetic`. */
  timestampSynthetic?: boolean;
  /** Carried through from `ChatTranscriptRenderEnvelope`; see its `sceneScopeKey`. */
  sceneScopeKey?: string;
};

export type CodexImageViewRenderEvent = Extract<AgentChatEvent, { type: "codex_image_view" }>;
type PlanTranscriptEvent = Extract<AgentChatEvent, { type: "plan" }>;
type TodoUpdateTranscriptEvent = Extract<AgentChatEvent, { type: "todo_update" }>;
type TaskListSourceEvent = PlanTranscriptEvent | TodoUpdateTranscriptEvent;

/**
 * Live per-subagent state threaded through the collapse pass. `rowIndex` lets an
 * appended progress/result event index back into the rows array and mutate the
 * anchor in place. Subagent lifecycle handling splices exactly one kind of row —
 * a stale background-job line the scheduled-work producer opened for what turns
 * out to be a real subagent; transcript retractions remove text rows. Both
 * repair every stored position afterwards.
 */
type SubagentAnchorState = {
  agentKey: string;
  /**
   * Stable identity used for row keys. Fixed at creation from the first agentKey
   * seen and NEVER changed on rebind — the virtualizer's measuredHeights and
   * sticky-bottom depend on it. The displayed `agentKey` may migrate taskId →
   * agentId, but the render keys stay put.
   */
  renderKeyBase: string;
  /**
   * Index of the agent's ONE card row: the spawn anchor, which the terminal
   * event converts in place into the result card (null for background-shell
   * commands, and until the first card lands).
   */
  rowIndex: number | null;
  /**
   * Key of that card row: `subagent-spawn:` when the spawn was in the window,
   * `subagent-result:` when the result arrived without it. Fixed once set, so
   * the card keeps its measured height across the running -> settled change.
   */
  cardKey: string | null;
  /** Index of the background finish-chip row (null unless a background shell). */
  /**
   * Latched once this task has opened a background-job line. Classification is
   * derived per event and can legitimately FLIP: a late `agentType` upgrades
   * `background` to a real subagent type, which would otherwise strand the
   * running one-liner forever AND push a full result card for the same task.
   * Once the line exists, the task stays a background job.
   */
  backgroundLineOpened: boolean;
  /**
   * Longest description any lifecycle event carried. Drives classification and
   * the job-line label, NOT the card title: Claude's `task_progress` frames put
   * the current activity ("Running …", "Reading <path>") in `description`.
   */
  description: string | null;
  /** The card title: the description the FIRST `subagent_started` carried. */
  title: string | null;
  /** First explicit display name (Claude Task `name`, Codex nickname, Cursor label). */
  label: string | null;
  agentType: string | null;
  provider: string | null;
  /** The model and effort the agent reported; null until it does. */
  model: string | null;
  reasoningEffort: string | null;
  taskType: string | null;
  command: string | null;
  background: boolean;
  startedAt: string;
  endedAt: string | null;
  progressSummary: string | null;
  statusLine: string | null;
  lastToolName: string | null;
  toolCount: number | null;
  status: SubagentCardStatus;
  resultSummary: string | null;
  error: string | null;
  /** Child session id for a spawned ADE chat (`chat:<id>` taskId); null otherwise. */
  childSessionId: string | null;
  /**
   * Provider task id for per-task stop. Null for spawned ADE chats (`chat:<id>`)
   * — those navigate rather than stop in-place.
   */
  taskId: string | null;
  /** Spawn-kind carried on the `subagent_started` event; null for runtime-native subagents. */
  spawnKind: AgentChatSpawnKind | null;
  /** The `subagent_started` said the spawned chat is read-only (a background helper). */
  readOnly: boolean;
  /** The state began at a result or a resumed start, not at the agent's first start. */
  startNotLoaded: boolean;
  /** Result-only usage/worktree metadata surfaced on the result card. */
  totalTokens: number | null;
  toolUseCount: number | null;
  worktreeBranch: string | null;
  worktreePath: string | null;
  /** Parent agent id carried on any lifecycle event; resolves the parent label. */
  parentAgentId: string | null;
  /**
   * Claude dynamic-workflow snapshot carried on the workflow task's own
   * lifecycle events (`meta.name` lands in `workflowName`). Null for every
   * ordinary subagent. Phases + per-agent phase titles live here, which is how
   * the timeline groups a workflow run.
   */
  workflowProgress: AgentChatWorkflowProgress | null;
  workflowName: string | null;
};

type CollapseTranscriptContext = {
  latestTodoItemsByTurn: Map<string, TodoUpdateTranscriptEvent["items"]>;
  /** Subagent lifecycle state keyed by agentKey (agentId ?? taskId). */
  subagentAnchors: Map<string, SubagentAnchorState>;
  /** Semantic provider failures already rendered for a specific turn. */
  errorKeysByTurn: Set<string>;
  /**
   * Item ids of Workflow tool calls whose script already has its own row, so
   * the call and its result do not also render as generic tool rows.
   */
  workflowScriptItemIds: Set<string>;
  /** Durable user-message lifecycle rows keyed by ADE steer id. */
  userMessageRowIndexBySteer: Map<string, number>;
  /** Resolution events that arrived before their durable user-message row. */
  unmatchedUserMessageResolutionsBySteer: Map<
    string,
    Extract<AgentChatEvent, { type: "user_message_resolution" }>
  >;
  /** The one `turn_details` row of each turn, keyed by turn id. */
  turnDetailsRowIndexByTurn: Map<string, number>;
  /**
   * The `turn_details` row of the current window (since the last user message
   * or own turn end), which an id-less diagnostics snapshot joins. Null when
   * the window has none yet.
   */
  turnDetailsWindowRowIndex: number | null;
  /** Actionable stalled-turn card keyed by turn id. */
  stalledRowIndexByTurn: Map<string, number>;
  /**
   * `ade_card` rows keyed by `cardId`. A repeat emit mutates the stored row IN
   * PLACE (new object, SAME key) so the virtualizer's measured height survives
   * the update — the same discipline as the subagent spawn anchor above.
   */
  adeCardRowIndexById: Map<string, number>;
  /**
   * `background_job_line` rows keyed by their row key. Keyed by row key rather
   * than task id because two different producers (live scheduled-work updates
   * and legacy subagent lifecycle events) upsert into the same key space.
   */
  backgroundJobRowIndexByKey: Map<string, number>;
  /**
   * Identical system notices already rendered, scoped per turn. Dedupe used to
   * compare against the IMMEDIATELY previous row, so any row pushed between two
   * copies of the same notice — a background job line, a work-log entry — broke
   * the adjacency and the notice repeated. A real transcript ended up with the
   * same `Approaching Claude plan limit` card half a dozen times in one turn.
   *
   * Keyed by the full notice signature INCLUDING its turn id, so a different
   * kind, different text, different detail, or a later turn all still render.
   */
  systemNoticeSignatures: Set<string>;
  /** Approval / question item ids that already received `pending_input_resolved`. */
  resolvedInputItemIds: Set<string>;
  /**
   * What was live when each turn's `done` arrived, keyed by turn id. Taken once
   * (the first `done` for a turn wins) while events replay in order, so the
   * turn fold's keep-visible decision is sticky and a reload reproduces it.
   */
  turnEndSnapshots: Map<string, TurnEndSnapshot>;
  /**
   * How many events so far share each row-key base (see
   * `allocateTranscriptEventRowKey`). Carried so an incremental append numbers
   * a repeated base exactly as a full replay does.
   */
  eventRowKeyOrdinals: RowKeyOrdinals;
  /**
   * Row keys of `done` rows that ended someone else's window (a subagent's
   * turn inside the parent's; see `isForeignTurnEnd`). The parent's snapshot
   * walks back over them instead of stopping, whichever order the two arrive.
   */
  foreignTurnEndKeys: Set<string>;
  /** Position of the one `task_list` row, or null while the chat has none. */
  taskListRowIndex: number | null;
  /**
   * `work_log_entry` rows keyed by `collapseKey`. A tool call, its resend and
   * its result all land on one row; without this every first sighting of a
   * tool scanned the whole transcript for a row that is not there.
   */
  workLogRowIndexByCollapseKey: Map<string, number>;
  /**
   * Text rows that a later fragment of the same message joined across a tool
   * (or other) row because the row stopped inside open code (see
   * `unclosedCodeTextRowIndex`), keyed by row key, with the row count at that
   * join. Once the code closed, the rest of the message keeps joining the row
   * only while no row was added after it; a new tool row ends that.
   */
  continuedTextRowWatermarks: Map<string, string>;
  /**
   * True when this context has seen every row since the list was empty. Only
   * then does a key missing from one of the row-index maps prove the row does
   * not exist; a context made for rows it did not build keeps the full scan.
   */
  rowIndexesComplete: boolean;
  /**
   * The two most recent {@link CollapseCheckpoint}s, oldest first. See
   * {@link collapseChatTranscriptEventsIncrementalWithContext}.
   */
  checkpoints: CollapseCheckpoint[];
};

/**
 * The collapse state as it was after the first `eventCount` events. A provider
 * resend replaces an envelope a few events back, and the rows after it depend
 * on everything before it, so the only exact answer is a replay. A checkpoint
 * lets that replay start a few hundred events back instead of at the first
 * event of the chat. Never mutated: a resume works on a clone.
 */
type CollapseCheckpoint = {
  eventCount: number;
  firstEvent: AgentChatEventEnvelope;
  lastEvent: AgentChatEventEnvelope;
  rows: ChatTranscriptRenderEnvelope[];
  context: CollapseTranscriptContext;
};

/**
 * The row-key ordinal counts of a collapse context. A long chat holds one entry
 * per distinct event base (thousands), and every checkpoint needs its own copy,
 * so a plain Map copy made each checkpoint cost as much as a few hundred events.
 * A fork instead freezes what was written so far as a shared, never-mutated
 * layer and gives each side a fresh map on top. Adjacent layers merge when the
 * newer is at least half the older's size, so there are O(log n) layers and a
 * merge large enough to matter happens only after the chat has roughly doubled.
 */
class RowKeyOrdinals {
  private own = new Map<string, number>();

  constructor(
    private layers: readonly ReadonlyMap<string, number>[] = [],
    /**
     * The session the first counted event belonged to. Nearly every event of a
     * chat shares it, so its bases are counted under the bare base and other
     * sessions' under a prefix no base can start with (a base starts with an
     * event type). That keeps the hashed key short; the row key is unchanged.
     */
    private homeSessionId: string | null = null,
  ) {}

  /** The ordinal for this session + base, counting it. */
  next(sessionId: string, base: string): number {
    if (this.homeSessionId === null) this.homeSessionId = sessionId;
    const key = sessionId === this.homeSessionId ? base : `\u0000${sessionId}\u0000${base}`;
    const ordinal = this.get(key) ?? 0;
    this.own.set(key, ordinal + 1);
    return ordinal;
  }

  private get(key: string): number | undefined {
    const own = this.own.get(key);
    if (own !== undefined) return own;
    for (let index = this.layers.length - 1; index >= 0; index -= 1) {
      const value = this.layers[index]!.get(key);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /** An independent copy; this one keeps answering exactly as before. */
  fork(): RowKeyOrdinals {
    if (this.own.size) {
      const layers = [...this.layers, this.own];
      while (layers.length >= 2 && layers[layers.length - 2]!.size <= 2 * layers[layers.length - 1]!.size) {
        const newer = layers.pop()!;
        const merged = new Map(layers.pop()!);
        for (const [key, value] of newer) merged.set(key, value);
        layers.push(merged);
      }
      this.layers = layers;
      this.own = new Map();
    }
    return new RowKeyOrdinals(this.layers, this.homeSessionId);
  }
}

/** A checkpoint is taken each time this many events have passed the newest one. */
const COLLAPSE_CHECKPOINT_INTERVAL = 128;

export function createCollapseTranscriptContext(
  { rowIndexesComplete = false }: { rowIndexesComplete?: boolean } = {},
): CollapseTranscriptContext {
  return {
    latestTodoItemsByTurn: new Map(),
    subagentAnchors: new Map(),
    errorKeysByTurn: new Set(),
    workflowScriptItemIds: new Set(),
    userMessageRowIndexBySteer: new Map(),
    unmatchedUserMessageResolutionsBySteer: new Map(),
    turnDetailsRowIndexByTurn: new Map(),
    turnDetailsWindowRowIndex: null,
    stalledRowIndexByTurn: new Map(),
    adeCardRowIndexById: new Map(),
    backgroundJobRowIndexByKey: new Map(),
    systemNoticeSignatures: new Set(),
    resolvedInputItemIds: new Set(),
    turnEndSnapshots: new Map(),
    eventRowKeyOrdinals: new RowKeyOrdinals(),
    foreignTurnEndKeys: new Set(),
    taskListRowIndex: null,
    workLogRowIndexByCollapseKey: new Map(),
    continuedTextRowWatermarks: new Map(),
    rowIndexesComplete,
    checkpoints: [],
  };
}

/**
 * An independent copy of a collapse context, without its checkpoints. Every
 * field is copied by name so a field added to the context fails to compile
 * here until it is copied too. Values are primitives, immutable events, or
 * snapshots written once; only the subagent states are mutated in place, and
 * several map keys alias one state, so the copy keeps that aliasing.
 */
function cloneCollapseTranscriptContext(context: CollapseTranscriptContext): CollapseTranscriptContext {
  const stateCopies = new Map<SubagentAnchorState, SubagentAnchorState>();
  const subagentAnchors = new Map<string, SubagentAnchorState>();
  for (const [key, state] of context.subagentAnchors) {
    let copy = stateCopies.get(state);
    if (!copy) {
      copy = { ...state };
      stateCopies.set(state, copy);
    }
    subagentAnchors.set(key, copy);
  }
  return {
    latestTodoItemsByTurn: new Map(context.latestTodoItemsByTurn),
    subagentAnchors,
    errorKeysByTurn: new Set(context.errorKeysByTurn),
    workflowScriptItemIds: new Set(context.workflowScriptItemIds),
    userMessageRowIndexBySteer: new Map(context.userMessageRowIndexBySteer),
    unmatchedUserMessageResolutionsBySteer: new Map(context.unmatchedUserMessageResolutionsBySteer),
    turnDetailsRowIndexByTurn: new Map(context.turnDetailsRowIndexByTurn),
    turnDetailsWindowRowIndex: context.turnDetailsWindowRowIndex,
    stalledRowIndexByTurn: new Map(context.stalledRowIndexByTurn),
    adeCardRowIndexById: new Map(context.adeCardRowIndexById),
    backgroundJobRowIndexByKey: new Map(context.backgroundJobRowIndexByKey),
    systemNoticeSignatures: new Set(context.systemNoticeSignatures),
    resolvedInputItemIds: new Set(context.resolvedInputItemIds),
    turnEndSnapshots: new Map(context.turnEndSnapshots),
    eventRowKeyOrdinals: context.eventRowKeyOrdinals.fork(),
    foreignTurnEndKeys: new Set(context.foreignTurnEndKeys),
    taskListRowIndex: context.taskListRowIndex,
    workLogRowIndexByCollapseKey: new Map(context.workLogRowIndexByCollapseKey),
    continuedTextRowWatermarks: new Map(context.continuedTextRowWatermarks),
    rowIndexesComplete: context.rowIndexesComplete,
    checkpoints: [],
  };
}

/** Record the state after `eventCount` events; keeps the two newest. */
function recordCollapseCheckpoint(
  context: CollapseTranscriptContext,
  rows: ChatTranscriptRenderEnvelope[],
  events: readonly AgentChatEventEnvelope[],
  eventCount: number,
): void {
  if (eventCount <= 0) return;
  context.checkpoints = [
    ...context.checkpoints.slice(-1),
    {
      eventCount,
      firstEvent: events[0]!,
      lastEvent: events[eventCount - 1]!,
      rows: rows.slice(),
      context: cloneCollapseTranscriptContext(context),
    },
  ];
}

/** Turn-end snapshots recorded by a collapse pass; empty without a context. */
export function readTurnEndSnapshots(
  context: CollapseTranscriptContext | null | undefined,
): ReadonlyMap<string, TurnEndSnapshot> {
  return context?.turnEndSnapshots ?? EMPTY_TURN_END_SNAPSHOTS;
}

const EMPTY_TURN_END_SNAPSHOTS: ReadonlyMap<string, TurnEndSnapshot> = new Map();

function renderEventTurnId(event: ChatTranscriptRenderEvent): string | null {
  const value = (event as { turnId?: unknown }).turnId;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

/**
 * Record what was live when this turn ended. The window is every row after the
 * turn's user message (or the previous turn end that owned its window), in its
 * state right now — keyed rows mutate in place later, which is exactly why this
 * is taken here. The window rules match `deriveTurnFolds`: a subagent's `done`
 * inside the window is stepped over (and recorded as foreign, so no snapshot
 * is taken for it), and an id-less `done` is filed under the inferred turn id.
 */
function recordTurnEndSnapshot(
  rows: ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "done" }>,
  rowKey: string,
  context: CollapseTranscriptContext,
): void {
  let start = rows.length;
  let boundaryTurnId: string | null = null;
  const windowTurnIds = new Set<string>();
  while (start > 0) {
    const row = rows[start - 1]!;
    if (row.event.type === "done") {
      if (!context.foreignTurnEndKeys.has(row.key)) break;
    } else if (classifyTurnFoldEvent(row.event) === "boundary") {
      boundaryTurnId = renderEventTurnId(row.event);
      if (boundaryTurnId) windowTurnIds.add(boundaryTurnId);
      break;
    } else {
      const rowTurnId = renderEventTurnId(row.event);
      if (rowTurnId) windowTurnIds.add(rowTurnId);
    }
    start -= 1;
  }
  const ownTurnId = event.turnId?.trim() || null;
  if (isForeignTurnEnd(ownTurnId, windowTurnIds)) {
    context.foreignTurnEndKeys.add(rowKey);
    return;
  }
  const windowRows = rows.slice(start);
  const turnId = ownTurnId ?? inferTurnEndTurnId(
    boundaryTurnId,
    windowRows.map((row) => ({ role: classifyTurnFoldEvent(row.event), turnId: renderEventTurnId(row.event) })),
  );
  if (!turnId || context.turnEndSnapshots.has(turnId)) return;
  context.turnEndSnapshots.set(turnId, snapshotTurnEnd(windowRows, {
    isInputResolved: (itemId) => context.resolvedInputItemIds.has(itemId),
    isTodoListUnfinished: (todoTurnId) => (
      context.latestTodoItemsByTurn.get(todoSnapshotKey(todoTurnId))
        ?.some((item) => item.status !== "completed") ?? false
    ),
  }));
}

/**
 * Identity of a system notice for per-turn dedupe: everything a reader would use
 * to tell two notices apart, plus the turn they belong to.
 */
function systemNoticeSignature(
  event: Extract<AgentChatEvent, { type: "system_notice" }>,
): string {
  const turnId = event.turnId ?? null;
  const kind = event.noticeKind ?? null;
  const message = event.message.trim();
  const detail = event.detail ?? null;
  // Two stand-ins for different oversized rows can read the same; the row's
  // offset tells them apart.
  if (event.omittedRow) {
    return `o${JSON.stringify([turnId, kind, message, detail, event.omittedRow.offset])}`;
  }
  // The common notice has text fields only: join them with a separator none of
  // them holds ("s" form). Anything else is JSON ("j" form). The two forms
  // never collide, and each is exact within itself.
  if (
    (detail === null || typeof detail === "string")
    && !message.includes(NOTICE_SIGNATURE_SEPARATOR)
    && !(detail ?? "").includes(NOTICE_SIGNATURE_SEPARATOR)
    && !(turnId ?? "").includes(NOTICE_SIGNATURE_SEPARATOR)
  ) {
    return `s${turnId === null ? "" : `+${turnId}`}${NOTICE_SIGNATURE_SEPARATOR}${kind ?? ""}${NOTICE_SIGNATURE_SEPARATOR}${detail === null ? "" : `+${detail}`}${NOTICE_SIGNATURE_SEPARATOR}${message}`;
  }
  return `j${JSON.stringify([turnId, kind, message, detail])}`;
}

const NOTICE_SIGNATURE_SEPARATOR = "\u0001";

/**
 * Where a turn-details contribution lands: the row already holding this turn
 * id, else the current window's row when the two cannot disagree (either side
 * has no turn id yet, or both name the same turn). Without a carried context,
 * the same answer comes from a reverse scan of the window.
 */
function findTurnDetailsRowIndex(
  rows: readonly ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext | undefined,
  turnId: string | null,
): number | null {
  const joinsWindowRow = (index: number | null | undefined): index is number => {
    if (index == null) return false;
    const event = rows[index]?.event;
    return event?.type === "turn_details" && (!turnId || !event.turnId || event.turnId === turnId);
  };
  if (context) {
    const byTurn = turnId ? context.turnDetailsRowIndexByTurn.get(turnId) : undefined;
    if (byTurn != null && rows[byTurn]?.event.type === "turn_details") return byTurn;
    return joinsWindowRow(context.turnDetailsWindowRowIndex) ? context.turnDetailsWindowRowIndex : null;
  }
  let windowRow: number | null = null;
  let inWindow = true;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const event = rows[index]!.event;
    if (event.type === "done" || classifyTurnFoldEvent(event) === "boundary") {
      if (!turnId) break;
      inWindow = false;
      continue;
    }
    if (event.type !== "turn_details") continue;
    if (turnId && event.turnId === turnId) return index;
    if (inWindow && windowRow === null && joinsWindowRow(index)) windowRow = index;
  }
  return windowRow;
}

/**
 * Merge one diagnostics snapshot or recovery receipt into its turn's single
 * `turn_details` row, creating the row (at this position) when the turn has
 * none. The row keeps its key and position on every update, so its measured
 * height and its place inside the turn fold's span survive.
 */
function upsertTurnDetailsRow(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  rowKey: string,
  context: CollapseTranscriptContext | undefined,
  turnId: string | null,
  apply: (details: TurnDetailsRenderEvent) => TurnDetailsRenderEvent,
): void {
  const index = findTurnDetailsRowIndex(rows, context, turnId);
  const existing = index != null ? rows[index] : undefined;
  if (index != null && existing?.event.type === "turn_details") {
    const next = apply(existing.event);
    rows[index] = {
      ...existing,
      timestamp: envelope.timestamp,
      event: turnId && !next.turnId ? { ...next, turnId } : next,
    };
    if (turnId) context?.turnDetailsRowIndexByTurn.set(turnId, index);
    return;
  }
  const rowIndex = rows.length;
  rows.push({
    key: turnId ? `turn-details:${turnId}` : `turn-details:${rowKey}`,
    timestamp: envelope.timestamp,
    event: apply({ type: "turn_details", ...(turnId ? { turnId } : {}), diagnostics: [], recovery: null }),
  });
  if (context) {
    if (turnId) context.turnDetailsRowIndexByTurn.set(turnId, rowIndex);
    context.turnDetailsWindowRowIndex = rowIndex;
  }
}

function todoSnapshotKey(turnId: string | null): string {
  return turnId ?? "__global__";
}

/**
 * Row position of the one `task_list` row. The carried index is the fast path;
 * the reverse scan keeps a context-free append (and the parity with a full
 * replay) correct.
 */
function findTaskListRowIndex(
  rows: readonly ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext | undefined,
): number | null {
  const stored = context?.taskListRowIndex;
  if (stored != null && rows[stored]?.event.type === "task_list") return stored;
  if (context?.rowIndexesComplete && stored == null) return null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]!.event.type === "task_list") return index;
  }
  return null;
}

/**
 * Apply a list event to the chat's one task list and move its row to the end
 * (where this event lands). The row keeps its key through every move, so its
 * open state and measured height follow it; the list anchor keeps a reader who
 * is scrolled up where they are when the row leaves the rows above them.
 */
function upsertTaskListRow(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  event: TaskListSourceEvent,
  context: CollapseTranscriptContext | undefined,
): void {
  const index = findTaskListRowIndex(rows, context);
  const existing = index != null ? rows[index] : undefined;
  const current = existing?.event.type === "task_list" ? existing.event.list : null;
  const next = reduceChatTaskList(current, event);
  if (next === current) return;
  if (index != null) {
    rows.splice(index, 1);
    if (context) repairIndexedTranscriptRowsAfterSplice(context, index);
  }
  if (!next) return;
  const turnId = event.turnId?.trim() || null;
  rows.push(stampSceneScopeKey({
    key: existing?.key ?? taskListRowKey(envelope.sessionId),
    timestamp: envelope.timestamp,
    event: { type: "task_list", list: next, ...(turnId ? { turnId } : {}) },
  }));
  if (context) context.taskListRowIndex = rows.length - 1;
}

/**
 * Codex writes a turn's opening message before the turn has an id, so that
 * bubble has no steer id. A Stop that ends the turn before Codex read the
 * message gives it back as unprocessed on the turn's own id (the host's
 * `restoreUnreadCodexOpeningPrompt`), and that event takes over the turn's
 * opening bubble: the newest message with no steer id since the last turn
 * ended, when it has the same words. Steers sent during the turn are skipped.
 */
function unreadOpeningMessageRowIndex(
  rows: ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "user_message" }>,
  steerId: string,
): number | undefined {
  if (event.deliveryState !== "unprocessed" || event.turnId?.trim() !== steerId) return undefined;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const candidate = rows[index]?.event;
    if (!candidate) continue;
    if (candidate.type === "done") return undefined;
    if (candidate.type !== "user_message" || candidate.steerId?.trim()) continue;
    return candidate.text.trim() === event.text.trim() ? index : undefined;
  }
  return undefined;
}

function mergePlanTranscriptEvent(previous: PlanTranscriptEvent, incoming: PlanTranscriptEvent): PlanTranscriptEvent {
  const hasIncomingSteps = incoming.steps.length > 0;
  const nextState = incoming.state ?? (hasIncomingSteps ? "updated" : previous.state);
  const preserveStreamingText = nextState === "delta" && !hasIncomingSteps && incoming.streamingText == null;
  return {
    ...previous,
    ...incoming,
    turnId: incoming.turnId ?? previous.turnId,
    itemId: incoming.itemId ?? previous.itemId,
    state: nextState,
    steps: hasIncomingSteps ? incoming.steps : previous.steps,
    explanation: incoming.explanation ?? previous.explanation,
    streamingText: preserveStreamingText ? previous.streamingText : incoming.streamingText,
  };
}

/** Replace a row in place, re-deriving its scene scope key. */
function replaceRowInPlace(
  rows: ChatTranscriptRenderEnvelope[],
  index: number,
  next: ChatTranscriptRenderEnvelope,
): void {
  rows[index] = stampSceneScopeKey(next);
}

/**
 * Give a row its scene identity. Recomputed rather than carried, because it is
 * a pure function of the two fields already on the row and a rewritten row has
 * a new event.
 */
function stampSceneScopeKey<T extends ChatTranscriptRenderEnvelope>(row: T): T {
  // Read defensively: the row union is every render event, and only some of
  // them name a message at all. `sceneRowIdentity` falls back to the row key.
  const event = row.event as { messageId?: string | null; turnId?: string | null; itemId?: string | null };
  return { ...row, sceneScopeKey: sceneRowIdentity(event, row.key) };
}

const MARKDOWN_INLINE_CHARS = /[*_`[\]~#>+-]/;

/**
 * Strip inline Markdown for a collapsed one-line preview. A small scanner, not
 * a parser: it removes the punctuation a preview would otherwise show as
 * literal (`**bold**`, `_italic_`, `` `code` ``, `[label](url)`, `~~gone~~`)
 * plus line-leading headings, blockquotes, and list markers.
 *
 * Deliberately conservative so it does not corrupt text that only looks like
 * Markdown: emphasis markers are removed only in pairs, `_`/`*` only at word
 * boundaries, so `snake_case`, a shell glob, and a lone `*` survive.
 */
export function stripInlineMarkdown(value: string): string {
  if (!MARKDOWN_INLINE_CHARS.test(value) && !/^[ \t]{0,3}\d+[.)]\s/m.test(value)) return value;
  const withoutLinks = value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  const withoutCode = withoutLinks.replace(/`+([^`]+)`+/g, "$1");
  const withoutBold = withoutCode
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1");
  const withoutStrike = withoutBold.replace(/~~([^~]+)~~/g, "$1");
  const withoutEmphasis = withoutStrike
    .replace(/(^|[^\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?=[^\w*]|$)/g, "$1$2")
    .replace(/(^|[^\w_])_([^_\s](?:[^_\n]*[^_\s])?)_(?=[^\w_]|$)/g, "$1$2");
  return withoutEmphasis
    .split("\n")
    .map((line) => line
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+)/, "")
      .replace(/^\s{0,3}(?:[-+*]|\d+[.)])\s+/, ""))
    .join("\n");
}

/** Whitespace-collapse without touching Markdown, for internal comparisons. */
function normalizeInlineText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * How much of a long text a summary reads first. A summary keeps only its
 * first `maxChars` characters, so a prefix that already strips to more than
 * that gives the same summary; a prefix that strips to less (a long run of
 * Markdown syntax or blank lines) falls back to the whole text. A streaming
 * reply is summarized on every update, and summarizing all of it grew with
 * the reply (a 50 KB reply: about 25 ms of its stream).
 */
const SUMMARY_SOURCE_CHARS = 4_096;

export function summarizeInlineText(value: string, maxChars = 120): string {
  let text = value.length > SUMMARY_SOURCE_CHARS
    ? normalizeInlineText(stripInlineMarkdown(value.slice(0, SUMMARY_SOURCE_CHARS)))
    : null;
  if (text === null || text.length <= maxChars) text = normalizeInlineText(stripInlineMarkdown(value));
  if (!text.length) return "";
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

/**
 * How many rows were appended after `anchorKey`. Fails quiet (0) when the anchor
 * is gone: the row set gets re-grouped, so a missing anchor is expected churn
 * rather than an error worth surfacing.
 */
export function countRowsAppendedSince(rowKeys: readonly string[], anchorKey: string | null): number {
  if (anchorKey === null) return 0;
  const anchorIndex = rowKeys.indexOf(anchorKey);
  if (anchorIndex < 0) return 0;
  return rowKeys.length - anchorIndex - 1;
}

/**
 * {@link countRowsAppendedSince} for a timeline with turn folds applied. The
 * anchor is placed on the LOGICAL (unfolded) row order, so a turn that folds
 * the anchor row away does not reset the count to 0; only rows the timeline
 * draws are counted, so rows hidden in a closed fold are never counted and the
 * fold row counts once, and only when its span starts after the anchor.
 *
 * `visibleKeys` are the drawn rows (folds applied), `logicalKeys` the unfolded
 * rows the folds were derived from; drawn rows other than fold rows are a
 * subsequence of `logicalKeys`. Walks back from the tail, so the cost is the
 * rows after the anchor plus one `indexOf`.
 */
export function countVisibleRowsAppendedSince({
  visibleKeys,
  logicalKeys,
  folds,
  anchorKey,
}: {
  visibleKeys: readonly string[];
  logicalKeys: readonly string[];
  folds: readonly Pick<TurnFold, "foldId" | "spanStartIndex">[];
  anchorKey: string | null;
}): number {
  if (anchorKey === null) return 0;
  if (!folds.length) return countRowsAppendedSince(visibleKeys, anchorKey);
  const spanStartByFoldId = new Map(folds.map((fold) => [fold.foldId, fold.spanStartIndex]));
  // A fold row sits just before its span's first row.
  const anchorFoldStart = spanStartByFoldId.get(anchorKey);
  const anchorLogicalIndex = logicalKeys.indexOf(anchorKey);
  const anchorPosition = anchorLogicalIndex >= 0
    ? anchorLogicalIndex
    : anchorFoldStart !== undefined ? anchorFoldStart - 0.5 : null;
  if (anchorPosition === null) return 0;
  let count = 0;
  let cursor = logicalKeys.length - 1;
  for (let index = visibleKeys.length - 1; index >= 0; index -= 1) {
    const key = visibleKeys[index]!;
    const foldStart = spanStartByFoldId.get(key);
    let position: number;
    if (foldStart !== undefined) {
      position = foldStart - 0.5;
    } else {
      while (cursor >= 0 && logicalKeys[cursor] !== key) cursor -= 1;
      if (cursor < 0) break;
      position = cursor;
    }
    if (position <= anchorPosition) break;
    count += 1;
  }
  return count;
}

function isLowValueHookNotice(event: Extract<AgentChatEvent, { type: "system_notice" }>): boolean {
  if (event.noticeKind !== "hook") return false;
  const message = event.message.trim();
  return /^hook:\s+.+\s+started$/i.test(message)
    || message.toLowerCase() === "trimmed large tool output before sending it back to claude.";
}

function summarizePreToolUseHookError(event: Extract<AgentChatEvent, { type: "system_notice" }>): string | null {
  if (event.noticeKind !== "hook") return null;
  const message = event.message.replace(/\s+/g, " ").trim();
  const match = message.match(/^hook:\s*(PreToolUse:[^\n]+?\s+error)$/i);
  return match?.[1]?.trim() ?? null;
}

const LOCALHOST_URL_PATTERN =
  /https?:\/\/(?<host>localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(?<port>\d{1,5}))?(?<suffix>[^\s<>"']*)?/giu;

function stripTrailingUrlPunctuation(value: string): string {
  let next = value;
  while (/[.,)\]}]$/u.test(next)) {
    next = next.slice(0, -1);
  }
  return next;
}

function normalizeLocalhostHref(url: string, host: string): string {
  if (host === "localhost") return url;
  return url.replace(`://${host}`, "://localhost");
}

export function extractLocalhostUrlsFromText(text: string): ChatLocalhostUrl[] {
  // Every match has a scheme. Tool output and args are scanned again on every
  // streamed event; most of it has no URL at all, and `includes` is far
  // cheaper than running the case-insensitive Unicode pattern over it.
  if (!text.includes("://")) return [];
  const urls: ChatLocalhostUrl[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(LOCALHOST_URL_PATTERN)) {
    const host = match.groups?.host;
    const portText = match.groups?.port;
    if (!host) continue;
    const port = portText ? Number.parseInt(portText, 10) : null;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65_535)) continue;

    const url = stripTrailingUrlPunctuation(match[0]);
    const href = normalizeLocalhostHref(url, host);
    if (seen.has(href)) continue;
    seen.add(href);
    urls.push({ url, href, host, port });
  }

  return urls;
}

const EMPTY_LOCALHOST_URLS: ChatLocalhostUrl[] = [];
const MAX_URL_SCAN_STRINGS = 80;

function collectUrlCandidateTextValues(
  value: unknown,
  depth: number,
  out: string[],
  state: { stringsSeen: number },
): void {
  if (depth > 5 || state.stringsSeen >= MAX_URL_SCAN_STRINGS || value == null) return;
  if (typeof value === "string") {
    if (value.trim().length > 0) {
      state.stringsSeen += 1;
      if (value.includes("://")) out.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (state.stringsSeen >= MAX_URL_SCAN_STRINGS) return;
      collectUrlCandidateTextValues(value[i], depth + 1, out, state);
    }
    return;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (state.stringsSeen >= MAX_URL_SCAN_STRINGS) return;
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        collectUrlCandidateTextValues(record[key], depth + 1, out, state);
      }
    }
  }
}

function appendLocalhostUrls(
  target: ChatLocalhostUrl[],
  seen: Set<string>,
  text: string | undefined,
): void {
  if (!text || !text.includes("://")) return;
  for (const url of extractLocalhostUrlsFromText(text)) {
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    target.push(url);
  }
}

export function deriveLocalhostUrlsForWorkLogEntry(entry: ChatWorkLogEntry): ChatLocalhostUrl[] {
  return deriveLocalhostUrls(entry, extractLocalhostUrlsFromText(entry.output ?? ""));
}

function deriveLocalhostUrls(entry: ChatWorkLogEntry, outputUrls: ReadonlyArray<ChatLocalhostUrl>): ChatLocalhostUrl[] {
  const hasCommandUrl = Boolean(entry.command && entry.command.includes("://"));
  const hasDetailUrl = Boolean(entry.detail && entry.detail.includes("://"));
  const hasLabelUrl = Boolean(entry.label && entry.label.includes("://"));
  const argsUrls = payloadLocalhostUrls(entry.args);
  const resultUrls = payloadLocalhostUrls(entry.result);
  if (
    outputUrls.length === 0
    && !hasCommandUrl
    && !hasDetailUrl
    && !hasLabelUrl
    && argsUrls.length === 0
    && resultUrls.length === 0
  ) {
    return EMPTY_LOCALHOST_URLS;
  }
  const urls: ChatLocalhostUrl[] = [];
  const seen = new Set<string>();
  if (hasCommandUrl) appendLocalhostUrls(urls, seen, entry.command);
  for (const url of outputUrls) {
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    urls.push(url);
  }
  if (hasDetailUrl) appendLocalhostUrls(urls, seen, entry.detail);
  if (hasLabelUrl) appendLocalhostUrls(urls, seen, entry.label);
  for (const url of argsUrls) appendLocalhostUrl(urls, seen, url);
  for (const url of resultUrls) appendLocalhostUrl(urls, seen, url);
  return urls.length > 0 ? urls : EMPTY_LOCALHOST_URLS;
}

/**
 * Tool args and results are event payloads, never edited after they arrive,
 * and an entry is re-derived on every event that merges into it (its call, each
 * output chunk, its result). Their URLs are read once per payload object.
 */
const localhostUrlsByPayload = new WeakMap<object, readonly ChatLocalhostUrl[]>();

function payloadLocalhostUrls(payload: unknown): readonly ChatLocalhostUrl[] {
  if (payload == null) return EMPTY_LOCALHOST_URLS;
  if (typeof payload !== "object") {
    return typeof payload === "string" && payload.includes("://")
      ? extractLocalhostUrlsFromText(payload)
      : EMPTY_LOCALHOST_URLS;
  }
  const cached = localhostUrlsByPayload.get(payload);
  if (cached) return cached;
  const candidates: string[] = [];
  collectUrlCandidateTextValues(payload, 0, candidates, { stringsSeen: 0 });
  if (candidates.length === 0) {
    localhostUrlsByPayload.set(payload, EMPTY_LOCALHOST_URLS);
    return EMPTY_LOCALHOST_URLS;
  }
  const urls: ChatLocalhostUrl[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < candidates.length; i += 1) {
    appendLocalhostUrls(urls, seen, candidates[i]);
  }
  const result = urls.length > 0 ? urls : EMPTY_LOCALHOST_URLS;
  localhostUrlsByPayload.set(payload, result);
  return result;
}

function appendLocalhostUrl(target: ChatLocalhostUrl[], seen: Set<string>, url: ChatLocalhostUrl): void {
  if (seen.has(url.href)) return;
  seen.add(url.href);
  target.push(url);
}

/**
 * The localhost URLs a row's output has printed so far, read one appended
 * chunk at a time. A URL never contains whitespace, `<`, `>` or a quote, so
 * the text up to the last of those can hold no URL that a later chunk
 * extends: its URLs are final (`urls`), and only the token after it (`tail`)
 * is read again with the next chunk. The URLs of the whole output, trimmed
 * or not, are `urls` plus the tail's; a dev server's "ready on
 * http://localhost:3000" stays on the row after its line scrolls out of the
 * kept output.
 */
type OutputUrlScan = { readonly urls: ReadonlyArray<ChatLocalhostUrl>; readonly tail: string };

const EMPTY_OUTPUT_URL_SCAN: OutputUrlScan = { urls: [], tail: "" };
/** A token longer than this with no break in it is not a URL anyone prints. */
const OUTPUT_URL_TAIL_MAX_CHARS = 8 * 1024;
const URL_BREAK_PATTERN = /[\s<>"']/u;

/** Per entry object; an entry is never edited in place (see `mergeWorkLogEntries`). */
const outputUrlScanByEntry = new WeakMap<ChatWorkLogEntry, OutputUrlScan>();

function scanAppendedOutputUrls(previous: OutputUrlScan, appended: string): OutputUrlScan {
  if (!appended.length) return previous;
  const text = `${previous.tail}${appended}`;
  let lastBreak = text.length - 1;
  while (lastBreak >= 0 && !URL_BREAK_PATTERN.test(text[lastBreak]!)) lastBreak -= 1;
  let tail = lastBreak >= 0 ? text.slice(lastBreak + 1) : text;
  if (tail.length > OUTPUT_URL_TAIL_MAX_CHARS) tail = tail.slice(-OUTPUT_URL_TAIL_MAX_CHARS);
  if (lastBreak < 0) return { urls: previous.urls, tail };
  const found = extractLocalhostUrlsFromText(text.slice(0, lastBreak + 1));
  if (!found.length) return { urls: previous.urls, tail };
  const seen = new Set(previous.urls.map((url) => url.href));
  const urls = previous.urls.slice();
  for (const url of found) {
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    urls.push(url);
  }
  return { urls, tail };
}

function outputUrlsOf(scan: OutputUrlScan): ReadonlyArray<ChatLocalhostUrl> {
  const pending = extractLocalhostUrlsFromText(scan.tail);
  if (!pending.length) return scan.urls;
  const seen = new Set(scan.urls.map((url) => url.href));
  return [...scan.urls, ...pending.filter((url) => !seen.has(url.href))];
}

function withLocalhostUrls(entry: ChatWorkLogEntry, outputScan?: OutputUrlScan): ChatWorkLogEntry {
  const scan = outputScan ?? scanAppendedOutputUrls(EMPTY_OUTPUT_URL_SCAN, entry.output ?? "");
  const localUrls = deriveLocalhostUrls(entry, outputUrlsOf(scan));
  let next: ChatWorkLogEntry;
  if (!("localUrls" in entry)) {
    // Every caller passes a fresh entry, so one without URLs is returned as is.
    next = localUrls.length > 0 ? { ...entry, localUrls } : entry;
  } else {
    const { localUrls: _previousLocalUrls, ...rest } = entry;
    next = localUrls.length > 0 ? { ...rest, localUrls } : rest;
  }
  if (scan !== EMPTY_OUTPUT_URL_SCAN) outputUrlScanByEntry.set(next, scan);
  return next;
}

/**
 * How much of a live command's output a row keeps. Output streams in as
 * deltas and each one makes a new row, so a row holding all of a dev server's
 * output re-read megabytes per chunk and grew without end. The row keeps the
 * newest part and counts what it dropped (`outputOmittedChars`). The stored
 * transcript keeps far less than this (16 KB once a command finishes), so a
 * reopened chat already showed only a tail.
 */
export const LIVE_WORK_LOG_OUTPUT_MAX_CHARS = 512 * 1024;
/** Trimmed in steps, so a row over the cap is not copied on every chunk. */
const LIVE_WORK_LOG_OUTPUT_TRIM_AT_CHARS = LIVE_WORK_LOG_OUTPUT_MAX_CHARS + LIVE_WORK_LOG_OUTPUT_MAX_CHARS / 4;

type MergedWorkLogOutput = { output: string; omitted: number; scan: OutputUrlScan };

/**
 * `mergeStreamingText` for a row's output, aware of the part a trim already
 * dropped: a provider that resends the whole output so far still reads as a
 * resend, not as new text to append. `mode` is the event's `outputMode`.
 */
function mergeWorkLogOutput(
  previous: ChatWorkLogEntry,
  incoming: string,
  mode?: ChatWorkLogEntry["outputMode"],
): MergedWorkLogOutput {
  const existing = previous.output ?? "";
  const omitted = previous.outputOmittedChars ?? 0;
  if (
    mode === "whole"
    || (mode === "tail" && !omitted && incoming.length >= existing.length && incoming.endsWith(existing))
  ) {
    // The whole output, or the end of it for a row that holds only its end.
    return mergeWorkLogOutput({ ...previous, output: "", outputOmittedChars: 0 }, incoming);
  }
  // A tail the row does not end with: the row already has more than it.
  if (mode === "tail") incoming = "";
  const previousScan = outputUrlScanByEntry.get(previous)
    ?? scanAppendedOutputUrls(EMPTY_OUTPUT_URL_SCAN, existing);
  let output: string;
  let outputOmitted = omitted;
  let appended: string;
  if (!existing.length && !omitted) {
    output = incoming;
    appended = incoming;
  } else if (!incoming.length) {
    output = existing;
    appended = "";
  } else if (incoming.length >= omitted + existing.length && incoming.startsWith(existing, omitted)) {
    output = incoming;
    outputOmitted = 0;
    appended = incoming.slice(omitted + existing.length);
  } else {
    output = `${existing}${incoming}`;
    appended = incoming;
  }
  if (output.length > LIVE_WORK_LOG_OUTPUT_TRIM_AT_CHARS) {
    let cut = output.length - LIVE_WORK_LOG_OUTPUT_MAX_CHARS;
    // Start the kept part on a line of its own when one starts close by.
    const lineStart = output.indexOf("\n", cut);
    if (lineStart >= 0 && lineStart - cut < 1024) cut = lineStart + 1;
    output = output.slice(cut);
    outputOmitted += cut;
  }
  return { output, omitted: outputOmitted, scan: scanAppendedOutputUrls(previousScan, appended) };
}

function mergeStreamingText(existing: string, incoming: string): string {
  if (!existing.length) return incoming;
  if (!incoming.length) return existing;
  if (incoming.startsWith(existing)) return incoming;
  return `${existing}${incoming}`;
}

export function eventHasPayload(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
  return false;
}

export function summarizeDiffStats(diff: string): { additions: number; deletions: number } {
  // Both wordings are matched on purpose. The notice is now user-facing (the
  // same compaction feeds phones, so it can no longer talk about "stored chat
  // history"), but transcripts already on disk carry the old text and must keep
  // being recognized as shortened rather than counted as real diff lines.
  // Anchored at the start: the compactor always emits this header as the first
  // line. An unanchored search matched a real diff whose own changed lines
  // quoted the notice — editing this file, for instance — and reported that
  // change as having no additions or deletions.
  const shortenedDiff = (diff.startsWith("[DAEX] Large file diff was shortened") || diff.startsWith("[ADE] Large file diff was shortened"))
    && (diff.includes("bytes were left out.") || diff.includes("bytes omitted from stored chat history."));
  if (shortenedDiff) {
    return { additions: 0, deletions: 0 };
  }

  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (!line.length) continue;
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("@@")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

export function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isGenericToolIdentifier(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  return !normalized.length || normalized === "other" || normalized === "tool";
}

function readToolTitle(value: unknown): string | null {
  const record = readRecord(value);
  if (!record) return null;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  return title.length ? title : null;
}

/**
 * The error sentence of a failed tool result, when it carries one. A failed
 * call's result is `{ error, errorType }` (or `{ error: { message } }`); the
 * sentence is what a reader needs, not its JSON wrapper.
 */
export function readToolFailureText(result: unknown): string | null {
  if (typeof result === "string") return result.trim() || null;
  const record = readRecord(result);
  const error = record?.error;
  if (typeof error === "string") return error.trim() || null;
  const nested = readRecord(error);
  return typeof nested?.message === "string" ? nested.message.trim() || null : null;
}

export function formatStructuredValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function readIdentityField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

/**
 * What names an event independently of where it sits in the loaded window.
 *
 * Precedence matches `sceneRowIdentity`: the provider's `messageId` (plus the
 * text `phase`, which splits a Codex commentary from its answer under one id),
 * then `turnId` + `logicalItemId`/`itemId`, then the event's own timestamp.
 * The event type is part of every base, so a tool call and its approval that
 * share an item id never compete for one key.
 */
function transcriptEventIdentityBase(envelope: AgentChatEventEnvelope): string {
  const event = envelope.event as {
    type: string;
    messageId?: unknown;
    phase?: unknown;
    turnId?: unknown;
    itemId?: unknown;
    logicalItemId?: unknown;
  };
  const messageId = readIdentityField(event.messageId);
  if (messageId) {
    const phase = event.type === "text" ? readIdentityField(event.phase) : null;
    return phase ? `${event.type}:m:${messageId}:${phase}` : `${event.type}:m:${messageId}`;
  }
  const turnId = readIdentityField(event.turnId);
  const itemId = readIdentityField(event.logicalItemId) ?? readIdentityField(event.itemId);
  if (turnId && itemId) return `${event.type}:i:${turnId}:${itemId}`;
  return `${event.type}@${envelope.timestamp}`;
}

/**
 * The row key for the row an event opens (if it opens one).
 *
 * Built from the event's own identity, never its index in the loaded list: a
 * prepended older page, a front trim of a background chat, a snapshot merge, or
 * a late mid-list insert must leave every other row's key alone, because the
 * virtualizer's measured heights, React's row identity, scroll memory, and the
 * turn fold all hang off it. `n` counts earlier events in the window with the
 * same base (`#n`, omitted for the first), which only moves when events with
 * that exact base are added before it — two same-type events in the same
 * millisecond split by a page boundary, not ordinary paging.
 *
 * Allocated once per event, eagerly, whether or not the event opens a row, so
 * `buildTranscriptEventRowKeys` can replay it without a collapse pass.
 */
function allocateTranscriptEventRowKey(
  envelope: AgentChatEventEnvelope,
  ordinals: RowKeyOrdinals,
): string {
  const identity = transcriptEventIdentityBase(envelope);
  const ordinal = ordinals.next(envelope.sessionId, identity);
  const base = `${envelope.sessionId}:${identity}`;
  return ordinal === 0 ? base : `${base}#${ordinal}`;
}

/** Every event's candidate row key, exactly as a collapse pass over `events` assigns them. */
export function buildTranscriptEventRowKeys(events: readonly AgentChatEventEnvelope[]): string[] {
  const ordinals = new RowKeyOrdinals();
  return events.map((envelope) => allocateTranscriptEventRowKey(envelope, ordinals));
}

function getTextIdentity(event: Extract<AgentChatEvent, { type: "text" }>): string | null {
  const messageId = event.messageId?.trim();
  return messageId?.length ? messageId : null;
}

function turnAndItemMatch(
  a: { turnId?: string; itemId?: string },
  b: { turnId?: string; itemId?: string },
): boolean {
  const aTurnId = a.turnId ?? null;
  const bTurnId = b.turnId ?? null;
  if (!aTurnId || !bTurnId || aTurnId !== bTurnId) return false;
  const aItemId = a.itemId ?? null;
  const bItemId = b.itemId ?? null;
  return !aItemId || !bItemId || aItemId === bItemId;
}

function shouldMergeTextRows(
  previous: Extract<AgentChatEvent, { type: "text" }>,
  next: Extract<AgentChatEvent, { type: "text" }>,
): boolean {
  // Codex labels narration (`commentary`) and the answer (`final_answer`), and
  // ADE reuses one messageId across consecutive assistant text until a tool
  // call flushes it — so the two can share an id. Keep them as separate rows
  // when both are labelled and the labels differ; the turn fold picks the
  // answer by that label. Unlabelled text (every other provider) is unchanged.
  if (previous.phase && next.phase && previous.phase !== next.phase) return false;
  const previousIdentity = getTextIdentity(previous);
  const nextIdentity = getTextIdentity(next);

  if (previousIdentity || nextIdentity) {
    if (previousIdentity && nextIdentity) {
      return previousIdentity === nextIdentity;
    }
    return turnAndItemMatch(previous, next);
  }

  if (turnAndItemMatch(previous, next)) return true;

  return !previous.turnId && !next.turnId && !previous.itemId && !next.itemId;
}

/** How far back a late fragment looks: the turn end's receipts, then the reply's own rows. */
const ENDED_TURN_RECEIPT_ROWS = 6;
const ENDED_TURN_REPLY_SCAN_ROWS = 40;

/**
 * The text row a fragment continues when it arrives after its own turn's
 * `done`: the same turn, the same message, with only that turn's receipts
 * (the `done`, an interrupt receipt, a notice) after it. -1 otherwise.
 */
function endedTurnTextRowIndex(
  rows: readonly ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "text" }>,
): number {
  const turnId = event.turnId;
  if (!turnId) return -1;
  let index = rows.length - 1;
  let doneIndex = -1;
  for (; index >= 0 && index >= rows.length - ENDED_TURN_RECEIPT_ROWS; index -= 1) {
    const candidate = rows[index]!.event;
    if (candidate.type === "done") {
      if (candidate.turnId === turnId) doneIndex = index;
      break;
    }
    if (candidate.type === "text" || candidate.type === "user_message") return -1;
    const candidateTurnId = (candidate as { turnId?: string }).turnId;
    if (candidateTurnId && candidateTurnId !== turnId) return -1;
  }
  if (doneIndex < 0) return -1;
  for (index = doneIndex - 1; index >= 0 && index >= doneIndex - ENDED_TURN_REPLY_SCAN_ROWS; index -= 1) {
    const candidate = rows[index]!.event;
    if (candidate.type === "user_message" || candidate.type === "done") return -1;
    if (candidate.type !== "text") continue;
    return candidate.turnId === turnId && shouldMergeTextRows(candidate, event) ? index : -1;
  }
  return -1;
}

/**
 * The text row a fragment continues across the non-text rows after it (a
 * tool row that opened mid-reply, a reasoning row): the nearest earlier text
 * row of the same turn, when it is the same message and it stopped inside an
 * open code span or fence, or a fragment continued it and no row was added
 * since. Splitting there leaves `` `0 `` in one bubble and `` 640` `` in the
 * next, and every code span after it inverted. A reply that ended cleanly
 * before the tool, or that goes on after a later tool row, starts a new row
 * after it. -1 otherwise.
 */
function unclosedCodeTextRowIndex(
  rows: readonly ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "text" }>,
  context: CollapseTranscriptContext | undefined,
): number {
  if (!getTextIdentity(event)) return -1;
  for (let index = rows.length - 1; index >= 0 && index >= rows.length - ENDED_TURN_REPLY_SCAN_ROWS; index -= 1) {
    const row = rows[index]!;
    const candidate = row.event;
    if (candidate.type === "user_message" || candidate.type === "done") return -1;
    if (candidate.type !== "text") continue;
    if ((candidate.turnId ?? null) !== (event.turnId ?? null) || !shouldMergeTextRows(candidate, event)) return -1;
    if (markdownEndsInsideCode(candidate.text)) return index;
    return context?.continuedTextRowWatermarks.get(row.key) === (rows.at(-1)?.key ?? "") ? index : -1;
  }
  return -1;
}

function buildCollapseKey(
  prefix: string,
  event: { turnId?: string; itemId?: string; logicalItemId?: string },
  suffix?: string,
): string {
  const parts = [prefix];
  if (event.turnId) parts.push(event.turnId);
  const stableItemId = event.logicalItemId ?? event.itemId;
  if (stableItemId) parts.push(stableItemId);
  if (suffix) parts.push(suffix);
  return parts.join("::");
}

function buildWorkLogEntryId(
  collapseKey: string | undefined,
  event: { itemId?: string; logicalItemId?: string },
): string {
  return collapseKey ?? event.logicalItemId ?? event.itemId ?? "work-log-entry";
}

function deriveTone(status: ChatWorkLogStatus, normalTone: ChatWorkLogEntryTone): ChatWorkLogEntryTone {
  return status === "failed" ? "error" : normalTone;
}

function toolResultWebResults(
  event: Extract<AgentChatEvent, { type: "tool_call" | "tool_result" }>,
): Pick<ChatWorkLogEntry, "results" | "resultsTotal"> {
  if (event.type !== "tool_result" || !event.sources?.length) return {};
  const web = event.sources.filter((source) => source.url);
  if (!web.length) return {};
  return {
    results: web.slice(0, 8).map((source) => ({
      url: source.url,
      ...(source.title ? { title: source.title } : {}),
      ...(source.snippet ? { snippet: source.snippet } : {}),
    })),
    resultsTotal: web.length,
  };
}

/**
 * The script a `Workflow` tool call carries, or null for any other call. The
 * tool name is Claude's; the args hold one `script` string whose `meta` block
 * names the run and its phases.
 */
function readWorkflowScriptCall(
  event: Extract<AgentChatEvent, { type: "tool_call" }>,
): Omit<WorkflowScriptRenderEvent, "type" | "itemId"> | null {
  if (event.tool !== "Workflow") return null;
  const args = readRecord(event.args);
  const script = typeof args?.script === "string" ? args.script : null;
  const plan = readWorkflowScriptPlan(script);
  if (!plan || !script) return null;
  return { name: plan.name, phases: plan.phases, lines: plan.lines, script };
}

function buildToolWorkLogEvent(
  event: Extract<AgentChatEvent, { type: "tool_call" | "tool_result" }>,
  timestamp: string,
): WorkLogRenderEvent {
  const status = event.type === "tool_call" ? "running" : (event.status ?? "completed");
  const titleFallback = readToolTitle(event.type === "tool_call" ? event.args : event.result);
  const resolvedToolName = isGenericToolIdentifier(event.tool) && titleFallback ? titleFallback : event.tool;
  const connectorLabel = event.mcp?.appContext?.appName ?? event.mcp?.pluginId ?? event.mcp?.server;
  const connectorAction = event.mcp?.appContext?.actionName ?? event.mcp?.tool;
  const collapseKey = buildCollapseKey("tool", event);
  return {
    type: "work_log_entry",
    collapseKey,
    entry: withLocalhostUrls({
      id: buildWorkLogEntryId(collapseKey, event),
      createdAt: timestamp,
      label: connectorLabel ?? resolvedToolName,
      tone: deriveTone(status, "tool"),
      status,
      entryKind: "tool",
      toolName: resolvedToolName,
      ...(event.mcp ? { mcp: event.mcp } : {}),
      ...(connectorAction
        ? { detail: connectorAction }
        : titleFallback && titleFallback !== resolvedToolName ? { detail: titleFallback } : {}),
      ...(event.type === "tool_call" ? { args: event.args } : {}),
      ...(event.type === "tool_result" ? { result: event.result } : {}),
      // Provider web tools (Cursor, OpenCode, Claude WebSearch, …) carry their
      // hits as `sources`; the row lists them like a native web search.
      ...toolResultWebResults(event),
      ...(event.itemId ? { itemId: event.itemId } : {}),
      ...(event.turnId ? { turnId: event.turnId } : {}),
      ...(event.parentItemId ? { parentItemId: event.parentItemId } : {}),
    }),
  };
}

function buildCommandWorkLogEvent(
  event: Extract<AgentChatEvent, { type: "command" }>,
  timestamp: string,
): WorkLogRenderEvent {
  // A provider may refine a partial command while keeping the same item id.
  // Use the command text only as a fallback when the event has no stable id.
  const hasStableItemId = Boolean(event.logicalItemId ?? event.itemId);
  const collapseKey = buildCollapseKey("command", event, hasStableItemId ? undefined : event.command);
  return {
    type: "work_log_entry",
    collapseKey,
    entry: withLocalhostUrls({
      id: buildWorkLogEntryId(collapseKey, event),
      createdAt: timestamp,
      label: event.source === "userShell" ? "User shell" : "Shell",
      command: event.command,
      output: event.output,
      ...(event.outputMode ? { outputMode: event.outputMode } : {}),
      cwd: event.cwd,
      tone: deriveTone(event.status, "info"),
      status: event.status,
      entryKind: "command",
      ...(event.itemId ? { itemId: event.itemId } : {}),
      ...(event.turnId ? { turnId: event.turnId } : {}),
    }),
  };
}

function buildFileWorkLogEvent(
  event: Extract<AgentChatEvent, { type: "file_change" }>,
  timestamp: string,
): WorkLogRenderEvent {
  const stats = summarizeDiffStats(event.diff);
  const collapseKey = buildCollapseKey("file", event);
  return {
    type: "work_log_entry",
    collapseKey,
    entry: {
      id: buildWorkLogEntryId(collapseKey, event),
      createdAt: timestamp,
      label: event.path,
      changedFiles: [{
        path: event.path,
        kind: event.kind,
        additions: stats.additions,
        deletions: stats.deletions,
        diff: event.diff,
      }],
      tone: deriveTone(event.status ?? "completed", "info"),
      status: event.status ?? "completed",
      entryKind: "file_change",
      ...(event.itemId ? { itemId: event.itemId } : {}),
      ...(event.turnId ? { turnId: event.turnId } : {}),
    },
  };
}

export type WebSearchResultDisplay = {
  /** Openable http(s) URL, or null when the result carries no usable link. */
  href: string | null;
  /** Title, falling back to the domain, then the raw URL. */
  title: string;
  /** Host (www-stripped) shown subtly next to the title when it differs from it. */
  domain: string | null;
};

/**
 * Normalize a structured web-search result into the fields the transcript rows
 * render: an openable href, a primary title (title → domain → url), and the
 * domain to show subtly beside the title. Pure so both renderers stay in step.
 */
export function deriveWebSearchResultDisplay(result: CodexWebSearchResult): WebSearchResultDisplay {
  const url = result.url?.trim() ?? "";
  let domain: string | null = null;
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        domain = parsed.hostname.replace(/^www\./i, "");
      }
    } catch {
      // Non-URL text falls through to the raw-string fallback below.
    }
  }
  const title = result.title?.trim() || domain || url || "Result";
  return {
    href: url.length ? url : null,
    title,
    domain: domain && domain !== title ? domain : null,
  };
}

function buildWebSearchWorkLogEvent(
  event: Extract<AgentChatEvent, { type: "web_search" }>,
  timestamp: string,
): WorkLogRenderEvent {
  const collapseKey = buildCollapseKey("web-search", event, event.query);
  return {
    type: "work_log_entry",
    collapseKey,
    entry: {
      id: buildWorkLogEntryId(collapseKey, event),
      createdAt: timestamp,
      label: "Web search",
      detail: event.action,
      query: event.query,
      action: event.action,
      ...(event.actions?.length ? { actions: event.actions } : {}),
      ...(event.results?.length ? { results: event.results } : {}),
      ...(typeof event.resultsTotal === "number" ? { resultsTotal: event.resultsTotal } : {}),
      tone: deriveTone(event.status, "info"),
      status: event.status,
      entryKind: "web_search",
      ...(event.itemId ? { itemId: event.itemId } : {}),
      ...(event.turnId ? { turnId: event.turnId } : {}),
    },
  };
}

function buildHookErrorWorkLogEvent(
  event: Extract<AgentChatEvent, { type: "system_notice" }>,
  timestamp: string,
  rowKey: string,
  summary: string,
): WorkLogRenderEvent {
  const detail = eventHasPayload(event.detail) ? formatStructuredValue(event.detail) : undefined;
  return {
    type: "work_log_entry",
    entry: withLocalhostUrls({
      id: ["hook-error", event.turnId ?? "no-turn", rowKey, summary].join("::"),
      createdAt: timestamp,
      label: "Hook",
      detail: summary,
      ...(detail ? { output: detail } : {}),
      tone: "error",
      status: "failed",
      entryKind: "hook",
      ...(event.turnId ? { turnId: event.turnId } : {}),
    }),
  };
}

/**
 * Position of each path in a changed-file list that {@link mergeFileChanges}
 * returned without a "(pending file)" row. A turn can touch thousands of files
 * under one work-log row, and every streamed change merges into that row: the
 * index lets a merge find a path without rebuilding the whole list's map. It
 * moves to the list a merge returns, so it only ever describes that list.
 */
const changedFileIndexByList = new WeakMap<ReadonlyArray<ChatWorkLogFileChange>, Map<string, number>>();

function mergeFileChange(existing: ChatWorkLogFileChange, change: ChatWorkLogFileChange): ChatWorkLogFileChange {
  const diff = mergeStreamingText(existing.diff, change.diff);
  const stats = summarizeDiffStats(diff);
  return {
    ...existing,
    ...change,
    additions: stats.additions,
    deletions: stats.deletions,
    diff,
  };
}

function mergeFileChanges(
  previous: ReadonlyArray<ChatWorkLogFileChange> | undefined,
  next: ReadonlyArray<ChatWorkLogFileChange> | undefined,
): ChatWorkLogFileChange[] {
  const indexed = previous ? changedFileIndexByList.get(previous) : undefined;
  if (previous) changedFileIndexByList.delete(previous);
  const incoming = next ?? [];
  // The common case: a list this function built, extended by changes for new
  // paths or by updates to known ones. Same result as the full pass below,
  // which handles everything else, including a "(pending file)" row that the
  // filter at its end may drop.
  if (indexed && !incoming.some((change) => change.path === "(pending file)")) {
    const fileChanges = previous!.slice();
    for (const change of incoming) {
      const at = indexed.get(change.path);
      if (at === undefined) {
        indexed.set(change.path, fileChanges.length);
        fileChanges.push(change);
      } else {
        fileChanges[at] = mergeFileChange(fileChanges[at]!, change);
      }
    }
    changedFileIndexByList.set(fileChanges, indexed);
    return fileChanges;
  }

  const merged = new Map<string, ChatWorkLogFileChange>();

  const ingest = (change: ChatWorkLogFileChange) => {
    const existing = merged.get(change.path);
    merged.set(change.path, existing ? mergeFileChange(existing, change) : change);
  };

  for (const change of previous ?? []) ingest(change);
  for (const change of incoming) ingest(change);

  const allFileChanges = [...merged.values()];
  const knownFiles = allFileChanges.filter((change) => change.path !== "(pending file)");
  const fileChanges = knownFiles.length > 0 ? knownFiles : allFileChanges;
  if (!fileChanges.some((change) => change.path === "(pending file)")) {
    changedFileIndexByList.set(fileChanges, new Map(fileChanges.map((change, index) => [change.path, index])));
  }
  return fileChanges;
}

function mergeWorkLogEntries(previous: ChatWorkLogEntry, next: ChatWorkLogEntry): ChatWorkLogEntry {
  const merged = typeof previous.output !== "string" && typeof next.output !== "string"
    ? undefined
    : mergeWorkLogOutput(previous, next.output ?? "", next.outputMode);
  const mergedOutput = merged?.output;

  const changedFiles = mergeFileChanges(previous.changedFiles, next.changedFiles);
  const detail = next.detail ?? previous.detail;
  const command = next.command ?? previous.command;
  const result = eventHasPayload(next.result) ? next.result : previous.result;
  const toolName = isGenericToolIdentifier(next.toolName) && !isGenericToolIdentifier(previous.toolName)
    ? previous.toolName
    : (next.toolName ?? previous.toolName);
  const label = isGenericToolIdentifier(next.label) && !isGenericToolIdentifier(previous.label)
    ? previous.label
    : (next.label || previous.label);

  const { outputOmittedChars: _previousOmitted, outputMode: _previousMode, ...previousRest } = previous;
  const { outputMode: _outputMode, ...nextRest } = next;
  return withLocalhostUrls({
    ...previousRest,
    ...nextRest,
    createdAt: previous.createdAt,
    label,
    tone: next.status === "failed" ? "error" : next.tone ?? previous.tone,
    ...(toolName ? { toolName } : {}),
    ...(detail ? { detail } : {}),
    ...(command ? { command } : {}),
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    ...(mergedOutput ? { output: mergedOutput } : {}),
    ...(merged?.omitted ? { outputOmittedChars: merged.omitted } : {}),
    ...(result !== undefined ? { result } : {}),
  }, merged?.scan);
}

function findMatchingWorkLogEntryIndex(
  rows: ChatTranscriptRenderEnvelope[],
  collapseKey: string | undefined,
  context: CollapseTranscriptContext | undefined,
): number {
  if (!collapseKey) return -1;
  const stored = context?.workLogRowIndexByCollapseKey.get(collapseKey);
  if (stored != null) {
    const candidate = rows[stored];
    if (candidate?.event.type === "work_log_entry" && candidate.event.collapseKey === collapseKey) return stored;
  } else if (context?.rowIndexesComplete) {
    return -1;
  }
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const candidate = rows[index];
    if (!candidate || candidate.event.type !== "work_log_entry") continue;
    if (candidate.event.collapseKey === collapseKey) return index;
  }
  return -1;
}

function appendWorkLogRow(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  rowKey: string,
  nextEvent: WorkLogRenderEvent,
  context: CollapseTranscriptContext | undefined,
): void {
  const matchIndex = findMatchingWorkLogEntryIndex(rows, nextEvent.collapseKey, context);
  if (matchIndex >= 0) {
    const existing = rows[matchIndex];
    if (existing?.event.type === "work_log_entry") {
      if (nextEvent.collapseKey) context?.workLogRowIndexByCollapseKey.set(nextEvent.collapseKey, matchIndex);
      rows[matchIndex] = {
        ...existing,
        timestamp: envelope.timestamp,
        event: {
          ...existing.event,
          entry: mergeWorkLogEntries(existing.event.entry, nextEvent.entry),
        },
      };
      return;
    }
  }

  if (nextEvent.collapseKey) context?.workLogRowIndexByCollapseKey.set(nextEvent.collapseKey, rows.length);
  rows.push({
    key: rowKey,
    timestamp: envelope.timestamp,
    event: nextEvent,
  });
}

/** How far back an image view looks for the action that wrote its file. */
const IMAGE_VIEW_WRITER_SCAN_LIMIT = 400;

function sameImageView(left: CodexImageViewRenderEvent, right: CodexImageViewRenderEvent): boolean {
  return left.itemId === right.itemId && (left.turnId ?? null) === (right.turnId ?? null);
}

function mergeImageView(previous: CodexImageViewRenderEvent, next: CodexImageViewRenderEvent): CodexImageViewRenderEvent {
  return {
    ...previous,
    ...next,
    path: next.path ?? previous.path,
    url: next.url ?? previous.url,
    title: next.title ?? previous.title,
  };
}

/**
 * An image the agent opened that a computer-use action of the same turn wrote
 * (the screenshot it took, the picture its observation saved) joins that
 * action's line instead of drawing a row of its own: one line says the agent
 * took the screenshot and looked at it, and the picture opens under it. A later
 * update of the same view (Codex sends `running`, then `completed`) lands on
 * the same line. Returns false when the view stays a row of its own: no action
 * of this turn printed its path, or it already has a row.
 */
function foldImageViewIntoAction(rows: ChatTranscriptRenderEnvelope[], event: CodexImageViewRenderEvent): boolean {
  const turnId = event.turnId ?? null;
  const path = imageViewLocalPath(event);
  let writerIndex = -1;
  const stop = Math.max(0, rows.length - IMAGE_VIEW_WRITER_SCAN_LIMIT);
  for (let index = rows.length - 1; index >= stop; index -= 1) {
    const row = rows[index]!;
    const candidate = row.event;
    if (candidate.type === "user_message") break;
    if (candidate.type === "codex_image_view") {
      if (sameImageView(candidate, event) || row.imageViewSiblings?.some((sibling) => sameImageView(sibling, event))) return false;
      continue;
    }
    if (candidate.type !== "work_log_entry") continue;
    const { entry } = candidate;
    if (turnId && entry.turnId && entry.turnId !== turnId) break;
    const held = entry.imageViews?.findIndex((view) => sameImageView(view, event)) ?? -1;
    if (held >= 0) {
      const imageViews = [...entry.imageViews!];
      imageViews[held] = mergeImageView(imageViews[held]!, event);
      rows[index] = { ...row, event: { ...candidate, entry: { ...entry, imageViews } } };
      return true;
    }
    if (writerIndex < 0 && path && computerUseEntryWroteImage(entry, path)) writerIndex = index;
  }
  if (writerIndex < 0) return false;
  const writer = rows[writerIndex]!;
  const writerEvent = writer.event as WorkLogRenderEvent;
  rows[writerIndex] = {
    ...writer,
    event: { ...writerEvent, entry: { ...writerEvent.entry, imageViews: [...(writerEvent.entry.imageViews ?? []), event] } },
  };
  return true;
}

// ── Subagent lifecycle rows ────────────────────────────────────────────────
// A real subagent renders as exactly ONE row: a spawn anchor (mutated in place
// as progress arrives) that the terminal event converts IN PLACE into the
// result card, keeping its position and key. Only a result whose spawn is not
// in the window appends a card where it arrives. Background shell commands
// render NO cards — only a single compact job line. Keys are identity-derived
// and stable so the virtualizer's measuredHeights survive mutation and rebind
// (load-bearing for sticky-bottom).

function subagentText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function meaningfulProgressSummary(summary: string | null): string | null {
  return summary && !SUBAGENT_PLACEHOLDER_SUMMARY.test(summary) ? summary : null;
}

/**
 * Key of the card a subagent lifecycle event lands on, or null for any other
 * event (or an agent with no card, e.g. a background shell). A progress tick or
 * a result updates a card that sits earlier in the rows, so the last row is not
 * the event's row; event anchors use this to land on the card. The card's
 * `agentKey` is the first id the agent was seen under, so both ids are tried.
 */
export function subagentCardKeyForLifecycleEvent(
  rows: readonly ChatTranscriptRenderEnvelope[],
  event: AgentChatEvent,
): string | null {
  if (event.type !== "subagent_started" && event.type !== "subagent_progress" && event.type !== "subagent_result") {
    return null;
  }
  const ids = new Set([subagentText(event.agentId), subagentText(event.taskId)].filter(Boolean));
  if (!ids.size) return null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.event.type !== "subagent_spawn_anchor" && row.event.type !== "subagent_result_card") continue;
    if (ids.has(row.event.agentKey)) return row.key;
  }
  return null;
}

function backgroundChipKey(agentKey: string): string {
  return `background-chip:${agentKey}`;
}

/** Position of the agent's card row, verified by its key; repairs a stale index. */
function resolveSubagentCardRowIndex(
  rows: ChatTranscriptRenderEnvelope[],
  state: SubagentAnchorState,
): number | null {
  const expectedKey = state.cardKey;
  if (!expectedKey) return null;
  const storedIndex = state.rowIndex;
  if (storedIndex != null && rows[storedIndex]?.key === expectedKey) return storedIndex;

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.key !== expectedKey) continue;
    state.rowIndex = index;
    return index;
  }

  state.rowIndex = null;
  return null;
}

function repairSubagentRowPositionsAfterSplice(
  context: CollapseTranscriptContext,
  removedIndex: number,
): void {
  for (const state of new Set(context.subagentAnchors.values())) {
    const storedIndex = state.rowIndex;
    if (storedIndex === removedIndex) state.rowIndex = null;
    else if (storedIndex != null && storedIndex > removedIndex) state.rowIndex = storedIndex - 1;
  }
}

function repairIndexedTranscriptRowsAfterSplice(
  context: CollapseTranscriptContext,
  removedIndex: number,
): void {
  repairSubagentRowPositionsAfterSplice(context, removedIndex);
  const windowDetailsIndex = context.turnDetailsWindowRowIndex;
  if (windowDetailsIndex === removedIndex) context.turnDetailsWindowRowIndex = null;
  else if (windowDetailsIndex != null && windowDetailsIndex > removedIndex) {
    context.turnDetailsWindowRowIndex = windowDetailsIndex - 1;
  }
  const taskListIndex = context.taskListRowIndex;
  if (taskListIndex === removedIndex) context.taskListRowIndex = null;
  else if (taskListIndex != null && taskListIndex > removedIndex) context.taskListRowIndex = taskListIndex - 1;
  for (const rowIndexes of [
    context.userMessageRowIndexBySteer,
    context.turnDetailsRowIndexByTurn,
    context.stalledRowIndexByTurn,
    context.adeCardRowIndexById,
    context.backgroundJobRowIndexByKey,
    context.workLogRowIndexByCollapseKey,
  ]) {
    for (const [key, storedIndex] of rowIndexes) {
      if (storedIndex === removedIndex) rowIndexes.delete(key);
      else if (storedIndex > removedIndex) rowIndexes.set(key, storedIndex - 1);
    }
  }
}

/**
 * Row position of an existing `ade_card`. The carried context is the fast path;
 * the reverse scan is the correctness path — it is what keeps the full-recompute
 * and incremental collapses byte-identical (the parity test) even when a caller
 * appends without a context, and it guarantees a `cardId` can never mint two
 * rows sharing one React key. Both agree because only one row ever holds a key.
 */
function resolveKeyedRowIndex(
  rows: ChatTranscriptRenderEnvelope[],
  rowIndexes: Map<string, number> | undefined,
  lookupKey: string,
  expectedKey: string,
  rowIndexesComplete = false,
): number | null {
  const stored = rowIndexes?.get(lookupKey);
  if (stored != null && rows[stored]?.key === expectedKey) return stored;
  // No entry in a complete index: the row was never added. A subagent's every
  // progress tick asks for a background-job line it never had.
  if (stored == null && rowIndexes && rowIndexesComplete) return null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.key === expectedKey) return index;
  }
  return null;
}

function resolveAdeCardRowIndex(
  rows: ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext | undefined,
  cardId: string,
  expectedKey: string,
): number | null {
  return resolveKeyedRowIndex(rows, context?.adeCardRowIndexById, cardId, expectedKey, context?.rowIndexesComplete);
}

type AdeCardEvent = Extract<AgentChatEvent, { type: "ade_card" }>;

/**
 * Merge a repeat `ade_card` emit into the row that is already in the transcript.
 *
 * A re-emit is a PATCH, not a replacement — but the emitters do not honour that
 * on their own: `buildPrCiCard` always writes `rows` and `progress`, so a poll
 * that came back from a rate-limited GitHub used to overwrite a good card with
 * `rows: []` and an all-zero progress bar. A card that has already shown real
 * detail therefore keeps it whenever the incoming payload has none, and is
 * flagged `stale` so the surface can say "this is the last thing we knew"
 * rather than silently showing old numbers as current.
 *
 * The flag clears itself the moment a healthy detail refresh lands, including
 * a successful refresh whose rows and totals are genuinely empty.
 */
function mergeAdeCardEvent(
  existing: AdeCardEvent,
  incoming: AdeCardEvent,
  cardId: string,
): AdeCardEvent {
  const merged: AdeCardEvent = { ...existing, ...incoming, cardId };

  const incomingRows = incoming.rows ?? [];
  const incomingMetrics = incoming.metrics ?? [];
  const incomingProgressTotal = adeCardProgressTotal(incoming.progress);
  const existingHadDetail = (existing.rows?.length ?? 0) > 0
    || (existing.metrics?.length ?? 0) > 0
    || adeCardProgressTotal(existing.progress) > 0;
  const incomingIsDetailRefresh = incoming.rows !== undefined
    || incoming.metrics !== undefined
    || incoming.progress !== undefined;

  if (existingHadDetail && incoming.degradedReason) {
    if (!incomingRows.length && existing.rows?.length) merged.rows = existing.rows;
    if (!incomingMetrics.length && existing.metrics?.length) merged.metrics = existing.metrics;
    if (incomingProgressTotal === 0 && existing.progress) merged.progress = existing.progress;
    if (existing.rowsTruncated != null && incoming.rowsTruncated == null) {
      merged.rowsTruncated = existing.rowsTruncated;
    }
    merged.stale = true;
    return merged;
  }

  // Healthy emit: drop every degradation-only field the previous failed fetch
  // left behind. Full healthy card payloads omit the retry action and reason,
  // so the initial spread cannot distinguish recovery from a partial patch.
  if (incomingIsDetailRefresh && !incoming.degradedReason) {
    merged.stale = incoming.stale ?? false;
    merged.degradedReason = incoming.degradedReason ?? undefined;
    merged.actions = incoming.actions ?? [];
  }
  return merged;
}

function removeCollapsedTranscriptRow(
  rows: ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext,
  index: number,
): void {
  rows.splice(index, 1);
  repairIndexedTranscriptRowsAfterSplice(context, index);
}

function durationMsBetween(startedAt: string | null, endedAt: string): number | null {
  if (!startedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function backgroundExitCode(event: NormalizedSubagentLifecycleEvent): number | null {
  const value = (event as { exitCode?: unknown }).exitCode;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Human label for a background job's one-liner. `backgroundCommandLabel` strips
 * the shell noise (`cd /repo && …`) down to the part worth reading; the raw
 * command and description are the fallbacks, in that order.
 */
function backgroundJobLabel(state: SubagentAnchorState): string {
  // Masked before the shell noise is stripped and the label is cut, so no secret is split.
  const command = state.command ? redactCommandLine(state.command) : state.command;
  const description = state.description ? redactCommandLine(state.description) : state.description;
  return backgroundCommandLabel(command ?? description ?? "")
    || command
    || description
    || "Background command";
}

/**
 * Row position of an existing background-job line, keyed by its own row key.
 */
function resolveBackgroundJobRowIndex(
  rows: ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext | undefined,
  expectedKey: string,
): number | null {
  return resolveKeyedRowIndex(
    rows,
    context?.backgroundJobRowIndexByKey,
    expectedKey,
    expectedKey,
    context?.rowIndexesComplete,
  );
}

/**
 * Drop a background-job line that a later event proved was never a background
 * job at all — see the real-subagent guard in the `background_task` handler.
 */
function removeBackgroundJobLine(
  rows: ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext,
  expectedKey: string,
): void {
  const rowIndex = resolveBackgroundJobRowIndex(rows, context, expectedKey);
  if (rowIndex == null) return;
  rows.splice(rowIndex, 1);
  repairIndexedTranscriptRowsAfterSplice(context, rowIndex);
}

/**
 * Push the job's one-liner, or mutate the existing one in place — a NEW object
 * under the SAME row key, matching how the spawn anchor updates. Keeping one
 * row for the job's whole life is what stops a busy turn from stacking a
 * running row and a finished row for every background command it starts, and is
 * what lets the live and legacy producers converge on one row.
 *
 * A terminal row is never reopened. Providers do emit a trailing progress tick
 * after a job has already settled, and rewriting the row back to `running`
 * would drop its exit code and duration and restart a ticker that then never
 * stops.
 */
function upsertBackgroundJobLine(
  rows: ChatTranscriptRenderEnvelope[],
  context: CollapseTranscriptContext | undefined,
  expectedKey: string,
  timestamp: string,
  event: BackgroundJobLineRenderEvent,
): void {
  const rowIndex = resolveBackgroundJobRowIndex(rows, context, expectedKey);
  if (rowIndex == null) {
    context?.backgroundJobRowIndexByKey.set(expectedKey, rows.length);
    rows.push({ key: expectedKey, timestamp, event });
    return;
  }
  const existing = rows[rowIndex]!.event;
  if (existing.type === "background_job_line" && existing.status !== "running") {
    if (event.status === "running") return;
  }
  context?.backgroundJobRowIndexByKey.set(expectedKey, rowIndex);
  replaceRowInPlace(rows, rowIndex, { key: expectedKey, timestamp, event });
}

/**
 * The job's start anchor: whatever the row already recorded, so a terminal
 * update computes its duration from the first sighting rather than from itself.
 */
function backgroundJobStartedAt(
  rows: ChatTranscriptRenderEnvelope[],
  rowIndex: number | null,
  fallback: string,
): string {
  if (rowIndex == null) return fallback;
  const existing = rows[rowIndex]?.event;
  if (existing?.type !== "background_job_line") return fallback;
  return existing.startedAt ?? fallback;
}

/**
 * Scheduled-work status → the job line's status. `paused` has no meaning for a
 * background shell (nothing pauses one) and is treated as still running rather
 * than inventing a terminal outcome the runtime never reported.
 */
function backgroundJobStatusFromScheduledWork(
  status: AgentChatScheduledWorkStatus,
): SubagentCardStatus {
  // Enumerated rather than defaulted: a terminal status added to
  // AgentChatScheduledWorkStatus later must fail the build here instead of
  // silently rendering as a job that never finishes.
  switch (status) {
    case "completed":
      return "completed";
    case "stopped":
    case "cancelled":
      return "stopped";
    case "failed":
    case "missed":
      return "failed";
    case "scheduled":
    case "paused":
    case "running":
    case "fired":
      return "running";
  }
}

// Best-effort parent label from the anchors map — the parent's card name
// (`deriveSubagentCardName`). Null when the parent isn't (yet) in the map.
function resolveParentLabel(
  state: SubagentAnchorState,
  anchors: Map<string, SubagentAnchorState>,
): string | null {
  if (!state.parentAgentId) return null;
  const parent = anchors.get(state.parentAgentId);
  if (!parent) return null;
  return deriveSubagentCardName({
    description: subagentTitleDescription(parent),
    label: parent.label,
    agentType: parent.agentType,
  });
}

/**
 * The description a card is titled from. The spawn's own description when the
 * window holds the `subagent_started`; otherwise (its start sits in an older,
 * unloaded page) a label or agent type names the agent better than a progress
 * description, which on Claude is an activity line. Only with neither does the
 * longest description stand in.
 */
function subagentTitleDescription(state: SubagentAnchorState): string | null {
  if (state.title) return state.title;
  if (state.label || state.agentType) return null;
  return state.description;
}

function spawnAnchorEvent(
  state: SubagentAnchorState,
  anchors?: Map<string, SubagentAnchorState>,
): SubagentSpawnAnchorRenderEvent {
  // agentKey mirrors the stable renderKeyBase so the jump affordances derive the
  // same row keys the collapse pass assigned (see subagentCardRowKeyCandidates).
  return {
    type: "subagent_spawn_anchor",
    agentKey: state.renderKeyBase,
    description: subagentTitleDescription(state) ?? "Subagent task",
    agentType: state.agentType,
    provider: state.provider,
    model: state.model,
    reasoningEffort: state.reasoningEffort,
    label: state.label,
    background: state.background,
    status: "running",
    statusLine: state.statusLine,
    lastToolName: state.lastToolName,
    toolCount: state.toolCount,
    startedAt: state.startedAt,
    endedAt: null,
    resultSummary: null,
    childSessionId: state.childSessionId,
    taskId: state.taskId,
    spawnKind: state.spawnKind,
    ...(state.readOnly ? { readOnly: true } : {}),
    ...(state.startNotLoaded ? { startNotLoaded: true } : {}),
    parentLabel: anchors ? resolveParentLabel(state, anchors) : null,
    workflowProgress: state.workflowProgress,
    workflowName: state.workflowName,
  };
}

// The single-line live status (statusLine) always prefers the last MEANINGFUL
// progress summary; "Task updated"/"Status: …" placeholders never displace a
// real one — falling back to lastToolName, then the description.
function computeStatusLine(state: SubagentAnchorState): string | null {
  return meaningfulProgressSummary(state.progressSummary)
    ?? state.lastToolName
    ?? state.description;
}

function enrichSubagentStateFromEvent(
  state: SubagentAnchorState,
  event: NormalizedSubagentLifecycleEvent,
): void {
  const record = event as NormalizedSubagentLifecycleEvent & {
    background?: unknown;
    description?: unknown;
    command?: unknown;
    spawnKind?: unknown;
    provider?: unknown;
  };
  state.description = longerSubagentText(state.description, subagentText(record.description));
  if (event.type === "subagent_started") state.title = nextSubagentTitle(state.title, subagentText(record.description));
  if (!state.label) state.label = subagentText(event.label);
  state.agentType = preferredSubagentAgentType(state.agentType, subagentText(event.agentType));
  state.provider = subagentText(record.provider) ?? state.provider;
  const model = subagentText((event as { model?: unknown }).model);
  if (model && model !== "inherit") state.model = model;
  state.reasoningEffort = subagentText((event as { reasoningEffort?: unknown }).reasoningEffort) ?? state.reasoningEffort;
  state.taskType = subagentText(event.taskType) ?? state.taskType;
  state.command = longerSubagentText(state.command, subagentText(record.command));
  if (record.background === true) state.background = true;
  // A spawned ADE chat carries a `chat:<id>` taskId; the child session id (for
  // navigation) is the agentId, equivalently taskId.slice("chat:".length).
  const taskId = subagentText(event.taskId);
  if (taskId && taskId.startsWith("chat:") && !state.childSessionId) {
    state.childSessionId = subagentText(event.agentId) ?? (taskId.slice("chat:".length) || null);
  }
  if (taskId && !taskId.startsWith("chat:") && !state.taskId) {
    state.taskId = taskId;
  }
  if (record.spawnKind === "subagent" || record.spawnKind === "peer") {
    state.spawnKind = record.spawnKind;
  }
  if (event.type === "subagent_started" && event.readOnly === true) state.readOnly = true;
  const parentAgentId = subagentText((event as { parentAgentId?: unknown }).parentAgentId);
  if (parentAgentId) state.parentAgentId = parentAgentId;
  const workflowName = subagentText((event as { workflowName?: unknown }).workflowName);
  if (workflowName) state.workflowName = workflowName;
  // The workflow snapshot rides the workflow task's own events, newest wins.
  const workflowProgress = (event as { workflowProgress?: unknown }).workflowProgress;
  if (isAgentChatWorkflowProgress(workflowProgress)) state.workflowProgress = workflowProgress;
}

/**
 * The card title comes from `subagent_started` only, never a progress frame:
 * Claude's progress `description` is the current activity ("Running …",
 * "Reading <path>"), which the longest-description rule used to promote to the
 * title. A repeated start (a late enriched snapshot) replaces the title only
 * when it names the same task more fully ("Find" -> "Find update modal
 * component") or the current title is a placeholder ("Background work"); a
 * re-emitted start that carries an activity line is ignored.
 */
function nextSubagentTitle(current: string | null, incoming: string | null): string | null {
  if (!incoming) return current;
  if (!current || isGenericSubagentName(current)) return incoming;
  return incoming.length > current.length && incoming.startsWith(current) ? incoming : current;
}

function classificationInput(state: SubagentAnchorState) {
  return {
    taskType: state.taskType,
    agentType: state.agentType,
    command: state.command,
    description: state.description,
  };
}

/**
 * Handle one of the three subagent lifecycle events. Returns true if the event
 * was consumed (caller should stop). Mutates rows and context in place.
 *
 * INVARIANT: splices go through `repairIndexedTranscriptRowsAfterSplice`.
 * The stale background-job-line drop is the only splice here: an agent's card
 * is pushed once at the tail and every later event (progress, the result, a
 * richer re-emitted result) replaces it by its stored index, after verifying
 * the stable key and repairing a stale position.
 */
function handleSubagentLifecycleEvent(
  rows: ChatTranscriptRenderEnvelope[],
  event: NormalizedSubagentLifecycleEvent,
  timestamp: string,
  context: CollapseTranscriptContext,
): boolean {
  const anchors = context.subagentAnchors;
  const agentKey = subagentAgentKey(event);
  if (!agentKey) return true;

  const taskId = subagentText(event.taskId);
  const agentId = subagentText(event.agentId);
  const bareChatKey = agentKey.startsWith("chat:") ? agentKey.slice("chat:".length) : null;

  // Rebind: an anchor created under a taskId, then a later event carries agentId
  // for the same task. Move the map key but KEEP the original renderKey + rows.
  // `chat:<id>` and the bare agent id are the same spawned chat: the underscore
  // event keys on the chat id, the dot twin keys on the agent id.
  let state = anchors.get(agentKey)
    ?? (taskId ? anchors.get(taskId) : undefined)
    ?? (agentId ? anchors.get(agentId) : undefined)
    ?? (bareChatKey ? anchors.get(bareChatKey) : undefined)
    ?? anchors.get(`chat:${agentKey}`);
  if (state && state.agentKey !== agentKey) {
    anchors.set(agentKey, state);
    state.agentKey = agentKey;
  }
  // Keep every identity alias pointing at the same state so a later twin
  // (taskId-only, agentId-only, or the other chat:/bare spelling) still resolves.
  if (state && taskId) anchors.set(taskId, state);
  if (state && agentId) anchors.set(agentId, state);
  if (state && bareChatKey) anchors.set(bareChatKey, state);

  if (!state) {
    state = {
      agentKey,
      renderKeyBase: agentKey,
      rowIndex: null,
      cardKey: null,
      backgroundLineOpened: false,
      description: null,
      title: null,
      label: null,
      agentType: null,
      provider: null,
      model: null,
      reasoningEffort: null,
      taskType: null,
      command: null,
      background: false,
      startedAt: timestamp,
      endedAt: null,
      progressSummary: null,
      statusLine: null,
      lastToolName: null,
      toolCount: null,
      status: "running",
      resultSummary: null,
      error: null,
      childSessionId: null,
      taskId: taskId && !taskId.startsWith("chat:") ? taskId : null,
      spawnKind: null,
      readOnly: false,
      startNotLoaded: event.type !== "subagent_started" || event.resumed === true,
      totalTokens: null,
      toolUseCount: null,
      worktreeBranch: null,
      worktreePath: null,
      parentAgentId: null,
      workflowProgress: null,
      workflowName: null,
    };
    anchors.set(agentKey, state);
    if (taskId) anchors.set(taskId, state);
    if (agentId) anchors.set(agentId, state);
    if (bareChatKey) anchors.set(bareChatKey, state);
  }

  enrichSubagentStateFromEvent(state, event);
  const backgroundShell = state.backgroundLineOpened
    || isBackgroundShellCommand(classificationInput(state));

  // The counterpart to the real-subagent guard in the `background_task` handler:
  // scheduled-work and lifecycle ordering is unspecified, so the job line may
  // already exist by the time this task proves itself a real subagent. Drop it
  // before any card lands, or the agent renders as a job line AND a card pair.
  //
  // Hoisted above the event-type split deliberately: a truncated or replayed
  // transcript can deliver `subagent_result` as a task's ONLY lifecycle event,
  // which never passes through the spawn branch.
  //
  // Note the two guards are counterparts, NOT complements: that one requires
  // `isRealSubagent`, this one only requires "not proven a background shell".
  // A task with neither `taskType` nor `agentType` satisfies neither, so it can
  // still have its line re-created by a later scheduled-work update. That gap is
  // unreachable today — the runtime emits no lifecycle events for background
  // tasks — so both sides are deliberately left as they are rather than flipped
  // blind to a predicate the tests do not pin.
  // A complete, empty index proves no job line exists, so there is nothing to
  // look up (four thousand subagent events in a long chat each built and
  // hashed three keys here for nothing).
  const mayHoldJobLine = !context.rowIndexesComplete || context.backgroundJobRowIndexByKey.size > 0;
  if (!backgroundShell && mayHoldJobLine) {
    for (const identity of [state.renderKeyBase, agentKey, taskId]) {
      if (identity) removeBackgroundJobLine(rows, context, backgroundChipKey(identity));
    }
  }

  if (event.type === "subagent_started" || event.type === "subagent_progress") {
    // Background shell → the single one-liner, never spawn/result cards. Pushed
    // on the first lifecycle event so the run is visible while it runs; the
    // terminal event below mutates this same row rather than adding another.
    // A progress tick that arrives AFTER the job settled is ignored rather than
    // reopening the finished row (`upsertBackgroundJobLine` enforces the same
    // rule for the live producer).
    if (backgroundShell) {
      if (state.endedAt == null) {
        state.backgroundLineOpened = true;
        upsertBackgroundJobLine(rows, context, backgroundChipKey(state.renderKeyBase), timestamp, {
          type: "background_job_line",
          agentKey: state.renderKeyBase,
          label: backgroundJobLabel(state),
          status: "running",
          startedAt: state.startedAt,
          taskId: state.taskId,
        });
      }
      return true;
    }
    if (event.type === "subagent_started" && event.resumed === true) {
      // A tracked CLI child can be resumed after its earlier result settled
      // the card. Reuse the same anchor and row key, but clear run-specific
      // state so the new invocation reads as running on every client.
      state.status = "running";
      state.startedAt = timestamp;
      state.endedAt = null;
      state.progressSummary = null;
      state.statusLine = null;
      state.lastToolName = null;
      state.toolCount = null;
      state.resultSummary = null;
      state.error = null;
      state.totalTokens = null;
      state.toolUseCount = null;
      state.worktreeBranch = null;
      state.worktreePath = null;
    }
    // A settled agent keeps its result card only. A late progress tick must not
    // turn the settled card back into a running one, nor mint a second card.
    if (state.status !== "running" || state.endedAt != null) {
      return true;
    }
    if (state.cardKey == null) {
      // First lifecycle → push the spawn anchor and record its index.
      state.status = "running";
      state.statusLine = computeStatusLine(state);
      const cardKey = subagentSpawnKey(state.renderKeyBase);
      state.cardKey = cardKey;
      state.rowIndex = rows.length;
      rows.push({
        key: cardKey,
        timestamp,
        event: spawnAnchorEvent(state, anchors),
      });
    }

    if (event.type === "subagent_progress") {
      state.progressSummary = preferSubagentSummary(state.progressSummary, event.summary);
      const lastToolName = subagentText(event.lastToolName);
      if (lastToolName) state.lastToolName = lastToolName;
      if (typeof event.usage?.toolUses === "number") state.toolCount = event.usage.toolUses;
      if (state.status === "running") state.status = "running";
    }
    state.statusLine = computeStatusLine(state);

    // Mutate the anchor row IN PLACE — a NEW object with the SAME key.
    const rowIndex = resolveSubagentCardRowIndex(rows, state);
    if (rowIndex != null) {
      replaceRowInPlace(rows, rowIndex, {
        key: state.cardKey!,
        timestamp,
        event: spawnAnchorEvent(state, anchors),
      });
    }
    return true;
  }

  // subagent_result
  const incomingSummary = preferSubagentSummary(event.summary, event.finalSummary);
  const terminalStatus = event.status;

  if (backgroundShell) {
    state.endedAt = timestamp;
    state.backgroundLineOpened = true;
    upsertBackgroundJobLine(rows, context, backgroundChipKey(state.renderKeyBase), timestamp, {
      type: "background_job_line",
      agentKey: state.renderKeyBase,
      label: backgroundJobLabel(state),
      status: terminalStatus,
      exitCode: backgroundExitCode(event),
      durationMs: durationMsBetween(state.startedAt, timestamp),
      startedAt: state.startedAt,
      taskId: state.taskId,
    });
    return true;
  }

  // A restart or takeover sweep ("system" / "foreign-brain") only ever closes
  // rows it believes are still open. When the agent already settled — its
  // completed, failed, or stopped card is in the stream — that stop is a stale
  // verdict: it must not turn a finished card into "stopped · the ADE brain
  // restarted", nor stretch the card's duration to the sweep's clock.
  const sweepStop = terminalStatus === "stopped"
    && event.type === "subagent_result"
    && (event.stopSource === "system" || event.stopSource === "foreign-brain");
  if (sweepStop && state.endedAt != null && state.status !== "running") return true;

  // Real subagent terminal: the agent's card settles in place.
  state.status = terminalStatus;
  if (event.type === "subagent_result") {
    if (typeof event.totalTokens === "number") state.totalTokens = event.totalTokens;
    if (typeof event.toolUseCount === "number") state.toolUseCount = event.toolUseCount;
    const wb = subagentText(event.worktreeBranch);
    if (wb) state.worktreeBranch = wb;
    const wp = subagentText(event.worktreePath);
    if (wp) state.worktreePath = wp;
  }
  state.endedAt = timestamp;
  // Read BEFORE the merge: once the stop summary lands, "had a report already"
  // and "only has the stop sentence" are indistinguishable.
  const resultLandedBeforeStop = !isSubagentPlaceholderSummary(state.resultSummary);
  state.resultSummary = preferSubagentSummary(state.resultSummary, incomingSummary);
  if (terminalStatus === "failed") {
    state.error = state.resultSummary ?? state.error;
  }

  const resultEvent: SubagentResultCardRenderEvent = {
    type: "subagent_result_card",
    agentKey: state.renderKeyBase,
    description: subagentTitleDescription(state),
    agentType: state.agentType,
    provider: state.provider,
    model: state.model,
    reasoningEffort: state.reasoningEffort,
    background: state.background,
    label: state.label,
    status: terminalStatus,
    summaryPreview: state.resultSummary,
    error: terminalStatus === "failed" ? state.error : null,
    startedAt: state.startedAt,
    endedAt: timestamp,
    durationMs: durationMsBetween(state.startedAt, timestamp),
    totalTokens: state.totalTokens,
    toolUseCount: state.toolUseCount,
    worktreeBranch: state.worktreeBranch,
    worktreePath: state.worktreePath,
    parentLabel: resolveParentLabel(state, anchors),
    stopSource: event.type === "subagent_result" && event.stopSource ? event.stopSource : "unknown",
    stopReason: event.type === "subagent_result" ? subagentText(event.stopReason) : null,
    // Never the description echoed back: the anchor seeds `statusLine` from the
    // task title, and "Explore auth flow · Explore auth flow" is not evidence.
    lastActivity: ((): string | null => {
      const activity = subagentText(state.statusLine) ?? subagentText(state.progressSummary);
      return activity && activity !== subagentText(state.description) ? activity : null;
    })(),
    resultLanded: resultLandedBeforeStop,
    childSessionId: state.childSessionId,
    spawnKind: state.spawnKind,
    ...(state.readOnly ? { readOnly: true } : {}),
    ...(state.startNotLoaded ? { startNotLoaded: true } : {}),
    taskId: state.taskId,
    workflowProgress: state.workflowProgress,
    workflowName: state.workflowName,
  };
  // Settle IN PLACE: the card row keeps its position and key, so a grid keeps
  // its cards in order and React
  // keeps the row mounted with its measured height. Late results — after the
  // parent's `done`, even during a later turn — land here the same way.
  const rowIndex = resolveSubagentCardRowIndex(rows, state);
  if (rowIndex != null) {
    replaceRowInPlace(rows, rowIndex, { key: state.cardKey!, timestamp, event: resultEvent });
    return true;
  }
  // No card in the window: the spawn sits in an unloaded older page (or the
  // result is the agent's only lifecycle event). Append the card where the
  // result arrives.
  const cardKey = subagentResultKey(state.renderKeyBase);
  state.cardKey = cardKey;
  state.rowIndex = rows.length;
  rows.push({ key: cardKey, timestamp, event: resultEvent });
  return true;
}

/**
 * The CTO's reaction lands on its message's row (`metadata.ctoReaction`); a
 * newer reaction on the same message replaces it. A reaction whose message is
 * not loaded draws nothing. The scan runs back from the newest row, where its
 * target almost always is; a long turn's tool rows may sit in between.
 */
function attachUserMessageReaction(
  rows: ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "user_message_reaction" }>,
): void {
  // Like iOS: a reaction outside the fixed set draws nothing.
  if (!isCtoReactionEmoji(event.emoji)) return;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.event.type !== "user_message" || userMessageReactionKey(row.event) !== event.targetKey) continue;
    rows[index] = {
      ...row,
      event: { ...row.event, metadata: { ...(row.event.metadata ?? {}), ctoReaction: { emoji: event.emoji } } },
    };
    return;
  }
}

/**
 * The CTO's "Learned" row. An Undo re-sends the row with the same `learnId`;
 * the newest copy takes the first one's place, so the row keeps its spot
 * under the turn that learned it. A row with no change this build can read
 * draws nothing.
 */
function appendCtoLearnedRow(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  event: Extract<AgentChatEvent, { type: "cto_learned" }>,
  rowKey: string,
): void {
  const changes = Array.isArray(event.changes) ? event.changes.filter(isCtoLearnedChange) : [];
  if (!event.learnId || !changes.length) return;
  const next = { ...event, changes };
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.event.type !== "cto_learned" || row.event.learnId !== event.learnId) continue;
    rows[index] = { ...row, event: next };
    return;
  }
  rows.push({ key: rowKey, timestamp: envelope.timestamp, event: next });
}

/**
 * The person's reaction lands on the CTO message it names: whole-message
 * (`userReaction`) or a specific part (`partReactions`), newest winning and
 * `removed: true` clearing it. A merged text row keeps its first fragment's
 * ids, so its key is the one the person clicked.
 */
function attachAssistantMessageReaction(
  rows: ChatTranscriptRenderEnvelope[],
  event: Extract<AgentChatEvent, { type: "assistant_message_reaction" }>,
): void {
  const removed = event.removed === true || !event.emoji;
  const normalized = removed ? null : normalizeChatReactionEmoji(event.emoji);
  if (!removed && !normalized) return;
  const part = event.part ? normalizeChatReactionPart(event.part) : null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.event.type !== "text" || assistantMessageReactionKey(row.event) !== event.targetKey) continue;
    if (part) {
      const existing = row.event.partReactions ?? [];
      const filtered = existing.filter((entry) => entry.id !== part.id);
      const nextParts = removed || !normalized
        ? filtered
        : [...filtered, { id: part.id, quote: part.quote, emoji: normalized }];
      rows[index] = {
        ...row,
        event: {
          ...row.event,
          ...(nextParts.length > 0 ? { partReactions: nextParts } : { partReactions: undefined }),
        },
      };
      return;
    }
    rows[index] = {
      ...row,
      event: {
        ...row.event,
        userReaction: removed || !normalized ? undefined : normalized,
      },
    };
    return;
  }
}

export function appendCollapsedChatTranscriptEvent(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  rowKey: string,
  context?: CollapseTranscriptContext,
): void {
  const { event } = envelope;

  // `api_retry` is a live provider-health signal, not durable transcript
  // content. Its compact replacement is emitted on the activity stream.
  if (event.type === "api_retry") return;
  // A state patch, never a transcript row: the live intake applies it and
  // drops it, but one stored in the transcript (every ACP chat's
  // `acpConfigSnapshot`, since 2026-09) came back on history load and drew the
  // empty "event" divider.
  if (event.type === "session_meta_updated") return;
  // A restart resume's "Woke at" line: the restart notice already says the
  // agent continues.
  if (event.type === "scheduled_work_update" && isRestartResumeScheduleId(event.id)) return;
  // A permission DAEX answered itself in Full access (an ACP chat saved before
  // those stopped being written): a bare "Accepted" card per tool call, with
  // the tool's own row already beside it (ADE-303).
  if (event.type === "approval_request" && readRecord(event.detail)?.autoApproved === true) return;

  if (event.type === "user_message") {
    const steerId = event.steerId?.trim();
    const pendingResolution = steerId
      ? context?.unmatchedUserMessageResolutionsBySteer.get(steerId)
      : undefined;
    const existingIndex = steerId
      ? context?.userMessageRowIndexBySteer.get(steerId) ?? unreadOpeningMessageRowIndex(rows, event, steerId)
      : undefined;
    const existing = existingIndex != null ? rows[existingIndex] : null;
    // A message that waited in a queue and now reaches the agent: its bubble
    // belongs where the agent took it (the start of its own turn, or, for
    // Copilot's queue, the point its `user.message` arrived), not where it
    // was queued inside the turn that was running then. Codex stamps the
    // queued row with that running turn; DAEX's own queue stamps none. Leave
    // the old spot and append here with what the queued row carried.
    if (
      context
      && existingIndex != null
      && existing?.event.type === "user_message"
      && existing.event.deliveryState === "queued"
      && (
        event.deliveryState === "inline"
        // Its own turn: a new turn id, or none (Codex writes the message
        // before its turn has one). The open turn's id is a mid-turn command.
        || (event.deliveryState === "delivered" && (!event.turnId || event.turnId !== existing.event.turnId))
      )
    ) {
      const queuedEvent = existing.event;
      removeCollapsedTranscriptRow(rows, context, existingIndex);
      appendCollapsedChatTranscriptEvent(rows, {
        ...envelope,
        event: {
          ...queuedEvent,
          ...event,
          text: event.text || queuedEvent.text,
          displayText: event.displayText ?? queuedEvent.displayText,
          attachments: event.attachments ?? queuedEvent.attachments,
          contextAttachments: event.contextAttachments ?? queuedEvent.contextAttachments,
          metadata: event.metadata ?? queuedEvent.metadata,
        },
      }, rowKey, context);
      return;
    }
    if (existingIndex != null && existing?.event.type === "user_message") {
      rows[existingIndex] = {
        ...existing,
        event: {
          ...existing.event,
          ...event,
          text: event.text || existing.event.text,
          displayText: event.displayText ?? existing.event.displayText,
          attachments: event.attachments ?? existing.event.attachments,
          contextAttachments: event.contextAttachments ?? existing.event.contextAttachments,
          metadata: event.metadata || existing.event.metadata || pendingResolution
            ? {
                ...(existing.event.metadata ?? {}),
                ...(event.metadata ?? {}),
                ...(pendingResolution
                  ? {
                      unprocessedMessageResolution: {
                        action: pendingResolution.action,
                        state: pendingResolution.state,
                        resolvedAt: pendingResolution.resolvedAt,
                        ...(pendingResolution.replacementMessageId
                          ? { replacementMessageId: pendingResolution.replacementMessageId }
                          : {}),
                      },
                    }
                  : {}),
              }
            : existing.event.metadata,
          turnId: event.turnId ?? existing.event.turnId,
        },
      };
      if (steerId) context?.userMessageRowIndexBySteer.set(steerId, existingIndex);
      if (steerId && pendingResolution) {
        context?.unmatchedUserMessageResolutionsBySteer.delete(steerId);
      }
      return;
    }
    const wake = event.metadata?.scheduledWake;
    if (
      wake
      && typeof wake.scheduleId === "string"
      && !isRestartResumeScheduleId(wake.scheduleId)
      && (wake.kind === "wakeup" || wake.kind === "cron" || wake.kind === "loop")
      && typeof wake.firedAt === "string"
    ) {
      rows.push({
        key: `scheduled-wake:${wake.scheduleId}:${event.turnId ?? rowKey}`,
        timestamp: envelope.timestamp,
        event: {
          type: "scheduled_wake_divider",
          scheduleId: wake.scheduleId,
          kind: wake.kind,
          reason: typeof wake.reason === "string" && wake.reason.trim().length ? wake.reason.trim() : null,
          firedAt: wake.firedAt,
          late: wake.late === true,
          ...(event.turnId ? { turnId: event.turnId } : {}),
        },
      });
    }
    // A spawned `subagent` that finished delivers a message carrying a
    // `spawnCompletion` metadata payload — render a distinct completion header
    // whether it steered the active turn or woke an idle chat. Read the typed
    // slot; keep runtime guards since transcript payloads arrive off the wire.
    const completion = event.metadata?.spawnCompletion;
    if (completion) {
      const childSessionId = completion.childSessionId?.trim() ?? "";
      const spawnKind = completion.spawnKind === "subagent" || completion.spawnKind === "peer"
        ? completion.spawnKind
        : null;
      const status = completion.status === "completed" || completion.status === "failed" || completion.status === "stopped"
        ? completion.status
        : null;
      // Key per delivered completion, not per parent turn: several wakes from
      // one child can steer into the same parent turn, and a shared key makes
      // the virtualized list render ghost rows. The early return above covers a
      // re-delivered message on the same `steerId`. The `rows.some` scan covers
      // older transcripts that already hold the same child turn's report twice,
      // under different steerIds: the second would repeat this key.
      const deliveryId = completion.childTurnId?.trim() || steerId || event.turnId || rowKey;
      const key = `spawn-wake:${childSessionId}:${deliveryId}`;
      if (childSessionId && spawnKind && status && !rows.some((row) => row.key === key)) {
        rows.push({
          key,
          timestamp: envelope.timestamp,
          event: {
            type: "spawn_wake_divider",
            childSessionId,
            childTitle: completion.childTitle?.trim() || "spawned chat",
            spawnKind,
            status,
            summary: completion.summary?.trim() || null,
            ...(completion.childMachineName?.trim() ? { childMachineName: completion.childMachineName.trim() } : {}),
            ...(typeof event.metadata?.botReply?.botId === "string"
              ? { bot: { botId: event.metadata.botReply.botId, look: event.metadata.botReply.look ?? null } }
              : {}),
            ...(event.turnId ? { turnId: event.turnId } : {}),
          },
        });
      }
    }
  }

  if (event.type === "user_message_resolution") {
    const steerId = event.steerId.trim();
    const existingIndex = context?.userMessageRowIndexBySteer.get(steerId);
    const existing = existingIndex != null ? rows[existingIndex] : null;
    if (existingIndex != null && existing?.event.type === "user_message") {
      rows[existingIndex] = {
        ...existing,
        timestamp: envelope.timestamp,
        event: {
          ...existing.event,
          metadata: {
            ...(existing.event.metadata ?? {}),
            unprocessedMessageResolution: {
              action: event.action,
              state: event.state,
              resolvedAt: event.resolvedAt,
              ...(event.replacementMessageId ? { replacementMessageId: event.replacementMessageId } : {}),
            },
          },
        },
      };
    } else if (steerId) {
      context?.unmatchedUserMessageResolutionsBySteer.set(steerId, event);
    }
    return;
  }

  if (event.type === "user_message_reaction") {
    attachUserMessageReaction(rows, event);
    return;
  }

  if (event.type === "cto_learned") {
    appendCtoLearnedRow(rows, envelope, event, rowKey);
    return;
  }

  if (event.type === "assistant_message_reaction") {
    attachAssistantMessageReaction(rows, event);
    return;
  }

  if (event.type === "pending_input_resolved") {
    context?.resolvedInputItemIds.add(event.itemId);
    return;
  }

  if (event.type === "step_boundary" || event.type === "activity") {
    return;
  }

  // Provider token usage drives the end-of-turn footer; inline transcript rows
  // would be duplicate noise. Cursor's `tokens` event used to fall through to
  // the generic renderer and draw a bare horizontal divider labelled "event"
  // immediately above the footer that already contained the same numbers.
  if (
    event.type === "tokens"
    || event.type === "codex_token_usage"
    || event.type === "codex_moderation_metadata"
    // Data-only citations: Sources derives from them; they draw no row.
    || event.type === "sources"
  ) {
    return;
  }

  if (event.type === "turn_diagnostics") {
    upsertTurnDetailsRow(rows, envelope, rowKey, context, event.turnId?.trim() || null, (details) => {
      const source = event.turnId?.trim() || "__session_startup__";
      const diagnostics = details.diagnostics.some((entry) => entry.source === source)
        ? details.diagnostics.map((entry) => (entry.source === source ? { source, event } : entry))
        : [...details.diagnostics, { source, event }];
      return { ...details, diagnostics };
    });
    return;
  }

  if (event.type === "turn_recovery" || event.type === "codex_turn_recovery") {
    const turnKey = event.turnId.trim();
    if (event.state === "recovered" && context) {
      const stalledIndex = context.stalledRowIndexByTurn.get(turnKey);
      if (stalledIndex != null && rows[stalledIndex]?.event.type === "codex_turn_stalled") {
        removeCollapsedTranscriptRow(rows, context, stalledIndex);
      }
    }
    upsertTurnDetailsRow(rows, envelope, rowKey, context, turnKey || null, (details) => (
      // Provider-neutral receipts are canonical when a legacy alias arrives too.
      event.type === "codex_turn_recovery" && details.recovery?.type === "turn_recovery"
        ? details
        : { ...details, recovery: event }
    ));
    return;
  }

  if (event.type === "codex_turn_stalled") {
    const turnKey = event.turnId.trim();
    const detailsIndex = context?.turnDetailsRowIndexByTurn.get(turnKey);
    const detailsEvent = detailsIndex != null ? rows[detailsIndex]?.event : null;
    if (detailsEvent?.type === "turn_details" && detailsEvent.recovery?.state === "recovered") {
      return;
    }
    const existingIndex = context?.stalledRowIndexByTurn.get(turnKey);
    if (existingIndex != null && rows[existingIndex]?.event.type === "codex_turn_stalled") {
      rows[existingIndex] = {
        ...rows[existingIndex]!,
        timestamp: envelope.timestamp,
        event,
      };
      return;
    }
    const rowIndex = rows.length;
    rows.push({
      key: `codex-turn-stalled:${turnKey}`,
      timestamp: envelope.timestamp,
      event,
    });
    context?.stalledRowIndexByTurn.set(turnKey, rowIndex);
    return;
  }

  if (event.type === "turn_health") {
    const recoveryOptions = event.supportedActions.flatMap((action) => {
      switch (action) {
        case "wait":
          return ["wait" as const];
        case "nudge":
          return ["steer" as const];
        case "retry_same_runtime":
          return ["interrupt_retry_same_thread" as const];
        case "restart_resume":
          return ["restart_resume_thread" as const];
      }
    });
    const legacyStall: Extract<AgentChatEvent, { type: "codex_turn_stalled" }> = {
      type: "codex_turn_stalled",
      turnId: event.turnId,
      reason: event.reason === "runtime_state_unknown"
        ? "app_server_state_unknown"
        : event.reason,
      message: event.message,
      recoveryOptions,
      detectedAt: event.detectedAt,
      turnStartedAt: event.turnStartedAt,
      lastProgressAt: event.lastProgressAt,
      automaticRecoveryAttempted: event.automaticRecoveryAttempted,
      sourceSessionId: event.sourceSessionId,
      provider: event.provider,
    };
    appendCollapsedChatTranscriptEvent(
      rows,
      { ...envelope, event: legacyStall },
      rowKey,
      context,
    );
    return;
  }

  if (event.type === "status") {
    const normalizedMessage = normalizeInlineText(event.message ?? "").toLowerCase();
    const keepStatus =
      event.turnStatus === "failed"
      || event.turnStatus === "interrupted"
      || (normalizedMessage.length > 0
        && normalizedMessage !== event.turnStatus.toLowerCase()
        && normalizedMessage !== "started"
        && normalizedMessage !== "completed");
    if (!keepStatus) return;

    // Deduplicate consecutive identical status events (e.g. multiple "interrupted")
    const previous = rows[rows.length - 1];
    if (
      previous?.event.type === "status"
      && previous.event.turnStatus === event.turnStatus
      && (previous.event.turnId ?? null) === (event.turnId ?? null)
      && (previous.event.message ?? "") === (event.message ?? "")
    ) {
      return;
    }
  }

  if (event.type === "error" && event.turnId?.trim()) {
    const semanticKey = JSON.stringify([
      event.turnId.trim(),
      event.message.trim(),
      event.detail?.trim() ?? null,
      event.errorInfo ?? null,
    ]);
    if (context?.errorKeysByTurn.has(semanticKey)) return;
    context?.errorKeysByTurn.add(semanticKey);
  }

  // A goal that ended is said once, by its `goal_reached` / `goal_blocked`
  // notice; the goal event beside it only moves the goal's state.
  if (
    (event.type === "goal_updated" || event.type === "codex_goal_updated" || event.type === "claude_goal_cleared")
    && event.announced === true
  ) {
    return;
  }

  if (event.type === "system_notice") {
    // Automatic retries are live provider health, not conversation content.
    // Hide this legacy durable shape during replay so old transcripts upgrade
    // to the same calm presentation as new events.
    if (isLegacyProviderRetryNotice(event)) return;
    // A chat's move to or from another machine shows as a banner above the
    // composer (the live move record, and the destination's arrival marker);
    // it is state, not conversation. `cross_machine_handoff_ended` still renders.
    if (event.status === "cross_machine_handoff_state" || event.status === "cross_machine_handoff_arrived") return;
    if (event.noticeKind === "info" && event.message.trim().toLowerCase() === "session ready") {
      return;
    }
    if (isLowValueHookNotice(event)) {
      return;
    }
    const preToolUseHookError = summarizePreToolUseHookError(event);
    if (preToolUseHookError) {
      appendWorkLogRow(
        rows,
        envelope,
        rowKey,
        buildHookErrorWorkLogEvent(event, envelope.timestamp, rowKey, preToolUseHookError),
        context,
      );
      return;
    }
  }

  if (event.type === "delegation_state") {
    const normalizedMessage = normalizeInlineText(event.message ?? "");
    const keepDelegation =
      normalizedMessage.length > 0
      || event.contract.status === "blocked"
      || event.contract.status === "launch_failed"
      || event.contract.status === "failed";
    if (!keepDelegation) return;
  }

  if (event.type === "reasoning") {
    const nextTurn = event.turnId ?? null;
    const nextItemId = event.itemId ?? null;
    const nextSummaryIndex = event.summaryIndex ?? null;
    let matchIndex = -1;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const candidate = rows[index];
      if (!candidate || candidate.event.type !== "reasoning") break;
      const sameReasoningBlock = nextItemId !== null
        ? (candidate.event.itemId ?? null) === nextItemId
          && (candidate.event.summaryIndex ?? null) === nextSummaryIndex
        : nextTurn !== null
          && (candidate.event.turnId ?? null) === nextTurn
          && (candidate.event.itemId ?? null) === null;
      if (sameReasoningBlock) {
        matchIndex = index;
        break;
      }
    }
    if (matchIndex >= 0) {
      const existing = rows[matchIndex];
      if (existing?.event.type === "reasoning") {
        rows[matchIndex] = {
          ...existing,
          timestamp: envelope.timestamp,
          event: {
            ...existing.event,
            text: mergeReasoningFragment(existing.event.text, event.text),
            startTimestamp: existing.event.startTimestamp ?? existing.timestamp,
          },
        };
        return;
      }
    }
  }

  if (event.type === "transcript_retraction") {
    const retractedIds = new Set(event.messageIds.map((messageId) => messageId.trim()).filter(Boolean));
    if (!retractedIds.size) return;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.event.type === "text" && row.event.messageId && retractedIds.has(row.event.messageId)) {
        rows.splice(index, 1);
        if (context) repairIndexedTranscriptRowsAfterSplice(context, index);
      }
    }
    return;
  }

  if (event.type === "text") {
    if (!event.text.trim().length) return;
    const previous = rows[rows.length - 1];
    if (previous?.event.type === "text" && shouldMergeTextRows(previous.event, event)) {
      const nextTurn = event.turnId ?? null;
      const nextItem = event.itemId ?? null;
      rows[rows.length - 1] = {
        ...previous,
        timestamp: envelope.timestamp,
        // The merged row now carries this envelope's time, so its synthetic
        // marker must follow that time: fragments with one messageId but
        // different item ids can reach this branch with different provenance,
        // and a stale marker would hide (or invent) the clock.
        ...(envelope.provenance?.timestampSynthetic === true
          ? { timestampSynthetic: true }
          : { timestampSynthetic: false }),
        event: {
          ...previous.event,
          text: `${previous.event.text}${event.text}`,
          ...(nextTurn && !previous.event.turnId ? { turnId: nextTurn } : {}),
          ...(nextItem && !previous.event.itemId ? { itemId: nextItem } : {}),
          ...(event.messageId && !previous.event.messageId ? { messageId: event.messageId } : {}),
          // The phase label may ride only on a later fragment; the merged row
          // is the answer (or narration) as a whole.
          ...(event.phase && !previous.event.phase ? { phase: event.phase } : {}),
          ...(event.replyTo && !previous.event.replyTo ? { replyTo: event.replyTo } : {}),
        },
      };
      return;
    }
    // Text that goes on inside open code after a tool row opened mid-reply
    // joins its row in place, so no index moves.
    const continuedIndex = previous ? unclosedCodeTextRowIndex(rows, event, context) : -1;
    if (continuedIndex >= 0) {
      const target = rows[continuedIndex]!;
      if (target.event.type === "text") {
        context?.continuedTextRowWatermarks.set(target.key, rows.at(-1)?.key ?? "");
        rows[continuedIndex] = {
          ...target,
          event: { ...target.event, text: `${target.event.text}${event.text}` },
        };
        return;
      }
    }
    // The last words of a reply that a Stop cut: the turn's `done` went out
    // at once, and the provider flushed the rest of its stream after it
    // (live pass 15: Claude's "ander in l" showed as a turn of its own). They
    // join the reply they belong to, in place, so no index moves.
    const lateIndex = endedTurnTextRowIndex(rows, event);
    if (lateIndex >= 0) {
      const target = rows[lateIndex]!;
      if (target.event.type === "text") {
        rows[lateIndex] = {
          ...target,
          event: { ...target.event, text: `${target.event.text}${event.text}` },
        };
        return;
      }
    }
  }

  if (event.type === "system_notice") {
    // Per-TURN, not per-previous-row: rows pushed between two copies of the same
    // notice (background job lines, work-log rows) used to break the adjacency
    // check and let the notice repeat. Replayed history self-heals — there is no
    // stored state to migrate.
    if (context) {
      const signature = systemNoticeSignature(event);
      if (context.systemNoticeSignatures.has(signature)) return;
      context.systemNoticeSignatures.add(signature);
    } else {
      const previous = rows[rows.length - 1];
      if (
        previous?.event.type === "system_notice"
        && previous.event.noticeKind === event.noticeKind
        && previous.event.message.trim() === event.message.trim()
        && JSON.stringify(previous.event.detail ?? null) === JSON.stringify(event.detail ?? null)
        && (previous.event.turnId ?? null) === (event.turnId ?? null)
        && (previous.event.omittedRow?.offset ?? null) === (event.omittedRow?.offset ?? null)
      ) {
        return;
      }
    }
  }

  // Every plan/todo update feeds the chat's one task-list row; none renders a
  // row of its own. Only Codex plan-mode proposals (no steps, streamed text)
  // fall through to the plan card below.
  if ((event.type === "todo_update" || event.type === "plan") && isChatTaskListEvent(event)) {
    if (event.type === "todo_update") {
      context?.latestTodoItemsByTurn.set(todoSnapshotKey(event.turnId ?? null), event.items);
    }
    upsertTaskListRow(rows, envelope, event, context);
    return;
  }

  if (event.type === "plan") {
    const nextTurn = event.turnId ?? null;
    if (nextTurn !== null) {
      let actualIndex = -1;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const candidate = rows[i]!;
        if (candidate.event.type === "plan" && (candidate.event.turnId ?? null) === nextTurn) {
          actualIndex = i;
          break;
        }
      }
      if (actualIndex >= 0) {
        const merged = mergePlanTranscriptEvent(rows[actualIndex]!.event as PlanTranscriptEvent, event);
        rows[actualIndex] = {
          ...rows[actualIndex]!,
          timestamp: envelope.timestamp,
          event: merged,
        };
        return;
      }
    }
  }

  // `background_task` scheduled work IS how the live Claude runtime reports a
  // backgrounded shell command — `emitClaudeBackgroundTaskUpdate` fires one of
  // these on spawn and one on exit, and deliberately emits no subagent
  // lifecycle events for these tasks at all. This used to be dropped outright
  // ("the actions pane owns it"), which left a running job with no in-thread
  // presence whatsoever while the sidebar flipped to a bare "Working" — the two
  // together read as a hung turn. It now drives the same single one-liner the
  // legacy subagent path produces, on the same row key, so a transcript holding
  // both shapes still renders exactly one row per job.
  //
  // Other scheduled kinds (wakeup/cron/loop) keep their existing behavior.
  if (event.type === "scheduled_work_update" && event.kind === "background_task") {
    const taskKey = event.sourceTaskId?.trim() || event.id;
    if (!taskKey) return;
    // A REAL subagent can also be reported through this stream: the level-set
    // path (`applyClaudeBackgroundTasksLevel`) gates only on task_type, so an
    // agent that reports none falls through to the background emitter. Without
    // this guard the agent gets its spawn/result card pair AND a job line
    // wedged between them. The identity filter matches the one
    // `deriveBackgroundItems` and the iOS timeline already apply.
    const anchor = context?.subagentAnchors.get(taskKey);
    if (anchor && isRealSubagent(classificationInput(anchor))) return;
    const expectedKey = backgroundChipKey(taskKey);
    const rowIndex = resolveBackgroundJobRowIndex(rows, context, expectedKey);
    const startedAt = backgroundJobStartedAt(rows, rowIndex, envelope.timestamp);
    const status = backgroundJobStatusFromScheduledWork(event.status);
    const label = backgroundCommandLabel(event.title ?? "")
      || event.title
      || "Background command";
    const providerTaskId = event.sourceTaskId?.trim() || null;
    upsertBackgroundJobLine(
      rows,
      context,
      expectedKey,
      envelope.timestamp,
      status === "running"
        ? {
            type: "background_job_line",
            agentKey: taskKey,
            label,
            startedAt,
            status,
            taskId: providerTaskId,
          }
        : {
            type: "background_job_line",
            agentKey: taskKey,
            label,
            startedAt,
            status,
            taskId: providerTaskId,
            // The scheduled-work wire format carries no exit code; duration is
            // measured from the row's own first sighting instead of trusting
            // the free-text summary the emitter composes.
            exitCode: null,
            durationMs: durationMsBetween(startedAt, envelope.timestamp),
          },
    );
    return;
  }

  if (event.type === "codex_image_view") {
    // The screenshot or observation picture an action just took: its line.
    if (foldImageViewIntoAction(rows, event)) return;
    // An update to an image already folded into a strip: merge it in place.
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const siblings = rows[index]!.imageViewSiblings;
      const siblingIndex = siblings?.findIndex((sibling) =>
        sibling.itemId === event.itemId && (sibling.turnId ?? null) === (event.turnId ?? null)) ?? -1;
      if (!siblings || siblingIndex < 0) continue;
      const previous = siblings[siblingIndex]!;
      const nextSiblings = [...siblings];
      nextSiblings[siblingIndex] = {
        ...previous,
        ...event,
        path: event.path ?? previous.path,
        url: event.url ?? previous.url,
        title: event.title ?? previous.title,
      };
      rows[index] = { ...rows[index]!, imageViewSiblings: nextSiblings };
      return;
    }
  }
  if (event.type === "generated_media") {
    // A background job settles turns after it started (OpenCode
    // `generate_video`), often with no turn of its own: the update lands on
    // the card it started, by item id alone, and the card keeps its place.
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const previous = rows[index]!;
      if (previous.event.type !== "generated_media" || previous.event.itemId !== event.itemId) continue;
      rows[index] = {
        ...previous,
        event: {
          ...previous.event,
          ...event,
          turnId: previous.event.turnId ?? event.turnId,
          prompt: event.prompt ?? previous.event.prompt,
          paths: event.paths?.length ? event.paths : previous.event.paths,
          posterPath: event.posterPath ?? previous.event.posterPath,
          url: event.url ?? previous.event.url,
        },
      };
      return;
    }
  }
  if (event.type === "codex_image_generation" || event.type === "codex_image_view") {
    let actualIndex = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const candidate = rows[i]!;
      if (
        candidate.event.type === event.type
        && candidate.event.itemId === event.itemId
        && (candidate.event.turnId ?? null) === (event.turnId ?? null)
      ) {
        actualIndex = i;
        break;
      }
    }
    if (actualIndex >= 0) {
      const previous = rows[actualIndex]!;
      if (event.type === "codex_image_generation" && previous.event.type === "codex_image_generation") {
        rows[actualIndex] = {
          ...previous,
          timestamp: envelope.timestamp,
          event: {
            ...previous.event,
            ...event,
            prompt: event.prompt ?? previous.event.prompt,
            revisedPrompt: event.revisedPrompt ?? previous.event.revisedPrompt,
            result: event.result ?? previous.event.result,
            savedPath: event.savedPath ?? previous.event.savedPath,
          },
        };
        return;
      }
      if (event.type === "codex_image_view" && previous.event.type === "codex_image_view") {
        rows[actualIndex] = {
          ...previous,
          timestamp: envelope.timestamp,
          event: {
            ...previous.event,
            ...event,
            path: event.path ?? previous.event.path,
            url: event.url ?? previous.event.url,
            title: event.title ?? previous.event.title,
          },
        };
        return;
      }
    }
    // A NEW image joins the strip of the previous image in the same turn when
    // only folded work sits between them: tool calls, commands and narration,
    // the rows a finished turn hides under "Worked for". An agent screenshotting
    // a UI runs a command and says a line before every look, so strict
    // adjacency never fired. A row the reader keeps seeing (a CI card, a
    // question) starts a new strip.
    if (event.type === "codex_image_view") {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const candidate = rows[index]!;
        if (candidate.event.type === "codex_image_view") {
          if ((candidate.event.turnId ?? null) !== (event.turnId ?? null)) break;
          rows[index] = {
            ...candidate,
            imageViewSiblings: [...(candidate.imageViewSiblings ?? []), event],
          };
          return;
        }
        // A row that draws nothing (an automatic context-usage snapshot) sits
        // between nearly every step of some providers and must not split it.
        if (!rowDrawsVisibleItem(candidate)) continue;
        if (candidate.event.type !== "text" && classifyTurnFoldEvent(candidate.event) !== "history") break;
      }
    }
  }
  // `ade_card` — a PERMANENT chronological transcript row (like a file-change
  // summary), not activity: it is never classified by `classifyActivityPhaseRow`
  // and never bundled, so an interleaved reasoning/work phase cannot swallow it.
  // Repeat emits with the same `cardId` merge into the row already in the list.
  if (event.type === "ade_card") {
    const cardId = event.cardId?.trim();
    // A card with no identity has no merge key and no stable render key; a
    // transcript can hold arbitrary wire payloads, so drop it rather than mint
    // an index-derived key the virtualizer would remeasure on every append.
    if (!cardId) return;
    const key = adeCardRowKey(cardId);
    const existingIndex = resolveAdeCardRowIndex(rows, context, cardId, key);
    const existing = existingIndex != null ? rows[existingIndex] : null;
    if (existingIndex != null && existing?.event.type === "ade_card") {
      replaceRowInPlace(rows, existingIndex, {
        key,
        timestamp: envelope.timestamp,
        event: mergeAdeCardEvent(existing.event, event, cardId),
      });
      context?.adeCardRowIndexById.set(cardId, existingIndex);
      return;
    }
    const rowIndex = rows.length;
    rows.push({ key, timestamp: envelope.timestamp, event: { ...event, cardId } });
    context?.adeCardRowIndexById.set(cardId, rowIndex);
    return;
  }

  // Subagent lifecycle → two-row spawn/result cards (or a single live one-liner
  // for background shell commands). Normalize canonical dotted events first, then
  // fold every lifecycle event into the anchor state (handled BEFORE the generic
  // passthrough so no raw subagent_* row ever reaches the activity bundler).
  const normalizedSubagentEvent = normalizeSubagentLifecycleEvent(event);
  if (normalizedSubagentEvent) {
    const activeContext = context ?? createCollapseTranscriptContext();
    handleSubagentLifecycleEvent(
      rows,
      normalizedSubagentEvent,
      envelope.timestamp,
      activeContext,
    );
    return;
  }

  if (event.type === "tool_call" || event.type === "tool_result") {
    // A dynamic workflow's script gets its own row (the run's plan), and the
    // call's result is swallowed with it: "Workflow" as a generic tool line
    // says nothing, and the script is the only description of what the run was
    // asked to do.
    const workflowScript = event.type === "tool_call" ? readWorkflowScriptCall(event) : null;
    if (workflowScript) {
      context?.workflowScriptItemIds.add(event.itemId);
      rows.push({
        key: rowKey,
        timestamp: envelope.timestamp,
        event: { type: "workflow_script", ...workflowScript, itemId: event.itemId },
      });
      return;
    }
    if (event.type === "tool_result") {
      // With a context, the set answers, and it is the only source consulted:
      // a `workflow_script` row is pushed in exactly one place (above), which
      // records its item id in this set in the same breath. Scanning the rows
      // for one would walk the whole transcript once per tool result, which is
      // quadratic over a long chat — and backfill re-collapses the whole
      // transcript on every page it lands.
      //
      // Without a context (a caller that collapses a single event), the script
      // row already in the list answers — a per-call context would not survive
      // to this event, so the row is the only durable record that this call's
      // script has its own line.
      const scriptRowExists = context
        ? context.workflowScriptItemIds.has(event.itemId)
        : rows.some((row) => (
            row.event.type === "workflow_script" && row.event.itemId === event.itemId
          ));
      if (scriptRowExists) return;
    }
    appendWorkLogRow(rows, envelope, rowKey, buildToolWorkLogEvent(event, envelope.timestamp), context);
    return;
  }

  if (event.type === "command") {
    appendWorkLogRow(rows, envelope, rowKey, buildCommandWorkLogEvent(event, envelope.timestamp), context);
    return;
  }

  if (event.type === "file_change") {
    appendWorkLogRow(rows, envelope, rowKey, buildFileWorkLogEvent(event, envelope.timestamp), context);
    return;
  }

  if (event.type === "web_search") {
    appendWorkLogRow(rows, envelope, rowKey, buildWebSearchWorkLogEvent(event, envelope.timestamp), context);
    return;
  }

  if (isContextCompactionChatEvent(event)) {
    const incoming = normalizeContextCompactEvent(event);
    if (!incoming) return;
    const mergeKey = contextCompactMergeKey(incoming);
    let actualIndex = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const candidateEvent = rows[i]!.event;
      if (!isContextCompactionChatEvent(candidateEvent as AgentChatEvent)) continue;
      const existing = normalizeContextCompactEvent(candidateEvent as AgentChatEvent);
      if (!existing) continue;
      if (contextCompactMergeKey(existing) !== mergeKey) continue;
      if (existing.state === "started" || incoming.state === "completed" || incoming.state === "failed") {
        actualIndex = i;
        break;
      }
    }
    if (actualIndex >= 0) {
      const previous = normalizeContextCompactEvent(rows[actualIndex]!.event as AgentChatEvent);
      if (previous) {
        rows[actualIndex] = {
          ...rows[actualIndex]!,
          // Two "started" rows are one compaction still running (an older peer
          // repeats Claude's `compacting` status every ~30s). The row counts
          // its elapsed from this timestamp, so a repeat must not move it
          // forward — that is what restarted the "Compacting 42s" clock.
          timestamp: previous.state === "started" && incoming.state === "started"
            ? rows[actualIndex]!.timestamp
            : envelope.timestamp,
          event: toContextCompactChatEvent(mergeNormalizedContextCompact(previous, incoming)),
        };
        return;
      }
    }
    rows.push({
      key: `context-compact:${mergeKey}:${rowKey}`,
      timestamp: envelope.timestamp,
      event: toContextCompactChatEvent(incoming),
    });
    return;
  }

  // ── Codex auto-review: ONE row per review ──
  // The verdict replaces the "checking" row it settles (same review id),
  // whatever order they arrive in, so the spinner never outlives its review.
  if (event.type === "auto_approval_review") {
    const reviewKey = event.reviewId?.trim() || event.targetItemId;
    const reviewRowKey = `auto-review:${reviewKey}`;
    const existingIndex = rows.findIndex((candidate) => candidate.key === reviewRowKey);
    if (existingIndex >= 0) {
      const existing = rows[existingIndex]!.event;
      if (existing.type === "auto_approval_review" && existing.reviewStatus === "completed" && event.reviewStatus !== "completed") return;
      rows[existingIndex] = { ...rows[existingIndex]!, timestamp: envelope.timestamp, event };
      return;
    }
    rows.push({ key: reviewRowKey, timestamp: envelope.timestamp, event });
    return;
  }

  // ── Host sleep: ONE chip per sleep ──
  // The paused half pushes a row; the resumed half replaces that same row
  // instead of appending under it, so a machine that slept mid-turn never
  // leaves two artifacts behind and never pushes the transcript around. The
  // sleep id is the identity, so a second sleep in the same turn still gets its
  // own chip rather than overwriting the first sleep's resolved one.
  if (isHostSleepNoticeEvent(event)) {
    const mergeKey = hostSleepNoticeMergeKey(event);
    const rowKey = `host-sleep:${mergeKey}`;
    const existingIndex = rows.findIndex((candidate) => candidate.key === rowKey);
    if (existingIndex >= 0) {
      // Resolved wins, whatever the arrival order. Last-wins alone would let a
      // paused half delivered after its resume — a sequence inversion, or a host
      // clock corrected across the wake — settle the row on "Paused" for a
      // machine that is demonstrably awake, which is the exact class of lie this
      // branch exists to remove. iOS applies the same guard.
      const existingEvent = rows[existingIndex]!.event as HostSleepNoticeShape;
      if (isHostResumedNoticeEvent(existingEvent) && !isHostResumedNoticeEvent(event)) {
        return;
      }
      rows[existingIndex] = {
        ...rows[existingIndex]!,
        timestamp: envelope.timestamp,
        event: event as ChatTranscriptVisibleEvent,
      };
      return;
    }
    rows.push({
      key: rowKey,
      timestamp: envelope.timestamp,
      event: event as ChatTranscriptVisibleEvent,
    });
    return;
  }

  // ── Spawned-chat turn completions: ONE row per adjacent run ──
  // A parent that spawned a peer gets one `spawn_completed` notice per sibling
  // TURN, which stacks identical rows. Fold an incoming notice into the LAST
  // row when that row is a completion for the SAME child, carrying a
  // `repeatCount` the line renders as `×N`. Adjacency-only on purpose:
  // consulting only the row just appended is what keeps the incremental and
  // full collapses byte-identical. Folding across other rows (and dropping a
  // child's out-of-date notices) happens later, on the visible rows, in
  // `foldSpawnCompletionLines`.
  const spawnCompletionChildId = readSpawnCompletionChildId(event);
  if (spawnCompletionChildId) {
    const last = rows[rows.length - 1];
    if (last && readSpawnCompletionChildId(last.event) === spawnCompletionChildId) {
      rows[rows.length - 1] = {
        ...last,
        timestamp: envelope.timestamp,
        event: event as ChatTranscriptVisibleEvent,
        repeatCount: (last.repeatCount ?? 1) + 1,
      };
      return;
    }
  }

  if (event.type === "done" && context) {
    recordTurnEndSnapshot(rows, event, rowKey, context);
  }

  const pendingResolution = event.type === "user_message" && event.steerId?.trim()
    ? context?.unmatchedUserMessageResolutionsBySteer.get(event.steerId.trim())
    : undefined;
  const renderEvent: ChatTranscriptVisibleEvent = event.type === "user_message" && pendingResolution
    ? {
        ...event,
        metadata: {
          ...(event.metadata ?? {}),
          unprocessedMessageResolution: {
            action: pendingResolution.action,
            state: pendingResolution.state,
            resolvedAt: pendingResolution.resolvedAt,
            ...(pendingResolution.replacementMessageId
              ? { replacementMessageId: pendingResolution.replacementMessageId }
              : {}),
          },
        },
      }
    : event as ChatTranscriptVisibleEvent;
  const rowIndex = rows.length;
  rows.push({
    key: rowKey,
    timestamp: envelope.timestamp,
    event: renderEvent,
  });
  if (event.type === "user_message" && event.steerId?.trim()) {
    const steerId = event.steerId.trim();
    context?.userMessageRowIndexBySteer.set(steerId, rowIndex);
    if (pendingResolution) {
      context?.unmatchedUserMessageResolutionsBySteer.delete(steerId);
    }
  }
  // A new window starts at a user message or at this turn's own end (a
  // subagent's `done` inside the turn does not end it): later id-less
  // diagnostics must not join the previous turn's details row.
  if (
    context
    && (
      (event.type === "user_message" && classifyTurnFoldEvent(event) === "boundary")
      || (event.type === "done" && !context.foreignTurnEndKeys.has(rowKey))
    )
  ) {
    context.turnDetailsWindowRowIndex = null;
  }
}

/**
 * Result of a collapse pass. The context is opaque to callers except that the
 * incremental path caches it so appended progress/result events can index back
 * into stored row positions (see {@link collapseChatTranscriptEventsIncrementalWithContext}).
 */
export type CollapseTranscriptResult = {
  rows: ChatTranscriptRenderEnvelope[];
  context: CollapseTranscriptContext;
};

/**
 * Append one collapsed event and stamp whatever rows it produced. Stamping
 * happens HERE rather than inside `appendCollapsedChatTranscriptEvent` because
 * that function pushes rows from dozens of branches; the caller only has to
 * look at what the row count did.
 */
function appendCollapsedEventWithStamp(
  rows: ChatTranscriptRenderEnvelope[],
  envelope: AgentChatEventEnvelope,
  context: CollapseTranscriptContext,
): void {
  const timestampSynthetic = envelope.provenance?.timestampSynthetic === true;
  const before = rows.length;
  const rowKey = allocateTranscriptEventRowKey(envelope, context.eventRowKeyOrdinals);
  appendCollapsedChatTranscriptEvent(rows, envelope, rowKey, context);
  for (let index = before; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (timestampSynthetic) row.timestampSynthetic = true;
    const event = row.event as { messageId?: string | null; turnId?: string | null; itemId?: string | null };
    row.sceneScopeKey = sceneRowIdentity(event, row.key);
  }
}

export function collapseChatTranscriptEventsWithContext(
  events: AgentChatEventEnvelope[],
): CollapseTranscriptResult {
  const rows: ChatTranscriptRenderEnvelope[] = [];
  const context = createCollapseTranscriptContext({ rowIndexesComplete: true });
  // Leave the pass with checkpoints one and two intervals behind the end, so
  // the first resend after opening a long chat replays a tail, not the chat.
  const olderCheckpointAt = events.length - 2 * COLLAPSE_CHECKPOINT_INTERVAL;
  const newerCheckpointAt = events.length - COLLAPSE_CHECKPOINT_INTERVAL;
  for (let index = 0; index < events.length; index += 1) {
    if (index > 0 && (index === olderCheckpointAt || index === newerCheckpointAt)) {
      recordCollapseCheckpoint(context, rows, events, index);
    }
    appendCollapsedEventWithStamp(rows, events[index]!, context);
  }
  return { rows, context };
}

export function collapseChatTranscriptEvents(events: AgentChatEventEnvelope[]): ChatTranscriptRenderEnvelope[] {
  return collapseChatTranscriptEventsWithContext(events).rows;
}

/**
 * Incremental collapse that carries its {@link CollapseTranscriptContext} so
 * appended progress/result events index back into `previousRows.slice()` and
 * mutate the subagent anchor row by its stored `rowIndex`. Falls back to a fresh
 * full recompute on divergence/shrink (those rebuild the context). Retraction
 * splices and task-list moves repair the carried positions. The full-recompute path MUST produce identical output
 * to the incremental path (guarded by a parity test).
 */
export function collapseChatTranscriptEventsIncrementalWithContext(
  events: AgentChatEventEnvelope[],
  previousEvents: AgentChatEventEnvelope[],
  previousRows: ChatTranscriptRenderEnvelope[],
  previousContext: CollapseTranscriptContext | null,
): CollapseTranscriptResult {
  if (events === previousEvents && previousContext) {
    return { rows: previousRows, context: previousContext };
  }
  if (!previousEvents.length || events.length < previousEvents.length || !previousContext) {
    return collapseChatTranscriptEventsWithContext(events);
  }

  // History is not strictly append-only: a provider can resend a tool call
  // under the same item id (Claude sends `tool_call` with empty args, then
  // again with the command), and the live merge replaces the earlier envelope
  // in place (`upsertRepeatedToolCalls`). When another event arrived between
  // the two, the last event is unchanged, so only a scan finds the
  // replacement. Reference compares only.
  let firstChangedIndex = -1;
  for (let index = 0; index < previousEvents.length; index += 1) {
    if (events[index] !== previousEvents[index]) {
      firstChangedIndex = index;
      break;
    }
  }

  if (firstChangedIndex >= 0) {
    // Replay from the newest checkpoint that ends at or before the replaced
    // event. Everything before a checkpoint is unchanged (the scan above), so
    // the result is the one a full pass produces; without a usable checkpoint
    // (the replacement is older than both) it is a full pass.
    const checkpoints = previousContext.checkpoints;
    for (let pick = checkpoints.length - 1; pick >= 0; pick -= 1) {
      const checkpoint = checkpoints[pick]!;
      if (
        checkpoint.eventCount > firstChangedIndex
        || events[0] !== checkpoint.firstEvent
        || events[checkpoint.eventCount - 1] !== checkpoint.lastEvent
      ) {
        continue;
      }
      const rows = checkpoint.rows.slice();
      const context = cloneCollapseTranscriptContext(checkpoint.context);
      context.checkpoints = checkpoints.slice(0, pick + 1);
      for (let index = checkpoint.eventCount; index < events.length; index += 1) {
        appendCollapsedEventWithStamp(rows, events[index]!, context);
      }
      return { rows, context };
    }
    return collapseChatTranscriptEventsWithContext(events);
  }

  const rows = previousRows.slice();
  for (let index = previousEvents.length; index < events.length; index += 1) {
    appendCollapsedEventWithStamp(rows, events[index]!, previousContext);
  }
  const newestCheckpoint = previousContext.checkpoints[previousContext.checkpoints.length - 1];
  if (events.length - (newestCheckpoint?.eventCount ?? 0) >= COLLAPSE_CHECKPOINT_INTERVAL) {
    recordCollapseCheckpoint(previousContext, rows, events, events.length);
  }
  return { rows, context: previousContext };
}

export function collapseChatTranscriptEventsIncremental(
  events: AgentChatEventEnvelope[],
  previousEvents: AgentChatEventEnvelope[],
  previousRows: ChatTranscriptRenderEnvelope[],
): ChatTranscriptRenderEnvelope[] {
  // Legacy signature (no carried context): recompute a context from the previous
  // events so appended subagent lifecycle rows still resolve their anchors.
  const previousContext = previousEvents.length
    ? collapseChatTranscriptEventsWithContext(previousEvents).context
    : null;
  return collapseChatTranscriptEventsIncrementalWithContext(
    events,
    previousEvents,
    previousRows,
    previousContext,
  ).rows;
}

export function groupConsecutiveWorkLogRows(
  rows: ChatTranscriptRenderEnvelope[],
): ChatTranscriptGroupedEnvelope[] {
  const grouped: ChatTranscriptGroupedEnvelope[] = [];
  let index = 0;

  const absorbToolSummary = (
    toolSummary: Extract<AgentChatEvent, { type: "tool_use_summary" }>,
  ): boolean => {
    const summary = toolSummary.summary.trim();
    const toolUseIds = toolSummary.toolUseIds.filter((id) => id.trim().length > 0);
    const candidate = grouped[grouped.length - 1];
    if (!candidate || candidate.event.type !== "work_log_group") return false;

    const candidateEvent = candidate.event;
    const candidateTurnId = candidateEvent.turnId ?? candidateEvent.entries[0]?.turnId ?? null;
    if (toolSummary.turnId && candidateTurnId && candidateTurnId !== toolSummary.turnId) return false;

    if (toolUseIds.length > 0) {
      const candidateToolIds = new Set(
        candidateEvent.entries
          .filter((entry) => entry.entryKind === "tool" && typeof entry.itemId === "string" && entry.itemId.trim().length > 0)
          .map((entry) => entry.itemId!.trim()),
      );
      const hasMatch = toolUseIds.some((toolUseId) => candidateToolIds.has(toolUseId));
      if (!hasMatch) return false;
    }

    grouped[grouped.length - 1] = {
      ...candidate,
      event: {
        ...candidateEvent,
        ...(summary.length > 0 ? { summary } : {}),
        ...(toolUseIds.length > 0
          ? {
              toolUseIds: [
                ...(candidateEvent.toolUseIds ?? []),
                ...toolUseIds.filter((toolUseId) => !(candidateEvent.toolUseIds ?? []).includes(toolUseId)),
              ],
            }
          : {}),
        turnId: candidateTurnId ?? toolSummary.turnId ?? null,
      },
    };
    return true;
  };

  while (index < rows.length) {
    const row = rows[index]!;
    if (row.event.type === "tool_use_summary") {
      const prevRow = index > 0 ? rows[index - 1] : null;
      const prevIsWorkLog = prevRow?.event.type === "work_log_entry";
      if (prevIsWorkLog && absorbToolSummary(row.event)) {
        index += 1;
        continue;
      }
    }

    if (row.event.type === "work_log_entry") {
      const entries: ChatWorkLogEntry[] = [];
      let cursor = index;
      while (cursor < rows.length && rows[cursor]!.event.type === "work_log_entry") {
        entries.push((rows[cursor]!.event as WorkLogRenderEvent).entry);
        cursor += 1;
      }
      grouped.push({
        key: `work-log:${row.key}`,
        timestamp: rows[cursor - 1]!.timestamp,
        event: {
          type: "work_log_group",
          entries,
          turnId: entries[0]?.turnId ?? null,
        },
      });
      index = cursor;
      continue;
    }

    if (isActivityBundleSourceEvent(row.event)) {
      const items: ChatActivityBundleItem[] = [];
      const baseTurnId = activityBundleTurnId(row.event);
      let cursor = index;
      while (cursor < rows.length) {
        const candidate = rows[cursor]!;
        if (!isActivityBundleSourceEvent(candidate.event)) break;
        const candidateEvent = candidate.event;
        const candidateTurnId = activityBundleTurnId(candidateEvent);
        if (items.length > 0 && (!baseTurnId || !candidateTurnId || baseTurnId !== candidateTurnId)) break;
        items.push({
          key: candidate.key,
          timestamp: candidate.timestamp,
          event: candidateEvent,
        });
        cursor += 1;
      }
      grouped.push({
        key: `activity:${row.key}`,
        timestamp: rows[cursor - 1]!.timestamp,
        event: {
          type: "activity_bundle",
          items,
          turnId: baseTurnId,
        },
      });
      index = cursor;
      continue;
    }

    // Group consecutive reasoning events into a single merged reasoning event.
    // Same-turn blocks merge even when the provider gave them different item
    // ids (Claude persists one thought twice, under the stream index and the
    // snapshot index); identical text collapses instead of repeating. The
    // fragments are collected and merged in ONE call so a cumulative re-emit
    // covering two earlier blocks drops both, which a pairwise fold cannot see.
    if (row.event.type === "reasoning") {
      const firstReasoning = row.event;
      const mergedStartTimestamp = firstReasoning.startTimestamp ?? row.timestamp;
      const firstTurnId = firstReasoning.turnId ?? null;
      // Fold deltas of the SAME reasoning item with `mergeReasoningFragment`
      // first, so a streamed delta split across a removed hidden row rejoins as
      // "Hello world" rather than two `---`-separated blocks. Claude's
      // double-persist gives the snapshot a different item id, so cross-item
      // containment in `mergeReasoningTextFragments` still collapses it.
      const blocks: string[] = [];
      let currentItemKey = `${firstReasoning.itemId ?? ""}\u0000${firstReasoning.summaryIndex ?? ""}`;
      let currentText = firstReasoning.text ?? "";
      let cursor = index + 1;
      const flushBlock = () => {
        if (currentText.length) blocks.push(currentText);
      };
      while (cursor < rows.length) {
        const nextRow = rows[cursor]!;
        if (nextRow.event.type !== "reasoning") break;
        if ((nextRow.event.turnId ?? null) !== firstTurnId) break;
        const nextItemKey = `${nextRow.event.itemId ?? ""}\u0000${nextRow.event.summaryIndex ?? ""}`;
        if (nextItemKey === currentItemKey) {
          currentText = mergeReasoningFragment(currentText, nextRow.event.text ?? "");
        } else {
          flushBlock();
          currentText = nextRow.event.text ?? "";
          currentItemKey = nextItemKey;
        }
        cursor += 1;
      }
      if (cursor > index + 1) {
        // Multiple consecutive reasoning events — merge them
        flushBlock();
        const lastRow = rows[cursor - 1]!;
        grouped.push({
          key: `reasoning-group:${row.key}`,
          timestamp: lastRow.timestamp,
          event: {
            ...firstReasoning,
            text: mergeReasoningTextFragments(blocks),
            startTimestamp: mergedStartTimestamp,
          },
        });
        index = cursor;
        continue;
      }
    }

    // Deduplicate consecutive status events with the same turnStatus
    if (row.event.type === "status") {
      const prev = grouped[grouped.length - 1];
      if (
        prev
        && prev.event.type === "status"
        && (prev.event as any).turnStatus === (row.event as any).turnStatus
        && ((prev.event as any).turnId ?? null) === ((row.event as any).turnId ?? null)
        && ((prev.event as any).message ?? "") === ((row.event as any).message ?? "")
      ) {
        // Keep the later one (replace the previous)
        grouped[grouped.length - 1] = row;
        index += 1;
        continue;
      }
    }

    grouped.push(row);
    index += 1;
  }

  return consolidateInterruptedTerminus(grouped);
}

function isActivityBundleSourceEvent(event: ChatTranscriptRenderEvent): event is ChatActivityBundleItem["event"] {
  // Subagent lifecycle events now render as dedicated spawn/result/job-line rows
  // and never reach here. `background_task` scheduled work is consumed by the
  // collapse pass into a `background_job_line`; other scheduled kinds keep
  // bundling.
  return event.type === "scheduled_work_update" && event.kind !== "background_task";
}

function activityBundleTurnId(event: ChatActivityBundleItem["event"]): string | null {
  return "turnId" in event ? event.turnId ?? null : null;
}

function classifyActivityPhaseRow(
  row: ChatTranscriptGroupedEnvelope,
): { kind: "reasoning" | "work"; turnId: string | null } | null {
  if (row.event.type === "reasoning") {
    return { kind: "reasoning", turnId: (row.event as RenderReasoningEvent).turnId ?? null };
  }
  if (row.event.type === "work_log_group") {
    return { kind: "work", turnId: row.event.turnId ?? row.event.entries[0]?.turnId ?? null };
  }
  return null;
}

function mergeActivityPhaseRows(
  phase: readonly ChatTranscriptGroupedEnvelope[],
  meta: ActivityPhaseMergeMeta,
): ChatTranscriptGroupedEnvelope[] {
  const reasoningRows = phase.filter((row) => row.event.type === "reasoning");
  const workRows = phase.filter((row) => row.event.type === "work_log_group");
  const merged: ChatTranscriptGroupedEnvelope[] = [];

  const pushReasoning = () => {
    if (reasoningRows.length === 0) return;
    if (reasoningRows.length === 1) {
      merged.push(reasoningRows[0]!);
      return;
    }
    const first = reasoningRows[0]!;
    const last = reasoningRows[reasoningRows.length - 1]!;
    const mergedText = mergeReasoningTextFragments(
      reasoningRows.map((row) => (row.event as RenderReasoningEvent).text ?? ""),
    );
    merged.push({
      key: `activity-phase-reasoning:${first.key}`,
      timestamp: last.timestamp,
      event: {
        ...(first.event as RenderReasoningEvent),
        text: mergedText,
        startTimestamp: (first.event as RenderReasoningEvent).startTimestamp ?? first.timestamp,
        latestStartTimestamp: (last.event as RenderReasoningEvent).startTimestamp ?? last.timestamp,
      },
    });
  };

  const pushWork = () => {
    if (workRows.length === 0) return;
    if (workRows.length === 1) {
      merged.push(workRows[0]!);
      return;
    }
    const first = workRows[0]!;
    const last = workRows[workRows.length - 1]!;
    const entries = workRows.flatMap((row) => (row.event.type === "work_log_group" ? row.event.entries : []));
    const summary = [...workRows]
      .reverse()
      .map((row) => (row.event.type === "work_log_group" ? row.event.summary?.trim() : ""))
      .find((value) => value && value.length > 0);
    const toolUseIds = [...new Set(workRows.flatMap((row) => (
      row.event.type === "work_log_group" ? row.event.toolUseIds ?? [] : []
    )))];
    merged.push({
      key: `activity-phase-work:${first.key}`,
      timestamp: last.timestamp,
      event: {
        type: "work_log_group",
        entries,
        turnId: first.event.type === "work_log_group"
          ? first.event.turnId ?? first.event.entries[0]?.turnId ?? null
          : null,
        ...(summary ? { summary } : {}),
        ...(toolUseIds.length > 0 ? { toolUseIds } : {}),
      },
    });
  };

  if (meta.workFirst) {
    pushWork();
    pushReasoning();
  } else {
    pushReasoning();
    pushWork();
  }
  return merged;
}

export function collapseGroupedActivityPhaseRows(
  rows: ChatTranscriptGroupedEnvelope[],
): ChatTranscriptGroupedEnvelope[] {
  return collapseActivityPhaseRows(rows, classifyActivityPhaseRow, mergeActivityPhaseRows);
}

/**
 * Rejoin activity bundles that became adjacent after presentation-only rows
 * were removed. The common case is `scheduled work → tool call → scheduled
 * work`: tool-only work logs stay available to the turn-finished activity
 * disclosure, but are hidden as permanent transcript rows. Grouping before that
 * visibility filter used to leave two bundles separated by an invisible row.
 *
 * Identity stays anchored to the first bundle so the virtualizer does not
 * remount the card as later task updates arrive. Missing/different turn ids are
 * intentionally hard boundaries; grouping remains structural, never temporal.
 */
export function mergeAdjacentActivityBundleRows(
  rows: ChatTranscriptGroupedEnvelope[],
): ChatTranscriptGroupedEnvelope[] {
  const merged: ChatTranscriptGroupedEnvelope[] = [];
  for (const row of rows) {
    const previous = merged[merged.length - 1];
    if (
      previous?.event.type === "activity_bundle"
      && row.event.type === "activity_bundle"
      && previous.event.turnId
      && row.event.turnId
      && previous.event.turnId === row.event.turnId
    ) {
      merged[merged.length - 1] = {
        key: previous.key,
        timestamp: row.timestamp,
        event: {
          ...previous.event,
          items: [...previous.event.items, ...row.event.items],
        },
      };
      continue;
    }
    merged.push(row);
  }
  return merged;
}

function groupChatTranscriptRowsCore(
  rows: ChatTranscriptRenderEnvelope[],
  previousRows: readonly ChatTranscriptGroupedEnvelope[] = [],
): ChatTranscriptGroupedEnvelope[] {
  // Background job lines are grouped later, on the drawn rows
  // (`groupBackgroundJobRuns`), so rows the timeline filters out cannot split a run.
  return groupStoppedSubagentResultCards(
    collapseGroupedActivityPhaseRows(groupConsecutiveWorkLogRows(rows)),
    previousRows,
  );
}

export {
  applyChatTranscriptTurnFolds,
  deriveChatTranscriptTurnFolds,
  describeTurnFoldRow,
  sameTurnFolds,
} from "./chatTranscriptTurnFolds";

export {
  groupSubagentCardGrids,
  meaningfulStoppedSummary,
  subagentCardGridColumns,
  subagentCardGridKeyByMemberKey,
  subagentCardGridSpan,
  subagentCardRowKeyCandidates,
} from "./chatSubagentCardGrid";

export function groupChatTranscriptRows(
  rows: ChatTranscriptRenderEnvelope[],
  previousRows: readonly ChatTranscriptGroupedEnvelope[] = [],
): ChatTranscriptGroupedEnvelope[] {
  return groupChatTranscriptRowsCore(rows, previousRows);
}

function rowDrawsVisibleItem({ event }: ChatTranscriptRenderEnvelope): boolean {
  if (event.type === "context_usage" && event.origin !== undefined && event.origin !== "command") return false;
  if (event.type === "model_handoff" && event.fromProvider === event.toProvider) return false;
  return true;
}

/**
 * Rows that never mount a visible transcript item are dropped before grouping,
 * and "finished its turn" notices are folded to one line per run (see
 * `foldSpawnCompletionLines`). Anchor lookup must use the same filter so
 * stable row keys agree with the rendered transcript.
 */
export function filterVisibleTranscriptRows(
  rows: readonly ChatTranscriptRenderEnvelope[],
): ChatTranscriptRenderEnvelope[] {
  return foldQuietNoticeLines(foldSpawnCompletionLines(foldSelfHealedFailures(dropDeliveredSteerNotices(rows.filter(rowDrawsVisibleItem)))));
}

/**
 * "Delivering your queued message..." says a staged message is on its way;
 * once the message itself is in the transcript (its row carries the same
 * steer id) the notice has nothing left to say, and it used to stay for good.
 */
function dropDeliveredSteerNotices(rows: ChatTranscriptRenderEnvelope[]): ChatTranscriptRenderEnvelope[] {
  let delivered: Set<string> | null = null;
  for (const { event } of rows) {
    if (
      event.type === "user_message"
      && event.steerId
      && isSettledSteerDeliveryState(event.deliveryState)
      && !isDroppedSteerDeliveryState(event.deliveryState)
    ) {
      (delivered ??= new Set()).add(event.steerId);
    }
  }
  if (!delivered) return rows;
  const done = delivered;
  return rows.filter(({ event }) => !(isSteerDeliveringNotice(event) && done.has(event.steerId)));
}

type TerminusDoneEvent = Extract<AgentChatEvent, { type: "done" }>;


/**
 * Which `done` in a cancellation cluster is the parent turn's. The subagents'
 * `done` events can arrive before or after it and can carry more tokens, so
 * neither order nor usage decides. In order of evidence:
 *   1. the id on the turn's user message;
 *   2. the first id that the turn's own rows (after that user message) carry —
 *      the parent's reasoning/text/tool rows come before any subagent's;
 *   3. the id on a `status` row inside the cluster;
 *   4. a `done` with no turn id (subagent terminals always carry theirs), whose
 *      id is then inferred from the window;
 *   5. the `done` with the most tokens (the old rule), when nothing else says.
 */
function resolveTerminusParent(
  previousRows: readonly ChatTranscriptGroupedEnvelope[],
  cluster: readonly ChatTranscriptGroupedEnvelope[],
  doneEvents: readonly TerminusDoneEvent[],
): { done: TerminusDoneEvent; turnId: string | null } {
  const doneTurnId = (done: TerminusDoneEvent): string | null => done.turnId?.trim() || null;
  const byTurnId = (turnId: string | null) => (
    turnId ? doneEvents.find((done) => doneTurnId(done) === turnId) ?? null : null
  );

  // The turn's window: back to its user message or the previous turn end.
  let start = previousRows.length;
  let boundaryTurnId: string | null = null;
  while (start > 0) {
    const row = previousRows[start - 1]!;
    if (row.event.type === "done") break;
    if (classifyTurnFoldEvent(row.event) === "boundary") {
      boundaryTurnId = groupedEnvelopeTurnId(row);
      break;
    }
    start -= 1;
  }
  const windowRows = previousRows.slice(start).map((row) => ({
    role: classifyTurnFoldEvent(row.event),
    turnId: groupedEnvelopeTurnId(row),
  }));

  const fromBoundary = byTurnId(boundaryTurnId);
  if (fromBoundary) return { done: fromBoundary, turnId: boundaryTurnId };
  for (const row of windowRows) {
    const match = byTurnId(row.turnId);
    if (match) return { done: match, turnId: row.turnId };
  }
  for (let index = cluster.length - 1; index >= 0; index -= 1) {
    const event = cluster[index]!.event;
    if (event.type !== "status") continue;
    const match = byTurnId(event.turnId?.trim() || null);
    if (match) return { done: match, turnId: doneTurnId(match) };
  }
  const idless = doneEvents.find((done) => !doneTurnId(done));
  if (idless) return { done: idless, turnId: inferTurnEndTurnId(boundaryTurnId, windowRows) };
  const heaviest = doneEvents.reduce((best, candidate) => {
    const bestTokens = (best.usage?.inputTokens ?? 0) + (best.usage?.outputTokens ?? 0);
    const candidateTokens = (candidate.usage?.inputTokens ?? 0) + (candidate.usage?.outputTokens ?? 0);
    return candidateTokens > bestTokens ? candidate : best;
  }, doneEvents[0]!);
  return { done: heaviest, turnId: doneTurnId(heaviest) };
}

// Collapse consecutive interrupted/failed status + done rows (parent turn + N subagents)
// into a single done row. Cancellation in chats with subagents otherwise produces a stack of
// near-duplicate INTERRUPTED + USAGE rows; this folds them into one summary line.
function consolidateInterruptedTerminus(
  rows: ChatTranscriptGroupedEnvelope[],
): ChatTranscriptGroupedEnvelope[] {
  const isTerminus = (env: ChatTranscriptGroupedEnvelope): boolean => {
    const e = env.event;
    if (e.type === "status" && (e.turnStatus === "interrupted" || e.turnStatus === "failed")) {
      return true;
    }
    if (e.type === "done" && (e.status === "interrupted" || e.status === "failed")) {
      return true;
    }
    return false;
  };

  const result: ChatTranscriptGroupedEnvelope[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index]!;
    if (!isTerminus(row)) {
      result.push(row);
      index += 1;
      continue;
    }

    let end = index;
    while (end < rows.length && isTerminus(rows[end]!)) end += 1;
    const cluster = rows.slice(index, end);
    index = end;

    const doneEvents = cluster
      .map((entry) => entry.event)
      .filter((event): event is Extract<AgentChatEvent, { type: "done" }> => event.type === "done");

    // Only consolidate clusters that include at least one done event — that's the noisy
    // cancellation pattern. Pure-status clusters keep their existing behavior so legitimately
    // distinct signals (e.g. failed + interrupted) remain visible.
    if (doneEvents.length === 0 || cluster.length === 1) {
      for (const entry of cluster) result.push(entry);
      continue;
    }

    const sumOptional = (...values: Array<number | null | undefined>): number | undefined => {
      let total = 0;
      let any = false;
      for (const value of values) {
        if (typeof value === "number" && Number.isFinite(value)) {
          total += value;
          any = true;
        }
      }
      return any ? total : undefined;
    };

    const parent = resolveTerminusParent(result, cluster, doneEvents);
    const base = parent.done;

    const inputTokens = sumOptional(...doneEvents.map((event) => event.usage?.inputTokens ?? null));
    const outputTokens = sumOptional(...doneEvents.map((event) => event.usage?.outputTokens ?? null));
    const cacheReadTokens = sumOptional(...doneEvents.map((event) => event.usage?.cacheReadTokens ?? null));
    const cacheCreationTokens = sumOptional(...doneEvents.map((event) => event.usage?.cacheCreationTokens ?? null));
    const costUsd = sumOptional(...doneEvents.map((event) => event.costUsd ?? null));
    const status = doneEvents.some((event) => event.status === "failed") ? "failed" : "interrupted";
    const subagentStoppedCount = doneEvents.length - 1;

    const lastInCluster = cluster[cluster.length - 1]!;
    result.push({
      key: `terminus:${lastInCluster.key}`,
      timestamp: lastInCluster.timestamp,
      event: {
        ...base,
        // The row is the PARENT turn's end: its id keys the turn fold, the
        // usage-limit footer, proof, and the checkpoint diff.
        turnId: parent.turnId ?? base.turnId,
        status,
        usage: {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreationTokens,
        },
        costUsd,
        subagentStoppedCount: subagentStoppedCount > 0 ? subagentStoppedCount : undefined,
      },
    });
  }

  return result;
}

export type TurnDividerDataEntry = {
  turnId: string;
  startTimestamp: string;
  endTimestamp?: string;
  model?: string;
  modelId?: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  status?: "completed" | "interrupted" | "failed";
};

export function deriveTurnDividerData(events: AgentChatEventEnvelope[]): Map<string, TurnDividerDataEntry> {
  const turns = new Map<string, TurnDividerDataEntry>();

  for (const envelope of events) {
    const event = envelope.event;
    const turnId = ("turnId" in event && typeof event.turnId === "string") ? event.turnId.trim() : "";
    if (!turnId) continue;

    if (!turns.has(turnId)) {
      turns.set(turnId, {
        turnId,
        startTimestamp: envelope.timestamp,
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      });
    }
    const entry = turns.get(turnId)!;

    if (event.type === "file_change" && event.status !== "running") {
      entry.filesChanged++;
      const stats = summarizeDiffStats(event.diff);
      entry.insertions += stats.additions;
      entry.deletions += stats.deletions;
    }

    if (event.type === "done") {
      entry.endTimestamp = envelope.timestamp;
      entry.status = event.status;
      entry.model = event.model;
      entry.modelId = event.modelId;
      if (event.usage) {
        entry.inputTokens = event.usage.inputTokens ?? undefined;
        entry.outputTokens = event.usage.outputTokens ?? undefined;
        entry.cacheReadTokens = event.usage.cacheReadTokens ?? undefined;
      }
      if (event.costUsd != null) entry.costUsd = event.costUsd;
    }

    if (event.type === "tokens") {
      if (event.inputTokens != null) entry.inputTokens = event.inputTokens;
      if (event.outputTokens != null) entry.outputTokens = event.outputTokens;
      if (event.cacheReadTokens != null) entry.cacheReadTokens = event.cacheReadTokens;
    }
  }

  return turns;
}

export type TurnTokenUsage = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  reasoningTokens?: number | null;
};

function formatTokenCount(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

/** Colored turn-line counts: input, output, and cache read. */
export function formatTurnTokenParts(usage: TurnTokenUsage | null | undefined): {
  input: string | null;
  output: string | null;
  cached: string | null;
} | null {
  if (!usage) return null;
  const input = formatTokenCount(usage.inputTokens);
  const output = formatTokenCount(usage.outputTokens);
  const cached = formatTokenCount(usage.cacheReadTokens);
  if (!input && !output && !cached) return null;
  return { input, output, cached };
}

export function formatDoneTurnTokenLine(usage: TurnTokenUsage | null | undefined): string | null {
  if (!usage) return null;
  const segments: string[] = [];
  const inLabel = formatTokenCount(usage.inputTokens);
  const outLabel = formatTokenCount(usage.outputTokens);
  const cacheLabel = formatTokenCount(usage.cacheReadTokens);
  const cacheWriteLabel = formatTokenCount(usage.cacheCreationTokens);
  const reasoningLabel = formatTokenCount(usage.reasoningTokens);
  if (inLabel) segments.push(`in ${inLabel}`);
  if (outLabel) segments.push(`out ${outLabel}`);
  if (cacheLabel) segments.push(`cached ${cacheLabel} ✶`);
  if (cacheWriteLabel) segments.push(`cache write ${cacheWriteLabel}`);
  if (reasoningLabel) segments.push(`reasoning ${reasoningLabel}`);
  return segments.length > 0 ? segments.join(" · ") : null;
}

// ── Turn fold ───────────────────────────────────────────────────────────────
// The rules live in `shared/chatTurnFold.ts`; this is the desktop adapter that
// describes grouped rows in the fold's vocabulary and splices the fold rows in.
