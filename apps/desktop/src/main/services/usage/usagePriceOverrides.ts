import fs from "node:fs";
import path from "node:path";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { BRAND } from "../../../shared/brand";
import { AdeExpectedError } from "../../../shared/expectedError";
import type { AdeUsageModelPrice } from "../../../shared/types/usage";
import { isRecord, writeTextAtomic } from "../shared/utils";
import type { TokenPrice } from "./usagePricing";

/**
 * Prices the user set and model ids they mapped onto another model. The list
 * belongs to the account: one row every computer reads. The file in this
 * machine's ADE home is its local copy (and the whole list when signed out).
 * The ledger worker is a fresh process per scan and reads the file when it
 * starts; the brain re-reads it when a setter or the account writes it.
 */
/** Under the machine's ADE home, so an isolated runtime (`ADE_HOME`) keeps its own prices. */
function priceOverridesPath(): string {
  return path.join(resolveMachineAdeDir(), "usage-price-overrides.json");
}
const PRICE_OVERRIDES_FORMAT_VERSION = 1;
const JOIN_AGAIN_MS = 2 * 60_000;
/** The account's row, under the `all` scope. */
const PRICE_OVERRIDES_ACCOUNT_KEY = "usage.modelPrices";
/** The account store never uploads a larger value (`MAX_UPLOAD_VALUE_CHARS`). */
const MAX_ACCOUNT_ROW_CHARS = 16_000;

/** USD per million tokens, as the user typed them. */
export type UsagePriceOverride = AdeUsageModelPrice;

type PriceOverridesList = {
  version: 1;
  prices: Record<string, UsagePriceOverride>;
  /** `from` model id → the model its usage counts as. */
  aliases: Record<string, string>;
};

export type UsagePriceOverridesFile = PriceOverridesList & {
  /** The account this list came from; absent when this computer made it. */
  accountUserId?: string;
  /** The list this computer had before an account's replaced it. */
  own?: PriceOverridesList;
  /**
   * When `own` joined each account's list. It joins again for two minutes, in
   * case another computer saved the list at the same moment; after that, a price
   * removed there must not come back.
   */
  ownJoined?: Record<string, number>;
  /** Models changed while the account could not be asked; they join its list when it can. */
  unsent?: { accountUserId: string; models: string[] };
};

/** The account's copy of the list, as the brain reaches it. */
export type AccountPriceOverrides = {
  /** Null when signed out. */
  userId(): string | null;
  /** False until this computer has read the account's newest list. */
  ready(): boolean;
  read(scope: string, key: string): unknown;
  write(scope: string, key: string, value: unknown, options: { expectedAccountUserId: string }): boolean;
  sync(): Promise<unknown>;
};

/** One per open project; they reach the same store, and the newest answers. */
const links: AccountPriceOverrides[] = [];
const changeListeners = new Set<() => void>();

type LoadedPriceOverrides = { prices: Map<string, TokenPrice>; aliases: Map<string, string>; file: UsagePriceOverridesFile };

let loadedPriceOverrides: LoadedPriceOverrides | null = null;

/** Override and alias keys match a model id however its runtime spelled it. */
export function usagePriceOverrideKey(model: string): string {
  return (model ?? "").trim().toLowerCase();
}

/**
 * Model ids are keys, and a model id can be any string (`constructor`,
 * `__proto__`), so the records carry no prototype to collide with.
 */
function emptyPriceOverridesFile(): UsagePriceOverridesFile {
  return { version: PRICE_OVERRIDES_FORMAT_VERSION, prices: Object.create(null), aliases: Object.create(null) };
}

function parsePriceOverridesFile(raw: unknown): UsagePriceOverridesFile {
  const file = emptyPriceOverridesFile();
  if (!isRecord(raw) || raw.version !== PRICE_OVERRIDES_FORMAT_VERSION) return file;
  if (isRecord(raw.prices)) {
    for (const [model, value] of Object.entries(raw.prices)) {
      const override = normalizePriceOverride(value);
      const key = usagePriceOverrideKey(model);
      if (override && key) file.prices[key] = override;
    }
  }
  if (isRecord(raw.aliases)) {
    for (const [from, to] of Object.entries(raw.aliases)) {
      const fromKey = usagePriceOverrideKey(from);
      const target = typeof to === "string" ? to.trim() : "";
      if (fromKey && target && usagePriceOverrideKey(target) !== fromKey) file.aliases[fromKey] = target;
    }
  }
  return file;
}

