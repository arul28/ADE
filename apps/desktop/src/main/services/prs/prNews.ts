/**
 * How old a change to a pull request can be and still be news.
 *
 * Longer than every normal way to learn of one (the slowest, PR discovery, runs
 * every 30 minutes), so only a gap crosses it: a computer that slept, or a
 * GitHub relay that was down. What DAEX finds after a gap is saved and acted
 * on, but it is not announced: a night of merges is not twenty toasts in the
 * morning.
 */
export const PR_NEWS_MAX_AGE_MS = 40 * 60_000;

/** An unreadable time counts as news: better one toast too many than a lost one. */
export function isPrNews(at: string | null | undefined, nowMs = Date.now()): boolean {
  const atMs = Date.parse(at ?? "");
  return !Number.isFinite(atMs) || nowMs - atMs <= PR_NEWS_MAX_AGE_MS;
}
