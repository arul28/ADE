import type {
  AgentChatModelInfo,
  AgentChatProvider,
  AiSettingsStatus,
  OpenProjectBinding,
} from "../../shared/types";
import { arePathsEqual } from "./pathUtils";
import { cacheScopeKey } from "./tabBindingKey";
import { createPendingSeedMap } from "./pendingSeedMap";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

type StatusCacheEntry = {
  value: AiSettingsStatus | null;
  timestamp: number;
  inFlight: Promise<AiSettingsStatus> | null;
  includesOpenCodeInventory: boolean;
  inFlightIncludesOpenCodeInventory: boolean;
};

type ModelsCacheEntry = {
  value: AgentChatModelInfo[] | null;
  timestamp: number;
  inFlight: Promise<AgentChatModelInfo[]> | null;
};

const DEFAULT_AI_STATUS_TTL_MS = 10_000;
const DEFAULT_MODELS_TTL_MS = 30_000;
export const AI_STATUS_CACHE_INVALIDATED_EVENT = "ade:ai-status-cache-invalidated";
export const AI_STATUS_CACHE_UPDATED_EVENT = "ade:ai-status-cache-updated";

export type AiStatusCacheInvalidatedEventDetail = {
  projectRoot: string | null;
  allProjects: boolean;
  /**
   * False when nothing machine-wide can have changed (a project was opened or
   * switched to), so listeners refill from the brain's caches instead of
   * forcing it to re-probe every CLI and re-read the login shell's PATH.
   */
  force: boolean;
};

export type AiStatusCacheUpdatedEventDetail = {
  projectRoot: string | null;
};

/** True when a cache event for `updatedRoot` is about `projectRoot` (both may be null). */
export function aiStatusRootMatches(updatedRoot: string | null | undefined, projectRoot: string | null | undefined): boolean {
  const a = updatedRoot ?? null;
  const b = projectRoot ?? null;
  return a === b || (a != null && b != null && arePathsEqual(a, b));
}

/**
 * The pin a status read for `runtimePin` passes: null for the tab's own
 * machine. Settings writes the unpinned bucket, so a same-as-tab pin must
 * read that one. The caller reads `tabBindingKey` from the store, so it
 * re-renders when the tab moves.
 */
export function statusCachePin(
  runtimePin: OpenProjectBinding | null | undefined,
  tabBindingKey: string | null,
): OpenProjectBinding | null {
  return runtimePin && runtimePin.key !== tabBindingKey ? runtimePin : null;
}

/** The project root of an `AI_STATUS_CACHE_UPDATED_EVENT`. */
export function aiStatusUpdatedRoot(event: Event): string | null {
  return (event as CustomEvent<AiStatusCacheUpdatedEventDetail>).detail?.projectRoot ?? null;
}

const aiStatusCache = new Map<string, StatusCacheEntry>();
const providerModelsCache = new Map<string, ModelsCacheEntry>();
const pendingAiStatusSeeds = createPendingSeedMap();

function detailEvent<T>(type: string, detail: T): Event {
  if (typeof CustomEvent !== "undefined") {
    return new CustomEvent<T>(type, { detail });
  }
  const event = new Event(type);
  Object.defineProperty(event, "detail", { configurable: true, value: detail });
  return event;
}

function normalizeProjectRoot(projectRoot: string | null | undefined): string {
  return projectRoot?.trim() || "<no-project>";
}

/**
 * The copy an entry belongs to: the pin's key, or the tab's own copy for no
 * pin (`cacheScopeKey`). So a pin naming the tab's copy and no pin share one
 * entry, and two copies with the same folder path (one here, one on another
 * machine) never do. A tab switch therefore needs no invalidation: the next
 * copy reads its own entry.
 */
function bindingCacheSuffix(rawPin: OpenProjectBinding | null | undefined): string {
  const copyKey = cacheScopeKey(rawPin);
  return copyKey ? `::copy:${copyKey}` : "";
}

function statusCacheKey(
  projectRoot: string | null | undefined,
  pin?: OpenProjectBinding | null,
): string {
  return `${normalizeProjectRoot(projectRoot)}${bindingCacheSuffix(pin)}`;
}

function emitAiStatusCacheInvalidated(detail: AiStatusCacheInvalidatedEventDetail): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(detailEvent(AI_STATUS_CACHE_INVALIDATED_EVENT, detail));
}

function emitAiStatusCacheUpdated(projectRoot: string | null | undefined): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(detailEvent<AiStatusCacheUpdatedEventDetail>(
    AI_STATUS_CACHE_UPDATED_EVENT,
    { projectRoot: projectRoot?.trim() || null },
  ));
}

