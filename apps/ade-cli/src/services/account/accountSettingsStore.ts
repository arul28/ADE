import {
  createAccountCacheStore,
  createStoreRegistry,
  type AccountCacheHealth,
  type AccountCacheLogger,
  type AccountCacheSyncStatus,
} from "./accountCacheStore";
import { machineAccountStoreLogger } from "./accountCacheDiagnostics";
import { uploadAccountItems } from "./accountCacheUpload";
import type {
  AccountSettingRecord,
  AccountSettingWrite,
  AccountStaleDelete,
  AccountWriteResult,
} from "../push/accountRelayRows";
import type { AccountSettingsWriteOptions } from "../../../../desktop/src/shared/types/accountSettings";

/**
 * The machine's copy of the account settings store.
 *
 * All of the cache machinery — the `0600` file, the queue, single-flight
 * push-then-pull, the shared timer — lives in `accountCacheStore`. What is here
 * is only what is settings-shaped: a `<scope, key>` axis, values of any JSON
 * type, and the fact that settings SURVIVE a sign-out (the vault does not).
 *
 * Reads never touch the network: a write lands in the cache and is answered
 * immediately, then queues for upload. The machine is the fast path, the Worker
 * is the authority.
 */

const CACHE_FILE = "account-settings.json";
const CACHE_VERSION = 1;

/** Matches the account-directory heartbeat, so the two converge together. */
const DEFAULT_SYNC_INTERVAL_MS = 30_000;
/** Long enough that dragging a slider stays well under the relay's request limit. */
const FLUSH_ON_WRITE_AFTER_MS = 2_000;

/**
 * The Worker's cap on one setting's JSON (`MAX_SETTING_VALUE_BYTES` in
 * `push-relay/src/accountSettings.ts`). It rejects a whole batch for one value
 * over it, so such a value is dropped from the queue instead of sent.
 */
const MAX_UPLOAD_VALUE_CHARS = 16_000;
/** The Worker's `MAX_SETTINGS_PER_WRITE`; a longer batch is refused whole (413). */
const MAX_SETTINGS_PER_PUT = 200;

/**
 * The relay's item reason for a new scout past the account's cap
 * (`SCOUTS_LIMIT_CODE` in push-relay `accountSettings.ts`; keep the two the same).
 */
export const ACCOUNT_SCOUTS_LIMIT_REASON = "scouts_limit";

/** Separator for the composite cache key. NUL cannot occur in either half. */
const KEY_SEPARATOR = "\u0000";

export type AccountSettingsLogger = AccountCacheLogger;

type CachedSetting = {
  value: unknown;
  updatedAt: string;
  changedAt: string | null;
  writerDeviceId: string | null;
  /** True on a tombstone: this key was deleted on some machine. */
  deleted?: boolean;
};

