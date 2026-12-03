/**
 * The DAEX Scouts (`bot` in code) registry: how a bot's rows are named in the account settings
 * store, how a client reads them back, a project CTO's stable id, the default
 * look, and the mapping to and from a migrated CTO's old avatar.
 *
 * Pure: no Node or DOM APIs (it runs in the desktop, the brain, the renderer,
 * the hosted web client and the account server's Worker). Types are in
 * `shared/types/bots.ts`.
 *
 * ## The rows
 *
 * Scope `all`, one key per part that is edited on its own
 * (`bots.<part>.<botId>`, `botSettingKey`), the automations pattern
 * (`automations.rule.<id>` / `automations.home.<id>`). The store keeps the
 * newest server stamp per key, so two machines editing different parts never
 * collide, and the same part is last writer wins.
 *
 * A delete writes `deletedAt` into `bots.bot.<id>` and a `bots.deleted.<id>`
 * tombstone. Either one is final. The tombstone is what makes it final for
 * sure: a rename racing a delete can win `bots.bot.<id>` (newer stamp, no
 * `deletedAt`), but nothing but a delete ever writes `bots.deleted.<id>`, so
 * no edit can bring a bot back. Never `remove` a bot's rows: a removed key
 * reads as never written, and an older copy could come back.
 */

import { ACCOUNT_SCOPE_ALL, accountRepoScopeKey } from "./accountSettingsScope";
import { BRAND } from "./brand";
import { botNoticeLine } from "./botPush";
import { CTO_ACCOUNT_COPY_VAULT_KEY, CTO_ACCOUNT_COPY_VAULT_KIND } from "./ctoAccountCopy";
import type { CtoHomeMachineRecord } from "./ctoHomeMachine";
import {
  CTO_PERSONALITIES,
  DEFAULT_CTO_AVATAR_LOOK,
  type CtoAvatarLook,
  type CtoAvatarShape,
  type CtoPersonality,
} from "./types/cto";
import {
  BOT_ACTIVITY_MAX_CHARS,
  BOT_ANIMALS,
  BOT_COLORS,
  BOT_NAME_MAX_CHARS,
  BOT_PINS_MAX,
  BOT_REGISTRY_PARTS,
  isBotAnimal,
  isBotColorId,
  isBotSkinId,
  BOT_SKINS,
  isBotId,
  type BotAnimal,
  type BotBrain,
  type BotColorId,
  type BotCreatedBy,
  type BotHome,
  type BotId,
  type BotLook,
  type BotSkinId,
  type BotProjectNote,
  type BotRecord,
  type BotRegistryParse,
  type BotRegistryPart,
  type BotRowSkip,
  type BotStatus,
  type BotStatusNotice,
  type BotSummary,
} from "./types/bots";

/* ── Keys ── */

export const BOT_SETTING_KEY_PREFIX = "bots.";
/** The registry's scope in the account settings store. */
export const BOT_SETTING_SCOPE = ACCOUNT_SCOPE_ALL;

/** The account settings key of one part of one bot: `bots.<part>.<botId>`. */
export function botSettingKey(part: BotRegistryPart, id: BotId): string {
  return `${BOT_SETTING_KEY_PREFIX}${part}.${id}`;
}

/** The account's pins row (`BotPins`): one key, not a part of one bot. */
export const BOT_PINS_SETTING_KEY = `${BOT_SETTING_KEY_PREFIX}pins`;

const CHAT_PIN_PREFIX = "chat:";
const PIN_PART_MAX = 200;
const isPinPart = (value: string): boolean => value.length > 0 && value.length <= PIN_PART_MAX && !/[\s:]/.test(value);

/** A plain chat's pin id: `chat:<machineKey>:<sessionId>`; null when either part can't be one. */
export function botChatPinId(machineKey: string | null | undefined, sessionId: string | null | undefined): string | null {
  const key = machineKey?.trim() ?? "";
  const id = sessionId?.trim() ?? "";
  return isPinPart(key) && id.length > 0 && id.length <= PIN_PART_MAX && !/\s/.test(id) ? `${CHAT_PIN_PREFIX}${key}:${id}` : null;
}

/** What a pin id names, or null for one this build can't read. */
export function parseBotPinId(id: unknown): { kind: "bot"; botId: BotId } | { kind: "chat"; machineKey: string; sessionId: string } | null {
  if (typeof id !== "string") return null;
  if (isBotId(id)) return { kind: "bot", botId: id };
  const text: string = id;
  if (!text.startsWith(CHAT_PIN_PREFIX)) return null;
  const rest = text.slice(CHAT_PIN_PREFIX.length);
  const colon = rest.indexOf(":");
  if (colon <= 0) return null;
  const machineKey = rest.slice(0, colon);
  const sessionId = rest.slice(colon + 1);
  return botChatPinId(machineKey, sessionId) === id ? { kind: "chat", machineKey, sessionId } : null;
}

