import { useSyncExternalStore } from "react";
import { ACCOUNT_SCOPE_ALL } from "../../shared/accountSettingsScope";
import {
  foundFeaturesKey,
  foundAt,
  joinFoundFeatures,
  readFoundFeatures,
  type FoundFeatureId,
  type FoundFeatures,
  type FoundFeaturesRecord,
} from "../../shared/foundFeatures";
import { captureError } from "../../shared/sentry/capture";
import { fetchAccountStatus } from "../lib/account";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

/**
 * The features this account has found (`shared/foundFeatures.ts`), as one
 * window sees them: every writer's key joined, read when the window starts and
 * again whenever the account's settings change (a brain files a find and says
 * so at once; another machine's arrives with the next pull).
 *
 * A few features only a window can see (a home widget added, a grid made, a
 * shortcut rebound) are filed from here with `markFoundHere`, under this
 * window's own key, so they never race a brain's writes.
 *
 * Held in memory only: it is account data, dropped on sign-out or a change of
 * account (`registerAccountOwnedCache`).
 */

type Listener = () => void;
type NewFindListener = (ids: FoundFeatureId[]) => void;

const WINDOW_ID_KEY = "ade.features.windowId.v1";
/** A find older than this when this window first hears of it is old news, not a moment to mark. */
const FRESH_FIND_MS = 10 * 60_000;

let found: FoundFeatures = {};
/** Whether a read has answered under the current account. */
let loaded = false;
let started = false;
let readSeq = 0;
/** Bumped on sign-out or a change of account; a write queued under an older account is dropped. */
let accountEpoch = 0;
const listeners = new Set<Listener>();
const newFindListeners = new Set<NewFindListener>();

let reported = false;
/** A failed read or write is reported once a session; finding a feature is best effort. */
function reportOnce(error: unknown, step: "read" | "write"): void {
  if (reported) return;
  reported = true;
  captureError(error, { tags: { area: "found_features", step }, level: "warning", handled: true });
}

function settings() {
  return typeof window === "undefined" ? undefined : window.ade?.accountSettings;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function announce(ids: FoundFeatureId[]): void {
  if (!ids.length) return;
  for (const listener of newFindListeners) listener(ids);
}

/** Takes a fresh join: what is new since the last one, and found recently, is announced. */
function take(next: FoundFeatures): void {
  const wasLoaded = loaded;
  const now = Date.now();
  const fresh = wasLoaded
    ? (Object.keys(next) as FoundFeatureId[]).filter((id) => found[id] === undefined && now - (next[id] ?? 0) < FRESH_FIND_MS)
    : [];
  found = next;
  loaded = true;
  emit();
  announce(fresh);
}

async function read(): Promise<void> {
  const api = settings();
  if (!api?.list) return;
  const seq = ++readSeq;
  try {
    const result = await api.list({ scope: ACCOUNT_SCOPE_ALL });
    // A newer read (or an account change) overtook this one.
    if (seq !== readSeq || !result.ok) return;
    take(joinFoundFeatures(result.value));
  } catch (error) {
    // Nothing is found, and tips read as they always did.
    reportOnce(error, "read");
  }
}

let rereadTimer: number | null = null;
function scheduleRead(): void {
  if (rereadTimer != null) return;
  // A burst of setting changes is one read.
  rereadTimer = window.setTimeout(() => {
    rereadTimer = null;
    void read();
  }, 250);
}

function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  settings()?.onChanged?.(scheduleRead);
  void read();
}

registerAccountOwnedCache("foundFeatures", () => {
  readSeq += 1;
  accountEpoch += 1;
  found = {};
  loaded = false;
  emit();
  if (started) scheduleRead();
});

function subscribe(listener: Listener): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Feature id → when the account first found it. Empty until the first read answers. */
export function useFoundFeatures(): FoundFeatures {
  return useSyncExternalStore(subscribe, () => found, () => found);
}

export function foundFeaturesNow(): FoundFeatures {
  start();
  return found;
}

export function isFeatureFound(id: string): boolean {
  return foundAt(found, id) !== undefined;
}

/** Called with features found while this window is open (here or on any machine), once each. */
export function onFeaturesFound(listener: NewFindListener): () => void {
  start();
  newFindListeners.add(listener);
  return () => newFindListeners.delete(listener);
}

function windowWriterId(): string | null {
  try {
    const stored = window.localStorage.getItem(WINDOW_ID_KEY);
    if (stored && /^[A-Za-z0-9_-]{8,64}$/.test(stored)) return stored;
    const id = crypto.randomUUID().replace(/-/g, "");
    window.localStorage.setItem(WINDOW_ID_KEY, id);
    return id;
  } catch {
    return null;
  }
}

/** This window's writes, one after another, so two finds in one moment do not overwrite each other. */
let writes: Promise<void> = Promise.resolve();

/**
 * Files a feature only a window can see. Already found (on any machine):
 * nothing is written. Before the first read answers, it waits for one, so a
 * window that just opened does not file what another machine already has.
 * Shown here at once, without waiting for the next read.
 *
 * Every window of this install shares one key (the id lives in
 * localStorage). Two windows writing in the same instant can drop one find;
 * the next use files it again.
 */
export function markFoundHere(id: FoundFeatureId): void {
  start();
  if (found[id] !== undefined) return;
  const api = settings();
  const key = foundFeaturesKey("window", windowWriterId());
  if (!api?.get || !api.set || !key) return;
  const epoch = accountEpoch;
  writes = writes.then(async () => {
    try {
      if (!loaded) await read();
      const status = await fetchAccountStatus().catch(() => null);
      const owner = status?.signedIn ? status.userId?.trim() || null : null;
      // Signed out or switched accounts since the find: it belonged to the old one.
      if (!owner || epoch !== accountEpoch || found[id] !== undefined) return;
      const at = Date.now();
      const current = await api.get({ scope: ACCOUNT_SCOPE_ALL, key });
      // An unread key is not an empty one: writing from nothing would drop its finds.
      if (!current.ok) return;
      const mine = readFoundFeatures(current.value, at);
      if (mine[id] !== undefined || epoch !== accountEpoch) return;
      const value: FoundFeaturesRecord = { v: 1, found: { ...mine, [id]: at } };
      // The brain refuses it if another account signed in meanwhile.
      const written = await api.set({ scope: ACCOUNT_SCOPE_ALL, key, value, expectedAccountUserId: owner });
      if (!written.ok || epoch !== accountEpoch || found[id] !== undefined) return;
      take({ ...found, [id]: at });
    } catch (error) {
      reportOnce(error, "write");
    }
  });
}
