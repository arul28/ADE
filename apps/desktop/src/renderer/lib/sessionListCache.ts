import type { ListSessionsArgs, OpenProjectBinding, TerminalSessionSummary } from "../../shared/types";
import {
  selectActiveProjectRoot,
  selectActiveProjectStateKey,
  useAppStore,
} from "../state/appStore";
import { deleteAccountOwnedKeys, registerAccountOwnedCache } from "../state/accountOwnedCaches";

type SessionToolType = NonNullable<ListSessionsArgs["toolTypes"]>[number];

type CacheEntry = {
  value: TerminalSessionSummary[] | null;
  timestamp: number;
  fetchedLimit: number | null;
  inFlight: Promise<TerminalSessionSummary[]> | null;
  inFlightLimit: number | null;
};

const DEFAULT_SESSION_LIST_TTL_MS = 1_500;
const cache = new Map<string, CacheEntry>();
type SessionListCacheScope = {
  projectRoot?: string | null;
  laneId?: string | null;
};

function normalizeArgs(args?: ListSessionsArgs): ListSessionsArgs {
  if (!args) return {};
  const normalized: ListSessionsArgs = {};
  if (typeof args.laneId === "string" && args.laneId.trim().length > 0) normalized.laneId = args.laneId.trim();
  if (typeof args.status === "string" && args.status.trim().length > 0) normalized.status = args.status;
  if (typeof args.limit === "number" && Number.isFinite(args.limit) && args.limit > 0) normalized.limit = Math.floor(args.limit);
  if (Array.isArray(args.toolTypes)) {
    const toolTypes = Array.from(
      new Set(
        args.toolTypes
          .map((toolType) => toolType.trim())
          .filter((toolType): toolType is SessionToolType => toolType.length > 0),
      ),
    ).sort();
    if (toolTypes.length > 0) normalized.toolTypes = toolTypes;
  }
  return normalized;
}

function cacheKey(args: ListSessionsArgs | undefined, pin: OpenProjectBinding): string {
  const normalized = normalizeArgs(args);
  const state = useAppStore.getState();
  return JSON.stringify({
    projectRoot: selectActiveProjectRoot(state),
    projectKey: selectActiveProjectStateKey(state),
    // Each machine's sessions are a list of their own.
    machine: pin.key,
    laneId: normalized.laneId ?? null,
    status: normalized.status ?? null,
    toolTypes: normalized.toolTypes ?? null,
  });
}

/** The machine copy a `cacheKey` names (its `machine`), read back for the account drop. */
function copyKeyOf(key: string): string | null {
  try {
    return (JSON.parse(key) as { machine?: string | null }).machine ?? null;
  } catch {
    return null;
  }
}

function requestedLimit(args?: ListSessionsArgs): number | null {
  const normalized = normalizeArgs(args);
  return typeof normalized.limit === "number" && Number.isFinite(normalized.limit) && normalized.limit > 0
    ? normalized.limit
    : null;
}

function canSatisfyLimit(availableLimit: number | null, nextLimit: number | null): boolean {
  if (availableLimit == null) return true;
  if (nextLimit == null) return false;
  return availableLimit >= nextLimit;
}

function sliceRows(rows: TerminalSessionSummary[], limit: number | null): TerminalSessionSummary[] {
  if (limit == null || rows.length <= limit) return rows;
  return rows.slice(0, limit);
}

/** `pin`: the machine whose sessions to list. Null: none is online, so the list is empty. */
export async function listSessionsCached(
  args: ListSessionsArgs | undefined,
  options: { force?: boolean; ttlMs?: number } | undefined,
  pin: OpenProjectBinding | null,
): Promise<TerminalSessionSummary[]> {
  if (!pin) return [];
  const key = cacheKey(args, pin);
  const ttlMs = options?.ttlMs ?? DEFAULT_SESSION_LIST_TTL_MS;
  const limit = requestedLimit(args);
  const now = Date.now();
  const existing = cache.get(key);

  const force = options?.force === true;

  if (!force && existing?.value && now - existing.timestamp < ttlMs && canSatisfyLimit(existing.fetchedLimit, limit)) {
    return sliceRows(existing.value, limit);
  }
  if (!force && existing?.inFlight && canSatisfyLimit(existing.inFlightLimit, limit)) {
    return existing.inFlight.then((rows) => sliceRows(rows, limit));
  }

  let request: Promise<TerminalSessionSummary[]> | null = null;
  request = window.ade.sessions.list(normalizeArgs(args), pin).then((rows) => {
    const current = cache.get(key);
    if (current?.inFlight === request) {
      cache.set(key, {
        value: rows,
        timestamp: Date.now(),
        fetchedLimit: limit,
        inFlight: null,
        inFlightLimit: null,
      });
    }
    return rows;
  }).catch((error) => {
    const current = cache.get(key);
    if (current?.inFlight === request) {
      cache.set(key, {
        value: current.value,
        timestamp: current.timestamp,
        fetchedLimit: current.fetchedLimit,
        inFlight: null,
        inFlightLimit: null,
      });
    }
    throw error;
  });

  cache.set(key, {
    value: existing?.value ?? null,
    timestamp: existing?.timestamp ?? 0,
    fetchedLimit: existing?.fetchedLimit ?? null,
    inFlight: request,
    inFlightLimit: limit,
  });

  return request.then((rows) => sliceRows(rows, limit));
}

export function invalidateSessionListCache(scope?: SessionListCacheScope): void {
  const projectRootFilter = scope
    ? scope.projectRoot === undefined ? undefined : scope.projectRoot?.trim() || null
    : undefined;
  const laneIdFilter = scope
    ? scope.laneId === undefined ? undefined : scope.laneId?.trim() || null
    : undefined;

  for (const key of [...cache.keys()]) {
    let parsed: { projectRoot?: string | null; laneId?: string | null };
    try {
      parsed = JSON.parse(key) as { projectRoot?: string | null; laneId?: string | null };
    } catch {
      cache.delete(key);
      continue;
    }

    if (projectRootFilter !== undefined && parsed.projectRoot !== projectRootFilter) continue;
    if (laneIdFilter !== undefined && parsed.laneId !== laneIdFilter) continue;

    // A mutation invalidates the snapshot represented by an in-flight list
    // call too. Delete the entry so the next caller starts a fresh read; the
    // superseded promise can still resolve for its original caller, but its
    // identity guard above prevents it from repopulating this cache key.
    cache.delete(key);
  }
}

/**
 * A sign-out or another account: the session lists of other machines' copies
 * go. A read on its way writes only into its own entry (`inFlight === request`
 * above), so one that started before the change cannot refill it.
 */
registerAccountOwnedCache("sessionListCache", () => deleteAccountOwnedKeys(cache, copyKeyOf));
