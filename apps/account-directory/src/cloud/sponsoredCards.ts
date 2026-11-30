import { adTimesOf } from "./adPrice";
import { REPORT_CLOCK_SKEW_MS } from "./computerStatus";
import type { CloudSponsoredCardRules } from "./contract";
import type { GravityEnv } from "./gravity";
import { isMeteredStatus } from "./plans";
import { heldUnder, isCloudSettingValue, readCloudSettings, type CloudSettings } from "./settings";
import { isTester } from "./sponsoredSwitch";
import { TURN_TTL_MS } from "./sponsoredTurns";
import type { AccountRow, ComputerRow } from "./store";

/**
 * Timed and routed cards (`gravity.ts` `handleAd`, `phase: "timed" | "routed"`).
 * Account-wide, so the server decides them, each behind its own setting
 * (`gravity_timed_cards`, `gravity_routed_cards`: `off`, `testers`, `all`).
 * At `off` the account state leaves `sponsoredCards` out, the phases are
 * refused, and every other answer is today's.
 *
 * - Timed: while a turn runs in a chat that shows cards, a card docked above
 *   the prompt box once `gravity_timed_minutes` passed since that chat's last
 *   card request or sent message, by this server's clock. Every rule of a
 *   reply's ask, its proof and its daily limits.
 * - Routed: a chat that made a lane on its own cloud computer (the launch the
 *   server kept, `cloud_launches`: the chat's id in `madeBy`, as the client
 *   sent it) asks whether a card for that computer is owed. The server picks at most one whose ad
 *   time ends soonest, and the card's proof counts for that computer only.
 * - Both: at most one timed or routed card per account every
 *   `gravity_card_gap_minutes`, across its chats and devices. A slot is claimed
 *   in one statement with both spacings, so two screens asking at once get one.
 *
 * The keys this server makes (`timed:<ms>`, `routed:<ms>`) are never a client's
 * turn id: `handleAd` answers no card for a turn id with these prefixes in any
 * letter case, and every read of the keys matches them case-exactly
 * (`SERVER_KEYS`: SQLite's `like` ignores case), so a client's turn id never
 * counts as one, and one kind is never read as the other.
 *
 * Both settings are held under the deploy variable `GRAVITY_CARDS` (`off`, or
 * unset: a hard off; `testers`; `all`), as `gravity_ads` is under `GRAVITY_ADS`.
 */

/**
 * A DAEX Free Models chat's turn runs, for a timed card, while its last model call (each goes through this
 * server, `freeModels.ts`) is this recent: a long reply calls the model every step.
 */
export const TIMED_FREE_MODEL_CALL_MS = 10 * 60_000;

export const TIMED_KEY_PREFIX = "timed:";
export const ROUTED_KEY_PREFIX = "routed:";

/** Whether a turn id is one only this server makes, in any letter case: a client naming one gets no card. */
export const isServerCardKey = (turnId: string): boolean => {
  const lower = turnId.toLowerCase();
  return lower.startsWith(TIMED_KEY_PREFIX) || lower.startsWith(ROUTED_KEY_PREFIX);
};

/** SQL: the row (`table`: its alias's prefix) is a timed or routed card's, by its key's exact prefix. */
export const serverKeySql = (table = ""): string =>
  `(substr(${table}turn_id, 1, ${TIMED_KEY_PREFIX.length}) = '${TIMED_KEY_PREFIX}' or substr(${table}turn_id, 1, ${ROUTED_KEY_PREFIX.length}) = '${ROUTED_KEY_PREFIX}')`;

export type CardRules = { timed: boolean; routed: boolean; everyMs: number; gapMs: number; activeMinutes: number };

/**
 * The two settings and their numbers for one account. One tester read at most, none while both are `off`.
 * Each setting is held under `GRAVITY_CARDS` (unset or `off`: a hard off).
 */
export async function cardRulesOf(env: GravityEnv, userId: string, settings?: CloudSettings): Promise<CardRules> {
  const read = settings ?? (await readCloudSettings(env));
  const ceiling = env.GRAVITY_CARDS?.trim().toLowerCase();
  const held = (key: "gravity_timed_cards" | "gravity_routed_cards") => heldUnder(key, read[key], isCloudSettingValue(key, ceiling) ? ceiling : "off");
  const modes = [held("gravity_timed_cards"), held("gravity_routed_cards")];
  const tester = modes.includes("testers") ? await isTester(env, userId) : false;
  const [timed, routed] = modes.map((mode) => mode === "all" || (mode === "testers" && tester));
  return {
    timed: timed === true,
    routed: routed === true,
    everyMs: Number(read.gravity_timed_minutes) * 60_000,
    gapMs: Number(read.gravity_card_gap_minutes) * 60_000,
    activeMinutes: Number(read.gravity_active_minutes),
  };
}

