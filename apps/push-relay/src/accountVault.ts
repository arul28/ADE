/**
 * The vault: the half of "sign in once and your setup follows you" that IS a
 * secret.
 *
 * **This is platform encryption, not end-to-end.** Values arrive over TLS and
 * are sealed here with a key this Worker holds, so they are ciphertext at rest
 * in D1 and a database dump alone reveals nothing. An operator who can read the
 * Worker's secret can read the values. That is a real limit and it is stated
 * rather than implied.
 *
 * It is also the only honest option today. End-to-end needs a key the user's
 * machines share and this Worker never sees, and ADE has nothing to derive one
 * from: sign-in is Clerk OAuth, so there is no password, and a device-held key
 * cannot open what a brand-new machine needs to read on first sign-in. Adding a
 * user passphrase is a deliberate later opt-in, and the item shape here already
 * leaves room for it.
 *
 * Kept apart from `accountSettings.ts` even though they share a transport and an
 * account. A settings row is readable JSON any surface may render; a vault row
 * must never appear in a list, a log line, or a diagnostic. One table would put
 * both one query and one permission away from each other.
 *
 * Provider sign-ins (`provider_login`) are opaque here like every other value.
 * Some of them rotate their refresh tokens, and two machines that spend one
 * refresh token sign each other out, so this Worker never refreshes one and the
 * renewal owner is chosen by the clients, not here: the stale-write check below
 * keeps an old copy from replacing a newer one, and `refresh_owner` is stored
 * and returned for the clients to read, never enforced. Each kind has an
 * explicit owner in the item-kind allowlist below.
 *
 * A row's `updated_at` is also its revision. Every change moves it forward, so
 * a revision never comes back, and a write or delete can name the revision it
 * replaces (`ifRevision`). The Worker refuses it as `stale`, with the stored
 * row, when the row changed since then. That is what keeps a machine that
 * decided on an old copy from writing over a newer one, a removal included.
 *
 * A row can name the computers it is for (`where_scope`, the shared
 * `WhereScope`). Its value goes only to those: every answer that holds a value
 * is made by `rowToVaultItem`, which checks the calling computer. An ordinary
 * write keeps the row's where, so an app that does not know it never widens it.
 */
import {
  accountPageResult,
  accountRefusalResult,
  accountWriteResults,
  buildAccountPageQuery,
  countAndGuard,
  decodePathSegment,
  isRecord,
  json,
  parseAccountScopeKey,
  parseSinceParam,
  requiredString,
  staleWriteThreshold,
  writeClock,
  type AccountItemVerdict,
  type AttentionRelayEnv,
} from "./attentionShared";
import { WHERE_AS_BEFORE_KEY, whereAllowsMachine, type WhereScope } from "../../account-directory/src/whereScope";

/**
 * The key this Worker seals vault values with. Required: a vault that silently
 * stored plaintext because a secret was missing would be worse than one that
 * refuses to work, because nobody would find out until it mattered.
 */
type VaultEnv = AttentionRelayEnv & { VAULT_ENCRYPTION_KEY?: string };

const VAULT_AAD = new TextEncoder().encode("ade.account.vault.v1");

async function vaultKey(env: VaultEnv): Promise<CryptoKey | null> {
  const raw = env.VAULT_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  // A 32-byte key, base64. Hashing whatever is configured would accept a weak
  // secret silently; requiring the right shape makes a misconfiguration loud.
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64(raw);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  return await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** `v1.<iv>.<ciphertext+tag>`, both base64. */
async function sealValue(key: CryptoKey, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: VAULT_AAD },
    key,
    new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>,
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

async function openValue(key: CryptoKey, stored: string): Promise<string | null> {
  const parts = stored.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(parts[1]!), additionalData: VAULT_AAD },
      key,
      fromBase64(parts[2]!),
    );
    return new TextDecoder().decode(opened);
  } catch {
    // A row this key cannot open is reported as unreadable rather than dropped:
    // a rotated key must look like "ADE cannot read this", never like "you
    // never saved it", or a client would helpfully overwrite it.
    return null;
  }
}

function vaultUnavailable(): Response {
  return json(
    {
      ok: false,
      error: "vault encryption is not configured",
      code: "vault_unavailable",
      recovery: "The DAEX service owner must set VAULT_ENCRYPTION_KEY on the push relay.",
    },
    { status: 503 },
  );
}

/**
 * Value ceiling. An OAuth credential envelope is a few hundred bytes; this is
 * generous for a long API key and small enough that no item can crowd out an
 * account. Sealing adds a fixed overhead, so the stored column is bounded too.
 */
const MAX_VALUE_CHARS = 6_000;

/**
 * Kinds that need more room than `MAX_VALUE_CHARS`. A provider sign-in is a
 * whole login file (or a few), not one token: the largest measured one is
 * about 4 KB before the client wraps it. Sealed, the largest value is at most
 * about 4 × 16,000 + 44 characters (UTF-8 then base64), so one row stays far
 * under D1's limits and one item fits a single request under the 256 KiB body
 * limit.
 */
const MAX_VALUE_CHARS_BY_KIND: ReadonlyMap<string, number> = new Map([
  ["provider_login", 16_000],
  // The CTO's account copy: its notes, open work, routines and last turns,
  // gzipped (`shared/ctoAccountCopy.ts`). One per repository.
  ["cto_copy", 48_000],
]);

