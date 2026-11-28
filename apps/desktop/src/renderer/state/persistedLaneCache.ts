import type { LaneListSnapshot, LaneSummary } from "../../shared/types";
import { isWebClientMode } from "../lib/webClientMode";
import {
  accountReadStamp,
  accountScope,
  isAccountReadCurrent,
  onAccountScope,
  type AccountReadStamp,
} from "./accountScopedStorage";
import { isAccountOwnedCopyKey } from "./accountOwnedCaches";

/**
 * The lane list of each project tab, saved for the next launch so the tab's
 * list shows before its machine answers (`appStore.ts` reads and writes it).
 *
 * - **This computer's folders** (`/…`, `C:\…`, `\\server\…`) are this disk's,
 *   whoever is signed in.
 * - **Another machine's copy** (`remote:<target>:<project>`, a saved binding's
 *   key) is account data: it is saved with the account it was read under (the
 *   list's read stamp, `stampLaneList`) and read back only for that account.
 *   A list with no stamp, or a stamp from before an account change, is never
 *   saved. While the account is not known, nothing of it is read or written;
 *   a restore asked for then waits and runs the moment the account is known
 *   (`onPendingLaneCacheRestore`). A sign-out or another account drops the
 *   last one's lists.
 * - **The hosted web client** keeps none (a browser can be shared) and drops
 *   any an older build left.
 */

const LANE_CACHE_STORAGE_PREFIX = "ade.laneCache.v1:";
const LANE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Re-save an unchanged list this often, so its `savedAt` never ages out of the TTL while ADE runs. */
const LANE_CACHE_RESAVE_MS = 60 * 60 * 1000;

export type WarmLaneCache = { lanes: LaneSummary[]; laneSnapshots: LaneListSnapshot[] };

function normalizeKey(projectRoot: string | null | undefined): string {
  return typeof projectRoot === "string" ? projectRoot.trim() : "";
}

function laneCacheStorageKey(projectKey: string): string {
  return `${LANE_CACHE_STORAGE_PREFIX}${encodeURIComponent(projectKey)}`;
}

function isLaneSummaryCandidate(value: unknown): value is LaneSummary {
  if (!value || typeof value !== "object") return false;
  const lane = value as Partial<LaneSummary>;
  return typeof lane.id === "string"
    && lane.id.trim().length > 0
    && typeof lane.name === "string"
    && lane.name.trim().length > 0;
}

function isThisComputerLaneCacheKey(projectKey: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(projectKey);
}

/**
 * Who a saved lane list may be read back for: `null` for this computer's own
 * folders, `{ owner }` for another machine's copy, `undefined` while the
 * account is not known (then nothing account-owned is read or written).
 */
function laneCacheOwnerFor(projectKey: string): { owner: string | null } | null | undefined {
  if (isThisComputerLaneCacheKey(projectKey)) return null;
  const scope = accountScope();
  return scope === undefined ? undefined : { owner: scope };
}

/** Whether a project key's lane list is account data (another machine's copy), not this disk's. */
export function isAccountOwnedLaneCacheKey(projectKey: string | null | undefined): boolean {
  return isAccountOwnedCopyKey(projectKey);
}

/**
 * The account a lane list was read under, taken when the read starts: null for
 * this computer's own folders (anyone's), else the account's read stamp.
 */
export type LaneListReadAccount = AccountReadStamp | null;

export function laneListReadAccount(projectKey: string | null | undefined): LaneListReadAccount {
  if (!isAccountOwnedLaneCacheKey(projectKey)) return null;
  watchAccount();
  return accountReadStamp();
}

/**
 * Whether a read's answer may still be shown: false once another account (or
 * none) signed in after a known account's read started, because the answer is
 * that account's. A read that started before any account was known has no
 * owner to lose and is shown; it is never saved (`laneCacheOwnerOf`).
 */
export function laneListReadStillOwned(startedFor: LaneListReadAccount): boolean {
  if (!startedFor || startedFor.scope === undefined) return true;
  return isAccountReadCurrent(startedFor);
}

/**
 * The read stamp of each lane list the store holds, beside the list itself
 * (keyed by the list, so every store and cache entry that shares the list
 * shares its stamp). A list ADE did not stamp has no account to be saved for.
 */
