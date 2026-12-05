/**
 * The ADE Cloud iPhone: an iOS Simulator on NoMac or on Revyl, one per ADE
 * account.
 *
 * Which provider: `CLOUD_PHONE_PROVIDER` (`nomac`, the default, or `revyl`),
 * or the owner's per-account choice on the beta list (testers). A provider
 * with no key set is never picked. Every phone keeps the provider it started
 * on (`cloud_phones.provider`), so a change of setting reaches only new phones.
 * Each provider's side is its own file, one record each behind one seam
 * (`phoneProvider.ts`): NoMac's in `phoneNomac.ts`, Revyl's in `phoneRevyl.ts`.
 * This file keeps the rows, credits, access and routes, the same for both.
 *
 * The providers' keys live only in their files. A NoMac brain gets a token for
 * one phone (it can drive that phone, never start, list or stop one) and a
 * person's window gets a view link signed for their account alone. Revyl has
 * no per-phone token, so its calls go through `POST /cloud/phone/call`. See
 * docs/features/apple-device/ade-cloud-iphone.md.
 *
 * Who may use it: `CLOUD_PHONE_ACCESS` (`beta`, the default: the owner's list
 * in `cloud_phone_beta`; `all`; `off`). `CLOUD_PHONES_PAUSED=1` refuses new
 * phones while running ones finish.
 *
 * Credits: the phone draws from the account's one credit balance at one
 * credit a minute (`credits.ts`): the plan's credits, then earned ones, then
 * any minute while extra credits are on. Each phone is a `cloud_phones` row,
 * counted in the period it started in, settled by NoMac's signed webhook and,
 * for one that was missed, by the ten-minute check. Rows from before credits
 * (`credits = 0`) are history only: they charge nothing and count nothing.
 *
 * The guard: every NoMac phone starts with NoMac's own spend cap and time
 * limit set to what the account may still use, so it stops by itself there; a
 * Revyl phone has none, so its `stop_at` is set at its start. What the account
 * may use can shrink while it runs (extra credits off, a computer using
 * credits, a new period, access or the account taken away), and NoMac can't
 * lower a running phone's limit, so the phone gets a `stop_at` here and the
 * minute tick stops it then (`enforcePhoneAllowance`, `stopPhonesDue`). ADE
 * never pays for a minute nobody pays for.
 */

import { handleMacWebhook } from "./macProvider";
import { isCloudBlocked, sendOwnerAlert } from "./blocks";
import { PHONE_CREDIT_MILLI_PER_MINUTE, accountWithUnsettledPhones, phoneBilledSecondsSql, phoneChargeSql, phoneCreditMilliOf, phoneSeconds, shownPhoneMinutes, unsettledPhoneMilli, wholePhoneMinutes } from "./credits";
import { PHONE_MILLI_PER_MINUTE_V3 } from "./plans";
import { settlePhoneAtEnd } from "./adPrice";
import type { GravityEnv } from "./gravity";
import { pricingV3Mode, pricingV3Reaches } from "./sponsoredSwitch";
import { captureCloudPhone, type CloudWaitUntil } from "./analytics";
import { freeCapRefuses } from "./costReport";
import { readComputerSignal, settleFreePlanComputer } from "./freePlan";
import { settleFreePlanGithub } from "./freePlanGithub";
import {
  CLOUD_DELETED_ACCOUNT_PREFIX,
  CLOUD_PATHS,
  CLOUD_PHONE_BUILD_NEEDS,
  CLOUD_PHONE_DEVICES,
  CLOUD_PHONE_PROVIDER_ABILITIES,
  CLOUD_PHONE_PROVIDERS,
  CLOUD_PHONE_CHAT_ID_PATTERN,
  CLOUD_PHONE_CHATS_PER_PHONE,
  CLOUD_PHONE_RECENT_SHOWN,
  cloudPhoneAbilitiesOf,
  cloudPhoneBuildNeedsOf,
  cloudPhoneLacks,
  isCloudPhoneBuildNeed,
  isCloudPhoneDevice,
  isCloudPhoneProvider,
  type CloudAccountPhone,
  type CloudPhoneAbility,
  type CloudPhoneAccess,
  type CloudPhoneChatUse,
  type CloudPhoneDevice,
  type CloudPhoneMinutes,
  type CloudPhoneProvider,
  type CloudPhoneProviderChoice,
  type CloudPhoneProviderChoiceAnswer,
  type CloudPhoneStart,
  type CloudPhoneState,
  type CloudPhoneSummary,
  type CloudPhoneToolchain,
  type CloudPhoneUse,
  type CloudPhoneView,
} from "./contract";
import { readBoundedBody, sha256Hex } from "../sinkUtils";
import { CLOUD_PLANS } from "./plans";
import { forgetNomacLabel, nomacSignatureValid, phoneLabelFor, sessionOf, userIdOfLabel, webhookEndReason } from "./phoneNomac";
import { LIVE_STATES, isoMs, sentryCode, type PhoneRead, type PhoneSession, type PhoneWhere } from "./phoneProvider";
import { forgetRevylAccount } from "./phoneRevyl";
import { isRevylBuildAction, routeRevylBuild, type RevylBuildEnd } from "./phoneRevylBuild";
import { PHONE_PROVIDERS, abilitiesByRequest, abilityWords, buildGaps, clientDrives, heldToUnsureStart, nextAbilities, pickedProviderOf, recordBuildGap, revylLimitEndsAt, revylLimitMicros, revylMinutesLeft, revylSpentMicros, routeForBuilds, routeForNeeds, routeOf, startOnRoute, type PhoneRoute } from "./phoneRoute";
import { phoneViewerPage } from "./phoneViewerPage";
import { CLOUD_PHONE_MAX_MINUTES } from "../../../desktop/src/shared/cloudPhone";
import { warnHours } from "./hoursWarnings";
import { fail, json, readJson } from "./http";
import {
  accountRules,
  earnedLeftForLimits,
  extraActiveForLimits,
  hasNoFreePlan,
  hoursState,
  includedMilliOf,
  listComputers,
  liveUsedMilli,
  loadAccount,
  logCloud,
  planIdOf,
  reportCloudFailure,
  testPlanOf,
  type AccountRow,
  type CloudEnv,
  type ComputerRow,
} from "./store";

/** Webhook delivery ids are kept this long against repeats. */
const DELIVERY_KEEP_MS = 30 * 24 * 60 * 60_000;
/** The ten-minute check reads at most this many live phones, and accounts to warn, a run. */
const CHECK_BATCH = 200;
/** The minute tick stops at most this many phones whose time ran out. */
const STOPS_PER_TICK = 50;
/** A row still `live` this long after it started is read from NoMac even when recent (a phone runs 2 hours at most). */
const LIVE_STALE_MS = 3 * 60 * 60_000;

/** A `cloud_phones` row (migration 0048). */
export type PhoneRow = {
  phone_id: string;
  user_id: string;
  device: string | null;
  state: "live" | "ended";
  created_at: number;
  ready_at: number | null;
  ended_at: number | null;
  billed_seconds: number;
  cost_micros: number;
  end_reason: string | null;
  free: number;
  /** When the account stops paying for this live phone (ms), or null: its NoMac limits are the stop. */
  stop_at: number | null;
  updated_at: number;
  /** Who runs it (migration 0057): `nomac` for every phone before then. Text in D1: read it through `whereOfRow`. */
  provider: string;
  /** Revyl's workflow run for the phone, which its device calls name; null for NoMac. */
  provider_ref: string | null;
  /** 1: it counts in credits (`credits.ts`, migration 0059) and goes into `used_milli`. 0: a phone from before credits, history only (it charges and counts nothing). */
  credits: number;
  /** How much of its billed minutes is already in `used_milli` (thousandths of a credit). */
  credited_milli: number;
  /** Pricing v3 (migration 0073): its full rate a minute (500), or null for 1,000, the rate before. */
  rate_milli?: number | null;
  /** Pricing v3: what its minutes at the ad price took off its credits (`adPrice.ts`). */
  ad_saved_milli?: number;
  /** Pricing v3: the start of its running ad minutes, or null on the full price. */
  ad_mark_at?: number | null;
  /** Pricing v3 (migration 0075): where the minutes taken off end, kept on the full price; only grows. */
  ad_paid_until?: number | null;
  /** Pricing v3: the lowest ad rate a minute any minute was taken off at; its charge's floor (`credits.ts`). */
  ad_rate_milli?: number | null;
};

/**
 * A start's claim on its account (`phone_start_claim`) lapses after this: a
 * start that died holding it. Longer than the slowest start's own timeouts
 * (Revyl's: its workspace, active sessions, `start_device`'s two minutes and
 * the read, about five minutes; then a failover to NoMac), so a slow start
 * still holds it while it runs.
 */
const PHONE_START_CLAIM_MS = 8 * 60_000;

/* ---- The providers ---- */

/** Why a phone ended, in NoMac's words, once it has. */
const endReasonOf = (session: PhoneSession): string | null => session.ended?.reason ?? session.end_reason ?? session.failure_code ?? null;

/** Where a phone runs, from its row (none: NoMac's). */
const whereOfRow = (row: Pick<PhoneRow, "provider" | "provider_ref" | "device"> | null): PhoneWhere =>
  ({ provider: row?.provider === "revyl" ? "revyl" : "nomac", ref: row?.provider_ref ?? null, device: row?.device ?? null });

/** One phone as its provider answers it now, or null when it can't be read. */
const readPhone = (env: CloudEnv, userId: string, phoneId: string, where: PhoneWhere): Promise<PhoneRead | null> =>
  PHONE_PROVIDERS[where.provider].read(env, userId, phoneId, where);

/** Where a phone this Worker keeps runs, from its row. */
async function phoneWhere(env: Pick<CloudEnv, "DB">, phoneId: string): Promise<PhoneWhere> {
  return whereOfRow(await env.DB.prepare("select provider, provider_ref, device from cloud_phones where phone_id = ?").bind(phoneId).first<Pick<PhoneRow, "provider" | "provider_ref" | "device">>());
}

/* ---- The phones an account started (`cloud_phones`) ---- */

/** The columns NoMac's answer fills, in `savePhone`'s and `updatePhone`'s order. */
function phoneFacts(session: PhoneSession, now: number) {
  const ended = !LIVE_STATES.has(session.state);
  return {
    ended,
    device: session.device ?? null,
    state: ended ? "ended" : "live",
    readyAt: isoMs(session.ready_at),
    endedAt: ended ? isoMs(session.ended?.at) ?? isoMs(session.shutdown_at) ?? now : null,
    billedSeconds: Math.max(0, Math.floor(Number(session.cost?.billed_seconds ?? 0)) || 0),
    costMicros: Math.max(0, Math.floor(Number(session.cost?.accrued_microunits ?? 0)) || 0),
    endReason: ended ? endReasonOf(session) : null,
  };
}

