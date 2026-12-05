import { laneDisplayName, sessionLaneDisplayName } from "../../../shared/laneDisplayName";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { Archive, ArrowClockwise, CaretDown, CaretRight, CircleDashed, CircleNotch, Desktop, Funnel, Kanban, ListBullets, MagnifyingGlass, Moon, NotePencil, PushPin, Square, Terminal, Trash, UsersThree, WarningCircle, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { BranchIcon, LaneIcon } from "../ui/vcsIcons";
import { parentChatRowId } from "../../../shared/runtimeClientNames";
import type { LaneSummary, OpenProjectBinding, PrSummary, TerminalSessionSummary } from "../../../shared/types";
import { openConnectionsPanel } from "../../lib/connectionsPanel";
import { openLanePr, selectPrimaryLanePr } from "../../lib/lanePrBadge";
import { LanePrBadge } from "./LanePrBadge";
import type { SessionContextMenuLaneActions, SessionContextMenuOpenIn } from "./SessionContextMenu";
import { boundMachineLanePrs, laneHasAnyPr, lanePrsForMachine, NO_LANE_PRS, useLanePrsByLaneId } from "./useLanePrs";
import { useArchivedMissingLaneIds } from "./useArchivedMissingLanes";
import {
  canonicalInputFromSummary,
  effectiveSessionFilingBuckets,
  sessionNeedsYou,
  sessionStatusBucket,
  type SessionFilingBucket,
} from "../../lib/terminalAttention";
import { nextSnoozeDeadlineMs } from "../../lib/sessionSnooze";
import { selectActiveProjectRoot, useAppStore, useRootAppStore } from "../../state/appStore";
import { isSavedTerminalSession } from "../../state/cloudSavedTerminals";
import { foreignLaneKey, machineBlockedReason } from "../../state/laneMachineRouting";
import { firstRowPerMachine, reconnectingRowNote, sliceUpdatedAtMs, useCrossMachineFreshness } from "../../state/crossMachineLaneMemory";
import { machineIdForBinding, machineIdOfSlot } from "../../../shared/machineIdentity";
import { describeMachineUpdatingShort } from "../../../shared/machineUpdating";
import { useMachinesUpdating, useMachineUpdatingVerdict } from "../remoteTargets/useMachineUpdatingState";
import { machineLabelForBinding, useAdeCloudLaneComputers, useMachineLabelForBinding } from "../../state/adeCloudLaneIndex";
import { workFilterMachineId } from "../../state/workFilterMachine";
import { ADE_CLOUD_MACHINE_ID, ADE_CLOUD_NAME } from "../../../shared/adeCloud/binding";
import { useLaneNamePending } from "../../state/sessionMetadataGeneratingStore";
import { machineShowsConnected, rowShowsConnected } from "../../state/cloudRestingRows";
import {
  MACHINE_READ_FAILURE_NOTICE_THRESHOLD,
  requestCrossMachineLanesForMachine,
  useCloudViewOnScreen,
  useCrossMachineLaneUnion,
  type CrossMachineLaneMarker,
  type CrossMachineLaneRow,
} from "../../state/crossMachineLanes";
import { SupersededLifecycleWriteError, withOptimisticLifecycle } from "../../state/sessionLifecycleOptimism";
import { settleLifecyclePatch, unsettleLifecyclePatch } from "../../lib/sessionLifecycleOverlay";
import { savedChatsSettleMachineKey, PartialSavedChatsSettleError, settleSavedCloudChats } from "../../state/cloudSavedChatsSync";
import { resolveLaneAccentColor } from "../../../shared/laneColorPalette";
import { resolveOpenInTarget } from "../../../shared/editorTargets";
import { LaneCloudMarker } from "./LaneMachineMarker";
import { isCloudConnectionTarget, isSavedChatsMachineId } from "../../state/cloudSavedChats";
import { laneCloudProvider } from "../../../shared/cloudLanes";
import { SessionCard, SessionListProjectContext } from "./SessionCard";
import { SessionListViewportProvider, VirtualizedSessionChunk } from "./SessionListVirtualizer";
import type { PressUndo } from "../../lib/pressActivation";
import { ToolLogo } from "./ToolLogos";
import { LaneNamingLabel } from "./LaneNamingLabel";
import {
  UNAVAILABLE_MACHINE_NAME,
  WORK_FILTER_FOCUS_CLASS,
  WorkFilterPanel,
  type WorkFilterMachineOption,
} from "./WorkFilterPanel";
import {
  orderWorkLanes,
  workLaneTier,
  WORK_LANE_SORT_MODES,
  type WorkLaneSortMode,
} from "./workLaneOrder";
import {
  applySharedBranchAdjacency,
  applyStackAdjacency,
  consecutiveSharedBranchRuns,
  inboxIdsKeptForSharedBranch,
  sharedBranchClusterKey,
} from "./workLaneBranchClusters";
import { useWorkLaneReorder } from "./useWorkLaneReorder";
import { WorkStackRail } from "./WorkStackRail";
import { LaneFocusStatusDot } from "./LaneFocusStatusDot";
import {
  EMPTY_WORK_SEEN_AT,
  floatReturnedLanes,
  summarizeLaneFocus,
  workFocusQueueBuckets,
  type WorkFocusQueueBuckets,
  type WorkLaneFocus,
  type WorkLaneFocusStatus,
} from "./workLaneFocus";
import { useWorkLaneReturnState } from "./useWorkLaneReturnState";
import {
  EMPTY_WORK_SESSION_FILTERS,
  activeWorkSessionFilterLabels,
  isWorkSessionFilterEmpty,
  matchesWorkSessionFilters,
  workToolFamily,
  type WorkSessionFilters,
} from "./workSessionFilters";
import type { WorkDraftKind, WorkGridSet, WorkSessionListOrganization, WorkViewMode } from "../../state/appStore";
import { WorkKanbanBoard, WORK_BOARD_COLUMNS } from "./WorkKanbanBoard";
import { WorkFocusPill, WorkFocusToolbarPager, type WorkFocusPagerModel } from "./WorkFocusGrid";
import { useWorkFocusQueueReport, type WorkFocusQueueItem } from "./useWorkFocusQueueReport";
import type { WorkFocusCardMark } from "./SessionCard";
import { useTurnStallClock } from "../../lib/useTurnStallClock";
import {
  appendForeignMachinesToBoard,
  lanePrWaitingReason,
  pinnedFirst,
  type WorkBoardWaitingReason,
} from "./useWorkSessions";
import {
  isWorkBoardMoveTarget,
  type WorkBoardColumn,
} from "../../../shared/types/chat";
import { moveSessionOnBoard } from "./sessionBoardMoveUi";
import { showToast } from "../app/toast/toastStore";
import { Banner } from "../ui/notice";
import { useRemoteTargetPersonFixFailure, useRemoteTargetPhase, useSlowLinkActive } from "../../state/projectMachines";
import { REMOTE_PENDING_SILENCE_CHECK_MS } from "../../../shared/remoteConnectionPhase";
import { findGridSetForSession } from "../../lib/workGrid";
import { LaneEmojiGlyph } from "../lanes/LaneEmojiGlyph";
import { useShowHeldPage } from "../app/projectSidebar/ProjectSidebarSlot";
import { SmartTooltip } from "../ui/SmartTooltip";
import { cn } from "../ui/cn";
import { LaneShareGuestShelfRows, useLaneShareGuestShelfShares } from "../laneShare/guest/LaneShareGuestShelf";
import { branchNameFromRef } from "../prs/shared/laneBranchTargets";
import { buildPrsRouteSearch } from "../prs/prsRouteState";
import { bindingChipLabel, fireBinding, getEffectiveBinding } from "../../lib/keybindings";
import { laneRailTint, laneSurfaceTint, toneText, fgTint } from "../lanes/laneDesignTokens";
import { canBulkDeleteSession, canBulkStopSession, isChatToolType, primarySessionLabel } from "../../lib/sessions";
import { useWorkLaneContextMenu } from "./useWorkLaneContextMenu";
import { extractError, relativeTimeCompact } from "../../lib/format";
import { getLaneDeleteStatusLabel } from "../../lib/laneDeleteProgress";
import {
  handoffJobLikelyMaterialized,
  handoffLaunchMatchesQuery,
  handoffLaunchStatusMessage,
  handoffLaunchTitle,
  type HandoffLaunchJob,
} from "../../lib/handoffLaunchJobs";
import {
  nestedSubagentMark,
  parentsWithBusySubagents,
  buildWorkNesting,
  type NestedSubagentMark,
  type WorkNesting,
} from "../../../shared/sessionSpawnNesting";
import { QUIET_LABEL_CLASS } from "./sessionListStyles";
import { usePendingChatLaunchLaneIds } from "../../state/chatLaunchStore";
import { openPrInChatToolsPane } from "../chat/chatPrPaneRequests";
import { useMachineLabelForMachine } from "../cloudLane/useMachineLabelForMachine";
import { groupByMachine, useTabCopyPin } from "../../state/repositoryScope";
import { withChatPin } from "../chat/chatMachinePin";
import {
  COMPUTER_DELETED_ROW_NOTE,
  useCloudLaneRowNotes,
  useCloudLanesWithoutComputerRows,
  type CloudLaneRowNote,
} from "../cloudLane/cloudLanesWithoutComputer";
import { useCloudLanePriceNotes } from "../cloudLane/cloudLanePriceNotes";
import { openDraftAndFocusWorkInput } from "../work/workShortcuts";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";


const EMPTY_GRID_SETS: WorkGridSet[] = [];
const EMPTY_SESSIONS: TerminalSessionSummary[] = [];
const EMPTY_LANE_IDS: string[] = [];
const EMPTY_FOCUS_BUCKETS: WorkFocusQueueBuckets = { urgent: [], done: [] };

const WORK_LANE_SORT_LABELS: Record<WorkLaneSortMode, string> = {
  activity: "Recent",
  name: "Name",
  created: "Newest",
  manual: "Manual",
};
const EMPTY_FOREIGN_ROWS: CrossMachineLaneRow[] = [];
const EMPTY_FOREIGN_SESSION_ROWS: ReadonlyMap<string, CrossMachineLaneRow> = new Map();
const EMPTY_BOARD_WAITING_REASONS: ReadonlyMap<string, WorkBoardWaitingReason> = new Map();
/** Virtualize the sidebar once a project exceeds this many sessions across machines. */
const SESSION_LIST_VIRTUALIZE_THRESHOLD = 48;
/** Number of cards grouped per `VirtualizedSessionChunk` placeholder. */
const SESSION_LIST_VIRTUAL_CHUNK_SIZE = 10;
/** Upper bound on the foreign-row snooze-expiry timer. */
const FOREIGN_SNOOZE_TICK_MAX_DELAY_MS = 10 * 60 * 1000;
/**
 * One button idiom, top and bottom of the column: no border, no fill, no accent
 * outline — just a muted glyph that picks up a surface on hover, exactly like
 * the group headers between them.
 */
const SIDEBAR_BARE_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 rounded-md text-muted-fg transition-colors hover:bg-fg/[0.04] hover:text-fg";
const BULK_ACTION_BUTTON_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-muted-fg transition-colors hover:bg-fg/[0.04] hover:text-fg";
const BULK_DESTRUCTIVE_BUTTON_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10px] font-medium text-red-300/75 transition-colors hover:bg-red-500/10 hover:text-red-200";

/**
 * Proximity, the only grouping cue left once the borders came off.
 *
 * Everything used to sit on one uniform `gap-2`, which is most of why the column
 * read as a single undifferentiated stream with headers floating in it: a
 * singleton lane's card and a card *inside* an expanded group were the same
 * distance apart, so nothing said which rows belonged together.
 *
 * Two gaps now, and the ratio between them is the whole point — rows inside a
 * group sit ~4px apart, groups sit ~18px apart, so a gap you can see is always a
 * boundary and a gap you can't is always membership.
 */
const GROUP_STACK_CLASS = "flex flex-col gap-[18px]";
const ROW_STACK_CLASS = "flex flex-col gap-1";
/** Hairline around two-or-more worktree lanes that share a feature branch. */
const SHARED_BRANCH_CLUSTER_CLASS = "rounded-lg border border-dashed border-fg/[0.18] py-1";
/**
 * A card's hover fill bleeds past the pane's gutter so the row reaches the edge;
 * it defaults to 12px, which is the by-lane inset (scroll `px-1` + stack `px-2`).
 * Every stack now uses a 4px inset and the scroll pane contributes another 2px,
 * for a 6px outer gutter. Keeping the value explicit pins the real ancestry
 * rather than letting a future padding change quietly shorten the hover fill.
 */
const SESSION_LIST_BLEED_CLASS = "[--session-row-bleed:6px]";
/** The two shelves are one zone, so they sit closer to each other than to it. */
const QUIET_ZONE_STACK_CLASS = "flex flex-col gap-2";
/**
 * A shelf's INTERIOR is not a stack of groups, even though its children are
 * lane groups. A shelved lane is collapsed by default, so it renders as a
 * single header row — and two one-line rows 18px apart read as two sections
 * rather than one list, which is exactly the "spacing looks weird" report. So
 * the shelf body carries the ROW gap, and only a lane that is actually
 * EXPANDED (it has a body of cards under it) buys the group gap back.
 *
 * Half the difference goes on each side of an expanded child, so the rhythm
 * stays symmetric: 4 + 7 + 7 = 18px between two expanded groups (the same as
 * `GROUP_STACK_CLASS` elsewhere), 4 + 7 = 11px where a collapsed row meets an
 * expanded group, and a flat 4px between collapsed rows — identical to sibling
 * cards in a lane group, which is the point.
 *
 * `first:`/`last:` zero it at the ends so an expanded child never pushes the
 * first row off its shelf label or leaves dead space above the footer.
 */
const SHELF_BODY_STACK_CLASS = ROW_STACK_CLASS;
const SHELF_EXPANDED_ROW_CLASS = "my-[7px] first:mt-0 last:mb-0";


/**
 * The palette's own binding, for the search button: what it prints and what it
 * re-plays both come from `lib/keybindings`, so this pane and every other
 * surface cannot disagree about a chord. `shortcutChipLabel` is the name the
 * pane's tests know it by.
 */
export const shortcutChipLabel = bindingChipLabel;

function bucketByTime(sessions: TerminalSessionSummary[]) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;
  const today: TerminalSessionSummary[] = [];
  const yesterday: TerminalSessionSummary[] = [];
  const older: TerminalSessionSummary[] = [];
  const sorted = [...sessions].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  for (const s of sorted) {
    const t = new Date(s.startedAt).getTime();
    if (t >= todayStart) today.push(s);
    else if (t >= yesterdayStart) yesterday.push(s);
    else older.push(s);
  }
  return { today, yesterday, older };
}

function bucketHandoffJobsByTime(jobs: HandoffLaunchJob[]) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;
  const today: HandoffLaunchJob[] = [];
  const yesterday: HandoffLaunchJob[] = [];
  const older: HandoffLaunchJob[] = [];
  const sorted = [...jobs].sort((a, b) => b.createdAtMs - a.createdAtMs);
  for (const job of sorted) {
    if (job.createdAtMs >= todayStart) today.push(job);
    else if (job.createdAtMs >= yesterdayStart) yesterday.push(job);
    else older.push(job);
  }
  return { today, yesterday, older };
}

/**
 * Whether a foreign lane has work actually in flight. An offline machine's chats
 * can still read as running — that is only the last thing it reported — so both
 * the collapse default and the auto-collapse effect must ask this, not the
 * partition alone, or expanding a dropped machine's group slams it shut again.
 * A machine still being redialled (`reconnecting`) is not offline: its lanes
 * keep the fold they had when it dropped.
 */
function foreignRowHasLiveWork(
  row: CrossMachineLaneRow,
  active: readonly TerminalSessionSummary[],
  reconnecting = false,
): boolean {
  return (row.online || reconnecting) && active.length > 0;
}

/**
 * A cross-machine lane row resolved for rendering: its composite id, its quiet
 * partition, and the shelf it files into (null = stays in the inbox). Bundled
 * so the main list and the two shelves render foreign lanes through ONE
 * function, the way local lanes go through `renderLaneGroup`.
 */
type ForeignLaneEntry = {
  row: CrossMachineLaneRow;
  compositeLaneId: string;
  quiet: ReturnType<typeof partitionQuietSessions>;
  /** Full-row partition used for stable shelving and collapse shape. */
  fullQuiet: ReturnType<typeof partitionQuietSessions>;
  nesting: WorkNesting<TerminalSessionSummary>;
  /** Filing over the full row, for the parents' subagent marks. */
  fullNesting: WorkNesting<TerminalSessionSummary>;
  shelf: WorkLaneShelf | null;
  /** Rolled-up lane status for the header dot; null when nothing is live. */
  focusStatus: WorkLaneFocusStatus | null;
  focusFailed: boolean;
};

/**
 * Where a lane files below the inbox. Working only exists while "Fold busy
 * lanes" is on; Snoozed and Settled are the quiet zone.
 */
type WorkLaneShelf = "working" | "snoozed" | "settled";

/** Snoozed and Settled: their lanes render flat, because the shelf names the tier. */
function isQuietLaneShelf(shelf: WorkLaneShelf | null): shelf is "snoozed" | "settled" {
  return shelf === "snoozed" || shelf === "settled";
}

type ClusterableLaneItem =
  | { id: string; kind: "local"; lane: LaneSummary }
  | { id: string; kind: "foreign"; entry: ForeignLaneEntry };

function clusterKeyForLaneItem(item: ClusterableLaneItem): string | null {
  switch (item.kind) {
    case "local":
      return sharedBranchClusterKey({ branchRef: item.lane.branchRef, laneType: item.lane.laneType });
    case "foreign":
      return sharedBranchClusterKey({
        branchRef: item.entry.row.lane.branchRef,
        laneType: item.entry.row.lane.laneType,
      });
    default: {
      const _exhaustive: never = item;
      return _exhaustive;
    }
  }
}

function renderSharedBranchClusters(
  items: { id: string; clusterKey: string | null; stackKey?: string | null; node: React.ReactNode }[],
  innerStackClass: string,
): React.ReactNode[] {
  const runNodes: { id: string; stackKey: string | null; node: React.ReactNode }[] = [];
  // Some callers can provide a node that intentionally renders nothing. Exclude
  // those records before deciding whether a run has multiple members; otherwise
  // an empty sibling can leave a dashed wrapper around the one visible lane.
  const visibleItems = items.filter((item) => (
    item.node !== null && item.node !== undefined && item.node !== false
  ));
  for (const run of consecutiveSharedBranchRuns(visibleItems)) {
    const first = run[0];
    if (!first) continue;
    const stackKey = first.stackKey ?? null;
    if (run.length === 1 || !first.clusterKey) {
      runNodes.push({ id: first.id, stackKey, node: first.node });
      continue;
    }
    const id = `shared-branch:${first.clusterKey}:${run.map((item) => item.id).join("|")}`;
    runNodes.push({
      id,
      stackKey,
      node: (
        <div
          className={cn(innerStackClass, SHARED_BRANCH_CLUSTER_CLASS)}
          data-testid="shared-branch-cluster"
          data-branch-cluster={first.clusterKey}
        >
          {run.map((item) => (
            <React.Fragment key={item.id}>{item.node}</React.Fragment>
          ))}
        </div>
      ),
    });
  }
  // Consecutive lanes of one GitHub stack share a rail on the left.
  const nodes: React.ReactNode[] = [];
  for (let index = 0; index < runNodes.length; ) {
    const head = runNodes[index];
    if (!head) break;
    let end = index + 1;
    while (head.stackKey && runNodes[end]?.stackKey === head.stackKey) end += 1;
    const group = runNodes.slice(index, end);
    if (head.stackKey && group.length > 1) {
      nodes.push(
        <WorkStackRail
          key={`github-stack:${head.stackKey}:${group.map((item) => item.id).join("|")}`}
          stackKey={head.stackKey}
          className={innerStackClass}
          members={group}
        />,
      );
    } else {
      for (const item of group) nodes.push(<React.Fragment key={item.id}>{item.node}</React.Fragment>);
    }
    index = end;
  }
  return nodes;
}

function countUnexcluded(
  sessions: readonly TerminalSessionSummary[],
  excluded: ReadonlySet<string>,
): number {
  let count = 0;
  for (const session of sessions) {
    if (!excluded.has(session.id)) count += 1;
  }
  return count;
}

/**
 * Whether a row files on the Settled shelf. A pin outranks settling, as it
 * does for a lane: a pinned chat stays up in the active run.
 */
function filesAsSettled(bucket: SessionFilingBucket | null, session: TerminalSessionSummary): boolean {
  return bucket === "settled" && !session.pinned;
}

function partitionQuietSessions(
  sessions: readonly TerminalSessionSummary[],
  effectiveFilingBuckets?: ReadonlyMap<string, SessionFilingBucket>,
): {
  active: TerminalSessionSummary[];
  snoozed: TerminalSessionSummary[];
  settled: TerminalSessionSummary[];
} {
  const active: TerminalSessionSummary[] = [];
  const snoozed: TerminalSessionSummary[] = [];
  const settled: TerminalSessionSummary[] = [];
  const buckets = effectiveFilingBuckets ?? effectiveSessionFilingBuckets(sessions);
  for (const session of sessions) {
    const bucket = buckets.get(session.id) ?? null;
    if (bucket === "snoozed") {
      snoozed.push(session);
    } else if (filesAsSettled(bucket, session)) {
      settled.push(session);
    } else {
      active.push(session);
    }
  }
  return { active: pinnedFirst(active), snoozed, settled };
}

function HandoffCardsList({
  jobs,
  laneById,
  showLaneIdentity,
}: {
  jobs: HandoffLaunchJob[];
  laneById: ReadonlyMap<string, LaneSummary>;
  showLaneIdentity: boolean;
}) {
  const [seenJobs, setSeenJobs] = useState(() => jobs.length > 0);
  if (!seenJobs && jobs.length > 0) {
    setSeenJobs(true);
  }
  if (!seenJobs) return null;
  return (
    <AnimatePresence initial={false}>
      {jobs.map((job) => (
        <HandoffSessionPlaceholderCard
          key={job.id}
          job={job}
          lane={laneById.get(job.laneId) ?? null}
          showLaneIdentity={showLaneIdentity}
        />
      ))}
    </AnimatePresence>
  );
}

