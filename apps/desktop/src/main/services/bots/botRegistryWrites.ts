/**
 * DAEX Scouts (`bot` in code): turning one registry write into the account
 * settings rows it stands for, checked first.
 *
 * The registry is account data (scope `all`, `shared/botRegistry.ts`), so a
 * write takes no pin and wakes no computer. Two callers share these rules: the
 * desktop window's `IPC.botsRegistryWrite` (main, through the brain's account
 * settings store) and the brain's `bots` action domain (`adeActions/registry.ts`).
 *
 * Pure: no Electron, no store. The caller reads the registry (when the plan
 * needs it) and writes the rows in order.
 */

import { botBrainRefusal } from "../../../shared/botBrain";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { BRAND } from "../../../shared/brand";
import {
  BOT_SETTING_KEY_PREFIX,
  BOT_SETTING_SCOPE,
  botHomeToCtoHomeRecord,
  ctoBotIdFor,
  ctoBotScopeFor,
  isSameProject,
  botSettingKey,
  BOT_PINS_SETTING_KEY,
  parseBotPins,
  parseBotRows,
  type BotRegistryRowInput,
} from "../../../shared/botRegistry";
import { CTO_HOME_SETTING_KEY } from "../../../shared/ctoHomeMachine";
import { AdeExpectedError } from "../../../shared/expectedError";
import {
  BOT_PINS_MAX,
  BOT_REGISTRY_PARTS,
  BOTS_MAX_PER_ACCOUNT,
  isBotId,
  type BotHome,
  type BotPinsWrite,
  type BotRecord,
  type BotRegistryChange,
  type BotRegistryParse,
  type BotRegistryWrite,
} from "../../../shared/types/bots";

/** One account settings row to write. */
export type BotRegistryRowWrite = { scope: string; key: string; value: unknown };

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A record no one wrote, so a part row can be read the way every reader reads it. */
function probeRecord(botId: string): BotRecord {
  return {
    v: 1,
    id: botId,
    kind: botId.startsWith("cto_") ? "cto" : "bot",
    name: "probe",
    look: { animal: "lion", color: "indigo" },
    createdAt: "1970-01-01T00:00:00.000Z",
    createdBy: { kind: "person" },
  };
}

function refuse(message: string): never {
  throw new AdeExpectedError(message, "user");
}

/**
 * The write the caller sent, or a plain refusal. A value is accepted only
 * when `parseBotRows` (what every client reads with) would read it back, so
 * a write can never put a row on the account that the phone or the web
 * client drops.
 */
export function readBotRegistryWrite(raw: unknown): BotRegistryWrite {
  if (!isRecordObject(raw)) refuse(`That isn't a change to a ${BRAND.BOT_NOUN}.`);
  const { part, botId, value } = raw;
  if (typeof part !== "string" || !(BOT_REGISTRY_PARTS as readonly string[]).includes(part)) {
    refuse(`That isn't a part of a ${BRAND.BOT_NOUN} ${BRAND.NAME} can change.`);
  }
  if (!isBotId(botId)) refuse(`That isn't a ${BRAND.BOT_NOUN}'s id.`);
  const key = botSettingKey(part as BotRegistryWrite["part"], botId);
  const stamp = "1970-01-01T00:00:01.000Z";
  if (part === "deleted") {
    if (!isRecordObject(value) || value.v !== 1 || typeof value.deletedAt !== "string" || !value.deletedAt.trim()) {
      refuse(`A ${BRAND.BOT_NOUN}'s delete needs the time it was deleted.`);
    }
    return { part, botId, value: { v: 1, deletedAt: value.deletedAt } };
  }
  if (part === "bot") {
    const parsed = parseBotRows([{ scope: BOT_SETTING_SCOPE, key, value, updatedAt: stamp }]);
    const readable = parsed.bots.some((bot) => bot.id === botId) || parsed.deleted.some((bot) => bot.id === botId);
    if (!readable) refuse(`That ${BRAND.BOT_NOUN} can't be saved: its name, look or id isn't one ${BRAND.NAME} can read.`);
    return { part, botId, value: value as BotRecord };
  }
  const parsed = parseBotRows([
    { scope: BOT_SETTING_SCOPE, key: botSettingKey("bot", botId), value: probeRecord(botId), updatedAt: stamp },
    { scope: BOT_SETTING_SCOPE, key, value, updatedAt: stamp },
  ]);
  if (parsed.skipped.some((skip) => skip.key === key)) {
    refuse(`That ${part} can't be saved for a ${BRAND.BOT_NOUN}: ${BRAND.NAME} can't read it back.`);
  }
  return { part, botId, value } as BotRegistryWrite;
}

