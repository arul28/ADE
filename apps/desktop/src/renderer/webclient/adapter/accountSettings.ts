// Its own module, apart from `./account`: the sign-in page builds the account
// namespace, and this one needs the Activity relay and the scout registry, which
// bring the settings manifest, the MCP catalogue and the model registry. Only
// the signed-in adapters import it.

import type { BrowserAccountClient } from "../account/client";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { ANNOUNCEMENTS_SEEN_SETTING_KEY } from "../../../shared/announcementsSeen";
import type { AdapterInfra } from "./types";
import type { AccountSettingRow } from "../../../shared/types/accountSettings";
import { relayBaseUrl } from "./attention";
import { forwardSignalToSentry } from "../../../shared/sentry/logBridge";
import { BRAND } from "../../../shared/brand";
import { BOTS_LIMIT_CODE, BOTS_LIMIT_SENTENCE } from "../../../main/services/bots/botRegistryWrites";

/** A failed account settings call: the caller keeps its local copy. Method and status only, never a key or a value. */
function reportRelayFailure(method: string, status: number, error?: unknown): void {
  console.warn("[cloud] account settings call failed", method, status, error instanceof Error ? error.message : "");
  forwardSignalToSentry("web.account_settings_relay_failed", { method, status }, `account_settings_relay_failed:${method}`, "info");
}

/** Pages one settings read follows at most (the relay serves 1,000 rows a page). */
const SETTINGS_MAX_PAGES = 5;
/** Maximum items in one batched PUT (matches `MAX_SETTINGS_PER_WRITE` in push-relay). */
const SETTINGS_MAX_BATCH = 200;
/**
 * How long a successful per-scope settings read is reused in memory.
 *
 * Multiple hooks hydrate on boot and on `onChanged` (settings sync, quick slots,
 * scouts, machine placement, fast mode, GitHub connect mode, etc.). Reusing a
 * recent read — and patching it in place on writes — collapses boot storms
 * from 10-100+ identical GETs down to 1 while still letting the 30 s periodic
 * poll read fresh changes from other devices.
 */
const SETTINGS_CACHE_TTL_MS = 15_000;
/** This browser's writer id in the account settings rows. */
const WEB_SETTINGS_DEVICE_ID = "ade-web";

type RelaySettingsPage = { ok?: boolean; settings?: unknown; truncated?: boolean; cursor?: string | null };
type RelayBatchItemResult = { status?: unknown; reason?: unknown; row?: unknown };
type RelayWriteResponse = { ok?: boolean; updatedAt?: unknown; results?: unknown };
type SessionLease = NonNullable<ReturnType<BrowserAccountClient["captureSessionLease"]>>;
type ScopeCacheEntry = { lease: SessionLease; rows: AccountSettingRow[]; fetchedAtMs: number };
type SharedAccountSettingsCache = {
  scopeCache: Map<string, ScopeCacheEntry>;
  inFlightLists: Map<string, { generation: number; lease: SessionLease; promise: Promise<AccountSettingRow[] | null> }>;
  generation: number;
};

// One in-memory read cache per `BrowserAccountClient`, shared across the
// federated adapter and any per-machine adapter created for the same session.
const sharedCaches = new WeakMap<BrowserAccountClient, SharedAccountSettingsCache>();

function getSharedCache(accountClient?: BrowserAccountClient): SharedAccountSettingsCache {
  if (!accountClient) {
    return { scopeCache: new Map(), inFlightLists: new Map(), generation: 0 };
  }
  let cache = sharedCaches.get(accountClient);
  if (!cache) {
    cache = { scopeCache: new Map(), inFlightLists: new Map(), generation: 0 };
    sharedCaches.set(accountClient, cache);
  }
  return cache;
}

function deletedEntryOf(value: unknown): { key: string; updatedAt: string } | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.deleted !== true || typeof row.key !== "string" || typeof row.updatedAt !== "string") return null;
  return { key: row.key, updatedAt: row.updatedAt };
}

function settingRowOf(value: unknown): AccountSettingRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.scope !== "string" || typeof row.key !== "string" || typeof row.updatedAt !== "string") return null;
  if (row.deleted === true) return null;
  return {
    scope: row.scope,
    key: row.key,
    value: row.value,
    updatedAt: row.updatedAt,
    changedAt: typeof row.changedAt === "string" ? row.changedAt : null,
    writerDeviceId: typeof row.writerDeviceId === "string" ? row.writerDeviceId : null,
  };
}

