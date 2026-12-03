/**
 * DAEX Scouts (`bot` in code): which bot a cloud computer is home to.
 *
 * A computer is a bot's home when its metadata says so:
 * - a `bot` launch's computer carries `CLOUD_BOT_METADATA.botId` (and the
 *   bot's project note as `CLOUD_BOT_METADATA.projectOrigin`). Only the
 *   server writes these (`routes.ts` drops them from a client's metadata);
 * - a CTO home computer made before bots (`ctoCloudHomeService.ts`) carries
 *   `ade_cto_home: "1"` and its repository's origin
 *   (`CLOUD_LANE_METADATA.projectOrigin`): it is that project's CTO bot,
 *   `ctoBotIdFor(ctoBotScopeFor({ origin }))`, the same id every machine
 *   computes.
 *
 * `cloud_bot_computers` keeps it (migration 0096; `cloud_computers` is at D1's
 * column cap), and `withBotLinks` puts it on a row read as `bot_id`. One live computer per bot and account: the reservation's
 * insert refuses a second (`LIVE_BOT_COMPUTER_SQL`) and its link is written in
 * the same batch under the same guard, and the backfill for an older row
 * writes the link only while no other live computer holds the bot, in one
 * statement.
 */

import { BRAND } from "../../../desktop/src/shared/brand";
import { ctoBotIdFor, ctoBotScopeFor } from "../../../desktop/src/shared/botRegistry";
import { isBotId } from "../../../desktop/src/shared/types/bots";
import { CLOUD_BOT_METADATA, CLOUD_CTO_HOME_METADATA, CLOUD_LANE_METADATA } from "./contract";
import { PENDING_TIMEOUT_MS, withBotLink, type CloudDb, type ComputerRow } from "./store";

export type CloudBotFacts = {
  botId: string | null;
  projectOrigin: string | null;
  /**
   * A CTO home computer's legacy metadata named it (no `ade_bot_id`). Its
   * create keeps working as before when the bot already has a computer: the
   * row just doesn't record the id (an older desktop makes these).
   */
  legacyCto: boolean;
  /**
   * The link comes from a scout launch (the server-written `ade_bot_id`, or a
   * move of such a computer): `cloud_bot_computers.launched`. Only such a
   * computer is freed when its scout is deleted (`botComputerRelease.ts`),
   * never a legacy CTO home (a person's general computer).
   */
  launched: boolean;
};

/** 409 `bot_has_computer` (`CLOUD_BOT_HAS_COMPUTER_CODE`): a second computer for one bot. */
export const BOT_HAS_COMPUTER_MESSAGE = `This ${BRAND.BOT_NOUN} already has its ${BRAND.CLOUD_NAME} computer.`;

const NO_BOT: CloudBotFacts = { botId: null, projectOrigin: null, legacyCto: false, launched: false };

const clip = (value: string | null | undefined, max = 300): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/** The bot `metadata` names, or none. */
export function botFactsOf(metadata: Record<string, string> | null | undefined): CloudBotFacts {
  if (!metadata) return NO_BOT;
  const named = clip(metadata[CLOUD_BOT_METADATA.botId]);
  if (named && isBotId(named)) {
    return { botId: named, projectOrigin: clip(metadata[CLOUD_BOT_METADATA.projectOrigin]), legacyCto: false, launched: true };
  }
  if (metadata[CLOUD_CTO_HOME_METADATA] === "1") {
    const origin = clip(metadata[CLOUD_LANE_METADATA.projectOrigin]);
    const scope = origin ? ctoBotScopeFor({ origin }) : null;
    if (scope) return { botId: ctoBotIdFor(scope), projectOrigin: origin, legacyCto: true, launched: false };
  }
  return NO_BOT;
}

/**
 * `exists (a live computer of the account home to this bot)`: not deleted,
 * not a launch's Mac waiting only for its delete, and made or a reservation
 * still being made (as `accountComputerCountSql` counts). `except` leaves one
 * computer out (a move's source, a backfill's own row). Binds: user id, bot
 * id, except (or ""), cutoff (`now - PENDING_TIMEOUT_MS`).
 */
export const LIVE_BOT_COMPUTER_SQL = `exists (select 1 from cloud_bot_computers bb join cloud_computers cb on cb.instance_id = bb.instance_id
  where bb.user_id = ? and bb.bot_id = ? and cb.instance_id <> ? and cb.user_id = bb.user_id
  and cb.deleted_at is null and cb.mac_delete_after_save_at is null and (cb.instance_id not like 'pending:%' or cb.created_at > ?))`;
export const liveBotComputerBinds = (userId: string, botId: string, except: string | null, now: number): unknown[] =>
  [userId, botId, except ?? "", now - PENDING_TIMEOUT_MS];

/**
 * Records the bot an older computer's metadata names on its row, or null when
 * nothing would change. One statement: only while the row has no bot yet and
 * no other live computer of the account is that bot's (a second CTO home an
 * old desktop made stays a plain computer). `computer` is left as it is: the
 * write decides, so a caller that shows the row applies `botFactsApplied` only
 * when the statement changed it.
 */
export function botFactsStatement(
  env: CloudDb,
  instanceId: string,
  computer: Pick<ComputerRow, "user_id"> & Partial<Pick<ComputerRow, "bot_id" | "bot_project_origin">>,
  metadata: Record<string, string> | null | undefined,
  now: number,
): D1PreparedStatement | null {
  if (computer.bot_id) return null;
  const facts = botFactsOf(metadata);
  if (!facts.botId) return null;
  return env.DB.prepare(`
    insert into cloud_bot_computers (instance_id, user_id, bot_id, bot_project_origin, launched, created_at)
    select instance_id, user_id, ?, ?, ?, ? from cloud_computers
    where instance_id = ? and user_id = ? and deleted_at is null
      and not exists (select 1 from cloud_bot_computers where instance_id = ?)
      and not ${LIVE_BOT_COMPUTER_SQL}
  `).bind(facts.botId, facts.projectOrigin, facts.launched ? 1 : 0, now, instanceId, computer.user_id, instanceId, ...liveBotComputerBinds(computer.user_id, facts.botId, instanceId, now));
}

/** What `botFactsStatement` wrote, on the row in hand: call it only when that statement changed the row. */
export function botFactsApplied(
  computer: Partial<Pick<ComputerRow, "bot_id" | "bot_project_origin">>,
  metadata: Record<string, string> | null | undefined,
): void {
  const facts = botFactsOf(metadata);
  if (!facts.botId) return;
  computer.bot_id = facts.botId;
  computer.bot_project_origin = computer.bot_project_origin ?? facts.projectOrigin;
}

/** The account's live computer home to `botId`, made (not a reservation), or null. */
export async function liveBotComputer(env: CloudDb, userId: string, botId: string): Promise<ComputerRow | null> {
  return await withBotLink(env, await env.DB.prepare(`
    select * from cloud_computers
    where instance_id in (select instance_id from cloud_bot_computers where user_id = ? and bot_id = ?)
      and deleted_at is null and mac_delete_after_save_at is null and instance_id not like 'pending:%'
    order by created_at desc limit 1
  `).bind(userId, botId).first<ComputerRow>());
}

/** Whether a computer's bot link came from a scout launch (`cloud_bot_computers.launched`), for a move to carry. */
export async function botLinkLaunched(env: CloudDb, instanceId: string): Promise<boolean> {
  const row = await env.DB.prepare("select launched from cloud_bot_computers where instance_id = ?").bind(instanceId).first<{ launched: number }>();
  return row?.launched === 1;
}
