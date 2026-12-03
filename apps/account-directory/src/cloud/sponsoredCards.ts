import { adTimesOf, notMarkerSql, type ProofTargets } from "./adPrice";
import type { CloudSponsoredCardRules } from "./contract";
import type { GravityEnv } from "./gravity";
import { isMeteredStatus } from "./plans";
import { heldUnder, isCloudSettingValue, readCloudSettings, type CloudSettings } from "./settings";
import { isTester } from "./sponsoredSwitch";
import { TURN_TTL_MS } from "./sponsoredTurns";
import type { AccountRow, ComputerRow } from "./store";
import { COMPUTER_ROW } from "./store";

/**
 * Timed and routed cards (`gravity.ts` `handleAd`, `phase: "timed" | "routed"`).
 * Account-wide, so the server decides them, each behind its own setting
 * (`gravity_timed_cards`, `gravity_routed_cards`: `off`, `testers`, `all`).
 * At `off` the account state leaves `sponsoredCards` out, the phases are
 * refused, and every other answer is today's.
 *
 * What the server bounds, and what is only the app's word: a chat id, a turn
 * id, a lane's parent (`madeBy` on a launch) and a computer's activity report
 * are all the app's word. What the server bounds is how many requests go to
 * the partner a day, per kind (`card_request`, `routed_request`), and what
 * one request buys.
 *
 * - Timed: while a turn runs, a card docked above the prompt box, at most one
 *   per chat and one per computer (or phone) every `gravity_timed_minutes`.
 *   Only for a turn whose own card request this server kept (the ask sent
 *   with the turn's message: its mark or its turn row) in the last
 *   `TIMED_TURN_MS`, with no reply's-end proof yet; for only the targets that
 *   request named. It buys what a reply's-end request buys: its window, and
 *   the card request's backing of its own targets.
 * - Routed: a chat that made a lane (the launch the server kept names the
 *   chat in `madeBy`, as the client sent it) asks whether a card for that
 *   lane's computer is owed. The server picks at most one, whose ad time ends
 *   soonest. Its proof buys one window for that one computer: never a card
 *   request's backing, never a clear of any opening (`adPrice.ts`), as nobody
 *   looked at that lane.
 * - Both: at most one timed or routed card per account every
 *   `gravity_card_gap_minutes`, across its chats and devices (a routed ask one
 *   minute after a request that showed no card). A slot is claimed in one
 *   statement with every spacing, so two screens asking at once get one.
 *
 * The keys this server makes (`timed:<ms>`, `routed:<ms>`) are never a client's
 * turn id: while either setting reaches the account, `handleAd` answers no
 * card for a turn id with these prefixes in any letter case (with both off it
 * answers as before them), and every read of the keys matches them
 * case-exactly (`SERVER_KEYS`: SQLite's `like` ignores case), so a client's
 * turn id never counts as one, and one kind is never read as the other. A
 * client's turn id with a prefix of the rows this server writes itself
 * (`adPrice.ts` `isServerRowId`: `ask:`, `fmr:` and the rest) is refused
 * whatever the settings.
 *
 * Both settings are held under the deploy variable `GRAVITY_CARDS` (`off`, or
 * unset: a hard off; `testers`; `all`), as `gravity_ads` is under `GRAVITY_ADS`.
 */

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

/** SQL: the row is a timed card's proof, by its key's exact prefix. */
const timedKeySql = (table = ""): string => `substr(${table}turn_id, 1, ${TIMED_KEY_PREFIX.length}) = '${TIMED_KEY_PREFIX}'`;

export type CardRules = { timed: boolean; routed: boolean; everyMs: number; gapMs: number; activeMinutes: number };

/** Each setting held under `GRAVITY_CARDS` (unset or `off`: a hard off). */
const cardModes = (env: GravityEnv, settings: CloudSettings) => {
  const ceiling = env.GRAVITY_CARDS?.trim().toLowerCase();
  const held = (key: "gravity_timed_cards" | "gravity_routed_cards") => heldUnder(key, settings[key], isCloudSettingValue(key, ceiling) ? ceiling : "off");
  return [held("gravity_timed_cards"), held("gravity_routed_cards")] as const;
};

