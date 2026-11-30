/**
 * How long what a parked view read stays current: a project page kept mounted
 * behind another project, a tab switched away from and back, a banner whose
 * scope went to the back. Shown again inside this window, the view repeats no
 * read, because nothing it holds has had time to change; past it, the view
 * revalidates behind what it shows. One number for every such view, so two
 * parts of one screen never disagree about whether a return is fresh.
 */
export const PARKED_FRESH_MS = 5_000;

/** True when `atMs` (a park, a read, a switch) is less than `windowMs` before `nowMs`. Null or undefined is never fresh. */
export function isFreshSince(
  atMs: number | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = PARKED_FRESH_MS,
): boolean {
  return atMs != null && nowMs - atMs < windowMs;
}
