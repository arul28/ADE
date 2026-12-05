/**
 * Credits: one balance for everything ADE Cloud runs.
 *
 * A credit is the old hour renamed: the plan's hours (`includedMilli`), the
 * earned ones and the extra ones keep every number, and a Medium computer
 * still uses one an hour. The ADE Cloud iPhone draws from the same balance
 * at its rate a minute, charged by the second (`phoneChargeMilli`): there is
 * no separate iPhone balance, and extra iPhone time is extra credits, on the
 * extra-hours switch.
 *
 * A phone counts in credits when its row says so (`cloud_phones.credits`,
 * migration 0059): every phone saved since does. Rows from before credits
 * (`credits = 0`) are history only and charge nothing. A phone's credits go
 * into `used_milli` as its provider settles its billed seconds
 * (`phoneCreditStatements` in `phones.ts`), so every rule that reads hours
 * (the limits, extra hours, earned hours, the period's end) counts them.
 */

import { CLOUD_PHONE_MAX_MINUTES } from "../../../desktop/src/shared/cloudPhone";
import type { PhoneRow } from "./phones";
import { liveUsedMilli, type AccountRow, type CloudEnv, type ComputerRow } from "./store";

/** What a running iPhone uses: one credit (a thousand thousandths) a minute. */
export const PHONE_CREDIT_MILLI_PER_MINUTE = 1000;

/** A credits phone's row, as the balance reads it. */
type CreditPhone = Pick<PhoneRow, "user_id" | "billed_seconds" | "ready_at" | "ended_at" | "provider" | "credited_milli" | "created_at" | "state" | "rate_milli" | "ad_saved_milli" | "ad_rate_milli">;

/** The running credits phones (the partial index on live phones keeps this a short read). */
const LIVE_CREDIT_PHONES_SQL = "select user_id, billed_seconds, ready_at, ended_at, provider, credited_milli, created_at, state, rate_milli, ad_saved_milli, ad_rate_milli from cloud_phones where state = 'live' and credits = 1";

/**
 * A phone's full rate a minute: its row's (Pricing v3 phones, `adPrice.ts`:
 * 500), or one credit for every phone before. SQL twin: `PHONE_RATE_SQL`.
 */
export const phoneRateOf = (row: Partial<Pick<PhoneRow, "rate_milli">>): number => row.rate_milli ?? PHONE_CREDIT_MILLI_PER_MINUTE;
export const PHONE_RATE_SQL = `coalesce(rate_milli, ${PHONE_CREDIT_MILLI_PER_MINUTE})`;

/** `seconds` at `rateMilli` a minute, in thousandths: by the second, a part thousandth up. */
const bySecond = (seconds: number, rateMilli: number): number => Math.ceil((seconds * rateMilli) / 60);

/**
 * A phone's charge for `seconds`: by the second at its rate (the rate is a
 * minute's), less what its ad minutes took off (Pricing v3, `adPrice.ts`),
 * never below the seconds at the lowest ad rate any was taken off at. Both
 * providers, since 2026-11-29: a phone's time was rounded up to whole minutes
 * before, and a phone charged then keeps that charge (`credited_milli` only
 * grows). SQL twin: `phoneChargeSql`.
 */
function phoneChargeMilli(seconds: number, row: Partial<Pick<PhoneRow, "rate_milli" | "ad_saved_milli" | "ad_rate_milli">>): number {
  const rate = phoneRateOf(row);
  return Math.max(0, bySecond(seconds, rate) - (row.ad_saved_milli ?? 0), bySecond(seconds, Math.min(rate, row.ad_rate_milli ?? rate)));
}

/** `phoneChargeMilli` as SQL on a `cloud_phones` row, for `seconds` (an integer SQL expression, read twice). */
export const phoneChargeSql = (seconds: string): string =>
  `max(0, ((${seconds}) * ${PHONE_RATE_SQL} + 59) / 60 - ad_saved_milli, ((${seconds}) * min(${PHONE_RATE_SQL}, coalesce(ad_rate_milli, ${PHONE_RATE_SQL})) + 59) / 60)`;

/** A phone's longest time, in seconds: a row stuck as live never charges past it. */
const PHONE_MAX_SECONDS = CLOUD_PHONE_MAX_MINUTES * 60;

