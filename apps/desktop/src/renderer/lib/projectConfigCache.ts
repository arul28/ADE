import { cacheScopeKey } from "./tabBindingKey";
import { NO_PROJECT_COMPUTER_ONLINE } from "./requirePin";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";
import type { OpenProjectBinding } from "../../shared/types/core";

type ProjectConfigSnapshot = Awaited<ReturnType<typeof window.ade.projectConfig.get>>;

type CacheEntry = {
  value?: ProjectConfigSnapshot;
  promise?: Promise<ProjectConfigSnapshot>;
  expiresAt: number;
};

const DEFAULT_TTL_MS = 10_000;
const configCache = new Map<string, CacheEntry>();
const pendingConfigSeeds = new Map<string, Promise<unknown>>();

function getProjectRootKey(projectRoot: string | null | undefined, pin?: OpenProjectBinding | null): string {
  return projectRoot?.trim() || pin?.rootPath?.trim() || "__no_project__";
}

/**
 * Keyed by folder and copy: two copies with the same folder path (one here,
 * one on another machine) never share an entry, so a tab switch needs no
 * invalidation and a switch back inside the TTL reads nothing again.
 */
function getCacheKey(projectRoot: string | null | undefined, rawPin?: OpenProjectBinding | null): string {
  const rootKey = getProjectRootKey(projectRoot, rawPin);
  const copyKey = cacheScopeKey(rawPin);
  return copyKey ? `${rootKey}::copy:${copyKey}` : rootKey;
}

export function registerPendingProjectConfigSeed(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  pending: Promise<unknown>;
}): () => void {
  if (!args.pin) return () => undefined;
  const key = getCacheKey(args.projectRoot, args.pin);
  pendingConfigSeeds.set(key, args.pending);
  return () => {
    if (pendingConfigSeeds.get(key) === args.pending) {
      pendingConfigSeeds.delete(key);
    }
  };
}

/** `pin`: the copy whose config to read. Null: none is online, so the read fails. */
export async function getProjectConfigCached(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  force?: boolean;
  ttlMs?: number;
}): Promise<ProjectConfigSnapshot> {
  const pin = args.pin;
  if (!pin) throw new Error(NO_PROJECT_COMPUTER_ONLINE);
  const ttlMs = args?.ttlMs ?? DEFAULT_TTL_MS;
  const key = getCacheKey(args?.projectRoot, args?.pin);
  const now = Date.now();

  if (!args?.force) {
    const cached = configCache.get(key);
    if (cached?.value !== undefined && cached.expiresAt > now) {
      return cached.value;
    }
    if (cached?.promise) {
      return cached.promise;
    }
    const pendingSeed = pendingConfigSeeds.get(key);
    if (pendingSeed) {
      await pendingSeed.catch(() => undefined);
      const after = configCache.get(key);
      if (after?.value !== undefined && after.expiresAt > Date.now()) {
        return after.value;
      }
      if (after?.promise) {
        return after.promise;
      }
    }
  }

  const promise = window.ade.projectConfig.get(pin).then((value) => {
    // Only this read's own entry takes its answer: an account change dropped
    // the entry, and a read started before it must not refill it.
    if (configCache.get(key)?.promise === promise) {
      configCache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return value;
  }).catch((error) => {
    const existing = configCache.get(key);
    if (existing?.promise === promise) {
      configCache.delete(key);
    }
    throw error;
  });

  configCache.set(key, {
    promise,
    expiresAt: now + ttlMs,
  });

  return promise;
}

export function peekProjectConfigCached(
  projectRoot?: string | null,
  pin?: OpenProjectBinding | null,
): ProjectConfigSnapshot | null {
  if (!pin) return null;
  const cached = configCache.get(getCacheKey(projectRoot, pin));
  if (!cached || cached.value === undefined) return null;
  return cached.expiresAt > Date.now() ? cached.value : null;
}

export function seedProjectConfigCache(args: {
  projectRoot?: string | null;
  pin: OpenProjectBinding | null;
  value: ProjectConfigSnapshot;
  ttlMs?: number;
}): void {
  if (!args.pin) return;
  const key = getCacheKey(args.projectRoot, args.pin);
  const existing = configCache.get(key);
  if (existing?.promise) return;
  configCache.set(key, {
    value: args.value,
    expiresAt: Date.now() + (args.ttlMs ?? DEFAULT_TTL_MS),
  });
}

export function invalidateProjectConfigCache(projectRoot?: string | null): void {
  if (projectRoot == null) {
    configCache.clear();
    return;
  }
  const rootKey = getProjectRootKey(projectRoot);
  const pinnedPrefix = `${rootKey}::copy:`;
  for (const key of configCache.keys()) {
    if (key === rootKey || key.startsWith(pinnedPrefix)) {
      configCache.delete(key);
    }
  }
}

const changeListeners = new Set<() => void>();
let stopWatchingChanges: (() => void) | null = null;

/** A setting was saved: no cached config is current, and open chats read it again. */
export function noteProjectConfigSaved(): void {
  configCache.clear();
  for (const listener of [...changeListeners]) listener();
}

/**
 * Called when a project's settings may have changed: saved in Settings, pulled
 * from the account, or changed elsewhere while the window was in the back.
 */
export function onProjectConfigChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  if (!stopWatchingChanges) {
    // The 10 second cache answers a burst of focus events.
    const onFocus = () => { for (const each of [...changeListeners]) each(); };
    window.addEventListener("focus", onFocus);
    const offAccount = window.ade?.accountSettings?.onChanged?.(noteProjectConfigSaved) ?? null;
    stopWatchingChanges = () => {
      window.removeEventListener("focus", onFocus);
      offAccount?.();
    };
  }
  return () => {
    changeListeners.delete(listener);
    if (changeListeners.size) return;
    stopWatchingChanges?.();
    stopWatchingChanges = null;
  };
}

/** A sign-out or another account: every project config goes; this computer's own entries go too (the keys mix folders and pins), which costs one extra read. A read on its way writes only into its own entry, so it cannot refill one. */
registerAccountOwnedCache("projectConfigCache", () => {
  configCache.clear();
  pendingConfigSeeds.clear();
});