/**
 * `CloudAccountState.sponsoredCards`: undefined while neither setting reaches the account, or neither
 * kind could get a card there. `allows`: what the rest of the account read says. Timed cards need
 * sponsored cards or DAEX Free Models in it; routed cards need the ad price, from an app that knows it,
 * and sponsored cards (`handleRoutedAd` refuses them otherwise), so their chats are read only then.
 */
export async function cardRulesAccountState(
  env: GravityEnv,
  userId: string,
  allows: { timed: boolean; routed: boolean },
  settings?: CloudSettings,
): Promise<CloudSponsoredCardRules | undefined> {
  const rules = await cardRulesOf(env, userId, settings);
  const timed = rules.timed && allows.timed;
  const routed = rules.routed && allows.routed;
  if (!timed && !routed) return undefined;
  return {
    activeMinutes: rules.activeMinutes,
    ...(timed ? { timed: { everyMinutes: rules.everyMs / 60_000 } } : {}),
    ...(routed ? { routed: { gapMinutes: rules.gapMs / 60_000, parentChats: await routedParentChats(env, userId) } } : {}),
  };
}

/**
 * The launch rows a chat's own agent made: `madeBy` names a chat (`agent: "chat"`), never an automation
 * or an outside agent (DAEX MCP), whose work is the full price. `chat_id`: the chat it names.
 */
const madeByChatSql = (table: string): string => `case when json_valid(${table}.request_json)
  and json_extract(${table}.request_json, '$.madeBy.kind') = 'agent' and json_extract(${table}.request_json, '$.madeBy.agent') = 'chat'
  then json_extract(${table}.request_json, '$.madeBy.chatSessionId') end`;

/** The most chats `routedParentChats` names: the ones that made a lane most lately. */
const ROUTED_PARENT_CHATS = 20;

/**
 * The chats that made a lane on a computer the account still has, latest
 * first: the only ones whose screens ask for a routed card. The same launches
 * `owedRoutedCard` reads, by the chat id the client sent with each.
 */
async function routedParentChats(env: GravityEnv, userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(`
    select chat_id from (
      select ${madeByChatSql("l")} as chat_id, l.created_at
      from cloud_launches l
      join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id and c.deleted_at is null
      where l.user_id = ? and l.instance_id is not null and l.state not in ('cancelled', 'retrying')
    ) where typeof(chat_id) = 'text' group by chat_id order by max(created_at) desc limit ?
  `).bind(userId, ROUTED_PARENT_CHATS).all<{ chat_id: string }>();
  return (rows.results ?? []).map((row) => row.chat_id);
}

const SERVER_KEYS = serverKeySql();

/**
 * Claims a timed or routed card's slot, in one statement: true when this
 * request holds it. `chatEveryMs` (timed): refused while the chat had a card
 * request or a counted proof (a sent message, a reply's ask) more recently.
 * The account's gap: refused while any of its timed or routed cards is more
 * recent. Never released: a slot whose request got no card (the daily limit,
 * the partner down) still spaces the next one.
 */
export async function claimCardSlot(
  env: GravityEnv,
  slot: { userId: string; chatId: string; key: string; placementId: string; chatEveryMs: number | null; gapMs: number },
  now: number,
): Promise<boolean> {
  const { userId, chatId, key, placementId, chatEveryMs, gapMs } = slot;
  const chatSpacing = chatEveryMs == null ? "" : `
      and not exists (select 1 from cloud_sponsored_turns where user_id = ? and chat_id = ? and created_at > ?)
      and not exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and at > ?)`;
  const [, claim] = await env.DB.batch([
    env.DB.prepare("delete from cloud_sponsored_turns where created_at < ?").bind(now - TURN_TTL_MS),
    env.DB.prepare(`
      insert into cloud_sponsored_turns (user_id, chat_id, turn_id, ad_json, reason, created_at, format, placement_id)
      select ?, ?, ?, null, 'pending', ?, 'above_prompt', ?
      where not exists (select 1 from cloud_sponsored_turns where user_id = ? and ${SERVER_KEYS} and created_at > ?)${chatSpacing}
      on conflict (user_id, chat_id, turn_id) do nothing
    `).bind(
      userId, chatId, key, now, placementId,
      userId, now - gapMs,
      ...(chatEveryMs == null ? [] : [userId, chatId, now - chatEveryMs, userId, chatId, now - chatEveryMs]),
    ),
  ]);
  return (claim?.meta?.changes ?? 0) === 1;
}