/**
 * The pins a `bots.pins` value holds, read tolerantly: ids this build can't
 * read are dropped, repeats keep their first place, and at most
 * `BOT_PINS_MAX` are kept. Anything that isn't a `BotPins` reads as none.
 */
export function parseBotPins(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  // Another version is not this build's list: no pins (docs/features/bots/README.md).
  if ((value as { v?: unknown }).v !== 1) return [];
  const ids = (value as { ids?: unknown }).ids;
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (out.length >= BOT_PINS_MAX) break;
    if (parseBotPinId(id) && !out.includes(id as string)) out.push(id as string);
  }
  return out;
}

/** The part and id a registry key names; `part` is null for a part this build does not know. */
export function parseBotSettingKey(key: string): { part: BotRegistryPart | null; partText: string; id: string } | null {
  if (!key.startsWith(BOT_SETTING_KEY_PREFIX)) return null;
  const rest = key.slice(BOT_SETTING_KEY_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0) return null;
  const partText = rest.slice(0, dot);
  const part = (BOT_REGISTRY_PARTS as readonly string[]).includes(partText) ? partText as BotRegistryPart : null;
  return { part, partText, id: rest.slice(dot + 1) };
}

/* ── Ids ── */

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** RFC 4648 base32, lower case, no padding, most significant bit first. */
function base32(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256, synchronous. `crypto.subtle` is async and `node:crypto` is not in
 * the browser or a Worker; a project CTO's id must be computable inline in
 * all of them (a route, a list row), so the hash is here.
 */
function sha256(message: Uint8Array): Uint8Array {
  const bitLength = message.length * 8;
  const padded = new Uint8Array(((message.length + 9 + 63) >> 6) << 6);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x1_0000_0000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    const v = Array.from(hash);
    for (let i = 0; i < 64; i += 1) {
      const [a, b, c, d, e, f, g, h] = v as [number, number, number, number, number, number, number, number];
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      v.splice(0, 8, (t1 + s0 + maj) >>> 0, a, b, c, (d + t1) >>> 0, e, f, g);
    }
    for (let i = 0; i < 8; i += 1) hash[i] = (hash[i]! + v[i]!) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, hash[i]!);
  return out;
}

const LOCAL_SCOPE_PREFIX = "local:";

/**
 * The scope a project's CTO bot id is computed from:
 * - `repo:<host>/<owner>/<name>` (`accountRepoScopeKey` of the origin), for a
 *   project with a git origin: every checkout of the repository, on every
 *   machine and in every spelling (SSH, HTTPS, `.git`, upper case), gives
 *   the same scope. Pass the canonical origin (`readGitOriginUrl` in main),
 *   as for every account repo scope.
 * - `local:<deviceId>:<projectId>`, for a project with no usable origin: it
 *   exists on one machine only, so its CTO is that machine's.
 * Null when neither can be made.
 */
export function ctoBotScopeFor(project: { origin: string | null | undefined; deviceId?: string | null; projectId?: string | null }): string | null {
  const repo = accountRepoScopeKey(project.origin ?? null);
  if (repo) return repo;
  const deviceId = project.deviceId?.trim();
  const projectId = project.projectId?.trim();
  return deviceId && projectId ? `${LOCAL_SCOPE_PREFIX}${deviceId}:${projectId}` : null;
}

/**
 * A project's CTO bot id: `"cto_" + base32(sha256(utf8("cto:" + scope)))[0..20]`,
 * where `scope` is `ctoBotScopeFor`'s answer, as is (no further folding: the
 * scope is already canonical). Lower-case RFC 4648 base32 of the digest's
 * first 100 bits. Every machine, the account server and the iPhone (CryptoKit
 * `SHA256`) compute the same id with no coordination, so two machines that
 * migrate the same CTO at once write the same rows.
 */
export function ctoBotIdFor(scope: string): BotId {
  return `cto_${base32(sha256(new TextEncoder().encode(`cto:${scope}`))).slice(0, 20)}`;
}

/**
 * A new bot's id: `bot_` + 26 base32 characters of 130 random bits. Uses
 * `globalThis.crypto.getRandomValues` (Node 19+, every browser, Workers).
 */
export function newBotId(randomBytes: (length: number) => Uint8Array = (length) => globalThis.crypto.getRandomValues(new Uint8Array(length))): BotId {
  return `bot_${base32(randomBytes(17)).slice(0, 26)}`;
}

/* ── The default look ── */