/** A credits phone's row, as its charge reads it. */
type ChargedPhone = Pick<PhoneRow, "billed_seconds" | "ready_at" | "state"> & Partial<Pick<PhoneRow, "provider" | "ended_at" | "rate_milli" | "ad_saved_milli" | "ad_rate_milli">>;

/** `now` as an integer for SQL text (a clock reading, never input). */
function sqlMs(now: number): string {
  const at = Math.trunc(now);
  if (!Number.isSafeInteger(at)) throw new Error("A phone's charge needs a whole-number time.");
  return String(at);
}

/**
 * The seconds a phone's provider billed, as the charge counts them. Revyl
 * bills the second. NoMac rounds its `billed_seconds` up to whole minutes
 * (one at least, migration 0048), so a NoMac phone counts its own time from
 * ready to its end (NoMac's times, or now while it runs), whole seconds up,
 * never more than NoMac billed: a clock skew only goes the person's way. A
 * NoMac phone that never got ready counts none (the person got nothing;
 * DAEX pays NoMac's minute). SQL twin: `phoneBilledSecondsSql`.
 */
export function phoneBilledSeconds(row: ChargedPhone, now: number): number {
  if (row.provider === "revyl") return row.billed_seconds;
  if (row.ready_at == null) return 0;
  return Math.min(row.billed_seconds, Math.ceil(Math.max(0, (row.ended_at ?? now) - row.ready_at) / 1000));
}

/** `phoneBilledSeconds` as SQL on a `cloud_phones` row, at `now`. */
export const phoneBilledSecondsSql = (now: number): string =>
  `(case when provider = 'revyl' then billed_seconds when ready_at is null then 0
    else min(billed_seconds, (max(0, coalesce(ended_at, ${sqlMs(now)}) - ready_at) + 999) / 1000) end)`;

/**
 * A credits phone's seconds so far: its billed seconds (`phoneBilledSeconds`),
 * or while it runs its time so far (whole seconds, up; never past one phone's
 * longest), whichever is more. SQL twin: `phoneSecondsSql`.
 */
export function phoneSeconds(row: ChargedPhone, now: number): number {
  const running = row.state === "live" && row.ready_at != null
    ? Math.min(PHONE_MAX_SECONDS, Math.ceil(Math.max(0, now - row.ready_at) / 1000))
    : 0;
  return Math.max(phoneBilledSeconds(row, now), running);
}

const phoneSecondsSql = (now: number): string => `max(${phoneBilledSecondsSql(now)},
  case when state = 'live' and ready_at is not null then min(${PHONE_MAX_SECONDS}, (max(0, ${sqlMs(now)} - ready_at) + 999) / 1000) else 0 end)`;

/**
 * Charged seconds as the minutes a person reads, in the fields new since the
 * charge went by the second (`chatUse.minutes`): one decimal, down to the
 * tenth (never more than was charged: 87 s is 1.4), and at least 0.1 for any
 * time at all. Every minutes count the server shows for a phone comes from the
 * seconds its charge counts (`phoneSeconds`), never a count of its own.
 */
export const shownPhoneMinutes = (seconds: number): number => (seconds > 0 ? Math.max(0.1, Math.floor(seconds / 6) / 10) : 0);

/**
 * Charged seconds as whole minutes, for the fields apps already decode as
 * integers (`minutes.used`, `minutes.included`, `recent[].minutes`: the iPhone
 * app's `Minutes` is `Int`): down to the minute, at least 1 for any time at
 * all. The exact seconds go beside them (`usedSeconds`, `recent[].seconds`).
 */
export const wholePhoneMinutes = (seconds: number): number => (seconds > 0 ? Math.max(1, Math.floor(seconds / 60)) : 0);

/** A credits phone's use so far (thousandths): its seconds so far (`phoneSeconds`) at its rate. */
export function phoneCreditMilliOf(row: ChargedPhone, now: number): number {
  return phoneChargeMilli(phoneSeconds(row, now), row);
}

/**
 * Per account: what its running credits phones used that isn't in
 * `used_milli` yet (their time past `credited_milli`). Only phones of the
 * account's current period: one from before the turn was settled into that
 * period (`startFreshPeriod`). An account with a running credits phone is in
 * the map even at 0.
 */