const laneListStamps = new WeakMap<readonly LaneSummary[], LaneListReadAccount>();

/** Records which account `lanes` was read under (`laneListReadAccount` when its read started). */
export function stampLaneList(lanes: readonly LaneSummary[], readFor: LaneListReadAccount): void {
  laneListStamps.set(lanes, readFor);
}

/** The account `lanes` was read under; undefined when nothing stamped it. */
export function laneListStamp(lanes: readonly LaneSummary[]): LaneListReadAccount | undefined {
  return laneListStamps.get(lanes);
}

/**
 * Who a list may be saved for: null for this computer's own folders (no
 * owner); `{ owner }` for another machine's copy read under that account,
 * still the one signed in; undefined when it may not be saved at all.
 */
function laneCacheOwnerOf(
  projectKey: string,
  readFor: LaneListReadAccount | undefined,
): { owner: string | null } | null | undefined {
  if (!isAccountOwnedLaneCacheKey(projectKey)) return null;
  // No stamp: nobody can say whose list it is.
  if (!readFor) return undefined;
  // Read before any account was known: it belongs to none.
  if (readFor.scope === undefined) return undefined;
  // Another account (or none) signed in since it was read.
  if (!isAccountReadCurrent(readFor)) return undefined;
  return { owner: readFor.scope };
}

let webLaneCacheSwept = false;

function sweepWebLaneCache(): void {
  if (webLaneCacheSwept) return;
  webLaneCacheSwept = true;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(LANE_CACHE_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** The list each project's lane cache last saved, and when. */
const persistedLaneCacheByProject = new Map<string, { lanes: LaneSummary[]; savedAt: number }>();

/** Only `keepOwner`'s lists of other machines stay (this computer's own folders always do). */
function dropAccountLaneCaches(keepOwner: string | null): void {
  try {
    const drop: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(LANE_CACHE_STORAGE_PREFIX)) continue;
      const projectKey = decodeURIComponent(key.slice(LANE_CACHE_STORAGE_PREFIX.length));
      if (isThisComputerLaneCacheKey(projectKey)) continue;
      let owner: unknown;
      try {
        owner = (JSON.parse(window.localStorage.getItem(key) ?? "null") as { owner?: unknown } | null)?.owner;
      } catch {
        owner = undefined;
      }
      if (owner !== keepOwner) drop.push(key);
    }
    for (const key of drop) window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable: nothing was kept.
  }
  for (const projectKey of [...persistedLaneCacheByProject.keys()]) {
    if (!isThisComputerLaneCacheKey(projectKey)) persistedLaneCacheByProject.delete(projectKey);
  }
}

/**
 * Another machine's lists a restore asked for before the account was known.
 * At launch the tab can restore before the account status answers: both are
 * reads that start when the window loads, and nothing orders them.
 */
const pendingRestoreKeys = new Set<string>();
const restoreAppliers = new Set<(projectKey: string, cache: WarmLaneCache) => void>();

/**
 * Registers what a deferred restore does with a list once the account is
 * known (`appStore.ts` fills the store still showing that project with no
 * lanes, never over a list a live read delivered).
 */
export function onPendingLaneCacheRestore(apply: (projectKey: string, cache: WarmLaneCache) => void): () => void {
  restoreAppliers.add(apply);
  return () => restoreAppliers.delete(apply);
}

let watchingAccount = false;

/**
 * From the first read or save on: at the first answer and every change after
 * it, only that account's lists stay, and the restores that waited for the
 * answer run.
 */
function watchAccount(): void {
  if (watchingAccount) return;
  watchingAccount = true;
  onAccountScope((next) => {
    if (next === undefined) return;
    dropAccountLaneCaches(next);
    if (pendingRestoreKeys.size === 0) return;
    const keys = [...pendingRestoreKeys];
    pendingRestoreKeys.clear();
    for (const projectKey of keys) {
      const cache = readPersistedLaneCache(projectKey);
      if (!cache) continue;
      for (const apply of restoreAppliers) apply(projectKey, cache);
    }
  });
}