/** How long until a refused slot could be claimed, by this server's clock (at least a second). */
export async function slotRetryInMs(env: GravityEnv, userId: string, chatId: string, chatEveryMs: number | null, gapMs: number, now: number): Promise<number> {
  const row = await env.DB.prepare(`
    select
      (select max(created_at) from cloud_sponsored_turns where user_id = ? and ${SERVER_KEYS}) as account_card,
      (select max(created_at) from cloud_sponsored_turns where user_id = ? and chat_id = ?) as chat_card,
      (select max(at) from cloud_ad_proofs where user_id = ? and chat_id = ?) as chat_proof
  `).bind(userId, userId, chatId, userId, chatId).first<{ account_card: number | null; chat_card: number | null; chat_proof: number | null }>();
  const account = (row?.account_card ?? -Infinity) + gapMs;
  const chat = chatEveryMs == null ? -Infinity : Math.max(row?.chat_card ?? -Infinity, row?.chat_proof ?? -Infinity) + chatEveryMs;
  const at = Math.max(account, chat);
  return Number.isFinite(at) ? Math.max(1_000, Math.ceil(at - now)) : 1_000;
}

/* ---- Routed cards ---- */

/** A lane's chat that saved a copy this recently counts as a turn just finished. */
export const ROUTED_RECENT_MS = 15 * 60_000;
/** A lane's own chat seen on a screen this recently (`/cloud/sponsored/seen`, every 4 minutes): that screen keeps it, not a routed card. */
export const ROUTED_WATCHED_MS = 6 * 60_000;
/** The hint when no lane of the chat is due: none ends soon, or it made none. */
const ROUTED_IDLE_RETRY_MS = 5 * 60_000;
const ROUTED_MAX_RETRY_MS = 15 * 60_000;

export type OwedRouted = { instanceId: string; chatId: string; laneName: string | null };

type LinkRow = { launch_id: string; instance_id: string; session_id: string | null; lane_name: string | null };

/**
 * The account's computers among `instanceIds` with a turn running now, as this
 * server sees it: awake, and its brain's last report (`cloud_computer_activity`)
 * names running agents and was made since the computer last woke. The wake is
 * `status_changed_at`, as `computerStatus.ts` reads it, never `awake_since`,
 * which a rate move or the daily settle starts again while the computer works
 * on. A report is the computer's own word, from its own network; it is the most
 * this server sees of a turn.
 */
export async function computersWithTurnRunning(env: GravityEnv, userId: string, instanceIds: readonly string[]): Promise<Set<string>> {
  if (instanceIds.length === 0) return new Set();
  const rows = await env.DB.prepare(`
    select c.instance_id, c.status from cloud_computers c
    join cloud_computer_activity a on a.instance_id = c.instance_id
    where c.user_id = ? and c.deleted_at is null and c.instance_id in (select value from json_each(?))
      and c.awake_since is not null and a.running_agents > 0 and a.reported_at >= c.status_changed_at - ?
  `).bind(userId, JSON.stringify(instanceIds), REPORT_CLOCK_SKEW_MS).all<{ instance_id: string; status: string }>();
  return new Set((rows.results ?? []).filter((row) => isMeteredStatus(row.status)).map((row) => row.instance_id));
}

/**
 * The one lane computer a routed card in `parentChatId` is for now, or the
 * time to ask again. Only a computer the server made for a launch that this
 * chat's own agent asked for (`cloud_launches.request_json` `madeBy`, kept as
 * the launch was made: `agent: "chat"` naming this chat; never an automation's
 * or an outside agent's), still the account's own and awake, with two prices,
 * not held at the full price (a CLI session, an automation, an outside agent),
 * with a real chat there as the reason: a turn running there
 * (`computersWithTurnRunning`) or the lane's own chat (a person's, not a
 * subagent's) saved on that computer lately; its own chat not on a screen now,
 * and its ad time ended or ending within `leadMs`. Of those, the one whose ad
 * time ends first. Never `exceptInstanceId`, the parent chat's own computer,
 * nor a lane whose own chat is the parent.
 */
