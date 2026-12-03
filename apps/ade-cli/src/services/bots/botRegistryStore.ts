/**
 * DAEX Scouts (`bot` in code): the account's scouts, as this brain reads and
 * writes them.
 *
 * The registry is account settings rows, scope `all`, one key per part
 * (`bots.<part>.<botId>`, `shared/botRegistry.ts`), the automations rule
 * pattern (`automations.rule.<id>`). Reads come from the machine's settings
 * cache (no network, no computer awake); writes land in the cache at once and
 * upload with the cache's own queue. Changes are heard from the settings
 * store's existing sync (`startPeriodicSync`'s remote-rows listener, which
 * joins the one shared sync timer) and from this store's own writes. Nothing
 * here polls.
 *
 * A project CTO scout keeps older clients in step: a home move also writes
 * `cto.homeMachine` in the repository's scope (`botHomeToCtoHomeRecord`).
 */
import { createHash } from "node:crypto";
import {
  BOT_SETTING_KEY_PREFIX,
  BOT_SETTING_SCOPE,
  botSettingKey,
  parseBotRows,
  type BotRegistryRowInput,
} from "../../../../desktop/src/shared/botRegistry";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { BOTS_LIMIT_SENTENCE, planBotRegistryChange } from "../../../../desktop/src/main/services/bots/botRegistryWrites";
import {
  isBotId,
  type BotId,
  type BotRegistryChange,
  type BotRegistryParse,
  type BotRegistryPart,
  type BotSummary,
} from "../../../../desktop/src/shared/types/bots";
import type { AccountSettingsStore } from "../account/accountSettingsStore";

type Logger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

/** The settings store calls this module uses. */
export type BotRegistrySettings = Pick<AccountSettingsStore, "list" | "get" | "set" | "revision" | "sync">
  & Partial<Pick<AccountSettingsStore, "startPeriodicSync" | "onLocalChange">>;

export type BotRegistryStore = {
  /** The account's scouts as this machine's cache has them. Never throws. */
  read(): BotRegistryParse;
  /** Live scouts (`read().bots`). */
  list(): BotSummary[];
  /** One live scout, or null (unknown, or deleted); a renamed repository's CTO by any of its ids. */
  get(botId: BotId): BotSummary | null;
  /** True when the scout was deleted (either tombstone). */
  isDeleted(botId: BotId): boolean;
  /** The id a scout goes by: a renamed repository's CTO has one per address, and one of them is its own. */
  canonicalId(botId: BotId): BotId;
  /**
   * Writes the rows, in order, one per part. Rejects with a plain sentence
   * when this brain has no account store, a row names a bad id, or the scout
   * was deleted (only another delete may write to a deleted scout).
   */
  write(writes: readonly BotRegistryChange[]): Promise<void>;
  /** Called on every change of the account's `bots.*` rows (a remote sync or a write here). */
  onChange(listener: () => void): () => void;
  /** Tell the store the settings may have changed (the runtime's settings-changed path). */
  noteSettingsMayHaveChanged(): void;
  /** Reads the account now. False when it couldn't be read: a row this cache lacks may be on the account. */
  synced(): Promise<boolean>;
  /** False on a brain with no account settings store (`--no-sync`, signed out of every store). */
  available(): boolean;
  /** One raw account setting (any scope), or undefined when absent or removed. Never throws. */
  readSetting(scope: string, key: string): unknown;
  /** When one of a scout's rows was last written (its `updatedAt`), or null. Never throws. */
  rowStamp?(part: BotRegistryPart, botId: BotId): string | null;
  dispose(): void;
};

const EMPTY: BotRegistryParse = { bots: [], deleted: [], skipped: [] };