/** Whether this write deletes a scout (a tombstone, or a record with `deletedAt`). */
export function isBotDeleteWrite(write: BotRegistryWrite): boolean {
  if (write.part === "deleted") return true;
  return write.part === "bot" && typeof write.value.deletedAt === "string" && write.value.deletedAt.trim().length > 0;
}

/**
 * Whether `planBotRegistryWrite` needs the current registry for this write.
 * Everything a person edits does, so a deleted scout is never written again.
 * `read` (every open) and `status` (the home brain, on change) skip the read:
 * they are frequent, and readers ignore such a row for a deleted scout.
 */
export function botRegistryWriteNeedsRegistry(write: BotRegistryWrite): boolean {
  return write.part !== "read" && write.part !== "status";
}

/** The refusal for a new scout past the account's cap, from this check or the account's own. */
export const BOTS_LIMIT_SENTENCE = `Your account has ${BOTS_MAX_PER_ACCOUNT} ${BRAND.BOTS_NOUN}, the most it can have. Delete one to make another.`;
/** The account's code for that refusal (push relay `SCOUTS_LIMIT_CODE`; keep the two the same). */
export const BOTS_LIMIT_CODE = "scouts_limit";

/**
 * The rows one write puts on the account, in the order to write them.
 *
 * - A renamed repository's CTO named by another address's id is that one CTO.
 * - A delete writes the tombstone first (final on its own), then the record
 *   with `deletedAt` when the record is known (W0's rule: both, never a remove).
 * - A new scout is refused past `BOTS_MAX_PER_ACCOUNT` live scouts.
 * - A deleted scout is never written again: readers would ignore it anyway,
 *   and saying so beats a write that seems to do nothing.
 * - A model no scout can run on (one that can't take a new message
 *   mid-turn, `botBrainRefusal`) is refused, from every screen and the CLI.
 * - A project's CTO stays with its project: only `mainAt` changes in its note.
 * - A project CTO's home also writes the old `cto.homeMachine` record in its
 *   repository's scope (each address of a renamed one), so the CTO's home
 *   check and an older desktop or phone see the move.
 *
 * `registry` is required when `botRegistryWriteNeedsRegistry(write)`.
 */
export function planBotRegistryWrite(
  named: BotRegistryWrite,
  registry: BotRegistryParse | null,
  now: () => string = () => new Date().toISOString(),
): BotRegistryRowWrite[] {
  const botId = registry?.merged?.[named.botId];
  const write = !botId ? named : named.part === "bot" ? { ...named, botId, value: { ...named.value, id: botId } } : { ...named, botId };
  const key = botSettingKey(write.part, write.botId);
  const deleted = registry?.deleted.some((bot) => bot.id === write.botId) ?? false;
  const live = registry?.bots.find((bot) => bot.id === write.botId) ?? null;

  if (isBotDeleteWrite(write)) {
    const deletedAt = write.part === "deleted" ? write.value.deletedAt : (write.value as BotRecord).deletedAt ?? now();
    const rows: BotRegistryRowWrite[] = [
      { scope: BOT_SETTING_SCOPE, key: botSettingKey("deleted", write.botId), value: { v: 1, deletedAt } },
    ];
    const record: BotRecord | null = write.part === "bot"
      ? write.value
      : live
        ? {
            v: 1,
            id: live.id,
            kind: live.kind,
            name: live.name,
            look: live.look,
            ...(live.personality ? { personality: live.personality } : {}),
            createdAt: live.createdAt,
            createdBy: live.createdBy,
          }
        : null;
    if (record) rows.push({ scope: BOT_SETTING_SCOPE, key: botSettingKey("bot", write.botId), value: { ...record, deletedAt } });
    // A renamed repository's CTO goes at every address, or the next one would show again.
    for (const [id, into] of Object.entries(registry?.merged ?? {})) {
      if (into === write.botId) rows.push({ scope: BOT_SETTING_SCOPE, key: botSettingKey("deleted", id), value: { v: 1, deletedAt } });
    }
    return rows;
  }

  if (deleted) refuse(`That ${BRAND.BOT_NOUN} was deleted, so it can't be changed.`);

  // The quick sentence; the account's own write holds the cap when two creates race (push relay `accountSettings.ts`).
  if (write.part === "bot" && !live && registry && registry.bots.length >= BOTS_MAX_PER_ACCOUNT) refuse(BOTS_LIMIT_SENTENCE);

  if (write.part === "brain") {
    const refusal = botBrainRefusal(write.value.modelId);
    if (refusal) refuse(refusal);
  }

  let value: unknown = write.value;
  if (write.part === "project" && live?.kind === "cto" && live.project) {
    if (!isSameProject(write.value, live.project)) {
      refuse(`${live.name} is ${live.project.name}'s CTO and stays with it. It can still work in other projects: ask it to.`);
    }
    // The addresses a brain proved are only ever added to (an edit may hold older ones).
    const addresses = [...new Set([...(live.project.addresses ?? []), ...(write.value?.addresses ?? [])])].sort();
    value = { ...live.project, ...write.value, ...(addresses.length ? { addresses } : {}) };
  }

  const rows: BotRegistryRowWrite[] = [{ scope: BOT_SETTING_SCOPE, key, value }];
  if (write.part === "home" && write.botId.startsWith("cto_")) {
    const scopes = new Set([accountRepoScopeKey(live?.project?.origin ?? null), ...(live?.project?.addresses ?? [])]);
    const legacy = botHomeToCtoHomeRecord(write.value as BotHome);
    for (const scope of scopes) if (scope && legacy) rows.push({ scope, key: CTO_HOME_SETTING_KEY, value: legacy });
  }
  return rows;
}

