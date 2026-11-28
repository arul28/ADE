import { useCallback, useRef, useState } from "react";
import type { GitHubPrListItem, OpenProjectBinding, PrSummary } from "../../../shared/types";
import { invalidatePrListCache, listPrsCached } from "../../lib/prReadCache";
import { setBounded } from "../../../shared/boundedMap";

/**
 * Page state that outlives the page: the last value the Lanes page held for a
 * machine copy (its pin key), kept in a module cache so a remount (a tab
 * switch back) starts from it instead of an empty value, and a value of one
 * copy is never shown for another. The next read replaces it as before.
 *
 * Kept in memory only, a few entries per cache (one per copy the page showed).
 */
type PinKeyedCache<T> = { entries: Map<string, T>; max: number };

function createPinKeyedCache<T>(max = 8): PinKeyedCache<T> {
  return { entries: new Map(), max };
}

function remember<T>(cache: PinKeyedCache<T>, key: string, value: T): void {
  setBounded(cache.entries, key, value, cache.max);
}

/**
 * `useState`, scoped to `pinKey` and backed by `cache`. A write lands under the
 * pin key current at the time of the write. A null pin key (no copy online)
 * holds `empty` and keeps nothing.
 *
 * A read's answer passes `forPinKey`, the copy the read started for: when the
 * page has moved to another copy since, the answer is dropped, so one copy's
 * rows never land under another's key (functional updates included).
 */
export type PinKeyedSetter<T> = (next: T | ((previous: T) => T), forPinKey?: string | null) => void;

export function usePinKeyedCachedState<T>(
  cache: PinKeyedCache<T>,
  pinKey: string | null,
  empty: T,
): [T, PinKeyedSetter<T>] {
  const kept = (key: string | null): T => (key ? cache.entries.get(key) ?? empty : empty);
  const [state, setState] = useState<{ pinKey: string | null; value: T }>(() => ({ pinKey, value: kept(pinKey) }));
  const pinKeyRef = useRef(pinKey);
  pinKeyRef.current = pinKey;
  const value = state.pinKey === pinKey ? state.value : kept(pinKey);
  const set = useCallback<PinKeyedSetter<T>>((next, forPinKey) => {
    const key = pinKeyRef.current;
    if (forPinKey !== undefined && forPinKey !== key) return;
    setState((previous) => {
      const base = previous.pinKey === key ? previous.value : (key ? cache.entries.get(key) ?? empty : empty);
      const resolved = typeof next === "function" ? (next as (previous: T) => T)(base) : next;
      // Idempotent, so a second run of this updater (strict mode) writes the same.
      if (key) remember(cache, key, resolved);
      return { pinKey: key, value: resolved };
    });
  }, [cache, empty]);
  return [value, set];
}

/**
 * The tab copy's PR rows and its GitHub snapshot rows, by pin key: the Lanes
 * page's chips and the lane overview's PR card read the same two lists, so
 * both start from the last one either of them saw.
 */
export const lanePrRowsByPin = createPinKeyedCache<PrSummary[]>();
export const laneGithubPrRowsByPin = createPinKeyedCache<GitHubPrListItem[]>();
export const EMPTY_LANE_PR_ROWS: PrSummary[] = [];
export const EMPTY_LANE_GITHUB_PR_ROWS: GitHubPrListItem[] = [];

/** How long one "has it changed?" read of the PR list answers every reader that asks. */
const PR_ROWS_REVALIDATE_SHARE_MS = 2_000;
const prRowsRevalidatedAt = new Map<string, number>();

/**
 * The tab copy's PR list, asked of its machine again (as "has it changed?",
 * so an unchanged list costs a signature): the chips and PR card on screen are
 * the last known rows, and this replaces them. Readers that ask within a
 * moment of each other (the page and the lane overview on one open) share
 * that one read instead of each starting its own.
 */
export function revalidateLanePrRows(options: {
  projectRoot: string | null;
  pin: OpenProjectBinding | null;
  bindingKey: string | null;
}): Promise<PrSummary[]> {
  const key = options.pin?.key ?? "";
  const nowMs = Date.now();
  if (nowMs - (prRowsRevalidatedAt.get(key) ?? 0) >= PR_ROWS_REVALIDATE_SHARE_MS) {
    prRowsRevalidatedAt.set(key, nowMs);
    invalidatePrListCache(options);
  }
  return listPrsCached(options);
}
