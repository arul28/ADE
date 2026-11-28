import { useCallback, useRef, useState } from "react";
import type { GitHubPrListItem, OpenProjectBinding, PrSummary } from "../../../shared/types";
import { invalidatePrListCache, listPrsCached } from "../../lib/prReadCache";
import { setBounded } from "../../../shared/boundedMap";
import { accountReadStamp, type AccountReadStamp } from "../../state/accountScopedStorage";
import {
  deleteAccountOwnedKeys,
  isAccountOwnedCopyKey,
  isReadStillOwned,
  registerAccountOwnedCache,
  useAccountOwnedDropEpoch,
} from "../../state/accountOwnedCaches";

/**
 * Page state that outlives the page: the last value the Lanes page held for a
 * machine copy (its pin key), kept in a module cache so a remount (a tab
 * switch back) starts from it instead of an empty value, and a value of one
 * copy is never shown for another. The next read replaces it as before.
 *
 * Kept in memory only, a few entries per cache (one per copy the page showed).
 * Another machine's entries go on a sign-out or a change of account
 * (`accountOwnedCaches.ts`), and so does what a mounted page shows of them.
 */
type PinKeyedCache<T> = { entries: Map<string, T>; max: number };

const pinKeyedCaches: PinKeyedCache<unknown>[] = [];

function createPinKeyedCache<T>(max = 8): PinKeyedCache<T> {
  const cache: PinKeyedCache<T> = { entries: new Map(), max };
  pinKeyedCaches.push(cache as PinKeyedCache<unknown>);
  return cache;
}

function remember<T>(cache: PinKeyedCache<T>, key: string, value: T): void {
  setBounded(cache.entries, key, value, cache.max);
}

/**
 * `useState`, scoped to `pinKey` and backed by `cache`. A write lands under the
 * pin key current at the time of the write. A null pin key (no copy online)
 * holds `empty` and keeps nothing.
 *
 * Every write names the read it answers (`pinReadTicket`, taken when the read
 * starts): when the page has moved to another copy since, or the account
 * changed since a read of another machine's copy started, the write is
 * dropped, so one copy's rows never land under another's key, and one
 * account's rows never under the next one's (functional updates included).
 */
export type PinReadTicket = { readonly pinKey: string | null; readonly account: AccountReadStamp };

/** Taken when a read for the copy `pinKey` starts; its answer is written with it. */
export function pinReadTicket(pinKey: string | null): PinReadTicket {
  return { pinKey, account: accountReadStamp() };
}

export type PinKeyedSetter<T> = (next: T | ((previous: T) => T), readFor: PinReadTicket) => void;

export function usePinKeyedCachedState<T>(
  cache: PinKeyedCache<T>,
  pinKey: string | null,
  empty: T,
): [T, PinKeyedSetter<T>] {
  const kept = (key: string | null): T => (key ? cache.entries.get(key) ?? empty : empty);
  // Another machine's value held on screen goes with its cache entry on an account change.
  const dropEpoch = useAccountOwnedDropEpoch();
  const [state, setState] = useState<{ pinKey: string | null; epoch: number; value: T }>(
    () => ({ pinKey, epoch: dropEpoch, value: kept(pinKey) }),
  );
  const pinKeyRef = useRef(pinKey);
  pinKeyRef.current = pinKey;
  const epochRef = useRef(dropEpoch);
  epochRef.current = dropEpoch;
  const current = (held: { pinKey: string | null; epoch: number }, key: string | null, epoch: number) =>
    held.pinKey === key && (held.epoch === epoch || !isAccountOwnedCopyKey(key));
  const value = current(state, pinKey, dropEpoch) ? state.value : kept(pinKey);
  const set = useCallback<PinKeyedSetter<T>>((next, readFor) => {
    const key = pinKeyRef.current;
    if (readFor.pinKey !== key) return;
    // Dropped for an account change: the reader's read runs again on the drop
    // (`useAccountOwnedReadEpoch` in its deps), so this is never left empty.
    if (!isReadStillOwned(key, readFor.account)) return;
    const epoch = epochRef.current;
    setState((previous) => {
      const base = current(previous, key, epoch) ? previous.value : (key ? cache.entries.get(key) ?? empty : empty);
      const resolved = typeof next === "function" ? (next as (previous: T) => T)(base) : next;
      // Idempotent, so a second run of this updater (strict mode) writes the same.
      if (key) remember(cache, key, resolved);
      return { pinKey: key, epoch, value: resolved };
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

registerAccountOwnedCache("lanes: PR chips and GitHub rows by copy", () => {
  for (const cache of pinKeyedCaches) deleteAccountOwnedKeys(cache.entries);
  deleteAccountOwnedKeys(prRowsRevalidatedAt);
});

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