function modelsCacheKey(
  projectRoot: string | null | undefined,
  provider: AgentChatProvider,
  activateRuntime: boolean,
  cursorSource?: "sdk" | "cli" | "all",
  pin?: OpenProjectBinding | null,
): string {
  return `${normalizeProjectRoot(projectRoot)}${bindingCacheSuffix(pin)}::${provider}::${activateRuntime ? "active" : "passive"}::${cursorSource ?? "all"}`;
}

/**
 * Synchronous peek at the most recent AI status for the `(projectRoot, pin)`
 * scope, regardless of TTL freshness. Returns `null` if nothing has ever been
 * cached for that project binding in the current session.
 *
 * Designed for renderer components that want to seed initial state without
 * flashing a "not configured" placeholder while the async re-check is in
 * flight. Callers are expected to re-verify via `getAiStatusCached` and
 * overwrite their state when the new value differs.
 */
export function peekAiStatusCached(
  projectRoot: string | null | undefined,
  pin?: OpenProjectBinding | null,
): AiSettingsStatus | null {
  const key = statusCacheKey(projectRoot, pin);
  return aiStatusCache.get(key)?.value ?? null;
}

export function seedAiStatusCache(args: {
  projectRoot: string | null | undefined;
  pin?: OpenProjectBinding | null;
  status: AiSettingsStatus;
}): void {
  if (!args.status || args.status.placeholder === true) return;
  const key = statusCacheKey(args.projectRoot, args.pin);
  const existing = aiStatusCache.get(key);
  if (existing?.inFlight) return;
  aiStatusCache.set(key, {
    value: args.status,
    timestamp: Date.now(),
    inFlight: null,
    includesOpenCodeInventory: false,
    inFlightIncludesOpenCodeInventory: false,
  });
}

export function registerPendingAiStatusSeed(args: {
  projectRoot: string | null | undefined;
  pin?: OpenProjectBinding | null;
  pending: Promise<void>;
}): () => void {
  return pendingAiStatusSeeds.register(statusCacheKey(args.projectRoot, args.pin), args.pending);
}

export async function getAiStatusCached(args: {
  projectRoot: string | null | undefined;
  /** Skip this cache and make the brain re-probe CLI auth and the shell PATH. */
  force?: boolean;
  /** Skip this cache only; the brain answers from its own caches. */
  revalidate?: boolean;
  ttlMs?: number;
  refreshOpenCodeInventory?: boolean;
  pin?: OpenProjectBinding | null;
}): Promise<AiSettingsStatus> {
  const key = statusCacheKey(args.projectRoot, args.pin);
  const ttlMs = args.ttlMs ?? DEFAULT_AI_STATUS_TTL_MS;
  const requiresOpenCodeInventory = args.refreshOpenCodeInventory === true;
  const bypassCache = args.force === true || args.revalidate === true;

  const readFreshOrInFlight = (): Promise<AiSettingsStatus> | AiSettingsStatus | undefined => {
    if (bypassCache) return undefined;
    const entry = aiStatusCache.get(key);
    if (
      entry?.value
      && Date.now() - entry.timestamp < ttlMs
      && (!requiresOpenCodeInventory || entry.includesOpenCodeInventory)
    ) {
      return entry.value;
    }
    if (
      entry?.inFlight
      && (!requiresOpenCodeInventory || entry.inFlightIncludesOpenCodeInventory)
    ) {
      return entry.inFlight;
    }
    return undefined;
  };

  const immediate = readFreshOrInFlight();
  if (immediate !== undefined) return immediate;

  // If a cold-open `chat.openBundle` is already in flight for this scope, await
  // it first so we reuse the seeded AI status instead of firing a duplicate RPC.
  // Check synchronously so concurrent callers without a pending bundle do not
  // yield before recording `inFlight`.
  if (!bypassCache && !requiresOpenCodeInventory) {
    const pendingSeed = pendingAiStatusSeeds.get(key);
    if (pendingSeed) {
      await pendingSeed.catch(() => undefined);
      const seeded = readFreshOrInFlight();
      if (seeded !== undefined) return seeded;
    }
  }
  const existing = aiStatusCache.get(key);

  // A read with no pin goes to the tab's copy as of when it lands. If the tab
  // moved to another copy meanwhile, the answer may be that copy's, so it is
  // returned but not kept under this entry.
  const copyAtStart = cacheScopeKey(args.pin);
  let request: Promise<AiSettingsStatus> | null = null;
  request = window.ade.ai.getStatus({
    force: args.force === true,
    refreshOpenCodeInventory: requiresOpenCodeInventory,
  }, ...(args.pin ? [args.pin] as const : [])).then((status) => {
    const current = aiStatusCache.get(key);
    if (current?.inFlight === request && cacheScopeKey(args.pin) !== copyAtStart) {
      aiStatusCache.set(key, { ...current, inFlight: null, inFlightIncludesOpenCodeInventory: false });
      return status;
    }
    if (current?.inFlight === request) {
      // A stand-in (no machine answered) never replaces a real answer and is
      // never fresh: the next read asks again.
      const placeholder = status.placeholder === true;
      aiStatusCache.set(key, {
        value: placeholder ? current.value ?? status : status,
        timestamp: placeholder ? 0 : Date.now(),
        inFlight: null,
        includesOpenCodeInventory: requiresOpenCodeInventory && !placeholder,
        inFlightIncludesOpenCodeInventory: false,
      });
      if (!placeholder) emitAiStatusCacheUpdated(args.projectRoot);
    }
    return status;
  }).catch((error) => {
    const current = aiStatusCache.get(key);
    if (current?.inFlight === request) {
      aiStatusCache.set(key, {
        value: current.value,
        timestamp: current.timestamp,
        inFlight: null,
        includesOpenCodeInventory: current.includesOpenCodeInventory,
        inFlightIncludesOpenCodeInventory: false,
      });
    }
    throw error;
  });

  aiStatusCache.set(key, {
    value: existing?.value ?? null,
    timestamp: existing?.timestamp ?? 0,
    inFlight: request,
    includesOpenCodeInventory: existing?.includesOpenCodeInventory ?? false,
    inFlightIncludesOpenCodeInventory: requiresOpenCodeInventory,
  });

  return request;
}

