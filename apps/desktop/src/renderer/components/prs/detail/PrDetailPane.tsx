import { extractError } from "../../../lib/format";
import React from "react";
import { useLocation } from "react-router-dom";
import { forgetPrDetailLive, prDetailLiveLoadKey, readPrDetailLive } from "./prDetailLiveLoad";
import { formatGitHubSnapshotError, type GitHubReadNotice } from "../tabs/githubTabModel";
import type { PrAssigneeChange } from "../shared/PrAssigneesCard";
import type { GitHubFilterOptionsLoader } from "../shared/useGitHubFilterOptions";
import {
  CircleNotch,
  CaretDown, CaretRight,
  TreeStructure,
  GitCommit,
  GitMerge,
} from "@phosphor-icons/react";
import { Banner, type BannerModel, noticeKindModel, type NoticeKind } from "../../ui/notice";
import type {
  PrWithConflicts, PrCheck, PrReview, PrComment, PrStatus, PrDetail,
  PrFile, PrCommit, PrActionRun, PrActivityEvent, PrReviewThread,
  LaneSummary, MergeMethod, LandResult, LandHeadChange,
  FilePatch,
  PrSnapshotHydration,
  PrGithubCoords,
  OpenProjectBinding,
  AgentChatSessionSummary,
  PrCheckLogExcerpt,
  PrRerunChecksTarget,
  ReviewerRequest,
  SetPrAssigneesResult,
} from "../../../../shared/types";
import type { PaletteKind } from "../shared/PrCommandPalettes";
import { parsePrsRouteState, type PrDetailRouteTab } from "../prsRouteState";
import { PrDetailTimelineRails as TimelineRailsOverview, type PrDetailTimelineRailsRef, type PrStateAction } from "./PrDetailTimelineRails";
import { PrDetailHeader, type PrHeaderChecksNote, type UnmappedAffordance } from "./PrDetailHeader";
import { summarizePrChangeKinds } from "../../../../shared/prChangeKind";
import { notePrChangeFiles, prChangeSplitKey } from "../shared/prChangeSplitStore";
import type { PrSwitcher } from "../shared/PrSwitcher";
import { formatChatOutputContextBlock } from "../../../../shared/chatOutputContext";
import { queueAgentChatDraftHandoff } from "../../../lib/agentChatDraftHandoff";
import { logRendererDebugEvent } from "../../../lib/debugLog";
import { showToast } from "../../app/toast/toastStore";
import { useChatRuntimeScope } from "../../chat/ChatRuntimeScope";
import { PrWritingScopeContext, type PrChatQuote } from "../shared/prMarkdownContext";
import { findPrTaskBoxes } from "../shared/prTaskList";
import { usePrDescriptionTaskToggle } from "./usePrDescriptionTaskToggle";
import {
  buildPrChatPrompt,
  chatLabel,
  usePrChatHandoff,
  linkedPrChats,
  newestWorkChat,
  prFailingCheckNames,
  prOpenFindings,
} from "../shared/prChatActions";
import { readLastMergeMethod } from "../shared/prMergeRailUtils";
import { formatTimeAgoCompact } from "../shared/prFormatters";
import type { PrActionsContext } from "../shared/PrActionsMenu";
import { PrChecksTab } from "./PrChecksTab";
import { resolveMergeabilityDeadline, type MergeabilityDeadline } from "./mergeabilityDeadline";
import { PrManageLaneDialogHost } from "../shared/PrManageLaneDialogHost";
import { COLORS, MONO_FONT, SANS_FONT, LABEL_STYLE, cardStyle } from "../../lanes/laneDesignTokens";
import { LazyAdeDiffViewer as AdeDiffViewer } from "../../shared/LazyAdeDiffViewer";
import { DiffFileTree, type DiffFileTreeEntry } from "../../shared/DiffFileTree";
import { readPersistedFlag, writePersistedFlag } from "../../shared/persistedFlag";
import { usePrs } from "../state/PrsContext";
import {
  buildUnifiedChecks,
  isPipelineTerminal,
  summarizePipelineStates,
} from "../shared/prUnifiedChecks";
import type { PrReviewEvent } from "../shared/PrReviewSubmitModal";
import { navigateToAppTarget, openLinkFromUi } from "../../../lib/openExternal";
import { isWebClientMode } from "../../../lib/webClientMode";
import { PrRuntimePinProvider, usePrRuntimePin } from "../state/prMachines";
import { type MachineChipModel } from "../../../state/laneMachineRouting";
import { forgetGitHubPrSearchResults } from "../tabs/useGitHubPrFilterSearch";
import { BRAND } from "../../../../shared/brand";
import { useProjectPageShown } from "../../../lib/projectPageShown";
import { usePageKeydown } from "../../app/usePageKeydown";
import { useGatedReadEffect } from "../../app/pageReadGate";
import {
  deleteAccountOwnedKeys,
  isReadStillOwned,
  registerAccountOwnedCache,
  useAccountOwnedReadEpoch,
  useOnAccountOwnedDrop,
} from "../../../state/accountOwnedCaches";
import { accountReadStamp } from "../../../state/accountScopedStorage";

// ---- Sub-tab type ----
type DetailTab = PrDetailRouteTab;
const DETAIL_TAB_STORAGE_KEY = "ade:prs:detailTabs:v1";
const DETAIL_BACKGROUND_ACTIVITY_DELAY_MS = 250;
const DETAIL_PANE_WARM_CACHE_TTL_MS = 5 * 60_000;
const DETAIL_PANE_WARM_CACHE_MAX_ENTRIES = 50;
// On the web client every poll tick is a relay round trip that serializes with
// the rest of the tab's reads, so the readiness polls run at a slower cadence
// there. Desktop talks to the host in-process and keeps the tight loop.
const checksPollPeriodMs = () => (isWebClientMode() ? 15_000 : 5_000);
const mergeabilityPollPeriodMs = () => (isWebClientMode() ? 10_000 : 2_500);

type PrDetailPaneWarmCache = {
  prId: string;
  cachedAt: number;
  detail: PrDetail | null;
  files: PrFile[];
  commits: PrCommit[];
  status: PrStatus | null;
  checks: PrCheck[];
  reviews: PrReview[];
  comments: PrComment[];
  actionRuns: PrActionRun[];
  activity: PrActivityEvent[];
  reviewThreads: PrReviewThread[];
};

type PrDetailPaneWarmCachePatch = Partial<Omit<PrDetailPaneWarmCache, "prId" | "cachedAt">>;

/**
 * What a pane last read of a PR, by the copy it read through and the PR's id
 * (another machine's row ids are its own). Another machine's entries belong
 * to the account: a sign-out or a change of account drops them
 * (`accountOwnedCaches.ts`), and a read keeps its answer only while
 * `isReadStillOwned` holds for the stamp taken when it started.
 */
const detailPaneWarmCacheByKey = new Map<string, PrDetailPaneWarmCache>();

function detailPaneWarmCacheKey(copyKey: string, prId: string): string {
  return `${copyKey}\u0000${prId}`;
}

function copyKeyOfDetailPaneWarmCacheKey(key: string): string {
  return key.slice(0, key.indexOf("\u0000"));
}

registerAccountOwnedCache("prs: detail pane warm cache by copy", () =>
  deleteAccountOwnedKeys(detailPaneWarmCacheByKey, copyKeyOfDetailPaneWarmCacheKey));

/** A Refresh GitHub refused (a spent quota): the pane still shows its last data. */
class GitHubRefusedError extends Error {
  constructor(readonly notice: GitHubReadNotice) {
    super(notice.text);
  }
}

function readDetailPaneWarmCache(copyKey: string, prId: string): PrDetailPaneWarmCache | null {
  const key = detailPaneWarmCacheKey(copyKey, prId);
  const cached = detailPaneWarmCacheByKey.get(key) ?? null;
  if (!cached) return null;
  if (Date.now() - cached.cachedAt > DETAIL_PANE_WARM_CACHE_TTL_MS) {
    detailPaneWarmCacheByKey.delete(key);
    return null;
  }
  return cached;
}

function hasDetailPaneWarmCacheData(cache: PrDetailPaneWarmCache): boolean {
  return Boolean(cache.detail)
    || cache.files.length > 0
    || cache.commits.length > 0
    || Boolean(cache.status)
    || cache.checks.length > 0
    || cache.reviews.length > 0
    || cache.comments.length > 0
    || cache.actionRuns.length > 0
    || cache.activity.length > 0
    || cache.reviewThreads.length > 0;
}

function hasSnapshotHydrationData(snapshot: PrSnapshotHydration | null): boolean {
  return Boolean(snapshot?.detail)
    || (snapshot?.files.length ?? 0) > 0
    || (snapshot?.commits.length ?? 0) > 0
    || Boolean(snapshot?.status)
    || (snapshot?.checks.length ?? 0) > 0
    || (snapshot?.reviews.length ?? 0) > 0
    || (snapshot?.comments.length ?? 0) > 0;
}

function writeDetailPaneWarmCache(copyKey: string, prId: string, patch: PrDetailPaneWarmCachePatch): void {
  const key = detailPaneWarmCacheKey(copyKey, prId);
  const previous = readDetailPaneWarmCache(copyKey, prId);
  const next: PrDetailPaneWarmCache = {
    detail: null,
    files: [],
    commits: [],
    status: null,
    checks: [],
    reviews: [],
    comments: [],
    actionRuns: [],
    activity: [],
    reviewThreads: [],
    ...(previous ?? {}),
    ...patch,
    prId,
    cachedAt: Date.now(),
  };
  if (hasDetailPaneWarmCacheData(next)) {
    detailPaneWarmCacheByKey.set(key, next);
    while (detailPaneWarmCacheByKey.size > DETAIL_PANE_WARM_CACHE_MAX_ENTRIES) {
      let oldestKey: string | null = null;
      let oldestCachedAt = Number.POSITIVE_INFINITY;
      for (const [cachedKey, cachedEntry] of detailPaneWarmCacheByKey) {
        if (cachedEntry.cachedAt < oldestCachedAt) {
          oldestKey = cachedKey;
          oldestCachedAt = cachedEntry.cachedAt;
        }
      }
      if (!oldestKey) break;
      detailPaneWarmCacheByKey.delete(oldestKey);
    }
  } else {
    detailPaneWarmCacheByKey.delete(key);
  }
}

function isDetailTab(value: unknown): value is DetailTab {
  return value === "overview" || value === "files" || value === "checks";
}

function normalizeDetailTab(tab: DetailTab | "activity" | null | undefined): DetailTab {
  return tab === "activity" || tab == null ? "overview" : tab;
}

/**
 * The detail tab is remembered per PR only on the PRs page (`onPrsRoute`, from
 * the page's own router location), not in a chat's PR pane.
 */
