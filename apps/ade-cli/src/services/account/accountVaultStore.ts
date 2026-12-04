import fs from "node:fs";
import path from "node:path";
import {
  createAccountCacheStore,
  createStoreRegistry,
  type AccountCacheHealth,
  type AccountCacheLogger,
  type AccountCacheSyncListener,
  type AccountCacheSyncStatus,
  type AccountCacheUploadResult,
} from "./accountCacheStore";
import { machineAccountStoreLogger } from "./accountCacheDiagnostics";
import { uploadAccountItems } from "./accountCacheUpload";
import { EncryptedFileCredentialStore } from "../credentials/credentialStore";
import {
  ACCOUNT_VAULT_PULL_SCHEMA,
  NEWER_VAULT_KINDS,
  isAccountVaultItemKind,
  readVaultItemAccount,
  readWhereScope,
  type AccountStaleDelete,
  type AccountVaultItem,
  type AccountVaultItemKind,
  type AccountVaultWhereChange,
  type AccountVaultWrite,
  type VaultItemAccount,
  type AccountWriteResult,
} from "../push/accountRelayRows";
import {
  ACCOUNT_VAULT_NO_REVISION,
  type AccountVaultWriteOptions,
} from "../../../../desktop/src/shared/types/accountVault";
import type { WhereScope } from "../../../../desktop/src/shared/whereScope";

/**
 * The machine's copy of the vault.
 *
 * Same cache machinery as the settings store — it is literally the same helper
 * — and for the same reason: an agent that needed a network round trip to read
 * an API key would stall on every launch, and a laptop on a train would stop
 * working. The account makes credentials follow you; it does not make them
 * require a server.
 *
 * What is different, and therefore what lives here, is three things: a
 * `<scope, kind, key>` axis; the rule that the server's "I cannot read this"
 * must never overwrite a value that still works here; and sign-out behaviour.
 * The file holds credentials, so it is **purged on a deliberate sign-out** —
 * settings survive a sign-out, the vault does not. Resetting someone's theme
 * because their token expired reads as data loss; leaving synced API keys
 * readable on a machine they just signed out of is the wrong default for a
 * shared or handed-on laptop.
 */

const CACHE_FILE = "account-vault.json.enc";
const LEGACY_CACHE_FILE = "account-vault.json";
const CACHE_VERSION = 1;
const DEFAULT_SYNC_INTERVAL_MS = 30_000;
/** How long checked writes over a row the relay cannot open wait (see `unreadableHolds`). */
const UNREADABLE_HOLD_MIN_MS = 60_000;
const UNREADABLE_HOLD_MAX_MS = 60 * 60_000;
const CACHE_PAYLOAD_KEY = "account.vault.cache.v1";
/** The Worker's `MAX_ITEMS_PER_WRITE`; a longer batch is refused whole (413). */
const MAX_ITEMS_PER_PUT = 100;

/** Separator for the composite cache key. NUL cannot occur in any of the three. */
const KEY_SEPARATOR = "\u0000";

export type AccountVaultLogger = AccountCacheLogger;

type CachedItem = {
  value: string | null;
  updatedAt: string;
  writerDeviceId: string | null;
  refreshOwner: string | null;
  /** True on a tombstone: the key was deleted on some machine. */
  deleted?: boolean;
  /**
   * Not for this computer: the relay sends no value. A value this machine held
   * before stays until `forgetWithheld`, so the sign-in sync can tell whose
   * files to remove and whether the newest login is in the account.
   */
  withheld?: true;
  /** Whose sign-in a withheld item is. */
  account?: VaultItemAccount;
  where?: WhereScope;
  whereAt?: string;
};

type PendingWrite = {
  scope: string;
  kind: AccountVaultItemKind;
  key: string;
  value: string | null;
  deleted: boolean;
  refreshOwner: string | null;
  /** Monotonic per cache; see `AccountCachePending` for why it is not a time. */
  seq: number;
  /** Cache-owned; see `AccountCachePending`. */
  queuedAt?: string;
  parked?: { reason: string; at: string };
  /**
   * The account's revision of the item this write replaces, as far as this
   * machine knows (`ACCOUNT_VAULT_NO_REVISION` for none). Absent on an entry
   * queued before revisions existed.
   */
  baseRevision?: string;
  /** The caller named a revision: the relay writes this only while the row still has `baseRevision`. */
  checkRevision?: true;
  /** The computers a new sign-in is for; absent keeps the row's. */
  where?: WhereScope | null;
};

