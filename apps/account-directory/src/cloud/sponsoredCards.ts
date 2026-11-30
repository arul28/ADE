import { adTimesOf } from "./adPrice";
import { REPORT_CLOCK_SKEW_MS } from "./computerStatus";
import type { CloudSponsoredCardRules } from "./contract";
import type { GravityEnv } from "./gravity";
import { isMeteredStatus } from "./plans";
import { readCloudSettings, type CloudSettings } from "./settings";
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
 * turn id: `handleAd` answers no card for a turn id with these prefixes.
 */

export const TIMED_KEY_PREFIX = "timed:";
export const ROUTED_KEY_PREFIX = "routed:";

/** Whether a turn id is one only this server makes: a client naming one gets no card. */
export const isServerCardKey = (turnId: string): boolean => turnId.startsWith(TIMED_KEY_PREFIX) || turnId.startsWith(ROUTED_KEY_PREFIX);

export type CardRules = { timed: boolean; routed: boolean; everyMs: number; gapMs: number; activeMinutes: number };

/** The two settings and their numbers for one account. One tester read at most, none while both are `off`. */
export async function cardRulesOf(env: GravityEnv, userId: string, settings?: CloudSettings): Promise<CardRules> {
  const read = settings ?? (await readCloudSettings(env));
  const modes = [read.gravity_timed_cards, read.gravity_routed_cards];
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

/** `CloudAccountState.sponsoredCards`: undefined while neither setting reaches the account. */
export async function cardRulesAccountState(env: GravityEnv, userId: string, settings?: CloudSettings): Promise<CloudSponsoredCardRules | undefined> {
  const rules = await cardRulesOf(env, userId, settings);
  if (!rules.timed && !rules.routed) return undefined;
  return {
    activeMinutes: rules.activeMinutes,
    ...(rules.timed ? { timed: { everyMinutes: rules.everyMs / 60_000 } } : {}),
    ...(rules.routed ? { routed: { gapMinutes: rules.gapMs / 60_000, parentChats: await routedParentChats(env, userId) } } : {}),
  };
}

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
      select case when json_valid(l.request_json) then case when json_extract(l.request_json, '$.madeBy.kind') = 'agent'
        then json_extract(l.request_json, '$.madeBy.chatSessionId') end end as chat_id, l.created_at
      from cloud_launches l
      join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id and c.deleted_at is null
      where l.user_id = ? and l.instance_id is not null and l.state not in ('cancelled', 'retrying')
    ) where typeof(chat_id) = 'text' group by chat_id order by max(created_at) desc limit ?
  `).bind(userId, ROUTED_PARENT_CHATS).all<{ chat_id: string }>();
  return (rows.results ?? []).map((row) => row.chat_id);
}

const SERVER_KEYS = `(turn_id like '${TIMED_KEY_PREFIX}%' or turn_id like '${ROUTED_KEY_PREFIX}%')`;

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
 * The one lane computer a routed card in `parentChatId` is for now, or the
 * time to ask again. Only a computer the server made for a launch that this
 * chat asked for (`cloud_launches.request_json` `madeBy.chatSessionId`, kept
 * as the launch was made), still the account's own and awake, with two
 * prices, not held at the full price (a CLI session, an automation, an
 * outside agent), with a turn running there (its brain's report, made since
 * it last woke, as `computerStatus.ts` reads it) or its chat
 * saved lately, its own chat not on a screen now, and its ad time ended or
 * ending within `leadMs`. Of those, the one whose ad time ends first.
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
      and case when json_valid(l.request_json) then json_extract(l.request_json, '$.madeBy.kind') = 'agent'
        and json_extract(l.request_json, '$.madeBy.chatSessionId') = ? else 0 end
    order by l.created_at desc limit 20
  `).bind(account.user_id, parentChatId).all<LinkRow>();
  const byInstance = new Map<string, LinkRow>();
  for (const link of links.results ?? []) if (link.instance_id !== exceptInstanceId && !byInstance.has(link.instance_id)) byInstance.set(link.instance_id, link);
  if (byInstance.size === 0) return { retryInMs: ROUTED_IDLE_RETRY_MS };
  const ids = JSON.stringify([...byInstance.keys()]);
  const [computers, activity, viewers] = await Promise.all([
    env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null and instance_id in (select value from json_each(?))").bind(account.user_id, ids).all<ComputerRow>(),
    env.DB.prepare("select instance_id, running_agents, reported_at from cloud_computer_activity where instance_id in (select value from json_each(?))").bind(ids).all<{ instance_id: string; running_agents: number; reported_at: number }>(),
    env.DB.prepare("select instance_id from cloud_sponsored_viewers where user_id = ? and seen_at > ? and instance_id in (select value from json_each(?))").bind(account.user_id, now - ROUTED_WATCHED_MS, ids).all<{ instance_id: string }>(),
  ]);
  const watched = new Set((viewers.results ?? []).map((row) => row.instance_id));
  const awake = (computers.results ?? []).filter((computer) => computer.awake_since != null && isMeteredStatus(computer.status) && !watched.has(computer.instance_id));
  // A report kept from before the computer last woke says nothing of now.
  const awakeSince = new Map(awake.map((computer) => [computer.instance_id, computer.awake_since!]));
  const running = new Set((activity.results ?? []).filter((row) => {
    const since = awakeSince.get(row.instance_id);
    return row.running_agents > 0 && since != null && row.reported_at >= since - REPORT_CLOCK_SKEW_MS;
  }).map((row) => row.instance_id));
  const chats = [...new Set(awake.flatMap((computer) => byInstance.get(computer.instance_id)?.session_id ?? []))];
  const saved = chats.length === 0 ? new Set<string>() : new Set(((await env.DB.prepare(`
    select chat_id from cloud_chat_copies where user_id = ? and updated_at > ? and chat_id in (select value from json_each(?))
  `).bind(account.user_id, now - ROUTED_RECENT_MS, JSON.stringify(chats)).all<{ chat_id: string }>()).results ?? []).map((row) => row.chat_id));
  const working = awake.filter((computer) => {
    const chatId = byInstance.get(computer.instance_id)?.session_id;
    return running.has(computer.instance_id) || (chatId != null && saved.has(chatId));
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