const MAX_ITEMS_PER_ACCOUNT = 2_000;
const MAX_ITEMS_PER_WRITE = 100;
export const MAX_ITEMS_PER_READ = 500;

const MAX_ITEM_KEY_LENGTH = 200;

/** The tiebreak columns after `updated_at`: the rest of the primary key. */
const VAULT_KEY_COLUMNS = ["scope_key", "item_kind", "item_key"];

/**
 * The shapes a vault item can take. Closed on purpose: an unknown kind would be
 * a credential ADE does not know how to refresh, revoke, or show, and accepting
 * one now is how a store grows a category nobody owns.
 */
const ITEM_KINDS = new Set([
  "secret",
  "provider_key",
  "integration",
  "provider_api_key",
  "linear_refresh_token",
  "project_secret",
  // ADE MCP's account secret and its connections (token hashes, never tokens).
  "ade_mcp",
  // A provider sign-in: the login a provider's CLI keeps on disk, carried to
  // the account's other computers and ADE Cloud. The brain's sign-in sync owns
  // the payload and the renewal rules.
  "provider_login",
  // The CTO's account copy (one per repository, key `cto`): what a new home
  // machine restores it from. The brain's CTO account copy owns the payload.
  "cto_copy",
]);

export type AccountVaultRow = {
  scope: string;
  kind: string;
  key: string;
  /**
   * The plaintext credential, opened with this Worker's key.
   *
   * Null means the stored bytes could not be opened — a rotated or wrong key.
   * That is reported rather than hidden, because a caller that saw the item
   * simply missing would helpfully overwrite a credential that is still good.
   */
  value: string | null;
  updatedAt: string;
  writerDeviceId: string | null;
  refreshOwner: string | null;
  deleted?: boolean;
  /** The row is not for the calling computer: it exists, and its value stays here. */
  withheld?: true;
  /** Whose sign-in a withheld row is, so the person can turn it on there. Never any part of the login. */
  account?: { email: string | null; id: string | null };
  /** The computers the row is for, and when that last changed. Absent: every computer. */
  where?: WhereScope;
  whereAt?: string;
};

type ParsedVaultWrite = {
  scope: string;
  kind: string;
  key: string;
  value: string;
  refreshOwner: string | null;
  /** Client clock; see `staleWriteThreshold`. */
  writtenAt: unknown;
  /** The revision this write replaces, `VAULT_REVISION_ABSENT`, or null for a write that names none. */
  ifRevision: string | null;
  /** The computers a new sign-in is for; null for every computer, undefined to keep the row's. */
  where: WhereScope | null | undefined;
};

/** More computers than a person has; keeps one row small. */
const MAX_WHERE_MACHINES = 100;
const MAX_MACHINE_KEY_LENGTH = 128;

function parseWhere(value: unknown): WhereScope | null {
  if (!isRecord(value) || !Array.isArray(value.machines) || value.machines.length > MAX_WHERE_MACHINES) return null;
  if (value.mode !== "everywhere" && value.mode !== "only" && value.mode !== "except") return null;
  const machines = value.machines.map((entry) => requiredString(entry, MAX_MACHINE_KEY_LENGTH));
  if (machines.some((entry) => !entry)) return null;
  return { mode: value.mode, machines: [...new Set(machines as string[])] };
}

/** The stored where, or null for none. One this Worker cannot read is for no computer, never for all. */
function storedWhere(raw: string | null | undefined): WhereScope | null {
  if (!raw) return null;
  try {
    return parseWhere(JSON.parse(raw)) ?? { mode: "only", machines: [] };
  } catch {
    return { mode: "only", machines: [] };
  }
}

/** The computer that asks: its machine key, as every account route reads it, and whether it is a DAEX Cloud one. */
type VaultCaller = { machineKey: string | null; cloud: boolean; knowsWhere: boolean };

function vaultCaller(request: Request): VaultCaller {
  const key = request.headers.get("x-ade-machine-key")?.trim() ?? "";
  return {
    machineKey: key && key.length <= MAX_MACHINE_KEY_LENGTH ? key : null,
    cloud: request.headers.get("x-ade-machine-kind") === "cloud",
    knowsWhere: request.headers.get("x-ade-vault-where") === "1",
  };
}

/**
 * `ifRevision` for "the client read no row at all". A tombstone is a row: it
 * has a revision, and a client that read one names that.
 */
export const VAULT_REVISION_ABSENT = "absent";

/**
 * A client's `ifRevision`: null when it named none (the write before revisions
 * existed), undefined when what it named is not a revision. A revision is an
 * `updated_at` this Worker returned, so anything that does not parse as a time
 * can never match one and is refused instead of quietly failing every time.
 */
function parseIfRevision(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (value === VAULT_REVISION_ABSENT) return VAULT_REVISION_ABSENT;
  if (typeof value !== "string" || value.length > 40 || Number.isNaN(Date.parse(value))) return undefined;
  return value;
}

/**
 * The next `updated_at` of a row that changes: the Worker clock, or one
 * millisecond past the stored stamp when that is not earlier. Two writes in one
 * millisecond (or on two Worker clocks a little apart) would otherwise leave
 * the same stamp, and a client holding that revision would replace the second
 * write without having seen it. Binds the new stamp twice.
 */
