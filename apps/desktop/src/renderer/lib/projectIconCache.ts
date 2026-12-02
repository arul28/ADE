import type { ProjectIcon } from "../../shared/types";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";
import { accountScopedCopy } from "../state/accountScopedStorage";

// Bounded LRU so we don't accumulate icons for every project ever opened in
// long-lived sessions. 24 entries keeps the working set hot for typical usage
// (current project + a few recents in the tab list) without unbounded growth.
const PROJECT_ICON_CACHE_MAX = 24;
const projectIconCache = new Map<string, ProjectIcon>();

export function getProjectIconFromCache(rootPath: string): ProjectIcon | undefined {
  const cached = projectIconCache.get(rootPath);
  if (cached === undefined) return undefined;
  // Touch on read to mark as most-recently-used.
  projectIconCache.delete(rootPath);
  projectIconCache.set(rootPath, cached);
  return cached;
}

export function setProjectIconCache(rootPath: string, icon: ProjectIcon): void {
  if (projectIconCache.has(rootPath)) {
    projectIconCache.delete(rootPath);
  } else if (projectIconCache.size >= PROJECT_ICON_CACHE_MAX) {
    // Map iteration order is insertion order, so the first key is the LRU.
    const oldestKey = projectIconCache.keys().next().value;
    if (oldestKey !== undefined) {
      projectIconCache.delete(oldestKey);
    }
  }
  projectIconCache.set(rootPath, icon);
}

/**
 * Project icons read from this cache. When the icon dialog changes a
 * project's icon, it updates the cache and tells every subscriber for that
 * root to read it again.
 */
const projectIconListeners = new Set<(rootPath: string) => void>();

export function publishProjectIcon(rootPath: string, icon: ProjectIcon): void {
  setProjectIconCache(rootPath, icon);
  for (const listener of projectIconListeners) listener(rootPath);
}

/** Calls `onChange` whenever the icon of `rootPath` changes. Returns the unsubscribe. */
export function subscribeProjectIcon(rootPath: string, onChange: () => void): () => void {
  const listener = (changedRoot: string) => {
    if (changedRoot === rootPath) onChange();
  };
  projectIconListeners.add(listener);
  return () => {
    projectIconListeners.delete(listener);
  };
}

/**
 * The last icon seen for a project on another machine (or DAEX Cloud), so its
 * tab keeps its logo while that machine is offline, also after a restart.
 * Keyed by the repository's record scope (`repo:…`) and the copy's binding
 * key (a project with no Git origin). Another machine's data, so it belongs to
 * the account: saved under the signed-in account (`accountScopedCopy`, never
 * on the hosted web client) and dropped on a sign-out or a change of account.
 */
const REMOTE_ICON_STORAGE_KEY = "ade.remoteProjectIcons.v1";
const REMOTE_ICON_MAX = 24;
const REMOTE_ICON_MAX_CHARS = 32 * 1024;
const REMOTE_ICON_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/;

type IconKeys = readonly (string | null | undefined)[];

let remoteIcons: Map<string, string> | null = null;
let remoteIconCopy: ReturnType<typeof accountScopedCopy> | null = null;

function isSafeIconDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.length <= REMOTE_ICON_MAX_CHARS && REMOTE_ICON_DATA_URL_RE.test(value);
}

function trimToMax(store: Map<string, string>): void {
  while (store.size > REMOTE_ICON_MAX) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) return;
    store.delete(oldest);
  }
}

/** The saved entries, oldest first: anything malformed is skipped. */
function parseSaved(saved: unknown): [string, string][] {
  if (!Array.isArray(saved)) return [];
  return saved.filter((entry): entry is [string, string] =>
    Array.isArray(entry) && typeof entry[0] === "string" && entry[0].length > 0 && isSafeIconDataUrl(entry[1]));
}

function remoteIconStore(): Map<string, string> {
  if (remoteIcons) return remoteIcons;
  const store = new Map<string, string>();
  remoteIcons = store;
  if (typeof window === "undefined") return store;
  try {
    remoteIconCopy = accountScopedCopy({
      key: REMOTE_ICON_STORAGE_KEY,
      // The account's saved icons come back under what this session saw since.
      restore: (saved) => {
        const live = [...store];
        store.clear();
        for (const [key, dataUrl] of [...parseSaved(saved), ...live]) {
          store.delete(key);
          store.set(key, dataUrl);
        }
        trimToMax(store);
      },
      forget: () => store.clear(),
    });
  } catch {
    // Storage unavailable: the icons last for this session.
  }
  return store;
}

function saveRemoteIcons(): void {
  if (!remoteIcons) return;
  try {
    remoteIconCopy?.save([...remoteIcons]);
  } catch {
    // Storage full or unavailable: the icon still shows for this session.
  }
}

function cleanKeys(keys: IconKeys): string[] {
  return [...new Set(keys.filter((key): key is string => typeof key === "string" && key.length > 0))];
}

/** The last icon seen under the first of `keys` that has one. */
export function getLastKnownRemoteIcon(keys: IconKeys): string | null {
  const store = remoteIconStore();
  for (const key of cleanKeys(keys)) {
    const icon = store.get(key);
    if (icon) return icon;
  }
  return null;
}

/** Remembers `dataUrl` under each of `keys`. Saves only when something changed. */
export function rememberRemoteProjectIcon(keys: IconKeys, dataUrl: string | null | undefined): void {
  if (!isSafeIconDataUrl(dataUrl)) return;
  const store = remoteIconStore();
  let changed = false;
  for (const key of cleanKeys(keys)) {
    if (store.get(key) === dataUrl) continue;
    store.delete(key);
    store.set(key, dataUrl);
    changed = true;
  }
  if (!changed) return;
  trimToMax(store);
  saveRemoteIcons();
}

/** Forgets the icon under each of `keys` (the project's icon was removed). */
export function forgetRemoteProjectIcon(keys: IconKeys): void {
  const store = remoteIconStore();
  let changed = false;
  for (const key of cleanKeys(keys)) changed = store.delete(key) || changed;
  if (changed) saveRemoteIcons();
}

registerAccountOwnedCache("remoteProjectIcons", () => {
  remoteIcons?.clear();
  remoteIconCopy?.clear();
});

/**
 * The icon a remote or DAEX Cloud tab shows: the connected host's live icon,
 * then the tab's own, then the account's shared custom icon, then the last
 * one seen. A connected host that reports no icon, or an account record
 * cleared to none, never brings a stale cached icon back.
 */
export function resolveRemoteTabIconDataUrl(args: {
  liveHostIcon: string | null | undefined;
  hostConnected: boolean;
  tabIcon: string | null | undefined;
  recordIcon: string | null | undefined;
  recordCleared: boolean;
  cacheKeys: IconKeys;
}): string | null {
  if (args.liveHostIcon) return args.liveHostIcon;
  if (args.tabIcon) return args.tabIcon;
  if (args.recordIcon) return args.recordIcon;
  if (args.hostConnected || args.recordCleared) return null;
  return getLastKnownRemoteIcon(args.cacheKeys);
}
