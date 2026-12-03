import type { CloudWaitUntil } from "./analytics";
import { sendOwnerAlert } from "./blocks";
import { PHONE_CREDIT_MILLI_PER_MINUTE } from "./credits";
import { meterResetStatement } from "./freeModelsMeter";
import {
  CLOUD_FULL_PRICE_WORK,
  CLOUD_PUBLIC_PRICING_PATH,
  type CloudPublicPricing,
  type CloudAdProofAnswer,
  type CloudAdsState,
  type CloudComputerActivityReport,
  type CloudComputerPrice,
  type CloudFullPriceReason,
  type CloudFullPriceWork,
  type CloudPrice,
  type CloudPricingState,
} from "./contract";
import { PLATFORM_URL, adsCountryHas, type GravityEnv } from "./gravity";
import { CREDIT_SCALE, EXTRA_HOUR_MICROS, MAC_MILLI_PER_MINUTE, SMALL_NO_CARDS_RATE_MILLI, SMALL_SHAPE, adRateMilli, cloudSizeFor, isMeteredStatus, METERED_STATUS_SQL, utcDay, v3FullRateMilli, type V3CatalogTerms, type V3Rate } from "./plans";
import { macMode } from "./macSwitch";
import { readCloudSettings, settingChangedAt, type CloudSettings } from "./settings";
import { readConsent, sponsoredRequester, startsOnFor, yesHolds, type ConsentRow, type SponsoredRequester } from "./sponsoredConsent";
import { freeRuleCharges, smallLookUntil } from "./sponsoredSmall";
import { adTerms, gravitySwitches, pricingV3Mode, pricingV3Reaches, type PricingV3Mode, type SponsoredMode } from "./sponsoredSwitch";
import { COMPUTER_ROW, isPendingId, loadAccount, logCloud, reportCloudFailure, restartStretchAtStatements, shownPlanIdOf, statusGuard, type AccountRow, type ComputerRow } from "./store";

/**
 * Pricing v3: the ad price (`docs/features/ade-cloud/README.md`, "Plans,
 * credits and sizes"). Account-wide, so the server decides it: for every
 * minute of every cloud computer and cloud iPhone, the full price or the ad
 * price. Behind the `pricing_v3` setting (`sponsoredSwitch.ts`); at `off`
 * nothing here writes, and every answer is today's.
 *
 * A computer has the ad price for a minute when all hold:
 * 1. ads are on for the account (a yes that held where the proof came from,
 *    and the notice seen), or the proof came from an DAEX Free Models chat,
 *    whose ad shows with ads off;
 * 2. a proof for that computer is younger than `ad_window_minutes`: a person
 *    sent a message in one of its chats (`POST /cloud/sponsored/sent`),
 *    pressed Start, Wake or Try again on it (`POST /cloud/sponsored/started`),
 *    or a finished reply asked for an ad (`POST /cloud/sponsored/ad`, whatever
 *    Gravity answered). A proof counts only from a country with ads, from the
 *    account that pays for the computer, once per (account, chat, turn);
 * 3. its brain reports no full-price work while it is awake (an agent CLI
 *    session, an automation), and no outside agent sent it a message through
 *    the account server whose turn may still run (`noteActivityReport`).
 *
 * The rate lives on the computer row (`multiplier_milli`) and the meter's
 * stretches charge it, as a resize does: this module is the one writer that
 * moves a computer between its full and ad rate. A proof or a report moves it
 * at once; the minute tick moves it back at the exact end of its window
 * (`restartStretchAtStatements`), so no minute is charged twice or lost. The
 * cloud iPhone, which bills by its provider's minutes, keeps the credits its
 * ad minutes took off on its row (`ad_saved_milli`).
 */

/** A row of `cloud_ad_targets` (migration 0073). */
export type AdTargetRow = {
  target: string;
  user_id: string;
  proof_at: number | null;
  fm_proof_at: number | null;
  unverified_at: number | null;
  full_work: string | null;
  full_work_at: number | null;
  /** An outside agent sent one of its chats a message through the account server (`chatMessages.ts`), or made it. */
  outside_at: number | null;
  /** The brain's first report with an agent running after that message (its turn began); its next report with no agent and no full-price work ends the hold. */
  outside_busy_at: number | null;
};

/** What the rules read for one account, read once. */
export type AdContext = {
  /** Pricing v3 reaches the account. */
  v3: boolean;
  /** The ad switch (`gravity_ads`) reaches the account: ads can exist. */
  adsReach: boolean;
  /** Free's Small rule may charge it (`freeRuleCharges`). */
  freeRule: boolean;
  /**
   * A counted proof holds the price with ads: no no on record. Which requests
   * count one (a yes with the notice seen, or no answer yet where ads start
   * on: `adsOnHere`) is checked where the proof comes from.
   */
  adsOn: boolean;
  discountPct: number;
  windowMs: number;
  /** When `ad_window_minutes` last changed: a window that ends before it ends there, never earlier (no charge back in time). */
  windowChangedAt: number;
  /**
   * Free's Small only: until when the account's last US look from an older
   * app keeps it free, as before Pricing v3 (`smallLookUntil`); null when none.
   * An older app sends no "sent" proof, so without this its Small would cost
   * more than today in the minutes before each first reply.
   */
  smallLookUntil: number | null;
};

const phoneTarget = (phoneId: string): string => `phone:${phoneId}`;

/* ---- The rates ---- */

/**
 * A computer's two rates, thousandths of a Medium-hour an hour. The one hook
 * every kind of computer goes through: Small on Free is 500 at the full price
 * and free with ads while the ad switch reaches the account (switch off:
 * free, as before Pricing v3); Small on a paid plan is free either way; the
 * other sizes are their v3 full rate and that less the discount. A shape the
 * catalog doesn't know keeps its row's rate at both prices.
 */
export function computerRatesMilli(computer: Pick<ComputerRow, "type" | "cpu" | "memory_gb" | "multiplier_milli" | "ad_full_milli">, ctx: Pick<AdContext, "adsReach" | "freeRule" | "discountPct">): V3Rate {
  const size = cloudSizeFor(computer.type, computer.cpu, computer.memory_gb);
  if (!size) {
    const full = computer.ad_full_milli ?? computer.multiplier_milli;
    return { fullMilli: full, adMilli: full };
  }
  // A Mac (`macProvider.ts`): 5 credits a minute full, that less the discount with ads, each a minute's
  // whole shown credit (as `pricingV3Rates`' `mac`); its row carries it an hour.
  if (size.type === "mac") return { fullMilli: MAC_MILLI_PER_MINUTE * 60, adMilli: adRateMilli(MAC_MILLI_PER_MINUTE, ctx.discountPct) * 60 };
  if (size.tier === "small") return ctx.freeRule && ctx.adsReach ? { fullMilli: SMALL_NO_CARDS_RATE_MILLI, adMilli: 0 } : { fullMilli: 0, adMilli: 0 };
  const full = v3FullRateMilli(size.multiplierMilli);
  return { fullMilli: full, adMilli: adRateMilli(full, ctx.discountPct) };
}

/** Small's full rate an hour under `ctx` (500 on Free while the ad switch reaches it, else 0): the catalog's, and the website's. */
const smallFullMilli = (ctx: Pick<AdContext, "adsReach" | "freeRule" | "discountPct">): number =>
  computerRatesMilli({ type: "default", cpu: SMALL_SHAPE.cpu, memory_gb: SMALL_SHAPE.memoryGb, multiplier_milli: 0, ad_full_milli: null }, ctx).fullMilli;

/**
 * The iPhone's two rates a minute: its row's `rate_milli` (set at its start
 * under Pricing v3) and that less the discount. A phone started before (null)
 * keeps the rate it bills, 1,000, with no ad price, until it ends.
 */
export function phoneRatesMilli(rateMilli: number | null, discountPct: number): V3Rate {
  if (rateMilli == null) return { fullMilli: PHONE_CREDIT_MILLI_PER_MINUTE, adMilli: PHONE_CREDIT_MILLI_PER_MINUTE };
  return { fullMilli: rateMilli, adMilli: adRateMilli(rateMilli, discountPct) };
}

/* ---- The decision ---- */

/** The full-price work a brain reported, as stored: known kinds only, each once. */
export function readFullPriceWork(value: unknown): CloudFullPriceWork[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return CLOUD_FULL_PRICE_WORK.filter((kind) => list.includes(kind));
}

/** An outside agent's message holds the full price at most this long with no report that ends its turn (a brain that never sent one). */
const OUTSIDE_AGENT_HOLD_MS = 6 * 60 * 60_000;
/** An outside agent's message whose turn never began (no report with an agent running since) holds the full price this long. */
export const OUTSIDE_AGENT_NO_TURN_MS = 30 * 60_000;

export type PriceDecision = { now: "ad" | "full"; reason: CloudFullPriceReason | null; adUntil: number | null };

type DecisionTarget = Pick<AdTargetRow, "proof_at" | "fm_proof_at" | "unverified_at" | "full_work" | "outside_at" | "outside_busy_at">;

/** Pure: an outside agent's message still holds the full price (its turn runs, or may yet begin). */
const outsideHolds = (target: DecisionTarget | null, now: number): boolean =>
  target?.outside_at != null && now - target.outside_at < OUTSIDE_AGENT_HOLD_MS && (target.outside_busy_at != null || now - target.outside_at < OUTSIDE_AGENT_NO_TURN_MS);

/**
 * Pure: the newest proof that counts under `ctx` (ads on: any; ads off: only
 * a free-model chat's), and when its window ends (or, for Free's Small under
 * an older app, its look), or nulls with none.
 */
function adWindow(target: DecisionTarget | null, ctx: AdContext, smallLook: boolean): { proof: number | null; until: number | null } {
  const ads = ctx.adsOn && ctx.adsReach;
  const proof = Math.max(ads ? target?.proof_at ?? -Infinity : -Infinity, target?.fm_proof_at ?? -Infinity);
  const until = Math.max(Number.isFinite(proof) ? proof + ctx.windowMs : -Infinity, smallLook && ads ? ctx.smallLookUntil ?? -Infinity : -Infinity);
  return { proof: Number.isFinite(proof) ? proof : null, until: Number.isFinite(until) ? until : null };
}

/**
 * Pure: the price of one computer or phone at `now`. `awakeSince`: non-null
 * while the computer is awake, when its brain's reports count (null: a phone,
 * or a resting computer).
 */
export function decidePrice(
  target: DecisionTarget | null,
  ctx: AdContext,
  awakeSince: number | null,
  now: number,
  { smallLook = false }: { smallLook?: boolean } = {},
): PriceDecision {
  const { proof, until } = adWindow(target, ctx, smallLook);
  const live = until != null && until > now;
  // Ads off and no Free Models chat holding it: nothing else matters.
  if (!live && !(ctx.adsOn && ctx.adsReach)) return { now: "full", reason: "ads_off", adUntil: null };
  // The brain's last report, while the computer is awake: it reports again after every wake, and the
  // computer's sleep clears it (`statusChangeStatements`). Not the stretch, which every rate move restarts.
  const work = awakeSince != null ? readFullPriceWork(target?.full_work ?? null) : [];
  if (work.length) return { now: "full", reason: work[0]!, adUntil: null };
  // An outside agent's message (or computer) through the account server: until the brain's report with no
  // agent after the turn it began, whatever order other reports came in (`noteActivityReport`).
  if (awakeSince != null && outsideHolds(target, now)) return { now: "full", reason: "outside_agent", adUntil: null };
  if (live) return { now: "ad", reason: null, adUntil: until };
  const unverified = target?.unverified_at != null && target.unverified_at >= (proof ?? 0) && target.unverified_at + ctx.windowMs > now;
  return { now: "full", reason: unverified ? "unverified" : "not_in_use", adUntil: null };
}

/**
 * Pure: where a move from the ad price back to the full price starts. At the
 * end of the window when that is why (never before the window setting last
 * changed, nor before the stretch began); now for any other reason.
 */
export function fullPriceEdge(previousAdUntil: number | null, ctx: Pick<AdContext, "windowChangedAt">, awakeSince: number, now: number): number {
  if (previousAdUntil == null) return now;
  return Math.min(now, Math.max(previousAdUntil, ctx.windowChangedAt, awakeSince));
}

/* ---- Reading what the rules need ---- */

export type PricingSwitches = { mode: PricingV3Mode; adsMode: SponsoredMode; discountPct: number; windowMs: number; windowChangedAt: number };

export async function pricingSwitches(env: GravityEnv, settings?: CloudSettings): Promise<PricingSwitches> {
  const read = settings ?? (await readCloudSettings(env));
  const [mode, ads, changed] = await Promise.all([pricingV3Mode(env, read), gravitySwitches(env, read), settingChangedAt(env, "ad_window_minutes")]);
  const terms = adTerms(read);
  return { mode, adsMode: ads.mode, discountPct: terms.discountPct, windowMs: terms.windowMinutes * 60_000, windowChangedAt: changed ?? 0 };
}

/** The tester list for these accounts: one read. */
async function testersAmong(env: GravityEnv, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await env.DB.prepare("select user_id from cloud_sponsored_testers where user_id in (select value from json_each(?))")
    .bind(JSON.stringify(userIds)).all<{ user_id: string }>();
  return new Set((rows.results ?? []).map((row) => row.user_id));
}

const reaches = (mode: string, tester: boolean): boolean => mode === "all" || (mode === "testers" && tester);

/**
 * Whether a yes counts as ads on: the notice seen. On Free a yes
 * given before Pricing v3 (to the Free plan's own ads question or notice)
 * counts as seen, so an older app on Free keeps its ads. Where the proof came
 * from was checked when it came.
 */
export const adsOnOf = (consent: Pick<ConsentRow, "consent" | "notice_seen_at"> | null, account: Pick<AccountRow, "plan" | "paid_plan">): boolean =>
  consent?.consent === "granted" && (consent.notice_seen_at != null || shownPlanIdOf(account) === "free");

/**
 * Where ads start on (`startsOnFor`) the person is told, not asked. Only a no
 * on record keeps them off, even one run out (that person is asked again,
 * never told).
 */
export const toldHere = (env: GravityEnv, consent: Pick<ConsentRow, "consent"> | null, who: SponsoredRequester): boolean =>
  consent?.consent !== "declined" && startsOnFor(env, who);

/**
 * Before a reply's ad request delivered the notice (`ad_notice_shown_at`), an
 * account told where ads start on has the price with ads from its first
 * message, but its proofs count only this long from its first counted one: an
 * app that never asks for an ad can't keep it.
 */
export const UNANSWERED_PROOF_MS = 24 * 60 * 60_000;