export async function getAgentChatModelsCached(args: {
  projectRoot: string | null | undefined;
  provider: AgentChatProvider;
  activateRuntime?: boolean;
  cursorSource?: "sdk" | "cli" | "all";
  force?: boolean;
  ttlMs?: number;
  /** The machine whose models to list. Null: none is online, so the list is empty. */
  pin: OpenProjectBinding | null;
}): Promise<AgentChatModelInfo[]> {
  const pin = args.pin;
  if (!pin) return [];
  const activateRuntime = args.activateRuntime === true;
  const key = modelsCacheKey(args.projectRoot, args.provider, activateRuntime, args.cursorSource, args.pin);
  const ttlMs = args.ttlMs ?? DEFAULT_MODELS_TTL_MS;
  const now = Date.now();
  const existing = providerModelsCache.get(key);

  if (!args.force && existing?.value && now - existing.timestamp < ttlMs) {
    return existing.value;
  }
  if (!args.force && existing?.inFlight) {
    return existing.inFlight;
  }

  let request: Promise<AgentChatModelInfo[]> | null = null;
  request = window.ade.agentChat.models({
    provider: args.provider,
    ...(activateRuntime ? { activateRuntime: true } : {}),
    ...(args.cursorSource ? { cursorSource: args.cursorSource } : {}),
  }, pin).then((models) => {
    const current = providerModelsCache.get(key);
    if (current?.inFlight === request) {
      providerModelsCache.set(key, {
        value: models,
        timestamp: Date.now(),
        inFlight: null,
      });
    }
    return models;
  }).catch((error) => {
    const current = providerModelsCache.get(key);
    if (current?.inFlight === request) {
      providerModelsCache.set(key, {
        value: current.value,
        timestamp: current.timestamp,
        inFlight: null,
      });
    }
    throw error;
  });

  providerModelsCache.set(key, {
    value: existing?.value ?? null,
    timestamp: existing?.timestamp ?? 0,
    inFlight: request,
  });

  return request;
}

export function invalidateAiDiscoveryCache(
  projectRoot?: string | null,
  options?: { force?: boolean },
): void {
  const force = options?.force !== false;
  if (projectRoot == null) {
    aiStatusCache.clear();
    providerModelsCache.clear();
    emitAiStatusCacheInvalidated({ projectRoot: null, allProjects: true, force });
    return;
  }

  const normalized = normalizeProjectRoot(projectRoot);
  for (const key of aiStatusCache.keys()) {
    if (key === normalized || key.startsWith(`${normalized}::copy:`)) {
      aiStatusCache.delete(key);
    }
  }
  for (const key of providerModelsCache.keys()) {
    if (key.startsWith(`${normalized}::`)) {
      providerModelsCache.delete(key);
    }
  }
  emitAiStatusCacheInvalidated({
    projectRoot: projectRoot.trim() || null,
    allProjects: false,
    force,
  });
}

/** A sign-out or another account: every AI status and model list goes; this computer's own entries go too (the keys mix folders and pins), which costs one extra read. A read on its way writes only into its own entry, so it cannot refill one. */
registerAccountOwnedCache("aiDiscoveryCache", () => {
  aiStatusCache.clear();
  providerModelsCache.clear();
  pendingAiStatusSeeds.clear();
});