/** How a known row takes a newer answer: an ended phone never goes back to live, billed time and cost only grow. */
/**
 * End reasons of a phone ended at its last known time because its provider stopped answering (`checkUnreadPhone`):
 * the provider said it has no such phone, its reads only failed, or they failed and a later stop landed. Its charge
 * stays the seconds known at that end: a later answer (a webhook, a stop) never adds billed seconds to it.
 */
type EndedUnreadReason = "unread_gone" | "unreadable" | "unreadable_stopped";
const ENDED_UNREAD_SQL = "('unread_gone', 'unreadable', 'unreadable_stopped')";

const PHONE_MERGE_SQL = `
  state = case when cloud_phones.state = 'ended' then 'ended' else excluded.state end,
  device = coalesce(excluded.device, cloud_phones.device),
  ready_at = coalesce(cloud_phones.ready_at, excluded.ready_at),
  ended_at = coalesce(cloud_phones.ended_at, excluded.ended_at),
  billed_seconds = case when cloud_phones.end_reason in ${ENDED_UNREAD_SQL} then cloud_phones.billed_seconds
    else max(cloud_phones.billed_seconds, excluded.billed_seconds) end,
  cost_micros = max(cloud_phones.cost_micros, excluded.cost_micros),
  end_reason = coalesce(cloud_phones.end_reason, excluded.end_reason),
  free = max(cloud_phones.free, excluded.free),
  provider_ref = coalesce(cloud_phones.provider_ref, excluded.provider_ref),
  updated_at = excluded.updated_at`;

/** A credits phone's billed seconds at `now` in thousandths of a credit, as SQL on its `cloud_phones` row (`phoneBilledSeconds`). */
const billedCreditMilliSql = (now: number): string => phoneChargeSql(phoneBilledSecondsSql(now));

/**
 * A credits phone's newly billed seconds into its account's credits
 * (`used_milli`): what its billed seconds add past what was already counted
 * (`credited_milli`), so a repeated answer adds nothing, and a phone charged
 * by the old whole-minute rule (`credits.ts`) never gets credits back. Only for a phone
 * started in the account's current period: one that ran across the turn had
 * its time so far charged to the ending period by the turn
 * (`startFreshPeriod`), and its later minutes are not charged to the new one.
 * Statements for the save's own batch, after its upsert.
 */
function phoneCreditStatements(db: D1Database, phoneId: string, now: number): D1PreparedStatement[] {
  const billed = billedCreditMilliSql(now);
  const newMilli = `(select max(0, ${billed} - credited_milli) from cloud_phones
    where phone_id = ? and credits = 1 and created_at >= cloud_accounts.period_start)`;
  return [
    db.prepare(`update cloud_accounts set used_milli = used_milli + ${newMilli}, updated_at = ?
      where user_id = (select user_id from cloud_phones where phone_id = ? and credits = 1) and coalesce(${newMilli}, 0) > 0`)
      .bind(phoneId, now, phoneId, phoneId),
    db.prepare(`update cloud_phones set credited_milli = ${billed}
      where phone_id = ? and credits = 1 and credited_milli < ${billed}`).bind(phoneId),
  ];
}

/**
 * Keeps what NoMac said about a phone this account started. A late or
 * repeated answer can't undo a newer one (`PHONE_MERGE_SQL`). `free` is
 * whether the account was on free rules when the phone started (only for a
 * new row). A new row counts in credits; its new billed minutes go into the
 * account's credits in the same write.
 */
async function savePhone(
  env: CloudEnv,
  userId: string,
  session: PhoneSession,
  now: number,
  { free = false, onlyLiveAccount = false, rateMilli = null }: { free?: boolean; onlyLiveAccount?: boolean; rateMilli?: number | null } = {},
): Promise<boolean> {
  const facts = phoneFacts(session, now);
  // Pricing v3: its last minutes at the ad price go in before its final charge (`adPrice.ts`).
  if (facts.ended) await settlePhoneAtEnd(env as GravityEnv, session.id, Math.min(facts.endedAt ?? now, now));
  // `onlyLiveAccount`: a new row only while the account exists, checked in this write, so a deletion
  // that re-keyed its phones meanwhile never gets a row under the person's id back.
  const [saved] = await env.DB.batch([
    env.DB.prepare(`
      insert into cloud_phones (phone_id, user_id, device, state, created_at, ready_at, ended_at, billed_seconds, cost_micros, end_reason, free, updated_at, provider, provider_ref, credits, rate_milli)
      select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?
      where ? = 0 or exists (select 1 from cloud_accounts where user_id = ? and deleted_at is null)
      on conflict(phone_id) do update set ${PHONE_MERGE_SQL}
    `).bind(
      session.id, userId, facts.device, facts.state, isoMs(session.created_at) ?? now, facts.readyAt, facts.endedAt,
      facts.billedSeconds, facts.costMicros, facts.endReason, free ? 1 : 0, now, session.provider ?? "nomac", session.ref ?? null, rateMilli,
      onlyLiveAccount ? 1 : 0, userId,
    ),
    ...phoneCreditStatements(env.DB, session.id, now),
  ]);
  return (saved?.meta.changes ?? 0) > 0;
}

/**
 * NoMac's answer for a phone this Worker keeps. A phone with no row yet (its
 * start's answer was lost, or the save failed) is recovered when its label
 * names a live account this Worker has, so its minutes are still counted; another
 * environment's phones (accounts this Worker doesn't have) are left alone.
 * Answers the row's account and its state before, or null.
 */
async function updatePhone(env: CloudEnv, session: PhoneSession, now: number): Promise<{ userId: string; wasEnded: boolean } | null> {
  const known = await env.DB.prepare("select user_id, state from cloud_phones where phone_id = ?").bind(session.id).first<{ user_id: string; state: string }>();
  if (known) {
    await savePhone(env, known.user_id, session, now);
    return { userId: known.user_id, wasEnded: known.state === "ended" };
  }
  const userId = userIdOfLabel(session.label);
  const account = userId
    ? await env.DB.prepare("select plan, stripe_status from cloud_accounts where user_id = ? and deleted_at is null")
      .bind(userId).first<Pick<AccountRow, "plan" | "stripe_status">>()
    : null;
  if (!userId || !account) return null;
  if (!(await savePhone(env, userId, session, now, { free: accountRules(account) === "free", onlyLiveAccount: true, rateMilli: await phoneStartRate(env, userId) }))) return null;
  logCloud("cloud.phone_recovered", { userId, phoneId: session.id });
  return { userId, wasEnded: false };
}

/** The phones an account started since `since` (its period's start), newest first. */
export async function periodPhones(env: Pick<CloudEnv, "DB">, userId: string, since: number): Promise<PhoneRow[]> {
  const rows = await env.DB.prepare("select * from cloud_phones where user_id = ? and created_at >= ? order by created_at desc")
    .bind(userId, since).all<PhoneRow>();
  return rows.results ?? [];
}


/**
 * What the period's phones that one chat drove used (`CloudPhoneState.chatUse`):
 * every one, not only the newest shown in `recent`, by the account's links.
 */
async function chatUseOf(env: Pick<CloudEnv, "DB">, userId: string, chatId: string, rows: readonly PhoneRow[], now: number): Promise<CloudPhoneChatUse> {
  const linked = await env.DB.prepare("select phone_id from cloud_phone_chats where user_id = ? and chat_id = ?").bind(userId, chatId).all<{ phone_id: string }>();
  const ids = new Set((linked.results ?? []).map((row) => row.phone_id));
  const used = rows.filter((row) => ids.has(row.phone_id));
  const seconds = used.reduce((sum, row) => sum + phoneSeconds(row, now), 0);
  return { minutes: shownPhoneMinutes(seconds), seconds, phones: used.length };
}

/**
 * `POST /cloud/phone/chat`: links a chat to a phone of this account, in one
 * write that holds only for the account's own phone of its current period
 * (another account's phone id, or an older phone, links nothing), and for at
 * most `CLOUD_PHONE_CHATS_PER_PHONE` chats a phone. A repeat changes nothing.
 * The period's turn removes the links of the phones before it
 * (`startFreshPeriod`), so the table holds one period's phones at most.
 */
async function linkPhoneChat(request: Request, env: CloudEnv, userId: string, now: number): Promise<Response> {
  const body = await readJson(request);
  const phoneId = typeof body?.phoneId === "string" ? body.phoneId : "";
  const chatId = typeof body?.chatId === "string" ? body.chatId : "";
  if (!phoneId || phoneId.length > 200 || !CLOUD_PHONE_CHAT_ID_PATTERN.test(chatId)) return fail("bad_request", "phoneId and chatId are the phone's id and the chat's id.", 400);
  const saved = await env.DB.prepare(`
    insert into cloud_phone_chats (phone_id, user_id, chat_id, created_at)
    select p.phone_id, p.user_id, ?, ? from cloud_phones p join cloud_accounts a on a.user_id = p.user_id
    where p.phone_id = ? and p.user_id = ? and p.created_at >= a.period_start
      and (select count(*) from cloud_phone_chats where phone_id = p.phone_id) < ?
    on conflict (phone_id, chat_id) do nothing
  `).bind(chatId, now, phoneId, userId, CLOUD_PHONE_CHATS_PER_PHONE).run();
  return json({ ok: true, linked: (saved.meta?.changes ?? 0) > 0 });
}

/** The period's phones as a person reads where the minutes went (rows are newest first). */
function recentPhonesOf(rows: readonly PhoneRow[], now: number, withProvider = false): CloudPhoneUse[] {
  return rows.slice(0, CLOUD_PHONE_RECENT_SHOWN).map((row) => ({
    id: row.phone_id,
    startedAt: row.created_at,
    endedAt: row.state === "live" ? null : row.ended_at,
    minutes: wholePhoneMinutes(phoneSeconds(row, now)),
    seconds: phoneSeconds(row, now),
    device: row.device,
    ended: row.state === "live" ? null : row.end_reason ?? "on_its_own",
    // A tester's own phones name their provider (`CloudPhoneUse.provider`).
    ...(withProvider ? { provider: isCloudPhoneProvider(row.provider) ? row.provider : "nomac" as const } : {}),
  }));
}

/** Stops one phone at its provider and saves its end. Answers false when the provider refused (it is tried again later). */
async function stopPhone(env: CloudEnv, userId: string, phoneId: string, now: number, why: string): Promise<boolean> {
  const where = await phoneWhere(env, phoneId);
  const provider = PHONE_PROVIDERS[where.provider];
  const stopped = await provider.stop(env, userId, phoneId, where);
  if (!stopped.ok) {
    // A phone that won't stop keeps costing: Sentry hears of it, per the provider's code.
    const { status, code } = stopped;
    reportCloudFailure(`${provider.stopFailedEvent}${sentryCode(code)}`, { userId, phoneId, why, status, code }, "cloud-phone");
    return false;
  }
  if (stopped.after) await savePhone(env, userId, stopped.after.session, now);
  else if (stopped.status === 404) {
    await settlePhoneAtEnd(env as GravityEnv, phoneId, now);
    await env.DB.prepare("update cloud_phones set state = 'ended', ended_at = coalesce(ended_at, ?), end_reason = coalesce(end_reason, 'gone'), updated_at = ? where phone_id = ?")
      .bind(now, now, phoneId).run();
  }
  logCloud("cloud.phone_stopped", { userId, phoneId, why });
  return true;
}