/**
 * Whether ads are on for this request: its proof counts, and the account read
 * says so. A yes that holds here with the notice seen (`adsOnOf`), or, from an
 * app that sends `X-ADE-Pricing: 3` where ads start on with no no
 * (`toldHere`), on every plan: once the notice was delivered, or for
 * `UNANSWERED_PROOF_MS` from the first counted proof before that. An older app
 * keeps `adsOnOf` alone. `consent` is read after this request's Global
 * Privacy Control (`honorGpc`).
 */
export const adsOnHere = (env: GravityEnv, consent: ConsentRow | null, account: AccountRow, who: SponsoredRequester, knowsV3: boolean, now: number): boolean =>
  (yesHolds(env, consent, who) && adsOnOf(consent, account))
  || (knowsV3 && toldHere(env, consent, who)
    && (account.ad_notice_shown_at != null || account.ad_first_proof_at == null || now < account.ad_first_proof_at + UNANSWERED_PROOF_MS));

/** A reply's ad request delivered the notice to an account told where ads start on (`gravity.ts` `handleAd`): ads show from the next reply. */
export async function markNoticeShown(env: GravityEnv, userId: string, now: number): Promise<void> {
  await env.DB.prepare("update cloud_accounts set ad_notice_shown_at = coalesce(ad_notice_shown_at, ?), updated_at = ? where user_id = ?").bind(now, now, userId).run();
}

type ContextConsent = Pick<ConsentRow, "consent" | "notice_seen_at" | "looked_at">;

function contextOf(switches: PricingSwitches, account: AccountRow, tester: boolean, consent: ContextConsent | null): AdContext {
  return {
    v3: reaches(switches.mode, tester),
    adsReach: reaches(switches.adsMode, tester),
    freeRule: freeRuleCharges(account),
    adsOn: consent?.consent !== "declined",
    discountPct: switches.discountPct,
    windowMs: switches.windowMs,
    windowChangedAt: switches.windowChangedAt,
    smallLookUntil: freeRuleCharges(account) ? smallLookUntil(consent) : null,
  };
}

/** Whether a computer is Free's Small that charges (500 full, free with ads): the older apps' look keeps it free. */
const isChargedSmall = (rates: V3Rate): boolean => rates.adMilli === 0 && rates.fullMilli > 0;

/** One account's `AdContext`. */
export async function adContextFor(env: GravityEnv, account: AccountRow, switches?: PricingSwitches): Promise<{ ctx: AdContext; consent: ConsentRow | null }> {
  const read = switches ?? (await pricingSwitches(env));
  const [testers, consent] = await Promise.all([testersAmong(env, [account.user_id]), readConsent(env, account.user_id)]);
  return { ctx: contextOf(read, account, testers.has(account.user_id), consent), consent };
}

async function targetsOf(env: GravityEnv, targets: readonly string[]): Promise<Map<string, AdTargetRow>> {
  if (targets.length === 0) return new Map();
  const rows = await env.DB.prepare("select target, user_id, proof_at, fm_proof_at, unverified_at, full_work, full_work_at, outside_at, outside_busy_at from cloud_ad_targets where target in (select value from json_each(?))")
    .bind(JSON.stringify(targets)).all<AdTargetRow>();
  return new Map((rows.results ?? []).map((row) => [row.target, row]));
}

/* ---- Moving a computer between its rates ---- */

/**
 * The rate a computer runs at outside Pricing v3: its size's own; Small by
 * today's Free rule (`sponsoredSmall.ts` `smallRule`: free off Free, while the
 * ad switch doesn't reach the account, or with a recent US look), so leaving
 * Pricing v3 never charges a minute that rule keeps free.
 */
function v2RateMilli(computer: ComputerRow, ctx: AdContext, now: number): number {
  const size = cloudSizeFor(computer.type, computer.cpu, computer.memory_gb);
  if (!size) return computer.ad_full_milli ?? computer.multiplier_milli;
  if (size.tier !== "small") return size.multiplierMilli;
  const free = !ctx.freeRule || !ctx.adsReach || (ctx.smallLookUntil != null && ctx.smallLookUntil >= now);
  return free ? 0 : SMALL_NO_CARDS_RATE_MILLI;
}

/**
 * The statements that put a computer on `rate` (with `adFull`, its full rate
 * while at the ad price, or null), its stretch so far charged at the rate it
 * ran at up to `edge`. The new rate first, held to the row as read; then the
 * stretch restarts, so a race leaves the row on its old rate, charged once.
 * Empty when it is already there.
 */
export function rateMoveStatements(env: GravityEnv, computer: ComputerRow, rate: number, adFull: number | null, edge: number, proofsRead?: Pick<AdTargetRow, "proof_at" | "fm_proof_at"> | null): D1PreparedStatement[] {
  if (computer.multiplier_milli === rate && (computer.ad_full_milli ?? null) === adFull) return [];
  const guard = statusGuard(computer);
  // `proofsRead`: a move off the ad price holds only while no newer proof came in since they were read
  // (a proof landing between the tick's read and its write keeps the ad price).
  const noNewProof = proofsRead === undefined ? "" : " and not exists (select 1 from cloud_ad_targets where target = ? and (coalesce(proof_at, 0) > ? or coalesce(fm_proof_at, 0) > ?))";
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`update cloud_computers set multiplier_milli = ?, ad_full_milli = ? where instance_id = ? and multiplier_milli = ? and ad_full_milli is ? and ${guard.sql}${noNewProof}`)
      .bind(rate, adFull, computer.instance_id, computer.multiplier_milli, computer.ad_full_milli ?? null, ...guard.binds,
        ...(proofsRead === undefined ? [] : [computer.instance_id, proofsRead?.proof_at ?? 0, proofsRead?.fm_proof_at ?? 0])),
  ];
  const running = computer.awake_since != null && isMeteredStatus(computer.status);
  if (running) statements.push(...restartStretchAtStatements(env, computer, Math.max(computer.awake_since!, edge)));
  computer.multiplier_milli = rate;
  computer.ad_full_milli = adFull;
  return statements;
}

/**
 * Pure-ish: the move one computer needs now under `ctx`, given its target
 * row. Outside Pricing v3 a computer on an ad rate (or on a v3 full rate that
 * differs from its size's) goes back to its size's own rate.
 */
export function computerPriceStatements(env: GravityEnv, computer: ComputerRow, target: AdTargetRow | null, ctx: AdContext, now: number): D1PreparedStatement[] {
  const rates = computerRatesMilli(computer, ctx);
  // A first message the create kept and hasn't counted yet holds as the read shows it (`withStoredFirstProof`).
  const proofs = withStoredFirstProof(target, computer);
  // Off the ad price: from the end of its window when that ended (whatever the reason now: no use,
  // ads off after a free-model chat's window, the switch), else now (work begun, ads turned off).
  const offAd = (rate: number) => {
    const until = adWindow(proofs, ctx, isChargedSmall(rates)).until;
    const edge = computer.awake_since != null && until != null && until <= now ? fullPriceEdge(until, ctx, computer.awake_since, now) : now;
    return rateMoveStatements(env, computer, rate, null, edge, target);
  };
  if (!ctx.v3) {
    const size = cloudSizeFor(computer.type, computer.cpu, computer.memory_gb);
    const v3Full = size && size.tier !== "small" && computer.multiplier_milli === v3FullRateMilli(size.multiplierMilli) && computer.multiplier_milli !== size.multiplierMilli;
    if (computer.ad_full_milli == null && !v3Full) return [];
    return computer.ad_full_milli != null ? offAd(v2RateMilli(computer, ctx, now)) : rateMoveStatements(env, computer, v2RateMilli(computer, ctx, now), null, now);
  }
  const decision = decidePrice(proofs, ctx, computer.awake_since, now, { smallLook: isChargedSmall(rates) });
  if (decision.now === "ad") return rateMoveStatements(env, computer, rates.adMilli, rates.fullMilli, now);
  const work = decision.reason === "cli_session" || decision.reason === "automation" || decision.reason === "outside_agent";
  return computer.ad_full_milli != null && !work ? offAd(rates.fullMilli) : rateMoveStatements(env, computer, rates.fullMilli, null, now);
}

/**
 * Puts every computer of the account on the rate its price says now (a
 * consent change, a proof, a report). Never fails the caller.
 */
export async function syncAccountPrices(env: GravityEnv, account: AccountRow, now: number, { instanceIds }: { instanceIds?: readonly string[] } = {}): Promise<number> {
  try {
    const { ctx } = await adContextFor(env, account);
    const rows = await env.DB.prepare(`select ${COMPUTER_ROW} from cloud_computers where user_id = ? and deleted_at is null`).bind(account.user_id).all<ComputerRow>();
    const computers = (rows.results ?? []).filter((computer) => !instanceIds || instanceIds.includes(computer.instance_id));
    if (!ctx.v3 && !computers.some((computer) => computer.ad_full_milli != null)) return 0;
    const targets = await targetsOf(env, computers.map((computer) => computer.instance_id));
    const statements = computers.flatMap((computer) => computerPriceStatements(env, computer, targets.get(computer.instance_id) ?? null, ctx, now));
    if (statements.length) await env.DB.batch(statements);
    const phones = ctx.v3 ? await syncPhonePrices(env, [account.user_id], new Map([[account.user_id, ctx]]), now) : 0;
    return statements.length + phones;
  } catch (error) {
    reportCloudFailure("cloud.ad_price.sync_failed", { userId: account.user_id, message: error instanceof Error ? error.message : "unknown" });
    return 0;
  }
}

/**
 * The minute tick: the computers it read (`cron.ts`), each running one put on
 * the rate its price says now; a window that ended moves back at its exact
 * end. At `off`, only a computer still on an ad rate (or a v3 full rate) goes
 * back, so the read is the tick's own and nothing else runs.
 */