export function readPersistedLaneCache(projectRoot: string | null | undefined): WarmLaneCache | null {
  const projectKey = normalizeKey(projectRoot);
  if (!projectKey) return null;
  if (isWebClientMode()) {
    sweepWebLaneCache();
    return null;
  }
  watchAccount();
  try {
    const raw = window.localStorage.getItem(laneCacheStorageKey(projectKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; lanes?: unknown; owner?: unknown };
    const savedAt = typeof parsed.savedAt === "number" ? parsed.savedAt : 0;
    if (!savedAt || Date.now() - savedAt > LANE_CACHE_TTL_MS) {
      window.localStorage.removeItem(laneCacheStorageKey(projectKey));
      return null;
    }
    const ownership = laneCacheOwnerFor(projectKey);
    // Not known yet whose this window is: an account-owned list stays unread
    // now, and is restored the moment the account is known (above).
    if (ownership === undefined) {
      pendingRestoreKeys.add(projectKey);
      return null;
    }
    if (ownership) {
      // A list with no owner is an older build's, saved before lists named
      // their account: nobody can say whose it is, so it goes.
      if (!("owner" in parsed) || parsed.owner !== ownership.owner) {
        if (!("owner" in parsed)) window.localStorage.removeItem(laneCacheStorageKey(projectKey));
        return null;
      }
    }
    if (!Array.isArray(parsed.lanes)) return null;
    const lanes = parsed.lanes.filter(isLaneSummaryCandidate);
    if (lanes.length === 0) return null;
    // Read back for the account it was saved for: that account is its stamp.
    stampLaneList(lanes, ownership ? accountReadStamp() : null);
    return { lanes, laneSnapshots: [] };
  } catch {
    return null;
  }
}

/**
 * Saves the lane list for the next launch. Writes nothing on the hosted web
 * client. Another machine's copy is saved with the account `readFor` says it
 * was read under (`laneListReadAccount` when its read started, or the list's
 * `laneListStamp`), only while that account is still the one signed in, and
 * never without a stamp: the account current when the write runs is never
 * used. Answers whether it wrote.
 */
export function persistLaneCache(
  projectRoot: string | null | undefined,
  lanes: LaneSummary[],
  readFor: LaneListReadAccount | undefined,
): boolean {
  const projectKey = normalizeKey(projectRoot);
  if (!projectKey || lanes.length === 0) return false;
  if (isWebClientMode()) {
    sweepWebLaneCache();
    return false;
  }
  watchAccount();
  const ownership = laneCacheOwnerOf(projectKey, readFor);
  if (ownership === undefined) return false;
  try {
    window.localStorage.setItem(
      laneCacheStorageKey(projectKey),
      JSON.stringify({ savedAt: Date.now(), lanes, ...(ownership ? { owner: ownership.owner } : {}) }),
    );
    return true;
  } catch {
    // localStorage can be unavailable or full; the in-memory cache still works.
    return false;
  }
}

/**
 * `persistLaneCache`, skipped when this exact list was saved in the last hour.
 * A lane refresh runs on many events; most return the same lanes, and each
 * save serializes every lane into localStorage on the main thread.
 */
export function persistLaneCacheIfChanged(
  projectRoot: string | null | undefined,
  lanes: LaneSummary[],
  readFor: LaneListReadAccount | undefined,
): void {
  const projectKey = normalizeKey(projectRoot);
  if (!projectKey) return;
  const last = persistedLaneCacheByProject.get(projectKey);
  const now = Date.now();
  if (last?.lanes === lanes && now - last.savedAt < LANE_CACHE_RESAVE_MS) return;
  // Only a list that was written counts as saved: one held back until the
  // account is known is written by the next refresh.
  if (persistLaneCache(projectKey, lanes, readFor)) persistedLaneCacheByProject.set(projectKey, { lanes, savedAt: now });
}

export function removePersistedLaneCache(projectRoot: string | null | undefined): void {
  const projectKey = normalizeKey(projectRoot);
  if (!projectKey) return;
  persistedLaneCacheByProject.delete(projectKey);
  try {
    window.localStorage.removeItem(laneCacheStorageKey(projectKey));
  } catch {
    // ignore
  }
}