/** Stops every live phone of an account (a block, a removal from the beta, a deletion). */
export async function stopAccountPhones(env: CloudEnv, userId: string, now: number, why: string): Promise<void> {
  const live = await env.DB.prepare("select phone_id from cloud_phones where user_id = ? and state = 'live'").bind(userId).all<{ phone_id: string }>();
  for (const { phone_id: phoneId } of live.results ?? []) await stopPhone(env, userId, phoneId, now, why);
}

/** The credits the period's phones used (thousandths), a running one's time so far included. Rows from before credits count none. */
function phoneCreditsUsedOf(rows: readonly PhoneRow[], now: number): number {
  let usedMilli = 0;
  for (const row of rows) if (row.credits === 1) usedMilli += Math.max(phoneCreditMilliOf(row, now), row.credited_milli);
  return usedMilli;
}

/* ---- Who may use it, and how much ---- */

/** The server's switch: `beta` (the owner's list), `all`, or `off`. */
export function phoneAccessSetting(env: Pick<CloudEnv, "CLOUD_PHONE_ACCESS">): "beta" | "all" | "off" {
  const value = env.CLOUD_PHONE_ACCESS?.trim().toLowerCase();
  return value === "all" || value === "off" ? value : "beta";
}

/** Some provider can start phones here. */
const anyProviderConfigured = (env: CloudEnv): boolean => CLOUD_PHONE_PROVIDERS.some((provider) => PHONE_PROVIDERS[provider].canStart(env));

/** Some provider's key is set: phones already running there are still read, held to their minutes and stopped. */
const anyProviderKey = (env: CloudEnv): boolean => CLOUD_PHONE_PROVIDERS.some((provider) => PHONE_PROVIDERS[provider].hasKey(env));

/**
 * Who may use the phone, and for a tester (on the beta list) the provider
 * they picked for their phones (`choice`, `auto` for the fixed order). One
 * read of the beta row, which says both.
 */
export async function phoneAccess(env: CloudEnv, userId: string): Promise<{ access: CloudPhoneAccess; choice: { provider: CloudPhoneProviderChoice; picked: CloudPhoneProvider | null } | null }> {
  // A key, not a start: a provider switched off for new phones (Revyl's) keeps its running ones usable.
  if (!anyProviderKey(env)) return { access: "off", choice: null };
  const setting = phoneAccessSetting(env);
  if (setting === "off") return { access: "off", choice: null };
  const row = await env.DB.prepare("select provider from cloud_phone_beta where user_id = ?").bind(userId).first<{ provider: string | null }>();
  const picked = pickedProviderOf(row?.provider);
  // Not on the list (under `beta`): hidden everywhere (Pricing v2). `soon` is never sent any more.
  return { access: setting === "all" || row ? "on" : "off", choice: row ? { provider: picked ?? "auto", picked } : null };
}

/**
 * `POST /cloud/phone/provider` `{ provider }`: a tester picks the provider
 * every phone of theirs starts on (`auto`: NoMac, then Revyl on a paid plan).
 * Only on the beta list; the live phone keeps its own, the next one follows.
 */
async function setProviderChoice(request: Request, env: CloudEnv, userId: string): Promise<Response> {
  const body = await readJson(request);
  const provider = body?.provider;
  if (provider !== "auto" && !isCloudPhoneProvider(provider)) return fail("bad_request", `provider is auto, ${CLOUD_PHONE_PROVIDERS.join(" or ")}.`, 400);
  const saved = await env.DB.prepare("update cloud_phone_beta set provider = ? where user_id = ?").bind(provider === "auto" ? null : provider, userId).run();
  if ((saved.meta?.changes ?? 0) !== 1) return fail("phone_not_on_account", "Only DAEX Cloud iPhone testers can pick a provider.", 403);
  logCloud("cloud.phone_provider_picked", { userId, provider });
  return json({ ok: true, provider } satisfies CloudPhoneProviderChoiceAnswer);
}

type PhoneUsage = {
  /** Whole minutes the period's phones used (credits phones only, `wholePhoneMinutes`), a running one's time so far included. */
  used: number;
  /** The seconds `used` comes from, as their charge counts them (`phoneSeconds`). */
  usedSeconds: number;
  /** Minutes the account's credits still run a phone for (the plan's, then earned ones), at one credit a minute. */
  left: number;
  /** Extra credits are on: a phone keeps going past `left`, each minute an extra credit. */
  extraOn: boolean;
};

/**
 * The account's hours used now: computers' running stretches and running
 * phones' unsettled minutes included; and what a minute of a new phone costs
 * it (`phoneRateMilli`: 500 under Pricing v3, else one credit).
 */
export type PhoneCredits = { liveUsedMilli: number; phoneRateMilli?: number };

/** A new phone's full rate a minute: 500 under Pricing v3 (`adPrice.ts`), else null (one credit, the rate before). */
export async function phoneStartRate(env: CloudEnv, userId: string): Promise<number | null> {
  return (await pricingV3Reaches(env, userId, await pricingV3Mode(env))) ? PHONE_MILLI_PER_MINUTE_V3 : null;
}

/**
 * The account's `PhoneCredits`. `reload`: read the account again (a phone's
 * save since `account` was read may have added to `used_milli`), in one read
 * with the phones' settled marks. `live`: the live phone's own rate (its
 * `rate_milli`, null: 1,000), which its minutes left and its stop time
 * follow, whatever the switch says now; with none, a new phone's.
 */
export async function phoneCreditsFor(env: CloudEnv, account: AccountRow, now: number, { reload = false, live }: { reload?: boolean; live?: { rateMilli: number | null } } = {}): Promise<PhoneCredits> {
  const phoneRateMilli = live ? live.rateMilli ?? PHONE_CREDIT_MILLI_PER_MINUTE : (await phoneStartRate(env, account.user_id)) ?? PHONE_CREDIT_MILLI_PER_MINUTE;
  if (reload) {
    const read = await accountWithUnsettledPhones(env, account.user_id, now);
    if (read.liveUsedMilli != null) return { liveUsedMilli: read.liveUsedMilli, phoneRateMilli };
  }
  const [computers, unsettled] = await Promise.all([
    listComputers(env, account.user_id),
    unsettledPhoneMilli(env, account, now),
  ]);
  return { liveUsedMilli: liveUsedMilli(account, computers, now) + unsettled, phoneRateMilli };
}

/**
 * Where the account's phone stands this period. The phone has no minutes of
 * its own: what it may use is what the account's credits allow, one credit a
 * minute (the plan's, then earned ones, then any minute while extra credits
 * are on, which bill it as an extra credit).
 */
export function phoneUsageOf(account: AccountRow, rows: readonly PhoneRow[], now: number, credits: PhoneCredits): PhoneUsage {
  // The hours used now, the running phone's time its provider hasn't billed yet included.
  const live = credits.liveUsedMilli;
  const leftMilli = Math.max(0, includedMilliOf(account) - live) + Math.max(0, earnedLeftForLimits(account, live));
  let usedSeconds = 0;
  for (const row of rows) if (row.credits === 1) usedSeconds += phoneSeconds(row, now);
  return { used: wholePhoneMinutes(usedSeconds), usedSeconds, left: Math.floor(leftMilli / (credits.phoneRateMilli ?? PHONE_CREDIT_MILLI_PER_MINUTE)), extraOn: extraActiveForLimits(account) };
}

/** Minutes a phone may still run for the account: the credits left, then (extra credits on) one phone's longest. */
const allowedMinutes = (usage: PhoneUsage): number => usage.left + (usage.extraOn ? CLOUD_PHONE_MAX_MINUTES : 0);

/** The minutes the credits run the phone for. `included` is used plus left, so an older client's "left of included" reads right. */
const minutesOf = (usage: PhoneUsage): CloudPhoneMinutes => ({ included: usage.used + usage.left, used: usage.used, left: usage.left, usedSeconds: usage.usedSeconds });

/** Kept for desktop builds before 1.2.135, which read `phone.extra.available` unguarded; remove after. */
const LEGACY_PHONE_EXTRA: CloudAccountPhone["extra"] = { available: false, enabled: false, centsPerMinute: null, monthlyLimitCents: null, usedMinutes: 0, usedCents: 0 };

/** `CloudAccountState.phone`, from D1 alone (no call to a provider): the account read is polled. */
export async function phoneAccountState(env: CloudEnv, account: AccountRow, now: number, credits: PhoneCredits): Promise<CloudAccountPhone> {
  const { access, choice } = await phoneAccess(env, account.user_id);
  const rows = access === "on" ? await periodPhones(env, account.user_id, account.period_start) : [];
  // A running phone's minutes left follow the rate it bills at (`rate_milli`, null: 1,000), not a new phone's.
  const liveRow = rows.find((row) => row.state === "live" && row.credits === 1);
  const rated = liveRow ? { ...credits, phoneRateMilli: liveRow.rate_milli ?? PHONE_CREDIT_MILLI_PER_MINUTE } : credits;
  return {
    access,
    ...(choice ? { providerChoice: choice.provider } : {}),
    creditsUsedMilli: access === "on" ? phoneCreditsUsedOf(rows, now) : 0,
    // Kept for CLI and desktop builds before 1.2.135 (`ade cloud status` reads it here); remove after.
    ...(access === "on" ? { minutes: minutesOf(phoneUsageOf(account, rows, now, rated)) } : {}),
    extra: LEGACY_PHONE_EXTRA,
  };
}

/* ---- The phone as ADE shows it ---- */

function summaryOfSession(session: PhoneSession, stopNotice: unknown): CloudPhoneSummary {
  const live = LIVE_STATES.has(session.state);
  const notice = stopNotice as { message?: unknown } | null | undefined;
  return {
    provider: session.provider ?? "nomac",
    id: session.id,
    state: session.state === "ready" ? "ready" : live ? "starting" : "ended",
    device: session.device ?? "iphone",
    readyAt: isoMs(session.ready_at),
    queueUntil: session.state === "queued" ? isoMs(session.queue_expires_at) : null,
    endReason: live ? null : endReasonOf(session),
    stopNotice: typeof notice?.message === "string" ? notice.message : null,
  };
}

type PhoneContext = {
  account: AccountRow;
  label: string;
  usage: PhoneUsage;
  /** The account's live phone as its provider answers it now, or null. */
  live: { session: PhoneSession; stopNotice: unknown; createdAt: number; where: PhoneWhere } | null;
  /** The account's newest phone, live or not: a new start's idempotency key names it. */
  lastPhoneId: string | null;
  /** The live row's phone when NoMac couldn't be read now: a stop still reaches it. */
  liveRowId: string | null;
  /** This period's phone rows, newest first. */
  rows: PhoneRow[];
  /** New-phone start rate already resolved for this account (`phoneStartRate`). */
  startRateMilli: number | null;
};

