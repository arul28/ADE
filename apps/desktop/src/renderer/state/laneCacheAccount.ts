import type { AdeAccountStatus } from "../../shared/types";
import { accountSessionState, fetchAccountStatus, subscribeAccountStatus } from "../lib/account";

/**
 * The account a saved lane list belongs to, for the copies that are not this
 * computer's own folders (`appStore.ts` `persistLaneCache`). A lane list read
 * from another machine is account data: one person's lanes must never be read
 * back for another person who signs in on the same computer.
 *
 * - `string`: the signed-in account's user id.
 * - `null`: signed out (a paired machine needs no account).
 * - `undefined`: not known yet. Nothing account-owned is read or written then.
 *
 * The same rule as `accountScopedStorage.ts`: only a real status counts. A
 * status read that failed is "unreadable", which is no answer.
 */
type Scope = string | null | undefined;

let scope: Scope = undefined;
let watching = false;
const listeners = new Set<(next: Scope, previous: Scope) => void>();

function scopeOf(status: AdeAccountStatus): Scope {
  if (status.signedIn) return status.userId?.trim() || undefined;
  return accountSessionState(status) === "unreadable" ? undefined : null;
}

function note(next: Scope): void {
  if (next === undefined || next === scope) return;
  const previous = scope;
  scope = next;
  for (const listener of listeners) listener(next, previous);
}

function watch(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  subscribeAccountStatus((status) => note(scopeOf(status)));
  if (typeof window.ade?.account?.status !== "function") return;
  // The shared status may already be known (another surface read it before
  // this one subscribed): a cached answer comes back without a publish. Only a
  // signed-in answer is taken from the return value; a failed read returns a
  // made-up "signed out", so signed out is believed only when it is published.
  void fetchAccountStatus()
    .then((status) => {
      if (status.signedIn) note(scopeOf(status));
    })
    .catch(() => {});
}

/** The account the saved lane lists of other machines belong to now (see the type above). */
export function laneCacheAccountScope(): Scope {
  watch();
  return scope;
}

/** Runs when the account becomes known, changes, or signs out. */
export function onLaneCacheAccountScopeChange(listener: (next: Scope, previous: Scope) => void): () => void {
  watch();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
