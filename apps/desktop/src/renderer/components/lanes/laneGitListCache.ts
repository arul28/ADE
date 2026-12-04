import type {
  BranchDiffChanges,
  DiffChanges,
  GitCommitSummary,
  GitConflictState,
  GitStashSummary,
  GitUpstreamSyncStatus,
  OpenProjectBinding,
} from "../../../shared/types";
import { createKeyedPromiseCache } from "../../../shared/expiringPromiseCache";
import { deleteAccountOwnedKeys, registerAccountOwnedCache } from "../../state/accountOwnedCaches";

/**
 * The last successful Branch diff and History read for each lane, kept across
 * pane mounts so a revisit paints those rows at once. The same reads run as
 * before, and their result replaces these rows when it lands.
 *
 * Entries are keyed by project (runtime pin) and lane, and each one records the
 * branch it was read for, so a branch change never paints the old branch's rows.
 * Every local git mutation in the lane pane runs `invalidateLaneGitCaches` first,
 * which calls `invalidateLaneGitListCache` and also drops the uncommitted changes.
 * A read that started before any invalidation is never written back, so rows
 * from before a mutation cannot return through a read that was still in flight.
 *
 * The Git pane's other per-lane state (uncommitted changes, stashes, sync and
 * conflict state) is kept here too, under the same scope key.
 */

type LaneGitListEntry = {
  branchRef: string | null;
  branchChanges?: BranchDiffChanges;
  commits?: GitCommitSummary[];
};

export type LaneGitListSnapshot = Pick<LaneGitListEntry, "branchChanges" | "commits">;

const MAX_LANE_GIT_LIST_CACHE_ENTRIES = 20;
const entries = new Map<string, LaneGitListEntry>();
let invalidationEpoch = 0;

export function laneGitListScope(projectKey: string | null | undefined, laneId: string | null): string | null {
  if (!laneId) return null;
  return `${projectKey?.trim() || "__project__"}::${laneId}`;
}

/** Read before a fetch starts and pass it to `writeLaneGitListCache` when the result lands. */
export function laneGitListEpoch(): number {
  return invalidationEpoch;
}

export function readLaneGitListCache(scope: string | null, branchRef: string | null): LaneGitListSnapshot | null {
  if (!scope) return null;
  const entry = entries.get(scope);
  if (!entry) return null;
  entries.delete(scope);
  entries.set(scope, entry);
  if (entry.branchRef !== branchRef) return null;
  return { branchChanges: entry.branchChanges, commits: entry.commits };
}