/** The account, its usage and its live phone: one NoMac read, and only when a phone is live. */
async function phoneContext(
  env: CloudEnv,
  userId: string,
  now: number,
  options: { account?: AccountRow } = {},
): Promise<PhoneContext | Response> {
  const label = phoneLabelFor(userId);
  if (!label) {
    logCloud("cloud.phone_label_unusable", { userId });
    return fail("phone_unavailable", "The DAEX Cloud iPhone can't be used with this account.", 400);
  }
  const account = options.account ?? await loadAccount(env, userId, now);
  // Batch period phones, any cross-period live phone, newest phone id, and live computers in ONE D1 round trip
  // while resolving the account's phone start rate in parallel.
  const [[periodRes, liveRes, newestRes, computersRes], startRateMilli] = await Promise.all([
    env.DB.batch([
      env.DB.prepare("select * from cloud_phones where user_id = ? and created_at >= ? order by created_at desc")
        .bind(userId, account.period_start),
      env.DB.prepare("select * from cloud_phones where user_id = ? and state = 'live' order by created_at desc limit 1")
        .bind(userId),
      env.DB.prepare("select phone_id from cloud_phones where user_id = ? order by created_at desc limit 1")
        .bind(userId),
      env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null")
        .bind(userId),
    ]),
    phoneStartRate(env, userId),
  ]);
  let rows = (periodRes?.results ?? []) as PhoneRow[];
  let live: PhoneContext["live"] = null;
  // The live phone may be from an earlier period (it ran across the turn).
  const liveRow = rows.find((row) => row.state === "live")
    ?? ((liveRes?.results?.[0] as PhoneRow | undefined) ?? null);
  let unreadLiveRowId: string | null = null;
  if (liveRow) {
    const where = whereOfRow(liveRow);
    const read = await readPhone(env, userId, liveRow.phone_id, where);
    if (!read) unreadLiveRowId = liveRow.phone_id;
    if (read) {
      await savePhone(env, userId, read.session, now);
      rows = await periodPhones(env, userId, account.period_start);
      // A stop saved `ended` while this read was in flight: the row's state wins over the older answer.
      const saved = rows.find((row) => row.phone_id === liveRow.phone_id)
        ?? await env.DB.prepare("select state from cloud_phones where phone_id = ?").bind(liveRow.phone_id).first<Pick<PhoneRow, "state">>();
      if (LIVE_STATES.has(read.session.state) && saved?.state === "live") live = { ...read, createdAt: liveRow.created_at, where: { ...where, ref: read.session.ref ?? where.ref } };
    }
  }
  const newestId = rows[0]?.phone_id ?? (newestRes?.results?.[0] as { phone_id: string } | undefined)?.phone_id ?? null;
  // When no phone is live, we already have the exact computer list and zero unsettled phone credits
  // from the single batch above. When a phone was live, reload fresh after savePhone so its newly
  // settled minutes are counted once.
  const credits: PhoneCredits = liveRow
    ? await phoneCreditsFor(env, account, now, {
        reload: true,
        ...(live || unreadLiveRowId ? { live: { rateMilli: liveRow.rate_milli ?? null } } : {}),
      })
    : {
        liveUsedMilli: liveUsedMilli(account, (computersRes?.results ?? []) as ComputerRow[], now),
        phoneRateMilli: startRateMilli ?? undefined,
      };
  return {
    account,
    label,
    usage: phoneUsageOf(account, rows, now, credits),
    live,
    lastPhoneId: newestId,
    liveRowId: unreadLiveRowId,
    rows,
    startRateMilli,
  };
}

/** A live phone from an earlier period ran under that period's terms. */
const startedBeforePeriod = (context: PhoneContext): boolean => context.live != null && context.live.createdAt < context.account.period_start;

/** Why the account's live phone must stop now, or null while it may run on. */
async function stopReasonOf(env: CloudEnv, userId: string, context: PhoneContext, now: number): Promise<string | null> {
  if (startedBeforePeriod(context)) return "period_changed";
  // One phone's longest: Revyl's has no limit of its own, so this check is its stop.
  if (context.live && now >= context.live.createdAt + CLOUD_PHONE_MAX_MINUTES * 60_000) return "time_limit";
  if ((await phoneAccess(env, userId)).access !== "on") return "access_removed";
  if (await isCloudBlocked(env, userId)) return "account_blocked";
  if (allowedMinutes(context.usage) <= 0) return "minutes_used";
  return null;
}

/**
 * When the account's live phone runs out of the paid plan's Revyl limit
 * (`revylLimitMicros`), or null when that limit doesn't hold it: a NoMac
 * phone, a free plan's, or a tester's own provider pick.
 */
async function revylLimitEnd(env: CloudEnv, userId: string, context: PhoneContext, now: number): Promise<number | null> {
  if (context.live?.where.provider !== "revyl" || accountRules(context.account) === "free") return null;
  if ((await phoneAccess(env, userId)).choice?.picked) return null;
  const limit = revylLimitMicros(CLOUD_PLANS[planIdOf(context.account)].priceUsd);
  return revylLimitEndsAt(limit, await revylSpentMicros(env, userId, context.account.period_start, now), now);
}

/**
 * Holds the account's live phone to what the account may use now. It stops at
 * once when the account may use none (credits used, access or the account
 * taken away, a new period since it started); otherwise it gets a `stop_at`
 * for when its credits run out, which the minute tick acts on
 * (`stopPhonesDue`). Called whenever what an account may use can shrink, and
 * by the ten-minute check. Answers what happened: `none` (no live phone),
 * `stopped`, `stop_failed` (NoMac refused; tried again later) or `running`
 * (its `stop_at` set).
 */
export async function enforcePhoneAllowance(env: CloudEnv, userId: string, now: number): Promise<"none" | "stopped" | "stop_failed" | "running"> {
  const context = await phoneContext(env, userId, now);
  if (context instanceof Response || !context.live) return "none";
  const live = context.live;
  // A paid plan's Revyl phone also ends where the plan's Revyl limit runs out; told as its time limit.
  const revylEnd = await revylLimitEnd(env, userId, context, now);
  const why = await stopReasonOf(env, userId, context, now) ?? (revylEnd != null && revylEnd <= now ? "time_limit" : null);
  if (why) {
    // Due now, saved first: if NoMac refuses the stop, the minute tick tries it again.
    await env.DB.prepare("update cloud_phones set stop_at = ?, updated_at = ? where phone_id = ? and state = 'live'").bind(now, now, live.session.id).run();
    return (await stopPhone(env, userId, live.session.id, now, why)) ? "stopped" : "stop_failed";
  }
  // Never past one phone's longest: Revyl's phone has no time limit of its own, so this is its limit.
  await env.DB.prepare("update cloud_phones set stop_at = ?, updated_at = ? where phone_id = ? and state = 'live'")
    .bind(Math.min(now + allowedMinutes(context.usage) * 60_000, live.createdAt + CLOUD_PHONE_MAX_MINUTES * 60_000, revylEnd ?? Number.POSITIVE_INFINITY), now, live.session.id).run();
  return "running";
}

/** The minute tick: live phones whose `stop_at` passed stop now. Rows only until one is due. */
export async function stopPhonesDue(env: CloudEnv, now: number): Promise<void> {
  if (!anyProviderKey(env)) return;
  const due = await env.DB.prepare("select phone_id, user_id from cloud_phones where state = 'live' and stop_at is not null and stop_at <= ? limit ?")
    .bind(now, STOPS_PER_TICK).all<{ phone_id: string; user_id: string }>();
  for (const row of due.results ?? []) {
    try {
      // A deleted account's phone (its start ended after the deletion and its stop failed): its Revyl
      // workspace, kept under the same key, is disconnected first (that stops its phones; a failure is
      // tried again next tick), then the phone is stopped until it is.
      if (isDeletedAccount(row.user_id)) {
        await forgetRevylAccount(env, row.user_id);
        await stopPhone(env, row.user_id, row.phone_id, now, "account_deleted");
        continue;
      }
      // Held to what the account may use now: given more since (extra credits back on), it gets a later stop_at and runs on.
      const outcome = await enforcePhoneAllowance(env, row.user_id, now);
      // NoMac couldn't read the phone (no live phone found): the row's own stop_at still stops it.
      if (outcome === "none") {
        // Still due: a later stop_at written meanwhile (extra credits back on) wins.
        const still = await env.DB.prepare("select 1 from cloud_phones where phone_id = ? and state = 'live' and stop_at is not null and stop_at <= ?").bind(row.phone_id, now).first();
        if (still) await stopPhone(env, row.user_id, row.phone_id, now, "stop_at");
      }
    } catch (error) {
      reportCloudFailure("cloud.phone_stop_due_failed", { userId: row.user_id, message: error instanceof Error ? error.message : "unknown" });
    }
  }
}

/**
 * Free rules for where a phone may start: the real plan's, or a Free test
 * plan's (the account test tool), so an owner acting as Free sees Free's
 * routes. A test only ever makes it stricter: a paid test plan never opens
 * Revyl to a free account, and billing and the Revyl limit keep the real plan.
 */
const routesAsFree = (account: AccountRow): boolean => accountRules(account) === "free" || testPlanOf(account) === "free";

/* ---- Routes ---- */

function readDevice(value: unknown): CloudPhoneDevice | null | undefined {
  if (value === undefined || value === null) return undefined;
  return isCloudPhoneDevice(value) ? value : null;
}

const formatDay = (ms: number): string => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** Why a new phone may not start, as the person reads it, or null when it may. */
function startRefusal(context: PhoneContext): { code: string; message: string } | null {
  const { usage, account } = context;
  if (allowedMinutes(usage) > 0) return null;
  const next = accountRules(account) === "free"
    ? "Pick a plan in Settings › DAEX Cloud for more"
    : "Turn on extra credits in Settings › DAEX Cloud to keep going";
  // No rate in the words: it is a credit a minute before Pricing v3, and 5 shown credits (half an old one) under it.
  return { code: "phone_credits_out", message: `Your DAEX Cloud credits are used up, so the iPhone can't start. ${next}, or wait until ${formatDay(account.period_end)}.` };
}

/**
 * Why the account may not start a new phone now (or a build that spends like
 * one), or null: the pause, the owner's free-use cap (`freeCap`: a new free
 * phone is refused as a new free computer is, never naming why), then the
 * credits. `reason` names it for the caller's log line and PostHog.
 */
async function newPhoneRefusal(env: CloudEnv, context: PhoneContext, now: number, { freeCap, waitUntil }: { freeCap: boolean; waitUntil?: CloudWaitUntil }): Promise<{ reason: string; answer: Response } | null> {
  if (env.CLOUD_PHONES_PAUSED?.trim() === "1") return { reason: "paused", answer: fail("phone_paused", "New DAEX Cloud iPhones are paused for a moment. Try again soon.", 503) };
  if (freeCap && await freeCapRefuses(env, context.account, now, waitUntil)) {
    return { reason: "free_cap", answer: fail("phone_unavailable", "The DAEX Cloud iPhone can't start right now. Try again soon.", 503) };
  }
  const credits = startRefusal(context);
  return credits ? { reason: credits.code, answer: fail(credits.code, credits.message, 402, { minutes: minutesOf(context.usage) }) } : null;
}

