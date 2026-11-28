import { useSyncExternalStore } from "react";
import { onAccountScopeChange } from "./accountScopedStorage";

/**
 * The caches of data read through another machine's copy, which belongs to
 * the account signed in when it was read (the person's machines and their
 * ADE Cloud lanes).
 *
 * The rule: on a sign-out or a change of account, nothing read through
 * another machine's copy under the previous account stays in memory or on
 * screen. Each such cache registers its `drop` here once; one account
 * listener runs them all, then moves `useAccountOwnedDropEpoch`, so a mounted
 * view clears what it holds and reads again under the new account. A read
 * that started before the change must not refill a cache after it: its writer
 * takes `accountReadStamp()` when the read starts and writes only while
 * `isAccountReadCurrent(stamp)` (`accountScopedStorage.ts`).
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

/** Deletes every key of `map` that names another machine's copy. */
export function deleteAccountOwnedKeys(map: Map<string, unknown>): void {
  for (const key of [...map.keys()]) if (isAccountOwnedCopyKey(key)) map.delete(key);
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

onAccountScopeChange(() => {
  for (const drop of drops.values()) {
    try {
      drop();
    } catch {
      // One cache failing to drop must not keep the others.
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