const NEXT_UPDATED_AT =
  "max(?, coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', account_vault_items.updated_at, '+0.001 seconds'), ?))";

/**
 * Item keys: one or more `/`-separated segments. The first is the original
 * vocabulary (`anthropic`, `ADE_API_KEY`, `repo-scoped:name`); later ones carry
 * the MCP server registry's `mcp/<server>/<env|header|oauth>/<name>`. No
 * segment is empty or starts with a dot, so a key never holds `..`, `//`, or a
 * leading or trailing `/`, and nothing reading one as a path can be walked out
 * of it. A `#` names one credential of a provider (`openai#work`, and
 * `openai#ade-cloud` for ADE Cloud's key), as the API key store writes it.
 */
const ITEM_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:#-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._:#-]*)*$/;

function parseItemKey(value: unknown): string | null {
  const key = requiredString(value, MAX_ITEM_KEY_LENGTH);
  if (!key) return null;
  return ITEM_KEY_PATTERN.test(key) ? key : null;
}

type ItemVerdict = AccountItemVerdict<ParsedVaultWrite>;

function checkWriteItem(value: unknown): ItemVerdict {
  if (!isRecord(value)) return { ok: false, reason: "invalid item" };
  // One field carries the credential. A caller offering pre-sealed bytes is
  // assuming an encryption model this Worker does not implement, and accepting
  // it would store something no reader here can ever open.
  if ("ciphertext" in value) return { ok: false, reason: "invalid item" };
  const scope = parseAccountScopeKey(value.scope);
  if (!scope) return { ok: false, reason: "invalid scope" };
  const kind = requiredString(value.kind, 32);
  if (!kind || !ITEM_KINDS.has(kind)) return { ok: false, reason: "unknown kind" };
  const key = parseItemKey(value.key);
  if (!key) return { ok: false, reason: "invalid key" };
  const plaintext = typeof value.value === "string" ? value.value : "";
  if (!plaintext) return { ok: false, reason: "empty value" };
  if (plaintext.length > (MAX_VALUE_CHARS_BY_KIND.get(kind) ?? MAX_VALUE_CHARS)) {
    return { ok: false, reason: "value too large" };
  }
  const refreshOwner = requiredString(value.refreshOwner, 128);
  const ifRevision = parseIfRevision(value.ifRevision);
  if (ifRevision === undefined) return { ok: false, reason: "invalid revision" };
  let where: WhereScope | null | undefined;
  if (value.where !== undefined) {
    where = value.where === null ? null : parseWhere(value.where);
    if (value.where !== null && !where) return { ok: false, reason: "invalid where" };
  }
  return {
    ok: true,
    write: { scope, kind, key, value: plaintext, refreshOwner, writtenAt: value.writtenAt, ifRevision, where },
  };
}

type VaultRowRecord = {
  scope_key: string;
  item_kind: string;
  item_key: string;
  ciphertext: string;
  updated_at: string;
  writer_device_id: string | null;
  refresh_owner: string | null;
  deleted: number;
  where_scope: string | null;
  where_at: string | null;
};

const VAULT_ROW_COLUMNS =
  "scope_key, item_kind, item_key, ciphertext, updated_at, writer_device_id, refresh_owner, deleted, where_scope, where_at";

/** The account a stored sign-in names, and nothing else of it. */
function accountNamed(value: string | null): AccountVaultRow["account"] {
  try {
    const account = (JSON.parse(value ?? "null") as { account?: unknown } | null)?.account;
    if (!isRecord(account)) return undefined;
    return { email: requiredString(account.email, 320), id: requiredString(account.id, 320) };
  } catch {
    return undefined;
  }
}

/**
 * One row as `caller` may see it: the only place a value is opened for an
 * answer. A row that is not for the caller has no value. An app that does not
 * know the where hears a removal, so it never reads the empty value as damaged.
 */
async function rowToVaultItem(key: CryptoKey, row: VaultRowRecord, caller: VaultCaller): Promise<AccountVaultRow> {
  const where = storedWhere(row.where_scope);
  const withheld = !row.deleted && where !== null && !whereAllowsMachine(where, caller.machineKey, caller.cloud);
  const item = {
    scope: row.scope_key,
    kind: row.item_kind,
    key: row.item_key,
    updatedAt: row.updated_at,
    writerDeviceId: row.writer_device_id,
    refreshOwner: row.refresh_owner,
    ...(caller.knowsWhere && where ? { where, whereAt: row.where_at ?? row.updated_at } : {}),
  };
  if (row.deleted || (withheld && !caller.knowsWhere)) return { ...item, value: null, deleted: true };
  if (withheld) {
    const account = accountNamed(await openValue(key, row.ciphertext));
    return { ...item, value: null, withheld: true, ...(account ? { account } : {}) };
  }
  return { ...item, value: await openValue(key, row.ciphertext) };
}

async function readVaultRow(
  env: VaultEnv,
  userId: string,
  item: { scope: string; kind: string; key: string },
): Promise<VaultRowRecord | null> {
  return await env.DB.prepare(`
    select ${VAULT_ROW_COLUMNS}
    from account_vault_items
    where user_id = ? and scope_key = ? and item_kind = ? and item_key = ?
  `).bind(userId, item.scope, item.kind, item.key).first<VaultRowRecord>();
}