/**
 * `/cloud/phone`, `/cloud/phone/view` and `/cloud/phone/call` for a signed-in
 * caller (`routes.ts` checked the sign-in and the owner's block first).
 */
export async function routePhone(request: Request, path: string, env: CloudEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response | null> {
  if (path !== CLOUD_PATHS.phone && path !== CLOUD_PATHS.phoneView && path !== CLOUD_PATHS.phoneCall && path !== CLOUD_PATHS.phoneProvider && path !== CLOUD_PATHS.phoneChat) return null;
  const { access, choice } = await phoneAccess(env, userId);
  const picked = choice?.picked ?? null;
  if (path === CLOUD_PATHS.phoneProvider) {
    return request.method === "POST" ? setProviderChoice(request, env, userId) : fail("not_found", "DAEX Cloud has no such route.", 404);
  }
  // A link only names a phone the account already has, whatever the access says now (its minutes were counted).
  if (path === CLOUD_PATHS.phoneChat) {
    return request.method === "POST" ? linkPhoneChat(request, env, userId, now) : fail("not_found", "DAEX Cloud has no such route.", 404);
  }

  if (path === CLOUD_PATHS.phone && request.method === "GET") {
    if (access !== "on") return json({ access, minutes: null, phone: null } satisfies CloudPhoneState);
    const context = await phoneContext(env, userId, now);
    if (context instanceof Response) return context;
    const chat = new URL(request.url).searchParams.get("chat");
    return json({
      access,
      minutes: minutesOf(context.usage),
      phone: context.live ? summaryOfSession(context.live.session, context.live.stopNotice) : null,
      recent: recentPhonesOf(context.rows, now, choice !== null),
      abilities: context.live ? [...CLOUD_PHONE_PROVIDER_ABILITIES[context.live.where.provider]] : nextAbilities(env, picked),
      ...(context.live ? {} : abilitiesByRequest(env, picked, routesAsFree(context.account))),
      toolchains: await toolchainsOf(env, context, picked, now),
      ...(chat && CLOUD_PHONE_CHAT_ID_PATTERN.test(chat) ? { chatUse: await chatUseOf(env, userId, chat, context.rows, now) } : {}),
    } satisfies CloudPhoneState);
  }

  // Stopping your own phone is always allowed, whatever the access says now.
  // `?phoneId=`: stop only that phone. A brain cleaning up after its own build names its phone, so a phone
  // another machine started since is never stopped by mistake.
  if (path === CLOUD_PATHS.phone && request.method === "DELETE") {
    if (!anyProviderKey(env)) return json({ ok: true, stopped: false });
    const context = await phoneContext(env, userId, now);
    if (context instanceof Response) return context;
    const phoneId = context.live?.session.id ?? context.liveRowId;
    const named = new URL(request.url).searchParams.get("phoneId");
    if (!phoneId || (named && named !== phoneId)) return json({ ok: true, stopped: false });
    if (!(await stopPhone(env, userId, phoneId, now, "person"))) {
      return fail("phone_unavailable", "The DAEX Cloud iPhone isn't answering right now. Try again in a moment.", 502);
    }
    return json({ ok: true, stopped: true });
  }

  if (access !== "on") {
    // Set up, but this account isn't on the beta list: the one answer that isn't "try again".
    return anyProviderConfigured(env) && phoneAccessSetting(env) === "beta"
      ? fail("phone_not_on_account", "The DAEX Cloud iPhone isn't on this account.", 403)
      : fail("phone_unavailable", "The DAEX Cloud iPhone isn't available right now.", 503);
  }
  if (path === CLOUD_PATHS.phoneCall) {
    return request.method === "POST" ? routePhoneCall(request, env, userId, picked, now, waitUntil) : fail("not_found", "DAEX Cloud has no such route.", 404);
  }
  const starting = path === CLOUD_PATHS.phone && request.method === "POST";
  // A start is use of the free plan: one free plan per computer and per GitHub account, as a computer's start
  // settles them (`routes.ts`), only once the account may use the phone at all.
  let preloadedAccount: AccountRow | undefined;
  if (starting) {
    const account = await loadAccount(env, userId, now);
    const [computerChanged, githubChanged] = await Promise.all([
      settleFreePlanComputer(env, account, readComputerSignal(request), "use", { now, waitUntil }),
      settleFreePlanGithub(env, account, { now, waitUntil }),
    ]);
    if (!computerChanged && !githubChanged) preloadedAccount = account;
  }
  const context = await phoneContext(env, userId, now, { account: preloadedAccount });
  if (context instanceof Response) return context;
  if (starting) return startPhone(request, env, userId, now, context, picked, waitUntil);
  if (request.method !== "POST") return fail("not_found", "DAEX Cloud has no such route.", 404);

  const live = context.live;
  if (!live) return fail("phone_not_running", "Your DAEX Cloud iPhone isn't running. Start it first.", 409);
  const body = await readJson(request);
  // The view: a control link by default (the person uses the phone in the pane).
  const view = await PHONE_PROVIDERS[live.where.provider].view(env, {
    userId,
    phone: { id: live.session.id, ref: live.where.ref },
    label: context.label,
    control: body?.control !== false,
    origin: new URL(request.url).origin,
    now,
  });
  return view instanceof Response ? view : json(view satisfies CloudPhoneView);
}

/** A refusal's `error.code` (logs, PostHog). */
const refusalCode = async (answer: Response): Promise<string> =>
  (await answer.clone().json().catch(() => null) as { error?: { code?: string } } | null)?.error?.code ?? "refused";

/**
 * The route a new phone of the account's would take now, and the minutes a
 * paid plan's Revyl use has left this period (`revylLimitMicros`, never told
 * to the person; null when that limit doesn't hold: Free, a tester's pick).
 */
async function routeOfStart(
  env: CloudEnv, userId: string, context: PhoneContext, plan: ReturnType<typeof planIdOf>, picked: CloudPhoneProvider | null, free: boolean,
  drives: (provider: CloudPhoneProvider) => boolean, now: number,
  wanted: { needs: readonly CloudPhoneAbility[]; device?: CloudPhoneDevice } = { needs: [] },
): Promise<{ route: PhoneRoute; revylLeft: number | null } | Response> {
  const revylLeft = free || picked ? null : revylMinutesLeft(
    revylLimitMicros(CLOUD_PLANS[plan].priceUsd),
    await revylSpentMicros(env, userId, context.account.period_start, now),
  );
  if (revylLeft === 0) logCloud("cloud.phone_revyl_limit", { userId, plan });
  const route = routeOf(env, { picked, free, revylOpen: revylLeft !== 0 }, drives);
  if (route instanceof Response) return route;
  // What the start needs picks among the providers that can do it (`routeForNeeds`).
  const needed = routeForNeeds(env, route, { ...wanted, free, revylOpen: revylLeft !== 0, drives });
  return needed instanceof Response ? needed : { route: needed, revylLeft };
}

/**
 * `POST /cloud/phone` `{ device?, attach?, providers?, needs?, builds?, missing? }`:
 * starts the account's phone or answers its live one. `providers` lists the
 * providers the client can drive (a brain from before Revyl sends none: NoMac
 * only); `needs`, the abilities a running phone must have. A new phone's
 * provider never follows them (`routeOf`): an ability it lacks answers as
 * unavailable. `builds`: build tools the project needs (`metal`); a provider
 * found without one in the last day is left out (`routeForBuilds`), and a live
 * phone there is swapped for one that has it, once the account may have that
 * one (never stopped for a refusal). `missing` `{ phoneId, need }`: the build
 * on that phone of the account's just failed for want of `need`
 * (`recordBuildGap`).
 */
async function startPhone(request: Request, env: CloudEnv, userId: string, now: number, context: PhoneContext, picked: CloudPhoneProvider | null, waitUntil?: CloudWaitUntil): Promise<Response> {
  const plan = planIdOf(context.account);
  const body = await readJson(request);
  if (!body) return fail("bad_request", "That request could not be read.", 400);
  let device = readDevice(body.device);
  if (device === null) return fail("bad_request", `device is one of ${CLOUD_PHONE_DEVICES.join(", ")}.`, 400);
  const needs = cloudPhoneAbilitiesOf(body.needs);
  // A brain from before Revyl took launch values (no `launchValues`) refuses them on a Revyl phone itself, after the
  // phone started: for a start that needs them it can't drive Revyl, so it is told to update before any phone starts.
  const drivesAny = clientDrives(body.providers);
  const drives = needs.includes("launchEnv") && body.launchValues !== true
    ? (provider: CloudPhoneProvider) => provider !== "revyl" && drivesAny(provider)
    : drivesAny;
  const builds = cloudPhoneBuildNeedsOf(body.builds);
  const missing = body.missing && typeof body.missing === "object" && !Array.isArray(body.missing) ? body.missing as { phoneId?: unknown; need?: unknown } : null;
  if (missing && typeof missing.phoneId === "string" && missing.phoneId.length <= 200 && isCloudPhoneBuildNeed(missing.need) && body.attach !== true) {
    await recordBuildGap(env, userId, missing.phoneId, missing.need, now);
    if (!builds.includes(missing.need)) builds.push(missing.need);
  }
  const free = routesAsFree(context.account);
  const gapped = await buildGaps(env, builds, now, free ? userId : null);
  // A phone from an earlier period ran under that period's terms: it ends, and a new one starts on this period's.
  // Not for `attach` (Keep on): the allowance check ends that phone on its own schedule.
  if (context.live && startedBeforePeriod(context) && body.attach !== true) {
    // A stop the provider refused leaves that phone running: no second one beside it.
    if (!(await stopPhone(env, userId, context.live.session.id, now, "period_changed"))) {
      return fail("phone_unavailable", "Your DAEX Cloud iPhone from last period couldn't be stopped yet. Try again in a moment.", 503);
    }
    // The new phone is held to what reaches the account now, not to the stopped one's billing.
    const fresh = await phoneContext(env, userId, now);
    if (fresh instanceof Response) return fresh;
    context = { ...fresh, live: null };
  }
  let session = context.live?.session ?? null;
  let reused = Boolean(session);
  let provider: CloudPhoneProvider = context.live?.where.provider ?? "nomac";
  // `attach`: a token for the live phone only (a brain keeping it on); never a start. A client that can't
  // drive the live phone's provider (an old brain, a Revyl phone) is told it isn't running.
  if (body.attach === true && (!session || !drives(provider))) return fail("phone_not_running", "Your DAEX Cloud iPhone isn't running.", 409);
  // A plain start from that client, with such a phone live: it can't drive what it would get (an empty token).
  if (session && !drives(provider)) {
    return fail("phone_needs_update", "Your DAEX Cloud iPhone is running somewhere this version of DAEX can't drive. Update DAEX, or stop the phone first.", 409);
  }
  // A running phone keeps its provider: one that can't do what this start needs is never swapped quietly.
  const lacked = session && body.attach !== true ? cloudPhoneLacks(provider, needs) : [];
  if (lacked.length) {
    // Whether a new phone could: Free's paid-only need says so now, not after a stop.
    const next = await routeOfStart(env, userId, context, plan, picked, free, drives, now, { needs });
    if (next instanceof Response) return next;
    return fail("phone_lacks", `Your running DAEX Cloud iPhone can't ${abilityWords(lacked)}. Stop it (daex apple stop), then run the command again: a new one that can starts.`, 409);
  }
  if (session && device && session.device && session.device !== device) {
    return fail("phone_running", `Your DAEX Cloud iPhone is already running as ${session.device}. Stop it first (daex apple stop) to start an ${device}.`, 409);
  }
  // The live phone's provider can't build what this start needs (a tester's pick stays theirs): swapped for one that
  // can, but only once a start may go there; a refusal leaves the live phone as it is.
  if (session && body.attach !== true && builds.length && gapped.has(provider) && !picked) {
    const refused = (answer: Response, reason: string): Response => {
      logCloud("cloud.phone_start_refused", { userId, code: reason, builds, provider });
      captureCloudPhone(env, waitUntil, userId, { step: "refused", plan, reason }, reason, now);
      return answer;
    };
    const held = await newPhoneRefusal(env, context, now, { freeCap: false });
    if (held) return refused(held.answer, held.reason);
    const swap = await routeOfStart(env, userId, context, plan, picked, free, drives, now);
    const usable = swap instanceof Response ? swap : routeForBuilds(env, swap.route, { builds, gapped, needs, free, drives });
    if (usable instanceof Response) return refused(usable, await refusalCode(usable));
    if (!(await stopPhone(env, userId, session.id, now, "build_tool"))) {
      return fail("phone_unavailable", "Your DAEX Cloud iPhone couldn't be swapped for one that can build this app yet. Try again in a moment.", 503);
    }
    logCloud("cloud.phone_build_swap", { userId, phoneId: session.id, from: provider, builds });
    // The new phone is the same model as the one it replaces (a launch names none).
    device ??= isCloudPhoneDevice(session.device) ? session.device : undefined;
    const fresh = await phoneContext(env, userId, now);
    if (fresh instanceof Response) return fresh;
    context = { ...fresh, live: null };
    session = null;
    reused = false;
  }
  if (!session) {
    const refusal = await newPhoneRefusal(env, context, now, { freeCap: true, waitUntil });
    if (refusal) {
      logCloud("cloud.phone_start_refused", { userId, code: refusal.reason, left: context.usage.left, used: context.usage.used });
      captureCloudPhone(env, waitUntil, userId, { step: "refused", plan, reason: refusal.reason }, refusal.reason, now);
      return refusal.answer;
    }
    // What this phone may use: the credits left, then extra credits, and never more than one phone's longest.
    // A live phone its provider couldn't answer for now may still be running: a start now could add a
    // second billed phone (at another provider, or one that can do what this one needs). Ask again, or stop it.
    if (context.liveRowId) {
      logCloud("cloud.phone_start_refused", { userId, code: "phone_unreadable", phoneId: context.liveRowId });
      return fail("phone_unavailable", "Your DAEX Cloud iPhone isn't answering right now. Try again in a moment, or stop it first.", 503);
    }
    const minutes = Math.min(CLOUD_PHONE_MAX_MINUTES, allowedMinutes(context.usage));
    const planned = await routeOfStart(env, userId, context, plan, picked, free, drives, now, { needs, ...(device ? { device } : {}) });
    if (planned instanceof Response) {
      const code = await refusalCode(planned);
      logCloud("cloud.phone_start_refused", { userId, code, ...(needs.length ? { needs } : {}), ...(device ? { device } : {}) });
      captureCloudPhone(env, waitUntil, userId, { step: "refused", plan, reason: code }, code, now);
      return planned;
    }
    const { revylLeft } = planned;
    // A project's build tool one provider lacks: the route goes where it builds, or the person is told why not.
    const routed = routeForBuilds(env, planned.route, { builds, gapped, needs, free, drives });
    if (routed instanceof Response) {
      const code = await refusalCode(routed);
      logCloud("cloud.phone_start_refused", { userId, code, builds });
      captureCloudPhone(env, waitUntil, userId, { step: "refused", plan, reason: code }, code, now);
      return routed;
    }
    // One start per account at a time, across providers and machines: two starts that both saw no live phone
    // would each make one (and bill both). The other is told to try again, and then finds this phone.
    const startingElsewhere = (): Response => fail("phone_starting", "Your DAEX Cloud iPhone is starting. Try again in a moment.", 409);
    const claimed = await env.DB.prepare("update cloud_accounts set phone_start_claim = ? where user_id = ? and (phone_start_claim is null or phone_start_claim < ?)")
      .bind(now, userId, now - PHONE_START_CLAIM_MS).run();
    if ((claimed.meta?.changes ?? 0) !== 1) return startingElsewhere();
    let begun: Awaited<ReturnType<typeof startOnRoute>>;
    try {
      // Read unsure-start state and any racing live phone in one atomic batch after claiming.
      const [heldRes, anotherRes] = await env.DB.batch([
        env.DB.prepare("select phone_start_unsure, phone_start_unsure_at from cloud_accounts where user_id = ?").bind(userId),
        env.DB.prepare("select 1 from cloud_phones where user_id = ? and state = 'live' limit 1").bind(userId),
      ]);
      const held = (heldRes?.results?.[0] as Pick<AccountRow, "phone_start_unsure" | "phone_start_unsure_at"> | undefined) ?? null;
      const route = heldToUnsureStart(routed, held ?? {}, now);
      if (route instanceof Response) {
        logCloud("cloud.phone_start_refused", { userId, code: "phone_start_unsure", provider: held?.phone_start_unsure ?? null });
        return route;
      }
      // The route holds only providers that do all the needs (`routeForNeeds`); a held route (a lost start's
      // provider) may not: no billed phone starts that can't do what was asked.
      route.order = route.order.filter((provider) => cloudPhoneLacks(provider, needs).length === 0);
      if (!route.order.length) {
        logCloud("cloud.phone_start_refused", { userId, code: "phone_start_unsure", needs });
        return fail("phone_unavailable", "Your last DAEX Cloud iPhone start didn't finish answering, and that phone may still be coming up. Try again in a few minutes.", 503);
      }
      // A start that finished between this request's read and its claim: its phone is the answer next time.
      if (anotherRes?.results?.[0]) return startingElsewhere();
      begun = await startOnRoute(env, route, userId, { userId, label: context.label, device, minutes, lastPhoneId: context.lastPhoneId, now });
      // The account was deleted while the provider started it: no row comes back under the person's id,
      // and the phone stops rather than run unbilled.
      const rateMilli = context.startRateMilli;
      if (!(begun instanceof Response) && !(await savePhone(env, userId, begun.started.session, now, { free: accountRules(context.account) === "free", onlyLiveAccount: true, rateMilli }))) {
        const { provider: gone, started: { session: orphan } } = begun;
        const stopped = await PHONE_PROVIDERS[gone].stop(env, userId, orphan.id, { provider: gone, ref: orphan.ref ?? null, device: orphan.device ?? null })
          .catch((): { ok: false } => ({ ok: false }));
        // A Revyl workspace this start made after the deletion cleaned up: disconnected too.
        const forgotten = await forgetRevylAccount(env, userId).then(() => true, () => false);
        reportCloudFailure("cloud.phone_start_account_gone", { userId, phoneId: orphan.id, provider: gone, stopped: stopped.ok, forgotten }, "cloud-phone");
        // What failed is kept under the deleted account's key, due now, with the workspace it needs:
        // the minute tick disconnects and stops it until both are done (`stopPhonesDue`).
        if (!stopped.ok || !forgotten) {
          const hashed = `${CLOUD_DELETED_ACCOUNT_PREFIX}${await sha256Hex(userId)}`;
          await env.DB.batch([
            env.DB.prepare(`insert into cloud_phones (phone_id, user_id, device, state, created_at, updated_at, provider, provider_ref, stop_at)
              values (?, ?, ?, 'live', ?, ?, ?, ?, ?) on conflict(phone_id) do nothing`)
              .bind(orphan.id, hashed, orphan.device ?? null, now, now, gone, orphan.ref ?? null, now),
            env.DB.prepare("update cloud_phone_revyl set user_id = ? where user_id = ?").bind(hashed, userId),
          ]);
        }
        return fail("not_found", "This DAEX account no longer exists.", 404);
      }
    } finally {
      await env.DB.prepare("update cloud_accounts set phone_start_claim = null where user_id = ? and phone_start_claim = ?").bind(userId, now).run();
    }
    if (begun instanceof Response) return begun;
    const { started, reason } = begun;
    provider = begun.provider;
    ({ session, reused } = started);
    // A phone with no limits of its own (Revyl's): its stop_at is the limit from the start.
    if (!PHONE_PROVIDERS[provider].ownsTimeLimit) {
      // A Revyl phone also stops where the account's Revyl limit runs out.
      const limit = provider === "revyl" && revylLeft != null ? Math.min(minutes, revylLeft) : minutes;
      await env.DB.prepare("update cloud_phones set stop_at = coalesce(stop_at, ?), updated_at = ? where phone_id = ? and state = 'live'").bind(now + limit * 60_000, now, session.id).run();
    }
    logCloud("cloud.phone_started", { userId, phoneId: session.id, reused, device: session.device ?? "iphone", minutes, extra: context.usage.left === 0, provider, route: reason, ...(needs.length ? { needs } : {}), ...(builds.length ? { builds } : {}) });
    if (!reused) {
      captureCloudPhone(env, waitUntil, userId, {
        step: "started",
        plan,
        device: session.device ?? "iphone",
        minutesLeft: context.usage.left,
        extra: context.usage.left === 0,
        provider,
        route: reason,
      }, session.id, now);
    }
  }
  const drive = await PHONE_PROVIDERS[provider].startAnswer(env, session, userId, now);
  if (drive instanceof Response) return drive;
  return json({ phone: summaryOfSession(session, null), reused, token: drive.token, minutes: minutesOf(context.usage), apiBase: drive.apiBase, provider } satisfies CloudPhoneStart);
}

/**
 * `POST /cloud/phone/call`: one call to the live phone at a provider with no
 * per-phone token. Brains poll it (`wait`, a build's status), so a phone's
 * call reads the live row alone: no account load, no provider read, no write.
 * A build's own calls (`isRevylBuildAction`) belong to the account, not to a
 * phone: they run with or without one up (`routeRevylBuild`), and only the
 * ones that spend are held to what a start is held to (`buildRefusal`).
 */
async function routePhoneCall(request: Request, env: CloudEnv, userId: string, picked: CloudPhoneProvider | null, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const body = await readJson(request);
  if (!body) return fail("bad_request", "That request could not be read.", 400);
  const row = await env.DB.prepare("select phone_id, provider, provider_ref, device, ready_at from cloud_phones where user_id = ? and state = 'live' order by created_at desc limit 1")
    .bind(userId).first<Pick<PhoneRow, "phone_id" | "provider" | "provider_ref" | "device" | "ready_at">>();
  if (isRevylBuildAction(body.action)) {
    // With a Revyl phone up, its build runs as it always did; with none (or a NoMac one), only where a new phone would build first.
    const revylPhone = row && whereOfRow(row).provider === "revyl" ? row.phone_id : null;
    return routeRevylBuild(env, userId, body, now, {
      phoneId: revylPhone,
      mayBuild: revylPhone ? async () => null : () => buildRefusal(env, userId, body, picked, now, waitUntil),
      onEnded: (end, job) => captureBuildEnd(env, userId, end, job, now, waitUntil),
    });
  }
  if (!row) return fail("phone_not_running", "Your DAEX Cloud iPhone isn't running. Start it first.", 409);
  // The phone the brain holds (`phoneId`): once another one replaced it, its steps never reach the new phone.
  if (typeof body.phoneId === "string" && body.phoneId !== row.phone_id) {
    return fail("phone_not_running", "The cloud iPhone this command was using has stopped.", 409);
  }
  const where = whereOfRow(row);
  const call = PHONE_PROVIDERS[where.provider].call;
  if (!call) return fail("bad_request", "This phone takes its calls directly.", 400);
  if (row.ready_at == null) return fail("phone_starting", "Your DAEX Cloud iPhone is still starting. Try again in a moment.", 409);
  return call(env, userId, { id: row.phone_id, ref: where.ref }, body, now);
}

/**
 * A build's end in PostHog (`ade_cloud_phone` step `built`): its outcome, the
 * runner minutes it used and whether a phone was up. Once per build (its job
 * hashed into the uuid, never sent). The plan is read now (one D1 read, once
 * per build).
 */
async function captureBuildEnd(env: CloudEnv, userId: string, end: RevylBuildEnd, job: string, now: number, waitUntil?: CloudWaitUntil): Promise<void> {
  if (!env.POSTHOG_PROJECT_TOKEN?.trim()) return;
  // Read before the answer goes back (the send itself is held by `waitUntil`); a failed read never fails the call.
  const account = await env.DB.prepare("select plan, paid_plan, stripe_status from cloud_accounts where user_id = ?").bind(userId)
    .first<Pick<AccountRow, "plan" | "paid_plan" | "stripe_status">>()
    .catch((error: unknown) => {
      logCloud("cloud.phone_build_capture_failed", { message: error instanceof Error ? error.message : "unknown" });
      return null;
    });
  captureCloudPhone(env, waitUntil, userId, {
    step: "built",
    plan: account ? planIdOf(account) : "free",
    reason: end.outcome,
    billedMinutes: Math.ceil(end.seconds / 60),
    provider: "revyl",
    route: end.withPhone ? "with_phone" : "before_phone",
  }, job, now);
}

/**
 * Why a build with no Revyl phone up may not run now, or null when it may.
 * Held to what a new phone's start is held to (the pause, the credits, the
 * free-use cap, the route with the project's build tools), and run only where
 * the account's next phone would build before it starts: a route whose first
 * stop is Revyl's runners. Anywhere else (NoMac) the build runs on the phone
 * itself, so it is told `phone_builds_on_phone` and the brain starts the phone
 * to build. A failed build here costs no phone minutes and no credits; its
 * runner time counts in the paid plan's Revyl limit (`revylSpentMicros`).
 */
async function buildRefusal(env: CloudEnv, userId: string, body: Record<string, unknown>, picked: CloudPhoneProvider | null, now: number, waitUntil?: CloudWaitUntil): Promise<Response | null> {
  const context = await phoneContext(env, userId, now);
  if (context instanceof Response) return context;
  const refusal = await newPhoneRefusal(env, context, now, { freeCap: true, waitUntil });
  if (refusal) return refusal.answer;
  const free = routesAsFree(context.account);
  const drives = clientDrives(body.providers);
  const builds = cloudPhoneBuildNeedsOf(body.builds);
  const planned = await routeOfStart(env, userId, context, planIdOf(context.account), picked, free, drives, now);
  if (planned instanceof Response) return planned;
  const routed = routeForBuilds(env, planned.route, { builds, gapped: await buildGaps(env, builds, now, free ? userId : null), needs: [], free, drives });
  if (routed instanceof Response) return routed;
  if (routed.order[0] !== "revyl") return fail("phone_builds_on_phone", "This account's cloud iPhone builds on the phone itself, so a build starts the phone.", 409);
  return null;
}

/**
 * What the account's builds use (`CloudPhoneState.toolchains`): the live
 * phone's, or along the route a new phone would take, so an agent picks
 * before it spends a minute. `lacks`: build tools the provider's hosts were
 * found without in the last day (a free plan reads only its own reports).
 * Never names a provider.
 */
async function toolchainsOf(env: CloudEnv, context: PhoneContext, picked: CloudPhoneProvider | null, now: number): Promise<CloudPhoneToolchain[]> {
  const free = routesAsFree(context.account);
  const route = context.live ? { order: [context.live.where.provider] } : routeOf(env, { picked, free }, () => true);
  if (route instanceof Response) return [];
  const gaps = await Promise.all(CLOUD_PHONE_BUILD_NEEDS.map(async (need) => ({ need, gapped: await buildGaps(env, [need], now, free ? context.account.user_id : null) })));
  return route.order.map((provider) => ({
    ...PHONE_PROVIDERS[provider].toolchain(env),
    lacks: gaps.filter(({ gapped }) => gapped.has(provider)).map(({ need }) => need),
  }));
}

/** `GET /cloud/phone/viewer`: ADE's page for a phone streamed over WebRTC (Revyl's). Static; the link's `#` part names the phone. */
export const isPhoneViewerRequest = (path: string, method: string): boolean => path === CLOUD_PATHS.phoneViewer && method === "GET";
export const handlePhoneViewer = (): Response => phoneViewerPage();

/* ---- NoMac's webhook ---- */

export const isNomacWebhookRequest = (path: string, method: string): boolean => path === CLOUD_PATHS.nomacWebhook && method === "POST";

/**
 * `POST /cloud/nomac/webhook`: NoMac's signed deliveries. A phone's ready and
 * end settle its row (an end with its billed minutes and cost), for phones
 * this Worker started only; low credit alerts the owner. A delivery id is
 * counted once its work is done, so a retry of one that failed or was cut
 * does the work, and one after a success does nothing. Answers within NoMac's
 * 5 s (no slow provider call first): NoMac retries anything else.
 */
export async function handleNomacWebhook(request: Request, env: CloudEnv, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const secret = env.NOMAC_WEBHOOK_SECRET?.trim();
  if (!secret) return fail("unavailable", "The NoMac webhook isn't set up.", 503);
  // Read with a cap, never whole: an unsigned sender could otherwise make the Worker buffer any size.
  const read = await readBoundedBody(request, 256_000);
  if (!read.ok) {
    logCloud("cloud.nomac_webhook_refused", { reason: "too_large" });
    return fail("bad_request", "That delivery is too large.", 413);
  }
  const raw = read.text;
  if (!(await nomacSignatureValid(secret, request.headers.get("nomac-signature"), raw, now))) {
    logCloud("cloud.nomac_webhook_refused", {});
    return fail("unauthorized", "That signature isn't valid.", 401);
  }
  type Delivery = { id?: unknown; type?: unknown; data?: { session?: unknown } & Record<string, unknown> };
  const event = ((): Delivery | null => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? parsed as Delivery : null;
    } catch {
      return null;
    }
  })();
  if (!event) return fail("bad_request", "That delivery could not be read.", 400);
  const id = typeof event?.id === "string" && event.id ? event.id : request.headers.get("nomac-delivery");
  const type = typeof event?.type === "string" ? event.type : "";
  if (!id) return fail("bad_request", "That delivery has no id.", 400);
  // Counted only once its work is done (below): a delivery cut part way, or one that failed, is done again
  // when NoMac sends it again. Every handler below is safe to run twice.
  if (await env.DB.prepare("select 1 as hit from cloud_nomac_deliveries where id = ?").bind(id).first()) return json({ ok: true, duplicate: true });

  try {
    if (type.startsWith("phone.")) {
      const given = sessionOf(event?.data?.session);
      // The end's reason comes beside the session (`data.reason`), never in it: the row and the analytics keep it.
      const reason = type === "phone.ended" ? webhookEndReason(event.data) : null;
      const session = given && reason && !given.ended?.reason ? { ...given, ended: { ...given.ended, reason } } : given;
      const known = session ? await updatePhone(env, session, now) : null;
      if (session && known && type === "phone.ended" && !known.wasEnded) {
        const account = await env.DB.prepare("select plan, paid_plan, stripe_status from cloud_accounts where user_id = ?")
          .bind(known.userId).first<Pick<AccountRow, "plan" | "paid_plan" | "stripe_status">>();
        captureCloudPhone(env, waitUntil, known.userId, {
          step: "ended",
          plan: account ? planIdOf(account) : "free",
          device: session.device ?? "iphone",
          reason: endReasonOf(session) ?? "stopped",
          billedMinutes: Math.ceil(Number(session.cost?.billed_seconds ?? 0) / 60),
        }, session.id, now);
      }
    } else if (type.startsWith("mac.") || type.startsWith("drive.")) {
      // The DAEX Cloud Mac (`macProvider.ts`): an unknown or stale session is nothing; the tick is the backstop.
      const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
      await handleMacWebhook(env, type, data, now, waitUntil);
    } else if (type === "credit.low") {
      const day = new Date(now).toISOString().slice(0, 10);
      await sendOwnerAlert(env, {
        key: `nomac_credit_low:${day}`,
        kind: "nomac_credit_low",
        userId: null,
        subject: "DAEX Cloud: NoMac credit is low",
        reason: "NoMac's prepaid credit covers less than an hour of the phones running now. Add credit at nomac.app before every DAEX Cloud iPhone stops.",
      }, now, waitUntil);
    }
  } catch (error) {
    // Not counted, so NoMac's retry of this delivery is done rather than taken as a repeat.
    reportCloudFailure("cloud.nomac_webhook_failed", { type, message: error instanceof Error ? error.message : "unknown" });
    return fail("unavailable", "That delivery could not be saved. Send it again.", 503);
  }
  await env.DB.prepare("insert or ignore into cloud_nomac_deliveries (id, received_at) values (?, ?)").bind(id, now).run();
  return json({ ok: true });
}