function readStoredDetailTab(prId: string, onPrsRoute: boolean): DetailTab | null {
  if (!onPrsRoute) return null;
  try {
    const raw = window.localStorage.getItem(DETAIL_TAB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const value = parsed?.[prId];
    return isDetailTab(value) ? normalizeDetailTab(value) : null;
  } catch {
    return null;
  }
}

function writeStoredDetailTab(prId: string, tab: DetailTab, onPrsRoute: boolean): void {
  if (!onPrsRoute) return;
  try {
    const raw = window.localStorage.getItem(DETAIL_TAB_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    parsed[prId] = tab;
    window.localStorage.setItem(DETAIL_TAB_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // localStorage can be unavailable in private/test environments.
  }
}

export function buildCiFixPrompt(
  pr: Pick<PrWithConflicts, "githubPrNumber" | "repoOwner" | "repoName" | "headBranch">,
  excerpt: PrCheckLogExcerpt,
  /** The graph node's name, for the degraded reads that omit `jobName`. */
  fallbackJobName?: string | null,
): string {
  const logTail = excerpt.lines.slice(-80).join("\n").trim();
  const longestFence = Math.max(
    2,
    ...Array.from(logTail.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(longestFence + 1);
  const jobName = excerpt.jobName?.trim() || fallbackJobName?.trim() || `job ${excerpt.jobId}`;
  return [
    `Fix the failing CI job \`${jobName}\` on ${pr.repoOwner}/${pr.repoName} PR #${pr.githubPrNumber} (${pr.headBranch}).`,
    excerpt.failingStepName ? `Failing step: ${excerpt.failingStepName}.` : null,
    excerpt.headline ? `Failure headline: ${excerpt.headline}` : null,
    "",
    "Inspect the current lane, reproduce the failure locally when practical, make the smallest correct fix, run the relevant checks, and report what changed.",
    logTail ? `\nFailing log excerpt:\n${fence}text\n${logTail}\n${fence}` : null,
  ].filter((line): line is string => line != null).join("\n");
}

function PrDetailLoadingPill() {
  return (
    <div
      role="status"
      aria-label="Loading pull request details"
      title="Loading pull request details"
      style={{
        position: "absolute",
        top: 14,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 2,
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        height: 30,
        padding: "0 12px",
        borderRadius: 999,
        border: `1px solid ${COLORS.border}`,
        background: "color-mix(in srgb, var(--color-popup-bg) 88%, transparent)",
        boxShadow: "0 10px 30px rgba(0,0,0,0.32)",
        color: COLORS.textSecondary,
        fontFamily: SANS_FONT,
        fontSize: 12,
        pointerEvents: "none",
      }}
    >
      <CircleNotch size={14} className="animate-spin" weight="bold" style={{ color: COLORS.accent }} />
      <span>Loading PR details</span>
    </div>
  );
}

// ---- Shared activity event helpers for the overview thread ----
function stableActivityIdPart(value: string | number | null | undefined): string {
  return encodeURIComponent(String(value ?? "none"));
}

function makeUniqueActivityId(base: string, seenIds: Map<string, number>): string {
  const seen = seenIds.get(base) ?? 0;
  seenIds.set(base, seen + 1);
  return seen === 0 ? base : `${base}-${seen + 1}`;
}

function buildActivityFromLoadedDetail(
  checks: PrCheck[],
  reviews: PrReview[],
  comments: PrComment[],
): PrActivityEvent[] {
  const events: PrActivityEvent[] = [];
  const seenIds = new Map<string, number>();
  for (const comment of comments) {
    const baseId = `comment-${stableActivityIdPart(comment.id)}`;
    events.push({
      id: makeUniqueActivityId(baseId, seenIds),
      type: "comment",
      author: comment.author,
      avatarUrl: comment.authorAvatarUrl ?? null,
      body: comment.body,
      timestamp: comment.createdAt ?? "",
      metadata: {
        source: comment.source,
        path: comment.path,
        line: comment.line,
        url: comment.url,
      },
    });
  }
  for (const review of reviews) {
    const baseId = [
      "review",
      stableActivityIdPart(review.reviewer),
      stableActivityIdPart(review.submittedAt),
    ].join("-");
    events.push({
      id: makeUniqueActivityId(baseId, seenIds),
      type: "review",
      author: review.reviewer,
      avatarUrl: review.reviewerAvatarUrl ?? null,
      body: review.body,
      timestamp: review.submittedAt ?? "",
      metadata: { state: review.state },
    });
  }
  for (const check of checks) {
    const baseId = [
      "ci",
      stableActivityIdPart(check.name),
      stableActivityIdPart(check.detailsUrl),
      stableActivityIdPart(check.startedAt),
    ].join("-");
    events.push({
      id: makeUniqueActivityId(baseId, seenIds),
      type: "ci_run",
      author: "github-actions",
      avatarUrl: null,
      body: `${check.name}: ${check.conclusion ?? check.status}`,
      timestamp: check.startedAt ?? check.completedAt ?? "",
      metadata: {
        status: check.status,
        conclusion: check.conclusion,
        detailsUrl: check.detailsUrl,
      },
    });
  }
  return events.sort((a, b) => Date.parse(b.timestamp || "0") - Date.parse(a.timestamp || "0"));
}

const FILE_STATUS_COLORS: Record<string, string> = {
  added: COLORS.success,
  removed: COLORS.danger,
  modified: COLORS.warning,
  renamed: COLORS.info,
};

function fileStatusColor(status: string): string {
  return FILE_STATUS_COLORS[status] ?? COLORS.textSecondary;
}

const FILE_STATUS_LABELS: Record<string, string> = {
  added: "A",
  removed: "D",
  modified: "M",
  renamed: "R",
  copied: "C",
};

function fileStatusLabel(status: string): string {
  return FILE_STATUS_LABELS[status] ?? "?";
}

// ---- Props ----
type PrDetailPaneProps = {
  pr: PrWithConflicts;
  status: PrStatus | null;
  checks: PrCheck[];
  reviews: PrReview[];
  comments: PrComment[];
  snapshotHydration?: PrSnapshotHydration | null;
  snapshotHydrationOwnedByContext?: boolean;
  liveDetailReady?: boolean;
  detailBusy: boolean;
  lanes: LaneSummary[];
  mergeMethod: MergeMethod;
  onRefresh: (args?: { prId?: string; prIds?: string[] }) => Promise<void>;
  onNavigate: (path: string) => void;
  initialDetailTab?: DetailTab | null;
  onDetailTabChange?: (tab: DetailTab) => void;
  /**
   * When set, the PR is NOT mapped to an ADE lane. The pane routes all detail
   * fetches through the coordinate-based endpoints (which never require a DB
   * row) and shows a create/map affordance instead of lane-dependent controls.
   */
  githubCoords?: PrGithubCoords | null;
  unmapped?: boolean;
  /** The route has coordinates but GitHub has not resolved the row yet. */
  provisional?: boolean;
  /**
   * Create-lane / map-to-lane controls surfaced as an in-pane banner when the
   * PR is unmapped. Provided by GitHubTab so this pane stays presentational.
   */
  unmappedAffordance?: UnmappedAffordance | null;
  /**
   * Set when this PR's lane (and its PR row) lives on another machine. Every
   * call the pane and its menus make goes to that machine with this pin, and
   * the lane opens there. Null/absent = the tab's machine, unpinned.
   */
  runtime?: PrDetailRuntime | null;
  /** The lane's machine chip; null on a one-machine project. */
  laneMachineChip?: MachineChipModel | null;
  /**
   * Merge is refused with this reason. Set when the lane's owner machine is
   * offline: a merge from here would skip that machine's lane bookkeeping.
   * GitHub-only actions (comment, labels, reviewers, review) stay available.
   */
  mergeBlockedReason?: string | null;
  /** The chat's other pull requests; the header shows a switcher when set. */
  prSwitcher?: PrSwitcher | null;
  /**
   * Whether the Merge card opens by itself on a new PR. On in the PRs tab; a
   * chat's PR view passes false so the card only opens from its bubble.
   */
  autoOpenMergeCard?: boolean;
};

export type PrDetailRuntime = {
  pin: OpenProjectBinding;
  machineName: string;
  /** Opens the lane on its own machine. */
  onOpenLane: () => void;
};

export type { UnmappedAffordance };

/**
 * The PR's detail. Every call goes to `runtime.pin` (the lane owner's machine,
 * for a PR that lives on another machine), else the machine of the PR list
 * around it. With neither online it says so and calls nothing.
 */
export function PrDetailPane(props: PrDetailPaneProps) {
  const contextPin = usePrRuntimePin();
  const runtimePin = props.runtime?.pin ?? contextPin;
  if (!runtimePin) {
    return (
      <div
        data-testid="pr-detail-no-computer"
        className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-sm text-muted-fg"
      >
        <span>No computer with this project is online.</span>
        <span className="text-xs">The pull request shows again when one connects.</span>
      </div>
    );
  }
  return <PrDetailPaneOnMachine {...props} runtimePin={runtimePin} />;
}

function PrDetailPaneOnMachine({
  runtimePin,
  pr,
  status: liveStatus,
  checks: liveChecks,
  reviews: liveReviews,
  comments: liveComments,
  snapshotHydration = null,
  snapshotHydrationOwnedByContext: _snapshotHydrationOwnedByContext = false,
  liveDetailReady = false,
  detailBusy,
  lanes,
  mergeMethod,
  onRefresh,
  onNavigate: _onNavigate,
  initialDetailTab,
  onDetailTabChange,
  githubCoords = null,
  unmapped = false,
  provisional = false,
  unmappedAffordance = null,
  runtime = null,
  laneMachineChip = null,
  mergeBlockedReason = null,
  prSwitcher = null,
  autoOpenMergeCard = true,
}: PrDetailPaneProps & { runtimePin: OpenProjectBinding }) {
  // The machine every call below targets: the lane owner's when the PR lives on
  // another machine (`runtime`), else the machine of the surrounding PR list
  // (the repository reader, from `PrsProvider`).
  const foreignRuntimePin = runtime?.pin ?? null;
  const onPin = React.useMemo((): [OpenProjectBinding] => [runtimePin], [runtimePin]);
  // Chat hand-offs keep the lane's machine: a foreign chat is focused with its
  // binding and a new chat starts as a draft on the owner machine.
  const chatHandoff = usePrChatHandoff(runtimePin);
  const {
    detailReviewThreads: ctxReviewThreads,
    detailDeployments,
    detailLiveDataPrId: ctxDetailPrId,
    viewerLogin,
    writeViewerLogin,
    isGithubPollStoodDown,
    noteGithubReadFailure,
    noteGithubReadSuccess,
    githubPollPeriodFor,
    githubPollGeneration,
    markPrTerminalLocally,
    clearPrTerminalLocally,
  } = usePrs();
  const routeLocation = useLocation();
  const onPrsRoute = routeLocation.pathname === "/prs";
  const initialSnapshotHydration = snapshotHydration?.prId === pr.id ? snapshotHydration : null;
  const initialPaneWarmCache = readDetailPaneWarmCache(runtimePin.key, pr.id);
  const [activeTab, setActiveTabState] = React.useState<DetailTab>(
    () => normalizeDetailTab(initialDetailTab ?? readStoredDetailTab(pr.id, onPrsRoute)),
  );
  // Bumped by the `g k` chord so the CI tab knows to open its checks palette.
  const [checksPaletteRequest, setChecksPaletteRequest] = React.useState(0);
  const [canEditDescription, setCanEditDescription] = React.useState(false);
  const [detail, setDetail] = React.useState<PrDetail | null>(() => initialSnapshotHydration?.detail ?? initialPaneWarmCache?.detail ?? null);
  const [files, setFiles] = React.useState<PrFile[]>(() => initialSnapshotHydration?.files ?? initialPaneWarmCache?.files ?? []);
  const changeSummary = React.useMemo(() => (files.length > 0 ? summarizePrChangeKinds(files) : null), [files]);
  const changeSplitKey = prChangeSplitKey(pr);
  const [commits, setCommits] = React.useState<PrCommit[]>(() => initialSnapshotHydration?.commits ?? initialPaneWarmCache?.commits ?? []);
  const [snapshotStatus, setSnapshotStatus] = React.useState<PrStatus | null>(() => initialSnapshotHydration?.status ?? initialPaneWarmCache?.status ?? null);
  // Latest direct mergeability re-poll for the selected PR. Used to resolve the
  // "Checking mergeability…" spinner promptly for BOTH mapped (live-backed) and
  // unmapped PRs — it only overrides while the base status is still computing,
  // so it never shadows a fresher live status once GitHub settles.
  const [polledStatus, setPolledStatus] = React.useState<PrStatus | null>(null);
  const [snapshotChecks, setSnapshotChecks] = React.useState<PrCheck[]>(() => initialSnapshotHydration?.checks ?? initialPaneWarmCache?.checks ?? []);
  // Latest result of this pane's own `getChecks` poll. Cleared whenever the
  // context hands down a new live `checks` array, so context always wins and
  // this only fills the gaps between context refreshes.
  const [polledChecks, setPolledChecks] = React.useState<PrCheck[] | null>(null);
  const [snapshotReviews, setSnapshotReviews] = React.useState<PrReview[]>(() => initialSnapshotHydration?.reviews ?? initialPaneWarmCache?.reviews ?? []);
  const [snapshotComments, setSnapshotComments] = React.useState<PrComment[]>(() => initialSnapshotHydration?.comments ?? initialPaneWarmCache?.comments ?? []);
  const [actionRuns, setActionRuns] = React.useState<PrActionRun[]>(() => initialPaneWarmCache?.actionRuns ?? []);
  const [activity, setActivity] = React.useState<PrActivityEvent[]>(() => initialPaneWarmCache?.activity ?? []);
  const [reviewThreads, setReviewThreads] = React.useState<PrReviewThread[]>(() => initialPaneWarmCache?.reviewThreads ?? []);
  const [detailLoading, setDetailLoading] = React.useState(
    () => !(hasSnapshotHydrationData(initialSnapshotHydration) || Boolean(initialPaneWarmCache && hasDetailPaneWarmCacheData(initialPaneWarmCache))),
  );
  const timelineRailsRef = React.useRef<PrDetailTimelineRailsRef | null>(null);
  const hasSnapshotDetail =
    snapshotStatus !== null
    || snapshotChecks.length > 0
    || snapshotReviews.length > 0
    || snapshotComments.length > 0;
  const hasVisibleDetailData =
    Boolean(detail)
    || files.length > 0
    || commits.length > 0
    || hasSnapshotDetail
    || actionRuns.length > 0
    || activity.length > 0
    || reviewThreads.length > 0;
  const hasVisibleDetailDataRef = React.useRef(hasVisibleDetailData);
  React.useEffect(() => {
    hasVisibleDetailDataRef.current = hasVisibleDetailData;
  }, [hasVisibleDetailData]);
  const baseStatus = liveDetailReady ? liveStatus : (hasSnapshotDetail ? snapshotStatus : liveStatus);
  // While the base (live/snapshot) status still reports GitHub computing
  // mergeability, prefer the latest direct re-poll result for this PR.
  const status = polledStatus && baseStatus?.mergeabilityComputing ? polledStatus : baseStatus;
  const baseChecks = liveDetailReady ? liveChecks : (hasSnapshotDetail ? snapshotChecks : liveChecks);
  const checks = polledChecks ?? baseChecks;
  React.useEffect(() => {
    setPolledChecks(null);
  }, [liveChecks, pr.id]);
  const reviews = liveDetailReady ? liveReviews : (hasSnapshotDetail ? snapshotReviews : liveReviews);
  const comments = liveDetailReady ? liveComments : (hasSnapshotDetail ? snapshotComments : liveComments);

  // One unified check set for the tab header, the CI rollup, and the adaptive
  // refresh cadence below.
  const headerChecks = React.useMemo(() => buildUnifiedChecks(checks, actionRuns), [checks, actionRuns]);
  // Prefer the live status when we have it; fall back to the row. Both carry
  // the canonical rollup, which per-check bucket counts cannot see.
  const checksStatusForHeader = status?.checksStatus ?? pr.checksStatus;
  const checksTerminal = React.useMemo(
    // An empty result is not terminal: a workflow may not have created its
    // first check run yet. Keep the checks-tab poll alive until at least one
    // check exists and every one of them has settled.
    () => headerChecks.length > 0 && isPipelineTerminal(summarizePipelineStates(headerChecks)),
    [headerChecks],
  );

  const setActiveTab = React.useCallback((tab: DetailTab) => {
    setActiveTabState(tab);
    writeStoredDetailTab(pr.id, tab, onPrsRoute);
    onDetailTabChange?.(tab);
  }, [onDetailTabChange, onPrsRoute, pr.id]);

  const handleOpenChecksTab = React.useCallback(() => {
    setActiveTab("checks");
  }, [setActiveTab]);

  React.useEffect(() => {
    const next = normalizeDetailTab(initialDetailTab ?? readStoredDetailTab(pr.id, onPrsRoute));
    setActiveTabState(next);
    if (initialDetailTab) {
      writeStoredDetailTab(pr.id, normalizeDetailTab(initialDetailTab), onPrsRoute);
    }
  }, [initialDetailTab, onPrsRoute, pr.id]);

  const deepLinkState = React.useMemo(() => {
    try {
      // This page's own location (a hash route in the packaged app), never the window's.
      const parsed = parsePrsRouteState({ search: routeLocation.search, hash: routeLocation.hash });
      return { eventId: parsed.eventId, threadId: parsed.threadId, commitSha: parsed.commitSha };
    } catch {
      return { eventId: null, threadId: null, commitSha: null };
    }
  }, [pr.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const reviewThreadsForTimeline = React.useMemo(
    () => (ctxDetailPrId === pr.id && (ctxReviewThreads?.length ?? 0) > 0 ? ctxReviewThreads! : reviewThreads),
    [ctxDetailPrId, ctxReviewThreads, pr.id, reviewThreads],
  );
  React.useEffect(() => {
    if (ctxDetailPrId === pr.id && (ctxReviewThreads?.length ?? 0) > 0) {
      setReviewThreads(ctxReviewThreads);
      writeDetailPaneWarmCache(runtimePin.key, pr.id, { reviewThreads: ctxReviewThreads ?? [] });
    }
  }, [ctxDetailPrId, ctxReviewThreads, pr.id, runtimePin.key]);
  const deploymentsForTimeline = React.useMemo(
    () => (ctxDetailPrId === pr.id ? detailDeployments : []),
    [ctxDetailPrId, detailDeployments, pr.id],
  );
  // A page parked behind another project (or under CTO) keeps this pane
  // mounted; it must not poll while nobody sees it.
  const pageShown = useProjectPageShown();
  // Page-level keyboard shortcuts scoped to the Timeline+Rails overview, only
  // while the page is on screen (`usePageKeydown`). The `g` chord is kept
  // across key presses here.
  const chordRef = React.useRef({ key: "", at: 0 });
  usePageKeydown((event) => {
    const CHORD_WINDOW_MS = 800;
    const chordPalettes: Record<string, PaletteKind> = { c: "commit", t: "thread", f: "file" };
    const chord = chordRef.current;
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const now = Date.now();
    const inChord = chord.key === "g" && now - chord.at < CHORD_WINDOW_MS;

    // `g k` works from any detail tab: it routes to CI / Checks and opens the
    // checks palette there. Once the checks tab is mounted it owns the chord.
    if (inChord && event.key === "k" && activeTab !== "checks") {
      event.preventDefault();
      chordRef.current = { key: "", at: 0 };
      setActiveTab("checks");
      setChecksPaletteRequest((n) => n + 1);
      return;
    }

    if (activeTab !== "overview") {
      chordRef.current = event.key === "g" ? { key: "g", at: now } : { key: "", at: chord.at };
      return;
    }

    const rails = timelineRailsRef.current;
    if (!rails) return;

    if (inChord) {
      const palette = chordPalettes[event.key];
      if (palette) {
        event.preventDefault();
        rails.openPalette(palette);
      }
      chordRef.current = { key: "", at: 0 };
      return;
    }

    if (event.key === "g") {
      chordRef.current = { key: "g", at: now };
      return;
    }

    if (event.key === "[") {
      event.preventDefault();
      rails.prevUnresolvedThread();
    } else if (event.key === "]") {
      event.preventDefault();
      rails.nextUnresolvedThread();
    }
  });
  // Action states
  const [actionBusy, setActionBusy] = React.useState(false);

  const [actionError, setActionError] = React.useState<{ message: string; kind: NoticeKind } | null>(null);
  const [actionResult, setActionResult] = React.useState<LandResult | null>(null);
  // The merge that produced `actionResult`, so a merge refused for a moved
  // head can be sent again against the new head in one click.
  const [lastMergeRequest, setLastMergeRequest] = React.useState<MergeRequest | null>(null);
  // A stack merge that answered "still merging" finishes in the background.
  // When the PR shows as merged, the banner says so instead of spinning on.
  React.useEffect(() => {
    if (pr.state !== "merged") return;
    setActionResult((current) => (
      current && !current.success && (current.mergeStatus === "pending" || current.mergeStatus === "enqueued")
        ? { ...current, success: true, mergeStatus: "merged", error: null }
        : current
    ));
  }, [pr.state]);
  const [commentDraft, setCommentDraft] = React.useState("");
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState("");
  const [manageLaneOpen, setManageLaneOpen] = React.useState(false);
  const [expandedFile, setExpandedFile] = React.useState<string | null>(null);
  const detailLoadSeqRef = React.useRef(0);
  const detailStatusRefreshKeyRef = React.useRef<string | null>(null);
  const snapshotHydrationRef = React.useRef<PrSnapshotHydration | null>(snapshotHydration);
  const snapshotPrefillPendingRef = React.useRef(false);
  const visibleActivityCountRef = React.useRef(0);
  const activityFetchKeyRef = React.useRef<string | null>(null);
  const liveDetailLoadedForPrRef = React.useRef<string | null>(null);
  const liveFilesLoadedForPrRef = React.useRef<string | null>(null);
  const liveCommitsLoadedForPrRef = React.useRef<string | null>(null);
  const liveStatusLoadedForPrRef = React.useRef<string | null>(null);
  const liveChecksLoadedForPrRef = React.useRef<string | null>(null);
  const liveReviewsLoadedForPrRef = React.useRef<string | null>(null);
  const liveCommentsLoadedForPrRef = React.useRef<string | null>(null);

  // Another machine's PR belongs to the account. A sign-out or a change of
  // account drops what the pane holds of it, and its reads run again
  // (`accountReadEpoch` moves); an answer read under the previous account is
  // neither kept nor shown. This computer's own copy stays as it is.
  const accountReadEpoch = useAccountOwnedReadEpoch(runtimePin.key);
  // The account this pane reads under now. Its writes below keep an answer
  // only while it still is, which also covers a reply that lands between
  // the change and the re-render that cancels its read.
  const paneAccount = React.useMemo(() => accountReadStamp(), [accountReadEpoch]); // eslint-disable-line react-hooks/exhaustive-deps
  const updateDetailPaneWarmCache = React.useCallback((patch: PrDetailPaneWarmCachePatch) => {
    if (!isReadStillOwned(runtimePin.key, paneAccount)) return;
    writeDetailPaneWarmCache(runtimePin.key, pr.id, patch);
  }, [paneAccount, pr.id, runtimePin.key]);

  const handleFixInChat = React.useCallback(async (
    excerpt: PrCheckLogExcerpt,
    fallbackJobName?: string | null,
  ) => {
    if (!pr.laneId) return;
    const prompt = buildCiFixPrompt(pr, excerpt, fallbackJobName);
    try {
      const session = newestWorkChat(
        await window.ade.agentChat.list({ laneId: pr.laneId, includeArchived: false }, ...onPin),
      );
      chatHandoff({ laneId: pr.laneId, sessionId: session?.sessionId ?? null, prompt });
    } catch (error) {
      setActionError({ message: extractError(error), kind: "failure" });
    }
  }, [chatHandoff, onPin, pr]);

  const applyDetailPaneWarmCache = React.useCallback((cached: PrDetailPaneWarmCache) => {
    if (cached.detail) {
      liveDetailLoadedForPrRef.current = cached.prId;
    }
    if (cached.files.length > 0) {
      liveFilesLoadedForPrRef.current = cached.prId;
    }
    if (cached.commits.length > 0) {
      liveCommitsLoadedForPrRef.current = cached.prId;
    }
    setDetail(cached.detail);
    setFiles(cached.files);
    setCommits(cached.commits);
    setSnapshotStatus(cached.status);
    setSnapshotChecks(cached.checks);
    setSnapshotReviews(cached.reviews);
    setSnapshotComments(cached.comments);
    setActionRuns(cached.actionRuns);
    setActivity(cached.activity);
    setReviewThreads(cached.reviewThreads);
  }, []);

  const applySnapshotHydration = React.useCallback((cachedSnapshot: PrSnapshotHydration) => {
    const cachePatch: PrDetailPaneWarmCachePatch = {};
    if (liveStatusLoadedForPrRef.current !== cachedSnapshot.prId) {
      setSnapshotStatus(cachedSnapshot.status);
      cachePatch.status = cachedSnapshot.status;
    }
    if (liveChecksLoadedForPrRef.current !== cachedSnapshot.prId) {
      setSnapshotChecks(cachedSnapshot.checks);
      cachePatch.checks = cachedSnapshot.checks;
    }
    if (liveReviewsLoadedForPrRef.current !== cachedSnapshot.prId) {
      setSnapshotReviews(cachedSnapshot.reviews);
      cachePatch.reviews = cachedSnapshot.reviews;
    }
    if (liveCommentsLoadedForPrRef.current !== cachedSnapshot.prId) {
      setSnapshotComments(cachedSnapshot.comments);
      cachePatch.comments = cachedSnapshot.comments;
    }
    if (liveDetailLoadedForPrRef.current !== cachedSnapshot.prId) {
      setDetail(cachedSnapshot.detail);
      cachePatch.detail = cachedSnapshot.detail;
    }
    if (liveFilesLoadedForPrRef.current !== cachedSnapshot.prId) {
      setFiles(cachedSnapshot.files);
      cachePatch.files = cachedSnapshot.files;
    }
    if (liveCommitsLoadedForPrRef.current !== cachedSnapshot.prId) {
      setCommits(cachedSnapshot.commits);
      cachePatch.commits = cachedSnapshot.commits;
    }
    if (Object.keys(cachePatch).length > 0) {
      writeDetailPaneWarmCache(runtimePin.key, cachedSnapshot.prId, cachePatch);
    }
  }, [runtimePin.key]);

  React.useEffect(() => {
    snapshotHydrationRef.current = snapshotHydration;
    if (snapshotHydration?.prId === pr.id) {
      applySnapshotHydration(snapshotHydration);
    }
  }, [applySnapshotHydration, pr.id, snapshotHydration]);

  // For unmapped PRs there is no DB row, so every detail fetch must route
  // through the coordinate-based endpoints. A ref keeps the coords stable across
  // renders so the per-PR fetch helpers below don't churn their identity.
  const isUnmapped = unmapped && Boolean(githubCoords);
  const coordsRef = React.useRef<PrGithubCoords | null>(githubCoords);
  coordsRef.current = githubCoords;
  const knownHeadShaRef = React.useRef<{ prId: string; headSha: string } | null>(null);

  // Each helper picks the row-based call for mapped PRs and the coordinate-based
  // call for unmapped PRs. Identity is stable (deps: pr.id, isUnmapped).
  const fetchDetail = React.useCallback((): Promise<PrDetail> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getDetailByGithub(coordsRef.current, ...onPin)
      : window.ade.prs.getDetail(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);
  const fetchFiles = React.useCallback((): Promise<PrFile[]> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getFilesByGithub(coordsRef.current, ...onPin)
      : window.ade.prs.getFiles(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);
  const fetchCommits = React.useCallback((): Promise<PrCommit[]> => {
    if (isUnmapped && coordsRef.current) return window.ade.prs.getCommitsByGithub(coordsRef.current, ...onPin);
    return typeof window.ade.prs.getCommits === "function" ? window.ade.prs.getCommits(pr.id, ...onPin) : Promise.resolve([]);
  }, [isUnmapped, onPin, pr.id]);
  const fetchActionRuns = React.useCallback((knownHeadSha?: string | null): Promise<PrActionRun[]> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getActionRunsByGithub(
          knownHeadSha ? { ...coordsRef.current, headSha: knownHeadSha } : coordsRef.current,
          ...onPin,
        )
      : window.ade.prs.getActionRuns(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);
  const fetchActivity = React.useCallback((): Promise<PrActivityEvent[]> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getActivityByGithub(coordsRef.current, ...onPin)
      : window.ade.prs.getActivity(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);
  const fetchReviewThreadsApi = React.useCallback((): Promise<PrReviewThread[]> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getReviewThreadsByGithub(coordsRef.current, ...onPin)
      : window.ade.prs.getReviewThreads(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);
  const fetchChecks = React.useCallback((): Promise<PrCheck[]> =>
    isUnmapped && coordsRef.current
      ? window.ade.prs.getChecksByGithub(coordsRef.current, ...onPin)
      : window.ade.prs.getChecks(pr.id, ...onPin),
  [isUnmapped, onPin, pr.id]);

  /** Reads the PR's detail; resolves with GitHub's refusal when one of the reads met one. */
  const loadDetail = React.useCallback(async (
    options: { hydrateSnapshot?: boolean; forceLive?: boolean; showLoading?: boolean } = {},
  ): Promise<GitHubReadNotice | null> => {
    const requestId = ++detailLoadSeqRef.current;
    // Another machine's answers are the account's: kept and shown only while
    // the account this read started under is still the one signed in.
    const copyKey = runtimePin.key;
    const account = accountReadStamp();
    let refusal: GitHubReadNotice | null = null;
    setDetailLoading(options.showLoading ?? !hasVisibleDetailDataRef.current);
    try {
      let snapshotHydratePromise: Promise<unknown> = Promise.resolve();
      if (options.hydrateSnapshot && !options.forceLive) {
        const contextSnapshot = snapshotHydrationRef.current?.prId === pr.id ? snapshotHydrationRef.current : null;
        const applyIfStillCurrent = (cachedSnapshot: typeof contextSnapshot) => {
          if (!cachedSnapshot || requestId !== detailLoadSeqRef.current || !isReadStillOwned(copyKey, account)) return;
          applySnapshotHydration(cachedSnapshot);
          // The list rows read this PR's split from here instead of GitHub.
          notePrChangeFiles(changeSplitKey, cachedSnapshot.files);
          if (hasSnapshotHydrationData(cachedSnapshot)) {
            hasVisibleDetailDataRef.current = true;
            setDetailLoading(false);
          }
        };
        if (contextSnapshot) {
          applyIfStillCurrent(contextSnapshot);
        } else if (typeof window.ade.prs.listSnapshots === "function") {
          // Run snapshot prefill in parallel with the live reads so live PR
          // fetches never stall behind a sequential `listSnapshots` IPC hop.
          snapshotHydratePromise = window.ade.prs.listSnapshots({ prId: pr.id }, ...onPin)
            .then((snapshots) => applyIfStillCurrent(snapshots[0] ?? null))
            .catch(() => undefined);
        }
      }
      // What a read returns is kept for the PR whatever happens to this pane:
      // another pane may be waiting on this load (`prDetailLiveLoad.ts`), and
      // shows what it kept. Only showing it is for the pane that asked last.
      const keepThenApplyIfCurrent = <T,>(
        keep: (value: T) => PrDetailPaneWarmCachePatch | null,
        apply: (value: T) => void,
      ) => (value: T) => {
        if (!isReadStillOwned(copyKey, account)) return value;
        const patch = keep(value);
        if (patch) writeDetailPaneWarmCache(copyKey, pr.id, patch);
        if (requestId === detailLoadSeqRef.current) apply(value);
        return value;
      };
      // A failed read keeps what the pane shows; a GitHub refusal is also
      // reported to the caller, so an explicit Refresh can say it is stale.
      const keepOnFailure = <T,>(fallback: T) => (error: unknown): T => {
        const notice = formatGitHubSnapshotError(error);
        if (notice.kind === "rate_limited") refusal ??= notice;
        return fallback;
      };
      const detailPromise = fetchDetail()
        .then(keepThenApplyIfCurrent((value) => ({ detail: value }), (value) => {
          liveDetailLoadedForPrRef.current = pr.id;
          setDetail(value);
        }))
        .catch(keepOnFailure(null));
      const filesPromise = fetchFiles()
        .then(keepThenApplyIfCurrent((value) => ({ files: value }), (value) => {
          liveFilesLoadedForPrRef.current = pr.id;
          setFiles(value);
          notePrChangeFiles(changeSplitKey, value);
        }))
        .catch(keepOnFailure([]));
      const commitsPromise = fetchCommits()
        .then(keepThenApplyIfCurrent((value) => ({ commits: value }), (value) => {
          liveCommitsLoadedForPrRef.current = pr.id;
          setCommits(value);
        }))
        .catch(keepOnFailure([]));
      const knownHeadSha = !options.forceLive
        ? (snapshotHydrationRef.current?.prId === pr.id ? snapshotHydrationRef.current.status?.headSha : null)
          ?? readDetailPaneWarmCache(runtimePin.key, pr.id)?.status?.headSha
          ?? (knownHeadShaRef.current?.prId === pr.id ? knownHeadShaRef.current.headSha : null)
          ?? null
        : null;
      let liveActionRunsSuperseded = false;
      const actionRunsPromise = fetchActionRuns(knownHeadSha)
        .then((value) => {
          if (liveActionRunsSuperseded) return;
          keepThenApplyIfCurrent(
            (runs: PrActionRun[]) => ({ actionRuns: runs }),
            (runs: PrActionRun[]) => { setActionRuns(runs); },
          )(value);
        })
        .catch(keepOnFailure([]));
      let refreshedActionRunsPromise: Promise<unknown> = Promise.resolve(null);
      // Unmapped GitHub-tab PRs have no DB row and no PrsContext live status, so
      // fetch the live merge box by coords and feed it into snapshotStatus (which
      // `status` falls back to). Mapped PRs get their live status from PrsContext.
      const statusPromise = (isUnmapped && coordsRef.current && typeof window.ade.prs.getStatusByGithub === "function")
        ? window.ade.prs.getStatusByGithub(coordsRef.current, ...onPin)
            .then(keepThenApplyIfCurrent((value) => (value ? { status: value } : null), (value) => {
              if (value) {
                liveStatusLoadedForPrRef.current = pr.id;
                if (value.headSha) knownHeadShaRef.current = { prId: pr.id, headSha: value.headSha };
                setSnapshotStatus(value);
                // If the cached/snapshot headSha was stale (a new commit was pushed),
                // immediately re-fetch action runs for the live headSha and ignore
                // any late arrival from the stale request.
                if (knownHeadSha && value.headSha && value.headSha !== knownHeadSha) {
                  liveActionRunsSuperseded = true;
                  refreshedActionRunsPromise = fetchActionRuns(value.headSha)
                    .then(keepThenApplyIfCurrent((runs) => ({ actionRuns: runs }), (runs) => {
                      setActionRuns(runs);
                    }))
                    .catch(keepOnFailure([]));
                }
              }
            }))
            .catch(keepOnFailure(null))
        : foreignRuntimePin && runtimePin
          // Another machine's PR has no PrsContext live data here: its owner
          // answers status, checks, reviews and comments directly.
          ? Promise.allSettled([
              window.ade.prs.getStatus(pr.id, runtimePin).then(keepThenApplyIfCurrent(
                (value) => (value ? { status: value } : null),
                (value) => {
                  if (value) {
                    liveStatusLoadedForPrRef.current = pr.id;
                    if (value.headSha) knownHeadShaRef.current = { prId: pr.id, headSha: value.headSha };
                    setSnapshotStatus(value);
                  }
                },
              )),
              window.ade.prs.getChecks(pr.id, runtimePin).then(keepThenApplyIfCurrent(
                (value) => ({ checks: value }),
                (value) => {
                  liveChecksLoadedForPrRef.current = pr.id;
                  setSnapshotChecks(value);
                },
              )),
              window.ade.prs.getReviews(pr.id, runtimePin).then(keepThenApplyIfCurrent(
                (value) => ({ reviews: value }),
                (value) => {
                  liveReviewsLoadedForPrRef.current = pr.id;
                  setSnapshotReviews(value);
                },
              )),
              window.ade.prs.getComments(pr.id, runtimePin).then(keepThenApplyIfCurrent(
                (value) => ({ comments: value }),
                (value) => {
                  liveCommentsLoadedForPrRef.current = pr.id;
                  setSnapshotComments(value);
                },
              )),
            ])
          : Promise.resolve(null);
      await Promise.allSettled([snapshotHydratePromise, detailPromise, filesPromise, commitsPromise, actionRunsPromise, statusPromise]);
      await refreshedActionRunsPromise;
    } catch {
      // silently fail - basic data still available from context
    } finally {
      if (requestId === detailLoadSeqRef.current) {
        snapshotPrefillPendingRef.current = false;
        setDetailLoading(false);
      }
    }
    return refusal;
  }, [applySnapshotHydration, changeSplitKey, fetchActionRuns, fetchCommits, fetchDetail, fetchFiles, foreignRuntimePin, isUnmapped, onPin, pr.id, runtimePin]);

  const refreshReviewThreads = React.useCallback(async () => {
    const requestId = detailLoadSeqRef.current;
    const copyKey = runtimePin.key;
    const account = accountReadStamp();
    const threads = await fetchReviewThreadsApi().catch(() => null);
    if (!threads) return threads;
    if (!isReadStillOwned(copyKey, account)) return null;
    // Kept for the PR even when this pane moved on (see `loadDetail`).
    writeDetailPaneWarmCache(copyKey, pr.id, { reviewThreads: threads });
    if (requestId === detailLoadSeqRef.current) setReviewThreads(threads);
    return threads;
  }, [fetchReviewThreadsApi, pr.id, runtimePin.key]);

  // Show the new PR's cached detail at once on PR change.
  React.useEffect(() => {
    setActionError(null);
    setActionResult(null);
    setEditingTitle(false);
    setActivity([]);
    activityFetchKeyRef.current = null;
    liveDetailLoadedForPrRef.current = null;
    liveFilesLoadedForPrRef.current = null;
    liveCommitsLoadedForPrRef.current = null;
    liveStatusLoadedForPrRef.current = null;
    liveChecksLoadedForPrRef.current = null;
    liveReviewsLoadedForPrRef.current = null;
    liveCommentsLoadedForPrRef.current = null;
    knownHeadShaRef.current = null;
    setPolledStatus(null); // transient re-poll value is per-PR
    const contextSnapshot = snapshotHydrationRef.current?.prId === pr.id ? snapshotHydrationRef.current : null;
    const paneWarmCache = readDetailPaneWarmCache(runtimePin.key, pr.id);
    const hasPrefill = hasSnapshotHydrationData(contextSnapshot) || Boolean(paneWarmCache && hasDetailPaneWarmCacheData(paneWarmCache));
    hasVisibleDetailDataRef.current = hasPrefill;
    setDetailLoading(!hasPrefill);
    if (paneWarmCache) {
      applyDetailPaneWarmCache(paneWarmCache);
    }
    if (contextSnapshot) {
      applySnapshotHydration(contextSnapshot);
    } else if (!paneWarmCache) {
      setDetail(null);
      setFiles([]);
      setCommits([]);
      setSnapshotStatus(null);
      setSnapshotChecks([]);
      setSnapshotReviews([]);
      setSnapshotComments([]);
    }
    if (!paneWarmCache) {
      setActionRuns([]);
      setReviewThreads([]);
    }

    snapshotPrefillPendingRef.current = true;
    return () => {
      detailLoadSeqRef.current += 1;
    };
  }, [applyDetailPaneWarmCache, applySnapshotHydration, pr.id]);

  // Read it live: on PR or machine change, and on a show the page's read gate
  // says is due (`pageReadGate.tsx`); a parked page reads nothing until then.
  // The same PR read through the same machine moments ago, or still being
  // read, answers this pane from what that read kept. A Refresh and a
  // `prs-updated` change go through `forceLive` below instead.
  const liveKey = prDetailLiveLoadKey(runtimePin.key, pr);
  // A sign-out or a change of account: nothing read through another machine
  // under the previous account stays on screen, and the read below runs again.
  useOnAccountOwnedDrop(runtimePin.key, () => {
    hasVisibleDetailDataRef.current = false;
    liveDetailLoadedForPrRef.current = null;
    liveFilesLoadedForPrRef.current = null;
    liveCommitsLoadedForPrRef.current = null;
    activityFetchKeyRef.current = null;
    setDetail(null);
    setFiles([]);
    setCommits([]);
    setSnapshotStatus(null);
    setSnapshotChecks([]);
    setSnapshotReviews([]);
    setSnapshotComments([]);
    setActionRuns([]);
    setActivity([]);
    setReviewThreads([]);
    setPolledStatus(null);
    setPolledChecks(null);
  });
  useGatedReadEffect((read) => {
    let cancelled = false;
    const startLiveLoad = () => {
      // Parked before a read again: the next show runs this one again.
      if (cancelled || !read.stillShown()) return;
      const warm = readDetailPaneWarmCache(runtimePin.key, pr.id);
      if (!warm || !hasDetailPaneWarmCacheData(warm)) forgetPrDetailLive(liveKey);
      void readPrDetailLive(liveKey, async () => {
        await Promise.allSettled([
          loadDetail({ hydrateSnapshot: true }),
          refreshReviewThreads(),
        ]);
      }).then((how) => {
        if (cancelled || how === "loaded") return;
        const kept = readDetailPaneWarmCache(runtimePin.key, pr.id);
        if (kept && hasDetailPaneWarmCacheData(kept)) {
          applyDetailPaneWarmCache(kept);
          snapshotPrefillPendingRef.current = false;
          setDetailLoading(false);
          return;
        }
        // The read it joined kept nothing (its pane went away first): read for this one.
        forgetPrDetailLive(liveKey);
        startLiveLoad();
      });
    };
    startLiveLoad();
    return () => {
      cancelled = true;
    };
  }, [liveKey, accountReadEpoch]);

  // The PR's row changed (checks, reviews, an update): read it again. Parked,
  // the read stands down and runs on the next show (`pageReadGate.tsx`).
  useGatedReadEffect(() => {
    const key = [
      pr.id,
      pr.checksStatus ?? "",
      pr.reviewStatus ?? "",
      pr.updatedAt ?? "",
    ].join("|");
    const prev = detailStatusRefreshKeyRef.current;
    if (!prev || !prev.startsWith(`${pr.id}|`)) {
      detailStatusRefreshKeyRef.current = key;
      return;
    }
    if (prev === key) return;
    detailStatusRefreshKeyRef.current = key;
    void loadDetail({ forceLive: true });
    void refreshReviewThreads();
  }, [pr.checksStatus, pr.id, pr.reviewStatus, pr.updatedAt]);

  const derivedActivity = React.useMemo(
    () => buildActivityFromLoadedDetail(checks, reviews, comments),
    [checks, comments, reviews],
  );
  const visibleActivity = activity.length > 0 ? activity : derivedActivity;

  React.useEffect(() => {
    visibleActivityCountRef.current = visibleActivity.length;
  }, [visibleActivity.length]);

  React.useEffect(() => {
    const shouldLoadImmediately = activeTab === "overview" || Boolean(deepLinkState.eventId);
    if (!shouldLoadImmediately || !pageShown) return undefined;
    const key = `${pr.id}|${activeTab}|${deepLinkState.eventId ?? ""}`;
    // Marked read only once its answer is applied: a park, a cancel or a
    // failure in between leaves it due, so the next show reads it.
    if (activityFetchKeyRef.current === key) return undefined;
    let cancelled = false;
    const hasLocalActivity = visibleActivityCountRef.current > 0;
    const delay = !deepLinkState.eventId && (hasLocalActivity || snapshotPrefillPendingRef.current)
      ? DETAIL_BACKGROUND_ACTIVITY_DELAY_MS
      : 0;
    const timeoutId = window.setTimeout(() => {
      fetchActivity().then((events) => {
        if (!cancelled) {
          activityFetchKeyRef.current = key;
          setActivity(events);
          updateDetailPaneWarmCache({ activity: events });
        }
      }).catch(() => {});
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [activeTab, deepLinkState.eventId, fetchActivity, pageShown, pr.id, updateDetailPaneWarmCache]);

  const [windowVisible, setWindowVisible] = React.useState(
    () => (typeof document === "undefined" ? true : document.visibilityState !== "hidden"),
  );
  React.useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onVisibility = () => setWindowVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Adaptive refresh for the PR detail readiness signals.
  //
  // Cadence: ~5s while the CI tab is open AND something is still queued or
  // running, 60s otherwise. It stops entirely when the window is hidden, and on
  // the CI tab once everything is terminal — there is nothing left to observe.
  // `getChecks` is included: it used to be missing, so third-party checks
  // (CodeRabbit, Vercel, …) never refreshed while the tab was open.
  //
  // The 5s rung is the most expensive loop in the app — roughly seven to ten
  // GitHub REST requests per tick, i.e. a whole hourly quota if it runs for an
  // hour, which is exactly what happened on 2026-08-17. It is now braked from
  // two sides: `getChecks` rejects instead of returning an empty list a failure
  // is indistinguishable from, and the shared governor turns any rejection or
  // the quota reserve into a longer period for this timer.
  React.useEffect(() => {
    if (!windowVisible || !pageShown) return undefined;
    const checksTabOpen = activeTab === "checks";
    if (checksTabOpen && checksTerminal) return undefined;
    const basePeriodMs = checksTabOpen && !checksTerminal ? checksPollPeriodMs() : 60_000;
    // Stretch the timer itself rather than waking every 5s to return early: a
    // guard that has to be re-checked on every tick is one refactor away from
    // being missed, and a slower interval cannot be.
    const periodMs = githubPollPeriodFor(basePeriodMs);

    let cancelled = false;
    const id = window.setInterval(() => {
      // Second line of defence — the period above already reflects the
      // stand-down, but a pause armed between ticks lands here.
      if (isGithubPollStoodDown()) return;
      const activityPromise = activeTab === "overview"
        ? fetchActivity()
        : Promise.resolve(null);
      Promise.allSettled([
        fetchActionRuns(),
        fetchReviewThreadsApi(),
        activityPromise,
        fetchChecks(),
      ]).then(([arResult, thrResult, actResult, checksResult]) => {
        if (cancelled) return;
        const results = [arResult, thrResult, actResult, checksResult];
        // ANY rejection stands the loop down. The previous message-substring
        // test matched neither the 5xx responses of a GitHub outage nor a 403
        // rate-limit body, so the brake never armed while the quota drained.
        if (results.some((result) => result.status === "rejected")) {
          noteGithubReadFailure();
        } else {
          noteGithubReadSuccess();
        }
        // Whatever DID resolve is still applied: a partial answer keeps the
        // pane current instead of freezing it on the last complete one.
        if (arResult.status === "fulfilled") {
          setActionRuns(arResult.value);
          updateDetailPaneWarmCache({ actionRuns: arResult.value });
        }
        if (thrResult.status === "fulfilled") {
          setReviewThreads(thrResult.value);
          updateDetailPaneWarmCache({ reviewThreads: thrResult.value });
        }
        if (actResult.status === "fulfilled" && actResult.value) {
          setActivity(actResult.value);
          updateDetailPaneWarmCache({ activity: actResult.value });
        }
        if (checksResult.status === "fulfilled") {
          setPolledChecks(checksResult.value);
          updateDetailPaneWarmCache({ checks: checksResult.value });
        }
      });
    }, periodMs);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [
    activeTab, checksTerminal, fetchActionRuns, fetchActivity, fetchChecks, fetchReviewThreadsApi,
    githubPollGeneration, githubPollPeriodFor, isGithubPollStoodDown, noteGithubReadFailure,
    noteGithubReadSuccess, pageShown, pr.id, updateDetailPaneWarmCache, windowVisible,
  ]);

  // While GitHub is still computing mergeability for the selected PR, re-poll
  // its status every ~2.5s until it resolves so the merge checklist stops
  // showing the "Checking mergeability…" shimmer once the merge box settles.
  // The result feeds `polledStatus`, which the status selector prefers while the
  // base status is still computing — so this resolves the spinner for BOTH
  // mapped (live-backed) and unmapped PRs. Bounded so it never polls forever.
  const mergeabilityComputing = Boolean(status?.mergeabilityComputing);
  // Carried across effect re-runs — see resolveMergeabilityDeadline for why a
  // per-mount deadline re-arms the ceiling forever during an outage.
  const mergeabilityDeadlineRef = React.useRef<MergeabilityDeadline | null>(null);
  React.useEffect(() => {
    if (!mergeabilityComputing) {
      mergeabilityDeadlineRef.current = null;
      return undefined;
    }
    if (!pageShown) return undefined;
    // Unmapped PRs have a synthetic `gh:` id that getStatus(prId) can't resolve,
    // so re-poll them by coords instead. With neither reader available there is
    // nothing to ask, so the loop never starts — it used to resolve `null`
    // without making a request, which then recorded a governor *success* and
    // cleared the stand-down for every other loop on the surface.
    const readByCoords = isUnmapped && typeof window.ade.prs.getStatusByGithub === "function"
      ? window.ade.prs.getStatusByGithub
      : null;
    const readById = typeof window.ade.prs.getStatus === "function"
      ? window.ade.prs.getStatus
      : null;
    if (!(isUnmapped ? readByCoords : readById)) return undefined;
    const pollStatus = (): Promise<PrStatus | null> | null => {
      // Re-read the ref at tick time: it is reassigned every render, and a tick
      // landing between the render that nulled it and the effect cleanup would
      // otherwise pass null straight to the host.
      // An unmapped PR asks by coords or asks nothing: its `pr.id` is the
      // synthetic `gh:owner/repo#n`, which `getStatus` rejects locally. That
      // local rejection would arm the shared stand-down for every other loop on
      // the surface — a GitHub brake tripped by something GitHub never saw.
      if (isUnmapped) {
        const coords = coordsRef.current;
        return readByCoords && coords ? readByCoords(coords, ...onPin) : null;
      }
      return readById ? readById(pr.id, ...onPin) : null;
    };
    let cancelled = false;
    // Stands down with the governor like every other automatic loop, by
    // lengthening its period rather than skipping ticks. The ceiling is
    // wall-clock rather than an attempt count: skipped attempts against a
    // counter would have turned "~1 minute, then defer to the background poll"
    // into hours of a live 2.5s timer during an outage.
    const pollPeriodMs = githubPollPeriodFor(mergeabilityPollPeriodMs());
    mergeabilityDeadlineRef.current = resolveMergeabilityDeadline(
      mergeabilityDeadlineRef.current, pr.id, Date.now(),
    );
    const deadlineAtMs = mergeabilityDeadlineRef.current.deadlineAtMs;
    // A ceiling that already passed arms no timer at all: each governor
    // transition would otherwise create an interval whose first tick only
    // clears it.
    if (Date.now() >= deadlineAtMs) return undefined;
    const seqAtStart = detailLoadSeqRef.current;
    const id = window.setInterval(() => {
      if (Date.now() >= deadlineAtMs) {
        window.clearInterval(id);
        return;
      }
      if (isGithubPollStoodDown()) return;
      if (document.visibilityState === "hidden") return;
      const request = pollStatus();
      if (!request) return;
      request
        .then((next) => {
          noteGithubReadSuccess();
          // Drop if cancelled, empty, or a newer detail load superseded us.
          if (cancelled || !next || seqAtStart !== detailLoadSeqRef.current) return;
          setPolledStatus(next);
          updateDetailPaneWarmCache({ status: next });
          if (!next.mergeabilityComputing) {
            window.clearInterval(id);
          }
        })
        .catch(() => {
          noteGithubReadFailure();
        });
    }, pollPeriodMs);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [
    mergeabilityComputing, isUnmapped, githubPollGeneration, githubPollPeriodFor,
    isGithubPollStoodDown, noteGithubReadFailure, noteGithubReadSuccess, onPin, pageShown, pr.id,
    updateDetailPaneWarmCache,
  ]);

  // ---- Action helper to reduce repetitive try/catch/finally ----
  const runAction = React.useCallback(async (fn: () => Promise<void>) => {
    setActionBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err: unknown) {
      setActionError({ message: extractError(err), kind: "failure" });
    } finally {
      setActionBusy(false);
    }
  }, []);

  /**
   * Read the PR's status and detail again from GitHub. When GitHub refuses,
   * the pane keeps what it shows and this rejects with the refusal, so the
   * caller says the PR is not current instead of looking refreshed.
   */
  const refreshAll = React.useCallback(async () => {
    const [, refusal] = await Promise.all([onRefresh({ prId: pr.id }), loadDetail({ forceLive: true })]);
    if (refusal) throw new GitHubRefusedError(refusal);
  }, [loadDetail, onRefresh, pr.id]);

  // ---- Actions ----
  const handleMerge = (method: MergeMethod, options?: MergeRequestOptions) => {
    setActionResult(null);
    setLastMergeRequest({ method, options: options ?? {} });
    if (mergeBlockedReason) {
      setActionError({ message: mergeBlockedReason, kind: "status" });
      return Promise.resolve();
    }
    return runAction(async () => {
      // No mapping check: `land` resolves a synthetic `gh:` id as readily as a
      // row id, because merging is a GitHub API call. A lane only decides
      // whether there is local bookkeeping to run afterwards.
      const res = await window.ade.prs.land({
        prId: pr.id,
        method,
        bypassRules: options?.bypassRules,
        commitTitle: options?.commitTitle,
        commitBody: options?.commitBody,
        expectedHeadSha: options?.expectedHeadSha,
      }, ...onPin);
      setActionResult(res);
      // GitHub has accepted the merge. Move the row to Merged now rather than
      // leaving it in Open until the snapshot refetch agrees.
      if (res.success) {
        markPrTerminalLocally(pr, "merged");
        // A stack merge also merged every open PR below this one.
        for (const githubPrNumber of res.stackPrNumbers ?? []) {
          markPrTerminalLocally({ repoOwner: pr.repoOwner, repoName: pr.repoName, githubPrNumber }, "merged");
        }
      }
      await onRefresh();
    });
  };

  const [updateBranchBusy, setUpdateBranchBusy] = React.useState(false);
  const [updateBranchNotice, setUpdateBranchNotice] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);

  // Reset the inline update-branch notice when switching PRs.
  React.useEffect(() => {
    setUpdateBranchNotice(null);
    setUpdateBranchBusy(false);
  }, [pr.id]);

  const handleUpdateBranch = React.useCallback(
    async (strategy: "merge" | "rebase") => {
      setUpdateBranchBusy(true);
      setUpdateBranchNotice(null);
      try {
        const result = await window.ade.prs.updateBranch({
          prId: pr.id,
          strategy,
          expectedHeadSha: status?.headSha ?? undefined,
        }, ...onPin);
        // Conflicts come back as `{ success: false, hasConflicts: true, error }`,
        // so check hasConflicts FIRST — otherwise the generic failure branch
        // shadows the conflict hand-off.
        if (result.hasConflicts) {
          setUpdateBranchNotice({
            tone: "error",
            text: pr.laneId
              ? "Update hit conflicts. A resolve prompt is in the lane's chat."
              : "Update hit conflicts.",
          });
          // The chat hand-off keeps the lane's machine (`runtimePin`), so a
          // foreign lane's prompt lands in a chat on its owner.
          if (pr.laneId) {
            const laneId = pr.laneId;
            const session = newestWorkChat(
              await window.ade.agentChat.list({ laneId, includeArchived: false }, ...onPin).catch((error) => {
                console.warn("pr_detail.update_branch_chat_list_failed", error);
                return [];
              }),
            );
            chatHandoff({ laneId, sessionId: session?.sessionId ?? null, prompt: buildPrChatPrompt("resolve_conflicts", pr) });
          }
        } else if (!result.success || result.error) {
          setUpdateBranchNotice({ tone: "error", text: result.error ?? "Update branch failed." });
        } else {
          setUpdateBranchNotice({ tone: "success", text: "Branch updated with base." });
        }
        // Re-poll status + detail so the checklist refreshes off the new head.
        await refreshAll();
      } catch (err: unknown) {
        setUpdateBranchNotice({ tone: "error", text: extractError(err) });
      } finally {
        setUpdateBranchBusy(false);
      }
    },
    [chatHandoff, onPin, pr, refreshAll, status?.headSha],
  );

  const handleDeleteBranch = () => runAction(async () => {
    await window.ade.prs.cleanupBranch({
      prId: pr.id,
      deleteLocalBranch: true,
      deleteRemoteBranch: true,
    }, ...onPin);
    await onRefresh();
  });

  const handleAddComment = async () => {
    if (!commentDraft.trim()) return;
    return runAction(async () => {
      await window.ade.prs.addComment({ prId: pr.id, body: commentDraft }, ...onPin);
      setCommentDraft("");
      activityFetchKeyRef.current = null;
      setActivity([]);
      const activityPromise = fetchActivity()
        .then((events) => setActivity(events))
        .catch(() => undefined);
      await Promise.all([
        onRefresh(),
        loadDetail({ forceLive: true }),
        activityPromise,
      ]);
    });
  };

  const handleUpdateTitle = React.useCallback(() => {
    if (!titleDraft.trim()) return;
    void runAction(async () => {
      await window.ade.prs.updateTitle({ prId: pr.id, title: titleDraft }, ...onPin);
      setEditingTitle(false);
      await onRefresh();
    });
  }, [onPin, onRefresh, pr.id, runAction, titleDraft]);

  const handleStartTitleEdit = React.useCallback(() => {
    setTitleDraft(pr.title);
    setEditingTitle(true);
  }, [pr.title]);

  const handleCancelTitleEdit = React.useCallback(() => setEditingTitle(false), []);

  const handleSetLabels = (labels: string[]) => runAction(async () => {
    await window.ade.prs.setLabels({ prId: pr.id, labels }, ...onPin);
    forgetGitHubPrSearchResults();
    await loadDetail({ forceLive: true });
  });

  // Assignees: sent to the PR's machine (`onPin`), like every PR mutation. The
  // editor hides on an older host without the action, and when the snapshot
  // says there is no write-capable GitHub account (`writeViewerLogin: null`).
  const canEditAssignees = typeof window.ade.prs.setAssignees === "function" && writeViewerLogin !== null;

  // Only an author or someone with write access can edit a description, and
  // only a description with boxes needs to know. The permission read shares
  // the per-repo cache the @-mention search fills.
  const descriptionHasTasks = React.useMemo(() => findPrTaskBoxes(detail?.body ?? "").length > 0, [detail?.body]);
  const detailAuthorLogin = detail?.author?.login ?? null;
  React.useEffect(() => {
    if (!descriptionHasTasks || !writeViewerLogin) {
      setCanEditDescription(false);
      return undefined;
    }
    if (detailAuthorLogin && detailAuthorLogin.toLowerCase() === writeViewerLogin.toLowerCase()) {
      setCanEditDescription(true);
      return undefined;
    }
    let cancelled = false;
    void window.ade.prs.searchMentionables({ repoOwner: pr.repoOwner, repoName: pr.repoName, query: "" }, ...onPin)
      .then((result) => {
        if (!cancelled) setCanEditDescription(["WRITE", "MAINTAIN", "ADMIN"].includes(result.viewerPermission ?? ""));
      })
      .catch((error: unknown) => {
        logRendererDebugEvent("prs.description_permission_read_failed", { error: error instanceof Error ? error.message : String(error) });
        if (!cancelled) setCanEditDescription(false);
      });
    return () => { cancelled = true; };
    // `onPin` follows the pin's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [descriptionHasTasks, detailAuthorLogin, onPin, pr.repoName, pr.repoOwner, writeViewerLogin]);

  const reloadDetailAfterTaskSave = React.useCallback(
    () => loadDetail({ forceLive: true, showLoading: false }),
    [loadDetail],
  );
  const { body: displayedDescriptionBody, toggleTask } = usePrDescriptionTaskToggle({
    prId: pr.id,
    body: detail?.body,
    enabled: canEditDescription,
    pin: runtimePin ?? null,
    refresh: reloadDetailAfterTaskSave,
  });
  const displayedDetail = React.useMemo(
    () => (detail && displayedDescriptionBody !== detail.body ? { ...detail, body: displayedDescriptionBody ?? null } : detail),
    [detail, displayedDescriptionBody],
  );
  const writingScope = React.useMemo(
    () => ({ repoOwner: pr.repoOwner, repoName: pr.repoName, pin: runtimePin ?? null }),
    // `runtimePin` compared by key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pr.repoName, pr.repoOwner, runtimePin?.key],
  );
  const handleSetAssignees = React.useCallback(async (change: PrAssigneeChange): Promise<SetPrAssigneesResult> => {
    const setAssignees = window.ade.prs.setAssignees;
    if (!setAssignees) throw new Error(`This machine's ${BRAND.NAME} cannot assign people yet.`);
    const result = await setAssignees({ prId: pr.id, add: change.add, remove: change.remove }, ...onPin);
    forgetGitHubPrSearchResults();
    void loadDetail({ forceLive: true }).catch(() => undefined);
    return result;
  }, [loadDetail, onPin, pr.id]);
  const searchAssignableUsers = React.useMemo((): GitHubFilterOptionsLoader | null => {
    const list = window.ade.prs.listGitHubFilterOptions;
    if (typeof list !== "function") return null;
    return async (_kind, query) => (await list({
      kind: "assignee",
      query,
      repoOwner: pr.repoOwner,
      repoName: pr.repoName,
    }, ...onPin)).options;
  }, [onPin, pr.repoName, pr.repoOwner]);

  const handleRequestReviewers = (request: ReviewerRequest) => runAction(async () => {
    await window.ade.prs.requestReviewers({
      prId: pr.id,
      reviewers: request.reviewers,
      teamReviewers: request.teamReviewers,
    }, ...onPin);
    await onRefresh();
    await loadDetail({ forceLive: true });
  });

  const handleSubmitReview = (event: PrReviewEvent, body: string) => runAction(async () => {
    await window.ade.prs.submitReview({ prId: pr.id, event, body: body || undefined }, ...onPin);
    // Clear the draft only now: a rejected review keeps the text to retry.
    setCommentDraft("");
    await onRefresh();
  });

  const handleReopenPr = () => runAction(async () => {
    await window.ade.prs.reopen({ prId: pr.id }, ...onPin);
    // Drop the optimistic "closed" this same pane may have recorded, or the row
    // and this pane both keep painting the PR as closed until it expires.
    clearPrTerminalLocally(pr);
    await onRefresh();
  });

  const handleRerunChecks = (target?: PrRerunChecksTarget) => runAction(async () => {
    await window.ade.prs.rerunChecks({ prId: pr.id, ...target }, ...onPin);
    await onRefresh();
    await loadDetail({ forceLive: true });
  });

  const laneForPr = React.useMemo(
    () => lanes.find((lane) => lane.id === pr.laneId && !lane.archivedAt) ?? null,
    [lanes, pr.laneId],
  );
  const handleOpenManageLane = React.useCallback(() => setManageLaneOpen(true), []);

  // Lane chats back the header's chat chips and the ⋯ menu's chat choice. A
  // local read, and only for a PR that has a lane.
  const [laneChats, setLaneChats] = React.useState<AgentChatSessionSummary[]>([]);
  const [laneChatsError, setLaneChatsError] = React.useState<string | null>(null);
  const laneChatsRequestRef = React.useRef(0);
  const loadLaneChats = React.useCallback(() => {
    if (!pr.laneId) {
      setLaneChats([]);
      setLaneChatsError(null);
      return;
    }
    const request = ++laneChatsRequestRef.current;
    void window.ade.agentChat
      .list({ laneId: pr.laneId, includeArchived: false }, ...onPin)
      .then((sessions) => {
        if (laneChatsRequestRef.current !== request) return;
        setLaneChats(sessions);
        setLaneChatsError(null);
      })
      // A rejected pinned read must not read as "this lane has no chats":
      // that made the header hide every chat chip and offered a new chat in
      // place of the existing one. Keep the last good list and say it failed.
      .catch((error: unknown) => {
        if (laneChatsRequestRef.current !== request) return;
        setLaneChatsError(extractError(error));
      });
  }, [onPin, pr.laneId]);
  React.useEffect(() => {
    setLaneChats([]);
    setLaneChatsError(null);
    loadLaneChats();
    return () => { laneChatsRequestRef.current += 1; };
  }, [loadLaneChats, pr.id, pr.laneId]);
  const linkedChats = React.useMemo(() => linkedPrChats(pr, laneChats), [laneChats, pr]);
  const handleOpenChat = React.useCallback((session: AgentChatSessionSummary) => {
    chatHandoff({ laneId: session.laneId, sessionId: session.sessionId });
  }, [chatHandoff]);
  const handleOpenLane = React.useCallback(() => {
    // Opening the lane from a PR goes to the Lanes tab, where the lane reads as
    // a lane (branch, stack, git actions). The Work tab is for its chats, which
    // is a different destination and a different intent.
    if (runtime) {
      runtime.onOpenLane();
      return;
    }
    if (pr.laneId) navigateToAppTarget({ kind: "lane", laneId: pr.laneId });
  }, [pr.laneId, runtime]);

  const checksBuckets = React.useMemo(() => summarizePipelineStates(headerChecks), [headerChecks]);
  const checksNote = React.useMemo<PrHeaderChecksNote>(() => {
    if (checksBuckets.total === 0) return { state: "none", passed: 0, total: 0 };
    const settled = isPipelineTerminal(checksBuckets);
    return {
      state: !settled ? "running" : checksBuckets.failed > 0 ? "failing" : "passing",
      passed: checksBuckets.passed + checksBuckets.skipped,
      total: checksBuckets.total,
    };
  }, [checksBuckets]);
  // The Merge card (in the Overview) reads the same unified checks and threads.
  const failingCheckNames = React.useMemo(() => prFailingCheckNames(headerChecks), [headerChecks]);
  const openFindings = React.useMemo(() => prOpenFindings(reviewThreadsForTimeline), [reviewThreadsForTimeline]);

  const [refreshing, setRefreshing] = React.useState(false);
  const handleHeaderRefresh = React.useCallback(() => {
    setRefreshing(true);
    void refreshAll()
      .catch((error: unknown) => setActionError(error instanceof GitHubRefusedError
        ? { message: error.notice.text, kind: "status" }
        : { message: extractError(error), kind: "failure" }))
      .finally(() => setRefreshing(false));
  }, [refreshAll]);

  /** Chat hand-off from the Merge card and the Needs-attention rows. */
  const handPrPrompt = React.useCallback((prompt: string) => {
    if (!pr.laneId) return;
    // Same rule as the ⋯ menu: the newest linked chat, else a new lane chat.
    chatHandoff({ laneId: pr.laneId, sessionId: linkedChats[0]?.sessionId ?? null, prompt });
  }, [chatHandoff, linkedChats, pr.laneId]);

  /**
   * "Add to chat" on a part of the PR: the quote waits in the chat's composer
   * and the reader stays here, so they can collect several before they write.
   * Inside a chat's tools panel that chat takes it; else the newest linked
   * chat, the same rule the prompt hand-off uses. With no chat yet, a new lane
   * chat opens with the quote in it.
   */
  const hostChatSessionId = useChatRuntimeScope().sessionId;
  const addQuoteToChat = React.useCallback((quote: PrChatQuote) => {
    if (!pr.laneId) return;
    const block = formatChatOutputContextBlock(
      quote.text,
      `${quote.from} in pull request #${pr.githubPrNumber} "${pr.title}" (${pr.githubUrl})`,
    );
    if (!block) return;
    if (hostChatSessionId) {
      // The chat beside this pane shows the quote arrive; no notice needed.
      queueAgentChatDraftHandoff({ sessionId: hostChatSessionId }, block, { collect: true });
      return;
    }
    const chat = linkedChats[0] ?? null;
    if (!chat) {
      chatHandoff({ laneId: pr.laneId, sessionId: null, prompt: block });
      return;
    }
    queueAgentChatDraftHandoff({ sessionId: chat.sessionId }, block, { collect: true });
    showToast({
      id: `pr-add-to-chat:${pr.id}`,
      tone: "success",
      title: `Added to ${chatLabel(chat)}`,
      message: "It waits in the chat's message box.",
      actions: [{ label: "Open chat", onClick: () => chatHandoff({ laneId: chat.laneId, sessionId: chat.sessionId }) }],
    });
  }, [chatHandoff, hostChatSessionId, linkedChats, pr.githubPrNumber, pr.githubUrl, pr.id, pr.laneId, pr.title]);

  const handlePrStateAction = React.useCallback(async (action: PrStateAction) => {
    try {
      if (action === "ready_for_review") await window.ade.prs.setDraft({ prId: pr.id, draft: false }, ...onPin);
      else {
        await window.ade.prs.setAutoMerge({
          prId: pr.id,
          enabled: action === "enable_auto_merge",
          method: readLastMergeMethod(mergeMethod),
        }, ...onPin);
      }
      await refreshAll();
    } catch (error) {
      setActionError({ message: extractError(error), kind: "failure" });
    }
  }, [mergeMethod, onPin, pr.id, refreshAll]);

  const [readyBusy, setReadyBusy] = React.useState(false);
  const handleReadyForReview = React.useCallback(() => {
    setReadyBusy(true);
    void handlePrStateAction("ready_for_review").finally(() => setReadyBusy(false));
  }, [handlePrStateAction]);

  const actionsContext = React.useMemo<PrActionsContext>(() => ({
    pr,
    status,
    findings: openFindings,
    failingChecks: failingCheckNames,
    mergeMethod: readLastMergeMethod(mergeMethod),
    laneChats: { sessions: laneChats, error: laneChatsError, retry: loadLaneChats },
    onRefresh: handleHeaderRefresh,
    refreshing,
    onChanged: refreshAll,
    onError: (message: string) => setActionError({ message, kind: "failure" }),
    // The lane dialog needs a live lane; a PR without one has nothing to manage.
    ...(laneForPr ? { onManageLane: handleOpenManageLane } : {}),
  }), [
    failingCheckNames, handleHeaderRefresh, handleOpenManageLane, laneChats, laneChatsError, laneForPr,
    loadLaneChats, mergeMethod, openFindings, pr, refreshAll, refreshing, status,
  ]);
  const showDetailLoadingPill = (detailLoading || detailBusy) && !hasVisibleDetailData;

  const overviewRailsActive = activeTab === "overview";

  /**
   * The CI tab's workflow-graph read is an automatic GitHub read, so it stands
   * down with every other one on this surface rather than keeping its own brake.
   */
  const checksPollGovernor = React.useMemo(() => ({
    isGithubPollStoodDown,
    noteGithubReadFailure,
    noteGithubReadSuccess,
    githubPollGeneration,
  }), [githubPollGeneration, isGithubPollStoodDown, noteGithubReadFailure, noteGithubReadSuccess]);

  return (
    // Menus, the resolver, lane management and reactions below read the pin
    // from here, so the whole pane targets one machine.
    <PrRuntimePinProvider value={runtimePin}>
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, minWidth: 0, overflow: "hidden", background: COLORS.prSurface }}>
      {/* ===== HEADER ===== */}
      <PrDetailHeader
        pr={pr}
        provisional={provisional}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        filesCount={files.length}
        changeSummary={changeSummary}
        checksNote={checksNote}
        author={detail?.author ?? null}
        lane={laneForPr}
        laneMachineChip={laneMachineChip}
        linkedChats={linkedChats}
        onOpenChat={handleOpenChat}
        onOpenLane={pr.laneId ? handleOpenLane : null}
        onReadyForReview={handleReadyForReview}
        readyForReviewBusy={readyBusy}
        actions={actionsContext}
        editingTitle={editingTitle}
        titleDraft={titleDraft}
        onTitleDraftChange={setTitleDraft}
        onStartTitleEdit={handleStartTitleEdit}
        onCancelTitleEdit={handleCancelTitleEdit}
        onSubmitTitle={handleUpdateTitle}
        unmappedAffordance={unmappedAffordance}
        switcher={prSwitcher}
      />

      {/* ===== ERROR BAR ===== */}
      {actionError && (
        <Banner
          layout="inline"
          style={{ margin: "8px 20px" }}
          model={{
            id: "pr-detail-action-error",
            ...noticeKindModel(actionError.kind, actionError.kind === "failure" ? { surface: "pr_detail_action" } : undefined),
            title: actionError.message,
            dismiss: { onDismiss: () => setActionError(null) },
          }}
        />
      )}
      {actionResult ? (
        <Banner
          layout="inline"
          style={{ margin: "8px 20px 0", flexShrink: 0 }}
          model={mergeResultBannerModel(actionResult, {
            onDismiss: () => setActionResult(null),
            pr,
            busy: actionBusy,
            onMergeAgain: (currentHeadSha) => {
              if (!lastMergeRequest) return;
              void handleMerge(lastMergeRequest.method, { ...lastMergeRequest.options, expectedHeadSha: currentHeadSha });
            },
            canMergeAgain: Boolean(lastMergeRequest) && !mergeBlockedReason,
            bypassing: Boolean(lastMergeRequest?.options.bypassRules),
          })}
        />
      ) : null}

      {/* ===== TAB CONTENT ===== */}
      <div style={{ position: "relative", flex: 1, minHeight: 0, overflow: overviewRailsActive ? "hidden" : "auto" }}>
        {showDetailLoadingPill ? <PrDetailLoadingPill /> : null}
        {activeTab === "overview" && (
          <PrWritingScopeContext.Provider value={writingScope}>
          <TimelineRailsOverview
            ref={timelineRailsRef}
            autoOpenMergeCard={autoOpenMergeCard}
            pr={pr}
            detail={displayedDetail}
            onToggleDescriptionTask={canEditDescription ? toggleTask : undefined}
            status={status}
            checks={checks}
            reviews={reviews}
            comments={comments}
            activity={visibleActivity}
            commits={commits}
            files={files}
            reviewThreads={reviewThreadsForTimeline}
            deployments={deploymentsForTimeline}
            viewerLogin={viewerLogin}
            writeViewerLogin={writeViewerLogin}
            commentDraft={commentDraft}
            setCommentDraft={setCommentDraft}
            actionBusy={actionBusy}
            onAddComment={handleAddComment}
            deepLink={deepLinkState}
            actionRuns={actionRuns}
            onOpenChecksTab={handleOpenChecksTab}
            onRerunChecks={handleRerunChecks}
            mergeMethod={mergeMethod}
            onMerge={handleMerge}
            mergeBlockedReason={mergeBlockedReason}
            onUpdateBranch={handleUpdateBranch}
            updateBranchBusy={updateBranchBusy}
            updateBranchNotice={updateBranchNotice}
            onRequestReviewers={handleRequestReviewers}
            onSetLabels={handleSetLabels}
            onSetAssignees={canEditAssignees ? handleSetAssignees : undefined}
            searchAssignableUsers={searchAssignableUsers}
            onDeleteBranch={handleDeleteBranch}
            deleteBranchBusy={actionBusy}
            onReopen={handleReopenPr}
            onSubmitReview={handleSubmitReview}
            onHandPrompt={pr.laneId ? handPrPrompt : undefined}
            onAddToChat={pr.laneId ? addQuoteToChat : undefined}
            onOpenPrFile={(path) => {
              setExpandedFile(path);
              setActiveTab("files");
            }}
            onPrStateAction={handlePrStateAction}
          />
          </PrWritingScopeContext.Provider>
        )}
        <PrManageLaneDialogHost
          open={manageLaneOpen}
          onOpenChange={setManageLaneOpen}
          lane={laneForPr}
        />
        {activeTab === "files" && (
          <FilesTab
            files={files}
            expandedFile={expandedFile}
            setExpandedFile={setExpandedFile}
            persistKey="pr-code-tab"
          />
        )}
        {activeTab === "checks" && (
          <div data-tour="prs.checksPanel" style={{ display: "contents" }}>
          <PrChecksTab
            pr={pr}
            pin={runtimePin}
            checks={checks}
            actionRuns={actionRuns}
            actionBusy={actionBusy}
            checksStatus={checksStatusForHeader}
            onRerunChecks={handleRerunChecks}
            paletteRequest={checksPaletteRequest}
            onFixInChat={pr.laneId ? handleFixInChat : undefined}
            pollGovernor={checksPollGovernor}
          />
          </div>
        )}
      </div>
    </div>
    </PrRuntimePinProvider>
  );
}

// ================================================================
// FILES TAB
// ================================================================

const FILE_TREE_STORAGE_PREFIX = "ade:diff:fileTree:";

function readPersistedFileTree(key: string | undefined): boolean {
  return readPersistedFlag(FILE_TREE_STORAGE_PREFIX, key);
}

function writePersistedFileTree(key: string | undefined, value: boolean): void {
  writePersistedFlag(FILE_TREE_STORAGE_PREFIX, key, value);
}

function FilesTab({
  files,
  expandedFile,
  setExpandedFile,
  persistKey,
}: {
  files: PrFile[];
  expandedFile: string | null;
  setExpandedFile: (f: string | null) => void;
  /** Stable per-view id so the tree toggle is remembered across mounts. */
  persistKey?: string;
}) {
  const totalAdd = files.reduce((s, f) => s + f.additions, 0);
  const totalDel = files.reduce((s, f) => s + f.deletions, 0);
  const [showTree, setShowTree] = React.useState(() => readPersistedFileTree(persistKey));
  const rowRefs = React.useRef(new Map<string, HTMLDivElement | null>());
  const pendingScrollRef = React.useRef<string | null>(null);

  const toggleTree = React.useCallback(() => {
    setShowTree((value) => {
      const next = !value;
      writePersistedFileTree(persistKey, next);
      return next;
    });
  }, [persistKey]);

  const treeEntries = React.useMemo<DiffFileTreeEntry[]>(
    () => files.map((file) => ({
      path: file.filename,
      status: file.status,
      previousPath: file.previousFilename,
      additions: file.additions,
      deletions: file.deletions,
    })),
    [files],
  );

  // Tree click = expand that file's diff, then scroll it into view. The scroll
  // is deferred to the effect so it runs after the expanded row has mounted;
  // re-clicking an already-open file still scrolls it back.
  const handleTreeSelect = React.useCallback((path: string) => {
    if (expandedFile === path) {
      rowRefs.current.get(path)?.scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    pendingScrollRef.current = path;
    setExpandedFile(path);
  }, [expandedFile, setExpandedFile]);

  React.useEffect(() => {
    const path = pendingScrollRef.current;
    if (!path) return;
    pendingScrollRef.current = null;
    rowRefs.current.get(path)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [expandedFile]);

  const toPatchStatus = (status: PrFile["status"]): FilePatch["status"] => {
    if (status === "removed") return "deleted";
    if (status === "copied") return "added";
    return status;
  };
  const toPatch = (file: PrFile): FilePatch | null => {
    if (!file.patch) return null;
    return {
      path: file.filename,
      oldPath: file.previousFilename ?? undefined,
      mode: "commit",
      patch: file.patch,
      additions: file.additions,
      deletions: file.deletions,
      status: toPatchStatus(file.status),
    };
  };

  return (
    <div style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ ...LABEL_STYLE, fontSize: 12, fontWeight: 600, color: COLORS.textSecondary }}>Files Changed ({files.length})</span>
          <span style={{ fontFamily: MONO_FONT, fontSize: 12, fontWeight: 600, color: COLORS.success, background: "color-mix(in srgb, var(--color-success) 12%, transparent)", padding: "2px 8px", borderRadius: 6 }}>+{totalAdd}</span>
          <span style={{ fontFamily: MONO_FONT, fontSize: 12, fontWeight: 600, color: COLORS.danger, background: "color-mix(in srgb, var(--color-error) 12%, transparent)", padding: "2px 8px", borderRadius: 6 }}>-{totalDel}</span>
        </div>
        {files.length > 0 ? (
          <button
            type="button"
            onClick={toggleTree}
            aria-pressed={showTree}
            aria-label="Show changed files as a tree"
            title="Show changed files as a tree"
            style={{
              display: "flex", alignItems: "center", gap: 6,
              height: 26, padding: "0 10px", borderRadius: 6,
              border: `1px solid ${COLORS.border}`,
              background: showTree ? `color-mix(in srgb, ${COLORS.accent} 12%, transparent)` : "transparent",
              color: showTree ? COLORS.accent : COLORS.textSecondary,
              fontFamily: SANS_FONT, fontSize: 11, fontWeight: 600, cursor: "pointer",
            }}
          >
            <TreeStructure size={12} weight="bold" />
            Tree
          </button>
        ) : null}
      </div>
      {files.length === 0 ? (
        <div style={{ fontFamily: SANS_FONT, fontSize: 12, color: COLORS.textDim }}>No files changed</div>
      ) : (
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          {showTree ? (
            <div
              style={{
                position: "sticky", top: 0, width: 260, flexShrink: 0,
                maxHeight: "min(70vh, 640px)", display: "flex", flexDirection: "column",
                ...cardStyle({ padding: 0, overflow: "hidden" }),
              }}
            >
              <DiffFileTree
                files={treeEntries}
                selectedPath={expandedFile}
                onSelectFile={handleTreeSelect}
                className="h-full"
              />
            </div>
          ) : null}
          <div style={cardStyle({ padding: 0, overflow: "hidden", flex: 1, minWidth: 0 })}>
            {files.map((file, idx) => {
              const isExpanded = expandedFile === file.filename;
              const statusCol = fileStatusColor(file.status);
              const filePatch = toPatch(file);
              return (
                <div
                  key={file.filename}
                  ref={(node) => { rowRefs.current.set(file.filename, node); }}
                >
                <button
                  type="button"
                  onClick={() => setExpandedFile(isExpanded ? null : file.filename)}
                  style={{
                    display: "flex", alignItems: "center", gap: 10, width: "100%",
                    padding: "10px 14px", border: "none", cursor: "pointer",
                    background: isExpanded ? `color-mix(in srgb, ${statusCol} 3%, transparent)` : "transparent",
                    borderBottom: idx < files.length - 1 || isExpanded ? `1px solid ${COLORS.border}` : "none",
                    textAlign: "left",
                    transition: "background 120ms ease",
                    borderLeft: isExpanded ? `3px solid ${statusCol}` : "3px solid transparent",
                  }}
                  onMouseEnter={(e) => { if (!isExpanded) e.currentTarget.style.background = COLORS.hoverBg; }}
                  onMouseLeave={(e) => { if (!isExpanded) e.currentTarget.style.background = "transparent"; }}
                >
                  {isExpanded ? <CaretDown size={12} style={{ color: statusCol }} /> : <CaretRight size={12} style={{ color: COLORS.textMuted }} />}
                  <span style={{
                    fontFamily: MONO_FONT, fontSize: 10, fontWeight: 700,
                    color: statusCol, width: 20, height: 20, textAlign: "center",
                    background: `color-mix(in srgb, ${statusCol} 8%, transparent)`, borderRadius: 4, lineHeight: "20px",
                  }}>
                    {fileStatusLabel(file.status)}
                  </span>
                  <span style={{ fontFamily: MONO_FONT, fontSize: 12, color: COLORS.textPrimary, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {file.filename}
                  </span>
                  <span style={{ fontFamily: MONO_FONT, fontSize: 11, color: COLORS.success, fontWeight: 600 }}>+{file.additions}</span>
                  <span style={{ fontFamily: MONO_FONT, fontSize: 11, color: COLORS.danger, fontWeight: 600 }}>-{file.deletions}</span>
                </button>
                {isExpanded && filePatch ? (
                  <div style={{ borderBottom: `1px solid ${COLORS.border}`, height: 500 }}>
                    <AdeDiffViewer patch={filePatch} editable={false} className="h-full rounded-none border-0" persistKey="pr-code-tab" />
                  </div>
                ) : isExpanded ? (
                  <div
                    style={{
                      borderBottom: `1px solid ${COLORS.border}`,
                      padding: "10px 14px",
                      fontFamily: MONO_FONT,
                      fontSize: 11,
                      color: COLORS.textDim,
                      background: COLORS.recessedBg,
                    }}
                  >
                    Patch unavailable for this file.
                  </div>
                ) : null}
              </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** The banner for a merge result. A stack merge GitHub queued or still runs is not a failure. */
type MergeRequestOptions = {
  bypassRules?: boolean;
  commitTitle?: string;
  commitBody?: string;
  expectedHeadSha?: string;
};

type MergeRequest = { method: MergeMethod; options: MergeRequestOptions };

type MergeResultBannerHandlers = {
  onDismiss: () => void;
  pr: PrWithConflicts;
  busy: boolean;
  canMergeAgain: boolean;
  bypassing: boolean;
  onMergeAgain: (currentHeadSha: string) => void;
};

const HEAD_CHANGE_VISIBLE_COMMITS = 4;

/** The commits that landed after the user loaded the PR, newest first. */
function HeadChangeCommitList({ change, pr }: { change: LandHeadChange; pr: PrWithConflicts }) {
  const commits = [...change.newCommits].reverse();
  const shown = commits.slice(0, HEAD_CHANGE_VISIBLE_COMMITS);
  const hidden = change.totalNewCommits - shown.length;
  if (shown.length === 0) return null;
  return (
    <ul
      data-testid="pr-merge-head-change-commits"
      style={{ listStyle: "none", margin: "6px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 3 }}
    >
      {shown.map((commit) => (
        <li key={commit.sha} style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0, fontSize: 12 }}>
          <a
            href={`${pr.githubUrl}/commits/${commit.sha}`}
            onClick={(event) => {
              event.preventDefault();
              openLinkFromUi(`${pr.githubUrl}/commits/${commit.sha}`, event);
            }}
            style={{ fontFamily: MONO_FONT, fontSize: 11, color: COLORS.textMuted, textDecoration: "none", flexShrink: 0 }}
          >
            {commit.sha.slice(0, 7)}
          </a>
          <span style={{ color: COLORS.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {commit.title || "(no message)"}
          </span>
          <span style={{ color: COLORS.textMuted, fontSize: 11, flexShrink: 0 }}>
            {[commit.author, commit.committedAt ? formatTimeAgoCompact(commit.committedAt) : null].filter(Boolean).join(" · ")}
          </span>
        </li>
      ))}
      {hidden > 0 ? (
        <li style={{ fontSize: 11, color: COLORS.textMuted }}>+{hidden} more</li>
      ) : null}
    </ul>
  );
}

function headChangeBannerModel(result: LandResult, change: LandHeadChange, handlers: MergeResultBannerHandlers): BannerModel {
  const compareUrl = `https://github.com/${handlers.pr.repoOwner}/${handlers.pr.repoName}/compare/${change.expectedHeadSha}...${change.currentHeadSha}`;
  return {
    id: "pr-merge-result",
    tone: "warning",
    icon: <GitCommit size={16} weight="bold" />,
    // The host words the refusal (new commits vs a force-push).
    title: result.error ?? `PR #${result.prNumber} changed after you loaded it. Nothing was merged.`,
    detail: "Look over what landed, then merge again.",
    extra: <HeadChangeCommitList change={change} pr={handlers.pr} />,
    actions: [
      ...(handlers.canMergeAgain
        ? [{
            label: handlers.bypassing ? "Override & merge with these" : "Merge with these",
            variant: "solid" as const,
            icon: <GitMerge size={12} weight="bold" />,
            busy: handlers.busy,
            onClick: () => handlers.onMergeAgain(change.currentHeadSha),
          }]
        : []),
      // Only the new commits, not the whole PR diff.
      { label: "See what changed", variant: "secondary" as const, href: compareUrl },
    ],
    dismiss: { onDismiss: handlers.onDismiss, label: "Dismiss merge result" },
  };
}

function mergeResultBannerModel(result: LandResult, handlers: MergeResultBannerHandlers): BannerModel {
  const { onDismiss } = handlers;
  if (!result.success && result.headChanged) return headChangeBannerModel(result, result.headChanged, handlers);
  const inFlight = !result.success && (result.mergeStatus === "pending" || result.mergeStatus === "enqueued");
  const stack = result.stackPrNumbers ?? [];
  let title: string;
  if (result.success) {
    title = stack.length > 1
      ? `Merged ${stack.length} stacked PRs (${stack.map((n) => `#${n}`).join(", ")})`
      : `Merged PR #${result.prNumber}`;
  } else if (inFlight) {
    title = result.error ?? "GitHub is merging the stack.";
  } else {
    title = `Failed: ${result.error ?? "unknown"}`;
  }
  return {
    id: "pr-merge-result",
    tone: result.success ? "success" : inFlight ? "accent" : "error",
    busy: inFlight,
    title,
    dismiss: { onDismiss, label: "Dismiss merge result" },
  };
}
