import { useEffect, useRef, useSyncExternalStore } from "react";
import { captureError } from "../../shared/sentry/capture";
import { isAccountReadCurrent, onAccountScopeChange, type AccountReadStamp } from "./accountScopedStorage";

/**
 * The caches of data read through another machine's copy, which belongs to
 * the account signed in when it was read (the person's machines and their
 * ADE Cloud lanes).
 *
 * The rule: on a sign-out or a change of account, nothing read through
 * another machine's copy under the previous account stays in memory or on
 * screen. Each such cache registers its `drop` here once; one account
 * listener runs them all, then moves `useAccountOwnedDropEpoch`, so a mounted
 * view clears what it holds and reads again under the new account
 * (`useOnAccountOwnedDrop`, `useAccountOwnedReadEpoch`). A read that started
 * before the change must not refill a cache after it: its reader takes
 * `accountReadStamp()` when the read starts and keeps the answer only while
 * `isReadStillOwned(copyKey, stamp)`. A reader that drops an answer this way
 * reads again (the drop moves the epoch its read keys on); it never shows the
 * dropped answer as an empty result.
 *
 * This computer's own copies (`local:` pin keys, this disk's folders) are not
 * account data and stay.
 */

/** This computer's own copy: a `local:` pin key, or one of this disk's folders (`/…`, `C:\…`, `\\server\…`). */
function isThisComputerCopyKey(key: string): boolean {
  return key.startsWith("local:") || /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(key);
}

/**
 * Whether a cache key names (or starts with) another machine's copy: a pin
 * key (`remote:<target>:<project>`), a project state key, or a key built from
 * one (`${pinKey}::${laneId}`).
 */
export function isAccountOwnedCopyKey(key: string | null | undefined): boolean {
  const trimmed = typeof key === "string" ? key.trim() : "";
  return trimmed.length > 0 && !isThisComputerCopyKey(trimmed);
}

/**
 * Whether an answer read through the copy `copyKey` under `stamp` may still be
 * kept and shown: always for this computer's own copy; for another machine's,
 * until the account changes after the read started (a read started before the
 * account was first known counts for that first account:
 * `isAccountReadCurrent`).
 */
export function isReadStillOwned(copyKey: string | null | undefined, stamp: AccountReadStamp): boolean {
  return !isAccountOwnedCopyKey(copyKey) || isAccountReadCurrent(stamp);
}

/**
 * Deletes every key of `map` that names another machine's copy. `copyKeyOf`
 * reads the copy back out of a composite key; give the one function that sits
 * beside the key's builder, so a change to the key's format cannot quietly
 * stop the drop from matching. Without it the key is the copy key itself.
 */
export function deleteAccountOwnedKeys<K>(map: Map<K, unknown>, copyKeyOf?: (key: K) => string | null): void {
  for (const key of [...map.keys()]) {
    const copyKey = copyKeyOf ? copyKeyOf(key) : (key as unknown as string);
    if (isAccountOwnedCopyKey(copyKey)) map.delete(key);
  }
}

const drops = new Map<string, () => void>();
let dropEpoch = 0;
const epochListeners = new Set<() => void>();

/** Registers the cache `name`'s drop (it deletes its entries of other machines' copies). Answers the unregister. */
export function registerAccountOwnedCache(name: string, drop: () => void): () => void {
  drops.set(name, drop);
  return () => {
    if (drops.get(name) === drop) drops.delete(name);
  };
}

// The preload keeps reads per copy (`stableReadCacheStamp` in `preload.ts`):
// another account that reaches the same machine reaches the same copy key, so
// they go with the account's other machine reads. The hosted web client has
// no such caches.
registerAccountOwnedCache("preloadReadCaches", () => window.ade?.app?.dropAccountOwnedReads?.());

onAccountScopeChange(() => {
  for (const [name, drop] of drops) {
    try {
      drop();
    } catch (error) {
      // One cache failing to drop must not keep the others. It may still hold
      // the last account's data, so it is reported (once per account change).
      captureError(error, { fingerprint: ["account-owned-caches", "drop-failed", name], tags: { cache: name } });
    }
  }
  dropEpoch += 1;
  for (const listener of epochListeners) listener();
});

function subscribeDropEpoch(onChange: () => void): () => void {
  epochListeners.add(onChange);
  return () => epochListeners.delete(onChange);
}

function readDropEpoch(): number {
  return dropEpoch;
}

/** Moves each time the caches were dropped: a mounted view keyed on it clears and reads again. */
export function useAccountOwnedDropEpoch(): number {
  return useSyncExternalStore(subscribeDropEpoch, readDropEpoch, readDropEpoch);
}

/**
 * The drop epoch for a read of the copy `copyKey`: it moves on each drop for
 * another machine's copy and stays 0 for this computer's own, so a read
 * effect that lists it runs again exactly when its copy's data was dropped.
 */
export function useAccountOwnedReadEpoch(copyKey: string | null | undefined): number {
  const epoch = useAccountOwnedDropEpoch();
  return isAccountOwnedCopyKey(copyKey) ? epoch : 0;
}

/**
 * Runs `reset` after each drop, while the view shows another machine's copy
 * `copyKey` (not on mount): the view clears what it holds of that copy. Its
 * reads key on `useAccountOwnedReadEpoch` to run again.
 */
export function useOnAccountOwnedDrop(copyKey: string | null | undefined, reset: () => void): void {
  const epoch = useAccountOwnedDropEpoch();
  const seenRef = useRef(epoch);
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    if (seenRef.current === epoch) return;
    seenRef.current = epoch;
    if (isAccountOwnedCopyKey(copyKey)) resetRef.current();
  }, [copyKey, epoch]);
}
