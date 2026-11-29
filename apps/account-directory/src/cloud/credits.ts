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
type CreditPhone = Pick<PhoneRow, "user_id" | "billed_seconds" | "ready_at" | "credited_milli" | "created_at" | "state" | "rate_milli" | "ad_saved_milli" | "ad_rate_milli">;

/** The running credits phones (the partial index on live phones keeps this a short read). */
const LIVE_CREDIT_PHONES_SQL = "select user_id, billed_seconds, ready_at, credited_milli, created_at, state, rate_milli, ad_saved_milli, ad_rate_milli from cloud_phones where state = 'live' and credits = 1";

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

/** `phoneChargeMilli` as SQL on a `cloud_phones` row, for `seconds` (an integer SQL expression, read twice: bind its parameters twice). */
export const phoneChargeSql = (seconds: string): string =>
  `max(0, ((${seconds}) * ${PHONE_RATE_SQL} + 59) / 60 - ad_saved_milli, ((${seconds}) * min(${PHONE_RATE_SQL}, coalesce(ad_rate_milli, ${PHONE_RATE_SQL})) + 59) / 60)`;

/** A phone's longest time, in seconds: a row stuck as live never charges past it. */
const PHONE_MAX_SECONDS = CLOUD_PHONE_MAX_MINUTES * 60;

/**
 * A credits phone's use so far (thousandths): its provider's billed seconds,
 * or while it runs its time so far (whole seconds, up; never past one phone's
 * longest), whichever is more.
 */
export function phoneCreditMilliOf(row: Pick<PhoneRow, "billed_seconds" | "ready_at" | "state"> & Partial<Pick<PhoneRow, "rate_milli" | "ad_saved_milli" | "ad_rate_milli">>, now: number): number {
  const running = row.state === "live" && row.ready_at != null
    ? Math.min(PHONE_MAX_SECONDS, Math.ceil(Math.max(0, now - row.ready_at) / 1000))
    : 0;
  return phoneChargeMilli(Math.max(row.billed_seconds, running), row);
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
export async function accountWithUnsettledPhones(env: Pick<CloudEnv, "DB">, userId: string, now: number): Promise<{ account: AccountRow | null; liveUsedMilli: number | null }> {
  const [accounts, computers, phones] = await env.DB.batch([
    env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(userId),
    env.DB.prepare("select * from cloud_computers where user_id = ? and deleted_at is null").bind(userId),
    liveCreditPhonesRead(env.DB, userId),
  ]);
  const account = (accounts?.results?.[0] as AccountRow | undefined) ?? null;
  if (!account) return { account: null, liveUsedMilli: null };
  return { account, liveUsedMilli: liveUsedMilli(account, (computers?.results ?? []) as ComputerRow[], now) + unsettledPhoneMilliOfRead(phones, account, now) };
}

/** One account's running credits phones, as a statement for the caller's own batch (read with `unsettledPhoneMilliOfRead`). */
export function liveCreditPhonesRead(db: CloudEnv["DB"], userId: string): D1PreparedStatement {
  return db.prepare(`${LIVE_CREDIT_PHONES_SQL} and user_id = ?`).bind(userId);
}

/** The account's unsettled phone use from the result of its `liveCreditPhonesRead`. */
export function unsettledPhoneMilliOfRead(read: D1Result | undefined, account: Pick<AccountRow, "user_id" | "period_start">, now: number): number {
  return unsettledOf((read?.results ?? []) as CreditPhone[], [account], now).get(account.user_id) ?? 0;
}

/**
 * SQL for one credits phone row's use so far, in thousandths, at now (bound
 * twice, `?, ?`): `phoneCreditMilliOf` in SQL, for the period's turn
 * (`startFreshPeriod`).
 */
export const PHONE_CREDIT_MILLI_AT_SQL = phoneChargeSql(`max(billed_seconds,
  case when state = 'live' and ready_at is not null then min(${PHONE_MAX_SECONDS}, (max(0, cast(? as integer) - ready_at) + 999) / 1000) else 0 end)`);