export async function syncAdPricesInTick(env: GravityEnv, tickRows: ComputerRow[], now: number): Promise<void> {
  try {
    const switches = await pricingSwitches(env);
    // A new computer whose create died before its first message counted (and nobody asked again): it counts now.
    const unproved = switches.mode === "off" ? [] : tickRows.filter((computer) => computer.ad_first_proof != null && !isPendingId(computer.instance_id));
    if (unproved.length) {
      const accounts = await env.DB.prepare("select * from cloud_accounts where user_id in (select value from json_each(?))")
        .bind(JSON.stringify([...new Set(unproved.map((computer) => computer.user_id))])).all<AccountRow>();
      const byUser = new Map((accounts.results ?? []).map((account) => [account.user_id, account]));
      for (const computer of unproved) {
        const account = byUser.get(computer.user_id);
        if (account) await countStoredFirstProof(env, account, computer, now);
      }
    }
    // The rows as the tick's own status changes left them: a computer it just woke is awake now.
    const computers = switches.mode === "off" || tickRows.length === 0 ? tickRows
      : (await env.DB.prepare(`select ${COMPUTER_ROW} from cloud_computers where deleted_at is null and instance_id in (select value from json_each(?))`)
        .bind(JSON.stringify(tickRows.map((computer) => computer.instance_id))).all<ComputerRow>()).results ?? [];
    const running = computers.filter((computer) => computer.awake_since != null && isMeteredStatus(computer.status));
    const candidates = switches.mode === "off"
      ? computers.filter((computer) => computer.ad_full_milli != null || isV3OnlyRate(computer))
      : [...new Set([...running, ...computers.filter((computer) => computer.ad_full_milli != null)])];
    const userIds = [...new Set(candidates.map((computer) => computer.user_id))];
    const ctxs = await contextsFor(env, switches, userIds);
    const targets = await targetsOf(env, candidates.map((computer) => computer.instance_id));
    // A proof just counted may have moved its computer too: the rest of the tick reads it as written.
    const moved: string[] = unproved.map((computer) => computer.instance_id);
    const statements = candidates.flatMap((computer) => {
      const ctx = ctxs.get(computer.user_id);
      const move = ctx ? computerPriceStatements(env, computer, targets.get(computer.instance_id) ?? null, ctx, now) : [];
      if (move.length) moved.push(computer.instance_id);
      return move;
    });
    if (statements.length) await env.DB.batch(statements);
    if (moved.length === 0) return;
    // The rest of the tick (the settle, the zero stop, the daily settle) reads the rows it passed in:
    // each moved one gets its rate and stretch as written (a guarded move a race refused keeps the old).
    const fresh = await env.DB.prepare("select instance_id, multiplier_milli, ad_full_milli, awake_since from cloud_computers where instance_id in (select value from json_each(?))")
      .bind(JSON.stringify(moved)).all<Pick<ComputerRow, "instance_id" | "multiplier_milli" | "ad_full_milli" | "awake_since">>();
    const byId = new Map((fresh.results ?? []).map((row) => [row.instance_id, row]));
    for (const row of tickRows) {
      const written = byId.get(row.instance_id);
      if (written) Object.assign(row, { multiplier_milli: written.multiplier_milli, ad_full_milli: written.ad_full_milli, awake_since: written.awake_since });
    }
  } catch (error) {
    reportCloudFailure("cloud.ad_price.tick_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * The minute tick's cloud iPhones (`cron.ts`, whatever the computers' part
 * does): each live one on its price now. At `off`, a phone's running ad
 * minutes stop (the minute begun at its last move is in already), so turning
 * Pricing v3 back on never counts the time between: one write that matches
 * nothing after.
 */
export async function syncPhonePricesInTick(env: GravityEnv, now: number): Promise<void> {
  try {
    const switches = await pricingSwitches(env);
    if (switches.mode !== "off") await syncPhonePrices(env, null, null, now, switches);
    else await env.DB.prepare("update cloud_phones set ad_paid_until = max(coalesce(ad_paid_until, 0), ad_mark_at), ad_mark_at = null where ad_mark_at is not null").run();
  } catch (error) {
    reportCloudFailure("cloud.ad_price.phone_tick_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

const isV3OnlyRate = (computer: ComputerRow): boolean => {
  const size = cloudSizeFor(computer.type, computer.cpu, computer.memory_gb);
  return Boolean(size && size.tier !== "small" && computer.multiplier_milli !== size.multiplierMilli && computer.multiplier_milli === v3FullRateMilli(size.multiplierMilli));
};

async function contextsFor(env: GravityEnv, switches: PricingSwitches, userIds: readonly string[]): Promise<Map<string, AdContext>> {
  if (userIds.length === 0) return new Map();
  const json = JSON.stringify(userIds);
  const [accounts, consents, testers] = await Promise.all([
    env.DB.prepare("select * from cloud_accounts where user_id in (select value from json_each(?))").bind(json).all<AccountRow>(),
    env.DB.prepare("select user_id, consent, notice_seen_at, looked_at from cloud_sponsored_consent where user_id in (select value from json_each(?))").bind(json).all<{ user_id: string; consent: ConsentRow["consent"]; notice_seen_at: number | null; looked_at: number | null }>(),
    testersAmong(env, userIds),
  ]);
  const consentBy = new Map((consents.results ?? []).map((row) => [row.user_id, row]));
  return new Map((accounts.results ?? []).map((account) => [account.user_id, contextOf(switches, account, testers.has(account.user_id), consentBy.get(account.user_id) ?? null)]));
}

/* ---- The cloud iPhone ---- */

type PhonePriceRow = { phone_id: string; user_id: string; rate_milli: number | null; ad_mark_at: number | null; ad_paid_until: number | null };

/** One phone's move: credits its ad minutes take off (at `adMilli` a minute), its new mark, and where its minutes taken off end. */
type PhoneMove = { addMilli: number; adMilli: number; markAt: number | null; paidUntil: number };

const PHONE_PRICE_COLUMNS = "phone_id, user_id, rate_milli, ad_mark_at, ad_paid_until";

/**
 * A phone's move, written only over the mark and end it was read with (a
 * move raced by another writes nothing). `ad_paid_until` only grows, and
 * `ad_rate_milli` keeps the lowest ad rate a minute was taken off at: the
 * floor of its charge (`credits.ts`).
 */
const phoneMoveStatement = (env: GravityEnv, phone: PhonePriceRow, move: PhoneMove, live: boolean): D1PreparedStatement =>
  env.DB.prepare(`update cloud_phones set ad_saved_milli = ad_saved_milli + ?, ad_mark_at = ?, ad_paid_until = max(coalesce(ad_paid_until, 0), ?),
      ad_rate_milli = case when ? > 0 then min(coalesce(ad_rate_milli, ?), ?) else ad_rate_milli end
    where phone_id = ? and ad_mark_at is ? and ad_paid_until is ?${live ? " and state = 'live'" : ""}`)
    .bind(move.addMilli, move.markAt, move.paidUntil, move.addMilli, move.adMilli, move.adMilli, phone.phone_id, phone.ad_mark_at, phone.ad_paid_until);

/**
 * The live v3 phones (`rate_milli` set) of these accounts (null: all), each
 * on its price now. Only a ready one: a phone bills from `ready_at`, so one
 * still starting takes no minute off (and gets no mark, so its end and the
 * switch's off change nothing). Ad minutes go into `ad_saved_milli` a whole minute at a
 * time from `ad_mark_at`; a window that ended stops them at its end. One
 * write per phone that moved.
 */
async function syncPhonePrices(env: GravityEnv, userIds: readonly string[] | null, known: Map<string, AdContext> | null, now: number, switches?: PricingSwitches): Promise<number> {
  const rows = await env.DB.prepare(`select ${PHONE_PRICE_COLUMNS} from cloud_phones where state = 'live' and credits = 1 and rate_milli is not null and ready_at is not null${userIds ? " and user_id in (select value from json_each(?))" : ""}`)
    .bind(...(userIds ? [JSON.stringify(userIds)] : [])).all<PhonePriceRow>();
  const phones = rows.results ?? [];
  if (phones.length === 0) return 0;
  const ctxs = known ?? (await contextsFor(env, switches ?? (await pricingSwitches(env)), [...new Set(phones.map((phone) => phone.user_id))]));
  const targets = await targetsOf(env, phones.map((phone) => phoneTarget(phone.phone_id)));
  const statements: D1PreparedStatement[] = [];
  for (const phone of phones) {
    const ctx = ctxs.get(phone.user_id);
    if (!ctx) continue;
    const move = phoneMoveAt(phone, targets.get(phoneTarget(phone.phone_id)) ?? null, ctx, now);
    if (!move) continue;
    statements.push(phoneMoveStatement(env, phone, move, true));
  }
  if (statements.length) await env.DB.batch(statements);
  return statements.length;
}

/**
 * Pure: `phoneAdMove` for one phone on the price it has at `at`. Pricing v3
 * no longer reaching it: the mark clears with nothing more (the minute begun
 * at the last move is in already; after it, the full price).
 */
function phoneMoveAt(phone: PhonePriceRow, target: AdTargetRow | null, ctx: AdContext, at: number): PhoneMove | null {
  if (!ctx.v3) return phone.ad_mark_at == null ? null : { addMilli: 0, adMilli: 0, markAt: null, paidUntil: phone.ad_mark_at };
  const decision = decidePrice(target, ctx, null, at);
  return phoneAdMove(phone, decision, phoneRatesMilli(phone.rate_milli, ctx.discountPct), adWindow(target, ctx, false).until, ctx, at);
}

/**
 * A phone that ended (`phones.ts`, before its final charge, which never
 * shrinks after): the minutes it began at the ad price since its last move go
 * in, up to its end, and its mark clears. Pricing v3 off since: up to the
 * mark only. Nothing without a mark. Never fails the caller.
 */
export async function settlePhoneAtEnd(env: GravityEnv, phoneId: string, endedAt: number): Promise<void> {
  try {
    const phone = await env.DB.prepare(`select ${PHONE_PRICE_COLUMNS} from cloud_phones where phone_id = ? and ad_mark_at is not null`)
      .bind(phoneId).first<PhonePriceRow>();
    if (phone?.ad_mark_at == null) return;
    const ctx = (await contextsFor(env, await pricingSwitches(env), [phone.user_id])).get(phone.user_id);
    const move = ctx ? phoneMoveAt(phone, (await targetsOf(env, [phoneTarget(phoneId)])).get(phoneTarget(phoneId)) ?? null, ctx, endedAt) : null;
    // Still on the ad price at its end: the minutes begun up to it go in all the same.
    const ended = move?.markAt != null ? { ...move, markAt: null } : move;
    await phoneMoveStatement(env, phone, ended ?? { addMilli: 0, adMilli: 0, markAt: null, paidUntil: phone.ad_mark_at }, false).run();
  } catch (error) {
    reportCloudFailure("cloud.ad_price.phone_end_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Pure: a phone's ad minutes. The phone bills every minute it began, so a
 * minute begun at the ad price is taken off whole: `ad_mark_at` (on the ad
 * price) and `ad_paid_until` (kept on the full price) are where the minutes
 * already taken off end, so none is taken off twice. On the ad price the
 * minutes begun since the mark go in and the mark moves past them (no mark:
 * the minute begun now, unless it is taken off already). Back on the full
 * price, the minutes begun before the window's end go in and the mark clears.
 * Null when nothing changes.
 */
export function phoneAdMove(phone: Pick<PhonePriceRow, "ad_mark_at" | "ad_paid_until">, decision: PriceDecision, rates: V3Rate, adUntil: number | null, ctx: Pick<AdContext, "windowChangedAt">, now: number): PhoneMove | null {
  const perMinute = Math.max(0, rates.fullMilli - rates.adMilli);
  const begun = (from: number, to: number) => (to > from ? Math.ceil((to - from) / 60_000) : 0);
  const taken = (from: number, minutes: number): PhoneMove => ({ addMilli: minutes * perMinute, adMilli: rates.adMilli, markAt: from + minutes * 60_000, paidUntil: from + minutes * 60_000 });
  if (decision.now === "ad") {
    if (phone.ad_mark_at == null) {
      const paid = phone.ad_paid_until ?? 0;
      return paid > now ? taken(paid, 0) : taken(now, 1);
    }
    const minutes = begun(phone.ad_mark_at, now);
    return minutes > 0 ? taken(phone.ad_mark_at, minutes) : null;
  }
  if (phone.ad_mark_at == null) return null;
  // Up to the window's end when it ended (whatever the reason now), else now.
  const end = adUntil != null && adUntil <= now ? fullPriceEdge(adUntil, ctx, phone.ad_mark_at, now) : now;
  return { ...taken(phone.ad_mark_at, begun(phone.ad_mark_at, end)), markAt: null };
}

/* ---- Proofs ---- */

/** How long a network an DAEX Cloud computer joined from stays DAEX Cloud's own (as the Small tripwire reads it). */
const JOINED_NETWORK_MS = 30 * 24 * 60 * 60_000;
/** The owner hears of one account's requests that don't count at most once a week. */
const UNVERIFIED_ALERT_MS = 7 * 24 * 60 * 60_000;

/**
 * Where a request's network is: `own`, the network of one of the account's
 * own cloud computers (the one its brain calls from, or one it joined from
 * lately), so not a person at a screen: the proof doesn't count. `cloud`,
 * DAEX Cloud's network but none of the account's computers (a VPN or an
 * office proxy there): it counts, and the owner hears of it. Null otherwise,
 * or with no network data.
 */
export async function cloudNetworkOf(env: GravityEnv, userId: string, asn: number | null, now: number): Promise<"own" | "cloud" | null> {
  if (asn == null) return null;
  const joined = now - JOINED_NETWORK_MS;
  const row = await env.DB.prepare(`
    select exists (select 1 from cloud_computers where user_id = ? and ((deleted_at is null and net_asn = ?) or (join_asn = ? and created_at >= ?))) as own,
      exists (select 1 from cloud_computers where (deleted_at is null and net_asn = ?) or (join_asn = ? and created_at >= ?)) as cloud
  `).bind(userId, asn, asn, joined, asn, asn, joined).first<{ own: number; cloud: number }>();
  return row?.own ? "own" : row?.cloud ? "cloud" : null;
}

/** A proof that counted from DAEX Cloud's network (`cloudNetworkOf` `cloud`): the owner hears of it once a week per account. */
export async function noteCloudNetworkProof(env: GravityEnv, account: AccountRow, asn: number | null, now: number, waitUntil?: CloudWaitUntil): Promise<void> {
  try {
    logCloud("cloud.ad_price.cloud_network", { userId: account.user_id, asn });
    await sendOwnerAlert(env, {
      key: `ad_cloud_network:${account.user_id}:${Math.floor(now / UNVERIFIED_ALERT_MS)}`,
      kind: "ad_cloud_network",
      userId: account.user_id,
      subject: "DAEX Cloud: an ad-price proof came from the DAEX Cloud provider's network",
      reason: "A request that keeps this account's cloud computer at the ad price came from the network DAEX Cloud computers use, though not from one of this account's computers (a VPN or an office proxy there, say). It counted. Nothing was blocked.",
      counts: { Network: asn != null ? `AS${asn}` : "unknown" },
      step: "ad_cloud_network",
      abuse: true,
    }, now, waitUntil);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.cloud_network_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

export type ProofTargets = { instanceId: string | null; phoneId: string | null };

/** What a computer's or phone's product is, for the owner's counts. */
const productOf = (targets: ProofTargets, freeModel: boolean): string => (targets.phoneId ? "phone" : freeModel && !targets.instanceId ? "free_model" : "linux");

/**
 * A request that doesn't count (`cloudNetworkOf` `own`): marked on its
 * targets so their price row says why, and the owner hears of it once a week
 * per account. No ban, no penalty.
 */
export async function noteUnverified(env: GravityEnv, account: AccountRow, targets: ProofTargets, asn: number | null, now: number, waitUntil?: CloudWaitUntil): Promise<void> {
  try {
    const keys = targetKeys(targets);
    if (keys.length) {
      await env.DB.batch(keys.map((key) => env.DB.prepare(`
        insert into cloud_ad_targets (target, user_id, unverified_at, updated_at) values (?, ?, ?, ?)
        on conflict (target) do update set unverified_at = max(coalesce(unverified_at, 0), excluded.unverified_at), updated_at = excluded.updated_at
      `).bind(key, account.user_id, now, now)));
    }
    logCloud("cloud.ad_price.unverified", { userId: account.user_id, asn });
    await sendOwnerAlert(env, {
      key: `ad_cloud_request:${account.user_id}:${Math.floor(now / UNVERIFIED_ALERT_MS)}`,
      kind: "ad_cloud_request",
      userId: account.user_id,
      subject: "DAEX Cloud: an ad-price request came from a DAEX Cloud computer's network",
      reason: "A request that would keep this account's cloud computer at the ad price came from the network of one of this account's own DAEX Cloud computers, not from a phone or laptop. It did not count: no proof, nothing sent to the ad partner, and the computer has the full price. Nothing was blocked.",
      counts: { Network: asn != null ? `AS${asn}` : "unknown" },
      step: "ad_cloud_request",
      abuse: true,
    }, now, waitUntil);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.unverified_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

const targetKeys = (targets: ProofTargets): string[] => [
  ...(targets.instanceId ? [targets.instanceId] : []),
  ...(targets.phoneId ? [phoneTarget(targets.phoneId)] : []),
];

/** A proof for a chat with no saved copy holds the price with ads this long, not the whole window. */
export const UNSAVED_CHAT_WINDOW_MS = 10 * 60_000;
/** How many proofs for chats with no saved copy one computer takes a UTC day (a phone: one session's 120 minutes). */
export const UNSAVED_CHAT_PROOFS_A_DAY = { computer: 6, phone: 12 } as const;

/**
 * Proof rows one account may count a UTC day, of every kind (a reply's, a
 * message's, a new computer's first message, a DAEX Free Models chat's on the
 * person's own machine, a send's card request mark, a refused message kept
 * for its turn's request). A loop stop, never a price rule: the day's card
 * requests (`gravity.ts`) and the message rule below stop a person's day far
 * before it. A proof past it is not counted.
 */
export const PROOFS_A_DAY = 2_500;

/*
 * A person's message (`/sent`, a wake's message) is the app's word, so it
 * counts only with a card request behind it, judged on each computer and on
 * the account's phone it names (`countAdProof`):
 * 1. backed: a card request for that target in the last `CARD_BACKS_MS` (a
 *    reply's proof there, or the mark the ask sent with a turn's message left,
 *    `noteSendCardRequest`). It counts, with no room needed, as a saved
 *    chat's (`msg:`, the whole window, no unsaved chat's cap), whether or not
 *    a computer saved its chat yet: the card request is a real request for
 *    that target, and any saved chat there would count the same.
 * 2. covered: a proof that covers was counted there in the last
 *    `MESSAGE_COVER_MS`. It counts; its own row (`cov:`) covers no later one.
 *    A chat no computer saved yet stays under its cap here too.
 * 3. otherwise it opens a window, only while that target has opened fewer
 *    than `OPEN_MESSAGES_AHEAD` since its own newest card request and the
 *    account fewer than `OPEN_MESSAGES_A_DAY` across every target (deleted
 *    computers, phone sessions and creates not counted yet too), looking back
 *    `OPEN_MESSAGES_MS`. A card request on one computer never backs or clears
 *    another. A message's row opened a window exactly when it was written more
 *    than `CARD_BACKS_MS` after its target's newest card request, so a later
 *    card request there clears it, and no column says so.
 */

/** A card request backs its computer (or the account's phone) for this long: every person's message there counts. */
export const CARD_BACKS_MS = 4 * 60 * 60_000;
/**
 * A person's message this soon after a proof on the same computer or phone
 * (a reply's, or a message's that was backed or opened a window) is covered:
 * its window starts again and it costs nothing (a stop and a resend). A
 * covered message's own row (`cov:<message>`) never covers the next one, so a
 * message every few minutes can't hold a window open: the window after the
 * last proof that covers runs at most this long plus the window.
 */
export const MESSAGE_COVER_MS = 15 * 60_000;
/** The turn id of a covered message's row: one per message like any other, never covering, never opening a window. */
const COVERED_PREFIX = "cov:";
/** The turn id of a message counted as a saved chat's: its whole window from its own start. */
const SAVED_PREFIX = "msg:";
/**
 * A message refused for want of room (rule 3), kept a short while so its own
 * turn's card request, landing a moment later, counts it after all
 * (`noteSendCardRequest`). Never a proof.
 */
const REFUSED_PREFIX = "ref:";
/** How long a refused message waits for its turn's card request: the ask goes with the message. */
const REFUSED_WAITS_MS = MESSAGE_COVER_MS;
/** The mark of a card request asked with a turn's message (`phase: "send"`, kind `reply`): backs its targets, never a proof. */
const ASK_PREFIX = "ask:";
/** A first message released from a computer that ran at the price with ads (`releaseFirstProof`): it still opened a window, and holds none. */
const RELEASED_PREFIX = "rel:";
/** A DAEX Free Models meter's start over for one turn (`startMeterOverOnce`): no target, never a proof. */
const METER_PREFIX = "fmr:";
/**
 * The rows of `cloud_ad_proofs` that are no proof: no window, no price, no
 * person's counted message. Every reader that takes a row as a proof or a
 * person's act (idle sleep, a free's wake rule, a repeat, the windows) leaves
 * them out (`notMarkerSql`).
 */
const MARKER_PREFIXES = [REFUSED_PREFIX, ASK_PREFIX, RELEASED_PREFIX, METER_PREFIX] as const;
const MARKER_LIST = MARKER_PREFIXES.map((prefix) => `'${prefix}'`).join(", ");
/** SQL: the row (`table`: its alias's prefix) is no marker (`MARKER_PREFIXES`). */
export const notMarkerSql = (table = ""): string => `substr(${table}turn_id, 1, 4) not in (${MARKER_LIST})`;
/**
 * Every prefix of a turn id this server writes itself in `cloud_ad_proofs`
 * (a person's message's rows and the markers): a client's turn id that starts
 * with one, in any letter case, is refused on every ask (`gravity.ts`), so a
 * reply's proof is never read as a mark or a message's row.
 */
const ROW_PREFIXES = [SAVED_PREFIX, "new:", COVERED_PREFIX, ...MARKER_PREFIXES] as const;
export const isServerRowId = (turnId: string): boolean => {
  const lower = turnId.toLowerCase();
  return ROW_PREFIXES.some((prefix) => lower.startsWith(prefix));
};
/**
 * The message id of a person's start (`adProof.ts` `handleStarted`):
 * `start.<startId>`, counted as a message on its computer. A message id
 * `/sent` or a create names may never start with it (`proofIds`).
 */
export const PERSON_START_PREFIX = "start.";
/** Every turn id one person's message may be counted under: a saved chat's, an unsaved chat's, a covered message's. */
export const messageTurnIds = (messageId: string): [string, string, string] => [`${SAVED_PREFIX}${messageId}`, `new:${messageId}`, `${COVERED_PREFIX}${messageId}`];
/** A row that holds a window and covers the next message: a reply's proof, or a message's counted proof that isn't a covered one. */
const COVERS_ROW = `substr(turn_id, 1, 4) not in ('${COVERED_PREFIX}', ${MARKER_LIST})`;
/** A message's row that opened a window unless a card request backed it (its time says which): a counted one or a released one. */
const openingRow = (t = ""): string => `${t}kind = 'sent' and substr(${t}turn_id, 1, 4) in ('msg:', 'new:', 'rel:')`;
/** Window-opening messages one computer, or the account's phone (one live at a time), may count ahead of its own newest card request. */
export const OPEN_MESSAGES_AHEAD = 3;
/**
 * Window-opening messages the whole account may count: a fixed number, never
 * more for more computers, and cleared only by each target's own card request.
 */
export const OPEN_MESSAGES_A_DAY = 6;
/** How far back a message that opened a window counts against `OPEN_MESSAGES_AHEAD` and `OPEN_MESSAGES_A_DAY`: nothing holds past a day. */
export const OPEN_MESSAGES_MS = 24 * 60 * 60_000;

/** A SQL fragment and its binds, in the order its `?`s appear. */
type Sql = { sql: string; binds: unknown[] };

const dayStartOf = (now: number): number => Date.parse(`${utcDay(now)}T00:00:00Z`);

/** When the account's proof rows start over (`PROOFS_A_DAY` is a UTC day's): the next midnight UTC. */
export const nextProofDayAt = (now: number): number => dayStartOf(now) + 24 * 60 * 60_000;

/** The account's proof rows dated in `at`'s UTC day (a row is counted in the day its `at` falls in). */
const proofDayCountSql = "(select count(*) from cloud_ad_proofs where user_id = ? and at >= ? and at < ?)";
const proofDayBinds = (userId: string, at: number): unknown[] => [userId, dayStartOf(at), nextProofDayAt(at)];

/** The account's proof rows of `at`'s UTC day stay under `PROOFS_A_DAY`. */
const underProofDaySql = (userId: string, at: number): Sql => ({
  sql: `${proofDayCountSql} < ?`,
  binds: [...proofDayBinds(userId, at), PROOFS_A_DAY],
});

/** `underProofDaySql` for a statement that writes `adding` rows (an SQL expression): all of them fit under `PROOFS_A_DAY`. */
const proofDayFitsSql = (userId: string, at: number, adding: string): Sql => ({
  sql: `${proofDayCountSql} + ${adding} <= ?`,
  binds: [...proofDayBinds(userId, at), PROOFS_A_DAY],
});

/**
 * Whether the account's proof rows for today (`PROOFS_A_DAY`) are all used:
 * no message counts until `nextProofDayAt`, so a refusal says that, not to
 * send a message. Words only: every count checks its bound in its own write.
 */
export async function proofDayFull(env: GravityEnv, userId: string, now: number): Promise<boolean> {
  const day = underProofDaySql(userId, now);
  const read = await env.DB.prepare(`select (${day.sql}) as under`).bind(...day.binds).first<{ under: number }>();
  return read != null && !read.under;
}

type TargetColumn = "instance_id" | "phone_id";

/**
 * A routed card's proof (`sponsoredCards.ts`, its key `routed:<ms>`, matched case-exactly): one window for its
 * lane's computer and nothing more. Nobody looked at that lane, so it is no card request there: it backs no
 * message and clears no opening.
 */
const NOT_ROUTED = "substr(turn_id, 1, 7) <> 'routed:'";

/** The newest card request (kind `reply`: a reply's proof, a timed card's, or a send's mark; never a routed card's) on computer `id`, or on any of the account's phone sessions; 0 with none. */
const lastCardSql = (userId: string, column: TargetColumn, id: string | null): Sql => (column === "instance_id"
  ? { sql: `coalesce((select max(at) from cloud_ad_proofs where user_id = ? and kind = 'reply' and instance_id = ? and ${NOT_ROUTED}), 0)`, binds: [userId, id] }
  : { sql: `coalesce((select max(at) from cloud_ad_proofs where user_id = ? and kind = 'reply' and phone_id is not null and ${NOT_ROUTED}), 0)`, binds: [userId] });

/** Rule 1: a card request on this target in the last `CARD_BACKS_MS`. */
function backedSql(userId: string, column: TargetColumn, id: string, now: number): Sql {
  const last = lastCardSql(userId, column, id);
  return { sql: `${last.sql} >= ?`, binds: [...last.binds, now - CARD_BACKS_MS] };
}

/** Rule 2: a proof that covers, counted on this target in the last `MESSAGE_COVER_MS`. */
const coveredSql = (userId: string, column: TargetColumn, id: string, now: number): Sql => ({
  sql: `exists (select 1 from cloud_ad_proofs where user_id = ? and ${column} = ? and at >= ? and ${COVERS_ROW})`,
  binds: [userId, id, now - MESSAGE_COVER_MS],
});

/** The times of the messages that opened a window on computer `id` (or on the account's phone, every session) since its newest card request, within `OPEN_MESSAGES_MS`. */
function openingTimesSql(userId: string, column: TargetColumn, id: string, now: number): Sql {
  const last = lastCardSql(userId, column, id);
  return {
    sql: `select at from cloud_ad_proofs where user_id = ? and ${openingRow()} and ${column === "instance_id" ? "instance_id = ?" : "phone_id is not null"}
      and at > max(?, ${last.sql} + ?)`,
    binds: [userId, ...(column === "instance_id" ? [id] : []), now - OPEN_MESSAGES_MS, ...last.binds, CARD_BACKS_MS],
  };
}

/**
 * The times of the messages that opened a window on any of the account's
 * targets, each not cleared by a card request on its own target since (a
 * message that named a computer and the phone counts once), and of the
 * creates whose first message isn't counted yet (`ad_first_proof`), all
 * within `OPEN_MESSAGES_MS`. A create's message counts once: from its proof
 * row on, not its reservation too (`countStoredFirstProof` clears that a
 * moment later). A deleted computer gets no card request, so its openings
 * hold the day out.
 */
function accountOpeningTimesSql(userId: string, now: number): Sql {
  const phone = lastCardSql(userId, "phone_id", null);
  const first = "case when json_valid(m.ad_first_proof) then json_extract(m.ad_first_proof, '$[1]') end";
  return {
    sql: `select r.at as at from cloud_ad_proofs r
        left join (select instance_id as target, max(at) as card_at from cloud_ad_proofs where user_id = ? and kind = 'reply' and instance_id is not null and ${NOT_ROUTED} group by instance_id) c
          on c.target = r.instance_id
        where r.user_id = ? and ${openingRow("r.")} and r.at > ?
          and ((r.instance_id is not null and r.at > coalesce(c.card_at, 0) + ?) or (r.phone_id is not null and r.at > ${phone.sql} + ?))
      union all select m.created_at from cloud_computers m where m.user_id = ? and m.ad_first_proof is not null and m.created_at > ?
        and not exists (select 1 from cloud_ad_proofs f where f.user_id = m.user_id
          and f.turn_id in ('${SAVED_PREFIX}' || ${first}, 'new:' || ${first}, '${COVERED_PREFIX}' || ${first}))`,
    binds: [userId, userId, now - OPEN_MESSAGES_MS, CARD_BACKS_MS, ...phone.binds, CARD_BACKS_MS, userId, now - OPEN_MESSAGES_MS],
  };
}

const countOf = (rows: Sql): Sql => ({ sql: `(select count(*) from (${rows.sql}))`, binds: rows.binds });
const openingsSql = (userId: string, column: TargetColumn, id: string, now: number): Sql => countOf(openingTimesSql(userId, column, id, now));
const accountOpeningsSql = (userId: string, now: number): Sql => countOf(accountOpeningTimesSql(userId, now));

/**
 * A new computer's first message (`adProof.ts` `firstMessageRate`, and the
 * create's reservation, `routes.ts` `reserveComputer`, in its own write) may
 * open its window: the account's day has room for the proof (`day`), and the
 * account for one more window-opening message (`room`: a new computer has no
 * card request).
 */
export function firstMessageRoom(userId: string, now: number): { day: Sql; room: Sql } {
  return { day: underProofDaySql(userId, now), room: fewer(accountOpeningsSql(userId, now), OPEN_MESSAGES_A_DAY) };
}

/**
 * Why a message found no room for a window (rule 3), for its refusal:
 * `computer`, its computer's own `OPEN_MESSAGES_AHEAD` are used (a card
 * request there backs it and clears them); `account`, the account's
 * `OPEN_MESSAGES_A_DAY` are (a card request clears only its own target's, so
 * a new computer waits). `at`: when room comes back at the latest, a day
 * after the opening that holds it; null when none holds it now.
 */
export async function noRoomOf(env: GravityEnv, userId: string, instanceId: string | null, now: number): Promise<{ pool: "computer" | "account"; at: number | null }> {
  const timesOf = async (rows: Sql): Promise<number[]> => ((await env.DB.prepare(`select at from (${rows.sql}) order by at`).bind(...rows.binds).all<{ at: number }>()).results ?? []).map((row) => row.at);
  const until = (times: readonly number[], limit: number): number | null => (times.length >= limit ? times[times.length - limit]! + OPEN_MESSAGES_MS : null);
  if (instanceId) {
    const own = until(await timesOf(openingTimesSql(userId, "instance_id", instanceId, now)), OPEN_MESSAGES_AHEAD);
    if (own != null) return { pool: "computer", at: own };
  }
  return { pool: "account", at: until(await timesOf(accountOpeningTimesSql(userId, now)), OPEN_MESSAGES_A_DAY) };
}

/** Unsaved chats' proofs (`new:<message>`) on `id` today stay under `cap`. */
const unsavedUnderSql = (userId: string, column: TargetColumn, id: string, cap: number, now: number): Sql => ({
  sql: `(select count(*) from cloud_ad_proofs where user_id = ? and kind = 'sent' and ${column} = ? and substr(turn_id, 1, 4) = 'new:' and at >= ?) < ?`,
  binds: [userId, id, dayStartOf(now), cap],
});

/** A target's window column set to `at` if that is later; a new target row otherwise. */
const raiseTargetSql = (column: "proof_at" | "fm_proof_at", select: string): string => `
  insert into cloud_ad_targets (target, user_id, ${column}, updated_at) ${select}
  on conflict (target) do update set ${column} = max(coalesce(${column}, 0), excluded.${column}), updated_at = excluded.updated_at
`;

const and = (...parts: Sql[]): Sql => ({ sql: parts.map((part) => `(${part.sql})`).join(" and "), binds: parts.flatMap((part) => part.binds) });
const fewer = (part: Sql, limit: number): Sql => ({ sql: `${part.sql} < ?`, binds: [...part.binds, limit] });
const ALWAYS: Sql = { sql: "1", binds: [] };

/** One target of a message: the column it is named in, its id (null: not named), and the unsaved chats' cap there. */
type MessageTarget = { column: TargetColumn; id: string | null; cap: number };

const messageTargets = (targets: ProofTargets): [MessageTarget, MessageTarget] => [
  { column: "instance_id", id: targets.instanceId, cap: UNSAVED_CHAT_PROOFS_A_DAY.computer },
  { column: "phone_id", id: targets.phoneId, cap: UNSAVED_CHAT_PROOFS_A_DAY.phone },
];

/**
 * A message's turn id prefix on one target, or null where it is refused:
 * backed (`msg:`, as a saved chat's), else covered (`cov:`), else opening a
 * window while there is room (the message's own). A chat no computer saved
 * yet counts covered or opening a window only under its cap (`new:` rows).
 */
function messagePrefixSql(userId: string, target: MessageTarget, own: string, unsaved: boolean, now: number): Sql {
  if (target.id == null) return { sql: "null", binds: [] };
  const cap = unsaved ? unsavedUnderSql(userId, target.column, target.id, target.cap, now) : ALWAYS;
  const backed = backedSql(userId, target.column, target.id, now);
  const covered = coveredSql(userId, target.column, target.id, now);
  const room = and(fewer(openingsSql(userId, target.column, target.id, now), OPEN_MESSAGES_AHEAD), fewer(accountOpeningsSql(userId, now), OPEN_MESSAGES_A_DAY));
  return {
    sql: `case when (${backed.sql}) then ? when (${covered.sql}) and (${cap.sql}) then ? when (${room.sql}) and (${cap.sql}) then ? end`,
    binds: [...backed.binds, SAVED_PREFIX, ...covered.binds, ...cap.binds, COVERED_PREFIX, ...room.binds, ...cap.binds, own],
  };
}

/** A proof row a request wrote: which proof it is (so its windows move only while it is still there) and where its window starts. */
type WrittenProof = ProofTargets & { chatId: string; turnId: string; targetAt: number };
type WrittenRow = { chat_id: string; turn_id: string; instance_id: string | null; phone_id: string | null; target_at: number | null; at: number };
const writtenProof = (row: WrittenRow): WrittenProof => ({ chatId: row.chat_id, turnId: row.turn_id, instanceId: row.instance_id, phoneId: row.phone_id, targetAt: row.target_at ?? row.at });
const WRITTEN_COLUMNS = "chat_id, turn_id, instance_id, phone_id, target_at, at";

/**
 * A person's message as one statement: each target's rule (`messagePrefixSql`)
 * read in the insert itself, one row per prefix (one row for both targets when
 * they agree, two when one is covered and the other not), only while no row
 * of the same message is there yet and while all of them fit under
 * `PROOFS_A_DAY`. A backed row's window starts at the message; a chat no
 * computer saved yet otherwise holds its short one (`targetAt`). The rows it
 * wrote, or none (a bound, or the same message written first by another
 * request).
 */
async function insertMessageRows(
  env: GravityEnv,
  userId: string,
  row: { chatId: string; messageId: string; unsaved: boolean; at: number; targetAt: number } & ProofTargets,
): Promise<WrittenProof[]> {
  const own = row.unsaved ? "new:" : SAVED_PREFIX;
  const [instance, phone] = messageTargets(row).map((target) => messagePrefixSql(userId, target, own, row.unsaved, row.at));
  // Both rows of a message that writes two (`adding`) fit under `PROOFS_A_DAY`, or neither goes.
  const day = proofDayFitsSql(userId, row.at, "adding");
  // Pruned by `pruneSponsored` (`sponsoredReport.ts`), never here. The select reads the table it inserts into,
  // so SQLite reads all of it before the first row goes in: both rows see the table as it was.
  const written = await env.DB.prepare(`
    insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
    select ?, ?, prefix || ?, 'sent', instance_id, phone_id, ?, case when prefix = ? then ? else ? end
    from (
      select prefix, max(case when side = 'i' then id end) as instance_id, max(case when side = 'p' then id end) as phone_id, count(*) over () as adding
      from (select 'i' as side, ? as id, ${instance!.sql} as prefix union all select 'p', ?, ${phone!.sql})
      where id is not null and prefix is not null
      group by prefix
    )
    where not exists (select 1 from cloud_ad_proofs where user_id = ? and turn_id in (?, ?, ?)) and ${day.sql}
    on conflict (user_id, chat_id, turn_id) do nothing
    returning ${WRITTEN_COLUMNS}
  `).bind(
    userId, row.chatId, row.messageId, row.at, SAVED_PREFIX, row.at, row.targetAt,
    row.instanceId, ...instance!.binds, row.phoneId, ...phone!.binds,
    userId, ...messageTurnIds(row.messageId), ...day.binds,
  ).all<WrittenRow>();
  return (written.results ?? []).map(writtenProof);
}

/**
 * A message refused on every target: on the targets that refused it only for
 * want of room (rule 3: neither backed nor covered, under its unsaved cap,
 * and no room), it is kept (`REFUSED_PREFIX`) for its own turn's card request,
 * which the app sends with it and which may land a moment later. One
 * statement: each target's rule read in the insert, only while no row of the
 * same message is there and under `PROOFS_A_DAY`. True when it kept it: the
 * message was refused for room, and nothing else.
 */
async function keepRefusedMessage(env: GravityEnv, userId: string, row: { chatId: string; messageId: string; unsaved: boolean; at: number; targetAt: number } & ProofTargets): Promise<boolean> {
  const [instance, phone] = messageTargets(row).map((target): Sql => {
    if (target.id == null) return { sql: "null", binds: [] };
    const cap = row.unsaved ? unsavedUnderSql(userId, target.column, target.id, target.cap, row.at) : ALWAYS;
    const backed = backedSql(userId, target.column, target.id, row.at);
    const covered = coveredSql(userId, target.column, target.id, row.at);
    const room = and(fewer(openingsSql(userId, target.column, target.id, row.at), OPEN_MESSAGES_AHEAD), fewer(accountOpeningsSql(userId, row.at), OPEN_MESSAGES_A_DAY));
    return {
      sql: `case when (${cap.sql}) and not (${backed.sql}) and not (${covered.sql}) and not (${room.sql}) then ? end`,
      binds: [...cap.binds, ...backed.binds, ...covered.binds, ...room.binds, target.id],
    };
  });
  const day = underProofDaySql(userId, row.at);
  const kept = await env.DB.prepare(`
    insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
    select ?, ?, ?, 'sent', i, p, ?, ? from (select ${instance!.sql} as i, ${phone!.sql} as p)
    where (i is not null or p is not null) and not exists (select 1 from cloud_ad_proofs where user_id = ? and turn_id in (?, ?, ?)) and ${day.sql}
    on conflict (user_id, chat_id, turn_id) do nothing
    returning 1 as hit
  `).bind(
    userId, row.chatId, `${REFUSED_PREFIX}${row.messageId}`, row.at, row.targetAt, ...instance!.binds, ...phone!.binds,
    userId, ...messageTurnIds(row.messageId), ...day.binds,
  ).first<{ hit: number }>();
  return kept != null;
}

/**
 * One reply's or first message's proof row, written only while no row of the
 * same proof is there yet (`unless`, the account's rows that match) and under
 * `PROOFS_A_DAY`, all in the insert itself. `at`: when its card request was
 * made (a reply read from a kept answer: that request's time). The row is
 * counted in the day `at` falls in, so that is the day it must fit: a kept
 * answer read after midnight fits the day before, and never fills today.
 * Answers the row, or null when none was written (the day, or the same proof
 * written first by another request).
 */
/** A card's proof that needs its computer at its write: `kept` (not deleted) or `awake` (and awake). */
export type LiveComputer = "kept" | "awake";

async function insertProofRow(
  env: GravityEnv,
  userId: string,
  row: { chatId: string; turnId: string; kind: "reply" | "sent"; at: number; targetAt: number; unless: Sql; liveComputer?: LiveComputer } & ProofTargets,
): Promise<WrittenProof | null> {
  const day = underProofDaySql(userId, row.at);
  // `liveComputer`, read in the insert itself, so a delete (or a sleep) that lands after the card was found owed
  // leaves no proof: `kept`, its computer is still the account's and not deleted; `awake`, and awake too.
  const live: Sql = row.liveComputer && row.instanceId
    ? {
      sql: ` and exists (select 1 from cloud_computers where instance_id = ? and user_id = ? and deleted_at is null${row.liveComputer === "awake" ? ` and awake_since is not null and ${METERED_STATUS_SQL}` : ""})`,
      binds: [row.instanceId, userId],
    }
    : { sql: "", binds: [] };
  const written = await env.DB.prepare(`
    insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
    select ?, ?, ?, ?, ?, ?, ?, ? where not exists (select 1 from cloud_ad_proofs where user_id = ? and ${row.unless.sql}) and ${day.sql}${live.sql}
    on conflict (user_id, chat_id, turn_id) do nothing
    returning ${WRITTEN_COLUMNS}
  `).bind(userId, row.chatId, row.turnId, row.kind, row.instanceId, row.phoneId, row.at, row.targetAt, userId, ...row.unless.binds, ...day.binds, ...live.binds)
    .first<WrittenRow>();
  return written ? writtenProof(written) : null;
}

/**
 * After the rows a request wrote, and only then: their targets' windows, each
 * from its row's own start, the owner's day count of proofs by product
 * (`proof:<product>` for replies, `sent:<product>` for messages; one message
 * once, whatever rows it took), and the account's first proof. One batch, and
 * each statement only while its row is still there: a release that took the
 * row meanwhile (`releaseFirstProof`) leaves no window behind it.
 */
function settleProof(env: GravityEnv, userId: string, proof: { kind: "reply" | "sent"; freeModel: boolean; start?: boolean }, written: readonly WrittenProof[], now: number) {
  const column = proof.freeModel ? "fm_proof_at" : "proof_at";
  const all: ProofTargets = { instanceId: written.find((row) => row.instanceId)?.instanceId ?? null, phoneId: written.find((row) => row.phoneId)?.phoneId ?? null };
  const there = (row: WrittenProof): Sql => ({ sql: "exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ?)", binds: [userId, row.chatId, row.turnId] });
  const anyThere: Sql = { sql: written.map((row) => there(row).sql).join(" or ") || "0", binds: written.flatMap((row) => there(row).binds) };
  return env.DB.batch([
    env.DB.prepare(`
      insert into cloud_sponsored_days (day, user_id, kind, count) select ?, '*', ?, 1 where ${anyThere.sql}
      on conflict (day, user_id, kind) do update set count = count + 1
    `).bind(utcDay(now), `${proof.kind === "reply" ? "proof" : proof.start ? "start" : "sent"}:${productOf(all, proof.freeModel)}`, ...anyThere.binds),
    ...written.flatMap((row) => targetKeys(row).map((key) => {
      const guard = there(row);
      return env.DB.prepare(raiseTargetSql(column, `select ?, ?, ?, ? where ${guard.sql}`)).bind(key, userId, row.targetAt, now, ...guard.binds);
    })),
    // The first one starts the hours an unanswered notice's proofs count for (`UNANSWERED_PROOF_MS`).
    ...(proof.freeModel ? [] : [env.DB.prepare(`update cloud_accounts set ad_first_proof_at = ? where user_id = ? and ad_first_proof_at is null and (${anyThere.sql})`).bind(now, userId, ...anyThere.binds)]),
  ]);
}

/** A proof's answer inside the server: `noRoom` when a message was refused only for want of room (a wake's or create's refusal says so). */
export type ProofAnswer = CloudAdProofAnswer & { noRoom?: true };

/**
 * Counts one proof once: a reply's per (account, chat, turn), a message's
 * (`messageId`) per (account, message) under any chat and any of its turn
 * ids (`messageTurnIds`). Its targets' window starts again, and the computer
 * or phone moves to the ad price now if its rules allow. `freeModel`: it came
 * from a DAEX Free Models chat, whose ad shows with ads off, so it holds with
 * ads off. The caller checked the targets are the account's own, the
 * country, and the network.
 *
 * Three kinds:
 * - a reply's proof (`kind: "reply"`, `gravity.ts`): written only once its
 *   ask is a card request (its request went, the day's limit refused it, or
 *   it read the turn's kept answer), so it counts on its own, and it is the
 *   card request that backs its targets from `cardAt` (read from a kept
 *   answer: when that request was made, never later), its window from now;
 * - a person's message (`message`, `/sent` and a wake's message,
 *   `adProof.ts`): by the rule above, each target on its own, in one
 *   statement (`insertMessageRows`); refused only for room, it waits a little
 *   for its turn's card request (`keepRefusedMessage`), and when that request's
 *   mark landed between the two statements, it counts after all (the app
 *   sends both at once, in either order);
 * - a new computer's first message (`kind: "sent"` with no `message`,
 *   `countStoredFirstProof`): its create's reservation took the room;
 * - a person's start (`message.start`, `adProof.ts` `handleStarted`): a
 *   message by the same rule, never kept for a card request (no turn of its
 *   own asks for one), and counted apart in the owner's day count.
 * Every one counts only under `PROOFS_A_DAY`, read in the insert itself. Past
 * a bound it is not counted (`not_cloud`, the contract's only word for it;
 * apps ignore the answer), and the price is synced first, so the price shown
 * is the one charged.
 *
 * The rows go in alone first; only the request that wrote them
 * (`returning`) moves the targets' windows and the owner's day count after
 * them, so a repeat or two identical requests in one millisecond count once.
 * A request cut between the two leaves the rows without their windows: a
 * repeat sets them back (`reassertProofs`). `ownTurn`: the turn id is this
 * request's own (a timed or routed card's slot key, which no other request
 * writes), so a repeat is its own earlier try, and it lands that try's
 * settle in full (`settleOwnRepeat`).
 */
export async function countAdProof(
  env: GravityEnv,
  account: AccountRow,
  proof: { chatId: string; turnId: string; kind: "reply" | "sent"; freeModel: boolean; targetAt?: number; cardAt?: number; messageId?: string; message?: { unsaved: boolean; start?: true }; liveComputer?: LiveComputer; ownTurn?: true } & ProofTargets,
  now: number,
): Promise<ProofAnswer> {
  const keys = targetKeys(proof);
  // A free-model chat on the person's own machine prices nothing, but counts for the owner's report.
  if (keys.length === 0 && !proof.freeModel) return { counted: false, reason: "not_cloud" };
  const userId = account.user_id;
  /** The account's rows of this same proof (`table`: the alias's prefix). */
  const same = (table = ""): Sql => {
    if (!proof.messageId) return { sql: `${table}chat_id = ? and ${table}turn_id = ?`, binds: [proof.chatId, proof.turnId] };
    return { sql: `${table}turn_id in (?, ?, ?)`, binds: messageTurnIds(proof.messageId) };
  };
  const repeat = async (): Promise<ProofAnswer> => {
    if (proof.ownTurn) {
      await settleOwnRepeat(env, account, proof, now);
    } else {
      const rows = same("p.");
      await reassertProofs(env, account, await storedProofs(env, userId, rows.sql, rows.binds), now);
    }
    return { counted: false, reason: "repeat" };
  };
  const counted = () => {
    const rows = same();
    return env.DB.prepare(`select 1 as hit from cloud_ad_proofs where user_id = ? and ${rows.sql} limit 1`).bind(userId, ...rows.binds).first();
  };
  if (await counted()) return repeat();
  const targetAt = proof.targetAt ?? now;
  // A window that ended since the last tick goes back to the full price at its end first: the new
  // proof would otherwise hide that gap (the computer still on its ad rate, the phone's mark old).
  const scope = { instanceIds: proof.instanceId ? [proof.instanceId] : [] };
  if (keys.length) await syncAccountPrices(env, account, now, scope);
  const done = async (): Promise<ProofAnswer> => {
    if (keys.length) await syncAccountPrices(env, account, now, scope);
    return { counted: true };
  };
  const settled = { kind: proof.kind, freeModel: proof.freeModel, start: proof.message?.start === true };
  if (proof.message && proof.messageId) {
    const row = { chatId: proof.chatId, messageId: proof.messageId, unsaved: proof.message.unsaved, at: now, targetAt, instanceId: proof.instanceId, phoneId: proof.phoneId };
    const counts = async (): Promise<boolean> => {
      const written = await insertMessageRows(env, userId, row);
      if (written.length) await settleProof(env, userId, settled, written, now);
      return written.length > 0;
    };
    if (await counts()) return done();
    // Another request counted the same message first.
    if (await counted()) return repeat();
    // Refused only for want of room: kept for its turn's card request, whose mark repairs it. A start has no turn.
    if (!proof.message.start && await keepRefusedMessage(env, userId, row)) {
      logCloud("cloud.ad_price.proof_not_counted", { userId, kind: proof.kind, message: true, noRoom: true });
      return { counted: false, reason: "not_cloud", noRoom: true };
    }
    // Not kept: past another bound, or its turn's card request marked a target between the two statements (after
    // the insert read it unbacked, before the keep read it backed, so the mark's repair found nothing): once more.
    if (await counts()) return done();
    if (await counted()) return repeat();
    // Past a bound: nothing counted, and the price was synced above.
    logCloud("cloud.ad_price.proof_not_counted", { userId, kind: proof.kind, message: true, noRoom: false });
    return { counted: false, reason: "not_cloud" };
  }
  const written = await insertProofRow(env, userId, { chatId: proof.chatId, turnId: proof.turnId, kind: proof.kind, at: proof.cardAt ?? now, targetAt, unless: same(), instanceId: proof.instanceId, phoneId: proof.phoneId, liveComputer: proof.liveComputer });
  if (written) {
    await settleProof(env, userId, settled, [written], now);
    return done();
  }
  if (await counted()) return repeat();
  logCloud("cloud.ad_price.proof_not_counted", { userId, kind: proof.kind, message: false, noRoom: false });
  return { counted: false, reason: "not_cloud" };
}

/**
 * The ask sent with a turn's message (`gravity.ts`, `phase: "send"`) is that
 * turn's card request for these targets (its request went, or the day's
 * limit alone refused it): its mark (`ask:<turn>`, kind `reply`), once per
 * (chat, turn), under `PROOFS_A_DAY`. Not a proof: no window or price moves.
 * It backs its targets (`CARD_BACKS_MS`). The turn's own message, refused a
 * moment before only for want of room because this mark wasn't in yet (the
 * app sends both at once), counts now (`repairRefusedMessage`). Never fails
 * the ask.
 */
export async function noteSendCardRequest(env: GravityEnv, account: AccountRow, ask: { chatId: string; turnId: string; freeModel: boolean } & ProofTargets, now: number): Promise<void> {
  if (!ask.instanceId && !ask.phoneId) return;
  try {
    const day = underProofDaySql(account.user_id, now);
    const marked = await env.DB.prepare(`
      insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
      select ?, ?, ?, 'reply', ?, ?, ?, null where ${day.sql}
      on conflict (user_id, chat_id, turn_id) do nothing
      returning 1 as hit
    `).bind(account.user_id, ask.chatId, `${ASK_PREFIX}${ask.turnId}`, ask.instanceId, ask.phoneId, now, ...day.binds).first<{ hit: number }>();
    if (marked) await repairRefusedMessage(env, account, ask, now);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.send_mark_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * The newest message of this chat refused for room in the last
 * `REFUSED_WAITS_MS` on a target this card request now backs becomes that
 * message's proof, in one statement: only the targets this request backs (the
 * same computer, the same phone session), only while no row of the message
 * counted meanwhile. Backed now, it counts as a backed message does (`msg:`,
 * its whole window from its own start). Then its windows and the owner's
 * count, as any proof's. One per card request.
 */
async function repairRefusedMessage(env: GravityEnv, account: AccountRow, ask: { chatId: string; freeModel: boolean } & ProofTargets, now: number): Promise<void> {
  const userId = account.user_id;
  const repaired = await env.DB.prepare(`
    update or ignore cloud_ad_proofs
    set turn_id = '${SAVED_PREFIX}' || substr(turn_id, 5), target_at = at,
      instance_id = case when instance_id = ?1 then instance_id end,
      phone_id = case when phone_id = ?2 then phone_id end
    where rowid = (
      select r.rowid from cloud_ad_proofs r
      where r.user_id = ?3 and r.chat_id = ?4 and r.kind = 'sent' and substr(r.turn_id, 1, 4) = '${REFUSED_PREFIX}' and r.at >= ?5
        and (r.instance_id = ?1 or r.phone_id = ?2)
        and not exists (select 1 from cloud_ad_proofs o where o.user_id = ?3
          and o.turn_id in ('${SAVED_PREFIX}' || substr(r.turn_id, 5), 'new:' || substr(r.turn_id, 5), '${COVERED_PREFIX}' || substr(r.turn_id, 5)))
      order by r.at desc limit 1
    )
    returning ${WRITTEN_COLUMNS}
  `).bind(ask.instanceId, ask.phoneId, userId, ask.chatId, now - REFUSED_WAITS_MS).first<WrittenRow>();
  if (!repaired || (!repaired.instance_id && !repaired.phone_id)) return;
  const written = writtenProof(repaired);
  const scope = { instanceIds: written.instanceId ? [written.instanceId] : [] };
  await syncAccountPrices(env, account, now, scope);
  await settleProof(env, userId, { kind: "sent", freeModel: ask.freeModel }, [written], now);
  await syncAccountPrices(env, account, now, scope);
  logCloud("cloud.ad_price.refused_message_counted", { userId });
}

/**
 * The targets a turn's own card request named: its send's mark (`ask:`) or
 * its reply's proof, of those this ask names (`targets`). A reply's end that
 * reads the turn's kept answer backs only these, never a computer or phone
 * the turn's request didn't name (one attached later). None when the turn's
 * request left no row (Pricing v3 didn't reach the account then).
 */
export async function turnRequestTargets(env: GravityEnv, userId: string, chatId: string, turnId: string, targets: ProofTargets): Promise<ProofTargets> {
  const rows = await env.DB.prepare(`select instance_id, phone_id from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id in (?, ?) and kind = 'reply'`)
    .bind(userId, chatId, `${ASK_PREFIX}${turnId}`, turnId).all<{ instance_id: string | null; phone_id: string | null }>();
  const named = rows.results ?? [];
  return {
    instanceId: targets.instanceId && named.some((row) => row.instance_id === targets.instanceId) ? targets.instanceId : null,
    phoneId: targets.phoneId && named.some((row) => row.phone_id === targets.phoneId) ? targets.phoneId : null,
  };
}

/**
 * A DAEX Free Models meter starts over at most once per turn, whichever of
 * the turn's card requests gets there first (its first request, one that took
 * over a dead first claim, the day's limit refusing it, a second request
 * after a send's no card, or the reply's end reading the answer of a request
 * that went before the chat was one of them): the turn's mark (`fmr:<turn>`,
 * no target, never a proof), written once per (chat, turn) under
 * `PROOFS_A_DAY`, whatever Pricing v3 says, and the meter's start over, in one
 * batch (one transaction): the meter starts over only while the mark isn't
 * there yet and fits the day, then the mark goes in. A write that fails
 * leaves neither, so the turn's next card request starts it over; two at
 * once start it over once.
 */
export async function startMeterOverOnce(env: GravityEnv, userId: string, chatId: string, turnId: string, now: number): Promise<void> {
  const day = underProofDaySql(userId, now);
  const mark = [userId, chatId, `${METER_PREFIX}${turnId}`];
  await env.DB.batch([
    meterResetStatement(env, userId, now, {
      sql: `not exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ?) and ${day.sql}`,
      binds: [...mark, ...day.binds],
    }),
    env.DB.prepare(`
      insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
      select ?, ?, ?, 'reply', null, null, ?, null where ${day.sql}
      on conflict (user_id, chat_id, turn_id) do nothing
    `).bind(...mark, now, ...day.binds),
  ]);
}

/** A counted proof as `reassertProofs` reads it: its targets and their ad window (`proof_at`) now. */
type StoredProof = { turn_id: string; instance_id: string | null; phone_id: string | null; at: number; target_at: number | null; instance_at: number | null; phone_at: number | null };

/** The rows that are no proof (`MARKER_PREFIXES`). */
const NOT_A_PROOF = notMarkerSql("p.");

async function storedProofs(env: GravityEnv, userId: string, where: string, binds: readonly unknown[]): Promise<StoredProof[]> {
  const rows = await env.DB.prepare(`
    select p.turn_id, p.instance_id, p.phone_id, p.at, p.target_at, ti.proof_at as instance_at, tp.proof_at as phone_at
    from cloud_ad_proofs p
    left join cloud_ad_targets ti on ti.target = p.instance_id
    left join cloud_ad_targets tp on tp.target = 'phone:' || p.phone_id
    where p.user_id = ? and ${NOT_A_PROOF} and ${where}
  `).bind(userId, ...binds).all<StoredProof>();
  return rows.results ?? [];
}

/**
 * A counted proof's window start: its own (`target_at`); on a row from before
 * that column, the time it counted, or for a chat no computer saved yet
 * (`new:`) the short window's start, so an old row never gains time.
 */
function proofTargetAt(row: Pick<StoredProof, "turn_id" | "at" | "target_at">, windowMs: number): number {
  if (row.target_at != null) return row.target_at;
  return row.turn_id.startsWith("new:") ? Math.min(row.at, row.at - windowMs + UNSAVED_CHAT_WINDOW_MS) : row.at;
}

/** The ad window in milliseconds, read only when a row from before `target_at` needs it. */
async function windowMsFor(env: GravityEnv, rows: readonly Pick<StoredProof, "turn_id" | "target_at">[]): Promise<number> {
  return rows.some((row) => row.target_at == null && row.turn_id.startsWith("new:")) ? adTerms(await readCloudSettings(env)).windowMinutes * 60_000 : 0;
}

/**
 * A repeat of counted proofs: each target whose ad window (`proof_at`) is
 * older than the proof's own start goes back to it (a request cut after the
 * row, before the window) and the price moves with it. Never later than the
 * first count set it, and never the DAEX Free Models window (`fm_proof_at`,
 * which holds with ads off): a row doesn't say which window it set, so a
 * repeat never moves a proof into the window that holds longer.
 */
async function reassertProofs(env: GravityEnv, account: AccountRow, rows: readonly StoredProof[], now: number): Promise<void> {
  const windowMs = await windowMsFor(env, rows);
  const moves = rows.flatMap((row) => {
    const at = proofTargetAt(row, windowMs);
    return [
      ...(row.instance_id && (row.instance_at ?? 0) < at ? [{ key: row.instance_id, at }] : []),
      ...(row.phone_id && (row.phone_at ?? 0) < at ? [{ key: phoneTarget(row.phone_id), at }] : []),
    ];
  });
  if (moves.length === 0) return;
  const scope = { instanceIds: rows.flatMap((row) => (row.instance_id ? [row.instance_id] : [])) };
  logCloud("cloud.ad_price.proof_window_restored", { userId: account.user_id, targets: moves.length });
  await syncAccountPrices(env, account, now, scope);
  await env.DB.batch(moves.map((move) => env.DB.prepare(raiseTargetSql("proof_at", "values (?, ?, ?, ?)")).bind(move.key, account.user_id, move.at, now)));
  await syncAccountPrices(env, account, now, scope);
}

/**
 * A repeat of this request's own proof (`ownTurn`): an earlier try wrote its
 * row and was cut. Its settle (`settleProof`) is one batch, so it landed in
 * full or not at all; a target whose window, in the column this request
 * names (the DAEX Free Models one for a Free Models card), is still below the
 * row's own start shows it never landed. Then it lands now, once: the
 * windows, the owner's day count, the account's first proof. A window already
 * there (the try was cut after its settle) moves nothing and counts nothing
 * again. A row with no target has no window to read: its day count is not
 * written twice, so a cut one stays uncounted.
 */
async function settleOwnRepeat(env: GravityEnv, account: AccountRow, proof: { chatId: string; turnId: string; kind: "reply" | "sent"; freeModel: boolean }, now: number): Promise<void> {
  const column = proof.freeModel ? "fm_proof_at" : "proof_at";
  const row = await env.DB.prepare(`
    select p.chat_id, p.turn_id, p.instance_id, p.phone_id, p.target_at, p.at, ti.${column} as instance_at, tp.${column} as phone_at
    from cloud_ad_proofs p
    left join cloud_ad_targets ti on ti.target = p.instance_id
    left join cloud_ad_targets tp on tp.target = 'phone:' || p.phone_id
    where p.user_id = ? and p.chat_id = ? and p.turn_id = ?
  `).bind(account.user_id, proof.chatId, proof.turnId).first<WrittenRow & { instance_at: number | null; phone_at: number | null }>();
  if (!row) return;
  const written = writtenProof(row);
  const behind = (written.instanceId != null && (row.instance_at ?? 0) < written.targetAt) || (written.phoneId != null && (row.phone_at ?? 0) < written.targetAt);
  if (!behind) return;
  const scope = { instanceIds: written.instanceId ? [written.instanceId] : [] };
  logCloud("cloud.ad_price.proof_window_restored", { userId: account.user_id, targets: Number(written.instanceId != null) + Number(written.phoneId != null) });
  await syncAccountPrices(env, account, now, scope);
  await settleProof(env, account.user_id, { kind: proof.kind, freeModel: proof.freeModel }, [written], now);
  await syncAccountPrices(env, account, now, scope);
}

/**
 * A message already counted under any chat (`msg:`, `new:` or covered,
 * `cov:`): a repeat. Its targets' ad windows are set back if a cut request
 * never wrote them.
 */
export async function repeatOfCountedMessage(env: GravityEnv, account: AccountRow, messageId: string, now: number): Promise<boolean> {
  const rows = await storedProofs(env, account.user_id, "p.turn_id in (?, ?, ?)", messageTurnIds(messageId));
  if (rows.length === 0) return false;
  await reassertProofs(env, account, rows, now);
  return true;
}

/**
 * The read of a new computer whose create's first message isn't counted yet
 * (`ad_first_proof`, counted by the next tick at the latest): its window from
 * the create, as `countStoredFirstProof` will count it (a row not adopted
 * yet too), so the price shown is the rate its reservation already gave it.
 */
function withStoredFirstProof(target: DecisionTarget | null, computer: Pick<ComputerRow, "created_at" | "ad_first_proof">): DecisionTarget | null {
  if (!readFirstProof(computer.ad_first_proof)) return target;
  const base: DecisionTarget = target ?? { proof_at: null, fm_proof_at: null, unverified_at: null, full_work: null, outside_at: null, outside_busy_at: null };
  return { ...base, proof_at: Math.max(base.proof_at ?? computer.created_at, computer.created_at) };
}

/** `cloud_computers.ad_first_proof` as written by the create's reservation (`[chat id, message id]`), or null. */
export function readFirstProof(value: string | null | undefined): { chatId: string; messageId: string } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string" ? { chatId: parsed[0], messageId: parsed[1] } : null;
  } catch {
    return null;
  }
}

/**
 * The first message a new computer's create was priced at the ad price for
 * (`ad_first_proof`, kept by its reservation): counted as its proof once, by
 * whichever comes first, the create itself, a replay of it (the create died
 * after the provider made the computer) or the minute tick (nobody asked
 * again), for the whole window from the reservation's time. Cleared only
 * once its window holds (a repeat sets back a window a cut create never
 * wrote, `countAdProof`). Never another message than the one the create's
 * gate checked, and never fails the caller.
 */
export async function countStoredFirstProof(env: GravityEnv, account: AccountRow, computer: Pick<ComputerRow, "instance_id" | "created_at" | "ad_first_proof">, now: number): Promise<void> {
  const proof = readFirstProof(computer.ad_first_proof);
  if (!proof || isPendingId(computer.instance_id)) return;
  try {
    // A window-opening message: its reservation took the room for it (`firstMessageRoom`), so only the day's proofs can refuse it.
    const answer = await countAdProof(env, account, { chatId: proof.chatId, turnId: `msg:${proof.messageId}`, kind: "sent", messageId: proof.messageId, freeModel: false, instanceId: computer.instance_id, phoneId: null, targetAt: computer.created_at }, now);
    await env.DB.prepare("update cloud_computers set ad_first_proof = null where instance_id = ? and ad_first_proof = ?").bind(computer.instance_id, computer.ad_first_proof).run();
    // Not counted for it (the day's proofs used meanwhile, or the message counted already for another
    // computer or phone): the computer leaves the ad rate its create gave it now, not at the next tick.
    if (!answer.counted) await syncAccountPrices(env, account, now, { instanceIds: [computer.instance_id] });
  } catch (error) {
    reportCloudFailure("cloud.ad_price.first_message_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * A Retry left the computer a launch's first message was counted for
 * (`restartFailedLaunch`: deleted, or kept as the person's computer when they
 * used it): that proof goes, with its day's count, so the Retry's create
 * counts the message once for the new computer, at the price with ads, and the
 * owner's report still counts one message once. A kept computer's window ends
 * with the proof (its `proof_at` falls back to its other proofs), so only the
 * new computer has the price with ads from that message. A message not counted
 * yet (still on the computer's row, `ad_first_proof`) moves the same way: the
 * Retry's create would otherwise find it held (`routes.ts` `reserveComputer`).
 *
 * A computer that ran at the price with ads keeps the window it opened in the
 * account's count (`OPEN_MESSAGES_A_DAY`): its proof turns into a released one
 * (`rel:`), which holds no window, and the Retry's create opens one more. Only
 * a computer that never ran at that price gives the room back.
 */
export async function releaseFirstProof(env: GravityEnv, userId: string, instanceId: string, messageId: string, now: number): Promise<void> {
  try {
    const ran = await env.DB.prepare(`
      select (exists (select 1 from cloud_computer_days where instance_id = ?1 and ad_ms > 0)
        or exists (select 1 from cloud_computers where instance_id = ?1 and ad_full_milli is not null and awake_since is not null and awake_since < ?2)) as ran
    `).bind(instanceId, now).first<{ ran: number }>();
    const keepsRoom = Boolean(ran?.ran);
    const released = await releaseFirstProofRows(env, userId, instanceId, messageId, keepsRoom);
    const stored = "ad_first_proof is not null and case when json_valid(ad_first_proof) then json_extract(ad_first_proof, '$[1]') end = ?3";
    const results = await env.DB.batch([
      // Its window counted from the create, as the reservation took it (`accountOpeningsSql`).
      ...(keepsRoom
        ? [env.DB.prepare(`
          insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at)
          select ?2, json_extract(ad_first_proof, '$[0]'), '${RELEASED_PREFIX}' || ?1 || ':' || ?3, 'sent', ?1, null, created_at, null
          from cloud_computers where instance_id = ?1 and user_id = ?2 and ${stored}
          on conflict (user_id, chat_id, turn_id) do nothing
        `).bind(instanceId, userId, messageId)]
        : []),
      env.DB.prepare(`update cloud_computers set ad_first_proof = null where instance_id = ?1 and user_id = ?2 and ${stored}`).bind(instanceId, userId, messageId),
    ]);
    const unstored = results[results.length - 1];
    if (!released && !unstored?.meta?.changes) return;
    // A kept computer goes back to the full price at once; nothing for a deleted one.
    await syncAccountPrices(env, await loadAccount(env, userId, now), now, { instanceIds: [instanceId] });
  } catch (error) {
    // Never fails the Retry: at worst its computer starts at the full price, as before.
    reportCloudFailure("cloud.ad_price.first_proof_release_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

async function releaseFirstProofRows(env: GravityEnv, userId: string, instanceId: string, messageId: string, keepsRoom: boolean): Promise<boolean> {
  const counted = await env.DB.prepare("select chat_id, turn_id, kind, phone_id, at from cloud_ad_proofs where user_id = ? and instance_id = ? and kind = 'sent' and turn_id in (?, ?, ?)")
    .bind(userId, instanceId, ...messageTurnIds(messageId))
    .all<{ chat_id: string; turn_id: string; kind: "reply" | "sent"; phone_id: string | null; at: number }>();
  const rows = counted.results ?? [];
  if (rows.length === 0) return false;
  const windowMs = adTerms(await readCloudSettings(env)).windowMinutes * 60_000;
  const released = `${RELEASED_PREFIX}${instanceId}:${messageId}`;
  await env.DB.batch([
    ...rows.flatMap((row) => [
      // Lowered only while the row is still there: two releases of one row lower it once.
      env.DB.prepare(`
        update cloud_sponsored_days set count = count - 1 where day = ? and user_id = '*' and kind = ? and count > 0
          and exists (select 1 from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ?)
      `).bind(utcDay(row.at), `${row.kind === "reply" ? "proof" : "sent"}:${productOf({ instanceId, phoneId: row.phone_id }, false)}`, userId, row.chat_id, row.turn_id),
      // A window it opened stays counted (at its own time); a covered row opened none.
      ...(keepsRoom && !row.turn_id.startsWith(COVERED_PREFIX)
        ? [env.DB.prepare("update or ignore cloud_ad_proofs set turn_id = ?, target_at = null where user_id = ? and chat_id = ? and turn_id = ?").bind(released, userId, row.chat_id, row.turn_id)]
        : []),
      env.DB.prepare("delete from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ?").bind(userId, row.chat_id, row.turn_id),
    ]),
    // From the proofs left, each at its own window start (`proofTargetAt`, the same rule in SQL): an unsaved chat's proof keeps its short window.
    env.DB.prepare(`
      update cloud_ad_targets set proof_at = (
        select max(coalesce(p.target_at, case when substr(p.turn_id, 1, 4) = 'new:' then min(p.at, p.at - ? + ?) else p.at end)) from cloud_ad_proofs p
        where p.user_id = ? and p.instance_id = ? and ${NOT_A_PROOF}
      ) where target = ?
    `).bind(windowMs, UNSAVED_CHAT_WINDOW_MS, userId, instanceId, instanceId),
  ]);
  return true;
}

/* ---- The brain's full-price work ---- */

/** Whether Pricing v3 reaches this account now: at `off` (and for others at `testers`) nothing new is kept. */
async function v3Reaches(env: GravityEnv, userId: string): Promise<boolean> {
  return pricingV3Reaches(env, userId, await pricingV3Mode(env));
}

/**
 * The newest activity report of a computer's brain (`POST .../activity`, one
 * sent late never comes here): the full-price work it names, and the turn of
 * an outside agent's message. A report with an agent running after that
 * message means its turn began; the next one with no agent and no full-price
 * work ends the hold. Not the brain's busy flag: a waiting provider sign-in
 * or a lane launch keeps the brain busy (and the computer awake) with no
 * agent, and must not hold the full price. A report written before the
 * message (`reportedAt`, the computer's clock; sent before it, arriving
 * after) neither begins nor ends its turn. A computer clock far behind can
 * miss the begin: the hold then ends as for a turn that never began
 * (`OUTSIDE_AGENT_NO_TURN_MS`). Moves the computer to the price it now has.
 * Never fails the report.
 */
export async function noteActivityReport(env: GravityEnv, computer: ComputerRow, report: Pick<CloudComputerActivityReport, "runningAgents" | "fullPriceWork" | "reportedAt">, now: number): Promise<void> {
  try {
    const work = report.fullPriceWork ?? [];
    // None (an older brain leaves the field out, which means none too) only clears what was kept, and
    // never adds a row. Work is kept only while Pricing v3 reaches the account: nothing kept at `off`
    // turns into a price when it comes on (the brain reports again on its next change).
    const keep = work.length > 0 && (await v3Reaches(env, computer.user_id));
    const turnBegan = report.runningAgents > 0;
    const turnEnded = !turnBegan && work.length === 0;
    const statements = [
      keep
        ? env.DB.prepare(`
          insert into cloud_ad_targets (target, user_id, full_work, full_work_at, updated_at) values (?, ?, ?, ?, ?)
          on conflict (target) do update set full_work = excluded.full_work, full_work_at = excluded.full_work_at, updated_at = excluded.updated_at
            where coalesce(cloud_ad_targets.full_work, '[]') <> excluded.full_work
        `).bind(computer.instance_id, computer.user_id, JSON.stringify(work), now, now)
        : env.DB.prepare("update cloud_ad_targets set full_work = '[]', full_work_at = ?, updated_at = ? where target = ? and coalesce(full_work, '[]') <> '[]'")
          .bind(now, now, computer.instance_id),
      ...(turnBegan
        ? [env.DB.prepare("update cloud_ad_targets set outside_busy_at = ? where target = ? and outside_at <= ? and outside_busy_at is null").bind(now, computer.instance_id, report.reportedAt)]
        : turnEnded
          ? [env.DB.prepare("update cloud_ad_targets set outside_at = null, outside_busy_at = null, updated_at = ? where target = ? and outside_at <= ? and outside_busy_at is not null").bind(now, computer.instance_id, report.reportedAt)]
          : []),
    ];
    const [worked, turned] = await env.DB.batch(statements);
    // A turn that began changes no price; its end, or new work, does.
    if (worked?.meta?.changes || (turnEnded && turned?.meta?.changes)) await syncComputerPrice(env, computer, now);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.work_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * An outside agent (DAEX MCP) sent a message to a chat on this computer
 * through the account server (`origin: "mcp"`), or made the computer: the
 * full price until the brain's report after the turn it starts that shows
 * no agent running (`noteActivityReport`), or `OUTSIDE_AGENT_NO_TURN_MS`
 * with no turn at all.
 * Nothing while Pricing v3 doesn't reach the account. Never fails the caller.
 */
export async function noteOutsideAgentWork(env: GravityEnv, computer: Pick<ComputerRow, "instance_id" | "user_id">, now: number): Promise<void> {
  try {
    if (!(await v3Reaches(env, computer.user_id))) return;
    await env.DB.prepare(`
      insert into cloud_ad_targets (target, user_id, outside_at, outside_busy_at, updated_at) values (?, ?, ?, null, ?)
      on conflict (target) do update set outside_at = excluded.outside_at, outside_busy_at = null, updated_at = excluded.updated_at
    `).bind(computer.instance_id, computer.user_id, now, now).run();
    await syncComputerPrice(env, computer, now);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.outside_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Routed cards (`sponsoredCards.ts`): for each of these computers of the
 * account, its price now (as the account read shows it, the brain's work while
 * it is awake included), when its ad time ends (null: it has none), and
 * whether it has two prices at all. Reads only; moves nothing.
 */
export async function adTimesOf(env: GravityEnv, account: AccountRow, computers: readonly ComputerRow[], now: number): Promise<Array<{ computer: ComputerRow; decision: PriceDecision; until: number | null; twoPrices: boolean }>> {
  if (computers.length === 0) return [];
  const { ctx } = await adContextFor(env, account);
  if (!ctx.v3) return [];
  const targets = await targetsOf(env, computers.map((computer) => computer.instance_id));
  return computers.map((computer) => {
    const rates = computerRatesMilli(computer, ctx);
    const smallLook = isChargedSmall(rates);
    const target = withStoredFirstProof(targets.get(computer.instance_id) ?? null, computer);
    const awake = computer.awake_since != null && isMeteredStatus(computer.status) ? computer.awake_since : null;
    return { computer, decision: decidePrice(target, ctx, awake, now, { smallLook }), until: adWindow(target, ctx, smallLook).until, twoPrices: rates.fullMilli !== rates.adMilli };
  });
}

/** One computer on the price it has now, after its brain, an outside agent or a resize changed what decides it. */
export async function syncComputerPrice(env: GravityEnv, computer: Pick<ComputerRow, "instance_id" | "user_id">, now: number): Promise<void> {
  const account = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(computer.user_id).first<AccountRow>();
  if (account) await syncAccountPrices(env, account, now, { instanceIds: [computer.instance_id] });
}

/**
 * What a wake needs to go on its price in the wake's own batch: read before
 * the batch (the account's terms, the computer's proofs and reports), then
 * the statements for the computer as the wake left it (awake from `now`), so
 * no minute after the wake runs at the rate it slept at. Null while Pricing v3
 * doesn't reach the account and the computer is on no ad rate (one settings
 * read), or when the read fails: the next tick puts it right.
 */
export async function readWakePrice(env: GravityEnv, computer: ComputerRow): Promise<((awake: ComputerRow, now: number) => D1PreparedStatement[]) | null> {
  try {
    const settings = await readCloudSettings(env);
    if ((await pricingV3Mode(env, settings)) === "off" && computer.ad_full_milli == null) return null;
    const account = await env.DB.prepare("select * from cloud_accounts where user_id = ?").bind(computer.user_id).first<AccountRow>();
    if (!account) return null;
    const { ctx } = await adContextFor(env, account, await pricingSwitches(env, settings));
    if (!ctx.v3 && computer.ad_full_milli == null) return null;
    const target = (await targetsOf(env, [computer.instance_id])).get(computer.instance_id) ?? null;
    return (awake, now) => computerPriceStatements(env, awake, target, ctx, now);
  } catch (error) {
    reportCloudFailure("cloud.ad_price.wake_read_failed", { instanceId: computer.instance_id, message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}

/**
 * The rate `computer` would wake at now under Pricing v3 (asleep, so its
 * brain's work doesn't count), for the 0-credit check (`routes.ts`
 * `wakeBlocker`), or null while Pricing v3 doesn't reach the account.
 */
export async function wakeRateMilli(env: GravityEnv, account: AccountRow, computer: ComputerRow, now: number): Promise<number | null> {
  const settings = await readCloudSettings(env);
  if ((await pricingV3Mode(env, settings)) === "off") return null;
  const { ctx } = await adContextFor(env, account, await pricingSwitches(env, settings));
  if (!ctx.v3) return null;
  const rates = computerRatesMilli(computer, ctx);
  if (rates.fullMilli === rates.adMilli) return rates.fullMilli;
  const target = (await targetsOf(env, [computer.instance_id])).get(computer.instance_id) ?? null;
  return decidePrice(target, ctx, null, now, { smallLook: isChargedSmall(rates) }).now === "ad" ? rates.adMilli : rates.fullMilli;
}

/**
 * How Free's Small keeps working with no credits left, under Pricing v3:
 * `ads_on` (a person's message wakes it at the price with ads, `routes.ts`),
 * `ads_off` (ads are offered: with them on it would), or null (another plan,
 * Pricing v3 or the ad switch not reaching the account, or no ads in the
 * country its ads answer came from). For the credits emails and the
 * `out_of_hours` refusal, which have no request. Only the settings read at `off`.
 */
export async function freeSmallWayOut(env: GravityEnv, account: AccountRow): Promise<"ads_on" | "ads_off" | null> {
  if (!freeRuleCharges(account)) return null;
  const settings = await readCloudSettings(env);
  if ((await pricingV3Mode(env, settings)) === "off") return null;
  const { ctx, consent } = await adContextFor(env, account, await pricingSwitches(env, settings));
  if (!ctx.v3 || !ctx.adsReach || !adsCountryHas(env, consent?.country ?? null)) return null;
  // With no request, where ads start on can't be told: a yes with the notice seen, or a notice delivered
  // there with no no since (a header request's refusal is worded for its place, `routes.ts`).
  return adsOnOf(consent, account) || (consent?.consent !== "declined" && account.ad_notice_shown_at != null) ? "ads_on" : "ads_off";
}

/* ---- What the apps read ---- */

/** Whether this request's country has ads (Gravity's countries; an unknown one, a local run, counts). */
export type AdsWhere = { available: boolean };

/** Pure: one target's `CloudPrice`, with the reason a person reads where they are. */
export function priceOf(decision: PriceDecision, rates: V3Rate, here: AdsWhere): CloudPrice {
  const ad = decision.now === "ad";
  const reason: CloudFullPriceReason | null = ad ? null : !here.available ? "no_ads_here" : decision.reason;
  return {
    now: ad ? "ad" : "full",
    reason,
    adUntil: ad ? decision.adUntil : null,
    rateMilli: ad ? rates.adMilli : rates.fullMilli,
    otherRateMilli: ad ? rates.fullMilli : rates.adMilli,
  };
}

/**
 * `CloudAccountState.pricing` and the catalog's terms, or undefined while
 * Pricing v3 doesn't reach the account (one settings read at `off`: the
 * account read runs on every app's poll). `available`: the request's country
 * has ads.
 */
export async function pricingAccountState(
  env: GravityEnv,
  account: AccountRow,
  computers: readonly ComputerRow[],
  who: SponsoredRequester,
  available: boolean,
  knowsV3: boolean,
  now: number,
): Promise<{ state: CloudPricingState; catalog: V3CatalogTerms } | undefined> {
  const settings = await readCloudSettings(env);
  if ((await pricingV3Mode(env, settings)) === "off") return undefined;
  const { ctx, consent } = await adContextFor(env, account, await pricingSwitches(env, settings));
  if (!ctx.v3) return undefined;
  const live = await env.DB.prepare("select phone_id, rate_milli from cloud_phones where user_id = ? and state = 'live' and credits = 1 order by created_at desc limit 1")
    .bind(account.user_id).first<{ phone_id: string; rate_milli: number | null }>();
  const targets = await targetsOf(env, [...computers.map((computer) => computer.instance_id), ...(live ? [phoneTarget(live.phone_id)] : [])]);
  const here: AdsWhere = { available: available && ctx.adsReach };
  const ads: CloudAdsState = {
    available: here.available,
    on: ctx.adsReach && adsOnHere(env, consent, account, who, knowsV3, now),
    startsOn: here.available && startsOnFor(env, who),
    noticeSeen: consent?.notice_seen_at != null,
    noticeDue: knowsV3 && here.available && account.ad_notice_shown_at == null && toldHere(env, consent, who) && !(yesHolds(env, consent, who) && adsOnOf(consent, account)),
    discountPct: ctx.discountPct,
    windowMinutes: Math.round(ctx.windowMs / 60_000),
  };
  // The price charged now, account-wide (a window another place's proof opened holds). At the full
  // price with ads off for this request, the reason is the one ads off gives (`ads_off` first).
  const offCtx: AdContext = { ...ctx, adsOn: false };
  const decide = (target: DecisionTarget | null, awake: number | null, smallLook = false): PriceDecision => {
    const decision = decidePrice(target, ctx, awake, now, { smallLook });
    return decision.now === "full" && !ads.on ? decidePrice(target, offCtx, awake, now, { smallLook }) : decision;
  };
  const computerPrices: CloudComputerPrice[] = computers.map((computer) => {
    const awake = computer.awake_since != null && isMeteredStatus(computer.status) ? computer.awake_since : null;
    const rates = computerRatesMilli(computer, ctx);
    const decision = decide(withStoredFirstProof(targets.get(computer.instance_id) ?? null, computer), awake, isChargedSmall(rates));
    return { instanceId: computer.instance_id, ...priceOf(decision, rates, here) };
  });
  const phone = live
    ? { phoneId: live.phone_id, ...priceOf(decide(targets.get(phoneTarget(live.phone_id)) ?? null, null), phoneRatesMilli(live.rate_milli, ctx.discountPct), here) }
    : null;
  return { state: { creditScale: CREDIT_SCALE, ads, computers: computerPrices, phone }, catalog: { discountPct: ctx.discountPct, smallFullMilli: smallFullMilli(ctx), freeSmallMilli: smallFullMilli({ ...ctx, freeRule: true }) } };
}

/* ---- The public read for the website ---- */

const PUBLIC_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-max-age": "86400",
  "cache-control": "no-store",
} as const;

export const isPublicPricingRequest = (url: URL): boolean => url.pathname.replace(/\/+$/, "") === CLOUD_PUBLIC_PRICING_PATH;

/**
 * `GET /public/pricing` (`CloudPublicPricing`): no auth, CORS `*`, never
 * cached. `pricingV3` only at `all` (a tester's prices stay theirs); `mac`
 * only while `mac_computers` is `all`; `ads` only where the request's country
 * has ads and the ad switch reaches everyone. One settings read, kept in the isolate for 15 s.
 */
export async function handlePublicPricing(request: Request, env: GravityEnv): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PUBLIC_HEADERS });
  if (request.method !== "GET") return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found." } }), { status: 404, headers: { ...PUBLIC_HEADERS, "content-type": "application/json" } });
  const answer = await publicPricing(env, request).catch((error: unknown) => {
    reportCloudFailure("cloud.ad_price.public_failed", { message: error instanceof Error ? error.message : "unknown" });
    return { pricingV3: false } satisfies CloudPublicPricing;
  });
  return new Response(JSON.stringify(answer), { status: 200, headers: { ...PUBLIC_HEADERS, "content-type": "application/json" } });
}

/** The settings `GET /public/pricing` reads, kept in the isolate a few seconds: the read has no auth and no rate limit. */
let publicSettings: { at: number; settings: CloudSettings } | null = null;
const PUBLIC_SETTINGS_MS = 15_000;

async function publicPricing(env: GravityEnv, request: Request): Promise<CloudPublicPricing> {
  const now = Date.now();
  if (!publicSettings || now - publicSettings.at > PUBLIC_SETTINGS_MS || now < publicSettings.at) publicSettings = { at: now, settings: await readCloudSettings(env) };
  const { settings } = publicSettings;
  if ((await pricingV3Mode(env, settings)) !== "all") return { pricingV3: false };
  // The cloud Mac only while its switch, in force, reaches everyone (`macMode`: held under its ceiling and the NoMac key).
  const mac = (await macMode(env, settings)) === "all";
  const who = sponsoredRequester(request);
  const terms = adTerms(settings);
  // A visitor is a new Free account that isn't a tester: the ad switch reaches it only at `all`.
  const adsReach = (await gravitySwitches(env, settings)).mode === "all";
  const freeSmallMilli = smallFullMilli({ adsReach, freeRule: true, discountPct: terms.discountPct });
  if (!adsReach || who.country == null || !adsCountryHas(env, who.country)) return { pricingV3: true, mac, freeSmallMilli, ads: null };
  return { pricingV3: true, mac, freeSmallMilli, ads: { startsOn: startsOnFor(env, who), discountPct: terms.discountPct, adWindowMinutes: terms.windowMinutes } };
}

/* ---- The owner's report: ad income against what the discount costs ---- */

/** What one thousandth of a credit is worth: the price of an extra credit (4 cents a Medium-hour, `EXTRA_HOUR_MICROS`). */
const MICROS_PER_MILLI = EXTRA_HOUR_MICROS.plus / 1000;

export type AdPriceProductReport = {
  product: string;
  /** Finished replies that asked for an ad and counted as proofs. */
  replies: number;
  /** Messages sent that counted as proofs. */
  messages: number;
  /** A person's Start, Wake or Try again presses that counted as proofs. */
  starts: number;
  /** Credits the ad price took off (thousandths), and their worth at the extra-credit price (micros). */
  discountMilli: number;
  discountMicros: number;
  /** Hours computers ran at the ad price, and at the full price (computers only). */
  adHours: number | null;
  fullHours: number | null;
  /** The ad income attributed by its share of the replies' ad requests (micros), or null when the partner's report can't be read. */
  incomeMicros: number | null;
};

/**
 * `POST /cloud/owner/ad-price` `{ days? }`: for the last `days` UTC days, by
 * product, the proofs, what the ad price took off (and its worth at the
 * extra-credit price), and the ad income attributed by each product's share
 * of the replies that asked for an ad. So the owner sets `ad_discount_pct`
 * from data.
 */
export async function adPriceReport(env: GravityEnv, now: number, days: number) {
  const since = utcDay(now - (days - 1) * 24 * 60 * 60_000);
  const until = utcDay(now);
  const sinceMs = Date.parse(`${since}T00:00:00Z`);
  const untilMs = Date.parse(`${until}T00:00:00Z`) + 24 * 60 * 60_000;
  const [counts, computers, phones, settings] = await Promise.all([
    env.DB.prepare("select kind, sum(count) as total from cloud_sponsored_days where user_id = '*' and day >= ? and day <= ? and (kind like 'proof:%' or kind like 'sent:%' or kind like 'start:%') group by kind")
      .bind(since, until).all<{ kind: string; total: number }>(),
    env.DB.prepare("select coalesce(sum(ad_discount_milli), 0) as discount, coalesce(sum(ad_ms), 0) as ms, coalesce(sum(metered_ms), 0) as metered from cloud_computer_days where day >= ? and day <= ?")
      .bind(since, until).first<{ discount: number; ms: number; metered: number }>(),
    env.DB.prepare("select coalesce(sum(ad_saved_milli), 0) as discount from cloud_phones where created_at >= ? and created_at < ?")
      .bind(sinceMs, untilMs).first<{ discount: number }>(),
    readCloudSettings(env),
  ]);
  const count = new Map((counts.results ?? []).map((row) => [row.kind, row.total]));
  const income = await gravityIncomeMicros(env, since, until);
  const hours = (ms: number) => Math.round((ms / 3_600_000) * 10) / 10;
  const products = ["linux", "phone", "free_model"];
  const replies = products.reduce((sum, product) => sum + (count.get(`proof:${product}`) ?? 0), 0);
  const rows: AdPriceProductReport[] = products.map((product) => {
    const discountMilli = product === "linux" ? computers?.discount ?? 0 : product === "phone" ? phones?.discount ?? 0 : 0;
    const share = replies > 0 ? (count.get(`proof:${product}`) ?? 0) / replies : 0;
    return {
      product,
      replies: count.get(`proof:${product}`) ?? 0,
      messages: count.get(`sent:${product}`) ?? 0,
      starts: count.get(`start:${product}`) ?? 0,
      discountMilli,
      discountMicros: Math.round(discountMilli * MICROS_PER_MILLI),
      adHours: product === "linux" ? hours(computers?.ms ?? 0) : null,
      fullHours: product === "linux" ? hours(Math.max(0, (computers?.metered ?? 0) - (computers?.ms ?? 0))) : null,
      incomeMicros: income == null ? null : Math.round(income * share),
    };
  });
  return { days, since, mode: await pricingV3Mode(env, settings), ...adTerms(settings), products: rows, incomeMicros: income };
}

/** The partner's ad revenue over these UTC days, in micros, or null when it can't be read. */
async function gravityIncomeMicros(env: GravityEnv, from: string, to: string): Promise<number | null> {
  const key = env.GRAVITY_API_KEY?.trim();
  if (!key) return null;
  try {
    const response = await fetch(`${PLATFORM_URL}/publisher-dashboard/stats?start_date=${from}&end_date=${to}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const body = await response.json() as Record<string, unknown>;
    return typeof body.totalRevenue === "number" ? Math.round(body.totalRevenue * 1_000_000) : null;
  } catch {
    return null;
  }
}

/** The daily report's line: yesterday's ad price by product. Empty while Pricing v3 is off and nothing was counted. */
export async function adPriceReportLines(env: GravityEnv, day: string): Promise<string[]> {
  const report = await adPriceReport(env, Date.parse(`${day}T12:00:00Z`), 1);
  const any = report.products.some((row) => row.replies + row.messages + row.starts + row.discountMilli > 0);
  if (report.mode === "off" && !any) return [];
  const money = (micros: number | null) => (micros == null ? "unknown" : `$${(micros / 1_000_000).toFixed(2)}`);
  const parts = report.products.filter((row) => row.replies + row.messages + row.starts + row.discountMilli > 0)
    .map((row) => `${row.product} ${row.replies} replies + ${row.messages} messages + ${row.starts} starts, discount ${money(row.discountMicros)}${row.adHours != null ? ` over ${row.adHours} h (${row.fullHours} h at the full price)` : ""}, ad income ${money(row.incomeMicros)}`);
  return [`Ad price (${report.mode}, ${report.discountPct}% off, ${report.windowMinutes} min): ${parts.length ? parts.join("; ") : "nothing counted"}.`];
}