async function handleRead(
  env: VaultEnv,
  userId: string,
  url: URL,
  caller: VaultCaller,
): Promise<Response> {
  const key = await vaultKey(env);
  if (!key) return vaultUnavailable();
  const cursor = parseSinceParam(url);
  const scopeParam = url.searchParams.get("scope");
  const scope = scopeParam?.trim() ? parseAccountScopeKey(scopeParam) : null;
  if (scopeParam != null && !scope) {
    return json({ ok: false, error: "invalid scope" }, { status: 400 });
  }

  const query = buildAccountPageQuery({
    userId,
    cursor,
    scope,
    keyColumns: VAULT_KEY_COLUMNS,
    limit: MAX_ITEMS_PER_READ,
  });
  const rows = await env.DB.prepare(`
    select ${VAULT_ROW_COLUMNS}
    from account_vault_items
    where ${query.where}
    order by ${query.orderBy}
    limit ?
  `).bind(...query.bindings).all<VaultRowRecord>();

  const paged = accountPageResult(rows.results, {
    limit: MAX_ITEMS_PER_READ,
    keyColumns: VAULT_KEY_COLUMNS,
    cursor,
  });
  const items: AccountVaultRow[] = [];
  for (const row of paged.page) items.push(await rowToVaultItem(key, row, caller));
  return json({
    ok: true,
    items,
    truncated: paged.truncated,
    cursor: paged.cursor,
  });
}

/**
 * `GET vault/item?scope&kind&key`: one item, opened. The account directory
 * reads a few named items per request; the full `GET vault` opens every item
 * of the scope to find them. `item: null` when there is no row, so a 404 here
 * always means a relay without this route.
 */
async function handleItemRead(env: VaultEnv, userId: string, url: URL, caller: VaultCaller): Promise<Response> {
  const scope = parseAccountScopeKey(url.searchParams.get("scope"));
  const kind = requiredString(url.searchParams.get("kind"), 32);
  const itemKey = parseItemKey(url.searchParams.get("key"));
  if (!scope || !kind || !ITEM_KINDS.has(kind) || !itemKey) {
    return json({ ok: false, error: "invalid item" }, { status: 400 });
  }
  const key = await vaultKey(env);
  if (!key) return vaultUnavailable();
  const row = await readVaultRow(env, userId, { scope, kind, key: itemKey });
  return json({ ok: true, item: row ? await rowToVaultItem(key, row, caller) : null });
}

/**
 * `GET vault/keys?scope[&kind]`: the live item keys of one scope, with no
 * value and nothing opened. For status views (which keys are saved), so they
 * never decrypt a credential they do not show. At most the account's item cap.
 */
async function handleKeysRead(env: VaultEnv, userId: string, url: URL): Promise<Response> {
  const scope = parseAccountScopeKey(url.searchParams.get("scope"));
  const kindParam = url.searchParams.get("kind");
  const kind = kindParam == null ? null : requiredString(kindParam, 32);
  if (!scope || (kindParam != null && (!kind || !ITEM_KINDS.has(kind)))) {
    return json({ ok: false, error: "invalid scope" }, { status: 400 });
  }
  const rows = await env.DB.prepare(`
    select item_kind, item_key, updated_at
    from account_vault_items
    where user_id = ? and scope_key = ? and deleted = 0${kind ? " and item_kind = ?" : ""}
    order by item_kind asc, item_key asc
    limit ?
  `).bind(...(kind ? [userId, scope, kind] : [userId, scope]), MAX_ITEMS_PER_ACCOUNT)
    .all<{ item_kind: string; item_key: string; updated_at: string }>();
  return json({
    ok: true,
    items: rows.results.map((row) => ({ scope, kind: row.item_kind, key: row.item_key, updatedAt: row.updated_at })),
  });
}

/**
 * The statement for one write.
 *
 * - `ifRevision` names a revision: change the row only while it still has
 *   that revision. A row this same device wrote last also passes, because the
 *   newer revision is this device's own earlier write (still in flight when
 *   this one was made); another machine's write in between leaves another
 *   device as the last writer. No row at all is refused too: the client read
 *   one, so this is not the row it decided on.
 * - `ifRevision` is `absent`: insert only when there is no row, a tombstone
 *   included. There is no same-device pass here: a client that read no row
 *   may have an empty cache (just signed in), and the row it would replace can
 *   be this device's own older one, a removal included.
 * - No `ifRevision`: the write before revisions existed. The upsert's `where`
 *   refuses only a write made before the stored row (`writtenAt`, with
 *   `itemResults`). A row this same device wrote last is never "newer" than
 *   its own write: its earlier write may still have been in flight when this
 *   one was made. (No `deviceId`: SQL's `= null` is never true, so the full
 *   check holds.)
 */