/** Whether the deploy variable holds both settings at a hard off: then nothing of these cards is read. */
const cardsHardOff = (env: GravityEnv): boolean => {
  const ceiling = env.GRAVITY_CARDS?.trim().toLowerCase();
  return !ceiling || ceiling === "off" || !isCloudSettingValue("gravity_timed_cards", ceiling);
};

/**
 * The two settings and their numbers for one account. One tester read at most, none while both are `off`.
 * Each setting is held under `GRAVITY_CARDS` (unset or `off`: a hard off).
 */
export async function cardRulesOf(env: GravityEnv, userId: string, settings?: CloudSettings): Promise<CardRules> {
  const read = settings ?? (await readCloudSettings(env));
  const modes = cardModes(env, read);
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
 * `settings`: the account read's own, so a read with both settings off reads nothing more.
 */
export async function cardRulesAccountState(
  env: GravityEnv,
  userId: string,
  allows: { timed: boolean; routed: boolean },
  settings?: CloudSettings,
): Promise<CloudSponsoredCardRules | undefined> {
  if (cardsHardOff(env)) return undefined;
  const read = settings ?? (await readCloudSettings(env));
  if (cardModes(env, read).every((mode) => mode === "off")) return undefined;
  const rules = await cardRulesOf(env, userId, read);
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
 * or an outside agent (DAEX MCP), whose work is the full price. `chat_id`: the chat it names (the app's word).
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

/* ---- Timed cards ---- */

/** A turn's own card request backs its timed cards this long after it was made. */
export const TIMED_TURN_MS = 12 * 60 * 60_000;

/**
 * The running turn `turnId` of this chat, as this server knows it: its own
 * card request (the ask sent with its message: its mark `ask:<turn>`, or its
 * turn row) in the last `TIMED_TURN_MS`, and no reply's-end proof of it yet.
 * The targets that request named (its mark's; none when it left only a turn
 * row: a chat on the person's own machine). Null when there is no such turn
 * (an older app, the iPhone app or an agent's own continuation sends no ask
 * with the message, and its turn gets no timed card).
 */
export async function timedTurnOf(env: GravityEnv, userId: string, chatId: string, turnId: string, now: number): Promise<{ named: ProofTargets[] } | null> {
  const since = now - TIMED_TURN_MS;
  const row = await env.DB.prepare(`
    select
      exists (select 1 from cloud_ad_proofs where user_id = ?1 and chat_id = ?2 and turn_id = ?3 and kind = 'reply') as ended,
      exists (select 1 from cloud_sponsored_turns where user_id = ?1 and chat_id = ?2 and turn_id = ?3 and created_at >= ?5) as asked,
      (select json_group_array(json_object('instanceId', instance_id, 'phoneId', phone_id)) from cloud_ad_proofs
        where user_id = ?1 and chat_id = ?2 and turn_id = ?4 and kind = 'reply' and at >= ?5) as marks
  `).bind(userId, chatId, turnId, `ask:${turnId}`, since).first<{ ended: number; asked: number; marks: string | null }>();
  if (!row || row.ended) return null;
  let named: ProofTargets[] = [];
  try {
    named = JSON.parse(row.marks ?? "[]") as ProofTargets[];
  } catch {
    named = [];
  }
  if (!row.asked && named.length === 0) return null;
  return { named };
}

/** Of `targets` (what the ask names now, each checked), the ones the turn's own request named. */
export const namedByTurn = (targets: ProofTargets, named: readonly ProofTargets[]): ProofTargets => ({
  instanceId: targets.instanceId && named.some((row) => row.instanceId === targets.instanceId) ? targets.instanceId : null,
  phoneId: targets.phoneId && named.some((row) => row.phoneId === targets.phoneId) ? targets.phoneId : null,
});

/* ---- The slot ---- */

/** A routed ask after a request that showed no card (no fill, the partner down): the account's gap is this short. */
export const ROUTED_AFTER_NO_CARD_MS = 60_000;

/**
 * One slot's spacings: `chatEveryMs` (timed), the chat's own; `targets`
 * (timed), each computer's (or the account's phone's) own; `gapMs`, the
 * account's; `afterNoCardMs` (routed), the account's gap after a request that
 * showed no card. `turn` (timed): the running turn the card is for, whose
 * rules (`timedTurnOf`) the claim reads again in its own statement.
 */
export type CardSlot = {
  userId: string;
  chatId: string;
  key: string;
  placementId: string;
  chatEveryMs: number | null;
  targets: ProofTargets | null;
  gapMs: number;
  afterNoCardMs: number | null;
  turn: { turnId: string } | null;
};

/**
 * SQL and binds (timed): the turn is still one `timedTurnOf` finds (its own
 * card request in the last `TIMED_TURN_MS`, no reply's-end proof yet), and
 * the chat's minutes count from its send's mark too (`ask:<turn>`, kept when
 * the send's turn row was given back: the day's limit refused that request,
 * or the partner failed).
 */
const turnSql = (slot: CardSlot, now: number): { sql: string; binds: unknown[] } => {
  if (!slot.turn || slot.chatEveryMs == null) return { sql: "", binds: [] };
  const { userId, chatId } = slot;
  const { turnId } = slot.turn;
  const mark = `ask:${turnId}`;
  return {
    sql: `
      and not exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ? and kind = 'reply')
      and (exists (select 1 from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ? and created_at >= ?)
        or exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ? and kind = 'reply' and at >= ?))
      and not exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ? and at > ?)`,
    binds: [
      userId, chatId, turnId,
      userId, chatId, turnId, now - TIMED_TURN_MS,
      userId, chatId, mark, now - TIMED_TURN_MS,
      userId, chatId, mark, now - slot.chatEveryMs,
    ],
  };
};

/** SQL and binds: the account's latest timed or routed card's slot ends (`created_at` plus its gap). */
const accountSlotEndSql = (slot: CardSlot): { sql: string; binds: unknown[] } => ({
  sql: `created_at + case when ad_json is null and reason in ('no_fill', 'unavailable') then ? else ? end`,
  binds: [slot.afterNoCardMs ?? slot.gapMs, slot.gapMs],
});

/** SQL and binds: a timed card's proof on one of the slot's targets (its computer, or the account's phone). */
const targetCardSql = (targets: ProofTargets): { sql: string; binds: unknown[] } => ({
  sql: `user_id = ? and ${timedKeySql()} and (instance_id = ? or (? = 1 and phone_id is not null))`,
  binds: [targets.instanceId, targets.phoneId ? 1 : 0],
});

/**
 * Claims a timed or routed card's slot, in one statement: true when this
 * request holds it. `chatEveryMs` (timed): refused while the chat had a card
 * request or a counted proof (a sent message, a reply's ask; never a marker
 * row, `notMarkerSql`) more recently. `targets` (timed): refused while a
 * timed card's proof on one of them is more recent, whatever chat asked. The
 * account's gap: refused while any of its timed or routed cards is more
 * recent (`afterNoCardMs` after one that showed no card). `turn` (timed):
 * refused once the turn is no longer one `timedTurnOf` finds (a reply's-end
 * proof that landed after that read), and while its send's mark is more
 * recent than the chat's minutes. Never released once its request went: a
 * slot whose request got no card still spaces the next.
 */
export async function claimCardSlot(env: GravityEnv, slot: CardSlot, now: number): Promise<boolean> {
  const { userId, chatId, key, placementId, chatEveryMs, targets } = slot;
  const end = accountSlotEndSql(slot);
  const chatSpacing = chatEveryMs == null ? "" : `
      and not exists (select 1 from cloud_sponsored_turns where user_id = ? and chat_id = ? and created_at > ?)
      and not exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and at > ? and ${notMarkerSql()})`;
  const target = chatEveryMs != null && targets && (targets.instanceId || targets.phoneId) ? targetCardSql(targets) : null;
  const targetSpacing = target ? `
      and not exists (select 1 from cloud_ad_proofs where ${target.sql} and at > ?)` : "";
  const turn = turnSql(slot, now);
  const [, claim] = await env.DB.batch([
    env.DB.prepare("delete from cloud_sponsored_turns where created_at < ?").bind(now - TURN_TTL_MS),
    env.DB.prepare(`
      insert into cloud_sponsored_turns (user_id, chat_id, turn_id, ad_json, reason, created_at, format, placement_id)
      select ?, ?, ?, null, 'pending', ?, 'above_prompt', ?
      where not exists (select 1 from cloud_sponsored_turns where user_id = ? and ${SERVER_KEYS} and ${end.sql} > ?)${chatSpacing}${targetSpacing}${turn.sql}
      on conflict (user_id, chat_id, turn_id) do nothing
    `).bind(
      userId, chatId, key, now, placementId,
      userId, ...end.binds, now,
      ...(chatEveryMs == null ? [] : [userId, chatId, now - chatEveryMs, userId, chatId, now - chatEveryMs]),
      ...(target && chatEveryMs != null ? [userId, ...target.binds, now - chatEveryMs] : []),
      ...turn.binds,
    ),
  ]);
  return (claim?.meta?.changes ?? 0) === 1;
}

/** A claimed slot whose request never went (its proof could not be written): the next ask may take it. */
export async function releaseCardSlot(env: GravityEnv, userId: string, chatId: string, key: string): Promise<void> {
  await env.DB.prepare("delete from cloud_sponsored_turns where user_id = ? and chat_id = ? and turn_id = ? and reason = 'pending'").bind(userId, chatId, key).run();
}

/**
 * How long until the slot's spacings let it be claimed, by this server's clock
 * (zero or less: now): the same spacings `claimCardSlot` reads, the send's
 * mark of `turn` included. Read only, nothing claimed.
 */
export async function slotWaitMs(env: GravityEnv, slot: CardSlot, now: number): Promise<number> {
  const { userId, chatId, chatEveryMs, targets } = slot;
  const end = accountSlotEndSql(slot);
  const target = chatEveryMs != null && targets && (targets.instanceId || targets.phoneId) ? targetCardSql(targets) : null;
  const mark = chatEveryMs != null && slot.turn ? `ask:${slot.turn.turnId}` : null;
  const row = await env.DB.prepare(`
    select
      (select max(${end.sql}) from cloud_sponsored_turns where user_id = ? and ${SERVER_KEYS}) as account_end,
      (select max(created_at) from cloud_sponsored_turns where user_id = ? and chat_id = ?) as chat_card,
      (select max(at) from cloud_ad_proofs where user_id = ? and chat_id = ? and ${notMarkerSql()}) as chat_proof,
      ${target ? `(select max(at) from cloud_ad_proofs where ${target.sql})` : "null"} as target_card,
      ${mark ? "(select max(at) from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ?)" : "null"} as send_mark
  `).bind(...end.binds, userId, userId, chatId, userId, chatId, ...(target ? [userId, ...target.binds] : []), ...(mark ? [userId, chatId, mark] : []))
    .first<{ account_end: number | null; chat_card: number | null; chat_proof: number | null; target_card: number | null; send_mark: number | null }>();
  const account = row?.account_end ?? -Infinity;
  const own = chatEveryMs == null ? -Infinity
    : Math.max(row?.chat_card ?? -Infinity, row?.chat_proof ?? -Infinity, row?.target_card ?? -Infinity, row?.send_mark ?? -Infinity) + chatEveryMs;
  return Math.max(account, own) - now;
}

/** How long until a refused slot could be claimed, by this server's clock (at least a second): `slotWaitMs`. */
export async function slotRetryInMs(env: GravityEnv, slot: CardSlot, now: number): Promise<number> {
  const wait = await slotWaitMs(env, slot, now);
  return Number.isFinite(wait) ? Math.max(1_000, Math.ceil(wait)) : 1_000;
}

/* ---- Routed cards ---- */

/** A lane's own chat seen on a screen this recently (`/cloud/sponsored/seen`, every 4 minutes): that screen keeps it, not a routed card. */
export const ROUTED_WATCHED_MS = 6 * 60_000;
/** The hint when no lane of the chat is due: none ends soon, or it made none. */
const ROUTED_IDLE_RETRY_MS = 5 * 60_000;
const ROUTED_MAX_RETRY_MS = 15 * 60_000;

export type OwedRouted = { instanceId: string; chatId: string; laneName: string | null };

type LinkRow = { launch_id: string; instance_id: string; session_id: string; lane_name: string | null };

/**
 * The one lane computer a routed card in `parentChatId` is for now, or the
 * time to ask again. Only a computer the server made for a launch whose
 * `madeBy` names this chat (`agent: "chat"`, the app's word; never an
 * automation's or an outside agent's), with its own chat (`session_id`), a
 * person's (no parent) that this very computer saved, still the account's own
 * and awake, with two prices, not held at the full price (a CLI session, an
 * automation, an outside agent), its own chat not on a screen now, and its ad
 * time ended or ending within `leadMs`. Of those, the one whose ad time ends
 * first. Never `exceptInstanceId` (the parent chat's own computer), never a
 * computer that holds a copy of the parent chat, nor a lane whose own chat is
 * the parent.
 */
export async function owedRoutedCard(
  env: GravityEnv,
  account: AccountRow,
  parentChatId: string,
  exceptInstanceId: string | null,
  leadMs: number,
  now: number,
): Promise<{ owed: OwedRouted } | { retryInMs: number }> {
  // The lane's own chat, saved by the lane's own computer, as a person's chat: never the parent's own computer.
  const links = await env.DB.prepare(`
    select l.launch_id, l.instance_id, l.session_id, coalesce(c.lane_name, l.lane_name) as lane_name
    from cloud_launches l
    join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id and c.deleted_at is null
    where l.user_id = ?1 and l.instance_id is not null and l.state not in ('cancelled', 'retrying')
      and l.session_id is not null and l.session_id <> ?2 and l.launch_id <> ?2
      and ${madeByChatSql("l")} = ?2
      and exists (select 1 from cloud_chat_copies k where k.user_id = l.user_id and k.chat_id = l.session_id and k.instance_id = l.instance_id and k.parent_chat_id is null)
      and not exists (select 1 from cloud_chat_copies p where p.user_id = l.user_id and p.chat_id = ?2 and p.instance_id = l.instance_id)
    order by l.created_at desc limit 20
  `).bind(account.user_id, parentChatId).all<LinkRow>();
  const byInstance = new Map<string, LinkRow>();
  for (const link of links.results ?? []) {
    if (link.instance_id !== exceptInstanceId && !byInstance.has(link.instance_id)) byInstance.set(link.instance_id, link);
  }
  if (byInstance.size === 0) return { retryInMs: ROUTED_IDLE_RETRY_MS };
  const ids = JSON.stringify([...byInstance.keys()]);
  const [computers, viewers] = await Promise.all([
    env.DB.prepare(`select ${COMPUTER_ROW} from cloud_computers where user_id = ? and deleted_at is null and instance_id in (select value from json_each(?))`).bind(account.user_id, ids).all<ComputerRow>(),
    env.DB.prepare("select instance_id from cloud_sponsored_viewers where user_id = ? and seen_at > ? and instance_id in (select value from json_each(?))").bind(account.user_id, now - ROUTED_WATCHED_MS, ids).all<{ instance_id: string }>(),
  ]);
  const watched = new Set((viewers.results ?? []).map((row) => row.instance_id));
  const awake = (computers.results ?? []).filter((computer) => computer.awake_since != null && isMeteredStatus(computer.status) && !watched.has(computer.instance_id));
  const priced = (await adTimesOf(env, account, awake, now)).filter(({ decision, twoPrices }) =>
    twoPrices && decision.reason !== "cli_session" && decision.reason !== "automation" && decision.reason !== "outside_agent");
  const due = priced.filter(({ until }) => until == null || until - now <= leadMs)
    .sort((a, b) => (a.until ?? -Infinity) - (b.until ?? -Infinity) || a.computer.instance_id.localeCompare(b.computer.instance_id));
  const first = due[0];
  if (first) {
    const link = byInstance.get(first.computer.instance_id)!;
    // The card is kept (and hidden) under the lane's own chat.
    return { owed: { instanceId: first.computer.instance_id, chatId: link.session_id, laneName: link.lane_name } };
  }
  const soonest = Math.min(...priced.map(({ until }) => (until ?? now) - leadMs - now));
  return { retryInMs: Number.isFinite(soonest) ? Math.min(ROUTED_MAX_RETRY_MS, Math.max(60_000, Math.ceil(soonest))) : ROUTED_IDLE_RETRY_MS };
}