/* ---- The ten-minute check (`cron.ts`) ---- */

/**
 * A live phone its provider hasn't answered for (each read in the ten-minute checks fails) is ended after this long
 * when the provider says it has no such phone (`gone`: nothing there to cut)...
 */
const GONE_END_MS = 20 * 60_000;
/**
 * ...and after this long when its reads only fail (a 5xx or a timeout): the phone may still run there, so a short
 * outage of the provider's API never ends a phone someone is using.
 */
const UNREADABLE_END_MS = 60 * 60_000;
/** A phone ended unread (`unreadable`) is asked to stop again on each check this long, until the provider answers. */
const UNREADABLE_STOP_RETRY_MS = 2 * 60 * 60_000;

type CheckedPhone = Pick<PhoneRow, "phone_id" | "user_id" | "updated_at" | "provider" | "provider_ref" | "device">;

/**
 * A live phone its provider didn't answer for in this check. Its last known time is its row's `updated_at`, which
 * moves with the provider's answers (a read, a webhook, a start, a stop, and the credit limit written after a read
 * that found it live). It ends at that time, charged the seconds known then (`phoneBilledSeconds` with that end,
 * never the running estimate toward one phone's longest):
 * - once the provider says it has no such phone (`gone`) and `GONE_END_MS` passed: end reason `unread_gone`;
 * - once `UNREADABLE_END_MS` passed with reads that only fail: a stop is asked first, and its answer, when it names
 *   the phone, is the end. Otherwise end reason `unreadable`, and the later checks ask the stop again
 *   (`retryUnreadableStops`).
 * Either way its charge stays the seconds known at that end (`EndedUnreadReason`).
 */