function vaultWriteStatement(
  env: VaultEnv,
  userId: string,
  write: ParsedVaultWrite,
  sealedValue: string,
  updatedAt: string,
  writerDeviceId: string | null,
  itemResults: boolean,
  clock: ReturnType<typeof writeClock>,
): D1PreparedStatement {
  // A write that names a where sets it. Every other write keeps the row's, but
  // a sign-in that comes back after a removal starts without one.
  const where = write.where ? JSON.stringify(write.where) : null;
  const whereAt = where ? updatedAt : null;
  const setWhere = write.where === undefined
    ? `,
        where_scope = case when account_vault_items.deleted = 1 then null else account_vault_items.where_scope end,
        where_at = case when account_vault_items.deleted = 1 then null else account_vault_items.where_at end`
    : ", where_scope = ?, where_at = ?";
  const setWhereBindings = write.where === undefined ? [] : [where, whereAt];
  if (write.ifRevision === VAULT_REVISION_ABSENT) {
    return env.DB.prepare(`
      insert into account_vault_items(
        user_id, scope_key, item_kind, item_key, ciphertext, updated_at, writer_device_id, refresh_owner, deleted,
        where_scope, where_at
      )
      values (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      on conflict(user_id, scope_key, item_kind, item_key) do nothing
    `).bind(userId, write.scope, write.kind, write.key, sealedValue, updatedAt, writerDeviceId, write.refreshOwner, where, whereAt);
  }
  if (write.ifRevision !== null) {
    return env.DB.prepare(`
      update account_vault_items
      set ciphertext = ?, updated_at = ${NEXT_UPDATED_AT}, writer_device_id = ?, refresh_owner = ?, deleted = 0${setWhere}
      where user_id = ? and scope_key = ? and item_kind = ? and item_key = ?
        and (updated_at = ? or writer_device_id = ?)
    `).bind(
      sealedValue,
      updatedAt,
      updatedAt,
      writerDeviceId,
      write.refreshOwner,
      ...setWhereBindings,
      userId,
      write.scope,
      write.kind,
      write.key,
      write.ifRevision,
      writerDeviceId,
    );
  }
  return env.DB.prepare(`
    insert into account_vault_items(
      user_id, scope_key, item_kind, item_key, ciphertext, updated_at, writer_device_id, refresh_owner, deleted,
      where_scope, where_at
    )
    values (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    on conflict(user_id, scope_key, item_kind, item_key) do update set
      ciphertext = excluded.ciphertext,
      updated_at = ${NEXT_UPDATED_AT},
      writer_device_id = excluded.writer_device_id,
      refresh_owner = excluded.refresh_owner,
      deleted = 0${setWhere}
    where account_vault_items.updated_at <= ? or account_vault_items.writer_device_id = ?
  `).bind(
    userId,
    write.scope,
    write.kind,
    write.key,
    sealedValue,
    updatedAt,
    writerDeviceId,
    write.refreshOwner,
    where,
    whereAt,
    updatedAt,
    updatedAt,
    ...setWhereBindings,
    itemResults ? staleWriteThreshold(clock, write.writtenAt) : staleWriteThreshold(clock, null),
    writerDeviceId,
  );
}

async function handleWrite(
  request: Request,
  env: VaultEnv,
  userId: string,
  caller: VaultCaller,
): Promise<Response> {
  const key = await vaultKey(env);
  if (!key) return vaultUnavailable();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(body) || !Array.isArray(body.items)) {
    return json({ ok: false, error: "items array required" }, { status: 400 });
  }
  if (body.items.length > MAX_ITEMS_PER_WRITE) {
    return json({ ok: false, error: "too many items in one write" }, { status: 413 });
  }
  const writerDeviceId = requiredString(body.deviceId, 128);
  const clock = writeClock(body.sentAt);

  const verdicts = body.items.map(checkWriteItem);
  // Per-item answers are opt-in. A client that does not ask treats a 200 as
  // "every item landed", so it keeps the all-or-nothing answer: a partial
  // success it could not see would drop the refused items from its queue.
  // A write that names a revision can be refused on its own, so naming one
  // asks for them too.
  const itemResults = body.itemResults === true
    || verdicts.some((verdict) => verdict.ok && verdict.write.ifRevision !== null);
  const firstRefusal = verdicts.find((verdict) => !verdict.ok);
  if (firstRefusal && !itemResults) {
    // All or nothing, same reasoning as settings: a caller that believes its
    // credential landed, when one silently did not, has a machine that will
    // fail later for no visible reason. `index` and `reason` say which item, so
    // a client can set it aside instead of resending the batch forever.
    const index = verdicts.indexOf(firstRefusal);
    return json(
      { ok: false, error: "invalid item", index, reason: (firstRefusal as { reason: string }).reason },
      { status: 400 },
    );
  }
  const parsed = verdicts.flatMap((verdict) => (verdict.ok ? [verdict.write] : []));
  if (!parsed.length) {
    return json({
      ok: true,
      written: 0,
      updatedAt: null,
      ...(itemResults ? { results: verdicts.map(accountRefusalResult) } : {}),
    });
  }

  if (await countAndGuard({
    env,
    table: "account_vault_items",
    userId,
    adding: parsed.length,
    ceiling: MAX_ITEMS_PER_ACCOUNT + MAX_ITEMS_PER_WRITE,
    extraWhere: " and deleted = 0",
  })) {
    return json({ ok: false, error: "account vault limit reached" }, { status: 507 });
  }

  const updatedAt = new Date(clock.nowMs).toISOString();
  // Indexed by position, not by a recomputed composite key: the batch below
  // walks the same array in the same order, so position is already the join.
  const sealed = await Promise.all(parsed.map((write) => sealValue(key, write.value)));
  // Each check is its statement's own `where`: atomic per row, so a write
  // racing another machine's cannot slip between a read and a write.
  const outcomes = await env.DB.batch(parsed.map((write, index) =>
    vaultWriteStatement(env, userId, write, sealed[index]!, updatedAt, writerDeviceId, itemResults, clock)));

  if (!itemResults) return json({ ok: true, written: parsed.length, updatedAt });

  const { results, written } = await accountWriteResults(verdicts, outcomes, async (write): Promise<AccountVaultRow | null> => {
    const row = await readVaultRow(env, userId, write);
    return row ? await rowToVaultItem(key, row, caller) : null;
  });
  return json({ ok: true, written, updatedAt: written > 0 ? updatedAt : null, results });
}