function unsettledOf(rows: readonly CreditPhone[], accounts: readonly Pick<AccountRow, "user_id" | "period_start">[], now: number): Map<string, number> {
  const starts = new Map(accounts.map((account) => [account.user_id, account.period_start]));
  const unsettled = new Map<string, number>();
  for (const row of rows) {
    const start = starts.get(row.user_id);
    if (start == null || row.created_at < start) continue;
    unsettled.set(row.user_id, (unsettled.get(row.user_id) ?? 0) + Math.max(0, phoneCreditMilliOf(row, now) - row.credited_milli));
  }
  return unsettled;
}

/**
 * The running credits phones' unsettled use, per account: every rule that
 * reads the balance (`liveUsedMilli`) adds it, so a computer can't spend
 * credits a phone already used before its provider bills them.
 */
export async function unsettledPhoneMilliByUser(env: Pick<CloudEnv, "DB">, accounts: readonly Pick<AccountRow, "user_id" | "period_start">[], now: number): Promise<Map<string, number>> {
  if (accounts.length === 0) return new Map();
  const rows = await env.DB.prepare(`${LIVE_CREDIT_PHONES_SQL} and user_id in (select value from json_each(?))`)
    .bind(JSON.stringify(accounts.map((account) => account.user_id))).all<CreditPhone>();
  return unsettledOf(rows.results ?? [], accounts, now);
}

/**
 * The account's hours used now: `used_milli`, the computers' running
 * stretches and its running credits phones' unsettled use, all from one read
 * (`accountWithUnsettledPhones`), so a computer's or a phone's save between
 * two reads is counted once. `account` is the caller's (already loaded and
 * rolled), used only if its row is gone.
 */
export async function liveUsedWithPhones(env: Pick<CloudEnv, "DB">, account: AccountRow, now: number): Promise<number> {
  return (await accountWithUnsettledPhones(env, account.user_id, now)).liveUsedMilli ?? liveUsedMilli(account, [], now);
}

/** One account's `unsettledPhoneMilliByUser`. */
export async function unsettledPhoneMilli(env: Pick<CloudEnv, "DB">, account: Pick<AccountRow, "user_id" | "period_start">, now: number): Promise<number> {
  return (await unsettledPhoneMilliByUser(env, [account], now)).get(account.user_id) ?? 0;
}

/**
 * The account row, its computers and its running credits phones from one
 * read, and the hours used now from them (`liveUsedMilli` plus the phones'
 * unsettled use). A computer's or phone's save between separate reads would
 * count its time twice: once in `used_milli`, once as running or unsettled.
 * Null `liveUsedMilli` when the account row is gone.
 */
export async function accountWithUnsettledPhones(
  env: Pick<CloudEnv, "DB">,
  userId: string,
  now: number,
): Promise<{ account: AccountRow | null; computers: ComputerRow[]; liveUsedMilli: number | null }> {
  const [accounts, computers, phones] = await env.DB.batch([
    env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId),
    env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null").bind(userId),
    liveCreditPhonesRead(env.DB, userId),
  ]);
  const account = (accounts?.results?.[0] as AccountRow | undefined) ?? null;
  const computerRows = (computers?.results ?? []) as ComputerRow[];
  if (!account) return { account: null, computers: computerRows, liveUsedMilli: null };
  return {
    account,
    computers: computerRows,
    liveUsedMilli: liveUsedMilli(account, computerRows, now) + unsettledPhoneMilliOfRead(phones, account, now),
  };
}

/** One account's running credits phones, as a statement for the caller's own batch (read with `unsettledPhoneMilliOfRead`). */
export function liveCreditPhonesRead(db: CloudEnv["DB"], userId: string): D1PreparedStatement {
  return db.prepare(`${LIVE_CREDIT_PHONES_SQL} and user_id = ?`).bind(userId);
}

/** The account's unsettled phone use from the result of its `liveCreditPhonesRead`. */
export function unsettledPhoneMilliOfRead(read: D1Result | undefined, account: Pick<AccountRow, "user_id" | "period_start">, now: number): number {
  return unsettledOf((read?.results ?? []) as CreditPhone[], [account], now).get(account.user_id) ?? 0;
}

/** `phoneCreditMilliOf` in SQL on a credits phone's row at `now`, for the period's turn (`startFreshPeriod`). */
export const phoneCreditMilliAtSql = (now: number): string => phoneChargeSql(phoneSecondsSql(now));