async function checkUnreadPhone(env: CloudEnv, row: CheckedPhone, now: number): Promise<void> {
  const unread = now - row.updated_at;
  if (unread < GONE_END_MS) return;
  const where = whereOfRow(row);
  const provider = PHONE_PROVIDERS[where.provider];
  if (await provider.gone(env, row.user_id, row.phone_id, where)) return endAtLastKnown(env, row, now, "unread_gone");
  if (unread < UNREADABLE_END_MS) return;
  const stopped = await provider.stop(env, row.user_id, row.phone_id, where).catch(() => null);
  if (stopped?.ok && stopped.after) {
    await savePhone(env, row.user_id, stopped.after.session, now);
    return;
  }
  await endAtLastKnown(env, row, now, stopped?.ok ? "unread_gone" : "unreadable");
}

async function endAtLastKnown(env: CloudEnv, row: CheckedPhone, now: number, reason: EndedUnreadReason): Promise<void> {
  const lastKnown = row.updated_at;
  // Only the row this check read: an answer that came while the provider was asked moved `updated_at`, and the next
  // check reads it again.
  const ended = await env.DB.prepare("update cloud_phones set state = 'ended', ended_at = coalesce(ended_at, ?), end_reason = coalesce(end_reason, ?), updated_at = ? where phone_id = ? and state = 'live' and updated_at = ?")
    .bind(lastKnown, reason, now, row.phone_id, lastKnown).run();
  if (!ended.meta.changes) return;
  // The ad minutes settle before the charge reads them, as at any end.
  await settlePhoneAtEnd(env as GravityEnv, row.phone_id, lastKnown);
  await env.DB.batch(phoneCreditStatements(env.DB, row.phone_id, now));
  reportCloudFailure("cloud.phone_ended_unread", { userId: row.user_id, phoneId: row.phone_id, provider: row.provider ?? "nomac", reason, unreadForMinutes: Math.round((now - lastKnown) / 60_000) }, "cloud-phone");
}