function HandoffSessionPlaceholderCard({ job, lane, showLaneIdentity }: {
  job: HandoffLaunchJob;
  lane: LaneSummary | null;
  showLaneIdentity: boolean;
}) {
  const title = handoffLaunchTitle(job);
  const status = handoffLaunchStatusMessage(job.status);
  const laneAccent = lane ? resolveLaneAccentColor(lane) : null;
  return (
    <motion.div
      key={job.id}
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      className="group relative"
      data-testid="handoff-launch-placeholder"
    >
      <div
        className="relative w-full overflow-hidden rounded-lg text-left"
        style={{
          border: `1px solid ${fgTint(8)}`,
          background: fgTint(3.5),
        }}
        aria-label={`${title}: ${status}`}
      >
        <motion.div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          animate={{ opacity: [0.2, 0.42, 0.2] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
          style={{
            background: `linear-gradient(90deg, transparent, ${fgTint(8)}, transparent)`,
          }}
        />
        <div className="relative flex items-stretch gap-2.5 px-2.5 py-2">
          <div className="flex shrink-0 self-stretch items-center justify-center">
            <ToolLogo toolType={job.targetToolType} size={26} className="opacity-90" />
          </div>
          <div className="min-w-0 flex-1">
            {showLaneIdentity ? (
              <span className="inline-flex max-w-full items-center gap-1.5 text-[12px] font-semibold"
                style={{ color: laneAccent ? toneText(laneAccent) : undefined }}>
                <LaneIcon size={12} weight="regular" className="shrink-0" />
                <span className="min-w-0 truncate"><LaneNamingLabel laneName={lane ? laneDisplayName(lane) : job.laneName} naming={false} /></span>
              </span>
            ) : null}
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg/90" title={title}>
                {title}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <CircleNotch size={11} className="animate-spin text-muted-fg/55" />
                <span className="shrink-0 text-[10px] tabular-nums text-muted-fg/45">
                  {relativeTimeCompact(new Date(job.createdAtMs).toISOString())}
                </span>
              </div>
            </div>
            <div className="mt-0.5 min-w-0">
              <span className="block truncate text-[10px] leading-snug text-muted-fg/55">
                {status}
              </span>
            </div>
            <div className="mt-0.5 min-w-0">
              <span className="block truncate text-[10px] leading-snug text-muted-fg/40">
                First message: Chat handoff from previous session
              </span>
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

/**
 * Non-lane shelf tones: Snoozed is blue
 * (hidden for now, still yours), Settled is muted (done, out of the way), and
 * Working carries the board's Working accent on its label only. Everything else
 * is the neutral hairline.
 */
type GroupShelfTone = "default" | "working" | "snoozed" | "settled";

const SHELF_TONE_LABEL_CLASS: Record<GroupShelfTone, string> = {
  default: "text-fg/75",
  working: "text-[var(--color-info)]",
  snoozed: "text-blue-400",
  settled: "text-muted-fg/50",
};

/**
 * The rule that replaces the old bordered pill. It carries the shelf's colour
 * at a fraction of the label's strength, so the hue is legible without the row
 * ever painting a surface.
 */
const SHELF_TONE_RULE_CLASS: Record<GroupShelfTone, string> = {
  default: "bg-fg/[0.06]",
  working: "bg-fg/[0.06]",
  snoozed: "bg-blue-400/15",
  settled: "bg-fg/[0.06]",
};

/**
 * The quiet shelves — Snoozed and Settled, as `status:*` in the by-status and
 * by-time columns and as `lane-shelf:*` in the by-lane one. They are the only
 * sections in this pane whose DEFAULT is collapsed: the whole point of snoozing
 * or settling a row is to stop looking at it, so a freshly opened sidebar that
 * greets you with the rows you told it to hide has undone the gesture that put
 * them there. Every other section keeps the plain default (expanded).
 *
 * `workCollapsedSectionIds` is a list of sections that ARE collapsed, so absence
 * means expanded — a shape that cannot express "closed until you say
 * otherwise". The quiet shelves therefore record the OPPOSITE fact: an explicit
 * expand writes `shelf-open:<sectionId>`, exactly like the per-lane `lane-open:`
 * and `snoozed-open:` markers further down. That keeps three states apart where
 * the plain list only had two — never touched (no marker, closed), explicitly
 * opened (marker present, and it survives a reload), explicitly closed again
 * (marker removed). A legacy `status:settled` entry left over from when the
 * shelf defaulted to open is inert now: it said "collapsed", which is what the
 * shelf does anyway.
 */
function quietShelfOpenMarker(sectionId: string): string {
  return `shelf-open:${sectionId}`;
}

function isQuietShelfCollapsed(collapsedSectionIds: string[], sectionId: string): boolean {
  return !collapsedSectionIds.includes(quietShelfOpenMarker(sectionId));
}

function StickyGroupHeader({
  sectionId,
  icon,
  label,
  namingLaneId,
  count,
  collapsed,
  onToggleCollapsed,
  onContextMenu,
  accentColor,
  children,
  subLabel,
  prBadge = null,
  machineMarker = null,
  headerAction = null,
  variant = "default",
  tone = "default",
  busyLabel = null,
  onStopBusy = null,
  heading = false,
  dimmed = false,
  quietCounts = null,
  pinned = false,
  headerless = false,
  dragProps = null,
  dropIndicatorEdge = null,
  layoutDependency,
  laneStatus = null,
  laneFailed = false,
  laneNote = null,
}: {
  sectionId: string;
  icon: React.ReactNode;
  label: string;
  /** Local lane whose fallback identity should be masked while auto naming. */
  namingLaneId?: string;
  count: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void;
  accentColor?: string | null;
  children: React.ReactNode;
  /**
   * Expose the row as a real section heading with an explicit "<label> (<count>)"
   * accessible name, so a screen reader can navigate to the group rather than
   * inferring it from a bare toggle button.
   */
  heading?: boolean;
  /** Branch label shown on the right for `variant="lane"` (e.g. from `branchNameFromRef`). */
  subLabel?: string | null;
  /** Compact PR badge shown left of the count for `variant="lane"`. */
  prBadge?: React.ReactNode;
  /**
   * Cross-machine marker for `variant="lane"`. Present only when the lane is NOT
   * on this machine, so local-only setups never render one.
   */
  machineMarker?: React.ReactNode;
  /** Dims the whole group — used for lanes on a machine that has gone offline. */
  dimmed?: boolean;
  /** Compact action shown next to the count for non-lane headers. */
  headerAction?: React.ReactNode;
  /**
   * `lane` carries the lane accent on its name and indents its nested session
   * list behind a lane-tinted rail. `quiet-shelf` is the Snoozed/Settled zone at
   * the foot of the column: a grey uppercase label with no rule at all, so it
   * cannot be mistaken for a lane divider.
   */
  variant?: "default" | "lane" | "quiet-shelf";
  /** Shelf colour for non-lane headers (Snoozed blue, Settled muted). */
  tone?: GroupShelfTone;
  /** Disables the lane group and overlays lifecycle progress. */
  busyLabel?: string | null;
  /** Set while the busy work can still stop; adds a Stop button to the overlay. */
  onStopBusy?: (() => void) | null;
  /** Quiet-lane mode plus inline `☾n ○n` counts replacing the total pill. */
  quietCounts?: { snoozed: number; settled: number } | null;
  /**
   * Pinned lanes sort to the top AND opt out of the quiet treatment entirely —
   * a 24px dimmed row above a stack of 32px bright ones reads as broken, so a
   * pin keeps the full-height header and adds a glyph instead.
   */
  pinned?: boolean;
  /**
   * Render the group WITHOUT its divider — the singleton form. The body still
   * renders (and the group still files into whatever shelf holds it); only the
   * header is gone, because a divider describing a group of one is pure chrome
   * and the lone card carries the lane identity instead.
   */
  headerless?: boolean;
  /** Native drag wiring for manual reorder; null disables dragging this row. */
  dragProps?: React.HTMLAttributes<HTMLDivElement> | null;
  /** Which side of this lane a pending drop would land on. */
  dropIndicatorEdge?: "before" | "after" | null;
  /**
   * Order signature. `layout` re-measures on every render and this list
   * re-renders on every session tick, so measurement is pinned to actual order
   * changes. When undefined, the row does not animate at all.
   */
  layoutDependency?: string;
  /**
   * The lane's rolled-up status (`workLaneFocus.ts`), drawn as one dot in the
   * board column's accent. Null when every row is snoozed or settled.
   */
  laneStatus?: WorkLaneFocusStatus | null;
  /** A chat in the lane failed: the collapsed dot turns red. */
  laneFailed?: boolean;
  /**
   * One quiet word about the lane's ADE Cloud computer for `variant="lane"`
   * ("Computer deleted", "Deleting soon"), with its tooltip. Muted text, the
   * same weight as the quiet counts.
   */
  laneNote?: { label: string; title: string } | null;
}) {
  const namingLane = useLaneNamePending(namingLaneId);
  if (count === 0) return null;
  const isLane = variant === "lane";
  const isQuietShelf = variant === "quiet-shelf";
  const isQuietLane = isLane && quietCounts != null && !pinned;
  const branchText = subLabel?.trim() ?? "";
  // The lane header no longer renders the branch. The lane name is already
  // derived from the branch (CreateLaneDialog seeds one from the other), so
  // showing both spent a whole column on a duplicate — and, worse, put two
  // flexible text nodes in one row competing for width, which is what pushed the
  // PR badge off the edge. Non-lane group headers keep their sub-label.
  const showBranchCluster = !isLane && branchText.length > 0;
  const resolvedLabel = namingLane ? "Naming lane…" : label;
  const laneHeaderTitle = branchText ? `${resolvedLabel} · ${branchText}` : resolvedLabel;
  // `laneSurfaceTint` is now consulted for its TEXT channel only. The background,
  // border, and left-accent it also returns are deliberately unused here: surface
  // is reserved for interaction, so the lane accent moved onto the lane NAME.
  // Lane = accent colour + LaneIcon, branch = muted + BranchIcon, never crossed.
  const laneTint = laneSurfaceTint(accentColor, "pastel");
  const laneLabelColor = isLane ? laneTint.text ?? accentColor ?? undefined : undefined;
  // Count placement. Every disclosure follows the same rule: collapsed folds
  // the hidden item count into the label (`Settled (12)`, `Lane name (3)`),
  // expanded shows the bare label because the rows themselves are visible.
  const showInlineCount = collapsed;
  // The chevron is a second hit target for the SAME toggle, never decoration —
  // it looks like the control, so it has to behave like it. It cannot live
  // inside the label button: it sits at the far end of the trailing cluster,
  // right of the PR badge, and the row deliberately is not one big <button>
  // (see below — the badge is itself interactive). So it gets its own button
  // wired to the same handler.
  //
  // Hidden from assistive tech and out of the tab order on purpose: the label
  // button already carries this group's accessible name and `aria-expanded`,
  // and a second stop announcing the same state twice is noise, not access.
  const chevron = (
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      data-testid={`section-chevron-${sectionId}`}
      className="flex shrink-0 cursor-pointer items-center rounded-sm p-0.5 transition-colors hover:bg-fg/[0.06] disabled:cursor-not-allowed"
      onClick={onToggleCollapsed}
      disabled={Boolean(busyLabel)}
    >
      <CaretDown
        size={11}
        aria-hidden
        // One glyph that rotates, not two glyphs that swap: the rotation reads as
        // the same control changing state instead of the row re-rendering.
        className={cn(
          "shrink-0 transition-transform",
          isLane ? "text-muted-fg/35" : "text-muted-fg/30",
          !collapsed && "rotate-180",
        )}
      />
    </button>
  );
  return (
    // One rhythm: the gap between groups belongs to the list container, not to
    // per-variant margins here. Mixing `space-y-1` with `mb-1.5` / `mb-px` gave
    // active lanes a 10px gap and quiet ones 5px, which is what made the column
    // read as broken wherever the two met.
    <motion.div
      // A lane that goes quiet sinks immediately; `layout="position"` makes it
      // slide there. NOT full `layout` — size correction fights the collapse
      // body's height animation below and squashes the row.
      //
      // The same transition carries the singleton threshold: a lane gaining its
      // second session gains a header, and every group below it slides down on
      // this 0.24s ease instead of snapping (the caller folds headerlessness
      // into `layoutDependency` so the measurement actually happens).
      layout={layoutDependency ? "position" : false}
      layoutDependency={layoutDependency}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className={cn("relative", dimmed && "opacity-55")}
      data-dimmed={dimmed ? "true" : undefined}
      /* Addresses the GROUP, headerless or not. `data-section-id` lives on the
         header row, so a singleton — which draws no header — could not be found
         at all: fine when only local lanes could be headerless, wrong now that
         foreign ones can be shelved in that shape too. */
      data-group-id={sectionId}
    >
      {dropIndicatorEdge ? (
        <div
          aria-hidden
          data-testid={`lane-drop-indicator-${dropIndicatorEdge}`}
          // `pointer-events-none` is load-bearing: an indicator that swallows
          // dragover makes the drop target flicker between neighbours.
          className="pointer-events-none absolute inset-x-0 z-20 h-0.5 rounded-full"
          style={{
            background: "var(--color-accent)",
            ...(dropIndicatorEdge === "before" ? { top: -3 } : { bottom: -3 }),
          }}
        />
      ) : null}
      {headerless ? null : (
        // ONE header shape for every group in this column — active lane, quiet
        // lane, and Snoozed/Settled/time/status shelf alike. Two row heights in
        // one list is most of why the sidebar used to read as two lists stitched
        // together; the quiet variant now differs from the active one by opacity
        // and its inline counts, nothing else.
        //
        // Headers scroll with the list; none of them pins to the top. The inner
        // row paints the only surface this header ever has: hover.
        //
        // It is a flex row, NOT one big <button>: the PR badge is itself
        // interactive, and nesting interactive elements inside a native button is
        // invalid HTML (breaks focus order / assistive tech). The collapse toggle
        // spans everything left of the badge cluster, hairline included.
        <div
          className={cn(
            "ade-lane-group-header relative w-full rounded-md select-none",
            isQuietLane && "opacity-60",
            busyLabel && "opacity-70",
          )}
          data-section-id={sectionId}
          data-lane-quiet={isQuietLane ? "true" : undefined}
          aria-busy={busyLabel ? "true" : undefined}
          onContextMenu={onContextMenu}
          // Drag lives on the header, NOT the wrapper: the wrapper is an
          // ancestor of every SessionCard, which is itself draggable for the
          // work-grid drop. The header is a sibling of the collapse body, so the
          // two drag sources never nest.
          {...(busyLabel ? {} : isLane ? dragProps ?? {} : {})}
          {...(heading
            ? { role: "heading" as const, "aria-level": 3, "aria-label": `${resolvedLabel} (${count})` }
            : {})}
        >
          <div className="relative flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 transition-colors hover:bg-fg/[0.03]">
            <button
              type="button"
              // `overflow-hidden` is load-bearing: without it, unshrinkable
              // children spill past the button's box and render on top of the
              // trailing PR badge / count cluster, which the sidebar then clips.
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-hidden text-left"
              onClick={onToggleCollapsed}
              disabled={Boolean(busyLabel)}
              // Every variant of this row is a disclosure, so every variant says
              // so — the chevron beside it is deliberately silent to assistive
              // tech, which leaves this button as the only place the state is
              // announced.
              aria-expanded={!collapsed}
              {...(isQuietLane
                ? { "aria-label": `${resolvedLabel} (${count} quiet)` }
                : heading
                  ? { "aria-label": `${resolvedLabel} (${count})` }
                  : {})}
            >
              {icon}
              <span
                className={cn(
                  "min-w-0 shrink truncate leading-tight",
                  isLane
                    ? "ade-lane-group-header-lane ade-lane-branch-inline-lane text-[12px] font-semibold text-fg/85"
                    // A quiet shelf ignores the shelf tone on purpose: colour is
                    // the lane divider's channel, and the whole reason Snoozed
                    // stopped being blue is that a coloured folding label with a
                    // rule was indistinguishable from a lane.
                    : isQuietShelf
                      ? cn("text-[10px]", QUIET_LABEL_CLASS)
                      : cn("text-[11px] font-medium", SHELF_TONE_LABEL_CLASS[tone]),
                )}
                style={laneLabelColor ? { color: laneLabelColor } : undefined}
                title={laneHeaderTitle}
              >
                <LaneNamingLabel laneName={label} naming={namingLane} />
                {showInlineCount ? ` (${count})` : null}
              </span>
              {/* Branch sits immediately right of the label and expands to fill
                  whatever space is free, truncating only when it runs out. */}
              {showBranchCluster ? (
                <div
                  className="ade-lane-group-header-branch ade-lane-branch-inline-branch flex min-w-0 items-center gap-0.5 overflow-hidden"
                  style={{ color: "var(--color-muted-fg)" }}
                >
                  <BranchIcon size={10} weight="regular" className="shrink-0 opacity-55" />
                  <span className="min-w-0 truncate text-[10px] font-medium leading-tight text-muted-fg/70" title={branchText}>
                    {branchText}
                  </span>
                </div>
              ) : null}
              {/* The divider itself. It replaces the pill's border and fill: the
                  rule separates, the label names, and nothing paints a box.
                  A quiet shelf gets NO rule — it is already fenced off by the
                  heavier separator above the zone, and a second hairline here is
                  precisely what made it read as one more lane. */}
              {isQuietShelf ? (
                <span aria-hidden className="min-w-2 flex-1" />
              ) : (
                <span aria-hidden className={cn("h-px min-w-2 flex-1", SHELF_TONE_RULE_CLASS[tone])} />
              )}
            </button>
            {/* Trailing cluster. The machine marker and PR badge survive EVERY
                form of this row — quiet, collapsed, shelf — because "there is an
                open PR on this" is not redundant with the lane name. Counts live
                only in collapsed labels, never as a separate trailing element. */}
            <div className="flex shrink-0 items-center gap-1.5">
              {pinned ? (
                <PushPin
                  size={11}
                  weight="fill"
                  aria-label="Pinned lane"
                  className="shrink-0 text-muted-fg/45"
                />
              ) : null}
              {/* Only a collapsed lane needs the summary; an open one shows its chats. */}
              {isLane && collapsed && laneStatus ? <LaneFocusStatusDot status={laneStatus} failed={laneFailed} /> : null}
              {isLane && laneNote ? (
                <span
                  className="shrink-0 whitespace-nowrap text-[10px] font-medium leading-tight text-muted-fg/55"
                  title={laneNote.title}
                  data-testid="work-lane-note"
                >
                  {laneNote.label}
                </span>
              ) : null}
              {machineMarker}
              {prBadge}
              {headerAction}
              {quietCounts && isQuietLane && quietCounts.snoozed > 0 ? (
                <span
                  className="flex items-center gap-0.5 text-[9px] font-medium tabular-nums text-muted-fg/40"
                  title={`${quietCounts.snoozed} snoozed`}
                >
                  <Moon size={9} weight="fill" aria-hidden />
                  {quietCounts.snoozed}
                </span>
              ) : null}
              {quietCounts && isQuietLane && quietCounts.settled > 0 ? (
                <span
                  className="flex items-center gap-0.5 text-[9px] font-medium tabular-nums text-muted-fg/40"
                  title={`${quietCounts.settled} settled`}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full border bg-transparent"
                    style={{ borderColor: "rgba(255,255,255,0.3)" }}
                    aria-hidden
                  />
                  {quietCounts.settled}
                </span>
              ) : null}
              {chevron}
            </div>
            {busyLabel ? (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-1.5 rounded-md bg-bg/75 text-[11px] font-medium text-muted-fg backdrop-blur-[1px]">
                <CircleNotch size={12} className="animate-spin" />
                {busyLabel}
                {onStopBusy ? (
                  <button
                    type="button"
                    className="pointer-events-auto rounded px-1.5 py-0.5 text-fg/85 hover:bg-fg/[0.08]"
                    title="Stop the delete. The lane stays, and part of its folder may already be gone."
                    data-testid="work-lane-stop-delete"
                    onClick={(event) => {
                      event.stopPropagation();
                      onStopBusy();
                    }}
                  >
                    Stop
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
      {/* Children slide out/retract smoothly; the header stays put (no reflow jump).
          A headerless group has no toggle to collapse it with, so it is always open. */}
      <AnimatePresence initial={false}>
        {(!collapsed || headerless) && count > 0 ? (
          <motion.div
            key="lane-group-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "hidden" }}
          >
            {/* The hierarchy cue. A grouped child is INDENTED and sits beside a
                rail running the full height of the group; a singleton's card
                stays flush-left with no rail at all. Without this the two were
                identical — same indent, same size — and the only thing telling
                them apart was a coloured dot in a header floating above.
                Indentation is the clearest cue available and the rail binds the
                rows into one object; a headerless group gets neither, because
                with no divider above it the lone card IS the group and inset
                rows under nothing would read as orphaned. */}
            <div
              className={cn(
                "relative",
                ROW_STACK_CLASS,
                isLane && !headerless && "mt-1 pl-2",
                // A shelf label is a section heading, not a peer of the rows
                // under it — but it had no gap at all, so the first row sat
                // flush against it. One row-gap (4px) is enough: the label is
                // already set apart by being uppercase, grey and letter-spaced,
                // and anything larger detaches it from what it labels.
                isQuietShelf && "mt-1",
                busyLabel && "pointer-events-none opacity-50",
              )}
              data-lane-group-body={sectionId}
              data-indented={isLane && !headerless ? "true" : undefined}
            >
              {isLane && !headerless ? (
                <span
                  aria-hidden
                  data-testid={`lane-group-rail-${sectionId}`}
                  // 4px keeps the rail centred in the tighter 8px
                  // child indent while staying visually tied to the glyph.
                  // tracks the lane glyph closely, so the group reads as
                  // hanging off its own header rather than off the pane edge.
                  className="pointer-events-none absolute bottom-0 left-1 top-0 w-px rounded-full"
                  style={{ background: laneRailTint(accentColor) }}
                />
              ) : null}
              {children}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

/*
 * The lane divider's PR badge is `LanePrBadge` (./LanePrBadge) — shared with
 * the singleton lane's card, which has no divider to hang it on.
 *
 * (`useLanePrsByLaneId` moved to ./useLanePrs so the Work session hook can
 * answer the "Has PR" chip filter from the same PR data that badge renders.)
 */

/** The selected rows that live on one machine, and how to reach it. */
type SettleMachineGroup = {
  /** The machine the rows live on; the tab's own copy has a pin too. */
  pin: OpenProjectBinding;
  machineName: string;
  ids: string[];
};

/** The machine a settle toast names: this computer, or the other one by name. */
function settleMachineName(pin: OpenProjectBinding): string {
  // A DAEX Cloud computer reads "DAEX Cloud", never the name it was made with.
  return pin.kind === "remote" ? machineLabelForBinding(pin) || pin.runtimeName || "another computer" : "this computer";
}

type PartialSettleFailure = { group: SettleMachineGroup; error: PartialSavedChatsSettleError };

/** One error toast naming every machine a bulk settle (or its undo) did not reach. */
function reportSettleFailures(
  action: string,
  groups: SettleMachineGroup[],
  results: PromiseSettledResult<unknown>[],
  partial: readonly PartialSettleFailure[] = [],
): void {
  // A machine whose rows the user acted on again mid-write did not fail; the
  // rows show that later action (`SupersededLifecycleWriteError`).
  const isFailure = (result: PromiseSettledResult<unknown> | undefined): result is PromiseRejectedResult =>
    result?.status === "rejected" && !(result.reason instanceof SupersededLifecycleWriteError);
  const failed = groups.filter((_, index) => isFailure(results[index]));
  // Batches that reached the account before a later one failed: the rows the
  // server changed stay changed, and the machine still needs a failure notice.
  // Count every partial group; two cloud computers are both named "DAEX Cloud".
  const partialGroups = [...new Map(partial.map((entry) => [entry.group.machineName, entry])).values()];
  if (!failed.length && !partialGroups.length) return;
  const firstError = (results.find(isFailure) as PromiseRejectedResult | undefined)?.reason ?? partialGroups[0]?.error;
  const failedGroups = [...failed, ...partialGroups.map((entry) => entry.group)];
  const partialCount = partial.reduce((total, entry) => total + entry.error.failed.length, 0);
  console.error(`[SessionListPane] ${action} failed`, {
    machines: failedGroups.map((group) => group.machineName),
    error: firstError,
  });
  showToast({
    // Several DAEX Cloud computers are one "DAEX Cloud": each name once.
    title: `${action} failed on ${[...new Set(failedGroups.map((group) => group.machineName))].join(", ")}`,
    message: partialGroups.length > 0 && !failed.length
      ? `${partialCount} chat${partialCount === 1 ? "" : "s"} couldn't be ${action === "Undo settle" ? "unsettled" : "settled"}; the rest were.`
      : plainErrorText(firstError, `${BRAND.NAME} couldn't finish that.`),
    tone: "error",
  });
}

export const SessionListPane = React.memo(function SessionListPane({
  lanes: lanesProp,
  runningFiltered,
  awaitingInputFiltered,
  endedFiltered,
  settledFiltered,
  snoozedFiltered = EMPTY_SESSIONS,
  effectiveFilingBuckets: effectiveFilingBucketsProp,
  allSessionsUnfiltered,
  loading,
  filterLaneId,
  setFilterLaneId,
  q,
  // The inline input is gone (search now opens the command palette), but the
  // query itself still drives every filter in this file and the setter stays in
  // the contract so the parent can keep restoring/clearing it.
  setQ: _setQ,
  selectedSessionId,
  selectedSessionIds,
  draftKind: _draftKind,
  showingDraft: _showingDraft,
  onShowDraftKind,
  onSelectSession,
  selectOnPress = false,
  onSelectGuestSession,
  onSelectForeignRuntimeSession,
  onClearSelection,
  onBulkClose,
  onBulkDelete,
  onBulkStopAndDelete,
  onRefreshOrphanSessions,
  onContextMenu,
  sessionListOrganization,
  setSessionListOrganization,
  workViewMode = "list",
  setWorkViewMode,
  workBoardBuckets,
  workBoardWaitingReasons = EMPTY_BOARD_WAITING_REASONS,
  boardHost,
  workCollapsedLaneIds,
  toggleWorkLaneCollapsed,
  workCollapsedSectionIds,
  toggleWorkSectionCollapsed,
  sessionsGroupedByLane,
  workSessionFilters = EMPTY_WORK_SESSION_FILTERS,
  setWorkSessionFilters,
  workPinnedLaneIds = EMPTY_LANE_IDS,
  toggleWorkLanePinned,
  workLaneSortMode = "created",
  setWorkLaneSortMode,
  workFoldBusyLanes = false,
  setWorkFoldBusyLanes,
  workFocusGrid = false,
  setWorkFocusGrid,
  onFocusQueueChange,
  focusMarks,
  focusPager,
  workSeenAtBySessionId = EMPTY_WORK_SEEN_AT,
  workLaneOrder = EMPTY_LANE_IDS,
  reorderWorkLanes,
  gridSets = EMPTY_GRID_SETS,
  activeItemId = null,
  handoffJobs = [],
  crossMachineSyncActive = true,
  firstLoadRetrying = false,
  resolveSessionRuntimePin,
}: {
  lanes: LaneSummary[];
  runningFiltered: TerminalSessionSummary[];
  awaitingInputFiltered: TerminalSessionSummary[];
  endedFiltered: TerminalSessionSummary[];
  settledFiltered: TerminalSessionSummary[];
  /**
   * Rows currently under a snooze, already pulled out of every other partition
   * by `useWorkSessions` (snooze is a visibility overlay, not a status).
   */
  snoozedFiltered?: TerminalSessionSummary[];
  /** Relationship-aware filing map for the complete Work roster. */
  effectiveFilingBuckets?: ReadonlyMap<string, SessionFilingBucket>;
  /** All sessions before the search/lane filter — the live-children badge counts
   * from this so a filtered-out running child doesn't undercount its parent. */
  allSessionsUnfiltered: TerminalSessionSummary[];
  loading: boolean;
  filterLaneId: string;
  setFilterLaneId: (v: string) => void;
  q: string;
  setQ: (v: string) => void;
  selectedSessionId: string | null;
  selectedSessionIds?: Set<string>;
  gridSets?: WorkGridSet[];
  activeItemId?: string | null;
  draftKind: WorkDraftKind;
  showingDraft: boolean;
  onShowDraftKind: (kind: WorkDraftKind) => void;
  onSelectSession: (
    id: string,
    /** Absent for a programmatic select (a PR pill), which never multi-selects. */
    event: React.MouseEvent | undefined,
    visibleSessionIds: string[],
    binding?: OpenProjectBinding | null,
  ) => void | PressUndo;
  /** Rows open on the press. See `SessionCard`'s `selectOnPress`. */
  selectOnPress?: boolean;
  onSelectGuestSession?: (grantId: string, sessionId: string | null) => void;
  /**
   * A CLI/shell row on another machine. Same in-place open as a chat — the page
   * carries `binding` as a per-session runtime pin and leaves the project tab
   * alone. Only when that binding is not open in this window (nothing to pin to)
   * does the page fall back to rebinding the tab; deciding that needs the open
   * bindings, which live on the page, not here.
   */
  onSelectForeignRuntimeSession?: (
    session: TerminalSessionSummary,
    binding: OpenProjectBinding,
    event: React.MouseEvent,
    visibleSessionIds: string[],
  ) => void | PressUndo;
  onClearSelection?: () => void;
  onBulkClose?: () => void;
  onBulkDelete?: () => void;
  onBulkStopAndDelete?: () => void;
  onRefreshOrphanSessions?: () => void;
  onContextMenu: (
    session: TerminalSessionSummary,
    e: React.MouseEvent,
    binding?: OpenProjectBinding | null,
    machineName?: string | null,
    /**
     * Set only for a singleton lane's card. That row has no lane divider above
     * it, so its session menu is the only surface left that can reach lane
     * management — the menu appends a lane section when this is present.
    */
    laneActions?: SessionContextMenuLaneActions | null,
    openIn?: SessionContextMenuOpenIn | null,
    laneType?: LaneSummary["laneType"] | null,
    /** Why the board files this row under Waiting, foreign machines included. */
    waitingReason?: WorkBoardWaitingReason | null,
  ) => void;
  sessionListOrganization: WorkSessionListOrganization;
  setSessionListOrganization: (v: WorkSessionListOrganization) => void;
  /**
   * List vs board. Optional with a "list" default so every standalone caller of
   * this pane (tests, ADE Web) keeps compiling and keeps its current shape.
   */
  workViewMode?: WorkViewMode;
  setWorkViewMode?: (mode: WorkViewMode) => void;
  /**
   * The board's four columns, derived once by `useWorkSessions` from the same
   * filtered buckets the list renders. Absent means the toggle is not offered
   * at all — a pane that cannot be handed board data must not advertise a board.
   */
  workBoardBuckets?: Record<WorkBoardColumn, TerminalSessionSummary[]>;
  /** Why each Waiting row is waiting. Keyed by session id; empty is valid. */
  workBoardWaitingReasons?: ReadonlyMap<string, WorkBoardWaitingReason>;
  /**
   * Where the board draws. Left out, the board replaces the list inside this
   * pane. Given, the pane stays a list and the board is portaled into this
   * element (the page's main area); null means that element is still mounting.
   */
  boardHost?: HTMLElement | null;
  workCollapsedLaneIds: string[];
  toggleWorkLaneCollapsed: (laneId: string) => void;
  workCollapsedSectionIds: string[];
  toggleWorkSectionCollapsed: (
    sectionId: string,
    options?: { preserveDeeplink?: boolean },
  ) => void;
  sessionsGroupedByLane: Map<string, TerminalSessionSummary[]> | null;
  /** Funnel-panel chip selections. OR within an axis, AND across axes. */
  workSessionFilters?: WorkSessionFilters;
  setWorkSessionFilters?: (
    next: WorkSessionFilters | ((prev: WorkSessionFilters) => WorkSessionFilters),
  ) => void;
  /** Lanes pinned to the top of the Work sidebar (not the Lanes tab's pins). */
  workPinnedLaneIds?: string[];
  toggleWorkLanePinned?: (laneId: string) => void;
  workLaneSortMode?: WorkLaneSortMode;
  setWorkLaneSortMode?: (mode: WorkLaneSortMode) => void;
  /** By-lane only: fold lanes with nothing waiting on the user into a Working shelf. */
  workFoldBusyLanes?: boolean;
  setWorkFoldBusyLanes?: (enabled: boolean) => void;
  /** Focus grid: the work area shows every unsettled, unsnoozed, non-working agent chat. */
  workFocusGrid?: boolean;
  setWorkFocusGrid?: (enabled: boolean) => void;
  /**
   * Every unsettled, unsnoozed, non-working agent chat in lanes Focus left
   * unfolded (`workFocusQueueBuckets`). Reported up so the Focus grid shows
   * the same set as the Focus count and unfolded sidebar, with urgent rows first.
   */
  onFocusQueueChange?: (items: readonly WorkFocusQueueItem[]) => void;
  /** Focus grid with the sidebar open: each waiting chat's page mark. */
  focusMarks?: ReadonlyMap<string, WorkFocusCardMark> | null;
  /** Focus grid with the sidebar open and several pages: the toolbar's pager. */
  focusPager?: WorkFocusPagerModel | null;
  /** When each session was last looked at; see `summarizeLaneFocus`. */
  workSeenAtBySessionId?: Readonly<Record<string, string>>;
  workLaneOrder?: string[];
  reorderWorkLanes?: (args: {
    movedLaneId: string;
    targetLaneId: string;
    edge: "before" | "after";
    renderedLaneIds: readonly string[];
  }) => void;
  handoffJobs?: HandoffLaunchJob[];
  crossMachineSyncActive?: boolean;
  /** The list has never loaded and is still trying, so an empty list says nothing yet. */
  firstLoadRetrying?: boolean;
  /**
   * The machine a chat runs on: the tab's copy for its own lanes, `null` when
   * no machine is known. Asks which machine owns a chat whose lane is missing,
   * so the archived-lane read goes to that machine rather than the tab's.
   */
  resolveSessionRuntimePin: (session: TerminalSessionSummary) => OpenProjectBinding | null;
}) {
  const navigate = useNavigate();
  /**
   * Primary's accent is locked to ADE purple here, once, rather than at each of
   * the half-dozen places a lane colour is read: the header, the singleton
   * card's lane identity, the lane combobox and the shelves all take it from
   * this list, and a primary lane created before the colour was reserved still
   * stores null.
   */
  // Held under CTO or History: the page this list belongs to.
  const showHeldPage = useShowHeldPage();
  const lanes = useMemo(
    () => (lanesProp.some((lane) => lane.laneType === "primary")
      ? lanesProp.map((lane) => (
        lane.laneType === "primary" && lane.color !== resolveLaneAccentColor(lane)
          ? { ...lane, color: resolveLaneAccentColor(lane) }
          : lane
      ))
      : lanesProp),
    [lanesProp],
  );
  const activeProjectRoot = useAppStore(selectActiveProjectRoot);
  const projectBinding = useAppStore((state) => state.projectBinding);
  const sessionListProjectContext = useMemo(
    () => ({ activeProjectRoot, projectBinding }),
    [activeProjectRoot, projectBinding],
  );
  const prsByLaneId = useLanePrsByLaneId();
  const deleteProgressByLaneId = useAppStore((state) => state.laneDeleteProgressByLaneId);
  const keybindings = useAppStore((state) => state.keybindings);
  const commandPaletteBinding = useMemo(
    () => getEffectiveBinding(keybindings, "commandPalette.open", "Mod+K"),
    [keybindings],
  );
  const commandPaletteShortcut = useMemo(
    () => shortcutChipLabel(commandPaletteBinding),
    [commandPaletteBinding],
  );
  /**
   * The palette's `open` state lives in `AppShell`'s local state and has no
   * programmatic entry point — the only way in is the global `keydown` listener
   * AppShell installs for `commandPalette.open`. So the search button re-plays
   * exactly that key rather than reaching across the tree, and it plays the
   * user's OWN binding, so a rebound palette still opens from here.
   */
  const openCommandPalette = useCallback(() => {
    fireBinding(commandPaletteBinding);
  }, [commandPaletteBinding]);
  // The Work sidebar is a union across every connected machine, always —
  // independent of which machine this tab is bound to. That is the whole point:
  // you see work in flight anywhere without switching tabs.
  //
  // The roster goes in so the union can suppress sessions this tab already
  // renders itself; one session must never appear as two rows. The UNFILTERED
  // roster on purpose: ownership is a shape question, not a visibility one, and
  // passing the visible rows would make a chip-filtered session reappear as a
  // foreign row.
  const { foreignRows: unionForeignRows, markersByLaneId } = useCrossMachineLaneUnion(
    crossMachineSyncActive,
    allSessionsUnfiltered,
    workLaneSortMode,
    workLaneOrder,
  );
  // A machine that is offline after its short reconnect window is not listed
  // at all; it comes back with its rows when it reconnects. An ADE Cloud
  // computer that is only asleep stays listed, and so does one that was
  // deleted (`computerGone`): its lane and saved chats look like an asleep
  // computer's, with one "Computer deleted" mark (`rowShowsConnected`).
  // A machine this app still redials (inside its 3-minute window,
  // `applyReachability`) is not offline: its rows stay, dimmed and inert, as
  // on Lanes.
  const { reconnectingMachineIds } = useCrossMachineFreshness();
  // A machine installing an update is not offline either: its rows stay, as
  // for a redial, and its actions say "Updating <machine>…".
  const foreignTargetIds = useMemo(
    () => unionForeignRows.flatMap((row) => (rowShowsConnected(row) ? [] : [machineIdOfSlot(row.machineId)])),
    [unionForeignRows],
  );
  const updatingMachines = useMachinesUpdating(foreignTargetIds);
  const foreignRows = useMemo(
    () => unionForeignRows.filter((row) =>
      rowShowsConnected(row)
      || reconnectingMachineIds.includes(row.machineId)
      || updatingMachines.has(machineIdOfSlot(row.machineId))),
    [reconnectingMachineIds, unionForeignRows, updatingMachines],
  );
  // The one visible line of a machine being redialled, on its first lane:
  // when its list was last read, worked out now (nothing ticks; the next
  // snapshot or read renders it again). Keyed `machineId:laneId`.
  const reconnectSlices = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  const reconnectNoteByLaneKey = useMemo(() => {
    const notes = new Map<string, CloudLaneRowNote>();
    if (reconnectingMachineIds.length === 0 && updatingMachines.size === 0) return notes;
    const firstRows = firstRowPerMachine(
      foreignRows,
      (row) => row.machineId,
      (machineId) => reconnectingMachineIds.includes(machineId) || updatingMachines.has(machineIdOfSlot(machineId)),
    );
    for (const [machineId, row] of firstRows) {
      const updating = updatingMachines.get(machineIdOfSlot(machineId)) ?? null;
      notes.set(
        foreignLaneKey(machineId, row.lane.id),
        updating
          ? {
              label: "Updating",
              title: `${describeMachineUpdatingShort(row.machineName, updating)} Actions work again when the update finishes.`,
            }
          : reconnectingRowNote(row.machineName, sliceUpdatedAtMs(reconnectSlices?.[machineId]), "chats"),
      );
    }
    return notes;
  }, [foreignRows, reconnectSlices, reconnectingMachineIds, updatingMachines]);
  // A listed ADE Cloud computer is watched for its sleep and its wake. A
  // deleted one has neither.
  useCloudViewOnScreen(foreignRows.some((row) => !row.computerGone && (isCloudConnectionTarget(row.machineId) || isSavedChatsMachineId(row.machineId))));
  // The quiet marks of ADE Cloud lanes: "Computer deleted" (what happened as
  // its tooltip) and "Deleting soon" (the day). From the stores this list
  // already follows and the account's warning list; one read for the list,
  // never one per row, and each map keeps its identity while its marks hold.
  const cloudLanesWithoutComputer = useCloudLanesWithoutComputerRows();
  const { deletedByLaneId, deletingSoonByLaneId } = useCloudLaneRowNotes(cloudLanesWithoutComputer);
  // Pricing v3: what an awake cloud lane's computer costs now, when no mark above says more.
  const priceByLaneId = useCloudLanePriceNotes();
  const laneMarkOf = useCallback(
    (row: Pick<CrossMachineLaneRow, "computerGone" | "machineId"> | null | undefined, laneId: string): CloudLaneRowNote | null => (
      row?.computerGone
        ? deletedByLaneId.get(laneId) ?? COMPUTER_DELETED_ROW_NOTE
        : (row ? reconnectNoteByLaneKey.get(foreignLaneKey(row.machineId, laneId)) : undefined)
          ?? deletingSoonByLaneId.get(laneId) ?? null
    ),
    [deletedByLaneId, deletingSoonByLaneId, reconnectNoteByLaneKey],
  );
  // Lane headers only: a session card that names its lane carries the marks, never the price.
  const laneNoteOf = useCallback(
    (row: Pick<CrossMachineLaneRow, "computerGone" | "machineId"> | null | undefined, laneId: string): CloudLaneRowNote | null => (
      laneMarkOf(row, laneId) ?? (row?.computerGone ? null : priceByLaneId.get(laneId) ?? null)
    ),
    [laneMarkOf, priceByLaneId],
  );
  // No copy of the repository online: the list reads nothing and says so.
  const tabCopyPin = useTabCopyPin();
  // The phase of the tab machine's link (`shared/remoteConnectionPhase.ts`).
  const tabBinding = useAppStore((state) => state.projectBinding);
  const tabPhase = useRemoteTargetPhase(tabBinding?.kind === "remote" ? tabBinding.targetId : null);
  const tabMachineName = tabBinding?.kind === "remote" ? tabBinding.runtimeName || "the machine" : null;
  // The tab has no address and ADE is dialing its machine again: its rows are
  // what it last sent and read-only, and the list says "reconnecting", not "no
  // computer". Only `redialing` gates rows: calls made while `held` still go
  // out (main holds them for the redial).
  const reconnectingMachineName = !tabCopyPin && tabPhase === "redialing" ? tabMachineName : null;
  // The calm line says so earlier: from the moment the link is declared down
  // (`held` or `redialing`), or once the tab's open has waited long. A line
  // only; it gates nothing.
  const tabOpenWaitingLong = useTabOpenWaitingLong(tabBinding?.kind === "remote" ? tabBinding.key : null);
  const reconnectingBannerName = reconnectingMachineName != null || tabPhase === "held" || tabPhase === "redialing" || tabOpenWaitingLong
    ? tabMachineName
    : null;
  // The tab's machine is installing an update: the same calm line says
  // "Updating <machine>…" instead (`resolveMachineUpdatingState`, fail-closed).
  const tabUpdatingVerdict = useMachineUpdatingVerdict(tabBinding?.kind === "remote" ? { targetId: tabBinding.targetId } : null);
  const tabUpdatingTitle = tabMachineName && tabUpdatingVerdict.updating && (reconnectingBannerName != null || !tabCopyPin)
    ? describeMachineUpdatingShort(tabMachineName, tabUpdatingVerdict)
    : null;
  const machineWaitTitle = tabUpdatingTitle ?? (reconnectingBannerName ? `Reconnecting to ${reconnectingBannerName}…` : null);
  // The tab's machine turned this device away (its pairing is out of date, or
  // the account would not vouch for it): no redial fixes that, so the list
  // says what happened and offers the step that does.
  const tabFixFailure = useRemoteTargetPersonFixFailure(tabBinding?.kind === "remote" ? tabBinding.targetId : null);
  const tabFix = !tabCopyPin && !reconnectingMachineName && tabFixFailure && tabBinding?.kind === "remote"
    ? {
      title: `Can't reach ${tabBinding.runtimeName || "the machine"}`,
      detail: tabFixFailure.message,
      actionLabel: tabFixFailure.failure === "pairing" ? "Pair again" : "Show machine",
      open: () => openConnectionsPanel({ tab: "machines", machineId: tabBinding.targetId }),
    }
    : null;
  // Standalone callers can omit the hook's full-roster filing map, so keep the
  // foreign slice fresh here as well. The normal Work path supplies the map and
  // its own timer; this fallback timer prevents a foreign snooze from staying
  // visible until an unrelated store update when the pane is rendered alone.
  const foreignSessionsForFiling = useMemo(() => {
    const seen = new Set<string>();
    const sessions: TerminalSessionSummary[] = [];
    for (const session of allSessionsUnfiltered) {
      if (seen.has(session.id)) continue;
      seen.add(session.id);
      sessions.push(session);
    }
    for (const row of foreignRows) {
      for (const session of row.sessions) {
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        sessions.push(session);
      }
    }
    return sessions;
  }, [allSessionsUnfiltered, foreignRows]);
  const [foreignFilingEpoch, setForeignFilingEpoch] = useState(0);
  const foreignFilingNowMs = useMemo(() => {
    // Epoch covers the standalone fallback timer. The Work path supplies a
    // complete filing map and never arms that timer, so reading the map here
    // is what lets nesting share the same tick that moved a parent out of
    // snoozedFiltered — otherwise nowMs stays at mount time and a lapsed
    // snooze still looks live to quiet-parent pull-up.
    void foreignFilingEpoch;
    void effectiveFilingBucketsProp;
    return Date.now();
  }, [effectiveFilingBucketsProp, foreignFilingEpoch]);
  useEffect(() => {
    // The normal Work hook already arms the complete-roster timer and supplies
    // its refreshed map. This local timer is only the standalone-pane fallback.
    if (
      effectiveFilingBucketsProp
      && foreignSessionsForFiling.every((session) => effectiveFilingBucketsProp.has(session.id))
    ) return undefined;
    const deadlineMs = nextSnoozeDeadlineMs(foreignSessionsForFiling);
    if (deadlineMs == null) return undefined;
    const delay = Math.min(
      Math.max(deadlineMs - Date.now(), 250),
      FOREIGN_SNOOZE_TICK_MAX_DELAY_MS,
    );
    const timer = window.setTimeout(() => setForeignFilingEpoch((value) => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [effectiveFilingBucketsProp, foreignFilingEpoch, foreignSessionsForFiling]);
  const filingBucketsForForeignSessions = useCallback(
    (sessions: readonly TerminalSessionSummary[]) => {
      // The Work hook's map covers the retained cross-machine roster. If a
      // standalone caller supplies only a partial map, derive this row from its
      // complete snapshot so parent/child relationships are still visible.
      if (
        effectiveFilingBucketsProp
        && sessions.every((session) => effectiveFilingBucketsProp.has(session.id))
      ) {
        return effectiveFilingBucketsProp;
      }
      return effectiveSessionFilingBuckets(sessions, foreignFilingNowMs);
    },
    [effectiveFilingBucketsProp, foreignFilingNowMs],
  );
  const [settleUndo, setSettleUndo] = useState<{ groups: SettleMachineGroup[]; count: number } | null>(null);
  const {
    trigger: triggerLaneContextMenu,
    triggerForeign: triggerForeignLaneContextMenu,
    menu: laneContextMenuPortal,
  } = useWorkLaneContextMenu({
    onToggleWorkPin: toggleWorkLanePinned,
    workPinnedLaneIds,
  });

  const isByLane = sessionListOrganization === "by-lane";
  const isByTime = sessionListOrganization === "by-time";
  // The board is only reachable when the caller actually supplied its columns:
  // a persisted `workViewMode: "board"` on a pane wired without board data must
  // fall back to the list rather than render four empty columns.
  const boardAvailable = Boolean(workBoardBuckets && setWorkViewMode);
  const isBoard = boardAvailable && workViewMode === "board";
  // True when the board takes this pane's own list area. With a `boardHost`
  // the board draws elsewhere and this pane keeps behaving as a list.
  const boardReplacesList = isBoard && boardHost === undefined;
  const guestShares = useLaneShareGuestShelfShares();
  const normalizedFilterLaneId = filterLaneId.trim();
  const laneFilterActive = normalizedFilterLaneId.length > 0 && normalizedFilterLaneId !== "all";
  const chipFiltersActive = !isWorkSessionFilterEmpty(workSessionFilters);
  const activeFilterCount = activeWorkSessionFilterLabels(workSessionFilters).length + (laneFilterActive ? 1 : 0);
  const [filterOpen, setFilterOpen] = useState(false);
  // The tab's own machine owns the local roster; every other machine that
  // reports this repo contributes union rows. Those are the machine choices.
  const activeMachineId = machineIdForBinding(projectBinding);
  const crossMachineEntries = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  // An ADE Cloud computer reads "ADE Cloud" in the machine filter.
  const machineLabelOf = useMachineLabelForMachine();
  const activeMachineLabel = useMachineLabelForBinding(projectBinding);
  // Every ADE Cloud computer is one "ADE Cloud" choice in the filter: the
  // person has no single cloud computers to pick from.
  const adeCloudIndex = useAdeCloudLaneComputers();
  const filterMachineIdOf = useCallback(
    (machineId: string, binding?: OpenProjectBinding | null): string => workFilterMachineId(machineId, binding, adeCloudIndex),
    [adeCloudIndex],
  );
  const activeFilterMachineId = filterMachineIdOf(activeMachineId, projectBinding);
  const selectedFilterMachineIds = workSessionFilters.machine;
  const machineFilterOptions = useMemo<WorkFilterMachineOption[]>(() => {
    // A computer with two checkouts has two slices; the filter lists the computer once.
    const byMachine = new Map<string, WorkFilterMachineOption>();
    for (const entry of Object.values(crossMachineEntries)) {
      // A deleted cloud computer's lanes are ADE Cloud lanes, as an asleep one's are.
      const machineId = entry.computerGone === true
        ? ADE_CLOUD_MACHINE_ID
        : filterMachineIdOf(machineIdOfSlot(entry.machineId), entry.binding);
      if (machineId === activeFilterMachineId) continue;
      const online = machineShowsConnected(entry);
      const known = byMachine.get(machineId);
      if (known) {
        known.online ||= online;
        continue;
      }
      // A sleeping cloud computer is not listed as offline: a send wakes it.
      byMachine.set(machineId, {
        id: machineId,
        name: machineId === ADE_CLOUD_MACHINE_ID
          ? ADE_CLOUD_NAME
          : machineLabelOf({ machineId, binding: entry.binding, name: entry.machineName }),
        online: machineId === ADE_CLOUD_MACHINE_ID ? true : online,
      });
    }
    // An own computer that is offline is not a choice: its work cannot open
    // from here. It stays while the filter still picks it, so it can be cleared.
    const others = [...byMachine.values()]
      .filter((option) => option.online || selectedFilterMachineIds.includes(option.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    return [
      {
        id: activeFilterMachineId,
        name: activeFilterMachineId === ADE_CLOUD_MACHINE_ID ? ADE_CLOUD_NAME : activeMachineLabel,
        online: activeFilterMachineId === ADE_CLOUD_MACHINE_ID ? true : crossMachineEntries[activeMachineId]?.online ?? true,
      },
      ...others,
    ];
  }, [activeFilterMachineId, activeMachineId, activeMachineLabel, crossMachineEntries, filterMachineIdOf, machineLabelOf, selectedFilterMachineIds]);
  // A machine that answers the connection but refuses the chat read would
  // otherwise just contribute nothing, which reads as "no chats there". Only
  // when it has nothing retained to show: a blip on a machine whose chats are
  // still listed is not worth a notice.
  // Machines whose failure notice the person closed. It stays closed until that
  // machine reads cleanly again, so the next failure is news and shows.
  const [dismissedMachineReadFailureIds, setDismissedMachineReadFailureIds] = useState<ReadonlySet<string>>(() => new Set());
  const failingMachineReads = useMemo(
    // Only while this pane shows other machines' chats at all: entries can
    // outlive the sync that filled them. One failed read is usually a machine
    // still waking after a reconnect; the notice waits for a second.
    () => (crossMachineSyncActive ? Object.values(crossMachineEntries) : []).flatMap((entry) =>
      entry.machineId !== activeMachineId
        && entry.online
        && entry.error
        && entry.sessions.length === 0
        && (entry.failedReads ?? 0) >= MACHINE_READ_FAILURE_NOTICE_THRESHOLD
        ? [{
          machineId: entry.machineId,
          machineName: entry.machineName,
          targetId: entry.targetId,
          // This computer's folders are read with no connection; name the folder.
          folderName: entry.binding?.kind === "local" ? entry.binding.displayName?.trim() || null : null,
          error: entry.error,
        }]
        : []),
    [activeMachineId, crossMachineEntries, crossMachineSyncActive],
  );
  useEffect(() => {
    setDismissedMachineReadFailureIds((prev) => {
      if (prev.size === 0) return prev;
      const failing = new Set(failingMachineReads.map((failure) => failure.machineId));
      const next = new Set([...prev].filter((machineId) => failing.has(machineId)));
      return next.size === prev.size ? prev : next;
    });
  }, [failingMachineReads]);
  const machineReadFailures = useMemo(
    () => failingMachineReads.filter((failure) => !dismissedMachineReadFailureIds.has(failure.machineId)),
    [dismissedMachineReadFailureIds, failingMachineReads],
  );
  const localMachineFilteredOut = workSessionFilters.machine.length > 0
    && !workSessionFilters.machine.includes(activeFilterMachineId);

  const filteredHandoffJobs = useMemo(() => {
    const filtered = handoffJobs.filter((job) => {
      // Once the real session this job is creating is visible in the list, the
      // placeholder must go — otherwise a handoff briefly reads as two new
      // sessions with one vanishing when the RPC settles (ADE-122).
      if (allSessionsUnfiltered.some((session) => handoffJobLikelyMaterialized(job, session))) {
        return false;
      }
      if (laneFilterActive && job.laneId !== normalizedFilterLaneId) return false;
      if (localMachineFilteredOut) return false;
      if (!handoffLaunchMatchesQuery(job, q)) return false;
      // A pending handoff is work in flight, so it belongs to the Running chip
      // and its target tool family. Apply lane-scoped chips too so placeholders
      // never escape a filter that hides the session they are about to become.
      if (workSessionFilters.status.length > 0 && !workSessionFilters.status.includes("running")) {
        return false;
      }
      if (
        workSessionFilters.tool.length > 0
        && !workSessionFilters.tool.includes(workToolFamily(job.targetToolType))
      ) return false;
      if (workSessionFilters.hasPr && !laneHasAnyPr(prsByLaneId, job.laneId)) return false;
      if (workSessionFilters.dirtyLane && !lanes.find((lane) => lane.id === job.laneId)?.status.dirty) {
        return false;
      }
      return true;
    });
    return filtered.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [
    allSessionsUnfiltered,
    handoffJobs,
    laneFilterActive,
    lanes,
    localMachineFilteredOut,
    normalizedFilterLaneId,
    prsByLaneId,
    q,
    workSessionFilters,
  ]);

  // A pin outranks settling, as it does for a lane: a pinned chat that was
  // settled stays in the active run (and in the Pinned group), not the shelf.
  const pinnedSettled = useMemo(
    () => (settledFiltered.some((session) => session.pinned) ? settledFiltered.filter((session) => session.pinned) : EMPTY_SESSIONS),
    [settledFiltered],
  );
  const visibleSettled = useMemo(
    () => (pinnedSettled.length > 0 ? settledFiltered.filter((session) => !session.pinned) : settledFiltered),
    [pinnedSettled, settledFiltered],
  );
  const visibleSnoozed = snoozedFiltered;
  const hasAnySessions =
    runningFiltered.length + awaitingInputFiltered.length + endedFiltered.length + pinnedSettled.length
      + visibleSettled.length + visibleSnoozed.length + filteredHandoffJobs.length > 0;

  const allSessions = useMemo(
    () => [...runningFiltered, ...awaitingInputFiltered, ...endedFiltered, ...pinnedSettled, ...visibleSnoozed, ...visibleSettled],
    [runningFiltered, awaitingInputFiltered, endedFiltered, pinnedSettled, visibleSnoozed, visibleSettled],
  );
  // Settled rows live in their own quiet tier: excluded from lane folders' main
  // run and from time buckets, rendered in a per-group settled tail instead.
  const settledIdSet = useMemo(
    () => new Set(visibleSettled.map((session) => session.id)),
    [visibleSettled],
  );
  // Snoozed rows get the same treatment one tier above settled: out of the main
  // run, into their own group/tail, so a snooze actually removes noise.
  const snoozedIdSet = useMemo(
    () => new Set(snoozedFiltered.map((session) => session.id)),
    [snoozedFiltered],
  );
  const quietIdSet = useMemo(() => {
    if (snoozedIdSet.size === 0) return settledIdSet;
    return new Set([...settledIdSet, ...snoozedIdSet]);
  }, [settledIdSet, snoozedIdSet]);
  // Quietness is a property of the full lane roster, not the search/filter
  // subset. Otherwise a filtered-out needs-you row can disappear from this
  // check and let the lane fold into a thin quiet header.
  //
  // Split per bucket, not just unioned: deciding WHICH bottom shelf a fully
  // quiet lane files into needs "all snoozed" and "all settled" separately.
  // Both come from `effectiveSessionFilingBuckets` (whose base rule is
  // `sessionFilingBucket` and which also folds settled-chat children) — so a
  // lane where everything is snoozed but one
  // row has raised its hand is not snoozed here either, for free.
  const unfilteredQuietBuckets = useMemo(() => {
    const snoozed = new Set<string>();
    const settled = new Set<string>();
    const all = new Set<string>();
    const buckets = effectiveFilingBucketsProp
      ?? effectiveSessionFilingBuckets(allSessionsUnfiltered);
    for (const session of allSessionsUnfiltered) {
      const bucket = buckets.get(session.id) ?? null;
      if (bucket === "snoozed") {
        snoozed.add(session.id);
        all.add(session.id);
      } else if (filesAsSettled(bucket, session)) {
        settled.add(session.id);
        all.add(session.id);
      }
    }
    return { snoozed, settled, all };
  }, [allSessionsUnfiltered, effectiveFilingBucketsProp]);
  const unfilteredQuietIdSet = unfilteredQuietBuckets.all;
  const unfilteredSessionsByLane = useMemo(() => {
    const map = new Map<string, TerminalSessionSummary[]>();
    for (const session of allSessionsUnfiltered) {
      const list = map.get(session.laneId) ?? [];
      list.push(session);
      map.set(session.laneId, list);
    }
    return map;
  }, [allSessionsUnfiltered]);
  const visibleSessionIdSet = useMemo(
    () => new Set(allSessions.map((session) => session.id)),
    [allSessions],
  );
  // Same-lane `spawnKind: "subagent"` chats nest under the parent in by-lane
  // list mode only. Status, time, and the board stay flat so a swarm cannot
  // hide inside a column that is supposed to be one row per session.
  const nestSubagents = isByLane && !boardReplacesList;
  // One filing pass for the local by-lane list: filed subagents, attached
  // shells, and the ids that must not also render as top-level cards.
  const workNesting = useMemo(
    () => buildWorkNesting(allSessions, {
      visibleParentIds: visibleSessionIdSet,
      nestSubagents,
      nowMs: foreignFilingNowMs,
    }),
    [allSessions, nestSubagents, visibleSessionIdSet, foreignFilingNowMs],
  );
  const unfilteredNesting = useMemo(
    () => buildWorkNesting(allSessionsUnfiltered, {
      nestSubagents,
      nowMs: foreignFilingNowMs,
    }),
    [allSessionsUnfiltered, nestSubagents, foreignFilingNowMs],
  );
  const unfilteredForeignNestingByCompositeId = useMemo(() => {
    const map = new Map<string, WorkNesting<TerminalSessionSummary>>();
    for (const row of foreignRows) {
      map.set(
        `${row.machineId}:${row.lane.id}`,
        buildWorkNesting(row.sessions, { nestSubagents, nowMs: foreignFilingNowMs }),
      );
    }
    return map;
  }, [foreignRows, nestSubagents, foreignFilingNowMs]);
  // Live-children badge: count, per spawner id, its still-running spawned chats.
  // Counts from the UNFILTERED session list (not `allSessions`, which is already
  // search/lane-filtered) so hiding a running child by filter does not undercount
  // its visible parent's badge. No extra fetch; clears as children go terminal.
  // "Running" is the child row's own status (its turn is under way), not an
  // open session: a child whose row reads Done is not still running.
  const liveChildrenByParentId = useMemo(() => {
    const map = new Map<string, number>();
    for (const session of allSessionsUnfiltered) {
      const parentId = session.orchestrationParentSessionId;
      if (!parentId || parentId === session.id) continue;
      if (sessionStatusBucket(canonicalInputFromSummary(session)) !== "running") continue;
      map.set(parentId, (map.get(parentId) ?? 0) + 1);
    }
    return map;
  }, [allSessionsUnfiltered]);
  // Parent-title lookup for the sidebar lineage glyph tooltip. Keyed off the
  // UNFILTERED list so a spawned child can still name its parent even when the
  // parent is hidden by the current search/lane filter.
  const sessionTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of allSessionsUnfiltered) {
      map.set(session.id, primarySessionLabel(session));
    }
    return map;
  }, [allSessionsUnfiltered]);
  const handoffTimeBuckets = useMemo(() => bucketHandoffJobsByTime(filteredHandoffJobs), [filteredHandoffJobs]);
  const selectedCount = selectedSessionIds?.size ?? 0;
  const selectedSessions = useMemo(
    () => {
      if (!selectedSessionIds?.size) return [];
      const selected = allSessions.filter((session) => selectedSessionIds.has(session.id));
      // Foreign rows are selectable exactly like local ones, so the bulk button
      // counts have to see them too. Reading only `allSessions` (the active
      // binding's roster) made a selection of another machine's rows report
      // zero deletable sessions, so the header offered no Delete button at all.
      const seen = new Set(selected.map((session) => session.id));
      for (const row of foreignRows) {
        for (const session of row.sessions) {
          if (selectedSessionIds.has(session.id) && !seen.has(session.id)) {
            seen.add(session.id);
            selected.push(session);
          }
        }
      }
      return selected;
    },
    [allSessions, foreignRows, selectedSessionIds],
  );
  const selectedRunningCount = selectedSessions.filter(canBulkStopSession).length;
  const selectedDeletableCount = selectedSessions.filter(canBulkDeleteSession).length;
  // Bulk settle targets at-rest rows only — actively working sessions are not
  // "done" merely because they lack a settled marker.
  // Which machine each selected row lives on, for the bulk settle: the tab's
  // own roster takes the unpinned route (pin null); another machine's row goes
  // to that machine through its `foreignRow.binding`. A foreign row with no
  // binding cannot be reached at all, so it is left out of the settle.
  const foreignRowBySessionId = useMemo(() => {
    const map = new Map<string, CrossMachineLaneRow>();
    for (const row of foreignRows) {
      for (const session of row.sessions) map.set(session.id, row);
    }
    return map;
  }, [foreignRows]);
  // The same parent-title lookup for another machine's rows: a child names
  // its parent from that machine's own chats, in any of its lanes.
  const foreignSessionTitleByMachine = useMemo(() => {
    const byMachine = new Map<string, Map<string, string>>();
    for (const row of foreignRows) {
      let titles = byMachine.get(row.machineId);
      if (!titles) {
        titles = new Map<string, string>();
        byMachine.set(row.machineId, titles);
      }
      for (const session of row.sessions) titles.set(session.id, primarySessionLabel(session));
    }
    return byMachine;
  }, [foreignRows]);
  // The parent's name for a child row: from the child's own machine, or, for a
  // parent on another computer (`remote:<device>:<chat>`), from whichever
  // machine lists that chat.
  const parentTitleFor = useCallback((parentId: string | null | undefined, machineId: string | null): string | null => {
    const id = parentChatRowId(parentId);
    if (!id) return null;
    const own = machineId ? foreignSessionTitleByMachine.get(machineId)?.get(id) : sessionTitleById.get(id);
    if (own || id === parentId?.trim()) return own ?? null;
    const local = sessionTitleById.get(id);
    if (local) return local;
    for (const titles of foreignSessionTitleByMachine.values()) {
      const title = titles.get(id);
      if (title) return title;
    }
    return null;
  }, [foreignSessionTitleByMachine, sessionTitleById]);
  const selectedSettleableSessions = useMemo(() => {
    // Bulk settle stays scoped to the host roster's rows; each machine's
    // share goes to that machine (see `settleSessions`).
    const localIds = new Set(allSessions.map((session) => session.id));
    return selectedSessions.filter((session) =>
      (localIds.has(session.id) || foreignRowBySessionId.get(session.id)?.binding != null)
      && !session.settledAt
      && sessionStatusBucket(canonicalInputFromSummary(session)) !== "running"
      && !sessionNeedsYou(canonicalInputFromSummary(session)));
  }, [allSessions, foreignRowBySessionId, selectedSessions]);
  const quietlyAwaitingSessions = useMemo(
    () => awaitingInputFiltered.filter(
      (session) => !sessionNeedsYou(canonicalInputFromSummary(session)),
    ),
    [awaitingInputFiltered],
  );
  const selectedSettleCount = selectedSettleableSessions.length;
  // `settleMany` takes the ids of one machine, so the selection is split by
  // the machine each row lives on, and every machine gets its call at once. A
  // machine that fails does not stop the others; the toast names it. A row
  // with no known machine is not sent.
  // Another machine's rows come from the cross-machine union, which re-reads
  // on its own slow cadence. Ask it for those machines now, so a settled row
  // moves at once and not on the next poll.
  const rereadForeignMachines = useCallback((groups: readonly SettleMachineGroup[]) => {
    const machineIds = new Set<string>();
    for (const group of groups) {
      for (const id of group.ids) {
        const machineId = foreignRowBySessionId.get(id)?.machineId;
        if (machineId) machineIds.add(machineId);
      }
    }
    for (const machineId of machineIds) requestCrossMachineLanesForMachine(machineId);
  }, [foreignRowBySessionId]);
  const settleSessions = useCallback(async (sessions: readonly TerminalSessionSummary[]) => {
    const { groups: byMachine, unrouted } = groupByMachine(sessions, resolveSessionRuntimePin);
    if (unrouted.length > 0) {
      console.warn("[SessionListPane] bulk settle skipped rows with no machine", { count: unrouted.length });
    }
    const groups: SettleMachineGroup[] = byMachine.map(({ pin, items }) => ({
      pin,
      machineName: settleMachineName(pin),
      ids: items.map((session) => session.id),
    }));
    // Each row shows settled at once; a machine that refuses a row (or fails)
    // puts it back. `settleMany` answers with the ids it changed.
    const partialFailures: PartialSettleFailure[] = [];
    const results = await Promise.allSettled(groups.map((group) => withOptimisticLifecycle(
      group.ids,
      settleLifecyclePatch(),
      async () => {
        const savedMachineKey = savedChatsSettleMachineKey(group.pin);
        if (!savedMachineKey) return window.ade.sessions.settleMany(group.ids, group.pin);
        try {
          return await settleSavedCloudChats(savedMachineKey, group.ids, true, group.pin);
        } catch (error) {
          // Earlier batches reached the account; keep those rows settled and
          // let Undo cover them, while the later rows roll back.
          if (error instanceof PartialSavedChatsSettleError) {
            partialFailures.push({ group, error });
            return [...error.changed];
          }
          throw error;
        }
      },
      { action: "settle", applied: (changed) => changed },
    )));
    const settledGroups: SettleMachineGroup[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value.length > 0) {
        settledGroups.push({ ...groups[index]!, ids: result.value });
      }
    });
    const count = settledGroups.reduce((total, group) => total + group.ids.length, 0);
    if (count > 0) setSettleUndo({ groups: settledGroups, count });
    rereadForeignMachines(settledGroups);
    reportSettleFailures("Settle", groups, results, partialFailures);
  }, [rereadForeignMachines, resolveSessionRuntimePin]);
  const undoSettle = useCallback(async () => {
    const groups = settleUndo?.groups ?? [];
    if (!groups.length) return;
    setSettleUndo(null);
    const partialFailures: PartialSettleFailure[] = [];
    const results = await Promise.allSettled(groups.map((group) => withOptimisticLifecycle(
      group.ids,
      unsettleLifecyclePatch(),
      async (): Promise<string[]> => {
        const savedMachineKey = savedChatsSettleMachineKey(group.pin);
        if (savedMachineKey) {
          try {
            return await settleSavedCloudChats(savedMachineKey, group.ids, false, group.pin);
          } catch (error) {
            if (error instanceof PartialSavedChatsSettleError) {
              partialFailures.push({ group, error });
              return [...error.changed];
            }
            throw error;
          }
        }
        await window.ade.sessions.unsettleMany(group.ids, group.pin);
        return [...group.ids];
      },
      { action: "unsettle", applied: (changed) => changed },
    )));
    rereadForeignMachines(groups);
    reportSettleFailures("Undo settle", groups, results, partialFailures);
  }, [rereadForeignMachines, settleUndo]);
  useEffect(() => {
    if (!settleUndo) return;
    const timeout = window.setTimeout(() => setSettleUndo(null), 8_000);
    return () => window.clearTimeout(timeout);
  }, [settleUndo]);
  const laneById = useMemo(() => {
    const map = new Map<string, LaneSummary>();
    for (const lane of lanes) map.set(lane.id, lane);
    return map;
  }, [lanes]);
  const handoffJobsByLaneId = useMemo(() => {
    const map = new Map<string, HandoffLaunchJob[]>();
    for (const job of filteredHandoffJobs) {
      const list = map.get(job.laneId) ?? [];
      list.push(job);
      map.set(job.laneId, list);
    }
    return map;
  }, [filteredHandoffJobs]);
  const unfilteredHandoffCountByLaneId = useMemo(() => {
    const map = new Map<string, number>();
    for (const job of handoffJobs) {
      if (allSessionsUnfiltered.some((session) => handoffJobLikelyMaterialized(job, session))) continue;
      map.set(job.laneId, (map.get(job.laneId) ?? 0) + 1);
    }
    return map;
  }, [allSessionsUnfiltered, handoffJobs]);

  /**
   * A lane whose every session is snoozed or settled. The relationship-aware
   * `effectiveSessionFilingBuckets` wrapper uses `sessionFilingBucket` for each
   * row and yields to `needs_you`, so a lane can never read as quiet while
   * something in it is waiting on the user.
   *
   * Deliberately computed from the UNFILTERED roster: quietness describes the
   * lane, not the current search/chip view, or a filtered-out needs-you row
   * would let a busy lane collapse into a thin quiet header.
   */
  const isLaneQuiet = useCallback((laneId: string) => {
    const fullList = unfilteredSessionsByLane.get(laneId) ?? [];
    return fullList.length > 0
    && (unfilteredHandoffCountByLaneId.get(laneId) ?? 0) === 0
    && fullList.every((session) => unfilteredQuietIdSet.has(session.id));
  }, [unfilteredHandoffCountByLaneId, unfilteredQuietIdSet, unfilteredSessionsByLane]);

  const workPinnedLaneIdSet = useMemo(
    () => new Set(workPinnedLaneIds),
    [workPinnedLaneIds],
  );

  // The stall and wake rules depend on time passing, not on new data. Foreign
  // rows count too: a missed wake on another machine must unfold its lane here.
  const clockSessions = useMemo(
    () => (foreignRows.length === 0
      ? allSessionsUnfiltered
      : [...allSessionsUnfiltered, ...foreignRows.flatMap((row) => row.sessions)]),
    [allSessionsUnfiltered, foreignRows],
  );
  const stallNowMs = useTurnStallClock(clockSessions);

  /**
   * Chats a busy subagent keeps open, so their row reads Waiting like the lane
   * and the board. Each machine's roster is indexed on its own: a subagent only
   * nests under a parent on the same machine and lane.
   */
  const busySubagentParentIds = useMemo(() => {
    const ids = parentsWithBusySubagents(allSessionsUnfiltered, stallNowMs);
    const foreignByMachine = new Map<string, TerminalSessionSummary[]>();
    for (const row of foreignRows) {
      const list = foreignByMachine.get(row.machineId) ?? [];
      list.push(...row.sessions);
      foreignByMachine.set(row.machineId, list);
    }
    for (const sessions of foreignByMachine.values()) {
      for (const id of parentsWithBusySubagents(sessions, stallNowMs)) ids.add(id);
    }
    return ids;
  }, [allSessionsUnfiltered, foreignRows, stallNowMs]);

  /**
   * Each local lane's rolled-up focus status and whether it folds into the
   * Working shelf (`summarizeLaneFocus`). Read from the unfiltered roster for
   * the same reason `isLaneQuiet` is: a lane must not change shelves as the
   * user types in search.
   */
  const laneFocusByLaneId = useMemo(() => {
    const map = new Map<string, WorkLaneFocus>();
    const filingBuckets = effectiveFilingBucketsProp ?? effectiveSessionFilingBuckets(allSessionsUnfiltered);
    for (const [laneId, roster] of unfilteredSessionsByLane) {
      map.set(laneId, summarizeLaneFocus({
        sessions: roster,
        filingBuckets,
        laneWaiting: lanePrWaitingReason(boundMachineLanePrs(prsByLaneId, laneId)) !== null,
        seenAtBySessionId: workSeenAtBySessionId,
        nestedSessionIds: unfilteredNesting.excludedTopLevelIds,
        busySubagentParentIds,
        launching: unfilteredHandoffCountByLaneId.get(laneId) ?? 0,
        nowMs: stallNowMs,
      }));
    }
    return map;
  }, [
    allSessionsUnfiltered,
    effectiveFilingBucketsProp,
    prsByLaneId,
    stallNowMs,
    unfilteredHandoffCountByLaneId,
    unfilteredNesting.excludedTopLevelIds,
    busySubagentParentIds,
    unfilteredSessionsByLane,
    workSeenAtBySessionId,
  ]);
  const foldBusyLanesActive = workFoldBusyLanes && isByLane;
  const focusPagerShown = Boolean(focusPager && foldBusyLanesActive && workFocusGrid);
  /**
   * Local lanes in the Working shelf. Pins never fold: a pin is the user's
   * "keep this on screen". The primary lane folds like any other lane.
   */
  const foldedLaneIds = useMemo(() => {
    const set = new Set<string>();
    if (!foldBusyLanesActive) return set;
    for (const [laneId, focus] of laneFocusByLaneId) {
      if (!focus.folds || workPinnedLaneIdSet.has(laneId)) continue;
      set.add(laneId);
    }
    return set;
  }, [foldBusyLanesActive, laneFocusByLaneId, workPinnedLaneIdSet]);

  /**
   * The Focus grid's chats: every unsettled, unsnoozed, non-working agent chat
   * in lanes Focus left unfolded, partitioned into urgent rows and Done rows
   * after the user's own filters. Empty while Focus is off.
   */
  const focusQueueBuckets = useMemo(() => {
    if (!foldBusyLanesActive) return EMPTY_FOCUS_BUCKETS;
    const filingBuckets = effectiveFilingBucketsProp ?? effectiveSessionFilingBuckets(allSessionsUnfiltered);
    return workFocusQueueBuckets({
      sessions: allSessions,
      filingBuckets,
      foldedLaneIds,
      laneWaiting: (laneId) => lanePrWaitingReason(boundMachineLanePrs(prsByLaneId, laneId)) !== null,
      seenAtBySessionId: workSeenAtBySessionId,
      nestedSessionIds: unfilteredNesting.excludedTopLevelIds,
      busySubagentParentIds,
      nowMs: stallNowMs,
    });
  }, [
    stallNowMs,
    allSessions,
    allSessionsUnfiltered,
    effectiveFilingBucketsProp,
    foldBusyLanesActive,
    foldedLaneIds,
    prsByLaneId,
    unfilteredNesting.excludedTopLevelIds,
    busySubagentParentIds,
    workSeenAtBySessionId,
  ]);

  // Foreign lanes worth a row: ones with chats, after the same search, lane, and
  // chip filters the local list applies. Lanes elsewhere with nothing running
  // stay out of the sidebar — the union is about work in flight, not an inventory.
  //
  // This is the RENDER list. Anything deciding a lane's SHAPE rather than its
  // visibility must read `foreignRows` instead, so the column does not reshape
  // as the user types (see `headerlessLaneIds`).
  const visibleForeignRows = useMemo(() => {
    if (foreignRows.length === 0) return EMPTY_FOREIGN_ROWS;
    const query = q.trim().toLowerCase();
    const nowMs = foreignFilingNowMs;
    const rows: CrossMachineLaneRow[] = [];
    for (const row of foreignRows) {
      if (laneFilterActive && row.lane.id !== normalizedFilterLaneId) continue;
      const effectiveFilingBuckets = filingBucketsForForeignSessions(row.sessions);
      const matched = query || chipFiltersActive
        ? row.sessions.filter((session) => {
            if (query && !`${primarySessionLabel(session)} ${row.lane.name} ${laneDisplayName(row.lane)}`.toLowerCase().includes(query)) {
              return false;
            }
            return !chipFiltersActive || matchesWorkSessionFilters(session, workSessionFilters, {
              nowMs,
              // PR summaries are local to the active runtime. Fail closed for a
              // remote lane instead of incorrectly treating an unknown PR as open.
              laneHasPr: () => false,
              laneIsDirty: (laneId) => laneId === row.lane.id && row.lane.status.dirty,
              machineId: row.computerGone ? ADE_CLOUD_MACHINE_ID : filterMachineIdOf(machineIdOfSlot(row.machineId), row.binding),
              effectiveFilingBuckets,
            });
          })
        : row.sessions;
      // A filter that removed nothing keeps the original array, so the row below
      // stays referentially identical instead of being rebuilt every keystroke.
      const sessions = matched.length === row.sessions.length ? row.sessions : matched;
      if (sessions.length === 0) continue;
      // Another machine's Primary is still a Primary: it takes the same reserved
      // purple as this machine's, which is what makes "purple = Primary" hold
      // across the whole union.
      const lane = row.lane.laneType === "primary" && row.lane.color !== resolveLaneAccentColor(row.lane)
        ? { ...row.lane, color: resolveLaneAccentColor(row.lane) }
        : row.lane;
      rows.push(sessions === row.sessions && lane === row.lane ? row : { ...row, lane, sessions });
    }
    return rows.length > 0 ? rows : EMPTY_FOREIGN_ROWS;
  }, [chipFiltersActive, filingBucketsForForeignSessions, filterMachineIdOf, foreignFilingNowMs, foreignRows, laneFilterActive, normalizedFilterLaneId, q, workSessionFilters]);

  // Flat organizations use the same loaded roster as the lane view. Keep
  // each foreign row's owner so selection and actions remain machine-scoped.
  const flatLists = useMemo(() => {
    const rows = new Map<string, CrossMachineLaneRow>();
    const result = {
      pinned: EMPTY_SESSIONS,
      running: [...runningFiltered], awaiting: [...awaitingInputFiltered], ended: [...endedFiltered],
      snoozed: [...visibleSnoozed], settled: [...visibleSettled], rows,
    };
    if (isByLane) return result;
    const seen = new Set(allSessionsUnfiltered.map((session) => session.id));
    const fullRows = new Map(foreignRows.map((row) => [foreignLaneKey(row.machineId, row.lane.id), row]));
    for (const row of visibleForeignRows) {
      const key = foreignLaneKey(row.machineId, row.lane.id);
      const fullRow = fullRows.get(key) ?? row;
      const fullNesting = unfilteredForeignNestingByCompositeId.get(key);
      const nesting = row.sessions === fullRow.sessions && fullNesting
        ? fullNesting
        : buildWorkNesting(row.sessions, { nestSubagents: false, nowMs: foreignFilingNowMs });
      // File against the complete roster even when search hides a parent;
      // attached shells stay in that chat's actions pane while it is visible.
      const quiet = partitionQuietSessions(row.sessions, filingBucketsForForeignSessions(fullRow.sessions));
      for (const [bucket, sessions] of [["active", quiet.active], ["snoozed", quiet.snoozed], ["settled", quiet.settled]] as const) {
        for (const session of sessions) {
          if (seen.has(session.id) || nesting.excludedTopLevelIds.has(session.id)) continue;
          seen.add(session.id);
          rows.set(session.id, row);
          if (bucket !== "active") result[bucket].push(session);
          else {
            const status = sessionStatusBucket(canonicalInputFromSummary(session));
            result[status === "running" ? "running" : status === "awaiting-input" ? "awaiting" : "ended"].push(session);
          }
        }
      }
    }
    // Pinned chats, from every machine, lead the list in their own group.
    // Snoozed ones stay snoozed: the snooze is the newer, explicit choice.
    const pinned = [...result.running, ...result.awaiting, ...result.ended, ...pinnedSettled]
      .filter((session) => session.pinned);
    if (pinned.length > 0) {
      result.pinned = pinned;
      result.running = result.running.filter((session) => !session.pinned);
      result.awaiting = result.awaiting.filter((session) => !session.pinned);
      result.ended = result.ended.filter((session) => !session.pinned);
    }
    return result;
  }, [runningFiltered, awaitingInputFiltered, endedFiltered, pinnedSettled, visibleSnoozed, visibleSettled,
    isByLane, allSessionsUnfiltered, foreignRows, visibleForeignRows, unfilteredForeignNestingByCompositeId,
    foreignFilingNowMs, filingBucketsForForeignSessions]);
  const timeBuckets = useMemo(
    () => bucketByTime([...flatLists.running, ...flatLists.awaiting, ...flatLists.ended]),
    [flatLists],
  );

  /**
   * The board shows the same union the sidebar does. The hook's buckets stay
   * the bound machine only — a foreign lane's CI must not park a local row —
   * and each other machine is filed with `partitionRosterForBoard` against
   * that machine's own PRs, then appended in sidebar order.
   */
  const boardUnion = useMemo(() => {
    if (!workBoardBuckets) {
      return {
        buckets: null,
        waitingReasons: workBoardWaitingReasons,
        sessionRow: EMPTY_FOREIGN_SESSION_ROWS,
      };
    }
    const sessionRow = new Map<string, CrossMachineLaneRow>();
    const localIds = new Set<string>();
    for (const column of WORK_BOARD_COLUMNS) {
      for (const session of workBoardBuckets[column.key]) localIds.add(session.id);
    }
    for (const row of visibleForeignRows) {
      for (const session of row.sessions) {
        if (localIds.has(session.id) || sessionRow.has(session.id)) continue;
        sessionRow.set(session.id, row);
      }
    }
    if (sessionRow.size === 0) {
      return {
        buckets: workBoardBuckets,
        waitingReasons: workBoardWaitingReasons,
        sessionRow: EMPTY_FOREIGN_SESSION_ROWS,
      };
    }
    const sessionsByMachine = new Map<string, TerminalSessionSummary[]>();
    for (const row of visibleForeignRows) {
      const list = sessionsByMachine.get(row.machineId) ?? [];
      if (!sessionsByMachine.has(row.machineId)) sessionsByMachine.set(row.machineId, list);
      for (const session of row.sessions) {
        if (sessionRow.get(session.id) === row) list.push(session);
      }
    }
    const fullSessionsByMachine = new Map<string, TerminalSessionSummary[]>();
    for (const row of foreignRows) {
      const list = fullSessionsByMachine.get(row.machineId) ?? [];
      if (!fullSessionsByMachine.has(row.machineId)) fullSessionsByMachine.set(row.machineId, list);
      list.push(...row.sessions);
    }
    const { buckets, waitingReasons } = appendForeignMachinesToBoard({
      buckets: workBoardBuckets,
      waitingReasons: workBoardWaitingReasons,
      nowMs: foreignFilingNowMs,
      machines: [...sessionsByMachine.entries()].map(([machineId, sessions]) => ({
        sessions,
        rosterSessions: fullSessionsByMachine.get(machineId) ?? sessions,
        filingBuckets: filingBucketsForForeignSessions(fullSessionsByMachine.get(machineId) ?? sessions),
        laneWaitingReason: (laneId) => lanePrWaitingReason(
          lanePrsForMachine(prsByLaneId, machineId, laneId),
        ),
      })),
    });
    return { buckets, waitingReasons, sessionRow };
  }, [
    filingBucketsForForeignSessions,
    foreignFilingNowMs,
    foreignRows,
    prsByLaneId,
    visibleForeignRows,
    workBoardBuckets,
    workBoardWaitingReasons,
  ]);

  /**
   * Which shelf a CROSS-MACHINE lane files into, or null to stay in the inbox.
   *
   * The shelving rule has to be one rule — "a lane whose sessions are all quiet
   * goes to the shelf" — or it silently becomes "…unless the work happens to
   * live on another machine", which is exactly the bug this fixes. So the quiet
   * test is not re-implemented here: `partitionQuietSessions` runs the same
   * relationship-aware `effectiveSessionFilingBuckets` derivation the local
   * path runs through, which gives foreign lanes the yield-to-`needs_you`,
   * settled-beats-ended, and settled-chat-child precedence for free.
   *
   * Offline is deliberately NOT consulted. A dropped machine's rows can still
   * report "running" — that is only the last thing that machine said before it
   * went away — so reachability is orthogonal to whether the work is done.
   * Both halves of that:
   *   - offline must not BLOCK a demotion: if every row is quiet the lane files
   *     exactly as it would with the machine awake, because the sleeping Mac
   *     has no opinion about work already settled;
   *   - offline must not FORCE one either: a row last reported as running keeps
   *     its lane upstairs. Hence this reads `fullQuiet.active` rather than
   *     `foreignRowHasLiveWork`, which folds `online` in on purpose — but only
   *     for the COLLAPSE default, where "unreachable" really does mean "not
   *     live right now".
   *
   * Recomputed per render rather than memoized, like the partition it replaced:
   * quietness is a function of `Date.now()` (snooze windows lapse), and a memo
   * keyed on the row array would keep serving a verdict taken before expiry.
   */
  const foreignLaneShelving: ForeignLaneEntry[] = visibleForeignRows.map((row) => {
    const compositeLaneId = `${row.machineId}:${row.lane.id}`;
    // Search and chip filters can hide the parent that makes an attached child
    // settled. Resolve relationships against the complete foreign row first,
    // then partition the visible slice with that same map. This keeps both the
    // shelf decision and the rendered child card on the sidebar's filing rule.
    const fullRow = foreignRows.find(
      (candidate) => `${candidate.machineId}:${candidate.lane.id}` === compositeLaneId,
    ) ?? row;
    const effectiveFilingBuckets = filingBucketsForForeignSessions(fullRow.sessions);
    const fullQuiet = partitionQuietSessions(fullRow.sessions, effectiveFilingBuckets);
    const nowMs = foreignFilingNowMs;
    const fullNesting = unfilteredForeignNestingByCompositeId.get(compositeLaneId)
      ?? buildWorkNesting(fullRow.sessions, { nestSubagents, nowMs });
    // File from the visible slice so a search-hidden parent cannot keep a
    // still-visible child filed away. Shelf from the full row so nested
    // settled helpers cannot flip a snoozed parent into Settled.
    const nesting = row.sessions === fullRow.sessions
      ? fullNesting
      : buildWorkNesting(row.sessions, {
          visibleParentIds: new Set(row.sessions.map((session) => session.id)),
          nestSubagents,
          nowMs,
        });
    const quiet = row.sessions === fullRow.sessions
      ? fullQuiet
      : partitionQuietSessions(row.sessions, effectiveFilingBuckets);
    const excluded = fullNesting.excludedTopLevelIds;
    // A foreign lane has no local PR snapshot, so its running rows read
    // Working rather than Waiting; both fold alike.
    const focus = summarizeLaneFocus({
      sessions: fullRow.sessions,
      filingBuckets: effectiveFilingBuckets,
      laneWaiting: false,
      seenAtBySessionId: workSeenAtBySessionId,
      nestedSessionIds: excluded,
      busySubagentParentIds,
      nowMs: stallNowMs,
    });
    const shelf = ((): WorkLaneShelf | null => {
      if (workPinnedLaneIdSet.has(compositeLaneId) || workPinnedLaneIdSet.has(row.lane.id)) return null;
      if (row.sessions.length === 0) return null;
      if (countUnexcluded(fullQuiet.active, excluded) > 0) {
        return foldBusyLanesActive && focus.folds ? "working" : null;
      }
      // The primary lane folds like any lane, but never moves to a quiet shelf.
      if (row.lane.laneType === "primary") return null;
      const snoozedRows = countUnexcluded(fullQuiet.snoozed, excluded);
      const settledRows = countUnexcluded(fullQuiet.settled, excluded);
      if (snoozedRows + settledRows === 0) return null;
      return settledRows > snoozedRows ? "settled" : "snoozed";
    })();
    return { row, compositeLaneId, quiet, fullQuiet, nesting, fullNesting, shelf, focusStatus: focus.status, focusFailed: focus.failed };
  });

  // Foreign composite ids fold and return exactly like local lane ids: a
  // cross-machine lane parked on the Working shelf must come back to the front
  // of the inbox when it needs the user, not stay buried below unrelated work.
  const foldedForeignLaneSignature = foreignLaneShelving
    .filter((entry) => entry.shelf === "working")
    .map((entry) => entry.compositeLaneId)
    .sort()
    .join("\n");
  const foldedForeignLaneIds = useMemo(
    () => new Set(foldedForeignLaneSignature ? foldedForeignLaneSignature.split("\n") : []),
    [foldedForeignLaneSignature],
  );
  const focusQueueCount = useWorkFocusQueueReport({
    active: foldBusyLanesActive,
    localSessions: allSessions,
    localBuckets: focusQueueBuckets,
    foreignRows: visibleForeignRows,
    foldedForeignLaneIds,
    filingBucketsFor: filingBucketsForForeignSessions,
    foreignNesting: unfilteredForeignNestingByCompositeId,
    seenAtBySessionId: workSeenAtBySessionId,
    nowMs: stallNowMs,
    onChange: onFocusQueueChange,
  });
  const allFoldedLaneIds = useMemo(() => {
    const set = new Set(foldedLaneIds);
    for (const id of foldedForeignLaneSignature ? foldedForeignLaneSignature.split("\n") : []) {
      set.add(id);
    }
    return set;
  }, [foldedForeignLaneSignature, foldedLaneIds]);
  const presentForeignLaneSignature = foreignLaneShelving
    .map((entry) => entry.compositeLaneId)
    .sort()
    .join("\n");
  const presentLaneIds = useMemo(
    () => [
      ...lanes.map((lane) => lane.id),
      ...(presentForeignLaneSignature ? presentForeignLaneSignature.split("\n") : []),
    ],
    [lanes, presentForeignLaneSignature],
  );
  const laneReturnState = useWorkLaneReturnState(foldBusyLanesActive, allFoldedLaneIds, presentLaneIds);

  /**
   * Render order for the by-lane list: primary first, then pinned → active →
   * quiet, with the chosen sort mode applied inside each tier.
   *
   * This is also the order the visible-id walk below uses, so shift-range
   * selection follows what is actually on screen.
   */
  const orderedLanes = useMemo(() => {
    const lastActivityMsForLane = (laneId: string): number | null => {
      let latest: number | null = null;
      for (const session of unfilteredSessionsByLane.get(laneId) ?? []) {
        const stamp = Date.parse(session.lastActivityAt ?? session.startedAt);
        if (Number.isNaN(stamp)) continue;
        if (latest === null || stamp > latest) latest = stamp;
      }
      return latest;
    };
    const ordered = orderWorkLanes(
      lanes.map((lane) => ({
        id: lane.id,
        name: lane.name,
        laneType: lane.laneType,
        createdAt: lane.createdAt,
        lastActivityMs: lastActivityMsForLane(lane.id),
        quiet: isLaneQuiet(lane.id),
        pinned: workPinnedLaneIdSet.has(lane.id),
        lane,
      })),
      workLaneSortMode,
      workLaneOrder,
    );
    // Lanes that just came back out of the Working shelf lead the active tier,
    // newest return first, so "it needs you now" lands where the eye starts.
    // Not in Manual: there the user's own order is the point, and a float would
    // undo every drag of a returned lane.
    if (workLaneSortMode === "manual") return ordered.map((entry) => entry.lane);
    return floatReturnedLanes(
      ordered,
      laneReturnState.returnedAtMs,
      (entry) => entry.laneType !== "primary" && !entry.pinned && !entry.quiet,
    ).map((entry) => entry.lane);
  }, [isLaneQuiet, laneReturnState, lanes, unfilteredSessionsByLane, workLaneOrder, workLaneSortMode, workPinnedLaneIdSet]);

  const renderedLaneIds = useMemo(() => orderedLanes.map((lane) => lane.id), [orderedLanes]);

  /* Two Primaries on screen used to need a parallel badge mechanism here: every
     ADE machine has a Primary, so two of them are two lanes with the same name
     in the same purple, and the LOCAL one had no marker to tell them apart.
     Under the physical-machine rule that mechanism is redundant. Exactly one
     Primary can ever be unbadged — the one on the Mac you are sitting at — so
     presence versus absence separates the pair on its own, and a run of foreign
     Primaries separates on hover like every other foreign lane. */

  /**
   * Which bottom shelf a fully-quiet lane files into, or null to stay in place.
   *
   * A lane whose rows are ALL settled belongs under Settled; one whose rows are
   * ALL snoozed belongs under Snoozed, which sits above it. A lane mixing the
   * two quiet kinds files by the DOMINANT kind rather than staying upstairs:
   * it is fully quiet either way, so leaving it in the inbox spends a prime row
   * on work nobody is waiting for, and the shelf is only a filing decision —
   * its rows render flat (see `renderLaneSessionLists`) and each one still
   * states its own status, so the minority kind is never mislabelled. A tie
   * goes to Snoozed, the more visible of the two shelves.
   *
   * A lane that is quiet only in part is untouched here: `isLaneQuiet` gates
   * every demotion, so anything holding live or asking work keeps its place and
   * its in-lane tails.
   *
   * Read from the unfiltered roster for the same reason `isLaneQuiet` is: the
   * shelf a lane lives on must not change as the user types in search.
   */
  // Memoized rather than recomputed per call: this list re-renders on every
  // session tick, and the shelf split is read once per lane per section.
  const laneShelfByLaneId = useMemo(() => {
    const map = new Map<string, WorkLaneShelf>();
    // Folding is decided (pins exempt) in `foldedLaneIds`; a
    // folded lane is never also quiet, because folding needs live work.
    for (const laneId of foldedLaneIds) map.set(laneId, "working");
    for (const [laneId, roster] of unfilteredSessionsByLane) {
      // A pin is an explicit "keep this where I can see it", which outranks
      // every automatic demotion — the same exemption the quiet header grants.
      if (workPinnedLaneIdSet.has(laneId)) continue;
      // Primary is pinned to the very top of the column, above every tier. A
      // shelf demotion would move it to the bottom on a quiet afternoon, which
      // is exactly the fixed landmark this lane is supposed to be.
      if (laneById.get(laneId)?.laneType === "primary") continue;
      if (roster.length === 0 || !isLaneQuiet(laneId)) continue;
      let snoozedRows = 0;
      let settledRows = 0;
      for (const session of roster) {
        if (unfilteredNesting.excludedTopLevelIds.has(session.id)) continue;
        if (unfilteredQuietBuckets.settled.has(session.id)) settledRows += 1;
        else if (unfilteredQuietBuckets.snoozed.has(session.id)) snoozedRows += 1;
      }
      if (snoozedRows + settledRows === 0) continue;
      map.set(laneId, settledRows > snoozedRows ? "settled" : "snoozed");
    }
    return map;
  }, [foldedLaneIds, isLaneQuiet, laneById, unfilteredNesting.excludedTopLevelIds, unfilteredQuietBuckets, unfilteredSessionsByLane, workPinnedLaneIdSet]);
  const laneShelfFor = useCallback(
    (laneId: string): WorkLaneShelf | null => laneShelfByLaneId.get(laneId) ?? null,
    [laneShelfByLaneId],
  );

  /**
   * Lanes a same-branch sibling keeps in the inbox even though their own rows
   * would shelve them (`inboxIdsKeptForSharedBranch`).
   */
  const sharedBranchInboxKeepSignature = [...inboxIdsKeptForSharedBranch([
    ...orderedLanes.map((lane) => ({
      id: lane.id,
      clusterKey: sharedBranchClusterKey({ branchRef: lane.branchRef, laneType: lane.laneType }),
      shelf: laneShelfFor(lane.id),
    })),
    ...foreignLaneShelving.map((entry) => ({
      id: entry.compositeLaneId,
      clusterKey: sharedBranchClusterKey({
        branchRef: entry.row.lane.branchRef,
        laneType: entry.row.lane.laneType,
      }),
      shelf: entry.shelf,
    })),
  ])].sort().join("\n");
  // Rebuilt from a signature: the foreign entries are new objects every render,
  // and the visible-id walk below must not recompute on every session tick.
  const sharedBranchInboxKeepIds = useMemo<ReadonlySet<string>>(
    () => new Set(sharedBranchInboxKeepSignature ? sharedBranchInboxKeepSignature.split("\n") : []),
    [sharedBranchInboxKeepSignature],
  );

  /**
   * Lanes that render their group WITHOUT a divider — the singleton form.
   *
   * One chat per lane is the common workflow, and it used to produce
   * divider/card/divider/card with the lane name usually duplicating the chat
   * title. The lone card carries the lane identity instead (`showLaneIdentity`).
   *
   * Four rules keep the threshold from jittering:
   *   1. It reads the UNFILTERED roster, so the column does not reshape while
   *      the user types in search — same precedent as `isLaneQuiet`.
   *   2. It counts TOP-LEVEL rows only. A chat with filed shells or subagents is
   *      one unit and must not summon a divider.
   *   3. Manual sort opts out entirely: a singleton has no header to grab, and
   *      the card's drag gesture is already claimed by the work-grid DnD.
   *   4. A pending handoff placeholder counts as a second row, so a lane does
   *      not lose its header for the second it takes the real session to land.
   * A pinned lane also keeps its header — the pin glyph lives there — and so
   * does a lane on an unreachable machine, whose folded-shut group treatment has
   * nowhere else to live. The lane's machine does NOT force a header: rows
   * show no machine, and each card's hover card names it.
   *
   * This covers BOTH sides of the cross-machine union. Local lanes are keyed by
   * lane id and foreign ones by `machineId:laneId`, which is how every other
   * per-lane map in this pane is keyed, so callers look up with the same id they
   * already hold. Foreign lanes were previously excluded outright, which is why
   * a one-chat lane kept its divider on whichever machine the tab was not bound
   * to — and why the sidebar visibly reshaped when you switched machines.
   */
  const headerlessLaneIds = useMemo(() => {
    const ids = new Set<string>();
    // A singleton has no header to grab, and its card's drag gesture is already
    // claimed by the work-grid DnD.
    if (workLaneSortMode === "manual") return ids;
    const isHeaderlessRoster = (
      roster: readonly TerminalSessionSummary[],
      excluded: ReadonlySet<string>,
    ): boolean => countUnexcluded(roster, excluded) === 1;
    for (const lane of orderedLanes) {
      if (workPinnedLaneIdSet.has(lane.id)) continue;
      if ((unfilteredHandoffCountByLaneId.get(lane.id) ?? 0) > 0) continue;
      if (isHeaderlessRoster(
        unfilteredSessionsByLane.get(lane.id) ?? [],
        unfilteredNesting.excludedTopLevelIds,
      )) ids.add(lane.id);
    }
    // `foreignRows`, NOT `visibleForeignRows`: the latter is already search- and
    // chip-filtered, so reading it here would let a three-chat lane collapse to
    // the headerless form the moment a query narrowed it to one — the column
    // reshaping under the cursor, which is precisely what rule 1 forbids.
    for (const row of foreignRows) {
      const compositeLaneId = `${row.machineId}:${row.lane.id}`;
      // An unreachable machine's lane keeps its header, singleton or not. The
      // header is the only thing that can carry the dimmed, folded-shut group
      // treatment an offline machine is supposed to get — a headerless lane has
      // no toggle and is always open — and "that machine is gone" is precisely
      // when its work should stop occupying a prime row. Same shape of exemption
      // as a pinned lane: an explicit reason to keep the header wins.
      if (!rowShowsConnected(row)) continue;
      // Both pin keys, for the same reason `foreignLaneShelving` checks both:
      // this pane addresses a foreign lane by its composite id while the pin
      // store only ever writes bare lane ids.
      if (workPinnedLaneIdSet.has(compositeLaneId) || workPinnedLaneIdSet.has(row.lane.id)) continue;
      // Handoff jobs are local-runtime records, so a foreign group never has one
      // — asserted by reading the same map rather than assumed, so this stays
      // correct if foreign handoffs ever land.
      if ((unfilteredHandoffCountByLaneId.get(compositeLaneId) ?? 0) > 0) continue;
      const nesting = unfilteredForeignNestingByCompositeId.get(compositeLaneId);
      if (!nesting) continue;
      if (isHeaderlessRoster(row.sessions, nesting.excludedTopLevelIds)) ids.add(compositeLaneId);
    }
    return ids;
  }, [
    orderedLanes,
    foreignRows,
    unfilteredHandoffCountByLaneId,
    unfilteredSessionsByLane,
    workLaneSortMode,
    workPinnedLaneIdSet,
    nestSubagents,
    foreignFilingNowMs,
    unfilteredNesting.excludedTopLevelIds,
    unfilteredForeignNestingByCompositeId,
  ]);

  // Cheap order signature for the sink animation: without it `layout` would
  // re-measure every lane on every session tick, and this list ticks constantly.
  // Headerlessness is part of the signature because gaining a header is exactly
  // the moment the rows below must slide rather than snap.
  const laneOrderSignature = useMemo(
    () => orderedLanes
      .map((lane) => `${lane.id}${headerlessLaneIds.has(lane.id) ? "~" : ""}`)
      .join(","),
    [headerlessLaneIds, orderedLanes],
  );
  const canStartLaneDrag = useCallback(
    (laneId: string) => laneById.get(laneId)?.laneType !== "primary",
    [laneById],
  );
  const canDropLane = useCallback((movedLaneId: string, targetLaneId: string) => {
    const movedLane = laneById.get(movedLaneId);
    const targetLane = laneById.get(targetLaneId);
    if (!movedLane || !targetLane) return false;
    if (movedLane.laneType === "primary" || targetLane.laneType === "primary") return false;
    const tierFor = (lane: LaneSummary) => workLaneTier({
      pinned: workPinnedLaneIdSet.has(lane.id),
      quiet: isLaneQuiet(lane.id),
    });
    // Pins stay at the top and quiet lanes stay in their compact tail. Manual
    // order applies within those visible tiers, so every accepted drop moves.
    return tierFor(movedLane) === tierFor(targetLane);
  }, [isLaneQuiet, laneById, workPinnedLaneIdSet]);
  const { listScrollRef, laneDrop, laneDragProps } = useWorkLaneReorder(
    reorderWorkLanes,
    renderedLaneIds,
    canDropLane,
    canStartLaneDrag,
  );
  // The session rows on screen, top to bottom: local and other machines' alike.
  // Includes off-screen virtualized chunk placeholders so Shift+click range
  // selection spans the full list in exact DOM order.
  const onScreenSessionIds = (): string[] | null => {
    const nodes = listScrollRef.current?.querySelectorAll<HTMLElement>(
      "[data-session-row][data-session-id], [data-virtual-session-ids]",
    );
    if (!nodes?.length) return null;
    const ids: string[] = [];
    for (const node of nodes) {
      if (node.dataset.sessionId) {
        ids.push(node.dataset.sessionId);
      } else if (node.dataset.virtualSessionIds) {
        for (const id of node.dataset.virtualSessionIds.split("\n")) {
          if (id) ids.push(id);
        }
      }
    }
    return ids.length ? [...new Set(ids)] : null;
  };

  const pendingLaunchLaneIds = usePendingChatLaunchLaneIds();
  type LaneGroup = [string, TerminalSessionSummary[]];
  // Groups whose lane the lane list does not have. Split below into lanes a
  // new-lane launch is still setting up, lanes that are archived (their chats
  // are kept, and the lane list leaves them out), and genuinely orphaned sessions.
  const missingLaneSessionGroups = useMemo((): LaneGroup[] => {
    if (!sessionsGroupedByLane) return [];
    const knownLaneIds = new Set(lanes.map((lane) => lane.id));
    const latestStartedAt = (sessions: TerminalSessionSummary[]): number => {
      const times = sessions
        .map((session) => new Date(session.startedAt).getTime())
        .filter(Number.isFinite);
      return times.length > 0 ? Math.max(...times) : -Infinity;
    };
    const orphanLabel = (name: string | null | undefined, fallback: string): string => {
      const trimmed = (name ?? "").trim();
      return trimmed.length > 0 ? trimmed : fallback;
    };
    return [...sessionsGroupedByLane.entries()]
      .filter(([laneId, sessions]) => !knownLaneIds.has(laneId) && sessions.length > 0)
      .sort(([leftLaneId, leftSessions], [rightLaneId, rightSessions]) => {
        const leftLatest = latestStartedAt(leftSessions);
        const rightLatest = latestStartedAt(rightSessions);
        if (leftLatest !== rightLatest) return rightLatest - leftLatest;
        const leftName = orphanLabel(leftSessions[0]?.laneName, leftLaneId);
        const rightName = orphanLabel(rightSessions[0]?.laneName, rightLaneId);
        return leftName.localeCompare(rightName);
      });
  }, [lanes, sessionsGroupedByLane]);
  // The tab's key scopes a chat with a null pin (the tab's own machine), so a
  // project switch asks again instead of keeping the previous project's answer.
  const archivedLaneIds = useArchivedMissingLaneIds(
    missingLaneSessionGroups,
    resolveSessionRuntimePin,
    projectBinding?.key ?? null,
  );
  const { launchingLaneGroups, archivedLaneGroups, orphanLaneGroups } = useMemo(() => {
    const launching: LaneGroup[] = [];
    const archived: LaneGroup[] = [];
    const orphaned: LaneGroup[] = [];
    for (const group of missingLaneSessionGroups) {
      if (pendingLaunchLaneIds.has(group[0])) launching.push(group);
      else if (archivedLaneIds.has(group[0])) archived.push(group);
      else orphaned.push(group);
    }
    return { launchingLaneGroups: launching, archivedLaneGroups: archived, orphanLaneGroups: orphaned };
  }, [archivedLaneIds, missingLaneSessionGroups, pendingLaunchLaneIds]);
  const handoffOnlyMissingLaneGroups = useMemo(() => {
    const knownLaneIds = new Set(lanes.map((lane) => lane.id));
    const missingSessionLaneIds = new Set(missingLaneSessionGroups.map(([laneId]) => laneId));
    return [...handoffJobsByLaneId.entries()]
      .filter(([laneId, jobs]) => !knownLaneIds.has(laneId) && !missingSessionLaneIds.has(laneId) && jobs.length > 0)
      .sort(([leftLaneId, leftJobs], [rightLaneId, rightJobs]) => {
        const leftLatest = Math.max(...leftJobs.map((job) => job.createdAtMs));
        const rightLatest = Math.max(...rightJobs.map((job) => job.createdAtMs));
        if (leftLatest !== rightLatest) return rightLatest - leftLatest;
        const leftName = leftJobs[0]?.laneName ?? leftLaneId;
        const rightName = rightJobs[0]?.laneName ?? rightLaneId;
        return leftName.localeCompare(rightName);
      });
  }, [handoffJobsByLaneId, lanes, missingLaneSessionGroups]);
  // A filed subagent is not a row of the list (its parent's actions pane lists
  // it), so the visible ids are the top-level rows alone.
  const collectVisibleIdsFrom = useCallback((
    sessions: TerminalSessionSummary[],
    nesting: WorkNesting<TerminalSessionSummary>,
  ): string[] => sessions
    .filter((session) => !nesting.excludedTopLevelIds.has(session.id))
    .map((session) => session.id), []);
  const collectVisibleIds = useCallback(
    (sessions: TerminalSessionSummary[]): string[] => collectVisibleIdsFrom(sessions, workNesting),
    [collectVisibleIdsFrom, workNesting],
  );
  // The board's reading order — columns left to right, cards top to bottom.
  // Range selection on a board card walks this, not the list's order.
  const boardSessionIds = useMemo(() => {
    if (!isBoard || !boardUnion.buckets) return null;
    const ids: string[] = [];
    for (const column of WORK_BOARD_COLUMNS) {
      ids.push(...collectVisibleIds(boardUnion.buckets[column.key]));
    }
    return ids;
  }, [boardUnion.buckets, collectVisibleIds, isBoard]);
  const renderedSessionIds = useMemo(() => {
    // Board first when it replaces the list wholesale: the ids downstream
    // consumers get (range selection, `onSelectSession`'s visible set) are then
    // the board's, since the list is not on screen at all.
    if (boardReplacesList && boardSessionIds) return boardSessionIds;
    if (isByLane) {
      const ids: string[] = [];
      const laneVisibleIds = (laneId: string, list: TerminalSessionSummary[]): string[] => {
        const active = list.filter((session) => !quietIdSet.has(session.id));
        const ids = collectVisibleIds(active);
        if (workCollapsedSectionIds.includes(`snoozed-open:${laneId}`)) {
          ids.push(...collectVisibleIds(list.filter((session) => snoozedIdSet.has(session.id))));
        }
        if (workCollapsedSectionIds.includes(`settled-open:${laneId}`)) {
          ids.push(...collectVisibleIds(list.filter((session) => settledIdSet.has(session.id))));
        }
        return ids;
      };
      // Walked in render order — inbox lanes, orphans, then the Working,
      // Snoozed and Settled shelves — so shift-range selection spans what is on
      // screen. A lane a same-branch sibling keeps upstairs walks with the inbox.
      const shelfOf = (laneId: string): WorkLaneShelf | null => (
        sharedBranchInboxKeepIds.has(laneId) ? null : laneShelfFor(laneId)
      );
      const walkLane = (lane: LaneSummary, shelf: WorkLaneShelf | null) => {
        const list = sessionsGroupedByLane?.get(lane.id) ?? [];
        if (headerlessLaneIds.has(lane.id)) {
          // No header means no collapse toggle and no quiet tail: the one row is
          // always on screen, so it is always in range-selection order.
          ids.push(...collectVisibleIds(list));
          return;
        }
        if (isQuietLaneShelf(shelf)) {
          // A shelf lane renders flat, so there is no per-tail marker to consult:
          // once its own quiet header is expanded, every row in it is on screen.
          // (Quiet lanes record only the explicit expand, hence `lane-open:`.)
          if (workCollapsedSectionIds.includes(`lane-open:${lane.id}`)) ids.push(...collectVisibleIds(list));
          return;
        }
        if (workCollapsedLaneIds.includes(lane.id)) return;
        ids.push(...laneVisibleIds(lane.id, list));
      };
      for (const lane of orderedLanes) {
        if (shelfOf(lane.id) === null) walkLane(lane, null);
      }
      for (const [laneId, list] of missingLaneSessionGroups) {
        if (workCollapsedLaneIds.includes(laneId)) continue;
        ids.push(...laneVisibleIds(laneId, list));
      }
      for (const shelf of ["working", "snoozed", "settled"] as const) {
        const collapsed = isQuietShelfCollapsed(workCollapsedSectionIds, `lane-shelf:${shelf}`);
        for (const lane of orderedLanes) {
          if (shelfOf(lane.id) !== shelf) continue;
          if (collapsed) continue;
          walkLane(lane, shelf);
        }
      }
      return ids;
    }
    const pinnedIds = workCollapsedSectionIds.includes("status:pinned") ? [] : collectVisibleIds(flatLists.pinned);
    if (isByTime) {
      const ids: string[] = [...pinnedIds];
      if (!workCollapsedSectionIds.includes("time:today")) ids.push(...collectVisibleIds(timeBuckets.today));
      if (!workCollapsedSectionIds.includes("time:yesterday")) ids.push(...collectVisibleIds(timeBuckets.yesterday));
      if (!workCollapsedSectionIds.includes("time:older")) ids.push(...collectVisibleIds(timeBuckets.older));
      if (!isQuietShelfCollapsed(workCollapsedSectionIds, "status:snoozed")) ids.push(...collectVisibleIds(flatLists.snoozed));
      if (!isQuietShelfCollapsed(workCollapsedSectionIds, "status:settled")) ids.push(...collectVisibleIds(flatLists.settled));
      return ids;
    }
    const ids: string[] = [...pinnedIds];
    if (!workCollapsedSectionIds.includes("status:running")) ids.push(...collectVisibleIds(flatLists.running));
    if (!workCollapsedSectionIds.includes("status:awaiting")) ids.push(...collectVisibleIds(flatLists.awaiting));
    if (!workCollapsedSectionIds.includes("status:ended")) ids.push(...collectVisibleIds(flatLists.ended));
    if (!isQuietShelfCollapsed(workCollapsedSectionIds, "status:snoozed")) ids.push(...collectVisibleIds(flatLists.snoozed));
    if (!isQuietShelfCollapsed(workCollapsedSectionIds, "status:settled")) ids.push(...collectVisibleIds(flatLists.settled));
    return ids;
  }, [
    flatLists.awaiting,
    flatLists.pinned,
    boardReplacesList,
    boardSessionIds,
    collectVisibleIds,
    flatLists.ended,
    headerlessLaneIds,
    isByLane,
    isByTime,
    laneShelfFor,
    missingLaneSessionGroups,
    orderedLanes,
    quietIdSet,
    sharedBranchInboxKeepIds,
    flatLists.running,
    sessionsGroupedByLane,
    settledIdSet,
    snoozedIdSet,
    timeBuckets.older,
    timeBuckets.today,
    timeBuckets.yesterday,
    flatLists.settled,
    flatLists.snoozed,
    workCollapsedLaneIds,
    workCollapsedSectionIds,
  ]);

  // First-rendered card carries a stable automation anchor at a real session.
  // We track whether we've already emitted it across the whole list (not per-section).
  let sessionItemAnchorEmitted = false;
  // The "active" grid is the set containing the focused session; its members'
  // badges are highlighted, members of other grids are greyed.
  const activeGridSetId = findGridSetForSession(gridSets, activeItemId)?.id ?? null;
  const gridBadgeFor = (sessionId: string): "active" | "inactive" | null => {
    const set = findGridSetForSession(gridSets, sessionId);
    if (!set) return null;
    return set.id === activeGridSetId ? "active" : "inactive";
  };

  type RenderCardOptions = {
    compact?: boolean;
    foreignRow?: CrossMachineLaneRow;
    visibleSessionIds?: string[];
    /**
     * Set only where the lane's divider was omitted (the singleton form). The
     * card then leads its "where" slot with the lane accent + name, so the lane
     * identity the header used to carry is not simply lost.
     */
    showLaneIdentity?: boolean;
    /**
     * The other two things the omitted divider used to carry: its PR badge and
     * its context menu. Both ride along with `showLaneIdentity` so a singleton
     * lane loses no capability, only chrome.
     */
    lanePr?: PrSummary | null;
    lanePrs?: PrSummary[];
    onOpenLanePrs?: () => void;
    laneActions?: SessionContextMenuLaneActions | null;
    /**
     * The lane's machine. The row shows no machine; its hover card names it.
     * Handed down so every card in a lane resolves the machine the same way.
     */
    machineMarker?: CrossMachineLaneMarker | null;
    /** The headerless lane lives on a cloud; its card shows the mark. */
    laneCloud?: "devin" | "cursor" | null;
    /** Board cards only: the column states the status, so the card must not. */
    suppressStatusLabel?: boolean;
    /** A board card: shift-ranges walk the board's columns, not the sidebar. */
    boardCard?: boolean;
    /** The row's filed subagents, as one mark on the row. */
    subagentMark?: NestedSubagentMark | null;
    nesting?: WorkNesting<TerminalSessionSummary>;
    /**
     * Filing over the unfiltered roster, for the marks only: a search or chip
     * that hides a child must not shrink its parent's mark, which has to agree
     * with the actions pane. Rows still hide by `nesting`.
     */
    markNesting?: WorkNesting<TerminalSessionSummary>;
  };
  // A PR pill on a card or a lane divider opens the PR in that session's PR
  // tool: select the session, then hand the PR to its pane. Only PR lists go to
  // the PRs tab.
  const openLanePrInSession = (session: TerminalSessionSummary, pr: PrSummary) => {
    const request = { laneId: session.laneId, sessionId: session.id, prId: pr.id };
    if (session.id === selectedSessionId) {
      openPrInChatToolsPane(request);
      return;
    }
    onSelectSession(session.id, undefined, renderedSessionIds);
    // The Work page opens the tool for the lane it is showing. Ask after the
    // selection has rendered, or the old lane gets the PR tool.
    window.requestAnimationFrame(() => openPrInChatToolsPane(request));
  };

  const renderCardCore = (session: TerminalSessionSummary, options?: RenderCardOptions) => {
    const isFirst = !sessionItemAnchorEmitted;
    if (isFirst) sessionItemAnchorEmitted = true;
    const foreignRow = options?.foreignRow ?? flatLists.rows.get(session.id);
    const showLaneIdentity = options?.showLaneIdentity ?? !isByLane;
    const sessionLane = foreignRow?.lane ?? laneById.get(session.laneId) ?? null;
    // A PR belongs to the lane, and the lane belongs to a machine — so the PR
    // is read from that machine and filed under its composite key. A foreign
    // card is no longer excluded: it was only ever blank because the lookup
    // could not reach past the tab's own binding.
    const sessionLanePrs = sessionLane
      ? (foreignRow
          ? lanePrsForMachine(prsByLaneId, foreignRow.machineId, session.laneId)
          : boundMachineLanePrs(prsByLaneId, session.laneId))
      : [];
    const sessionPr = sessionLane ? selectPrimaryLanePr(sessionLane, sessionLanePrs) : null;
    // A card on an unreachable machine is shown as last reported and every
    // action on it would fail, so it is inert and says which machine is gone.
    // A foreign card reads the entry its machine's delete wrote (`machineId:laneId`).
    const laneDeleteProgress = deleteProgressByLaneId[
      foreignRow ? foreignLaneKey(foreignRow.machineId, session.laneId) : session.laneId
    ] ?? null;
    // Work of an ADE Cloud computer that is only asleep opens normally and
    // reads its saved copy; only an action in it wakes the computer.
    const cloudResting = foreignRow != null && !foreignRow.online && foreignRow.cloudResting === true;
    const laneNote = laneMarkOf(foreignRow, session.laneId);
    const savedCopyReadable = session.cloudSavedCopy === true && foreignRow != null && !foreignRow.online;
    // Inside its redial window the machine is reconnecting, not offline (as on Lanes).
    const machineBlocked = foreignRow && !savedCopyReadable && !cloudResting
      ? machineBlockedReason({
        machineName: foreignRow.machineName,
        online: foreignRow.online,
        routable: foreignRow.binding != null,
        reconnecting: reconnectingMachineIds.includes(foreignRow.machineId),
        updating: updatingMachines.get(machineIdOfSlot(foreignRow.machineId)) ?? null,
      })
      : null;
    const disabledReason = machineBlocked
      ?? (laneDeleteProgress ? `${getLaneDeleteStatusLabel(laneDeleteProgress)} lane` : null);
    const card = (
      <SessionCard
        key={session.id}
        session={session}
        lane={sessionLane}
        liveChildrenCount={foreignRow ? 0 : liveChildrenByParentId.get(session.id) ?? 0}
        subagentBusy={busySubagentParentIds.has(session.id)}
        parentSessionTitle={parentTitleFor(session.orchestrationParentSessionId, foreignRow?.machineId ?? null)}
        isSelected={selectedSessionId === session.id}
        isMultiSelected={selectedSessionIds?.has(session.id) ?? false}
        onSelect={(id, event) => {
          // Both foreign branches open the row IN PLACE and carry the owning
          // binding as a per-session runtime pin; neither rebinds the project
          // tab. They differ only in who resolves the pin: a chat's is derived
          // from its lane by the chat pane itself, while a CLI/shell session's
          // has to be handed to the PTY surface, so it goes through the page's
          // foreign-runtime handler (which also owns the not-open-binding
          // fallback).
          // A shift-range spans what is on screen. `renderedSessionIds` holds
          // only the tab's own machine and a foreign lane knows only its own
          // rows, so a range across lanes from another machine used to collapse
          // to the clicked row. The rendered rows are the one order that has
          // both (collapsed groups unmount their cards, so it is exactly what
          // the user sees). Board cards keep the board's column-reading order.
          const rangeIds = event?.shiftKey && !options?.boardCard && !boardReplacesList ? onScreenSessionIds() : null;
          if (!foreignRow) {
            return onSelectSession(id, event, rangeIds ?? options?.visibleSessionIds ?? renderedSessionIds);
          }
          // Reading never wakes: a resting cloud row opens its saved copy, and
          // only an action in it (a send, a terminal) wakes the computer. A
          // saved CLI or shell copy opens read-only in place like a saved
          // chat; the PTY handler would try to attach to it.
          if (isChatToolType(session.toolType) || isSavedTerminalSession(session)) {
            return onSelectSession(id, event, rangeIds ?? options?.visibleSessionIds ?? renderedSessionIds, foreignRow.binding);
          }
          if (foreignRow.binding && onSelectForeignRuntimeSession) {
            return onSelectForeignRuntimeSession(
              session,
              foreignRow.binding,
              event,
              rangeIds ?? options?.visibleSessionIds ?? renderedSessionIds,
            );
          }
          return undefined;
        }}
        selectOnPress={selectOnPress}
        onContextMenu={(e) => {
          e.preventDefault();
          const openIn = resolveOpenInTarget({
            worktreePath: sessionLane?.worktreePath,
            binding: foreignRow?.binding ?? projectBinding,
          });
          onContextMenu(
            session,
            e,
            foreignRow?.binding,
            foreignRow?.machineName,
            options?.laneActions,
            // Every row offers "Open in", singleton or grouped: one menu shape.
            openIn ?? null,
            sessionLane?.laneType,
            boardUnion.waitingReasons.get(session.id) ?? null,
          );
        }}
        compact={options?.compact}
        showLaneIdentity={showLaneIdentity}
        lanePr={options?.lanePr}
        lanePrs={options?.lanePrs}
        onOpenLanePrs={options?.onOpenLanePrs}
        onOpenLanePrInChat={foreignRow ? undefined : (pr) => openLanePrInSession(session, pr)}
        lanePrForeign={Boolean(foreignRow)}
        gridBadge={foreignRow ? null : gridBadgeFor(session.id)}
        focusMark={focusMarks?.get(session.id) ?? null}
        // The row's machine, the tab's own copy included: its snooze, delta
        // and dev-server stop go there. Null only when the machine is unknown.
        runtimePin={foreignRow?.binding ?? resolveSessionRuntimePin(session)}
        machineMarker={options?.machineMarker ?? (showLaneIdentity ? markersByLaneId.get(foreignRow ? foreignLaneKey(foreignRow.machineId, session.laneId) : session.laneId) : null) ?? null}
        // A card that names its lane also says the lane lives on a cloud.
        laneCloud={options?.laneCloud ?? (showLaneIdentity ? laneCloudProvider(sessionLane) : null)}
        // A card that names its lane carries the lane's quiet mark too.
        laneNote={showLaneIdentity ? laneNote?.label ?? null : null}
        laneNoteTitle={showLaneIdentity ? laneNote?.title ?? null : null}
        suppressStatusLabel={options?.suppressStatusLabel}
        subagentMark={options?.subagentMark ?? null}
        deltaEnabled={!foreignRow}
        githubStack={isChatToolType(session.toolType) ? sessionPr?.stack ?? null : null}
        disabledReason={disabledReason}
        readOnly={!foreignRow && reconnectingMachineName != null}
        disabledBusy={!foreignRow}
      />
    );
    if (!isFirst) return card;
    return (
      <div key={`tour-${session.id}`} data-tour="work.sessionItem">
        {card}
      </div>
    );
  };

  // The card is memoized on its props; a mark rebuilt every render with the
  // same counts must keep its identity or every parent row re-renders. Keep
  // one bounded Map across renders instead of allocating a new Map and running
  // a dep-less useEffect on every render.
  const subagentMarkCacheRef = useRef(new Map<string, NestedSubagentMark>());
  const stableSubagentMark = (parentId: string, mark: NestedSubagentMark | null): NestedSubagentMark | null => {
    if (!mark) return null;
    const cache = subagentMarkCacheRef.current;
    const previous = cache.get(parentId);
    if (
      previous
      && previous.count === mark.count
      && previous.status === mark.status
      && previous.statusCount === mark.statusCount
    ) {
      return previous;
    }
    if (cache.size > 512) cache.clear();
    cache.set(parentId, mark);
    return mark;
  };

  const totalSessionCountForVirtualization =
    allSessionsUnfiltered.length + foreignRows.reduce((sum, row) => sum + row.sessions.length, 0);
  const virtualizeSessionList = !boardReplacesList && totalSessionCountForVirtualization > SESSION_LIST_VIRTUALIZE_THRESHOLD;
  // First ~24 cards in the active list start mounted so above-the-fold paint is immediate.
  let remainingInitialMountBudget = 24;
  let firstChunkClaimed = false;

  const renderCards = (list: TerminalSessionSummary[], options?: RenderCardOptions) => {
    const nesting = options?.nesting ?? workNesting;
    const markNesting = options?.markNesting ?? unfilteredNesting;
    const cardOptions = options?.foreignRow
      ? {
          ...options,
          nesting,
          visibleSessionIds: collectVisibleIdsFrom(list, nesting),
        }
      : options;
    // Filed subagents leave the list: the parent row carries one mark for
    // them, and its chat's actions pane lists them.
    const visibleItems = list.filter((session) => !nesting.excludedTopLevelIds.has(session.id));
    if (visibleItems.length === 0) return null;

    const renderSingleCard = (session: TerminalSessionSummary) => {
      const subagents = markNesting.subagentsByParentId.get(session.id);
      if (!subagents?.length) return renderCardCore(session, cardOptions);
      return renderCardCore(session, {
        ...cardOptions,
        subagentMark: stableSubagentMark(session.id, nestedSubagentMark(subagents, foreignFilingNowMs)),
      });
    };

    if (!virtualizeSessionList || options?.boardCard) {
      return visibleItems.map(renderSingleCard);
    }

    const chunks: React.ReactNode[] = [];
    for (let offset = 0; offset < visibleItems.length; offset += SESSION_LIST_VIRTUAL_CHUNK_SIZE) {
      const slice = visibleItems.slice(offset, offset + SESSION_LIST_VIRTUAL_CHUNK_SIZE);
      const ids = slice.map((session) => session.id);
      const containsFirst = !firstChunkClaimed;
      if (containsFirst) firstChunkClaimed = true;
      const defaultMounted = remainingInitialMountBudget > 0;
      if (defaultMounted) remainingInitialMountBudget -= slice.length;
      const forceMounted =
        containsFirst
        || slice.some((session) => session.id === selectedSessionId || Boolean(selectedSessionIds?.has(session.id)));
      chunks.push(
        <VirtualizedSessionChunk
          key={`chunk:${ids[0]}:${ids.length}`}
          sessionIds={ids}
          forceMounted={forceMounted}
          defaultMounted={defaultMounted}
          render={() => slice.map(renderSingleCard)}
        />,
      );
    }
    return chunks;
  };

  /**
   * A board tile's body.
   *
   * Deliberately `renderCardCore` with the SINGLETON options — the same shape a
   * lane with exactly one session renders in the list. That form is the one
   * that carries the lane identity, the lane's PR badge and the lane menu on
   * the card itself, which is exactly what a board card needs: there is no lane
   * divider above it to inherit any of that from.
   *
   * Consequence worth stating: left click, right click (the shared
   * `SessionContextMenu`, lane section included), the hover card, the provider
   * glyph, the CTO/lineage chip and the cross-fading note line are not
   * reimplemented here. There is no second code path to keep in sync.
   */
  const foreignSingletonLaneActions = (
    row: CrossMachineLaneRow,
  ): SessionContextMenuLaneActions | null => {
    const binding = row.binding;
    if (!binding) return null;
    if (row.computerGone) {
      return {
        laneId: row.lane.id,
        laneName: row.lane.name,
        open: ({ x, y }) => triggerForeignLaneContextMenu(
          row.lane,
          binding,
          row.machineName,
          row.machineId,
          { preventDefault: () => {}, clientX: x, clientY: y },
        ),
      };
    }
    return {
      laneId: row.lane.id,
      laneName: row.lane.name,
      lane: row.lane,
      binding,
      machineId: row.machineId,
      onToggleWorkPin: toggleWorkLanePinned,
      workPinnedLaneIds,
      workPinLaneId: `${row.machineId}:${row.lane.id}`,
      open: ({ x, y }) => triggerForeignLaneContextMenu(
        row.lane,
        binding,
        row.machineName,
        row.machineId,
        { preventDefault: () => {}, clientX: x, clientY: y },
      ),
    };
  };

  const renderBoardCard = (session: TerminalSessionSummary): React.ReactNode => {
    const foreignRow = boardUnion.sessionRow.get(session.id);
    const lane = foreignRow?.lane ?? laneById.get(session.laneId) ?? null;
    const lanePrs = lane
      ? (foreignRow
          ? lanePrsForMachine(prsByLaneId, foreignRow.machineId, lane.id)
          : boundMachineLanePrs(prsByLaneId, lane.id))
      : NO_LANE_PRS;
    const primaryPr = lane ? selectPrimaryLanePr(lane, lanePrs) : null;
    const markerKey = foreignRow ? `${foreignRow.machineId}:${foreignRow.lane.id}` : session.laneId;
    const laneActions: SessionContextMenuLaneActions | null = foreignRow
      ? foreignSingletonLaneActions(foreignRow)
      : lane
        ? {
            laneId: lane.id,
            laneName: lane.name,
            lane,
            // The tab's copy owns this lane: Manage and Share act on it there.
            ...(tabCopyPin ? { binding: tabCopyPin } : {}),
            onToggleWorkPin: toggleWorkLanePinned,
            workPinnedLaneIds,
            workPinLaneId: lane.id,
            open: ({ x, y }) => triggerLaneContextMenu(lane.id, {
              preventDefault: () => {},
              clientX: x,
              clientY: y,
            }),
          }
        : null;
    return renderCardCore(session, {
      foreignRow,
      showLaneIdentity: true,
      visibleSessionIds: boardSessionIds ?? undefined,
      boardCard: true,
      // The column header is the authority on status here; a card repeating it
      // is at best noise and at worst a contradiction (a "Done" pill under the
      // "Needs you" heading). The word moves to the hover card — see SessionCard.
      suppressStatusLabel: true,
      lanePr: primaryPr,
      lanePrs,
      // A foreign "+N" chip stays inert, matching the sidebar singleton: the
      // primary click already opens that machine's PR, and the list opener
      // would point at this machine's PR page.
      onOpenLanePrs: foreignRow
        ? undefined
        : lane
          ? () => navigate(`/prs${buildPrsRouteSearch({
              activeTab: "normal",
              selectedPrId: null,
              selectedLaneId: lane.id,
            })}`)
          : undefined,
      machineMarker: markersByLaneId.get(markerKey) ?? null,
      laneActions,
    });
  };

  /**
   * Sessions whose board move has been delivered but not yet answered.
   *
   * The card pulses while its id is here, which is the only honest thing the
   * board can say between "the user moved it" and "the agent reacted": the
   * status write lands instantly, the message does not. Cleared by the first
   * activity newer than the move, so a chat that was already mid-turn stops
   * pulsing on its own next frame rather than pulsing until it happens to idle.
   */
  const [boardMovePulses, setBoardMovePulses] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  useEffect(() => {
    if (boardMovePulses.size === 0) return;
    let changed = false;
    const next = new Map(boardMovePulses);
    for (const [sessionId, movedAt] of boardMovePulses) {
      const foreignSession = foreignRows
        .flatMap((row) => row.sessions)
        .find((candidate) => candidate.id === sessionId);
      const session = allSessionsUnfiltered.find((candidate) => candidate.id === sessionId)
        ?? foreignSession;
      const activity = session?.lastActivityAt ?? null;
      if (!session || (activity && activity > movedAt)) {
        next.delete(sessionId);
        changed = true;
      }
    }
    if (changed) setBoardMovePulses(next);
  }, [allSessionsUnfiltered, boardMovePulses, foreignRows]);

  /**
   * Apply a board drop.
   *
   * One call, one action: `session.moveOnBoard` owns the lifecycle write AND
   * the message the agent reacts to, so the renderer cannot land one without
   * the other (and cannot invent a third variant of "what Done means"). The
   * Waiting column is refused upstream — it is derived and cannot be asserted.
   *
   * The undo is the snooze toast's shape exactly: 5 seconds, one action, and it
   * reverses BOTH halves — the host refuses the undo once the message has gone
   * out rather than reversing the write alone.
   */
  const handleBoardMove = useCallback(
    (session: TerminalSessionSummary, column: WorkBoardColumn) => {
      // The board's column keys ARE the action's targets, so there is nothing
      // to translate; Waiting is refused by the guard because it is derived.
      if (!isWorkBoardMoveTarget(column)) return;
      const foreignRow = boardUnion.sessionRow.get(session.id);
      // The row's machine, the tab's own copy included. Null only when the
      // machine is unknown; the move then says so.
      const binding = foreignRow?.binding ?? resolveSessionRuntimePin(session);
      // One narration for a move, shared with the row menu's Change status.
      moveSessionOnBoard({
        session,
        to: column,
        binding,
        onMoved: () => {
          if (foreignRow) requestCrossMachineLanesForMachine(foreignRow.machineId);
          setBoardMovePulses((previous) => {
            const next = new Map(previous);
            next.set(session.id, new Date().toISOString());
            return next;
          });
        },
        onUndoSettled: () => {
          if (foreignRow) requestCrossMachineLanesForMachine(foreignRow.machineId);
          setBoardMovePulses((previous) => {
            const next = new Map(previous);
            next.delete(session.id);
            return next;
          });
        },
      });
    },
    [boardUnion.sessionRow, resolveSessionRuntimePin],
  );

  const renderHandoffCards = (jobs: HandoffLaunchJob[]) => (
    <HandoffCardsList jobs={jobs} laneById={laneById} showLaneIdentity={!isByLane} />
  );

  // Hollow ring — the settled tier's dot language (visually "less than" every
  // filled status dot).
  const settledSectionIcon = (
    <span
      className="h-2 w-2 shrink-0 rounded-full border bg-transparent"
      style={{ borderColor: "rgba(255,255,255,0.35)" }}
    />
  );
  // A moon, not another dot: snoozed and settled are both quiet tiers, so the
  // difference must be readable from shape alone, never from colour.
  const snoozedSectionIcon = (
    <Moon size={10} weight="fill" className="shrink-0 text-muted-fg/45" aria-hidden />
  );

  /** Shared collapsible tail used for a lane folder's quiet snoozed/settled rows. */
  const renderLaneQuietTail = (
    openMarker: string,
    icon: React.ReactNode,
    label: string,
    list: TerminalSessionSummary[],
    options?: RenderCardOptions,
  ) => {
    if (list.length === 0) return null;
    // Quiet tails start collapsed without needing to persist one entry per lane.
    // Presence of the open marker means the user explicitly expanded it.
    const collapsed = !workCollapsedSectionIds.includes(openMarker);
    return (
      // The in-lane tail is the quiet shelf's idiom one step down: same uppercase
      // grey label with no rule, smaller, so "quiet" reads the same everywhere
      // while staying subordinate inside its group.
      <div className="mt-1">
        <button
          type="button"
          onClick={() => toggleWorkSectionCollapsed(openMarker)}
          className={cn(
            "flex w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[9px] transition-colors hover:bg-fg/[0.03] hover:text-muted-fg/70",
            QUIET_LABEL_CLASS,
          )}
          aria-expanded={!collapsed}
        >
          {collapsed ? (
            <CaretRight size={9} weight="bold" className="shrink-0 text-muted-fg/40" />
          ) : (
            <CaretDown size={9} weight="bold" className="shrink-0 text-muted-fg/40" />
          )}
          {icon}
          <span className="truncate">
            {list.length} {label}
          </span>
        </button>
        {!collapsed ? <div className={cn(ROW_STACK_CLASS, "mt-1")}>{renderCards(list, options)}</div> : null}
      </div>
    );
  };

  /**
   * Lane folder body: active rows first, then quiet collapsible snoozed and
   * settled tails so hidden work stays openable in-stream without occupying the
   * folder's prime rows.
   *
   * `flat` drops the tails entirely — see below; it is set only for lanes that
   * already live inside a quiet shelf.
   */
  const renderLaneSessionLists = (
    laneKey: string,
    list: TerminalSessionSummary[],
    options?: { quiet?: boolean; flat?: boolean; cardOptions?: RenderCardOptions },
  ) => {
    const cardOptions = options?.cardOptions;
    // An expanded quiet lane holds nothing but quiet rows, so render them
    // compact — the full card's preview line and meta row are all about work in
    // flight, which by definition there isn't any of here.
    if (options?.flat) {
      // Inside the Snoozed/Settled shelf, and therefore flat. The shelf header
      // already asserts the state of everything beneath it, so re-grouping the
      // same rows under a per-lane SETTLED/SNOOZED label repeats the one fact
      // the user already has — and a disclosure level that reveals a LABEL
      // rather than content is a level that should not exist. It cost three
      // expands (shelf → lane → subsection) to reach a row whose state was
      // stated at the first one. Expanding the lane now shows its sessions.
      //
      // A lane that mixes both quiet kinds renders flat here too: it was filed
      // by its dominant kind (`laneShelfByLaneId`) and each card still carries
      // its own status, so the minority rows are labelled, not mislabelled.
      return <>{renderCards(list, { compact: true, ...cardOptions })}</>;
    }
    const excluded = workNesting.excludedTopLevelIds;
    const active = list.filter((session) => !quietIdSet.has(session.id) && !excluded.has(session.id));
    const snoozed = list.filter((session) => snoozedIdSet.has(session.id) && !excluded.has(session.id));
    const settled = list.filter((session) => settledIdSet.has(session.id) && !excluded.has(session.id));
    // A lane that stayed upstairs is genuinely mixed — quiet rows AND live ones
    // — which is exactly where the subsection carries information, so its tails
    // are untouched.
    const tailOptions = options?.quiet || cardOptions
      ? { ...(options?.quiet ? { compact: true } : {}), ...cardOptions }
      : undefined;
    return (
      <>
        {renderCards(active, cardOptions)}
        {renderLaneQuietTail(`snoozed-open:${laneKey}`, snoozedSectionIcon, "snoozed", snoozed, tailOptions)}
        {renderLaneQuietTail(`settled-open:${laneKey}`, settledSectionIcon, "settled", settled, tailOptions)}
      </>
    );
  };

  // An explicit quiet expansion belongs only to the current quiet spell. Once
  // real work returns, discard it so the next all-quiet transition defaults
  // back to the thin collapsed row.
  useEffect(() => {
    for (const marker of workCollapsedSectionIds) {
      if (!marker.startsWith("lane-open:")) continue;
      const laneId = marker.slice("lane-open:".length);
      const hasLaneEvidence =
        (unfilteredSessionsByLane.get(laneId)?.length ?? 0) > 0
        || (unfilteredHandoffCountByLaneId.get(laneId) ?? 0) > 0;
      if (hasLaneEvidence && !isLaneQuiet(laneId)) {
        toggleWorkSectionCollapsed(marker, { preserveDeeplink: true });
        continue;
      }
      const foreignRow = foreignRows.find(
        (row) => `${row.machineId}:${row.lane.id}` === laneId,
      );
      if (
        foreignRow
        && foreignRowHasLiveWork(
          foreignRow,
          partitionQuietSessions(
            foreignRow.sessions,
            filingBucketsForForeignSessions(foreignRow.sessions),
          ).active,
          reconnectingMachineIds.includes(foreignRow.machineId),
        )
      ) {
        toggleWorkSectionCollapsed(marker, { preserveDeeplink: true });
      }
    }
  }, [
    filingBucketsForForeignSessions,
    foreignRows,
    isLaneQuiet,
    reconnectingMachineIds,
    toggleWorkSectionCollapsed,
    unfilteredSessionsByLane,
    unfilteredHandoffCountByLaneId,
    workCollapsedSectionIds,
  ]);

  /**
   * The quiet region at the foot of the column.
   *
   * ONE heavier rule fences the whole zone off, and the shelves inside it carry
   * none of their own. That is the separation that was missing: a lane divider
   * and a Snoozed/Settled row used to be the same shape — hairline, chevron,
   * coloured label — in a list that has both, so neither could be read at a
   * glance. Now the rule says "below here is quiet" once, and everything inside
   * is grey uppercase with no rule at all.
   */
  const renderQuietZone = (present: boolean, children: React.ReactNode) => (present ? (
    <div className={QUIET_ZONE_STACK_CLASS} data-testid="work-quiet-zone">
      <div aria-hidden data-testid="work-quiet-zone-separator" className="h-px bg-fg/[0.13]" />
      {children}
    </div>
  ) : null);

  // Snoozed sits directly ABOVE Settled: hidden-for-now ranks above done.
  // Lazy helpers so collapsed shelves and non-active view modes do not run
  // `renderCards` or consume the top-of-list virtualization mount budget.
  const renderSnoozedStatusSection = () => {
    if (isByLane || flatLists.snoozed.length === 0) return null;
    const collapsed = isQuietShelfCollapsed(workCollapsedSectionIds, "status:snoozed");
    return (
      <StickyGroupHeader
        sectionId="status:snoozed"
        icon={snoozedSectionIcon}
        label="Snoozed"
        variant="quiet-shelf"
        tone="snoozed"
        heading
        count={flatLists.snoozed.length}
        // Collapsed unless explicitly opened — see `quietShelfOpenMarker`.
        collapsed={collapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("status:snoozed"))}
      >
        {collapsed ? null : renderCards(flatLists.snoozed)}
      </StickyGroupHeader>
    );
  };

  const renderSettledStatusSection = () => {
    if (isByLane || flatLists.settled.length === 0) return null;
    const collapsed = isQuietShelfCollapsed(workCollapsedSectionIds, "status:settled");
    return (
      <StickyGroupHeader
        sectionId="status:settled"
        icon={settledSectionIcon}
        label="Settled"
        variant="quiet-shelf"
        tone="settled"
        count={flatLists.settled.length}
        collapsed={collapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("status:settled"))}
      >
        {collapsed ? null : renderCards(flatLists.settled)}
      </StickyGroupHeader>
    );
  };

  // Pinned chats lead the flat views, from every machine, in their status order.
  // A section's Settle acts on the rows it shows. Pinned rows sit in Pinned.
  const quietlyAwaitingUnpinned = flatLists.pinned.length > 0
    ? quietlyAwaitingSessions.filter((session) => !session.pinned)
    : quietlyAwaitingSessions;
  const endedUnpinned = flatLists.pinned.length > 0
    ? endedFiltered.filter((session) => !session.pinned)
    : endedFiltered;

  const renderPinnedStatusSection = () => {
    if (isByLane || flatLists.pinned.length === 0) return null;
    const collapsed = workCollapsedSectionIds.includes("status:pinned");
    return (
      <StickyGroupHeader
        sectionId="status:pinned"
        icon={<PushPin size={11} weight="fill" className="shrink-0 text-muted-fg/60" />}
        label="Pinned"
        count={flatLists.pinned.length}
        collapsed={collapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed("status:pinned")}
      >
        {collapsed ? null : renderCards(flatLists.pinned)}
      </StickyGroupHeader>
    );
  };

  const renderGroupedByStatusList = () => {
    const runningCollapsed = workCollapsedSectionIds.includes("status:running");
    const awaitingCollapsed = workCollapsedSectionIds.includes("status:awaiting");
    const endedCollapsed = workCollapsedSectionIds.includes("status:ended");
    return (
    // Single rhythm, container-owned (see StickyGroupHeader): with the borders
    // gone, whitespace IS the grouping, so the gap between groups is the large
    // one and active and quiet groups get the SAME air.
    <div className={cn(GROUP_STACK_CLASS, SESSION_LIST_BLEED_CLASS, "px-1 pb-2")}>
      {renderPinnedStatusSection()}
      <StickyGroupHeader
        sectionId="status:running"
        icon={<span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--color-success)" }} />}
        label="Running"
        count={flatLists.running.length + filteredHandoffJobs.length}
        collapsed={runningCollapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed("status:running")}
      >
        {runningCollapsed ? null : (
          <>
            {renderHandoffCards(filteredHandoffJobs)}
            {renderCards(flatLists.running)}
          </>
        )}
      </StickyGroupHeader>
      <StickyGroupHeader
        sectionId="status:awaiting"
        icon={<span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--color-warning)" }} />}
        label="Your move"
        count={flatLists.awaiting.length}
        collapsed={awaitingCollapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed("status:awaiting")}
        headerAction={quietlyAwaitingUnpinned.length > 0 ? (
          <button
            type="button"
            className="rounded px-1 py-0.5 text-[9px] font-medium text-muted-fg/55 transition-colors hover:bg-fg/[0.06] hover:text-fg"
            onClick={(event) => {
              event.stopPropagation();
              void settleSessions(quietlyAwaitingUnpinned);
            }}
          >
            {flatLists.rows.size ? "Settle local" : "Settle all"}
          </button>
        ) : null}
      >
        {awaitingCollapsed ? null : renderCards(flatLists.awaiting)}
      </StickyGroupHeader>
      <StickyGroupHeader
        sectionId="status:ended"
        icon={<span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--color-error)" }} />}
        label="Ended"
        count={flatLists.ended.length}
        collapsed={endedCollapsed}
        onToggleCollapsed={() => toggleWorkSectionCollapsed("status:ended")}
        headerAction={endedUnpinned.length > 0 ? (
          <button
            type="button"
            className="rounded px-1 py-0.5 text-[9px] font-medium text-muted-fg/55 transition-colors hover:bg-fg/[0.06] hover:text-fg"
            onClick={(event) => {
              event.stopPropagation();
              void settleSessions(endedUnpinned);
            }}
          >
            {flatLists.rows.size ? "Settle local" : "Settle all"}
          </button>
        ) : null}
      >
        {endedCollapsed ? null : renderCards(flatLists.ended)}
      </StickyGroupHeader>
      {renderQuietZone(flatLists.snoozed.length + flatLists.settled.length > 0, (
        <>
          {renderSnoozedStatusSection()}
          {renderSettledStatusSection()}
        </>
      ))}
    </div>
    );
  };

  // "No sessions" must not claim an empty machine when another machine is busy.
  const hasForeignSessions = visibleForeignRows.length > 0;


  // Sent to the lane's own machine, which refuses once the folder is gone.
  const stopLaneDelete = (laneId: string, laneName: string, pin: OpenProjectBinding | null) => {
    const showRefusal = (message: string) => showToast({
      title: `Could not stop deleting ${laneName}`,
      message,
      tone: "error",
    });
    void withChatPin(pin, (chatPin) => window.ade.lanes.cancelDelete({ laneId }, chatPin))
      .then((result) => {
        if (!result.cancelled) showRefusal(result.reason ?? "The delete is past the point where it can stop.");
      })
      .catch((error: unknown) => showRefusal(extractError(error)));
  };

  const renderLaneGroup = (lane: LaneSummary) => {
    const list = sessionsGroupedByLane?.get(lane.id) ?? [];
    const laneHandoffJobs = handoffJobsByLaneId.get(lane.id) ?? [];
    const lanePinned = workPinnedLaneIdSet.has(lane.id);
    // A pinned lane keeps the full header even when everything in it has
    // settled; only its position is exempt from the sink.
    const laneQuiet = isLaneQuiet(lane.id) && !lanePinned;
    const deleteProgress = deleteProgressByLaneId[lane.id] ?? null;
    // A lane being torn down keeps its divider: the busy overlay lives on the
    // header, and "Deleting lane" is the one thing worth reading at that moment.
    const headerless = headerlessLaneIds.has(lane.id) && !deleteProgress;
    // A quiet lane starts collapsed, and — like the quiet tails — records
    // only the *explicit expand*, so it re-quiets on its own once the user
    // moves on instead of leaving a stale "expanded" entry behind forever.
    const laneOpenMarker = `lane-open:${lane.id}`;
    const collapsed = laneQuiet
      ? !workCollapsedSectionIds.includes(laneOpenMarker)
      : workCollapsedLaneIds.includes(lane.id);
    const total = list.length + laneHandoffJobs.length;
    const laneAccent = lane.color ?? null;
    const laneHeaderTint = laneSurfaceTint(laneAccent, "pastel");
    const laneIcon = (
      <span
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
        style={{ color: laneHeaderTint.text ?? (laneAccent ? toneText(laneAccent) : "var(--color-muted-fg)") }}
      >
        <LaneEmojiGlyph
          emoji={lane.emoji}
          icon={lane.icon}
          fallback={<LaneIcon size={12} weight="regular" />}
        />
      </span>
    );
    const lanePrs = boundMachineLanePrs(prsByLaneId, lane.id);
    const primaryPr = selectPrimaryLanePr(lane, lanePrs);
    // The divider's pill opens in the lane's open session when there is one,
    // else its most recent; a lane with no sessions has no pane to open in.
    const prSession = list.find((session) => session.id === selectedSessionId) ?? list[0] ?? null;
    const prBadge = primaryPr ? (
      <LanePrBadge
        pr={primaryPr}
        prs={lanePrs}
        onOpen={(target) => openLanePr(target, { foreign: false, navigate })}
        onOpenPill={prSession ? (target) => openLanePrInSession(prSession, target) : undefined}
        onOpenList={() => navigate(`/prs${buildPrsRouteSearch({
          activeTab: "normal",
          selectedPrId: null,
          selectedLaneId: lane.id,
        })}`)}
      />
    ) : null;
    // The lane's machine, for the hover cards of its rows. No row or header
    // draws it: the machine is named only in the hover card and the composer.
    const machineMarker = markersByLaneId.get(lane.id) ?? null;
    // A lane already filed into a quiet shelf renders its rows flat: the shelf
    // states the tier once, for everything under it.
    // The Working shelf is not quiet: its lanes keep their live cards and tails.
    const inQuietShelf = isQuietLaneShelf(laneShelfFor(lane.id)) && !sharedBranchInboxKeepIds.has(lane.id);
    return (
      <StickyGroupHeader
        key={lane.id}
        sectionId={lane.id}
        icon={laneIcon}
        label={laneDisplayName(lane)}
        namingLaneId={lane.id}
        subLabel={branchNameFromRef(lane.branchRef)}
        variant="lane"
        count={total}
        collapsed={collapsed}
        headerless={headerless}
        accentColor={laneAccent}
        prBadge={prBadge}
        machineMarker={laneCloudProvider(lane)
          ? <LaneCloudMarker provider={laneCloudProvider(lane)!} />
          : null}
        busyLabel={deleteProgress ? getLaneDeleteStatusLabel(deleteProgress) : null}
        // A lane of the tab's copy: the stop goes to that copy.
        onStopBusy={deleteProgress?.cancellable ? () => stopLaneDelete(lane.id, lane.name, tabCopyPin) : null}
        pinned={lanePinned}
        dragProps={laneDragProps(lane.id)}
        dropIndicatorEdge={laneDrop?.laneId === lane.id ? laneDrop.edge : null}
        layoutDependency={laneOrderSignature}
        laneStatus={laneFocusByLaneId.get(lane.id)?.status ?? null}
        laneFailed={laneFocusByLaneId.get(lane.id)?.failed ?? false}
        // A tab on an ADE Cloud lane's own computer: its lane may be due for deletion.
        laneNote={laneNoteOf(null, lane.id)}
        quietCounts={laneQuiet && collapsed
          ? {
              snoozed: list.filter((session) =>
                unfilteredQuietBuckets.snoozed.has(session.id)
                && !workNesting.excludedTopLevelIds.has(session.id)
              ).length,
              settled: list.filter((session) =>
                unfilteredQuietBuckets.settled.has(session.id)
                && !workNesting.excludedTopLevelIds.has(session.id)
              ).length,
            }
          : null}
        onToggleCollapsed={() => {
          if (deleteProgress) return;
          if (laneQuiet) toggleWorkSectionCollapsed(laneOpenMarker);
          else toggleWorkLaneCollapsed(lane.id);
        }}
        onContextMenu={deleteProgress ? undefined : (e) => triggerLaneContextMenu(lane.id, e)}
      >
        {collapsed && !headerless ? null : (
          <>
            {renderHandoffCards(laneHandoffJobs)}
            {headerless
              // A singleton skips the snoozed/settled tails entirely: wrapping one
              // row in a "1 settled" disclosure under no header is more chrome than
              // the row it hides, and the shelf this group files into already says
              // which tier it is in.
              //
              // The lone card inherits everything the divider would have carried:
              // the lane identity, the machine marker, the PR badge, and — via the
              // session context menu — the lane menu, which would otherwise have no
              // right-click target.
              ? renderCards(list, {
                  showLaneIdentity: true,
                  lanePr: primaryPr,
                  lanePrs,
                  onOpenLanePrs: () => navigate(`/prs${buildPrsRouteSearch({
                    activeTab: "normal",
                    selectedPrId: null,
                    selectedLaneId: lane.id,
                  })}`),
                  machineMarker,
                  laneCloud: laneCloudProvider(lane),
                  laneActions: {
                    laneId: lane.id,
                    laneName: lane.name,
                    lane,
                    onToggleWorkPin: toggleWorkLanePinned,
                    workPinnedLaneIds,
                    workPinLaneId: lane.id,
                    // Anchored at the session menu's own position, so the lane menu
                    // opens where the user right-clicked rather than jumping.
                    open: ({ x, y }) => triggerLaneContextMenu(lane.id, {
                      preventDefault: () => {},
                      clientX: x,
                      clientY: y,
                    }),
                  },
                })
              : renderLaneSessionLists(lane.id, list, {
                  quiet: laneQuiet,
                  flat: inQuietShelf,
                  cardOptions: machineMarker ? { machineMarker } : undefined,
                })}
          </>
        )}
      </StickyGroupHeader>
    );
  };

  /**
   * The cross-machine counterpart of `renderLaneGroup`. One function, called
   * from the main list AND from both shelves, so a foreign lane is filed by the
   * same rule and rendered in the same shape wherever it ends up — the two
   * render paths used to be separate, which is why a foreign lane could never
   * shelve at all.
   */
  const renderForeignLaneGroup = (entry: ForeignLaneEntry) => {
    const { row, compositeLaneId, quiet, fullQuiet, nesting, fullNesting, shelf } = entry;
    // One resolver, one answer. With lanes from several computers on screen,
    // every header not on this computer names its computer, so two Primaries
    // read as two computers.
    const headerMarker = markersByLaneId.get(compositeLaneId) ?? null;
    // Keyed the same way the delete was started (`machineId:laneId`), never by the
    // bare lane id, which can name a lane on this machine.
    const deleteProgress = deleteProgressByLaneId[compositeLaneId] ?? null;
    // A one-chat foreign lane collapses into its card exactly like a local one.
    // This used to be unreachable for foreign lanes at all, which is why half
    // the sidebar drew dividers the other half didn't — and why which half
    // flipped when you switched the tab's machine. A lane being torn down keeps
    // its divider, as `renderLaneGroup` does, because the busy label lives on it.
    const headerless = headerlessLaneIds.has(compositeLaneId) && !deleteProgress;
    // An offline machine's group folds shut like a quiet one: retained and
    // inspectable, not presented as live work. Note this is NOT the shelving
    // test (see `foreignLaneShelving`) — an offline machine's last-reported
    // running row collapses the group but keeps the lane in the inbox.
    const rowUpdating = updatingMachines.has(machineIdOfSlot(row.machineId));
    const laneQuiet = !foreignRowHasLiveWork(row, fullQuiet.active, reconnectingMachineIds.includes(row.machineId) || rowUpdating);
    const laneOpenMarker = `lane-open:${compositeLaneId}`;
    const collapsed = laneQuiet
      ? !workCollapsedSectionIds.includes(laneOpenMarker)
      : workCollapsedLaneIds.includes(compositeLaneId);
    // A shelved lane shows nothing but its header, so the header has to keep
    // carrying everything that identifies the lane — the machine marker below,
    // and the PR badge here. The lookup is keyed by the row's OWN machine: a
    // bare lane id would answer out of whichever machine happened to claim it,
    // and cross-machine handoff makes that a real collision, not a theoretical
    // one.
    const lanePrs = lanePrsForMachine(prsByLaneId, row.machineId, row.lane.id);
    const primaryPr = selectPrimaryLanePr(
      row.lane,
      lanePrs,
    );
    // Every card of the group names the lane's machine in its hover card.
    const cardOptions: RenderCardOptions = {
      foreignRow: row,
      machineMarker: headerMarker,
      nesting,
      markNesting: fullNesting,
    };
    const foreignExcluded = nesting.excludedTopLevelIds;
    const quietTop = {
      active: quiet.active.filter((session) => !foreignExcluded.has(session.id)),
      snoozed: quiet.snoozed.filter((session) => !foreignExcluded.has(session.id)),
      settled: quiet.settled.filter((session) => !foreignExcluded.has(session.id)),
    };
    // The lane menu would otherwise have no right-click target once the divider
    // is gone. Same rescue `renderLaneGroup` performs for a local singleton,
    // routed through the foreign menu so its actions stay binding-aware.
    const singletonLaneActions = foreignSingletonLaneActions(row);
    return (
      <StickyGroupHeader
        key={compositeLaneId}
        sectionId={compositeLaneId}
        icon={
          <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted-fg/55">
            <LaneIcon size={12} weight="regular" />
          </span>
        }
        label={laneDisplayName(row.lane)}
        subLabel={branchNameFromRef(row.lane.branchRef)}
        variant="lane"
        count={row.sessions.length}
        collapsed={collapsed}
        headerless={headerless}
        busyLabel={deleteProgress ? getLaneDeleteStatusLabel(deleteProgress) : null}
        // That machine's delete has no progress feed here, so Stop is always
        // offered and the machine says whether it still can.
        onStopBusy={deleteProgress && row.binding
          ? () => stopLaneDelete(row.lane.id, row.lane.name, row.binding)
          : null}
        accentColor={row.lane.color ?? null}
        prBadge={primaryPr ? (
          <LanePrBadge
            pr={primaryPr}
            prs={lanePrs}
            onOpen={(target) => openLanePr(target, { foreign: true, navigate })}
          />
        ) : null}
        laneStatus={entry.focusStatus}
        laneFailed={entry.focusFailed}
        quietCounts={laneQuiet && collapsed
          ? {
              snoozed: quietTop.snoozed.length,
              settled: quietTop.settled.length,
            }
          : null}
        // A sleeping cloud computer's lane looks like any other: a send wakes it.
        // A deleted one's too, with its one quiet mark.
        dimmed={!rowShowsConnected(row) || reconnectingMachineIds.includes(row.machineId) || rowUpdating}
        laneNote={laneNoteOf(row, row.lane.id)}
        onToggleCollapsed={() => {
          if (laneQuiet) toggleWorkSectionCollapsed(laneOpenMarker);
          else toggleWorkLaneCollapsed(compositeLaneId);
        }}
        onContextMenu={row.binding
          ? (event) => triggerForeignLaneContextMenu(
            row.lane,
            row.binding!,
            row.machineName,
            row.machineId,
            event,
          )
          : undefined}
      >
        {collapsed && !headerless ? null : headerless
          // A singleton skips the snoozed/settled tails entirely, and ignores
          // shelf flattening — both are ways of labelling a GROUP, and there is
          // no group here, just one card that carries its own status. Identical
          // to `renderLaneGroup`'s headerless branch, deliberately.
          ? renderCards(row.sessions, {
              foreignRow: row,
              showLaneIdentity: true,
              lanePr: primaryPr,
              lanePrs,
              machineMarker: headerMarker,
              nesting,
              markNesting: fullNesting,
              ...(singletonLaneActions ? { laneActions: singletonLaneActions } : {}),
            })
          : isQuietLaneShelf(shelf)
          // Inside a quiet shelf, and therefore flat — the same rule as
          // `renderLaneSessionLists`'s `flat` branch: the shelf header already
          // states the tier for everything under it, so a further per-lane
          // SNOOZED/SETTLED disclosure would reveal a label rather than content.
          ? renderCards(row.sessions, { compact: true, ...cardOptions })
          : (
            <>
              {renderCards(quietTop.active, cardOptions)}
              {renderLaneQuietTail(
                `snoozed-open:${compositeLaneId}`,
                snoozedSectionIcon,
                "snoozed",
                quietTop.snoozed,
                { compact: laneQuiet, ...cardOptions },
              )}
              {renderLaneQuietTail(
                `settled-open:${compositeLaneId}`,
                settledSectionIcon,
                "settled",
                quietTop.settled,
                { compact: laneQuiet, ...cardOptions },
              )}
            </>
          )}
      </StickyGroupHeader>
    );
  };

  /**
   * Fully-quiet lanes leave the inbox for a shelf at the bottom, in this order:
   * inbox → Snoozed → Settled. A lane is demoted only when EVERY row agrees on
   * one tier (`laneShelfFor`); anything mixed keeps its place upstairs.
   *
   * Cross-machine lanes split the same three ways (`foreignLaneShelving`) and
   * join the same three destinations: the shelf is about how quiet the work is,
   * never about which machine it happens to be sitting on.
   */
  const snoozedShelfLanes = orderedLanes.filter((lane) => (
    laneShelfFor(lane.id) === "snoozed" && !sharedBranchInboxKeepIds.has(lane.id)
  ));
  const settledShelfLanes = orderedLanes.filter((lane) => (
    laneShelfFor(lane.id) === "settled" && !sharedBranchInboxKeepIds.has(lane.id)
  ));
  const mainLanes = orderedLanes.filter((lane) => (
    laneShelfFor(lane.id) === null || sharedBranchInboxKeepIds.has(lane.id)
  ));
  const mainForeignRows = foreignLaneShelving
    .filter((entry) => entry.shelf === null || sharedBranchInboxKeepIds.has(entry.compositeLaneId))
    .map((entry) => (
      sharedBranchInboxKeepIds.has(entry.compositeLaneId) ? { ...entry, shelf: null } : entry
    ));
  const snoozedShelfForeignRows = foreignLaneShelving.filter((entry) => (
    entry.shelf === "snoozed" && !sharedBranchInboxKeepIds.has(entry.compositeLaneId)
  ));
  const settledShelfForeignRows = foreignLaneShelving.filter((entry) => (
    entry.shelf === "settled" && !sharedBranchInboxKeepIds.has(entry.compositeLaneId)
  ));
  // A shelf counts threads, not lanes: the visible top-level rows (nested
  // subagents and attached shells ride on their parent's card) plus pending
  // handoffs. Filtered-out rows are not visible, so they do not count.
  const shelfThreadCount = (laneList: LaneSummary[], foreignEntries: ForeignLaneEntry[]) => {
    let count = 0;
    for (const lane of laneList) {
      count += countUnexcluded(sessionsGroupedByLane?.get(lane.id) ?? [], workNesting.excludedTopLevelIds)
        + (handoffJobsByLaneId.get(lane.id)?.length ?? 0);
    }
    for (const entry of foreignEntries) {
      count += countUnexcluded(entry.row.sessions, entry.nesting.excludedTopLevelIds);
    }
    return count;
  };
  const snoozedShelfCount = shelfThreadCount(snoozedShelfLanes, snoozedShelfForeignRows);
  const settledShelfCount = shelfThreadCount(settledShelfLanes, settledShelfForeignRows);
  // The Working shelf: lanes with nothing waiting on the user while "Fold busy
  // lanes" is on. Not part of the quiet zone — this work is live — so it sits
  // above the rule, and its lanes keep their full cards.
  const workingShelfLanes = orderedLanes.filter((lane) => (
    laneShelfFor(lane.id) === "working" && !sharedBranchInboxKeepIds.has(lane.id)
  ));
  const workingShelfForeignRows = foreignLaneShelving.filter((entry) => (
    entry.shelf === "working" && !sharedBranchInboxKeepIds.has(entry.compositeLaneId)
  ));
  const workingShelfCount = shelfThreadCount(workingShelfLanes, workingShelfForeignRows);
  // Only the user opens or closes the Working shelf. The open lane folds into
  // it like any other busy lane: the chat stays open in the main pane, and its
  // card shows again when the user unfolds the shelf.
  const workingShelfCollapsed = isQuietShelfCollapsed(workCollapsedSectionIds, "lane-shelf:working");

  /**
   * Is this shelved row actually showing cards? A shelved lane is quiet by
   * construction, so its collapse state is the explicit-expand marker (the same
   * rule `renderLaneGroup`/`renderForeignLaneGroup` apply). A headerless
   * singleton is "open", but it is one flat card with no header above it — a
   * row, not a group — so it keeps the row rhythm.
   */
  const isShelfRowExpanded = (rowId: string, headerless = false) => (
    !headerless && workCollapsedSectionIds.includes(`lane-open:${rowId}`)
  );
  /** Wraps a shelf child so the gap around it can depend on its own state. */
  const shelfRow = (rowId: string, expanded: boolean, node: React.ReactNode) => (
    <div
      key={rowId}
      data-shelf-row={rowId}
      data-shelf-row-expanded={expanded ? "true" : undefined}
      className={expanded ? SHELF_EXPANDED_ROW_CLASS : undefined}
    >
      {node}
    </div>
  );

  const buildLaneItems = (
    localLanes: LaneSummary[],
    foreignEntries: ForeignLaneEntry[],
  ): ClusterableLaneItem[] => [
    // `StickyGroupHeader` returns null when its count is zero, but the JSX
    // element itself is still truthy until React evaluates that component.
    // Filter at the source so an empty/deleted local lane cannot qualify a
    // foreign sibling for a dashed cluster.
    ...localLanes
      .filter((lane) => (
        (sessionsGroupedByLane?.get(lane.id)?.length ?? 0)
        + (handoffJobsByLaneId.get(lane.id)?.length ?? 0) > 0
      ))
      .map((lane): ClusterableLaneItem => ({ id: lane.id, kind: "local", lane })),
    ...foreignEntries.map((entry): ClusterableLaneItem => ({
      id: entry.compositeLaneId,
      kind: "foreign",
      entry,
    })),
  ];

  const stackPlacementForLaneItem = (item: ClusterableLaneItem) => {
    const lane = item.kind === "local" ? item.lane : item.entry.row.lane;
    const lanePrs = item.kind === "local"
      ? boundMachineLanePrs(prsByLaneId, lane.id)
      : lanePrsForMachine(prsByLaneId, item.entry.row.machineId, lane.id);
    const stack = selectPrimaryLanePr(lane, lanePrs)?.stack ?? null;
    return stack && stack.size > 1 ? { key: stack.id, position: stack.position } : null;
  };

  // A GitHub stack is pulled together top layer first, except in Manual, where
  // the user's own order wins and only stack lanes they placed together share
  // a rail.
  const renderClusterItems = (items: ClusterableLaneItem[]) => {
    const stacked = applyStackAdjacency(items, stackPlacementForLaneItem);
    const stackKeyById = new Map(stacked.map((entry) => [entry.item.id, entry.stackKey]));
    const ordered = workLaneSortMode === "manual" ? items : stacked.map((entry) => entry.item);
    return applySharedBranchAdjacency(ordered, clusterKeyForLaneItem).map((entry) => {
      const stackKey = stackKeyById.get(entry.item.id) ?? null;
      switch (entry.item.kind) {
        case "local":
          return {
            id: entry.item.id,
            clusterKey: entry.clusterKey,
            stackKey,
            node: renderLaneGroup(entry.item.lane),
          };
        case "foreign":
          return {
            id: entry.item.id,
            clusterKey: entry.clusterKey,
            stackKey,
            node: renderForeignLaneGroup(entry.item.entry),
          };
        default: {
          const _exhaustive: never = entry.item;
          return _exhaustive;
        }
      }
    });
  };

  const clusterLaneItems = (
    localLanes: LaneSummary[],
    foreignEntries: ForeignLaneEntry[],
  ) => renderClusterItems(buildLaneItems(localLanes, foreignEntries));

  // A returned lane leads the active tier. Pins, the primary lane, and quiet
  // rows stay put, exactly as they do for the local-only order in
  // `orderedLanes`; foreign entries use the same rule keyed by their composite
  // id. Not in Manual: there the user's own order is the point, and a float
  // would undo every drag of a returned lane (the same exemption
  // `orderedLanes` makes).
  const mainLaneItems = workLaneSortMode === "manual"
    ? buildLaneItems(mainLanes, mainForeignRows)
    : floatReturnedLanes(
      buildLaneItems(mainLanes, mainForeignRows),
      laneReturnState.returnedAtMs,
      (item) => (item.kind === "local"
        ? item.lane.laneType !== "primary"
          && !workPinnedLaneIdSet.has(item.lane.id)
          && !isLaneQuiet(item.lane.id)
        : item.entry.row.lane.laneType !== "primary"
          && !workPinnedLaneIdSet.has(item.id)
          && !workPinnedLaneIdSet.has(item.entry.row.lane.id)),
    );

  const clusteredShelfItems = (
    localLanes: LaneSummary[],
    foreignEntries: ForeignLaneEntry[],
  ) => clusterLaneItems(localLanes, foreignEntries).map((item) => ({
    ...item,
    node: shelfRow(
      item.id,
      isShelfRowExpanded(item.id, headerlessLaneIds.has(item.id)),
      item.node,
    ),
  }));

  const renderByLaneList = () => (
    // `pb-2` matches the status/time stacks: the quiet zone closes this column,
    // so any extra bottom padding reads as dead space under the last shelf row
    // rather than as the deliberate breathing room above the footer rule.
    <div className={cn(GROUP_STACK_CLASS, SESSION_LIST_BLEED_CLASS, "px-1 pb-2")}>
      {/* Lanes a new-lane launch is still setting up. The brain has reserved
          the lane but the lane list does not have it yet, so the group is
          named from the launch; it is a lane in the making, not an orphan.
          Sits where a brand-new lane lands once real (newest first). */}
      {launchingLaneGroups.map(([laneId, list]) => (
        <StickyGroupHeader
          key={laneId}
          sectionId={laneId}
          icon={<LaneIcon size={12} weight="regular" className="h-3.5 w-3.5 shrink-0 text-muted-fg/55" />}
          label={(list[0] ? sessionLaneDisplayName(list[0]).trim() : "") || laneId}
          variant="lane"
          count={list.length}
          collapsed={workCollapsedLaneIds.includes(laneId)}
          onToggleCollapsed={() => toggleWorkLaneCollapsed(laneId)}
        >
          {workCollapsedLaneIds.includes(laneId) ? null : renderLaneSessionLists(laneId, list)}
        </StickyGroupHeader>
      ))}
      {renderSharedBranchClusters(
        renderClusterItems(mainLaneItems),
        GROUP_STACK_CLASS,
      )}
      {orphanLaneGroups.map(([laneId, list]) => {
        const laneHandoffJobs = handoffJobsByLaneId.get(laneId) ?? [];
        const collapsed = workCollapsedLaneIds.includes(laneId);
        const trimmedLaneName = (list[0] ? sessionLaneDisplayName(list[0]) : "").trim();
        const label = trimmedLaneName.length > 0 ? trimmedLaneName : laneHandoffJobs[0]?.laneName ?? laneId;
        const canRefreshRecords = Boolean(onRefreshOrphanSessions);
        return (
          <StickyGroupHeader
            key={laneId}
            sectionId={`orphan:${laneId}`}
            icon={<WarningCircle size={12} weight="regular" className="h-3.5 w-3.5 shrink-0 text-muted-fg/55" />}
            label={`Orphaned sessions: ${label}`}
            count={list.length + laneHandoffJobs.length}
            collapsed={collapsed}
            heading
            headerAction={(
              <SmartTooltip
                forceEnabled
                content={{
                  label: "Refresh lane and session records",
                  description: "Reconcile this group with its owning runtime. Nothing is deleted.",
                }}
              >
                <button
                  type="button"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-fg/55 transition-colors hover:bg-fg/[0.06] hover:text-fg disabled:cursor-not-allowed disabled:opacity-35"
                  aria-label={`Refresh lane and session records for ${label}`}
                  disabled={!canRefreshRecords}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRefreshOrphanSessions?.();
                  }}
                >
                  <ArrowClockwise size={12} aria-hidden />
                </button>
              </SmartTooltip>
            )}
            onToggleCollapsed={() => toggleWorkLaneCollapsed(laneId)}
          >
            {collapsed ? null : (
              <>
                <div
                  className="mx-1.5 mb-1.5 border-l border-fg/[0.08] px-2 py-1 text-[10px] leading-relaxed text-muted-fg/65"
                  data-testid="orphan-session-explanation"
                >
                  The lane record is missing from the latest runtime snapshot. Refresh to reconcile this group with its
                  owning machine. {BRAND.NAME} will not delete sessions, Git branches, worktrees, commits, or pull requests.
                </div>
                {renderHandoffCards(laneHandoffJobs)}
                {renderLaneSessionLists(laneId, list)}
              </>
            )}
          </StickyGroupHeader>
        );
      })}
      {/* Archiving a lane archives its sessions, so this block only holds a
          chat restored on its own from the Archive while its lane stays
          archived (or one a peer on an older ADE left behind). */}
      {archivedLaneGroups.map(([laneId, list]) => {
        const laneHandoffJobs = handoffJobsByLaneId.get(laneId) ?? [];
        const collapsed = workCollapsedLaneIds.includes(laneId);
        const trimmedLaneName = (list[0] ? sessionLaneDisplayName(list[0]) : "").trim();
        const label = trimmedLaneName.length > 0 ? trimmedLaneName : laneHandoffJobs[0]?.laneName ?? laneId;
        return (
          <StickyGroupHeader
            key={laneId}
            sectionId={`archived:${laneId}`}
            icon={<Archive size={12} weight="regular" className="h-3.5 w-3.5 shrink-0 text-muted-fg/55" />}
            label={`Archived lane: ${label}`}
            count={list.length + laneHandoffJobs.length}
            collapsed={collapsed}
            heading
            onToggleCollapsed={() => toggleWorkLaneCollapsed(laneId)}
          >
            {collapsed ? null : (
              <>
                <div
                  className="mx-1.5 mb-1.5 border-l border-fg/[0.08] px-2 py-1 text-[10px] leading-relaxed text-muted-fg/65"
                  data-testid="archived-lane-explanation"
                >
                  This lane is archived, but these chats are not. Restore the lane under Settings › Deleted &amp;
                  Archived, or archive the chats.
                </div>
                {renderHandoffCards(laneHandoffJobs)}
                {renderLaneSessionLists(laneId, list)}
              </>
            )}
          </StickyGroupHeader>
        );
      })}
      {handoffOnlyMissingLaneGroups.map(([laneId, jobs]) => {
        const collapsed = workCollapsedLaneIds.includes(laneId);
        const label = jobs[0]?.laneName ?? laneId;
        return (
          <StickyGroupHeader
            key={laneId}
            sectionId={laneId}
            icon={<LaneIcon size={12} weight="regular" className="h-3.5 w-3.5 shrink-0 text-muted-fg/55" />}
            label={label}
            variant="lane"
            count={jobs.length}
            collapsed={collapsed}
            onToggleCollapsed={() => toggleWorkLaneCollapsed(laneId)}
          >
            {collapsed ? null : renderHandoffCards(jobs)}
          </StickyGroupHeader>
        );
      })}
      {/* The shelves close the column inside the quiet zone's single heavier
          rule: Working first (live, so it keeps its colour), then
          hidden-for-now above done. A demoted lane keeps its group — a quiet
          header, or none at all for a singleton — so it is filed, not
          flattened; only its BODY goes flat, because the shelf above it has
          already said what tier every row in it is in. */}
      {renderQuietZone(
        workingShelfCount + snoozedShelfCount + settledShelfCount > 0,
        (() => {
          const snoozedShelfCollapsed = isQuietShelfCollapsed(workCollapsedSectionIds, "lane-shelf:snoozed");
          const settledShelfCollapsed = isQuietShelfCollapsed(workCollapsedSectionIds, "lane-shelf:settled");
          return (
            <>
              <StickyGroupHeader
                sectionId="lane-shelf:working"
                icon={<CircleDashed size={12} weight="bold" aria-hidden className="shrink-0 text-[var(--color-info)]" />}
                label="Working"
                tone="working"
                heading
                count={workingShelfCount}
                // Collapsed unless explicitly opened, like the quiet shelves: the point
                // is to stop looking at busy lanes until they need you.
                collapsed={workingShelfCollapsed}
                onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("lane-shelf:working"))}
              >
                {workingShelfCollapsed ? null : (
                  <div className={GROUP_STACK_CLASS} data-testid="shelf-body-working">
                    {renderSharedBranchClusters(
                      clusterLaneItems(workingShelfLanes, workingShelfForeignRows),
                      GROUP_STACK_CLASS,
                    )}
                  </div>
                )}
              </StickyGroupHeader>
              <StickyGroupHeader
                sectionId="lane-shelf:snoozed"
                icon={snoozedSectionIcon}
                label="Snoozed"
                variant="quiet-shelf"
                tone="snoozed"
                heading
                count={snoozedShelfCount}
                // Collapsed unless explicitly opened — see `quietShelfOpenMarker`.
                collapsed={snoozedShelfCollapsed}
                onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("lane-shelf:snoozed"))}
              >
                {/* Row rhythm, not group rhythm — see `SHELF_BODY_STACK_CLASS`;
                    a collapsed shelved lane is a one-line row and only an
                    expanded one earns the group gap. Same-branch lanes still
                    sit together; otherwise local still reads before foreign. */}
                {snoozedShelfCollapsed ? null : (
                  <div className={SHELF_BODY_STACK_CLASS} data-testid="shelf-body-snoozed">
                    {renderSharedBranchClusters(
                      clusteredShelfItems(snoozedShelfLanes, snoozedShelfForeignRows),
                      SHELF_BODY_STACK_CLASS,
                    )}
                  </div>
                )}
              </StickyGroupHeader>
              <StickyGroupHeader
                sectionId="lane-shelf:settled"
                icon={settledSectionIcon}
                label="Settled"
                variant="quiet-shelf"
                tone="settled"
                heading
                count={settledShelfCount}
                collapsed={settledShelfCollapsed}
                onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("lane-shelf:settled"))}
              >
                {settledShelfCollapsed ? null : (
                  <div className={SHELF_BODY_STACK_CLASS} data-testid="shelf-body-settled">
                    {renderSharedBranchClusters(
                      clusteredShelfItems(settledShelfLanes, settledShelfForeignRows),
                      SHELF_BODY_STACK_CLASS,
                    )}
                  </div>
                )}
              </StickyGroupHeader>
            </>
          );
        })(),
      )}
    </div>
  );

  const renderByTimeList = () => {
    const todayCollapsed = workCollapsedSectionIds.includes("time:today");
    const yesterdayCollapsed = workCollapsedSectionIds.includes("time:yesterday");
    const olderCollapsed = workCollapsedSectionIds.includes("time:older");
    return (
      <div className={cn(GROUP_STACK_CLASS, SESSION_LIST_BLEED_CLASS, "px-1 pb-2")}>
        {renderPinnedStatusSection()}
        <StickyGroupHeader
          sectionId="time:today"
          icon={null}
          label="Today"
          count={timeBuckets.today.length + handoffTimeBuckets.today.length}
          collapsed={todayCollapsed}
          onToggleCollapsed={() => toggleWorkSectionCollapsed("time:today")}
        >
          {todayCollapsed ? null : (
            <>
              {renderHandoffCards(handoffTimeBuckets.today)}
              {renderCards(timeBuckets.today)}
            </>
          )}
        </StickyGroupHeader>
        <StickyGroupHeader
          sectionId="time:yesterday"
          icon={null}
          label="Yesterday"
          count={timeBuckets.yesterday.length + handoffTimeBuckets.yesterday.length}
          collapsed={yesterdayCollapsed}
          onToggleCollapsed={() => toggleWorkSectionCollapsed("time:yesterday")}
        >
          {yesterdayCollapsed ? null : (
            <>
              {renderHandoffCards(handoffTimeBuckets.yesterday)}
              {renderCards(timeBuckets.yesterday)}
            </>
          )}
        </StickyGroupHeader>
        <StickyGroupHeader
          sectionId="time:older"
          icon={null}
          label="Older"
          count={timeBuckets.older.length + handoffTimeBuckets.older.length}
          collapsed={olderCollapsed}
          onToggleCollapsed={() => toggleWorkSectionCollapsed("time:older")}
        >
          {olderCollapsed ? null : (
            <>
              {renderHandoffCards(handoffTimeBuckets.older)}
              {renderCards(timeBuckets.older)}
            </>
          )}
        </StickyGroupHeader>
        {renderQuietZone(flatLists.snoozed.length + flatLists.settled.length > 0, (
          <>
            {renderSnoozedStatusSection()}
            {renderSettledStatusSection()}
          </>
        ))}
      </div>
    );
  };

  const boardElement = isBoard && boardUnion.buckets ? (
    <WorkKanbanBoard
      buckets={boardUnion.buckets}
      waitingReasons={boardUnion.waitingReasons}
      renderCard={renderBoardCard}
      laneAccentFor={(session) =>
        boardUnion.sessionRow.get(session.id)?.lane.color
        ?? laneById.get(session.laneId)?.color
        ?? null
      }
      onMoveSession={handleBoardMove}
      pulsingSessionIds={boardMovePulses}
    />
  ) : null;

  return (
    <SessionListProjectContext.Provider value={sessionListProjectContext}>
    <div
      className="relative flex h-full flex-col overflow-hidden"
      style={{ background: "var(--work-session-sidebar-bg, var(--work-sidebar-bg))" }}
    >
      {/* Compact toolbar */}
      <div className="ade-session-list-toolbar shrink-0 border-b border-fg/[0.06]">
        {/* Three borderless controls and no rule beneath them. The strip used to
            spend four boundaries — input, funnel, outlined button, divider —
            before the first chat, which left hover nothing to say. */}
        <div
          className="ade-session-list-toolbar-row flex h-8 min-w-0 items-center gap-1 overflow-hidden px-2"
          data-testid="work-session-list-header"
        >
          <SmartTooltip
            content={{
              label: "Search",
              description: "Open the command palette to search chats, lanes, files, and commands.",
              shortcut: commandPaletteShortcut ?? undefined,
            }}
            wrapperClassName="ade-session-list-toolbar-search min-w-0 flex-1"
            wrapperStyle={{ display: "flex" }}
          >
            <button
              type="button"
              className={cn(SIDEBAR_BARE_BUTTON_CLASS, "h-6 min-w-0 flex-1 px-1 text-[10px]")}
              onClick={openCommandPalette}
              aria-label="Search chats and commands"
              data-testid="work-sidebar-search"
              data-onboarding-anchor="search"
            >
              <MagnifyingGlass size={12} aria-hidden />
              <span className="ade-session-list-toolbar-search-label min-w-0 flex-1 truncate text-left">Search</span>
              <span className="flex-1" aria-hidden />
              {commandPaletteShortcut && !focusPagerShown ? (
                <kbd className="shrink-0 rounded-sm bg-fg/[0.05] px-1 py-px text-[9px] font-medium text-muted-fg/60">
                  {commandPaletteShortcut}
                </kbd>
              ) : null}
            </button>
          </SmartTooltip>
          {/* Focus, then List ↔ board, then the funnel. Focus folds busy
              lanes; its right half (shown only while Focus is on) swaps the
              work area for the Focus grid, so the bar itself says the grid
              belongs to Focus. Board has its own Working column, so Focus has
              nothing to fold there and dims. */}
          {setWorkFoldBusyLanes ? (
            <WorkFocusPill
              on={foldBusyLanesActive}
              grid={workFocusGrid}
              disabled={isBoard}
              focusCount={focusQueueCount}
              onToggle={() => setWorkFoldBusyLanes(!foldBusyLanesActive)}
              onToggleGrid={setWorkFocusGrid ? () => setWorkFocusGrid(!workFocusGrid) : undefined}
            />
          ) : null}
          {focusPager && focusPagerShown ? <WorkFocusToolbarPager model={focusPager} /> : null}
          {/* The Focus grid has no board, so its pager takes this slot. Leave
              the grid with the pill's grid half. */}
          {boardAvailable && setWorkViewMode && !(workFocusGrid && foldBusyLanesActive) ? (
            <div
              className="ade-work-segmented shrink-0"
              role="group"
              aria-label="Session view"
              data-testid="work-view-mode-toggle"
            >
              {([
                { mode: "list" as const, label: "List", Icon: ListBullets, description: "One scrolling list." },
                { mode: "board" as const, label: "Board", Icon: Kanban, description: "Columns by status." },
              ]).map(({ mode, label, Icon, description }) => (
                <SmartTooltip key={mode} content={{ label, description }}>
                  <button
                    type="button"
                    className="ade-work-segmented-item"
                    data-active={workViewMode === mode ? "true" : undefined}
                    aria-pressed={workViewMode === mode}
                    aria-label={`${label} view`}
                    data-testid={`work-view-mode-${mode}`}
                    onClick={() => {
                      if (mode === "board" && workFocusGrid) setWorkFocusGrid?.(false);
                      setWorkViewMode(mode);
                    }}
                  >
                    <Icon size={12} weight={workViewMode === mode ? "fill" : "regular"} aria-hidden />
                  </button>
                </SmartTooltip>
              ))}
            </div>
          ) : null}
          <SmartTooltip
            content={{
              label: "Filters",
              description: activeFilterCount > 0
                ? `${activeFilterCount} filter${activeFilterCount === 1 ? "" : "s"} on. Some chats are hidden.`
                : "Group, sort and filter the list.",
            }}
          >
            <button
              type="button"
              className={cn(
                SIDEBAR_BARE_BUTTON_CLASS,
                "ade-session-list-toolbar-filter relative h-6 shrink-0 justify-center",
                activeFilterCount > 0 ? "gap-1 px-1.5" : "w-6",
                WORK_FILTER_FOCUS_CLASS,
                (filterOpen || activeFilterCount > 0) && "bg-fg/[0.04] text-fg",
              )}
              onClick={() => setFilterOpen(!filterOpen)}
              aria-expanded={filterOpen}
              aria-label={activeFilterCount > 0 ? `Filters, ${activeFilterCount} on` : "Filters"}
              data-tour="work.laneFilter"
            >
              <Funnel size={13} weight={filterOpen || activeFilterCount > 0 ? "fill" : "regular"} />
              {activeFilterCount > 0 ? (
                <span
                  data-testid="work-lane-filter-active-indicator"
                  className="text-[10px] font-semibold tabular-nums text-[var(--color-accent)]"
                >
                  {activeFilterCount}
                </span>
              ) : null}
            </button>
          </SmartTooltip>
          <SmartTooltip content={{ label: "New chat", description: "Start a new AI chat session." }}>
            <button
              type="button"
              className={cn(
                SIDEBAR_BARE_BUTTON_CLASS,
                "ade-session-list-toolbar-new-chat h-6 w-6 shrink-0 justify-center",
              )}
              onClick={() => {
                // When History holds the sidebar, bring Work back first.
                showHeldPage?.();
                // The board and the Focus grid own the main area, so a draft
                // opened in place has nowhere to draw. Leave them first.
                // As ⌘⇧N does: the new prompt box takes the keyboard as soon as
                // it mounts, however the button was pressed.
                openDraftAndFocusWorkInput(() => {
                  if (isBoard) setWorkViewMode?.("list");
                  if (workFocusGrid) setWorkFocusGrid?.(false);
                  onShowDraftKind("chat");
                });
              }}
              aria-label="Start a new chat"
              data-tour="work.newSession"
              data-onboarding-anchor="new-chat"
            >
              <NotePencil size={13} weight="regular" />
            </button>
          </SmartTooltip>
        </div>

        {filterOpen ? (
          <WorkFilterPanel
            organization={sessionListOrganization}
            onOrganizationChange={setSessionListOrganization}
            sortMode={setWorkLaneSortMode && isByLane ? workLaneSortMode : undefined}
            sortModes={WORK_LANE_SORT_MODES}
            sortLabels={WORK_LANE_SORT_LABELS}
            onSortModeChange={setWorkLaneSortMode}
            filters={workSessionFilters}
            onFiltersChange={setWorkSessionFilters}
            machines={machineFilterOptions}
            lanes={orderedLanes}
            laneId={filterLaneId}
            onLaneIdChange={setFilterLaneId}
            onClearAll={() => {
              setWorkSessionFilters?.(EMPTY_WORK_SESSION_FILTERS);
              setFilterLaneId("all");
            }}
          />
        ) : null}

        {selectedCount > 0 ? (
          <div
            className="mx-2 mt-1.5 mb-1.5 flex min-h-8 flex-wrap items-center gap-0.5 border-t border-fg/[0.06] px-1 py-0.5"
            data-testid="work-session-selection-toolbar"
          >
            <span className="min-w-0 flex-1 truncate px-1 text-[10px] font-medium tabular-nums text-muted-fg/70">
              {selectedCount} selected
            </span>
            {selectedRunningCount > 0 ? (
              <SmartTooltip content={{ label: "Stop runtimes", description: "Terminate selected running CLI and shell processes." }}>
                <button
                  type="button"
                  className={BULK_ACTION_BUTTON_CLASS}
                  onClick={onBulkClose}
                >
                  <Square size={10} />
                  Stop {selectedRunningCount}
                </button>
              </SmartTooltip>
            ) : null}
            {selectedSettleCount > 0 ? (
              <SmartTooltip content={{ label: "Settle selected", description: "Move selected sessions into the quiet Settled tier." }}>
                <button
                  type="button"
                  className={BULK_ACTION_BUTTON_CLASS}
                  onClick={() => {
                    void settleSessions(selectedSettleableSessions);
                  }}
                >
                  Settle {selectedSettleCount}
                </button>
              </SmartTooltip>
            ) : null}
            {selectedDeletableCount > 0 ? (
              <SmartTooltip content={{ label: "Delete selected", description: "Permanently delete selected sessions." }}>
                <button
                  type="button"
                  className={BULK_DESTRUCTIVE_BUTTON_CLASS}
                  onClick={onBulkDelete}
                >
                  <Trash size={10} />
                  Delete {selectedDeletableCount}
                </button>
              </SmartTooltip>
            ) : null}
            {selectedRunningCount > 0 ? (
              <SmartTooltip content={{ label: "Stop & delete selected", description: "Stop running runtimes, then permanently delete every selected session." }}>
                <button
                  type="button"
                  className={BULK_DESTRUCTIVE_BUTTON_CLASS}
                  onClick={onBulkStopAndDelete}
                >
                  <Trash size={10} />
                  Stop &amp; delete {selectedCount}
                </button>
              </SmartTooltip>
            ) : null}
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-fg/50 transition-colors hover:bg-fg/[0.04] hover:text-fg"
              onClick={onClearSelection}
              aria-label="Clear selected sessions"
              title="Clear selection"
            >
              <X size={10} />
            </button>
          </div>
        ) : null}
      </div>

      {/* No rule under the strip: the toolbar's own bottom padding separates it
          from the list, and one fewer boundary before the first chat. */}

      {machineReadFailures.map((failure) => (
        <MachineReadFailureNotice
          key={failure.machineId}
          failure={failure}
          onDismiss={() => setDismissedMachineReadFailureIds((prev) => new Set(prev).add(failure.machineId))}
        />
      ))}

      {/* The tab's machine dropped: its rows are what it last sent. Said once
          above the list, not on every row. */}
      {machineWaitTitle && hasAnySessions ? (
        <Banner
          layout="inline"
          style={{ margin: "6px 8px 0" }}
          model={{
            id: "work-machine-reconnecting",
            tone: "info",
            ...(tabUpdatingTitle ? { busy: true } : {}),
            title: machineWaitTitle,
            detail: tabUpdatingTitle
              ? "These are the chats it last sent. They update again as soon as the update finishes."
              : "These are the chats it last sent.",
            dismiss: false,
          }}
        />
      ) : null}
      {tabFix && hasAnySessions ? (
        <Banner
          layout="inline"
          style={{ margin: "6px 8px 0" }}
          model={{
            id: "work-machine-needs-fix",
            tone: "warning",
            title: tabFix.title,
            detail: tabFix.detail,
            actions: [{ label: tabFix.actionLabel, variant: "primary", onClick: tabFix.open }],
            dismiss: false,
          }}
        />
      ) : null}

      {/* Session list */}
      <div
        ref={listScrollRef}
        className={cn(
          "min-h-0 flex-1 px-0.5 pt-2",
          // The board scrolls per column, so the outer box must not scroll at
          // all — otherwise the columns grow to their content and the whole
          // board scrolls as one, which is the thing four columns exist to avoid.
          boardReplacesList ? "overflow-hidden" : "overflow-y-auto overflow-x-hidden",
        )}
        data-tour="work.crossLaneSwitch"
        data-onboarding-anchor="session-list"
      >
        {boardReplacesList ? (
          boardElement
        ) : !hasAnySessions && !hasForeignSessions && chipFiltersActive ? (
          // Chip filters persist across restarts, so an empty list has to say
          // WHY it is empty — otherwise a filter left on last week reads as
          // "all my work is gone". Another machine's matching rows still count:
          // a Machine filter often hides every local row on purpose.
          <div className="flex flex-col items-center justify-center h-full px-3 py-10 text-center">
            <Funnel size={16} weight="regular" className="mb-2 text-muted-fg/25" />
            <div className="text-[11px] font-medium text-fg/70">No sessions match</div>
            <div className="mt-1 max-w-[190px] text-[10px] leading-relaxed text-muted-fg/45">
              {activeWorkSessionFilterLabels(
                workSessionFilters,
                (machineId) => machineFilterOptions.find((machine) => machine.id === machineId)?.name ?? UNAVAILABLE_MACHINE_NAME,
              ).join(" · ")}
            </div>
            <button
              type="button"
              className="mt-2.5 rounded-md px-2 py-1 text-[10px] font-medium text-muted-fg/70 transition-colors hover:bg-fg/[0.06] hover:text-fg"
              onClick={() => setWorkSessionFilters?.(EMPTY_WORK_SESSION_FILTERS)}
            >
              Clear filters
            </button>
          </div>
        ) : !hasAnySessions && !hasForeignSessions ? (
          <div className="flex flex-col items-center justify-center h-full px-3 py-10 text-center">
            <Terminal size={16} weight="regular" className="text-muted-fg/45 mb-2" />
            <div className="text-[12px] font-medium text-fg/70">
              {machineWaitTitle
                ? machineWaitTitle
                : tabFix
                ? tabFix.title
                : !tabCopyPin
                ? "No computer connected"
                : firstLoadRetrying ? "Waiting for this machine to answer"
                // The first read has not answered yet (a tab on another machine
                // over a slow link): "No chats yet" is only for an answer.
                : loading ? "Loading chats…" : "No chats yet"}
            </div>
            <div className="mt-1 text-[11px] text-muted-fg/60">
              {tabUpdatingTitle
                ? "Your chats show again as soon as the update finishes."
                : reconnectingBannerName
                ? "Your chats show again as soon as it answers"
                : tabFix
                ? tabFix.detail
                : !tabCopyPin
                ? "Connect a computer to see this project's chats"
                : firstLoadRetrying ? "Your chats will show up as soon as it does"
                : loading ? "Reading this project's chats from its machine" : "Start one from the prompt box"}
            </div>
            {!tabCopyPin && !reconnectingMachineName ? (
              <button
                type="button"
                className="mt-2.5 rounded-md px-2 py-1 text-[10px] font-medium text-muted-fg/70 transition-colors hover:bg-fg/[0.06] hover:text-fg"
                onClick={tabFix ? tabFix.open : () => openConnectionsPanel("machines")}
              >
                {tabFix ? tabFix.actionLabel : "Connect a computer"}
              </button>
            ) : null}
          </div>
        ) : (
          <SessionListViewportProvider scrollContainerRef={listScrollRef} enabled={virtualizeSessionList}>
            {isByTime
              ? renderByTimeList()
              : isByLane
                ? renderByLaneList()
                : renderGroupedByStatusList()}
          </SessionListViewportProvider>
        )}
        {/* Lanes other accounts share with this one. Their own group, keyed by
            grant, never mixed with this project's lanes. Absent with no share. */}
        {!boardReplacesList && guestShares.length > 0 ? (
          <div className={cn(SESSION_LIST_BLEED_CLASS, "px-1 pb-2")}>
            <StickyGroupHeader
              sectionId="lane-shelf:shared-with-me"
              icon={<UsersThree size={12} weight="bold" aria-hidden className="shrink-0" />}
              label="Shared with me"
              variant="quiet-shelf"
              heading
              count={guestShares.length}
              collapsed={isQuietShelfCollapsed(workCollapsedSectionIds, "lane-shelf:shared-with-me")}
              onToggleCollapsed={() => toggleWorkSectionCollapsed(quietShelfOpenMarker("lane-shelf:shared-with-me"))}
            >
              <LaneShareGuestShelfRows shares={guestShares} onSelect={onSelectGuestSession} />
            </StickyGroupHeader>
          </div>
        ) : null}
      </div>

      {settleUndo ? (
        <div
          className="ade-chat-drawer-glass absolute bottom-12 left-2 right-2 z-30 flex items-center gap-2 px-2.5 py-2 text-[10px] text-fg/85 shadow-lg"
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">Settled {settleUndo.count}</span>
          <button
            type="button"
            className="shrink-0 font-semibold text-[var(--color-accent)] hover:underline"
            onClick={() => void undoSettle()}
          >
            Undo
          </button>
        </div>
      ) : null}
      {laneContextMenuPortal}
      {!boardReplacesList && boardElement && boardHost ? createPortal(boardElement, boardHost) : null}
    </div>
    </SessionListProjectContext.Provider>
  );
});

/**
 * A machine whose chats did not load. On a slow link the likely cause is the
 * link, not the machine, so the detail says that instead.
 */
function MachineReadFailureNotice({ failure, onDismiss }: {
  failure: { machineId: string; machineName: string; targetId: string | null; folderName: string | null; error: string };
  onDismiss: () => void;
}) {
  const slowLink = useSlowLinkActive(failure.targetId);
  // This computer's folders have no link to be slow: its own service did not answer.
  const detail = failure.targetId == null
    ? `${BRAND.NAME} on this computer didn't send the chats${failure.folderName ? ` in ${failure.folderName}` : ""}. It tries again on its own.`
    : slowLink
      ? `The connection to that machine is slow or dropping. ${BRAND.NAME} tries again on its own.`
      : `That machine is connected but didn't send its chats. ${BRAND.NAME} tries again on its own.`;
  return (
    <div className="mx-2 mt-1.5" data-testid="work-machine-read-failure">
      <Banner
        layout="inline"
        model={{
          id: `work-machine-read-failure:${failure.machineId}`,
          tone: "warning",
          icon: <Desktop size={13} weight="bold" />,
          title: `Couldn't load chats from ${failure.machineName}`,
          detail,
          // crossMachineLanes already logged this failure to Sentry with its count.
          report: {
            surface: "work_machine_read",
            code: "machine_session_read_failed",
            technicalDetail: failure.error,
          },
          dismiss: { onDismiss },
        }}
      />
    </div>
  );
}

/**
 * True once the open of the tab on another machine has waited as long as main
 * waits before it checks a silent link (`REMOTE_PENDING_SILENCE_CHECK_MS`): a
 * machine that went silent without closing its link reads connected until two
 * pings go unanswered (about 22 s), so the list says "reconnecting" from then
 * on instead of showing nothing. One timer while it waits.
 */
function useTabOpenWaitingLong(bindingKey: string | null): boolean {
  const pending = useRootAppStore((state) => bindingKey != null && state.remoteOpenPendingKey === bindingKey);
  const [waitingLongKey, setWaitingLongKey] = useState<string | null>(null);
  useEffect(() => {
    if (!pending || !bindingKey) return undefined;
    const timer = window.setTimeout(() => setWaitingLongKey(bindingKey), REMOTE_PENDING_SILENCE_CHECK_MS);
    return () => {
      window.clearTimeout(timer);
      setWaitingLongKey(null);
    };
  }, [bindingKey, pending]);
  return pending && waitingLongKey === bindingKey;
}