const ASCII_SPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** 32-bit FNV-1a over the seed's UTF-8 bytes, ASCII whitespace trimmed at both ends and A-Z folded to a-z. */
function lookHash(seed: string): number {
  const bytes = new TextEncoder().encode(seed);
  let start = 0;
  let end = bytes.length;
  while (start < end && ASCII_SPACE.has(bytes[start]!)) start += 1;
  while (end > start && ASCII_SPACE.has(bytes[end - 1]!)) end -= 1;
  let hash = 0x811c9dc5;
  for (let index = start; index < end; index += 1) {
    const byte = bytes[index]!;
    hash ^= byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * The look a bot gets from a seed (its name when it is made, or its id), the
 * same on every machine. The iPhone matches it exactly:
 *
 * 1. Take the seed's UTF-8 bytes. Drop leading and trailing bytes 0x20, 0x09,
 *    0x0A, 0x0D. Map each byte 0x41-0x5A to itself + 0x20. No other
 *    normalisation (no Unicode case folding, no NFC).
 * 2. `h` = 32-bit FNV-1a over those bytes: start 0x811C9DC5; for each byte,
 *    `h ^= byte`, then `h = h * 0x01000193 mod 2^32` (Swift: `h = (h ^
 *    UInt32(b)) &* 16777619`).
 * 3. `animal = BOT_ANIMALS[h % 12]`, `color = BOT_COLORS[(h / 12) % 12]`
 *    (unsigned integer division).
 * 4. If `taken` holds that exact animal and colour (a twin), step the colour
 *    index by +1, +2, … (mod 12) to the first pair not taken; if all twelve
 *    are taken, keep step 3's pair.
 * 5. `skin` = the first of `BOT_SKINS`, in order, that no look in `taken`
 *    with the same animal wears (a look with no skin wears `natural`); if
 *    all six are worn, `natural`.
 */
export function defaultBotLookFor(seed: string, taken: readonly BotLook[] = []): BotLook {
  const hash = lookHash(seed);
  const animal = BOT_ANIMALS[hash % BOT_ANIMALS.length]!;
  const colorIndex = Math.floor(hash / BOT_ANIMALS.length) % BOT_COLORS.length;
  const takenColors = new Set(taken.filter((look) => look.animal === animal).map((look) => look.color));
  let color: BotLook["color"] = BOT_COLORS[colorIndex]!.id;
  for (let step = 0; step < BOT_COLORS.length; step += 1) {
    const candidate = BOT_COLORS[(colorIndex + step) % BOT_COLORS.length]!.id;
    if (!takenColors.has(candidate)) { color = candidate; break; }
  }
  return { animal, color, skin: firstFreeBotSkin(animal, taken) };
}

/**
 * Twins are told apart by skin now that no colour is drawn: the first skin no
 * look in `taken` with this animal wears (no skin counts as `natural`);
 * `natural` when there is no twin or all six are worn.
 */
export function firstFreeBotSkin(animal: BotAnimal, taken: readonly BotLook[]): BotSkinId {
  const worn = new Set(taken.filter((look) => look.animal === animal).map((look) => look.skin ?? "natural"));
  return BOT_SKINS.find((candidate) => !worn.has(candidate.id))?.id ?? "natural";
}

/**
 * A stored look, field by field: an animal or colour this build does not know
 * (a newer build added it) becomes the seed's default for that field, so the
 * bot still shows. Never null.
 */
export function normalizeBotLook(value: unknown, seed: string): BotLook {
  const fallback = defaultBotLookFor(seed);
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    animal: isBotAnimal(source.animal) ? source.animal : fallback.animal,
    color: isBotColorId(source.color) ? source.color : fallback.color,
    // No skin, or one a newer build added: the art as drawn.
    skin: isBotSkinId(source.skin) ? source.skin : "natural",
  };
}

/* ── A migrated CTO's old avatar ── */

/**
 * The old CTO shapes as animals: one animal each, all different, so a look
 * read from an old avatar gives the same shape back (`botLookToLegacyAvatar`).
 */
const LEGACY_SHAPE_TO_ANIMAL: Record<CtoAvatarShape, BotAnimal> = {
  pebble: "penguin",
  bean: "frog",
  spark: "fox",
  chip: "owl",
  drop: "koala",
  cloud: "bunny",
  hex: "bear",
};

/** Each animal as an old shape, for an older client that draws only shapes. */
const ANIMAL_TO_LEGACY_SHAPE: Record<BotAnimal, CtoAvatarShape> = {
  penguin: "pebble",
  frog: "bean",
  fox: "spark",
  owl: "chip",
  koala: "drop",
  bunny: "cloud",
  bear: "hex",
  lion: "spark",
  dog: "bean",
  monkey: "chip",
  cat: "drop",
  deer: "cloud",
};

function hexRgb(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The bot colour nearest to an old `#rrggbb` (exact matches first), or null for a value that is not a hex. */
function nearestBotColor(hex: string): BotColorId | null {
  const rgb = hexRgb(hex);
  if (!rgb) return null;
  let best: { id: BotColorId; distance: number } | null = null;
  for (const color of BOT_COLORS) {
    for (const candidate of [color.legacyHex, color.dark]) {
      const other = hexRgb(candidate)!;
      const distance = (rgb[0] - other[0]) ** 2 + (rgb[1] - other[1]) ** 2 + (rgb[2] - other[2]) ** 2;
      if (!best || distance < best.distance) best = { id: color.id, distance };
    }
  }
  return best?.id ?? null;
}

/**
 * A migrated CTO's look from its old avatar (`preferences.json` `avatar`):
 * the shape's animal and the nearest colour. A CTO that never chose a look
 * (no avatar) gets `defaultBotLookFor(seed)` instead, so twelve projects'
 * untouched CTOs do not all look alike.
 */
export function legacyAvatarToBotLook(avatar: CtoAvatarLook | null | undefined, seed: string): BotLook {
  if (!avatar) return defaultBotLookFor(seed);
  const fallback = defaultBotLookFor(seed);
  return {
    animal: LEGACY_SHAPE_TO_ANIMAL[avatar.shape] ?? fallback.animal,
    color: nearestBotColor(avatar.color) ?? fallback.color,
  };
}

/**
 * The old avatar an older client reads for a bot's look, written beside a CTO
 * bot's look change (`preferences.json` keeps only known keys, so nothing new
 * may go there). Eyes and energy come from `base` (the avatar stored now),
 * else the old default.
 */
export function botLookToLegacyAvatar(look: BotLook, base?: CtoAvatarLook | null): CtoAvatarLook {
  const color = BOT_COLORS.find((entry) => entry.id === look.color) ?? BOT_COLORS[0];
  return {
    shape: ANIMAL_TO_LEGACY_SHAPE[look.animal] ?? DEFAULT_CTO_AVATAR_LOOK.shape,
    color: color.legacyHex,
    eyes: base?.eyes ?? DEFAULT_CTO_AVATAR_LOOK.eyes,
    energy: base?.energy ?? DEFAULT_CTO_AVATAR_LOOK.energy,
  };
}

/* ── The account copy ── */

/**
 * Where a bot's memory copy lives in the account vault (kind `cto_copy`).
 * - A migrated CTO keeps its legacy item (`repo:<origin>` / `cto`, archive
 *   `archive` and `archive:<n>`), so an older home keeps writing where older
 *   readers look. A CTO with no origin has no copy (null), as before.
 * - Any other bot: scope `all`, key `bot.<id>`, archive `bot.<id>.archive`
 *   and `bot.<id>.archive:<n>`.
 * The legacy archive keys are `CTO_ARCHIVE_COPY_INDEX_KEY` and
 * `CTO_ARCHIVE_COPY_CHUNK_PREFIX` (`main/services/cto/ctoArchiveCopy.ts`).
 */
export type BotCopyRef = {
  scope: string;
  kind: typeof CTO_ACCOUNT_COPY_VAULT_KIND;
  key: string;
  archiveIndexKey: string;
  archiveChunkPrefix: string;
};

export function botCopyRef(bot: Pick<BotRecord, "id" | "kind">, origin: string | null | undefined): BotCopyRef | null {
  if (bot.kind === "cto") {
    const scope = accountRepoScopeKey(origin ?? null);
    return scope
      ? { scope, kind: CTO_ACCOUNT_COPY_VAULT_KIND, key: CTO_ACCOUNT_COPY_VAULT_KEY, archiveIndexKey: "archive", archiveChunkPrefix: "archive:" }
      : null;
  }
  const key = `bot.${bot.id}`;
  return { scope: ACCOUNT_SCOPE_ALL, kind: CTO_ACCOUNT_COPY_VAULT_KIND, key, archiveIndexKey: `${key}.archive`, archiveChunkPrefix: `${key}.archive:` };
}

/* ── A migrated CTO's home record ── */

/** The bot home an old `cto.homeMachine` record names; null for an SSH target (no device id), which cannot be a bot's home. */
export function ctoHomeRecordToBotHome(record: CtoHomeMachineRecord): BotHome | null {
  const instanceId = record.cloudInstanceId?.trim();
  if (instanceId) {
    return { kind: "cloud", instanceId, deviceId: record.deviceId, machineKey: null, name: record.name, chosenAt: record.chosenAt };
  }
  if (!record.deviceId) return null;
  return { kind: "machine", deviceId: record.deviceId, name: record.name, hostname: record.hostname, chosenAt: record.chosenAt };
}

/**
 * The `cto.homeMachine` record written beside a CTO bot's `bots.home.<id>`,
 * so an older client sees the move. Null for a cloud home whose computer is
 * not made yet: an older client cannot name it, so the old record stays.
 */
export function botHomeToCtoHomeRecord(home: BotHome): CtoHomeMachineRecord | null {
  if (home.kind === "machine") {
    return { version: 1, deviceId: home.deviceId, name: home.name, hostname: home.hostname ?? null, chosenAt: home.chosenAt };
  }
  if (!home.instanceId) return null;
  return {
    version: 1,
    deviceId: home.deviceId,
    name: home.name?.trim() || BRAND.CLOUD_NAME,
    hostname: null,
    chosenAt: home.chosenAt,
    cloudInstanceId: home.instanceId,
  };
}

/* ── Badges ── */

/**
 * The bot's two badges. Mute silences the unread badge (and sound and push),
 * never "needs you".
 */
export function botBadges(bot: Pick<BotSummary, "status" | "readSeq" | "muted">): { needsYou: boolean; unread: boolean } {
  return {
    needsYou: bot.status?.needsYou === true,
    unread: !bot.muted && (bot.status?.lastReplySeq ?? 0) > bot.readSeq,
  };
}

/* ── Reading the rows ── */

/** One account settings row, as the brain, the relay or the web client returns it. */
export type BotRegistryRowInput = {
  scope: string;
  key: string;
  value: unknown;
  /** The server stamp: of two rows for one key, the newer is read. */
  updatedAt?: string | null;
  /** A key some client removed: read as absent. */
  deleted?: boolean;
};

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function stampOf(row: BotRegistryRowInput): number {
  const parsed = row.updatedAt ? Date.parse(row.updatedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/** A name as shown: whitespace folded, cut at `BOT_NAME_MAX_CHARS`. Null when nothing is left. */
export function normalizeBotName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) return null;
  return [...name].slice(0, BOT_NAME_MAX_CHARS).join("");
}

function readRecord(id: string, value: unknown): BotRecord | null {
  if (!isRecordObject(value) || value.v !== 1 || value.id !== id) return null;
  const kind = value.kind;
  if ((kind !== "cto" || !id.startsWith("cto_")) && (kind !== "bot" || !id.startsWith("bot_"))) return null;
  const name = normalizeBotName(value.name);
  if (!name || !isNonEmptyString(value.createdAt)) return null;
  const createdBy: BotCreatedBy = isRecordObject(value.createdBy) && value.createdBy.kind === "bot" && isBotId(value.createdBy.botId)
    ? { kind: "bot", botId: value.createdBy.botId }
    : { kind: "person" };
  const personality = (CTO_PERSONALITIES as readonly unknown[]).includes(value.personality) ? value.personality as CtoPersonality : undefined;
  return {
    v: 1,
    id,
    kind,
    name,
    look: normalizeBotLook(value.look, id),
    ...(personality ? { personality } : {}),
    createdAt: value.createdAt,
    createdBy,
    deletedAt: isNonEmptyString(value.deletedAt) ? value.deletedAt : null,
  };
}

function readProject(value: unknown): BotProjectNote | undefined {
  if (value === null) return null;
  if (!isRecordObject(value) || !isNonEmptyString(value.name) || !isStringOrNull(value.origin ?? null)) return undefined;
  const localDeviceId = value.localDeviceId;
  const addresses = Array.isArray(value.addresses)
    ? value.addresses.filter((address): address is string => typeof address === "string" && address.startsWith("repo:")).slice(0, BOT_PROJECT_ADDRESSES_MAX)
    : [];
  return {
    origin: (value.origin as string | null | undefined) ?? null,
    name: value.name.trim(),
    ...(typeof localDeviceId === "string" || localDeviceId === null ? { localDeviceId } : {}),
    ...(addresses.length ? { addresses } : {}),
    ...(isNonEmptyString(value.mainAt) || value.mainAt === null ? { mainAt: value.mainAt } : {}),
  };
}

/** The most addresses of one repository a CTO's project note holds. */
export const BOT_PROJECT_ADDRESSES_MAX = 20;

/* ── A project's main scout ── */

type ProjectNote = NonNullable<BotProjectNote>;

/** Whether two notes name one project: a repository by any of its known addresses, or one computer's folder. */
export function isSameProject(left: BotProjectNote | undefined, right: BotProjectNote | undefined): boolean {
  if (!left || !right) return false;
  const scopesOf = (note: ProjectNote) => [accountRepoScopeKey(note.origin), ...(note.addresses ?? [])].filter(Boolean);
  const scopes = scopesOf(left);
  if (scopes.length) return scopesOf(right).some((scope) => scopes.includes(scope));
  return !accountRepoScopeKey(right.origin) && left.name === right.name && (left.localDeviceId ?? null) === (right.localDeviceId ?? null);
}

/** The scouts whose project this is, a renamed repository's old addresses included. */
function scoutsOfProject(registry: Pick<BotRegistryParse, "bots" | "deleted">, project: ProjectNote) {
  // Only a CTO's note lists the addresses, a deleted one's included.
  const ctos = [...registry.bots.filter((bot) => bot.kind === "cto"), ...registry.deleted.filter((bot) => bot.id.startsWith("cto_"))];
  const known = ctos.find((bot) => bot.project?.addresses && isSameProject(bot.project, project))?.project ?? project;
  return {
    scouts: registry.bots.filter((bot) => isSameProject(bot.project, known)),
    ctoDeleted: registry.deleted.some((bot) => bot.id.startsWith("cto_") && isSameProject(bot.project, known)),
  };
}

export type ProjectMainScout = {
  /** The scout the project's sidebar shows; null when there is none, or none is known yet. */
  scout: BotSummary | null;
  /** The person deleted the project's CTO: it has none, and gets none again. */
  ctoDeleted: boolean;
  /** The project has no main scout by the person's choice; false while its CTO is only not read yet. */
  none: boolean;
};

/**
 * A project's main scout: the one the person made main last, else its CTO,
 * which starts as main. A deleted scout leaves the place to the one before it.
 */
export function projectMainScout(registry: Pick<BotRegistryParse, "bots" | "deleted">, project: ProjectNote): ProjectMainScout {
  const { scouts, ctoDeleted } = scoutsOfProject(registry, project);
  const cto = scouts.find((bot) => bot.kind === "cto") ?? null;
  let scout: BotSummary | null = cto && cto.project?.mainAt === undefined ? cto : null;
  for (const bot of scouts) {
    const at = bot.project?.mainAt;
    if (at && at > (scout?.project?.mainAt ?? "")) scout = bot;
  }
  return { scout, ctoDeleted: ctoDeleted && !cto, none: !scout && (cto !== null || ctoDeleted) };
}

/**
 * The project notes that make a scout its project's main scout, or leave the
 * project with none: off is written on every scout that would take its place.
 */
export function mainScoutNotes(
  registry: Pick<BotRegistryParse, "bots" | "deleted">,
  bot: Pick<BotSummary, "id" | "project">,
  main: boolean,
  now: string,
): Array<{ part: "project"; botId: BotId; value: ProjectNote }> {
  if (!bot.project) return [];
  if (main) return [{ part: "project", botId: bot.id, value: { ...bot.project, mainAt: now } }];
  return scoutsOfProject(registry, bot.project).scouts
    .filter((other) => other.project && (other.project.mainAt || (other.kind === "cto" && other.project.mainAt === undefined)))
    .map((other) => ({ part: "project", botId: other.id, value: { ...other.project!, mainAt: null } }));
}

/**
 * The CTO ids that stand for another CTO (`BotRegistryParse.merged`). `bots`
 * is oldest first: of the CTOs one repository's addresses name, the oldest is
 * its CTO, on every client, whichever row lists the addresses. Two computers
 * may each have proved only some addresses: notes that share one are one group.
 */
function mergedCtos(bots: readonly BotSummary[]): Record<BotId, BotId> {
  let groups: Array<Set<BotId>> = [];
  for (const bot of bots) {
    const addresses = bot.kind === "cto" ? bot.project?.addresses ?? [] : [];
    if (!addresses.length) continue;
    const ids = new Set<BotId>([bot.id, ...addresses.map(ctoBotIdFor)]);
    const apart: Array<Set<BotId>> = [];
    for (const group of groups) {
      if ([...group].some((id) => ids.has(id))) group.forEach((id) => ids.add(id));
      else apart.push(group);
    }
    groups = [...apart, ids];
  }
  const merged: Record<BotId, BotId> = {};
  for (const ids of groups) {
    const into = bots.find((bot) => ids.has(bot.id))!.id;
    for (const id of ids) if (id !== into) merged[id] = into;
  }
  return merged;
}

function readHome(value: unknown): BotHome | undefined {
  if (!isRecordObject(value) || !isNonEmptyString(value.chosenAt)) return undefined;
  if (value.kind === "machine") {
    if (!isNonEmptyString(value.deviceId) || !isNonEmptyString(value.name)) return undefined;
    return {
      kind: "machine",
      deviceId: value.deviceId,
      name: value.name,
      ...(isStringOrNull(value.hostname) ? { hostname: value.hostname } : {}),
      chosenAt: value.chosenAt,
    };
  }
  if (value.kind === "cloud") {
    const instanceId = value.instanceId ?? null;
    const deviceId = value.deviceId ?? null;
    const machineKey = value.machineKey ?? null;
    if (!isStringOrNull(instanceId) || !isStringOrNull(deviceId) || !isStringOrNull(machineKey)) return undefined;
    return {
      kind: "cloud",
      instanceId,
      deviceId,
      machineKey,
      ...(isStringOrNull(value.name) ? { name: value.name } : {}),
      chosenAt: value.chosenAt,
    };
  }
  return undefined;
}

function readBrain(value: unknown): BotBrain | undefined {
  if (!isRecordObject(value)) return undefined;
  const modelId = value.modelId ?? null;
  const reasoningEffort = value.reasoningEffort ?? null;
  return isStringOrNull(modelId) && isStringOrNull(reasoningEffort) ? { modelId, reasoningEffort } : undefined;
}

function readStatus(value: unknown): BotStatus | undefined {
  if (!isRecordObject(value) || value.v !== 1) return undefined;
  const { homeDeviceId, sessionId, lastReplySeq, lastReplyAt, needsYou, needsYouSince, working, activity, notice, updatedAt } = value;
  if (!isNonEmptyString(homeDeviceId) || !isStringOrNull(sessionId ?? null) || !isCount(lastReplySeq)
    || !isStringOrNull(lastReplyAt ?? null) || typeof needsYou !== "boolean" || !isStringOrNull(needsYouSince ?? null)
    || typeof working !== "boolean" || !isNonEmptyString(updatedAt)) {
    return undefined;
  }
  return {
    v: 1,
    homeDeviceId,
    sessionId: (sessionId as string | null | undefined) ?? null,
    lastReplySeq: Math.floor(lastReplySeq),
    lastReplyAt: (lastReplyAt as string | null | undefined) ?? null,
    needsYou,
    needsYouSince: (needsYouSince as string | null | undefined) ?? null,
    working,
    // Optional (older builds write none); a bad value reads as none, never drops the row.
    activity: working ? readActivityLine(activity) : null,
    // Optional too: a bad value reads as none.
    notice: readStatusNotice(notice),
    updatedAt,
  };
}

function readStatusNotice(value: unknown): BotStatusNotice | null {
  if (!isRecordObject(value) || !isNonEmptyString(value.at) || Number.isNaN(Date.parse(value.at))) return null;
  const line = typeof value.line === "string" ? botNoticeLine(value.line) : null;
  return line ? { at: value.at, line } : null;
}

/** A status row's activity line: one trimmed line, at most `BOT_ACTIVITY_MAX_CHARS`; null otherwise. */
export function readActivityLine(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > BOT_ACTIVITY_MAX_CHARS ? `${line.slice(0, BOT_ACTIVITY_MAX_CHARS - 1).trimEnd()}…` : line;
}

function readSeq(value: unknown): number | undefined {
  return isRecordObject(value) && isCount(value.seq) ? Math.floor(value.seq) : undefined;
}

/**
 * The bots on the account, from its settings rows (any order, any mix of
 * keys: rows that are not `bots.*` in scope `all` are ignored). The rules:
 *
 * - Of two rows for one key, the newer `updatedAt` is read (the store keeps
 *   one, but a merged list may hold two). A row marked `deleted` is absent.
 * - A bot is deleted, for good, when it has a `bots.deleted.<id>` row (any
 *   value) or its record has `deletedAt`. It is listed in `deleted` and
 *   every other row of it is left out (`deleted`).
 * - A bot exists only with a readable `bots.bot.<id>` record. A row for a
 *   bot with none is left out (`no_bot`): an edit of a bot this client has
 *   not read yet, or of a newer build's bot, never makes a bot.
 * - A renamed repository has one CTO, the oldest of those its addresses name
 *   (`merged`); the others are left out of `bots`, their rows kept.
 * - A row this build cannot read is left out and reported in `skipped`,
 *   never thrown: an unknown part, a value of a newer version, a broken
 *   value. A part row that is left out reads as its default (no project, no
 *   home, not muted, nothing read). A record whose look names an animal or
 *   colour this build does not know keeps the bot, with the default for that field.
 */
export function parseBotRows(rows: readonly BotRegistryRowInput[]): BotRegistryParse {
  const newest = new Map<string, BotRegistryRowInput>();
  for (const row of rows) {
    if (row.scope !== BOT_SETTING_SCOPE || typeof row.key !== "string" || !row.key.startsWith(BOT_SETTING_KEY_PREFIX)) continue;
    const held = newest.get(row.key);
    if (!held || stampOf(row) >= stampOf(held)) newest.set(row.key, row);
  }

  const skipped: BotRowSkip[] = [];
  type Parsed = { key: string; part: BotRegistryPart; id: BotId; row: BotRegistryRowInput };
  const parsed: Parsed[] = [];
  let pinned: string[] = [];
  for (const [key, row] of newest) {
    if (key === BOT_PINS_SETTING_KEY) {
      pinned = row.deleted ? [] : parseBotPins(row.value);
      continue;
    }
    if (row.deleted) continue;
    const named = parseBotSettingKey(key);
    if (!named || !named.part) {
      skipped.push({ key, reason: "unknown_part" });
      continue;
    }
    if (!isBotId(named.id)) {
      skipped.push({ key, reason: "bad_id" });
      continue;
    }
    parsed.push({ key, part: named.part, id: named.id, row });
  }

  const deletedAt = new Map<BotId, string>();
  const deletedCtoProjects = new Map<BotId, BotProjectNote>();
  const records = new Map<BotId, BotRecord>();
  for (const entry of parsed) {
    if (entry.part === "deleted") {
      // The key's presence is the tombstone; its time is only for display.
      const value = entry.row.value;
      const at = isRecordObject(value) && isNonEmptyString(value.deletedAt) ? value.deletedAt : entry.row.updatedAt ?? "";
      deletedAt.set(entry.id, at);
    } else if (entry.part === "bot") {
      const value = entry.row.value;
      if (isRecordObject(value) && value.id !== undefined && value.id !== entry.id) {
        skipped.push({ key: entry.key, reason: "id_mismatch" });
        continue;
      }
      const record = readRecord(entry.id, value);
      if (!record) {
        skipped.push({ key: entry.key, reason: "unreadable" });
        continue;
      }
      records.set(entry.id, record);
    }
  }
  for (const [id, record] of records) {
    if (record.deletedAt && !deletedAt.has(id)) deletedAt.set(id, record.deletedAt);
  }

  const summaries = new Map<BotId, BotSummary>();
  for (const [id, record] of records) {
    if (deletedAt.has(id)) continue;
    summaries.set(id, { ...record, deletedAt: null, project: null, home: null, brain: null, muted: false, status: null, readSeq: 0 });
  }

  for (const entry of parsed) {
    if (entry.part === "bot" || entry.part === "deleted") continue;
    if (deletedAt.has(entry.id)) {
      const project = entry.part === "project" && entry.id.startsWith("cto_") ? readProject(entry.row.value) : null;
      if (project) deletedCtoProjects.set(entry.id, project);
      skipped.push({ key: entry.key, reason: "deleted" });
      continue;
    }
    const summary = summaries.get(entry.id);
    if (!summary) {
      skipped.push({ key: entry.key, reason: "no_bot" });
      continue;
    }
    const value = entry.row.value;
    let readable = true;
    switch (entry.part) {
      case "project": {
        const project = readProject(value);
        if (project === undefined) readable = false;
        else summary.project = project;
        break;
      }
      case "home": {
        const home = readHome(value);
        if (!home) readable = false;
        else summary.home = home;
        break;
      }
      case "brain": {
        const brain = readBrain(value);
        if (!brain) readable = false;
        else summary.brain = brain;
        break;
      }
      case "mute":
        if (typeof value !== "boolean") readable = false;
        else summary.muted = value;
        break;
      case "status": {
        const status = readStatus(value);
        if (!status) readable = false;
        else summary.status = status;
        break;
      }
      case "read": {
        const seq = readSeq(value);
        if (seq === undefined) readable = false;
        else summary.readSeq = seq;
        break;
      }
    }
    if (!readable) skipped.push({ key: entry.key, reason: "unreadable" });
  }

  const live = [...summaries.values()].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const merged = mergedCtos(live);
  const bots = live.filter((bot) => !merged[bot.id]);
  const deleted = [...deletedAt.entries()]
    .map(([id, at]) => ({ id, deletedAt: at, ...(deletedCtoProjects.has(id) ? { project: deletedCtoProjects.get(id) } : {}) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  skipped.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  // A pinned scout that is gone is dropped here; a chat's pin is dropped by the list that can't find it.
  const pins = [...new Set(pinned.map((id) => (isBotId(id) ? merged[id] ?? id : id)))].filter((id) => !isBotId(id) || summaries.has(id));
  return { bots, deleted, skipped, pins, ...(Object.keys(merged).length ? { merged } : {}) };
}