/**
 * Revoking a credential has to be possible from anywhere, including a machine
 * the user no longer has. A vault you can only add to is not a vault.
 *
 * With `?writtenAt=` (and `sentAt`), a delete made before the stored row was
 * last written is refused with `409 stale` and the stored row, the same rule as
 * a write: a machine back after days offline must not delete a value another
 * machine set since. A row the deleting device (`?deviceId=`) wrote last is
 * not refused: its own earlier write may have landed after this delete was made.
 *
 * With `?ifRevision=`, the rule is the write's (see `vaultWriteStatement`): the
 * delete goes only while the row still has that revision, or this device wrote
 * it last. `absent` deletes nothing; it answers `stale` when a live row exists.
 * A row that is already a tombstone is not refused: what the delete wanted is
 * already true.
 */
async function handleDelete(
  env: VaultEnv,
  userId: string,
  url: URL,
  scopeRaw: string | null,
  kindRaw: string | null,
  keyRaw: string | null,
  caller: VaultCaller,
): Promise<Response> {
  const scope = parseAccountScopeKey(scopeRaw);
  const key = parseItemKey(keyRaw);
  const kind = requiredString(kindRaw, 32);
  if (!scope || !key || !kind || !ITEM_KINDS.has(kind)) {
    return json({ ok: false, error: "invalid item" }, { status: 400 });
  }
  const ifRevision = parseIfRevision(url.searchParams.get("ifRevision"));
  if (ifRevision === undefined) return json({ ok: false, error: "invalid revision" }, { status: 400 });
  const clock = writeClock(url.searchParams.get("sentAt"));
  const threshold = staleWriteThreshold(clock, url.searchParams.get("writtenAt"));
  const deviceId = requiredString(url.searchParams.get("deviceId"), 128);
  const updatedAt = new Date(clock.nowMs).toISOString();
  let deleted = false;
  if (ifRevision !== VAULT_REVISION_ABSENT) {
    const result = await env.DB.prepare(`
      update account_vault_items
      set deleted = 1, ciphertext = '', updated_at = ${NEXT_UPDATED_AT}, writer_device_id = ?, refresh_owner = null,
        where_scope = null, where_at = null
      where user_id = ? and scope_key = ? and item_kind = ? and item_key = ? and deleted = 0
        and (updated_at ${ifRevision === null ? "<=" : "="} ? or writer_device_id = ?)
    `).bind(
      updatedAt,
      updatedAt,
      deviceId,
      userId,
      scope,
      kind,
      key,
      ifRevision ?? threshold,
      deviceId,
    ).run();
    deleted = (result.meta?.changes ?? 0) > 0;
  }
  const checked = ifRevision !== null || url.searchParams.has("writtenAt");
  if (!deleted && checked) {
    const row = await readVaultRow(env, userId, { scope, kind, key });
    const newer = ifRevision !== null || (row !== null && row.updated_at > threshold);
    if (row && !row.deleted && newer) {
      const sealKey = await vaultKey(env);
      if (!sealKey) return vaultUnavailable();
      return json(
        { ok: false, error: "a newer value exists", code: "stale", current: await rowToVaultItem(sealKey, row, caller) },
        { status: 409 },
      );
    }
  }
  return json({ ok: true, deleted });
}

/** At most this many rows in one `PUT vault/where`: one account's copies on the person's computers. */
const MAX_WHERE_ITEMS = 50;
/** Another writer can win the row between the read and the write this many times; then the caller tries again. */
const WHERE_WRITE_TRIES = 5;

/** The stored row a JSON `{ scope, kind, key, was }` entry was made from, unchanged since. */
const SAME_ROW = (row: string, item: string): string =>
  `${row}.deleted = 0 and ${row}.scope_key = json_extract(${item}.value, '$.scope') and ${row}.item_kind = json_extract(${item}.value, '$.kind')
    and ${row}.item_key = json_extract(${item}.value, '$.key') and ${row}.updated_at = json_extract(${item}.value, '$.was')`;

type WhereChange =
  /** One computer (a machine key, or DAEX Cloud's) on or off. */
  | { machine: string; on: boolean }
  /** Signed out everywhere: no computer keeps a copy, and the value is gone. */
  | { end: true };

/** `current` with one computer on or off; null (no choice yet, and none needed) stays null. */
function nextWhere(current: WhereScope | null, change: { machine: string; on: boolean }): WhereScope | null {
  if (!current && change.on) return null;
  const scope: WhereScope = current ?? { mode: "except", machines: [WHERE_AS_BEFORE_KEY] };
  const others = scope.machines.filter((machine) => machine !== change.machine);
  if (scope.mode === "only") return { mode: "only", machines: change.on ? [...others, change.machine] : others };
  if (change.on) return others.length && scope.mode === "except" ? { mode: "except", machines: others } : { mode: "everywhere", machines: [] };
  return { mode: "except", machines: [...(scope.mode === "except" ? others : []), change.machine] };
}