/**
 * The account settings store on the web: the push relay's
 * `/attention/account/settings` route with this browser's account token.
 * Account settings hold no secret (secrets live in the vault, which the
 * relay refuses to a browser), so the relay lets the web read and write them.
 *
 * - A signed-out browser, or a relay that fails, answers `unavailable`, the
 *   answer every caller already handles by keeping its local copy.
 * - The "What's new" seen pages (`announcementSeenSync.ts`) stay on the
 *   connected computer's brain while one is connected: its write is a union,
 *   never a replace. With no computer, they go to the relay like the rest.
 */
export function createAccountSettingsNamespace(
  infra?: Pick<AdapterInfra, "commands" | "events">,
  accountClient?: BrowserAccountClient,
): NonNullable<Window["ade"]["accountSettings"]> {
  const unavailable = {
    ok: false as const,
    unavailable: true as const,
    message: `Your ${BRAND.NAME} account settings didn't load. Try again.`,
  };
  const isSeenKey = (args: { scope: string; key: string }) =>
    args.scope === ACCOUNT_SCOPE_ALL && args.key === ANNOUNCEMENTS_SEEN_SETTING_KEY;
  const brainServesSeen = () => Boolean(infra?.commands.hasAction("announcements.getSeen"));
  const changed = new Set<() => void>();

  /** One relay call with the account token; null when signed out or it failed. `onRefused` hears a 409's `code`. */
  const relay = async (
    method: "GET" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    onRefused?: (code: string) => void,
  ): Promise<Record<string, unknown> | null> => {
    if (!accountClient) return null;
    const lease = accountClient.captureSessionLease();
    if (!lease) return null;
    const once = async (forceRefresh: boolean) => {
      const token = await accountClient.getAccessToken({ forceRefresh });
      if (!accountClient.isSessionLeaseCurrent(lease)) return null;
      return await fetch(`${relayBaseUrl()}${path}`, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
    };
    try {
      let response = await once(false);
      if (response?.status === 401) response = await once(true);
      // No response: the session changed during the call, which is not a failure.
      if (!response) return null;
      if (!response.ok) {
        if (response.status === 409 && onRefused) {
          const refusal = await response.json().catch(() => null) as Record<string, unknown> | null;
          if (typeof refusal?.code === "string") onRefused(refusal.code);
        }
        reportRelayFailure(method, response.status);
        return null;
      }
      const parsed = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!parsed || parsed.ok === false) {
        reportRelayFailure(method, response.status);
        return null;
      }
      return parsed;
    } catch (error) {
      reportRelayFailure(method, 0, error);
      return null;
    }
  };

  type WriteOutcome = Awaited<ReturnType<NonNullable<Window["ade"]["accountSettings"]>["set"]>>;
  type QueuedWrite = {
    scope: string;
    key: string;
    value: unknown;
    changedAt: string;
    resolves: Array<(result: WriteOutcome) => void>;
  };

  const cache = getSharedCache(accountClient);
  const { scopeCache, inFlightLists } = cache;

  const clearCache = () => {
    cache.generation += 1;
    scopeCache.clear();
    inFlightLists.clear();
  };

  const isFresh = (entry: ScopeCacheEntry | undefined, nowMs: number): entry is ScopeCacheEntry =>
    Boolean(
      entry
      && accountClient?.isSessionLeaseCurrent(entry.lease)
      && nowMs - entry.fetchedAtMs < SETTINGS_CACHE_TTL_MS,
    );

  const patchCachedRow = (lease: SessionLease, row: AccountSettingRow) => {
    if (!accountClient?.isSessionLeaseCurrent(lease)) return;
    for (const cacheKey of [row.scope, ""]) {
      const existing = scopeCache.get(cacheKey);
      if (!existing || !accountClient.isSessionLeaseCurrent(existing.lease)) continue;
      const next = existing.rows.filter((candidate) => !(candidate.scope === row.scope && candidate.key === row.key));
      next.push(row);
      // Preserve the original fetchedAtMs so local writes cannot starve the next remote poll.
      scopeCache.set(cacheKey, { lease: existing.lease, rows: next, fetchedAtMs: existing.fetchedAtMs });
    }
  };

  const deleteCachedRow = (scope: string, key: string) => {
    for (const cacheKey of [scope, ""]) {
      const existing = scopeCache.get(cacheKey);
      if (!existing || !accountClient?.isSessionLeaseCurrent(existing.lease)) continue;
      const next = existing.rows.filter((candidate) => !(candidate.scope === scope && candidate.key === key));
      scopeCache.set(cacheKey, { lease: existing.lease, rows: next, fetchedAtMs: existing.fetchedAtMs });
    }
  };

  const listRawSettings = async (scope: string | null | undefined): Promise<unknown[] | null> => {
    const raw: unknown[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SETTINGS_MAX_PAGES; page += 1) {
      const query = new URLSearchParams();
      if (scope) query.set("scope", scope);
      if (cursor) query.set("since", cursor);
      const suffix = query.toString() ? `?${query.toString()}` : "";
      const answer = await relay("GET", `/attention/account/settings${suffix}`) as RelaySettingsPage | null;
      if (!answer || !Array.isArray(answer.settings)) return null;
      raw.push(...answer.settings);
      if (!answer.truncated || !answer.cursor || answer.cursor === cursor) break;
      cursor = answer.cursor;
    }
    return raw;
  };

  const listRows = async (scope: string | null | undefined): Promise<AccountSettingRow[] | null> => {
    if (!accountClient) return null;
    const lease = accountClient.captureSessionLease();
    if (!lease) {
      clearCache();
      return null;
    }
    const cacheKey = scope ?? "";
    const nowMs = Date.now();
    const cached = scopeCache.get(cacheKey);
    if (isFresh(cached, nowMs)) return cached.rows;
    if (cacheKey) {
      const allCached = scopeCache.get("");
      if (isFresh(allCached, nowMs)) return allCached.rows.filter((row) => row.scope === scope);
    }
    const inFlight = inFlightLists.get(cacheKey);
    if (inFlight && inFlight.generation === cache.generation && accountClient.isSessionLeaseCurrent(inFlight.lease)) {
      return await inFlight.promise;
    }

    const genAtStart = cache.generation;
    const startedDuringWrite = writesInFlight > 0;
    const request = (async (): Promise<AccountSettingRow[] | null> => {
      const raw = await listRawSettings(scope);
      if (!raw) return null;
      const rows: AccountSettingRow[] = [];
      for (const value of raw) {
        const row = settingRowOf(value);
        if (row) rows.push(row);
      }
      if (
        !startedDuringWrite
        && writesInFlight === 0
        && cache.generation === genAtStart
        && accountClient.isSessionLeaseCurrent(lease)
      ) {
        scopeCache.set(cacheKey, { lease, rows, fetchedAtMs: Date.now() });
      }
      return rows;
    })();
    const entry = { generation: genAtStart, lease, promise: request };
    inFlightLists.set(cacheKey, entry);
    try {
      return await request;
    } finally {
      if (inFlightLists.get(cacheKey) === entry) inFlightLists.delete(cacheKey);
    }
  };

  const listDeletedKeys = async (scope: string): Promise<Array<{ key: string; updatedAt: string }> | null> => {
    const raw = await listRawSettings(scope);
    if (!raw) return null;
    const deleted: Array<{ key: string; updatedAt: string }> = [];
    for (const value of raw) {
      const entry = deletedEntryOf(value);
      if (entry) deleted.push(entry);
    }
    return deleted;
  };

  const notify = () => {
    for (const listener of changed) {
      try {
        listener();
      } catch {
        // One listener's failure is its own.
      }
    }
  };

  // Coalesce same-tick writes (for example the initial preference seed on first
  // sign-in) into a single batched PUT, then notify listeners once after the
  // in-memory cache has been updated with the written rows.
  let pendingWrites: QueuedWrite[] = [];
  let flushScheduled = false;
  let writesInFlight = 0;

  const flushWrites = async () => {
    flushScheduled = false;
    const drained = pendingWrites;
    pendingWrites = [];
    if (drained.length === 0) return;

    // Deduplicate same (scope, key) in one microtask, keeping the last value.
    const byTarget = new Map<string, QueuedWrite>();
    for (const item of drained) {
      const targetKey = `${item.scope}\u0000${item.key}`;
      const existing = byTarget.get(targetKey);
      if (existing) {
        existing.value = item.value;
        existing.changedAt = item.changedAt;
        existing.resolves.push(...item.resolves);
      } else {
        byTarget.set(targetKey, { ...item, resolves: [...item.resolves] });
      }
    }
    const items = [...byTarget.values()];
    let anyWritten = false;

    for (let offset = 0; offset < items.length; offset += SETTINGS_MAX_BATCH) {
      const chunk = items.slice(offset, offset + SETTINGS_MAX_BATCH);
      const lease = accountClient?.captureSessionLease() ?? null;
      if (!lease) {
        for (const item of chunk) for (const resolve of item.resolves) resolve(unavailable);
        continue;
      }
      writesInFlight += 1;
      cache.generation += 1;
      const sentAt = new Date().toISOString();
      const refusal: { code: string | null } = { code: null };
      const useItemResults = chunk.length > 1;
      let answer: RelayWriteResponse | null = null;
      try {
        answer = await relay("PUT", "/attention/account/settings", {
          deviceId: WEB_SETTINGS_DEVICE_ID,
          sentAt,
          ...(useItemResults ? { itemResults: true } : {}),
          settings: chunk.map((item) => ({
            scope: item.scope,
            key: item.key,
            value: item.value,
            changedAt: item.changedAt,
          })),
        }, (code) => {
          refusal.code = code;
        }) as RelayWriteResponse | null;
      } finally {
        writesInFlight -= 1;
        cache.generation += 1;
      }

      if (!answer) {
        const outcome: WriteOutcome = !useItemResults && refusal.code === BOTS_LIMIT_CODE
          ? { ok: false as const, rejected: true as const, message: BOTS_LIMIT_SENTENCE }
          : unavailable;
        for (const item of chunk) for (const resolve of item.resolves) resolve(outcome);
        continue;
      }

      const updatedAt = typeof answer.updatedAt === "string" && answer.updatedAt ? answer.updatedAt : sentAt;
      const results = useItemResults && Array.isArray(answer.results) ? answer.results as RelayBatchItemResult[] : null;
      for (let index = 0; index < chunk.length; index += 1) {
        const item = chunk[index]!;
        const itemResult = results?.[index];
        if (itemResult?.status === "rejected") {
          const outcome: WriteOutcome = itemResult.reason === BOTS_LIMIT_CODE
            ? { ok: false as const, rejected: true as const, message: BOTS_LIMIT_SENTENCE }
            : unavailable;
          for (const resolve of item.resolves) resolve(outcome);
          continue;
        }
        const storedRow = settingRowOf(itemResult?.row) ?? {
          scope: item.scope,
          key: item.key,
          value: item.value,
          updatedAt,
          changedAt: item.changedAt,
          writerDeviceId: WEB_SETTINGS_DEVICE_ID,
        };
        patchCachedRow(lease, storedRow);
        anyWritten = true;
        for (const resolve of item.resolves) resolve({ ok: true as const, value: null });
      }
    }

    if (anyWritten) notify();
  };

  return {
    list: async (args) => {
      const rows = await listRows(args?.scope ?? null);
      return rows ? { ok: true as const, value: rows } : unavailable;
    },
    deletedKeys: async (args) => {
      const deleted = await listDeletedKeys(args.scope);
      return deleted ? { ok: true as const, value: deleted } : unavailable;
    },
    get: async (args) => {
      if (infra && isSeenKey(args) && brainServesSeen()) {
        try {
          const result = await infra.commands.call<{ available?: boolean; value?: unknown }>(
            "announcements.getSeen",
            {},
            { fallback: { available: false }, requireProject: false, authoritative: true, cacheTtlMs: 0 },
          );
          return result?.available ? { ok: true as const, value: result.value } : unavailable;
        } catch {
          return unavailable;
        }
      }
      const rows = await listRows(args.scope);
      if (!rows) return unavailable;
      return { ok: true as const, value: rows.find((row) => row.key === args.key)?.value ?? null };
    },
    set: async (args) => {
      if (infra && isSeenKey(args) && brainServesSeen()) {
        try {
          const result = await infra.commands.call<{ ok?: boolean }>(
            "announcements.markSeen",
            { seen: args.value },
            { idempotent: false, requireProject: false, authoritative: true },
          );
          return result?.ok ? { ok: true as const, value: null } : unavailable;
        } catch {
          return unavailable;
        }
      }
      return await new Promise<WriteOutcome>((resolve) => {
        pendingWrites.push({
          scope: args.scope,
          key: args.key,
          value: args.value,
          changedAt: new Date().toISOString(),
          resolves: [resolve],
        });
        if (!flushScheduled) {
          flushScheduled = true;
          queueMicrotask(() => { void flushWrites(); });
        }
      });
    },
    remove: async (args) => {
      writesInFlight += 1;
      cache.generation += 1;
      let answer: unknown;
      try {
        answer = await relay(
          "DELETE",
          `/attention/account/settings/${encodeURIComponent(args.scope)}/${encodeURIComponent(args.key)}`,
        );
      } finally {
        writesInFlight -= 1;
        cache.generation += 1;
      }
      if (!answer) return unavailable;
      deleteCachedRow(args.scope, args.key);
      notify();
      return { ok: true as const, value: null };
    },
    // The relay is the store: there is nothing to push or pull.
    sync: async () => (accountClient?.captureSessionLease() ? { ok: true as const, value: null } : unavailable),
    // A computer can connect after the first read failed: opening a project
    // on it is the moment to read again. A write from this page reads again too.
    onChanged: (cb) => {
      changed.add(cb);
      const offProject = infra?.events.on("projectChanged", () => {
        clearCache();
        cb();
      }) ?? (() => {});
      return () => {
        changed.delete(cb);
        offProject();
      };
    },
  };
}
