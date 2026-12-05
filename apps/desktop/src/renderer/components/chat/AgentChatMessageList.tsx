import React, { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isInParkedSurface, observeSurfaceUnparked } from "../../lib/parkedSurface";
import { AnimatePresence, motion } from "motion/react";
import {
  AssistantReplyFooter,
  ChatReactionContextMenu,
  UserMessageReaction,
  type AgentChatReactHandler,
  type ChatReactionMenuState,
} from "./ChatMessageReactions";
import { useLocation, useNavigate } from "react-router-dom";
import {
  RESET_CREDIT_OUTCOME_TEXT,
  resetCreditOutcomeText,
  resetKindEffect,
  resetKindSpoken,
} from "../../../shared/usageResetCredit";
import { sanitizeClaudeSessionQuotaCardForScout } from "../../../shared/claudeSessionQuota";
import { captureError } from "../../../shared/sentry/capture";
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  ArrowRight,
  Bug,
  ArrowBendUpLeft,
  ArrowBendUpRight,
  CloudArrowUp,
  GitFork,
  Warning,
  Terminal,
  FileCode,
  Check,
  CheckCircle,
  XCircle,
  Circle,
  Checks,
  Robot,
  Note,
  ChatCircleText,
  Info,
  MagnifyingGlass,
  Globe,
  ShieldCheck,
  ShieldWarning,
  CopySimple,
  Brain,
  Code,
  Target,
  Clock,
  Moon,
  Play,
  Microphone,
  GitDiff,
  Wrench,
  SteeringWheel,
  Lightning,
  ArrowSquareOut,
} from "@phosphor-icons/react";
import type {
  AgentChatApprovalDecision,
  AgentChatCompletionStatus,
  AgentChatEvent,
  AgentChatEventEnvelope,
  AgentChatNoticeDetail,
  AgentChatRecoverCodexTurnArgs,
  AgentChatRecoverCodexTurnResult,
  AgentChatRecoverContinuityArgs,
  AgentChatContinuityRecoveryResult,
  ChatSurfaceChipTone,
  ChatSurfaceProfile,
  ChatSurfaceMode,
  ComputerUseArtifactView,
  OperatorNavigationSuggestion,
  TurnDiffSummary,
} from "../../../shared/types";
import { sideChatSendBlocksToMarkdown } from "../../../shared/sideChat";
import { codexAutoReviewItemId, type CodexAutoReviewVerdict } from "../../../shared/codexAutoReview";
import type { ChatGoalStatus } from "../../../shared/chatGoals";
import {
  CLAUDE_ROOT_FULL_ACCESS_NOTICE_STATUS,
  CTO_CONTEXT_REFRESHED_STATUS,
  SUBAGENT_ANSWER_UNSENT_NOTICE_STATUS,
  assistantMessageReactionKey,
  normalizeChatReactionPart,
  userMessageReactionKey,
  type AgentChatReplyTo,
  type ChatReactionEmoji,
} from "../../../shared/types/chat";
import { CloudQueuedBubbleStatus } from "./CloudQueuedMessages";
import { SideChatTranscriptContext } from "./sideChatState";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { CLAUDE_SYNTHETIC_MODEL, WORK_BOARD_COLUMN_LABEL, readVoiceSessionNotice, spawnCompletedNoticeMessage, spawnParentGoneNoticeMessage } from "../../../shared/types/chat";
import { getModelById, resolveModelDescriptor, type ModelDescriptor } from "../../../shared/modelRegistry";
import { oneLineRedacted, redactCommandLine } from "../../../shared/secretRedaction";
import { cn } from "../ui/cn";
import { settingsRouteFor } from "../settings/settingsManifest";
import { ChatSubagentGlyph, chatSubagentColor } from "./chatSubagentIdentity";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatTime, sentenceCase } from "../../lib/format";
import { isRestartInterruptedNotice } from "../../../shared/chatAutoResume";
import { subscribeToTicker } from "../../lib/ticker";
import { toLayoutPx } from "../../lib/webZoom";
import { navigateToAppTarget, openExternalUrl, openLinkFromUi } from "../../lib/openExternal";
import { ChipText } from "./ChipText";
import { normalizePath } from "../../lib/pathUtils";
import { ProofCitationProvider } from "./ChatProofCitation";
import { computerUseShownProofIds } from "../../../shared/computerUseActionPresentation";
import { citedProofArtifactIds, PROOF_COMPARE_FENCE_LANGUAGE } from "../../../shared/proofCitation";
import { useStreamSmoothnessSampler } from "../../perf/streamSmoothness";
import { AssistantTextBody } from "./AssistantTextBody";
import { SceneAnswerContext } from "./SceneFrame";
import { canHostMcpApps, McpAppCard } from "./McpAppFrame";
import { MCP_APP_CARD_VARIANT } from "../../../shared/mcpApp";
import { latestScenePreviewOutput, ScenePreviewThumb } from "./ScenePreviewThumb";
import { SCENE_FENCE_LANGUAGE } from "../../../shared/chatScene";
import { userMessageStartsTurn } from "../../../shared/chatTranscript";
import { MarkdownBlock } from "./chatMarkdownBlock";
import {
  extractTypedUserPreviewText,
  formatChatOutputContextBlock,
  splitChatOutputContextSegments,
} from "../../../shared/chatOutputContext";
import {
  ChatContextSegments,
  ThreadReviewSentCard,
  UserTypedText,
} from "./chatUserMessageCards";
import { AssistantOutputSelectionToolbar } from "./AssistantOutputSelectionToolbar";
import { issueCreateRequestFromSelection, requestIssueCreate } from "../../lib/issueCreateRequests";
import { ThreadCommentLayer } from "./ThreadCommentLayer";
import { ThreadMediaActions } from "./ThreadMediaActions";
import {
  resolveUserMessageBody,
  userMessageCopyText,
  userMessageHasPastedPrompt,
  type FoldedMessage,
  type FoldedMessageSource,
} from "./userMessageBody";
import { ChatFindLayer } from "./ChatFindLayer";
import { ChipPrOpensInProjectContext } from "./chatPrProjectOpen";
import type { ChatFindSource, ChatFindSourceSnapshot } from "./useChatFindIndex";
import type { ChatThreadComment } from "../../../shared/threadComments";
import {
  ChatWorkspacePathProvider,
  useWorkspacePathOpener,
  type WorkspacePathLocation,
} from "./chatWorkspacePaths";
import { describeToolIdentifier, maskShellCommandArgs, replaceInternalToolNames } from "./toolPresentation";
import { chatChipToneClass } from "./chatSurfaceTheme";
import {
  CHAT_TRANSCRIPT_GLASS_CARD_CLASS,
  CHAT_USER_MESSAGE_CARD_STYLE,
  CHAT_WORK_LOG_CARD_CLASS,
} from "./chatTranscriptChrome";
import { useAppStore } from "../../state/appStore";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import { confirmRootFullAccess } from "./rootFullAccessPrompt";
import { transcriptRowGapPx } from "./chatAppearance";
import { UserMessageIssueContext } from "./UserMessageIssueContext";
import type { AgentChatContextAttachment, AgentChatFileRef } from "../../../shared/types";
import type { LaneJiraIssue } from "../../../shared/types/jira";
import { getToolMeta } from "./chatToolAppearance";
import { deriveChatSources, type ChatSource, type ChatSources } from "../../../shared/chatSources";
import { ChatSourceIcon } from "./ChatSourcesPanel";
import { ClaudeLogo, CodexLogo, CursorAgentLogo } from "../terminals/ToolLogos";
import { ModelRowLogo, ProviderLogo } from "../shared/ProviderLogos";
import { pendingInputHeaderLabel, providerDisplayLabel } from "../../../shared/pendingInputLabels";
import {
  describeUserMessageStatus,
  type UserMessageStatus,
  type UserMessageStatusTone,
} from "../../../shared/chatUserMessageStatus";
import { formatLegacyProviderRetryActivityDetail } from "../../../shared/providerRetryPresentation";
import { logRendererDebugEvent } from "../../lib/debugLog";
import { isHostResumedNoticeEvent, isHostSleepNoticeEvent } from "../../../shared/hostSleepNotice";
import { isClaudeContextCategoryKind } from "../../../shared/claudeContextUsage";
import {
  ChatToolActivityDetails,
  ChatTurnWorkSummary,
  countChatTurnChangedFiles,
  dedupeChatToolActivityEntries,
} from "./ChatWorkLogBlock";
import { ChatStatusGlyph } from "./chatStatusVisuals";
import { ChatComputerUseActionRun } from "./ChatComputerUseActions";
import {
  arrangeComputerUseRuns,
  collectComputerUseActions,
  computerUseSummaryForEntry,
  estimateComputerUseRunHeight,
  hasComputerUseEntries,
} from "./chatComputerUseRows";
import {
  applyChatTranscriptTurnFolds,
  buildTranscriptEventRowKeys,
  collapseChatTranscriptEvents,
  collapseChatTranscriptEventsIncrementalWithContext,
  countVisibleRowsAppendedSince,
  deriveChatTranscriptTurnFolds,
  deriveWebSearchResultDisplay,
  formatDoneTurnTokenLine,
  formatStructuredValue,
  filterVisibleTranscriptRows,
  readToolFailureText,
  groupChatTranscriptRows,
  groupSubagentCardGrids,
  mergeAdjacentActivityBundleRows,
  readRecord,
  readTurnEndSnapshots,
  sameTurnFolds,
  summarizeDiffStats,
  summarizeInlineText,
  summarizeTurnDetails,
  isTaskListRowKey,
  subagentCardGridColumns,
  subagentCardGridKeyByMemberKey,
  subagentCardKeyForLifecycleEvent,
  type BackgroundJobGroupRenderEvent,
  type BackgroundJobLineRenderEvent,
  type ChatActivityBundleEvent,
  type ChatActivityBundleItem,
  type CollapseTranscriptResult,
  type ScheduledWakeDividerRenderEvent,
  type SpawnWakeDividerRenderEvent,
  type SubagentCardGridEvent,
  type SubagentResultCardRenderEvent,
  type SubagentSpawnAnchorRenderEvent,
  type SubagentStoppedGroupEvent,
  type TaskListRenderEvent,
  type TurnDetailsRenderEvent,
  type TurnFoldRenderEvent,
  type ChatTranscriptGroupedEnvelope as TranscriptGroupedEnvelope,
  type ChatTranscriptRenderEnvelope as TranscriptRenderEnvelope,
  type ChatWorkLogEntry,
  type RenderReasoningEvent,
} from "./chatTranscriptRows";
import {
  ThinkingPreview,
  ThoughtBlock,
  deriveLiveThinkingRowKey,
  liveToolRowsFollowThought,
  useSteadyLiveThinkingKey,
  formatThinkingElapsed,
} from "./ThinkingPreview";
import { renderSubagentTimelineRow, type SpawnedChatProviderProps } from "./chatSubagentTimelineRenderer";
import { WorkflowScriptRow } from "./WorkflowScriptRow";
import type { WorkflowScriptRenderEvent } from "./chatTranscriptRows";
import { SUBAGENT_RUN_HEADER_MIN } from "./SubagentActivityCards";
import { workflowRunShape } from "./SubagentWorkflowRunView";
import { PrWatchWakeLine } from "./PrWatchWakeLine";
import { AdeCard } from "./AdeCard";
import { LaneSetupTranscriptCard } from "./launch/LaneSetupCard";
import { CloudTierRequestCard } from "../cloudLane/CloudLaneChatCards";
import { CLOUD_TIER_REQUEST_CARD_VARIANT } from "../../../shared/cloudTierRequest";
import { SPONSORED_PICK_CARD_VARIANT } from "../../../shared/sponsoredPick";
import { SponsoredPickCard } from "./sponsored/SponsoredPickCard";
import { navigateToSpawnedChat } from "./spawnNavigation";
import { spawnCompletionNoticeOf, type SpawnCompletionSibling } from "./spawnCompletionLines";
import { isQuietNoticeEvent, type QuietNoticeSibling, type SystemNoticeEvent } from "./quietNoticeLines";
import { QUIET_LINE_ICON_CLASS, QUIET_LINE_TEXT_CLASS } from "./quietLineStyle";
import { quietNoticeIcon } from "./quietNoticeIcon";
import { ChatUserMinimap } from "./ChatUserMinimap";
import { promptHistoryEventKey } from "./chatPromptHistory";
import { buildDrawnRowKeyIndex, resolveDrawnRowKey } from "./chatDrawnRowIndex";
import { AgentCliAuthCard, type AgentCliAuthCardInfo } from "./AgentCliAuthCard";
import { ProviderSignInReceipt } from "./ProviderSignInCard";
import { ChatContinuityRecoveryCard } from "./ChatContinuityRecoveryCard";
import { VoiceSessionCard } from "./VoiceSessionCard";
import { TurnFailureLine } from "./TurnFailureLine";
import { adeFreeModelsRefusalOf, adeFreeModelsRefusalPresentation } from "./adeFreeModelsRefusal";
import { askAdeFreeModelsUnlock } from "../shared/ModelPicker/AdeFreeModelsUnlockDialog";
import { classifyProviderFailure, foldTurnFailureRows } from "./turnFailureRows";
import {
  isUsageLimitTurn,
  usageLimitTurnFooterLabel,
} from "../../../shared/usageLimitResumePresentation";
import { chatErrorKindFromCategory, presentChatFailure, presentDiskFullRefusal, readChatErrorPresentation } from "../../../shared/chatErrorPresentation";
import {
  CHAT_TIMELINE_ROW_GAP_PX,
  collectUserMessageMinimapSourceEntries,
  computeActiveFullUserOrdinal,
  computeRowStartOffsets,
  computeScrollTopForRow,
  placeMinimapEntriesOnVisibleRows,
  resolveRowAnchorAtScrollTop,
  isReaderAuthoredMessage,
  type ChatUserMinimapSourceEntry,
} from "./chatUserMinimap.logic";
import { buildLegacyPendingInputFromApprovalEvent } from "./pendingInput";
import { readPendingInputRequest } from "../../../shared/pendingInputRequest";
import { AnsweredQuestionReceipt, OpenQuestionReceipt } from "./QuestionReceipts";
import { ProjectSecretRequestReceipt } from "./ProjectSecretCard";
import { IntegrationConnectReceipt } from "./IntegrationConnectCard";
import { CloudLaneApprovalReceipt } from "./CloudLaneApprovalCard";
import { ComposioConnectReceipt, ConnectionApprovalReceipt } from "./ConnectionApprovalCard";
import { McpServerRequestReceipt } from "./LazyMcpServerCard";
import { MachineRemovalReceipt } from "./MachineRemovalCard";
import { readNativeInputCard } from "../../../shared/nativeInputCards";
import { PasswordLoginRequestReceipt } from "./PasswordLoginCard";
import { isQuestionKind } from "../../../shared/pendingInputAnswers";
import { CodexPlanCard } from "./codex/CodexPlanCard";
import { ChatTaskListCard } from "./ChatTaskListCard";
import { GeneratedMediaCard } from "./GeneratedMediaCard";
import { CodexImageViewLine } from "./codex/CodexImageViewLine";
import { ContextCompactDivider } from "./ContextCompactDivider";
import { contextCompactMergeKey, isManualCompactCommand, providerSupportsManualCompact } from "../../../shared/contextCompaction";
import { terminalReasonLabel, formatTimedOutAfter, formatGrepTotalsPrefix } from "./chatEventDisplay";
import { peekPendingSessionAnchor, takePendingSessionAnchor } from "../terminals/pendingSessionAnchors";
import { ChatTurnFileChangesPanel, aggregateFiles } from "./ChatFileChangesPanel";
import { formatTurnFoldHead, formatTurnFoldJobCount, formatTurnFoldLabel } from "../../../shared/chatTurnFold";
import { pluralCount } from "../../../shared/formatting";
import { sameKeyList, sameMapContents, sameSetContents, useLatestCallback, useStableIdentity } from "../../lib/stableIdentity";
import {
  deriveAgentSetupWait,
  getEventTurnId,
  useTranscriptPresentation,
} from "./chatTranscriptPresentation";
import {
  calculateVirtualWindowAnchoredToEnd,
  calculateVirtualWindowFromOffsets,
  CHAT_TRANSCRIPT_FIRST_PAINT_OVERSCAN,
  CHAT_TRANSCRIPT_OVERSCAN,
  reconcileMeasuredScrollTop,
  resolveAnchoredChatRowIndex,
  shouldAbsorbProgrammaticScrollEvent,
  shouldKeepPinnedThroughViewportShrink,
  shouldStickToBottomAfterScroll,
  STICK_RESUME_THRESHOLD_PX,
  USER_SCROLL_UP_REPIN_HOLD_MS,
} from "./chatListScrollAnchoring";
import { BackgroundJobRunRow } from "./BackgroundJobRunRow";
import { ThinkingIndicator, type DaexActivityKind } from "../ui/ThinkingIndicator";
import { ScheduledWorkChips, ScheduledWorkLine, WakeChainChip, WakeChainRow } from "./ScheduledWorkLine";
import { SCHEDULED_WORK_PENDING_STATUSES } from "../../../shared/chatScheduledWork";
import { applyWakeChains, foldIdsByHiddenRowKey, foldScheduledWorkRows, insertNewSinceDivider, moveScheduledWorkToTurnEnds } from "./chatScheduledWorkRows";
import { useWakeLoopFolds } from "./useWakeLoopFolds";

export { deriveTranscriptToolActivity, deriveTurnStartedAtMs, stabilizeTranscriptToolActivity } from "./chatTranscriptPresentation";
export { sameKeyList, sameMapContents, sameSetContents } from "../../lib/stableIdentity";

const warnedDuplicateRowKeys = new Set<string>();

/** Dev-only: the virtualizer keys rows by `row.key`, so a duplicate renders ghost rows. */
function warnOnDuplicateRowKeys(keys: readonly string[]): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key) && !warnedDuplicateRowKeys.has(key)) {
      warnedDuplicateRowKeys.add(key);
      console.warn(`[chat] duplicate transcript row key: ${key}`);
    }
    seen.add(key);
  }
}
export {
  calculateVirtualWindowAnchoredToEnd,
  calculateVirtualWindowFromOffsets,
  findAnchoredChatEventIndex,
  reconcileMeasuredScrollTop,
  resolveAnchoredChatRowIndex,
  shouldAbsorbProgrammaticScrollEvent,
  shouldKeepPinnedThroughViewportShrink,
  shouldStickToBottomAfterScroll,
} from "./chatListScrollAnchoring";
import {
  backgroundJobGroupKeyByMemberKey as deriveBackgroundJobGroupKeyByMemberKey,
  collectTurnEndLiveRowKeys,
  groupBackgroundJobRuns,
} from "./chatBackgroundJobRuns";
import {
  collectMergedThoughtRows,
  interruptReceiptIdentity,
  mergeAdjacentThoughtRows,
  thoughtRunKeyByMemberKey,
  transcriptEventDrawsNothing,
  type TranscriptRowDrawContext,
  thoughtDurationSeconds,
} from "./chatThoughtRuns";
import { ChatProofCount } from "./chatCardPrimitives";
import { proofDrawerFocus, type ProofDrawerFocus } from "../../../shared/proofDrawerModel";
import { useChatComposerOverlayInset } from "./chatComposerOverlayInset";
import { ChatJumpToLatestPill } from "./ChatJumpToLatestPill";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { parseMessageAuthor } from "../../../shared/messageAuthor";
import { withChatPin } from "./chatMachinePin";
import { CtoFreshContextDivider, CtoToolChips } from "./cto/CtoToolChips";
import { CtoLearnedRow } from "./cto/CtoLearnedRow";
import { CtoWorkingLine } from "./cto/CtoWorkingLine";
import { CtoSpawnRows } from "./cto/CtoSpawnRows";
import { ctoTranscriptRows } from "./cto/ctoSpawnRules";
import {
  deriveCtoStallNudgeOutcomes,
  deriveCtoTurnTrackedSpawns,
  drawsCtoChips,
  keepCtoChipRowsVisible,
  type CtoTrackedChatInfo,
} from "./cto/ctoToolWords";
import { SponsoredInlineOutlet } from "./sponsored/sponsoredOutlets";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { normalizeBotLook } from "../../../shared/botRegistry";
import { isBotId } from "../../../shared/types/bots";
import { useBot } from "../../state/botsStore";
import { BotAvatar } from "../bots/avatar/BotAvatar";
import { newClientSendId } from "../../../shared/adeCloud/chatQueue";
import { noteCloudAdsSentInChat } from "../../state/cloudAdsSent";

/**
 * A line that opens a scene fence, as `chatScene.ts`'s scanner reads one: up to
 * three spaces, ``` or ~~~, and the scene language as the info string's first
 * token (more info may follow; CRLF endings count). See
 * `activeTurnReplyWritesScene`.
 */
const SCENE_FENCE_OPENER = new RegExp(`(?:^|\n) {0,3}(?:\`{3,}|~{3,})${SCENE_FENCE_LANGUAGE}(?=\\s|$)`, "i");

/** Stable empty array so a proof-free turn never re-renders the divider. */
const EMPTY_PROOF_ARTIFACTS: ComputerUseArtifactView[] = [];
const EMPTY_PROOF_IDS: ReadonlySet<string> = new Set();
const EMPTY_STRING_SET = new Set<string>();

/** The drawer narrowed to one turn's proof, for its "N proof filed" link. */
function turnProofFocus(artifacts: readonly ComputerUseArtifactView[]): ProofDrawerFocus {
  return proofDrawerFocus("This turn", artifacts);
}

/** Cited proof ids in one turn's answer text; cheap for a turn with none. */
function turnCitedProofIds(text: string): string[] {
  if (!text.includes("ade-proof") && !text.includes(PROOF_COMPARE_FENCE_LANGUAGE)) return [];
  return citedProofArtifactIds(text);
}
/**
 * The object last handed to a row for `key`, while its fields hold the same
 * values; else `next`, remembered. Keeps a memoized row's object props equal
 * across list renders that rebuild them.
 */
function stableRowProp<T extends Record<string, string | number | boolean>>(cache: Map<string, T>, key: string, next: T): T {
  const previous = cache.get(key);
  if (previous) {
    let same = true;
    for (const field in next) {
      if (previous[field] !== next[field]) {
        same = false;
        break;
      }
    }
    if (same) return previous;
  }
  // Bounded: a row key that leaves the window is dropped with the oldest.
  if (cache.size >= 2_000) cache.delete(cache.keys().next().value as string);
  cache.set(key, next);
  return next;
}

const EMPTY_WORK_LOG_ENTRIES: ChatWorkLogEntry[] = [];

const NAVIGATION_SURFACES = new Set(["work", "lanes", "cto"]);

type PendingInputResolution = Extract<AgentChatEvent, { type: "pending_input_resolved" }>["resolution"];
type CodexTurnStalledEvent = Extract<AgentChatEvent, { type: "codex_turn_stalled" }>;
type CodexTurnRecoveryEvent = Extract<
  AgentChatEvent,
  { type: "codex_turn_recovery" | "turn_recovery" }
>;
type UserMessageEvent = Extract<AgentChatEvent, { type: "user_message" }>;

/**
 * The Codex "a reset credit is banked" notice, with the way to spend it.
 *
 * The button is offered only when this host can actually spend a credit — the
 * hosted web client and older preloads do not expose the bridge — because a
 * control that always fails is worse than a notice that only informs. A reset
 * is scarce and spending it is final, so the button asks first, like the
 * usage panel. The outcome replaces the buttons rather than sitting beside
 * them: the credit is gone either way, and a live button invites a second spend.
 */
function ResetCreditNoticeRow({
  message,
  accountId,
  className,
  icon,
  chipLabel,
}: {
  message: string;
  accountId: string | null;
  className?: string;
  icon: React.ReactNode;
  chipLabel: string;
}) {
  const [spending, setSpending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  // The credit belongs to the account on the chat's machine, which is not
  // always the machine the tab is bound to.
  const { pin } = useChatRuntimeScope();
  const consume = window.ade?.usage?.consumeResetCredit;
  const canSpend = Boolean(accountId) && isAdeAvailable(consume) && !outcome;
  const spend = useCallback(async () => {
    if (!accountId) return;
    const call = window.ade?.usage?.consumeResetCredit;
    if (!isAdeAvailable(call)) return;
    setSpending(true);
    try {
      setOutcome(resetCreditOutcomeText(await call({ accountId, kind: "full" }, pin), "full"));
    } catch (error) {
      // The host logs its own failures; this catches a bridge or IPC throw.
      captureError(error, {
        tags: { action: "usage.consumeResetCredit" },
        fingerprint: ["usage.reset_spend.bridge_failed"],
        level: "warning",
        handled: true,
      });
      setOutcome(RESET_CREDIT_OUTCOME_TEXT.failure);
    } finally {
      setSpending(false);
      setConfirming(false);
    }
  }, [accountId, pin]);
  const chipButton = "rounded border border-border/30 px-1.5 py-[1px] text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/70 hover:bg-fg/[0.06] disabled:opacity-50";
  return (
    <div className={cn(
      "inline-flex max-w-[var(--chat-content-width,52rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)]",
      className,
    )}>
      {icon}
      <span className="text-[length:calc(var(--chat-font-size)*9/14)] font-medium">{chipLabel}</span>
      <span className="text-fg/55">{message}</span>
      {canSpend && !confirming ? (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          data-testid="reset-credit-use"
          className={chipButton}
        >
          Use reset
        </button>
      ) : null}
      {canSpend && confirming ? (
        <span
          role="group"
          aria-label={`Use ${resetKindSpoken("full")} now?`}
          className="inline-flex flex-wrap items-center gap-x-2 gap-y-1"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !spending) {
              event.stopPropagation();
              setConfirming(false);
            }
          }}
        >
          <span className="text-fg/70">Use {resetKindSpoken("full")} now? {resetKindEffect("full")}</span>
          {/* Focus starts on "Save for later", so a stray Enter keeps the reset. */}
          <button type="button" autoFocus disabled={spending} onClick={() => setConfirming(false)} className={chipButton}>
            Save for later
          </button>
          <button type="button" disabled={spending} onClick={() => { void spend(); }} className={chipButton}>
            {spending ? "Using…" : "Use now"}
          </button>
        </span>
      ) : null}
      {outcome ? (
        <span className="text-fg/42">{outcome}</span>
      ) : null}
    </div>
  );
}

/**
 * Claude held a chat back to Accept edits because ADE runs as root on its
 * machine. The person can allow Full access there, once, for the machine; the
 * call goes to the chat's machine.
 */
function RootFullAccessNoticeRow({
  message,
  className,
  icon,
  chipLabel,
}: {
  message: string;
  className?: string;
  icon: React.ReactNode;
  chipLabel: string;
}) {
  const { pin } = useChatRuntimeScope();
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const canAllow = typeof window.ade?.agentChat?.setRootFullAccess === "function" && !allowed;
  const allow = useCallback(async () => {
    setBusy(true);
    try {
      setAllowed(await confirmRootFullAccess(pin));
    } finally {
      setBusy(false);
    }
  }, [pin]);
  return (
    <div className={cn(
      "inline-flex max-w-[var(--chat-content-width,52rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)]",
      className,
    )}>
      {icon}
      <span className="text-[length:calc(var(--chat-font-size)*9/14)] font-medium">{chipLabel}</span>
      <span className="text-fg/55">{message}</span>
      {canAllow ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => { void allow(); }}
          className="rounded border border-border/30 px-1.5 py-[1px] text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/70 hover:bg-fg/[0.06] disabled:opacity-50"
        >
          Allow on this machine
        </button>
      ) : null}
      {allowed ? <span className="text-fg/42">Allowed. The next message runs with Full access.</span> : null}
    </div>
  );
}

/**
 * A subagent's question answered after the subagent was gone (ADE restarted).
 * The answer was not sent anywhere; this row offers to send it to the main
 * agent, and only that click sends it. The send goes to this chat's machine.
 */
function SubagentAnswerUnsentNoticeRow({
  message,
  answerText,
  alreadySent,
  sessionId,
}: {
  message: string;
  answerText: string | null;
  /** The transcript already holds this answer as a message to the main agent. */
  alreadySent: boolean;
  sessionId: string | null | undefined;
}) {
  const { pin } = useChatRuntimeScope();
  const [sendState, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const state = alreadySent ? "sent" : sendState;
  const send = useCallback(async () => {
    const call = window.ade?.agentChat?.send;
    if (!sessionId || !answerText || !isAdeAvailable(call)) return;
    setState("sending");
    try {
      const clientSendId = newClientSendId();
      await withChatPin(pin, (chatPin) => call({ sessionId, text: answerText, clientSendId }, chatPin));
      noteCloudAdsSentInChat(pin, sessionId, clientSendId);
      setState("sent");
    } catch {
      setState("failed");
    }
  }, [answerText, pin, sessionId]);
  return (
    <div className="inline-flex max-w-[var(--chat-content-width,52rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/15 bg-surface-raised/20 px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/60">
      <span className="min-w-0">{message}</span>
      {answerText && sessionId && state !== "sent" ? (
        <button
          type="button"
          disabled={state === "sending"}
          onClick={() => { void send(); }}
          data-testid="subagent-answer-send-to-main"
          className="rounded border border-border/30 px-1.5 py-[1px] text-[length:calc(var(--chat-font-size)*9.5/14)] font-medium text-fg/75 hover:bg-fg/[0.06] disabled:opacity-50"
        >
          Send my answer to the main agent
        </button>
      ) : null}
      {state === "sent" ? <span className="text-fg/42">Sent to the main agent.</span> : null}
      {state === "failed" ? <span className="text-amber-200/70">Could not send it. Try again.</span> : null}
    </div>
  );
}

function quietTurnCardIsOwnSession(event: CodexTurnStalledEvent, sessionId: string | null | undefined): boolean {
  const source = event.sourceSessionId?.trim();
  return !source || source === sessionId?.trim();
}

function QuietTurnCard({
  event,
  sessionId,
  turnEnded,
  onRecover,
}: {
  event: CodexTurnStalledEvent;
  sessionId: string | null | undefined;
  /** The turn this card is about is over: its recovery actions no longer apply. */
  turnEnded: boolean;
  onRecover?: (args: AgentChatRecoverCodexTurnArgs) => Promise<AgentChatRecoverCodexTurnResult>;
}) {
  const [pendingAction, setPendingAction] = useState<AgentChatRecoverCodexTurnArgs["action"] | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const targetSessionId = event.sourceSessionId?.trim() || sessionId?.trim() || "";
  // One card for every provider (`turn_health`); a legacy Codex event names none.
  const name = providerDisplayLabel(event.provider ?? "codex", "The agent");
  const optionLabels: Record<AgentChatRecoverCodexTurnArgs["action"], string> = {
    wait: "Keep waiting",
    steer: "Send nudge",
    interrupt_retry_same_thread: "Retry same server",
    restart_resume_thread: `Restart ${name}`,
  };
  const resultLabels = useMemo<Record<AgentChatRecoverCodexTurnResult["status"], string>>(() => ({
    waiting: `Waiting for ${name}…`,
    nudged: "Status nudge sent.",
    retrying: "Retry started in this thread.",
    resumed: `${name} restarted and picked up your last request.`,
  }), [name]);
  const recoveryOptions = event.recoveryOptions ?? [
    "restart_resume_thread",
    "wait",
    "steer",
    "interrupt_retry_same_thread",
  ];
  const primaryOptions = (["restart_resume_thread", "wait"] as const)
    .filter((option) => recoveryOptions.includes(option));
  const secondaryOptions = (["steer", "interrupt_retry_same_thread"] as const)
    .filter((option) => recoveryOptions.includes(option));
  const title = event.reason === "waiting_on_approval"
    ? `${name} is waiting for approval`
    : event.reason === "waiting_on_input"
      ? `${name} is waiting for your input`
      : event.reason === "no_progress"
        ? `${name} has gone quiet`
        : `${name} is slow to answer`;
  const timing = (() => {
    const detectedAt = event.detectedAt ? Date.parse(event.detectedAt) : Number.NaN;
    const turnStartedAt = event.turnStartedAt ? Date.parse(event.turnStartedAt) : Number.NaN;
    const lastProgressAt = event.lastProgressAt ? Date.parse(event.lastProgressAt) : Number.NaN;
    const parts: string[] = [];
    if (Number.isFinite(detectedAt) && Number.isFinite(turnStartedAt) && detectedAt > turnStartedAt) {
      parts.push(`Elapsed ${formatTurnDuration(detectedAt - turnStartedAt)}`);
    }
    if (Number.isFinite(detectedAt) && Number.isFinite(lastProgressAt) && detectedAt > lastProgressAt) {
      parts.push(`inactive ${formatTurnDuration(detectedAt - lastProgressAt)}`);
    }
    return parts.join(" · ");
  })();

  const actionsDisabled = !targetSessionId || !onRecover || pendingAction != null || turnEnded;
  const recover = useCallback(async (action: AgentChatRecoverCodexTurnArgs["action"]) => {
    if (!targetSessionId || !onRecover || pendingAction || turnEnded) return;
    setPendingAction(action);
    setErrorMessage(null);
    setResultMessage(null);
    try {
      const result = await onRecover({ sessionId: targetSessionId, turnId: event.turnId, action });
      setResultMessage(resultLabels[result.status]);
    } catch (error) {
      setErrorMessage(plainErrorText(error, `${BRAND.NAME} couldn't recover the chat.`));
    } finally {
      setPendingAction(null);
    }
  }, [event.turnId, onRecover, pendingAction, resultLabels, targetSessionId, turnEnded]);

  return (
    <div className="w-fit max-w-[var(--chat-content-width,52rem)] rounded-lg border border-amber-300/16 bg-amber-500/[0.055] px-3 py-2.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-amber-100/78">
      <div className="flex items-center gap-2">
        <Warning size={13} weight="duotone" className="shrink-0 text-amber-200/75" />
        <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-amber-200/55">Recovery</span>
        <span className="min-w-0 truncate">{title}</span>
      </div>
      <div className="mt-1.5 text-[length:calc(var(--chat-font-size)*10.5/14)] leading-relaxed text-amber-50/64">
        {event.message}
      </div>
      {event.automaticRecoveryAttempted ? (
        // Only on cards from older brains, which restarted Codex once on their own.
        <div className="mt-1 text-[length:calc(var(--chat-font-size)*9.5/14)] text-amber-100/48">
          {BRAND.NAME} already tried one automatic restart. It will not restart again without you.
        </div>
      ) : null}
      {timing ? (
        <div className="mt-1 font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-amber-100/42">
          {timing}
        </div>
      ) : null}
      {primaryOptions.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {primaryOptions.map((option) => (
            <button
              key={option}
              type="button"
              disabled={actionsDisabled}
              className={cn(
                "rounded-md border px-2.5 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/45 disabled:pointer-events-none disabled:opacity-45",
                option === "restart_resume_thread"
                  ? "border-amber-200/24 bg-amber-300/[0.14] text-amber-50 hover:border-amber-100/40 hover:bg-amber-300/[0.2]"
                  : "border-amber-200/12 bg-transparent text-amber-100/68 hover:border-amber-200/25 hover:bg-amber-300/[0.08]",
              )}
              onClick={() => void recover(option)}
            >
              {pendingAction === option ? `${optionLabels[option]}…` : optionLabels[option]}
            </button>
          ))}
        </div>
      ) : null}
      {secondaryOptions.length ? (
        <div className="mt-1.5">
          <button
            type="button"
            aria-expanded={moreOpen}
            className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*9.5/14)] text-amber-100/48 transition-colors hover:bg-amber-300/[0.07] hover:text-amber-50/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/45"
            onClick={() => setMoreOpen((open) => !open)}
          >
            More
            {moreOpen ? <CaretDown size={10} weight="bold" /> : <CaretRight size={10} weight="bold" />}
          </button>
          {moreOpen ? (
            <div className="mt-1 flex flex-wrap gap-1.5">
              {secondaryOptions.map((option) => (
                <button
                  key={option}
                  type="button"
                  disabled={actionsDisabled}
                  className="rounded-md border border-amber-200/10 bg-transparent px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*9.5/14)] text-amber-100/55 transition-colors hover:border-amber-200/22 hover:bg-amber-300/[0.07] hover:text-amber-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/45 disabled:pointer-events-none disabled:opacity-45"
                  onClick={() => void recover(option)}
                >
                  {pendingAction === option ? `${optionLabels[option]}…` : optionLabels[option]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {turnEnded && !resultMessage ? (
        <div className="mt-2 text-[length:calc(var(--chat-font-size)*10/14)] text-amber-100/48" role="status">
          This turn ended.
        </div>
      ) : null}
      {resultMessage ? (
        <div className="mt-2 text-[length:calc(var(--chat-font-size)*10/14)] text-emerald-200/70" role="status">
          {resultMessage}
        </div>
      ) : null}
      {errorMessage ? (
        <div className="mt-2 text-[length:calc(var(--chat-font-size)*10/14)] text-red-200/75" role="alert">
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}

function turnRecoveryLabel(event: CodexTurnRecoveryEvent): string {
  if (event.state === "recovered") return "Recovered";
  if (event.state === "failed") return "Recovery failed";
  return "Recovering";
}

/**
 * The turn's ONE "Turn details" row: its diagnostics snapshots and recovery
 * receipt, merged by the collapse pass (`turn_details`). The summary adds the
 * counts up; expanding lists everything.
 */
function TurnDetailsDisclosure({ event }: { event: TurnDetailsRenderEvent }) {
  const { moderationChecks, integrations } = summarizeTurnDetails(event);
  const recovery = event.recovery;
  if (!moderationChecks && !integrations.length && !recovery) return null;
  const summaryParts = [
    moderationChecks ? `${moderationChecks} safety ${moderationChecks === 1 ? "check" : "checks"}` : null,
    integrations.length ? `${integrations.length} optional ${integrations.length === 1 ? "integration warning" : "integration warnings"}` : null,
  ].filter((part): part is string => Boolean(part));
  const recoveryTone = recovery?.state === "failed"
    ? "text-red-300/75"
    : recovery?.state === "recovered"
      ? "text-emerald-300/70"
      : "text-amber-300/75";
  return (
    <InlineDisclosureRow
      summary={(
        <div className="flex min-w-0 items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/42">
          <ShieldCheck size={11} weight="duotone" className="shrink-0 text-fg/36" />
          <span className="shrink-0 font-medium text-fg/52">Turn details</span>
          {recovery ? (
            <span className={cn("inline-flex shrink-0 items-center gap-1", recoveryTone)}>
              {recovery.state === "recovered"
                ? <CheckCircle size={11} weight="duotone" className="shrink-0" aria-hidden />
                : <Warning size={11} weight="duotone" className="shrink-0" aria-hidden />}
              {turnRecoveryLabel(recovery)}
            </span>
          ) : null}
          {summaryParts.length ? <span className="min-w-0 truncate">{summaryParts.join(" · ")}</span> : null}
          {recovery && !summaryParts.length ? <span className="min-w-0 truncate">{recovery.message}</span> : null}
        </div>
      )}
    >
      <div className="space-y-2 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-relaxed text-fg/58">
        {recovery ? (
          <div>
            <span className={cn("font-medium", recoveryTone)}>{turnRecoveryLabel(recovery)}</span>
            <span className="text-fg/58"> · {recovery.message}</span>
            {recovery.automatic ? <span className="text-fg/42"> · automatic</span> : null}
          </div>
        ) : null}
        {moderationChecks ? (
          <div>Safety checks recorded: {moderationChecks}.</div>
        ) : null}
        {integrations.length ? (
          <div>
            <div className="font-medium text-fg/68">Optional integrations unavailable</div>
            <ul className="mt-1 space-y-1">
              {integrations.map((integration) => (
                <li key={integration.integration}>
                  <span className="text-fg/70">{integration.integration}</span>
                  {integration.message ? <span className="text-fg/42"> · {integration.message}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </InlineDisclosureRow>
  );
}

function formatDiffCounts(fileCount: number, additions: number, deletions: number): string {
  const fileLabel = fileCount === 1 ? "file" : "files";
  return `${fileCount} ${fileLabel} +${additions} -${deletions}`;
}

function TurnDiffSummaryFallback({
  turnSummary,
  threadSummaries,
}: {
  turnSummary: TurnDiffSummary;
  threadSummaries: TurnDiffSummary[];
}) {
  const thread = threadSummaries.length > 0 ? threadSummaries : [turnSummary];
  const turnFiles = aggregateFiles([turnSummary]);
  if (turnFiles.length === 0) return null;
  const threadFiles = aggregateFiles(thread);
  const turnAdditions = turnFiles.reduce((sum, file) => sum + file.additions, 0);
  const turnDeletions = turnFiles.reduce((sum, file) => sum + file.deletions, 0);
  const threadAdditions = threadFiles.reduce((sum, file) => sum + file.additions, 0);
  const threadDeletions = threadFiles.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <div className="my-2 w-full max-w-full rounded-lg border border-fg/10 bg-fg/[0.035] px-3 py-2 font-sans text-[length:calc(var(--chat-font-size)*12/14)] text-fg/70">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-semibold text-fg/85">
          <FileCode size={13} weight="bold" aria-hidden />
          Files changed
        </span>
        <span>This turn: {formatDiffCounts(turnFiles.length, turnAdditions, turnDeletions)}</span>
        <span>Full thread: {formatDiffCounts(threadFiles.length, threadAdditions, threadDeletions)}</span>
      </div>
    </div>
  );
}

function readOperatorNavigationSuggestion(value: unknown): OperatorNavigationSuggestion | null {
  const record = readRecord(value);
  if (!record) return null;
  const surface = typeof record.surface === "string" ? record.surface : "";
  const href = typeof record.href === "string" ? record.href : "";
  const label = typeof record.label === "string" ? record.label : "";
  if (!NAVIGATION_SURFACES.has(surface) || !href.trim() || !label.trim()) return null;
  const result: OperatorNavigationSuggestion = { surface: surface as OperatorNavigationSuggestion["surface"], href, label };
  if (typeof record.laneId === "string") result.laneId = record.laneId;
  if (typeof record.sessionId === "string") result.sessionId = record.sessionId;
  return result;
}

function readNavigationSuggestions(value: unknown): OperatorNavigationSuggestion[] {
  const record = readRecord(value);
  if (!record) return [];
  const suggestions: OperatorNavigationSuggestion[] = [];
  const navigationSuggestions = Array.isArray(record.navigationSuggestions)
    ? record.navigationSuggestions
    : [];
  for (const candidate of navigationSuggestions) {
    const parsed = readOperatorNavigationSuggestion(candidate);
    if (parsed) suggestions.push(parsed);
  }
  if (suggestions.length > 0) return suggestions;
  const fallback = readOperatorNavigationSuggestion(record.navigation);
  return fallback ? [fallback] : [];
}

function summarizeStructuredValue(value: unknown, maxChars = 160): string {
  const text = formatStructuredValue(value).replace(/\s+/g, " ").trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

/**
 * Envelopes seeded into a forked chat as pre-fork history carry this origin so
 * the transcript can draw a single "forked from here" divider between the
 * transported history and the first live event.
 */
const FORK_HISTORY_PROVIDER_ORIGIN = "handoff_fork";

function isForkHistoryEnvelope(envelope: AgentChatEventEnvelope): boolean {
  return envelope.provenance?.providerOrigin === FORK_HISTORY_PROVIDER_ORIGIN;
}

/**
 * Locates the single grouped-row key that should carry the fork-history divider:
 * the first live (non-fork) row that follows at least one seeded fork-history
 * envelope. Reconstructs candidate row keys the same way {@link collapseChatTranscriptEvents}
 * assigns them ({@link buildTranscriptEventRowKeys}) and returns the first that
 * survived collapse, so the divider stays pinned to a real, measured row under
 * virtualization.
 */
export function computeForkHistoryDividerRowKey(
  events: readonly AgentChatEventEnvelope[],
  groupedRowKeys: readonly string[],
): string | null {
  let boundary = -1;
  for (let index = 0; index < events.length; index += 1) {
    if (!isForkHistoryEnvelope(events[index]!)) {
      boundary = index;
      break;
    }
  }
  // boundary <= 0 means either no live events, or no fork history preceding them.
  if (boundary <= 0) return null;
  const keySet = new Set(groupedRowKeys);
  const eventRowKeys = buildTranscriptEventRowKeys(events);
  for (let index = boundary; index < events.length; index += 1) {
    const candidate = eventRowKeys[index]!;
    if (keySet.has(candidate)) return candidate;
  }
  return null;
}

export type AssistantTurnCopyInfo = {
  text: string;
  lastTextEventKey: string;
  textEventCount: number;
};

function appendAssistantTurnCopyRow(
  result: Map<string, AssistantTurnCopyInfo>,
  row: TranscriptRenderEnvelope,
): void {
  if (row.event.type !== "text") return;
  const turnId = getEventTurnId(row.event);
  if (!turnId) return;
  const existing = result.get(turnId);
  result.set(turnId, {
    text: existing ? `${existing.text}\n\n${row.event.text}` : row.event.text,
    lastTextEventKey: row.key,
    textEventCount: (existing?.textEventCount ?? 0) + 1,
  });
}

function deriveAssistantTurnCopyMaps(
  rows: readonly TranscriptRenderEnvelope[],
  excludedRowKeys: ReadonlySet<string>,
): { allText: Map<string, AssistantTurnCopyInfo>; visibleText: Map<string, AssistantTurnCopyInfo> } {
  const allText = new Map<string, AssistantTurnCopyInfo>();
  const visibleText = new Map<string, AssistantTurnCopyInfo>();
  for (const row of rows) {
    if (row.event.type !== "text") continue;
    appendAssistantTurnCopyRow(allText, row);
    if (!excludedRowKeys.has(row.key)) appendAssistantTurnCopyRow(visibleText, row);
  }
  return { allText, visibleText };
}

export function deriveAssistantTurnCopyMap(
  rows: readonly TranscriptRenderEnvelope[],
): Map<string, AssistantTurnCopyInfo> {
  const result = new Map<string, AssistantTurnCopyInfo>();
  for (const row of rows) appendAssistantTurnCopyRow(result, row);
  return result;
}

function basenamePathLabel(value: string): string {
  const normalized = normalizePath(value);
  const basename = normalized.split("/").pop()?.trim();
  if (!basename?.length) return normalized;
  if (/^[A-Za-z]:$/.test(basename)) return `${basename}/`;
  return basename;
}

function dirnamePathLabel(value: string): string | null {
  const normalized = normalizePath(value);
  const basename = basenamePathLabel(normalized);
  if (basename === normalized) return null;
  const suffix = `/${basename}`;
  if (!normalized.endsWith(suffix)) return null;
  const dirname = normalized.slice(0, -suffix.length);
  return dirname.length ? normalizePath(dirname) : null;
}

function formatFileAction(kind: Extract<AgentChatEvent, { type: "file_change" }>["kind"]): string {
  switch (kind) {
    case "create":
      return "Created";
    case "delete":
      return "Deleted";
    default:
      return "Edited";
  }
}

function approvalToneClass(state: PendingInputResolution | null): string {
  if (state === "accepted") return "text-emerald-300/70";
  if (state === "declined") return "text-red-300/70";
  return "text-fg/45";
}

function doneStatusToneClass(status: Extract<AgentChatEvent, { type: "done" }>["status"]): string {
  // Text-only tones — no band/box. Interrupted/failed read as a calm tinted line.
  if (status === "completed") return "text-fg/45";
  if (status === "failed") return "text-red-300/80";
  return "text-amber-300/85";
}

function completionReportToneClass(status: AgentChatCompletionStatus): string {
  if (status === "completed") return "border-emerald-400/15 bg-emerald-400/[0.05] text-emerald-200";
  if (status === "blocked") return "border-red-500/15 bg-red-500/[0.05] text-red-200";
  return "border-amber-500/15 bg-amber-500/[0.05] text-amber-200";
}

function turnStatusToneClass(args: { isFailure: boolean; isInterrupted: boolean }): string {
  if (args.isFailure) return "border-red-500/14 bg-red-500/[0.05] text-red-300";
  if (args.isInterrupted) return "border-amber-500/14 bg-amber-500/[0.05] text-amber-300";
  return "border-border/14 bg-surface-recessed/70 text-muted-fg/55";
}

function approvalWaitingLabel(args: {
  isPlanApproval: boolean;
  isAskUser: boolean;
  isPermissionRequest: boolean;
}): string {
  if (args.isPlanApproval) return "Presenting plan for approval";
  if (args.isAskUser) return "Waiting for input";
  if (args.isPermissionRequest) return "Permission request";
  return "Approval required";
}

function hasNoticeDetail(detail: string | AgentChatNoticeDetail | undefined): boolean {
  if (detail == null) return false;
  if (typeof detail === "string") return detail.trim().length > 0;
  return Boolean(
    detail.title?.trim()
    || detail.summary?.trim()
    || detail.metrics?.length
    || detail.sections?.length,
  );
}

function renderNoticeDetail(
  detail: string | AgentChatNoticeDetail,
  options?: { quiet?: boolean },
): React.ReactNode {
  // A quiet line's detail is the second level of the row, so it reads a step
  // below the message rather than above it (the card's detail is its content).
  // Its title is skipped: the row's own message already names what happened.
  const quiet = options?.quiet === true;
  const textClass = quiet
    ? "text-[length:calc(var(--chat-font-size)*10.5/14)] leading-relaxed text-fg/50"
    : "text-[length:calc(var(--chat-font-size)*11/14)] leading-relaxed text-fg/60";
  if (typeof detail === "string") {
    return <div className={`whitespace-pre-wrap break-words ${textClass}`}>{detail}</div>;
  }

  // A quiet row's own message already names what happened, so its title is
  // redundant — unless the title is all the detail has, and dropping it would
  // open an empty panel.
  const detailHasBody = Boolean(detail.summary?.trim() || detail.metrics?.length || detail.sections?.length);
  return (
    <div className={`space-y-3 ${textClass}`}>
      {detail.title?.trim() && (!quiet || !detailHasBody) ? <div className="font-medium text-fg/75">{detail.title.trim()}</div> : null}
      {detail.summary?.trim() ? <div className="whitespace-pre-wrap break-words">{detail.summary.trim()}</div> : null}
      {detail.metrics?.length ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {detail.metrics.map((metric) => (
            <div
              key={`${metric.label}:${metric.value}`}
              className="rounded-lg border border-border/12 bg-black/10 px-2.5 py-2 ade-chat-well"
            >
              <div className="text-[length:calc(var(--chat-font-size)*10/14)] uppercase tracking-[0.14em] text-muted-fg/55 ade-chat-well-label">{metric.label}</div>
              <div className={cn("mt-1 text-sm font-medium", metric.tone ? chatChipToneClass(metric.tone) : "text-fg/75")}>
                {metric.value}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {detail.sections?.map((section) => (
        <div key={section.title} className="space-y-1.5">
          <div className="text-[length:calc(var(--chat-font-size)*10/14)] uppercase tracking-[0.14em] text-muted-fg/55 ade-chat-well-label">{section.title}</div>
          <div className="space-y-1.5">
            {section.items.map((item, index) => (
              typeof item === "string" ? (
                <div
                  key={`${section.title}:text:${index}`}
                  className="whitespace-pre-wrap break-words rounded-lg border border-border/12 bg-black/10 px-2.5 py-2 ade-chat-well"
                >
                  {item}
                </div>
              ) : (
                <div
                  key={`${section.title}:${item.label}:${item.value}:${index}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border/12 bg-black/10 px-2.5 py-2 ade-chat-well"
                >
                  <span className="text-muted-fg/60 ade-chat-well-label">{item.label}</span>
                  <span className={cn("text-right font-medium", item.tone ? chatChipToneClass(item.tone) : "text-fg/75")}>
                    {item.value}
                  </span>
                </div>
              )
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function formatContextK(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}M`;
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function formatCompactDuration(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  if (value < 1000) return `${Math.max(1, Math.round(value))}ms`;
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  return `${minutes}m`;
}

const GLASS_CARD_CLASS = CHAT_TRANSCRIPT_GLASS_CARD_CLASS;

const WORK_LOG_CARD_CLASS = CHAT_WORK_LOG_CARD_CLASS;

const RECESSED_BLOCK_CLASS =
  "ade-chat-recessed overflow-auto whitespace-pre-wrap break-words rounded-[10px] px-4 py-3 font-mono text-[length:calc(var(--chat-font-size)*11/14)] leading-[1.6] text-fg/78";

function toolSourceChip(toolName: string): { label: string; tone: ChatSurfaceChipTone } | null {
  if (toolName.startsWith("functions.")) {
    return { label: "Local tool", tone: "muted" };
  }
  if (toolName.startsWith("multi_tool_use.")) {
    return { label: "Parallel", tone: "accent" };
  }
  if (toolName.includes(".")) {
    const namespace = toolName.split(".")[0]?.trim();
    if (namespace) return { label: namespace.replace(/[_-]/g, " "), tone: "muted" };
  }
  return null;
}

const MESSAGE_CARD_STYLE = CHAT_USER_MESSAGE_CARD_STYLE;

const SURFACE_INLINE_CARD_STYLE: React.CSSProperties = {
  borderColor: "color-mix(in srgb, var(--chat-glass-border) 100%, transparent)",
};

const USER_MESSAGE_STATUS_TONE_CLASS: Record<UserMessageStatusTone, string> = {
  muted: "text-fg/42",
  warning: "text-amber-300/80",
  error: "text-amber-300/85",
};

/** The accent hairline that marks where a forked or briefed chat began. */
function ChatOriginDivider({ icon, label, className, testId }: {
  icon: React.ReactNode;
  label: string;
  className: string;
  testId: string;
}) {
  return (
    <div
      className={cn(
        "flex w-full items-center gap-2.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-[color:color-mix(in_srgb,var(--chat-accent)_72%,var(--color-fg))]",
        className,
      )}
      data-testid={testId}
    >
      <span className="h-px flex-1 bg-[color:color-mix(in_srgb,var(--chat-accent)_28%,transparent)]" />
      <span className="inline-flex shrink-0 items-center gap-1.5">
        {icon}
        {label}
      </span>
      <span className="h-px flex-1 bg-[color:color-mix(in_srgb,var(--chat-accent)_28%,transparent)]" />
    </div>
  );
}

function UserMessageStatusGlyph({ icon }: { icon: UserMessageStatus["icon"] }) {
  const glyphClass = "shrink-0 opacity-85";
  if (icon === "clock") return <Clock size={11} weight="bold" className={glyphClass} aria-hidden />;
  if (icon === "warning") return <Warning size={11} weight="bold" className={glyphClass} aria-hidden />;
  if (icon === "microphone") return <Microphone size={11} weight="bold" className={glyphClass} aria-hidden />;
  return <SteeringWheel size={11} weight="bold" className={glyphClass} aria-hidden />;
}

/**
 * Small muted line under a user bubble, right-aligned with it. Lives outside
 * the bubble so it never collides with the bubble's hover actions.
 */
function UserMessageStatusLine({
  status,
  label,
  tone,
}: {
  status: UserMessageStatus;
  /** Replaces the status label (a resolved unprocessed steer). */
  label?: string;
  tone?: UserMessageStatusTone;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 max-w-full items-center justify-end gap-1 px-1 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-4",
        USER_MESSAGE_STATUS_TONE_CLASS[tone ?? status.tone],
      )}
      data-testid="user-message-status"
      data-status-kind={status.kind}
    >
      <UserMessageStatusGlyph icon={status.icon} />
      <span className="truncate" title={status.title}>{label ?? status.label}</span>
    </div>
  );
}

function UserMessageStatusRow({
  event,
  onRunUnprocessedMessage,
  onEditUnprocessedMessage,
  onDismissUnprocessedMessage,
  quiet = false,
}: {
  event: UserMessageEvent;
  onRunUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  onEditUnprocessedMessage?: (event: UserMessageEvent) => void;
  onDismissUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  /** The CTO answers mid-task input itself: show only a send that went wrong. */
  quiet?: boolean;
}) {
  const status = describeUserMessageStatus(event);
  if (!status) return null;
  if (quiet && status.tone === "muted" && status.kind !== "steer_unprocessed") return null;
  return (
    <div className="mt-1 flex min-w-0 max-w-[82%] flex-col items-end" data-testid="user-message-status-row">
      {status.kind === "steer_unprocessed" ? (
        <UnprocessedMessageAction
          event={event}
          status={status}
          onRun={onRunUnprocessedMessage}
          onEdit={onEditUnprocessedMessage}
          onDismiss={onDismissUnprocessedMessage}
        />
      ) : (
        <UserMessageStatusLine status={status} />
      )}
    </div>
  );
}

const IOS_SIMULATOR_CONTEXT_PREFIX = "Selected iOS simulator context:";

/**
 * Whether a user message's attachments reached the agent. Only a state that
 * proves delivery counts: `processed`, `delivered` or `inline`. A message with
 * no delivery state predates the field and was delivered. `accepted` ("Steering…",
 * not read yet), `queued`, `unprocessed` and `failed` do not get the check.
 */
function userMessageAttachmentsAccepted(event: Extract<AgentChatEvent, { type: "user_message" }>): boolean {
  const state = event.deliveryState;
  return state === undefined || state === "processed" || state === "delivered" || state === "inline";
}

function UserMessageSendConfirmations({
  event,
  entrance = true,
}: {
  event: Extract<AgentChatEvent, { type: "user_message" }>;
  /** False for a row the view opened with (`RowEntranceGate`). */
  entrance?: boolean;
}) {
  if (event.deliveryState === "queued") return null;

  const contextAttachments = event.contextAttachments ?? [];
  const hasIssueContext = contextAttachments.some((a) =>
    a.type === "linear_issue" || a.type === "github_issue" || a.type === "jira_issue");
  const showSimRow = event.text.startsWith(IOS_SIMULATOR_CONTEXT_PREFIX);

  if (!showSimRow && !hasIssueContext) return null;

  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="user-message-send-confirmations">
      {showSimRow ? (
        <motion.div
          className="flex items-center gap-1.5 font-sans text-[length:calc(var(--chat-font-size)*12/14)] italic text-emerald-400/80"
          data-testid="user-message-simulator-analyzed"
          initial={entrance ? { opacity: 0, y: 2 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
        >
          <Code size={12} weight="regular" className="shrink-0 text-emerald-400/85" aria-hidden />
          <span>Attachments from simulator analyzed</span>
        </motion.div>
      ) : null}
      {hasIssueContext ? (
        <motion.div
          className="flex items-center gap-1.5 font-sans text-[length:calc(var(--chat-font-size)*12/14)] italic text-emerald-400/80"
          data-testid="user-message-issue-context-analyzed"
          initial={entrance ? { opacity: 0, y: 2 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
        >
          <Bug size={12} weight="regular" className="shrink-0 text-emerald-400/85" aria-hidden />
          <span>Issue context analyzed</span>
        </motion.div>
      ) : null}
    </div>
  );
}

/**
 * A Codex steer the turn ended without reading: the status line plus
 * Run next / Edit / Dismiss, all under the bubble. Once resolved (here or on
 * another surface, via the durable resolution) the line names the outcome.
 */
function UnprocessedMessageAction({
  event,
  status,
  onRun,
  onEdit,
  onDismiss,
}: {
  event: UserMessageEvent;
  status: UserMessageStatus;
  onRun?: (event: UserMessageEvent) => void | Promise<void>;
  onEdit?: (event: UserMessageEvent) => void;
  onDismiss?: (event: UserMessageEvent) => void | Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const [resolved, setResolved] = useState<"run_next" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const durableAction =
    event.metadata?.unprocessedMessageResolution?.action ?? null;
  const settledAction = durableAction ?? resolved;
  const run = async () => {
    if (!onRun || running || settledAction) return;
    setRunning(true);
    setError(null);
    try {
      await onRun(event);
      setResolved("run_next");
    } catch (runError) {
      setError(plainErrorText(runError, `${BRAND.NAME} couldn't run that message.`));
    } finally {
      setRunning(false);
    }
  };
  const dismiss = async () => {
    if (!onDismiss || running || settledAction) return;
    setRunning(true);
    setError(null);
    try {
      await onDismiss(event);
      setResolved("dismiss");
    } catch (dismissError) {
      setError(plainErrorText(dismissError, `${BRAND.NAME} couldn't dismiss that message.`));
    } finally {
      setRunning(false);
    }
  };
  if (settledAction) {
    return (
      <UserMessageStatusLine
        status={status}
        label={settledAction === "run_next" ? "Started as the next turn" : "Dismissed"}
        tone="muted"
      />
    );
  }
  return (
    <>
      <UserMessageStatusLine status={status} />
      <div className="mt-1 flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          disabled={running || !onRun}
          className="rounded-md border border-amber-200/22 bg-amber-300/[0.1] px-2.5 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-semibold text-amber-50/88 transition-colors hover:border-amber-100/35 hover:bg-amber-300/[0.16] disabled:pointer-events-none disabled:opacity-55"
          onClick={() => void run()}
        >
          {running ? "Working…" : "Run next"}
        </button>
        {onEdit ? (
          <button
            type="button"
            disabled={running}
            className="rounded-md px-2.5 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-fg/58 transition-colors hover:bg-fg/[0.06] hover:text-fg/82 disabled:pointer-events-none disabled:opacity-55"
            onClick={() => onEdit(event)}
          >
            Edit
          </button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            disabled={running}
            className="rounded-md px-2.5 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] font-medium text-fg/45 transition-colors hover:bg-fg/[0.06] hover:text-fg/72 disabled:pointer-events-none disabled:opacity-55"
            onClick={() => void dismiss()}
          >
            Dismiss
          </button>
        ) : null}
        {error ? (
          <div className="w-full text-right text-[length:calc(var(--chat-font-size)*9.5/14)] text-red-200/78" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </>
  );
}

type RenderEnvelope = {
  key: string;
  timestamp: string;
  event: AgentChatEvent
  | SubagentSpawnAnchorRenderEvent
  | SubagentResultCardRenderEvent
  | SubagentCardGridEvent
  | SubagentStoppedGroupEvent
  | BackgroundJobLineRenderEvent
  | BackgroundJobGroupRenderEvent
  | ScheduledWakeDividerRenderEvent
  | SpawnWakeDividerRenderEvent
  | TurnDetailsRenderEvent
  | TaskListRenderEvent
  | WorkflowScriptRenderEvent;
  /** Folded-row count from the transcript collapse; see ChatTranscriptRenderEnvelope. */
  repeatCount?: number;
  /** Image views folded into this row by adjacency; see ChatTranscriptRenderEnvelope. */
  imageViewSiblings?: Array<Extract<AgentChatEvent, { type: "codex_image_view" }>>;
  /** Other children's finished-turn notices on this line; see ChatTranscriptRenderEnvelope. */
  spawnCompletionSiblings?: SpawnCompletionSibling[];
  /** Other receipts drawn on this line's `+N`; see ChatTranscriptRenderEnvelope. */
  quietNoticeSiblings?: QuietNoticeSibling[];
  /** On a `done` row: the turn ended at a usage limit; see ChatTranscriptRenderEnvelope. */
  endedAtUsageLimit?: boolean;
  /** On a failed turn's `done` row: its failure line is drawn; see ChatTranscriptGroupedEnvelope. */
  failureShown?: boolean;
  /** On a failure line: the turn's later errors, under Details; see ChatTranscriptGroupedEnvelope. */
  failureNotes?: string[];
  /** True when `timestamp` is an ordering placeholder with no real clock behind it. */
  timestampSynthetic?: boolean;
  /** Row identity for a scene's still; see ChatTranscriptRenderEnvelope. */
  sceneScopeKey?: string;
};

function MessageCopyButton({
  value,
  className,
  label = "Copy",
  title = "Copy message",
  iconOnly = false,
}: {
  value: string;
  className?: string;
  label?: string;
  title?: string;
  iconOnly?: boolean;
}) {
  const { copy, copied } = useCopyToClipboard();

  return (
    <button
      type="button"
      className={cn(
        iconOnly
          ? "inline-flex h-5 w-5 items-center justify-center rounded-md border border-fg/[0.06] bg-fg/[0.03] text-fg/40 transition-colors hover:border-violet-400/20 hover:bg-violet-500/[0.06] hover:text-fg/70"
          : "inline-flex items-center gap-1 rounded-md border border-fg/[0.06] bg-fg/[0.03] px-1.5 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*9/14)] text-fg/40 transition-all hover:border-violet-400/20 hover:bg-violet-500/[0.06] hover:text-fg/70",
        className,
      )}
      onClick={() => void copy(value)}
      title={copied ? "Copied" : title}
      aria-label={copied ? "Copied" : title}
    >
      {copied ? <Checks size={10} weight="bold" /> : <CopySimple size={10} weight="regular" />}
      {!iconOnly ? <span>{copied ? "Copied" : label}</span> : null}
    </button>
  );
}

/* ── Status indicators ── */

function StatusIcon({ status }: { status: "running" | "completed" | "failed" | "interrupted" }) {
  if (status === "interrupted") return <ChatStatusGlyph status="waiting" size={13} />;
  if (status === "completed" || status === "failed") return <ChatStatusGlyph status={status} size={13} />;
  return <ChatStatusGlyph status="working" size={13} />;
}

function statusColorClass(status: string | undefined): string {
  switch (status) {
    case "failed":
      return "text-red-400/70";
    case "interrupted":
    case "running":
      return "text-amber-400/70";
    default:
      return "text-emerald-400/70";
  }
}

type WebSearchActionListProps = {
  actions: NonNullable<Extract<AgentChatEvent, { type: "web_search" }>["actions"]>;
  isFailed: boolean;
};

function WebSearchActionList({ actions, isFailed }: WebSearchActionListProps) {
  const [expanded, setExpanded] = useState(false);
  const HEAD = 8;
  const showAll = expanded || actions.length <= HEAD;
  const visible = showAll ? actions : actions.slice(0, HEAD);
  const hiddenCount = showAll ? 0 : actions.length - visible.length;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {visible.map((action, index) => {
        const label = action.title ?? action.url ?? action.query ?? action.queries?.[0] ?? action.type;
        const title = [action.title, action.url, action.snippet].filter(Boolean).join("\n") || label;
        const className = cn(
          "inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-left text-[length:calc(var(--chat-font-size)*12/14)] leading-tight transition-colors",
          isFailed
            ? "border-red-400/15 bg-red-500/[0.06] text-red-100/75"
            : "border-cyan-400/15 bg-cyan-500/[0.05] text-cyan-100/80",
          action.url && !isFailed && "hover:border-cyan-300/30 hover:bg-cyan-500/[0.1]",
        );
        const content = (
          <>
            <span className={cn("shrink-0", isFailed ? "text-red-200/55" : "text-cyan-200/65")}>
              {action.type}
            </span>
            <span className="truncate text-fg/72">
              {label}
            </span>
            {action.url ? <CaretRight size={10} className="shrink-0 text-fg/35" /> : null}
          </>
        );
        return action.url ? (
          <button
            key={`${action.type}:${action.url}:${index}`}
            type="button"
            className={className}
            title={title}
            onClick={(event) => openLinkFromUi(action.url, event)}
          >
            {content}
          </button>
        ) : (
          <span
            key={`${action.type}:${action.query ?? action.queries?.join("|") ?? index}`}
            className={className}
            title={title}
          >
            {content}
          </span>
        );
      })}
      {hiddenCount > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="inline-flex items-center rounded-md border border-cyan-400/15 bg-cyan-500/[0.04] px-2 py-1 text-[length:calc(var(--chat-font-size)*12/14)] leading-tight text-cyan-100/70 transition-colors hover:bg-cyan-500/[0.08]"
        >
          +{hiddenCount} more
        </button>
      ) : null}
    </div>
  );
}

type WebSearchResultListProps = {
  results: NonNullable<Extract<AgentChatEvent, { type: "web_search" }>["results"]>;
  resultsTotal?: number;
  isFailed: boolean;
};

function WebSearchResultList({ results, resultsTotal, isFailed }: WebSearchResultListProps) {
  const HEAD = 8;
  const visible = results.slice(0, HEAD);
  const total = typeof resultsTotal === "number" ? resultsTotal : results.length;
  const moreCount = Math.max(0, total - visible.length);
  return (
    <div className="mt-2 flex flex-col gap-0.5">
      {visible.map((result, index) => {
        const display = deriveWebSearchResultDisplay(result);
        const className = cn(
          "flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[length:calc(var(--chat-font-size)*12/14)] leading-tight transition-colors",
          isFailed ? "text-red-100/75" : "text-cyan-100/80",
          display.href && !isFailed && "hover:bg-cyan-500/[0.08]",
        );
        const body = (
          <>
            <Globe size={11} weight="bold" className={cn("shrink-0", isFailed ? "text-red-200/55" : "text-cyan-200/60")} aria-hidden />
            <span className="min-w-0 truncate text-fg/78">{display.title}</span>
            {display.domain ? <span className="shrink-0 truncate text-fg/38">{display.domain}</span> : null}
            {display.href ? <CaretRight size={10} className="ml-auto shrink-0 text-fg/35" aria-hidden /> : null}
          </>
        );
        return display.href ? (
          <button
            key={`${display.href}:${index}`}
            type="button"
            className={className}
            title={display.href}
            onClick={(event) => openLinkFromUi(display.href, event)}
          >
            {body}
          </button>
        ) : (
          <span key={`result:${index}`} className={className}>
            {body}
          </span>
        );
      })}
      {moreCount > 0 ? (
        <span className="px-1.5 py-0.5 text-[length:calc(var(--chat-font-size)*11/14)] text-fg/35">
          +{moreCount} more
        </span>
      ) : null}
    </div>
  );
}

/** Drops the `⚠` a provider already put in front of a warning; the row draws its own icon. */
function stripLeadingWarningGlyph(message: string): string {
  return message.replace(/^\s*\u26A0\uFE0F?\s*/u, "").trim() || message.trim();
}

/**
 * A receipt notice as one muted line: a glyph that says what happened, the
 * message, and — when there is a detail — a chevron that opens it. No box, no
 * `INFO` chip; a status that changed nothing is not an answer.
 *
 * Neighbouring receipts from the same turn share the line (`+N`), which is what
 * keeps a turn's queue chatter from stacking four identical-looking rows.
 */
function QuietNoticeRow({
  event,
  siblings,
  timeLabel,
  onOpenChat,
}: {
  event: SystemNoticeEvent;
  siblings?: readonly QuietNoticeSibling[];
  /** Shown after the message: when it happened (the restart notice). */
  timeLabel?: string | null;
  /** Opens the chat a notice points at (`event.openSessionId`). */
  onOpenChat?: (sessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const entries = useMemo(
    () => [{ key: "lead", event }, ...(siblings ?? [])],
    [event, siblings],
  );
  const grouped = entries.length > 1;
  // A group must open even with no details: the other messages are the point.
  const expandable = grouped || entries.some((entry) => hasNoticeDetail(entry.event.detail));
  const Icon = quietNoticeIcon(event);
  const extraCount = entries.length - 1;
  const summary = (
    <>
      <Icon size={12} weight="regular" className={QUIET_LINE_ICON_CLASS} aria-hidden />
      <span className={QUIET_LINE_TEXT_CLASS} title={event.message}>
        {event.message}
      </span>
      {timeLabel ? (
        <span className="shrink-0 tabular-nums text-[length:calc(var(--chat-font-size)*9.5/14)] text-fg/35">
          {timeLabel}
        </span>
      ) : null}
      {extraCount > 0 ? (
        <span className="shrink-0 tabular-nums text-[length:calc(var(--chat-font-size)*9.5/14)] text-fg/28">
          +{extraCount}
        </span>
      ) : null}
      {expandable ? (
        <CaretRight
          size={9}
          weight="bold"
          className={cn(
            "shrink-0 text-fg/20 transition-[transform,color] group-hover:text-fg/35",
            open && "rotate-90",
          )}
          aria-hidden
        />
      ) : null}
    </>
  );
  const summaryClass = "flex min-w-0 max-w-full items-center gap-2 text-left font-sans";
  const openTarget = event.openSessionId;
  return (
    <div
      className="flex min-w-0 max-w-[var(--chat-content-width,52rem)] flex-col"
      data-testid="quiet-notice"
    >
      <div className="flex min-w-0 items-center gap-1">
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={grouped ? `${event.message}, and ${extraCount} more notice${extraCount === 1 ? "" : "s"}` : undefined}
          title={grouped ? `${entries.length} notices in this turn` : undefined}
          onClick={() => setOpen((value) => !value)}
          className={cn(
            "group -ml-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-fg/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20",
            summaryClass,
          )}
        >
          {summary}
        </button>
      ) : (
        <div
          className={summaryClass}
          title={grouped ? `${entries.length} notices in this turn` : undefined}
        >
          {summary}
        </div>
      )}
      {openTarget && onOpenChat ? (
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45 transition-colors hover:bg-fg/[0.05] hover:text-fg/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20"
          onClick={() => onOpenChat(openTarget)}
        >
          <ArrowSquareOut size={11} weight="regular" aria-hidden />
          Open chat
        </button>
      ) : null}
      </div>
      {open ? (
        <div
          id={panelId}
          className="ml-[18px] space-y-1.5 border-l border-fg/[0.08] pb-1 pl-3 pt-1"
        >
          {/* The lead's message is the line above: only its detail opens here. */}
          {(grouped ? entries.filter((entry) => entry.key !== "lead" || entry.event.detail) : entries.slice(0, 1)).map((entry) => (
            <div key={entry.key} className="space-y-1">
              {grouped && entry.key !== "lead" ? (
                <div className="flex min-w-0 items-center gap-2 text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/55">
                  <QuietEntryIcon event={entry.event} />
                  <span className="min-w-0 break-words">{entry.event.message}</span>
                </div>
              ) : null}
              {entry.event.detail ? renderNoticeDetail(entry.event.detail, { quiet: true }) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const FOLDED_MESSAGE_ICON: Record<FoldedMessageSource, typeof Robot> = {
  agent: Robot,
  bot: Robot,
  automation: Lightning,
  schedule: Clock,
  ade: Info,
};

const FOLDED_MESSAGE_KIND_LABEL: Record<FoldedMessageSource, string> = {
  agent: "Message from another agent",
  bot: `Message from a ${BRAND.BOT_NOUN}`,
  automation: "Automation prompt",
  schedule: "Scheduled prompt",
  ade: `Message ${BRAND.NAME} sent`,
};

/**
 * A message another agent, an automation, or a scheduled wake sent. It is
 * input to the agent, so it keeps the user side, but not a bubble: the reader
 * did not write it, and a run of them would push their own messages out of
 * sight. One quiet line (who sent it, its first line), and a click opens the
 * full text with the time, Copy and, for an agent, a way to its chat.
 */
function FoldedMessageRow({
  fold,
  outcome,
  timestamp,
  attachments,
  onOpenChat,
  onOpenWorkspacePath,
}: {
  fold: FoldedMessage;
  /** Quiet-turn outcome shown right on the pill for completed stall checks (e.g. "Checked · still working"). */
  outcome?: string | null;
  timestamp: string | null;
  attachments?: React.ReactNode;
  onOpenChat?: (sessionId: string) => void;
  onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
}) {
  // A scout's answer is what the chat asked for: it opens unfolded.
  // Stall nudges and other DAEX wakes always start collapsed until the person opens them.
  const [open, setOpen] = useState(fold.bot?.reply === true);
  const panelId = useId();
  const Icon = FOLDED_MESSAGE_ICON[fold.source];
  const small = "text-[length:calc(var(--chat-font-size)*11.5/14)]";
  return (
    <div
      className={cn(
        "min-w-0 max-w-[82%] overflow-hidden border border-fg/[0.08] bg-fg/[0.03] transition-[border-radius,background-color]",
        open ? "rounded-xl" : "rounded-2xl hover:border-fg/[0.12] hover:bg-fg/[0.05]",
      )}
      data-chat-folded-message={fold.source}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${FOLDED_MESSAGE_KIND_LABEL[fold.source]} from ${fold.sender}${open ? "" : `: ${fold.preview}`}${outcome ? ` (${outcome})` : ""}`}
        title={open ? undefined : (outcome ? `${fold.preview} · ${outcome}` : fold.preview)}
        onClick={() => setOpen((value) => !value)}
        className="group flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left font-sans focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-fg/20"
      >
        {fold.bot
          ? <FoldedBotFace botId={fold.bot.botId} savedLook={fold.bot.look} />
          : <Icon size={12} weight="regular" className="shrink-0 text-fg/40" aria-hidden />}
        <span data-chat-find-text="" className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn("max-w-[16rem] shrink-0 truncate font-medium text-fg/70", small)}>{fold.sender}</span>
          {!open && fold.preview ? (
            <span className={cn("min-w-0 truncate text-fg/50", small)}>{fold.preview}</span>
          ) : null}
          {outcome ? (
            <span
              data-testid="folded-message-outcome"
              className={cn("shrink-0 truncate text-fg/65", small)}
            >
              · {outcome}
            </span>
          ) : null}
        </span>
        <CaretRight
          size={9}
          weight="bold"
          className={cn(
            "ml-auto shrink-0 text-fg/25 transition-[transform,color] group-hover:text-fg/45",
            open && "rotate-90",
          )}
          aria-hidden
        />
      </button>
      {open ? (
        <div id={panelId} className="border-t border-fg/[0.06] px-3 pb-2 pt-2">
          {fold.markdown ? (
            <MarkdownBlock markdown={fold.text} onOpenWorkspacePath={onOpenWorkspacePath} />
          ) : (
            <div className="whitespace-pre-wrap break-words text-[length:var(--chat-font-size)] leading-[1.65] text-fg/80">
              {fold.text}
            </div>
          )}
          {attachments}
          <div data-ade-find-skip="" className="mt-2 flex items-center justify-end gap-2">
            {fold.fromSessionId && onOpenChat ? (
              <button
                type="button"
                className="mr-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45 transition-colors hover:bg-fg/[0.05] hover:text-fg/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20"
                onClick={() => onOpenChat(fold.fromSessionId!)}
              >
                <ArrowSquareOut size={11} weight="regular" aria-hidden />
                Open chat
              </button>
            ) : null}
            {timestamp ? <RowHoverTimestamp iso={timestamp} /> : null}
            <MessageCopyButton value={fold.text} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A scout's face on its message row: the account's current look when the
 * scouts store has it, else the look saved with the row, else the scout's
 * default. A 16 px still (a picture, no motion).
 */
function FoldedBotFace({ botId, savedLook }: { botId: string; savedLook: { animal: string; color: string } | null }) {
  const bot = useBot(isBotId(botId) ? botId : null);
  return <BotAvatar look={bot?.look ?? normalizeBotLook(savedLook, botId)} size={16} className="shrink-0" />;
}

function QuietEntryIcon({ event }: { event: SystemNoticeEvent }) {
  const Icon = quietNoticeIcon(event);
  return <Icon size={10} weight="regular" className="shrink-0 text-fg/30" aria-hidden />;
}

/**
 * A warning notice as one text-sized row — amber icon plus a one-line,
 * truncated summary — that expands to the full message and detail. Replaces
 * the old `WARNING` label block, inside a turn fold and outside it.
 */
function CompactWarningNoticeRow({
  message,
  detail,
}: {
  message: string;
  detail?: string | AgentChatNoticeDetail;
}) {
  const text = stripLeadingWarningGlyph(message);
  const summary = text.replace(/\s+/g, " ");
  return (
    <div data-testid="compact-warning-notice">
      <InlineDisclosureRow
        summary={(
          <div className="flex min-w-0 items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-amber-200/60">
            <Warning size={11} weight="duotone" className="shrink-0 text-amber-300/70" aria-hidden />
            <span className="min-w-0 truncate" title={summary}>{summary}</span>
          </div>
        )}
      >
        <div className="space-y-2 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-relaxed text-fg/60">
          <div className="whitespace-pre-wrap break-words">{text}</div>
          {detail ? renderNoticeDetail(detail) : null}
        </div>
      </InlineDisclosureRow>
    </div>
  );
}

function InlineDisclosureRow({
  summary,
  children,
  defaultOpen = false,
  className,
}: {
  summary: React.ReactNode;
  children?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const prevDefaultOpen = useRef(defaultOpen);
  const expandable = Boolean(children);

  useEffect(() => {
    if (!prevDefaultOpen.current && defaultOpen) {
      setOpen(true);
    }
    prevDefaultOpen.current = defaultOpen;
  }, [defaultOpen]);

  return (
    <div className={cn("rounded-lg", className)}>
      <button
        type="button"
        aria-expanded={expandable ? open : undefined}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-fg/[0.04]",
          !expandable && "cursor-default hover:bg-transparent",
        )}
        onClick={() => {
          if (expandable) setOpen((value) => !value);
        }}
      >
        {expandable ? (
          open ? <CaretDown size={10} weight="bold" className="text-fg/28" /> : <CaretRight size={10} weight="bold" className="text-fg/28" />
        ) : (
          <span className="ml-[2px] inline-flex h-1.5 w-1.5 rounded-full bg-fg/12" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">{summary}</div>
      </button>
      {expandable && open ? (
        <div className="ml-5 mt-1 space-y-2 border-l border-violet-400/10 pl-3">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function openChatInfoFromActivity(sessionId: string | null | undefined, taskId: string | null): void {
  try {
    window.dispatchEvent(
      new CustomEvent("ade:chat:open-info", {
        detail: {
          ...(sessionId ? { sessionId } : {}),
          ...(taskId ? { taskId } : {}),
        },
      }),
    );
  } catch {
    /* no-op */
  }
}

/**
 * True inside a host that owns a chat actions pane and listens for
 * `ade:chat:open-info` — i.e. `AgentChatPane`, which provides it.
 * `PersonalChatsPage` mounts the same transcript with no actions pane and
 * therefore leaves it false, so an affordance that opens that pane never
 * renders as a button that silently does nothing.
 *
 * Deliberately a context and NOT a module-level "is any host alive" registry:
 * `App` renders every `ProjectSurface` and only toggles `active`, so each
 * `AgentChatPane` stays MOUNTED while Personal Chats is open. A global count
 * would read true on exactly the surface that has no pane, and clicking would
 * dispatch to a hidden pane that drops the event on the `sessionId` guard —
 * recreating the dead affordance this is meant to prevent. Only the owning
 * subtree can answer this question.
 */
export const ChatInfoHostContext = React.createContext(false);

function ChatActivityBundle({
  event,
  sessionId,
  hidePendingSchedules = false,
}: {
  event: ChatActivityBundleEvent;
  sessionId?: string | null;
  /**
   * The CTO thread: a routine still waiting to run is already a "Scheduled"
   * chip in the thread and a row in the side panel, so only runs show here.
   */
  hidePendingSchedules?: boolean;
}) {
  // `foldScheduledWorkRows` already left one item per schedule id.
  const displayItems = hidePendingSchedules
    ? event.items.filter((item) => !SCHEDULED_WORK_PENDING_STATUSES.has(item.event.status))
    : event.items;
  if (displayItems.length === 0) return null;
  const rows = displayItems.map((item) => (
    <ScheduledWorkLine
      key={item.event.id}
      event={item.event}
      onOpen={() => openChatInfoFromActivity(sessionId, item.event.sourceTaskId ?? item.event.id)}
    />
  ));
  return displayItems.length === 1 ? rows[0]! : <div className="min-w-0 max-w-full">{rows}</div>;
}

function NewSinceDivider({ sinceMs }: { sinceMs: number }) {
  const since = new Date(sinceMs);
  const sameDay = since.toDateString() === new Date().toDateString();
  const label = sameDay
    ? since.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : since.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <div
      data-testid="chat-new-since-divider"
      className="flex items-center gap-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-200/65"
    >
      <span className="h-px flex-1 bg-amber-200/15" aria-hidden />
      <span>New since {label}</span>
      <span className="h-px flex-1 bg-amber-200/15" aria-hidden />
    </div>
  );
}

/* ── Collapsible card ── */

function CollapsibleCard({
  children,
  defaultOpen = false,
  forceOpen,
  summary,
  className,
  style: styleProp,
}: {
  children: React.ReactNode;
  defaultOpen?: boolean;
  /** When set, overrides the open state. When it transitions from true→undefined, auto-collapses. */
  forceOpen?: boolean;
  summary: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // Track whether the user explicitly collapsed while forceOpen is active
  const [userCollapsed, setUserCollapsed] = useState(false);
  const prevForceOpen = useRef(forceOpen);
  const panelId = useId();

  useEffect(() => {
    // Auto-collapse when forceOpen transitions from true → falsy (turn finished)
    if (prevForceOpen.current === true && !forceOpen) {
      setOpen(false);
      setUserCollapsed(false);
    }
    // Reset user override when forceOpen activates (new turn)
    if (!prevForceOpen.current && forceOpen) {
      setUserCollapsed(false);
    }
    prevForceOpen.current = forceOpen;
  }, [forceOpen]);

  const isOpen = forceOpen === true ? !userCollapsed : open;

  return (
    <div className={cn(GLASS_CARD_CLASS, "transition-all hover:border-fg/[0.08]", className)} style={styleProp ?? SURFACE_INLINE_CARD_STYLE}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] transition-colors hover:bg-fg/[0.02]"
        onClick={() => {
          if (forceOpen === true) {
            setUserCollapsed((v) => !v);
          } else {
            setOpen((v) => !v);
          }
        }}
      >
        {isOpen ? <CaretDown size={10} weight="bold" className="text-violet-400/40" /> : <CaretRight size={10} weight="bold" className="text-violet-400/40" />}
        <div className="flex flex-1 flex-wrap items-center gap-2">{summary}</div>
      </button>
      {isOpen ? <div id={panelId} className="border-t border-fg/[0.05] px-4 pb-4 pt-3">{children}</div> : null}
    </div>
  );
}

/* ── Diff preview ── */

function DiffPreview({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/);
  return (
    <pre className={cn("max-h-80", RECESSED_BLOCK_CLASS)}>
      {lines.map((line, index) => {
        let tone = "text-fg/70";
        let bg = "";
        if (line.startsWith("+")) {
          tone = "text-emerald-400/90";
          bg = "bg-emerald-500/[0.06]";
        } else if (line.startsWith("-")) {
          tone = "text-red-400/90";
          bg = "bg-rose-500/[0.06]";
        } else if (line.startsWith("@@")) {
          tone = "text-accent/60";
        }
        return (
          <div key={`${index}:${line}`} className={cn(tone, bg, "px-1 -mx-1")}>
            {line}
          </div>
        );
      })}
    </pre>
  );
}

/* ── Activity indicator ── */

// Must cover every `activity` value the runtimes emit (see the union in
// shared/types/chat.ts) — an unmapped value now falls through to the raw
// identifier, so a gap here shows the user `web_searching`.
const ACTIVITY_LABELS: Record<Extract<AgentChatEvent, { type: "activity" }>["activity"], string> = {
  thinking: "Thinking",
  working: "Working",
  editing_file: "Editing",
  running_command: "Running command",
  searching: "Searching",
  reading: "Reading",
  tool_calling: "Calling tool",
  web_searching: "Searching the web",
  spawning_agent: "Starting agent"
};

/**
 * The map is typed against the `activity` union so a new runtime value is a
 * compile error rather than a raw identifier on screen; events arrive as plain
 * strings, so reading takes a widened view.
 */
function activityLabel(activity: string): string | undefined {
  return (ACTIVITY_LABELS as Record<string, string>)[activity];
}

/**
 * The live label for the working indicator.
 *
 * `activity` events carry the TOOL name as their detail, not the file, so an
 * edit burst used to read as a bare "Working". Naming the file being written
 * turns a long silent stretch into something a reader can follow, so when the
 * activity is an edit we pull the target off the most recent unfinished write
 * entry in the same turn ("Editing laneService.ts"). Presentational only —
 * canonical phase/attention semantics are owned elsewhere.
 */
export function resolveWorkingIndicatorLabel(
  activity: string | null,
  activeEntries: readonly ChatWorkLogEntry[],
  activeToolEntries: readonly ChatWorkLogEntry[] = [],
  detail?: string | null,
): string | null {
  if (!activity) return null;
  // A "working" activity whose detail is written for people (`showDetail`:
  // a Copilot Fusion pass, Muse's reviewer) says more than the bare verb.
  const said = activity === "working" ? detail?.trim() : "";
  if (said) return said.length > 90 ? `${said.slice(0, 89).replace(/[\uD800-\uDBFF]$/, "")}…` : said;
  const label = activityLabel(activity) ?? activity;
  if (activity === "tool_calling" || activity === "running_command") {
    return runningToolLabel(activeToolEntries) ?? label;
  }
  if (activity !== "editing_file") return label;

  for (let index = activeEntries.length - 1; index >= 0; index -= 1) {
    const entry = activeEntries[index]!;
    if (entry.entryKind === "file_change") {
      const path = entry.changedFiles?.[entry.changedFiles.length - 1]?.path;
      if (path?.trim().length) return `${label} ${basenamePathLabel(path)}`;
      continue;
    }
    if (entry.entryKind !== "tool" || !entry.toolName) continue;
    const meta = getToolMeta(entry.toolName);
    if (meta.category !== "write" || !meta.getTarget) continue;
    const target = meta.getTarget(readRecord(entry.args) ?? {});
    if (target?.trim().length) return `${label} ${basenamePathLabel(target)}`;
  }
  return label;
}

const RUNNING_COMMAND_LABEL_MAX = 72;

/** Secrets are masked before the cut: a key sliced at 72 chars would leak its prefix. */
function oneLineCommand(command: string): string {
  return oneLineRedacted(command, RUNNING_COMMAND_LABEL_MAX);
}

/**
 * Name what a "Calling tool" / "Running command" wait is actually waiting on:
 * the newest entry still running in the turn. A bare "Calling tool · 2m 47s"
 * says nothing; "Running pnpm test" or "Search agentChatService" does.
 */
function runningToolLabel(entries: readonly ChatWorkLogEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.status !== "running") continue;
    // A computer-use action already shows as its own row in the thread
    // ("Clicking “Checkout”…"); repeating it here would say it twice.
    if (computerUseSummaryForEntry(entry)) return null;
    if (entry.entryKind === "command" && entry.command?.trim()) return `Running ${oneLineCommand(entry.command)}`;
    if (entry.entryKind !== "tool" || !entry.toolName) continue;
    const args = readRecord(entry.args) ?? {};
    const meta = getToolMeta(entry.toolName);
    const command = typeof args.command === "string" ? args.command : null;
    if (meta.category === "exec" && command?.trim()) return `Running ${oneLineCommand(command)}`;
    const target = meta.getTarget?.(args)?.trim();
    if (target) return `${meta.label} ${meta.category === "read" || meta.category === "write" ? basenamePathLabel(target) : oneLineCommand(target)}`;
    return `Calling ${meta.label}`;
  }
  return null;
}

/**
 * Formats the elapsed turn time as a compact "working for" duration. Stays as
 * bare seconds under a minute ("42s") and rolls into minutes past it
 * ("1m 03s", "13m 13s") so a long turn doesn't read as an enormous raw second
 * count. The whole turn — not the current sub-action — is what's been running.
 */
export function formatElapsedSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

const SUBAGENT_TOOL_RE = /(?:^|[._:/-])(agent|task|subagent|spawn_?agent|spawn_?chat|spawn_?worker|invoke_?subagent|delegate)(?:$|[._:/-])/;
const SEARCH_TOOL_RE = /(grep|glob|ripgrep|find_by_name|find_files|search|list_dir|list_files)/;
const WEB_TOOL_RE = /(web_?search|web_?fetch|search_web|fetch_url|read_url|browser)/;
const EXEC_TOOL_RE = /(?:^|[._:/-])(bash|shell|exec|exec_command|run_command|terminal)(?:$|[._:/-])/;
const WRITE_TOOL_RE = /(?:^|[._:/-])(edit|edit_file|write|write_file|write_to_file|replace_file_content|multi_replace_file_content|search_replace|apply_?patch|apply_diff|notebook_edit)(?:$|[._:/-])/;
const READ_TOOL_RE = /(?:^|[._:/-])(read|read_file|view_file|cat|open_file)(?:$|[._:/-])/;

function activityKindFromRunningTool(entries: readonly ChatWorkLogEntry[]): DaexActivityKind | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.status !== "running") continue;
    if (entry.entryKind === "command") return "command";
    if (entry.entryKind === "web_search") return "web_searching";
    if (entry.entryKind === "file_change") return "editing";
    if (entry.entryKind !== "tool" || !entry.toolName) continue;
    const raw = entry.toolName.trim();
    const lower = raw.toLowerCase();
    const meta = getToolMeta(raw);
    if (
      SUBAGENT_TOOL_RE.test(lower)
      || meta.label === "Spawn Agent"
      || meta.label === "Spawn"
      || meta.label === "Delegate"
      || meta.label === "Delegate Batch"
    ) {
      return "subagent";
    }
    if (meta.category === "web" || WEB_TOOL_RE.test(lower)) return "web_searching";
    if (meta.category === "write" || meta.label === "Patch" || WRITE_TOOL_RE.test(lower)) return "editing";
    if (SEARCH_TOOL_RE.test(lower)) return "searching";
    if (meta.category === "exec" || meta.label === "Shell" || EXEC_TOOL_RE.test(lower)) return "command";
    if (meta.category === "read" || READ_TOOL_RE.test(lower)) return "reading";
  }
  return null;
}

/**
 * Semantic DAEX æ-morph state for the live working indicator. Works across all
 * providers by combining typed `activity` events with the newest running tool
 * entry when a provider only emits generic `tool_calling` or `working`.
 */
export function resolveWorkingIndicatorKind(
  activity: string | null,
  activeToolEntries: readonly ChatWorkLogEntry[] = [],
  options?: { waking?: boolean; retrying?: boolean },
): DaexActivityKind {
  if (options?.retrying) return "retrying";
  if (options?.waking) return "working";
  switch (activity) {
    case "thinking":
      return "thinking";
    case "searching":
      return "searching";
    case "web_searching":
      return "web_searching";
    case "editing_file":
      return "editing";
    case "running_command":
      return "command";
    case "reading":
      return "reading";
    case "spawning_agent":
      return "subagent";
    default:
      return activityKindFromRunningTool(activeToolEntries) ?? "working";
  }
}

/**
 * A new working label/glyph shows once it has held this long. A model that
 * thinks for a moment before each tool call flipped the line between "Thinking"
 * and the tool's label on every step; a state shorter than this keeps the
 * status already shown so neither label nor glyph flickers.
 */
const WORKING_LABEL_STEADY_MS = 300;
/** The longest the shown status stays behind one that keeps changing faster than that. */
const WORKING_LABEL_MAX_HOLD_MS = 1_000;

function useSteadyWorkingStatus(
  label: string | null,
  kind: DaexActivityKind,
): { label: string | null; kind: DaexActivityKind } {
  const [shown, setShown] = useState<{ label: string | null; kind: DaexActivityKind }>({ label, kind });
  // When the shown status first fell behind the current one.
  const behindSinceRef = useRef<number | null>(null);
  useEffect(() => {
    if (label === shown.label && kind === shown.kind) {
      behindSinceRef.current = null;
      return;
    }
    const now = performance.now();
    behindSinceRef.current ??= now;
    const untilMaxHold = Math.max(0, behindSinceRef.current + WORKING_LABEL_MAX_HOLD_MS - now);
    const timer = setTimeout(() => setShown({ label, kind }), Math.min(WORKING_LABEL_STEADY_MS, untilMaxHold));
    return () => clearTimeout(timer);
  }, [label, kind, shown.label, shown.kind]);
  return shown;
}

/**
 * The single, calm "model is working" indicator: the DAEX æ-morph glyph for the
 * current activity + a concise sheened verb + a self-ticking elapsed timer that
 * mutates textContent via a ref — no per-second React commit.
 *
 * Elapsed is anchored to the turn's real start timestamp (wall clock), so
 * leaving the chat and coming back keeps the true elapsed instead of resetting
 * to 0 on remount.
 */
function WorkingIndicator({
  activity,
  activityKind,
  startedAt,
  toolEntries,
  replyWritesScene,
  onNavigateSuggestion,
  onInsertDraft,
  onRevealChatTerminal,
  sessionId,
}: {
  activity: string | null;
  activityKind: DaexActivityKind;
  startedAt: number | null;
  toolEntries: ChatWorkLogEntry[];
  /** The reply has started its own scene fence, whose box now stands in for the draft. */
  replyWritesScene?: boolean;
  onNavigateSuggestion?: (suggestion: OperatorNavigationSuggestion) => void;
  onInsertDraft?: (text: string) => void;
  onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
  sessionId?: string | null;
}) {
  const timerRef = useRef<HTMLSpanElement | null>(null);
  const startMsRef = useRef<number | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const steadyStatus = useSteadyWorkingStatus(activity, activityKind);
  const hasToolActivity = toolEntries.length > 0;
  // The status line swaps between a bare <span> and an expander <button> the
  // moment the turn's first tool entry lands, which makes React unmount and
  // remount the timer element. Painting through a *callback* ref (rather than
  // an element captured once when the ticker started) reattaches the counter to
  // whichever node is currently mounted and repaints it in the same commit, so
  // the swap can't strand the ticker on a detached node — the bug that froze
  // the display at "0s" while the turn kept running.
  const attachTimer = useCallback((el: HTMLSpanElement | null) => {
    timerRef.current = el;
    if (!el) return;
    const startMs = startMsRef.current ?? startedAt ?? Date.now();
    el.textContent = formatElapsedSeconds((Date.now() - startMs) / 1000);
  }, [startedAt]);
  useEffect(() => {
    const startMs = startedAt ?? Date.now();
    startMsRef.current = startMs;
    const tick = () => {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
      // Re-read the ref every tick — see attachTimer above.
      const el = timerRef.current;
      if (el) el.textContent = formatElapsedSeconds(elapsedSec);
    };
    tick();
    // The shared one-second timer, so this counter and the Work row's elapsed
    // label change in one frame rather than two each second.
    return subscribeToTicker(1000, tick);
  }, [startedAt]);
  const scenePreview = useMemo(() => {
    if (replyWritesScene) return null;
    return latestScenePreviewOutput(toolEntries);
  }, [toolEntries, replyWritesScene]);
  const status = (
    <span className="inline-flex min-w-0 items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*12/14)]">
      <ThinkingIndicator
        label={steadyStatus.label ?? "Working"}
        activity={steadyStatus.kind}
        className="text-violet-300/80"
      />
      <span className="shrink-0 text-fg/28" aria-hidden>·</span>
      <span className="shrink-0 text-fg/38">
        working for <span ref={attachTimer} className="tabular-nums">0s</span>
      </span>
      {hasToolActivity ? (
        activityOpen
          ? <CaretDown size={10} weight="bold" className="shrink-0 text-violet-300/45" />
          : <CaretRight size={10} weight="bold" className="shrink-0 text-violet-300/45" />
      ) : null}
    </span>
  );
  return (
    <div className="min-w-0 max-w-full">
      {hasToolActivity ? (
        <button
          type="button"
          aria-expanded={activityOpen}
          aria-label={`${activityOpen ? "Hide" : "Show"} activity from the active turn`}
          onClick={() => setActivityOpen((open) => !open)}
          className="flex max-w-full items-center rounded-md py-0.5 text-left transition-colors hover:text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/40"
        >
          {status}
        </button>
      ) : status}
      <AnimatePresence initial={false}>
        {hasToolActivity && activityOpen ? (
          <motion.div
            initial={{ opacity: 0, height: 0, y: -4 }}
            animate={{ opacity: 1, height: "auto", y: 0 }}
            exit={{ opacity: 0, height: 0, y: -4 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="mt-2 min-w-0 overflow-hidden border-l border-violet-300/15 pl-4"
          >
            <ChatToolActivityDetails
              entries={toolEntries}
              onNavigateSuggestion={onNavigateSuggestion}
              onInsertDraft={onInsertDraft}
              onRevealChatTerminal={onRevealChatTerminal}
              sessionId={sessionId}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* The scene being drafted, last: the turn's output streams in above it. */}
      {scenePreview ? <ScenePreviewThumb output={scenePreview} /> : null}
    </div>
  );
}

function formatActivityText(activity: string, detail?: string): string {
  const label = activityLabel(activity) ?? activity;
  return detail ? `${label}: ${replaceInternalToolNames(detail)}` : `${label}…`;
}

/**
 * One reasoning row. The live, newest thought of a streaming turn draws the
 * `ThinkingPreview` (header + live block); every other thought is the compact
 * `Thought` row that opens to the full text in the grey block.
 * One `open` state spans both, so a reader who expands the live card keeps it
 * open when the thought settles into a Thought row.
 */
function MinimalThought({
  text,
  livePreview,
  label,
  startedAtMs,
  durationSeconds,
}: {
  text: string;
  livePreview: boolean;
  label: string | null;
  startedAtMs: number | null;
  durationSeconds: number | null;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  if (livePreview) {
    return (
      <ThinkingPreview
        text={text}
        label={label}
        startedAtMs={startedAtMs}
        expanded={open}
        onToggleExpanded={toggle}
      />
    );
  }
  const trimmed = text.trim();
  const Caret = open ? CaretDown : CaretRight;
  return (
    <div className="font-sans text-[length:calc(var(--chat-font-size)*11/14)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex max-w-full items-center gap-1.5 py-0.5 text-left transition-colors"
      >
        <Caret size={9} weight="bold" className="shrink-0 text-violet-400/45" />
        {/* Plain text: no trailing dots. The live `… is thinking` header owns the motion. */}
        <span className="inline-flex items-center font-medium text-fg/55" data-testid="thought-label">
          <span>Thought</span>
          {durationSeconds != null ? (
            <span className="ml-1 font-normal text-fg/40">for {formatThinkingElapsed(durationSeconds)}</span>
          ) : null}
        </span>
      </button>
      {open ? (
        <ThoughtBlock>
          <MarkdownBlock markdown={trimmed.length ? text : "…"} tone="thought" />
        </ThoughtBlock>
      ) : null}
    </div>
  );
}

/* ── Tool result card ── */

const TOOL_RESULT_TRUNCATE_LIMIT = 500;

function ToolResultCard({
  event,
  entrance = true,
}: {
  event: Extract<AgentChatEvent, { type: "tool_result" }>;
  /** False for a row the view opened with (`RowEntranceGate`). */
  entrance?: boolean;
}) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const meta = getToolMeta(event.tool);
  const ToolIcon = meta.icon;
  const toolDisplay = describeToolIdentifier(event.tool);
  const sourceChip = toolSourceChip(event.tool);
  const navigationSuggestions = readNavigationSuggestions(event.result);
  // A failed call's result is `{ error, errorType }`; lead with the sentence
  // itself rather than its JSON wrapper.
  const failureText = (event.status ?? "completed") === "failed" ? readToolFailureText(event.result) : null;
  const resultStr = failureText ?? formatStructuredValue(event.result);
  const isTruncated = resultStr.length > TOOL_RESULT_TRUNCATE_LIMIT;
  const displayStr = !expanded && isTruncated ? `${resultStr.slice(0, TOOL_RESULT_TRUNCATE_LIMIT)}...` : resultStr;
  const rawPreview = failureText ? summarizeStructuredValue(failureText, 180) : summarizeStructuredValue(event.result, 180);
  // Grep: prefix the preview with the match/file totals the service extracted.
  const preview = `${formatGrepTotalsPrefix(event.grepTotals)}${rawPreview}`;
  // Bash: a command that auto-backgrounded on timeout carries the elapsed ms;
  // surface it as a calm chip instead of the generic status word.
  const timedOutMs = typeof event.timedOutAfterMs === "number" ? event.timedOutAfterMs : null;
  const toolNote = timedOutMs != null
    ? {
        text: `auto-backgrounded after ${formatTimedOutAfter(timedOutMs)}`,
        title: event.backgroundCwdHint ? `Running in ${event.backgroundCwdHint}` : undefined,
      }
    : event.searchTimedOut
      ? { text: "stopped at time limit", title: "The search hit its time limit, so more matches may exist." }
      : null;

  return (
    <motion.div
      className="w-fit max-w-full"
      initial={entrance ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12, ease: "easeOut" }}
    >
    <CollapsibleCard
      summary={
        <div className="flex items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*11/14)]">
          <span className={cn("inline-flex", (event.status ?? "completed") === "running" && "ade-tool-bounce")}>
            <StatusIcon status={event.status ?? "completed"} />
          </span>
          <span className={cn("ade-chat-status-pill inline-flex items-center gap-1.5 border px-2 py-0.5 text-[length:calc(var(--chat-font-size)*9/14)] font-medium", meta.badgeCls)}>
            <ToolIcon size={11} weight="bold" />
            {meta.label}
          </span>
          {sourceChip ? (
            <span className={cn("inline-flex items-center border px-1.5 py-0.5 text-[length:calc(var(--chat-font-size)*8/14)] font-medium", chatChipToneClass(sourceChip.tone))}>
              {sourceChip.label}
            </span>
          ) : null}
          {toolDisplay.secondaryLabel ? (
            <span className="font-bold text-fg/75">{toolDisplay.secondaryLabel}</span>
          ) : null}
          {preview.length ? (
            <span
              className={cn(
                "max-w-[360px] truncate text-[length:calc(var(--chat-font-size)*10/14)]",
                failureText ? "text-red-300/70" : "text-fg/35",
              )}
              title={failureText ?? undefined}
            >
              {preview}
            </span>
          ) : null}
          {toolNote ? (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-fg/[0.07] bg-fg/[0.025] px-2 py-0.5 font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/55"
              title={toolNote.title}
            >
              {toolNote.text}
            </span>
          ) : event.status ? (
            <span className={cn("text-[length:calc(var(--chat-font-size)*10/14)]", statusColorClass(event.status))}>
              {sentenceCase(event.status)}
            </span>
          ) : null}
        </div>
      }
      defaultOpen={navigationSuggestions.length > 0}
      className="border-transparent w-fit max-w-full"
    >
      {navigationSuggestions.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {navigationSuggestions.map((suggestion) => (
            <button
              key={`${suggestion.surface}:${suggestion.href}`}
              type="button"
              className="rounded-[8px] border border-accent/20 bg-accent/[0.08] px-2.5 py-1 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-semibold text-accent/85 transition-colors hover:bg-accent/[0.14] hover:text-accent"
              onClick={() => navigate(suggestion.href)}
            >
              {suggestion.label}
            </button>
          ))}
        </div>
      ) : null}
      <pre className={cn("max-h-52", RECESSED_BLOCK_CLASS)}>
        {displayStr}
      </pre>
      {isTruncated ? (
        <button
          type="button"
          className="mt-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-accent/60 hover:text-accent"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "collapse" : `show all (${resultStr.length} chars)`}
        </button>
      ) : null}
    </CollapsibleCard>
    </motion.div>
  );
}

/* ── Main event renderer ── */

function isKnownModelRefForDescriptor(desc: ModelDescriptor, value?: string): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (!normalized.length) return false;
  return normalized === desc.id.toLowerCase()
    || normalized === desc.shortId.toLowerCase()
    || normalized === desc.providerModelId.toLowerCase()
    || (desc.aliases ?? []).some((alias) => alias.trim().toLowerCase() === normalized);
}

/** The Claude placeholder names no model, so it is treated as no model at all. */
function realModelName(model?: string): string | undefined {
  return model === CLAUDE_SYNTHETIC_MODEL ? undefined : model;
}

function resolveModelLabel(modelId?: string, rawModel?: string): string | null {
  const model = realModelName(rawModel);
  if (modelId) {
    const desc = getModelById(modelId);
    if (desc) {
      // When the runtime-reported model name differs from all known canonical
      // identifiers, show it in the parenthetical so the user sees the exact
      // model string the provider returned (e.g. a snapshot variant).
      const isNonCanonicalModel = Boolean(model?.trim())
        && !isKnownModelRefForDescriptor(desc, model);
      if (isNonCanonicalModel) {
        return `${desc.displayName} (${model?.trim()})`;
      }
      return desc.displayName;
    }
    return modelId;
  }
  if (model) {
    const desc = resolveModelDescriptor(model);
    if (desc) return desc.displayName;
    return model;
  }
  return null;
}

function resolveModelMeta(modelId?: string, rawModel?: string): {
  label: string | null;
  family: string | null;
  cliCommand: string | null;
  modelId: string | null;
  providerModelId: string | null;
} {
  const model = realModelName(rawModel);
  const key = modelId ?? model;
  const descriptor = key ? (getModelById(key) ?? resolveModelDescriptor(key)) : undefined;
  const idHint = String(modelId ?? model ?? "").trim();
  const inferredCursor = !descriptor && idHint.startsWith("cursor/");
  const inferredDroid = !descriptor && idHint.startsWith("droid/");
  return {
    label: resolveModelLabel(modelId, model),
    family: descriptor?.family ?? (inferredCursor ? "cursor" : inferredDroid ? "factory" : null),
    cliCommand: descriptor?.cliCommand ?? (inferredCursor ? "cursor" : inferredDroid ? "droid" : null),
    modelId: descriptor?.id ?? (idHint || null),
    providerModelId: descriptor?.providerModelId
      ?? (inferredCursor ? idHint.slice("cursor/".length) : inferredDroid ? idHint.slice("droid/".length) : null),
  };
}

type TurnModelDescriptor = { label: string; modelId?: string; model?: string };

type DerivedTurnModelState = {
  map: Map<string, TurnModelDescriptor>;
  lastModel: TurnModelDescriptor | null;
  processedLength: number;
  lastProcessedEnvelope: AgentChatEventEnvelope | null;
};

export function deriveTurnModelState(
  events: AgentChatEventEnvelope[],
  previous: DerivedTurnModelState | null = null,
): DerivedTurnModelState {
  const canIncrementallyAppend =
    !!previous
    && previous.processedLength <= events.length
    && (
      previous.processedLength === 0
      || previous.lastProcessedEnvelope === events[previous.processedLength - 1]
    );

  // The map is copied only when a turn end changes it, and a descriptor that
  // reads the same as the previous one for its turn is that same object. Every
  // mounted row takes its turn's descriptor as a prop; a provider resend of the
  // newest tool call breaks the append check above, and a rebuilt map of equal
  // descriptors re-rendered every row.
  let map = canIncrementallyAppend && previous ? previous.map : new Map<string, TurnModelDescriptor>();
  let ownsMap = map !== previous?.map;
  let lastModel = canIncrementallyAppend ? (previous?.lastModel ?? null) : null;
  const startIndex = canIncrementallyAppend && previous ? previous.processedLength : 0;

  for (let index = startIndex; index < events.length; index += 1) {
    const evt = events[index]?.event;
    if (!evt || evt.type !== "done") continue;
    const modelLabel = resolveModelLabel(evt.modelId, evt.model);
    if (!evt.turnId || !modelLabel) continue;
    const known = previous?.map.get(evt.turnId);
    const model = known && known.label === modelLabel && known.modelId === (evt.modelId || undefined) && known.model === (evt.model || undefined)
      ? known
      : {
          label: modelLabel,
          ...(evt.modelId ? { modelId: evt.modelId } : {}),
          ...(evt.model ? { model: evt.model } : {}),
        };
    if (map.get(evt.turnId) !== model) {
      if (!ownsMap) {
        map = new Map(map);
        ownsMap = true;
      }
      map.set(evt.turnId, model);
    }
    lastModel = model;
  }

  return {
    map,
    lastModel,
    processedLength: events.length,
    lastProcessedEnvelope: events.length > 0 ? events[events.length - 1]! : null,
  };
}

function ModelGlyph({
  modelId,
  model,
  size = 12,
  className,
}: {
  modelId?: string;
  model?: string;
  size?: number;
  className?: string;
}) {
  const meta = resolveModelMeta(modelId, model);
  if (meta.family === "cursor" || meta.cliCommand === "cursor") {
    return <CursorAgentLogo size={size} className={className} />;
  }
  if (meta.family === "factory" || meta.cliCommand === "droid") {
    return (
      <ModelRowLogo
        modelFamily="factory"
        cliCommand="droid"
        modelId={meta.modelId ?? modelId ?? model}
        providerModelId={meta.providerModelId ?? undefined}
        size={size}
        className={className}
      />
    );
  }
  if (meta.family === "muse" || meta.cliCommand === "muse") {
    return (
      <ModelRowLogo
        modelFamily="muse"
        cliCommand="muse"
        modelId={meta.modelId ?? modelId ?? model}
        providerModelId={meta.providerModelId ?? undefined}
        size={size}
        className={className}
      />
    );
  }
  if (meta.family === "anthropic" || meta.cliCommand === "claude") {
    return <ClaudeLogo size={size} className={className} />;
  }
  if (meta.cliCommand === "codex") {
    return <CodexLogo size={size} className={className} />;
  }
  return <Robot size={size} weight="bold" className={className} />;
}

function commandTimelineVerb(status: Extract<AgentChatEvent, { type: "command" }>["status"]): string {
  if (status === "failed") return "Command failed";
  if (status === "running") return "Running";
  return "Ran";
}

function CommandEventCard({
  event,
}: {
  event: Extract<AgentChatEvent, { type: "command" }>;
}) {
  const outputTrimmed = event.output.trim();
  const hasOutput = outputTrimmed.length > 0;
  const timelineVerb = commandTimelineVerb(event.status);
  const timelineSummary = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-fg/52">
      <span className="inline-flex h-3 w-3 items-center justify-center">
        <ChatStatusGlyph status={event.status === "running" ? "working" : event.status} size={11} />
      </span>
      <Terminal size={11} weight="regular" className="text-fg/34" />
      <span className="font-medium text-fg/62">{timelineVerb}</span>
      <span className="min-w-0 flex-1 truncate text-fg/76">{redactCommandLine(event.command ?? "")}</span>
      {event.durationMs != null ? <span className="text-[length:calc(var(--chat-font-size)*10/14)] text-fg/28">{Math.max(0, event.durationMs)}ms</span> : null}
      {event.exitCode != null ? (
        <span className={cn("text-[length:calc(var(--chat-font-size)*10/14)]", event.exitCode === 0 ? "text-emerald-300/60" : "text-red-300/65")}>
          {event.exitCode === 0 ? "pass" : `exit ${event.exitCode}`}
        </span>
      ) : null}
    </div>
  );

  const commandBody = (
    <>
      <div className="rounded-lg border border-fg/[0.06] bg-black/25 px-3.5 py-2.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-fg/80 ade-chat-well">
        <span className="select-none text-amber-500/40">$ </span>
        {redactCommandLine(event.command ?? "")}
      </div>
      {hasOutput ? (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-fg/[0.06] bg-black/25 px-3.5 py-2.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)] leading-[1.5] text-fg/60 ade-chat-well">
          {event.output}
        </pre>
      ) : null}
    </>
  );

  return (
    <InlineDisclosureRow
      defaultOpen={event.status === "failed"}
      summary={timelineSummary}
      className={WORK_LOG_CARD_CLASS}
    >
      {commandBody}
    </InlineDisclosureRow>
  );
}

function FileChangeEventCard({
  event,
}: {
  event: Extract<AgentChatEvent, { type: "file_change" }>;
}) {
  const { additions, deletions } = summarizeDiffStats(event.diff);
  const hasDiff = event.diff.trim().length > 0;
  const basename = basenamePathLabel(event.path);
  const dirname = dirnamePathLabel(event.path);
  const summary = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-fg/52">
      <span className="inline-flex h-3 w-3 items-center justify-center">
        <ChatStatusGlyph status={event.status === "running" ? "working" : (event.status ?? "completed")} size={11} />
      </span>
      <FileCode size={11} weight="regular" className="text-fg/34" />
      <span className="font-medium text-fg/62">{formatFileAction(event.kind)}</span>
      <span className="min-w-0 max-w-full truncate text-fg/78" title={event.path}>{basename}</span>
      {additions > 0 ? <span className="text-emerald-300/70">+{additions}</span> : null}
      {deletions > 0 || event.kind === "delete" ? <span className="text-red-300/70">-{deletions}</span> : null}
      {dirname ? (
        <span className="min-w-0 max-w-full truncate text-[length:calc(var(--chat-font-size)*10/14)] text-fg/26" title={dirname}>
          {dirname}
        </span>
      ) : null}
    </div>
  );

  return (
    <InlineDisclosureRow
      defaultOpen={event.status === "failed"}
      summary={summary}
      className={WORK_LOG_CARD_CLASS}
    >
      {hasDiff ? (
        <DiffPreview diff={event.diff} />
      ) : (
        <div className="font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-muted-fg/40">No diff payload available.</div>
      )}
    </InlineDisclosureRow>
  );
}


// Tracks which user messages have already played their send-up entrance, so the
// optimistic→delivered swap (and virtualized re-mounts) don't replay it — that
// replay read as a flicker once the bubble settled.
// Bounded, so a long-lived window does not keep a key for every message of
// every chat it ever showed. Each render moves the key to the newest end, so
// only messages that no view has rendered for a long time drop out.
const ANIMATED_USER_MESSAGE_KEY_LIMIT = 1_000;
const animatedUserMessageKeys = new Set<string>();

/** True the first time a user message renders; later renders get false. */
function claimUserMessageSendEntrance(key: string): boolean {
  const first = !animatedUserMessageKeys.delete(key);
  animatedUserMessageKeys.add(key);
  if (animatedUserMessageKeys.size > ANIMATED_USER_MESSAGE_KEY_LIMIT) {
    const oldest = animatedUserMessageKeys.values().next().value;
    if (oldest !== undefined) animatedUserMessageKeys.delete(oldest);
  }
  return first;
}

/**
 * Whether a row plays its entrance (the fade or send-up its motion wrapper
 * starts from). The rows a view opens with (a chat switch, a first open, the
 * first history read of a cold chat) appear as they are: playing it there faded
 * the whole screen in on every switch. Rows that arrive while the view is on
 * screen, and rows scrolled into view later, keep it. Each row reads it once,
 * when it mounts (`useRowEntrance`), so the gate's object never changes and
 * never re-renders a row.
 */
type RowEntranceGate = {
  viewKey: string | null;
  /** The row keys the view opened with; null until it has rows. */
  openingRowKeys: readonly string[] | null;
  openingRowKeySet: Set<string> | null;
  /** True until the opening rows have painted and the scroll restore settled. */
  opening: boolean;
};

const RowEntranceGateContext = React.createContext<RowEntranceGate | null>(null);

/** How long after its rows first commit a view still counts as opening. */
const ROW_ENTRANCE_OPENING_MS = 200;

function rowEntranceSuppressed(gate: RowEntranceGate | null, rowKey: string): boolean {
  if (!gate?.opening || !gate.openingRowKeys) return false;
  gate.openingRowKeySet ??= new Set(gate.openingRowKeys);
  return gate.openingRowKeySet.has(rowKey);
}

/** True when this row mounted after its view opened; fixed for the row's life. */
function useRowEntrance(rowKey: string): boolean {
  const gate = React.useContext(RowEntranceGateContext);
  const [playEntrance] = useState(() => !rowEntranceSuppressed(gate, rowKey));
  return playEntrance;
}

/** Stable-ish identity for an interrupt receipt row (no id on the event). */
/** Muted per-row timestamp, revealed on row hover only (lives inside an existing
 * group-hover toolbar so it adds zero layout shift). */
function RowHoverTimestamp({ iso, className }: { iso: string; className?: string }) {
  const label = formatTime(iso);
  if (!label) return null;
  return (
    <span className={cn("pointer-events-none select-none whitespace-nowrap font-sans text-[length:calc(var(--chat-font-size)*9.5/14)] tabular-nums text-fg/35", className)}>
      {label}
    </span>
  );
}

function QueueRecoveryCard({
  recoveryId,
  messageCount,
  expiresAt,
  settled,
  onRestore,
}: {
  recoveryId: string;
  messageCount: number;
  expiresAt: string;
  settled: boolean;
  onRestore?: (recoveryId: string) => Promise<boolean>;
}) {
  const expiresAtMs = Date.parse(expiresAt);
  const [expired, setExpired] = useState(
    () => !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now(),
  );
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (settled || expired) return;
    const remainingMs = expiresAtMs - Date.now();
    if (remainingMs <= 0) {
      setExpired(true);
      return;
    }
    const timer = window.setTimeout(() => setExpired(true), remainingMs);
    return () => window.clearTimeout(timer);
  }, [expired, expiresAtMs, settled]);

  if (settled || expired) return null;
  return (
    <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-border/15 bg-surface-raised/20 px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/60">
      <Warning size={11} weight="bold" className="shrink-0 text-fg/40" aria-hidden />
      <span>
        Cleared {messageCount} queued message{messageCount === 1 ? "" : "s"}.
      </span>
      {onRestore ? (
        <button
          type="button"
          disabled={restoring}
          onClick={() => {
            setRestoring(true);
            void onRestore(recoveryId).then((restored) => {
              if (restored) setExpired(true);
            }).catch(() => {
              // The pane reports the error and keeps this recovery available
              // for another attempt until its deadline.
            }).finally(() => {
              setRestoring(false);
            });
          }}
          className="shrink-0 font-medium text-[var(--chat-accent)] underline-offset-2 hover:underline disabled:cursor-wait disabled:opacity-50"
        >
          {restoring ? "Restoring…" : "Undo"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Dispatcher for an `ade_card`'s non-`open` actions.
 *
 * `<AdeCard>` filters out every action it cannot route, so before this existed
 * the schema's action row was unreachable: no `onAction` prop meant no buttons,
 * whatever the emitter sent. Two behaviours:
 *
 * - `retry` / `refresh` re-enter the card's own surface when it has a nav
 *   target. That is a real retry, not a no-op: the PR checks tab refetches on
 *   mount, which is exactly what a rate-limited CI card needs.
 * - anything else is broadcast as `ade:chat:card-action` for a host to pick up,
 *   the same extension shape as `ade:chat:open-info`.
 */
function dispatchAdeCardAction(
  card: Extract<AgentChatEvent, { type: "ade_card" }>,
  actionId: string,
  sessionId: string | null,
): void {
  if ((actionId === "retry" || actionId === "refresh") && card.navTarget) {
    navigateToAppTarget(card.navTarget);
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent("ade:chat:card-action", {
        detail: {
          actionId,
          cardId: card.cardId,
          variant: card.variant,
          ...(sessionId ? { sessionId } : {}),
          ...(card.navTarget ? { navTarget: card.navTarget } : {}),
        },
      }),
    );
  } catch {
    /* no-op */
  }
}

/**
 * Whether a text event holds a ```scene fence. Remembered per event object and
 * text length, so a settled row is scanned once and a row still growing is
 * scanned again.
 */
const sceneFenceByTextEvent = new WeakMap<object, { length: number; has: boolean }>();
function textHasSceneFence(event: { text: string }): boolean {
  const known = sceneFenceByTextEvent.get(event);
  if (known && known.length === event.text.length) return known.has;
  const has = event.text.includes("```scene");
  sceneFenceByTextEvent.set(event, { length: event.text.length, has });
  return has;
}

/**
 * A `/compact` the user sent as its own turn, on a provider where that is a
 * real compact action. A `/compact` steered into a running turn, or still
 * queued, belongs to that turn and stays an ordinary message; so does one that
 * carries attachments, which the chip could not show.
 */
function isCompactCommandMessage(
  event: TranscriptGroupedEnvelope["event"] | AgentChatEvent,
  provider: string | null | undefined,
): boolean {
  return event.type === "user_message"
    // A plain send, or a queued one delivered as its own turn.
    && (event.deliveryState === "delivered" || (!event.steerId && event.deliveryState == null))
    && !event.attachments?.length
    && !event.contextAttachments?.length
    && providerSupportsManualCompact(provider)
    && isManualCompactCommand(event.text);
}

/**
 * "N chats finished": one line. Wide enough, the titles ride along and
 * truncate; narrow, only the count shows. Either way the count opens the
 * full list, one chat per line.
 */
function SpawnCompletionGroupLine({ count, inline, items }: { count: number; inline: React.ReactNode; items: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="@container min-w-0 max-w-[var(--chat-content-width,52rem)] font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-[1.6] text-fg/45"
      data-testid="spawn-completed-line"
      data-spawn-completed-group=""
      data-open={open ? "true" : undefined}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-sm transition-colors hover:text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20"
        >
          <CheckCircle size={11} className="shrink-0 text-fg/30" aria-hidden />
          {count} chats finished
          {open ? <CaretDown size={9} className="shrink-0 text-fg/30" aria-hidden /> : <CaretRight size={9} className="shrink-0 text-fg/30" aria-hidden />}
        </button>
        {open ? null : (
          <span className="hidden min-w-0 flex-nowrap items-center gap-x-1.5 overflow-hidden @[34rem]:flex">
            {inline}
            {count > 3 ? <span className="shrink-0 text-fg/35">+{count - 3}</span> : null}
          </span>
        )}
      </div>
      {open ? <div className="mt-0.5 flex min-w-0 flex-col items-start gap-0.5 pl-[17px]">{items}</div> : null}
    </div>
  );
}

/**
 * Auto-review ids whose "Approve anyway" this window already sent. Codex takes
 * one approval per blocked action (one retry), and the list remounts rows as
 * it scrolls, so a row's own state alone would offer it again.
 */
const sentCodexAutoReviewApprovals = new Set<string>();

function CodexApproveAnywayButton({ reviewId, onApprove }: { reviewId: string; onApprove: () => void }) {
  const [sent, setSent] = React.useState(() => sentCodexAutoReviewApprovals.has(reviewId));
  return (
    <button
      type="button"
      disabled={sent}
      className="shrink-0 rounded-md border border-amber-500/30 px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-amber-200/85 transition-colors hover:bg-amber-500/15 disabled:cursor-default disabled:border-amber-500/15 disabled:text-amber-200/45 disabled:hover:bg-transparent"
      title={sent ? "Approval sent for one retry." : "Approves one retry. Codex reads it in the running turn, or on its next one."}
      onClick={() => {
        if (sentCodexAutoReviewApprovals.has(reviewId)) return;
        sentCodexAutoReviewApprovals.add(reviewId);
        setSent(true);
        onApprove();
      }}
    >
      {sent ? "Approval sent" : "Approve anyway"}
    </button>
  );
}

const AUTO_REVIEW_VERDICT_LABEL: Record<CodexAutoReviewVerdict, string> = {
  approved: "Auto-review approved",
  denied: "Auto-review blocked",
  timedOut: "Auto-review timed out",
  aborted: "Auto-review stopped",
};

/** The goal row's words; an active goal with progress reads "Goal N% done" instead. */
const GOAL_ROW_ACTION: Record<ChatGoalStatus, string> = {
  active: "Goal set",
  paused: "Goal paused",
  reached: "Goal reached",
  blocked: "Goal blocked",
  cleared: "Goal cleared",
};

function renderEvent(
  envelope: RenderEnvelope,
  options?: SpawnedChatProviderProps & {
    onApproval?: (itemId: string, decision: AgentChatApprovalDecision, responseText?: string | null, answers?: Record<string, string | string[]>) => void;
    onQuietTurnRecovery?: (args: AgentChatRecoverCodexTurnArgs) => Promise<AgentChatRecoverCodexTurnResult>;
    onRecoverContinuity?: (args: AgentChatRecoverContinuityArgs) => Promise<AgentChatContinuityRecoveryResult>;
    isScoutContinuity?: boolean;
    onRetryProviderFailure?: (turnId: string | null) => Promise<string | null>;
    /** Re-runs compaction through the pane's guarded compact action. */
    onRetryCompaction?: () => void;
    /** Merge key of the chat's latest compaction; only that divider offers Retry. */
    latestCompactionKey?: string | null;
    onChooseProviderFailureModel?: () => void;
    onRunUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
    onEditUnprocessedMessage?: (event: UserMessageEvent) => void;
    onDismissUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
    onReactToMessage?: AgentChatReactHandler;
    onOpenReactionMenu?: (menu: ChatReactionMenuState) => void;
    /** Show the subtle `↩ preview` line above this assistant reply. */
    showReplyTo?: boolean;
    /** Jump to the user message this assistant reply is answering. */
    onJumpToReplyTarget?: (targetKey: string, sourceRowKey: string) => void;
    /** True while paging older history to reach the reply-to target. */
    replyToLoading?: boolean;
    /** True briefly when the reply-to target is no longer in the transcript. */
    replyToUnavailable?: boolean;
    /** Same-turn `trackWork` metadata keyed by child chat session id (for CTO spawn rows). */
    trackedSpawnsBySessionId?: ReadonlyMap<string, CtoTrackedChatInfo>;
    /** Quiet-turn outcome shown on a completed `cto_stall_nudge` pill. */
    foldedMessageOutcome?: string | null;
    turnModel?: { label: string; modelId?: string; model?: string } | null;
    surfaceMode?: ChatSurfaceMode;
    surfaceProfile?: ChatSurfaceProfile;
    assistantLabel?: string;
    turnActive?: boolean;
    sessionTurnActive?: boolean;
    sessionEnded?: boolean;
    /** A usage limit is live for this chat — the composer pill owns the state. */
    usageLimitResumeActive?: boolean;
    onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
    respondingApprovalIds?: Set<string>;
    pendingApprovalIds?: Set<string>;
    resolvedInputStates?: Map<string, PendingInputResolution>;
    resolvedInputAnswers?: Map<string, Record<string, string | string[]>>;
    laneId?: string | null;
    sessionId?: string | null;
    runtimeName?: string | null;
    jiraIssueSnapshotsById?: ReadonlyMap<string, LaneJiraIssue>;
    onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
    onRewindFiles?: (request: { messageId: string; timestamp: string; text: string }) => void;
    turnDiffSummaries?: TurnDiffSummary[];
    /** Scroll a row into view by its stable render key (subagent jump affordances). */
    onScrollToRowKey?: (rowKey: string) => void;
    /**
     * A narration line that is not its turn's last reply. Its hover actions
     * float below it instead of reserving a strip, so a run of short progress
     * lines reads as one passage rather than three lines apart.
     */
    interimText?: boolean;
    /**
     * The last reply of a turn whose turn-end line is drawn. Its hover time and
     * Copy float into the gap above that line instead of reserving a strip.
     */
    turnEndText?: boolean;
    /** Interrupt-receipt identities whose queued messages already ran → collapse. */
    staleInterruptReceipts?: Set<string>;
    /** True when a host is listening for `ade:chat:open-info` (see the registry). */
    chatInfoHostAvailable?: boolean;
    /** Cancel an ADE-owned queued message by uuid (stop-receipt affordance). */
    onCancelQueuedMessage?: (uuid: string) => void;
    onRestoreCancelledQueue?: (recoveryId: string) => Promise<boolean>;
    settledQueueRecoveryIds?: Set<string>;
    /** Unsent subagent answers (`subagent_answer_unsent` details) already sent to the main agent. */
    sentSubagentAnswers?: Set<string>;
    /** Stop one running subagent / background task by provider task id. */
    onStopSubagent?: (taskId: string) => void;
    /**
     * True for the single trailing streaming assistant text row of a visible
     * main transcript — the only row whose growth is paced.
     */
    pacedTextReveal?: boolean;
    /** This reasoning row is the newest row of the live turn and still streaming. */
    liveThinking?: boolean;
    /** The row is in a side chat's transcript (`SideChatTranscriptContext`). */
    sideChatTranscript?: boolean;
    /** False for a row the view opened with: it appears without its entrance (`RowEntranceGate`). */
    playEntrance?: boolean;
  }
) {
  const event = envelope.event;
  // False only for a row the view opened with (no entrance on a switch).
  const playEntrance = options?.playEntrance !== false;

  // One rule for "this row draws nothing", shared with Thought-run merging.
  if (transcriptEventDrawsNothing(event, options)) return null;

  // A jump to a spawned chat. A child that ran on this chat's machine lives
  // there too, so the jump carries this chat's pin; without it a chat on
  // another machine is focused against the tab's machine and resolves to
  // nothing. A child that ran elsewhere (`childMachineName`) is left to the
  // Work list, which knows every machine's sessions. Its lane is passed only
  // when known: the listener otherwise resolves the child's own lane, where
  // this chat's lane would open the wrong one.
  const openSpawnedChat = (
    childSessionId: string | null | undefined,
    childLaneId: string | null,
    childMachineName?: string | null,
  ) => navigateToSpawnedChat(childSessionId, childLaneId, childMachineName ? null : options?.runtimePin ?? null);

  if (event.type === "model_handoff") {
    // Same-provider handoffs never reach here: they are dropped upstream by
    // `isSameProviderModelHandoffEvent` so they do not mount an empty row.
    const fromLabel = providerDisplayLabel(event.fromProvider, "Previous model");
    const toLabel = providerDisplayLabel(event.toProvider, "New model");
    return (
      <div
        className="my-3 flex items-center gap-2 font-sans text-fg/50"
        data-testid="model-handoff-event"
        aria-label={`Model handoff from ${fromLabel} to ${toLabel}`}
        title={`Model handoff from ${fromLabel} to ${toLabel}`}
      >
        <span className="h-px flex-1 bg-fg/[0.08]" />
        <span className="inline-flex h-6 shrink-0 items-center gap-2 leading-none">
          <span
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden [&_svg]:block"
            data-model-handoff-provider={event.fromProvider}
            aria-label={fromLabel}
          >
            <ProviderLogo family={event.fromProvider} size={20} />
          </span>
          <span className="text-[11px] font-semibold leading-none text-fg/45">
            Handoff
          </span>
          <ArrowRight size={14} weight="bold" className="block shrink-0" aria-hidden />
          <span
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden [&_svg]:block"
            data-model-handoff-provider={event.toProvider}
            aria-label={toLabel}
          >
            <ProviderLogo family={event.toProvider} size={20} />
          </span>
        </span>
        <span className="h-px flex-1 bg-fg/[0.08]" />
      </div>
    );
  }

  if (event.type === "scheduled_wake_divider") {
    const reason = event.reason?.trim();
    return (
      <div
        className="my-3 flex items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-200/65"
        data-scheduled-wake-id={event.scheduleId}
      >
        <span className="h-px flex-1 bg-amber-200/[0.08]" />
        <span className="shrink-0">⏰ Woke on schedule · {formatTime(event.firedAt)}{reason ? ` · ${reason}` : ""}{event.late ? " · late" : ""}</span>
        <span className="h-px flex-1 bg-amber-200/[0.08]" />
      </div>
    );
  }

  /* ── Spawn-completion header ── */
  if (event.type === "spawn_wake_divider") {
    // One line: who came back, how it ended, and the first line of what it
    // said. The wake message the agent read is the same news, so its bubble
    // is not drawn (see the user_message branch below).
    const firstLine = event.summary?.split("\n")[0]?.trim() ?? "";
    // A failed or stopped turn's summary is its status ("Turn failed."); do
    // not print it twice.
    const summary = event.status === "completed" && !/^(Subagent|Chat) turn finished\.$/.test(firstLine) ? firstLine : "";
    const StatusIcon = event.status === "completed" ? CheckCircle : event.status === "failed" ? XCircle : Circle;
    const statusLabel = event.status === "completed" ? "done" : event.status === "failed" ? "failed" : "stopped";
    const statusTone = event.status === "completed" ? "text-emerald-300/85" : event.status === "failed" ? "text-red-300/85" : "text-fg/45";
    return (
      <div className="my-3 flex items-center gap-2" data-spawn-wake-child={event.childSessionId}>
        <span className="h-px w-4 shrink-0 bg-violet-300/[0.12]" />
        <button
          type="button"
          onClick={() => openSpawnedChat(event.childSessionId, null, event.childMachineName)}
          className="group inline-flex min-w-0 max-w-[var(--chat-content-width,52rem)] items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-fg/55 transition-colors hover:bg-fg/[0.05] hover:text-fg/80"
          title={`Open ${event.spawnKind === "peer" ? "chat" : "subagent"} "${event.childTitle}"`}
        >
          {event.bot
            ? <FoldedBotFace botId={event.bot.botId} savedLook={event.bot.look} />
            : <Robot size={12} weight="duotone" className="shrink-0 text-violet-300/80" aria-hidden />}
          <span className="max-w-[16rem] shrink-0 truncate font-medium text-fg/80">{event.childTitle}</span>
          <span className={cn("inline-flex shrink-0 items-center gap-1", statusTone)}>
            <StatusIcon size={11} weight="fill" aria-hidden />
            {statusLabel}
          </span>
          {event.childMachineName ? <span className="shrink-0 text-fg/40">· {event.childMachineName}</span> : null}
          {summary ? <span data-chat-find-text="" className="min-w-0 truncate text-fg/45">· {summary}</span> : null}
          <CaretRight size={10} weight="bold" className="shrink-0 text-fg/35 group-hover:text-fg/60" aria-hidden />
        </button>
        <span className="h-px min-w-4 flex-1 bg-violet-300/[0.12]" />
      </div>
    );
  }

  /* ── Board move ──
     A board move is not a message the user typed, so it must not read as one.
     It is a state change the user made to the row, and the sentence ADE sent on
     their behalf is the consequence — so it renders as a divider (the same
     hairline-and-cutout language as every other "something happened here" rule)
     with the exact text the agent received folded underneath it, quiet and
     centred. Rendering it as a user bubble would put words in the user's mouth
     that they never wrote. */
  // One decision for what a user-message row shows (`userMessageBody.ts`);
  // find (⌘F) searches the same text.
  // A subagent's report draws nothing here (`transcriptEventDrawsNothing`, at
  // the top): the spawn_wake_divider row above it already says who came back
  // and what it said. The agent still reads the message; the user does not
  // need it twice.
  const userBody = event.type === "user_message" ? resolveUserMessageBody(event) : null;
  if (userBody?.kind === "board-move") {
    const boardMove = userBody.move;
    return (
      <div className="my-3 flex flex-col gap-1" data-board-move-to={boardMove.to}>
        <div className="flex items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/45">
          <span className="h-px flex-1 bg-fg/[0.08]" />
          <span className="shrink-0">
            Moved on the board · {WORK_BOARD_COLUMN_LABEL[boardMove.from]} → {WORK_BOARD_COLUMN_LABEL[boardMove.to]}
          </span>
          <span className="h-px flex-1 bg-fg/[0.08]" />
        </div>
        <p data-chat-find-text="" className="mx-auto max-w-[var(--chat-content-width,52rem)] text-center font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-relaxed text-fg/55">
          {userBody.line}
        </p>
      </div>
    );
  }

  /* ── PR Watch / Ship wake, terminal watch wake ──
     ADE woke the agent because its pull request changed (or a watched
     terminal printed something). The user did not
     write this message, so it is never a user bubble. A PR wake is one divider
     line (`PrWatchWakeLine`); a terminal wake is a card. Either way the exact
     text the agent read sits folded underneath. */
  if (event.type === "user_message" && userBody?.kind === "wake-card") {
    const prWatchWake = userBody.wake;
    if (prWatchWake.card.variant === "pr_watch_wake") {
      return <PrWatchWakeLine card={prWatchWake.card} wakeText={event.text} watchId={prWatchWake.watchId} sessionId={options?.sessionId ?? null} />;
    }
    const card: Extract<AgentChatEvent, { type: "ade_card" }> = { ...prWatchWake.card, type: "ade_card" };
    return (
      <div className="my-2 flex flex-col gap-1" data-pr-watch-wake={prWatchWake.watchId}>
        <AdeCard
          card={card}
          onAction={(actionId) => dispatchAdeCardAction(card, actionId, options?.sessionId ?? null)}
        />
        <details className="group mx-1 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/45">
          <summary className="cursor-pointer select-none list-none hover:text-fg/70">
            <span className="group-open:hidden">What the agent was told</span>
            <span className="hidden group-open:inline">Hide what the agent was told</span>
          </summary>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded-md border border-fg/[0.06] bg-fg/[0.02] p-2 font-sans leading-relaxed text-fg/60">
            {event.text}
          </pre>
        </details>
      </div>
    );
  }

  /* ── Compact command ──
     `/compact` is an action, not something the user said: the compaction line
     under it carries the result. A quiet chip keeps the record of who asked
     without a full message bubble. */
  if (event.type === "user_message" && isCompactCommandMessage(event, options?.sessionProvider)) {
    return (
      <div className="flex w-full justify-end" data-chat-compact-command="">
        <span
          title={event.displayText?.trim() || event.text.trim()}
          className="inline-flex max-w-[82%] items-center rounded-full border border-fg/[0.08] bg-fg/[0.03] px-2.5 py-1 font-mono text-[length:calc(var(--chat-font-size)*11.5/14)] text-fg/55"
        >
          <span className="min-w-0 truncate">{event.displayText?.trim() || event.text.trim()}</span>
        </span>
      </div>
    );
  }

  /* ── Folded message ──
     Another agent, an automation, or a schedule sent it: one quiet line on the
     user side that opens to the full text (`FoldedMessageRow`). */
  if (event.type === "user_message" && userBody?.kind === "folded") {
    const hasAttachments = Boolean(event.attachments?.length || event.contextAttachments?.length);
    return (
      <div className="flex min-w-0 max-w-full w-full flex-col items-end">
        <FoldedMessageRow
          fold={userBody.fold}
          outcome={options?.foldedMessageOutcome}
          timestamp={envelope.timestampSynthetic === true ? null : envelope.timestamp}
          onOpenChat={(sessionId) => openSpawnedChat(sessionId, null)}
          onOpenWorkspacePath={options?.onOpenWorkspacePath}
          attachments={hasAttachments ? (
            <div data-ade-find-skip="" className="mt-2">
              <UserMessageIssueContext
                attachments={event.attachments ?? []}
                contextAttachments={event.contextAttachments ?? []}
                jiraIssueSnapshotsById={options?.jiraIssueSnapshotsById}
                mode={options?.surfaceMode ?? "standard"}
                sessionId={options?.sessionId}
                accepted={userMessageAttachmentsAccepted(event)}
              />
            </div>
          ) : null}
        />
        <UserMessageStatusRow
          event={event}
          onRunUnprocessedMessage={options?.onRunUnprocessedMessage}
          onEditUnprocessedMessage={options?.onEditUnprocessedMessage}
          onDismissUnprocessedMessage={options?.onDismissUnprocessedMessage}
          quiet={options?.surfaceProfile === "persistent_identity"}
        />
      </div>
    );
  }

  /* ── User message ── */
  if (event.type === "user_message" && userBody) {
    const playSendEntrance = claimUserMessageSendEntrance(envelope.key) && playEntrance;
    const copyText = userMessageCopyText(event);
    const metadataKind = event.metadata?.hideFullPrompt === true && typeof event.metadata?.kind === "string"
      ? event.metadata.kind
      : null;
    const remoteMcpLabel = typeof event.metadata?.remoteMcp?.label === "string"
      ? event.metadata.remoteMcp.label.trim()
      : event.metadata?.sideChat
        ? "your side chat"
        : "";
    // Lane sharing: a guest's message names its author (set by the host).
    // The owner's own messages stay unlabelled, as before.
    const guestAuthor = parseMessageAuthor(event.metadata?.author);
    const guestAuthorLabel = guestAuthor?.kind === "guest" ? (guestAuthor.name?.trim() || "A guest") : null;
    // A brief handoff's first message is the hidden brief. The thread marks it
    // with a line, like the fork line, not with a label inside the bubble.
    const handoffBriefLabel = metadataKind === "handoff"
      ? "Started from a brief of the previous chat"
      : metadataKind === "cross_machine_handoff"
        ? "Continued from another computer"
        : null;
    return (
      <motion.div
        className="flex min-w-0 max-w-full w-full flex-col items-end overflow-visible"
        style={{ transformOrigin: "bottom right" }}
        initial={playSendEntrance ? { opacity: 0, y: 14 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
      >
        {handoffBriefLabel ? (
          <ChatOriginDivider
            className="mb-3"
            testId="handoff-brief-divider"
            label={handoffBriefLabel}
            icon={metadataKind === "cross_machine_handoff"
              ? <CloudArrowUp size={12} weight="regular" className="opacity-80" aria-hidden />
              : <ArrowBendUpRight size={12} weight="regular" className="opacity-80" aria-hidden />}
          />
        ) : null}
        {/* The bubble's width box, so a reaction can sit on its outer corner
            without being clipped by the bubble's own overflow. */}
        <div className="relative flex min-w-0 max-w-[82%] justify-end">
        <div
          className={cn(
            GLASS_CARD_CLASS,
            "ade-chat-message-card-user group group/user-card relative min-w-0 max-w-full overflow-hidden px-[length:var(--chat-bubble-user-px)] py-[length:var(--chat-bubble-user-py)]",
          )}
          style={MESSAGE_CARD_STYLE}
          data-chat-user-message-card=""
          // ⌘F searches the bubble's text; its hover actions, review card and
          // attachments are marked to skip.
          data-chat-find-text=""
        >
          {/* Frosted so the actions stay legible over a long first line or a
              brief's heading, instead of printing on top of the words. The
              blur comes with the hover that shows them: a backdrop-filter on
              the page, even an invisible one, makes Chromium on macOS redraw
              the whole window for every change. */}
          <div data-ade-find-skip="" className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1 rounded-md bg-black/30 px-1 py-0.5 opacity-0 transition-opacity duration-200 group-hover/user-card:opacity-100 group-hover/user-card:backdrop-blur-md focus-within:opacity-100 focus-within:backdrop-blur-md">
            {/* When the person sent it: a send held while its computer woke
                carries that time (`sentAt`); the row's own is when it got there. */}
            {envelope.timestampSynthetic === true && !event.sentAt
              ? null
              // On the accent bubble: the page's text colour is dark on a light theme.
              : <RowHoverTimestamp iso={event.sentAt ?? envelope.timestamp} className="mr-0.5 text-[color:var(--chat-user-timestamp)]" />}
            {event.messageId && options?.onRewindFiles ? (
              <button
                type="button"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-white/45 transition-colors hover:bg-amber-300/12 hover:text-[#fef3c7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/45"
                title="Undo the file changes the agent made after this message. Conversation stays intact."
                aria-label="Undo file changes after this message"
                onClick={() => options.onRewindFiles?.({
                  messageId: event.messageId!,
                  timestamp: envelope.timestamp,
                  text: extractTypedUserPreviewText(event.displayText?.trim() || event.text),
                })}
              >
                <span aria-hidden>↶</span>
              </button>
            ) : null}
            {copyText.trim() || event.metadata?.hideFullPrompt === true
              ? <MessageCopyButton value={copyText} />
              : null}
          </div>
          {(() => {
            const body = userBody;
            switch (body.kind) {
              case "brief":
                return body.text ? (
                  <ChipText className="whitespace-pre-wrap break-words text-[length:var(--chat-font-size)] font-medium leading-[1.7] text-white" text={body.text} attachments={event.attachments} />
                ) : null;
              case "review":
                return (
                  <div className="flex min-w-0 flex-col gap-2">
                    <div data-ade-find-skip="" className="contents">
                      <ThreadReviewSentCard comments={body.comments} />
                    </div>
                    {body.typed ? <UserTypedText text={body.typed} onOpenWorkspacePath={options?.onOpenWorkspacePath} /> : null}
                  </div>
                );
              case "typed":
                return body.text ? <UserTypedText text={body.text} onOpenWorkspacePath={options?.onOpenWorkspacePath} /> : null;
              case "text":
                return body.markdown ? (
                  <MarkdownBlock markdown={body.text} tone="bubble" onOpenWorkspacePath={options?.onOpenWorkspacePath} />
                ) : (
                  <ChipText className="whitespace-pre-wrap break-words text-[length:var(--chat-font-size)] leading-[1.7] text-white" text={body.text} attachments={event.attachments} />
                );
              case "chips":
                // Prompts render in full, however long.
                return (
                  <div className="whitespace-pre-wrap break-words text-[length:var(--chat-font-size)] leading-[1.7] text-white">
                    {body.chips.length ? (
                      <span className="mr-1 inline-flex flex-wrap items-baseline gap-1 align-baseline">
                        {body.chips.map((label, idx) => (
                          <span
                            key={`ios-chip-${idx}`}
                            className="mx-0.5 inline-flex max-w-[260px] translate-y-[1px] items-center gap-1.5 rounded-md border border-cyan-300/22 bg-cyan-500/12 px-2 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] leading-5 text-[#ecfeff]/85 align-baseline"
                            title={label}
                            data-testid="user-message-ios-context-chip"
                          >
                            <span className="max-w-[200px] truncate">{label}</span>
                          </span>
                        ))}
                      </span>
                    ) : null}
                    {body.segments ? <ChatContextSegments segments={body.segments} /> : body.rest}
                  </div>
                );
              case "wake-card":
              case "folded":
                // Returned above (as is `board-move`), never as a bubble.
                return null;
              default: {
                // Exhaustive: a new kind is a compile error here.
                const unhandled: never = body;
                return unhandled;
              }
            }
          })()}
          {event.attachments?.length || event.contextAttachments?.length ? (
            <div data-ade-find-skip="" className="contents">
              <UserMessageIssueContext
                attachments={event.attachments ?? []}
                contextAttachments={event.contextAttachments ?? []}
                jiraIssueSnapshotsById={options?.jiraIssueSnapshotsById}
                mode={options?.surfaceMode ?? "standard"}
                sessionId={options?.sessionId}
                accepted={userMessageAttachmentsAccepted(event)}
              />
            </div>
          ) : null}
          <div data-ade-find-skip="" className="contents">
            <UserMessageSendConfirmations event={event} entrance={playEntrance} />
          </div>
          {remoteMcpLabel ? (
            <div
              data-ade-find-skip=""
              className="mt-2 text-right font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45"
            >
              via {remoteMcpLabel}
            </div>
          ) : null}
          {guestAuthorLabel ? (
            <div
              data-ade-find-skip=""
              data-testid="chat-user-message-author"
              className="mt-2 truncate text-right font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/55"
              title={guestAuthorLabel}
            >
              From {guestAuthorLabel}
            </div>
          ) : null}
        </div>
        {event.metadata?.ctoReaction ? (
          <UserMessageReaction emoji={event.metadata.ctoReaction.emoji} by={options?.assistantLabel?.trim() || "CTO"} />
        ) : null}
        </div>
        <UserMessageStatusRow
          event={event}
          onRunUnprocessedMessage={options?.onRunUnprocessedMessage}
          onEditUnprocessedMessage={options?.onEditUnprocessedMessage}
          onDismissUnprocessedMessage={options?.onDismissUnprocessedMessage}
          quiet={options?.surfaceProfile === "persistent_identity"}
        />
        <CloudQueuedBubbleStatus event={event} />
      </motion.div>
    );
  }

  /* ── Agent text ── */
  if (event.type === "text") {
    // In a side chat, a send block reads as a "Sent to the main chat" note,
    // and Copy takes the same text the row shows.
    const shownText = options?.sideChatTranscript ? sideChatSendBlocksToMarkdown(event.text) : event.text;
    // Null for a reply with no id to name it by: it takes no reaction.
    const reactKey = assistantMessageReactionKey(event);
    return (
      <motion.div
        // `overflow-x-clip`, not `overflow-hidden`: an interim row's hover
        // actions float below the row, and `hidden` would clip them.
        className="flex min-w-0 max-w-full w-full justify-start overflow-x-clip"
        // The reply's first words are readable on their first frame: the row
        // settles from 0.8, not from nothing, so the fade never holds back
        // text the person is waiting for.
        initial={playEntrance ? { opacity: 0.8 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.14, ease: "easeOut" }}
      >
        {/* Unbubbled assistant prose — plain markdown on the flat canvas (Codex reference). */}
        <div
          className="group relative min-w-0 max-w-full overflow-visible py-0.5 text-[length:var(--chat-font-size)] leading-[1.7]"
          data-assistant-react-key={reactKey ?? undefined}
          onContextMenu={(mouseEvent) => {
            if (!reactKey || !options?.onReactToMessage || !options?.onOpenReactionMenu || mouseEvent.defaultPrevented) return;
            const target = mouseEvent.target instanceof HTMLElement ? mouseEvent.target : null;
            if (target?.closest('a, button, input, textarea, select, [role="button"], [data-thread-comment-ignore], [data-radix-popper-content-wrapper]')) return;
            const sel = typeof window !== "undefined" ? window.getSelection() : null;
            const rawSelected = sel && !sel.isCollapsed && sel.anchorNode && mouseEvent.currentTarget.contains(sel.anchorNode)
              ? sel.toString().trim()
              : "";
            const part = rawSelected ? normalizeChatReactionPart({ quote: rawSelected }) : null;
            const existingPartEmoji = part
              ? (event.partReactions?.find((entry) => entry.id === part.id)?.emoji ?? null)
              : null;
            mouseEvent.preventDefault();
            options.onOpenReactionMenu({
              targetKey: reactKey,
              x: mouseEvent.clientX,
              y: mouseEvent.clientY,
              mode: "contextmenu",
              current: part ? existingPartEmoji : (event.userReaction ?? null),
              part,
              copyText: shownText,
              selectedText: rawSelected || null,
            });
          }}
          onDoubleClick={(mouseEvent) => {
            if (!reactKey || !options?.onReactToMessage || !options?.onOpenReactionMenu || mouseEvent.defaultPrevented) return;
            const target = mouseEvent.target instanceof HTMLElement ? mouseEvent.target : null;
            if (target?.closest('a, button, input, textarea, select, [role="button"], [data-thread-comment-ignore], [data-radix-popper-content-wrapper]')) return;
            // Do not call preventDefault(): native double-click word selection stays intact.
            options.onOpenReactionMenu({
              targetKey: reactKey,
              x: mouseEvent.clientX,
              y: mouseEvent.clientY,
              mode: "doubleclick",
              current: event.userReaction ?? null,
              part: null,
              copyText: shownText,
              selectedText: null,
            });
          }}
        >
          {options?.showReplyTo && event.replyTo ? (
            <div className="mb-1 flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                data-testid="assistant-reply-to-indicator"
                data-reply-target-key={event.replyTo.targetKey}
                onClick={() => options.onJumpToReplyTarget?.(event.replyTo!.targetKey, envelope.key)}
                className="inline-flex max-w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 -ml-1 text-left font-sans text-[11.5px] leading-tight text-fg/42 transition-colors hover:bg-fg/[0.05] hover:text-fg/68 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20"
                title={event.replyTo.preview ? `Jump to message: ${event.replyTo.preview}` : "Jump to original message"}
              >
                <ArrowBendUpLeft size={11} weight="bold" className="shrink-0 opacity-75" aria-hidden />
                <span className="truncate">
                  {options.replyToLoading
                    ? "Loading earlier message…"
                    : options.replyToUnavailable
                      ? "Original message unavailable"
                      : event.replyTo.preview || "Earlier message"}
                </span>
              </button>
            </div>
          ) : null}
          <AssistantTextBody
            text={shownText}
            paced={options?.pacedTextReveal === true}
            onOpenWorkspacePath={options?.onOpenWorkspacePath}
            // NOT the render key. A scene's still is filed on disk under this
            // and looked up again on every reopen, and the render key carries
            // the event's index in the events array — so prepending an older
            // page moved it, the lookup missed, and the scene ran again and
            // filed a second picture. Derived with the row, in
            // `chatTranscriptRows`, so there is one owner of that identity.
            sceneScopeKey={envelope.sceneScopeKey}
            // This row's OWN turn, not the session's. `sessionTurnActive` is
            // true for every row in the transcript while any turn runs, so a
            // scene drawn three turns ago came back to life — and re-executed
            // its script — the moment the user scrolled to it during a later
            // turn. `turnActive` is already scoped to the row's turn id.
            sceneLive={Boolean(options?.turnActive)}
            commentKey={options?.turnActive || options?.pacedTextReveal === true
              ? undefined
              : envelope.sceneScopeKey ?? envelope.key}
          />
          {/* A finished turn's last reply: an inline sponsored line may end it (ADE Cloud chats only). */}
          {options?.turnEndText && event.turnId ? <SponsoredInlineOutlet turnId={event.turnId} /> : null}
          {/* Hover actions sit in their own line under the prose, never on it:
              pinned over the text's top-right corner they covered the end of a
              short line (interim narration) and the first line of a long one.
              Interim narration and a finished turn's last reply float that line
              into the gap below instead of reserving it: there it was an empty
              strip above the next row or the turn-end line. */}
          <AssistantReplyFooter
            className="pointer-events-none absolute left-0 top-full z-20 flex min-h-5 flex-wrap items-center gap-1 group-hover:pointer-events-auto focus-within:pointer-events-auto"
            floating
            reaction={reactKey && (options?.onReactToMessage || event.userReaction || event.partReactions?.length)
              ? {
                  targetKey: reactKey,
                  current: event.userReaction ?? null,
                  partReactions: event.partReactions,
                  messageText: shownText,
                  onReact: options?.onReactToMessage,
                }
              : null}
            hoverActions={<>
              {event.originTimestamp || envelope.timestampSynthetic !== true
                ? <RowHoverTimestamp iso={event.originTimestamp ?? envelope.timestamp} className="mr-0.5" />
                : null}
              <MessageCopyButton value={shownText} iconOnly />
            </>}
          />
        </div>
      </motion.div>
    );
  }

  /* ── Command ── */
  if (event.type === "command") {
    return <CommandEventCard event={event} />;
  }

  /* ── File change ── */
  if (event.type === "file_change") {
    return <FileChangeEventCard event={event} />;
  }

  /* ── Plan ── */
  if (event.type === "plan") {
    return (
      <CodexPlanCard
        event={event}
        onOpenInfo={() => openChatInfoFromActivity(options?.sessionId, null)}
      />
    );
  }

  /* ── Task list (the chat's one; see shared/chatTaskList.ts) ── */
  if (event.type === "task_list") {
    return <ChatTaskListCard list={event.list} sessionId={options?.sessionId} />;
  }

  /* ── Web Search ── */
  if (event.type === "web_search") {
    const isRunning = event.status === "running";
    const isFailed = event.status === "failed";
    return (
      <motion.div
        initial={playEntrance ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.12, ease: "easeOut" }}
        className={cn(
          "group relative overflow-hidden rounded-xl border p-0",
          isFailed
            ? "border-red-500/12 bg-gradient-to-br from-red-950/20 to-red-950/5"
            : "border-cyan-500/10 bg-gradient-to-br from-cyan-950/25 via-(color:--color-surface-recessed) to-(color:--chat-canvas-bg)",
        )}
      >
        {/* Subtle top accent line */}
        <div className={cn(
          "h-px w-full",
          isFailed ? "bg-gradient-to-r from-transparent via-red-500/30 to-transparent"
            : "bg-gradient-to-r from-transparent via-cyan-400/25 to-transparent",
        )} />
        <div className="flex items-start gap-3 px-4 py-3.5">
          <div className={cn(
            "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl",
            isFailed ? "bg-red-500/10" : "bg-cyan-500/10",
            isRunning && "ade-glow-pulse",
          )}>
            {isRunning ? (
              <ChatStatusGlyph status="working" size={15} />
            ) : isFailed ? (
              <XCircle size={15} weight="bold" className="text-red-400/80" />
            ) : (
              <Globe size={15} weight="bold" className="text-cyan-400/70" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={cn(
                "font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium",
                isFailed ? "text-red-300/60" : "text-cyan-300/50",
              )}>
                Web search
              </span>
              {event.action ? (
                <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/25">{event.action}</span>
              ) : null}
              {isRunning ? (
                <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-cyan-400/40">searching...</span>
              ) : null}
            </div>
            <div className={cn(
              "mt-1.5 text-[length:calc(var(--chat-font-size)*13/14)] leading-relaxed",
              isFailed ? "text-red-200/70" : "text-fg/80",
            )}>
              <MagnifyingGlass size={12} weight="bold" className="mr-1.5 inline text-fg/30" />
              {event.query}
            </div>
            {event.results?.length ? (
              <WebSearchResultList results={event.results} resultsTotal={event.resultsTotal} isFailed={isFailed} />
            ) : event.actions?.length ? (
              <WebSearchActionList actions={event.actions} isFailed={isFailed} />
            ) : null}
          </div>
        </div>
      </motion.div>
    );
  }

  if (event.type === "codex_image_generation" || event.type === "generated_media") {
    return <GeneratedMediaCard event={event} />;
  }

  if (event.type === "codex_image_view") {
    return <CodexImageViewLine event={event} siblings={envelope.imageViewSiblings} />;
  }

  /* ── Auto Approval Review (Guardian) ── */
  if (event.type === "auto_approval_review") {
    const isStarted = event.reviewStatus === "started";
    // Codex 0.172 sends a verdict; a row from before that read as approved.
    const verdict = isStarted ? null : event.verdict ?? "approved";
    const blocked = verdict === "denied";
    const label = verdict ? AUTO_REVIEW_VERDICT_LABEL[verdict] ?? "Auto-review approved" : "Auto-review checking";
    const reviewId = event.reviewId;
    const canApprove = blocked && event.overridable === true && reviewId != null && options?.onApproval != null;
    return (
      <div className={cn(
        "rounded-lg border px-3.5 py-2",
        blocked ? "border-amber-500/20 bg-amber-500/[0.05]" : "border-indigo-500/10 bg-indigo-500/[0.04]",
      )}>
        <div className="flex items-center gap-2.5">
          {isStarted ? (
            <ChatStatusGlyph status="working" size={13} />
          ) : blocked ? (
            <ShieldWarning size={13} weight="bold" className="shrink-0 text-amber-400/75" />
          ) : (
            <ShieldCheck size={13} weight="bold" className="shrink-0 text-indigo-400/60" />
          )}
          <span className={cn(
            "shrink-0 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium",
            blocked ? "text-amber-300/80" : "text-indigo-300/55",
          )}>
            {label}{event.riskLevel ? ` · ${event.riskLevel} risk` : ""}
          </span>
          {event.action ? (
            <span className="min-w-0 flex-1 truncate font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/40" title={event.action}>{event.action}</span>
          ) : <span className="flex-1" />}
          {canApprove ? (
            <CodexApproveAnywayButton
              reviewId={reviewId}
              onApprove={() => options?.onApproval?.(codexAutoReviewItemId(reviewId), "accept")}
            />
          ) : null}
        </div>
        {event.review ? (
          <details className="group mt-1 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/45">
            <summary className="cursor-pointer select-none list-none hover:text-fg/70">
              <span className="group-open:hidden">Why</span>
              <span className="hidden group-open:inline">Hide why</span>
            </summary>
            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed text-fg/60">{event.review}</p>
          </details>
        ) : null}
      </div>
    );
  }

  /* ── Turn details: the turn's diagnostics and recovery receipt, one row ── */
  if (event.type === "turn_details") {
    return <TurnDetailsDisclosure event={event} />;
  }

  /* ── A dynamic workflow's script: the run's plan, one quiet line ── */
  if (event.type === "workflow_script") {
    return <WorkflowScriptRow event={event} />;
  }

  /* ── Subagent cards: running (spawn) and settled (result), which is the
        same row converted in place. A lone card and a `subagent_card_grid`
        run render through the same grid, so a card joining a lone one keeps
        it mounted. ── */
  if (
    event.type === "subagent_spawn_anchor"
    || event.type === "subagent_result_card"
    || event.type === "subagent_card_grid"
    || event.type === "subagent_stopped_group"
  ) {
    // The CTO thread draws what it started as quiet rows, not cards
    // (`ctoTranscriptRows` splits a stopped run back into its cards).
    if (options?.surfaceProfile === "persistent_identity" && event.type !== "subagent_stopped_group") {
      return (
        <CtoSpawnRows
          members={event.type === "subagent_card_grid" ? event.members : [{ key: envelope.key, timestamp: envelope.timestamp, event }]}
          sessionProvider={options.sessionProvider ?? null}
          runtimePin={options.runtimePin ?? null}
          onOpenTranscript={options.chatInfoHostAvailable ? (taskId: string) => openChatInfoFromActivity(options.sessionId, taskId) : undefined}
          onStopSubagent={options.onStopSubagent}
          trackedBySessionId={options.trackedSpawnsBySessionId}
        />
      );
    }
    return renderSubagentTimelineRow({ key: envelope.key, timestamp: envelope.timestamp, event }, {
      ...options,
      onOpenChatInfo: (taskId) => openChatInfoFromActivity(options?.sessionId, taskId),
    });
  }

  /* ── Background commands: one compact row per run of consecutive jobs
        (a lone job is a run of one), live from spawn through finish ── */
  if (event.type === "background_job_line" || event.type === "background_job_group") {
    return (
      <BackgroundJobRunRow
        members={event.type === "background_job_group"
          ? event.members
          : [{ key: envelope.key, timestamp: envelope.timestamp, event }]}
        sessionEnded={options?.sessionEnded}
        // Same channel the subagent card uses: the pane listens for
        // `ade:chat:open-info` and opens the agents tab, where background jobs
        // live. A null taskId opens the tab without selecting one. Omitted on a
        // host with no actions pane, so `open` never does nothing.
        onOpenJob={options?.chatInfoHostAvailable
          ? (taskId) => openChatInfoFromActivity(options?.sessionId, taskId)
          : undefined}
        onStop={options?.onStopSubagent ? (id) => options.onStopSubagent?.(id) : undefined}
      />
    );
  }

  /* ── Structured Question ── */
  if (event.type === "structured_question") {
    return (
      <div className={cn(GLASS_CARD_CLASS, "p-4")} style={MESSAGE_CARD_STYLE}>
        <div className="mb-2 flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--chat-radius-pill)] border border-[var(--chat-accent-faint)] bg-[var(--chat-accent-faint)]">
            <ChatCircleText size={13} weight="bold" className="text-[var(--chat-accent)]" />
          </span>
          <span className="font-mono text-[length:calc(var(--chat-font-size)*11/14)] font-bold uppercase tracking-widest text-[var(--chat-accent)]">Agent Question</span>
        </div>
        <div className="rounded-[max(0px,calc(var(--chat-radius-card)-6px))] border border-[color:color-mix(in_srgb,var(--chat-accent)_18%,transparent)] bg-[color:color-mix(in_srgb,var(--chat-accent)_8%,transparent)] px-4 py-3 text-[length:calc(var(--chat-font-size)*12.5/14)] leading-[1.65] text-fg/85">
          {event.question}
        </div>
        {event.options?.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {event.options.map((option) => (
              <button
                key={option.value}
                type="button"
                className="border border-accent/40 bg-transparent px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-bold uppercase tracking-wider text-fg/70 transition-colors hover:bg-accent/15"
                onClick={() => options?.onApproval?.(event.itemId, "accept", option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="mt-2 font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-muted-fg/35">or type a custom answer</div>
      </div>
    );
  }

  /* ── Tool Use Summary ── */
  if (event.type === "tool_use_summary") {
    const summaryText = event.summary;
    const toolCount = event.toolUseIds.length;
    return (
      <InlineDisclosureRow
        defaultOpen={summaryText.length <= 120}
        summary={
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[length:calc(var(--chat-font-size)*11/14)] text-fg/52">
            <span className="inline-flex h-1.5 w-1.5 rounded-full bg-white/30" />
            <Info size={11} weight="regular" className="text-fg/34" />
            <span className="font-medium text-fg/62">Tool summary</span>
            <span className="text-[length:calc(var(--chat-font-size)*10/14)] text-fg/35">{toolCount} tool{toolCount === 1 ? "" : "s"}</span>
            <span className="flex-1 truncate text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45">{summarizeInlineText(summaryText, 100)}</span>
          </div>
        }
      >
        <div className="text-[length:calc(var(--chat-font-size)*12/14)] leading-relaxed text-fg/65">{summaryText}</div>
      </InlineDisclosureRow>
    );
  }

  /* ── Context Compaction ── */
  if (event.type === "codex_context_compaction" || event.type === "context_compact") {
    const compactEvent = event.type === "context_compact"
      ? event
      : {
          type: "context_compact" as const,
          trigger: event.trigger,
          state: event.state,
          turnId: event.turnId,
          compactionId: event.compactionId ?? event.turnId,
        };
    // Only the chat's latest compaction offers Retry; an older failure was
    // already superseded. The pane's action refuses while a turn is live.
    const retry = options?.onRetryCompaction && !options.sessionTurnActive && options.latestCompactionKey === contextCompactMergeKey(compactEvent)
      ? options.onRetryCompaction
      : undefined;
    return <ContextCompactDivider event={compactEvent} startedAt={envelope.timestamp} onRetry={retry} />;
  }

  if (event.type === "codex_safety_buffering") {
    const reasons = event.state.reasons?.filter(Boolean) ?? [];
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-sky-300/14 bg-sky-500/[0.05] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-sky-100/78">
        <ShieldCheck size={12} weight="duotone" className="shrink-0 text-sky-200/70" />
        <span className="shrink-0 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-sky-200/55">Safety</span>
        <span className="min-w-0 truncate">
          {event.state.fasterModel ? `Buffering, ${event.state.fasterModel} ready` : "Buffering"}
        </span>
        {reasons.length ? (
          <span className="min-w-0 truncate text-sky-100/45">{reasons[0]}</span>
        ) : null}
      </div>
    );
  }

  // Legacy pill for saved chats; new Codex sleeps arrive as tool rows.
  if (event.type === "codex_sleep") {
    const duration = formatCompactDuration(event.durationMs);
    const isRunning = event.status === "running";
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-fg/[0.08] bg-fg/[0.035] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/64">
        {isRunning ? <ChatStatusGlyph status="working" size={12} /> : <Circle size={10} weight="fill" className="shrink-0 text-fg/32" />}
        <span className="shrink-0 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-fg/38">Wait</span>
        <span className="min-w-0 truncate">{duration ? `Sleeping ${duration}` : "Sleeping"}</span>
      </div>
    );
  }

  if (event.type === "codex_thread_deleted") {
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-amber-300/16 bg-amber-500/[0.055] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-100/78">
        <Warning size={12} weight="duotone" className="shrink-0 text-amber-200/75" />
        <span className="shrink-0 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-amber-200/55">Thread</span>
        <span className="min-w-0 truncate">Deleted upstream. Next message starts fresh.</span>
      </div>
    );
  }

  if (event.type === "codex_turn_stalled") {
    return (
      <QuietTurnCard
        event={event}
        sessionId={options?.sessionId}
        // `turnActive` is scoped to this row's turn. A card about another
        // chat's turn (a subagent's) cannot be judged by this chat's turn.
        turnEnded={!options?.turnActive && quietTurnCardIsOwnSession(event, options?.sessionId)}
        onRecover={options?.onQuietTurnRecovery}
      />
    );
  }

  /* ── Context Usage ── */
  if (event.type === "context_usage") {
    // Automatic "live" snapshots are filtered out of the row list upstream (see
    // isAutomaticContextUsageEvent); only user-requested `/context` reaches here.
    const usage = event.usage;
    const totalLabel = formatContextK(usage.totalTokens);
    const maxLabel = formatContextK(usage.maxTokens);
    const percent = Math.max(0, Math.min(100, usage.percentage));
    const categories = usage.categories.length ? usage.categories : [];
    const modelLabel = usage.model?.trim() || null;
    return (
      <div
        data-testid="claude-context-card"
        className="w-fit max-w-[var(--chat-content-width,52rem)] rounded-lg border border-cyan-300/14 bg-cyan-500/[0.035] px-3.5 py-3 font-sans text-[length:calc(var(--chat-font-size)*11/14)] text-cyan-50/78"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Brain size={13} weight="regular" className="text-cyan-200/70" />
          <span className="font-medium text-cyan-50/90">
            {`Context${modelLabel ? ` · ${modelLabel}` : ""} · ${totalLabel}/${maxLabel} (${percent.toFixed(0)}%)`}
          </span>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/25 [[data-theme=light]_&]:bg-fg/10">
          <div className="h-full rounded-full bg-cyan-300/65" style={{ width: `${percent}%` }} />
        </div>
        <div className="mt-3 space-y-1.5">
          {categories.map((category) => {
            const kind = isClaudeContextCategoryKind(category.kind) ? category.kind : "used";
            const servers = category.mcpServers ?? [];
            return (
              <div key={`${category.name}:${category.tokens}:${kind}`} className="space-y-0.5">
                <div className="grid grid-cols-[minmax(8rem,1fr)_auto_4.5rem] items-center gap-3">
                  <span className="truncate text-cyan-50/74" title={category.name}>{category.name}</span>
                  <span className="font-mono text-cyan-100/50">{formatContextK(category.tokens)}</span>
                  <span className="text-right font-mono text-cyan-100/42">{kind}</span>
                </div>
                {servers.length ? (
                  <div className="pl-3 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-cyan-100/42">
                    {servers.map((server) => `${server.name} ${formatContextK(server.tokens)}`).join(" · ")}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  /* ── Goal (every provider; the older provider-named events follow) ── */
  if (event.type === "goal_updated" || event.type === "goal_cleared") {
    const goal = event.type === "goal_updated" ? event.goal : null;
    const objective = goal?.objective.trim() ?? "";
    const percent = typeof goal?.percentComplete === "number" && goal.percentComplete > 0
      ? Math.round(goal.percentComplete)
      : null;
    const status = goal?.status ?? "cleared";
    const action = status === "active" && percent != null ? `Goal ${percent}% done` : GOAL_ROW_ACTION[status] ?? "Goal set";
    const message = goal && goal.status !== "cleared" && objective ? `${action}: ${objective}` : action;
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-amber-400/16 bg-amber-500/[0.055] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-100/78">
        <Target size={11} weight="duotone" className="shrink-0 text-amber-300/80" />
        <span className="shrink-0 text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-amber-200/55">Goal</span>
        <span className="min-w-0 truncate">{message}</span>
      </div>
    );
  }

  /* ── Codex Goal (also Muse's, from older brains) ── */
  if (event.type === "codex_goal_updated" || event.type === "codex_goal_cleared") {
    const goal = event.type === "codex_goal_updated" ? event.goal : null;
    const updateKind = event.type === "codex_goal_updated" ? event.updateKind : undefined;
    const objective = goal?.objective?.trim() ?? "";
    const status = goal?.status === "budget_limited"
      ? "active"
      : goal?.status && goal.status !== "unknown"
        ? goal.status
        : "active";
    const action = status === "active"
      ? (updateKind === "status" ? "Goal resumed" : "Goal set")
      : status === "complete"
        ? "Goal complete"
        : status === "usage_limited"
          ? "Goal paused by usage limits"
          : status === "cancelled"
            ? "Goal cancelled"
            : `Goal ${status.replace("_", " ")}`;
    const message = event.type === "codex_goal_cleared"
      ? "Goal cleared"
      : objective
        ? `${action}: ${objective}`
        : action;
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-amber-400/16 bg-amber-500/[0.055] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-100/78">
        <Target size={11} weight="duotone" className="shrink-0 text-amber-300/80" />
        <span className="shrink-0 text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-amber-200/55">Goal</span>
        <span className="min-w-0 truncate">{message}</span>
      </div>
    );
  }

  /* ── Claude Goal (read-only /goal loop pills) ── */
  if (event.type === "claude_goal_updated" || event.type === "claude_goal_cleared") {
    const message = event.type === "claude_goal_cleared"
      ? "Goal met"
      : event.goal.iterations > 1
        ? (event.goal.lastReason?.trim()
            ? `Goal check ${event.goal.iterations}: ${event.goal.lastReason.trim()}`
            : `Goal check ${event.goal.iterations}`)
        : `Goal set: ${event.goal.condition.trim()}`;
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-amber-400/16 bg-amber-500/[0.055] px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-100/78">
        <Target size={11} weight="duotone" className="shrink-0 text-amber-300/80" />
        <span className="shrink-0 text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-amber-200/55">Goal</span>
        <span className="min-w-0 truncate">{message}</span>
      </div>
    );
  }

  /* ── Stop receipt (interrupt) ── */
  if (event.type === "interrupt_receipt") {
    const known = event.known ?? [];
    const stillQueued = event.stillQueuedUuids ?? [];
    // Count-only when we can't attribute any queued message to a user-visible one.
    const totalCount = stillQueued.length;
    const onCancel = options?.onCancelQueuedMessage;
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] flex-col gap-1 rounded-lg border border-amber-400/16 bg-amber-500/[0.05] px-2.5 py-2 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-amber-100/80">
        <div className="flex items-center gap-2">
          <Warning size={11} weight="bold" className="shrink-0 text-amber-300/80" aria-hidden />
          <span className="min-w-0">
            Stopped — {totalCount} queued message{totalCount === 1 ? "" : "s"} will still run
          </span>
        </div>
        {known.length > 0 ? (
          <ul className="flex flex-col gap-0.5 pl-[19px]">
            {known.map((item) => (
              <li key={item.uuid} className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-amber-100/60">{item.preview}</span>
                {onCancel && item.steerId ? (
                  <button
                    type="button"
                    onClick={() => onCancel(item.steerId!)}
                    className="shrink-0 font-sans text-[length:calc(var(--chat-font-size)*9.5/14)] text-amber-200/60 underline-offset-2 transition-colors hover:text-amber-100 hover:underline"
                  >
                    Cancel
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  if (event.type === "queue_recovery") {
    return (
      <QueueRecoveryCard
        recoveryId={event.recoveryId}
        messageCount={event.messageCount}
        expiresAt={event.expiresAt}
        settled={options?.settledQueueRecoveryIds?.has(event.recoveryId) ?? false}
        onRestore={options?.onRestoreCancelledQueue}
      />
    );
  }

  if (event.type === "command_lifecycle") {
    const label = event.status === "discarded" ? "Queued message discarded" : "Queued message cancelled";
    return (
      <div className="inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-lg border border-border/15 bg-surface-raised/20 px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/55">
        <Warning size={11} weight="bold" className="shrink-0 text-fg/40" aria-hidden />
        <span className="min-w-0 truncate">{event.preview ? `${label}: ${event.preview}` : label}</span>
      </div>
    );
  }

  /* ── CTO: what a turn learned ── */
  if (event.type === "cto_learned") {
    return <CtoLearnedRow learnId={event.learnId} changes={event.changes} />;
  }

  /* ── System Notice ── */
  if (event.type === "system_notice") {
    // The CTO got a fresh provider thread: a hairline, not a card.
    if (event.status === CTO_CONTEXT_REFRESHED_STATUS) return <CtoFreshContextDivider message={event.message} />;
    if (event.status === "model_switched") {
      const message = event.message.trim() || "switched models";
      return (
        <div
          className="my-3 flex items-center gap-2 font-sans text-fg/45"
          data-testid="model-switched-divider"
          aria-label={message}
        >
          <span className="h-px flex-1 bg-fg/[0.08]" />
          <span className="shrink-0 px-1 text-[length:calc(var(--chat-font-size)*10.5/14)]">
            {message}
          </span>
          <span className="h-px flex-1 bg-fg/[0.08]" />
        </div>
      );
    }
    // Spawn notices. The "spawned" announcement is now carried by the unified,
    // navigable spawn-anchor card (SubagentSpawnCard) — do NOT render a second
    // quiet pill here. A child that finishes a turn emits a `spawn_completed`
    // notice, drawn below as one quiet line that navigates to the child.
    if (event.noticeKind === "info" && event.status === "subagent_spawned") {
      const detail = (event.detail && typeof event.detail === "object" ? event.detail : {}) as {
        // `peer` is the stored name of a chat that does not report back.
        spawnKind?: "subagent" | "peer";
        spawnedSession?: { sessionId?: string; laneId?: string | null; title?: string };
      };
      const spawned = detail.spawnedSession;
      const childSessionId = typeof spawned?.sessionId === "string" && spawned.sessionId.length ? spawned.sessionId : null;
      const childTitle = spawned?.title?.trim() || event.message.replace(/^Subagent spawned:\s*/, "") || "chat";
      const isPeer = detail.spawnKind === "peer";
      return (
        <button
          type="button"
          disabled={!childSessionId}
          onClick={() => openSpawnedChat(childSessionId, spawned?.laneId ?? null)}
          className={cn(
            "inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 text-left font-sans text-[length:calc(var(--chat-font-size)*10/14)] transition-colors",
            isPeer
              ? "border-slate-400/16 bg-slate-400/[0.05] text-slate-300/70 enabled:hover:border-slate-300/28 enabled:hover:text-slate-100/90"
              : "border-violet-300/16 bg-violet-400/[0.05] text-violet-200/75 enabled:hover:border-violet-300/30 enabled:hover:text-violet-100/90",
          )}
          title={childSessionId ? "Open the spawned chat" : undefined}
        >
          <Robot size={11} weight="duotone" className={cn("shrink-0", isPeer ? "text-slate-300/60" : "text-violet-300/70")} aria-hidden />
          <span className={cn("shrink-0 font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium", isPeer ? "text-slate-300/50" : "text-violet-300/55")}>
            {isPeer ? "Chat" : "Subagent"}
          </span>
          <span className="min-w-0 truncate">{childTitle}</span>
          {childSessionId ? <CaretRight size={10} className={cn("shrink-0", isPeer ? "text-slate-300/55" : "text-violet-300/55")} /> : null}
        </button>
      );
    }
    if (event.noticeKind === "info" && event.status === "spawn_takeover") {
      const takeover = event.detail && typeof event.detail === "object" ? event.detail.spawnTakeover : undefined;
      const childTitle = takeover?.childTitle?.trim() || "chat";
      const childSessionId = typeof takeover?.childSessionId === "string" && takeover.childSessionId.length
        ? takeover.childSessionId
        : null;
      return (
        <button
          type="button"
          disabled={!childSessionId}
          onClick={() => openSpawnedChat(childSessionId, null)}
          className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-400/16 bg-slate-400/[0.05] px-3 py-1 text-left font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-slate-300/70 transition-colors enabled:hover:border-slate-300/28 enabled:hover:text-slate-100/90"
          title={childSessionId ? "Open the chat the user took over" : undefined}
        >
          <span aria-hidden className="shrink-0 text-slate-300/60">◦</span>
          <span className="min-w-0 truncate">The user took over "{childTitle}" — reports stop here.</span>
          {childSessionId ? <CaretRight size={10} className="shrink-0 text-slate-300/55" /> : null}
        </button>
      );
    }
    if (event.status === SUBAGENT_ANSWER_UNSENT_NOTICE_STATUS) {
      return (
        <SubagentAnswerUnsentNoticeRow
          message={event.message}
          answerText={typeof event.detail === "string" && event.detail.trim() ? event.detail : null}
          alreadySent={typeof event.detail === "string" && (options?.sentSubagentAnswers?.has(event.detail) ?? false)}
          sessionId={options?.sessionId}
        />
      );
    }
    if (event.noticeKind === "info" && event.status === "spawn_parent_gone") {
      return (
        <div
          className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-400/16 bg-slate-400/[0.05] px-3 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-slate-300/70"
        >
          <span aria-hidden className="shrink-0 text-slate-300/60">◦</span>
          <span className="min-w-0">{spawnParentGoneNoticeMessage()}</span>
        </div>
      );
    }
    const spawnCompletion = spawnCompletionNoticeOf(event);
    if (spawnCompletion) {
      // One quiet line, not a pill: background news about other chats. The
      // row pipeline keeps only each child's newest notice and puts
      // neighbours on the same line.
      //
      // No turn tally. A child that takes thirty turns is not thirty times
      // the news, and "×30" read as a pile of unread events rather than one
      // chat getting on with it. The line stays, because a child that never
      // reports back in prose has nothing else to say it finished; the count
      // is still on the row for ordering and identity, just not on screen.
      const entries = [
        { key: envelope.key, notice: spawnCompletion, repeatCount: envelope.repeatCount ?? 1 },
        ...(envelope.spawnCompletionSiblings ?? []),
      ];
      const single = entries.length === 1 ? entries[0] : null;
      const chip = (entry: (typeof entries)[number], label: string) => (
        <button
          type="button"
          disabled={!entry.notice.childSessionId}
          onClick={() => openSpawnedChat(entry.notice.childSessionId, null, entry.notice.childMachineName)}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded-sm text-left transition-colors enabled:hover:text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/20",
            single ? "max-w-full" : "max-w-[16rem]",
          )}
          title={entry.notice.childSessionId ? `Open "${entry.notice.childTitle}"` : undefined}
        >
          {entry.notice.childSessionId ? (
            <span className="inline-flex shrink-0 items-center" aria-hidden>
              <ChatSubagentGlyph id={entry.notice.childSessionId} color={chatSubagentColor(entry.notice.childSessionId)} size={13} />
            </span>
          ) : null}
          <span className="min-w-0 truncate">{label}</span>
          {entry.notice.childMachineName ? (
            <span className="shrink-0 text-fg/30">· on {entry.notice.childMachineName}</span>
          ) : null}
          {entry.notice.childSessionId ? <CaretRight size={9} className="shrink-0 text-fg/30" aria-hidden /> : null}
        </button>
      );
      if (single) {
        return (
          <div
            className="flex min-w-0 max-w-[var(--chat-content-width,52rem)] items-center gap-1.5 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] leading-[1.6] text-fg/45"
            data-testid="spawn-completed-line"
          >
            <CheckCircle size={11} className="shrink-0 text-fg/30" aria-hidden />
            {chip(single, spawnCompletedNoticeMessage(single.notice.childTitle))}
          </div>
        );
      }
      return (
        <SpawnCompletionGroupLine
          count={entries.length}
          inline={entries.slice(0, 3).map((entry, index) => (
            <React.Fragment key={entry.key}>
              {index > 0 ? <span aria-hidden className="shrink-0 text-fg/25">·</span> : null}
              {chip(entry, entry.notice.childTitle)}
            </React.Fragment>
          ))}
          items={entries.map((entry, index) => (
            <React.Fragment key={entry.key}>
              {index > 0 ? <span aria-hidden className="shrink-0 text-fg/25 [[data-open=true]_&]:hidden">·</span> : null}
              {chip(entry, entry.notice.childTitle)}
            </React.Fragment>
          ))}
        />
      );
    }
    // ── Host sleep ──
    // One quiet chip per sleep. The transcript fold hands the SAME row first
    // the paused event and then the resumed one, so this renders whichever
    // half is current — the row never doubles and never grows.
    if (isHostSleepNoticeEvent(event)) {
      const resumed = isHostResumedNoticeEvent(event);
      const SleepIcon = resumed ? Play : Moon;
      return (
        <div
          className={cn(
            "inline-flex max-w-[var(--chat-content-width,52rem)] items-center gap-2 rounded-full border px-3 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] transition-colors",
            resumed
              ? "border-emerald-400/16 bg-emerald-400/[0.05] text-emerald-200/70"
              : "border-sky-400/16 bg-sky-400/[0.05] text-sky-200/70",
          )}
        >
          <SleepIcon
            size={11}
            weight={resumed ? "fill" : "duotone"}
            className={cn("shrink-0", resumed ? "text-emerald-300/70" : "text-sky-300/70")}
            aria-hidden
          />
          <span className="min-w-0 truncate">{event.message}</span>
        </div>
      );
    }
    // A chat whose provider thread couldn't be resumed after a disk-full incident
    // carries a persisted continuity-recovery detail — render the dedicated card
    // (retry / recover-from-history / start-new) instead of a plain notice chip.
    if (
      event.detail
      && typeof event.detail === "object"
      && event.detail.kind === "continuity_recovery"
    ) {
      return (
        <ChatContinuityRecoveryCard
          detail={event.detail}
          sessionId={options?.sessionId ?? null}
          turnActive={Boolean(options?.sessionTurnActive)}
          isScout={options?.isScoutContinuity === true}
          onRecoverContinuity={options?.onRecoverContinuity}
        />
      );
    }

    // A finished voice conversation draws its own card — a head with the
    // duration and what the call produced, the transcript under it. It is not
    // a system event with a fold, so it never reaches the generic notice row.
    const voiceSession = readVoiceSessionNotice(event);
    if (voiceSession) return <VoiceSessionCard session={voiceSession} />;

    const inferredSeverity = event.severity
      ?? (
        event.noticeKind === "rate_limit"
          || event.noticeKind === "error"
          || event.noticeKind === "thread_error"
          || event.noticeKind === "provider_health"
          ? "error" as const
          : undefined
      )
      ?? (event.noticeKind === "warning" ? "warning" as const : "info" as const);
    const kindStyles: Record<string, { border: string; bg: string; text: string; icon: typeof Warning }> = {
      auth: { border: "border-amber-500/18", bg: "bg-amber-500/[0.06]", text: "text-amber-300", icon: Warning },
      rate_limit: { border: "border-red-500/18", bg: "bg-red-500/[0.06]", text: "text-red-300", icon: Warning },
      hook: { border: "border-violet-500/18", bg: "bg-violet-500/[0.06]", text: "text-violet-300", icon: Note },
      file_persist: { border: "border-emerald-500/18", bg: "bg-emerald-500/[0.06]", text: "text-emerald-300", icon: Note },
      info: { border: "border-border/14", bg: "bg-surface-recessed/70", text: "text-muted-fg/55", icon: Note },
      warning: { border: "border-amber-500/18", bg: "bg-amber-500/[0.06]", text: "text-amber-300", icon: Warning },
      error: { border: "border-red-500/18", bg: "bg-red-500/[0.06]", text: "text-red-300", icon: Warning },
      config: { border: "border-border/14", bg: "bg-surface-recessed/70", text: "text-muted-fg/55", icon: Note },
    };
    const styleKey = event.noticeKind === "rate_limit" && inferredSeverity !== "error"
      ? inferredSeverity
      : event.noticeKind;
    const style = kindStyles[styleKey] ?? kindStyles.info!;
    const NoticeIcon = style.icon;
    const hasDetail = hasNoticeDetail(event.detail);
    const chipLabel = event.noticeKind === "rate_limit" && inferredSeverity !== "error"
      ? "Usage"
      : sentenceCase(event.noticeKind);

    // "A reset credit is banked" is the one usage notice with something to DO.
    // A notice that reports a spendable credit and offers no way to spend it is
    // the state this row exists to remove, so the action lives on the notice
    // itself rather than only in the usage popup three clicks away.
    if (event.status === "reset_credit_available") {
      const detail = typeof event.detail === "object" && event.detail && !Array.isArray(event.detail)
        ? event.detail
        : null;
      return (
        <ResetCreditNoticeRow
          message={event.message}
          accountId={typeof detail?.accountId === "string" ? detail.accountId : null}
          className={cn(style.border, style.bg, style.text)}
          icon={<NoticeIcon size={11} weight="bold" />}
          chipLabel={chipLabel}
        />
      );
    }

    if (event.status === CLAUDE_ROOT_FULL_ACCESS_NOTICE_STATUS) {
      return (
        <RootFullAccessNoticeRow
          message={event.message}
          className={cn(style.border, style.bg, style.text)}
          icon={<NoticeIcon size={11} weight="bold" />}
          chipLabel={chipLabel}
        />
      );
    }

    // Warnings are one text-sized line, like the thread's other rows; the full
    // message and any detail open on click. Usage and sign-in keep their own
    // treatment, and errors keep their cards.
    if (inferredSeverity === "warning" && event.noticeKind !== "rate_limit" && event.noticeKind !== "auth") {
      return <CompactWarningNoticeRow message={event.message} detail={hasDetail ? event.detail : undefined} />;
    }

    if (hasDetail && event.noticeKind === "rate_limit" && inferredSeverity !== "error") {
      const detail = typeof event.detail === "string"
        ? event.detail
        : typeof event.detail === "object" && event.detail && "summary" in event.detail && typeof event.detail.summary === "string"
          ? event.detail.summary
          : null;
      return (
        <div className={cn(
          "inline-flex max-w-[var(--chat-content-width,52rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 font-sans text-[length:calc(var(--chat-font-size)*10/14)]",
          style.border,
          style.bg,
          style.text,
        )}>
          <NoticeIcon size={11} weight="bold" />
          <span className="text-[length:calc(var(--chat-font-size)*9/14)] font-medium">{chipLabel}</span>
          <span className="text-fg/55">{event.message}</span>
          {detail ? <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/42">{detail}</span> : null}
        </div>
      );
    }

    // ── Receipts: one quiet line ──
    // Nothing to act on, so no card and no kind chip: a semantic glyph, the
    // message, and the detail behind a click. Neighbouring receipts share the
    // line (`+N`), folded in `filterVisibleTranscriptRows`.
    if (isQuietNoticeEvent(event)) {
      return (
        <QuietNoticeRow
          event={event}
          siblings={envelope.quietNoticeSiblings}
          timeLabel={isRestartInterruptedNotice(event.message) ? formatTime(envelope.timestamp) : null}
          onOpenChat={(sessionId) => openSpawnedChat(sessionId, null)}
        />
      );
    }

    if (hasDetail) {
      return (
        <CollapsibleCard
          defaultOpen={false}
          summary={
            <div className="flex items-center gap-2 font-sans text-[length:calc(var(--chat-font-size)*11/14)]">
              <NoticeIcon size={12} weight="bold" className={style.text} />
              <span className={cn("inline-flex items-center border px-1.5 py-0.5 text-[length:calc(var(--chat-font-size)*9/14)] font-medium", style.border, style.bg, style.text)}>
                {chipLabel}
              </span>
              <span className="flex-1 truncate text-[length:calc(var(--chat-font-size)*10/14)] text-fg/55">{event.message}</span>
            </div>
          }
          className={style.border}
        >
          {event.detail ? renderNoticeDetail(event.detail) : null}
        </CollapsibleCard>
      );
    }

    return (
      <div className={cn(
        "inline-flex items-center gap-2 px-1 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)]",
        style.text,
      )}>
        <NoticeIcon size={11} weight="bold" />
        <span className="text-[length:calc(var(--chat-font-size)*9/14)] font-medium">{chipLabel}</span>
        <span className="text-fg/45">{event.message}</span>
      </div>
    );
  }

  /* ── Reasoning ── */
  if (event.type === "reasoning") {
    // Live preview only on the newest, still-streaming thought of a live turn
    // (`liveThinking`, derived once per rows identity by the list).
    const livePreview = options?.liveThinking === true && !options?.sessionEnded;
    const timing = event as RenderReasoningEvent;
    const liveStartedAt = Date.parse(timing.latestStartTimestamp ?? timing.startTimestamp ?? envelope.timestamp);
    const thinkingLabel = options?.assistantLabel?.trim();
    return (
      <motion.div
        className={cn(livePreview ? "w-full" : "w-fit", "max-w-[var(--chat-content-width,52rem)]")}
        initial={playEntrance ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.12, ease: "easeOut" }}
      >
        <MinimalThought
          text={event.text}
          livePreview={livePreview}
          label={thinkingLabel && thinkingLabel !== "Assistant" ? thinkingLabel : null}
          startedAtMs={Number.isFinite(liveStartedAt) ? liveStartedAt : null}
          durationSeconds={timing.thoughtMemberKeys
            // A merged Thought run: the members' durations summed, or none.
            ? timing.thoughtRunDurationSeconds ?? null
            : timing.latestStartTimestamp
              ? null
              : thoughtDurationSeconds(timing.startTimestamp, envelope.timestamp)}
        />
      </motion.div>
    );
  }


  if (event.type === "tool_call") {
    const meta = getToolMeta(event.tool);
    const ToolIcon = meta.icon;
    const toolDisplay = describeToolIdentifier(event.tool);
    const args = event.args as Record<string, unknown> | null;
    const safeArgs = maskShellCommandArgs(event.tool, args && typeof args === "object" ? args : {});

    const rawTargetLine = meta.getTarget ? meta.getTarget(safeArgs) : null;
    const targetLine = rawTargetLine ? redactCommandLine(rawTargetLine) : null;
    const label = targetLine
      ? `${meta.label} ${targetLine}`
      : toolDisplay.secondaryLabel
        ? `${meta.label} ${toolDisplay.secondaryLabel}`
        : meta.label;

    // Build expandable args display
    const kvPairs = Object.entries(safeArgs);
    const argsDisplay = kvPairs.length > 0 ? (
      <div className="space-y-1 border border-border/10 bg-surface-recessed/90 px-4 py-2.5 font-mono text-[length:calc(var(--chat-font-size)*11/14)]">
        {kvPairs.map(([k, v]) => {
          // Shell commands arrive already masked (maskShellCommandArgs); other arguments
          // (edit, write and patch content, diffs) are shown as the agent wrote them.
          const val = typeof v === "string" ? v : JSON.stringify(v);
          const isLongStr = typeof v === "string" && v.includes("\n");
          return (
            <div key={k} className={isLongStr ? "flex flex-col gap-0.5" : "flex items-start gap-2"}>
              <span className="flex-shrink-0 text-muted-fg/40">{k}</span>
              {isLongStr ? (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-[length:calc(var(--chat-font-size)*10/14)] text-fg/55 leading-[1.5]">{val}</pre>
              ) : (
                <span className="min-w-0 break-all text-fg/65">{val}</span>
              )}
            </div>
          );
        })}
      </div>
    ) : (
      <div className="border border-border/10 bg-surface-recessed/90 px-4 py-2 font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/40">
        No arguments
      </div>
    );

    return (
      <CollapsibleCard
        defaultOpen={false}
        summary={
          <div className="flex items-center gap-2 font-mono text-[length:calc(var(--chat-font-size)*12/14)] text-fg/50">
            <CaretRight size={10} weight="bold" className="text-fg/30" />
            <ToolIcon size={13} weight="regular" className="text-fg/40" />
            <span className="truncate">{label}</span>
          </div>
        }
        className={WORK_LOG_CARD_CLASS}
      >
        {argsDisplay}
      </CollapsibleCard>
    );
  }

  /* ── Tool result ── */
  if (event.type === "tool_result") {
    return <ToolResultCard event={event} entrance={playEntrance} />;
  }

  /* ── Approval request ── */
  if (event.type === "approval_request") {
    const isResponding = options?.respondingApprovalIds?.has(event.itemId) ?? false;
    const isPending = options?.pendingApprovalIds?.has(event.itemId) ?? true;
    const resolvedState = options?.resolvedInputStates?.get(event.itemId) ?? null;
    const isResolved = resolvedState != null || (!isPending && !isResponding);
    const detail = readRecord(event.detail);
    const request = readRecord(detail?.request);
    const requestKind = typeof request?.kind === "string" ? request.kind.trim() : "";
    const requestDescription = typeof request?.description === "string" ? request.description.trim() : "";
    // Source of truth: reuse the canonical parser so questions, options, preview, recommended,
    // defaultAssumption, impact, and multiSelect all survive the render path. Falls back to the
    // legacy flat-detail shape when the modern PendingInputRequest envelope isn't present.
    const pendingRequest = readPendingInputRequest(detail?.request)
      ?? buildLegacyPendingInputFromApprovalEvent({ event });
    const requestSource = typeof pendingRequest?.source === "string"
      ? pendingRequest.source
      : typeof request?.source === "string" ? request.source.trim() : "";
    const primaryQuestion = pendingRequest?.questions?.[0] ?? null;
    const primaryQuestionText = primaryQuestion?.question ?? "";
    const detailTool = typeof detail?.tool === "string" ? detail.tool.trim() : "";
    const question = typeof detail?.question === "string" ? detail.question.trim() : "";
    const normalizedTool = detailTool.toLowerCase();
    const isQuestionRequest = isQuestionKind(requestKind);
    const isPermissionRequest = requestKind === "permissions";
    const isPlanApproval = requestKind === "plan_approval";
    const isAskUser = ((normalizedTool === "askuser" || normalizedTool === "ask_user") && question.length > 0) || isQuestionRequest;
    let bodyText: string;
    if (isQuestionRequest) {
      bodyText = requestDescription || primaryQuestionText || question || event.description;
    } else if (isAskUser) {
      bodyText = question;
    } else if (isPlanApproval) {
      bodyText = requestDescription || primaryQuestionText || event.description;
    } else {
      bodyText = event.description;
    }
    /* Generic approvals stay compact; ask-user requests render as inline chat controls. */
    const resolvedLabel = (() => {
      if (resolvedState !== "accepted" && resolvedState !== "declined") return "Closed";
      if (isPlanApproval) return resolvedState === "accepted" ? "Plan approved" : "Plan rejected";
      if (isAskUser) return resolvedState === "accepted" ? "Answered" : "Declined";
      return resolvedState === "accepted" ? "Accepted" : "Declined";
    })();

    /* A question's controls live in the composer now, not here. The transcript
       keeps only the record: a one-line receipt of what was sent once it
       resolves, and a one-line "awaiting you" row while it is still open (which
       is also where a *queued* second question waits until it becomes the
       composer's primary gate). */
    const nativeCard = readNativeInputCard(pendingRequest);
    if (nativeCard?.kind === "secret") {
      // The private secret card's record. Its value never reached the event,
      // so the receipt is built from the name and the outcome alone.
      return (
        <ProjectSecretRequestReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "connect") {
      // The connect card's record: the provider and the method only.
      return (
        <IntegrationConnectReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "login") {
      // The secure sign-in card's record: the site and the outcome only.
      return (
        <PasswordLoginRequestReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "mcp-server") {
      // The MCP server card's record: the definition and the approval only.
      return (
        <McpServerRequestReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "machine-removal") {
      // The computer removal card's record: which computer, and the answer.
      return (
        <MachineRemovalReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "connection-approval") {
      return (
        <ConnectionApprovalReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (nativeCard?.kind === "composio-connect") {
      return (
        <ComposioConnectReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
        />
      );
    }

    if (nativeCard?.kind === "cloud-lane-approval") {
      return (
        <CloudLaneApprovalReceipt
          card={nativeCard.card}
          resolution={isResolved ? (resolvedState ?? "cancelled") : null}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
        />
      );
    }

    if (isAskUser && pendingRequest && pendingRequest.questions.length > 0) {
      if (!isResolved) {
        return (
          <OpenQuestionReceipt
            request={pendingRequest}
            headerLabel={pendingInputHeaderLabel(requestSource || "agent", pendingRequest.kind)}
          />
        );
      }
      return (
        <AnsweredQuestionReceipt
          request={pendingRequest}
          resolution={resolvedState ?? "cancelled"}
          answers={options?.resolvedInputAnswers?.get(event.itemId)}
          headerLabel={pendingInputHeaderLabel(requestSource || "agent", pendingRequest.kind)}
        />
      );
    }

    return (
      <div className={cn(GLASS_CARD_CLASS, "px-4 py-2.5")} style={SURFACE_INLINE_CARD_STYLE}>
        <div className="flex items-center gap-2">
          {requestSource ? (
            <span className={cn("inline-flex h-5 w-5 items-center justify-center rounded-[var(--chat-radius-pill)] border border-[color:color-mix(in_srgb,var(--chat-accent)_22%,transparent)] bg-black/20 ade-chat-well")}>
              <ProviderLogo family={requestSource} size={11} />
            </span>
          ) : null}
          {isResolved ? (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)] font-medium",
                approvalToneClass(resolvedState),
              )}
            >
              {resolvedState === "accepted" ? (
                <Check size={12} weight="bold" />
              ) : resolvedState === "declined" ? (
                <XCircle size={12} weight="bold" />
              ) : (
                <Circle size={12} weight="bold" />
              )}
              {resolvedLabel}
            </span>
          ) : (
            <>
              <ChatStatusGlyph status="waiting" size={11} />
              <span className="font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-fg/50">
                {approvalWaitingLabel({ isPlanApproval, isAskUser, isPermissionRequest })}
              </span>
            </>
          )}
        </div>
        {isPlanApproval && bodyText.trim().length > 0 ? (
          <div className="mt-2 rounded-lg border border-fg/[0.06] bg-black/15 px-3 py-2 ade-chat-well">
            <MarkdownBlock markdown={bodyText} onOpenWorkspacePath={options?.onOpenWorkspacePath} />
          </div>
        ) : null}
      </div>
    );
  }

  /* ── Error ── */
  if (event.type === "error") {
    const agentCliInfo: AgentCliAuthCardInfo | null =
      typeof event.errorInfo === "object" && event.errorInfo?.agentCli
        ? event.errorInfo.agentCli
        : null;
    const errorCopyValue = event.detail?.trim().length
      ? `${event.message}\n\n${event.detail}`
      : event.message;
    const recovery = classifyProviderFailure(event);
    const errorCategory = typeof event.errorInfo === "object" ? event.errorInfo?.category : undefined;
    const errorProvider = typeof event.errorInfo === "object" ? event.errorInfo?.provider : undefined;
    const errorCode = typeof event.errorInfo === "object" ? event.errorInfo?.code : undefined;
    const basePresentation = readChatErrorPresentation(event.errorInfo)
      ?? (errorCode === "disk_full"
        ? presentDiskFullRefusal(event.message)
        : presentChatFailure({
          kind: chatErrorKindFromCategory(errorCategory),
          message: event.message,
          detail: event.detail,
          provider: errorProvider,
        }));
    // ADE Free Models refused for the account (locked, or paused with no card shown): say so plainly, with the way out.
    const freeModelsRefusal = adeFreeModelsRefusalOf(errorCode, event.message, event.detail);
    const shownPresentation = freeModelsRefusal
      ? adeFreeModelsRefusalPresentation(freeModelsRefusal, errorCopyValue, event.message)
      : basePresentation;
    // The turn's later errors ride under this one line's Details (`foldTurnFailureRows`).
    const presentation = envelope.failureNotes?.length
      ? {
          ...shownPresentation,
          technicalDetail: [shownPresentation.technicalDetail, ...envelope.failureNotes].filter(Boolean).join("\n"),
        }
      : shownPresentation;
    const renderAgentCliAuthCard = () => agentCliInfo ? (
      <AgentCliAuthCard
        agentCli={agentCliInfo}
        chatSessionId={options?.sessionId}
        runtimeName={options?.runtimeName}
      />
    ) : null;
    // A signed-out provider is recoverable, not a crash. The sign-in card sits
    // in the composer's place; the transcript keeps one line, with the
    // provider's own words folded under Details.
    if (agentCliInfo?.category === "unauthenticated") {
      return (
        <ProviderSignInReceipt
          provider={agentCliInfo.agent}
          displayName={agentCliInfo.displayName}
          machineName={options?.runtimeName?.trim() || "This computer"}
          sessionId={options?.sessionId ?? null}
          details={(
            <details>
              <summary className="cursor-pointer list-none font-mono text-[length:calc(var(--chat-font-size)*9/14)] font-medium text-muted-fg/40 transition-colors hover:text-muted-fg/65">
                Details
              </summary>
              <div className="mt-1.5 flex items-start gap-2 rounded-[calc(var(--chat-radius-card)-8px)] border border-fg/[0.06] bg-black/15 px-3 py-2 ade-chat-well">
                <div className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[length:calc(var(--chat-font-size)*10/14)] leading-relaxed text-fg/55 [[data-theme=light]_&]:text-muted-fg">
                  {errorCopyValue}
                </div>
                <MessageCopyButton value={errorCopyValue} className="shrink-0" />
              </div>
            </details>
          )}
        />
      );
    }
    return (
      <div className="flex flex-col gap-2">
        <TurnFailureLine
          presentation={presentation}
          title={recovery?.kind === "capacity" ? "Model at capacity" : undefined}
          repeatCount={envelope.repeatCount ?? 1}
          disabled={Boolean(options?.sessionTurnActive)}
          {...(freeModelsRefusal === "locked"
            ? { action: { label: "Add a card", onClick: () => void askAdeFreeModelsUnlock() } }
            : errorCategory === "budget"
              // A send the spend cap refused (`agentChatService` refusedBySpendCap).
              ? { action: { label: "Change spend cap", to: settingsRouteFor("agents.budget") } }
              : {})}
          onRetry={options?.onRetryProviderFailure
            ? () => options.onRetryProviderFailure!(event.turnId ?? null)
            : undefined}
        />
        {renderAgentCliAuthCard()}
      </div>
    );
  }

  /* ── Cloud status lifecycle ── */
  if (event.type === "cloud_status") {
    const status = (event.status ?? "").toLowerCase();
    const failed = status === "error" || status === "cancelled" || status === "expired";
    if (!failed && !event.prUrl) return null;
    const inProgress = status === "creating" || status === "running";
    const live = inProgress && Boolean(options?.turnActive);
    const tone = inProgress
      ? "text-violet-200/80"
      : failed
        ? "text-red-300/75"
        : "text-emerald-300/70";
    const label = failed
      ? (status === "cancelled"
        ? "Cloud run cancelled"
        : status === "expired"
          ? "Cloud run expired"
          : "Cloud run failed")
      : "Pull request";
    return (
      <div className={cn(
        "inline-flex items-center gap-2 rounded-full border px-2.5 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)]",
        inProgress
          ? "border-violet-300/22"
          : failed
            ? "border-red-400/20 bg-red-500/[0.05]"
            : "border-emerald-400/20 bg-emerald-500/[0.05]",
        tone,
      )} style={inProgress ? { background: "rgba(167,139,250,0.06)" } : undefined}>
        {live ? (
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: "#A78BFA" }} />
            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: "#A78BFA" }} />
          </span>
        ) : inProgress ? (
          <span className="inline-flex h-2 w-2 rounded-full" style={{ background: "#A78BFA" }} />
        ) : (
          <CloudArrowUp size={11} weight="fill" />
        )}
        <span className="font-medium">{label}</span>
        {event.detail ? <span className="truncate text-fg/45">· {event.detail}</span> : null}
        {event.gitBranch ? <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/35">{event.gitBranch}</span> : null}
        {event.prUrl ? (
          <button
            type="button"
            onClick={(clickEvent) => openLinkFromUi(event.prUrl, clickEvent)}
            className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-violet-200/70 hover:text-violet-100"
          >
            PR
          </button>
        ) : null}
      </div>
    );
  }

  /* ── ade_card (generic ADE-emitted card; unknown variants degrade in-place) ── */
  if (event.type === "ade_card") {
    // A new-lane launch's setup record. The live launch snapshot drives it
    // while setup runs; afterwards it is a one-line summary that expands.
    if (event.variant === "lane_setup") {
      return <LaneSetupTranscriptCard card={event} />;
    }
    // An agent asks the person for a new ADE Cloud size: the tier-change card, then its steps.
    if (event.variant === CLOUD_TIER_REQUEST_CARD_VARIANT) {
      return <CloudTierRequestCard card={event} sessionId={options?.sessionId ?? null} />;
    }
    // An agent's Sponsored recommendation from Gravity's Index: inert until the person acts.
    if (event.variant === SPONSORED_PICK_CARD_VARIANT) {
      return <SponsoredPickCard card={event} />;
    }
    // An MCP App: the page a server ships with a tool, run in the scene
    // sandbox. Where this build cannot host one (the web client) the card
    // falls through to its fallback text, which says where apps do run.
    if (event.variant === MCP_APP_CARD_VARIANT && canHostMcpApps()) {
      return <McpAppCard card={event} />;
    }
    // Without a dispatcher the card filters out every non-`open` action, so the
    // schema's action row could never be used. `retry`/`refresh` re-enter the
    // card's own surface (which refetches on mount); anything else is broadcast
    // for a host to pick up, mirroring `ade:chat:open-info`.
    const card = options?.surfaceProfile === "persistent_identity"
      ? sanitizeClaudeSessionQuotaCardForScout(event)
      : event;
    return (
      <AdeCard
        card={card}
        onAction={(actionId) => dispatchAdeCardAction(card, actionId, options?.sessionId ?? null)}
      />
    );
  }

  /* ── Cloud artifact (auto-pulled into lane) ── */
  if (event.type === "cloud_artifact") {
    const sizeKb = typeof event.sizeBytes === "number" && event.sizeBytes > 0
      ? `${(event.sizeBytes / 1024).toFixed(1)} KB`
      : null;
    const filename = (event.path ?? "").split(/[\\/]/).pop() || event.path;
    return (
      <div
        className="inline-flex items-center gap-2 rounded-md border border-violet-300/15 bg-violet-500/[0.05] px-2 py-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-violet-100/80"
      >
        <CloudArrowUp size={10} weight="fill" />
        <span className="font-medium">Pulled</span>
        <span className="truncate font-mono text-[length:calc(var(--chat-font-size)*10/14)] text-fg/65" title={event.lanePath || event.path}>{filename}</span>
        {sizeKb ? <span className="font-mono text-[length:calc(var(--chat-font-size)*9/14)] text-fg/30">{sizeKb}</span> : null}
      </div>
    );
  }

  /* ── Activity ── */
  if (event.type === "activity") {
    const animate = Boolean(options?.turnActive) && !options?.sessionEnded;
    return (
      <span
        className={cn(
          "font-sans text-[length:calc(var(--chat-font-size)*12/14)] italic",
          animate ? "ade-shimmer-text" : "text-fg/35",
        )}
      >
        {formatActivityText(event.activity, event.detail)}
      </span>
    );
  }

  /* ── Status ── */
  if (event.type === "status") {
    const isFailure = event.turnStatus === "failed";
    const isInterrupted = event.turnStatus === "interrupted";
    return (
      <div
        className={cn(
          "flex items-center gap-2 rounded-[var(--chat-radius-pill)] border px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)]",
          turnStatusToneClass({ isFailure, isInterrupted }),
        )}
      >
        <Warning size={11} weight="bold" />
        <span>{sentenceCase(event.turnStatus)}</span>
        {event.message ? (
          <span className="truncate text-[length:calc(var(--chat-font-size)*9/14)] text-fg/55">
            {event.message}
          </span>
        ) : null}
      </div>
    );
  }

  /* ── Delegation ── */
  if (event.type === "delegation_state") {
    const isFailure =
      event.contract.status === "blocked"
      || event.contract.status === "launch_failed"
      || event.contract.status === "failed";
    const label = sentenceCase(`${event.contract.workerIntent} ${event.contract.status}`);
    const detail = (event.message ?? "").trim();
    return (
      <div
        className={cn(
          "flex items-center gap-2 rounded-[var(--chat-radius-pill)] border px-3 py-1.5 font-mono text-[length:calc(var(--chat-font-size)*10/14)]",
          isFailure
            ? "border-red-500/14 bg-red-500/[0.05] text-red-300"
            : "border-border/14 bg-surface-recessed/70 text-muted-fg/55"
        )}
      >
        <Warning size={11} weight="bold" />
        <span>{label}</span>
        {detail ? (
          <span className="truncate text-[length:calc(var(--chat-font-size)*9/14)] text-fg/55">
            {detail}
          </span>
        ) : null}
      </div>
    );
  }

  /* ── Done ── */
  if (event.type === "done") {
    // Rendered as the end-of-turn divider by EventRow (see DoneTurnDivider),
    // which needs the per-turn worked-for duration. Nothing inline here.
    return null;
  }

  /* ── Turn diff summary ── */
  if (event.type === "turn_diff_summary") {
    if (!options?.sessionId) {
      return (
        <TurnDiffSummaryFallback
          turnSummary={event}
          threadSummaries={options?.turnDiffSummaries ?? [event]}
        />
      );
    }
    return (
      <ChatTurnFileChangesPanel
        turnSummary={event}
        threadSummaries={options.turnDiffSummaries ?? [event]}
        sessionId={options.sessionId}
      />
    );
  }

  /* ── Completion report ── */
  if (event.type === "completion_report") {
    const statusTone = completionReportToneClass(event.report.status);
    return (
      <div className={cn("rounded-lg border px-3 py-2.5", statusTone)}>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[length:calc(var(--chat-font-size)*10/14)]">
          <span>Completion</span>
          <span className="text-current/80">{sentenceCase(event.report.status)}</span>
          {event.report.artifacts.length > 0 ? (
            <span className="text-current/70">{event.report.artifacts.length} artifact{event.report.artifacts.length === 1 ? "" : "s"}</span>
          ) : null}
        </div>
        <div className="mt-2 text-[length:calc(var(--chat-font-size)*12/14)] leading-5 text-fg/85">{event.report.summary}</div>
        {event.report.blockerDescription ? (
          <div className="mt-2 text-[length:calc(var(--chat-font-size)*11/14)] leading-5 text-fg/65">{event.report.blockerDescription}</div>
        ) : null}
      </div>
    );
  }

  /* ── Fallback ── */
  return (
    <div className="flex items-center gap-3 py-0.5">
      <div className="h-px flex-1 bg-fg/6" />
      <span className="font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-muted-fg/20">event</span>
      <div className="h-px flex-1 bg-fg/6" />
    </div>
  );
}

function sameChatSourceList(left: readonly ChatSource[], right: readonly ChatSource[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index]!.id !== right[index]!.id || left[index]!.title !== right[index]!.title) return false;
  }
  return true;
}

/**
 * `[G][D] 3 sources` on the turn-end line: a small stack of site favicons
 * (domain initials until they load, or when a site has none) and the count of
 * sources the agent used this turn. Opens the drawer's Sources
 * section narrowed to the turn. Sits on the turn rule, never in the answer's
 * hover footer, so it cannot cover Copy/rewind.
 */
function TurnSourcesChip({
  turnId,
  sources,
  onOpen,
}: {
  turnId: string;
  sources: ChatSource[];
  onOpen?: (turnId: string) => void;
}) {
  const label = pluralCount(sources.length, "source");
  const stack = sources.slice(0, 3);
  const body = (
    <>
      <span className="flex items-center -space-x-1" aria-hidden>
        {stack.map((source) => (
          <span key={source.id} className="rounded-[4px] ring-1 ring-[color:var(--chat-bg,#0b0b0d)]">
            <ChatSourceIcon source={source} size={12} />
          </span>
        ))}
      </span>
      <span>{label}</span>
    </>
  );
  const className = "hidden shrink-0 items-center gap-1.5 rounded-[5px] border border-fg/[0.07] px-1.5 py-px font-mono text-[length:calc(var(--chat-font-size)*9.5/14)] tabular-nums text-fg/45 sm:inline-flex";
  return onOpen ? (
    <button
      type="button"
      onClick={() => onOpen(turnId)}
      title="Show the sources used in this turn"
      className={cn(className, "transition-colors hover:border-fg/[0.16] hover:text-fg/75")}
      data-testid="turn-sources-chip"
    >
      {body}
    </button>
  ) : (
    <span className={className} data-testid="turn-sources-chip">{body}</span>
  );
}

/** `<1s`, `4.2s`, `12s`, `3m 32s`. Sub-second turns read `<1s`, never milliseconds. */
export function formatTurnDuration(durationMs: number): string {
  if (durationMs < 1000) return "<1s";
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds - minutes * 60);
  return remSeconds ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
}


/**
 * Measured duration per `done` row key. A turn runs from its user message; a
 * turn with none (a Claude internal follow-up after background subagents, a
 * scheduled wake) runs from its own `status: started` event. A turn with
 * neither has no known start and gets no duration, so the fold row and the
 * turn-end line both omit it — never a duration measured from whatever row
 * happened to come first.
 */
export function deriveTurnEndDurations(
  rows: readonly { key: string; timestamp: string; event: { type: string } }[],
  turnStartedAtMs: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map<string, number>();
  let userStartMs: number | null = null;
  for (const row of rows) {
    const ts = Date.parse(row.timestamp);
    if (row.event.type === "user_message") {
      // A message still waiting in a queue, or a steer the running turn took
      // in, starts no turn: the clock keeps running from the turn's own
      // message. (A Codex turn read "ran 5.5s" after 17s: the clock restarted
      // at the steer sent during it.)
      const message = row.event as Pick<Extract<AgentChatEvent, { type: "user_message" }>, "steerId" | "deliveryState" | "turnId">;
      if (message.deliveryState === "queued") continue;
      if (userStartMs !== null && !userMessageStartsTurn(message, null)) continue;
      if (Number.isFinite(ts)) userStartMs = ts;
      continue;
    }
    if (row.event.type !== "done") continue;
    const turnId = (row.event as { turnId?: string }).turnId;
    const start = userStartMs ?? (turnId ? turnStartedAtMs.get(turnId) : undefined) ?? null;
    if (start !== null && Number.isFinite(ts)) map.set(row.key, Math.max(0, ts - start));
    userStartMs = null;
  }
  return map;
}

/**
 * End-of-turn divider — a hairline with a mono cutout reading
 * `10:04 · ran 3m 32s` (or the interrupted/failed status + model). Driven by the
 * universal `done` event, so it renders identically for every runtime (Codex /
 * Claude / Cursor / Droid / OpenCode).
 *
 * When the turn captured proof, a small "N proof filed" link sits on the rule
 * and opens the drawer narrowed to it. The pictures show on the rows that
 * filed them — the link is a way back, not a second copy.
 */
function LiveUsageLimitFooterLabel({ elapsed, resetAtMs, repeats }: {
  elapsed: string | null;
  resetAtMs: number | null | undefined;
  repeats: string;
}) {
  const [expiredResetAtMs, setExpiredResetAtMs] = useState<number | null>(null);
  useEffect(() => {
    if (resetAtMs == null || resetAtMs <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = resetAtMs - Date.now();
      if (remaining <= 0) setExpiredResetAtMs(resetAtMs);
      else timer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
    };
    expire();
    return () => clearTimeout(timer);
  }, [resetAtMs]);
  return <>{usageLimitTurnFooterLabel(elapsed, expiredResetAtMs === resetAtMs ? null : resetAtMs)}{repeats}</>;
}

function DoneTurnDivider({
  event,
  timestamp,
  assistantTurnCopyText,
  durationMs,
  toolEntries,
  proofArtifacts,
  scheduledWork,
  turnEndFold = null,
  wakeChain = null,
  onToggleFold,
  onOpenProofDrawer,
  onNavigateSuggestion,
  onInsertDraft,
  onRevealChatTerminal,
  sessionId,
  onReviewInFiles,
  turnFileEntries,
  hasCheckpointDiffSummary,
  turnDiffSummary = null,
  turnDiffSummaries = null,
  usageLimitResumeTurnId,
  usageLimitResumeResetAtMs,
  endedAtUsageLimit = false,
  failureShown = false,
  repeatCount = 1,
  workSummaryInFold = false,
  turnSources,
  onOpenTurnSources,
  onForkFromTurn,
}: {
  event: Extract<AgentChatEvent, { type: "done" }>;
  /** Assistant prose from this turn, excluding the user prompt and folded work. */
  assistantTurnCopyText?: string | null;
  /** "Fork from here": a new chat holding the conversation through this turn. */
  onForkFromTurn?: (request: { turnId: string; timestamp: string }) => void;
  /**
   * This turn folded: its tool and file counts moved up to the fold row, so
   * the line keeps only time, usage, proof, and the checkpoint diff.
   */
  workSummaryInFold?: boolean;
  /** Sources the agent used in this turn: the "N sources" chip. */
  turnSources?: ChatSource[];
  onOpenTurnSources?: (turnId: string) => void;
  timestamp: string;
  durationMs: number | null;
  /**
   * Turn the chat's live usage limit is anchored to, when the host reports one.
   * A turn that matches gets the quiet paused footer even if the SDK did not
   * attach a 429 to the result frame.
   */
  usageLimitResumeTurnId?: string | null;
  usageLimitResumeResetAtMs?: number | null;
  /** The transcript read this turn's own error as a usage limit (`foldTurnFailureRows`). */
  endedAtUsageLimit?: boolean;
  /** This failed turn's failure line is drawn above (`foldTurnFailureRows`): no second "failed" here. */
  failureShown?: boolean;
  /** Identical failed retries folded into this turn, itself included. */
  repeatCount?: number;
  toolEntries: ChatWorkLogEntry[];
  /** Opens the Files tab for this lane. Not a revert — see handleReviewChanges. */
  onReviewInFiles?: () => void;
  /** Raw (un-deduped) code-change entries for this turn. */
  turnFileEntries?: ChatWorkLogEntry[];
  /**
   * True when this turn moved HEAD and therefore already rendered a
   * checkpoint-backed `turn_diff_summary` row (real diffs + SHA-scoped revert).
   * The entry-derived fallback stays out of the way in that case.
   */
  hasCheckpointDiffSummary?: boolean;
  turnDiffSummary?: TurnDiffSummary | null;
  turnDiffSummaries?: TurnDiffSummary[] | null;
  proofArtifacts?: ComputerUseArtifactView[];
  /** Wake-ups, crons, and loops this turn scheduled: chips at the end of the line. */
  scheduledWork?: readonly ChatActivityBundleItem[];
  /** A wake turn has no fold row: its `ran …` opens the fold instead. */
  turnEndFold?: { foldId: string; open: boolean } | null;
  /** Earlier wake checks folded right below this line: a chip that opens them. */
  wakeChain?: { chainId: string; checkCount: number; open: boolean } | null;
  onToggleFold?: (foldId: string) => void;
  onOpenProofDrawer?: (focus?: ProofDrawerFocus) => void;
  onNavigateSuggestion?: (suggestion: OperatorNavigationSuggestion) => void;
  onInsertDraft?: (text: string) => void;
  onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
  sessionId?: string | null;
}) {
  const [usageDetailsOpen, setUsageDetailsOpen] = useState(false);
  const turnProof = proofArtifacts ?? EMPTY_PROOF_ARTIFACTS;
  // A failed turn whose failure line is already drawn ends like any other turn.
  // (A turn the live usage limit is anchored to keeps its paused footer.)
  const completed = event.status === "completed"
    || (failureShown && !isUsageLimitTurn(event, usageLimitResumeTurnId));
  const { label: modelLabel } = resolveModelMeta(event.modelId, event.model);
  const reasonLabel = completed ? null : terminalReasonLabel(event.terminalReason);
  // Same rule as the fold row's `Worked for …`: any measured duration shows.
  const ranFor = durationMs !== null && durationMs > 0
    ? `ran ${formatTurnDuration(durationMs)}`
    : null;
  const tokenLine = formatDoneTurnTokenLine(event.usage);
  // A turn that ended at a usage limit did not fail in any sense the user can
  // act on: nothing is wrong with the work, the provider simply stopped
  // answering, and the pill above the composer already says when it resumes.
  // So the loud `FAILED · api error · USAGE …` line collapses to one quiet
  // sentence and the token accounting moves behind the details toggle, where
  // it stays available without competing with the one fact that matters.
  const usageLimitLive = isUsageLimitTurn(event, usageLimitResumeTurnId);
  const usageLimitPaused = !completed && (usageLimitLive || endedAtUsageLimit);
  const usageLimitElapsed = durationMs !== null ? formatTurnDuration(durationMs) : null;
  const usageLimitRepeats = repeatCount > 1 ? ` · ×${repeatCount}` : "";
  // Older limited turns keep their historical label.
  const usageLimitLabel = usageLimitLive
    ? <LiveUsageLimitFooterLabel
      elapsed={usageLimitElapsed}
      resetAtMs={event.turnId === usageLimitResumeTurnId ? usageLimitResumeResetAtMs : null}
      repeats={usageLimitRepeats}
    />
    : `${usageLimitElapsed ? `Usage limit · ${usageLimitElapsed}` : "Usage limit"}${usageLimitRepeats}`;
  const usageLimitDetails = Boolean(usageLimitPaused && tokenLine);
  const content = usageLimitPaused ? (
    <span className="inline-flex shrink-0 items-center gap-2 px-1 font-sans text-[length:calc(var(--chat-font-size)*10/14)] text-fg/45">
      <span>{usageLimitLabel}</span>
      {usageLimitDetails ? (
        usageDetailsOpen
          ? <CaretDown size={9} weight="bold" className="opacity-55" />
          : <CaretRight size={9} weight="bold" className="opacity-55" />
      ) : null}
    </span>
  ) : (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2 px-1 font-mono tabular-nums text-[length:calc(var(--chat-font-size)*10/14)]",
        completed ? "text-fg/40" : doneStatusToneClass(event.status),
      )}
    >
        {!completed && modelLabel ? (
          <span className="inline-flex items-center gap-1.5 font-sans">
            <ModelGlyph modelId={event.modelId} model={realModelName(event.model)} size={12} className="shrink-0" />
            <span className="font-medium">{modelLabel}</span>
          </span>
        ) : null}
        {ranFor && turnEndFold ? (
          <button
            type="button"
            aria-expanded={turnEndFold.open}
            aria-label={`${turnEndFold.open ? "Hide" : "Show"} the work from this turn`}
            onClick={() => onToggleFold?.(turnEndFold.foldId)}
            className="inline-flex items-center gap-1 rounded font-mono tabular-nums outline-none transition-colors hover:text-fg/80 focus:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/35"
          >
            <Clock size={11} weight="bold" aria-hidden />
            <span>{ranFor}</span>
            {turnEndFold.open
              ? <CaretDown size={9} weight="bold" aria-hidden />
              : <CaretRight size={9} weight="bold" aria-hidden />}
          </button>
        ) : ranFor ? (
          <span className="inline-flex items-center gap-1">
            <Clock size={11} weight="bold" aria-hidden />
            <span>{ranFor}</span>
          </span>
        ) : null}
        {ranFor ? <span className="text-fg/25" aria-hidden>·</span> : null}
        {completed ? (
          <span>{formatTime(timestamp)}</span>
        ) : (
          <span className="font-sans font-medium">{sentenceCase(event.status)}</span>
        )}
        {reasonLabel ? (
          <>
            <span className="opacity-40">·</span>
            <span className="font-sans">{reasonLabel}</span>
          </>
        ) : null}
    </span>
  );
  const checkpointFileList = turnDiffSummary ? aggregateFiles([turnDiffSummary]) : [];
  const checkpointFiles = checkpointFileList.length > 0
    ? {
        count: checkpointFileList.length,
        additions: checkpointFileList.reduce((sum, file) => sum + file.additions, 0),
        deletions: checkpointFileList.reduce((sum, file) => sum + file.deletions, 0),
      }
    : null;
  const checkpointDetail = turnDiffSummary && sessionId && checkpointFiles ? (
    <ChatTurnFileChangesPanel
      turnSummary={turnDiffSummary}
      threadSummaries={turnDiffSummaries?.length ? turnDiffSummaries : [turnDiffSummary]}
      sessionId={sessionId}
      variant="detail"
    />
  ) : null;
  const proofChip = turnProof.length > 0 ? (
    <ChatProofCount
      count={turnProof.length}
      onOpen={onOpenProofDrawer ? () => onOpenProofDrawer(turnProofFocus(turnProof)) : undefined}
    />
  ) : null;
  const turnLeading = (
    <span className="inline-flex min-w-0 items-center gap-2">
      {usageLimitDetails ? (
        <button
          type="button"
          aria-expanded={usageDetailsOpen}
          aria-label={`${usageDetailsOpen ? "Hide" : "Show"} details from this turn`}
          onClick={() => setUsageDetailsOpen((open) => !open)}
          className="rounded-md py-0.5 transition-colors hover:bg-fg/[0.025] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/35"
        >
          {content}
        </button>
      ) : content}
      {proofChip}
      {turnSources?.length && event.turnId ? (
        <TurnSourcesChip turnId={event.turnId} sources={turnSources} onOpen={onOpenTurnSources} />
      ) : null}
    </span>
  );

  // Copy and Fork show on hover. They sit after the token counts, so their
  // empty space never opens a gap in the middle of the line.
  const hoverActions = assistantTurnCopyText?.trim() || (onForkFromTurn && event.turnId) ? (
    <span className="inline-flex shrink-0 items-center gap-2">
        {assistantTurnCopyText?.trim() ? (
        <MessageCopyButton
          value={assistantTurnCopyText}
          label="Copy turn"
          title="Copy whole turn"
          iconOnly
          className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/turnend:opacity-100 focus-visible:opacity-100"
        />
      ) : null}
      {onForkFromTurn && event.turnId ? (
        <button
          type="button"
          data-testid="turn-fork-from-here"
          aria-label="Fork from here"
          title="Fork from here: a new chat with the conversation up to this point"
          onClick={() => onForkFromTurn({ turnId: event.turnId!, timestamp })}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg/35 transition-[color,opacity] hover:bg-fg/[0.05] hover:text-[color:color-mix(in_srgb,var(--chat-accent)_80%,var(--color-fg))] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--chat-accent)]/40 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/turnend:opacity-100"
        >
          <GitFork size={11} weight="bold" aria-hidden />
        </button>
      ) : null}
    </span>
  ) : null;

  return (
    <div className="group/turnend my-2 min-w-0">
      <ChatTurnWorkSummary
        toolEntries={workSummaryInFold ? EMPTY_WORK_LOG_ENTRIES : toolEntries}
        fileEntries={hasCheckpointDiffSummary || workSummaryInFold
          ? EMPTY_WORK_LOG_ENTRIES
          : (turnFileEntries ?? EMPTY_WORK_LOG_ENTRIES)}
        onReviewInFiles={onReviewInFiles}
        onNavigateSuggestion={onNavigateSuggestion}
        onInsertDraft={onInsertDraft}
        onRevealChatTerminal={onRevealChatTerminal}
        sessionId={sessionId}
        leading={turnLeading}
        tokenUsage={usageLimitPaused ? null : event.usage}
        trailing={scheduledWork?.length || wakeChain ? (
          <span className="inline-flex min-w-0 items-center gap-2">
            {scheduledWork?.length ? (
              <ScheduledWorkChips
                items={scheduledWork}
                onOpen={(item) => openChatInfoFromActivity(sessionId, item.event.sourceTaskId ?? item.event.id)}
              />
            ) : null}
            {wakeChain ? (
              <WakeChainChip
                chainId={wakeChain.chainId}
                checkCount={wakeChain.checkCount}
                open={wakeChain.open}
                onToggle={onToggleFold}
              />
            ) : null}
          </span>
        ) : null}
        actions={hoverActions}
        checkpointFiles={checkpointFiles}
        checkpointDetail={checkpointDetail}
      />
      <AnimatePresence initial={false}>
        {usageLimitDetails && usageDetailsOpen ? (
          <motion.div
            initial={{ opacity: 0, height: 0, y: -4 }}
            animate={{ opacity: 1, height: "auto", y: 0 }}
            exit={{ opacity: 0, height: 0, y: -4 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="mt-2 w-full max-w-[var(--chat-content-width,52rem)] overflow-hidden border-l border-fg/[0.08] pl-4"
          >
            <div
              data-testid="done-turn-usage-detail"
              className="mb-2 font-mono tabular-nums text-[length:calc(var(--chat-font-size)*10/14)] text-fg/40"
            >
              {tokenLine}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/**
 * The one row a finished turn's intermediate work folds into:
 * `Worked for 4m 12s · 18 tools · 3 files · 2 subagents`, closed by default.
 * Opening it lists the turn's tools and files (the same disclosure the turn-end
 * line used to carry) and reveals the folded rows below it in their original
 * order. Rules: `shared/chatTurnFold.ts`.
 */
function TurnFoldRow({
  event,
  open,
  onToggle,
  durationMs,
  toolEntries,
  fileEntries,
  hasCheckpointDiffSummary,
  turnDiffSummaries,
  onReviewInFiles,
  onNavigateSuggestion,
  onInsertDraft,
  onRevealChatTerminal,
  sessionId,
  sourceCount = 0,
  proofArtifacts = EMPTY_PROOF_ARTIFACTS,
  onOpenProofDrawer,
}: {
  event: TurnFoldRenderEvent;
  open: boolean;
  onToggle?: (foldId: string) => void;
  durationMs: number | null;
  toolEntries: ChatWorkLogEntry[];
  fileEntries: ChatWorkLogEntry[];
  hasCheckpointDiffSummary: boolean;
  turnDiffSummaries?: TurnDiffSummary[];
  onReviewInFiles?: () => void;
  onNavigateSuggestion?: (suggestion: OperatorNavigationSuggestion) => void;
  onInsertDraft?: (text: string) => void;
  onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
  sessionId?: string | null;
  /** Sources the agent used in this turn (same count as the turn-end chip). */
  sourceCount?: number;
  /** Proof the turn filed (same records as the turn-end link). */
  proofArtifacts?: ComputerUseArtifactView[];
  onOpenProofDrawer?: (focus?: ProofDrawerFocus) => void;
}) {
  const toolCount = useMemo(() => dedupeChatToolActivityEntries(toolEntries).length, [toolEntries]);
  const checkpointSummary = hasCheckpointDiffSummary
    ? (turnDiffSummaries?.find((summary) => summary.turnId === event.turnId) ?? null)
    : null;
  const fileCount = useMemo(
    () => (checkpointSummary
      ? aggregateFiles([checkpointSummary]).length
      : countChatTurnChangedFiles(fileEntries)),
    [checkpointSummary, fileEntries],
  );
  const duration = durationMs !== null && durationMs > 0 ? formatTurnDuration(durationMs) : null;
  const label = formatTurnFoldLabel({
    duration,
    status: event.status,
    toolCount,
    fileCount,
    subagentCount: event.subagentCount,
    jobCount: event.jobCount,
    failedJobCount: event.failedJobCount,
    sourceCount,
  });
  const jobCount = event.jobCount ?? 0;
  const failedJobCount = event.failedJobCount ?? 0;
  // The same icons the turn-end line used for these counts, so the fold reads
  // as that line moved up: wrench for tools, diff for files, robot for
  // subagents, terminal for background jobs (red when any failed).
  const counts = [
    toolCount > 0
      ? { key: "tools", text: pluralCount(toolCount, "tool"), icon: <Wrench size={10} weight="bold" className="shrink-0 text-sky-300/70" aria-hidden /> }
      : null,
    fileCount > 0
      ? { key: "files", text: pluralCount(fileCount, "file"), icon: <GitDiff size={10} weight="bold" className="shrink-0 text-emerald-300/75" aria-hidden /> }
      : null,
    event.subagentCount > 0
      ? { key: "subagents", text: pluralCount(event.subagentCount, "subagent"), icon: <Robot size={10} weight="duotone" className="shrink-0 text-violet-300/70" aria-hidden /> }
      : null,
    jobCount > 0
      ? {
          key: "jobs",
          text: formatTurnFoldJobCount(jobCount, failedJobCount),
          icon: <Terminal size={10} weight="bold" className={cn("shrink-0", failedJobCount > 0 ? "text-red-400/85" : "text-amber-200/70")} aria-hidden />,
          tone: failedJobCount > 0 ? "text-red-300/85" : undefined,
        }
      : null,
    sourceCount > 0
      ? { key: "sources", text: pluralCount(sourceCount, "source"), icon: <Globe size={10} weight="bold" className="shrink-0 text-cyan-300/70" aria-hidden /> }
      : null,
  ].filter((count): count is { key: string; text: string; icon: React.ReactElement; tone?: string } => count !== null);
  // The checkpoint diff stays on the turn-end line; the fold only lists the
  // entry-derived files when there is no checkpoint to show them.
  const detailFileEntries = checkpointSummary ? EMPTY_WORK_LOG_ENTRIES : fileEntries;
  return (
    <div className="min-w-0" data-testid="turn-fold-row">
      {/* One line at every width. A narrow row keeps each count's icon and
          number and drops its word ("4 tools" -> "4"), never half a word. */}
      <div className="@container flex min-w-0 max-w-full items-center">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label}. ${open ? "Hide" : "Show"} the work from this turn`}
        onClick={() => onToggle?.(event.foldId)}
        // Mouse focus draws nothing; only keyboard focus gets the ring.
        className="inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 font-sans text-[length:calc(var(--chat-font-size)*11/14)] tabular-nums text-fg/50 outline-none transition-colors hover:text-fg/80 focus:outline-none focus-visible:ring-1 focus-visible:ring-violet-300/35"
      >
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
          <span className="shrink-0">{formatTurnFoldHead({ duration, status: event.status })}</span>
          {counts.map((count) => (
            <span key={count.key} className={cn("inline-flex min-w-0 items-center gap-1", count.tone)} data-testid={`turn-fold-count-${count.key}`}>
              <span className="shrink-0 text-fg/25" aria-hidden>{" · "}</span>
              {count.icon}
              <span className="shrink-0">{count.text.split(" ")[0]}</span>
              <span className="hidden shrink-0 @[30rem]:inline">{count.text.split(" ").slice(1).join(" ")}</span>
            </span>
          ))}
        </span>
        {open
          ? <CaretDown size={9} weight="bold" className="shrink-0" aria-hidden />
          : <CaretRight size={9} weight="bold" className="shrink-0" aria-hidden />}
      </button>
      {proofArtifacts.length > 0 ? (
        <ChatProofCount
          compact
          count={proofArtifacts.length}
          onOpen={onOpenProofDrawer ? () => onOpenProofDrawer(turnProofFocus(proofArtifacts)) : undefined}
        />
      ) : null}
      </div>
      {open && (toolCount > 0 || detailFileEntries.length > 0) ? (
        <div className="min-w-0 pl-1.5">
          <ChatTurnWorkSummary
            align="start"
            toolEntries={toolEntries}
            fileEntries={detailFileEntries}
            onReviewInFiles={onReviewInFiles}
            onNavigateSuggestion={onNavigateSuggestion}
            onInsertDraft={onInsertDraft}
            onRevealChatTerminal={onRevealChatTerminal}
            sessionId={sessionId}
          />
        </div>
      ) : null}
    </div>
  );
}

function getGroupedTurnId(envelope: TranscriptGroupedEnvelope | undefined): string | null {
  if (!envelope) return null;
  if (envelope.event.type === "work_log_group") {
    return envelope.event.turnId ?? envelope.event.entries[0]?.turnId ?? null;
  }
  if (envelope.event.type === "activity_bundle") {
    return envelope.event.turnId ?? envelope.event.items.find((item) => item.event.turnId)?.event.turnId ?? null;
  }
  return "turnId" in envelope.event ? envelope.event.turnId ?? null : null;
}

/* ── Main component ── */

/**
 * Whether an assistant reply carrying `replyTo` should display the faint
 * `↩ <preview>` indicator above its prose.
 *
 * Hidden when the reply directly answers the newest person message immediately
 * above it (with no newer person message or reply to a different message in
 * between). Shown whenever another message intervened or the target is earlier
 * / not yet loaded in the window.
 */
export function shouldShowReplyToIndicator(
  rows: readonly { event: AgentChatEvent | { type: string } }[],
  rowIndex: number,
  replyTo: AgentChatReplyTo | null | undefined,
): boolean {
  const targetKey = replyTo?.targetKey?.trim();
  if (!targetKey) return false;
  const currentRow = rows[rowIndex];
  const currentTurnId = currentRow && "turnId" in currentRow.event ? (currentRow.event as { turnId?: string }).turnId : undefined;
  for (let i = rowIndex - 1; i >= 0; i -= 1) {
    const event = rows[i]?.event;
    if (!event) continue;
    if (event.type === "user_message") {
      const userEvent = event as Extract<AgentChatEvent, { type: "user_message" }>;
      if (!isReaderAuthoredMessage(userEvent.metadata)) continue;
      return userMessageReactionKey(userEvent) !== targetKey;
    }
    if (event.type === "text") {
      const textEvent = event as Extract<AgentChatEvent, { type: "text" }>;
      if (textEvent.replyTo?.targetKey) {
        if (textEvent.replyTo.targetKey !== targetKey) return true;
        continue;
      }
      if (currentTurnId && textEvent.turnId && textEvent.turnId !== currentTurnId) {
        return true;
      }
    }
  }
  return true;
}

type EventRowProps = SpawnedChatProviderProps & {
  envelope: TranscriptGroupedEnvelope;
  showTurnDivider: boolean;
  turnDividerLabel: string | null;
  showForkHistoryDivider?: boolean;
  turnModel: { label: string; modelId?: string; model?: string } | null;
  turnEndDurationMs?: number | null;
  turnToolEntries?: ChatWorkLogEntry[];
  onApproval?: (itemId: string, decision: AgentChatApprovalDecision, responseText?: string | null, answers?: Record<string, string | string[]>) => void;
  onQuietTurnRecovery?: (args: AgentChatRecoverCodexTurnArgs) => Promise<AgentChatRecoverCodexTurnResult>;
  onRecoverContinuity?: (args: AgentChatRecoverContinuityArgs) => Promise<AgentChatContinuityRecoveryResult>;
  isScoutContinuity?: boolean;
  onRetryProviderFailure?: (turnId: string | null) => Promise<string | null>;
  /** Re-runs compaction through the pane's guarded compact action. */
  onRetryCompaction?: () => void;
  /** Merge key of the chat's latest compaction; only that divider offers Retry. */
  latestCompactionKey?: string | null;
  onChooseProviderFailureModel?: () => void;
  onRunUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  onEditUnprocessedMessage?: (event: UserMessageEvent) => void;
  onDismissUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  /** CTO chats only: the person's emoji on one of the CTO's messages. */
  onReactToMessage?: AgentChatReactHandler;
  onOpenReactionMenu?: (menu: ChatReactionMenuState) => void;
  showReplyTo?: boolean;
  onJumpToReplyTarget?: (targetKey: string, sourceRowKey: string) => void;
  replyToLoading?: boolean;
  replyToUnavailable?: boolean;
  suppressedTrackedSessionIds?: ReadonlySet<string>;
  trackedSpawnsBySessionId?: ReadonlyMap<string, CtoTrackedChatInfo>;
  foldedMessageOutcome?: string | null;
  surfaceMode?: ChatSurfaceMode;
  surfaceProfile?: ChatSurfaceProfile;
  assistantLabel?: string;
  turnActive?: boolean;
  sessionTurnActive?: boolean;
  sessionEnded?: boolean;
  /** A usage limit is live for this chat (see `AgentChatUsageLimitResume`). */
  usageLimitResumeActive?: boolean;
  /** Turn that limit is anchored to, when the host reports one. */
  usageLimitResumeTurnId?: string | null;
  usageLimitResumeResetAtMs?: number | null;
  onOpenWorkspacePath?: (path: string | WorkspacePathLocation) => void;
  onNavigateSuggestion?: (suggestion: OperatorNavigationSuggestion) => void;
  onReviewChanges?: () => void;
  turnFileEntries?: ChatWorkLogEntry[];
  /** This turn already rendered a checkpoint-backed `turn_diff_summary` row. */
  hasCheckpointDiffSummary?: boolean;
  onInsertDraft?: (text: string) => void;
  onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
  onRewindFiles?: (request: { messageId: string; timestamp: string; text: string }) => void;
  turnDiffSummaries?: TurnDiffSummary[];
  respondingApprovalIds?: Set<string>;
  pendingApprovalIds?: Set<string>;
  resolvedInputStates?: Map<string, PendingInputResolution>;
  resolvedInputAnswers?: Map<string, Record<string, string | string[]>>;
  laneId?: string | null;
  sessionId?: string | null;
  runtimeName?: string | null;
  jiraIssueSnapshotsById?: ReadonlyMap<string, LaneJiraIssue>;
  anchored?: boolean;
  onScrollToRowKey?: (rowKey: string) => void;
  assistantTurnCopyText?: string | null;
  interimText?: boolean;
  turnEndText?: boolean;
  staleInterruptReceipts?: Set<string>;
  onCancelQueuedMessage?: (uuid: string) => void;
  onRestoreCancelledQueue?: (recoveryId: string) => Promise<boolean>;
  settledQueueRecoveryIds?: Set<string>;
  sentSubagentAnswers?: Set<string>;
  /** Stop one running subagent / background task by provider task id. */
  onStopSubagent?: (taskId: string) => void;
  /** Proof captured during this turn — surfaced as a chip on the turn rule. */
  turnProof?: ComputerUseArtifactView[];
  /** Wake-ups, crons, and loops this turn scheduled, drawn on its turn-end line. */
  turnScheduledWork?: readonly ChatActivityBundleItem[];
  /** A wake turn's fold, opened from its turn-end line. */
  turnEndFold?: { foldId: string; open: boolean } | null;
  /** Earlier wake checks folded under this turn-end line. */
  turnEndWakeChain?: { chainId: string; checkCount: number; open: boolean } | null;
  /** Proof captured after this row but outside a completed turn window. */
  inlineProof?: ComputerUseArtifactView[];
  onOpenProofDrawer?: (focus?: ProofDrawerFocus) => void;
  /** This row is the trailing streaming assistant text row (paced reveal). */
  pacedTextReveal?: boolean;
  /** This reasoning row is the live turn's newest, still-streaming row. */
  liveThinking?: boolean;
  /** A finished `/compact` turn: the compaction line stands in for the turn-end line. */
  compactOnlyTurn?: boolean;
  /** `turn_fold` rows: whether the fold is open. */
  turnFoldOpen?: boolean;
  onToggleTurnFold?: (foldId: string) => void;
  /** `done` rows of a folded turn: the tool/file counts live on the fold row. */
  turnWorkInFold?: boolean;
  /** `done` / `turn_fold` rows: sources the agent used this turn. */
  turnSources?: ChatSource[];
  onOpenTurnSources?: (turnId: string) => void;
  onForkFromTurn?: (request: { turnId: string; timestamp: string }) => void;
};

const EventRow = React.memo(function EventRow({
  envelope,
  showTurnDivider,
  turnDividerLabel,
  showForkHistoryDivider,
  turnModel,
  turnEndDurationMs,
  turnToolEntries = [],
  onApproval,
  onQuietTurnRecovery,
  onRecoverContinuity,
  isScoutContinuity,
  onRetryProviderFailure,
  onRetryCompaction,
  latestCompactionKey,
  onChooseProviderFailureModel,
  onRunUnprocessedMessage,
  onEditUnprocessedMessage,
  onDismissUnprocessedMessage,
  onReactToMessage,
  onOpenReactionMenu,
  showReplyTo,
  onJumpToReplyTarget,
  replyToLoading,
  replyToUnavailable,
  suppressedTrackedSessionIds,
  trackedSpawnsBySessionId,
  foldedMessageOutcome,
  surfaceMode = "standard",
  surfaceProfile = "standard",
  assistantLabel,
  sessionProvider,
  resolveSpawnedChatProvider,
  turnActive,
  sessionTurnActive,
  sessionEnded,
  usageLimitResumeActive,
  usageLimitResumeTurnId,
  usageLimitResumeResetAtMs,
  onOpenWorkspacePath,
  onNavigateSuggestion,
  onReviewChanges,
  turnFileEntries,
  hasCheckpointDiffSummary,
  onInsertDraft,
  onRevealChatTerminal,
  onRewindFiles,
  turnDiffSummaries,
  respondingApprovalIds,
  pendingApprovalIds,
  resolvedInputStates,
  resolvedInputAnswers,
  laneId,
  sessionId,
  runtimeName,
  jiraIssueSnapshotsById,
  runtimePin,
  anchored,
  onScrollToRowKey,
  assistantTurnCopyText,
  interimText,
  turnEndText,
  staleInterruptReceipts,
  onCancelQueuedMessage,
  onRestoreCancelledQueue,
  settledQueueRecoveryIds,
  sentSubagentAnswers,
  onStopSubagent,
  turnProof,
  turnScheduledWork,
  turnEndFold,
  turnEndWakeChain,
  inlineProof,
  onOpenProofDrawer,
  pacedTextReveal,
  liveThinking = false,
  compactOnlyTurn = false,
  turnFoldOpen = false,
  onToggleTurnFold,
  turnWorkInFold = false,
  turnSources,
  onOpenTurnSources,
  onForkFromTurn,
}: EventRowProps) {
  const chatInfoHostAvailable = React.useContext(ChatInfoHostContext);
  const sideChatTranscript = React.useContext(SideChatTranscriptContext);
  const playEntrance = useRowEntrance(envelope.key);
  const doneTurnId = envelope.event.type === "done" ? envelope.event.turnId : null;
  return (
    <div
      data-chat-row-key={envelope.key}
      data-chat-anchored-row={anchored ? "true" : undefined}
      className={cn(
        "min-w-0 max-w-full space-y-3 transition-colors duration-700",
        // Assistant hover actions float below their text row; keep horizontal
        // overflow contained without clipping the vertical footer, and lift
        // the hovered/focused row above its sibling so the smiley & copy
        // buttons are never covered by the row below.
        envelope.event.type === "text" || interimText || turnEndText
          ? "relative overflow-x-clip hover:z-20 focus-within:z-20"
          : "overflow-hidden",
        anchored && "rounded-lg bg-amber-300/[0.08] ring-1 ring-amber-300/15",
      )}
    >
      {showForkHistoryDivider ? (
        <ChatOriginDivider
          className="my-3"
          testId="fork-history-divider"
          label="Forked from the previous chat — full history above"
          icon={<GitFork size={12} weight="regular" className="opacity-80" aria-hidden />}
        />
      ) : null}
      {showTurnDivider ? (
        <div className="my-4 flex items-center gap-3">
          <span className="h-px flex-1 bg-fg/[0.06]" />
          <span
            className="shrink-0 px-1 font-sans text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/38"
            title={turnModel?.label ?? undefined}
          >
            {turnDividerLabel ?? "Turn"}
          </span>
          <span className="h-px flex-1 bg-fg/[0.06]" />
        </div>
      ) : null}
      {envelope.event.type === "turn_fold" ? (
        <TurnFoldRow
          event={envelope.event}
          open={turnFoldOpen}
          onToggle={onToggleTurnFold}
          durationMs={turnEndDurationMs ?? null}
          toolEntries={turnToolEntries}
          fileEntries={turnFileEntries ?? EMPTY_WORK_LOG_ENTRIES}
          hasCheckpointDiffSummary={Boolean(hasCheckpointDiffSummary)}
          turnDiffSummaries={turnDiffSummaries}
          onReviewInFiles={onReviewChanges}
          onNavigateSuggestion={onNavigateSuggestion}
          onInsertDraft={onInsertDraft}
          onRevealChatTerminal={onRevealChatTerminal}
          sessionId={sessionId}
          sourceCount={turnSources?.length ?? 0}
          proofArtifacts={turnProof}
          onOpenProofDrawer={onOpenProofDrawer}
        />
      ) : envelope.event.type === "new_since_divider" ? (
        <NewSinceDivider sinceMs={envelope.event.sinceMs} />
      ) : envelope.event.type === "wake_chain" ? (
        <WakeChainRow event={envelope.event} open={turnFoldOpen} onToggle={onToggleTurnFold} />
      ) : envelope.event.type === "work_log_group" ? (
        // Only groups holding computer-use actions reach the timeline; their
        // other tools stay in the tools toggle. The CTO thread also keeps its
        // state changes, drawn as quiet chips.
        surfaceProfile === "persistent_identity" && drawsCtoChips(envelope.event.entries, suppressedTrackedSessionIds) ? (
          <>
            <CtoToolChips
              entries={envelope.event.entries}
              suppressedTrackedSessionIds={suppressedTrackedSessionIds}
              trackedBySessionId={trackedSpawnsBySessionId}
            />
            {hasComputerUseEntries(envelope.event.entries)
              ? <ChatComputerUseActionRun entries={envelope.event.entries} compactAll={envelope.event.computerUseCompact === true} />
              : null}
          </>
        ) : (
          <ChatComputerUseActionRun entries={envelope.event.entries} compactAll={envelope.event.computerUseCompact === true} />
        )
      ) : envelope.event.type === "activity_bundle"
        ? <ChatActivityBundle event={envelope.event} sessionId={sessionId} hidePendingSchedules={surfaceProfile === "persistent_identity"} />
        : renderEvent(envelope as RenderEnvelope, {
            onApproval,
            onQuietTurnRecovery,
            onRecoverContinuity,
            isScoutContinuity,
            onRetryProviderFailure,
            onRetryCompaction,
            latestCompactionKey,
            onChooseProviderFailureModel,
            onRunUnprocessedMessage,
            onEditUnprocessedMessage,
            onDismissUnprocessedMessage,
            onReactToMessage,
            onOpenReactionMenu,
            showReplyTo,
            onJumpToReplyTarget,
            replyToLoading,
            replyToUnavailable,
            trackedSpawnsBySessionId,
            foldedMessageOutcome,
            turnModel,
            surfaceMode,
            surfaceProfile,
            assistantLabel,
            sessionProvider,
            resolveSpawnedChatProvider,
            turnActive,
            sessionTurnActive,
            sessionEnded,
            usageLimitResumeActive,
            onOpenWorkspacePath,
            respondingApprovalIds,
            pendingApprovalIds,
            resolvedInputStates,
            resolvedInputAnswers,
            laneId,
            sessionId,
            runtimeName,
            jiraIssueSnapshotsById,
            runtimePin,
            onRevealChatTerminal,
            chatInfoHostAvailable,
            onRewindFiles,
            turnDiffSummaries,
            onScrollToRowKey,
            interimText,
            turnEndText,
            staleInterruptReceipts,
            onCancelQueuedMessage,
            onRestoreCancelledQueue,
            settledQueueRecoveryIds,
            sentSubagentAnswers,
            onStopSubagent,
            pacedTextReveal,
            liveThinking,
            sideChatTranscript,
            playEntrance,
          })}
      {envelope.event.type === "done" && !(compactOnlyTurn && envelope.event.status === "completed") ? (
        // The CTO thread keeps a finished turn's stats line (time, tokens,
        // tool count) out of sight until the person hovers the reply.
        <div className={surfaceProfile === "persistent_identity" && envelope.event.status === "completed" ? "ade-cto-turnend" : "contents"}>
          <DoneTurnDivider
            event={envelope.event}
            timestamp={envelope.timestamp}
            assistantTurnCopyText={assistantTurnCopyText}
            durationMs={turnEndDurationMs ?? null}
            toolEntries={turnToolEntries}
            proofArtifacts={turnProof}
            scheduledWork={turnScheduledWork}
            turnEndFold={turnEndFold}
            wakeChain={turnEndWakeChain}
            onToggleFold={onToggleTurnFold}
            onOpenProofDrawer={onOpenProofDrawer}
            onNavigateSuggestion={onNavigateSuggestion}
            onInsertDraft={onInsertDraft}
            onRevealChatTerminal={onRevealChatTerminal}
            sessionId={sessionId}
            onReviewInFiles={onReviewChanges}
            turnFileEntries={turnFileEntries}
            hasCheckpointDiffSummary={hasCheckpointDiffSummary}
            turnDiffSummary={doneTurnId
              ? (turnDiffSummaries?.find((summary) => summary.turnId === doneTurnId) ?? null)
              : null}
            turnDiffSummaries={turnDiffSummaries}
            usageLimitResumeTurnId={usageLimitResumeTurnId}
            usageLimitResumeResetAtMs={usageLimitResumeResetAtMs}
            endedAtUsageLimit={envelope.endedAtUsageLimit === true}
            failureShown={envelope.failureShown === true}
            repeatCount={envelope.repeatCount ?? 1}
            workSummaryInFold={turnWorkInFold}
            turnSources={turnSources}
            onOpenTurnSources={onOpenTurnSources}
            onForkFromTurn={onForkFromTurn}
          />
        </div>
      ) : null}
      {inlineProof?.length ? (
        <div className="w-full max-w-[var(--chat-content-width,52rem)]">
          <ChatProofCount
            count={inlineProof.length}
            // Proof between rows: mid-turn, or idle between turns, so not "This turn".
            onOpen={onOpenProofDrawer ? () => onOpenProofDrawer(proofDrawerFocus("Filed here", inlineProof)) : undefined}
          />
        </div>
      ) : null}
    </div>
  );
});

/**
 * MeasuredEventRow wraps EventRow and reports its rendered height back to the
 * virtualizer so subsequent frames use real measured sizes instead of estimates.
 */
const MeasuredEventRow = React.memo(function MeasuredEventRow({
  rowKey,
  onMeasure,
  ...rest
}: EventRowProps & { rowKey: string; onMeasure: (rowKey: string, height: number) => void }) {
  const rowRef = useRef<HTMLDivElement | null>(null);

  // Keyed by the row, not its position: an older page prepended above shifts
  // every index, and re-running this effect forced a layout read per mounted
  // row on every page (a quarter of a long chat's history fill).
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    let raf: number | null = null;
    const isParked = () => isInParkedSurface(el);
    const measureNow = (fallbackHeight = 0) => {
      // Never force synchronous layout reads (`offsetHeight`/`getBoundingClientRect`)
      // when this chat sits inside a parked (`content-visibility: hidden`) surface.
      if (isParked()) return;
      // The rect is screen pixels under hosted-web body zoom; the heights the
      // scroll math stores are layout pixels.
      const height = Math.max(el.offsetHeight, toLayoutPx(el.getBoundingClientRect().height), fallbackHeight);
      // A row that draws nothing measures 0 and must say so, or it keeps its
      // estimate as blank space. A 0 from a hidden pane (no layout box) is not
      // a measurement.
      if (height > 0 || el.getClientRects().length > 0) onMeasure(rowKey, height);
    };

    measureNow();
    raf = requestAnimationFrame(() => measureNow());

    if (typeof ResizeObserver === "undefined") {
      return () => {
        if (raf !== null) cancelAnimationFrame(raf);
      };
    }

    const observer = new ResizeObserver((entries) => {
      if (isParked()) return;
      const entry = entries[0];
      if (!entry) return;
      const boxHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (boxHeight > 0) {
        onMeasure(rowKey, boxHeight);
        return;
      }
      measureNow(boxHeight);
    });
    observer.observe(el);
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [rowKey, onMeasure]);

  return (
    <div ref={rowRef} data-chat-virtualized-row="true" className="min-w-0 max-w-full overflow-visible">
      <EventRow {...rest} />
    </div>
  );
});

/** Shared empty set: a chat with no duplicate answers keeps one identity. */
const EMPTY_FIND_EXCLUDED_KEYS: ReadonlySet<string> = new Set();

/* ── Virtualization constants ── */

/** Estimated height per message row (px) used before real measurement. */
const ESTIMATED_ROW_HEIGHT = 80;
/**
 * The virtual box while the list follows the bottom: its rows sit at its end.
 * Rows that just mounted keep their estimated height in the box until they
 * measure; estimates that ran high left that slack under the last message, and
 * the view pinned to the end showed an empty pane for a frame. At the end, the
 * slack sits above the mounted rows, out of view.
 */
const END_ALIGNED_VIRTUAL_BOX_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  justifyContent: "flex-end",
};
/** Column width assumed by the per-row estimate before the column is measured. */
const ESTIMATE_DEFAULT_COLUMN_WIDTH_PX = 720;
/** The per-row estimate is recomputed only when the column width moves a full step. */
const ESTIMATE_WIDTH_STEP_PX = 64;

function countWrappedLines(text: string, charsPerLine: number): number {
  let lines = 0;
  for (const line of text.split("\n")) lines += Math.max(1, Math.ceil(line.length / charsPerLine));
  return lines;
}

/**
 * Best guess at a row's height before it has ever been measured.
 *
 * One number for every kind placed a one-line fold row and a 40-line answer at
 * the same 80px, so a window of unmeasured rows (a freshly prepended page, a
 * reopened long chat) laid out far from where it measured and the thread
 * jumped as the real heights landed. The figures follow the row styles: prose
 * at ~7.6px per character and ~22px per line across the content column, user
 * bubbles at three quarters of it, and fixed sizes for chips and cards.
 */
export function estimateTranscriptRowHeight(
  row: TranscriptGroupedEnvelope,
  columnWidthPx: number,
): number {
  const width = columnWidthPx > 0 ? columnWidthPx : ESTIMATE_DEFAULT_COLUMN_WIDTH_PX;
  const event = row.event;
  switch (event.type) {
    case "turn_fold":
    case "wake_chain":
    case "new_since_divider":
      return 26;
    case "done":
      return 34;
    case "work_log_group":
      return estimateComputerUseRunHeight(event.entries, event.computerUseCompact === true) || 30;
    case "reasoning":
    case "activity_bundle":
    case "status":
    case "system_notice":
    case "turn_details":
    case "scheduled_wake_divider":
    case "spawn_wake_divider":
      return 30;
    case "task_list":
      // Collapsed by default: one line in a bordered card.
      return 38;
    case "user_message": {
      const text = event.displayText ?? event.text ?? "";
      const charsPerLine = Math.max(16, Math.floor((width * 0.75) / 7.6));
      // + the status line under the bubble (Steered, Sent after turn, …).
      const statusLine = describeUserMessageStatus(event) ? 20 : 0;
      return Math.min(2_400, 30 + statusLine + countWrappedLines(text, charsPerLine) * 21);
    }
    case "text": {
      const charsPerLine = Math.max(24, Math.floor(width / 7.6));
      // + the 22px hover-footer line (timestamp, Copy) under the prose.
      return Math.min(6_000, 32 + countWrappedLines(event.text ?? "", charsPerLine) * 22);
    }
    case "ade_card":
    case "approval_request":
    case "structured_question":
    case "plan":
    case "error":
    case "todo_update":
    case "subagent_spawn_anchor":
    case "subagent_result_card":
      return 96;
    case "background_job_line":
    case "background_job_group":
    case "codex_image_view":
      // One compact line; a group or a picture opens inline only on a click.
      return 28;
    case "workflow_script":
      // One compact line; the script opens inline only on a click.
      return 26;
    case "subagent_card_grid": {
      const workflow = workflowRunShape(event.members);
      if (workflow) {
        // Workflow run view: a header, one block per phase (label + one line
        // per agent), and a line for queued agents.
        const blocks = workflow.blocks.length + (workflow.unphased.length > 0 ? 1 : 0);
        const rows = event.members.length - 1;
        return (workflow.queued > 0 ? 22 : 0) + 30 + blocks * 22 + rows * 60 + workflow.foreign.length * 60;
      }
      // Cards in one grid row share its height; rows stack with an 8px gap.
      const gridRows = Math.ceil(event.members.length / subagentCardGridColumns(event.members.length, width));
      // A long run leads with the rollup line (SubagentRunHeader) above its cards.
      const headRow = event.members.length >= SUBAGENT_RUN_HEADER_MIN ? 26 : 0;
      return headRow + gridRows * 96 + (gridRows - 1) * 8;
    }
    default:
      return ESTIMATED_ROW_HEIGHT;
  }
}

/**
 * Shared deadband for every measured box below. Sub-pixel churn (zoom,
 * fractional layout, backdrop-filter reflow) would otherwise land a state write
 * on frames where nothing visibly moved.
 */
function movedByAPixel(current: number, next: number): boolean {
  return Math.abs(current - next) >= 1;
}
/** Number of extra rows to render above/below the visible viewport. */
/** Minimum number of rows before virtualization kicks in. */
const VIRTUALIZATION_THRESHOLD = 60;
/**
 * Height of the last chat scroll pane that measured above zero. A list that
 * mounts (every chat switch) sizes its first virtualized window from it until
 * its own pane is measured in that commit's layout effects. From 0 the first
 * commit drew only the overscan, and the rows that fill the pane mounted in a
 * second commit with a second style and layout pass. It only decides which
 * rows mount: the scroll restore and everything else still wait for the
 * measured `containerHeight`. One value for every list in the window (main
 * chat, side chats, grid tiles): a pane of another size seeds at most a few
 * extra or missing rows, which its own measurement corrects in that commit.
 */
let lastMeasuredChatPaneHeightPx = 0;
/**
 * Distance (px) from the bottom of the scroll container within which we
 * consider the user "stuck to bottom" and keep auto-following new content.
 * Sized so a single wheel nudge during streaming reliably breaks free of
 * auto-follow rather than being snapped back.
 */
const TOUCH_SCROLL_DEADBAND_PX = 2;
/**
 * Distance (px) from the top of the scroll container within which scrolling
 * up requests the next older transcript page (when one exists).
 */
const LOAD_OLDER_THRESHOLD_PX = 300;
/**
 * How far ahead of the top the next older page starts loading, in viewport
 * heights.
 *
 * Firing only within `LOAD_OLDER_THRESHOLD_PX` of the top means the reader
 * always arrives before the data: they hit the top, then wait on a round trip
 * plus a git/db read. Starting two screens out gives the fetch the time it takes
 * to scroll those two screens, so in normal reading the content is already
 * there and the top spinner never appears. The near-top path stays as the
 * fallback for a fast fling or a programmatic jump.
 *
 * This is not unbounded prefetching: `onLoadOlderHistory` is a no-op while a
 * page is in flight, so at most one page is ever outstanding.
 */
const PREFETCH_OLDER_VIEWPORT_HEIGHTS = 2;

/** Distance from the top at which the next older page starts loading. */
export function resolveOlderHistoryPrefetchTriggerPx(viewportHeightPx: number): number {
  if (!Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0) return LOAD_OLDER_THRESHOLD_PX;
  return Math.max(LOAD_OLDER_THRESHOLD_PX, viewportHeightPx * PREFETCH_OLDER_VIEWPORT_HEIGHTS);
}

/* ── Per-chat scroll memory ────────────────────────────────────────────────
 * The owning pane force-remounts this list on a chat switch, while native
 * transcript drill-in keeps the list mounted. Module scope survives the former;
 * the per-key ref snapshot below preserves the latter without sharing scroll
 * state between parent and child views.
 */
type ChatScrollMemory = {
  /** Whether the reader was following the live tail when they left. */
  wasPinnedToBottom: boolean;
  /** Row key of the row occupying the top of the viewport. */
  anchorRowKey: string | null;
  /** How far into that row the viewport top sat. */
  anchorOffsetPx: number;
  /**
   * Distance from the viewport bottom to the end of the transcript. The
   * fallback when the anchor row no longer exists on return (trimmed away,
   * rebuilt under another key): the tail is what a trimmed window keeps.
   */
  distanceFromBottomPx: number | null;
  /** Last row present when they left — seeds the "N new" counter on return. */
  lastSeenRowKey: string | null;
  savedAtMs: number;
};

type ScrollRestoreTarget = Pick<ChatScrollMemory, "anchorRowKey" | "anchorOffsetPx" | "distanceFromBottomPx">;

/** A detached reader with somewhere to go back to. */
function needsScrollRestore(memory: ChatScrollMemory | null): boolean {
  return Boolean(memory && !memory.wasPinnedToBottom && (memory.anchorRowKey || memory.distanceFromBottomPx != null));
}

/**
 * Where a scroll restore will land under the height model, before anything is
 * mounted: the saved row's model top plus its offset, else the saved distance
 * from the bottom. `applyScrollRestore` also falls back to the drawn group
 * that folds the saved row; this estimate does not, so a folded anchor seeds
 * from the bottom distance. It only decides which rows mount first. Null when
 * there is nothing to restore.
 */
function estimateScrollRestoreTop(
  memory: ChatScrollMemory | null,
  rowKeys: readonly string[],
  offsets: readonly number[],
  rowHeight: (index: number) => number,
  containerHeight: number,
): number | null {
  if (!memory || !needsScrollRestore(memory) || offsets.length === 0) return null;
  const anchorIndex = memory.anchorRowKey ? rowKeys.indexOf(memory.anchorRowKey) : -1;
  if (anchorIndex >= 0) return Math.max(0, computeScrollTopForRow(anchorIndex, offsets) + memory.anchorOffsetPx);
  if (memory.distanceFromBottomPx == null) return null;
  const last = offsets.length - 1;
  return Math.max(0, offsets[last]! + rowHeight(last) - containerHeight - memory.distanceFromBottomPx);
}

/** Frames a scroll restore keeps correcting before it gives up waiting for layout to settle. */
const SCROLL_RESTORE_MAX_CORRECTION_FRAMES = 60;
/** Frames the restored position must hold, unchanged, before the restore is done. */
const SCROLL_RESTORE_STABLE_FRAMES = 2;
/** Automatic older pages allowed between two reader scrolls (not counting an underfilled pane). */
const MAX_CHAINED_AUTO_OLDER_PAGES = 1;
/**
 * Re-arms allowed between two reader scrolls after loads that put nothing
 * above: a recovered position's walk over rows already on screen, which over
 * the network stops every 32 pages (8 MB, so 4 for a full 32 MB window).
 * Nothing moved, so the thread cannot have jumped; the walk goes on while the
 * reader waits at the top. Capped as well, since the list cannot see whether
 * a load moved the position at all.
 */
const MAX_CHAINED_OLDER_WALK_LOADS = 8;
/** Quiet time after a chat opens before its older history starts filling in by itself. */
const OLDER_HISTORY_AUTO_FILL_DELAY_MS = 1_500;
/** Longest an older-history backfill page waits for an idle slot before it runs anyway. */
const OLDER_HISTORY_BACKFILL_IDLE_TIMEOUT_MS = 1_000;
/** How often backfill looks again while a scroll restore is still landing. */
const OLDER_HISTORY_BACKFILL_RESTORE_RECHECK_MS = 500;
/**
 * A backfill page waits until the reader's scrolling has been quiet this long.
 * Each page re-runs the row pipeline over the resident transcript, and one
 * that lands during a wheel scroll drops frames. A reader near the top is
 * waiting for the page and still gets it at once.
 */
const OLDER_HISTORY_BACKFILL_SCROLL_QUIET_MS = 400;
/**
 * A page that arrives while the reader scrolls (wheel, touch, momentum, a held
 * press) waits until the scrolling has been quiet this long before it is
 * prepended. The prepend re-lays out the list and moves scrollTop; inside a
 * gesture that drops frames and fights the scroll.
 */
const OLDER_HISTORY_PREPEND_SCROLL_QUIET_MS = 150;
/** Longest a page waits for a quiet scroll, so a scroll that never ends (or a lost pointerup) cannot hold it. */
const OLDER_HISTORY_PREPEND_MAX_HOLD_MS = 2_000;
/** How often a held page looks again, for the quiet spell or the reader reaching the top. */
const OLDER_HISTORY_PREPEND_RECHECK_MS = 50;
function scrollCommitKeyOf(startIndex: number, endIndex: number, activeOrdinal: number | null): string {
  return `${startIndex}:${endIndex}:${activeOrdinal ?? -1}`;
}
/** Quiet time after the last scroll event before the exact scrollTop is committed to state. */
const SCROLL_SETTLE_COMMIT_MS = 120;
/** Keys that scroll the transcript pane; pressing one is the reader taking over. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);
const SCROLL_UP_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);

function isScrollUpKey(event: React.KeyboardEvent): boolean {
  return SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey);
}

/** Rows on screen before a row-list change, with their viewport-relative tops. */
type PendingListAnchor = {
  rows: { key: string; top: number }[];
  /** Where the first still-present row sat under the height model, for a row that unmounts. */
  model: { key: string; modelTop: number } | null;
  /**
   * The scrollTop the virtualized window is computed from for this one commit:
   * the current one shifted by how far the anchor moved under the height model,
   * so the anchor row is still mounted when the layout effect reads it.
   */
  windowScrollTop: number | null;
};

/** Bounded so a long-lived window can't accumulate memory for every chat ever opened. */
const CHAT_SCROLL_MEMORY_LIMIT = 32;
/** Insertion order doubles as LRU order: writes re-insert at the tail. */
const chatScrollMemoryBySession = new Map<string, ChatScrollMemory>();

function rememberBoundedChatScrollMemory(
  cache: Map<string, ChatScrollMemory>,
  sessionId: string,
  memory: ChatScrollMemory,
): void {
  cache.delete(sessionId);
  cache.set(sessionId, memory);
  while (cache.size > CHAT_SCROLL_MEMORY_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function readChatScrollMemory(sessionId: string | null | undefined): ChatScrollMemory | null {
  if (!sessionId) return null;
  return chatScrollMemoryBySession.get(sessionId) ?? null;
}

function rememberChatScrollMemory(sessionId: string, memory: ChatScrollMemory): void {
  rememberBoundedChatScrollMemory(chatScrollMemoryBySession, sessionId, memory);
}

/**
 * Which turn folds the reader opened, per transcript view (same key as the
 * scroll memory). In memory only and bounded like the scroll memory: a fold
 * reopened five chats ago is not worth keeping.
 */
const TURN_FOLD_MEMORY_LIMIT = 32;
const EMPTY_OPEN_TURN_FOLDS: ReadonlySet<string> = new Set();
const openTurnFoldsByView = new Map<string, ReadonlySet<string>>();

function readOpenTurnFolds(viewKey: string | null | undefined): ReadonlySet<string> {
  if (!viewKey) return EMPTY_OPEN_TURN_FOLDS;
  return openTurnFoldsByView.get(viewKey) ?? EMPTY_OPEN_TURN_FOLDS;
}

function rememberOpenTurnFolds(viewKey: string | null | undefined, open: ReadonlySet<string>): void {
  if (!viewKey) return;
  openTurnFoldsByView.delete(viewKey);
  if (open.size === 0) return;
  openTurnFoldsByView.set(viewKey, open);
  while (openTurnFoldsByView.size > TURN_FOLD_MEMORY_LIMIT) {
    const oldest = openTurnFoldsByView.keys().next().value;
    if (typeof oldest !== "string") break;
    openTurnFoldsByView.delete(oldest);
  }
}

export function resetTurnFoldMemoryForTests(): void {
  openTurnFoldsByView.clear();
}

/** Viewport-relative top of a rendered transcript row, or null when unmounted. */
function readChatRowTop(container: HTMLElement, rowKey: string): number | null {
  if (isInParkedSurface(container)) return null;
  const containerTop = container.getBoundingClientRect().top;
  for (const node of container.querySelectorAll<HTMLElement>("[data-chat-row-key]")) {
    if (node.dataset.chatRowKey === rowKey) return toLayoutPx(node.getBoundingClientRect().top - containerTop);
  }
  return null;
}

/** The first rendered row still on screen, with its viewport-relative top. */
function readFirstVisibleChatRow(container: HTMLElement): { key: string; top: number } | null {
  return readVisibleChatRows(container, 1)[0] ?? null;
}

/**
 * The first `limit` rendered rows still on screen, top down, with their
 * viewport-relative tops. More than one, so an anchor survives its first row
 * being re-keyed by the change it is anchoring across (an older page joining
 * the seam row's activity group gives that group a new first key).
 */
function readVisibleChatRows(container: HTMLElement, limit: number): { key: string; top: number }[] {
  if (isInParkedSurface(container)) return [];
  const containerTop = container.getBoundingClientRect().top;
  const visible: { key: string; top: number }[] = [];
  for (const node of container.querySelectorAll<HTMLElement>("[data-chat-row-key]")) {
    const rect = node.getBoundingClientRect();
    const key = node.dataset.chatRowKey;
    if (!key || rect.bottom <= containerTop + 1) continue;
    visible.push({ key, top: toLayoutPx(rect.top - containerTop) });
    if (visible.length >= limit) break;
  }
  return visible;
}

/**
 * Viewport-relative top of a row that is mounted AND laid out. A zero-height
 * box (no layout yet, or a row that draws nothing) is not a position to anchor
 * to, so it reads as unmounted and the caller falls back to the height model.
 */
function readLaidOutChatRowTop(container: HTMLElement, rowKey: string): number | null {
  if (isInParkedSurface(container)) return null;
  const containerTop = container.getBoundingClientRect().top;
  for (const node of container.querySelectorAll<HTMLElement>("[data-chat-row-key]")) {
    if (node.dataset.chatRowKey !== rowKey) continue;
    const rect = node.getBoundingClientRect();
    return rect.height > 0 ? toLayoutPx(rect.top - containerTop) : null;
  }
  return null;
}

/**
 * How many mounted rows, top down, a turn that folds under the reader checks
 * for one that stays drawn. More than a screen of rows, so a short screen of
 * folded narration still finds the next row that stays.
 */
const CHAT_FOLD_ANCHOR_SCAN_ROWS = 64;

type PendingFoldAnchor = {
  /** Row whose on-screen top must not move across the fold change. */
  key: string;
  /** Its viewport-relative DOM top before the change. */
  top: number;
  /**
   * The same position under the height model (row start offset − scrollTop).
   * Used when the anchor row is not mounted after the change — a virtualized
   * list whose long fold closed above the window.
   */
  modelTop: number | null;
  /** The view followed the bottom before a fold toggle suspended it. */
  wasStuck: boolean;
  /** A reader's open/close click, as opposed to a turn folding on its own. */
  fromToggle: boolean;
};


type PendingChatEventAnchor = {
  event: number;
  /** The owner was asked for a window around the event (`onJumpToHistoryEvent`); asked once. */
  jumpRequested: boolean;
  loadRequests: number;
  waitingForOlderHistory: boolean;
  sawOlderHistoryLoading: boolean;
  lastEventsLength: number;
};

type TranscriptCollapseCache = {
  events: AgentChatEventEnvelope[];
  rows: TranscriptRenderEnvelope[];
  context: CollapseTranscriptResult["context"] | null;
};

const MAX_TRANSCRIPT_COLLAPSE_CACHE_ENTRIES = 8;
const transcriptCollapseCacheBySessionId = new Map<string, TranscriptCollapseCache>();

export function resetTranscriptCollapseCacheForTests(): void {
  transcriptCollapseCacheBySessionId.clear();
}

function readTranscriptCollapseCache(sessionId: string | null | undefined): TranscriptCollapseCache {
  if (!sessionId) return { events: [], rows: [], context: null };
  const cached = transcriptCollapseCacheBySessionId.get(sessionId);
  if (!cached) return { events: [], rows: [], context: null };
  transcriptCollapseCacheBySessionId.delete(sessionId);
  transcriptCollapseCacheBySessionId.set(sessionId, cached);
  return cached;
}

function writeTranscriptCollapseCache(
  sessionId: string | null | undefined,
  cached: TranscriptCollapseCache,
): void {
  if (!sessionId) return;
  transcriptCollapseCacheBySessionId.delete(sessionId);
  transcriptCollapseCacheBySessionId.set(sessionId, cached);
  while (transcriptCollapseCacheBySessionId.size > MAX_TRANSCRIPT_COLLAPSE_CACHE_ENTRIES) {
    const oldest = transcriptCollapseCacheBySessionId.keys().next().value;
    if (typeof oldest !== "string") break;
    transcriptCollapseCacheBySessionId.delete(oldest);
  }
}

/** How far back from the tail we look for the streaming text row. */
const PACED_TEXT_ROW_SCAN_DEPTH = 8;

/**
 * The quiet slot at one end of a paged transcript: earlier messages above,
 * newer ones below a window detached from the tail. Healthy paging shows
 * nothing in a fixed-height slot; a load still running after 400 ms fades in
 * a note, and the slot stays opaque for 300 ms after it so the next step of
 * the same walk shows it again at once. A latched failure offers a retry. The
 * height is constant either way, so the transcript never shifts.
 */
function HistoryPagingSlot({
  label,
  loading,
  error,
  onRetry,
  sentinelRef,
}: {
  label: "earlier" | "newer";
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  sentinelRef?: React.Ref<HTMLDivElement>;
}) {
  const loadingText = `loading ${label} messages…`;
  return (
    <div
      ref={sentinelRef}
      className="flex h-7 shrink-0 items-center justify-center font-sans text-[11px] text-fg/45"
      role="status"
      aria-live="polite"
    >
      {error ? (
        <button
          type="button"
          onClick={() => onRetry?.()}
          disabled={loading}
          className="rounded px-2 py-0.5 text-fg/55 transition-colors hover:bg-fg/[0.05] hover:text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
          aria-label={loading ? `Loading ${label} messages` : `Retry loading ${label} messages`}
          aria-busy={loading}
          title={error}
        >
          {loading ? loadingText : `couldn’t load ${label} messages · retry`}
        </button>
      ) : (
        // Kept mounted so its opacity outlives a gap of a frame or two.
        // Hidden from screen readers: the background fill loads pages all
        // along, and each one would be read out.
        <span
          aria-hidden="true"
          style={{
            opacity: loading ? 1 : 0,
            transition: `opacity 150ms ease-out ${loading ? 400 : 300}ms`,
          }}
        >
          {loading ? loadingText : null}
        </span>
      )}
    </div>
  );
}

function AgentChatMessageListMain({
  events,
  chatSources = null,
  showStreamingIndicator = false,
  textPacingEnabled = true,
  transcriptPending = false,
  emptyTranscript = null,
    className,
  onApproval,
  onQuietTurnRecovery,
  onRecoverContinuity,
  isScoutContinuity,
  onRetryProviderFailure,
  onRetryCompaction,
  latestCompactionKey,
  onChooseProviderFailureModel,
  onRunUnprocessedMessage,
  onEditUnprocessedMessage,
  onDismissUnprocessedMessage,
  onReactToMessage,
    surfaceMode = "standard",
  surfaceProfile = "standard",
  assistantLabel,
  sessionTurnActive = false,
  wakingSinceMs = null,
  wakingLabel = null,
  usageLimitResumeActive = false,
  usageLimitResumeTurnId = null,
  usageLimitResumeResetAtMs = null,
  onOpenWorkspacePath,
  respondingApprovalIds,
  pendingApprovalIds,
  laneId,
  runtimePin = null,
  sessionId,
  jiraIssueSnapshotsById,
  scrollMemoryKey,
  transcriptCollapseCacheKey,
  onInsertDraft,
  onAddAttachment,
  onRevealChatTerminal,
  onRewindFiles,
  onCancelQueuedMessage,
  onRestoreCancelledQueue,
  onStopSubagent,
  trailing = null,
  turnDiffSummaries,
  sessionEnded = false,
  sessionProvider = null,
  resolveSpawnedChatProvider,
  hasOlderHistory = false,
  loadingOlderHistory = false,
  olderHistoryError = null,
  onLoadOlderHistory,
  backfillOlderHistory = false,
  autoFillOlderHistory = true,
  onRetryOlderHistory,
  onReturnToLatest,
  hasNewerHistory = false,
  loadingNewerHistory = false,
  newerHistoryError = null,
  onLoadNewerHistory,
  onJumpToHistoryEvent,
  scrollToRowKeyRequest,
  unreadSince = null,
  scrollToPromptHistoryRequest,
  proofArtifacts = EMPTY_PROOF_ARTIFACTS,
  allowLocalProofArtifactProtocol = false,
  onOpenProofDrawer,
  onOpenTurnSources,
  onForkFromTurn,
  threadComments = null,
}: SpawnedChatProviderProps & {
  /**
   * The chat's pending thread comments, and where to write them. Null turns
   * comments off (subagent views, drafts, read-only surfaces).
   */
  threadComments?: {
    sessionId: string;
    pin: OpenProjectBinding | null | undefined;
    comments: readonly ChatThreadComment[];
  } | null;
  events: AgentChatEventEnvelope[];
  /** Sources derived once by the owning pane and shared with its drawer. */
  chatSources?: ChatSources | null;
  showStreamingIndicator?: boolean;
  /**
   * Pace the trailing streaming assistant text row (default). Surfaces that
   * are not the user's main prose view — subagent transcripts above all — pass
   * false and keep the cheap paint-on-arrival render.
   */
  textPacingEnabled?: boolean;
  /**
   * The chat's first history read is still in flight (no events yet). The
   * rows that read brings count as rows the view opened with, so they appear
   * without their entrance (`RowEntranceGate`).
   */
  transcriptPending?: boolean;
  /** Shown in place of a transcript that has no messages once its first read is done. */
  emptyTranscript?: React.ReactNode;
  className?: string;
  onApproval?: (itemId: string, decision: AgentChatApprovalDecision, responseText?: string | null, answers?: Record<string, string | string[]>) => void;
  onQuietTurnRecovery?: (args: AgentChatRecoverCodexTurnArgs) => Promise<AgentChatRecoverCodexTurnResult>;
  onRecoverContinuity?: (args: AgentChatRecoverContinuityArgs) => Promise<AgentChatContinuityRecoveryResult>;
  isScoutContinuity?: boolean;
  onRetryProviderFailure?: (turnId: string | null) => Promise<string | null>;
  /** Re-runs compaction through the pane's guarded compact action. */
  onRetryCompaction?: () => void;
  /** Merge key of the chat's latest compaction; only that divider offers Retry. */
  latestCompactionKey?: string | null;
  onChooseProviderFailureModel?: () => void;
  onRunUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  onEditUnprocessedMessage?: (event: UserMessageEvent) => void;
  onDismissUnprocessedMessage?: (event: UserMessageEvent) => void | Promise<void>;
  /** CTO chats only: the person's emoji on one of the CTO's messages. */
  onReactToMessage?: AgentChatReactHandler;
  surfaceMode?: ChatSurfaceMode;
  surfaceProfile?: ChatSurfaceProfile;
  assistantLabel?: string;
  sessionTurnActive?: boolean;
  /**
   * Set while a send wakes the chat's sleeping cloud computer: when the wake
   * started. Until a live turn takes over, the working indicator shows
   * "Waking the computer…" and counts from here.
   */
  wakingSinceMs?: number | null;
  /**
   * What that wait says instead of "Waking the computer…" once the computer
   * is awake and the send is still on its way (the pane passes "Starting
   * Claude…" while the chat's computer is connected). Null: still waking.
   */
  wakingLabel?: string | null;
  /**
   * The host's live usage-limit resume state for this chat, or null. Only two
   * facts are read here — that a limit is live (the quota card stands down for
   * the composer pill) and which turn it is anchored to (that turn's footer
   * goes quiet) — so they are passed as primitives: the transcript rows are
   * memoized, and a fresh object per render would defeat that.
   */
  usageLimitResumeActive?: boolean;
  usageLimitResumeTurnId?: string | null;
  /** When the live limit resets (ms), for the paused turn's footer. */
  usageLimitResumeResetAtMs?: number | null;
  onOpenWorkspacePath?: (path: string, laneId?: string | null) => void;
  onInsertDraft?: (text: string) => void;
  /** Attaches an image or video from the thread to the next message ("Add to chat" on media). */
  onAddAttachment?: (attachment: AgentChatFileRef) => void;
  onRevealChatTerminal?: (terminal: { terminalId: string; ptyId: string; label: string }) => void;
  onRewindFiles?: (request: { messageId: string; timestamp: string; text: string }) => void;
  /** Cancel an ADE-owned queued message by uuid (stop-receipt affordance). */
  onCancelQueuedMessage?: (uuid: string) => void;
  onRestoreCancelledQueue?: (recoveryId: string) => Promise<boolean>;
  /** Stop one running Claude subagent / background task by provider task id. */
  onStopSubagent?: (taskId: string) => void;
  /** One row under the last turn (a sponsored card on an ADE Cloud Free chat); the pane memoizes it. */
  trailing?: React.ReactNode;
  turnDiffSummaries?: TurnDiffSummary[];
  respondingApprovalIds?: Set<string>;
  pendingApprovalIds?: Set<string>;
  laneId?: string | null;
  /**
   * Machine that owns this chat. Null = the machine this project tab is bound
   * to. Used by the workspace-path opener, so a filename clicked in a foreign
   * chat is looked up on the machine that actually has the file.
   *
   * Row-level consumers (attachment previews) do NOT take it from here: they
   * read `useChatRuntimeScope()`, which the pane provides with this same value.
   */
  runtimePin?: OpenProjectBinding | null;
  /** Fresh Jira snapshots from the owning chat session, overlaid on old message attachments. */
  jiraIssueSnapshotsById?: ReadonlyMap<string, LaneJiraIssue>;
  sessionId?: string | null;
  /** Separate scroll state for the parent and a drilled-in native transcript. */
  scrollMemoryKey?: string | null;
  /** Stable identity for collapse warm-cache isolation when rendering a nested transcript. */
  transcriptCollapseCacheKey?: string | null;
  sessionEnded?: boolean;
  /** True when older transcript pages exist above the loaded events. */
  hasOlderHistory?: boolean;
  /** True while an older transcript page is being fetched. */
  loadingOlderHistory?: boolean;
  /** Retryable error from the most recent older-history request. */
  olderHistoryError?: string | null;
  /** Called when automatic scroll-back needs an older page. */
  /**
   * `whenScrollQuiet` is null while the reader is not scrolling, else a promise
   * that settles once the scrolling goes quiet. The owner awaits it before it
   * prepends a page that arrived mid-scroll.
   */
  onLoadOlderHistory?: (options?: { backfill?: boolean; whenScrollQuiet?: () => Promise<void> | null }) => void;
  /**
   * Page the rest of the transcript in during idle time. Only for owners whose
   * loader refuses a backfill page that would hit the resident cap (the cap
   * merge keeps the oldest events, which would drop the reader's live tail).
   */
  backfillOlderHistory?: boolean;
  /**
   * Start that backfill by itself shortly after the chat opens. Off for a chat
   * on another machine: every page is a network read, and a switch back to the
   * chat would pull its whole history again. There the reader's scroll, find
   * and the prompt rail still start it.
   */
  autoFillOlderHistory?: boolean;
  /** Called when the user explicitly retries a failed older-history page. */
  onRetryOlderHistory?: () => void;
  /** Called when a detached historical window returns to the live transcript tail. */
  onReturnToLatest?: () => void;
  /**
   * The rows end before the live tail: the window was detached to show older
   * history (a jump to an old event), and newer pages lie below it. Reaching
   * the bottom pages them in (`onLoadNewerHistory`) instead of following the
   * tail; "Jump to latest" still goes straight to the tail.
   */
  hasNewerHistory?: boolean;
  /** True while a newer page is being fetched. */
  loadingNewerHistory?: boolean;
  /** Retryable error from the most recent newer-history request. */
  newerHistoryError?: string | null;
  /**
   * Called when the reader nears the bottom of a window with newer history.
   * `fill`: find asked for the whole chat; the owner refuses a page that would
   * drop rows from the window's top to stay under the resident cap.
   */
  onLoadNewerHistory?: (options?: { fill?: boolean }) => void;
  /**
   * Go to the event with this sequence when the rows lack it: the owner reads
   * a window around it in one request instead of paging back from the tail.
   * Without it, an anchored jump pages older history until the event shows.
   */
  onJumpToHistoryEvent?: (eventSeq: number) => void;
  /** Imperative jump to a row key: reveals the folds hiding it, then scrolls to it. */
  scrollToRowKeyRequest?: { key: string; requestId: number } | null;
  /**
   * When the reader last had this chat open (`sinceMs`) and when they opened it
   * now (`openedAtMs`). Rows that arrived in between get a `New since …`
   * divider above them; rows that arrive while the chat is open do not.
   */
  unreadSince?: { sinceMs: number; openedAtMs: number } | null;
  /** Imperative jump request emitted when composer history selects a prompt. */
  scrollToPromptHistoryRequest?: { eventKey: string; requestId: number } | null;
  /** Intentional proof linked to this chat, rendered at the transcript tail. */
  proofArtifacts?: ComputerUseArtifactView[];
  /** Local Electron can stream larger artifacts through its range protocol. */
  allowLocalProofArtifactProtocol?: boolean;
  onOpenProofDrawer?: (focus?: ProofDrawerFocus) => void;
  /** Opens the drawer's Sources section narrowed to one turn (the turn chip). */
  onOpenTurnSources?: (turnId: string) => void;
  /** "Fork from here" on a finished turn's end line. Absent where forking is unavailable. */
  onForkFromTurn?: (request: { turnId: string; timestamp: string }) => void;
}) {
  const chatTranscriptDensity = useAppStore((s) => s.chatTranscriptDensity);
  // The machine label belongs to the CHAT, not to the tab. A Work tab unions
  // chats from every machine, so reading the tab's binding labelled a foreign
  // chat's rows with whichever machine the tab happened to be pointed at.
  const chatScope = useChatRuntimeScope();
  const runtimeName = chatScope.isRemote ? chatScope.machineName : null;
  const timelineRowGapPx = useMemo(() => transcriptRowGapPx(chatTranscriptDensity), [chatTranscriptDensity]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const listRootRef = useRef<HTMLDivElement | null>(null);
  // The lane is read from the chat's own machine, which a remote chat's tab
  // does not hold.
  const scopeLaneName = chatScope.lane?.id === laneId ? chatScope.lane?.name ?? null : null;
  const createIssueFromSelection = useCallback((text: string) => {
    requestIssueCreate(issueCreateRequestFromSelection(text, { sessionId: sessionId ?? null, laneId: laneId ?? null, laneName: scopeLaneName }));
  }, [laneId, scopeLaneName, sessionId]);
  const contentWrapperRef = useRef<HTMLDivElement | null>(null);
  const olderHistorySentinelRef = useRef<HTMLDivElement | null>(null);
  const lastHandledScrollToRowRequestIdRef = useRef<number | null>(null);
  const lastHandledPromptHistoryRequestIdRef = useRef<number | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  // Carries the CollapseTranscriptContext alongside events/rows so appended
  // subagent progress/result events can index back into the previous rows and
  // mutate the anchor by its stored rowIndex (see collapseChatTranscriptRows).
  const resolvedTranscriptCollapseCacheKey = transcriptCollapseCacheKey ?? sessionId;
  const collapseCacheStateRef = useRef<{
    key: string | null | undefined;
    cache: TranscriptCollapseCache;
  } | null>(null);
  let collapseCacheState = collapseCacheStateRef.current;
  if (!collapseCacheState || collapseCacheState.key !== resolvedTranscriptCollapseCacheKey) {
    collapseCacheState = {
      key: resolvedTranscriptCollapseCacheKey,
      cache: readTranscriptCollapseCache(resolvedTranscriptCollapseCacheKey),
    };
    collapseCacheStateRef.current = collapseCacheState;
  }
  // Read once per mount: the pane remounts this component per chat, so this is
  // effectively "the state this chat was left in".
  const resolvedScrollMemoryKey = scrollMemoryKey ?? sessionId;
  const resolvedScrollMemoryKeyRef = useRef(resolvedScrollMemoryKey);
  resolvedScrollMemoryKeyRef.current = resolvedScrollMemoryKey;
  const initialScrollMemory = readChatScrollMemory(resolvedScrollMemoryKey);
  const restoredScrollMemoryRef = useRef(initialScrollMemory);
  const [stickToBottom, setStickToBottom] = useState(() => initialScrollMemory?.wasPinnedToBottom ?? true);
  const stickToBottomRef = useRef(initialScrollMemory?.wasPinnedToBottom ?? true);
  // Scroll bookkeeping written from `handleScroll` only — never state, so
  // scrolling stays render-free.
  const lastScrollTopRef = useRef(0);
  const scrollRestoreSettledRef = useRef(false);
  const scrollRestoreCorrectionRafRef = useRef<number | null>(null);
  const pendingScrollRestoreRef = useRef<ScrollRestoreTarget | null>(null);
  // True from mount until a detached reader's position is back and has held
  // for two frames (or they took over). Older-history loading waits for it: a
  // page prepended mid-restore would move the rows the restore is aiming at.
  const scrollRestoreActiveRef = useRef(needsScrollRestore(initialScrollMemory));
  // Automatic older-page requests (sentinel, re-arm, restore settle) since the
  // reader last scrolled. Capped so pages never chain on their own.
  const autoOlderLoadsSinceUserScrollRef = useRef(0);
  // Re-arms since then after loads that put nothing above (MAX_CHAINED_OLDER_WALK_LOADS).
  const walkOlderLoadsSinceUserScrollRef = useRef(0);
  // The row list changed while the reader was scrolled up: the rows they were
  // looking at, read from the DOM before the commit, so the layout effect can
  // put them back exactly (see the list anchor effect).
  const pendingListAnchorRef = useRef<PendingListAnchor | null>(null);
  // Row key that was last in the transcript when bottom-follow broke; drives
  // the "N new" count on the jump pill.
  const [detachAnchorRowKey, setDetachAnchorRowKey] = useState<string | null>(
    initialScrollMemory?.wasPinnedToBottom === false ? (initialScrollMemory.lastSeenRowKey ?? null) : null,
  );
  // Measured geometry the minimap rail needs. Kept as two pieces of state so a
  // width-only change and a height-only change don't invalidate each other.
  const [listRootBoxPx, setListRootBoxPx] = useState<{ width: number; height: number }>(
    { width: 0, height: 0 },
  );
  const [columnWidthPx, setColumnWidthPx] = useState(0);
  // Track the single pending rAF handle for scroll-to-bottom writes so we
  // coalesce every source (ResizeObserver, stick-flip effect, jump button)
  // into at most one scrollTop assignment per frame.
  const scrollRafRef = useRef<number | null>(null);
  const scrollFollowFramesRef = useRef(0);
  const lastTouchYRef = useRef<number | null>(null);
  // When the reader last scrolled UP (wheel, touch, key). For a short hold
  // after it the list does not re-pin to the bottom; a scroll-down gesture
  // ends the hold early. See `shouldStickToBottomAfterScroll`.
  const userScrollUpAtRef = useRef<number | null>(null);
  // Programmatic scroll writes can be coalesced by the browser. Track the
  // latest ADE-authored scrollTop target instead of using a counter, so a real
  // user scroll never gets swallowed by stale "programmatic" credits.
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const lastScrollClientHeightRef = useRef(0);
  const scrollToBottomSoonRef = useRef<((followUpFrames?: number) => void) | null>(null);
  // Turn-fold scroll bookkeeping. A fold change moves rows, so the row the
  // reader is looking at is pinned across it (see the fold anchor effect).
  const pendingFoldAnchorRef = useRef<PendingFoldAnchor | null>(null);
  // Fold ids already on screen; null until this view's first fold pass, so a
  // mount or view switch is not mistaken for a turn that just folded.
  const knownTurnFoldIdsRef = useRef<ReadonlySet<string> | null>(null);
  // A jump into a folded row opens the fold first and scrolls once it renders.
  const pendingRevealScrollKeyRef = useRef<string | null>(null);
  // A turn folded while the view followed the bottom: pin before paint.
  const pinAfterTurnFoldRef = useRef(false);
  // Scroll restore opened the fold holding its anchor row (once per view).
  const scrollRestoreRevealRequestedRef = useRef(false);
  const scrollMemoryKeyRef = useRef(resolvedScrollMemoryKey);
  const scrollMemorySnapshotByKeyRef = useRef(new Map<string, ChatScrollMemory>());
  useLayoutEffect(() => {
    const previousKey = scrollMemoryKeyRef.current;
    if (previousKey === resolvedScrollMemoryKey) return;
    if (previousKey) {
      const previousMemory = scrollMemorySnapshotByKeyRef.current.get(previousKey);
      if (previousMemory) rememberChatScrollMemory(previousKey, previousMemory);
    }
    scrollMemoryKeyRef.current = resolvedScrollMemoryKey;
    const nextMemory = readChatScrollMemory(resolvedScrollMemoryKey);
    restoredScrollMemoryRef.current = nextMemory;
    const pinned = nextMemory?.wasPinnedToBottom ?? true;
    stickToBottomRef.current = pinned;
    setStickToBottom(pinned);
    setDetachAnchorRowKey(pinned ? null : nextMemory?.lastSeenRowKey ?? null);
    pendingScrollRestoreRef.current = null;
    scrollRestoreSettledRef.current = false;
    scrollRestoreActiveRef.current = needsScrollRestore(nextMemory);
    autoOlderLoadsSinceUserScrollRef.current = 0;
    walkOlderLoadsSinceUserScrollRef.current = 0;
    pendingListAnchorRef.current = null;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (scrollRestoreCorrectionRafRef.current !== null) {
      cancelAnimationFrame(scrollRestoreCorrectionRafRef.current);
      scrollRestoreCorrectionRafRef.current = null;
    }
    if (anchorCorrectionRafRef.current !== null) {
      cancelAnimationFrame(anchorCorrectionRafRef.current);
      anchorCorrectionRafRef.current = null;
    }
    if (anchorHighlightTimerRef.current !== null) {
      clearTimeout(anchorHighlightTimerRef.current);
      anchorHighlightTimerRef.current = null;
    }
    pendingChatEventAnchorRef.current = null;
    programmaticScrollTargetRef.current = null;
    pendingFoldAnchorRef.current = null;
    knownTurnFoldIdsRef.current = null;
    pendingRevealScrollKeyRef.current = null;
    pinAfterTurnFoldRef.current = false;
    scrollRestoreRevealRequestedRef.current = false;
    if (pinned) scrollToBottomSoonRef.current?.(2);
  }, [resolvedScrollMemoryKey]);
  const onApprovalRef = useRef(onApproval);
  const resolvedInputStates = useStableIdentity(useMemo(() => {
    const resolved = new Map<string, PendingInputResolution>();
    for (const envelope of events) {
      if (envelope.event.type !== "pending_input_resolved") continue;
      if (!resolved.has(envelope.event.itemId)) {
        resolved.set(envelope.event.itemId, envelope.event.resolution);
      }
    }
    return resolved;
  }, [events]), sameMapContents);
  // What was actually sent, so the answered receipt reads back the choice
  // rather than a bare "answered". Absent on older transcripts and on any
  // question that was secret — the receipt degrades to "answer hidden".
  const resolvedInputAnswers = useStableIdentity(useMemo(() => {
    const answers = new Map<string, Record<string, string | string[]>>();
    for (const envelope of events) {
      if (envelope.event.type !== "pending_input_resolved") continue;
      if (!envelope.event.answers) continue;
      if (!answers.has(envelope.event.itemId)) {
        answers.set(envelope.event.itemId, envelope.event.answers);
      }
    }
    return answers;
  }, [events]), sameMapContents);

  // Virtualization scroll tracking
  const [scrollTop, setScrollTop] = useState(0);
  /** `scrollCommitKey` of the position the last render drew from. */
  const renderedScrollKeyRef = useRef<string | null>(null);
  /**
   * The pane's real scrollTop as of the last scroll event or commit. Scroll
   * events no longer commit every frame (see handleScroll), so the committed
   * state can trail the pane; anything that sizes the mounted window reads this.
   */
  const liveScrollTopRef = useRef(0);
  const committedScrollTopRef = useRef(scrollTop);
  if (committedScrollTopRef.current !== scrollTop) {
    committedScrollTopRef.current = scrollTop;
    liveScrollTopRef.current = scrollTop;
  }
  /** What a scroll to `top` would change in the last render (mounted rows, active tick). */
  const scrollCommitKeyRef = useRef<((top: number) => string) | null>(null);
  /**
   * Records a scroll the list made itself (the bottom pin) and renders only
   * when it changes what the list draws, as `handleScroll` does for the
   * reader's scrolls. A streamed reply pins the view after each update, and
   * committing every pin rendered the whole list a second time per update.
   */
  const commitPinnedScrollTop = useCallback((top: number) => {
    liveScrollTopRef.current = top;
    const commitKey = scrollCommitKeyRef.current;
    if (!commitKey || commitKey(top) !== renderedScrollKeyRef.current) setScrollTop(top);
  }, []);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [containerHeight, setContainerHeight] = useState(0);
  const [measurementTick, setMeasurementTick] = useState(0);
  const [anchoredRowKey, setAnchoredRowKey] = useState<string | null>(null);
  const pendingChatEventAnchorRef = useRef<PendingChatEventAnchor | null>(null);
  const anchorHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorCorrectionRafRef = useRef<number | null>(null);
  // Map of row key → measured height (filled in lazily as rows render).
  // Keeping this keyed by row identity prevents stale measurements from a
  // previous row at the same index from creating phantom scroll space. Row
  // keys are session-scoped and position-independent, so a prepended page, a
  // front trim, or a snapshot merge keeps every surviving row's height; rows
  // that left are pruned against the current keys below.
  const measuredHeights = useRef<Map<string, number>>(new Map());
  // Per-kind height guesses for rows never measured (see
  // `estimateTranscriptRowHeight`), cached per key and per column-width step.
  const rowEstimatesRef = useRef<{ widthStep: number; byKey: Map<string, number> }>({
    widthStep: -1,
    byKey: new Map(),
  });
  /** Bumped on every `measuredHeights` write; keys the row-offset cache. */
  const measuredHeightsVersionRef = useRef(0);
  const rowOffsetsCacheRef = useRef<{
    rowHeight: (index: number) => number;
    rowCount: number;
    rowGap: number;
    heightsVersion: number;
    offsets: number[];
  } | null>(null);
  /** Best-known height of a row: measured, else its per-kind estimate. Reads refs only. */
  const heightForKey = useCallback((key: string | undefined): number => {
    if (!key) return ESTIMATED_ROW_HEIGHT;
    return measuredHeights.current.get(key) ?? rowEstimatesRef.current.byKey.get(key) ?? ESTIMATED_ROW_HEIGHT;
  }, []);

  // Mirror older-history props into refs so the stable scroll handler can
  // consult them without re-subscribing.
  const onLoadOlderHistoryRef = useRef(onLoadOlderHistory);
  const hasOlderHistoryRef = useRef(hasOlderHistory);
  const loadingOlderHistoryRef = useRef(loadingOlderHistory);
  const olderHistoryErrorRef = useRef(olderHistoryError);
  useEffect(() => {
    onLoadOlderHistoryRef.current = onLoadOlderHistory;
    hasOlderHistoryRef.current = hasOlderHistory;
    loadingOlderHistoryRef.current = loadingOlderHistory;
    olderHistoryErrorRef.current = olderHistoryError;
  }, [onLoadOlderHistory, hasOlderHistory, loadingOlderHistory, olderHistoryError]);
  // The same for newer pages below a detached window. Written during render:
  // the layout effects below read them in the commit that detached the window.
  const hasNewerHistoryRef = useRef(hasNewerHistory);
  hasNewerHistoryRef.current = hasNewerHistory;
  const newerHistoryBlockedRef = useRef(false);
  newerHistoryBlockedRef.current = loadingNewerHistory || Boolean(newerHistoryError);
  const onLoadNewerHistoryRef = useRef(onLoadNewerHistory);
  onLoadNewerHistoryRef.current = onLoadNewerHistory;
  // A window that ends before the live tail has no bottom to follow. Let go
  // before the bottom-pin effects below run in the commit that detached it,
  // so they do not pull the reader to the window's end.
  useLayoutEffect(() => {
    if (!hasNewerHistory || !stickToBottomRef.current) return;
    stickToBottomRef.current = false;
    setStickToBottom(false);
  }, [hasNewerHistory]);
  /**
   * Find asked for the whole chat while the window was detached: page newer
   * wherever the reader is, as fill pages. Disarmed when the reader scrolls
   * down on their own (noteReaderScrollDirection): their pages may trim.
   */
  const newerFillArmedRef = useRef(false);
  if (!hasNewerHistory) newerFillArmedRef.current = false;
  /**
   * Page newer history in anywhere while find fills the chat, else once the
   * reader is within two viewports of the window's end. A fill page never
   * drops rows from the window's top (matches find counted); the reader's
   * own page may.
   */
  const maybeRequestNewerHistory = useCallback((el: HTMLDivElement | null) => {
    if (!hasNewerHistoryRef.current || newerHistoryBlockedRef.current) return;
    if (newerFillArmedRef.current) {
      onLoadNewerHistoryRef.current?.({ fill: true });
      return;
    }
    const nearEnd = el != null
      && el.scrollHeight - el.scrollTop - el.clientHeight <= resolveOlderHistoryPrefetchTriggerPx(el.clientHeight);
    if (nearEnd) onLoadNewerHistoryRef.current?.();
  }, []);

  /**
   * Ask for the next older page when the reader is within the prefetch runway.
   *
   * `source` says who is asking. A reader's scroll always may. Automatic
   * triggers (the sentinel, the re-arm after a page lands, a settled restore)
   * get one page between two reader scrolls: a prepend that failed to hold the
   * reader's position used to leave them near the top again, the next trigger
   * fired, and pages chained while the thread jumped. An underfilled pane has
   * no scrollbar to scroll, so it keeps backfilling until it fills. Nothing
   * loads while a scroll restore is still landing.
   */
  // Older history pages in once the chat has opened and been quiet for a
  // moment, or at once when the reader reaches for it: scrolls up, opens find,
  // points at the prompt rail or recalls a prompt. Opening a long chat used to
  // page its whole transcript in at once (16,000 events: 1.6 s of main thread
  // that delayed the open itself); now the open paints first and the fill
  // follows in idle slots, so scrolling up later rarely meets the top. Keyed
  // by chat, so a switch starts quiet again.
  const [backfillArmedSessionKey, setBackfillArmedSessionKey] = useState<string | null | undefined>(undefined);
  const backfillSessionKey = sessionId ?? null;
  const backfillArmed = backfillArmedSessionKey === backfillSessionKey;
  const backfillArmStateRef = useRef({ armed: backfillArmed, key: backfillSessionKey });
  backfillArmStateRef.current = { armed: backfillArmed, key: backfillSessionKey };
  /** A press on the list is held (a scrollbar drag, among others). */
  const readerPointerHeldRef = useRef(false);
  /** When the reader last scrolled (`performance.now()`); backfill waits for a quiet spell. */
  const lastReaderScrollAtRef = useRef(Number.NEGATIVE_INFINITY);
  /** A finger is on the list: a touch scroll can pause without lifting. */
  const touchHeldRef = useRef(false);
  /** See `OLDER_HISTORY_PREPEND_SCROLL_QUIET_MS`. Null at once when nothing is scrolling. */
  const whenScrollQuiet = useCallback((): Promise<void> | null => {
    const busyFor = () => {
      if (readerPointerHeldRef.current || touchHeldRef.current) return OLDER_HISTORY_PREPEND_SCROLL_QUIET_MS;
      // At the top the wheel has nothing left to move: the reader waits for
      // this page, and the prepend cannot fight the gesture. Holding it here
      // kept a reader who scrolled up without a pause at the top for the full
      // hold (about 1.8 s) on every page.
      if ((scrollRef.current?.scrollTop ?? Number.POSITIVE_INFINITY) < 1) return 0;
      return OLDER_HISTORY_PREPEND_SCROLL_QUIET_MS - (performance.now() - lastReaderScrollAtRef.current);
    };
    if (busyFor() <= 0) return null;
    const giveUpAt = performance.now() + OLDER_HISTORY_PREPEND_MAX_HOLD_MS;
    return new Promise<void>((resolve) => {
      const check = () => {
        const wait = busyFor();
        if (wait <= 0 || performance.now() >= giveUpAt) {
          resolve();
          return;
        }
        // Look at least every 50 ms, so a reader who reaches the top gets the page then.
        setTimeout(check, Math.max(16, Math.min(wait, OLDER_HISTORY_PREPEND_RECHECK_MS, giveUpAt - performance.now())));
      };
      check();
    });
  }, []);
  const armOlderHistoryBackfill = useCallback(() => {
    const { armed, key } = backfillArmStateRef.current;
    if (armed) return;
    backfillArmStateRef.current = { armed: true, key };
    setBackfillArmedSessionKey(key);
  }, []);
  useEffect(() => {
    if (!backfillOlderHistory || !autoFillOlderHistory || backfillArmed || !hasOlderHistory) return;
    const timer = setTimeout(armOlderHistoryBackfill, OLDER_HISTORY_AUTO_FILL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [armOlderHistoryBackfill, autoFillOlderHistory, backfillArmed, backfillOlderHistory, backfillSessionKey, hasOlderHistory]);

  const maybeRequestOlderHistory = useCallback((
    scrollTopNow: number,
    source: "reader" | "auto" | "walk" | "underfill" | "backfill",
  ) => {
    // Two viewport-heights of runway, falling back to the near-top threshold
    // before the pane has been measured. See PREFETCH_OLDER_VIEWPORT_HEIGHTS.
    // Backfill pages wherever the reader is.
    if (
      source !== "backfill"
      && scrollTopNow > resolveOlderHistoryPrefetchTriggerPx(scrollRef.current?.clientHeight ?? 0)
    ) return;
    if (
      !hasOlderHistoryRef.current
      || loadingOlderHistoryRef.current
      || olderHistoryErrorRef.current
    ) return;
    // An underfilled pane has nothing to restore into; let it fill.
    if (scrollRestoreActiveRef.current && source !== "underfill") return;
    if (source === "auto") {
      if (autoOlderLoadsSinceUserScrollRef.current >= MAX_CHAINED_AUTO_OLDER_PAGES) return;
      autoOlderLoadsSinceUserScrollRef.current += 1;
    } else if (source === "walk") {
      if (walkOlderLoadsSinceUserScrollRef.current >= MAX_CHAINED_OLDER_WALK_LOADS) return;
      walkOlderLoadsSinceUserScrollRef.current += 1;
    }
    onLoadOlderHistoryRef.current?.({ backfill: source === "backfill", whenScrollQuiet });
  }, [whenScrollQuiet]);

  // Re-arm after a batch that changed nothing visible.
  //
  // A capped batch (maxAnchorEvents) can advance the cursor while every event it
  // returned folds into an already-rendered row or is a `work_log_group` row the
  // timeline drops — so `groupedRows` and scroll geometry are unchanged. The
  // sentinel is then still intersecting, and IntersectionObserver only fires on
  // a CHANGE in intersection, so no further callback arrives; the underfill
  // effect does not apply to a normally scrollable thread either. Without this,
  // paging stalls until the reader scrolls again.
  //
  // Keyed strictly on the load COMPLETING (true -> false), not on transcript
  // identity: `events` changes on every streaming delta, and re-arming on that
  // would keep paging a thread the reader is merely parked at the top of.
  //
  // A load that put nothing above (the oldest row is the one it started
  // with) re-arms as a walk step (MAX_CHAINED_OLDER_WALK_LOADS), not as the
  // one chained page. The oldest row is past the unanswered approvals a trim
  // keeps ahead of the window: a page goes under them, so they stay first.
  const wasLoadingOlderHistoryRef = useRef(false);
  const eventsHeadRef = useRef(events[0]);
  eventsHeadRef.current = events.find((entry) => entry.event.type !== "approval_request") ?? events[0];
  const olderLoadStartHeadRef = useRef<AgentChatEventEnvelope | undefined>(undefined);
  useEffect(() => {
    const finishedLoading = wasLoadingOlderHistoryRef.current && !loadingOlderHistory;
    if (!wasLoadingOlderHistoryRef.current && loadingOlderHistory) olderLoadStartHeadRef.current = eventsHeadRef.current;
    wasLoadingOlderHistoryRef.current = loadingOlderHistory;
    if (!finishedLoading || !hasOlderHistory || olderHistoryError) return;
    const root = scrollRef.current;
    if (!root) return;
    if (root.scrollTop > resolveOlderHistoryPrefetchTriggerPx(root.clientHeight)) return;
    maybeRequestOlderHistory(root.scrollTop, eventsHeadRef.current === olderLoadStartHeadRef.current ? "walk" : "auto");
  }, [loadingOlderHistory, hasOlderHistory, olderHistoryError, maybeRequestOlderHistory]);

  // Newer pages chain while the reader waits within the runway at the window's
  // end: when one lands, when the window detaches, or after a retry clears.
  useEffect(() => {
    if (!hasNewerHistory || loadingNewerHistory || newerHistoryError) return;
    maybeRequestNewerHistory(scrollRef.current);
  }, [hasNewerHistory, loadingNewerHistory, newerHistoryError, maybeRequestNewerHistory, events]);

  // Backfill: page the rest of the transcript in during idle time, one page
  // per idle slot, so older turns are already resident before the reader
  // scrolls or jumps to them and the minimap rail holds every prompt. Re-arms
  // as each page lands (`loadingOlderHistory` flips back) and stops at the
  // head, on a latched error, or when the owner refuses a page that would hit
  // the resident cap (no loading flip, so nothing re-arms). Idle slots keep it
  // behind input, layout and streaming work.
  useEffect(() => {
    if (!backfillOlderHistory || !backfillArmed || !hasOlderHistory || loadingOlderHistory || olderHistoryError) return;
    let idleHandle: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      // jsdom (tests) has no idle callbacks.
      if (typeof window.requestIdleCallback === "function") {
        idleHandle = window.requestIdleCallback(run, { timeout: OLDER_HISTORY_BACKFILL_IDLE_TIMEOUT_MS });
      } else {
        timer = setTimeout(run, OLDER_HISTORY_BACKFILL_IDLE_TIMEOUT_MS);
      }
    };
    function run() {
      idleHandle = null;
      timer = null;
      // A restore still landing owns the scroll position; look again shortly
      // (a timer, not another idle slot, which can come back every frame).
      if (scrollRestoreActiveRef.current) {
        timer = setTimeout(run, OLDER_HISTORY_BACKFILL_RESTORE_RECHECK_MS);
        return;
      }
      // The reader is scrolling: a prepend now would drop frames. Look again
      // once the scroll has been quiet, unless they are near the top and waiting.
      const sinceScrollMs = performance.now() - lastReaderScrollAtRef.current;
      const root = scrollRef.current;
      const readerWaiting = root != null && root.scrollTop <= resolveOlderHistoryPrefetchTriggerPx(root.clientHeight);
      if (!readerWaiting && sinceScrollMs < OLDER_HISTORY_BACKFILL_SCROLL_QUIET_MS) {
        timer = setTimeout(run, OLDER_HISTORY_BACKFILL_SCROLL_QUIET_MS - sinceScrollMs);
        return;
      }
      maybeRequestOlderHistory(scrollRef.current?.scrollTop ?? 0, "backfill");
    }
    // A reader already inside the prefetch runway is waiting on this page, and
    // a busy frame can hold an idle slot for the whole timeout: fetch now.
    const root = scrollRef.current;
    if (root && !scrollRestoreActiveRef.current && root.scrollTop <= resolveOlderHistoryPrefetchTriggerPx(root.clientHeight)) {
      run();
      return;
    }
    schedule();
    return () => {
      if (idleHandle !== null) window.cancelIdleCallback(idleHandle);
      if (timer !== null) clearTimeout(timer);
    };
  }, [backfillArmed, backfillOlderHistory, hasOlderHistory, loadingOlderHistory, olderHistoryError, maybeRequestOlderHistory, sessionId]);

  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = olderHistorySentinelRef.current;
    if (!root || !sentinel || !hasOlderHistory || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        maybeRequestOlderHistory(root.scrollTop, "auto");
      }
    }, {
      root,
      // Same runway as the scroll-handler path, so whichever notices first
      // starts the fetch at the same distance from the top.
      rootMargin: `${resolveOlderHistoryPrefetchTriggerPx(root.clientHeight)}px 0px 0px`,
      threshold: 0,
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
    // `containerHeight` re-arms the observer after a resize (and after the first
    // measurement) so its runway does not stay latched at the 300px fallback.
  }, [containerHeight, hasOlderHistory, maybeRequestOlderHistory]);

  useEffect(() => {
    onApprovalRef.current = onApproval;
  }, [onApproval]);

  useLayoutEffect(() => {
    pendingChatEventAnchorRef.current = null;
    setAnchoredRowKey(null);
  }, [sessionId]);

  useEffect(() => () => {
    if (anchorHighlightTimerRef.current) {
      clearTimeout(anchorHighlightTimerRef.current);
      anchorHighlightTimerRef.current = null;
    }
    if (anchorCorrectionRafRef.current !== null) {
      cancelAnimationFrame(anchorCorrectionRafRef.current);
      anchorCorrectionRafRef.current = null;
    }
    if (scrollRestoreCorrectionRafRef.current !== null) {
      cancelAnimationFrame(scrollRestoreCorrectionRafRef.current);
      scrollRestoreCorrectionRafRef.current = null;
    }
  }, []);

  const handleApproval = useCallback((itemId: string, decision: AgentChatApprovalDecision, responseText?: string | null, answers?: Record<string, string | string[]>) => {
    onApprovalRef.current?.(itemId, decision, responseText, answers);
  }, []);

  const rows = useMemo(() => {
    const cached = collapseCacheState.cache;
    const { rows: nextRows, context } = collapseChatTranscriptEventsIncrementalWithContext(
      events,
      cached.events,
      cached.rows,
      cached.context,
    );
    const nextCache = { events, rows: nextRows, context };
    collapseCacheState.cache = nextCache;
    writeTranscriptCollapseCache(resolvedTranscriptCollapseCacheKey, nextCache);
    return nextRows;
  }, [collapseCacheState, events, resolvedTranscriptCollapseCacheKey]);
  const previousAllGroupedRowsRef = useRef<readonly TranscriptGroupedEnvelope[]>([]);
  const allGroupedRows = useMemo(
    // Drop automatic context-usage snapshots and same-provider "handoffs"
    // before grouping: an empty (null-rendered) row still consumes a
    // `--chat-row-gap` on each side, and leaving it in the group input also
    // broke activity phases — two Thinking rows separated only by a hidden
    // `context_usage` row stayed two rows instead of merging into one.
    () => {
      const visible = filterVisibleTranscriptRows(rows);
      const grouped = foldTurnFailureRows(groupChatTranscriptRows(visible, previousAllGroupedRowsRef.current));
      // The grouping pass reuses its own previous output, so it keeps the unfiltered rows.
      previousAllGroupedRowsRef.current = grouped;
      return surfaceProfile === "persistent_identity" ? ctoTranscriptRows(grouped, visible) : grouped;
    },
    [rows, surfaceProfile],
  );
  // Same lookup-map shape as turnProofByRowKey / turnEndDurationByRowKey rather
  // than rescanning the summaries once per rendered row.
  const checkpointDiffTurnIds = useMemo(
    () => new Set((turnDiffSummaries ?? []).map((summary) => summary.turnId)),
    [turnDiffSummaries],
  );
  const {
    activeTurnId,
    activeTurnStartedAt,
    activeProviderRetryActivity,
    latestActivity,
    transcriptToolActivity,
    turnStartedAtMs,
  } = useTranscriptPresentation({
    events,
    rows: allGroupedRows,
    showStreamingIndicator,
    sessionEnded,
  });
  // "Getting Claude Code ready…" while the turn waits for ADE to download the
  // agent, read only while a working line shows.
  const agentSetupWait = useMemo(
    () => ((showStreamingIndicator || wakingSinceMs != null) && !sessionEnded ? deriveAgentSetupWait(events) : null),
    [events, sessionEnded, showStreamingIndicator, wakingSinceMs],
  );
  // True once the active turn's reply has opened a ```scene fence: from then
  // on the reply's own drawing box stands for the scene, and the drafting box
  // under the working indicator goes. Text arrives in fragments, so a short
  // carry joins each fragment to the start of the one after it.
  const activeTurnReplyWritesScene = useMemo(() => {
    if (!activeTurnId) return false;
    let carry = "";
    // Backwards, stopping at the turn's own start: the active turn is the tail
    // of the transcript, and this runs on every streamed event.
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!.event;
      // A steer the live turn took in belongs to it; only a message that
      // started a turn ends the scan (the rule the transcript groups by).
      if (event.type === "user_message" && userMessageStartsTurn(event, activeTurnId)) break;
      if (event.type !== "text" || event.turnId !== activeTurnId) continue;
      const joined = event.text + carry;
      if (SCENE_FENCE_OPENER.test(joined)) return true;
      carry = joined.slice(0, 16);
    }
    return false;
  }, [events, activeTurnId]);
  const doneTurnIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of allGroupedRows) {
      if (row.event.type === "done" && row.event.turnId) ids.add(row.event.turnId);
    }
    return ids;
  }, [allGroupedRows]);
  // Turns that `/compact` opened and that did nothing else. The compaction
  // line is their whole story, so they get no working indicator and no
  // turn-end line of their own. A turn that also drew anything (text, tools,
  // an error) keeps both: its turn-end line carries that work.
  const compactOnlyTurnIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of allGroupedRows) {
      if (row.event.type === "user_message" && row.event.turnId && isCompactCommandMessage(row.event, sessionProvider)) ids.add(row.event.turnId);
    }
    if (ids.size === 0) return ids;
    for (const row of allGroupedRows) {
      const type = row.event.type;
      if (type === "user_message" || type === "done" || type === "context_compact" || type === "codex_context_compaction") continue;
      const turnId = getGroupedTurnId(row);
      if (turnId && ids.has(turnId) && !transcriptEventDrawsNothing(row.event)) ids.delete(turnId);
    }
    return ids;
  }, [allGroupedRows, sessionProvider]);
  // Row keys that were live when their turn ended. Consecutive background jobs
  // group only with jobs that share that fate, so the fold can hide the ones
  // that finished and keep the ones still running (`groupBackgroundJobRuns`).
  const turnEndLiveRowKeys = useStableIdentity(
    useMemo(
      () => collectTurnEndLiveRowKeys(readTurnEndSnapshots(collapseCacheState.cache.context)),
      [collapseCacheState, rows],
    ),
    sameSetContents,
  );
  // `work_log_group` rows no longer render anything in the timeline: tool
  // calls are shown by the working indicator / done divider, and file changes
  // are summarized ONCE per turn at the done divider instead of once per
  // burst. The exception is a group holding computer-use actions (`ade screen
  // click …`): it stays, and draws only those actions as readable rows. A checkpoint `turn_diff_summary` folds into that same line when
  // the turn has a done row. Dropping the rows outright (rather than
  // rendering an empty block) keeps them from consuming a `--chat-row-gap`.
  // Then one row per schedule (`foldScheduledWorkRows`), and an ended turn's
  // schedules move onto its turn-end line (`moveScheduledWorkToTurnEnds`).
  const ctoSurface = surfaceProfile === "persistent_identity";
  // Match same-turn `trackWork(chatSessionId)` calls to the "Started a new task"
  // rows so they render as one element instead of a spawn row + separate chip.
  const ctoTurnTrackedSpawns = useMemo(
    () => (ctoSurface ? deriveCtoTurnTrackedSpawns(allGroupedRows) : null),
    [allGroupedRows, ctoSurface],
  );
  const ctoStallNudgeOutcomes = useMemo(
    () => (ctoSurface ? deriveCtoStallNudgeOutcomes(allGroupedRows) : null),
    [allGroupedRows, ctoSurface],
  );
  // A scout's started chat (`BotChildChatPage`) is a scout transcript too.
  const scoutTranscriptAround = useContext(ChipPrOpensInProjectContext);
  const scheduledWorkAtTurnEnd = useMemo(
    () => moveScheduledWorkToTurnEnds(foldScheduledWorkRows(allGroupedRows.filter((row) => {
      if (row.event.type === "work_log_group") {
        const suppressed = ctoTurnTrackedSpawns?.suppressedSessionIdsByRowKey.get(row.key);
        return hasComputerUseEntries(row.event.entries) || (ctoSurface && drawsCtoChips(row.event.entries, suppressed));
      }
      // The CTO re-sends the person's message after a fresh context or a model
      // switch, or runs an internal reaction action (e.g. 👍 approval / 👎 stop);
      // the person already sees their message or reaction, so hide the synthetic row.
      if (ctoSurface && row.event.type === "user_message" && (row.event.metadata?.ctoResend || row.event.metadata?.ctoReactionAction)) return false;
      if (
        row.event.type === "turn_diff_summary"
        && row.event.turnId
        && doneTurnIds.has(row.event.turnId)
      ) return false;
      return true;
    }))),
    [allGroupedRows, ctoSurface, ctoTurnTrackedSpawns, doneTurnIds],
  );
  const scheduledWorkByTurnEndKey = scheduledWorkAtTurnEnd.byTurnEndKey;
  const previousPresentedRowsRef = useRef<readonly TranscriptGroupedEnvelope[]>([]);
  const presentedRows = useMemo(
    // Consecutive same-kind subagent cards then join one side-by-side grid row
    // keyed by its first card (`groupSubagentCardGrids`). That runs here, on
    // the drawn rows and before the turn fold, so hidden rows never split a
    // run and the fold sees one kept row per grid. Consecutive background job
    // lines join one compact row the same way (`groupBackgroundJobRuns`).
    () => {
      const previous = previousPresentedRowsRef.current;
      const next = groupBackgroundJobRuns(groupSubagentCardGrids(mergeAdjacentActivityBundleRows(
        scheduledWorkAtTurnEnd.rows,
      ), previous), turnEndLiveRowKeys, previous);
      previousPresentedRowsRef.current = next;
      return next;
    },
    [scheduledWorkAtTurnEnd, turnEndLiveRowKeys],
  );
  // Which scene rows the reader has answered: the message of theirs that
  // follows the row. Walked from the end so a row after the last user message
  // costs nothing, and equal contents keep one identity, so a streaming delta
  // never re-renders a scene.
  const sceneAnswers = useStableIdentity(useMemo(() => {
    const answers = new Map<string, string>();
    let nextUserText: string | null = null;
    for (let index = presentedRows.length - 1; index >= 0; index -= 1) {
      const row = presentedRows[index]!;
      const event = row.event;
      if (event.type === "user_message") {
        if (isReaderAuthoredMessage(event.metadata)) {
          nextUserText = extractTypedUserPreviewText(event.displayText?.trim() || event.text);
        }
        continue;
      }
      if (nextUserText !== null && event.type === "text" && row.sceneScopeKey && textHasSceneFence(event)) {
        answers.set(row.sceneScopeKey, nextUserText);
      }
    }
    return answers;
  }, [presentedRows]), sameMapContents);
  // A card drawn inside a grid row answers to that row: jumps, highlights, and
  // event anchors that name the card land on its grid.
  const subagentGridKeyByMemberKey = useMemo(
    () => subagentCardGridKeyByMemberKey(presentedRows),
    [presentedRows],
  );
  const subagentGridKeyByMemberKeyRef = useRef(subagentGridKeyByMemberKey);
  subagentGridKeyByMemberKeyRef.current = subagentGridKeyByMemberKey;
  // Likewise a job line drawn inside a background-job group row.
  const backgroundJobGroupKeyByMemberKeyRef = useRef<Map<string, string>>(new Map());
  backgroundJobGroupKeyByMemberKeyRef.current = useMemo(
    () => deriveBackgroundJobGroupKeyByMemberKey(presentedRows),
    [presentedRows],
  );
  // ── Turn fold ──
  // A finished turn's intermediate work folds into one `Worked for …` row
  // (rules: shared/chatTurnFold.ts). Derived in one O(n) pass per rows
  // identity; the keep-visible decisions read the turn-end snapshots the
  // collapse pass recorded when each `done` arrived, so they never move later.
  const turnFolds = useStableIdentity(
    useMemo(
      () => deriveChatTranscriptTurnFolds(
        presentedRows,
        readTurnEndSnapshots(collapseCacheState.cache.context),
        // The CTO's state chips stay visible under its fold: they are what
        // the turn changed, not how it got there.
        ctoSurface
          ? (row) => keepCtoChipRowsVisible(row, ctoTurnTrackedSpawns?.suppressedSessionIdsByRowKey)
          : undefined,
      ),
      [collapseCacheState, ctoSurface, ctoTurnTrackedSpawns, presentedRows],
    ),
    sameTurnFolds,
  );
  // Copy turn follows the readable transcript: prose hidden inside a closed
  // turn fold is omitted. Per-message copy remains available on any text row
  // that the reader reveals by opening the fold.
  const previousAssistantTurnCopyRef = useRef<Map<string, AssistantTurnCopyInfo>>(new Map());
  const { assistantTurnCopyByTurnId, interimTextRowKeys, turnEndTextRowKeys } = useMemo(() => {
    const previous = previousAssistantTurnCopyRef.current;
    const hiddenTextRowKeys = new Set<string>();
    for (const fold of turnFolds) {
      for (const key of fold.hiddenKeys) hiddenTextRowKeys.add(key);
    }
    const byTurnId = new Map<string, AssistantTurnCopyInfo>();
    const { allText, visibleText: turnCopy } = deriveAssistantTurnCopyMaps(rows, hiddenTextRowKeys);
    for (const [turnId, info] of turnCopy) {
      const prior = previous.get(turnId);
      byTurnId.set(
        turnId,
        prior && prior.text === info.text && prior.textEventCount === info.textEventCount ? prior : info,
      );
    }
    previousAssistantTurnCopyRef.current = byTurnId;
    // Every text row of a turn except its last visible one is interim narration.
    // The last one of a turn that drew its turn-end line floats its hover strip
    // into the gap above that line rather than reserving the space.
    const endedTurnIds = new Set<string>();
    for (const row of rows) {
      if (row.event.type !== "done") continue;
      const turnId = getEventTurnId(row.event);
      if (turnId && !(compactOnlyTurnIds.has(turnId) && row.event.status === "completed")) endedTurnIds.add(turnId);
    }
    const interim = new Set<string>();
    const turnEnd = new Set<string>();
    for (const row of rows) {
      if (row.event.type !== "text") continue;
      const turnId = getEventTurnId(row.event);
      const last = turnId ? allText.get(turnId)?.lastTextEventKey : null;
      if (last && last !== row.key) interim.add(row.key);
      else if (last && turnId && endedTurnIds.has(turnId)) turnEnd.add(row.key);
    }
    return { assistantTurnCopyByTurnId: byTurnId, interimTextRowKeys: interim, turnEndTextRowKeys: turnEnd };
  }, [compactOnlyTurnIds, rows, turnFolds]);
  // Unfolded row keys: the logical order jumps, the fork divider, the "N new"
  // count, and the measured-height cache work in. Stable across pure content
  // deltas, like `groupedRowKeys` below.
  const presentedRowKeys = useStableIdentity(
    useMemo(() => presentedRows.map((row) => row.key), [presentedRows]),
    sameKeyList,
  );
  const {
    wakeChains,
    wakeTurnIds,
    wakeTurnFoldIdByTurnEndKey,
    wakeChainByAnchorKey,
    foldedTurnEndKeys,
  } = useWakeLoopFolds(presentedRows, scheduledWorkByTurnEndKey, turnFolds);
  const [openTurnFoldsState, setOpenTurnFoldsState] = useState(() => ({
    viewKey: resolvedScrollMemoryKey ?? null,
    open: readOpenTurnFolds(resolvedScrollMemoryKey),
  }));
  // A nested transcript (drilled-in subagent) reuses this mount with a new
  // view key; its folds start from that view's own memory.
  const openTurnFolds = openTurnFoldsState.viewKey === (resolvedScrollMemoryKey ?? null)
    ? openTurnFoldsState.open
    : readOpenTurnFolds(resolvedScrollMemoryKey);
  const openTurnFoldsRef = useRef(openTurnFolds);
  openTurnFoldsRef.current = openTurnFolds;
  // The fold a hidden row answers to (a closed wake chain wins over the turn
  // fold inside it), and the turn fold alone, for a reveal that opens both.
  const foldIdByHiddenRowKey = useMemo(
    () => foldIdsByHiddenRowKey(turnFolds, wakeChains, openTurnFolds),
    [openTurnFolds, turnFolds, wakeChains],
  );
  const turnFoldIdByHiddenRowKey = useMemo(
    () => foldIdsByHiddenRowKey(turnFolds, [], EMPTY_OPEN_TURN_FOLDS),
    [turnFolds],
  );
  const turnFoldIdByHiddenRowKeyRef = useRef(turnFoldIdByHiddenRowKey);
  turnFoldIdByHiddenRowKeyRef.current = turnFoldIdByHiddenRowKey;
  const turnFoldViewKeyRef = useRef(resolvedScrollMemoryKey ?? null);
  turnFoldViewKeyRef.current = resolvedScrollMemoryKey ?? null;
  const setTurnFoldOpen = useCallback((foldId: string, open: boolean) => {
    const current = openTurnFoldsRef.current;
    if (current.has(foldId) === open) return;
    const next = new Set(current);
    if (open) next.add(foldId);
    else next.delete(foldId);
    openTurnFoldsRef.current = next;
    rememberOpenTurnFolds(turnFoldViewKeyRef.current, next);
    setOpenTurnFoldsState({ viewKey: turnFoldViewKeyRef.current, open: next });
  }, []);
  /** Opens the closed fold hiding `rowKey`; true when that changed anything. */
  const foldIdByHiddenRowKeyRef = useRef(foldIdByHiddenRowKey);
  foldIdByHiddenRowKeyRef.current = foldIdByHiddenRowKey;
  // An earlier text row that repeats its turn's answer is never drawn, even in
  // an open fold; a jump to it lands on the answer.
  const answerKeyByDuplicateKeyRef = useRef<Map<string, string>>(new Map());
  answerKeyByDuplicateKeyRef.current = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const fold of turnFolds) {
      for (const key of fold.duplicateAnswerKeys) byKey.set(key, fold.answerKey);
    }
    return byKey;
  }, [turnFolds]);
  // A row in a closed wake chain is also inside its own turn's fold: open both
  // in one update, or the jump lands on a fold that is still closed.
  const revealTurnFoldRow = useCallback((rowKey: string): boolean => {
    const current = openTurnFoldsRef.current;
    const toOpen = [
      foldIdByHiddenRowKeyRef.current.get(rowKey),
      turnFoldIdByHiddenRowKeyRef.current.get(rowKey),
    ].filter((foldId): foldId is string => Boolean(foldId) && !current.has(foldId!));
    if (!toOpen.length) return false;
    const next = new Set(current);
    for (const foldId of toOpen) next.add(foldId);
    openTurnFoldsRef.current = next;
    rememberOpenTurnFolds(turnFoldViewKeyRef.current, next);
    setOpenTurnFoldsState({ viewKey: turnFoldViewKeyRef.current, open: next });
    return true;
  }, []);
  const previousFoldRowsRef = useRef<ReadonlyMap<string, TranscriptGroupedEnvelope>>(new Map());
  const previousWakeChainRowsRef = useRef<ReadonlyMap<string, TranscriptGroupedEnvelope>>(new Map());
  const previousThoughtRunRowsRef = useRef<ReadonlyMap<string, TranscriptGroupedEnvelope>>(new Map());
  const previousComputerUseRunRowsRef = useRef<ReadonlyMap<string, TranscriptGroupedEnvelope>>(new Map());
  // The reasoning row that draws the live ThinkingPreview: the newest row of
  // the live turn, read from the rows BEFORE work-log groups leave the drawn
  // timeline so a tool starting after the thought collapses it.
  const liveThinkingRowKey = useMemo(
    () => (showStreamingIndicator && !sessionEnded ? deriveLiveThinkingRowKey(allGroupedRows, activeTurnId) : null),
    [activeTurnId, allGroupedRows, sessionEnded, showStreamingIndicator],
  );
  // When the live thought began (its current run), as its row draws it.
  let liveThinkingStartedAtMs: number | null = null;
  if (liveThinkingRowKey) {
    for (let index = allGroupedRows.length - 1; index >= 0; index -= 1) {
      const row = allGroupedRows[index]!;
      if (row.key !== liveThinkingRowKey) continue;
      const timing = row.event as RenderReasoningEvent;
      const startedAt = Date.parse(timing.latestStartTimestamp ?? timing.startTimestamp ?? row.timestamp);
      liveThinkingStartedAtMs = Number.isFinite(startedAt) ? startedAt : null;
      break;
    }
  }
  // The live turn's newest rows are tools right after a thought: a shown
  // preview holds a moment (useSteadyLiveThinkingKey). A boolean, so a delta
  // does not change it.
  const liveTurnToolIsNewest = showStreamingIndicator
    && !sessionEnded
    && liveToolRowsFollowThought(allGroupedRows);
  // A stop receipt auto-collapses once its queued messages have run — best-effort:
  // once a *later* turn (different turnId, i.e. the next turn) completes. The
  // interrupted turn's own `done` does not count.
  const staleInterruptReceipts = useStableIdentity(useMemo(() => {
    const stale = new Set<string>();
    const pending: { identity: string; turnId: string | undefined; donesAfter: number }[] = [];
    for (const envelope of events) {
      const evt = envelope.event;
      if (evt.type === "interrupt_receipt") {
        pending.push({ identity: interruptReceiptIdentity(evt), turnId: evt.turnId, donesAfter: 0 });
      } else if (evt.type === "done") {
        for (const p of pending) {
          if (stale.has(p.identity)) continue;
          if (p.turnId && evt.turnId && evt.turnId !== p.turnId) {
            stale.add(p.identity);
          } else if (p.turnId && evt.turnId === p.turnId) {
            // Interrupted turn's own done — wait for the next turn.
          } else {
            // Missing turnId on either side: fall back to "second done after".
            p.donesAfter += 1;
            if (p.donesAfter >= 2) stale.add(p.identity);
          }
        }
      }
    }
    return stale;
  }, [events]), sameSetContents);
  // What decides that a row draws nothing (`transcriptEventDrawsNothing`):
  // `renderEvent` and the Thought-run merge read the same answer.
  const rowDrawContext = useMemo<TranscriptRowDrawContext>(
    () => ({ staleInterruptReceipts, usageLimitResumeActive, ctoSurface }),
    [staleInterruptReceipts, usageLimitResumeActive, ctoSurface],
  );
  /**
   * Proof an answer already shows inline. The turn's "N proof filed" links
   * skip it, so a picture never shows twice in one thread.
   *
   * Text streams in pieces, so each turn's pieces are joined before reading
   * citations, which keeps a split citation whole. Per turn, the result is
   * kept with the turn's text size and piece count: a streaming delta only
   * grows the live turn, so only that turn is joined and read again.
   */
  const citedIdsByTurnRef = useRef(new Map<string, { pieces: number; chars: number; ids: string[] }>());
  const answerCitedProofIds = useMemo(() => {
    if (!proofArtifacts.length) return EMPTY_PROOF_IDS;
    const piecesByTurn = new Map<string, string[]>();
    for (const envelope of events) {
      if (envelope.event.type !== "text") continue;
      const key = envelope.event.turnId ?? "";
      const pieces = piecesByTurn.get(key);
      if (pieces) pieces.push(envelope.event.text);
      else piecesByTurn.set(key, [envelope.event.text]);
    }
    const previous = citedIdsByTurnRef.current;
    const next = new Map<string, { pieces: number; chars: number; ids: string[] }>();
    const cited = new Set<string>();
    for (const [key, pieces] of piecesByTurn) {
      let chars = 0;
      for (const piece of pieces) chars += piece.length;
      const cachedTurn = previous.get(key);
      const entry = cachedTurn && cachedTurn.pieces === pieces.length && cachedTurn.chars === chars
        ? cachedTurn
        : { pieces: pieces.length, chars, ids: turnCitedProofIds(pieces.join("")) };
      next.set(key, entry);
      for (const id of entry.ids) cited.add(id);
    }
    citedIdsByTurnRef.current = next;
    return cited.size ? cited : EMPTY_PROOF_IDS;
  }, [events, proofArtifacts.length]);

  // Proof a "Filed proof" row already shows under its line. While the turn
  // runs, the inline "N proof filed" line skips it; the turn-end count keeps it.
  const actionShownProofIds = useMemo(() => {
    let ids: Set<string> | null = null;
    for (const env of allGroupedRows) {
      if (env.event.type !== "work_log_group") continue;
      for (const { summary } of collectComputerUseActions(env.event.entries)) {
        for (const id of computerUseShownProofIds(summary)) (ids ??= new Set()).add(id);
      }
    }
    return ids ?? EMPTY_PROOF_IDS;
  }, [allGroupedRows]);

  /**
   * Proof captured during each turn, keyed by the turn's `done` row, for its
   * "N proof filed" link — a way into the drawer, not a second copy of the
   * pictures, which show on the rows that filed them. Proof outside a finished
   * turn anchors on the row it follows. Bucketing is by wall clock because
   * artifacts carry `createdAt`, not turnId.
   */
  const turnProofTimeline = useMemo(() => {
    const byDoneRowKey = new Map<string, ComputerUseArtifactView[]>();
    const inlineByRowKey = new Map<string, ComputerUseArtifactView[]>();
    if (!proofArtifacts.length) {
      return { byDoneRowKey, inlineByRowKey, unanchored: EMPTY_PROOF_ARTIFACTS };
    }
    const stamped = proofArtifacts
      .filter((artifact) => !answerCitedProofIds.has(artifact.id))
      .map((artifact) => ({ artifact, at: Date.parse(artifact.createdAt) }))
      .filter((entry) => Number.isFinite(entry.at))
      .sort((left, right) => left.at - right.at);
    if (!stamped.length) {
      return { byDoneRowKey, inlineByRowKey, unanchored: EMPTY_PROOF_ARTIFACTS };
    }
    const loadedTranscriptStart = allGroupedRows.reduce((earliest, env) => {
      const at = Date.parse(env.timestamp);
      return Number.isFinite(at) ? Math.min(earliest, at) : earliest;
    }, Number.POSITIVE_INFINITY);
    if (!Number.isFinite(loadedTranscriptStart)) {
      return {
        byDoneRowKey,
        inlineByRowKey,
        // With no loaded rows, an older page means this is not the transcript
        // boundary. Do not pull unknown historic proof into the visible tail.
        unanchored: hasOlderHistory ? EMPTY_PROOF_ARTIFACTS : stamped.map((entry) => entry.artifact),
      };
    }
    const visibleStamped = stamped.filter((entry) => entry.at >= loadedTranscriptStart);
    const assignedIds = new Set<string>();
    let turnStartMs: number | null = null;
    for (const env of allGroupedRows) {
      const rowMs = Date.parse(env.timestamp);
      if (!Number.isFinite(rowMs)) continue;
      if (
        turnStartMs == null
        && (getGroupedTurnId(env) != null || env.event.type === "user_message")
      ) {
        turnStartMs = rowMs;
      }
      if (env.event.type !== "done") continue;
      const endMs = rowMs;
      const startMs = turnStartMs ?? endMs;
      const captured = visibleStamped
        .filter((entry) => entry.at >= startMs && entry.at <= endMs)
        .map((entry) => entry.artifact);
      if (captured.length > 0) {
        byDoneRowKey.set(env.key, captured);
        for (const artifact of captured) assignedIds.add(artifact.id);
      }
      turnStartMs = null;
    }

    // Anchored on the unfolded rows so opening or closing a fold never moves
    // proof between rows; `inlineProofByRowKey` below lifts proof whose row is
    // hidden onto the fold row.
    const visibleRows = presentedRows
      .map((row) => ({ row, at: Date.parse(row.timestamp) }))
      .filter((entry) => Number.isFinite(entry.at))
      .sort((left, right) => left.at - right.at);
    const unanchored: ComputerUseArtifactView[] = [];
    for (const entry of visibleStamped) {
      if (assignedIds.has(entry.artifact.id) || actionShownProofIds.has(entry.artifact.id)) continue;
      let anchorKey: string | null = null;
      for (const row of visibleRows) {
        if (row.at > entry.at) break;
        anchorKey = row.row.key;
      }
      if (!anchorKey) {
        unanchored.push(entry.artifact);
        continue;
      }
      const existing = inlineByRowKey.get(anchorKey) ?? [];
      existing.push(entry.artifact);
      inlineByRowKey.set(anchorKey, existing);
    }

    return {
      byDoneRowKey,
      inlineByRowKey,
      unanchored,
    };
  }, [allGroupedRows, presentedRows, hasOlderHistory, proofArtifacts, answerCitedProofIds, actionShownProofIds]);
  const turnProofByRowKey = turnProofTimeline.byDoneRowKey;
  // Sources the agent used per turn: the turn-end chip and the fold count.
  // A turn's list keeps its identity while its sources are unchanged, so a
  // streaming delta does not re-render every memoized turn-end row.
  const turnSourcesCacheRef = useRef<Map<string, ChatSource[]>>(new Map());
  const turnSourcesByTurnId = useMemo(() => {
    const previous = turnSourcesCacheRef.current;
    const next = new Map<string, ChatSource[]>();
    const derived = chatSources ?? deriveChatSources(events, { provider: sessionProvider });
    for (const [turnId, list] of derived.byTurn) {
      const prior = previous.get(turnId);
      next.set(turnId, prior && sameChatSourceList(prior, list) ? prior : list);
    }
    turnSourcesCacheRef.current = next;
    return next;
  }, [chatSources, events, sessionProvider]);
  // The rows the timeline draws: every fold applied, then Thought rows that
  // ended up next to each other (the rows between them are not drawn: tools,
  // an open fold's duplicate answer) merged into one (`mergeAdjacentThoughtRows`).
  // Everything below — virtualization, measured heights, scroll anchoring, the
  // minimap, jumps — works on this list, so a folded row is simply not a row
  // until revealed, and a merged Thought member answers to its merged row.
  const groupedRows = useMemo(() => {
    const turnFolded = applyChatTranscriptTurnFolds(
      presentedRows,
      turnFolds,
      openTurnFolds,
      previousFoldRowsRef.current,
    );
    const foldRows = new Map<string, TranscriptGroupedEnvelope>();
    if (turnFolds.length) {
      for (const row of turnFolded) if (row.event.type === "turn_fold") foldRows.set(row.key, row);
    }
    previousFoldRowsRef.current = foldRows;
    const folded = applyWakeChains(
      wakeTurnIds.size
        ? turnFolded.filter((row) => row.event.type !== "turn_fold" || !wakeTurnIds.has(row.event.turnId))
        : turnFolded,
      wakeChains,
      openTurnFolds,
      previousWakeChainRowsRef.current,
    );
    const chainRows = new Map<string, TranscriptGroupedEnvelope>();
    if (wakeChains.length) {
      for (const row of folded) if (row.event.type === "wake_chain") chainRows.set(row.key, row);
    }
    previousWakeChainRowsRef.current = chainRows;
    const withUnread = insertNewSinceDivider(folded, unreadSince);
    const merged = mergeAdjacentThoughtRows(withUnread, previousThoughtRunRowsRef.current, rowDrawContext);
    previousThoughtRunRowsRef.current = merged === withUnread ? new Map() : collectMergedThoughtRows(merged);
    // Only a turn's newest computer-use action is drawn in full.
    const arranged = arrangeComputerUseRuns(merged, previousComputerUseRunRowsRef.current);
    previousComputerUseRunRowsRef.current = arranged.built;
    // A row that draws nothing (a queued steer, a stale interrupt receipt, …)
    // is not a row: kept, it measures 0, which never replaces its estimate,
    // and a run of them at the tail strands the thread above a blank band.
    // The CTO thread's live turn: its thinking stays inside the one working
    // line (`CtoWorkingLine`) until the turn ends and the fold takes over.
    const calmTurnId = ctoSurface && showStreamingIndicator && !sessionEnded ? activeTurnId : null;
    // A finished CTO turn has no stats line: the reply's hover footer keeps
    // its time and Copy, and a hidden line still took a row of blank space.
    // A turn-end row that carries something stays: a wake turn's fold toggle,
    // a wake chain's toggle, scheduled work, its proof link, its sources, or its
    // file changes.
    const quietCtoTurnEnd = (row: (typeof arranged.rows)[number]): boolean =>
      ctoSurface
      && row.event.type === "done"
      && row.event.status === "completed"
      && !wakeChainByAnchorKey.has(row.key)
      && !scheduledWorkByTurnEndKey.has(row.key)
      && !turnProofByRowKey.has(row.key)
      && !turnProofTimeline.inlineByRowKey.has(row.key)
      && !(!foldedTurnEndKeys.has(row.key) && transcriptToolActivity.fileEntriesByDoneRowKey.get(row.key)?.length)
      && !(row.event.turnId && (
        checkpointDiffTurnIds.has(row.event.turnId)
        || (turnSourcesByTurnId.get(row.event.turnId)?.length ?? 0) > 0
      ));
    const drawn = arranged.rows.filter((row) => !transcriptEventDrawsNothing(row.event, rowDrawContext)
      && !(calmTurnId && row.event.type === "reasoning" && row.event.turnId === calmTurnId)
      && !quietCtoTurnEnd(row));
    return drawn.length === arranged.rows.length ? arranged.rows : drawn;
  }, [activeTurnId, checkpointDiffTurnIds, ctoSurface, foldedTurnEndKeys, openTurnFolds, presentedRows, rowDrawContext, scheduledWorkByTurnEndKey, sessionEnded, transcriptToolActivity, turnProofByRowKey, turnProofTimeline, turnSourcesByTurnId, showStreamingIndicator, turnFolds, unreadSince, wakeChainByAnchorKey, wakeChains, wakeTurnFoldIdByTurnEndKey, wakeTurnIds]);
  // A Thought row merged into the row before it answers to that row: jumps,
  // highlights, event anchors, inline proof, and scroll-memory anchors that
  // name it land on the merged row.
  const thoughtRunKeyByMemberKeyRef = useRef<Map<string, string>>(new Map());
  const thoughtRunKeyByMember = useStableIdentity(
    useMemo(() => thoughtRunKeyByMemberKey(groupedRows), [groupedRows]),
    sameMapContents,
  );
  thoughtRunKeyByMemberKeyRef.current = thoughtRunKeyByMember;
  // The drawn row that shows the live preview: the streaming thought's own row,
  // or the Thought run it joined (keyed by the run's first member).
  const liveThinkingDrawnKey = useSteadyLiveThinkingKey(
    liveThinkingRowKey
      ? thoughtRunKeyByMember.get(liveThinkingRowKey) ?? liveThinkingRowKey
      : null,
    liveThinkingStartedAtMs,
    liveTurnToolIsNewest,
    `${sessionId ?? ""}:${activeTurnId ?? ""}`,
  );
  // `groupedRows` gets a fresh array on every streaming delta (the streaming row
  // is rebuilt), but the ROW KEYS only move when rows are added, removed or
  // regrouped. Reusing the previous key array on a pure content delta keeps
  // `rowHeight` — and therefore `handleMeasure`, and therefore every row's
  // ResizeObserver — from being recreated on each token flush. When the keys do
  // change, the fresh array is returned and every downstream memo/effect
  // recomputes exactly as before.
  const groupedRowKeys = useStableIdentity(
    useMemo(() => {
      const keys = groupedRows.map((row) => row.key);
      if (import.meta.env.DEV) warnOnDuplicateRowKeys(keys);
      return keys;
    }, [groupedRows]),
    sameKeyList,
  );
  // The rows this view opened with (see `RowEntranceGate`). Written during
  // render on purpose: a row reads it while it mounts, in this same render.
  const [rowEntranceGate] = useState<RowEntranceGate>(() => ({
    viewKey: resolvedScrollMemoryKey ?? null,
    openingRowKeys: null,
    openingRowKeySet: null,
    opening: true,
  }));
  if (rowEntranceGate.viewKey !== (resolvedScrollMemoryKey ?? null)) {
    rowEntranceGate.viewKey = resolvedScrollMemoryKey ?? null;
    rowEntranceGate.openingRowKeys = null;
    rowEntranceGate.openingRowKeySet = null;
    rowEntranceGate.opening = true;
  }
  // While the first read is in flight nothing is fixed yet: a message sent
  // meanwhile is new and keeps its entrance; the read's rows open the view.
  if (rowEntranceGate.opening && rowEntranceGate.openingRowKeys === null && !transcriptPending) {
    if (groupedRowKeys.length > 0) rowEntranceGate.openingRowKeys = groupedRowKeys;
    // A chat that is really empty opens with nothing: every row after is new.
    else rowEntranceGate.opening = false;
  }
  const rowEntranceOpeningRows = rowEntranceGate.opening ? rowEntranceGate.openingRowKeys : null;
  // The view stops opening once its rows have been on screen a moment and any
  // scroll restore has settled; rows mounted after that (scrolled into view)
  // keep their entrance as before.
  useEffect(() => {
    if (!rowEntranceOpeningRows) return undefined;
    const gate = rowEntranceGate;
    const startedAt = performance.now();
    let raf = requestAnimationFrame(function endOpeningWhenSettled() {
      if (gate.openingRowKeys !== rowEntranceOpeningRows) return;
      const elapsed = performance.now() - startedAt;
      if ((elapsed >= ROW_ENTRANCE_OPENING_MS && !scrollRestoreActiveRef.current) || elapsed >= 3_000) {
        gate.opening = false;
        return;
      }
      raf = requestAnimationFrame(endOpeningWhenSettled);
    });
    return () => cancelAnimationFrame(raf);
  }, [rowEntranceGate, rowEntranceOpeningRows]);
  const backgroundJobGroupKeyByMemberKey = backgroundJobGroupKeyByMemberKeyRef.current;
  const answerKeyByDuplicateKey = answerKeyByDuplicateKeyRef.current;
  const drawnRowKeyIndex = useMemo(() => buildDrawnRowKeyIndex(groupedRows, [
    subagentGridKeyByMemberKey,
    backgroundJobGroupKeyByMemberKey,
    answerKeyByDuplicateKey,
    thoughtRunKeyByMember,
    foldIdByHiddenRowKey,
  ]), [
    answerKeyByDuplicateKey,
    backgroundJobGroupKeyByMemberKey,
    foldIdByHiddenRowKey,
    groupedRows,
    subagentGridKeyByMemberKey,
    thoughtRunKeyByMember,
  ]);
  const drawnRowKeyIndexRef = useRef(drawnRowKeyIndex);
  drawnRowKeyIndexRef.current = drawnRowKeyIndex;
  // Mirrored for the render-free paths (scroll handler, unmount snapshot) that
  // must not re-subscribe every time the transcript grows.
  const groupedRowKeysRef = useRef<readonly string[]>(groupedRowKeys);
  // The approval rows ahead of every other row: the unanswered cards a trim
  // keeps ahead of the window (`retainUnresolvedApprovalRequests`). Read for
  // the rows on screen before this render's change, like the keys above.
  const leadingApprovalRowKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const row of groupedRows) {
      if (isTaskListRowKey(row.key)) continue;
      if (row.event.type !== "approval_request") break;
      keys.add(row.key);
    }
    return keys;
  }, [groupedRows]);
  const leadingApprovalRowKeysRef = useRef(leadingApprovalRowKeys);
  const timelineRowGapPxRef = useRef(timelineRowGapPx);
  timelineRowGapPxRef.current = timelineRowGapPx;
  // Per-kind estimates for rows that have never been measured. Computed once
  // per new key (and again only when the column width moves a full step), so an
  // unmeasured row's model height never drifts under the virtualizer. Added
  // before the anchors below read heights; pruned with the measured heights.
  const estimateColumnWidthPx = columnWidthPx > 0 ? columnWidthPx : ESTIMATE_DEFAULT_COLUMN_WIDTH_PX;
  const estimateWidthStep = Math.round(estimateColumnWidthPx / ESTIMATE_WIDTH_STEP_PX);
  const lastEstimateSourcesRef = useRef<{
    grouped: readonly string[];
    presented: readonly string[];
    widthStep: number;
  } | null>(null);
  if (
    lastEstimateSourcesRef.current?.grouped !== groupedRowKeys
    || lastEstimateSourcesRef.current?.presented !== presentedRowKeys
    || lastEstimateSourcesRef.current?.widthStep !== estimateWidthStep
  ) {
    const estimates = rowEstimatesRef.current;
    if (estimates.widthStep !== estimateWidthStep) {
      estimates.byKey.clear();
      estimates.widthStep = estimateWidthStep;
    }
    for (const list of [presentedRows, groupedRows]) {
      for (const row of list) {
        if (!estimates.byKey.has(row.key)) {
          estimates.byKey.set(row.key, estimateTranscriptRowHeight(row, estimateColumnWidthPx));
        }
      }
    }
    lastEstimateSourcesRef.current = { grouped: groupedRowKeys, presented: presentedRowKeys, widthStep: estimateWidthStep };
  }
  // A turn that just ended folds rows the reader may be looking at. Following
  // the bottom pins the tail again before paint; a reader scrolled up keeps the
  // first on-screen row (or the fold that swallowed it) where it was. The
  // position is read here, from the previous commit's DOM and keys
  // (`groupedRowKeysRef` still holds them), because by the layout effect the
  // rows are already gone.
  const lastFoldPassRef = useRef<readonly unknown[] | null>(null);
  if (lastFoldPassRef.current !== turnFolds) {
    lastFoldPassRef.current = turnFolds;
    const known = knownTurnFoldIdsRef.current;
    knownTurnFoldIdsRef.current = new Set(turnFolds.map((fold) => fold.foldId));
    const container = scrollRef.current;
    let newFolds = known ? turnFolds.filter((fold) => !known.has(fold.foldId)) : [];
    // Folds that arrive with an older page hide only rows that were never
    // drawn; nothing on screen moved into them. The list anchor below keeps the
    // reader's place for a prepend (and sizes the window for it), so leave
    // those to it: taking a fold anchor here drew each page's commit at the old
    // scrollTop and remounted the whole window once more.
    if (newFolds.length) {
      const drawn = new Set(groupedRowKeysRef.current);
      newFolds = newFolds.filter((fold) => {
        for (const key of fold.hiddenKeys) if (drawn.has(key)) return true;
        return false;
      });
    }
    if (newFolds.length && container) {
      if (stickToBottomRef.current) {
        pinAfterTurnFoldRef.current = true;
      } else if (!pendingFoldAnchorRef.current) {
        const first = readFirstVisibleChatRow(container);
        if (first) {
          const swallowing = newFolds.find((fold) => (
            fold.hiddenKeys.has(first.key) && !openTurnFolds.has(fold.foldId)
          ));
          // The row being read folded away. A row still on screen that stays
          // drawn holds the reader's place; the fold row does that only when
          // nothing on screen stays. In a long turn that ends under the reader,
          // the fold row sits at the turn's top, so taking it moved the view
          // there in one frame. `placeKey` is the previous row whose position
          // the anchor takes: the fold row takes the place of the row it hid.
          let anchor = { key: first.key, top: first.top, placeKey: first.key };
          if (swallowing) {
            const nextKeys = new Set(groupedRowKeys);
            const staying = readVisibleChatRows(container, CHAT_FOLD_ANCHOR_SCAN_ROWS)
              // The task-list row keeps its key as it moves to its latest
              // update's turn, so holding it would shift the answer instead.
              .find((row) => row.top < container.clientHeight && nextKeys.has(row.key) && !isTaskListRowKey(row.key));
            anchor = staying
              ? { key: staying.key, top: staying.top, placeKey: staying.key }
              : { key: swallowing.foldId, top: first.top, placeKey: first.key };
          }
          const previousKeys = groupedRowKeysRef.current;
          const previousIndex = previousKeys.indexOf(anchor.placeKey);
          const previousOffsets = previousIndex >= 0
            ? computeRowStartOffsets(
                previousIndex + 1,
                (index) => heightForKey(previousKeys[index]),
                timelineRowGapPx,
              )
            : null;
          pendingFoldAnchorRef.current = {
            key: anchor.key,
            top: anchor.top,
            modelTop: previousOffsets ? previousOffsets[previousIndex]! - container.scrollTop : null,
            wasStuck: false,
            fromToggle: false,
          };
        }
      }
    }
  }
  // Any other change to the drawn rows while the reader is scrolled up (an older
  // page prepended, a trim, a merge, a regroup) keeps the rows on screen where
  // they are. Read here, before the commit replaces the DOM; applied by the
  // list anchor layout effect. Stands down for the paths that place the view
  // themselves: bottom-follow, a fold change, a jump, a restore.
  if (groupedRowKeysRef.current !== groupedRowKeys) {
    const container = scrollRef.current;
    if (
      container
      && !stickToBottomRef.current
      && !pendingFoldAnchorRef.current
      && !pendingRevealScrollKeyRef.current
      && !pendingChatEventAnchorRef.current
      && !scrollRestoreActiveRef.current
    ) {
      // The task-list row MOVES (to the turn of its latest update) rather than
      // staying put, so it can never be what holds the reader's place: anchoring
      // to it would follow it down the thread. Nor can an approval pinned at
      // the top: an older page goes under it, so holding it moved the row the
      // reader was on down by that page.
      const pinnedKeys = leadingApprovalRowKeysRef.current;
      const visible = readVisibleChatRows(container, 5 + pinnedKeys.size)
        .filter((row) => !isTaskListRowKey(row.key) && !pinnedKeys.has(row.key))
        .slice(0, 4);
      if (visible.length) {
        const previousKeys = groupedRowKeysRef.current;
        let model: PendingListAnchor["model"] = null;
        let windowScrollTop: number | null = null;
        for (const row of visible) {
          const previousIndex = previousKeys.indexOf(row.key);
          const nextIndex = previousIndex >= 0 ? groupedRowKeys.indexOf(row.key) : -1;
          if (nextIndex < 0) continue;
          const previousOffset = computeRowStartOffsets(
            previousIndex + 1,
            (index) => heightForKey(previousKeys[index]),
            timelineRowGapPx,
          )[previousIndex]!;
          const nextOffset = computeRowStartOffsets(
            nextIndex + 1,
            (index) => heightForKey(groupedRowKeys[index]),
            timelineRowGapPx,
          )[nextIndex]!;
          model = { key: row.key, modelTop: previousOffset - container.scrollTop };
          windowScrollTop = Math.max(0, container.scrollTop + nextOffset - previousOffset);
          break;
        }
        pendingListAnchorRef.current = { rows: visible, model, windowScrollTop };
      }
    }
  }
  groupedRowKeysRef.current = groupedRowKeys;
  leadingApprovalRowKeysRef.current = leadingApprovalRowKeys;
  // The fork divider belongs between two LOGICAL rows. When its row is hidden in
  // a closed fold it draws on that fold's row instead: the fold row takes the
  // place of its span's first row, and the first live row after fork history is
  // (in practice) the first row of a fresh turn window, so the divider keeps its
  // exact position. It returns to its own row when the fold opens.
  const forkHistoryDividerLogicalKey = useMemo(
    () => computeForkHistoryDividerRowKey(events, presentedRowKeys),
    [events, presentedRowKeys],
  );
  const forkHistoryDividerRowKey = useMemo(() => {
    if (!forkHistoryDividerLogicalKey) return null;
    const foldId = foldIdByHiddenRowKey.get(forkHistoryDividerLogicalKey);
    if (foldId && !openTurnFolds.has(foldId)) return foldId;
    return thoughtRunKeyByMember.get(forkHistoryDividerLogicalKey) ?? forkHistoryDividerLogicalKey;
  }, [foldIdByHiddenRowKey, forkHistoryDividerLogicalKey, openTurnFolds, thoughtRunKeyByMember]);
  // Measured heights are kept for every LOGICAL row (plus fold rows), not just
  // the drawn ones: a row hidden by a closed fold keeps its height, so opening
  // the fold again lays out on real heights instead of estimates.
  const prevMeasuredKeySourcesRef = useRef<{ keys: readonly string[]; folds: readonly unknown[] } | null>(null);
  if (
    prevMeasuredKeySourcesRef.current?.keys !== presentedRowKeys
    || prevMeasuredKeySourcesRef.current?.folds !== turnFolds
  ) {
    const liveKeys = new Set(presentedRowKeys);
    for (const fold of turnFolds) liveKeys.add(fold.foldId);
    for (const key of measuredHeights.current.keys()) {
      if (!liveKeys.has(key)) measuredHeights.current.delete(key);
    }
    for (const key of rowEstimatesRef.current.byKey.keys()) {
      if (!liveKeys.has(key)) rowEstimatesRef.current.byKey.delete(key);
    }
    prevMeasuredKeySourcesRef.current = { keys: presentedRowKeys, folds: turnFolds };
  }
  // Streaming-text paint smoothness (perf runs only). `showStreamingIndicator`
  // is the same turn-active signal that drives the WorkingIndicator, so the rAF
  // loop lives exactly as long as a turn is streaming — never while idle.
  useStreamSmoothnessSampler(showStreamingIndicator && !sessionEnded, sessionId ?? null);

  /*
    The one row whose growth is paced: the trailing assistant text row of a
    streaming turn on a main transcript. Subagent transcript views opt out
    entirely (`textPacingEnabled={false}`) — they get the cheap
    paint-on-arrival path, as do ended sessions and idle turns.

    The scan is bounded to the last few rows so it stays O(1) per delta: a text
    row buried behind a dozen tool rows is no longer the row that grows.
  */
  const pacedTextRowKey = useMemo(() => {
    if (!textPacingEnabled || !showStreamingIndicator || sessionEnded) return null;
    const floor = Math.max(0, groupedRows.length - PACED_TEXT_ROW_SCAN_DEPTH);
    for (let index = groupedRows.length - 1; index >= floor; index -= 1) {
      const row = groupedRows[index];
      if (row?.event.type === "text") return row.key;
    }
    return null;
  }, [groupedRows, sessionEnded, showStreamingIndicator, textPacingEnabled]);

  // A subagent's answer the person already sent on to the main agent: its
  // notice row no longer offers the send (it reads the transcript, so a reload
  // or another device agrees).
  const sentSubagentAnswers = useStableIdentity(useMemo(() => {
    const offered = new Set<string>();
    for (const { event } of events) {
      if (event.type === "system_notice" && event.status === SUBAGENT_ANSWER_UNSENT_NOTICE_STATUS && typeof event.detail === "string") {
        offered.add(event.detail);
      }
    }
    if (!offered.size) return EMPTY_STRING_SET;
    const sent = new Set<string>();
    for (const { event } of events) {
      if (event.type === "user_message" && offered.has(event.text)) sent.add(event.text);
    }
    return sent;
  }, [events]), sameSetContents);

  const settledQueueRecoveryIds = useStableIdentity(useMemo(() => new Set(
    events.flatMap(({ event }) =>
      event.type === "queue_recovery" && event.state !== "available"
        ? [event.recoveryId]
        : []),
  ), [events]), sameSetContents);

  const locationLaneId = typeof (location.state as { laneId?: unknown } | null)?.laneId === "string"
    ? (location.state as { laneId: string }).laneId
    : null;
  const currentLaneId = laneId ?? locationLaneId;

  const workspacePaths = useWorkspacePathOpener({
    laneId: currentLaneId,
    navigate,
    runtimePin,
    onOpened: onOpenWorkspacePath,
  });
  const openWorkspacePath = workspacePaths.openWorkspacePath;

  const handleNavigateSuggestion = useCallback((suggestion: OperatorNavigationSuggestion) => {
    navigate(suggestion.href);
  }, [navigate]);

  const turnModelStateRef = useRef<DerivedTurnModelState | null>(null);
  const turnModelState = useMemo(() => {
    const nextState = deriveTurnModelState(events, turnModelStateRef.current);
    turnModelStateRef.current = nextState;
    return nextState;
  }, [events]);
  // Per-turn worked-for duration, keyed by grouped-row index, derived from the
  // universal `done` event (runtime-agnostic — no reliance on turnId).
  const turnEndDurationByRowKey = useMemo(
    () => deriveTurnEndDurations(allGroupedRows, turnStartedAtMs),
    [allGroupedRows, turnStartedAtMs],
  );

  // Proof stays visible when its row folds: it draws on the fold row.
  // Likewise proof anchored on a Thought row that merged into the one before it
  // draws on the merged row.
  const inlineProofByRowKey = useMemo(() => {
    const byRowKey = turnProofTimeline.inlineByRowKey;
    if (!byRowKey.size || (!foldIdByHiddenRowKey.size && !thoughtRunKeyByMember.size)) return byRowKey;
    let lifted: Map<string, ComputerUseArtifactView[]> | null = null;
    for (const [rowKey, artifacts] of byRowKey) {
      const foldId = foldIdByHiddenRowKey.get(rowKey);
      const closedFoldId = foldId && !openTurnFolds.has(foldId) ? foldId : null;
      const thoughtKey = thoughtRunKeyByMember.get(rowKey);
      const target = closedFoldId ?? (thoughtKey && thoughtKey !== rowKey ? thoughtKey : null);
      if (!target) continue;
      lifted ??= new Map(byRowKey);
      lifted.delete(rowKey);
      lifted.set(target, [...(lifted.get(target) ?? []), ...artifacts]);
    }
    return lifted ?? byRowKey;
  }, [foldIdByHiddenRowKey, openTurnFolds, thoughtRunKeyByMember, turnProofTimeline.inlineByRowKey]);
  const unanchoredProofArtifacts = turnProofTimeline.unanchored;

  // Opens the Files tab for this chat's lane. It is NOT a revert: reverting is
  // checkpoint-scoped and lives on the `turn_diff_summary` panel, which has the
  // before/after SHAs. It also must not gate on the LATEST turn's file count —
  // every done divider in the thread renders this, so that gate made the
  // control a silent no-op on every turn but the last.
  const handleReviewChanges = useCallback(() => {
    const state = currentLaneId
      ? { laneId: currentLaneId, ...(runtimePin ? { filesPin: runtimePin } : {}) }
      : undefined;
    navigate("/files", state ? { state } : undefined);
  }, [currentLaneId, navigate, runtimePin]);

  useEffect(() => {
    stickToBottomRef.current = stickToBottom;
  }, [stickToBottom]);

  const pinScrollToBottomNow = useCallback((el: HTMLElement) => {
    const pinTarget = Math.max(0, el.scrollHeight - el.clientHeight);
    const before = el.scrollTop;
    if (Math.abs(before - pinTarget) < 1) return;
    el.scrollTop = pinTarget;
    programmaticScrollTargetRef.current = el.scrollTop;
    commitPinnedScrollTop(el.scrollTop);
  }, [commitPinnedScrollTop]);

  // The composer floats over the bottom of this list (see ChatSurfaceShell
  // `overlayFooter`). Reserve its height at the end of the scroll content so
  // the last row can scroll clear of it, and keep browser-driven scrolls
  // (focus, find, PageDown) from landing under it. Written to the DOM
  // directly: the height moves with every prompt line, and neither a list
  // render nor a subtree restyle should pay for that.
  useChatComposerOverlayInset((px) => {
    const el = scrollRef.current;
    if (!el) return;
    el.style.paddingBottom = px > 0 ? `calc(var(--chat-timeline-pad-bottom) + ${px}px)` : "";
    el.style.scrollPaddingBottom = px > 0 ? `${px}px` : "";
    // A taller composer must not cover the line a pinned reader is on.
    if (stickToBottomRef.current && !isInParkedSurface(el)) pinScrollToBottomNow(el);
  });

  const measureScrollContainerHeight = useCallback(() => {
    const el = scrollRef.current;
    if (!el || isInParkedSurface(el)) return;
    const nextHeight = el.clientHeight;
    if (lastScrollClientHeightRef.current <= 0) {
      lastScrollClientHeightRef.current = nextHeight;
    }
    if (nextHeight > 0) lastMeasuredChatPaneHeightPx = nextHeight;
    setContainerHeight((current) => (movedByAPixel(current, nextHeight) ? nextHeight : current));
  }, []);

  // The minimap rail is positioned against the LIST ROOT (its offset parent), so
  // its gutter maths need that element's box — nothing else measures it.
  const measureListRootBox = useCallback(() => {
    const el = listRootRef.current;
    if (!el || isInParkedSurface(el)) return;
    const rect = el.getBoundingClientRect();
    const width = Math.max(el.clientWidth, toLayoutPx(rect.width));
    const height = Math.max(el.clientHeight, toLayoutPx(rect.height));
    setListRootBoxPx((current) => (
      movedByAPixel(current.width, width)
        || movedByAPixel(current.height, height)
        ? { width, height }
        : current
    ));
  }, []);

  /** Centered column width — the other half of the rail's gutter maths. */
  const measureContentColumnWidth = useCallback(() => {
    const el = contentWrapperRef.current;
    if (!el || isInParkedSurface(el)) return;
    const width = Math.max(el.clientWidth, toLayoutPx(el.getBoundingClientRect().width));
    setColumnWidthPx((current) => (movedByAPixel(current, width) ? width : current));
  }, []);

  useEffect(() => {
    const el = listRootRef.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") {
      measureListRootBox();
      return;
    }
    const ro = new ResizeObserver(() => measureListRootBox());
    ro.observe(el);
    measureListRootBox();
    return () => ro.disconnect();
  }, [measureListRootBox]);

  // Unified stick-to-bottom autoscroll:
  // - scrollToBottomSoon coalesces every scroll-to-bottom request into a
  //   single rAF per frame so rapid streaming updates can't produce
  //   back-to-back synchronous scrollTop writes (the classic source of
  //   chat flicker during token streaming).
  // - A ResizeObserver on the content wrapper picks up every size change —
  //   new rows appearing *and* streaming tokens extending existing rows —
  //   without the old MutationObserver's characterData firehose.
  const scrollToBottomSoon = useCallback((followUpFrames = 1) => {
    scrollFollowFramesRef.current = Math.max(scrollFollowFramesRef.current, followUpFrames);
    if (scrollRafRef.current !== null) return;
    const run = () => {
      scrollRafRef.current = null;
      const el = scrollRef.current;
      if (!el || !stickToBottomRef.current) {
        scrollFollowFramesRef.current = 0;
        return;
      }
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      const before = el.scrollTop;
      if (Math.abs(before - target) >= 1) {
        el.scrollTop = target;
        commitPinnedScrollTop(el.scrollTop);
        // Only register a pending programmatic scroll event if the assignment
        // actually moved the element. Otherwise (clamped to the same value,
        // hidden element, etc.) no scroll event will fire and the next real
        // user scroll must still be allowed to update sticky state.
        if (el.scrollTop !== before) {
          programmaticScrollTargetRef.current = el.scrollTop;
        }
      }
      const remaining = scrollFollowFramesRef.current;
      if (remaining > 0) {
        scrollFollowFramesRef.current = remaining - 1;
        scrollRafRef.current = requestAnimationFrame(run);
      }
    };
    scrollRafRef.current = requestAnimationFrame(run);
  }, [commitPinnedScrollTop]);
  scrollToBottomSoonRef.current = scrollToBottomSoon;

  /** Row the transcript ended on at the moment bottom-follow broke. */
  const markDetachAnchor = useCallback(() => {
    const keys = groupedRowKeysRef.current;
    setDetachAnchorRowKey(keys.length ? keys[keys.length - 1]! : null);
  }, []);

  const releaseBottomStickinessForUserScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1 || !stickToBottomRef.current) return;
    stickToBottomRef.current = false;
    setStickToBottom(false);
    markDetachAnchor();
    scrollFollowFramesRef.current = 0;
    // Keep `programmaticScrollTargetRef`: a bottom snap already written may
    // still owe its scroll event, and that event must be absorbed, not read
    // as the reader landing at the bottom. A non-matching event clears it.
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, [markDetachAnchor]);

  useEffect(() => () => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    scrollFollowFramesRef.current = 0;
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
  }, []);

  // Opening or closing a fold keeps the fold row where the reader clicked it.
  // Bottom-follow is suspended for the change (it would otherwise chase the
  // new bottom and fling the fold row off screen) and resumes afterwards only
  // if the view still ends at the bottom.
  const toggleTurnFold = useCallback((foldId: string) => {
    const el = scrollRef.current;
    const top = el ? readChatRowTop(el, foldId) : null;
    if (el && top !== null) {
      const keys = groupedRowKeysRef.current;
      const foldIndex = keys.indexOf(foldId);
      const offsets = foldIndex >= 0
        ? computeRowStartOffsets(
            foldIndex + 1,
            (index) => heightForKey(keys[index]),
            timelineRowGapPxRef.current,
          )
        : null;
      pendingFoldAnchorRef.current = {
        key: foldId,
        top,
        modelTop: offsets ? offsets[foldIndex]! - el.scrollTop : null,
        wasStuck: stickToBottomRef.current,
        fromToggle: true,
      };
      if (stickToBottomRef.current) {
        stickToBottomRef.current = false;
        setStickToBottom(false);
        scrollFollowFramesRef.current = 0;
        if (scrollRafRef.current !== null) {
          cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
      }
    }
    setTurnFoldOpen(foldId, !openTurnFoldsRef.current.has(foldId));
  }, [heightForKey, setTurnFoldOpen]);

  // When the user re-enters the sticky zone (or on first mount), snap to bottom.
  useEffect(() => {
    if (stickToBottom) scrollToBottomSoon();
  }, [stickToBottom, scrollToBottomSoon]);

  // Observe the content wrapper so streaming growth triggers a single
  // rAF-coalesced scroll. The observer stays attached at all times; the
  // rAF callback self-guards on stickToBottomRef so it's a cheap no-op
  // when the user has scrolled up.
  useEffect(() => {
    const wrapper = contentWrapperRef.current;
    if (!wrapper || typeof ResizeObserver === "undefined") {
      // Fallback: when ResizeObserver is unavailable (test env) we still
      // want sticky behavior as content mutates.
      measureContentColumnWidth();
      if (stickToBottomRef.current) scrollToBottomSoon();
      return;
    }
    let skippedWhileParked = false;
    let unparkFrame = 0;
    const applyContentResize = () => {
      // One observation, two consumers: bottom-follow and the minimap's gutter
      // maths. The rail costs no extra observer, and the width setter has a 1px
      // deadband so streaming height churn never re-renders for it.
      measureContentColumnWidth();
      // Layout is current in an observer callback, so the pin reads the new
      // height without forcing a layout and moves the view in the same frame
      // as the growth. A pin from the next animation frame showed each
      // streamed update a frame late and kept two more frames running after it.
      const el = scrollRef.current;
      if (stickToBottomRef.current && el) pinScrollToBottomNow(el);
    };
    const ro = new ResizeObserver(() => {
      if (isInParkedSurface(wrapper)) {
        skippedWhileParked = true;
        return;
      }
      skippedWhileParked = false;
      applyContentResize();
    });
    ro.observe(wrapper);
    const stopUnpark = observeSurfaceUnparked(wrapper, () => {
      if (unparkFrame) return;
      unparkFrame = requestAnimationFrame(() => {
        unparkFrame = 0;
        if (isInParkedSurface(wrapper)) return;
        if (!skippedWhileParked && !stickToBottomRef.current) return;
        skippedWhileParked = false;
        applyContentResize();
      });
    });
    measureContentColumnWidth();
    return () => {
      if (unparkFrame) cancelAnimationFrame(unparkFrame);
      stopUnpark();
      ro.disconnect();
    };
  }, [measureContentColumnWidth, pinScrollToBottomNow, scrollToBottomSoon]);

  // Observe the scroll container's size so we know the viewport height.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") {
      // Fallback for test environments / old browsers
      measureScrollContainerHeight();
      return;
    }
    let skippedWhileParked = false;
    let unparkFrame = 0;
    const applyScrollHeight = (nextHeight: number) => {
      const previousHeight = lastScrollClientHeightRef.current;
      if (shouldKeepPinnedThroughViewportShrink({
        wasStuckToBottom: stickToBottomRef.current,
        previousClientHeight: previousHeight,
        nextClientHeight: nextHeight,
      })) {
        pinScrollToBottomNow(el);
        scrollToBottomSoon(2);
      }
      lastScrollClientHeightRef.current = nextHeight;
      if (nextHeight > 0) lastMeasuredChatPaneHeightPx = nextHeight;
      setContainerHeight((current) => (movedByAPixel(current, nextHeight) ? nextHeight : current));
    };
    const ro = new ResizeObserver((entries) => {
      if (isInParkedSurface(el)) {
        skippedWhileParked = true;
        return;
      }
      skippedWhileParked = false;
      const entry = entries[0];
      const nextHeight = Math.max(entry?.contentRect.height ?? 0, el.clientHeight);
      applyScrollHeight(nextHeight);
    });
    ro.observe(el);
    const stopUnpark = observeSurfaceUnparked(el, () => {
      if (unparkFrame) return;
      unparkFrame = requestAnimationFrame(() => {
        unparkFrame = 0;
        if (isInParkedSurface(el)) return;
        const nextHeight = el.clientHeight;
        if (skippedWhileParked || movedByAPixel(lastScrollClientHeightRef.current, nextHeight)) {
          skippedWhileParked = false;
          applyScrollHeight(nextHeight);
        }
      });
    });
    measureScrollContainerHeight();
    return () => {
      if (unparkFrame) cancelAnimationFrame(unparkFrame);
      stopUnpark();
      ro.disconnect();
    };
  }, [measureScrollContainerHeight, pinScrollToBottomNow, scrollToBottomSoon]);

  // A short initial tail may not create a scrollbar, so no scroll event can
  // ever ask for the next page. Keep backfilling while the viewport is
  // underfilled; stop after a retryable failure so the explicit retry control
  // remains stable instead of hammering a disconnected host.
  useEffect(() => {
    if (!hasOlderHistory || loadingOlderHistory || olderHistoryError) return;
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      if (el.scrollHeight <= el.clientHeight + LOAD_OLDER_THRESHOLD_PX) {
        maybeRequestOlderHistory(el.scrollTop, "underfill");
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    containerHeight,
    groupedRows.length,
    hasOlderHistory,
    loadingOlderHistory,
    maybeRequestOlderHistory,
    olderHistoryError,
  ]);

  // Decided on the unfolded row count: a fold closing (or opening) must never
  // flip the list between the plain and virtualized render paths, which would
  // remount every row and drop its measured height.
  const shouldVirtualize = presentedRows.length >= VIRTUALIZATION_THRESHOLD;
  // A chat opening at its end paints only the rows on screen and two above
  // them; the rest of the overscan mounts in the commit after that paint. Rows
  // above the view are parsed, drawn and measured for a scroll that has not
  // started, and on a long chat they were half the open (a 1,000 px reply
  // among them). A window that does not fill the pane widens before paint.
  // Once a list has drawn rows any other way (a short chat, a reader scrolled
  // up), it never narrows later.
  const [firstWindowWidened, setFirstWindowWidened] = useState(false);
  const firstWindowSettledRef = useRef(false);
  const narrowFirstWindow = !firstWindowWidened && !firstWindowSettledRef.current && shouldVirtualize && stickToBottom;

  useLayoutEffect(() => {
    measureScrollContainerHeight();
    const raf = requestAnimationFrame(() => {
      measureScrollContainerHeight();
      if (stickToBottomRef.current) scrollToBottomSoon(2);
    });
    return () => cancelAnimationFrame(raf);
  }, [groupedRows.length, measureScrollContainerHeight, scrollToBottomSoon, shouldVirtualize]);

  /**
   * Returns the best-known height for a given row index. Its identity follows
   * the key list (stable across content-only deltas) and the estimate width
   * step, never per-token content.
   */
  const rowHeight = useCallback(
    (index: number) => heightForKey(groupedRowKeys[index]),
    // `estimateWidthStep`: the estimates behind `heightForKey` were re-seeded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groupedRowKeys, heightForKey, estimateWidthStep],
  );

  /** Scroll to `targetTop` as a reader's own scroll would: bottom-follow lets go. */
  const scrollContainerTo = useCallback((targetTop: number) => {
    const el = scrollRef.current;
    if (!el) return false;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const clamped = Math.max(0, Math.min(maxScroll, targetTop));
    stickToBottomRef.current = false;
    setStickToBottom(false);
    scrollFollowFramesRef.current = 0;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    const before = el.scrollTop;
    el.scrollTop = clamped;
    if (el.scrollTop !== before) {
      programmaticScrollTargetRef.current = el.scrollTop;
    }
    setScrollTop(el.scrollTop);
    return true;
  }, []);

  const scrollToRowIndexNearTop = useCallback((rowIndex: number) => {
    if (!scrollRef.current || rowIndex < 0 || rowIndex >= groupedRows.length) return false;
    const offsets = computeRowStartOffsets(groupedRows.length, rowHeight, timelineRowGapPx);
    return scrollContainerTo(computeScrollTopForRow(rowIndex, offsets));
  }, [groupedRows.length, rowHeight, scrollContainerTo, timelineRowGapPx]);

  // Scroll a grouped row into view by its stable render key — used by the
  // subagent spawn/result "jump to result ↓" / "↑ jump to start" affordances.
  const scrollToRowKey = useCallback((requestedKey: string) => {
    // Resolve pre-draw memberships in one place. Keep this key before fold
    // ownership is applied so a hidden member can open its containing fold.
    const rowKey = resolveDrawnRowKey(requestedKey, [
      subagentGridKeyByMemberKeyRef.current,
      backgroundJobGroupKeyByMemberKeyRef.current,
      answerKeyByDuplicateKeyRef.current,
      thoughtRunKeyByMemberKeyRef.current,
    ]);
    if (revealTurnFoldRow(rowKey)) {
      pendingRevealScrollKeyRef.current = rowKey;
      return;
    }
    const rowIndex = drawnRowKeyIndexRef.current.get(rowKey);
    if (rowIndex !== undefined && rowIndex >= 0) scrollToRowIndexNearTop(rowIndex);
  }, [revealTurnFoldRow, scrollToRowIndexNearTop]);

  // Find (⌘F): a stable way in for the layer, and the rows it searches. The
  // layer subscribes only while its bar is open, so a closed find costs the
  // streaming path one ref write and an empty listener loop.
  const scrollToRowKeyRef = useRef(scrollToRowKey);
  scrollToRowKeyRef.current = scrollToRowKey;
  const revealRowForFind = useCallback((rowKey: string) => scrollToRowKeyRef.current(rowKey), []);
  const findSnapshotRef = useRef<ChatFindSourceSnapshot>({ rows: [], excludedKeys: new Set(), hasUnloadedHistory: false });
  const findListenersRef = useRef(new Set<() => void>());
  // Find counts what is loaded: the older history above, and below a window
  // detached from the tail, the newer history down to it.
  const requestCompleteHistory = useCallback(() => {
    armOlderHistoryBackfill();
    if (!hasNewerHistoryRef.current || newerFillArmedRef.current) return;
    newerFillArmedRef.current = true;
    maybeRequestNewerHistory(scrollRef.current);
  }, [armOlderHistoryBackfill, maybeRequestNewerHistory]);
  const findSource = useMemo<ChatFindSource>(() => ({
    requestCompleteHistory,
    get: () => findSnapshotRef.current,
    subscribe: (listener) => {
      findListenersRef.current.add(listener);
      return () => findListenersRef.current.delete(listener);
    },
  }), [requestCompleteHistory]);
  useEffect(() => {
    findSnapshotRef.current = {
      rows: presentedRows,
      excludedKeys: answerKeyByDuplicateKeyRef.current.size
        ? new Set(answerKeyByDuplicateKeyRef.current.keys())
        : EMPTY_FIND_EXCLUDED_KEYS,
      hasUnloadedHistory: hasOlderHistory || hasNewerHistory,
    };
    for (const listener of findListenersRef.current) listener();
  }, [presentedRows, turnFolds, hasOlderHistory, hasNewerHistory]);

  useEffect(() => {
    if (!scrollToRowKeyRequest?.key) return;
    if (lastHandledScrollToRowRequestIdRef.current === scrollToRowKeyRequest.requestId) return;
    lastHandledScrollToRowRequestIdRef.current = scrollToRowKeyRequest.requestId;
    scrollToRowKey(scrollToRowKeyRequest.key);
  }, [scrollToRowKey, scrollToRowKeyRequest]);

  useEffect(() => {
    if (!scrollToPromptHistoryRequest?.eventKey) return;
    if (lastHandledPromptHistoryRequestIdRef.current === scrollToPromptHistoryRequest.requestId) return;
    lastHandledPromptHistoryRequestIdRef.current = scrollToPromptHistoryRequest.requestId;
    // Recalling prompts walks back through the chat: page the rest in.
    armOlderHistoryBackfill();
    const rowIndex = groupedRows.findIndex((row) => (
      row.event.type === "user_message"
      && promptHistoryEventKey({ timestamp: row.timestamp, event: row.event }) === scrollToPromptHistoryRequest.eventKey
    ));
    if (rowIndex >= 0) scrollToRowIndexNearTop(rowIndex);
  }, [groupedRows, scrollToPromptHistoryRequest, scrollToRowIndexNearTop]);

  const scheduleAnchoredRowCorrection = useCallback((rowKey: string) => {
    if (anchorCorrectionRafRef.current !== null) {
      cancelAnimationFrame(anchorCorrectionRafRef.current);
      anchorCorrectionRafRef.current = null;
    }
    let remainingFrames = 2;
    const run = () => {
      anchorCorrectionRafRef.current = null;
      const rowIndex = groupedRowKeys.indexOf(rowKey);
      if (rowIndex >= 0) scrollToRowIndexNearTop(rowIndex);
      remainingFrames -= 1;
      if (remainingFrames > 0) {
        anchorCorrectionRafRef.current = requestAnimationFrame(run);
      }
    };
    anchorCorrectionRafRef.current = requestAnimationFrame(run);
  }, [groupedRowKeys, scrollToRowIndexNearTop]);

  const highlightRow = useCallback((rowKey: string) => {
    setAnchoredRowKey(rowKey);
    if (anchorHighlightTimerRef.current) clearTimeout(anchorHighlightTimerRef.current);
    anchorHighlightTimerRef.current = setTimeout(() => {
      anchorHighlightTimerRef.current = null;
      setAnchoredRowKey((current) => (current === rowKey ? null : current));
    }, 2000);
  }, []);

  // Set of assistant-text row keys that should draw a `↩ <preview>` indicator.
  // Stabilized by set contents so streaming deltas do not invalidate `renderRow`.
  const replyToShownRowKeys = useStableIdentity(
    useMemo(() => {
      const shown = new Set<string>();
      for (let i = 0; i < groupedRows.length; i += 1) {
        const row = groupedRows[i]!;
        if (row.event.type === "text" && row.event.replyTo && shouldShowReplyToIndicator(groupedRows, i, row.event.replyTo)) {
          shown.add(row.key);
        }
      }
      return shown;
    }, [groupedRows]),
    sameSetContents,
  );

  // Map every valid user-message key (`steer:...`, `message:...`, `turn:...`) -> drawn row key
  // so clicking a scout's `↩ <preview>` indicator always finds and highlights that bubble even
  // when a mid-task message carries both `steerId` and `messageId`. Skipped when no row has a
  // reply-to indicator so normal Work transcripts pay zero scan/allocation cost.
  const userMessageRowKeyByReactionKey = useMemo(() => {
    if (replyToShownRowKeys.size === 0) return new Map<string, string>();
    const map = new Map<string, string>();
    for (const row of groupedRows) {
      if (row.event.type !== "user_message") continue;
      const primary = userMessageReactionKey(row.event);
      if (primary) map.set(primary, row.key);
      const mid = row.event.messageId?.trim();
      if (mid) map.set(`message:${mid}`, row.key);
      const sid = row.event.steerId?.trim();
      if (sid) map.set(`steer:${sid}`, row.key);
      const tid = row.event.turnId?.trim();
      if (tid && !map.has(`turn:${tid}`)) map.set(`turn:${tid}`, row.key);
    }
    return map;
  }, [groupedRows, replyToShownRowKeys.size]);
  const userMessageRowKeyByReactionKeyRef = useRef(userMessageRowKeyByReactionKey);
  userMessageRowKeyByReactionKeyRef.current = userMessageRowKeyByReactionKey;

  const [replyToJumpPending, setReplyToJumpPending] = useState<{ targetKey: string; sourceRowKey: string } | null>(null);
  const [replyToUnavailableRowKey, setReplyToUnavailableRowKey] = useState<string | null>(null);
  const [reactionContextMenu, setReactionContextMenu] = useState<ChatReactionMenuState | null>(null);
  const handleCloseReactionMenu = useCallback(() => setReactionContextMenu(null), []);
  const handleOpenReactionMenu = useCallback((menu: ChatReactionMenuState) => {
    setReactionContextMenu(menu);
  }, []);
  const handleReactSelection = useCallback(
    (targetKey: string, quote: string, emoji: ChatReactionEmoji) => {
      if (!onReactToMessage) return;
      const part = normalizeChatReactionPart({ quote });
      if (!part) return;
      void onReactToMessage(targetKey, emoji, part);
    },
    [onReactToMessage],
  );
  const handleQuoteFromReactionMenu = useCallback(
    (selectedText: string) => {
      if (!onInsertDraft) return;
      const block = formatChatOutputContextBlock(selectedText);
      if (block) onInsertDraft(block);
    },
    [onInsertDraft],
  );
  const replyToUnavailableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replyToLoadPagesRef = useRef(0);

  useEffect(() => () => {
    if (replyToUnavailableTimerRef.current) clearTimeout(replyToUnavailableTimerRef.current);
  }, []);

  const flashReplyToUnavailable = useCallback((sourceRowKey: string) => {
    setReplyToUnavailableRowKey(sourceRowKey);
    if (replyToUnavailableTimerRef.current) clearTimeout(replyToUnavailableTimerRef.current);
    replyToUnavailableTimerRef.current = setTimeout(() => {
      replyToUnavailableTimerRef.current = null;
      setReplyToUnavailableRowKey((current) => (current === sourceRowKey ? null : current));
    }, 2500);
  }, []);

  const handleJumpToReplyTarget = useCallback((targetKey: string, sourceRowKey: string) => {
    const rowKey = userMessageRowKeyByReactionKeyRef.current.get(targetKey);
    if (rowKey) {
      setReplyToJumpPending(null);
      setReplyToUnavailableRowKey(null);
      scrollToRowKey(rowKey);
      highlightRow(rowKey);
      scheduleAnchoredRowCorrection(rowKey);
      return;
    }
    if (hasOlderHistoryRef.current) {
      replyToLoadPagesRef.current = 0;
      setReplyToUnavailableRowKey(null);
      setReplyToJumpPending({ targetKey, sourceRowKey });
      armOlderHistoryBackfill();
      maybeRequestOlderHistory(0, "reader");
      return;
    }
    flashReplyToUnavailable(sourceRowKey);
  }, [
    armOlderHistoryBackfill,
    flashReplyToUnavailable,
    highlightRow,
    maybeRequestOlderHistory,
    scheduleAnchoredRowCorrection,
    scrollToRowKey,
  ]);

  useEffect(() => {
    if (!replyToJumpPending) return;
    const rowKey = userMessageRowKeyByReactionKey.get(replyToJumpPending.targetKey);
    if (rowKey) {
      setReplyToJumpPending(null);
      scrollToRowKey(rowKey);
      highlightRow(rowKey);
      scheduleAnchoredRowCorrection(rowKey);
      return;
    }
    if (!hasOlderHistory || olderHistoryError || replyToLoadPagesRef.current >= 25) {
      const sourceRowKey = replyToJumpPending.sourceRowKey;
      setReplyToJumpPending(null);
      flashReplyToUnavailable(sourceRowKey);
      return;
    }
    if (!loadingOlderHistory) {
      replyToLoadPagesRef.current += 1;
      armOlderHistoryBackfill();
      maybeRequestOlderHistory(0, "reader");
    }
  }, [
    armOlderHistoryBackfill,
    flashReplyToUnavailable,
    hasOlderHistory,
    highlightRow,
    loadingOlderHistory,
    maybeRequestOlderHistory,
    olderHistoryError,
    replyToJumpPending,
    scheduleAnchoredRowCorrection,
    scrollToRowKey,
    userMessageRowKeyByReactionKey,
  ]);

  // Finish a jump that had to open a fold first. The fold's rows exist after
  // this commit; newly revealed rows lay out on estimates in the virtualized
  // list, so the jump re-lands on the next two frames as they measure, and the
  // row is highlighted so the reader finds it among the revealed work.
  useLayoutEffect(() => {
    const pendingKey = pendingRevealScrollKeyRef.current;
    if (!pendingKey) return;
    // The revealed row may have merged into the Thought row before it.
    const rowKey = thoughtRunKeyByMemberKeyRef.current.get(pendingKey) ?? pendingKey;
    const rowIndex = groupedRowKeys.indexOf(rowKey);
    if (rowIndex < 0) {
      // Still hidden: the fold opens on this commit. Gone: drop the jump.
      if (!foldIdByHiddenRowKeyRef.current.has(pendingKey)) pendingRevealScrollKeyRef.current = null;
      return;
    }
    pendingRevealScrollKeyRef.current = null;
    highlightRow(rowKey);
    scrollToRowIndexNearTop(rowIndex);
    scheduleAnchoredRowCorrection(rowKey);
  }, [groupedRowKeys, highlightRow, scheduleAnchoredRowCorrection, scrollToRowIndexNearTop]);

  useLayoutEffect(() => {
    if (!sessionId || events.length === 0) return;
    let pending = pendingChatEventAnchorRef.current;
    if (!pending) {
      const queued = peekPendingSessionAnchor(sessionId);
      if (queued?.event == null) return;
      const consumed = takePendingSessionAnchor(sessionId);
      if (consumed?.event == null) return;
      pending = {
        event: consumed.event,
        jumpRequested: false,
        loadRequests: 0,
        waitingForOlderHistory: false,
        sawOlderHistoryLoading: false,
        lastEventsLength: events.length,
      };
      pendingChatEventAnchorRef.current = pending;
    }

    if (pending.waitingForOlderHistory) {
      if (loadingOlderHistory) {
        pending.sawOlderHistoryLoading = true;
      } else if (!pending.sawOlderHistoryLoading && events.length === pending.lastEventsLength) {
        return;
      } else {
        pending.waitingForOlderHistory = false;
        pending.sawOlderHistoryLoading = false;
      }
    }

    // Resolve against the unfolded rows so a target inside a closed fold is
    // found; open that fold first and finish once its rows render.
    const presentedIndex = resolveAnchoredChatRowIndex({
      events,
      groupedRows: presentedRows,
      anchorEvent: pending.event,
      hasFullHistory: !hasOlderHistory && !hasNewerHistory,
    });
    const anchoredKey = presentedIndex >= 0 ? (presentedRows[presentedIndex]?.key ?? null) : null;
    const presentedKey = anchoredKey ? (answerKeyByDuplicateKeyRef.current.get(anchoredKey) ?? anchoredKey) : null;
    if (presentedKey && revealTurnFoldRow(presentedKey)) return;
    const rowIndex = presentedKey
      ? groupedRowKeys.indexOf(thoughtRunKeyByMemberKeyRef.current.get(presentedKey) ?? presentedKey)
      : -1;
    if (rowIndex >= 0) {
      const rowKey = groupedRows[rowIndex]?.key ?? null;
      pendingChatEventAnchorRef.current = null;
      if (rowKey) highlightRow(rowKey);
      scrollToRowIndexNearTop(rowIndex);
      if (rowKey) scheduleAnchoredRowCorrection(rowKey);
      return;
    }

    // One request for a window around the event, wherever it is: paging back
    // page by page could never reach a hit past the resident cap. Once that
    // landed without the row (an older host, a chat with no sequences), page
    // older as before.
    if (!pending.jumpRequested && onJumpToHistoryEvent && (hasOlderHistory || hasNewerHistory)) {
      if (loadingOlderHistory) return;
      pending.jumpRequested = true;
      pending.waitingForOlderHistory = true;
      pending.sawOlderHistoryLoading = false;
      pending.lastEventsLength = events.length;
      onJumpToHistoryEvent(pending.event);
      return;
    }
    if (!hasOlderHistory) {
      pendingChatEventAnchorRef.current = null;
      return;
    }
    if (loadingOlderHistory) return;
    if (pending.loadRequests >= 10) {
      pendingChatEventAnchorRef.current = null;
      return;
    }
    pending.loadRequests += 1;
    pending.waitingForOlderHistory = true;
    pending.sawOlderHistoryLoading = false;
    pending.lastEventsLength = events.length;
    onLoadOlderHistory?.();
  }, [
    sessionId,
    events,
    groupedRows,
    groupedRowKeys,
    presentedRows,
    revealTurnFoldRow,
    hasOlderHistory,
    hasNewerHistory,
    loadingOlderHistory,
    onLoadOlderHistory,
    onJumpToHistoryEvent,
    location.key,
    location.search,
    highlightRow,
    scrollToRowIndexNearTop,
    scheduleAnchoredRowCorrection,
  ]);

  /** Callback from MeasuredEventRow when it measures its real DOM height. */
  const measureFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (measureFlushTimer.current) {
      clearTimeout(measureFlushTimer.current);
      measureFlushTimer.current = null;
    }
  }, []);
  const rowIndexByKey = useMemo(() => {
    const byKey = new Map<string, number>();
    for (let index = 0; index < groupedRowKeys.length; index += 1) byKey.set(groupedRowKeys[index]!, index);
    return byKey;
  }, [groupedRowKeys]);
  const handleMeasure = useCallback((key: string, height: number) => {
    const index = rowIndexByKey.get(key);
    if (index === undefined) return;
    const prev = measuredHeights.current.get(key);
    if (prev !== height) {
      const previousHeight = prev ?? heightForKey(key);
      measuredHeights.current.set(key, height);
      measuredHeightsVersionRef.current += 1;
      const scrollEl = scrollRef.current;
      if (scrollEl && shouldVirtualize && !stickToBottomRef.current) {
        const adjustedScrollTop = reconcileMeasuredScrollTop({
          index,
          previousHeight,
          nextHeight: height,
          scrollTop: scrollEl.scrollTop,
          rowHeight,
          rowGap: timelineRowGapPx,
        });
        if (adjustedScrollTop !== scrollEl.scrollTop) {
          scrollEl.scrollTop = adjustedScrollTop;
          programmaticScrollTargetRef.current = adjustedScrollTop;
          setScrollTop(adjustedScrollTop);
        }
      }
      // Debounce measurement tick updates to batch rapid height changes
      // into a single re-render instead of one per row.
      const isFollowingBottom = stickToBottomRef.current;
      // A pinned reader's last row growing moves no row's start offset: the
      // plain list draws nothing from heights, the virtual window stays
      // anchored to the end with no spacer below, its box only has a minimum
      // height, and the scroll memory of a pinned reader reads none. So a
      // reply that grows at the end needs no list render (this was one per
      // streamed update), and the content observer keeps the view pinned. The
      // next render reads the new height. A row that shrank still renders:
      // the box's minimum would otherwise keep the old height below it.
      if (isFollowingBottom && height > previousHeight && index === rowIndexByKey.size - 1) return;
      if (measureFlushTimer.current) {
        if (!isFollowingBottom) return;
        clearTimeout(measureFlushTimer.current);
      }
      measureFlushTimer.current = setTimeout(() => {
        measureFlushTimer.current = null;
        setMeasurementTick((value) => value + 1);
        if (isFollowingBottom) scrollToBottomSoon(2);
      }, isFollowingBottom ? 16 : 80);
    }
  }, [rowIndexByKey, heightForKey, rowHeight, scrollToBottomSoon, shouldVirtualize, timelineRowGapPx]);

  // Compute the visible window of rows when virtualization is active.
  // measurementTick forces recomputation when row heights are measured so
  // totalHeight stays accurate — without this, scroll-to-top can break because
  // the spacer heights are computed from stale estimates.
  // Row start offsets under the height model, rebuilt only when rows or their
  // heights change — never per scroll frame. Shared by the virtual window, the
  // scroll-commit probe and the minimap. A measurement lands in the ref at once
  // but `measurementTick` trails it by a debounce, so the cache is keyed on the
  // ref's own version: offsets drawn from stale heights misplace the spacers.
  const cachedRowOffsets = rowOffsetsCacheRef.current;
  const rowStartOffsets = cachedRowOffsets
    && cachedRowOffsets.rowHeight === rowHeight
    && cachedRowOffsets.rowCount === groupedRows.length
    && cachedRowOffsets.rowGap === timelineRowGapPx
    && cachedRowOffsets.heightsVersion === measuredHeightsVersionRef.current
    ? cachedRowOffsets.offsets
    : (rowOffsetsCacheRef.current = {
      rowHeight,
      rowCount: groupedRows.length,
      rowGap: timelineRowGapPx,
      heightsVersion: measuredHeightsVersionRef.current,
      offsets: computeRowStartOffsets(groupedRows.length, rowHeight, timelineRowGapPx),
    }).offsets;
  const windowContainerHeight = containerHeight > 0 ? containerHeight : lastMeasuredChatPaneHeightPx;
  // A reader coming back to a chat they left scrolled up: until the restore
  // has run, size the window around the row it restores to (by the height
  // model the restore itself uses for a row that is not mounted), not around
  // the top. From the top, the first commits mounted, styled and measured a
  // window of rows the restore then dropped.
  const restoreSeedScrollTop = shouldVirtualize && !stickToBottom && !scrollRestoreSettledRef.current
    ? estimateScrollRestoreTop(restoredScrollMemoryRef.current, groupedRowKeys, rowStartOffsets, rowHeight, windowContainerHeight)
    : null;
  // A row-list change under a scrolled-up reader sizes this commit's window
  // from where the anchor row is about to be, not from the pre-change
  // scrollTop, so the row the list anchor reads back is mounted.
  const windowScrollTop = pendingListAnchorRef.current?.windowScrollTop ?? restoreSeedScrollTop ?? liveScrollTopRef.current;
  const { startIndex, endIndex, totalHeight, offsetTop } = useMemo(() => {
    if (!shouldVirtualize) {
      return { startIndex: 0, endIndex: groupedRows.length, totalHeight: 0, offsetTop: 0 };
    }

    // While following the bottom, anchor the window to the last row instead of
    // deriving it from the estimate-based scrollTop. This keeps the tail mounted
    // so it can't strand behind a phantom gap on long transcripts.
    if (stickToBottom) {
      return calculateVirtualWindowAnchoredToEnd({
        rowCount: groupedRows.length,
        containerHeight: windowContainerHeight,
        rowHeight,
        rowGap: timelineRowGapPx,
        overscan: narrowFirstWindow ? CHAT_TRANSCRIPT_FIRST_PAINT_OVERSCAN : CHAT_TRANSCRIPT_OVERSCAN,
      });
    }

    return calculateVirtualWindowFromOffsets({
      offsets: rowStartOffsets,
      scrollTop: windowScrollTop,
      containerHeight: windowContainerHeight,
      rowHeight,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldVirtualize, stickToBottom, groupedRows.length, windowScrollTop, windowContainerHeight, rowHeight, rowStartOffsets, timelineRowGapPx, narrowFirstWindow]);

  // The narrow first window, checked against the rows' own heights: the rows
  // measured themselves in their layout effects (they run before this one),
  // and estimates can run high. Rows that leave part of the pane empty widen
  // the window now, in a render before paint.
  useLayoutEffect(() => {
    if (!narrowFirstWindow || endIndex <= startIndex) return;
    const paneHeight = windowContainerHeight;
    if (paneHeight <= 0) return;
    let mountedHeight = 0;
    for (let index = startIndex; index < endIndex; index += 1) {
      mountedHeight += rowHeight(index) + timelineRowGapPx;
    }
    if (mountedHeight < paneHeight) setFirstWindowWidened(true);
  }, [narrowFirstWindow, startIndex, endIndex, windowContainerHeight, rowHeight, timelineRowGapPx]);

  // The rest of the overscan: in the first task after the narrow window's
  // paint (a frame, then a task), so a scroll right after the open still finds
  // rows above. Pinned to the end, the rows that mount above keep the view in
  // place.
  const firstWindowHasRows = groupedRows.length > 0;
  useEffect(() => {
    if (!firstWindowHasRows) return undefined;
    if (!narrowFirstWindow) {
      firstWindowSettledRef.current = true;
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const raf = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        firstWindowSettledRef.current = true;
        setFirstWindowWidened(true);
      }, 0);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timer !== null) clearTimeout(timer);
    };
  }, [firstWindowHasRows, narrowFirstWindow]);

  // Not on `totalHeight`: it moves on every render of a growing reply, and the
  // content observer already pins the view when the content's box grows. This
  // effect ran three animation frames per streamed update for nothing.
  useLayoutEffect(() => {
    if (stickToBottomRef.current) scrollToBottomSoon(2);
  }, [containerHeight, groupedRows.length, measurementTick, scrollToBottomSoon, shouldVirtualize]);

  /**
   * Row start offsets under the measured-height model (the per-kind estimate
   * for anything not yet measured). Stable, and reads only refs, so the unmount
   * cleanup can call it too.
   */
  const measuredRowStartOffsets = useCallback((keys: readonly string[]): number[] => (
    computeRowStartOffsets(
      keys.length,
      (index) => heightForKey(keys[index]),
      timelineRowGapPxRef.current,
    )
  ), [heightForKey]);

  // ── List anchoring ─────────────────────────────────────────────────────
  // When the row list changes under a reader who is scrolled up — an older
  // page prepended, a front trim, a snapshot merge, rows regrouped or removed
  // above them — keep what they were looking at exactly where it was. The rows
  // on screen were read from the DOM before the commit (`pendingListAnchorRef`,
  // captured during render); here the first of them that is still mounted is
  // read again and scrollTop moves by exactly how far it moved. That is exact
  // in both render paths and needs no key matching or height model: the model
  // only sizes the virtualized window for this commit (`windowScrollTop`) so
  // the anchor row stays mounted, and places a row that did unmount.
  // `overflow-anchor: none` on the pane keeps the browser out of it.
  useLayoutEffect(() => {
    const anchor = pendingListAnchorRef.current;
    pendingListAnchorRef.current = null;
    const el = scrollRef.current;
    if (el && stickToBottomRef.current) {
      // A reader following the tail takes no anchor, so nothing else re-pins
      // in this commit: a prepended page would paint one frame at the old
      // scrollTop, blank on the virtualized path. Pin before paint instead.
      // Stands down where the view places itself (see the capture above).
      if (
        !pendingFoldAnchorRef.current
        && !pendingRevealScrollKeyRef.current
        && !pendingChatEventAnchorRef.current
        && !scrollRestoreActiveRef.current
      ) pinScrollToBottomNow(el);
      return;
    }
    if (!anchor || !el) return;
    let shift: number | null = null;
    for (const row of anchor.rows) {
      const top = readLaidOutChatRowTop(el, row.key);
      if (top === null) continue;
      shift = top - row.top;
      break;
    }
    if (shift === null && anchor.model) {
      const index = groupedRowKeys.indexOf(anchor.model.key);
      if (index >= 0) {
        const offsets = measuredRowStartOffsets(groupedRowKeys.slice(0, index + 1));
        shift = (offsets[index]! - el.scrollTop) - anchor.model.modelTop;
      }
    }
    if (shift === null || !movedByAPixel(0, shift)) {
      // Nothing moved on screen, but the window may have been sized from the
      // shifted model position; resync it with the real scrollTop.
      if (anchor.windowScrollTop !== null) setScrollTop(el.scrollTop);
      return;
    }
    const before = el.scrollTop;
    el.scrollTop = Math.max(0, before + shift);
    if (el.scrollTop !== before) programmaticScrollTargetRef.current = el.scrollTop;
    setScrollTop(el.scrollTop);
  }, [groupedRowKeys, measuredRowStartOffsets, pinScrollToBottomNow]);

  // Apply a pending fold anchor: move scrollTop by exactly how far the anchor
  // row moved, so the fold change reads as happening below/inside the reader's
  // position instead of scrolling the thread. Runs after the list anchor (which
  // stands down while a fold anchor is pending), so it measures (and only
  // corrects) the real post-commit position.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (pinAfterTurnFoldRef.current) {
      pinAfterTurnFoldRef.current = false;
      // Rows vanished above a view that follows the bottom. The browser clamps
      // scrollTop, but only when the content got shorter than the viewport's
      // reach; pin now so the first painted frame already shows the tail.
      if (el && stickToBottomRef.current) pinScrollToBottomNow(el);
    }
    const pending = pendingFoldAnchorRef.current;
    if (!pending) return;
    pendingFoldAnchorRef.current = null;
    if (!el) return;
    const top = readChatRowTop(el, pending.key);
    let shift: number | null = null;
    if (top !== null) {
      shift = top - pending.top;
    } else if (pending.modelTop !== null) {
      // Not mounted (virtualized, and the change moved it outside the
      // window): place it with the same height model the virtualizer uses.
      const index = groupedRowKeys.indexOf(pending.key);
      if (index >= 0) {
        const offsets = measuredRowStartOffsets(groupedRowKeys.slice(0, index + 1));
        shift = (offsets[index]! - el.scrollTop) - pending.modelTop;
      }
    }
    if (shift !== null && movedByAPixel(0, shift)) {
      const before = el.scrollTop;
      el.scrollTop = before + shift;
      if (el.scrollTop !== before) programmaticScrollTargetRef.current = el.scrollTop;
      setScrollTop(el.scrollTop);
    }
    // Resume bottom-follow when the change left the view at the end: always
    // after a toggle that suspended it, and after a CLOSE even from a detached
    // view — closing can reveal the end without any scroll event. A turn
    // folding on its own never re-sticks a reader who scrolled up.
    if (!pending.wasStuck && !pending.fromToggle) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom <= STICK_RESUME_THRESHOLD_PX && !hasNewerHistoryRef.current) {
      stickToBottomRef.current = true;
      setStickToBottom(true);
      if (!pending.wasStuck) {
        // Same as scrolling back into the sticky zone (`handleScroll`).
        setDetachAnchorRowKey(null);
        onReturnToLatest?.();
      }
    } else if (pending.wasStuck) {
      markDetachAnchor();
    }
  }, [groupedRowKeys, markDetachAnchor, measuredRowStartOffsets, onReturnToLatest, pinScrollToBottomNow]);

  // ── Smart-hybrid scroll restore ────────────────────────────────────────
  // Pinned readers come back to the live tail (the bottom-stick path already
  // does that); detached readers come back to the exact row they left on, at
  // the same offset. Older-history loading is held until the restore settles
  // (`scrollRestoreActiveRef`), so a prepend never lands mid-restore.
  const captureScrollMemory = useCallback((
    keys: readonly string[],
    pinned: boolean,
    el: HTMLElement | null,
    scrollTopAtExit: number,
  ): ChatScrollMemory => {
    let anchorRowKey: string | null = null;
    let anchorOffsetPx = 0;
    if (!pinned && keys.length) {
      // The DOM says exactly which row is at the top and how far into it the
      // viewport sits; the height model is the fallback when nothing is laid out.
      const first = el ? readFirstVisibleChatRow(el) : null;
      if (first) {
        anchorRowKey = first.key;
        anchorOffsetPx = -first.top;
      } else {
        const anchor = resolveRowAnchorAtScrollTop(measuredRowStartOffsets(keys), scrollTopAtExit);
        if (anchor) {
          anchorRowKey = keys[anchor.index] ?? null;
          anchorOffsetPx = anchor.offsetPx;
        }
      }
    }
    return {
      wasPinnedToBottom: pinned,
      anchorRowKey,
      anchorOffsetPx,
      distanceFromBottomPx: !pinned && el
        ? Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
        : null,
      lastSeenRowKey: keys.length ? keys[keys.length - 1]! : null,
      savedAtMs: Date.now(),
    };
  }, [measuredRowStartOffsets]);

  // Keep a committed snapshot for each view (scrolling also snapshots from
  // handleScroll, which commits no render of its own). Passive cleanup runs after the
  // shared list has already rendered the next view, so reading live refs there
  // would save the child transcript under the parent's key. Skip until restore
  // has settled so a key switch cannot store the previous view's scrollTop
  // under the next key, and while it is still correcting so a half-landed
  // position never replaces the one being restored.
  useLayoutEffect(() => {
    if (!resolvedScrollMemoryKey || !scrollRestoreSettledRef.current || scrollRestoreActiveRef.current) return;
    const el = scrollRef.current;
    // A reader following the tail is saved as "pinned", which reads nothing
    // from the DOM. Reading scrollTop here forced a layout on every streamed
    // row-height tick, before the bottom pin moved the view again.
    const scrollTopAtExit = stickToBottomRef.current
      ? lastScrollTopRef.current
      : (el?.scrollTop ?? lastScrollTopRef.current);
    rememberBoundedChatScrollMemory(
      scrollMemorySnapshotByKeyRef.current,
      resolvedScrollMemoryKey,
      captureScrollMemory(groupedRowKeys, stickToBottomRef.current, el, scrollTopAtExit),
    );
  }, [captureScrollMemory, groupedRowKeys, measurementTick, resolvedScrollMemoryKey, scrollTop, stickToBottom]);

  /**
   * Put the saved row back at its saved offset: by its DOM position when it is
   * mounted, by the height model when it is not (a virtualized window that has
   * not reached it yet; the next correction frame finds it mounted), and by the
   * saved distance from the bottom when the row is gone entirely.
   */
  const applyScrollRestore = useCallback((target: ScrollRestoreTarget): boolean => {
    const el = scrollRef.current;
    if (!el) return false;
    const keys = groupedRowKeysRef.current;
    let anchorKey = target.anchorRowKey;
    let offsetPx = target.anchorOffsetPx;
    let anchorIndex = anchorKey ? keys.indexOf(anchorKey) : -1;
    if (anchorIndex < 0 && anchorKey) {
      const drawnIndex = drawnRowKeyIndexRef.current.get(anchorKey);
      if (drawnIndex !== undefined) {
        anchorIndex = drawnIndex;
        anchorKey = keys[drawnIndex] ?? anchorKey;
        offsetPx = 0;
      }
    }
    let next: number | null = null;
    if (anchorKey && anchorIndex >= 0) {
      const domTop = readLaidOutChatRowTop(el, anchorKey);
      next = domTop !== null
        ? el.scrollTop + domTop + offsetPx
        // The SAME height model the list anchor and the minimap use — one shared
        // function, so they cannot disagree about where a row starts.
        : computeScrollTopForRow(anchorIndex, measuredRowStartOffsets(keys)) + offsetPx;
    } else if (target.distanceFromBottomPx != null) {
      next = el.scrollHeight - el.clientHeight - target.distanceFromBottomPx;
    }
    if (next === null) return false;
    const before = el.scrollTop;
    el.scrollTop = Math.max(0, next);
    if (el.scrollTop !== before) programmaticScrollTargetRef.current = el.scrollTop;
    lastScrollTopRef.current = el.scrollTop;
    setScrollTop(el.scrollTop);
    return true;
  }, [measuredRowStartOffsets]);

  /** The restore is over (landed, gave up, or the reader took over): let older history load again. */
  const finishScrollRestore = useCallback(() => {
    if (scrollRestoreCorrectionRafRef.current !== null) {
      cancelAnimationFrame(scrollRestoreCorrectionRafRef.current);
      scrollRestoreCorrectionRafRef.current = null;
    }
    pendingScrollRestoreRef.current = null;
    scrollRestoreSettledRef.current = true;
    if (!scrollRestoreActiveRef.current) return;
    scrollRestoreActiveRef.current = false;
    // The sentinel may have come into range while loading was held back, and
    // it only reports changes; ask once, as an automatic request.
    const el = scrollRef.current;
    if (el) maybeRequestOlderHistory(el.scrollTop, "auto");
  }, [maybeRequestOlderHistory]);

  /**
   * Re-apply the restore every frame until the position holds for two frames
   * in a row: rows mount, measure, and highlight after the first pass, and each
   * of those can move the row being restored.
   */
  const startScrollRestoreCorrection = useCallback(() => {
    if (scrollRestoreCorrectionRafRef.current !== null) {
      cancelAnimationFrame(scrollRestoreCorrectionRafRef.current);
    }
    let frames = 0;
    let stableFrames = 0;
    const run = () => {
      scrollRestoreCorrectionRafRef.current = null;
      const target = pendingScrollRestoreRef.current;
      const el = scrollRef.current;
      if (!target || !el) {
        finishScrollRestore();
        return;
      }
      const before = el.scrollTop;
      applyScrollRestore(target);
      stableFrames = movedByAPixel(before, el.scrollTop) ? 0 : stableFrames + 1;
      frames += 1;
      if (stableFrames >= SCROLL_RESTORE_STABLE_FRAMES || frames >= SCROLL_RESTORE_MAX_CORRECTION_FRAMES) {
        finishScrollRestore();
        return;
      }
      scrollRestoreCorrectionRafRef.current = requestAnimationFrame(run);
    };
    scrollRestoreCorrectionRafRef.current = requestAnimationFrame(run);
  }, [applyScrollRestore, finishScrollRestore]);

  /** Wheel, touch, press, or a scroll key: the reader is driving now. */
  const noteReaderScrollIntent = useCallback(() => {
    lastReaderScrollAtRef.current = performance.now();
    autoOlderLoadsSinceUserScrollRef.current = 0;
    walkOlderLoadsSinceUserScrollRef.current = 0;
    if (scrollRestoreActiveRef.current) finishScrollRestore();
  }, [finishScrollRestore]);

  /** Opens the closed fold hiding a restore anchor, once per view; true while that is pending. */
  const revealScrollRestoreAnchor = useCallback((anchorRowKey: string): boolean => {
    if (groupedRowKeysRef.current.includes(anchorRowKey)) return false;
    if (scrollRestoreRevealRequestedRef.current) return false;
    scrollRestoreRevealRequestedRef.current = true;
    return revealTurnFoldRow(anchorRowKey);
  }, [revealTurnFoldRow]);

  useLayoutEffect(() => {
    if (scrollRestoreSettledRef.current) return;
    const memory = restoredScrollMemoryRef.current;
    if (!memory || !needsScrollRestore(memory)) {
      scrollRestoreSettledRef.current = true;
      scrollRestoreActiveRef.current = false;
    } else if (containerHeight <= 0 || groupedRowKeys.length === 0) {
      return;
    } else if (memory.anchorRowKey && revealScrollRestoreAnchor(memory.anchorRowKey)) {
      // The turn finished (and folded) while the reader was away: open the
      // fold holding the row they left on and restore on the next commit, once
      // its rows exist, to the exact row and offset.
      return;
    } else {
      scrollRestoreSettledRef.current = true;
      const target: ScrollRestoreTarget = {
        anchorRowKey: memory.anchorRowKey,
        anchorOffsetPx: memory.anchorOffsetPx,
        distanceFromBottomPx: memory.distanceFromBottomPx ?? null,
      };
      if (applyScrollRestore(target)) {
        pendingScrollRestoreRef.current = target;
        startScrollRestoreCorrection();
      } else {
        finishScrollRestore();
      }
    }
    if (!resolvedScrollMemoryKey || scrollRestoreActiveRef.current) return;
    const el = scrollRef.current;
    const scrollTopAtExit = el?.scrollTop ?? lastScrollTopRef.current;
    rememberBoundedChatScrollMemory(
      scrollMemorySnapshotByKeyRef.current,
      resolvedScrollMemoryKey,
      captureScrollMemory(groupedRowKeys, stickToBottomRef.current, el, scrollTopAtExit),
    );
  }, [
    applyScrollRestore,
    captureScrollMemory,
    containerHeight,
    finishScrollRestore,
    groupedRowKeys,
    resolvedScrollMemoryKey,
    revealScrollRestoreAnchor,
    startScrollRestoreCorrection,
  ]);

  // Promote the latest committed snapshot when the view changes or unmounts.
  // The layout effect above always seeds the active key before this cleanup
  // runs, so cleanup never needs to read refs that may now belong to another
  // nested transcript.
  useEffect(() => {
    if (!resolvedScrollMemoryKey) return;
    const memorySessionId = resolvedScrollMemoryKey;
    const snapshots = scrollMemorySnapshotByKeyRef.current;
    return () => {
      const memory = snapshots.get(memorySessionId);
      if (memory) rememberChatScrollMemory(memorySessionId, memory);
    };
  }, [resolvedScrollMemoryKey]);

  const handleScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    const previousScrollTop = lastScrollTopRef.current;
    // Ref write, not state: the per-chat scroll memory is snapshotted at unmount
    // so following the scroll costs zero renders.
    lastScrollTopRef.current = target.scrollTop;
    liveScrollTopRef.current = target.scrollTop;
    // Absorb scroll events produced by our own programmatic scroll-to-bottom
    // writes so we never flip sticky state based on them — only the user's
    // own gesture (wheel / trackpad / keyboard) should break auto-follow.
    const programmaticTarget = programmaticScrollTargetRef.current;
    if (shouldAbsorbProgrammaticScrollEvent({
      scrollTop: target.scrollTop,
      programmaticTarget,
    })) {
      programmaticScrollTargetRef.current = null;
      lastScrollClientHeightRef.current = target.clientHeight;
      commitPinnedScrollTop(target.scrollTop);
      return;
    }
    programmaticScrollTargetRef.current = null;
    const nextClientHeight = target.clientHeight;
    const previousClientHeight = lastScrollClientHeightRef.current;
    lastScrollClientHeightRef.current = nextClientHeight;
    if (shouldKeepPinnedThroughViewportShrink({
      wasStuckToBottom: stickToBottomRef.current,
      previousClientHeight,
      nextClientHeight,
    })) {
      pinScrollToBottomNow(target);
      scrollToBottomSoon(2);
      return;
    }
    const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
    // Wider threshold (~1 row of assistant text) so a small wheel nudge
    // while the turn is streaming actually breaks free instead of snapping
    // straight back to the bottom.
    const scrolledDown = target.scrollTop > previousScrollTop + 0.5;
    const scrollUpAt = userScrollUpAtRef.current;
    const repinHeld = scrollUpAt != null && performance.now() - scrollUpAt < USER_SCROLL_UP_REPIN_HOLD_MS;
    const stickToBottomBefore = stickToBottomRef.current;
    // The end of a window with newer history below is not the tail: page on.
    const nextStick = !hasNewerHistoryRef.current && shouldStickToBottomAfterScroll({
      distanceFromBottom,
      wasStuckToBottom: stickToBottomBefore,
      scrolledDown,
      repinHeld,
    });
    if (hasNewerHistoryRef.current && scrolledDown) maybeRequestNewerHistory(target);
    if (nextStick !== stickToBottomRef.current) {
      stickToBottomRef.current = nextStick;
      setStickToBottom(nextStick);
      // Re-sticking means everything is caught up, so the "N new" baseline goes
      // away; detaching starts a fresh one.
      if (nextStick) {
        logRendererDebugEvent("renderer.chat.scroll.repin", {
          sessionId: sessionId ?? null,
          direction: scrolledDown ? "down" : "none",
          deltaPx: Math.round(target.scrollTop - previousScrollTop),
          distanceFromBottomPx: Math.round(distanceFromBottom),
          msSinceScrollUp: scrollUpAt == null ? null : Math.round(performance.now() - scrollUpAt),
        });
        setDetachAnchorRowKey(null);
        onReturnToLatest?.();
      } else {
        markDetachAnchor();
      }
    }
    // Plain scrolling inside the mounted window changes nothing React draws, so
    // it commits no render: only a change of the mounted rows or the active
    // minimap tick does, plus one exact commit once the scroll settles (the
    // scroll memory and anything else reading `scrollTop` see where it ended).
    const commitKey = scrollCommitKeyRef.current;
    if (
      nextStick !== stickToBottomBefore
      || !commitKey
      || commitKey(target.scrollTop) !== renderedScrollKeyRef.current
    ) {
      setScrollTop(target.scrollTop);
    }
    if (scrollSettleTimerRef.current) clearTimeout(scrollSettleTimerRef.current);
    scrollSettleTimerRef.current = setTimeout(() => {
      scrollSettleTimerRef.current = null;
      setScrollTop(lastScrollTopRef.current);
    }, SCROLL_SETTLE_COMMIT_MS);
    // The scroll memory follows the reader here rather than on a commit: this
    // scroll may never render, and a chat switch can land before the settle
    // commit. Same guards as the commit-time snapshot below.
    const memoryKey = resolvedScrollMemoryKeyRef.current;
    if (memoryKey && scrollRestoreSettledRef.current && !scrollRestoreActiveRef.current) {
      rememberBoundedChatScrollMemory(
        scrollMemorySnapshotByKeyRef.current,
        memoryKey,
        captureScrollMemory(groupedRowKeysRef.current, stickToBottomRef.current, target, target.scrollTop),
      );
    }
    // A scroll we did not author is the reader moving: automatic older pages
    // get their one chained page back.
    lastReaderScrollAtRef.current = performance.now();
    autoOlderLoadsSinceUserScrollRef.current = 0;
    walkOlderLoadsSinceUserScrollRef.current = 0;
    // A scrollbar drag upward (wheel, keys and touch arm through the scroll direction).
    if (readerPointerHeldRef.current && target.scrollTop < previousScrollTop - 0.5) armOlderHistoryBackfill();
    maybeRequestOlderHistory(target.scrollTop, "reader");
  }, [armOlderHistoryBackfill, captureScrollMemory, commitPinnedScrollTop, markDetachAnchor, maybeRequestNewerHistory, maybeRequestOlderHistory, onReturnToLatest, pinScrollToBottomNow, scrollToBottomSoon, sessionId]);

  /** The reader scrolled up (true) or down (false): starts or ends the re-pin hold. */
  const noteReaderScrollDirection = useCallback((up: boolean) => {
    userScrollUpAtRef.current = up ? performance.now() : null;
    // Reading down on their own: the reader's pages, not find's fill, load
    // what is below.
    if (!up) newerFillArmedRef.current = false;
    if (up) {
      releaseBottomStickinessForUserScroll();
      armOlderHistoryBackfill();
      // At the very top an upward wheel, key or swipe scrolls nothing, so no
      // scroll event asks for the next page (a walk that stopped there would
      // wait for a scroll down and up again). The last scroll position, not a
      // layout read: elsewhere this costs one compare.
      if (lastScrollTopRef.current <= 1) maybeRequestOlderHistory(lastScrollTopRef.current, "reader");
    }
  }, [armOlderHistoryBackfill, maybeRequestOlderHistory, releaseBottomStickinessForUserScroll]);

  const handleWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    noteReaderScrollIntent();
    if (event.deltaY < 0) noteReaderScrollDirection(true);
    else if (event.deltaY > 0) noteReaderScrollDirection(false);
  }, [noteReaderScrollDirection, noteReaderScrollIntent]);

  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    noteReaderScrollIntent();
    touchHeldRef.current = true;
    lastTouchYRef.current = event.touches[0]?.clientY ?? null;
  }, [noteReaderScrollIntent]);

  // A press (scrollbar drag included) or a scroll key is the reader taking
  // over: an in-flight scroll restore must not pull the view back afterwards.
  const handlePointerDown = useCallback(() => {
    noteReaderScrollIntent();
    readerPointerHeldRef.current = true;
    const release = () => {
      readerPointerHeldRef.current = false;
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
  }, [noteReaderScrollIntent]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!SCROLL_KEYS.has(event.key)) return;
    noteReaderScrollIntent();
    noteReaderScrollDirection(isScrollUpKey(event));
  }, [noteReaderScrollDirection, noteReaderScrollIntent]);

  const handleTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const nextY = event.touches[0]?.clientY ?? null;
    const previousY = lastTouchYRef.current;
    if (nextY != null && previousY != null) {
      if (nextY - previousY > TOUCH_SCROLL_DEADBAND_PX) noteReaderScrollDirection(true);
      else if (previousY - nextY > TOUCH_SCROLL_DEADBAND_PX) noteReaderScrollDirection(false);
    }
    lastTouchYRef.current = nextY;
  }, [noteReaderScrollDirection]);

  const handleTouchEnd = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    lastTouchYRef.current = null;
    touchHeldRef.current = event.touches.length > 0;
    // A fling keeps scrolling after the finger lifts; those scroll events keep the hold.
    lastReaderScrollAtRef.current = performance.now();
  }, []);

  const jumpToLatest = useCallback(() => {
    userScrollUpAtRef.current = null;
    stickToBottomRef.current = true;
    setStickToBottom(true);
    setDetachAnchorRowKey(null);
    onReturnToLatest?.();
    scrollToBottomSoon();
  }, [onReturnToLatest, scrollToBottomSoon]);

  // How much arrived after bottom-follow broke, on the logical row order so a
  // turn folding the anchor row away neither zeroes nor inflates it. Fails
  // quiet (0) when the anchor row was re-grouped away, so the pill degrades to
  // its plain label.
  const newRowsSinceDetach = useMemo(
    () => countVisibleRowsAppendedSince({
      visibleKeys: groupedRowKeys,
      logicalKeys: presentedRowKeys,
      folds: turnFolds,
      anchorKey: detachAnchorRowKey,
    }),
    [groupedRowKeys, presentedRowKeys, turnFolds, detachAnchorRowKey],
  );

  const groupedRowIndexByKey = useMemo(() => buildDrawnRowKeyIndex(groupedRows), [groupedRows]);
  // Collected on the unfolded rows so a closed fold never drops an item (or a
  // reply preview) from the rail, then placed on the drawn rows: an item hidden
  // in a closed fold sits on the fold row and its jump opens the fold.
  const minimapSourceEntries = useMemo(
    () => placeMinimapEntriesOnVisibleRows(
      collectUserMessageMinimapSourceEntries(presentedRows, {
        includeCodexExtras: sessionProvider === "codex",
      }),
      groupedRowIndexByKey,
      foldIdByHiddenRowKey,
    ),
    [foldIdByHiddenRowKey, groupedRowIndexByKey, presentedRows, sessionProvider],
  );

  const promptHistoryFocusIndex = useMemo(() => {
    if (!scrollToPromptHistoryRequest?.eventKey) return null;
    const row = presentedRows.find((candidate) => (
      candidate.event.type === "user_message"
      && promptHistoryEventKey({ timestamp: candidate.timestamp, event: candidate.event }) === scrollToPromptHistoryRequest.eventKey
    ));
    if (!row) return null;
    const minimapIndex = minimapSourceEntries.findIndex((entry) => entry.rowKey === row.key && entry.kind !== "queued");
    return minimapIndex >= 0 ? minimapIndex : null;
  }, [presentedRows, minimapSourceEntries, scrollToPromptHistoryRequest]);

  // Keep the active user ordinal independent of queued annotations and the
  // visible 50-entry rail window; ChatUserMinimap maps it to the current entry.
  // Same position the virtual window drew from, so the rail and the rows agree.
  const activeFullUserOrdinal = useMemo(
    () => computeActiveFullUserOrdinal(windowScrollTop, minimapSourceEntries, rowStartOffsets),
    [windowScrollTop, minimapSourceEntries, rowStartOffsets],
  );
  // What a scroll to `top` would draw differently: the mounted rows and the
  // active tick. handleScroll commits a render only when this moves off what
  // this render drew (the same three values, already computed above).
  const windowFollowsScroll = shouldVirtualize && !stickToBottom;
  scrollCommitKeyRef.current = (top: number): string => {
    const win = windowFollowsScroll
      ? calculateVirtualWindowFromOffsets({ offsets: rowStartOffsets, scrollTop: top, containerHeight, rowHeight })
      : null;
    const ordinal = computeActiveFullUserOrdinal(top, minimapSourceEntries, rowStartOffsets);
    return scrollCommitKeyOf(win?.startIndex ?? -1, win?.endIndex ?? -1, ordinal);
  };
  renderedScrollKeyRef.current = scrollCommitKeyOf(
    windowFollowsScroll ? startIndex : -1,
    windowFollowsScroll ? endIndex : -1,
    activeFullUserOrdinal,
  );

  const jumpToRowFromMinimap = useCallback(
    (rowIndex: number, entry?: ChatUserMinimapSourceEntry) => {
      // Hidden in a closed fold: open it, then land on the row itself.
      if (entry?.foldId) {
        scrollToRowKey(entry.rowKey);
        return;
      }
      const el = scrollRef.current;
      if (!el) return;
      const offsets = computeRowStartOffsets(groupedRows.length, rowHeight, timelineRowGapPx);
      const targetTop = computeScrollTopForRow(rowIndex, offsets);
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const clamped = Math.max(0, Math.min(maxScroll, targetTop));
      stickToBottomRef.current = false;
      setStickToBottom(false);
      const before = el.scrollTop;
      el.scrollTop = clamped;
      if (el.scrollTop !== before) {
        programmaticScrollTargetRef.current = el.scrollTop;
      }
      setScrollTop(el.scrollTop);
    },
    [groupedRows, rowHeight, scrollToRowKey, timelineRowGapPx],
  );

  // Rows get stable handles for these two: both are rebuilt whenever a row is
  // added (they close over the row keys), and a new identity re-rendered every
  // mounted row on each streamed item. The call still reaches the latest one.
  const rowMeasure = useLatestCallback(handleMeasure);
  const rowScrollToRowKey = useLatestCallback(scrollToRowKey);

  /** Renders a single row with turn-divider logic. Used by both paths. */
  const turnEndFoldByRowKeyRef = useRef(new Map<string, { foldId: string; open: boolean }>());
  const turnEndWakeChainByRowKeyRef = useRef(new Map<string, { chainId: string; checkCount: number; open: boolean }>());
  const renderRow = useCallback((envelope: TranscriptGroupedEnvelope, index: number, virtualized: boolean) => {
    const currentTurn = getGroupedTurnId(envelope);
    // Turn dividers render at the END of a turn (the `done` row) for every
    // runtime; the old start-of-turn boundary divider is disabled.
    const showTurnDivider = false;
    const turnDividerLabel: string | null = null;
    // A fold row reads the same per-turn facts as its turn's `done` row.
    const foldEvent = envelope.event.type === "turn_fold" ? envelope.event : null;
    const turnEndKey = envelope.event.type === "done" ? envelope.key : (foldEvent?.turnEndKey ?? null);
    const compactOnlyTurn = envelope.event.type === "done" && envelope.event.turnId != null && compactOnlyTurnIds.has(envelope.event.turnId);
    const turnEndDurationMs = turnEndKey
      ? (turnEndDurationByRowKey.get(turnEndKey) ?? null)
      : undefined;
    const turnToolEntries = turnEndKey
      ? (transcriptToolActivity.byDoneRowKey.get(turnEndKey) ?? EMPTY_WORK_LOG_ENTRIES)
      : undefined;
    const turnFileEntries = turnEndKey
      ? (transcriptToolActivity.fileEntriesByDoneRowKey.get(turnEndKey) ?? EMPTY_WORK_LOG_ENTRIES)
      : undefined;
    const turnFoldOpen = foldEvent
      ? openTurnFolds.has(foldEvent.foldId)
      : envelope.event.type === "wake_chain" ? openTurnFolds.has(envelope.event.chainId) : false;
    const turnWorkInFold = envelope.event.type === "done" && foldedTurnEndKeys.has(envelope.key);
    // A fold row counts the same proof as its turn's `done` row.
    const turnProof = turnEndKey ? turnProofByRowKey.get(turnEndKey) : undefined;
    const turnScheduledWork = envelope.event.type === "done"
      ? scheduledWorkByTurnEndKey.get(envelope.key)
      : undefined;
    const turnEndFoldId = envelope.event.type === "done" ? wakeTurnFoldIdByTurnEndKey.get(envelope.key) : undefined;
    // Rows are memoized; a fresh object here re-rendered every mounted turn
    // end on each streamed event. Same values keep the previous object.
    const turnEndFold = turnEndFoldId
      ? stableRowProp(turnEndFoldByRowKeyRef.current, envelope.key, { foldId: turnEndFoldId, open: openTurnFolds.has(turnEndFoldId) })
      : null;
    const anchoredChain = envelope.event.type === "done" ? wakeChainByAnchorKey.get(envelope.key) : undefined;
    const turnEndWakeChain = anchoredChain
      ? stableRowProp(turnEndWakeChainByRowKeyRef.current, envelope.key, { chainId: anchoredChain.chainId, checkCount: anchoredChain.checkCount, open: openTurnFolds.has(anchoredChain.chainId) })
      : null;
    const inlineProof = inlineProofByRowKey.get(envelope.key);
    const sourcesTurnId = envelope.event.type === "done" ? envelope.event.turnId : foldEvent?.turnId;
    const turnSources = sourcesTurnId ? turnSourcesByTurnId.get(sourcesTurnId) : undefined;
    const turnModel = currentTurn
      ? (turnModelState.map.get(currentTurn) ?? null)
      : turnModelState.lastModel;

    // A turn that moved HEAD emits its own checkpoint-backed `turn_diff_summary`
    // row; the done divider's entry-derived fallback stands down for it so the
    // turn never shows two "files changed" summaries.
    const hasCheckpointDiffSummary = (envelope.event.type === "done" || foldEvent != null)
      && currentTurn != null
      && checkpointDiffTurnIds.has(currentTurn);

    const rowTurnActive = Boolean(currentTurn && activeTurnId && currentTurn === activeTurnId) && !sessionEnded;
    const anchored = envelope.key === anchoredRowKey;
    const assistantTurnCopyText = envelope.event.type === "done" && envelope.event.turnId
      ? assistantTurnCopyByTurnId.get(envelope.event.turnId)?.text ?? null
      : null;
    const interimText = interimTextRowKeys.has(envelope.key);
    const turnEndText = turnEndTextRowKeys.has(envelope.key);
    const showForkHistoryDivider = envelope.key === forkHistoryDividerRowKey;
    // Only a thought row, and a message the assistant reacted to, draw its name. Handing it to every row
    // re-rendered the whole transcript when it changed, and a switch to a chat
    // on another model changes it one render after the rows mount.
    const rowAssistantLabel = envelope.event.type === "reasoning"
      || (envelope.event.type === "user_message" && envelope.event.metadata?.ctoReaction)
      ? assistantLabel
      : undefined;
    const showReplyTo = replyToShownRowKeys.has(envelope.key);
    const replyToLoading = Boolean(showReplyTo && replyToJumpPending?.sourceRowKey === envelope.key);
    const replyToUnavailable = Boolean(showReplyTo && replyToUnavailableRowKey === envelope.key);
    const suppressedTrackedSessionIds = ctoTurnTrackedSpawns?.suppressedSessionIdsByRowKey.get(envelope.key);
    const trackedSpawnsBySessionId = ctoTurnTrackedSpawns?.trackedByRowKey.get(envelope.key);
    const foldedMessageOutcome = ctoStallNudgeOutcomes?.get(envelope.key) ?? null;

    if (virtualized) {
      return (
        <MeasuredEventRow
          key={envelope.key}
          rowKey={envelope.key}
          onMeasure={rowMeasure}
          envelope={envelope}
          showTurnDivider={Boolean(showTurnDivider)}
          turnDividerLabel={turnDividerLabel}
          showForkHistoryDivider={showForkHistoryDivider}
          turnModel={turnModel}
          turnEndDurationMs={turnEndDurationMs}
          turnToolEntries={turnToolEntries}
          turnProof={turnProof}
          turnScheduledWork={turnScheduledWork}
          turnEndFold={turnEndFold}
          turnEndWakeChain={turnEndWakeChain}
          turnSources={turnSources}
          onOpenTurnSources={onOpenTurnSources}
          onForkFromTurn={onForkFromTurn}
          inlineProof={inlineProof}
          onOpenProofDrawer={onOpenProofDrawer}
          onApproval={handleApproval}
          onQuietTurnRecovery={onQuietTurnRecovery}
          onRecoverContinuity={onRecoverContinuity}
          isScoutContinuity={isScoutContinuity}
          onRetryProviderFailure={onRetryProviderFailure}
          onRetryCompaction={onRetryCompaction}
          latestCompactionKey={latestCompactionKey}
          onChooseProviderFailureModel={onChooseProviderFailureModel}
          onRunUnprocessedMessage={onRunUnprocessedMessage}
          onEditUnprocessedMessage={onEditUnprocessedMessage}
          onDismissUnprocessedMessage={onDismissUnprocessedMessage}
          onReactToMessage={onReactToMessage}
          onOpenReactionMenu={onReactToMessage ? handleOpenReactionMenu : undefined}
          showReplyTo={showReplyTo}
          onJumpToReplyTarget={showReplyTo ? handleJumpToReplyTarget : undefined}
          replyToLoading={replyToLoading}
          replyToUnavailable={replyToUnavailable}
          suppressedTrackedSessionIds={suppressedTrackedSessionIds}
          trackedSpawnsBySessionId={trackedSpawnsBySessionId}
          foldedMessageOutcome={foldedMessageOutcome}
          surfaceMode={surfaceMode}
          surfaceProfile={surfaceProfile}
          assistantLabel={rowAssistantLabel}
          sessionProvider={sessionProvider}
          resolveSpawnedChatProvider={resolveSpawnedChatProvider}
          turnActive={rowTurnActive}
          sessionTurnActive={sessionTurnActive}
          sessionEnded={sessionEnded}
          usageLimitResumeActive={usageLimitResumeActive}
          usageLimitResumeTurnId={usageLimitResumeTurnId}
          usageLimitResumeResetAtMs={usageLimitResumeResetAtMs}
          onOpenWorkspacePath={openWorkspacePath}
          onNavigateSuggestion={handleNavigateSuggestion}
          onReviewChanges={handleReviewChanges}
          turnFileEntries={turnFileEntries}
          hasCheckpointDiffSummary={hasCheckpointDiffSummary}
          onInsertDraft={onInsertDraft}
          onRevealChatTerminal={onRevealChatTerminal}
          onRewindFiles={onRewindFiles}
          turnDiffSummaries={turnDiffSummaries}
          respondingApprovalIds={respondingApprovalIds}
          pendingApprovalIds={pendingApprovalIds}
          resolvedInputStates={resolvedInputStates}
          resolvedInputAnswers={resolvedInputAnswers}
          laneId={laneId}
          sessionId={sessionId}
          runtimeName={runtimeName}
          jiraIssueSnapshotsById={jiraIssueSnapshotsById}
          runtimePin={runtimePin}
          anchored={anchored}
          onScrollToRowKey={rowScrollToRowKey}
          assistantTurnCopyText={assistantTurnCopyText}
          interimText={interimText}
          turnEndText={turnEndText}
          staleInterruptReceipts={staleInterruptReceipts}
          onCancelQueuedMessage={onCancelQueuedMessage}
          onRestoreCancelledQueue={onRestoreCancelledQueue}
          settledQueueRecoveryIds={settledQueueRecoveryIds}
          sentSubagentAnswers={sentSubagentAnswers}
          onStopSubagent={onStopSubagent}
          pacedTextReveal={envelope.key === pacedTextRowKey}
          liveThinking={envelope.key === liveThinkingDrawnKey}
          compactOnlyTurn={compactOnlyTurn}
          turnFoldOpen={turnFoldOpen}
          onToggleTurnFold={toggleTurnFold}
          turnWorkInFold={turnWorkInFold}
        />
      );
    }

    return (
      <EventRow
        key={envelope.key}
        envelope={envelope}
        showTurnDivider={Boolean(showTurnDivider)}
        turnDividerLabel={turnDividerLabel}
        showForkHistoryDivider={showForkHistoryDivider}
        turnModel={turnModel}
        turnEndDurationMs={turnEndDurationMs}
        turnToolEntries={turnToolEntries}
        turnProof={turnProof}
        turnScheduledWork={turnScheduledWork}
        turnEndFold={turnEndFold}
        turnEndWakeChain={turnEndWakeChain}
        turnSources={turnSources}
        onOpenTurnSources={onOpenTurnSources}
        onForkFromTurn={onForkFromTurn}
        inlineProof={inlineProof}
        onOpenProofDrawer={onOpenProofDrawer}
        onApproval={handleApproval}
        onQuietTurnRecovery={onQuietTurnRecovery}
        onRecoverContinuity={onRecoverContinuity}
        isScoutContinuity={isScoutContinuity}
        onRetryProviderFailure={onRetryProviderFailure}
        onRetryCompaction={onRetryCompaction}
        latestCompactionKey={latestCompactionKey}
        onChooseProviderFailureModel={onChooseProviderFailureModel}
        onRunUnprocessedMessage={onRunUnprocessedMessage}
        onEditUnprocessedMessage={onEditUnprocessedMessage}
        onDismissUnprocessedMessage={onDismissUnprocessedMessage}
        onReactToMessage={onReactToMessage}
        onOpenReactionMenu={onReactToMessage ? handleOpenReactionMenu : undefined}
        showReplyTo={showReplyTo}
        onJumpToReplyTarget={showReplyTo ? handleJumpToReplyTarget : undefined}
        replyToLoading={replyToLoading}
        replyToUnavailable={replyToUnavailable}
        suppressedTrackedSessionIds={suppressedTrackedSessionIds}
        trackedSpawnsBySessionId={trackedSpawnsBySessionId}
        foldedMessageOutcome={foldedMessageOutcome}
        surfaceMode={surfaceMode}
        surfaceProfile={surfaceProfile}
        assistantLabel={rowAssistantLabel}
        sessionProvider={sessionProvider}
        resolveSpawnedChatProvider={resolveSpawnedChatProvider}
        turnActive={rowTurnActive}
        sessionTurnActive={sessionTurnActive}
        sessionEnded={sessionEnded}
        usageLimitResumeActive={usageLimitResumeActive}
        usageLimitResumeTurnId={usageLimitResumeTurnId}
        usageLimitResumeResetAtMs={usageLimitResumeResetAtMs}
        onOpenWorkspacePath={openWorkspacePath}
        onNavigateSuggestion={handleNavigateSuggestion}
        onReviewChanges={handleReviewChanges}
        turnFileEntries={turnFileEntries}
        hasCheckpointDiffSummary={hasCheckpointDiffSummary}
        onInsertDraft={onInsertDraft}
        onRevealChatTerminal={onRevealChatTerminal}
        onRewindFiles={onRewindFiles}
        turnDiffSummaries={turnDiffSummaries}
        respondingApprovalIds={respondingApprovalIds}
        pendingApprovalIds={pendingApprovalIds}
        resolvedInputStates={resolvedInputStates}
        resolvedInputAnswers={resolvedInputAnswers}
        laneId={laneId}
        sessionId={sessionId}
        runtimeName={runtimeName}
        jiraIssueSnapshotsById={jiraIssueSnapshotsById}
        runtimePin={runtimePin}
        anchored={anchored}
        onScrollToRowKey={rowScrollToRowKey}
        assistantTurnCopyText={assistantTurnCopyText}
        interimText={interimText}
        turnEndText={turnEndText}
        staleInterruptReceipts={staleInterruptReceipts}
        onCancelQueuedMessage={onCancelQueuedMessage}
        onRestoreCancelledQueue={onRestoreCancelledQueue}
        settledQueueRecoveryIds={settledQueueRecoveryIds}
        sentSubagentAnswers={sentSubagentAnswers}
        onStopSubagent={onStopSubagent}
        pacedTextReveal={envelope.key === pacedTextRowKey}
        liveThinking={envelope.key === liveThinkingDrawnKey}
        compactOnlyTurn={compactOnlyTurn}
        turnFoldOpen={turnFoldOpen}
        onToggleTurnFold={toggleTurnFold}
        turnWorkInFold={turnWorkInFold}
      />
    );
  }, [activeTurnId, foldedTurnEndKeys, openTurnFolds, toggleTurnFold, anchoredRowKey, assistantLabel, assistantTurnCopyByTurnId, interimTextRowKeys, turnEndTextRowKeys, checkpointDiffTurnIds, surfaceMode, surfaceProfile, turnModelState, handleApproval, rowMeasure, openWorkspacePath, handleNavigateSuggestion, handleReviewChanges, onQuietTurnRecovery, onRecoverContinuity, isScoutContinuity, onRetryProviderFailure, onChooseProviderFailureModel, onRunUnprocessedMessage, onEditUnprocessedMessage, onDismissUnprocessedMessage, onReactToMessage, handleOpenReactionMenu, handleJumpToReplyTarget, replyToShownRowKeys, replyToJumpPending, replyToUnavailableRowKey, ctoTurnTrackedSpawns, ctoStallNudgeOutcomes, onInsertDraft, onRevealChatTerminal, onRewindFiles, turnDiffSummaries, respondingApprovalIds, pendingApprovalIds, resolvedInputStates, resolvedInputAnswers, laneId, sessionId, sessionProvider, resolveSpawnedChatProvider, sessionTurnActive, sessionEnded, usageLimitResumeActive, usageLimitResumeTurnId, usageLimitResumeResetAtMs, runtimeName, runtimePin, jiraIssueSnapshotsById, rowScrollToRowKey, forkHistoryDividerRowKey, staleInterruptReceipts, settledQueueRecoveryIds, sentSubagentAnswers, onCancelQueuedMessage, onRestoreCancelledQueue, onStopSubagent, transcriptToolActivity, turnEndDurationByRowKey, turnProofByRowKey, scheduledWorkByTurnEndKey, wakeTurnFoldIdByTurnEndKey, wakeChainByAnchorKey, inlineProofByRowKey, onOpenProofDrawer, turnSourcesByTurnId, onOpenTurnSources, onForkFromTurn, pacedTextRowKey, liveThinkingDrawnKey, compactOnlyTurnIds]);

  // Compute the bottom spacer height for virtualized mode.
  const bottomSpacerHeight = useMemo(() => {
    if (!shouldVirtualize) return 0;
    let h = 0;
    for (let i = endIndex; i < groupedRows.length; i++) {
      h += rowHeight(i) + timelineRowGapPx;
    }
    // The trailing gap accounts for the space between the last rendered row
    // and the first unrendered row — keep it so the total content fills
    // totalHeight exactly (offsetTop already includes the gap before the
    // first rendered row via the offsets array).
    return Math.max(0, h);
  }, [shouldVirtualize, endIndex, groupedRows.length, rowHeight, timelineRowGapPx]);

  const liveTurnIndicator = showStreamingIndicator && !sessionEnded && !(activeTurnId && compactOnlyTurnIds.has(activeTurnId));
  // The same indicator element, so a live turn that follows the wake takes it
  // over in place instead of a second one fading in.
  const wakingIndicator = !liveTurnIndicator && !sessionEnded && wakingSinceMs != null;
  // Each line says what the send waits for now: the computer to wake, then
  // the agent to start (or to download), then what the turn does.
  const workingActivity = wakingIndicator
    ? agentSetupWait ?? wakingLabel ?? "Waking the computer…"
    : activeProviderRetryActivity || agentSetupWait || resolveWorkingIndicatorLabel(
      latestActivity?.activity ?? null,
      transcriptToolActivity.activeFileEntries,
      transcriptToolActivity.activeEntries,
      latestActivity?.showDetail ? latestActivity.detail : null,
    );
  const workingActivityKind = resolveWorkingIndicatorKind(
    latestActivity?.activity ?? null,
    wakingIndicator ? EMPTY_WORK_LOG_ENTRIES : transcriptToolActivity.activeEntries,
    { waking: wakingIndicator || Boolean(agentSetupWait), retrying: Boolean(activeProviderRetryActivity) },
  );
  const streamingIndicator = liveTurnIndicator || wakingIndicator ? (
    <motion.div
      className="w-fit max-w-[var(--chat-content-width,52rem)] pt-3 pb-2"
      // Read when it mounts: shown with the chat it opened with, it does not fade in.
      initial={rowEntranceGate.opening ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12, ease: "easeOut" }}
    >
      {ctoSurface ? (
        <CtoWorkingLine
          activity={workingActivity}
          startedAt={wakingIndicator ? wakingSinceMs : activeTurnStartedAt}
          toolEntries={wakingIndicator ? EMPTY_WORK_LOG_ENTRIES : transcriptToolActivity.activeEntries}
          onNavigateSuggestion={handleNavigateSuggestion}
          onInsertDraft={onInsertDraft}
          onRevealChatTerminal={onRevealChatTerminal}
          sessionId={sessionId}
        />
      ) : (
        <WorkingIndicator
          activity={workingActivity}
          activityKind={workingActivityKind}
          startedAt={wakingIndicator ? wakingSinceMs : activeTurnStartedAt}
          toolEntries={wakingIndicator ? EMPTY_WORK_LOG_ENTRIES : transcriptToolActivity.activeEntries}
          replyWritesScene={activeTurnReplyWritesScene}
          onNavigateSuggestion={handleNavigateSuggestion}
          onInsertDraft={onInsertDraft}
          onRevealChatTerminal={onRevealChatTerminal}
          sessionId={sessionId}
        />
      )}
    </motion.div>
  ) : null;

  // End-of-turn dividers now render inline at each `done` row (DoneTurnDivider),
  // so there is no separate bottom divider.
  const turnDivider = null;
  const trailingProof = unanchoredProofArtifacts.length > 0 ? (
    <div className="w-full max-w-[var(--chat-content-width,52rem)]">
      <ChatProofCount
        count={unanchoredProofArtifacts.length}
        onOpen={onOpenProofDrawer
          ? () => onOpenProofDrawer(proofDrawerFocus("Latest proof", unanchoredProofArtifacts))
          : undefined}
      />
    </div>
  ) : null;

  // The end of a window detached from the tail: newer pages load here as the
  // reader nears it, like the older history slot at the top. The live rows
  // (stream, proof, turn divider) belong to the tail, not to this window, so
  // they wait for it.
  const newerHistorySlot = (
    <HistoryPagingSlot
      label="newer"
      loading={loadingNewerHistory}
      error={newerHistoryError}
      onRetry={onLoadNewerHistory}
    />
  );
  // Jump-to-latest is only meaningful while something streams below the
  // reader; a window detached from the tail always offers the way back to it.
  const showJumpToLatest = hasNewerHistory || (!stickToBottom && !sessionEnded);

  return (
    <ChipPrOpensInProjectContext.Provider value={ctoSurface || scoutTranscriptAround}>
    <ChatWorkspacePathProvider value={workspacePaths}>
    <ProofCitationProvider artifacts={proofArtifacts} allowLocalArtifactProtocol={allowLocalProofArtifactProtocol}>
    <SceneAnswerContext.Provider value={sceneAnswers}>
    <RowEntranceGateContext.Provider value={rowEntranceGate}>
    <div
      ref={listRootRef}
      data-chat-message-list-root=""
      data-ade-find-scope="chat-transcript"
      className={cn("relative h-full min-h-0 min-w-0 max-w-full overflow-hidden", className)}
    >
      {/* Direct child of the list root on purpose: the rail's `left-0` and all of
          its gutter maths assume the offset parent is the element whose width is
          `listWidthPx`. An intermediate max-width wrapper would silently shift
          the rail into the message column. Floating panes stay independent of
          this fixed transcript anchor. */}
      <ChatUserMinimap
        entries={minimapSourceEntries}
        activeIndex={activeFullUserOrdinal}
        onJumpToRow={jumpToRowFromMinimap}
        listWidthPx={listRootBoxPx.width}
        listHeightPx={listRootBoxPx.height}
        columnWidthPx={columnWidthPx}
        keyboardFocusIndex={promptHistoryFocusIndex}
        keyboardFocusRequestId={scrollToPromptHistoryRequest?.requestId ?? null}
        onReach={armOlderHistoryBackfill}
      />
      <div
        ref={scrollRef}
        className="ade-chat-timeline-pane h-full min-h-0 min-w-0 overflow-x-hidden overflow-y-auto pl-[length:var(--chat-timeline-pad-x)] pr-[length:var(--chat-timeline-pad-x)] pt-[length:var(--chat-timeline-pad-top)] pb-[length:var(--chat-timeline-pad-bottom)]"
        onScroll={handleScroll}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        <div ref={contentWrapperRef} className="relative mx-auto w-full min-w-0 max-w-[var(--chat-column,52rem)] overflow-visible">
          {hasOlderHistory ? (
            /* Older history backfills silently: the IntersectionObserver on this
               sentinel (and the underfill effect) page it in without ever asking
               the reader to do anything (a remote chat's walk to the rows above
               a trimmed window may show its note). Unmounts entirely once the
               head of the transcript is reached. */
            <HistoryPagingSlot
              label="earlier"
              loading={loadingOlderHistory}
              error={olderHistoryError}
              onRetry={onRetryOlderHistory}
              sentinelRef={olderHistorySentinelRef}
            />
          ) : null}
          {/* Proof with no following turn completion is a chronological tail
              row, not the old permanently pinned footer. */}
          {rows.length === 0 && !streamingIndicator && !trailingProof ? (
            transcriptPending || hasOlderHistory ? null : emptyTranscript
          ) : shouldVirtualize ? (
            /* ── Virtualized path: only render rows in / near the viewport ── */
            <div className="flex min-w-0 max-w-full flex-col gap-[length:var(--chat-row-gap)]">
              {/* A minimum, not a height: a mounted row that grew since this
                  render pushes what follows down instead of drawing over it.
                  Following the bottom, its rows sit at its end
                  (END_ALIGNED_VIRTUAL_BOX_STYLE). */}
              <div style={{ minHeight: totalHeight, position: "relative", ...(stickToBottom ? END_ALIGNED_VIRTUAL_BOX_STYLE : null) }}>
                {/* Top spacer pushes rendered rows to their correct scroll position */}
                <div style={{ height: offsetTop }} aria-hidden />
                <div className="flex flex-col gap-[length:var(--chat-row-gap)]">
                  {groupedRows.slice(startIndex, Math.min(endIndex, groupedRows.length)).map((envelope, i) =>
                    renderRow(envelope, startIndex + i, true)
                  )}
                </div>
                {/* Bottom spacer fills remaining scroll area */}
                <div style={{ height: bottomSpacerHeight }} aria-hidden />
              </div>
              {hasNewerHistory ? newerHistorySlot : trailingProof}
              {trailing}
              {hasNewerHistory ? null : (
                <>
                  {streamingIndicator}
                  {turnDivider}
                </>
              )}
            </div>
          ) : (
            /* ── Non-virtualized path: render all rows (small conversation) ── */
            <div className="flex min-w-0 max-w-full flex-col gap-[length:var(--chat-row-gap)]">
              {groupedRows.map((envelope, index) => renderRow(envelope, index, false))}
              {hasNewerHistory ? newerHistorySlot : trailingProof}
              {trailing}
              {hasNewerHistory ? null : (
                <>
                  {streamingIndicator}
                  {turnDivider}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {showJumpToLatest ? <ChatJumpToLatestPill newRows={newRowsSinceDetach} onJump={jumpToLatest} /> : null}
      <ChatFindLayer
        rootRef={listRootRef}
        contentRef={contentWrapperRef}
        scrollRef={scrollRef}
        source={findSource}
        sessionId={sessionId ?? null}
        revealRow={revealRowForFind}
        scrollContainerTo={scrollContainerTo}
      />
      {/* With comments on, the layer owns the selection toolbar (it adds "Comment"). */}
      {threadComments ? (
        <ThreadCommentLayer
          rootRef={listRootRef}
          contentRef={contentWrapperRef}
          scrollRef={scrollRef}
          sessionId={threadComments.sessionId}
          pin={threadComments.pin}
          comments={threadComments.comments}
          layoutVersion={`${groupedRows.length}:${shouldVirtualize ? `${startIndex}-${endIndex}` : "all"}`}
          onAddToChat={onInsertDraft}
          onAttachMedia={onAddAttachment}
          onCreateIssue={createIssueFromSelection}
          onReactSelection={onReactToMessage ? handleReactSelection : undefined}
        />
      ) : (
        <>
          <ThreadMediaActions rootRef={listRootRef} scrollRef={scrollRef} onAttach={onAddAttachment} />
          <AssistantOutputSelectionToolbar
            rootRef={listRootRef}
            onAddToChat={onInsertDraft}
            onCreateIssue={createIssueFromSelection}
            onReactSelection={onReactToMessage ? handleReactSelection : undefined}
          />
        </>
      )}
      {onReactToMessage ? (
        <ChatReactionContextMenu
          menu={reactionContextMenu}
          onClose={handleCloseReactionMenu}
          onReact={onReactToMessage}
          onAddToChat={onInsertDraft ? handleQuoteFromReactionMenu : undefined}
        />
      ) : null}
    </div>
    </RowEntranceGateContext.Provider>
    </SceneAnswerContext.Provider>
    </ProofCitationProvider>
    </ChatWorkspacePathProvider>
    </ChipPrOpensInProjectContext.Provider>
  );
}

// Memoized transcript boundary. Draft/composer keystrokes rerender the owning
// pane (AgentChatPane / PersonalChatsPage), but those callers pass referentially
// stable props (memoized events/state + useCallback'd row-facing handlers), so a
// draft-only update no longer commits the message list or its virtualized rows.
// The component still rerenders on real transcript/prop changes and on its own
// appStore subscriptions (density, runtime name).
export const AgentChatMessageList = React.memo(AgentChatMessageListMain);
AgentChatMessageList.displayName = "AgentChatMessageList";