export async function owedRoutedCard(
  env: GravityEnv,
  account: AccountRow,
  parentChatId: string,
  exceptInstanceId: string | null,
  leadMs: number,
  now: number,
): Promise<{ owed: OwedRouted } | { retryInMs: number }> {
  const links = await env.DB.prepare(`
    select l.launch_id, l.instance_id, l.session_id, coalesce(c.lane_name, l.lane_name) as lane_name
    from cloud_launches l
    join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id and c.deleted_at is null
    where l.user_id = ? and l.instance_id is not null and l.state not in ('cancelled', 'retrying')
      and ${madeByChatSql("l")} = ?
    order by l.created_at desc limit 20
  `).bind(account.user_id, parentChatId).all<LinkRow>();
  const byInstance = new Map<string, LinkRow>();
  // Never the parent's own computer, nor a lane whose own chat is the parent: a chat never routes a card to itself.
  for (const link of links.results ?? []) {
    if (link.instance_id !== exceptInstanceId && link.session_id !== parentChatId && link.launch_id !== parentChatId && !byInstance.has(link.instance_id)) byInstance.set(link.instance_id, link);
  }
  if (byInstance.size === 0) return { retryInMs: ROUTED_IDLE_RETRY_MS };
  const ids = JSON.stringify([...byInstance.keys()]);
  const [computers, running, viewers] = await Promise.all([
    env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null and instance_id in (select value from json_each(?))").bind(account.user_id, ids).all<ComputerRow>(),
    computersWithTurnRunning(env, account.user_id, [...byInstance.keys()]),
    env.DB.prepare("select instance_id from cloud_sponsored_viewers where user_id = ? and seen_at > ? and instance_id in (select value from json_each(?))").bind(account.user_id, now - ROUTED_WATCHED_MS, ids).all<{ instance_id: string }>(),
  ]);
  const watched = new Set((viewers.results ?? []).map((row) => row.instance_id));
  const awake = (computers.results ?? []).filter((computer) => computer.awake_since != null && isMeteredStatus(computer.status) && !watched.has(computer.instance_id));
  const chats = [...new Set(awake.flatMap((computer) => byInstance.get(computer.instance_id)?.session_id ?? []))];
  // The lane's own chat, a person's (no parent), saved by its own computer lately.
  const saved = chats.length === 0 ? new Set<string>() : new Set(((await env.DB.prepare(`
    select chat_id, instance_id from cloud_chat_copies
    where user_id = ? and updated_at > ? and parent_chat_id is null and chat_id in (select value from json_each(?))
  `).bind(account.user_id, now - ROUTED_RECENT_MS, JSON.stringify(chats)).all<{ chat_id: string; instance_id: string }>()).results ?? [])
    .map((row) => `${row.instance_id}\0${row.chat_id}`));
  const working = awake.filter((computer) => {
    const chatId = byInstance.get(computer.instance_id)?.session_id;
    return running.has(computer.instance_id) || (chatId != null && saved.has(`${computer.instance_id}\0${chatId}`));
  });
  const priced = (await adTimesOf(env, account, working, now)).filter(({ decision, twoPrices }) =>
    twoPrices && decision.reason !== "cli_session" && decision.reason !== "automation" && decision.reason !== "outside_agent");
  const due = priced.filter(({ until }) => until == null || until - now <= leadMs)
    .sort((a, b) => (a.until ?? -Infinity) - (b.until ?? -Infinity) || a.computer.instance_id.localeCompare(b.computer.instance_id));
  const first = due[0];
  if (first) {
    const link = byInstance.get(first.computer.instance_id)!;
    // The lane's chat when it has one, else its launch: the card is kept (and hidden) under that id.
    return { owed: { instanceId: first.computer.instance_id, chatId: link.session_id ?? link.launch_id, laneName: link.lane_name } };
  }
  const soonest = Math.min(...priced.map(({ until }) => (until ?? now) - leadMs - now));
  return { retryInMs: Number.isFinite(soonest) ? Math.min(ROUTED_MAX_RETRY_MS, Math.max(60_000, Math.ceil(soonest))) : ROUTED_IDLE_RETRY_MS };
}
