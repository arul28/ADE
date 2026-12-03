/**
 * The PR watches a resting DAEX Cloud computer still has: the list it hands
 * to the account server (which wakes it on news), and the wake it sets for
 * itself when the server can't watch them.
 */

import type { CloudPrWatchInput } from "../../../../account-directory/src/cloud/contract";
import { CLOUD_PR_WAKE_MAX_PER_COMPUTER } from "../../../../account-directory/src/cloud/contract";
import type { PrWatchRestSnapshot } from "../../../../desktop/src/main/services/prs/prWatchService";

/** A resting computer whose PR watches the server can't watch wakes this long after the rest while CI still runs on one. */
export const CLOUD_PR_WATCH_REST_WAKE_PENDING_MS = 3 * 60_000;
/** The same with no CI running (a review, a comment, a merge can still come). */
export const CLOUD_PR_WATCH_REST_WAKE_MS = 10 * 60_000;
/**
 * The same on a DAEX Cloud Mac, whatever CI does: each wake starts a new Mac
 * session, so a shorter wait would keep it running most of the time.
 */
export const CLOUD_MAC_PR_WATCH_REST_WAKE_MS = 30 * 60_000;

/**
 * The rest wake (`restWakeAfterMs`) for live PR watches: none when there are
 * none or the account server watches them (it wakes the computer on news),
 * else {@link CLOUD_MAC_PR_WATCH_REST_WAKE_MS} on a Mac,
 * {@link CLOUD_PR_WATCH_REST_WAKE_PENDING_MS} while CI runs on one, and
 * {@link CLOUD_PR_WATCH_REST_WAKE_MS} otherwise. A list that could not be read
 * (`readFailed`) is unknown, not empty: the computer still wakes itself.
 */
export function prWatchRestWakeAfterMs(args: {
  watches: ReadonlyArray<{ checksPending: boolean }>;
  serverWatched: boolean;
  onMac: boolean;
  readFailed?: boolean;
}): number | null {
  if (args.serverWatched) return null;
  if (args.watches.length === 0 && !args.readFailed) return null;
  if (args.onMac) return CLOUD_MAC_PR_WATCH_REST_WAKE_MS;
  return args.watches.some((watch) => watch.checksPending)
    ? CLOUD_PR_WATCH_REST_WAKE_PENDING_MS
    : CLOUD_PR_WATCH_REST_WAKE_MS;
}

/** GitHub's rules for an owner login: letters, digits, `-` and `_`, 39 at most. */
const REPO_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
/** A full SHA-1 or SHA-256 commit id. */
const HEAD_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const timeOf = (at: string | null | undefined): number => {
  const parsed = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

/**
 * The PRs a resting computer hands to the server (`CloudPrWatchInput`): one
 * per PR however many chats watch it, with CI pending when any watch still
 * waits on it, the newest `updatedAt`, and the head SHA seen with it (the
 * other's when that one has none). A watch with a repository the server
 * would refuse is left out, so it never costs the others theirs; a head SHA
 * that is no commit id goes as none. At most
 * {@link CLOUD_PR_WAKE_MAX_PER_COMPUTER}: PRs waiting on CI first, then the
 * most recently changed. `capped` when a valid PR was left out by that limit:
 * the server then watches only part of the list, so the computer keeps its
 * own wake for the rest.
 */
export function restPrWakeWatches(snapshots: readonly PrWatchRestSnapshot[]): {
  watches: CloudPrWatchInput[];
  capped: boolean;
} {
  const byPr = new Map<string, CloudPrWatchInput>();
  for (const snapshot of snapshots) {
    const repoOwner = snapshot.repoOwner?.trim() ?? "";
    const repoName = snapshot.repoName?.trim() ?? "";
    if (!REPO_OWNER.test(repoOwner)) continue;
    if (!REPO_NAME.test(repoName) || repoName === "." || repoName === "..") continue;
    if (!Number.isInteger(snapshot.githubPrNumber) || snapshot.githubPrNumber <= 0) continue;
    const headSha = snapshot.headSha?.trim() || null;
    const key = `${repoOwner.toLowerCase()}/${repoName.toLowerCase()}#${snapshot.githubPrNumber}`;
    const next: CloudPrWatchInput = {
      repoOwner,
      repoName,
      prNumber: snapshot.githubPrNumber,
      headSha: headSha && HEAD_SHA.test(headSha) ? headSha : null,
      updatedAt: snapshot.updatedAt?.trim() || null,
      checksPending: snapshot.checksPending,
    };
    const seen = byPr.get(key);
    if (!seen) {
      byPr.set(key, next);
      continue;
    }
    const [newer, older] = timeOf(next.updatedAt) > timeOf(seen.updatedAt) ? [next, seen] : [seen, next];
    byPr.set(key, {
      ...newer,
      headSha: newer.headSha ?? older.headSha ?? null,
      checksPending: Boolean(seen.checksPending || next.checksPending),
    });
  }
  const sorted = [...byPr.values()]
    .sort((a, b) => Number(Boolean(b.checksPending)) - Number(Boolean(a.checksPending))
      || timeOf(b.updatedAt) - timeOf(a.updatedAt)
      || `${a.repoOwner}/${a.repoName}#${a.prNumber}`.localeCompare(`${b.repoOwner}/${b.repoName}#${b.prNumber}`));
  return {
    watches: sorted.slice(0, CLOUD_PR_WAKE_MAX_PER_COMPUTER),
    capped: sorted.length > CLOUD_PR_WAKE_MAX_PER_COMPUTER,
  };
}
