import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LaneDiffMode, OpenProjectBinding } from "../../../shared/types";
import { useLocation, useNavigate } from "react-router-dom";
import {
  selectActiveProjectRoot,
  selectActiveProjectStateKey,
  selectLanesLoadError,
  useAppStore,
  useAppStoreApi,
  useRootAppStore,
  type LaneInspectorTab,
} from "../../state/appStore";
import { originUrlForBinding } from "./laneMachines";
import { isTypingTarget } from "../../lib/typingTarget";
import { machineErrorText } from "../../lib/machineErrorText";
import { COLORS, primaryButton } from "./laneDesignTokens";
import { Banner } from "../ui/notice";
import { useLaneAgents, type LaneAgent } from "./laneAgents";
import { useStartChatInLane } from "../../hooks/useStartChatInLane";
import {
  consumeLaunchedLanesHighlight,
  subscribeLaunchedLanesHighlight,
  consumeCreatingIssues,
  subscribeCreatingIssues,
  clearCreatingIssue,
  type CreatingIssuePlaceholder,
} from "../../lib/launchedLanesHighlight";
import { LaneGitActionsPane } from "./LaneGitActionsPane";
import { CreateLaneDialogHost, type CreateLanePrefill, type LaneCreatedHandler } from "./CreateLaneDialogHost";
import { laneCreatedToastId, stopPendingLaneCreate, usePendingLaneCreates } from "../../lib/pendingLaneCreates";
import { useActiveRef } from "../../lib/useActiveRef";
import {
  ManageLaneDialog,
  EMPTY_LANE_DELETE_SELECTION,
  laneActionErrorTone,
  type LaneActionError,
  type LaneDeleteSelection,
  type ManageLaneTab,
  lanesToDelete,
} from "./ManageLaneDialog";
import { LaneDashboard } from "./overview/LaneDashboard";
import { useDialogBus } from "../../lib/useDialogBus";
import { showToast } from "../app/toast/toastStore";
import {
  buildLaneActionClearedSearch,
  lanePrTagRoutePath,
  resolveLaneIdsDeepLinkSelection,
  resolveLaneSelectionAfterDelete,
  runLaneDeleteBatchWithConcurrency,
  selectLanePrs,
  selectLaneTabPrTags,
  selectVisibleLanePrRefreshIds,
  shouldApplyLaneIdsDeepLink,
  VISIBLE_LANE_PR_REFRESH_LIMIT,
  type LaneTabPrTag,
} from "./lanePageModel";
import {
  EMPTY_LANE_PANE_DETAIL,
  laneMatchesFilter,
  mergeUnique,
  type LanePaneDetailSelection,
} from "./laneUtils";
import { ProjectSidebarSlot, useHasProjectSidebar, useShowHeldPage } from "../app/projectSidebar/ProjectSidebarSlot";
import { LaneSidebarList } from "./sidebar/LaneSidebarList";
import { LaneSidebarBulkContextMenu } from "./sidebar/LaneSidebarBulkContextMenu";
import { LaneSidebarContextMenu } from "./sidebar/LaneSidebarContextMenu";
import { LaneSidebarBulkCatchUpDialog, type LaneBulkCatchUpTarget } from "./sidebar/LaneSidebarBulkCatchUpDialog";
import { laneHasCurrentPr } from "./laneCatchUp";
import {
  buildLaneSidebarLayout,
  buildLaneSidebarRows,
  classifyLaneState,
  laneNeedsYouReason,
  laneSidebarRange,
  laneSidebarVisibleLaneIds,
  laneStateGroupSectionId,
  stepLaneSidebarSelection,
  type LaneGroupBulkAction,
  type LaneSidebarGroupBy,
  type LaneStateGroupId,
} from "./sidebar/laneSidebarModel";
import { LaneSplitBody } from "./detail/LaneSplitBody";
import {
  effectiveLaneMachineFilter,
  foreignLaneKey,
  machineBlockedReason,
  type MachineLane,
} from "../../state/laneMachineRouting";
import { LANES_MACHINE_FILTER_ALL } from "../../state/laneMachineFilterIds";
import { useLanesPageMachines } from "./useLanesPageMachines";
import { laneCompareBase, laneRebaseLine, useLaneRebaseNeeds, type LaneRebaseLine, type LaneRebaseScanMachine } from "./laneRebaseNeeds";
import { confirmForeignLaneDeleted, requestCrossMachineLanesForMachine } from "../../state/crossMachineLanes";
import { deleteCloudLaneWithCheck, useCloudLaneDelete } from "../cloudLane/deleteCloudLane";
import { RestingCloudLaneDetail } from "./RestingCloudLaneDetail";
import { RemoteMachineUpdateGate } from "../remoteTargets/RemoteMachineUpdateGate";
import { CloudLaneWithoutComputerDetail } from "../cloudLane/CloudLaneComputerDeletedBanner";
import { runAdeCloudTrayAction, type AdeCloudTrayAction } from "../chat/useAdeCloudDraft";
import { isRemoteOutcomeUnknownError } from "../../../shared/runtimeErrors";
import { getGitHubSnapshotCoalesced, invalidatePrListCache, refreshPrsCoalesced } from "../../lib/prReadCache";
import {
  EMPTY_LANE_GITHUB_PR_ROWS,
  EMPTY_LANE_PR_ROWS,
  laneGithubPrRowsByPin,
  lanePrRowsByPin,
  revalidateLanePrRows,
  pinReadTicket,
  usePinKeyedCachedState,
} from "./lanePinKeyedState";
import { useGatedReadEffect } from "../app/pageReadGate";
import { usePageKeydown } from "../app/usePageKeydown";
import { useAccountOwnedReadEpoch } from "../../state/accountOwnedCaches";
import { logRendererDebugEvent } from "../../lib/debugLog";
import { shouldRefreshSessionListForChatEvent } from "../../lib/chatSessionEvents";
import { useLaneListInvalidation } from "../../hooks/useLaneListInvalidation";
import {
  createPendingLaneDeleteProgress,
  isLaneDeleteProgressActive,
} from "../../lib/laneDeleteProgress";
import type {
  DeleteLaneArgs,
  GitCommitSummary,
  GitHubPrListItem,
  LaneListSnapshot,
  LaneSummary,
  PrSummary,
  LaneDeleteProgress,
} from "../../../shared/types";
import { machineIdForBinding } from "../../../shared/machineIdentity";
import { pickPrimaryPr } from "../../../shared/primaryPr";
import { eventMatchesBinding, getEffectiveBinding } from "../../lib/keybindings";
import { historyCommitsPath } from "../history/historyUrlHydration";
import { settingsRouteFor } from "../settings/settingsManifest";
import type { CloudLaneDeleteOptions } from "../../../shared/cloudLaneLife";
import { BRAND } from "../../../shared/brand";

export function shouldRetryLaneGithubSnapshotForceRefresh({
  currentProjectRoot,
  markedProjectRoot,
  refreshSucceeded,
  startedProjectRoot,
}: {
  currentProjectRoot: string | null;
  markedProjectRoot: string | null;
  refreshSucceeded: boolean;
  startedProjectRoot: string;
}): boolean {
  return !refreshSucceeded
    && currentProjectRoot === startedProjectRoot
    && markedProjectRoot === startedProjectRoot;
}

const LANE_DELETE_REFRESH_DEBOUNCE_MS = 160;
const LANE_VISIBLE_PR_REFRESH_DEBOUNCE_MS = 260;
const LANE_RUNTIME_LIFECYCLE_REFRESH_DEBOUNCE_MS = 300;
const LANE_RUNTIME_DATA_REFRESH_DEBOUNCE_MS = 5_000;
const EMPTY_LANE_IDS: string[] = [];
const EMPTY_LANE_ID_SET: ReadonlySet<string> = new Set();
const EMPTY_GROUP_IDS: string[] = [];
const EMPTY_LANES: LaneSummary[] = [];
const EMPTY_PRS: PrSummary[] = [];

function mergePrSummariesById(current: PrSummary[], refreshed: PrSummary[]): PrSummary[] {
  if (refreshed.length === 0) return current;
  const refreshedById = new Map(refreshed.map((pr) => [pr.id, pr] as const));
  const seen = new Set<string>();
  const next = current.map((pr) => {
    seen.add(pr.id);
    return refreshedById.get(pr.id) ?? pr;
  });
  for (const pr of refreshed) {
    if (!seen.has(pr.id)) next.push(pr);
  }
  return next;
}

function isTrustedGitHubUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && url.hostname === "github.com";
  } catch {
    return false;
  }
}

function isLaneDeleteProgressHydratable(progress: LaneDeleteProgress | null | undefined): boolean {
  return progress?.overallStatus === "running"
    || progress?.overallStatus === "completed"
    || progress?.overallStatus === "completed_with_warnings";
}

const LANE_DELETE_STEP_LABELS: Record<string, string> = {
  git_status: "dirty-state check",
  stop_chats: "chat shutdown",
  stop_ptys: "terminal shutdown",
  stop_watchers: "file watcher shutdown",
  cleanup_env: "environment cleanup",
  git_worktree_remove: "worktree removal",
  git_branch_delete: "local branch delete",
  git_remote_branch_delete: "remote branch delete",
  pack_dir_remove: "pack folder cleanup",
  database_cleanup: "database cleanup",
};

function formatLaneDeleteProgressError(progress: LaneDeleteProgress, laneName: string): string {
  const failedStep = progress.steps.find((step) => step.status === "failed");
  const warningSteps = progress.steps.filter((step) => step.status === "warning");
  if (failedStep) {
    const label = LANE_DELETE_STEP_LABELS[failedStep.name] ?? failedStep.name;
    const detail = failedStep.errorMessage ? `: ${failedStep.errorMessage}` : "";
    return `${laneName} delete failed during ${label}${detail}`;
  }
  if (warningSteps.length > 0) {
    const first = warningSteps[0]!;
    const label = LANE_DELETE_STEP_LABELS[first.name] ?? first.name;
    const detail = first.errorMessage ? `: ${first.errorMessage}` : "";
    const extra = warningSteps.length > 1 ? ` (+${warningSteps.length - 1} more)` : "";
    return `${laneName} was deleted, but ${label} needs attention${detail}${extra}`;
  }
  return progress.errorMessage ? `${laneName} delete failed: ${progress.errorMessage}` : `${laneName} delete failed.`;
}

type LaneDeleteWarning = { message: string; reportable: boolean };

/**
 * A delete that finished with warnings. A step that warned is named and can
 * be reported. Otherwise the warning is the worktree removal's own: the
 * folder's files were still held open, the lane is gone, and the leftover
 * folder sweep removes them, so it is a quiet note, never "failed".
 */
function formatLaneDeleteWarning(progress: LaneDeleteProgress, laneName: string): LaneDeleteWarning {
  if (progress.steps.some((step) => step.status === "warning" || step.status === "failed")) {
    return { message: formatLaneDeleteProgressError(progress, laneName), reportable: true };
  }
  return {
    message: `${laneName} was deleted. Some files were still in use; ${BRAND.NAME} will finish removing the folder shortly.`,
    reportable: false,
  };
}

function laneDeleteWarnings(warningsByLaneId: Map<string, LaneDeleteWarning>): LaneActionError | null {
  const warnings = [...warningsByLaneId.values()];
  if (warnings.length === 0) return null;
  return {
    message: warnings.map((warning) => warning.message).join("\n"),
    kind: "status",
    reportable: warnings.some((warning) => warning.reportable),
  };
}

/* ---- Component ---- */