/**
 * Phones ended unread (`unreadable`) in the last `UNREADABLE_STOP_RETRY_MS`: the provider may still run one, so each
 * check asks its stop again until the provider answers (the phone stopped, or a 404: gone), then the end reason says
 * which. The charge never changes here: the person was charged the seconds known at its end, and a later answer
 * of the provider's is not read into it (DAEX pays the provider for any time past that).
 */
async function retryUnreadableStops(env: CloudEnv, now: number): Promise<void> {
  const rows = await env.DB.prepare("select phone_id, user_id, updated_at, provider, provider_ref, device from cloud_phones where state = 'ended' and end_reason = 'unreadable' and updated_at >= ? limit ?")
    .bind(now - UNREADABLE_STOP_RETRY_MS, CHECK_BATCH).all<CheckedPhone>();
  for (const row of rows.results ?? []) {
    if (isDeletedAccount(row.user_id)) continue;
    try {
      const where = whereOfRow(row);
      const stopped = await PHONE_PROVIDERS[where.provider].stop(env, row.user_id, row.phone_id, where).catch(() => null);
      if (!stopped?.ok) continue;
      await env.DB.prepare("update cloud_phones set end_reason = ? where phone_id = ? and end_reason = 'unreadable'")
        .bind(stopped.status === 404 ? "unread_gone" : "unreadable_stopped", row.phone_id).run();
      logCloud("cloud.phone_unreadable_stopped", { userId: row.user_id, phoneId: row.phone_id, status: stopped.status });
    } catch (error) {
      reportCloudFailure("cloud.phone_unreadable_stop_failed", { message: error instanceof Error ? error.message : "unknown" });
    }
  }
}

/** A deleted account's rows keep its hash for the cost report; nothing acts for it. */
const isDeletedAccount = (userId: string): boolean => userId.startsWith(CLOUD_DELETED_ACCOUNT_PREFIX);

/**
 * Every ten minutes: live phones are read from NoMac (a missed webhook can't
 * leave one counted forever) and held to what their account may use now
 * (`enforcePhoneAllowance`); each account that used its phone in the last day
 * hears the credit balance's warnings; old delivery ids are dropped.
 */
export async function runPhoneChecks(env: CloudEnv, now: number): Promise<void> {
  if (!anyProviderKey(env)) return;
  // Before the live phones, so a phone this check ends unread waits for the next one to be asked again.
  await retryUnreadableStops(env, now);
  const live = await env.DB.prepare("select phone_id, user_id, created_at, updated_at, provider, provider_ref, device from cloud_phones where state = 'live' order by updated_at limit ?")
    .bind(CHECK_BATCH).all<Pick<PhoneRow, "phone_id" | "user_id" | "created_at" | "updated_at" | "provider" | "provider_ref" | "device">>();
  for (const row of live.results ?? []) {
    if (isDeletedAccount(row.user_id)) continue;
    // A phone read in the last few minutes (a pane open, a webhook) is fresh enough.
    if (now - row.updated_at < 5 * 60_000 && now - row.created_at < LIVE_STALE_MS) continue;
    try {
      const read = await readPhone(env, row.user_id, row.phone_id, whereOfRow(row));
      if (read) await savePhone(env, row.user_id, read.session, now);
      // Its provider didn't answer for it: after a while it ends at the last time it was known (`checkUnreadPhone`).
      else await checkUnreadPhone(env, row, now);
    } catch (error) {
      reportCloudFailure("cloud.phone_check_read_failed", { message: error instanceof Error ? error.message : "unknown" });
    }
  }
  // A Revyl phone saved as ended on its stop had only an estimate then: its final time is read once more.
  const settling = await env.DB.prepare("select phone_id, user_id, created_at, updated_at, provider, provider_ref, device from cloud_phones where state = 'ended' and provider = 'revyl' and ended_at >= ? limit ?")
    .bind(now - 15 * 60_000, CHECK_BATCH).all<Pick<PhoneRow, "phone_id" | "user_id" | "created_at" | "updated_at" | "provider" | "provider_ref" | "device">>();
  for (const row of settling.results ?? []) {
    if (isDeletedAccount(row.user_id)) continue;
    try {
      const read = await readPhone(env, row.user_id, row.phone_id, whereOfRow(row));
      if (read) await savePhone(env, row.user_id, read.session, now);
    } catch (error) {
      reportCloudFailure("cloud.phone_check_read_failed", { message: error instanceof Error ? error.message : "unknown" });
    }
  }
  for (const userId of new Set((live.results ?? []).map((row) => row.user_id))) {
    if (isDeletedAccount(userId)) continue;
    try {
      await enforcePhoneAllowance(env, userId, now);
    } catch (error) {
      reportCloudFailure("cloud.phone_allowance_check_failed", { userId, message: error instanceof Error ? error.message : "unknown" });
    }
  }

  const active = await env.DB.prepare("select distinct user_id from cloud_phones where updated_at >= ? limit ?").bind(now - 24 * 60 * 60_000, CHECK_BATCH).all<{ user_id: string }>();
  for (const { user_id: userId } of active.results ?? []) {
    if (isDeletedAccount(userId)) continue;
    try {
      const account = await loadAccount(env, userId, now);
      if ((await phoneAccess(env, userId)).access !== "on") continue;
      // The phone has no minutes of its own: the balance's emails warn (an account with no computer in
      // the minute tick hears them only from here).
      const { liveUsedMilli: live } = await phoneCreditsFor(env, account, now);
      await warnHours(env, account, hoursState(account, live), live, now, hasNoFreePlan(account));
    } catch (error) {
      reportCloudFailure("cloud.phone_warning_failed", { userId, message: error instanceof Error ? error.message : "unknown" });
    }
  }

  await env.DB.prepare("delete from cloud_nomac_deliveries where received_at < ?").bind(now - DELIVERY_KEEP_MS).run();
}

/**
 * An account's deletion: its phone stops, NoMac forgets what it kept for the
 * label (saved states, replays, workspace), and it leaves the beta list. Its
 * `cloud_phones` rows are re-keyed by `accountDeletion.ts` (the cost report
 * keeps them). NoMac's billing records stay under the label (an id, never an
 * email). Throws while NoMac still saves the last phone's replay, so the
 * deletion is retried.
 */
export async function deleteAccountPhone(env: Pick<CloudEnv, "DB" | "NOMAC_API_KEY" | "REVYL_PARTNER_API_KEY" | "CLOUD_PHONE_ACCESS">, userId: string): Promise<void> {
  // Revyl first: disconnecting the workspace stops its phones and revokes its credentials. Its failure
  // never blocks NoMac's cleanup; it is thrown after, so the deletion is retried.
  let revylFailure: unknown = null;
  await forgetRevylAccount(env, userId).catch((error: unknown) => {
    revylFailure = error;
  });
  const hadPhone = await env.DB.prepare("select 1 from cloud_phones where user_id = ? and provider = 'nomac' limit 1").bind(userId).first();
  const inBeta = await env.DB.prepare("select 1 from cloud_phone_beta where user_id = ?").bind(userId).first();
  const label = phoneLabelFor(userId);
  // NoMac is skipped only for an account that could never have started a phone. One that could
  // may have a phone with no row (its start's answer was lost), so its label is always cleaned.
  if (label && (hadPhone || inBeta || phoneAccessSetting(env) === "all")) {
    // No key: a phone with a row means data at NoMac, tried again later; none means no phone could start here.
    if (env.NOMAC_API_KEY?.trim()) await forgetNomacLabel(env, label);
    else if (hadPhone) throw new Error("phone_cleanup_no_key");
  }
  // The beta row is what sends a retry to NoMac: it goes only once NoMac's cleanup is done. An owner's
  // invite still waiting for the same address (the person's email) goes with it.
  await env.DB.batch([
    env.DB.prepare("delete from cloud_phone_beta_pending where email in (select lower(trim(email)) from cloud_phone_beta where user_id = ? and email is not null)").bind(userId),
    env.DB.prepare("delete from cloud_phone_beta where user_id = ?").bind(userId),
  ]);
  if (revylFailure) throw revylFailure;
}