/**
 * What a write answers: `queued` (this machine holds it and uploads it),
 * `stale` (it named a revision the item no longer has here; nothing changed),
 * or `refused` (signed out, another account, or the cache could not be saved).
 */
export type AccountVaultWriteAnswer = "queued" | "stale" | "refused";

type AccountVaultStoreWriteOptions = AccountVaultWriteOptions & {
  /** Relay metadata stays local to the brain store and is never a wire arg. */
  refreshOwner?: string | null;
  /** The computers a new sign-in is for; absent keeps the row's, null is every computer. */
  where?: WhereScope | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}


function readNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function decodeCachedItem(value: unknown): CachedItem | null {
  if (!isRecord(value)) return null;
  const updatedAt = nonEmptyString(value.updatedAt);
  const itemValue = value.value === null || typeof value.value === "string" ? value.value : undefined;
  const writerDeviceId = readNullableString(value.writerDeviceId);
  const refreshOwner = readNullableString(value.refreshOwner);
  if (!updatedAt || itemValue === undefined || writerDeviceId === undefined || refreshOwner === undefined) return null;
  if (value.deleted !== undefined && typeof value.deleted !== "boolean") return null;
  const where = readWhereScope(value.where);
  const whereAt = nonEmptyString(value.whereAt);
  return {
    value: itemValue,
    updatedAt,
    writerDeviceId,
    refreshOwner,
    ...(value.deleted === true ? { deleted: true } : {}),
    ...(value.withheld === true ? { withheld: true as const, ...readVaultItemAccount(value.account) } : {}),
    ...(where && whereAt ? { where, whereAt } : {}),
  };
}

function decodePendingWrite(value: unknown): PendingWrite | null {
  if (!isRecord(value)) return null;
  const scope = nonEmptyString(value.scope);
  const kind = isAccountVaultItemKind(value.kind) ? value.kind : null;
  const key = nonEmptyString(value.key);
  const itemValue = value.value === null || typeof value.value === "string" ? value.value : undefined;
  const refreshOwner = readNullableString(value.refreshOwner);
  if (
    !scope
    || !kind
    || !key
    || itemValue === undefined
    || typeof value.deleted !== "boolean"
    || refreshOwner === undefined
    || typeof value.seq !== "number"
    || !Number.isSafeInteger(value.seq)
    || value.seq <= 0
  ) return null;
  const baseRevision = nonEmptyString(value.baseRevision);
  return {
    scope,
    kind,
    key,
    value: itemValue,
    deleted: value.deleted,
    refreshOwner,
    seq: value.seq,
    ...(baseRevision ? { baseRevision } : {}),
    // A check without a revision to check against would never pass; it goes as a plain write.
    ...(baseRevision && value.checkRevision === true ? { checkRevision: true as const } : {}),
    ...(value.where === null ? { where: null } : readWhereScope(value.where) ? { where: readWhereScope(value.where) } : {}),
  };
}

/** `<scope> <kind> <key>`, NUL-separated. */
function cacheKey(scope: string, kind: string, key: string): string {
  return `${scope}${KEY_SEPARATOR}${kind}${KEY_SEPARATOR}${key}`;
}

function splitCacheKey(
  composite: string,
): { scope: string; kind: AccountVaultItemKind; key: string } | null {
  const parts = composite.split(KEY_SEPARATOR);
  if (parts.length !== 3 || !parts[0] || !parts[2] || !isAccountVaultItemKind(parts[1])) return null;
  return {
    scope: parts[0]!,
    kind: parts[1],
    key: parts[2]!,
  };
}