export function LanesPage({ active = true }: { active?: boolean } = {}) {
  // Shown again inside the shared fresh window after a park, the page repeats
  // no read; longer, its reads run again behind the view (`pageReadGate.tsx`,
  // provided by the kept-page wrapper in `App.tsx`).
  const appStore = useAppStoreApi();
  const location = useLocation();
  const navigate = useNavigate();
  const hasProjectSidebar = useHasProjectSidebar();
  const storeSelectLane = useAppStore((s) => s.selectLane);
  const storeSelectedLaneId = useAppStore((s) => s.selectedLaneId);
  const focusSession = useAppStore((s) => s.focusSession);
  const lanes = useAppStore((s) => s.lanes);
  const lanesLoading = useAppStore((s) => s.lanesLoading);
  const lanesLoadError = useAppStore(selectLanesLoadError);

  const urlLaneDeeplinks = useMemo(() => {
    const p = new URLSearchParams(location.search);
    return {
      action: p.get("action"),
      laneIdsRaw: p.get("laneIds"),
      /** Batch manage dialog's opening tab (`archive` / `delete`), from the Work bulk menu. */
      manageTab: p.get("manageTab"),
      laneId: p.get("laneId"),
      /** Owning machine of `laneId` when it is not the tab's (see foreign deep link below). */
      machineId: p.get("machineId"),
      sessionId: p.get("sessionId"),
      inspectorTab: p.get("inspectorTab"),
      commitSha: p.get("commitSha"),
    };
  }, [location.search]);
  const refreshLanes = useAppStore((s) => s.refreshLanes);
  const setLaneInspectorTab = useAppStore((s) => s.setLaneInspectorTab);
  const clearLaneInspectorTab = useAppStore((s) => s.clearLaneInspectorTab);
  const setWorkViewState = useAppStore((s) => s.setWorkViewState);
  const keybindings = useAppStore((s) => s.keybindings);
  const activeProjectRoot = useAppStore(selectActiveProjectRoot);
  const activeProjectStateKey = useAppStore(selectActiveProjectStateKey);
  const projectBinding = useAppStore((s) => s.projectBinding);

  /* ---- Lanes on every machine ---- */

  const dedupedLanes = useMemo(() => {
    // The lanes store can momentarily hold a duplicate lane id (an optimistic
    // create racing the refreshed list), which would produce duplicate React
    // keys. Dedupe by id first.
    const seen = new Set<string>();
    return lanes.filter((lane) => {
      if (seen.has(lane.id)) return false;
      seen.add(lane.id);
      return true;
    });
  }, [lanes]);
  const {
    allMachineLanes,
    tabLanePin,
    foreignLanes,
    foreignRowByKey,
    foreignRowByKeyRef,
    activeMachineId,
    resolveLaneTarget,
    selectedLaneId,
    selectLane,
    clearForeignSelection,
    allViewLanes,
    machineByLaneId,
    disabledReasonByLaneId,
    foreignLaneIdSet,
    restingMachineIds,
    offlineTabMachineName,
    machineFilterEntries,
    machineFilterIdForKey,
    deletedLaneByKey,
    noteByLaneKey,
    staleLaneKeys,
    reconnectNoteByMachineId,
    machineIdForKey,
  } = useLanesPageMachines({
    active,
    projectStateKey: activeProjectStateKey,
    localLanes: dedupedLanes,
    storeSelectedLaneId,
    storeSelectLane,
  });

  const getActiveProjectRoot = useCallback(() => {
    return selectActiveProjectRoot(appStore.getState());
  }, [appStore]);
  const [pulsingLaneId, setPulsingLaneId] = useState<string | null>(null);
  // Lanes freshly launched from the Linear batch flow that have not yet shown a
  // live agent session. Their rows show a spinner until a session appears (or
  // a safety TTL below runs out).
  const [creatingLaneIds, setCreatingLaneIds] = useState<Set<string>>(new Set());
  // Optimistic rows keyed by Linear ISSUE id, recorded by the batch launcher
  // BEFORE the real lanes exist. Each drops once the real lane carrying that
  // issue id appears.
  const [creatingIssues, setCreatingIssues] = useState<CreatingIssuePlaceholder[]>(() => consumeCreatingIssues());
  // The filter is persisted per project: the Lanes route unmounts whenever it
  // isn't the active tab, so component state would be thrown away.
  const laneFilter = useAppStore(
    (s) => (activeProjectStateKey
      ? s.workViewByProject[activeProjectStateKey]?.lanesFilter
      : undefined) ?? "",
  );
  const setLaneFilter = useCallback(
    (next: string) => {
      if (!activeProjectStateKey) return;
      setWorkViewState(activeProjectStateKey, { lanesFilter: next });
    },
    [activeProjectStateKey, setWorkViewState],
  );
  // Which computer's lanes the sidebar lists, persisted per project like the
  // text filter. A stored entry that is no longer listed reads as "all" where
  // the list is built (`effectiveLaneMachineFilter`), so no computer going
  // offline can leave the sidebar empty with nothing to click.
  const laneMachineFilter = useAppStore(
    (s) => (activeProjectStateKey
      ? s.workViewByProject[activeProjectStateKey]?.lanesMachineFilter
      : undefined) ?? LANES_MACHINE_FILTER_ALL,
  );
  const setLaneMachineFilter = useCallback(
    (next: string) => {
      if (!activeProjectStateKey) return;
      setWorkViewState(activeProjectStateKey, { lanesMachineFilter: next });
    },
    [activeProjectStateKey, setWorkViewState],
  );
  // Sidebar grouping and collapsed State groups, persisted per project like
  // the filter.
  const laneGroupBy = useAppStore(
    (s): LaneSidebarGroupBy => (activeProjectStateKey
      ? s.workViewByProject[activeProjectStateKey]?.lanesGroupBy
      : undefined) ?? "state",
  );
  const laneCollapsedGroupIds = useAppStore(
    (s) => (activeProjectStateKey
      ? s.workViewByProject[activeProjectStateKey]?.lanesCollapsedGroupIds
      : undefined) ?? EMPTY_GROUP_IDS,
  );
  const laneCollapsedGroupSet = useMemo(() => new Set(laneCollapsedGroupIds), [laneCollapsedGroupIds]);
  const setLaneGroupBy = useCallback(
    (next: LaneSidebarGroupBy) => {
      if (!activeProjectStateKey) return;
      setWorkViewState(activeProjectStateKey, { lanesGroupBy: next });
    },
    [activeProjectStateKey, setWorkViewState],
  );
  const toggleLaneGroupCollapsed = useCallback(
    (sectionId: string) => {
      if (!activeProjectStateKey) return;
      const current = appStore.getState().workViewByProject[activeProjectStateKey]?.lanesCollapsedGroupIds ?? [];
      const next = current.includes(sectionId) ? current.filter((id) => id !== sectionId) : [...current, sectionId];
      setWorkViewState(activeProjectStateKey, { lanesCollapsedGroupIds: next });
    },
    [activeProjectStateKey, appStore, setWorkViewState],
  );
  // Rows picked with Cmd/Ctrl/Shift-click, for "Manage N lanes" in the menu.
  const [multiSelectedLaneIds, setMultiSelectedLaneIds] = useState<ReadonlySet<string>>(EMPTY_LANE_ID_SET);
  const selectionAnchorRef = useRef<string | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  // Tab the manage dialog opens on; set by the sidebar's group bulk actions.
  const [manageInitialTab, setManageInitialTab] = useState<ManageLaneTab | null>(null);
  // Lanes the Behind group's "Rebase all" confirm step lists.
  const [bulkCatchUpLaneIds, setBulkCatchUpLaneIds] = useState<string[] | null>(null);
  // Create-lane dialog is hosted by CreateLaneDialogHost, which owns the form
  // and the submit. The page tracks only whether it is open and the prefill.
  // The create itself runs in the background once submitted.
  const [createOpen, setCreateOpen] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<CreateLanePrefill | null>(null);
  const pendingLaneCreates = usePendingLaneCreates(activeProjectStateKey);
  const pageActiveRef = useActiveRef(active);
  const canCreateLane = Boolean(activeProjectRoot);
  const [deleteSelection, setDeleteSelection] = useState<LaneDeleteSelection>(EMPTY_LANE_DELETE_SELECTION);
  const [deleteForce, setDeleteForce] = useState(false);
  const [laneActionBusy, setLaneActionBusy] = useState(false);
  const [laneActionStatus, setLaneActionStatus] = useState<string | null>(null);
  const [laneActionError, setLaneActionError] = useState<LaneActionError | null>(null);
  const [laneActionKind, setLaneActionKind] = useState<"delete" | "archive" | null>(null);
  const deleteProgressByLaneId = useAppStore((s) => s.laneDeleteProgressByLaneId);
  const setDeleteProgressByLaneId = useAppStore((s) => s.setLaneDeleteProgressByLaneId);
  const laneDeleteWarningMessagesRef = useRef<Map<string, LaneDeleteWarning>>(new Map());
  const [managedLaneIds, setManagedLaneIds] = useState<string[]>([]);
  // Manage dialog for ONE lane on another machine (row key). Separate from the
  // local dialog: every write it makes is pinned to that lane's machine.
  const [foreignManageKey, setForeignManageKey] = useState<string | null>(null);
  const openForeignManageRef = useRef<(row: MachineLane, initialTab?: ManageLaneTab | null) => void>(() => {});
  const lanePrTagsRequestRef = useRef(0);
  const laneGithubPrTagsRequestRef = useRef(0);
  const laneVisiblePrRefreshRequestedAtRef = useRef<Map<string, number>>(new Map());
  const laneVisiblePrRefreshProjectRootRef = useRef<string | null>(null);
  const laneGithubSnapshotForceRefreshProjectRootRef = useRef<string | null>(null);
  const [laneVisiblePrRefreshVisibilityToken, setLaneVisiblePrRefreshVisibilityToken] = useState(0);
  const hasActiveLaneRuntimeRef = useRef(false);

  const completedLaneDeleteRefreshesRef = useRef<Set<string>>(new Set());
  const pendingLaneDeleteRefreshIdsRef = useRef<Set<string>>(new Set());
  const laneDeleteRefreshTimerRef = useRef<number | null>(null);
  const hydratedLaneDeleteProgressProjectRef = useRef<string | null>(null);
  const deleteProgressProjectRootRef = useRef<string | null>(activeProjectRoot);
  const activeLanePresenceSignatureRef = useRef<string | null>(null);
  // Refs for the onDeleteEvent IPC handler. Capturing high-churn values in
  // refs lets the subscription keep a minimal dep array so it doesn't tear
  // down and re-subscribe to the IPC bridge on every render.
  const selectedLaneIdRef = useRef<string | null>(null);
  const lanesByIdRef = useRef<Map<string, LaneSummary> | null>(null);
  const managedLaneIdsRef = useRef<string[]>([]);
  const manageOpenRef = useRef<boolean>(false);

  const [lanePaneDetails, setLanePaneDetails] = useState<Record<string, LanePaneDetailSelection>>({});
  const [laneContextMenu, setLaneContextMenu] = useState<{ laneId: string; x: number; y: number } | null>(null);
  const [laneBulkMenu, setLaneBulkMenu] = useState<{ x: number; y: number } | null>(null);
  // The tab copy's PR rows and GitHub snapshot rows, kept per copy across a
  // remount: the chips (and the State groups that read them) paint at once
  // and are replaced when the reads below land.
  const [lanePrTags, setLanePrTags] = usePinKeyedCachedState(lanePrRowsByPin, tabLanePin?.key ?? null, EMPTY_LANE_PR_ROWS);
  const [laneGithubPrTags, setLaneGithubPrTags] = usePinKeyedCachedState(laneGithubPrRowsByPin, tabLanePin?.key ?? null, EMPTY_LANE_GITHUB_PR_ROWS);
  const laneSnapshots = useAppStore((s) => s.laneSnapshots);
  const laneListFreshnessKey = useMemo(() => ({ lanes, laneSnapshots }), [lanes, laneSnapshots]);
  useLaneListInvalidation({ active: active && Boolean(activeProjectRoot), pin: tabLanePin, refreshLanes, freshnessKey: laneListFreshnessKey });
  // The tab's lanes and their PR rows live on the tab's copy.
  const tabLanePinRef = useRef(tabLanePin);
  tabLanePinRef.current = tabLanePin;
  const tabLanePinKey = tabLanePin?.key ?? null;
  // Moves when the tab copy's data was dropped on an account change (another
  // machine's copy only): the PR reads run again.
  const accountDropEpoch = useAccountOwnedReadEpoch(tabLanePinKey);
  const consumedLaneIdsDeepLinkSignatureRef = useRef<string | null>(null);
  const consumedCommitDeepLinkSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    logRendererDebugEvent("renderer.lanes.page_mount", {
      projectRoot: activeProjectRoot,
    });
    return () => {
      logRendererDebugEvent("renderer.lanes.page_unmount", {
        projectRoot: activeProjectRoot,
      });
    };
  }, [activeProjectRoot]);

  useEffect(() => {
    if (!active) return;
    const projectRoot = activeProjectRoot;
    const previousProjectRoot = deleteProgressProjectRootRef.current;
    deleteProgressProjectRootRef.current = projectRoot;
    hydratedLaneDeleteProgressProjectRef.current = null;
    completedLaneDeleteRefreshesRef.current.clear();
    pendingLaneDeleteRefreshIdsRef.current.clear();
    if (laneDeleteRefreshTimerRef.current != null) {
      window.clearTimeout(laneDeleteRefreshTimerRef.current);
      laneDeleteRefreshTimerRef.current = null;
    }
    if (previousProjectRoot !== projectRoot) {
      setDeleteProgressByLaneId({});
    }
  }, [activeProjectRoot, setDeleteProgressByLaneId]);

  const visibleLaneKeySet = useMemo(() => new Set(allViewLanes.map((lane) => lane.id)), [allViewLanes]);
  const sortedLanesRef = useRef(dedupedLanes);
  useEffect(() => {
    sortedLanesRef.current = dedupedLanes;
  }, [dedupedLanes]);
  const lanePrBranchSignature = useMemo(
    () => dedupedLanes
      .map((lane) => `${lane.id}:${lane.laneType}:${lane.branchRef ?? ""}:${lane.baseRef ?? ""}`)
      .sort()
      .join("\0"),
    [dedupedLanes],
  );
  const lanesById = useMemo(() => new Map(allViewLanes.map((lane) => [lane.id, lane])), [allViewLanes]);
  const deletingLaneIds = useMemo(() => {
    const ids = new Set<string>();
    for (const progress of Object.values(deleteProgressByLaneId)) {
      if (isLaneDeleteProgressActive(progress)) ids.add(progress.laneId);
    }
    return ids;
  }, [deleteProgressByLaneId]);

  const allRows = useMemo(() => buildLaneSidebarRows(allViewLanes), [allViewLanes]);
  const sortedSelectableLaneIds = useMemo(
    () => allRows
      .map((row) => row.lane.id)
      .filter((laneId) => !deletingLaneIds.has(laneId) && visibleLaneKeySet.has(laneId)),
    [allRows, deletingLaneIds, visibleLaneKeySet],
  );
  // Content-stable key: changes only when the id set changes.
  const availableLaneIdsKey = useMemo(
    () => sortedSelectableLaneIds.slice().sort().join("\0"),
    [sortedSelectableLaneIds],
  );
  const availableLaneIds = useMemo(
    () => (availableLaneIdsKey ? availableLaneIdsKey.split("\0") : []),
    [availableLaneIdsKey],
  );
  const lanePrTagsByLaneId = useMemo(() => {
    const map = new Map<string, LaneTabPrTag[]>();
    for (const lane of dedupedLanes) {
      const tags = selectLaneTabPrTags(lane, lanePrTags, laneGithubPrTags);
      if (tags.length > 0) map.set(lane.id, tags);
    }
    // Another machine's lanes match only that machine's own PR rows: the tab's
    // PR list and GitHub snapshot link PRs to the tab machine's lane ids. Its
    // PR ids are rows in that machine's database, so the tags drop them and
    // open by GitHub number instead.
    for (const row of foreignRowByKey.values()) {
      const tags = selectLaneTabPrTags(row.lane, allMachineLanes.prsByMachineId.get(row.machineId) ?? EMPTY_PRS, []);
      if (tags.length > 0) map.set(row.key, tags.map((tag) => ({ ...tag, linkedPrId: null })));
    }
    return map;
  }, [allMachineLanes.prsByMachineId, dedupedLanes, foreignRowByKey, lanePrTags, laneGithubPrTags]);

  const laneRuntimeById = useMemo(() => {
    const summaryByLane = new Map<string, LaneListSnapshot["runtime"]>();
    for (const snapshot of laneSnapshots) {
      summaryByLane.set(snapshot.lane.id, snapshot.runtime);
    }
    return summaryByLane;
  }, [laneSnapshots]);

  // The Computer filter first, then the text filter: both narrow the same rows,
  // and neither touches the detail pane's identity.
  const effectiveMachineFilter = effectiveLaneMachineFilter(laneMachineFilter, machineFilterEntries);
  const machineFilterActive = effectiveMachineFilter !== LANES_MACHINE_FILTER_ALL;
  const machineScopedLanes = useMemo(() => {
    if (!machineFilterActive) return allViewLanes;
    return allViewLanes.filter((lane) => machineFilterIdForKey(lane.id) === effectiveMachineFilter);
  }, [allViewLanes, effectiveMachineFilter, machineFilterActive, machineFilterIdForKey]);
  const filteredLanes = useMemo(() => {
    if (!laneFilter.trim()) return machineScopedLanes;
    return machineScopedLanes.filter((lane) => laneMatchesFilter(lane, laneFilter));
  }, [machineScopedLanes, laneFilter]);
  // Explicit navigation must land on the lane it names. A Computer filter that
  // hides it is no longer a filter, it is a wrong view: drop it to All. The text
  // filter is left alone (those handlers already clear it when it would hide
  // the lane).
  const revealLanesUnderMachineFilter = useCallback((keys: ReadonlyArray<string | null | undefined>) => {
    if (!machineFilterActive) return;
    const hides = keys.some((key) => key != null && machineFilterIdForKey(key) !== effectiveMachineFilter);
    if (hides) setLaneMachineFilter(LANES_MACHINE_FILTER_ALL);
  }, [effectiveMachineFilter, machineFilterActive, machineFilterIdForKey, setLaneMachineFilter]);
  // A Cmd/Shift selection the filter hides must not stay armed for a batch
  // action on lanes off screen. Pruning (rather than clearing) covers every way
  // the filter narrows, including a stored computer that becomes available
  // again, and leaves the rows navigation selects in the same pass alone.
  useEffect(() => {
    setMultiSelectedLaneIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((laneKey) => (
        effectiveMachineFilter === LANES_MACHINE_FILTER_ALL || machineFilterIdForKey(laneKey) === effectiveMachineFilter
      )));
      return next.size === prev.size ? prev : next;
    });
  }, [effectiveMachineFilter, machineFilterIdForKey]);
  const filteredLaneIds = useMemo(() => filteredLanes.map((lane) => lane.id), [filteredLanes]);
  // Agents are read from the tab's machine, so only its own lanes ask.
  const localFilteredLaneIds = useMemo(
    () => (foreignRowByKey.size === 0 ? filteredLaneIds : filteredLaneIds.filter((id) => !foreignRowByKey.has(id))),
    [filteredLaneIds, foreignRowByKey],
  );
  // Rows are on screen, so their agents are too. The page unmounts off-tab,
  // and `active` gates the roster while it is hidden.
  const agentsByLaneId = useLaneAgents(localFilteredLaneIds, tabLanePin, active);

  // Rebase needs of every online machine's lanes: one scan of each after the
  // tab shows, then pushed updates. Keyed by row key.
  const rebaseScanKey = allMachineLanes.machines
    .map((machine) => {
      if (machine.isActiveBinding) return tabLanePin ? `${tabLanePin.key}\t` : "";
      return machine.online && machine.routable && machine.pin ? `${machine.pin.key}\t${machine.machineId}` : "";
    })
    .filter(Boolean)
    .join("\n");
  const rebaseScanMachines = useMemo<LaneRebaseScanMachine[]>(() => {
    const list: LaneRebaseScanMachine[] = [];
    for (const machine of allMachineLanes.machines) {
      if (machine.isActiveBinding) {
        if (tabLanePin) list.push({ pin: tabLanePin, machineId: null });
      } else if (machine.online && machine.routable && machine.pin) {
        list.push({ pin: machine.pin, machineId: machine.machineId });
      }
    }
    return list;
    // `rebaseScanKey` carries every pin and machine id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rebaseScanKey]);
  const rebaseNeeds = useLaneRebaseNeeds(active, rebaseScanMachines);
  // Zero machines: no copy of this project is online, so nothing is sent.
  const noComputerOnline = Boolean(projectBinding) && rebaseScanMachines.length === 0;
  const rebaseLineByLaneId = useMemo(() => {
    const lines = new Map<string, LaneRebaseLine>();
    for (const lane of allViewLanes) {
      const prs = (lanePrTagsByLaneId.get(lane.id) ?? []).filter((pr) => pr.laneRole !== "previous");
      const line = laneRebaseLine({
        lane,
        need: rebaseNeeds.get(lane.id),
        merged: pickPrimaryPr(prs)?.state === "merged",
      });
      if (line) lines.set(lane.id, line);
    }
    return lines;
  }, [allViewLanes, lanePrTagsByLaneId, rebaseNeeds]);

  // State group per lane, from data the list already holds (git status,
  // rebase needs, PR tags, agents). Pure and cheap; no extra requests.
  const { laneStateById, needsYouReasonByLaneId } = useMemo(() => {
    const nowMs = Date.now();
    const states = new Map<string, LaneStateGroupId | "primary">();
    const reasons = new Map<string, string>();
    for (const lane of filteredLanes) {
      const input = {
        lane,
        agents: agentsByLaneId.get(lane.id) ?? [],
        runtime: laneRuntimeById.get(lane.id) ?? null,
        prs: lanePrTagsByLaneId.get(lane.id),
        rebaseNeed: rebaseLineByLaneId.has(lane.id) ? rebaseNeeds.get(lane.id) ?? null : null,
        nowMs,
      };
      states.set(lane.id, classifyLaneState(input));
      const reason = laneNeedsYouReason(input);
      if (reason) reasons.set(lane.id, reason);
    }
    return { laneStateById: states, needsYouReasonByLaneId: reasons };
  }, [agentsByLaneId, filteredLanes, laneRuntimeById, lanePrTagsByLaneId, rebaseLineByLaneId, rebaseNeeds]);

  const sidebarLayout = useMemo(
    () => buildLaneSidebarLayout({ lanes: filteredLanes, groupBy: laneGroupBy, stateByLaneId: laneStateById }),
    [filteredLanes, laneGroupBy, laneStateById],
  );
  // On-screen order (collapsed groups skipped): what J/K, Shift-click and the
  // default selection walk.
  const selectableFilteredLaneIds = useMemo(
    () => laneSidebarVisibleLaneIds(sidebarLayout, laneCollapsedGroupSet).filter((laneId) => !deletingLaneIds.has(laneId)),
    [sidebarLayout, laneCollapsedGroupSet, deletingLaneIds],
  );

  // The lane in the main area: the store selection when it is usable,
  // otherwise the first lane in the list. A hidden lane (text or computer
  // filter) is not usable: the view follows the filter instead of showing a
  // lane the sidebar no longer lists.
  const detailLaneId = useMemo(() => {
    const filterActive = laneFilter.trim().length > 0 || machineFilterActive;
    const selectedKept = Boolean(
      selectedLaneId
      && lanesById.has(selectedLaneId)
      && !deletingLaneIds.has(selectedLaneId)
      && (!filterActive || filteredLanes.some((lane) => lane.id === selectedLaneId)),
    );
    if (selectedKept) return selectedLaneId;
    if (filterActive) return selectableFilteredLaneIds[0] ?? null;
    return selectableFilteredLaneIds[0] ?? sortedSelectableLaneIds[0] ?? null;
  }, [selectedLaneId, lanesById, deletingLaneIds, filteredLanes, laneFilter, machineFilterActive, selectableFilteredLaneIds, sortedSelectableLaneIds]);
  const detailLane = detailLaneId ? lanesById.get(detailLaneId) ?? null : null;
  const detailForeignRow = detailLaneId ? foreignRowByKey.get(detailLaneId) ?? null : null;
  // A foreign row's share mark reads its own machine's share list, by its real lane id.
  const shareTargetByLaneId = useMemo(() => {
    const map = new Map<string, { laneId: string; pin: OpenProjectBinding | null }>();
    for (const [key, row] of foreignRowByKey) {
      if (row.pin) map.set(key, { laneId: row.lane.id, pin: row.pin });
    }
    return map;
  }, [foreignRowByKey]);
  // Presence and PR refreshes talk to the tab's machine; a foreign detail lane
  // has no id there, so it contributes nothing to them.
  const detailLaneIds = useMemo(
    () => (detailLaneId && !detailForeignRow ? [detailLaneId] : EMPTY_LANE_IDS),
    [detailForeignRow, detailLaneId],
  );

  // When the selection moves to a lane inside a collapsed State group (a deep
  // link, a click elsewhere in the tab), open that group so the row shows.
  // Only on a selection change, so collapsing the selected lane's group sticks.
  const revealedLaneIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!detailLaneId || revealedLaneIdRef.current === detailLaneId) return;
    revealedLaneIdRef.current = detailLaneId;
    if (sidebarLayout.groupBy !== "state") return;
    const group = sidebarLayout.groups.find((candidate) => candidate.rows.some((row) => row.lane.id === detailLaneId));
    if (!group) return;
    const sectionId = laneStateGroupSectionId(group.id);
    if (laneCollapsedGroupSet.has(sectionId)) toggleLaneGroupCollapsed(sectionId);
  }, [detailLaneId, laneCollapsedGroupSet, sidebarLayout, toggleLaneGroupCollapsed]);
  const colorIndexByLaneId = useMemo(
    () => new Map(allRows.map((row, index) => [row.lane.id, index] as const)),
    [allRows],
  );
  const detailColorIndex = detailLaneId ? colorIndexByLaneId.get(detailLaneId) ?? 0 : 0;

  // Presence names lanes of the tab's copy, so it goes to that copy's
  // machine. The pin it was last sent to gets the clear, even after the copy
  // changed or went away.
  const presencePinRef = useRef<OpenProjectBinding | null>(null);
  useEffect(() => {
    const syncApi = window.ade.sync;
    if (!syncApi?.setActiveLanePresence) {
      return;
    }
    const pin = tabLanePin;
    const laneIds = active && activeProjectRoot && pin ? [...detailLaneIds] : [];
    const signature = `${pin?.key ?? ""}\n${laneIds.join("\0")}`;
    if (activeLanePresenceSignatureRef.current === signature) {
      return;
    }
    const previousPin = presencePinRef.current;
    activeLanePresenceSignatureRef.current = signature;
    presencePinRef.current = pin;
    if (previousPin && previousPin.key !== pin?.key) {
      void syncApi.setActiveLanePresence({ laneIds: [] }, previousPin).catch(() => {});
    }
    if (!pin) return;
    void syncApi.setActiveLanePresence({ laneIds }, pin).catch(() => {});
    // `tabLanePin` is held by key.
  }, [active, activeProjectRoot, detailLaneIds, tabLanePin]);

  useEffect(() => {
    const syncApi = window.ade.sync;
    if (!syncApi?.setActiveLanePresence) {
      return;
    }
    return () => {
      const pin = presencePinRef.current;
      if (activeLanePresenceSignatureRef.current === "" || !pin) {
        return;
      }
      activeLanePresenceSignatureRef.current = "";
      presencePinRef.current = null;
      void syncApi.setActiveLanePresence({ laneIds: [] }, pin).catch(() => {});
    };
  }, []);

  const managedLane = selectedLaneId && !foreignRowByKey.has(selectedLaneId) ? lanesById.get(selectedLaneId) ?? null : null;
  const managedLanes = useMemo(
    () => managedLaneIds.map((id) => lanesById.get(id)).filter((l): l is LaneSummary => l != null && l.laneType !== "primary"),
    [managedLaneIds, lanesById],
  );
  // The managed lanes that live on their own ADE Cloud computer: the dialog shows them the cloud delete.
  const cloud = useCloudLaneDelete();
  const managedCloudLaneIds = useMemo(() => {
    const targets = managedLanes.length > 0 ? managedLanes : managedLane ? [managedLane] : [];
    const ids = new Set<string>();
    for (const lane of targets) {
      const target = resolveLaneTarget(lane.id);
      // The tab's own copy counts too: it carries its pin, and its `machineId` is null.
      if (target.ok && cloud.isCloudLane(target.pin, target.laneId)) ids.add(lane.id);
    }
    return ids.size ? ids : null;
  }, [cloud, managedLane, managedLanes, resolveLaneTarget]);
  const refreshLanePrTags = useCallback(async (options?: { refreshMapped?: boolean }) => {
    const requestId = ++lanePrTagsRequestRef.current;
    const startedRoot = getActiveProjectRoot();
    const stillCurrent = () =>
      requestId === lanePrTagsRequestRef.current
      && getActiveProjectRoot() === startedRoot;
    const pin = tabLanePinRef.current;
    // The copy and account this read is for: its answer is written for them only.
    const readFor = pinReadTicket(pin?.key ?? null);
    const listOptions = { projectRoot: startedRoot, pin, bindingKey: appStore.getState().projectBinding?.key ?? null };
    try {
      // The chips on screen are the last known ones; this read revalidates
      // them. It asks the machine every time (a merge while the page was away
      // must not wait out the shared copy's 30 s), but as "has it changed?":
      // an unchanged list comes back as a signature, not the whole list again.
      // A PR notification says the list moved just now: never join an older read.
      if (options?.refreshMapped === true) invalidatePrListCache(listOptions);
      const prs = await revalidateLanePrRows(listOptions);
      if (!stillCurrent()) return;
      setLanePrTags(prs, readFor);
      if (options?.refreshMapped !== true) return;

      // Refresh only rows that can render in a lane's PR chip. PR history
      // stays in the PR workspace and should not cause background refreshes.
      const matchedPrIds = [...new Set(sortedLanesRef.current.flatMap((lane) => (
        selectLanePrs(lane, prs)
          .slice(0, VISIBLE_LANE_PR_REFRESH_LIMIT)
          .map((pr) => pr.id)
      )))];
      if (matchedPrIds.length === 0) return;

      try {
        const refreshed = await refreshPrsCoalesced({ prIds: matchedPrIds }, { projectRoot: startedRoot, pin });
        if (!stillCurrent()) return;
        const refreshedById = new Map(refreshed.map((pr) => [pr.id, pr] as const));
        setLanePrTags(prs.map((pr) => refreshedById.get(pr.id) ?? pr), readFor);
      } catch {
        // Keep the immediate local rows visible; the GitHub snapshot below
        // still has a chance to provide terminal state for branch-matched PRs.
      }
    } catch {
      // A read that failed keeps the last known chips (the GitHub snapshot
      // below does the same); the next PR event or remount reads again.
    }
  }, [appStore, getActiveProjectRoot, setLanePrTags]);

  const refreshLaneGithubPrTags = useCallback(async (
    options?: { force?: boolean; automaticRefresh?: boolean },
  ): Promise<boolean> => {
    const requestId = ++laneGithubPrTagsRequestRef.current;
    const startedRoot = getActiveProjectRoot();
    // The snapshot read names the tab's copy; the binding key keeps the old cache scope.
    const startedBindingKey = appStore.getState().projectBinding?.key ?? null;
    const startedPin = tabLanePinRef.current;
    const readFor = pinReadTicket(startedPin?.key ?? null);
    // The root alone does not identify the machine: two machines can show a
    // checkout at the same path, and this answer belongs to the one that was
    // bound when the read started.
    const stillCurrent = () =>
      requestId === laneGithubPrTagsRequestRef.current
      && getActiveProjectRoot() === startedRoot
      && (appStore.getState().projectBinding?.key ?? null) === startedBindingKey;
    try {
      const snapshot = await getGitHubSnapshotCoalesced(
        {
          force: options?.force === true,
          ...(options?.automaticRefresh === true ? { automaticRefresh: true } : {}),
        },
        { projectRoot: startedRoot, bindingKey: startedBindingKey, pin: startedPin },
      );
      if (!stillCurrent()) return false;
      setLaneGithubPrTags(snapshot.repoPullRequests, readFor);
      return true;
    } catch {
      if (!stillCurrent()) return false;
      // Keep the last usable GitHub snapshot visible on transient refresh failures.
      return false;
    }
  }, [appStore, getActiveProjectRoot, setLaneGithubPrTags]);

  const scheduleLaneDeleteRefresh = useCallback(() => {
    if (laneDeleteRefreshTimerRef.current != null) return;
    laneDeleteRefreshTimerRef.current = window.setTimeout(() => {
      laneDeleteRefreshTimerRef.current = null;
      const laneIds = Array.from(pendingLaneDeleteRefreshIdsRef.current);
      pendingLaneDeleteRefreshIdsRef.current.clear();
      if (laneIds.length === 0) return;

      void refreshLanes({ includeStatus: false })
        .then(() => {
          const selectedId = selectedLaneIdRef.current;
          const managedIds = managedLaneIdsRef.current;
          if (manageOpenRef.current && laneIds.some((laneId) => selectedId === laneId || managedIds.includes(laneId))) {
            setManageOpen(false);
          }
        })
        .catch((err) => {
          setLaneActionError({ message: `Lane was deleted, but refresh failed: ${machineErrorText(err)}`, kind: "failure" });
        });
    }, LANE_DELETE_REFRESH_DEBOUNCE_MS);
  }, [refreshLanes]);

  const queueLaneDeleteRefresh = useCallback((laneIds: string[]) => {
    for (const laneId of laneIds) {
      if (laneId) pendingLaneDeleteRefreshIdsRef.current.add(laneId);
    }
    if (pendingLaneDeleteRefreshIdsRef.current.size > 0) {
      scheduleLaneDeleteRefresh();
    }
  }, [scheduleLaneDeleteRefresh]);

  /* ---- Effects ---- */

  useEffect(() => { selectedLaneIdRef.current = selectedLaneId; }, [selectedLaneId]);
  useEffect(() => { lanesByIdRef.current = lanesById; }, [lanesById]);
  useEffect(() => { managedLaneIdsRef.current = managedLaneIds; }, [managedLaneIds]);
  useEffect(() => { manageOpenRef.current = manageOpen; }, [manageOpen]);

  // Delete progress is kept by the tab copy's lane ids, so it listens there.
  // A lane on another machine is followed through the union instead.
  useEffect(() => {
    const pin = tabLanePinRef.current;
    if (!active || !pin) return;
    const unsubscribe = window.ade.lanes.onDeleteEvent((event) => {
      const { laneId, overallStatus } = event.progress;
      setDeleteProgressByLaneId((prev) => {
        if (isLaneDeleteProgressActive(event.progress)) {
          return { ...prev, [laneId]: event.progress };
        }
        if (!prev[laneId]) return prev;
        const next = { ...prev };
        delete next[laneId];
        return next;
      });
      if (overallStatus === "failed" || overallStatus === "cancelled") {
        laneDeleteWarningMessagesRef.current.delete(laneId);
        completedLaneDeleteRefreshesRef.current.delete(laneId);
        const laneName = lanesByIdRef.current?.get(laneId)?.name ?? laneId;
        setLaneActionError(
          overallStatus === "cancelled"
            ? { message: `${laneName} delete was cancelled.`, kind: "status" }
            : { message: formatLaneDeleteProgressError(event.progress, laneName), kind: "failure" },
        );
        return;
      }
      if (overallStatus !== "completed" && overallStatus !== "completed_with_warnings") return;
      if (completedLaneDeleteRefreshesRef.current.has(laneId)) return;
      completedLaneDeleteRefreshesRef.current.add(laneId);

      if (selectedLaneIdRef.current === laneId) selectLane(null);
      setManagedLaneIds((prev) => prev.filter((id) => id !== laneId));
      clearLaneInspectorTab(laneId);
      if (overallStatus === "completed_with_warnings") {
        const laneName = lanesByIdRef.current?.get(laneId)?.name ?? laneId;
        laneDeleteWarningMessagesRef.current.set(laneId, formatLaneDeleteWarning(event.progress, laneName));
        setLaneActionError(laneDeleteWarnings(laneDeleteWarningMessagesRef.current));
      } else {
        laneDeleteWarningMessagesRef.current.delete(laneId);
        const remainingWarnings = laneDeleteWarnings(laneDeleteWarningMessagesRef.current);
        // Rebuild from the tracked warnings only: every delete warning we show
        // is mirrored into laneDeleteWarningMessagesRef, so this clears a stale
        // one without nulling an unrelated standing error.
        setLaneActionError((current) => remainingWarnings ?? current);
      }
      queueLaneDeleteRefresh([laneId]);
    }, pin);
    return unsubscribe;
  }, [active, clearLaneInspectorTab, queueLaneDeleteRefresh, selectLane, setDeleteProgressByLaneId, tabLanePinKey]);

  // Parked: no read. Shown again inside the fresh window: none either; longer,
  // the gate runs it again.
  useGatedReadEffect(() => {
    lanePrTagsRequestRef.current += 1;
    laneGithubPrTagsRequestRef.current += 1;
    laneGithubSnapshotForceRefreshProjectRootRef.current = null;
    // No reset to empty: the chips the copy last showed stay on screen
    // (`usePinKeyedCachedState` keys them by copy, so another copy's never
    // show) and the reads below replace them when they land.
    if (!activeProjectRoot) return;
    // Keep the lane surface local-first. The selected lane's stale rows are
    // refreshed by the debounced pass below; a forced snapshot here made
    // opening the next PR surface compete with GitHub work.
    void refreshLanePrTags();
    void refreshLaneGithubPrTags();
    return () => {
      lanePrTagsRequestRef.current += 1;
      laneGithubPrTagsRequestRef.current += 1;
    };
  }, [refreshLanePrTags, refreshLaneGithubPrTags, activeProjectRoot, lanePrBranchSignature, tabLanePinKey, accountDropEpoch], active);

  useEffect(() => {
    if (!active || !activeProjectRoot || document.visibilityState !== "visible") return;
    if (laneGithubSnapshotForceRefreshProjectRootRef.current === activeProjectRoot) return;
    const hasGithubOnlyPr = detailLaneIds.some((laneId) =>
      lanePrTagsByLaneId.get(laneId)?.some((tag) => tag.source === "github" && !tag.linkedPrId) ?? false,
    );
    if (!hasGithubOnlyPr) return;

    const startedRoot = activeProjectRoot;
    const timer = window.setTimeout(() => {
      if (getActiveProjectRoot() !== startedRoot) return;
      laneGithubSnapshotForceRefreshProjectRootRef.current = startedRoot;
      void refreshLaneGithubPrTags({ force: true, automaticRefresh: true }).then((refreshSucceeded) => {
        if (shouldRetryLaneGithubSnapshotForceRefresh({
          currentProjectRoot: getActiveProjectRoot(),
          markedProjectRoot: laneGithubSnapshotForceRefreshProjectRootRef.current,
          refreshSucceeded,
          startedProjectRoot: startedRoot,
        })) {
          laneGithubSnapshotForceRefreshProjectRootRef.current = null;
        }
      });
    }, 750);
    return () => window.clearTimeout(timer);
  }, [
    active,
    activeProjectRoot,
    getActiveProjectRoot,
    lanePrTagsByLaneId,
    laneVisiblePrRefreshVisibilityToken,
    refreshLaneGithubPrTags,
    detailLaneIds,
  ]);

  useEffect(() => {
    const pin = tabLanePinRef.current;
    if (!active || !pin) return;
    return window.ade.prs.onEvent((event) => {
      if (event.type === "prs-updated") {
        lanePrTagsRequestRef.current += 1;
        setLanePrTags(event.prs, pinReadTicket(pin.key));
        // The shared 30 s list copy is older than this event: the next read asks again.
        invalidatePrListCache({
          projectRoot: getActiveProjectRoot(),
          pin,
          bindingKey: appStore.getState().projectBinding?.key ?? null,
        });
        // This event already carries ADE rows; use the cached repo snapshot unless a PR notification asks for a forced refresh.
        void refreshLaneGithubPrTags();
      } else if (event.type === "pr-notification") {
        void refreshLanePrTags({ refreshMapped: true });
        void refreshLaneGithubPrTags({ force: true, automaticRefresh: true });
      }
    }, pin);
  }, [active, appStore, getActiveProjectRoot, refreshLanePrTags, refreshLaneGithubPrTags, setLanePrTags, tabLanePinKey]);

  useEffect(() => {
    // Parked: no listener (the token only feeds reads that a parked page skips).
    if (!active) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setLaneVisiblePrRefreshVisibilityToken((value) => value + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [active]);

  // Opportunistically refresh the selected lane's stale linked PRs. Rows in the
  // list only need PR state, which the list read already carries.
  // The fresh-window rule of the page's other reads (see the PR list above).
  useGatedReadEffect((read) => {
    const projectRoot = activeProjectRoot;
    if (laneVisiblePrRefreshProjectRootRef.current !== projectRoot) {
      laneVisiblePrRefreshProjectRootRef.current = projectRoot;
      laneVisiblePrRefreshRequestedAtRef.current.clear();
    }
    if (!projectRoot || document.visibilityState !== "visible") return;

    const nowMs = Date.now();
    const prIds = selectVisibleLanePrRefreshIds({
      visibleLaneIds: detailLaneIds,
      lanePrByLaneId: lanePrTagsByLaneId,
      prs: lanePrTags,
      recentlyRequestedAtByPrId: laneVisiblePrRefreshRequestedAtRef.current,
      nowMs,
    });
    if (prIds.length === 0) return;

    for (const prId of prIds) {
      laneVisiblePrRefreshRequestedAtRef.current.set(prId, nowMs);
    }

    const startedRoot = projectRoot;
    const pin = tabLanePinRef.current;
    if (!pin) return;
    const timer = window.setTimeout(() => {
      // Parked inside the debounce: nothing is sent; the next show runs this read again.
      if (!read.stillShown()) {
        for (const prId of prIds) laneVisiblePrRefreshRequestedAtRef.current.delete(prId);
        return;
      }
      const readFor = pinReadTicket(pin.key);
      void window.ade.prs.refresh({ prIds }, pin)
        .then((refreshed) => {
          if (getActiveProjectRoot() !== startedRoot) return;
          if (refreshed.length === 0) return;
          setLanePrTags((current) => mergePrSummariesById(current, refreshed), readFor);
        })
        .catch(() => {
          // Background PR refresh is opportunistic; the normal PR poller remains the fallback.
        });
    }, LANE_VISIBLE_PR_REFRESH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [
    getActiveProjectRoot,
    activeProjectRoot,
    detailLaneIds,
    lanePrTagsByLaneId,
    lanePrTags,
    laneVisiblePrRefreshVisibilityToken,
  ], active, Boolean(activeProjectRoot));

  // Runtime buckets drive each row's status dot. Refresh them without Git
  // status when sessions start, stop or produce output.
  useEffect(() => {
    // The dots belong to the tab copy's lanes, so its machine's events drive them.
    const pin = tabLanePinRef.current;
    if (!active || !pin) return;
    let lifecycleTimer: ReturnType<typeof setTimeout> | null = null;
    let dataTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshRuntimeOnly = () =>
      refreshLanes({
        includeStatus: false,
        includeSnapshots: true,
        includeConflictStatus: false,
      });
    const scheduleRefresh = (kind: "lifecycle" | "data") => {
      if (document.visibilityState !== "visible") return;
      const delayMs =
        kind === "data"
          ? LANE_RUNTIME_DATA_REFRESH_DEBOUNCE_MS
          : LANE_RUNTIME_LIFECYCLE_REFRESH_DEBOUNCE_MS;
      const getTimer = () => (kind === "data" ? dataTimer : lifecycleTimer);
      const setTimer = (timer: ReturnType<typeof setTimeout> | null) => {
        if (kind === "data") dataTimer = timer;
        else lifecycleTimer = timer;
      };
      if (getTimer()) return; // already scheduled
      setTimer(setTimeout(() => {
        setTimer(null);
        void refreshRuntimeOnly().catch(() => {});
      }, delayMs));
    };
    const currentProjectRoot = activeProjectRoot;
    const isCurrentProjectEvent = (event: { projectRoot?: string | null }) =>
      !event.projectRoot || event.projectRoot === currentProjectRoot;
    const unsubPtyData = window.ade.pty.onData((event) => {
      if (isCurrentProjectEvent(event)) scheduleRefresh("data");
    }, pin);
    const unsubPtyExit = window.ade.pty.onExit((event) => {
      if (isCurrentProjectEvent(event)) scheduleRefresh("lifecycle");
    }, pin);
    const unsubChat = window.ade.agentChat.onEvent((event) => {
      if (shouldRefreshSessionListForChatEvent(event)) scheduleRefresh("lifecycle");
    }, pin);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!hasActiveLaneRuntimeRef.current) return;
      void refreshRuntimeOnly().catch(() => {});
    }, 15_000);
    return () => {
      if (lifecycleTimer) clearTimeout(lifecycleTimer);
      if (dataTimer) clearTimeout(dataTimer);
      for (const unsubscribe of [unsubPtyData, unsubPtyExit, unsubChat]) {
        try {
          unsubscribe();
        } catch {
          // ignore
        }
      }
      window.clearInterval(intervalId);
    };
  }, [active, activeProjectRoot, refreshLanes, tabLanePinKey]);

  useEffect(() => {
    hasActiveLaneRuntimeRef.current = laneSnapshots.some((snapshot) =>
      snapshot.runtime.bucket === "running" || snapshot.runtime.bucket === "awaiting-input",
    );
  }, [laneSnapshots]);

  useEffect(() => {
    const pendingLaneDeleteRefreshIds = pendingLaneDeleteRefreshIdsRef.current;
    return () => {
      if (laneDeleteRefreshTimerRef.current != null) {
        window.clearTimeout(laneDeleteRefreshTimerRef.current);
        laneDeleteRefreshTimerRef.current = null;
      }
      pendingLaneDeleteRefreshIds.clear();
    };
  }, []);

  const startChatInLane = useStartChatInLane({
    projectStateKey: activeProjectStateKey,
    setWorkViewState,
    selectLane: storeSelectLane,
    navigate,
    boundMachineId: machineIdForBinding(projectBinding),
  });

  useEffect(() => {
    setDeleteProgressByLaneId((prev) => {
      const next: Record<string, LaneDeleteProgress> = {};
      for (const [laneId, progress] of Object.entries(prev)) {
        // Once the deleted lane has left the list its progress entry no longer
        // renders, so drop it — including completed_with_warnings, whose text
        // is surfaced through laneActionError.
        if (isLaneDeleteProgressActive(progress) && lanesById.has(laneId)) {
          next[laneId] = progress;
        }
      }
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [lanesById, setDeleteProgressByLaneId]);

  useEffect(() => {
    setLanePaneDetails((prev) => {
      const next: Record<string, LanePaneDetailSelection> = {};
      for (const [laneId, detail] of Object.entries(prev)) {
        if (lanesById.has(laneId)) next[laneId] = detail;
      }
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [lanesById]);

  // Drop multi-selected lanes that left the list or started deleting.
  useEffect(() => {
    setMultiSelectedLaneIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter((laneId) => lanesById.has(laneId) && !deletingLaneIds.has(laneId)));
      return next.size === prev.size ? prev : next;
    });
  }, [lanesById, deletingLaneIds]);

  /* ---- Selection ---- */

  const selectDetailLane = useCallback((laneId: string) => {
    if (deletingLaneIds.has(laneId) || !lanesById.has(laneId)) return;
    selectionAnchorRef.current = laneId;
    selectLane(laneId);
  }, [deletingLaneIds, lanesById, selectLane]);

  const stepLaneSelection = useCallback((direction: -1 | 1) => {
    const nextId = stepLaneSidebarSelection(selectableFilteredLaneIds, detailLaneId, direction);
    if (!nextId) return;
    setMultiSelectedLaneIds(EMPTY_LANE_ID_SET);
    selectDetailLane(nextId);
  }, [detailLaneId, selectDetailLane, selectableFilteredLaneIds]);

  // A deleted ADE Cloud computer's saved chat opens in Work, as its row there does.
  const openDeletedLaneChat = useCallback((sessionId: string) => {
    navigate(`/work?${new URLSearchParams({ sessionId }).toString()}`);
  }, [navigate]);
  const openAdeCloudFix = useCallback((action: AdeCloudTrayAction) => runAdeCloudTrayAction(action, navigate), [navigate]);
  const cloudDefaultTier = useRootAppStore((state) => state.cloudDefaultTier);

  // Plain click selects. Cmd/Ctrl-click toggles a row in the multi-selection;
  // Shift-click selects the range from the last clicked row.
  const handleRowSelect = useCallback((laneId: string, event: React.MouseEvent) => {
    if (deletingLaneIds.has(laneId) || !lanesById.has(laneId)) return;
    if (event.metaKey || event.ctrlKey) {
      setMultiSelectedLaneIds((prev) => {
        const next = new Set(prev.size === 0 && detailLaneId ? [detailLaneId] : prev);
        if (next.has(laneId)) next.delete(laneId);
        else next.add(laneId);
        return next;
      });
      selectionAnchorRef.current = laneId;
      return;
    }
    if (event.shiftKey) {
      const range = laneSidebarRange(selectableFilteredLaneIds, selectionAnchorRef.current ?? detailLaneId, laneId);
      setMultiSelectedLaneIds(new Set(range));
      return;
    }
    setMultiSelectedLaneIds(EMPTY_LANE_ID_SET);
    // A lane whose ADE Cloud computer was deleted opens its newest chat, where
    // the next message makes a new computer. One with no chat opens here.
    const newestChat = deletedLaneByKey.get(laneId)?.sessions[0] ?? null;
    if (newestChat) {
      openDeletedLaneChat(newestChat.id);
      return;
    }
    selectDetailLane(laneId);
  }, [deletedLaneByKey, deletingLaneIds, detailLaneId, lanesById, openDeletedLaneChat, selectDetailLane, selectableFilteredLaneIds]);

  const handleRowContextMenu = useCallback((laneId: string, event: React.MouseEvent) => {
    // A row inside a multi-selection acts on the selection, the way Finder
    // does; a row outside it keeps its own single-lane menu.
    if (multiSelectedLaneIds.size > 1 && multiSelectedLaneIds.has(laneId)) {
      setLaneContextMenu(null);
      setLaneBulkMenu({ x: event.clientX, y: event.clientY });
      return;
    }
    setLaneBulkMenu(null);
    const foreignRow = foreignRowByKey.get(laneId);
    // Nothing on an unreachable machine can be acted on.
    if (foreignRow && machineBlockedReason(foreignRow)) return;
    setLaneContextMenu({ laneId, x: event.clientX, y: event.clientY });
  }, [foreignRowByKey, multiSelectedLaneIds]);

  // Sent to the lane's own machine, which refuses once the folder is gone.
  const handleStopDelete = useCallback((rowKey: string) => {
    const foreignRow = foreignRowByKeyRef.current.get(rowKey);
    const laneId = foreignRow ? foreignRow.lane.id : rowKey;
    const laneName = foreignRow?.lane.name ?? lanesByIdRef.current?.get(rowKey)?.name ?? rowKey;
    const showRefusal = (message: string) => showToast({
      title: `Could not stop deleting ${laneName}`,
      message,
      tone: "error",
    });
    const pin = foreignRow ? foreignRow.pin : tabLanePinRef.current;
    if (!pin) {
      showRefusal(foreignRow ? `${foreignRow.machineName} is unavailable` : "This lane's computer is not connected.");
      return;
    }
    void window.ade.lanes.cancelDelete({ laneId }, pin)
      .then((result) => {
        if (!result.cancelled) showRefusal(result.reason ?? "The delete is past the point where it can stop.");
      })
      .catch((error: unknown) => showRefusal(machineErrorText(error)));
  }, [foreignRowByKeyRef]);

  // The overview's "…" button opens the same menu, just under the button.
  const openLaneMenuAt = useCallback((laneId: string, anchor: DOMRect) => {
    setLaneContextMenu({ laneId, x: anchor.left, y: anchor.bottom + 4 });
  }, []);

  const handleOpenPr = useCallback((pr: LaneTabPrTag) => {
    const prRoute = lanePrTagRoutePath(pr);
    if (prRoute) {
      navigate(prRoute);
      return;
    }
    if (pr.githubUrl && isTrustedGitHubUrl(pr.githubUrl)) {
      void window.ade?.app?.openExternal?.(pr.githubUrl);
    }
  }, [navigate]);

  // Agents live in the Work tab; an avatar click opens the session there.
  const handleOpenAgent = useCallback((agent: LaneAgent) => {
    if (deletingLaneIds.has(agent.laneId) || !lanesById.has(agent.laneId)) return;
    window.dispatchEvent(
      new CustomEvent("ade:work:select-session", {
        detail: { sessionId: agent.sessionId, laneId: agent.laneId },
      }),
    );
    navigate(`/work?sessionId=${encodeURIComponent(agent.sessionId)}&laneId=${encodeURIComponent(agent.laneId)}`);
  }, [deletingLaneIds, lanesById, navigate]);

  /* ---- Keyboard ---- */

  const kbFilterFocus = useMemo(() => getEffectiveBinding(keybindings, "lanes.filter.focus", "/,Mod+F"), [keybindings]);
  const kbNext = useMemo(() => getEffectiveBinding(keybindings, "lanes.select.next", "J,ArrowDown"), [keybindings]);
  const kbPrev = useMemo(() => getEffectiveBinding(keybindings, "lanes.select.prev", "K,ArrowUp"), [keybindings]);
  const kbNextTab = useMemo(() => getEffectiveBinding(keybindings, "lanes.select.nextTab", "]"), [keybindings]);
  const kbPrevTab = useMemo(() => getEffectiveBinding(keybindings, "lanes.select.prevTab", "["), [keybindings]);

  // This page's own filter field: several Lanes pages stay mounted, so a
  // document-wide lookup could find a parked page's field.
  const filterInputRef = useRef<HTMLInputElement>(null);
  usePageKeydown((event) => {
    const targetIsTyping = isTypingTarget(event.target);
    if (!targetIsTyping && eventMatchesBinding(event, kbFilterFocus)) {
      event.preventDefault();
      const input = filterInputRef.current;
      if (input) { input.focus(); input.select(); }
      return;
    }
    if (targetIsTyping) {
      if (event.key === "Escape") {
        const focused = document.activeElement;
        if (focused instanceof HTMLInputElement && focused === filterInputRef.current) {
          event.preventDefault();
          if (laneFilter.length > 0) setLaneFilter("");
          else focused.blur();
        }
      }
      return;
    }
    if (eventMatchesBinding(event, kbPrevTab) || eventMatchesBinding(event, kbNextTab)) {
      event.preventDefault();
      stepLaneSelection(eventMatchesBinding(event, kbNextTab) ? 1 : -1);
    }
  }, { enabled: active });

  const isNextKey = useCallback((event: React.KeyboardEvent) => eventMatchesBinding(event.nativeEvent, kbNext), [kbNext]);
  const isPrevKey = useCallback((event: React.KeyboardEvent) => eventMatchesBinding(event.nativeEvent, kbPrev), [kbPrev]);

  /* ---- Lane management actions ---- */

  /** Resolves true when the action succeeded. */
  const runLaneAction = async (
    fn: () => Promise<void>,
    status: string,
    kind: "delete" | "archive" = "delete",
  ): Promise<boolean> => {
    setLaneActionBusy(true);
    setLaneActionKind(kind);
    setLaneActionStatus(status);
    setLaneActionError(null);
    try {
      await fn();
      await refreshLanes();
      setManageOpen(false);
      return true;
    } catch (err) {
      setLaneActionError({ message: machineErrorText(err), kind: "failure" });
      return false;
    } finally {
      setLaneActionBusy(false);
      setLaneActionStatus(null);
      setLaneActionKind(null);
    }
  };

  const archiveManagedLanes = async () => {
    // The dialog lists `managedLanes`, so act on exactly those. The selected
    // lane is only a fallback for callers that never set them.
    const targets = managedLanes.length > 0 ? managedLanes : managedLane ? [managedLane] : [];
    const actionable = targets.filter((l) => l.laneType !== "primary");
    if (actionable.length === 0) return false;
    return await runLaneAction(async () => {
      // A mixed selection is split per machine: each lane goes to its own
      // machine's pin; nothing foreign is ever sent unpinned.
      const errors: string[] = [];
      const touchedMachineIds = new Set<string>();
      for (const lane of actionable) {
        const target = resolveLaneTarget(lane.id);
        if (!target.ok) {
          errors.push(`${lane.name}: ${target.reason}`);
          continue;
        }
        try {
          await window.ade.lanes.archive({ laneId: target.laneId }, target.pin);
          if (target.machineId && target.pin) touchedMachineIds.add(target.machineId);
        } catch (err) {
          errors.push(`${lane.name}: ${machineErrorText(err)}`);
        }
      }
      for (const machineId of touchedMachineIds) requestCrossMachineLanesForMachine(machineId);
      if (errors.length > 0) throw new Error(errors.join("\n"));
    }, actionable.length > 1 ? `Archiving ${actionable.length} lanes...` : "Archiving lane...", "archive");
  };

  const moveAwayFromDeletingLanes = useCallback((laneIds: string[]) => {
    const nextLaneId = resolveLaneSelectionAfterDelete({
      deletingLaneIds: new Set([...deletingLaneIds, ...laneIds]),
      selectedLaneId,
      candidateLaneIds: [...filteredLaneIds, ...sortedSelectableLaneIds],
    });
    selectLane(nextLaneId);
    for (const laneId of laneIds) {
      clearLaneInspectorTab(laneId);
    }
    const nextSearch = nextLaneId ? `?laneId=${encodeURIComponent(nextLaneId)}` : "";
    navigate(`/lanes${nextSearch}`, { replace: true });
  }, [
    clearLaneInspectorTab,
    deletingLaneIds,
    filteredLaneIds,
    navigate,
    selectLane,
    selectedLaneId,
    sortedSelectableLaneIds,
  ]);

  useEffect(() => {
    const projectRoot = activeProjectRoot;
    // A parked page reads nothing; it hydrates when it is shown.
    if (!active || !projectRoot) return;
    if (hydratedLaneDeleteProgressProjectRef.current === projectRoot) return;
    hydratedLaneDeleteProgressProjectRef.current = projectRoot;
    let cancelled = false;
    const getStoredActiveLaneIds = () => Object.values(appStore.getState().laneDeleteProgressByLaneId)
      .filter(isLaneDeleteProgressActive)
      .map((progress) => progress.laneId);
    const recoverStoredActiveLaneDeletes = () => {
      const storedActiveLaneIds = getStoredActiveLaneIds();
      if (storedActiveLaneIds.length === 0) return;
      moveAwayFromDeletingLanes(storedActiveLaneIds);
      queueLaneDeleteRefresh(storedActiveLaneIds);
    };
    // The progress map holds the tab copy's lane ids, so it reads that copy.
    const pin = tabLanePinRef.current;
    if (!window.ade.lanes.listDeleteProgress || !pin) {
      recoverStoredActiveLaneDeletes();
      return;
    }
    void window.ade.lanes.listDeleteProgress(pin)
      .then((progresses) => {
        if (cancelled) return;
        const activeProgresses = (Array.isArray(progresses) ? progresses : []).filter(isLaneDeleteProgressHydratable);
        const activeProgressLaneIds = new Set(activeProgresses.map((progress) => progress.laneId));
        const storedActiveLaneIds = getStoredActiveLaneIds();
        const laneIdsWithoutBackendProgress = storedActiveLaneIds.filter((laneId) => !activeProgressLaneIds.has(laneId));
        const laneIds = mergeUnique(
          activeProgresses.map((progress) => progress.laneId),
          laneIdsWithoutBackendProgress,
        );
        if (laneIds.length === 0) return;
        if (activeProgresses.length > 0) {
          setDeleteProgressByLaneId((prev) => {
            const next = { ...prev };
            for (const progress of activeProgresses) {
              next[progress.laneId] = progress;
            }
            return next;
          });
        }
        moveAwayFromDeletingLanes(laneIds);
        const refreshLaneIds = [...laneIdsWithoutBackendProgress];
        for (const progress of activeProgresses) {
          if (progress.overallStatus !== "completed" && progress.overallStatus !== "completed_with_warnings") continue;
          if (completedLaneDeleteRefreshesRef.current.has(progress.laneId)) continue;
          completedLaneDeleteRefreshesRef.current.add(progress.laneId);
          if (progress.overallStatus === "completed_with_warnings") {
            const laneName = lanesByIdRef.current?.get(progress.laneId)?.name ?? progress.laneId;
            laneDeleteWarningMessagesRef.current.set(
              progress.laneId,
              formatLaneDeleteWarning(progress, laneName),
            );
          }
          refreshLaneIds.push(progress.laneId);
        }
        const warnings = laneDeleteWarnings(laneDeleteWarningMessagesRef.current);
        if (warnings) setLaneActionError(warnings);
        queueLaneDeleteRefresh(refreshLaneIds);
      })
      .catch((error) => {
        if (cancelled) return;
        recoverStoredActiveLaneDeletes();
        console.debug("Failed to hydrate lane delete progress:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [active, activeProjectRoot, appStore, moveAwayFromDeletingLanes, queueLaneDeleteRefresh, setDeleteProgressByLaneId]);

  const deleteManagedLanes = async (options?: CloudLaneDeleteOptions) => {
    const targets = managedLanes.length > 0 ? managedLanes : managedLane ? [managedLane] : [];
    // ADE Cloud lanes go with their computers (one account-level delete each, warned only when
    // work isn't on GitHub), split off before the local rules: no Force gate, no branch picks.
    const cloudDeletes = targets.flatMap((lane) => {
      if (lane.laneType === "primary") return [];
      const target = resolveLaneTarget(lane.id);
      const cloudLane = target.ok ? cloud.computerOf(target.pin, target.laneId) : null;
      return cloudLane && target.ok ? [{ lane, cloudLane, machineId: target.machineId }] : [];
    });
    const cloudLaneIds = new Set(cloudDeletes.map((entry) => entry.lane.id));
    // The brain still refuses a lane that turned dirty since the dialog.
    const actionable = lanesToDelete(targets.filter((lane) => !cloudLaneIds.has(lane.id)), deleteForce);

    // Close the dialog and reset the transient delete UI before any async work.
    // The delete itself runs in the background: each lane's row shows the live
    // progress, and the user can leave the Lanes tab while it finishes. The
    // modal must never be what holds them on this screen.
    setManageOpen(false);
    setLaneActionBusy(false);
    setLaneActionStatus(null);
    setLaneActionKind(null);
    setLaneActionError(null);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setMultiSelectedLaneIds(EMPTY_LANE_ID_SET);
    if (cloudDeletes.length) {
      void (async () => {
        // One at a time: each may ask about its own unpushed work.
        for (const entry of cloudDeletes) {
          await deleteCloudLaneWithCheck({
            instanceId: entry.cloudLane.instanceId,
            laneName: entry.lane.name,
            askFirst: false,
            keepChats: options?.keepChats,
            onDeleted: () => {
              if (entry.machineId) requestCrossMachineLanesForMachine(entry.machineId);
              else void refreshLanes({ includeStatus: false });
            },
          });
        }
      })();
    }
    if (actionable.length === 0) return;

    const deleteArgsByLaneId = new Map<string, DeleteLaneArgs>();
    for (const lane of actionable) {
      // Keyed by row key; `args.laneId` is filled with the lane's real id on
      // its own machine at run time (see the runner below).
      const args: DeleteLaneArgs = { laneId: lane.id, force: deleteForce };
      args.deleteBranch = deleteSelection.localBranch;
      if (deleteSelection.remoteBranch) {
        args.deleteRemoteBranch = true;
        args.remoteName = "origin";
      }
      deleteArgsByLaneId.set(lane.id, args);
    }

    const laneIds = actionable.map((lane) => lane.id);
    completedLaneDeleteRefreshesRef.current = new Set(
      Array.from(completedLaneDeleteRefreshesRef.current).filter((laneId) => !laneIds.includes(laneId)),
    );
    setDeleteProgressByLaneId((prev) => {
      const next = { ...prev };
      for (const laneId of laneIds) {
        next[laneId] = createPendingLaneDeleteProgress(laneId);
      }
      return next;
    });
    laneDeleteWarningMessagesRef.current.clear();
    moveAwayFromDeletingLanes(laneIds);

    void (async () => {
      const errors: string[] = [];
      const results = await runLaneDeleteBatchWithConcurrency(
        actionable,
        async (lane) => {
          const args = deleteArgsByLaneId.get(lane.id);
          if (!args) return;
          const target = resolveLaneTarget(lane.id);
          if (!target.ok) throw new Error(target.reason);
          await window.ade.lanes.delete({ ...args, laneId: target.laneId }, target.pin);
          if (target.pin && target.machineId) requestCrossMachineLanesForMachine(target.machineId);
        },
      );
      results.forEach((result) => {
        if (result.status === "fulfilled") return;
        const lane = result.lane;
        errors.push(`${lane.name}: ${machineErrorText(result.reason)}`);
        setDeleteProgressByLaneId((prev) => {
          const next = { ...prev };
          delete next[lane.id];
          return next;
        });
      });
      if (errors.length > 0) {
        setLaneActionError({ message: errors.join("\n"), kind: "failure" });
      }
    })();
  };

  // Why a bulk action leaves a lane out, or null when it acts on it: lanes must
  // be reachable, not primary, and not already being deleted. A mixed selection
  // is fine: archive/delete split it per machine and pin each lane to its own.
  const bulkSkipReason = useCallback((id: string): string | null => {
    const foreignRow = foreignRowByKey.get(id);
    const blocked = foreignRow ? machineBlockedReason(foreignRow) : null;
    if (blocked) return blocked;
    const lane = lanesById.get(id);
    if (!lane) return "no longer listed";
    if (lane.laneType === "primary") return "primary lane";
    if (deletingLaneIds.has(id)) return "already being deleted";
    return null;
  }, [deletingLaneIds, foreignRowByKey, lanesById]);
  const bulkActionableLaneIds = useCallback(
    (laneIds: string[]) => laneIds.filter((id) => bulkSkipReason(id) == null),
    [bulkSkipReason],
  );

  const openBatchManage = useCallback((laneIds: string[], initialTab: ManageLaneTab | null = null) => {
    const manageable = bulkActionableLaneIds(laneIds);
    if (manageable.length === 0) return;
    // One foreign lane alone gets the pinned single-lane dialog (its delete
    // risk and appearance read from its machine).
    const loneForeign = manageable.length === 1 ? foreignRowByKey.get(manageable[0]!) : undefined;
    if (loneForeign) {
      openForeignManageRef.current(loneForeign, initialTab);
      return;
    }
    setManageInitialTab(initialTab);
    setManagedLaneIds(manageable);
    setLaneActionError(null);
    setDeleteForce(false);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setManageOpen(true);
  }, [bulkActionableLaneIds, foreignRowByKey]);

  // Lanes that have a pull request: their branch is on the remote.
  const laneHasPr = useCallback(
    (laneKey: string) => laneHasCurrentPr(lanePrTagsByLaneId.get(laneKey)),
    [lanePrTagsByLaneId],
  );

  // Group header bulk actions. Archive and delete go through the same batch
  // manage dialog as Cmd-click (it lists the lanes and confirms); catch up
  // has its own dialog. Primary is never in a group, and is filtered again.
  const handleGroupBulkAction = useCallback((action: LaneGroupBulkAction, laneIds: string[]) => {
    if (action === "catchUp") {
      // Only lanes that are behind; each catches up on its own machine.
      const targets = bulkActionableLaneIds(laneIds).filter((id) => rebaseLineByLaneId.has(id));
      if (targets.length > 0) setBulkCatchUpLaneIds(targets);
      return;
    }
    openBatchManage(laneIds, action);
  }, [bulkActionableLaneIds, openBatchManage, rebaseLineByLaneId]);

  const bulkCatchUpTargets = useMemo((): LaneBulkCatchUpTarget[] => {
    if (!bulkCatchUpLaneIds) return [];
    return bulkCatchUpLaneIds.flatMap((laneKey) => {
      const lane = lanesById.get(laneKey);
      const line = rebaseLineByLaneId.get(laneKey);
      if (!lane || !line) return [];
      return [{
        key: laneKey,
        lane,
        colorIndex: colorIndexByLaneId.get(laneKey) ?? 0,
        line,
        // Its id on its own machine and that machine's pin; refused while the machine is unreachable.
        target: resolveLaneTarget(laneKey),
        hasPr: laneHasPr(laneKey),
      }];
    });
  }, [bulkCatchUpLaneIds, colorIndexByLaneId, laneHasPr, lanesById, rebaseLineByLaneId, resolveLaneTarget]);

  /* ---- Git pane selection ---- */

  const handleSelectFile = useCallback((laneId: string, path: string, mode: LaneDiffMode) => {
    setLanePaneDetails((prev) => ({
      ...prev,
      [laneId]: { selectedFilePath: path, selectedFileMode: mode, selectedCommit: null }
    }));
  }, []);

  const handleSelectCommit = useCallback((laneId: string, commit: GitCommitSummary | null) => {
    setLanePaneDetails((prev) => {
      const prevDetail = prev[laneId] ?? EMPTY_LANE_PANE_DETAIL;
      const nextDetail: LanePaneDetailSelection = commit
        ? { selectedFilePath: null, selectedFileMode: null, selectedCommit: commit }
        : { ...prevDetail, selectedCommit: null };
      return { ...prev, [laneId]: nextDetail };
    });
  }, []);

  const handleClearLanePaneDetailSelection = useCallback((laneId: string) => {
    setLanePaneDetails((prev) => ({ ...prev, [laneId]: EMPTY_LANE_PANE_DETAIL }));
  }, []);

  /* ---- Create / manage dialogs ---- */

  // Held under History or CTO, the dialog draws only on this page, so the
  // page comes back first.
  const showHeldPage = useShowHeldPage();
  const openCreateDialog = useCallback((prefill?: CreateLanePrefill | null) => {
    showHeldPage?.();
    setCreatePrefill(prefill ?? null);
    setCreateOpen(true);
  }, [showHeldPage]);

  // Deep links must not re-run on lane list refreshes, or a stale ?laneId from
  // the URL would overwrite the user's current selection. Multi-lane
  // ?laneIds= re-tries as `availableLaneIds` changes.

  useEffect(() => {
    if (!active) return;
    if (urlLaneDeeplinks.action !== "create") return;
    openCreateDialog();
    const next = new URLSearchParams(location.search);
    next.delete("action");
    const search = next.toString();
    navigate(`${location.pathname}${search ? `?${search}` : ""}`, { replace: true });
  }, [
    location.pathname,
    location.search,
    navigate,
    openCreateDialog,
    urlLaneDeeplinks.action,
    active,
  ]);

  // ?action=manage&laneId=X opens ManageLaneDialog for that lane. Used by other
  // pages (PR cleanup, Work-tab lane right-click) to reach the canonical delete
  // surface.
  useEffect(() => {
    if (!active) return;
    if (urlLaneDeeplinks.action !== "manage") return;
    const targetId = urlLaneDeeplinks.laneId;
    if (!targetId) return;
    const lane = lanesById.get(targetId);
    if (!lane || lane.laneType === "primary" || deletingLaneIds.has(targetId)) return;
    setManagedLaneIds([targetId]);
    setLaneActionError(null);
    setDeleteForce(false);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setManageOpen(true);
    setPulsingLaneId(targetId);
    navigate(`${location.pathname}${buildLaneActionClearedSearch(location.search)}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, urlLaneDeeplinks.action, urlLaneDeeplinks.laneId, lanesById, deletingLaneIds]);

  // Clear the pulse marker shortly after it is set so the animation can replay.
  useEffect(() => {
    if (!pulsingLaneId) return;
    const t = window.setTimeout(() => setPulsingLaneId(null), 700);
    return () => window.clearTimeout(t);
  }, [pulsingLaneId]);

  // Work-tab lane menu actions that route here. The split/tab actions are gone
  // with the lane columns; opening one now just selects the lane.
  useEffect(() => {
    if (!active) return;
    const action = urlLaneDeeplinks.action;
    if (!action || action === "create" || action === "manage") return;
    const laneId = urlLaneDeeplinks.laneId;
    let handled = false;
    if ((action === "split-open" || action === "split-close-others") && laneId) {
      if (!deletingLaneIds.has(laneId) && lanesById.has(laneId)) {
        revealLanesUnderMachineFilter([laneId]);
        selectDetailLane(laneId);
        handled = true;
      }
    } else if (action === "split-remove" || action === "select-all") {
      handled = true;
    } else if (action === "batch" || action === "select") {
      // Both leave the lanes multi-selected in the sidebar, exactly as a
      // Cmd-click selection would; `batch` also opens the manage dialog on them.
      const requested = (urlLaneDeeplinks.laneIdsRaw ?? "").split(",").map((id) => id.trim())
        .filter((id) => id && !deletingLaneIds.has(id));
      const ids = requested.filter((id) => lanesById.has(id));
      // A lane from another machine this tab has not loaded (or that is gone)
      // cannot be selected; say so rather than act on the rest quietly, or
      // leave the request pending to open a dialog unasked later.
      const missing = requested.length - ids.length;
      if (missing > 0) {
        showToast({
          title: missing === 1 ? "1 selected lane isn't listed here" : `${missing} selected lanes aren't listed here`,
          message: missing === 1
            ? "Its machine may still be loading. Try again in a moment."
            : "Their machines may still be loading. Try again in a moment.",
          tone: "warning",
        });
        handled = true;
      }
      if (ids.length > 0) {
        // A selection from the Work tab can span machines; drop a text
        // filter that would hide any of them.
        if (laneFilter.trim() && ids.some((id) => !laneMatchesFilter(lanesById.get(id)!, laneFilter))) {
          setLaneFilter("");
        }
        revealLanesUnderMachineFilter(ids);
        selectDetailLane(ids[0]!);
        setMultiSelectedLaneIds(ids.length > 1 ? new Set(ids) : EMPTY_LANE_ID_SET);
        if (action === "batch") {
          const tab = urlLaneDeeplinks.manageTab;
          openBatchManage(ids, tab === "archive" || tab === "delete" ? tab : null);
        }
        handled = true;
      }
    }
    if (!handled) return;
    if (laneId) setPulsingLaneId(laneId);
    navigate(`${location.pathname}${buildLaneActionClearedSearch(location.search)}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    urlLaneDeeplinks.action,
    urlLaneDeeplinks.laneId,
    urlLaneDeeplinks.laneIdsRaw,
    urlLaneDeeplinks.manageTab,
    lanesById,
    deletingLaneIds,
    active,
    revealLanesUnderMachineFilter,
  ]);

  useEffect(() => {
    if (!active) return;
    if (!shouldApplyLaneIdsDeepLink({
      action: urlLaneDeeplinks.action,
      laneIdsRaw: urlLaneDeeplinks.laneIdsRaw,
    })) return;
    const laneIdsSelection = resolveLaneIdsDeepLinkSelection({
      laneIdsRaw: urlLaneDeeplinks.laneIdsRaw,
      inspectorTabParam: urlLaneDeeplinks.inspectorTab,
      availableLaneIds,
      consumedSignature: consumedLaneIdsDeepLinkSignatureRef.current,
    });
    if (laneIdsSelection) {
      consumedLaneIdsDeepLinkSignatureRef.current = laneIdsSelection.signature;
      const first = laneIdsSelection.laneIds[0]!;
      revealLanesUnderMachineFilter(laneIdsSelection.laneIds);
      selectLane(first);
      if (urlLaneDeeplinks.inspectorTab) {
        setLaneInspectorTab(first, urlLaneDeeplinks.inspectorTab as LaneInspectorTab);
      }
    }
  }, [
    active,
    availableLaneIds,
    revealLanesUnderMachineFilter,
    selectLane,
    setLaneInspectorTab,
    urlLaneDeeplinks.action,
    urlLaneDeeplinks.laneIdsRaw,
    urlLaneDeeplinks.inspectorTab,
  ]);

  // One application per navigation: a filter change must not replay a link the
  // URL still carries and undo the person's new choice.
  const consumedBareLaneDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active) return;
    if (urlLaneDeeplinks.action) return;
    if (urlLaneDeeplinks.laneIdsRaw) return;
    consumedLaneIdsDeepLinkSignatureRef.current = null;
    const laneId = urlLaneDeeplinks.laneId;
    if (!laneId) {
      consumedBareLaneDeepLinkRef.current = null;
      return;
    }
    // A link that names another machine is resolved by the effect below; the
    // bare id must not select a same-id lane on this tab's machine.
    if (urlLaneDeeplinks.machineId && urlLaneDeeplinks.machineId !== activeMachineId) return;
    if (deletingLaneIds.has(laneId)) return;
    const signature = `${location.key}|${laneId}|${urlLaneDeeplinks.machineId ?? ""}|${urlLaneDeeplinks.inspectorTab ?? ""}`;
    if (consumedBareLaneDeepLinkRef.current === signature) return;
    consumedBareLaneDeepLinkRef.current = signature;
    revealLanesUnderMachineFilter([laneId]);
    selectLane(laneId);
    if (urlLaneDeeplinks.inspectorTab) {
      setLaneInspectorTab(laneId, urlLaneDeeplinks.inspectorTab as LaneInspectorTab);
    }
  }, [
    active,
    activeMachineId,
    urlLaneDeeplinks.action,
    urlLaneDeeplinks.laneIdsRaw,
    urlLaneDeeplinks.laneId,
    urlLaneDeeplinks.machineId,
    urlLaneDeeplinks.inspectorTab,
    deletingLaneIds,
    location.key,
    revealLanesUnderMachineFilter,
    selectLane,
    setLaneInspectorTab,
  ]);

  // ?laneId=X&commitSha=Y selects that commit in the lane's Git pane.
  useEffect(() => {
    if (!active) return;
    if (urlLaneDeeplinks.action) return;
    if (urlLaneDeeplinks.laneIdsRaw) return;

    const laneId = urlLaneDeeplinks.laneId?.trim();
    const commitSha = urlLaneDeeplinks.commitSha?.trim();
    if (!laneId || !commitSha) {
      consumedCommitDeepLinkSignatureRef.current = null;
      return;
    }
    if (deletingLaneIds.has(laneId) || !lanesById.has(laneId)) return;

    const signature = `${laneId}:${commitSha}`;
    if (consumedCommitDeepLinkSignatureRef.current === signature) return;
    consumedCommitDeepLinkSignatureRef.current = signature;

    revealLanesUnderMachineFilter([laneId]);
    selectLane(laneId);

    // A deep-linked lane id names a lane of the tab's copy.
    const pin = tabLanePinRef.current;
    if (!pin) {
      consumedCommitDeepLinkSignatureRef.current = null;
      return;
    }
    let cancelled = false;
    void window.ade.git
      .listRecentCommits({ laneId, limit: 500 }, pin)
      .then((rows) => {
        if (cancelled) return;
        const requested = commitSha.toLowerCase();
        const commit = rows.find(
          (row) =>
            row.sha.toLowerCase().startsWith(requested) ||
            row.shortSha.toLowerCase() === requested,
        );
        if (!commit) return;
        setLanePaneDetails((prev) => ({
          ...prev,
          [laneId]: {
            selectedFilePath: null,
            selectedFileMode: null,
            selectedCommit: commit,
          },
        }));
        setPulsingLaneId(laneId);
      })
      .catch(() => {
        if (!cancelled) consumedCommitDeepLinkSignatureRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    deletingLaneIds,
    lanesById,
    selectLane,
    urlLaneDeeplinks.action,
    urlLaneDeeplinks.commitSha,
    urlLaneDeeplinks.laneId,
    urlLaneDeeplinks.laneIdsRaw,
    revealLanesUnderMachineFilter,
  ]);

  // ?laneId=X&machineId=M selects lane X on machine M. Without machineId, a
  // lane id this tab's machine does not have resolves to the one other machine
  // that reports it (never guessed when two do). Waits for the union to list
  // the lane, then applies once per navigation.
  const consumedForeignDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active) return;
    if (urlLaneDeeplinks.action || urlLaneDeeplinks.laneIdsRaw) return;
    const laneId = urlLaneDeeplinks.laneId?.trim();
    if (!laneId) return;
    const machineId = urlLaneDeeplinks.machineId?.trim() || null;
    const signature = `${location.key}|${laneId}|${machineId ?? ""}`;
    if (consumedForeignDeepLinkRef.current === signature) return;
    let key: string | null = null;
    if (machineId && machineId !== activeMachineId) {
      const candidate = foreignLaneKey(machineId, laneId);
      if (foreignRowByKey.has(candidate)) key = candidate;
    } else if (!machineId && !dedupedLanes.some((lane) => lane.id === laneId)) {
      const matches = [...foreignRowByKey.values()].filter((row) => row.lane.id === laneId);
      if (matches.length === 1) key = matches[0]!.key;
    }
    if (!key) return;
    consumedForeignDeepLinkRef.current = signature;
    revealLanesUnderMachineFilter([key]);
    selectLane(key);
  }, [
    active,
    activeMachineId,
    dedupedLanes,
    foreignRowByKey,
    location.key,
    revealLanesUnderMachineFilter,
    selectLane,
    urlLaneDeeplinks.action,
    urlLaneDeeplinks.laneId,
    urlLaneDeeplinks.laneIdsRaw,
    urlLaneDeeplinks.machineId,
  ]);

  useEffect(() => {
    if (!urlLaneDeeplinks.sessionId) return;
    focusSession(urlLaneDeeplinks.sessionId);
  }, [urlLaneDeeplinks.sessionId, focusSession]);

  // Consume the "just launched" marker so new lanes show a spinner until
  // their headless agent session lands. A safety TTL drops the marker even if
  // the session never surfaces (e.g. the launch failed after the lane existed).
  useEffect(() => {
    const apply = (highlight: { laneIds: string[]; sessionIds: string[] }) => {
      if (!highlight.laneIds.length) return;
      const newLaneIds = highlight.laneIds;
      setCreatingLaneIds((prev) => {
        const next = new Set(prev);
        for (const laneId of newLaneIds) next.add(laneId);
        return next;
      });
      window.setTimeout(() => {
        setCreatingLaneIds((prev) => {
          if (!newLaneIds.some((id) => prev.has(id))) return prev;
          const next = new Set(prev);
          for (const laneId of newLaneIds) next.delete(laneId);
          return next;
        });
      }, 30_000);
    };
    // A parked page leaves the queue to the page on screen; it drains what
    // waits when it is shown again.
    if (!active) return;
    const pending = consumeLaunchedLanesHighlight();
    if (pending) apply(pending);
    return subscribeLaunchedLanesHighlight(apply);
  }, [active]);

  // Drop the "creating" marker once a lane has a live agent session, or when
  // the lane is gone.
  useEffect(() => {
    if (creatingLaneIds.size === 0) return;
    setCreatingLaneIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const laneId of prev) {
        const runtime = laneRuntimeById.get(laneId);
        if (!lanesById.has(laneId) || (runtime?.sessionCount ?? 0) > 0) {
          next.delete(laneId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [creatingLaneIds, laneRuntimeById, lanesById]);

  useEffect(() => {
    // Parked: no listener (it would render the parked page); the snapshot is
    // read again when the page is shown.
    if (!active) return;
    setCreatingIssues(consumeCreatingIssues());
    return subscribeCreatingIssues(setCreatingIssues);
  }, [active]);

  // Index real lanes by the Linear issue they carry so a placeholder row can
  // resolve into its real lane the moment that lane materializes, on any machine.
  const laneIdByLinearIssueId = useMemo(() => {
    const map = new Map<string, string>();
    for (const lane of allViewLanes) {
      const issueId = lane.linearIssue?.id;
      if (issueId && !map.has(issueId)) map.set(issueId, lane.id);
    }
    return map;
  }, [allViewLanes]);

  const pendingCreatingIssues = useMemo(
    () => creatingIssues.filter((placeholder) => !laneIdByLinearIssueId.has(placeholder.issueId)),
    [creatingIssues, laneIdByLinearIssueId],
  );
  useEffect(() => {
    for (const placeholder of creatingIssues) {
      if (laneIdByLinearIssueId.has(placeholder.issueId)) clearCreatingIssue(placeholder.issueId);
    }
  }, [creatingIssues, laneIdByLinearIssueId]);

  const handleCreateDialogOpenChange = useCallback((open: boolean) => {
    setCreateOpen(open);
  }, []);

  const handleCreateDialogBusClose = useCallback(() => {
    setCreateOpen(false);
  }, []);

  // The create runs in the background and can end long after the user moved
  // on. Select the new lane only when they are still on this page with the
  // selection they had at submit; otherwise it waits in the list.
  const handleLaneCreateStarted = useCallback((): LaneCreatedHandler => {
    const selectionAtStart = selectedLaneIdRef.current;
    return (lane, machine) => {
      // A lane created on another machine is selected through its machine, so
      // the bare id cannot pick a same-id lane on this tab's machine.
      const machineParam = machine.pin ? `&machineId=${encodeURIComponent(machine.machineId)}` : "";
      const lanePath = `/lanes?laneId=${encodeURIComponent(lane.id)}${machineParam}`;
      if (pageActiveRef.current && selectedLaneIdRef.current === selectionAtStart) {
        navigate(lanePath);
        return;
      }
      // The "Lane created" toast comes from this tab's own machine only; a
      // lane made on another machine would otherwise finish without a word.
      if (!machine.pin) return;
      showToast({
        id: laneCreatedToastId(lane.id),
        title: lane.name,
        message: "Lane created",
        replayMask: { title: true },
        tone: "success",
        colorDot: lane.color ?? undefined,
        actions: [{ label: "View", onClick: () => navigate(lanePath) }],
      });
    };
  }, [navigate, pageActiveRef]);

  // Rows of lanes whose setup still runs, by row key (the lane's id and machine).
  const settingUpLaneIds = useMemo(() => {
    if (creatingLaneIds.size === 0 && pendingLaneCreates.length === 0) return creatingLaneIds;
    const next = new Set(creatingLaneIds);
    for (const entry of pendingLaneCreates) {
      if (entry.phase !== "setup" || !entry.laneId) continue;
      next.add(entry.machineId ? foreignLaneKey(entry.machineId, entry.laneId) : entry.laneId);
    }
    return next;
  }, [creatingLaneIds, pendingLaneCreates]);
  // The placeholder stays until the lane's own row is in the list: the list
  // is re-read after the create ends, and for another machine that takes a while.
  const pendingCreatingLanes = useMemo(
    () => pendingLaneCreates.filter((entry) => (
      entry.phase === "creating"
      || !entry.laneId
      || !lanesById.has(entry.machineId ? foreignLaneKey(entry.machineId, entry.laneId) : entry.laneId)
    )),
    [lanesById, pendingLaneCreates],
  );

  const openManageDialog = useCallback((laneId: string) => {
    if (deletingLaneIds.has(laneId)) return;
    const foreignRow = foreignRowByKeyRef.current.get(laneId);
    if (foreignRow) {
      openForeignManageRef.current(foreignRow);
      return;
    }
    revealLanesUnderMachineFilter([laneId]);
    selectLane(laneId);
    setManageInitialTab(null);
    setManagedLaneIds([laneId]);
    setLaneActionError(null);
    setDeleteForce(false);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setManageOpen(true);
  }, [deletingLaneIds, foreignRowByKeyRef, revealLanesUnderMachineFilter, selectLane]);

  /* ---- Lanes on other machines: manage, archive, delete ---- */

  const foreignManageRow = foreignManageKey ? foreignRowByKey.get(foreignManageKey) ?? null : null;
  const foreignManageSessionCount = useMemo(() => {
    if (!foreignManageRow) return undefined;
    const sessions = allMachineLanes.sessionsByMachineId.get(foreignManageRow.machineId) ?? [];
    return sessions.filter((session) => session.laneId === foreignManageRow.lane.id && session.status === "running").length;
  }, [allMachineLanes.sessionsByMachineId, foreignManageRow]);
  // The lane left its machine's list (deleted elsewhere, machine gone): close.
  useEffect(() => {
    if (foreignManageKey && !foreignManageRow && !laneActionBusy) setForeignManageKey(null);
  }, [foreignManageKey, foreignManageRow, laneActionBusy]);

  const openForeignManage = useCallback((row: MachineLane, initialTab: ManageLaneTab | null = null) => {
    if (row.lane.laneType === "primary") return;
    // A sleeping ADE Cloud lane is managed from the account: its size, free
    // and delete need no wake. It opens on its Computer tab.
    const restingCloudLane = !row.online && restingMachineIds.has(row.machineId)
      && row.pin != null && cloud.isCloudLane(row.pin, row.lane.id);
    if (machineBlockedReason(row) && !restingCloudLane) return;
    // Its row may be hidden by the Computer filter; the dialog comes first.
    revealLanesUnderMachineFilter([foreignLaneKey(row.machineId, row.lane.id)]);
    setManageInitialTab(restingCloudLane ? "computer" : initialTab);
    setLaneActionError(null);
    setDeleteForce(false);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setForeignManageKey(row.key);
  }, [cloud, restingMachineIds, revealLanesUnderMachineFilter]);
  openForeignManageRef.current = openForeignManage;

  /**
   * Run one archive/delete against a lane on another machine. The target is
   * re-resolved from its row key at click time, so the pin is always the one
   * of the machine that reports this lane right now — never the tab's.
   */
  const runForeignLaneAction = useCallback(async (
    kind: "delete" | "archive",
    status: string,
    fn: (row: MachineLane & { pin: NonNullable<MachineLane["pin"]> }) => Promise<void>,
  ): Promise<boolean> => {
    const key = foreignManageKey;
    const row = key ? foreignRowByKeyRef.current.get(key) ?? null : null;
    if (!row || row.lane.laneType === "primary") return false;
    const reason = machineBlockedReason(row);
    if (reason || !row.pin) {
      setLaneActionError({ message: reason ?? `${row.machineName} is unavailable`, kind: "status" });
      return false;
    }
    const target = { ...row, pin: row.pin };
    setLaneActionBusy(true);
    setLaneActionKind(kind);
    setLaneActionStatus(status);
    setLaneActionError(null);
    try {
      await fn(target);
      clearForeignSelection(row.key);
      setForeignManageKey(null);
      setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
      return true;
    } catch (err) {
      setLaneActionError({ message: machineErrorText(err), kind: "failure" });
      return false;
    } finally {
      setLaneActionBusy(false);
      setLaneActionStatus(null);
      setLaneActionKind(null);
      // That machine has no change feed here; ask the shared union to re-read it.
      requestCrossMachineLanesForMachine(row.machineId);
    }
  }, [clearForeignSelection, foreignManageKey, foreignRowByKeyRef]);

  const archiveForeignLane = useCallback(() => runForeignLaneAction(
    "archive",
    "Archiving lane...",
    (row) => window.ade.lanes.archive({ laneId: row.lane.id }, row.pin),
  ), [runForeignLaneAction]);

  const deleteForeignLane = useCallback((options?: CloudLaneDeleteOptions) => {
    const key = foreignManageKey;
    const row = key ? foreignRowByKeyRef.current.get(key) ?? null : null;
    if (!row || row.lane.laneType === "primary") return;
    // A sleeping ADE Cloud lane is deleted from the account, with no wake.
    const restingCloudLane = !row.online && restingMachineIds.has(row.machineId)
      && row.pin != null && cloud.isCloudLane(row.pin, row.lane.id);
    const reason = restingCloudLane ? null : machineBlockedReason(row);
    if (reason || !row.pin) {
      setLaneActionError({ message: reason ?? `${row.machineName} is unavailable`, kind: "status" });
      return;
    }
    const target = { ...row, pin: row.pin };
    // An ADE Cloud lane goes with its computer: one account-level delete, warned only when work isn't on GitHub.
    if (cloud.deleteIfCloudLane({
      pin: target.pin,
      laneId: target.lane.id,
      laneName: target.lane.name,
      machineId: target.machineId,
      keepChats: options?.keepChats,
      onDeleted: () => clearForeignSelection(target.key),
    })) {
      setForeignManageKey(null);
      setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
      setLaneActionError(null);
      return;
    }
    const args: DeleteLaneArgs = {
      laneId: target.lane.id,
      force: deleteForce,
      deleteBranch: deleteSelection.localBranch,
    };
    if (deleteSelection.remoteBranch) {
      args.deleteRemoteBranch = true;
      args.remoteName = "origin";
    }

    // Background it like the local path and the Work tab do: close the dialog
    // first, mark the row as deleting, and let the delete run on its own. That
    // machine has no change feed here, so the pending entry is cleared when the
    // promise settles rather than by a progress event.
    setDeleteProgressByLaneId((prev) => ({
      ...prev,
      [target.key]: createPendingLaneDeleteProgress(target.key),
    }));
    setForeignManageKey(null);
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    setLaneActionError(null);

    void window.ade.lanes.delete(args, target.pin)
      .then(() => {
        clearForeignSelection(target.key);
      })
      .catch(async (error) => {
        // The answer was lost, not the delete: the row stays "deleting" while
        // that machine is checked, and a lane that left was deleted after all.
        if (isRemoteOutcomeUnknownError(error) && await confirmForeignLaneDeleted(target.machineId, target.lane.id)) {
          clearForeignSelection(target.key);
          return;
        }
        showToast({
          title: `Could not delete ${target.lane.name}`,
          message: machineErrorText(error),
          tone: "error",
          durationMs: 0,
        });
      })
      .finally(() => {
        setDeleteProgressByLaneId((prev) => {
          if (!prev[target.key]) return prev;
          const next = { ...prev };
          delete next[target.key];
          return next;
        });
        requestCrossMachineLanesForMachine(target.machineId);
      });
  }, [
    clearForeignSelection,
    cloud,
    deleteForce,
    deleteSelection,
    foreignManageKey,
    foreignRowByKeyRef,
    requestCrossMachineLanesForMachine,
    restingMachineIds,
    setDeleteProgressByLaneId,
  ]);

  const contextMenuForeignRow = laneContextMenu ? foreignRowByKey.get(laneContextMenu.laneId) ?? null : null;
  const contextMenuForeignLanesById = useMemo(
    () => new Map(
      (contextMenuForeignRow ? foreignLanes.realLanesByMachineId.get(contextMenuForeignRow.machineId) ?? EMPTY_LANES : EMPTY_LANES)
        .map((lane) => [lane.id, lane] as const),
    ),
    [contextMenuForeignRow, foreignLanes.realLanesByMachineId],
  );

  const handleCreateDialogBusOpen = useCallback((props?: Record<string, unknown>) => {
    const name = typeof props?.name === "string" ? props.name.trim() : "";
    openCreateDialog(name ? { name } : null);
  }, [openCreateDialog]);

  const handleManageDialogBusOpen = useCallback((props?: Record<string, unknown>) => {
    const requestedLaneId = typeof props?.laneId === "string" ? props.laneId : null;
    const requested = requestedLaneId ? lanesById.get(requestedLaneId) ?? null : null;
    const selected = selectedLaneId ? lanesById.get(selectedLaneId) ?? null : null;
    const fallback = dedupedLanes.find((lane) => lane.laneType !== "primary") ?? null;
    const target =
      requested && requested.laneType !== "primary"
        ? requested
        : selected && selected.laneType !== "primary"
          ? selected
          : fallback;
    if (!target) return;
    openManageDialog(target.id);
  }, [dedupedLanes, lanesById, openManageDialog, selectedLaneId]);

  const closeManageDialog = useCallback(() => setManageOpen(false), []);
  useDialogBus("lanes.create", {
    onOpen: handleCreateDialogBusOpen,
    onClose: handleCreateDialogBusClose,
  });

  useDialogBus("lanes.manage", {
    onOpen: handleManageDialogBusOpen,
    onClose: closeManageDialog,
  });

  const refreshLaneAppearance = useCallback(() => refreshLanes({ includeStatus: false }).catch(() => {}), [refreshLanes]);
  const clearMultiSelection = useCallback(() => setMultiSelectedLaneIds(EMPTY_LANE_ID_SET), []);
  const closeContextMenu = useCallback(() => setLaneContextMenu(null), []);
  // Row keys across machines; batch manage splits them per machine.
  const multiSelectedList = useMemo(() => [...multiSelectedLaneIds], [multiSelectedLaneIds]);

  // The tab's own computer while it is offline: its lanes are hidden, and one
  // line says why.
  const activeMachineFilterName = machineFilterEntries.find((entry) => entry.id === effectiveMachineFilter)?.name ?? null;
  // What "nothing here" says. A computer filter names the computer.
  const laneListEmptyMessage = laneFilter.trim()
    ? undefined
    : machineFilterActive
      ? `No lanes on ${activeMachineFilterName ?? "that computer"}`
      : undefined;
  const laneListToolbar = (
    <>
      {machineFilterActive ? (
        <p
          className="mx-2.5 mb-2 mt-0 flex items-baseline gap-1.5 text-[12px] leading-[1.4] text-[var(--kit-text-2)]"
          data-testid="lanes-machine-filter-summary"
        >
          <span className="min-w-0 truncate">{`Showing ${activeMachineFilterName ?? "one computer"}`}</span>
          <button
            type="button"
            className="shrink-0 rounded px-1 text-[11px] font-medium text-accent transition-colors hover:bg-fg/[0.05]"
            onClick={() => setLaneMachineFilter(LANES_MACHINE_FILTER_ALL)}
          >
            Show all
          </button>
        </p>
      ) : null}
      {offlineTabMachineName ? (
        <p className="mx-2.5 mb-2 mt-0 text-[12px] leading-[1.4] text-[var(--kit-text-2)]" data-testid="lanes-offline-machine">
          {`${offlineTabMachineName} is offline. Its lanes show when it is on.`}
        </p>
      ) : null}
    </>
  );

  /* ---- Render ---- */

  const laneList = (
    <LaneSidebarList
      filterInputRef={filterInputRef}
      layout={sidebarLayout}
      onGroupByChange={setLaneGroupBy}
      collapsedGroupIds={laneCollapsedGroupSet}
      onToggleGroupCollapsed={toggleLaneGroupCollapsed}
      onGroupBulkAction={handleGroupBulkAction}
      colorIndexByLaneId={colorIndexByLaneId}
      needsYouReasonByLaneId={needsYouReasonByLaneId}
      selectedLaneId={detailLaneId}
      multiSelectedLaneIds={multiSelectedLaneIds}
      filter={laneFilter}
      onFilterChange={setLaneFilter}
      canCreateLane={canCreateLane}
      onCreateLane={() => openCreateDialog()}
      loading={lanesLoading}
      loadError={lanesLoadError}
      totalLaneCount={allViewLanes.length}
      laneRuntimeById={laneRuntimeById}
      rebaseLineByLaneId={rebaseLineByLaneId}
      resolveCatchUpTarget={resolveLaneTarget}
      agentsByLaneId={agentsByLaneId}
      lanePrTagsByLaneId={lanePrTagsByLaneId}
      deleteProgressByLaneId={deleteProgressByLaneId}
      onStopDelete={handleStopDelete}
      settingUpLaneIds={settingUpLaneIds}
      pendingCreatingIssues={pendingCreatingIssues}
      pendingCreatingLanes={pendingCreatingLanes}
      onStopCreate={stopPendingLaneCreate}
      pulsingLaneId={pulsingLaneId}
      onSelectRow={handleRowSelect}
      onStepSelection={stepLaneSelection}
      isNextKey={isNextKey}
      isPrevKey={isPrevKey}
      onContextMenu={handleRowContextMenu}
      onOpenPr={handleOpenPr}
      onOpenAgent={handleOpenAgent}
      onClearMultiSelection={clearMultiSelection}
      machineByLaneId={machineByLaneId}
      shareTargetByLaneId={shareTargetByLaneId}
      disabledReasonByLaneId={disabledReasonByLaneId}
      foreignLaneIds={foreignLaneIdSet}
      toolbar={laneListToolbar}
      machineFilterEntries={machineFilterEntries}
      machineFilter={effectiveMachineFilter}
      onMachineFilterChange={setLaneMachineFilter}
      noteByLaneId={noteByLaneKey}
      staleLaneIds={staleLaneKeys}
      machineNoteByMachineId={reconnectNoteByMachineId}
      machineIdForLaneKey={machineIdForKey}
      emptyMessage={laneListEmptyMessage}
    />
  );

  const laneDetail = detailLaneId && detailLane ? lanePaneDetails[detailLaneId] ?? EMPTY_LANE_PANE_DETAIL : EMPTY_LANE_PANE_DETAIL;
  // What the Git pane's rebase targets: the compare base the brain reports.
  const detailCompareBase = detailLane ? laneCompareBase(detailLane) : null;

  return (
    <div data-route="lanes" className="flex h-full min-w-0" style={{ background: COLORS.pageBg }}>
      {hasProjectSidebar ? (
        <ProjectSidebarSlot active={active}>{laneList}</ProjectSidebarSlot>
      ) : (
        <div
          className="flex w-[280px] shrink-0 flex-col pt-2"
          style={{ borderRight: "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)" }}
        >
          {laneList}
        </div>
      )}

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {noComputerOnline ? (
          <Banner
            layout="inline"
            style={{ margin: "6px 16px", flexShrink: 0 }}
            model={{
              id: "lanes-no-computer-online",
              tone: "info",
              title: `No computer is online for ${projectBinding?.displayName ?? "this project"}`,
              detail: `Start a lane on ${BRAND.CLOUD_NAME}, or open ${BRAND.NAME} on a computer that has it.`,
              actions: [{ label: "New lane", onClick: () => openCreateDialog() }],
            }}
          />
        ) : null}
        {detailLane && detailLaneId ? (
          <>
            {laneActionError ? (
              <Banner
                layout="inline"
                style={{ margin: "6px 16px", flexShrink: 0 }}
                model={{
                  id: "lane-action-error",
                  ...laneActionErrorTone(laneActionError),
                  title: laneActionError.message.split(/\r?\n/)[0]?.trim() || "Lane action failed",
                  dismiss: {
                    onDismiss: () => {
                      laneDeleteWarningMessagesRef.current.clear();
                      setLaneActionError(null);
                    },
                  },
                }}
              />
            ) : null}
            {detailForeignRow ? (
              deletedLaneByKey.has(detailLaneId) ? (
                <CloudLaneWithoutComputerDetail
                  row={deletedLaneByKey.get(detailLaneId)!}
                  binding={projectBinding ?? null}
                  originUrl={originUrlForBinding(projectBinding ?? null)}
                  defaultTier={cloudDefaultTier}
                  onOpenChat={openDeletedLaneChat}
                  onOpenSettings={openAdeCloudFix}
                />
              ) : restingMachineIds.has(detailForeignRow.machineId) && !detailForeignRow.online ? (
                <RestingCloudLaneDetail
                  laneName={detailForeignRow.lane.name}
                  machine={detailForeignRow}
                  onManage={() => openForeignManage(detailForeignRow)}
                />
              ) : machineBlockedReason(detailForeignRow) ? (
                <div
                  className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
                  data-testid="lane-detail-machine-unavailable"
                >
                  <div className="text-[13px] font-medium" style={{ color: COLORS.textPrimary }}>{detailForeignRow.lane.name}</div>
                  <div className="text-[12px]" style={{ color: COLORS.textMuted }}>
                    {machineBlockedReason(detailForeignRow)}. Its lane is shown as last reported and cannot be acted on.
                  </div>
                </div>
              ) : (
                <RemoteMachineUpdateGate binding={detailForeignRow.pin}>
                <LaneSplitBody
                  left={(
                    <LaneDashboard
                      key={`lanes-dashboard:${detailLaneId}`}
                      laneId={detailForeignRow.lane.id}
                      colorIndex={detailColorIndex}
                      active={active}
                      onOpenLaneMenu={(_realLaneId, anchor) => openLaneMenuAt(detailLaneId, anchor)}
                      // Catch up runs on the lane's own machine (the dashboard's `machine.pin`).
                      rebaseLine={rebaseLineByLaneId.get(detailLaneId) ?? null}
                      onStartChat={(realLaneId) => startChatInLane(realLaneId, { machineId: detailForeignRow.machineId })}
                      onSelectCommit={(commit) => handleSelectCommit(detailLaneId, commit)}
                      machine={detailForeignRow.pin ? {
                        pin: detailForeignRow.pin,
                        machineId: detailForeignRow.machineId,
                        machineName: detailForeignRow.machineName,
                        lanes: foreignLanes.realLanesByMachineId.get(detailForeignRow.machineId) ?? EMPTY_LANES,
                        prs: allMachineLanes.prsByMachineId.get(detailForeignRow.machineId) ?? EMPTY_PRS,
                      } : null}
                    />
                  )}
                  right={(
                    <div className="flex h-full min-h-0 flex-col" data-tour="lanes.gitActionsPane">
                      <LaneGitActionsPane
                        // Keyed by row key: the same lane id on two machines is two panes.
                        key={`lanes-git:${detailLaneId}`}
                        laneId={detailForeignRow.lane.id}
                        runtimePin={detailForeignRow.pin}
                        active={active}
                        compareBase={detailCompareBase}
                        // Catch up runs on `runtimePin`, the lane's machine.
                        rebaseLine={rebaseLineByLaneId.get(detailLaneId) ?? null}
                        laneHasPr={laneHasPr(detailLaneId)}
                        selectedPath={laneDetail.selectedFilePath}
                        selectedMode={laneDetail.selectedFileMode}
                        selectedCommit={laneDetail.selectedCommit ?? null}
                        selectedCommitSha={laneDetail.selectedCommit?.sha ?? null}
                        onSelectFile={(path, mode) => handleSelectFile(detailLaneId, path, mode)}
                        onSelectCommit={(commit) => handleSelectCommit(detailLaneId, commit)}
                        onClearDiffSelection={() => handleClearLanePaneDetailSelection(detailLaneId)}
                      />
                    </div>
                  )}
                />
                </RemoteMachineUpdateGate>
              )
            ) : !tabLanePin ? (
              <div
                className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
                data-testid="lane-detail-machine-unavailable"
              >
                <div className="text-[13px] font-medium" style={{ color: COLORS.textPrimary }}>{detailLane.name}</div>
                <div className="text-[12px]" style={{ color: COLORS.textMuted }}>
                  {machineBlockedReason(allMachineLanes.machines[0]) ?? "This lane's computer is not connected"}. Its lane is shown as last reported and cannot be acted on.
                </div>
              </div>
            ) : (
            <RemoteMachineUpdateGate binding={tabLanePin}>
            <LaneSplitBody
              left={(
                <LaneDashboard
                  laneId={detailLaneId}
                  pin={tabLanePin}
                  colorIndex={detailColorIndex}
                  active={active}
                  agents={agentsByLaneId.get(detailLaneId)}
                  onOpenLaneMenu={openLaneMenuAt}
                  rebaseLine={rebaseLineByLaneId.get(detailLaneId) ?? null}
                  onStartChat={startChatInLane}
                  onSelectCommit={(commit) => handleSelectCommit(detailLaneId, commit)}
                />
              )}
              right={(
                // Mounted like Work -> Tools -> Git: the same pane, keyed per
                // lane, with the same header row and the same in-place diffs.
                <div className="flex h-full min-h-0 flex-col" data-tour="lanes.gitActionsPane">
                  <LaneGitActionsPane
                    key={`lanes-git:${detailLaneId}`}
                    laneId={detailLaneId}
                    runtimePin={tabLanePin}
                    active={active}
                    compareBase={detailCompareBase}
                    rebaseLine={rebaseLineByLaneId.get(detailLaneId) ?? null}
                    laneHasPr={laneHasPr(detailLaneId)}
                    selectedPath={laneDetail.selectedFilePath}
                    selectedMode={laneDetail.selectedFileMode}
                    selectedCommit={laneDetail.selectedCommit ?? null}
                    selectedCommitSha={laneDetail.selectedCommit?.sha ?? null}
                    onSelectFile={(path, mode) => handleSelectFile(detailLaneId, path, mode)}
                    onSelectCommit={(commit) => handleSelectCommit(detailLaneId, commit)}
                    onClearDiffSelection={() => handleClearLanePaneDetailSelection(detailLaneId)}
                  />
                </div>
              )}
            />
            </RemoteMachineUpdateGate>
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3">
            <div className="text-[13px]" style={{ color: COLORS.textMuted }}>
              {lanesLoading && allViewLanes.length === 0
                ? "Loading lanes…"
                : allViewLanes.length === 0
                  ? (lanesLoadError ? `Couldn't load lanes. ${lanesLoadError}` : "No lanes yet.")
                  : "No lane matches the filter."}
            </div>
            {!lanesLoading || allViewLanes.length > 0 ? (
              <button
                type="button"
                data-tour={hasProjectSidebar ? undefined : "lanes.newLane"}
                style={primaryButton({ height: 30, padding: "0 12px", fontSize: 11 })}
                disabled={!canCreateLane}
                onClick={() => openCreateDialog()}
              >
                New lane
              </button>
            ) : null}
          </div>
        )}
      </main>

      {laneBulkMenu && multiSelectedList.length > 1 ? (
        <LaneSidebarBulkContextMenu
          point={laneBulkMenu}
          laneIds={multiSelectedList}
          actionableLaneIds={bulkActionableLaneIds(multiSelectedList)}
          skipReason={bulkSkipReason}
          lanesById={lanesById}
          onClose={() => setLaneBulkMenu(null)}
          onManage={(ids) => openBatchManage(ids)}
          onBulkAction={handleGroupBulkAction}
          onClearSelection={clearMultiSelection}
        />
      ) : null}
      {laneContextMenu && !contextMenuForeignRow ? (
        <LaneSidebarContextMenu
          menu={laneContextMenu}
          lanesById={lanesById}
          runtimePin={tabLanePin}
          onClose={closeContextMenu}
          onManage={openManageDialog}
          selectLane={selectDetailLane}
          onAppearanceChanged={refreshLaneAppearance}
          onStartChatInLane={startChatInLane}
          onOpenHistory={(id) => navigate(historyCommitsPath(id))}
        />
      ) : null}
      {laneContextMenu && contextMenuForeignRow?.pin ? (
        // Same menu, addressed to the lane's own machine: real lane ids, that
        // machine's lane list, and its pin on every write.
        <LaneSidebarContextMenu
          menu={{ laneId: contextMenuForeignRow.lane.id, x: laneContextMenu.x, y: laneContextMenu.y }}
          lanesById={contextMenuForeignLanesById}
          onClose={closeContextMenu}
          onManage={() => openForeignManage(contextMenuForeignRow)}
          selectLane={(realLaneId) => selectDetailLane(foreignLaneKey(contextMenuForeignRow.machineId, realLaneId))}
          onAppearanceChanged={() => requestCrossMachineLanesForMachine(contextMenuForeignRow.machineId)}
          onStartChatInLane={(realLaneId) => startChatInLane(realLaneId, { machineId: contextMenuForeignRow.machineId })}
          onOpenHistory={(realLaneId) => navigate(historyCommitsPath(realLaneId, contextMenuForeignRow.machineId))}
          runtimePin={contextMenuForeignRow.pin}
        />
      ) : null}

      <ManageLaneDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        managedLane={managedLane}
        managedLanes={managedLanes}
        allLanes={lanes}
        deleteSelection={deleteSelection}
        setDeleteSelection={setDeleteSelection}
        deleteForce={deleteForce}
        setDeleteForce={setDeleteForce}
        chatSessionCount={managedLane ? (laneRuntimeById.get(managedLane.id)?.sessionCount ?? 0) : undefined}
        laneActionBusy={laneActionBusy}
        laneActionStatus={laneActionStatus}
        laneActionError={laneActionError}
        laneActionKind={laneActionKind}
        onArchive={() => archiveManagedLanes().catch(() => false)}
        onDelete={(options) => { deleteManagedLanes(options).catch(() => {}); }}
        onAppearanceChanged={refreshLaneAppearance}
        initialTab={manageInitialTab}
        runtimePin={tabLanePin}
        cloudLaneIds={managedCloudLaneIds}
      />

      {foreignManageRow?.pin ? (
        <ManageLaneDialog
          open
          onOpenChange={(open) => { if (!open && !laneActionBusy) setForeignManageKey(null); }}
          managedLane={foreignManageRow.lane}
          managedLanes={[foreignManageRow.lane]}
          allLanes={foreignLanes.realLanesByMachineId.get(foreignManageRow.machineId) ?? EMPTY_LANES}
          deleteSelection={deleteSelection}
          setDeleteSelection={setDeleteSelection}
          deleteForce={deleteForce}
          setDeleteForce={setDeleteForce}
          chatSessionCount={foreignManageSessionCount}
          laneActionBusy={laneActionBusy}
          laneActionStatus={laneActionStatus}
          laneActionError={laneActionError}
          laneActionKind={laneActionKind}
          onArchive={archiveForeignLane}
          onDelete={(options) => { void deleteForeignLane(options); }}
          onAppearanceChanged={() => requestCrossMachineLanesForMachine(foreignManageRow.machineId)}
          initialTab={manageInitialTab}
          runtimePin={foreignManageRow.pin}
          cloudLaneIds={cloud.isCloudLane(foreignManageRow.pin, foreignManageRow.lane.id) ? new Set([foreignManageRow.lane.id]) : null}
          resting={!foreignManageRow.online && restingMachineIds.has(foreignManageRow.machineId) && cloud.isCloudLane(foreignManageRow.pin, foreignManageRow.lane.id)}
        />
      ) : null}

      <LaneSidebarBulkCatchUpDialog
        open={bulkCatchUpLaneIds != null}
        targets={bulkCatchUpTargets}
        onOpenChange={(open) => { if (!open) setBulkCatchUpLaneIds(null); }}
      />

      <CreateLaneDialogHost
        open={createOpen}
        onOpenChange={handleCreateDialogOpenChange}
        behavior="create"
        prefill={createPrefill}
        onCreateStarted={handleLaneCreateStarted}
        onOpenLinearSettings={() => navigate(settingsRouteFor("integrations.linear"))}
        onNavigateToTemplates={() => navigate(settingsRouteFor("lanes-git.lane-templates"))}
      />

    </div>
  );
}