export function normalizePriceOverride(value: unknown): UsagePriceOverride | null {
  if (!isRecord(value)) return null;
  const rate = (field: unknown): number | null => (typeof field === "number" && Number.isFinite(field) && field >= 0 && field <= 1_000_000 ? field : null);
  const input = rate(value.input);
  const output = rate(value.output);
  if (input == null || output == null) return null;
  // A cache rate is optional, but one that was sent and is not a valid rate
  // rejects the price: dropping it would quietly bill those tokens at input.
  const cacheRead = rate(value.cacheRead);
  const cacheWrite = rate(value.cacheWrite);
  if ((value.cacheRead != null && cacheRead == null) || (value.cacheWrite != null && cacheWrite == null)) return null;
  return { input, output, ...(cacheRead != null ? { cacheRead } : {}), ...(cacheWrite != null ? { cacheWrite } : {}) };
}

function loadPriceOverrides(): LoadedPriceOverrides {
  let file = emptyPriceOverridesFile();
  try {
    const raw = JSON.parse(fs.readFileSync(priceOverridesPath(), "utf8")) as unknown;
    file = parsePriceOverridesFile(raw);
    if (isRecord(raw) && typeof raw.accountUserId === "string") file.accountUserId = raw.accountUserId;
    if (isRecord(raw) && isRecord(raw.own)) file.own = parsePriceOverridesFile(raw.own);
    if (isRecord(raw) && isRecord(raw.ownJoined)) {
      file.ownJoined = Object.fromEntries(Object.entries(raw.ownJoined).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
    }
    if (isRecord(raw) && isRecord(raw.unsent) && typeof raw.unsent.accountUserId === "string" && Array.isArray(raw.unsent.models)) {
      file.unsent = { accountUserId: raw.unsent.accountUserId, models: raw.unsent.models.filter((key): key is string => typeof key === "string") };
    }
  } catch {
    // No file, or an unreadable one: no overrides.
  }
  const prices = new Map<string, TokenPrice>();
  for (const [model, override] of Object.entries(file.prices)) {
    // A blank cache rate bills at the input rate, as the user would expect
    // from leaving it empty; 0 means the tokens are free.
    prices.set(model, {
      input: override.input / 1_000_000,
      output: override.output / 1_000_000,
      cacheRead: (override.cacheRead ?? override.input) / 1_000_000,
      cacheWrite: (override.cacheWrite ?? override.input) / 1_000_000,
    });
  }
  return { prices, aliases: new Map(Object.entries(file.aliases)), file };
}

function usagePriceOverrides(): LoadedPriceOverrides {
  loadedPriceOverrides ??= loadPriceOverrides();
  return loadedPriceOverrides;
}

export function readUsagePriceOverrides(): UsagePriceOverridesFile {
  return usagePriceOverrides().file;
}

/** The price the user set for a model, as per-token rates; null when none. */
export function customTokenPrice(model: string): TokenPrice | null {
  return usagePriceOverrides().prices.get(usagePriceOverrideKey(model)) ?? null;
}

/**
 * The model a usage record counts as. Follows a chain of mappings to its end
 * and stops at a loop, so `a → b → a` leaves `a` as itself.
 */
export function applyUsageModelAlias(model: string): string {
  const aliases = usagePriceOverrides().aliases;
  if (aliases.size === 0) return model;
  let current = model;
  const seen = new Set<string>([usagePriceOverrideKey(model)]);
  for (let hop = 0; hop < 16; hop += 1) {
    const next = aliases.get(usagePriceOverrideKey(current));
    if (!next) break;
    const key = usagePriceOverrideKey(next);
    if (seen.has(key)) return model;
    seen.add(key);
    current = next;
  }
  return current;
}

function savePriceOverridesFile(file: UsagePriceOverridesFile): void {
  writeTextAtomic(priceOverridesPath(), `${JSON.stringify(file, null, 2)}\n`);
  loadedPriceOverrides = null;
}

const listOf = ({ version, prices, aliases }: PriceOverridesList): PriceOverridesList => ({ version, prices, aliases });

/** The list this computer made itself. */
const ownList = (file: UsagePriceOverridesFile): PriceOverridesList | undefined => file.accountUserId ? file.own : listOf(file);

/** `list` as the account's copy here, keeping aside the list this computer made itself. */
function asAccountFile(list: PriceOverridesList, userId: string, before: UsagePriceOverridesFile, joined = true): UsagePriceOverridesFile {
  const own = ownList(before);
  const ownJoined = joined ? { [userId]: Date.now(), ...before.ownJoined } : before.ownJoined;
  return { ...listOf(list), accountUserId: userId, ...(own ? { own } : {}), ...(own && ownJoined ? { ownJoined } : {}) };
}

/** The account's list, or undefined when it has none this build can read. */
function readAccountList(from: AccountPriceOverrides): PriceOverridesList | undefined {
  const row = from.read(ACCOUNT_SCOPE_ALL, PRICE_OVERRIDES_ACCOUNT_KEY);
  if (!isRecord(row) || row.version !== PRICE_OVERRIDES_FORMAT_VERSION) return undefined;
  return JSON.stringify(row).length <= MAX_ACCOUNT_ROW_CHARS ? parsePriceOverridesFile(row) : undefined;
}

const fitsAccount = (list: PriceOverridesList): boolean => JSON.stringify(list).length <= MAX_ACCOUNT_ROW_CHARS;

function carry<T>(key: string, from: Record<string, T>, to: Record<string, T>): void {
  if (key in from) to[key] = from[key]!;
  else delete to[key];
}

/**
 * Brings this computer's file up to the account's list, and tells the usage
 * service when the prices changed. Changes the account has not had yet join
 * its list first, and once, the models only this computer had a price for. An account with no list changes nothing here, except that
 * another account's list goes away. Signed out, the prices stay as they are.
 */
export function syncAccountPriceOverrides(): void {
  const account = links.at(-1);
  const userId = account?.userId();
  if (!account || !userId) return;
  const file = loadPriceOverrides().file;
  const unsent = file.unsent?.accountUserId === userId ? file.unsent.models : [];
  let list = readAccountList(account);
  const own = Date.now() - (file.ownJoined?.[userId] ?? Infinity) > JOIN_AGAIN_MS ? undefined : ownList(file);
  const onlyHere = own && list
    ? [...Object.keys(own.prices), ...Object.keys(own.aliases)].filter((key) => !(key in list!.prices) && !(key in list!.aliases))
    : [];
  let joined = onlyHere.length === 0;
  if (unsent.length > 0 || onlyHere.length > 0) {
    // Merging into a list this computer has not read yet could undo another computer's change.
    if (!account.ready()) return;
    const join = (mine: readonly string[]): PriceOverridesList | null => {
      const merged = readAccountList(account) ?? listOf(file);
      for (const [keys, from] of [[mine, own ?? file], [unsent, file]] as const) {
        for (const key of keys) {
          carry(key, from.prices, merged.prices);
          carry(key, from.aliases, merged.aliases);
        }
      }
      return fitsAccount(merged) ? merged : null;
    };
    const all = join(onlyHere);
    // Too long for the account with them: they wait in `own` until there is room.
    const merged = all ?? (unsent.length > 0 && onlyHere.length > 0 ? join([]) : null);
    joined ||= all !== null;
    if (merged) {
      if (!account.write(ACCOUNT_SCOPE_ALL, PRICE_OVERRIDES_ACCOUNT_KEY, merged, { expectedAccountUserId: userId })) return;
      list = merged;
    }
  }
  let next: UsagePriceOverridesFile;
  if (list) next = asAccountFile(list, userId, file, joined);
  else if (file.accountUserId && file.accountUserId !== userId) next = file.own ?? emptyPriceOverridesFile();
  else return;
  if (JSON.stringify(next) === JSON.stringify(file)) return;
  const changed = JSON.stringify(listOf(next)) !== JSON.stringify(listOf(file));
  savePriceOverridesFile(next);
  if (changed) for (const listener of [...changeListeners]) listener();
}

/** An open project's way to the account store. Returns the unlink, for when it closes. */
export function linkAccountPriceOverrides(link: AccountPriceOverrides): () => void {
  links.push(link);
  syncAccountPriceOverrides();
  return () => {
    const at = links.indexOf(link);
    if (at >= 0) links.splice(at, 1);
  };
}

/** Hears prices that arrived from the account, not ones set here. */
export function onAccountPriceOverridesChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * Writes one change to the account's list and the overrides file, and reloads it. `price: null`
 * removes a model's price; `mapTo: null` removes its mapping. Mapping a model
 * drops its own price: its usage is priced as the target from then on.
 *
 * Every model id in `models` gets the same change: one display name can stand
 * for several raw ids (a dated id, a `[1m]` variant). The change is applied to
 * the file as it is on disk now, not this process's copy, so another writer's
 * change made since (the brain and an in-process service, two brains) survives.
 */
export function updateUsagePriceOverrides(change: {
  models: readonly string[];
  price?: UsagePriceOverride | null;
  mapTo?: string | null;
}): UsagePriceOverridesFile {
  const keys = [...new Set(change.models.map(usagePriceOverrideKey).filter(Boolean))];
  if (keys.length === 0) throw new Error("A model id is required.");
  const normalized = change.price ? normalizePriceOverride(change.price) : null;
  if (change.price && !normalized) throw new Error("A price needs input and output rates in USD per million tokens.");
  const target = change.mapTo?.trim() ?? "";
  // The file is then the account's list, plus any change still on its way there.
  syncAccountPriceOverrides();
  const account = links.at(-1);
  const userId = account?.userId() ?? null;
  const before = loadPriceOverrides().file;
  // The same `own`, so a price removed here leaves it however the change is saved.
  const file = { ...loadPriceOverrides().file, ...(before.own ? { own: before.own } : {}) };
  for (const key of keys) {
    if (change.price !== undefined) {
      if (normalized) file.prices[key] = normalized;
      else delete file.prices[key];
    }
    if (change.mapTo !== undefined) {
      if (!target || usagePriceOverrideKey(target) === key) delete file.aliases[key];
      else {
        file.aliases[key] = target;
        delete file.prices[key];
      }
    }
    // Removed by a person, so it must not join again from this computer's old list.
    if (before.own && !(key in file.prices)) delete before.own.prices[key];
    if (before.own && !(key in file.aliases)) delete before.own.aliases[key];
  }
  const list = listOf(file);
  // A list made here that is too long for the account stays on this computer.
  const fits = fitsAccount(list);
  if (userId && before.accountUserId === userId && !fits) {
    throw new AdeExpectedError("You have too many custom prices to save another. Remove one first.", "user");
  }
  if (account && userId && fits && account.ready()) {
    if (!account.write(ACCOUNT_SCOPE_ALL, PRICE_OVERRIDES_ACCOUNT_KEY, list, { expectedAccountUserId: userId })) {
      throw new AdeExpectedError(`${BRAND.NAME} couldn't save this price to your account. Try again.`, "user");
    }
    // A first list is made from `own`; a later one has joined it, or it waits for room.
    savePriceOverridesFile(asAccountFile(list, userId, before, before.accountUserId !== userId));
    return readUsagePriceOverrides();
  }
  // Signed out, or the account has not answered yet: the change waits here for
  // the account it belongs to. Signed out, this computer's own list gets it too,
  // so another account that signs in here never inherits the last one's prices.
  if (!userId && file.accountUserId) {
    const own = listOf(file.own ?? emptyPriceOverridesFile());
    for (const key of keys) {
      carry(key, file.prices, own.prices);
      carry(key, file.aliases, own.aliases);
    }
    file.own = own;
  }
  const owner = userId ?? before.accountUserId ?? before.unsent?.accountUserId;
  const waiting = before.unsent && before.unsent.accountUserId === owner ? before.unsent.models : [];
  savePriceOverridesFile({
    ...file,
    ...(owner ? { unsent: { accountUserId: owner, models: [...new Set([...waiting, ...keys])] } } : {}),
  });
  if (account && userId) void account.sync().then(syncAccountPriceOverrides).catch(() => {});
  return readUsagePriceOverrides();
}