export type AccountVaultRelay = {
  /**
   * Where the relay lives (the push relay client's `baseUrl`). What the cache
   * learned about the relay is kept against it, so a different relay is asked
   * again.
   */
  baseUrl?: string;
  getAccountVault(options?: { since?: string | null; scope?: string | null }): Promise<{
    items: AccountVaultItem[];
    cursor: string | null;
    truncated: boolean;
  } | null>;
  /** `results` only from a relay that answers per item; see `AccountWriteResult`. */
  putAccountVault(
    items: AccountVaultWrite[],
    deviceId: string | null,
  ): Promise<{ updatedAt: string | null; results?: AccountWriteResult<AccountVaultItem>[] } | null>;
  deleteAccountVaultItem(
    scope: string,
    kind: string,
    key: string,
    options?: { writtenAt?: string | null; deviceId?: string | null; ifRevision?: string | null },
  ): Promise<boolean | AccountStaleDelete<AccountVaultItem> | null>;
  putAccountVaultWhere?(
    items: ReadonlyArray<{ scope: string; kind: AccountVaultItemKind; key: string }>,
    change: AccountVaultWhereChange,
  ): Promise<"ok" | "unsupported" | "stale" | null>;
};

export function createAccountVaultStore(args: {
  adeDir: string;
  relay: AccountVaultRelay | null;
  getAccountUserId: () => string | null;
  getDeviceId?: () => string | null;
  logger?: AccountVaultLogger;
  now?: () => number;
}) {
  const now = args.now ?? Date.now;
  const logger = args.logger ?? { info: () => {}, warn: () => {} };
  const cachePath = path.join(args.adeDir, CACHE_FILE);
  const legacyCachePath = path.join(args.adeDir, LEGACY_CACHE_FILE);
  // The cache payload uses the same machine key as credentials.json.enc, but
  // has its own encrypted envelope and path. Tests can point both paths at a
  // temporary directory without touching the user's live ADE state.
  const encryptedCacheStore = new EncryptedFileCredentialStore({
    credentialsPath: cachePath,
    machineKeyPath: path.join(args.adeDir, "secrets", ".machine-key"),
    lockPath: `${cachePath}.lock`,
    // The account cache parses this payload once and keeps the rows; a
    // settled-read copy would be a second decrypted vault, never read again.
    cacheSettledReads: false,
  });
  let legacyCacheLoaded = false;

  const removeLegacyCache = (): void => {
    if (!fs.existsSync(legacyCachePath)) {
      legacyCacheLoaded = false;
      return;
    }
    try {
      fs.rmSync(legacyCachePath, { force: true });
      legacyCacheLoaded = false;
    } catch (error) {
      logger.warn("account.vault_legacy_cache_remove_failed", {
        error: error instanceof Error ? error.message : String(error ?? ""),
      });
    }
  };

  const readCacheFile = (targetPath: string): unknown | null => {
    if (fs.existsSync(targetPath)) {
      const encrypted = encryptedCacheStore.getSync(CACHE_PAYLOAD_KEY);
      if (!encrypted) return null;
      try {
        const parsed = JSON.parse(encrypted) as unknown;
        // A previous migration may have completed before its cleanup. Once a
        // valid encrypted copy is readable, the plaintext sibling is no longer
        // needed and must not remain as a second credential source.
        removeLegacyCache();
        return parsed;
      } catch {
        return null;
      }
    }
    if (!fs.existsSync(legacyCachePath)) return null;
    try {
      legacyCacheLoaded = true;
      return JSON.parse(fs.readFileSync(legacyCachePath, "utf8")) as unknown;
    } catch {
      legacyCacheLoaded = false;
      return null;
    }
  };

  const writeCacheFile = (_targetPath: string, contents: string): void => {
    // EncryptedFileCredentialStore performs the lock, atomic replacement, and
    // 0600 creation. The plaintext legacy file is removed only after this
    // encrypted write succeeds.
    encryptedCacheStore.setSync(CACHE_PAYLOAD_KEY, contents);
    if (legacyCacheLoaded || fs.existsSync(legacyCachePath)) removeLegacyCache();
  };

  /**
   * Checked writes on hold, by cache key. A checked write that loses to a row
   * the relay cannot open (a rotated `VAULT_ENCRYPTION_KEY`) leaves the cache
   * on its old revision, because the cache keeps the readable value (see
   * `toRow`). Without this hold, the caller reads that old revision again
   * and sends the same refused write on each tick. The wait doubles from 1
   * minute to 1 hour, and a write that reaches the account clears it.
   */
  const unreadableHolds = new Map<string, { refusals: number; until: number }>();
  const holdUnreadable = (composite: string, kind: string): void => {
    const refusals = (unreadableHolds.get(composite)?.refusals ?? 0) + 1;
    const waitMs = Math.min(UNREADABLE_HOLD_MAX_MS, UNREADABLE_HOLD_MIN_MS * 2 ** Math.min(refusals - 1, 6));
    unreadableHolds.set(composite, { refusals, until: now() + waitMs });
    logger.info("account.vault_checked_write_held", { kind, refusals, waitMs });
  };
  const noteUploadResult = (
    pending: readonly PendingWrite[],
    result: AccountCacheUploadResult<AccountVaultItem> | null,
  ): void => {
    if (!result) return;
    const bySeq = new Map(pending.map((entry) => [entry.seq, entry]));
    for (const seq of result.completedSeqs ?? []) {
      const entry = bySeq.get(seq);
      if (entry) unreadableHolds.delete(cacheKey(entry.scope, entry.kind, entry.key));
    }
    for (const { seq, current } of result.superseded ?? []) {
      const entry = bySeq.get(seq);
      if (!entry || !current || current.deleted || current.value !== null) continue;
      holdUnreadable(cacheKey(entry.scope, entry.kind, entry.key), entry.kind);
    }
  };

  const cache = createAccountCacheStore<CachedItem, PendingWrite, AccountVaultItem>({
    adeDir: args.adeDir,
    cacheFileName: CACHE_FILE,
    cacheVersion: CACHE_VERSION,
    rowsField: "items",
    getAccountUserId: args.getAccountUserId,
    logger,
    defaultSyncIntervalMs: DEFAULT_SYNC_INTERVAL_MS,
    changeMarkKind: "vault",
    flushOnWriteAfterMs: 250,
    pullSchema: { schema: ACCOUNT_VAULT_PULL_SCHEMA, resetEvent: "account.vault_cursor_reset" },
    now,
    events: {
      writeFailed: "account.vault_cache_write_failed",
      mutationDropped: "account.vault_mutation_dropped",
      uploadFailed: "account.vault_upload_failed",
      pullFailed: "account.vault_pull_failed",
      pullTruncated: "account.vault_pull_truncated",
      cacheEntryDropped: "account.vault_cache_entry_dropped",
      purgeFailed: "account.vault_purge_failed",
      itemsParked: "account.vault_items_parked",
      writesSuperseded: "account.vault_writes_superseded",
    },
    readFile: readCacheFile,
    writeFile: writeCacheFile,
    hasRelay: () => args.relay !== null,
    relayId: () => args.relay?.baseUrl ?? null,
    pendingMatches: (existing, write) =>
      existing.scope === write.scope
      && existing.kind === write.kind
      && existing.key === write.key,
    pendingKey: (entry) => cacheKey(entry.scope, entry.kind, entry.key),
    remoteKey: (item) => cacheKey(item.scope, item.kind, item.key),
    decodeRow: decodeCachedItem,
    decodePending: decodePendingWrite,
    async upload(pending) {
      const relay = args.relay!;
      const deviceId = args.getDeviceId?.() ?? null;
      const allWrites = pending.filter((entry) => !entry.deleted && entry.value != null);
      // Kinds newer than some deployed Workers go in their own batch, so an
      // older Worker refuses only those rows, never every other credential.
      // Within a group, one item a Worker will not take is set aside on its
      // own, never held against the rest.
      const result = await uploadAccountItems<PendingWrite, AccountVaultItem>({
        groups: [
          allWrites.filter((entry) => !NEWER_VAULT_KINDS.has(entry.kind)),
          allWrites.filter((entry) => NEWER_VAULT_KINDS.has(entry.kind)),
        ],
        deletes: pending.filter((entry) => entry.deleted),
        maxBatch: MAX_ITEMS_PER_PUT,
        put: (batch) => relay.putAccountVault(
          batch.map((entry) => ({
            scope: entry.scope,
            kind: entry.kind,
            key: entry.key,
            value: entry.value!,
            refreshOwner: entry.refreshOwner,
            ...(entry.queuedAt ? { writtenAt: entry.queuedAt } : {}),
            ...(entry.checkRevision && entry.baseRevision ? { ifRevision: entry.baseRevision } : {}),
            ...(entry.where !== undefined ? { where: entry.where } : {}),
          })),
          deviceId,
        ),
        del: (entry) => relay.deleteAccountVaultItem(entry.scope, entry.kind, entry.key, {
          writtenAt: entry.queuedAt ?? null,
          deviceId,
          ...(entry.checkRevision && entry.baseRevision ? { ifRevision: entry.baseRevision } : {}),
        }),
      });
      noteUploadResult(pending, result);
      return result;
    },
    async pull(cursor) {
      const page = await args.relay!.getAccountVault({ since: cursor });
      if (!page) return null;
      return { rows: page.items, cursor: page.cursor, truncated: page.truncated };
    },
    // A switch of computers that landed just before this machine's own write has that write's stamp.
    changedAtSameStamp: (item, cached) =>
      (item.withheld ?? false) !== (cached.withheld ?? false)
      || JSON.stringify(item.where ?? null) !== JSON.stringify(cached.where ?? null),
    toRow: (item, cached) => {
      const where = item.where && item.whereAt ? { where: item.where, whereAt: item.whereAt } : {};
      // A tombstone is the one row that DOES have to replace a readable local
      // value: it says the credential was deleted on another machine, and the
      // consumer has to hear it.
      if (item.deleted) {
        return {
          value: null,
          updatedAt: item.updatedAt,
          writerDeviceId: item.writerDeviceId,
          refreshOwner: item.refreshOwner,
          deleted: true,
          ...where,
        };
      }
      if (item.withheld) {
        return {
          value: cached?.value ?? null,
          updatedAt: item.updatedAt,
          writerDeviceId: item.writerDeviceId,
          refreshOwner: item.refreshOwner,
          withheld: true,
          ...(item.account ? { account: item.account } : {}),
          ...where,
        };
      }
      // Otherwise a row the relay could not open keeps its old value visible on
      // the surface so it can say "ADE cannot read this"; do NOT let it
      // overwrite a value this machine still holds, or a key rotation on the
      // server would wipe a working local credential.
      if (item.value === null && cached?.value != null) return null;
      return {
        value: item.value,
        updatedAt: item.updatedAt,
        writerDeviceId: item.writerDeviceId,
        refreshOwner: item.refreshOwner,
        ...where,
      };
    },
  });

  /**
   * Revisions. A row that came from the account (a pull, a landed write, a
   * refused write's answer) carries the relay's `updatedAt`, which is the
   * account's revision of it. A row with a write still queued here gets
   * `local:<seq>`: two local writes can share a clock stamp, a sequence never
   * repeats, so a caller that read before the other one never matches after.
   */
  const pendingFor = (current: { pending: PendingWrite[] }, composite: string): PendingWrite | undefined =>
    current.pending.find((entry) => cacheKey(entry.scope, entry.kind, entry.key) === composite);

  const revisionOf = (
    current: { pending: PendingWrite[]; rows: Record<string, CachedItem> },
    composite: string,
  ): string => {
    const pending = pendingFor(current, composite);
    if (pending) return `local:${pending.seq}`;
    return current.rows[composite]?.updatedAt ?? ACCOUNT_VAULT_NO_REVISION;
  };

  /**
   * The account's revision a new write replaces. A queued write that the new
   * one replaces never reaches the account, so its base carries over; if it was
   * already in flight and lands first, the relay lets the new one through as
   * this device's own last write. Undefined when a queued entry is older than
   * revisions, so its base is not known.
   */
  const baseFor = (
    current: { pending: PendingWrite[]; rows: Record<string, CachedItem> },
    composite: string,
  ): string | undefined => {
    const pending = pendingFor(current, composite);
    if (pending) return pending.baseRevision;
    return current.rows[composite]?.updatedAt ?? ACCOUNT_VAULT_NO_REVISION;
  };

  /**
   * One write or delete. With `expectedRevision`, it goes only while the item
   * here still has that revision (else `stale`, and nothing changes), and the
   * relay checks it again against the account's row when it uploads.
   */
  const write = (
    scope: string,
    kind: AccountVaultItemKind,
    key: string,
    value: string | null,
    options: AccountVaultStoreWriteOptions | undefined,
  ): AccountVaultWriteAnswer => {
    const expectedRevision = options?.expectedRevision;
    let stale = false;
    const queued = cache.mutate((current, queue) => {
      const composite = cacheKey(scope, kind, key);
      const baseRevision = baseFor(current, composite);
      if (expectedRevision !== undefined
        && (revisionOf(current, composite) !== expectedRevision
          || baseRevision === undefined
          || (unreadableHolds.get(composite)?.until ?? 0) > now())) {
        stale = true;
        return;
      }
      const check = expectedRevision !== undefined ? { checkRevision: true as const } : {};
      const revision = baseRevision !== undefined ? { baseRevision } : {};
      if (value === null) {
        // Keep a local tombstone rather than dropping the row. It is what stops
        // a stale page from a cursor taken before this delete from resurrecting
        // the key here, and it is what the pull hands to a consumer on another
        // machine so it can drop its own copy too.
        current.rows[composite] = {
          value: null,
          updatedAt: new Date(now()).toISOString(),
          writerDeviceId: args.getDeviceId?.() ?? null,
          refreshOwner: null,
          deleted: true,
        };
        queue({ scope, kind, key, value: null, deleted: true, refreshOwner: null, ...revision, ...check });
        return;
      }
      const refreshOwner = options?.refreshOwner !== undefined
        ? options.refreshOwner
        : kind === "linear_refresh_token"
          ? (args.getDeviceId?.() ?? null)
          : null;
      // Writing the key again is what un-deletes it: the tombstone goes. The
      // item keeps its where, as it does on the account, unless the write names one.
      const before = current.rows[composite];
      const kept = before && !before.deleted && options?.where === undefined
        ? {
          ...(before.withheld ? { withheld: true as const } : {}),
          ...(before.where && before.whereAt ? { where: before.where, whereAt: before.whereAt } : {}),
        }
        : options?.where ? { where: options.where, whereAt: new Date(now()).toISOString() } : {};
      // A queued write that this one replaces may have named the where the account has not heard yet.
      const queuedWhere = pendingFor(current, composite)?.where;
      const where = options?.where !== undefined ? options.where : queuedWhere;
      current.rows[composite] = {
        value,
        updatedAt: new Date(now()).toISOString(),
        writerDeviceId: args.getDeviceId?.() ?? null,
        refreshOwner,
        ...kept,
      };
      queue({ scope, kind, key, value, deleted: false, refreshOwner, ...revision, ...check, ...(where !== undefined ? { where } : {}) });
    }, { expectedAccountUserId: options?.expectedAccountUserId });
    if (!queued) return "refused";
    return stale ? "stale" : "queued";
  };

  /**
   * The cached items' keys, split and sorted by key, for each scope and for
   * all of them. Every provider login pass, Claude pass check, Jira read and
   * project secret read lists the vault, and each list split every key again.
   * Built once per cache revision (any write, pull, reset or account switch
   * changes it); the items themselves are always read live.
   */
  type SplitKey = { composite: string; split: { scope: string; kind: AccountVaultItemKind; key: string } };
  let keyIndex: { revision: number; all: SplitKey[]; byScope: Map<string, SplitKey[]> } | null = null;
  const indexedKeys = (scope: string | undefined): SplitKey[] => {
    const revision = cache.revision();
    if (keyIndex?.revision !== revision) {
      const all: SplitKey[] = [];
      for (const composite of Object.keys(cache.readCache().rows)) {
        const split = splitCacheKey(composite);
        if (split) all.push({ composite, split });
      }
      // Stable, so keys equal across scopes keep the cache's order, as before.
      all.sort((left, right) => left.split.key.localeCompare(right.split.key));
      const byScope = new Map<string, SplitKey[]>();
      for (const entry of all) {
        const inScope = byScope.get(entry.split.scope);
        if (inScope) inScope.push(entry);
        else byScope.set(entry.split.scope, [entry]);
      }
      keyIndex = { revision, all, byScope };
    }
    return scope ? keyIndex.byScope.get(scope) ?? [] : keyIndex.all;
  };

  return {
    /**
     * Every item this machine knows about, with values omitted.
     *
     * The list surface never needs the credentials themselves, and a list call
     * that returned them would be one careless log line away from printing
     * every key a user owns.
     */
    list(scope?: string): Array<{
      scope: string;
      kind: AccountVaultItemKind;
      key: string;
      updatedAt: string;
      /** False when the relay could not open the stored bytes. */
      readable: boolean;
      refreshOwner: string | null;
      /** True on a tombstone, so a consumer can drop its own copy of the key. */
      deleted?: boolean;
      /** Pass back as `expectedRevision` to write only while the item is still this. */
      revision: string;
      /** Not for this computer. */
      withheld?: true;
      /** Whose sign-in a withheld item is. */
      account?: VaultItemAccount;
      where?: WhereScope;
      whereAt?: string;
    }> {
      const entries = indexedKeys(scope);
      const current = cache.readCache();
      const queuedSeq = new Map(current.pending.map((entry) => [cacheKey(entry.scope, entry.kind, entry.key), entry.seq]));
      const rows = [];
      for (const { composite, split } of entries) {
        const item = current.rows[composite];
        if (!item) continue;
        const seq = queuedSeq.get(composite);
        rows.push({
          ...split,
          updatedAt: item.updatedAt,
          readable: item.value !== null,
          refreshOwner: item.refreshOwner,
          ...(item.deleted === true ? { deleted: true } : {}),
          // Same rule as `revisionOf`, without a scan of the queue per row.
          revision: seq !== undefined ? `local:${seq}` : item.updatedAt,
          ...(item.withheld ? { withheld: true as const, ...(item.account ? { account: item.account } : {}) } : {}),
          ...(item.where && item.whereAt ? { where: item.where, whereAt: item.whereAt } : {}),
        });
      }
      // Already in key order: the index is sorted.
      return rows;
    },

    /** The credential itself. Callers are the services that use it, not the UI. */
    get(scope: string, kind: AccountVaultItemKind, key: string): string | null {
      return cache.readCache().rows[cacheKey(scope, kind, key)]?.value ?? null;
    },

    /** Queue a write. False when it was refused, or (with `expectedRevision`) stale. */
    set(
      scope: string,
      kind: AccountVaultItemKind,
      key: string,
      value: string,
      options?: AccountVaultStoreWriteOptions,
    ): boolean {
      return write(scope, kind, key, value, options) === "queued";
    },

    /** Queue a delete (a tombstone). False when it was refused, or (with `expectedRevision`) stale. */
    remove(
      scope: string,
      kind: AccountVaultItemKind,
      key: string,
      options?: AccountVaultWriteOptions,
    ): boolean {
      return write(scope, kind, key, null, options) === "queued";
    },

    /** `set` with the answer, so a caller that named a revision can tell `stale` from refused. */
    trySet(
      scope: string,
      kind: AccountVaultItemKind,
      key: string,
      value: string,
      options?: AccountVaultStoreWriteOptions,
    ): AccountVaultWriteAnswer {
      return write(scope, kind, key, value, options);
    },

    /** `remove` with the answer; see `trySet`. */
    tryRemove(
      scope: string,
      kind: AccountVaultItemKind,
      key: string,
      options?: AccountVaultWriteOptions,
    ): AccountVaultWriteAnswer {
      return write(scope, kind, key, null, options);
    },

    /**
     * Change which computers these items are for, on the account at once (it
     * is the person's click, and the account decides), then take the answer.
     * Never queued: a switch that could not be made now says so.
     */
    async setWhere(
      items: ReadonlyArray<{ scope: string; kind: AccountVaultItemKind; key: string }>,
      change: AccountVaultWhereChange,
    ): Promise<"ok" | "unsupported" | "stale" | "unavailable"> {
      if (!args.relay?.putAccountVaultWhere) return "unsupported";
      // A write still queued here goes first, so the account has the row the switch is about.
      await cache.sync();
      const answer = await args.relay.putAccountVaultWhere(items, change);
      if (answer === "ok") await cache.sync();
      return answer ?? "unavailable";
    },

    /** Drop the value this machine still holds of an item that is not for it (see `CachedItem.withheld`). */
    forgetWithheld(scope: string, kind: AccountVaultItemKind, key: string): void {
      const composite = cacheKey(scope, kind, key);
      const row = cache.readCache().rows[composite];
      if (!row?.withheld || row.value === null) return;
      cache.mutate((current) => {
        const held = current.rows[composite];
        if (held?.withheld) current.rows[composite] = { ...held, value: null };
      });
    },

    /**
     * Flush what is queued, then take what changed. Single-flight. With
     * `maxAgeMs`, answers from the cache when the last successful pull is
     * younger than that and nothing is queued, so a read path can ask for
     * freshness without paying a request per call.
     */
    sync(options?: { maxAgeMs?: number } | null): Promise<AccountCacheSyncStatus> {
      const maxAgeMs = options?.maxAgeMs;
      return typeof maxAgeMs === "number" && Number.isFinite(maxAgeMs)
        ? cache.syncIfStale(maxAgeMs)
        : cache.sync();
    },

    /**
     * How this machine's vault sync is doing, without the network. ADE MCP's
     * status and Settings show it: a vault that cannot sync never receives the
     * account's ADE MCP secret.
     */
    health(): AccountCacheHealth {
      return cache.health();
    },

    /** Keys in one scope and kind whose write from this machine has not reached the account yet. */
    pendingKeys(scope: string, kind: AccountVaultItemKind): string[] {
      return cache.pendingKeys()
        .map(splitCacheKey)
        .filter((split): split is NonNullable<typeof split> => split !== null && split.scope === scope && split.kind === kind)
        .map((split) => split.key);
    },

    /** Keys in one scope and kind whose write the account service refused (parked, retried hourly). */
    parkedKeys(scope: string, kind: AccountVaultItemKind): string[] {
      return cache.parkedKeys()
        .map(splitCacheKey)
        .filter((split): split is NonNullable<typeof split> => split !== null && split.scope === scope && split.kind === kind)
        .map((split) => split.key);
    },

    /** Start (or join) the shared background sync. Refcounted; see the helper. */
    startPeriodicSync(intervalMs = DEFAULT_SYNC_INTERVAL_MS, onSync?: AccountCacheSyncListener): () => void {
      return cache.startPeriodicSync(intervalMs, onSync);
    },

    /**
     * Remove every account-held credential from this machine.
     *
     * Called on a deliberate sign-out. The cache file is deleted rather than
     * emptied, so nothing is left for a later reader to find, and any queued
     * upload goes with it — a signed-out machine has no business finishing a
     * write to an account it just left. A sync already in flight is abandoned
     * by the cache epoch rather than allowed to persist what it pulled.
     *
     * Device-only secrets are untouched: they never lived here.
     */
    purge(): void {
      cache.resetAndDelete();
      removeLegacyCache();
      logger.info("account.vault_purged", {});
    },

    /** Also log to `logger`; see `getSharedAccountVaultStore`. */
    attachLogger(logger: AccountVaultLogger): void {
      cache.attachLogger(logger);
    },

    cachePathForTests(): string {
      return cache.cachePath;
    },
  };
}

export type AccountVaultStore = ReturnType<typeof createAccountVaultStore>;

const registry = createStoreRegistry<AccountVaultStore>();

export function getSharedAccountVaultStore(
  adeDir: string,
  create: () => AccountVaultStore,
): AccountVaultStore {
  return registry.get(adeDir, () => {
    const store = create();
    // Machine-shared: its failures belong in the machine's log, whoever built it.
    const machineLogger = machineAccountStoreLogger(adeDir);
    if (machineLogger) store.attachLogger(machineLogger);
    return store;
  });
}

export function resetSharedAccountVaultStoresForTests(): void {
  registry.resetForTests();
}