/** The registry rows out of an account settings list (any scope mix): `parseBotRows` ignores the rest. */
export function botRegistryRowsOf(rows: readonly BotRegistryRowInput[]): BotRegistryRowInput[] {
  return rows.filter((row) => row.scope === BOT_SETTING_SCOPE && typeof row.key === "string" && row.key.startsWith(BOT_SETTING_KEY_PREFIX));
}

/**
 * The `cto*` calls act on a project's CTO, which stays in its project runtime.
 * A scout id passed to one must be that project's own CTO scout; any other
 * scout lives in its home's scouts scope and is refused here with a plain
 * sentence, so an old-style call never lands on the wrong chat.
 */
export function assertProjectCtoScout(
  botId: unknown,
  project: { origin: string | null | undefined; deviceId?: string | null; projectId?: string | null },
): void {
  if (botId === undefined || botId === null || botId === "") return;
  if (!isBotId(botId)) refuse(`That isn't a ${BRAND.BOT_NOUN}'s id.`);
  const scope = ctoBotScopeFor(project);
  // No scope to check against (no origin, device unknown): the call still
  // reaches only this project's CTO, since the id is never passed on.
  if (!scope || ctoBotIdFor(scope) === botId) return;
  refuse(`That ${BRAND.BOT_NOUN} isn't this project's CTO. Open it from ${BRAND.BOTS_TAB_LABEL}.`);
}

/* ── The account's pins (`bots.pins`) ── */

/**
 * `bots.registryWrite`'s whole input: one part of one scout
 * (`readBotRegistryWrite`), or the account's pins. Pins are accepted only
 * when `parseBotPins` reads every id back, so no client writes a list the
 * phone would shorten.
 */
export function readBotRegistryChange(raw: unknown): BotRegistryChange {
  if (!isRecordObject(raw) || raw.part !== "pins") return readBotRegistryWrite(raw);
  const value = raw.value;
  if (!isRecordObject(value) || value.v !== 1 || !Array.isArray(value.ids)) refuse("That isn't a list of pins.");
  const ids = value.ids as unknown[];
  if (ids.length > BOT_PINS_MAX) refuse(`You can pin up to ${BOT_PINS_MAX}. Unpin one to pin another.`);
  const readable = parseBotPins(value);
  if (readable.length !== ids.length) refuse(`That pin can't be saved: ${BRAND.NAME} can't read it back.`);
  return { part: "pins", value: { v: 1, ids: readable } } satisfies BotPinsWrite;
}

/** Whether `planBotRegistryChange` needs the current registry: pins never do. */
export function botRegistryChangeNeedsRegistry(change: BotRegistryChange): boolean {
  return change.part !== "pins" && botRegistryWriteNeedsRegistry(change);
}

/** The rows one change puts on the account (`planBotRegistryWrite` for a scout's part). */
export function planBotRegistryChange(change: BotRegistryChange, registry: BotRegistryParse | null): BotRegistryRowWrite[] {
  if (change.part === "pins") return [{ scope: BOT_SETTING_SCOPE, key: BOT_PINS_SETTING_KEY, value: change.value }];
  return planBotRegistryWrite(change, registry);
}