export function createBotRegistryStore(args: {
  /** The machine's settings store; read on every call (null on a brain with sync off). */
  settings: () => BotRegistrySettings | null;
  /** A dev brain's own stores: they are the whole account, with nothing to read first. */
  standalone?: boolean;
  logger?: Logger | null;
}): BotRegistryStore {
  const logger = args.logger ?? null;
  const listeners = new Set<() => void>();
  let cache: { revision: number; parse: BotRegistryParse; signature: string; stamps: Map<string, string> } | null = null;
  let lastSignature: string | null = null;
  let stopSync: (() => void) | null = null;
  let stopLocal: (() => void) | null = null;
  let localFirePending = false;
  let disposed = false;

  const rowsOf = (settings: BotRegistrySettings): BotRegistryRowInput[] => {
    const rows: BotRegistryRowInput[] = [];
    // `list` already leaves out removed keys (no client removes a bot row: a
    // delete is the tombstone row plus `deletedAt`).
    for (const row of settings.list(BOT_SETTING_SCOPE)) {
      if (!row.key.startsWith(BOT_SETTING_KEY_PREFIX)) continue;
      rows.push({ scope: row.scope, key: row.key, value: row.value, updatedAt: row.updatedAt });
    }
    return rows;
  };

  const readNow = (): { parse: BotRegistryParse; signature: string; stamps: Map<string, string> } => {
    const settings = args.settings();
    if (!settings) return { parse: EMPTY, signature: "", stamps: new Map() };
    try {
      const revision = settings.revision();
      if (cache && cache.revision === revision) return cache;
      const rows = rowsOf(settings);
      const parse = parseBotRows(rows);
      const signature = createHash("sha256")
        .update(JSON.stringify(rows.map((row) => [row.key, row.updatedAt ?? null, row.deleted === true])))
        .digest("hex");
      const stamps = new Map<string, string>();
      for (const row of rows) if (row.updatedAt) stamps.set(row.key, row.updatedAt);
      cache = { revision, parse, signature, stamps };
      return cache;
    } catch (error) {
      logger?.warn("bots.registry_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return { parse: EMPTY, signature: lastSignature ?? "", stamps: new Map() };
    }
  };

  const fireIfChanged = (): void => {
    if (disposed) return;
    const { signature } = readNow();
    if (lastSignature === null) {
      lastSignature = signature;
      return;
    }
    if (signature === lastSignature) return;
    lastSignature = signature;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        logger?.warn("bots.registry_listener_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  };

  /** Joins the settings store's shared sync (refcounted: no timer of its own) once someone listens. */
  const ensureSyncJoined = (): void => {
    if (stopSync || disposed) return;
    const settings = args.settings();
    // Every write on this machine (the desktop's, the action bus's, a phone's
    // through sync) lands in the one shared store: heard here, once per tick.
    if (!stopLocal && settings?.onLocalChange) {
      stopLocal = settings.onLocalChange((scope, key) => {
        if (scope !== BOT_SETTING_SCOPE || !key.startsWith(BOT_SETTING_KEY_PREFIX) || localFirePending) return;
        localFirePending = true;
        queueMicrotask(() => {
          localFirePending = false;
          fireIfChanged();
        });
      });
    }
    if (!settings?.startPeriodicSync) return;
    try {
      stopSync = settings.startPeriodicSync(undefined, () => fireIfChanged());
    } catch (error) {
      logger?.warn("bots.registry_sync_join_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const read = (): BotRegistryParse => readNow().parse;

  const write = async (writes: readonly BotRegistryChange[]): Promise<void> => {
    if (!writes.length) return;
    const settings = args.settings();
    if (!settings) {
      throw new Error(`This computer isn't signed in to a ${BRAND.NAME} account, so it can't change ${BRAND.BOTS_NOUN}.`);
    }
    // The account's pins name no scout; every other change is one scout's.
    for (const entry of writes) {
      if (entry.part !== "pins" && !isBotId(entry.botId)) throw new Error(`Not a ${BRAND.BOT_NOUN} id: ${String(entry.botId)}.`);
    }
    // New scouts: the account holds its cap in its own write (`BOTS_LIMIT_SENTENCE`).
    const before = read();
    const newScouts = writes.flatMap((entry) => entry.part === "bot" && !entry.value.deletedAt
      && !before.bots.some((bot) => bot.id === entry.botId) && !before.deleted.some((gone) => gone.id === entry.botId)
      ? [entry.botId]
      : []);
    for (const entry of writes) {
      // Planned against the registry as it stands now (an earlier row of this
      // batch may have made the scout): the tombstone, the account cap and the
      // project CTO's `cto.homeMachine` mirror are the shared rules.
      for (const row of planBotRegistryChange(entry, read())) {
        const ok = settings.set(row.scope, row.key, row.value);
        if (!ok) {
          throw new Error(entry.part === "pins"
            ? "The account didn't take the change to your pins. Try again."
            : `The account didn't take the change to ${BRAND.BOT_NOUN} ${entry.botId}. Try again.`);
        }
      }
    }
    fireIfChanged();
    // Upload now rather than at the next shared pass; the cache already answers.
    const upload = settings.sync().catch((error: unknown) => {
      logger?.warn("bots.registry_upload_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    });
    if (!newScouts.length) return;
    // A new scout waits for its own upload: one the account refused at its cap
    // is gone from this cache then (the settings store drops it), and the
    // caller (a phone, a browser, `bots.adoptChat`, an agent) gets the reason,
    // not a scout that vanishes. `sync()` joins a pass already in flight, whose
    // upload was taken before this write, so one more pass, started after it,
    // carries it (a pull only, when the first one did). Offline, it stays
    // queued as before.
    if ((await upload) !== "ready") return;
    const ownPass = await settings.sync().catch((error: unknown) => {
      logger?.warn("bots.registry_upload_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    });
    if (ownPass !== "ready") return;
    const after = read();
    if (newScouts.some((id) => !after.bots.some((bot) => bot.id === id) && !after.deleted.some((gone) => gone.id === id))) {
      throw new Error(BOTS_LIMIT_SENTENCE);
    }
  };

  const canonicalId = (botId: BotId): BotId => read().merged?.[botId] ?? botId;

  return {
    read,
    list: () => read().bots,
    get: (botId) => {
      const id = canonicalId(botId);
      return read().bots.find((bot) => bot.id === id) ?? null;
    },
    isDeleted: (botId) => {
      const id = canonicalId(botId);
      return read().deleted.some((entry) => entry.id === id);
    },
    canonicalId,
    write,
    onChange(listener) {
      listeners.add(listener);
      if (lastSignature === null) lastSignature = readNow().signature;
      ensureSyncJoined();
      return () => {
        listeners.delete(listener);
      };
    },
    noteSettingsMayHaveChanged: () => fireIfChanged(),
    available: () => args.settings() !== null,
    synced: async () => {
      const status = await args.settings()?.sync().catch(() => null);
      fireIfChanged();
      return status === "ready" || args.standalone === true;
    },
    readSetting(scope, key) {
      try {
        return args.settings()?.get(scope, key);
      } catch {
        return undefined;
      }
    },
    rowStamp: (part, botId) => readNow().stamps.get(botSettingKey(part, botId)) ?? null,
    dispose() {
      disposed = true;
      listeners.clear();
      stopSync?.();
      stopSync = null;
      stopLocal?.();
      stopLocal = null;
    },
  };
}