/**
 * `PUT vault/where` `{ items: [{scope, kind, key}], machine, on }` or
 * `{ items, end: true }`: which computers these rows are for. One statement
 * changes every row, only while each is still the one read: all of them change
 * or none does, and two computers that change them at once both land. The last writer stays the row's writer: a
 * change of where is never "a newer value" that beats its owner's renewal.
 */
async function handleWhereWrite(request: Request, env: VaultEnv, userId: string): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(body) || !Array.isArray(body.items) || !body.items.length || body.items.length > MAX_WHERE_ITEMS) {
    return json({ ok: false, error: "items array required" }, { status: 400 });
  }
  const machine = requiredString(body.machine, MAX_MACHINE_KEY_LENGTH);
  const change: WhereChange | null = body.end === true
    ? { end: true }
    : machine && typeof body.on === "boolean" ? { machine, on: body.on } : null;
  if (!change) return json({ ok: false, error: "invalid where" }, { status: 400 });
  const refs: Array<{ scope: string; kind: string; key: string }> = [];
  for (const value of body.items) {
    const scope = isRecord(value) ? parseAccountScopeKey(value.scope) : null;
    const kind = isRecord(value) ? requiredString(value.kind, 32) : null;
    const key = isRecord(value) ? parseItemKey(value.key) : null;
    // Only a sign-in has a place to be: no other kind has a reader that takes its copy away.
    if (!scope || kind !== "provider_login" || !key) return json({ ok: false, error: "invalid item" }, { status: 400 });
    refs.push({ scope, kind, key });
  }
  for (let attempt = 0; attempt < WHERE_WRITE_TRIES; attempt += 1) {
    const writes = new Map<string, { scope: string; kind: string; key: string; was: string; where: string }>();
    for (const ref of refs) {
      const row = await readVaultRow(env, userId, ref);
      if (!row || row.deleted) continue;
      const current = storedWhere(row.where_scope);
      const next: WhereScope | null = "end" in change ? { mode: "only", machines: [] } : nextWhere(current, change);
      if (!next) continue;
      if (next.machines.length > MAX_WHERE_MACHINES) return json({ ok: false, error: "invalid where" }, { status: 400 });
      const where = JSON.stringify(next);
      if (!("end" in change) && where === JSON.stringify(current)) continue;
      writes.set(`${ref.scope} ${ref.kind} ${ref.key}`, { ...ref, was: row.updated_at, where });
    }
    if (!writes.size) return json({ ok: true, changed: 0 });
    const items = JSON.stringify([...writes.values()]);
    const at = new Date().toISOString();
    const result = await env.DB.prepare(`
      update account_vault_items
      set where_scope = json_extract(item.value, '$.where'), where_at = ?, updated_at = ${NEXT_UPDATED_AT}${"end" in change ? ", deleted = 1, ciphertext = '', refresh_owner = null" : ""}
      from json_each(?) as item
      where user_id = ? and ${SAME_ROW("account_vault_items", "item")}
        and (
          select count(*) from json_each(?) as other join account_vault_items as row
          where row.user_id = ? and ${SAME_ROW("row", "other")}
        ) = ?
    `).bind(at, at, at, items, userId, items, userId, writes.size).run();
    const changed = result.meta?.changes ?? 0;
    if (changed > 0) return json({ ok: true, changed });
  }
  return json({ ok: false, error: "the sign-in changed at the same time", code: "stale" }, { status: 409 });
}

/**
 * Routes under `/attention/account/vault`. Returns `null` when the path is not
 * ours.
 *
 *   GET    vault?scope&since            items, opened, paged by revision
 *   PUT    vault                        { items: [...] } writes
 *   PUT    vault/where                  which computers rows are for (never a browser)
 *   DELETE vault/<scope>/<kind>/<key>   one removal
 *   GET    vault/item?scope&kind&key    one item, opened (never a browser)
 *   GET    vault/keys?scope[&kind]      live keys only, no value (never a browser)
 *
 * The caller has already authenticated; `userId` is the verified account and
 * every statement is scoped to it. No route names another account, so one
 * cannot be reached by guessing a path.
 */