export function writeLaneGitListCache(
  scope: string | null,
  epochAtStart: number,
  branchRef: string | null,
  patch: LaneGitListSnapshot,
): void {
  if (!scope || epochAtStart !== invalidationEpoch) return;
  const previous = entries.get(scope);
  const base: LaneGitListEntry = previous?.branchRef === branchRef ? previous : { branchRef };
  entries.delete(scope);
  entries.set(scope, { ...base, ...patch });
  while (entries.size > MAX_LANE_GIT_LIST_CACHE_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

function invalidateLaneGitListCache(projectKey: string | null | undefined, laneId: string | null): void {
  invalidationEpoch += 1;
  const scope = laneGitListScope(projectKey, laneId);
  if (scope) entries.delete(scope);
}

/** A fresh read equal to what is already rendered keeps the old object, so React skips the re-render. */
export function isSameListResult<T>(previous: T | null | undefined, next: T): boolean {
  return previous != null && JSON.stringify(previous) === JSON.stringify(next);
}

/* ---- The Git pane's uncommitted changes, stashes and sync state ---- */

type LaneGitActionsCachedState = {
  changes?: DiffChanges;
  stashes: GitStashSummary[];
  syncStatus: GitUpstreamSyncStatus | null;
  forcePushSuggested: boolean;
  conflictState: GitConflictState | null;
  stuckRebase: GitConflictState | null;
  updatedAtMs: number;
};

export const EMPTY_CHANGES: DiffChanges = { unstaged: [], staged: [] };
const MAX_LANE_GIT_ACTIONS_CACHE_ENTRIES = 96;
const laneGitActionsStateByScope = new Map<string, LaneGitActionsCachedState>();

export function readLaneGitActionsCachedState(
  projectKey: string | null | undefined,
  laneId: string | null,
): LaneGitActionsCachedState | null {
  const key = laneGitListScope(projectKey, laneId);
  if (!key) return null;
  const cached = laneGitActionsStateByScope.get(key) ?? null;
  if (!cached) return null;
  laneGitActionsStateByScope.delete(key);
  laneGitActionsStateByScope.set(key, cached);
  return cached;
}

export function patchLaneGitActionsCachedState(
  projectKey: string | null | undefined,
  laneId: string | null,
  patch: Partial<Omit<LaneGitActionsCachedState, "updatedAtMs">>,
): LaneGitActionsCachedState | null {
  const key = laneGitListScope(projectKey, laneId);
  if (!key) return null;
  const previous = laneGitActionsStateByScope.get(key);
  const next: LaneGitActionsCachedState = {
    // A cleared entry keeps `changes` undefined: defaulting it back to the
    // empty placeholder would read as "changes already loaded" on the next mount.
    changes: previous ? previous.changes : EMPTY_CHANGES,
    stashes: previous?.stashes ?? [],
    syncStatus: previous?.syncStatus ?? null,
    forcePushSuggested: previous?.forcePushSuggested ?? false,
    conflictState: previous?.conflictState ?? null,
    stuckRebase: previous?.stuckRebase ?? null,
    ...patch,
    updatedAtMs: Date.now(),
  };
  laneGitActionsStateByScope.delete(key);
  laneGitActionsStateByScope.set(key, next);
  while (laneGitActionsStateByScope.size > MAX_LANE_GIT_ACTIONS_CACHE_ENTRIES) {
    const oldest = laneGitActionsStateByScope.keys().next().value;
    if (!oldest) break;
    laneGitActionsStateByScope.delete(oldest);
  }
  return next;
}

/**
 * Runs before every local git mutation on a lane. Drops the lane's cached
 * Branch diff, History and uncommitted changes, so a remount before the
 * post-mutation refresh lands shows the loading state and never the rows from
 * before the mutation.
 */
export function invalidateLaneGitCaches(projectKey: string | null | undefined, laneId: string | null): void {
  invalidateLaneGitListCache(projectKey, laneId);
  const key = laneGitListScope(projectKey, laneId);
  const cached = key ? laneGitActionsStateByScope.get(key) : undefined;
  if (key && cached?.changes) {
    laneGitActionsStateByScope.set(key, { ...cached, changes: undefined, updatedAtMs: Date.now() });
  }
}

/* ---- One sync-status read per lane at a time ---- */

/** In-flight reads only (`ttlMs: 0`): a settled answer is never handed to a later reader. */
const syncStatusReads = createKeyedPromiseCache<GitUpstreamSyncStatus>({ ttlMs: 0, maxEntries: 32 });
/** Shared commit-list read across LaneDashboard (limit 80) and CommitTimeline (limit 40). */
const recentCommitsReads = createKeyedPromiseCache<GitCommitSummary[]>({ ttlMs: 1_500, maxEntries: 32 });
const SHARED_RECENT_COMMITS_MIN_LIMIT = 80;

/**
 * `git.getSyncStatus` for a lane, shared by the readers that ask at the same
 * moment: opening a lane read it twice (the overview's status line and the Git
 * pane). Only reads in flight are shared, never a settled answer, and a read
 * started before a git mutation (`invalidationEpoch`) never answers one asked
 * after it.
 */
export function readLaneSyncStatusShared(
  laneId: string,
  pin: OpenProjectBinding,
): Promise<GitUpstreamSyncStatus> {
  const key = `${invalidationEpoch}\u0000${pin.key}\u0000${laneId}`;
  return syncStatusReads.read(key, () => window.ade.git.getSyncStatus({ laneId }, pin));
}

/**
 * `git.listRecentCommits` for a lane, shared between the lane overview and the
 * Git pane's CommitTimeline so opening a lane runs one `git log` and one IPC
 * instead of two. Always requests `includeCoAuthors: true` with at least 80
 * commits (when limit <= 80) and slices to the caller's requested limit.
 */
export async function readLaneRecentCommitsShared(
  laneId: string,
  limit: number,
  pin: OpenProjectBinding,
): Promise<GitCommitSummary[]> {
  const fetchLimit = limit <= SHARED_RECENT_COMMITS_MIN_LIMIT ? SHARED_RECENT_COMMITS_MIN_LIMIT : limit;
  const key = `${invalidationEpoch}\u0000${pin.key}\u0000${laneId}\u0000${fetchLimit}`;
  const rows = await recentCommitsReads.read(key, () =>
    window.ade.git.listRecentCommits({ laneId, limit: fetchLimit, includeCoAuthors: true }, pin),
  );
  return rows.length > limit ? rows.slice(0, limit) : rows;
}

// A sign-out or another account: other machines' lanes go, and a read still
// on its way (it holds the old epoch) is never written back.
registerAccountOwnedCache("lanes: Git pane lists and state by copy", () => {
  invalidationEpoch += 1;
  deleteAccountOwnedKeys(entries);
  deleteAccountOwnedKeys(laneGitActionsStateByScope);
  syncStatusReads.clear();
  recentCommitsReads.clear();
});

export function __resetLaneGitListCacheForTests(): void {
  entries.clear();
  syncStatusReads.clear();
  recentCommitsReads.clear();
  laneGitActionsStateByScope.clear();
}