type PendingWrite = {
  scope: string;
  key: string;
  /** `undefined` means "delete this", which is why it is a distinct field. */
  value: unknown;
  deleted: boolean;
  changedAt: string;
  /** Monotonic per cache; see `AccountCachePending` for why it is not a time. */
  seq: number;
  /** Cache-owned; see `AccountCachePending`. */
  queuedAt?: string;
  parked?: { reason: string; at: string };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function decodeCachedSetting(value: unknown): CachedSetting | null {
  if (!isRecord(value) || !("value" in value)) return null;
  const updatedAt = nonEmptyString(value.updatedAt);
  const changedAt = value.changedAt === null || typeof value.changedAt === "string"
    ? value.changedAt
    : undefined;
  const writerDeviceId = value.writerDeviceId === null || typeof value.writerDeviceId === "string"
    ? value.writerDeviceId
    : undefined;
  if (!updatedAt || changedAt === undefined || writerDeviceId === undefined) return null;
  if (value.deleted !== undefined && typeof value.deleted !== "boolean") return null;
  return {
    value: value.value,
    updatedAt,
    changedAt,
    writerDeviceId,
    ...(value.deleted === true ? { deleted: true } : {}),
  };
}

function decodePendingWrite(value: unknown): PendingWrite | null {
  if (!isRecord(value)) return null;
  const scope = nonEmptyString(value.scope);
  const key = nonEmptyString(value.key);
  const changedAt = nonEmptyString(value.changedAt);
  if (
    !scope
    || !key
    || !changedAt
    || typeof value.deleted !== "boolean"
    || typeof value.seq !== "number"
    || !Number.isSafeInteger(value.seq)
    || value.seq <= 0
    || (!value.deleted && !("value" in value))
  ) return null;
  return {
    scope,
    key,
    value: value.value,
    deleted: value.deleted,
    changedAt,
    seq: value.seq,
  };
}

function cacheKey(scope: string, key: string): string {
  return `${scope}${KEY_SEPARATOR}${key}`;
}

function splitCacheKey(composite: string): { scope: string; key: string } | null {
  const index = composite.indexOf(KEY_SEPARATOR);
  if (index <= 0) return null;
  return { scope: composite.slice(0, index), key: composite.slice(index + 1) };
}

export type AccountSettingsRelay = {
  /**
   * Where the relay lives (the push relay client's `baseUrl`). What the cache
   * learned about the relay is kept against it, so a different relay is asked
   * again.
   */
  baseUrl?: string;
  getAccountSettings(options?: { since?: string | null; scope?: string | null }): Promise<{
    settings: AccountSettingRecord[];
    cursor: string | null;
    truncated: boolean;
  } | null>;
  /** `results` only from a relay that answers per item; see `AccountWriteResult`. */
  putAccountSettings(
    settings: AccountSettingWrite[],
    deviceId: string | null,
  ): Promise<{ updatedAt: string | null; results?: AccountWriteResult<AccountSettingRecord>[] } | null>;
  deleteAccountSetting(
    scope: string,
    key: string,
    options?: { writtenAt?: string | null; deviceId?: string | null },
  ): Promise<boolean | AccountStaleDelete<AccountSettingRecord> | null>;
};

export function createAccountSettingsStore(args: {
  /** The machine ADE directory; the cache is a sibling of `projects.json`. */
  adeDir: string;
  relay: AccountSettingsRelay | null;
  /** The signed-in account, or null. Re-read on every call, never captured. */
  getAccountUserId: () => string | null;
  getDeviceId?: () => string | null;
  logger?: AccountSettingsLogger;
  now?: () => number;
}) {
  const now = args.now ?? Date.now;
  const logger = args.logger ?? { info: () => {}, warn: () => {} };

  const cache = createAccountCacheStore<CachedSetting, PendingWrite, AccountSettingRecord>({
    adeDir: args.adeDir,
    cacheFileName: CACHE_FILE,
    cacheVersion: CACHE_VERSION,
    rowsField: "settings",
    getAccountUserId: args.getAccountUserId,
    logger,
    defaultSyncIntervalMs: DEFAULT_SYNC_INTERVAL_MS,
    changeMarkKind: "settings",
    flushOnWriteAfterMs: FLUSH_ON_WRITE_AFTER_MS,
    now,
    events: {
      writeFailed: "account.settings_cache_write_failed",
      mutationDropped: "account.settings_mutation_dropped",
      uploadFailed: "account.settings_upload_failed",
      pullFailed: "account.settings_pull_failed",
      pullTruncated: "account.settings_pull_truncated",
      cacheEntryDropped: "account.settings_cache_entry_dropped",
      itemsParked: "account.settings_items_parked",
      writesSuperseded: "account.settings_writes_superseded",
    },
    // The relay's scouts cap (`SCOUTS_LIMIT_CODE`, push-relay `accountSettings.ts`):
    // a new scout past it never lands, so this machine drops it instead of
    // retrying it every hour while showing a scout the account doesn't have.
    isFinalRejection: (reason) => reason === ACCOUNT_SCOUTS_LIMIT_REASON,
    hasRelay: () => args.relay !== null,
    relayId: () => args.relay?.baseUrl ?? null,
    pendingMatches: (existing, write) =>
      existing.scope === write.scope && existing.key === write.key,
    pendingKey: (entry) => cacheKey(entry.scope, entry.key),
    remoteKey: (row) => cacheKey(row.scope, row.key),
    decodeRow: decodeCachedSetting,
    decodePending: decodePendingWrite,
    async upload(pending) {
      const relay = args.relay!;
      const completedSeqs: number[] = [];
      const writes = pending.filter((entry) => {
        if (entry.deleted) return false;
        if ((JSON.stringify(entry.value) ?? "").length <= MAX_UPLOAD_VALUE_CHARS) return true;
        // Retrying it can never succeed, and while it waits in the batch every
        // other setting this machine changes stays off the account too. It
        // stays in this machine's cache; the next smaller write replaces it.
        logger.warn("account.settings_value_too_large", { scope: entry.scope, key: entry.key });
        completedSeqs.push(entry.seq);
        return false;
      });
      // One setting the Worker will not take is set aside on its own, never
      // held against the rest of the batch.
      return await uploadAccountItems<PendingWrite, AccountSettingRecord>({
        groups: [writes],
        deletes: pending.filter((entry) => entry.deleted),
        maxBatch: MAX_SETTINGS_PER_PUT,
        completedSeqs,
        put: (batch) => relay.putAccountSettings(
          batch.map((entry) => ({
            scope: entry.scope,
            key: entry.key,
            value: entry.value,
            changedAt: entry.changedAt,
            writtenAt: entry.queuedAt ?? entry.changedAt,
          })),
          args.getDeviceId?.() ?? null,
        ),
        del: (entry) => relay.deleteAccountSetting(entry.scope, entry.key, {
          writtenAt: entry.queuedAt ?? entry.changedAt,
          deviceId: args.getDeviceId?.() ?? null,
        }),
      });
    },
    async pull(cursor) {
      const page = await args.relay!.getAccountSettings({ since: cursor });
      if (!page) return null;
      return { rows: page.settings, cursor: page.cursor, truncated: page.truncated };
    },
    toRow: (row) => ({
      value: row.value,
      updatedAt: row.updatedAt,
      changedAt: row.changedAt,
      writerDeviceId: row.writerDeviceId,
      // A delete is a row here, not an absence. Dropping it would leave the
      // value readable on this machine after it was deleted on another one.
      ...(row.deleted === true ? { deleted: true } : {}),
    }),
  });

  /**
   * The cached rows' keys, split and sorted by key, for each scope and for all
   * of them. Settings are listed on every config read and account pass, and
   * each list split every key in the cache again. Built once per cache
   * revision (which changes with any write, pull, reset or account switch);
   * the rows themselves are always read live.
   */
  type SplitKey = { composite: string; scope: string; key: string };
  let keyIndex: { revision: number; all: SplitKey[]; byScope: Map<string, SplitKey[]> } | null = null;
  const indexedKeys = (scope: string | undefined): SplitKey[] => {
    const revision = cache.revision();
    if (keyIndex?.revision !== revision) {
      const all: SplitKey[] = [];
      for (const composite of Object.keys(cache.readCache().rows)) {
        const split = splitCacheKey(composite);
        if (split) all.push({ composite, ...split });
      }
      // Stable, so keys equal across scopes keep the cache's order, as before.
      all.sort((left, right) => left.key.localeCompare(right.key));
      const byScope = new Map<string, SplitKey[]>();
      for (const entry of all) {
        const inScope = byScope.get(entry.scope);
        if (inScope) inScope.push(entry);
        else byScope.set(entry.scope, [entry]);
      }
      keyIndex = { revision, all, byScope };
    }
    return scope ? keyIndex.byScope.get(scope) ?? [] : keyIndex.all;
  };

  /** Hears this machine's own writes (`onLocalChange`); a remote pull has `startPeriodicSync`'s callback. */
  const localChangeListeners = new Set<(scope: string, key: string) => void>();
  const noteLocalChange = (scope: string, key: string): void => {
    for (const listener of [...localChangeListeners]) {
      try {
        listener(scope, key);
      } catch {
        // A listener never breaks a write.
      }
    }
  };

  return {
    /** The whole cached view, optionally narrowed to one scope. */
    list(scope?: string): AccountSettingRecord[] {
      const entries = indexedKeys(scope);
      const current = cache.readCache();
      const rows: AccountSettingRecord[] = [];
      for (const { composite, scope: rowScope, key } of entries) {
        const setting = current.rows[composite];
        // A tombstone is bookkeeping, not a setting. Callers list settings.
        if (!setting || setting.deleted) continue;
        rows.push({ scope: rowScope, key, ...setting });
      }
      return rows;
    },

    /**
     * Keys in one scope that some machine deleted. `list` hides tombstones;
     * a copy between scopes needs them so it does not bring a deleted row back.
     */
    deletedKeys(scope: string): Array<{ key: string; updatedAt: string }> {
      const entries = indexedKeys(scope);
      const current = cache.readCache();
      const keys: Array<{ key: string; updatedAt: string }> = [];
      for (const { composite, key } of entries) {
        const setting = current.rows[composite];
        if (setting?.deleted) keys.push({ key, updatedAt: setting.updatedAt });
      }
      return keys;
    },

    get(scope: string, key: string): unknown {
      const row = cache.readCache().rows[cacheKey(scope, key)];
      // A key deleted on another machine reads as absent here too, which is what
      // makes an account-scoped setting match on every machine.
      return row?.deleted ? undefined : row?.value;
    },

    /**
     * Record a change. Answers from the cache immediately; the upload is the
     * store's problem, not the caller's.
     */
    set(
      scope: string,
      key: string,
      value: unknown,
      options?: AccountSettingsWriteOptions,
    ): boolean {
      const changedAt = new Date(now()).toISOString();
      const written = cache.mutate((current, queue) => {
        current.rows[cacheKey(scope, key)] = {
          value,
          // Provisional until the relay stamps it. Marked with the local clock so
          // a later pull, whose stamps come from the Worker, always wins a tie.
          updatedAt: changedAt,
          changedAt,
          writerDeviceId: args.getDeviceId?.() ?? null,
        };
        queue({ scope, key, value, deleted: false, changedAt });
      }, { expectedAccountUserId: options?.expectedAccountUserId });
      if (written) noteLocalChange(scope, key);
      return written;
    },

    remove(scope: string, key: string, options?: AccountSettingsWriteOptions): boolean {
      const removed = cache.mutate((current, queue) => {
        // Keep a tombstone rather than dropping the row, for the same reason the
        // vault store does: a dropped row leaves nothing for a stale page from a
        // pre-delete cursor to lose against, so the key comes back.
        const stamp = new Date(now()).toISOString();
        current.rows[cacheKey(scope, key)] = {
          value: undefined,
          updatedAt: stamp,
          changedAt: stamp,
          writerDeviceId: args.getDeviceId?.() ?? null,
          deleted: true,
        };
        queue({
          scope,
          key,
          value: undefined,
          deleted: true,
          changedAt: new Date(now()).toISOString(),
        });
      }, { expectedAccountUserId: options?.expectedAccountUserId });
      if (removed) noteLocalChange(scope, key);
      return removed;
    },

    /**
     * Hears each write this machine makes (any caller of this shared store:
     * a project runtime, the brain's routes, the DAEX Scouts registry). Called
     * after the cache took the row; returns the stop.
     */
    onLocalChange(listener: (scope: string, key: string) => void): () => void {
      localChangeListeners.add(listener);
      return () => {
        localChangeListeners.delete(listener);
      };
    },

    /** Flush what is queued, then take what changed. Single-flight. */
    sync(): Promise<AccountCacheSyncStatus> {
      return cache.sync();
    },

    /**
     * Drop every cached account setting. Called on an account switch.
     *
     * Settings survive sign-out by design — the vault does not. Resetting a
     * user's theme and keybindings because their token expired would read as
     * data loss for values that were never secret. So this is only for the
     * account-switch path, where the alternative is showing one user another
     * user's configuration.
     */
    clearForAccountSwitch(): void {
      cache.reset();
    },

    /** Start (or join) the shared background sync. Refcounted; see the helper. */
    startPeriodicSync(intervalMs = DEFAULT_SYNC_INTERVAL_MS, onRemoteRowsApplied?: () => void): () => void {
      return cache.startPeriodicSync(intervalMs, undefined, onRemoteRowsApplied);
    },

    /** How this machine's settings sync is doing, without the network. */
    health(): AccountCacheHealth {
      return cache.health();
    },

    /** Changes whenever the cached settings may have changed; see `AccountCacheStore.revision`. */
    revision(): number {
      return cache.revision();
    },

    /** False on a brain with no account service to sync with (`--no-sync`): no other computer shares its settings. */
    hasRelay(): boolean {
      return args.relay !== null;
    },

    /** Also log to `logger`; see `getSharedAccountSettingsStore`. */
    attachLogger(logger: AccountSettingsLogger): void {
      cache.attachLogger(logger);
    },

    /** Drop in-memory settings, bump epoch, and delete `account-settings.json` (used on account removal). */
    purge(): void {
      cache.resetAndDelete();
    },

    /** Test seam; never used in production. */
    cachePathForTests(): string {
      return cache.cachePath;
    },
  };
}

export type AccountSettingsStore = ReturnType<typeof createAccountSettingsStore>;

/**
 * One store per machine ADE directory: two stores over one cache file would
 * race each other's cursor and queue.
 */
const registry = createStoreRegistry<AccountSettingsStore>();

export function getSharedAccountSettingsStore(
  adeDir: string,
  create: () => AccountSettingsStore,
): AccountSettingsStore {
  return registry.get(adeDir, () => {
    const store = create();
    // Machine-shared: its failures belong in the machine's log, whoever built it.
    const machineLogger = machineAccountStoreLogger(adeDir);
    if (machineLogger) store.attachLogger(machineLogger);
    return store;
  });
}

/** Test seam: drops the singletons so one test cannot see another's store. */
export function resetSharedAccountSettingsStoresForTests(): void {
  registry.resetForTests();
}