export async function handleAccountVaultRoute(
  request: Request,
  env: VaultEnv,
  url: URL,
  userId: string,
  route: string[],
): Promise<Response | null> {
  if (route[0] !== "vault") return null;
  const caller = vaultCaller(request);

  if (route.length === 1 && request.method === "GET") {
    return await handleRead(env, userId, url, caller);
  }
  if (route.length === 1 && request.method === "PUT") {
    return await handleWrite(request, env, userId, caller);
  }
  if (route.length === 2 && route[1] === "where" && request.method === "PUT") {
    if (request.headers.has("origin")) return json({ ok: false, error: "origin not allowed" }, { status: 403 });
    return await handleWhereWrite(request, env, userId);
  }
  if (route.length === 2 && (route[1] === "item" || route[1] === "keys") && request.method === "GET") {
    // For the account directory's binding: a browser never reaches these
    // (`BROWSER_ACCOUNT_ROUTES` in relay.ts refuses them first). Checked here
    // again so a change to that list cannot open them by accident.
    if (request.headers.has("origin")) return json({ ok: false, error: "origin not allowed" }, { status: 403 });
    return route[1] === "item"
      ? await handleItemRead(env, userId, url, caller)
      : await handleKeysRead(env, userId, url);
  }
  // `/vault/<scope>/<kind>/<key>`. A key with `/` in it arrives encoded
  // (`%2F`) and stays one segment; one a proxy decoded on the way arrives as
  // several, and joining them gives back the same key.
  if (route.length >= 4 && request.method === "DELETE") {
    const keySegments = route.slice(3).map(decodePathSegment);
    return await handleDelete(
      env,
      userId,
      url,
      decodePathSegment(route[1]),
      decodePathSegment(route[2]),
      keySegments.some((segment) => segment === null) ? null : keySegments.join("/"),
      caller,
    );
  }
  return null;
}

/* ---- The account directory's Linear lease (directory secret, no account token) ---- */

/** The one item this route can change. */
const LINEAR_LEASE_ITEM = { kind: "integration", key: "linear" } as const;

function linearOAuthRefreshTokenOf(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || parsed.v !== 1 || parsed.authMode !== "oauth") return null;
    return typeof parsed.refreshToken === "string" && parsed.refreshToken.trim() ? parsed.refreshToken.trim() : null;
  } catch {
    return null;
  }
}

/**
 * `PUT /directory/accounts/<userId>/vault/linear-lease` from the account
 * directory's minute cron: publish a Linear grant the directory renewed but
 * could not publish while the person's request was open (the directory's
 * `linearRenewal.ts`). Directory provenance is the only credential, so the
 * route is as narrow as the job:
 *
 * - It changes only `integration/linear` of one repository scope.
 * - It changes a row only while that row still holds the refresh token the
 *   directory spent (`spentRefreshToken`). That token is dead at Linear, so
 *   such a row can only be replaced by its next turn. A row that was deleted,
 *   or that holds another grant (a new sign-in), is left alone.
 * - The new value must be a Linear OAuth grant, and the row's owner becomes
 *   `refreshOwner` (the directory), as on any renewal.
 *
 * A browser never reaches it: a request with an Origin is refused.
 */
export async function handleDirectoryLinearLeasePublish(
  request: Request,
  env: VaultEnv,
  url: URL,
  checkProvenance: (request: Request, env: VaultEnv) => { ok: true } | { response: Response },
  accountKeysFor: (env: VaultEnv, clerkUserId: string) => Promise<string[]>,
): Promise<Response | null> {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 5 || parts[0] !== "directory" || parts[1] !== "accounts" || parts[3] !== "vault" || parts[4] !== "linear-lease") return null;
  if (request.headers.get("origin")) return json({ ok: false, error: "origin not allowed" }, { status: 403 });
  if (request.method !== "PUT") return json({ ok: false, error: "not found" }, { status: 404 });
  const provenance = checkProvenance(request, env);
  if ("response" in provenance) return provenance.response;
  const clerkUserId = requiredString(decodePathSegment(parts[2]), 256);
  if (!clerkUserId) return json({ ok: false, error: "invalid account" }, { status: 400 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, { status: 400 });
  }
  if (!isRecord(body)) return json({ ok: false, error: "invalid body" }, { status: 400 });
  const scope = parseAccountScopeKey(typeof body.scope === "string" ? body.scope : null);
  const refreshOwner = requiredString(body.refreshOwner, 128);
  const spent = typeof body.spentRefreshToken === "string" ? body.spentRefreshToken.trim() : "";
  const value = typeof body.value === "string" ? body.value : "";
  const next = linearOAuthRefreshTokenOf(value);
  if (!scope || scope === "all" || !refreshOwner || !spent || !next || next === spent || value.length > 16_384) {
    return json({ ok: false, error: "invalid lease publish" }, { status: 400 });
  }
  const key = await vaultKey(env);
  if (!key) return vaultUnavailable();
  const accountKeys = await accountKeysFor(env, clerkUserId);
  if (accountKeys.length === 0) return json({ ok: false, error: "account sign-in is not configured" }, { status: 503 });

  const sealed = await sealValue(key, value);
  const now = new Date().toISOString();
  let written = 0;
  for (const accountKey of accountKeys) {
    const row = await readVaultRow(env, accountKey, { scope, ...LINEAR_LEASE_ITEM });
    if (!row || row.deleted) continue;
    if (linearOAuthRefreshTokenOf(await openValue(key, row.ciphertext)) !== spent) continue;
    // The row's own revision guards the gap between this read and the write.
    const result = await env.DB.prepare(`
      update account_vault_items
      set ciphertext = ?, updated_at = ${NEXT_UPDATED_AT}, writer_device_id = ?, refresh_owner = ?, deleted = 0
      where user_id = ? and scope_key = ? and item_kind = ? and item_key = ? and deleted = 0 and updated_at = ?
    `).bind(sealed, now, now, refreshOwner, refreshOwner, accountKey, scope, LINEAR_LEASE_ITEM.kind, LINEAR_LEASE_ITEM.key, row.updated_at).run();
    written += result.meta?.changes ?? 0;
  }
  return json({ ok: true, written });
}
