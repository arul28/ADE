import { gravityAds, type ModelUsage } from "@gravity-ai/api";
import { sha256Hex } from "../sinkUtils";
import {
  CLOUD_PATHS,
  CLOUD_SPONSORED_CHOICES,
  CLOUD_SPONSORED_DEVICE_TYPES,
  CLOUD_SPONSORED_FORMATS,
  CLOUD_SPONSORED_MESSAGE_MAX_CHARS,
  CLOUD_SPONSORED_NEED_MAX_CHARS,
  CLOUD_SPONSORED_OSES,
  CLOUD_SPONSORED_RENDERERS,
  CLOUD_SPONSORED_SURFACES,
  CLOUD_SPONSORED_TRACKING,
  type CloudSponsoredAdAnswer,
  type CloudSponsoredConsent,
  type CloudSponsoredDevice,
  type CloudSponsoredFormat,
  type CloudSponsoredSurface,
  type CloudSponsoredIndexAnswer,
  type CloudSponsoredMessage,
  type CloudSponsoredNoAdReason,
  type CloudSponsoredState,
} from "./contract";
import { readClerkUser } from "./email";
import { FAVICON_TIMEOUT_MS, adOfGravity, inlineFavicon, modelUsageOf, pickOfIndex } from "./gravityAd";
import { STALE_CLAIM_MS, TURN_TTL_MS, claimRetry, claimTurn, markTurnShown, readTurn, releaseTurn, saveTurn, type StoredTurn } from "./sponsoredTurns";
import { ROW_ID, UNREADABLE_REQUEST_MESSAGE, badRequest, fail, json, knowsPricingV3, readJson, shortString } from "./http";
import { utcDay } from "./plans";
import { readCloudSettings, type CloudSettings } from "./settings";
import {
  countryCodesOf,
  gpcOptsOut,
  gpcOverrides,
  readConsent,
  shownAnswer,
  requestNetwork,
  sponsoredRequester,
  startsOnFor,
  startsOnNow,
  yesHolds,
  yesNeedsConfirm,
  type ConsentRow,
  type SponsoredRequester,
} from "./sponsoredConsent";
import { noteSmallLook, smallFreeFrom, smallLookNetwork, smallStateOf, syncSmallRates } from "./sponsoredSmall";
import { readFreeModelMeter, throttleOf } from "./freeModelsMeter";
import type { CloudWaitUntil } from "./analytics";
import { gravitySwitches, inferenceReaches, inferenceSwitch, isTester, pricingV3Mode, pricingV3Reaches, switchReaches, type Switches } from "./sponsoredSwitch";
import { adsOnHere, adsOnOf, cloudNetworkOf, isServerRowId, markNoticeShown, toldHere, countAdProof, nextProofDayAt, noteCloudNetworkProof, noteSendCardRequest, noteUnverified, syncAccountPrices, startMeterOverOnce, turnRequestTargets, type ProofAnswer, type ProofTargets } from "./adPrice";
import { handleSent, handleStarted } from "./adProof";
import { sendOwnerAlert } from "./blocks";
import { ROUTED_AFTER_NO_CARD_MS, ROUTED_KEY_PREFIX, TIMED_KEY_PREFIX, cardRulesOf, claimCardSlot, isServerCardKey, namedByTurn, owedRoutedCard, releaseCardSlot, serverKeySql, slotRetryInMs, slotWaitMs, timedTurnOf, type CardRules, type CardSlot } from "./sponsoredCards";
import { freeYesHolds, honorFreeGpc, outsideInferenceCountries, readFreeConsent, readFreeModelChat } from "./freeModelsConsent";
import {
  loadAccount,
  logCloud,
  ownedComputer,
  reportCloudFailure,
  shownPlanIdOf,
  type AccountRow,
  type CloudEnv,
} from "./store";
import { PRODUCT_NAME_PATTERN } from "../../../desktop/src/shared/brandNames";

/**
 * Gravity (trygravity.com): sponsored cards under finished replies, and the
 * Index's service picks for agents, in the Free plan's ADE Cloud chats
 * (`docs/features/ade-cloud/README.md`, "Sponsored cards and the Index").
 * Account-wide, so it lives here:
 * this Worker holds the key, decides who sees a card, records the consent and
 * counts the requests. Desktop, web and phone only ask and draw.
 *
 * Who sees one, all checked here on every request:
 * - the switch: `off` (the default; nothing is sent, the account state
 *   leaves `sponsored` out), `testers` (accounts in `cloud_sponsored_testers`
 *   only) or `all`. It is the instant `gravity_ads` setting (`settings.ts`),
 *   held under the deploy variable `GRAVITY_ADS` (`off` there is a hard off);
 * - the Free plan (a paid plan, a `past_due` one too, never sees one), or
 *   the account test tool's plan (`shownPlanIdOf`);
 * - the person's country (`GRAVITY_COUNTRIES`, by default US, CA, GB and AU);
 * - the account's yes to the one-time question (`cloud_sponsored_consent`),
 *   or, where cards start on (`GRAVITY_DEFAULT_ON_COUNTRIES`, the US by
 *   default), the yes saved once the person was told they are on
 *   (`startsOnFor`);
 * - a chat on one of the account's own ADE Cloud computers: never a chat on
 *   the person's own machine, whatever the plan.
 *
 * A chat ADE Free Models served (`freeModels.ts`) is the exception: its cards
 * pay for its model, so it gets them on any plan and any machine, with the
 * account's yes to ADE Free Models instead (`freeModelAdGate`).
 *
 * Gravity's test ads (`testAd`) are on until the `gravity_live` setting is
 * `on` and the deploy variable `GRAVITY_LIVE` is `1`: free and never paid.
 * They count against each account's own daily limits like live requests, but
 * never against the ceiling on live requests (`GRAVITY_DAILY_LIMIT`).
 *
 * How DAEX asks: one request per turn (asked when the turn's message is
 * sent, while the model works, and shown at the reply's end; asking again
 * reads the stored answer), and a second only when the send's got no card
 * (`claimRetry`); plus, behind their own settings, one per timed or routed
 * slot (`sponsoredCards.ts`); the end user's IP and user agent forwarded with
 * `device_type` and `os`, the request made through Gravity's own SDK
 * (`gravityAds`), nothing rewarded for a view or a click, and an optional
 * ceiling on live requests a day (`GRAVITY_DAILY_LIMIT`, shared by ads and
 * the Index; unset means none). No chat text is kept: a card's own fields
 * only.
 */

export type GravityEnv = CloudEnv & {
  /** Secret. Gravity's publisher key: ads, the Index and the reports. Unset: everything here is off. */
  GRAVITY_API_KEY?: string;
  /** The highest the `gravity_ads` setting may go: `off` (default, a hard off), `testers` or `all`. */
  GRAVITY_ADS?: string;
  /** `1` lets the `gravity_live` setting turn on real ads and real Index picks. Anything else: Gravity's test ads only. */
  GRAVITY_LIVE?: string;
  /** Countries (ISO alpha-2, comma-separated) where cards show. Default `US,CA,GB,AU`. */
  GRAVITY_COUNTRIES?: string;
  /**
   * Countries where cards start on: the person is told they are on and can
   * turn them off, instead of being asked first. Default `US`; an empty value
   * turns this off, so every country is asked.
   */
  GRAVITY_DEFAULT_ON_COUNTRIES?: string;
  /** Optional: live requests a UTC day, ads and Index together, before ADE stops asking. Unset: no ceiling (the contract has no daily limit). */
  GRAVITY_DAILY_LIMIT?: string;
  /** Secret. Gravity's inference key (`gr_inf_…`) for ADE Free Models (`freeModels.ts`). Unset: ADE Free Models are off. */
  GRAVITY_INFERENCE_KEY?: string;
  /** The highest the `gravity_inference` setting may go: `off` (default, a hard off), `testers` or `all`. */
  GRAVITY_INFERENCE?: string;
  /** Countries (ISO alpha-2, comma-separated) where ADE Free Models run. Default `US,CA`, where Gravity serves them. */
  GRAVITY_INFERENCE_COUNTRIES?: string;
  /** Gravity's inference API. Default `https://inference.trygravity.ai/v1`. */
  GRAVITY_INFERENCE_BASE?: string;
  /** Secret. The paid fallback's key (`freeModelsFallback.ts`). Unset: the fallback is off. */
  OPENROUTER_FREE_MODELS_KEY?: string;
  /** The highest the `free_models_fallback` setting may go: `off` (default, a hard off), `on` or `only`. */
  FREE_MODELS_FALLBACK?: string;
  /** The highest the `pricing_v3` setting may go (`adPrice.ts`): `off` (default, a hard off), `testers` or `all`. */
  PRICING_V3?: string;
  /** The highest the `gravity_timed_cards` and `gravity_routed_cards` settings may go (`sponsoredCards.ts`): `off` (default, a hard off), `testers` or `all`. */
  GRAVITY_CARDS?: string;
};

const INDEX_URL = "https://index.trygravity.com/search";
export const PLATFORM_URL = "https://platform.trygravity.com";
export const INDEX_REPORT_URL = "https://api-interface.trygravity.com/index/attributions";
const REQUEST_TIMEOUT_MS = 4_000;
/** A person "has the chat open" when a client of theirs said so this recently. */
const SPONSORED_VIEWER_FRESH_MS = 10 * 60_000;
/** Ad requests one account may make a UTC day: a busy day of work, never a loop. */
const ACCOUNT_DAILY_ADS = 120;
/** Index searches one account may make a UTC day. */
const ACCOUNT_DAILY_INDEX = 20;
/** Card requests one account may make a UTC day in ADE Free Models chats (their own count, `fm_ad`). */
const ACCOUNT_DAILY_FREE_MODEL_ADS = 400;
export const ALL = "*";
const INDEX_CONTEXT_MESSAGES = 6;
/** Where Gravity fills real ads (Gravity, 2026-11-24): the US, Canada, the UK and Australia. */
const DEFAULT_COUNTRIES = ["US", "CA", "GB", "AU"];

/**
 * Gravity's placement for each format, and the slug part of its id: each
 * surface and format is its own registered placement, `ade-<surface>-<slug>`
 * (registered 2026-11-24 with Gravity's placements API), so Gravity reports
 * each one apart. An inline sentence keeps its ad text short.
 */
export const PLACEMENTS: Record<CloudSponsoredFormat, { placement: "below_response" | "bottom_page" | "inline_response"; slug: string; maxChars?: number }> = {
  below_reply: { placement: "below_response", slug: "below" },
  above_prompt: { placement: "bottom_page", slug: "above-prompt" },
  inline: { placement: "inline_response", slug: "inline", maxChars: 120 },
};

/** Whether a country is outside `GRAVITY_COUNTRIES`. An unknown one (no Cloudflare data) is inside. */
function outsideCountryList(env: GravityEnv, country: string | null): boolean {
  return Boolean(country) && !countriesOf(env).includes(country!);
}

/**
 * Whether the caller is outside the countries cards are shown in. While ads
 * are Gravity's test ads, a tester is inside from anywhere: test ads pay
 * nobody, and the owner tests from wherever they are. (The Index has no test
 * mode, so it checks the list itself.)
 */
async function outsideCountries(env: GravityEnv, account: AccountRow, country: string | null, switches: Switches): Promise<boolean> {
  if (!outsideCountryList(env, country)) return false;
  return switches.live || !(await isTester(env, account.user_id));
}

/** Whether this country has ads (Gravity's countries); an unknown one (no Cloudflare data, a local run) does. For the price row. */
export const adsCountryHas = (env: GravityEnv, country: string | null): boolean => !outsideCountryList(env, country);

function countriesOf(env: GravityEnv): string[] {
  const list = countryCodesOf(env.GRAVITY_COUNTRIES);
  return list.length ? list : DEFAULT_COUNTRIES;
}

/**
 * Why this account sees no card now, or null when it may. The country is the
 * request's; an unknown one (no Cloudflare data) passes, so local runs work.
 */
export async function blockedReason(env: GravityEnv, account: AccountRow, country: string | null, switches?: Switches, v3 = false): Promise<CloudSponsoredNoAdReason | null> {
  const read = switches ?? (await gravitySwitches(env));
  if (!(await switchReaches(env, account, read.mode))) return "off";
  // Paid plans have no ads, a `past_due` one included; the test tool's plan counts as the plan.
  // Under Pricing v3 every plan has ads (`adPrice.ts`).
  if (!v3 && shownPlanIdOf(account) !== "free") return "plan";
  if (await outsideCountries(env, account, country, read)) return "country";
  return null;
}

/** Whether Pricing v3 reaches this account now (`adPrice.ts`). */
async function v3For(env: GravityEnv, userId: string, settings?: CloudSettings): Promise<boolean> {
  return pricingV3Reaches(env, userId, await pricingV3Mode(env, settings));
}

/** Deletes where the person watched from (address, device), in the same transaction as the no it follows. */
const clearViewers = (env: GravityEnv, userId: string) => env.DB.prepare("delete from cloud_sponsored_viewers where user_id = ?").bind(userId);

/**
 * Turns the account's answer into a no when this request's Global Privacy
 * Control overrides it (`gpcOverrides`: from the US, over no answer or a yes
 * not given from such a browser): cards stop on every device, the Index
 * stops, Small uses credits, and no notice starts cards on another device.
 * Saved only over the answer it read, with the viewer rows cleared in the
 * same transaction; one saved meanwhile is checked once more. Returns the
 * account's answer as it now is.
 */
export async function honorGpc(env: GravityEnv, account: AccountRow, read: ConsentRow | null, who: SponsoredRequester, now: number): Promise<ConsentRow | null> {
  let consent = read;
  for (let tries = 0; tries < 2 && gpcOverrides(consent, who); tries += 1) {
    const flip = consent
      ? env.DB.prepare(`
        update cloud_sponsored_consent set consent = 'declined', email_hash = null, decided_at = ?, source = 'gpc', country = ?, gpc = 0, looked_at = null, looked_asn = null
        where user_id = ? and consent = 'granted' and decided_at = ?
      `).bind(now, who.country, account.user_id, consent.decided_at)
      : env.DB.prepare(`
        insert into cloud_sponsored_consent (user_id, consent, email_hash, decided_at, source, country, gpc) values (?, 'declined', null, ?, 'gpc', ?, 0)
        on conflict (user_id) do nothing
      `).bind(account.user_id, now, who.country);
    // Only after this flip: an answer saved meanwhile keeps its viewers.
    const clear = env.DB.prepare(`
      delete from cloud_sponsored_viewers where user_id = ?
        and exists (select 1 from cloud_sponsored_consent where user_id = ? and consent = 'declined' and source = 'gpc' and decided_at = ?)
    `).bind(account.user_id, account.user_id, now);
    const [saved] = await env.DB.batch([flip, clear]);
    if (!saved?.meta?.changes) {
      consent = await readConsent(env, account.user_id);
      continue;
    }
    logCloud("cloud.sponsored.consent", { consent: "declined", source: "gpc" });
    await syncSmallRates(env, account, now);
    // Ads off: the full price from now (Pricing v3).
    await syncAccountPrices(env, account, now);
    return { consent: "declined", email_hash: null, decided_at: now, source: "gpc", country: who.country, gpc: 0, looked_at: null, looked_asn: null };
  }
  return consent;
}

/**
 * The account state's `sponsored`: undefined while the switch doesn't reach
 * this account, so a client shows nothing at all. A paid account the switch
 * reaches still gets it (`ads` false), so its Settings can say there are none.
 */
export async function sponsoredAccountState(
  env: GravityEnv,
  account: AccountRow,
  who: SponsoredRequester,
  now: number,
  { legacy = false, settings: given }: { legacy?: boolean; settings?: CloudSettings } = {},
): Promise<CloudSponsoredState | undefined> {
  const settings = given ?? (await readCloudSettings(env));
  const switches = await gravitySwitches(env, settings);
  // `legacy`: an older app, which knows only the Free plan's rule (`accountState.ts`).
  const v3 = !legacy && (await v3For(env, account.user_id, settings));
  const reason = await blockedReason(env, account, who.country, switches, v3);
  if (reason === "off") return undefined;
  // An account joins the A/B test's arm only once ads reach it.
  const [read, format] = await Promise.all([readConsent(env, account.user_id), sponsoredFormatOf(env, account.user_id, settings, now, reason == null)]);
  // A browser's Global Privacy Control from the US opts the whole account out.
  const consent = await honorGpc(env, account, read, who, now);
  const answer = await shownAnswer(env, consent, who, now);
  return {
    ads: reason == null,
    consent: answer,
    // Not asked where cards start on: the client tells the person they are on, and saves that (`PUT /consent` `notice`).
    ...(startsOnNow(env, consent, answer, who) && reason == null ? { startsOn: true } : {}),
    // A yes after a no (theirs, or their browser's Global Privacy Control) is asked twice, as California has it.
    ...(yesNeedsConfirm(consent, answer, who) ? { confirmYes: true } : {}),
    // The no came from a browser's Global Privacy Control: Settings says so.
    ...(answer === "declined" && consent?.source === "gpc" ? { gpcOff: true } : {}),
    test: !switches.live,
    format,
    // Pricing v3 replaces Free Small's look rule with the ad price (`CloudAccountState.pricing`).
    ...(v3 ? {} : smallStateOf(account, consent, who, now)),
  };
}

/**
 * Where the account's cards show: the owner's choice for it, else the
 * `gravity_format` switch. Under `split`, the account's arm of the A/B test:
 * the one it was first given (kept in `cloud_sponsored_formats`), or, the
 * first time ads reach it (`assign`), one drawn by its id at the split's
 * weights and kept, the same on every machine.
 */
export async function sponsoredFormatOf(env: GravityEnv, userId: string, settings: CloudSettings, now: number, assign: boolean): Promise<CloudSponsoredFormat> {
  const row = await env.DB.prepare("select format, source from cloud_sponsored_formats where user_id = ?").bind(userId).first<{ format: string; source: string }>();
  if (row?.source === "owner" && isSponsoredFormat(row.format)) return row.format;
  if (settings.gravity_format !== "split") return settings.gravity_format;
  if (row?.source === "split" && isSponsoredFormat(row.format)) return row.format;
  const format = splitArm(userId, settings.gravity_format_split);
  if (!assign) return format;
  // Never for an account being deleted: its deletion may already have cleared this table.
  const written = await env.DB.prepare(`
    insert into cloud_sponsored_formats (user_id, format, source, set_at)
    select ?, ?, 'split', ? where not exists (select 1 from cloud_accounts where user_id = ? and deleted_at is not null)
    on conflict (user_id) do nothing
  `).bind(userId, format, now, userId).run();
  if ((written.meta?.changes ?? 0) > 0) return format;
  // Another write got there first (the owner's choice, or another screen's split): that one holds.
  const saved = await env.DB.prepare("select format from cloud_sponsored_formats where user_id = ?").bind(userId).first<{ format: string }>();
  return isSponsoredFormat(saved?.format) ? saved.format : format;
}

/** The split's arms in the order its weights are written: under the reply, inline, above the prompt box. */
export const SPLIT_ARMS: readonly CloudSponsoredFormat[] = ["below_reply", "inline", "above_prompt"];

/** The arm an account's id falls in at these weights: a stable bucket from 0 to 99. */
export function splitArm(userId: string, weights: string): CloudSponsoredFormat {
  let hash = 0x811c9dc5;
  for (const char of `ade-ad-format:${userId}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  const bucket = hash % 100;
  let edge = 0;
  const parts = weights.split("-").map(Number);
  for (const [index, arm] of SPLIT_ARMS.entries()) {
    edge += parts[index] ?? 0;
    if (bucket < edge) return arm;
  }
  return SPLIT_ARMS[0]!;
}

export const isSponsoredFormat = (value: unknown): value is CloudSponsoredFormat =>
  typeof value === "string" && (CLOUD_SPONSORED_FORMATS as readonly string[]).includes(value);

/** The app that asks for a card; an older client names none, and its device says which. */
function surfaceOf(value: unknown, device: CloudSponsoredDevice): CloudSponsoredSurface {
  if (typeof value === "string" && (CLOUD_SPONSORED_SURFACES as readonly string[]).includes(value)) return value as CloudSponsoredSurface;
  return device.os === "ios" ? "ios" : "desktop";
}

/* ---- Counting ---- */

export function countStatement(env: GravityEnv, day: string, userId: string, kind: string) {
  return env.DB.prepare(`
    insert into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, ?, 1)
    on conflict (day, user_id, kind) do update set count = count + 1
  `).bind(day, userId, kind);
}

async function count(env: GravityEnv, now: number, userId: string, kinds: string[]): Promise<void> {
  const day = utcDay(now);
  await env.DB.batch(kinds.flatMap((kind) => [countStatement(env, day, userId, kind), countStatement(env, day, ALL, kind)]));
}

/** The optional ceiling on live requests a day, or null for none (unset or not a positive number). */
const liveDailyLimit = (env: GravityEnv): number | null => {
  const limit = Number(env.GRAVITY_DAILY_LIMIT);
  return env.GRAVITY_DAILY_LIMIT && Number.isFinite(limit) && limit > 0 ? limit : null;
};

/** Adds one to a day's count only while it is under `limit`, in one write: true when it did. */
export async function countUnder(env: GravityEnv, day: string, userId: string, kind: string, limit: number): Promise<boolean> {
  const result = await env.DB.prepare(`
    insert into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, ?, 1)
    on conflict (day, user_id, kind) do update set count = count + 1 where count < ?
  `).bind(day, userId, kind, limit).run();
  return (result.meta?.changes ?? 0) === 1;
}

/** Gives back one of `countUnder`'s counts: the thing it counted never happened. */
export async function giveBackCount(env: GravityEnv, day: string, userId: string, kind: string): Promise<void> {
  await env.DB.prepare("update cloud_sponsored_days set count = count - 1 where day = ? and user_id = ? and kind = ? and count > 0")
    .bind(day, userId, kind).run();
}

/** Each request kind's daily count and its limit for one account. */
const DAILY_REQUESTS = {
  ad: { kind: "ad_request", limit: ACCOUNT_DAILY_ADS },
  index: { kind: "index_request", limit: ACCOUNT_DAILY_INDEX },
  free_model_ad: { kind: "fm_ad", limit: ACCOUNT_DAILY_FREE_MODEL_ADS },
  // A turn's second request (`claimRetry`) has its own count, half the first requests', so the
  // day's first requests (and a DAEX Free Models chat's meter that they start over) are as before,
  // and first and second requests together stay under one and a half times the first requests' limit.
  ad_retry: { kind: "ad_retry", limit: ACCOUNT_DAILY_ADS / 2 },
  free_model_ad_retry: { kind: "fm_ad_retry", limit: ACCOUNT_DAILY_FREE_MODEL_ADS / 2 },
} as const;

/**
 * A turn's card request the day's limit refused still counts as one (the
 * person asked; the limit is the server's), but only this many a day, as many
 * as the day's first requests: past it the refusal starts no meter over,
 * backs no message, counts no proof and keeps no row.
 */
const DAILY_LIMITED = {
  ad: { kind: "ad_limited", limit: ACCOUNT_DAILY_ADS },
  free_model_ad: { kind: "fm_ad_limited", limit: ACCOUNT_DAILY_FREE_MODEL_ADS },
} as const;

type DailyRequest = { kind: string; limit: number };

/** Timed cards' own daily count, its limit a setting (`gravity_card_daily`): never a reply's. */
const cardRequests = (settings: CloudSettings): DailyRequest => ({ kind: "card_request", limit: Number(settings.gravity_card_daily) });
/** Routed cards' own daily count, its limit a setting (`gravity_routed_daily`): never a reply's or a timed card's. */
const routedRequests = (settings: CloudSettings): DailyRequest => ({ kind: "routed_request", limit: Number(settings.gravity_routed_daily) });

/**
 * Takes one of the day's requests for this account, and one of Gravity's
 * live ones when live, before the request goes. False when either limit is
 * reached; then nothing is counted. Test requests never count against Gravity's.
 */
async function reserveRequest(env: GravityEnv, now: number, userId: string, kind: keyof typeof DAILY_REQUESTS | DailyRequest, liveAds: boolean): Promise<boolean> {
  const day = utcDay(now);
  const { kind: request, limit } = typeof kind === "string" ? DAILY_REQUESTS[kind] : kind;
  if (!(await countUnder(env, day, userId, request, limit))) return false;
  // The Index has no test mode: every search is a live one.
  const live = liveAds || kind === "index";
  const ceiling = live ? liveDailyLimit(env) : null;
  if (ceiling !== null && !(await countUnder(env, day, ALL, "live_request", ceiling))) {
    await env.DB.prepare("update cloud_sponsored_days set count = count - 1 where day = ? and user_id = ? and kind = ? and count > 0")
      .bind(day, userId, request).run();
    return false;
  }
  await env.DB.batch([countStatement(env, day, ALL, request), ...(live ? [countStatement(env, day, userId, "live_request")] : [])]);
  return true;
}

/**
 * Whether `reserveRequest` would refuse `request` now: the account's day's count reached its limit, or (live
 * ads only) the day's live ceiling. A read only, nothing taken.
 */
async function dayCountUsed(env: GravityEnv, now: number, userId: string, request: DailyRequest, liveAds: boolean): Promise<boolean> {
  const day = utcDay(now);
  const ceiling = liveAds ? liveDailyLimit(env) : null;
  const row = await env.DB.prepare(`
    select
      (select count from cloud_sponsored_days where day = ? and user_id = ? and kind = ?) as own,
      (select count from cloud_sponsored_days where day = ? and user_id = ? and kind = 'live_request') as live
  `).bind(day, userId, request.kind, day, ALL).first<{ own: number | null; live: number | null }>();
  return (row?.own ?? 0) >= request.limit || (ceiling !== null && (row?.live ?? 0) >= ceiling);
}

/* ---- Reading requests ---- */

export function readDevice(value: unknown): CloudSponsoredDevice | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const type = CLOUD_SPONSORED_DEVICE_TYPES.find((entry) => entry === raw.type);
  const os = CLOUD_SPONSORED_OSES.find((entry) => entry === raw.os);
  if (!type || !os) return null;
  const tracking = CLOUD_SPONSORED_TRACKING.find((entry) => entry === raw.tracking) ?? null;
  return { type, os, osVersion: shortString(raw.osVersion, 64), ua: shortString(raw.ua, 512), tracking };
}

const IOS_APP_USER_AGENT = new RegExp(String.raw`^${PRODUCT_NAME_PATTERN}-iOS\/`);

/**
 * The account's hashed email for Gravity, when this device may send it. The
 * DAEX iPhone and iPad app (its own `DAEX-iOS/` user agent, `ADE-iOS/` before
 * the rename) sends it only once the person allowed tracking in Apple's
 * prompt (App Tracking Transparency);
 * any other answer, or none from an older app, leaves it out. Desktop and the
 * web, a browser on an iPhone included, have no such prompt and send it.
 */
export function hashedEmailFor(device: { os: string | null; ua?: string | null; tracking?: string | null } | null, emailHash: string | null): string | null {
  if (!emailHash) return null;
  const iosApp = device?.os === "ios" && IOS_APP_USER_AGENT.test(device.ua ?? "");
  if (iosApp && device?.tracking !== "authorized") return null;
  return emailHash;
}

function readMessages(value: unknown, keep: number): CloudSponsoredMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): CloudSponsoredMessage[] => {
    if (!entry || typeof entry !== "object") return [];
    const { role, content } = entry as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) return [];
    return [{ role, content: content.trim().slice(0, CLOUD_SPONSORED_MESSAGE_MAX_CHARS) }];
  }).slice(-keep);
}

/** The person's own address: Cloudflare's, never a header a client could set. */
export const clientIp = (request: Request): string | null => request.headers.get("cf-connecting-ip")?.trim() || null;
/** A browser's own user agent wins; an app sends its own in `device.ua`. */
export function clientUa(request: Request, device: CloudSponsoredDevice): string | null {
  const header = request.headers.get("user-agent")?.trim() ?? "";
  return /Mozilla\//.test(header) ? header.slice(0, 512) : device.ua ?? (header ? header.slice(0, 512) : null);
}

/** Gravity's stable id for the account: never the account id itself. */
export const gravityUserId = async (userId: string): Promise<string> => `ade_${(await sha256Hex(`ade.gravity.user\0${userId}`)).slice(0, 32)}`;
/** Gravity's session for one chat, the same for ads and the Index. */
export const gravitySessionId = async (userId: string, chatId: string): Promise<string> => `ade_${(await sha256Hex(`ade.gravity.session\0${userId}\0${chatId}`)).slice(0, 32)}`;

/* ---- Routes ---- */

/** `/cloud/sponsored/*`, or null for any other path. */
export async function routeSponsored(request: Request, path: string, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response | null> {
  if (path === CLOUD_PATHS.sponsoredConsent) return request.method === "PUT" ? handleConsent(request, env, userId, now, waitUntil) : notFound();
  if (path === CLOUD_PATHS.sponsoredSeen) return request.method === "POST" ? handleSeen(request, env, userId, now) : notFound();
  if (path === CLOUD_PATHS.sponsoredAd) return request.method === "POST" ? handleAd(request, env, userId, now, waitUntil) : notFound();
  if (path === CLOUD_PATHS.sponsoredIndex) return request.method === "POST" ? handleIndex(request, env, userId, now) : notFound();
  if (path === CLOUD_PATHS.sponsoredHide) return request.method === "POST" ? handleHide(request, env, userId, now) : notFound();
  if (path === CLOUD_PATHS.sponsoredSent) return request.method === "POST" ? handleSent(request, env, userId, now, waitUntil) : notFound();
  if (path === CLOUD_PATHS.sponsoredStarted) return request.method === "POST" ? handleStarted(request, env, userId, now, waitUntil) : notFound();
  return null;
}

const notFound = () => fail("not_found", "That DAEX Cloud route doesn't exist.", 404);

/**
 * The account's answer, on every machine. A yes keeps the SHA-256 of the
 * account's email now (Gravity's `hashed_email`); a no, or a later no, keeps
 * nothing of it. Allowed while the switch reaches the account, so the answer
 * can be changed back in Settings on any plan. `notice` is the yes saved when
 * the person was told cards are on, only where they start on
 * (`startsOnFor`), and never over an answer that still holds: of two screens,
 * the person's own yes or no wins.
 */
async function handleConsent(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const choice = CLOUD_SPONSORED_CHOICES.find((entry) => entry === body.consent);
  if (!choice) return badRequest("Say granted, declined or notice.");
  const account = await loadAccount(env, userId, now);
  const settings = await readCloudSettings(env);
  const switches = await gravitySwitches(env, settings);
  const v3 = await v3For(env, userId, settings);
  if ((await blockedReason(env, account, null, switches, v3)) === "off") return notFound();
  const who = sponsoredRequester(request);
  const consent: CloudSponsoredConsent = choice === "declined" ? "declined" : "granted";
  // Pricing v3: the app showed the ads notice or question with this answer. Kept on the row
  // whatever the answer, so every device knows; never before a row exists to hold it.
  // `sync: false`: the caller moves the prices itself.
  const markNotice = async ({ sync = true }: { sync?: boolean } = {}) => {
    if (!v3 || body.noticeSeen !== true) return;
    await env.DB.prepare("update cloud_sponsored_consent set notice_seen_at = coalesce(notice_seen_at, ?) where user_id = ?").bind(now, userId).run();
    if (sync) await syncAccountPrices(env, account, now);
  };
  // A yes keeps Free's Small unlimited, for cards Gravity shows only in its
  // countries: from anywhere else it is refused (a tester's test ads aside).
  if (consent === "granted" && (await outsideCountries(env, account, who.country, switches))) {
    return fail("unavailable", "Sponsored cards aren't shown in your country yet, so they can't be turned on.", 403);
  }
  const answered = async () => json((await sponsoredAccountState(env, account, who, now)) ?? { ads: false, consent: null, test: !switches.live });
  let before: ConsentRow | null = null;
  if (choice === "granted") {
    before = await honorGpc(env, account, await readConsent(env, userId), who, now);
    if (body.confirmed !== true && yesNeedsConfirm(before, await shownAnswer(env, before, who, now), who)) {
      return fail("sponsored_confirm", "Turning sponsored cards back on takes a second confirm. Try again, or update DAEX if it doesn't ask.", 409);
    }
  }
  if (choice === "notice") {
    if (!startsOnFor(env, who)) return fail("unavailable", "Sponsored cards don't start on where you are, so DAEX asks first.", 409);
    before = await readConsent(env, userId);
    // An answer that holds, or any no (even one run out), stands: the person is asked, never told.
    if (!startsOnNow(env, before, await shownAnswer(env, before, who, now), who)) {
      await markNotice();
      return answered();
    }
  }
  const emailHash = consent === "granted" ? await accountEmailHash(env, userId) : null;
  // A yes (a notice's, or the person's own) saves only over the row it read: a no saved meanwhile,
  // say on another screen while the email was read, holds. With no row read, any answer saved
  // meanwhile holds. A no always saves.
  const guard = consent === "declined" ? "" : before ? " where cloud_sponsored_consent.decided_at = ?" : " where 0";
  // A yes is no look: Small is free only from the next card asked for in a cloud chat from the US
  // (`handleAd`). Over a yes, the later look and its network stay (a trip's, or one saved while the
  // email was read); a no keeps neither.
  // Old apps, until the minimum version blocks them: a yes from the US with no `X-ADE-Pricing: 3`
  // frees Small from now, like a look, with its network, as before Pricing v3.
  const legacy = !knowsPricingV3(request);
  const lookedAt = consent === "granted" && legacy && smallFreeFrom(who.country) ? now : null;
  const lookedAsn = lookedAt == null ? null : smallLookNetwork(account, requestNetwork(request));
  const heldYes = "cloud_sponsored_consent.consent = 'granted' and excluded.consent = 'granted'";
  const heldLook = `case when ${heldYes} then coalesce(cloud_sponsored_consent.looked_at, 0) else 0 end`;
  const write = env.DB.prepare(`
    insert into cloud_sponsored_consent (user_id, consent, email_hash, decided_at, source, country, gpc, looked_at, looked_asn) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (user_id) do update set consent = excluded.consent, email_hash = excluded.email_hash, decided_at = excluded.decided_at,
      source = excluded.source, country = excluded.country, gpc = excluded.gpc,
      looked_at = case when excluded.consent = 'granted' then nullif(max(coalesce(excluded.looked_at, 0), ${heldLook}), 0) end,
      looked_asn = case when excluded.consent = 'granted' then
        case when excluded.looked_at is not null and excluded.looked_at >= ${heldLook} then excluded.looked_asn
          when ${heldYes} then cloud_sponsored_consent.looked_asn end end${guard}
  `).bind(
    userId, consent, emailHash, now, choice === "notice" ? "notice" : "answer", who.country,
    // A yes from a browser that sends Global Privacy Control, past the second confirm: it holds there.
    choice === "granted" && gpcOptsOut(who) ? 1 : 0,
    lookedAt, lookedAsn,
    ...(guard && before ? [before.decided_at] : []),
  );
  // A no keeps nothing of where the person watched from: their address and device go too, in the same transaction.
  const [saved] = consent === "declined" ? await env.DB.batch([write, clearViewers(env, userId)]) : [await write.run()];
  // Lost to an answer saved meanwhile: that one holds, and the state says so.
  if (!saved?.meta?.changes) {
    await markNotice();
    return answered();
  }
  logCloud("cloud.sponsored.consent", { consent: choice });
  // Small's rate follows the answer at once (`smallUsesNoHours`): a no has it use credits; a yes
  // over a yes keeps its look.
  await syncSmallRates(env, account, now, { waitUntil });
  // The ad price follows it too (Pricing v3), with the notice: ads off is the full price from now.
  await markNotice({ sync: false });
  await syncAccountPrices(env, account, now);
  return answered();
}

/**
 * The SHA-256 of the account's email, lowercased and trimmed (Gravity's
 * hashed email), or null when Clerk can't say. The yes it goes with still
 * counts; Gravity just gets no hashed email for this account.
 */
export async function accountEmailHash(env: GravityEnv, userId: string): Promise<string | null> {
  const email = await readClerkUser(env, userId).then((user) => user?.email ?? null).catch((error: unknown) => {
    reportCloudFailure("cloud.sponsored.email_read_failed", { error: error instanceof Error ? error.message : String(error) });
    return null;
  });
  return email ? sha256Hex(email.trim().toLowerCase()) : null;
}

/** The computer, when it is the account's own live ADE Cloud computer. */
export async function ownCloudComputer(env: GravityEnv, userId: string, value: unknown) {
  const instanceId = shortString(value, 64);
  return instanceId && ROW_ID.test(instanceId) ? ownedComputer(env, userId, instanceId) : null;
}

/** The account's live cloud iPhone by its id, or null (Pricing v3: a chat that holds it proves it). */
export async function ownLivePhone(env: GravityEnv, userId: string, value: unknown): Promise<string | null> {
  const phoneId = shortString(value, 160);
  if (!phoneId || !ROW_ID.test(phoneId)) return null;
  const row = await env.DB.prepare("select phone_id from cloud_phones where user_id = ? and phone_id = ? and state = 'live' and credits = 1")
    .bind(userId, phoneId).first<{ phone_id: string }>();
  return row?.phone_id ?? null;
}

/**
 * Whether the chat runs on this computer and is a person's, not a subagent's:
 * the computer saved a copy of it after a turn (`chats.ts`). `newChat`: a
 * chat with no copy anywhere yet (its first message) passes too.
 */
async function chatRunsOn(env: GravityEnv, userId: string, chatId: string, instanceId: string, { newChat = false }: { newChat?: boolean } = {}): Promise<boolean> {
  const copies = await env.DB.prepare(`
    select count(*) as total, coalesce(max(parent_chat_id is not null), 0) as child, coalesce(max(instance_id = ?), 0) as here
    from cloud_chat_copies where user_id = ? and chat_id = ?
  `).bind(instanceId, userId, chatId).first<{ total: number; child: number; here: number }>();
  if (!copies || copies.total === 0) return newChat;
  return Boolean(copies.here) && !copies.child;
}

/**
 * A person has one of this computer's chats or terminals open. Kept only for
 * an account that may see cards and said yes: it is the address and device
 * the Index sends with an agent's search, and the proof someone watches.
 * Where ads start on and the account never answered, once a reply delivered
 * the notice (ads on, as a routed card needs them, `handleRoutedAd`), from an
 * app that knows Pricing v3: only that someone watches it, with no address,
 * browser or place (the Index needs a yes and an address, so it never
 * answers from that row), so a routed card never goes to a lane whose own
 * chat is on a screen. It keeps nothing free: a look is a card request
 * (`handleAd`).
 */
async function handleSeen(request: Request, env: GravityEnv, userId: string, now: number): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const device = readDevice(body.device);
  if (!device) return badRequest("Say which device this is.");
  const account = await loadAccount(env, userId, now);
  const who = sponsoredRequester(request);
  const country = who.country;
  const settings = await readCloudSettings(env);
  const blocked = await blockedReason(env, account, country, await gravitySwitches(env, settings), await v3For(env, userId, settings));
  const read = await readConsent(env, userId);
  // A browser's Global Privacy Control from the US opts the whole account out (cards stop on every device).
  const consent = blocked === "off" ? read : await honorGpc(env, account, read, who, now);
  // Told where ads start on, never answered, the notice delivered, from an app that knows Pricing v3: watched only.
  // Only while routed cards reach the account (the one reader of these rows): with them off, as before them.
  const told = !blocked && consent == null && knowsPricingV3(request) && account.ad_notice_shown_at != null && startsOnFor(env, who)
    && (await v3For(env, userId, settings)) && (await cardRulesOf(env, userId, settings)).routed;
  if (told) {
    const computer = await ownCloudComputer(env, userId, body.instanceId);
    if (!computer) return json({ ok: false });
    // Only while the account still has no answer, in the same statement: a no that lands meanwhile wins (and clears these rows).
    await env.DB.prepare(`
      insert into cloud_sponsored_viewers (user_id, instance_id, ip, ua, device_type, os, os_version, tracking, country, region, seen_at)
      select ?, ?, null, null, ?, ?, null, null, null, null, ?
      where not exists (select 1 from cloud_sponsored_consent where user_id = ?)
      on conflict (user_id, instance_id) do update set ip = null, ua = null, device_type = excluded.device_type, os = excluded.os,
        os_version = null, tracking = null, country = null, region = null, seen_at = excluded.seen_at
    `).bind(userId, computer.instance_id, device.type, device.os, now, userId).run();
    return json({ ok: true });
  }
  if (blocked || !yesHolds(env, consent, who)) {
    // The latest look doesn't allow cards (the person travelled, or their browser now sends Global
    // Privacy Control): no earlier look, on any of their computers, lets the Index answer its agents.
    // (Without a yes there are no rows to clear.)
    if (consent?.consent === "granted") await clearViewers(env, userId).run();
    return json({ ok: false });
  }
  const computer = await ownCloudComputer(env, userId, body.instanceId);
  if (!computer) return json({ ok: false });
  // Written only while the answer is still yes, in the same statement: a "no" that lands meanwhile wins.
  await env.DB.prepare(`
    insert into cloud_sponsored_viewers (user_id, instance_id, ip, ua, device_type, os, os_version, tracking, country, region, seen_at)
    select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    where exists (select 1 from cloud_sponsored_consent where user_id = ? and consent = 'granted')
    on conflict (user_id, instance_id) do update set ip = excluded.ip, ua = excluded.ua, device_type = excluded.device_type,
      os = excluded.os, os_version = excluded.os_version, tracking = excluded.tracking, country = excluded.country,
      region = excluded.region, seen_at = excluded.seen_at
  `).bind(userId, computer.instance_id, clientIp(request), clientUa(request, device), device.type, device.os, device.osVersion ?? null, device.tracking ?? null, country, who.region, now, userId).run();
  // An open chat or terminal is no look for Free's Small: only a card asked for under a reply is (`handleAd`).
  return json({ ok: true });
}

type FreeModelAdGate = { reason: CloudSponsoredNoAdReason } | { live: boolean; emailHash: string | null; usage: ModelUsage | null };

/**
 * The rules for a card in a chat ADE Free Models served in the last day
 * (`freeModels.ts`), or null for any other chat (and for one of them once the
 * switch no longer reaches the account: it is like any other chat then). Any
 * plan and any machine: no plan check and no ADE Cloud computer. Their own
 * yes (`cloud_free_model_consent`) and Gravity's inference countries.
 *
 * While the account is slowed or paused for no cards (`freeModelsMeter.ts`),
 * a chat these models served longer ago is one of them too: its next card
 * request is what lifts that, and the ask sent with the message can land
 * before the model call that marks the chat served today. So is a chat they
 * never served yet that a person's app reported open with them in the last
 * day (`cloud_free_model_viewers`, written by `/cloud/free-models/seen` only
 * under their yes, and what their model calls need before they run): the app
 * reports it before a new chat's first message, so the ask sent with that
 * message starts the meter over before the message's model call.
 *
 * `reportedOpen` (the ask sent with a message, `phase: "send"`): such a
 * reported chat is one of them in every meter state, so a new chat's first
 * turn has its card request (and the turn record its timed cards read) though
 * its first model call comes after the ask. The report is the app's word, as
 * the chat id on a model call is; it buys one request under the day's DAEX
 * Free Models count and the turn's record, nothing more.
 */
export async function freeModelAdGate(
  env: GravityEnv,
  userId: string,
  chatId: string,
  who: SponsoredRequester,
  now: number,
  { reportedOpen = false }: { reportedOpen?: boolean } = {},
): Promise<FreeModelAdGate | null> {
  const chat = await readFreeModelChat(env, userId, chatId, 0);
  if (!chat) {
    const [meter, seen] = await Promise.all([
      reportedOpen ? null : readFreeModelMeter(env, userId),
      env.DB.prepare("select 1 as hit from cloud_free_model_viewers where user_id = ? and chat_id = ? and seen_at >= ?").bind(userId, chatId, now - TURN_TTL_MS).first<{ hit: number }>(),
    ]);
    if (!seen || !(reportedOpen || (meter && throttleOf(meter, now)))) return null;
  } else if (chat.last_at < now - TURN_TTL_MS && !throttleOf(await readFreeModelMeter(env, userId), now)) return null;
  const inference = await inferenceSwitch(env);
  if (!(await inferenceReaches(env, userId, inference))) return null;
  // A browser's Global Privacy Control from the US opts the account out of ADE Free Models too.
  const consent = await honorFreeGpc(env, userId, await readFreeConsent(env, userId), who, now);
  if (!freeYesHolds(consent, who)) return { reason: "consent" };
  if (outsideInferenceCountries(env, who.country)) return { reason: "country" };
  return { live: inference.live, emailHash: consent.email_hash, usage: chat ? modelUsageOf(chat.last_usage_json) : null };
}

/** A read started before the request knows it needs it: its result, or the error it failed with. */
type EarlyRead<T> = { ok: true; value: T } | { ok: false; error: unknown };

function early<T>(read: Promise<T>): Promise<EarlyRead<T>> {
  return read.then((value): EarlyRead<T> => ({ ok: true, value }), (error: unknown): EarlyRead<T> => ({ ok: false, error }));
}

/** An early read where the request uses it: its failure fails the request there, as if read there. */
function used<T>(read: EarlyRead<T>): T {
  if (read.ok) return read.value;
  throw read.error;
}

/** One owner note a week per account for `noteFreeModelsOwnNetwork`. */
const FREE_MODELS_OWN_NETWORK_ALERT_MS = 7 * 24 * 60 * 60_000;

/**
 * With Pricing v3 off: a card request for a DAEX Free Models chat came from
 * the network of the account's own cloud computers. It got no card and
 * started no meter over; the owner hears once a week per account, with an
 * abuse row of its own kind. Never blocks.
 */
async function noteFreeModelsOwnNetwork(env: GravityEnv, userId: string, asn: number | null, now: number, waitUntil?: CloudWaitUntil): Promise<void> {
  try {
    logCloud("cloud.free_models.own_network_request", { userId, asn });
    await sendOwnerAlert(env, {
      key: `free_models_cloud_request:${userId}:${Math.floor(now / FREE_MODELS_OWN_NETWORK_ALERT_MS)}`,
      kind: "free_models_cloud_request",
      userId,
      subject: "DAEX Free Models: a card request came from a DAEX Cloud computer's network",
      reason: "A card request for one of this account's DAEX Free Models chats came from the network of one of this account's own DAEX Cloud computers, not from a phone or laptop. It got no card and started no meter over. Nothing was blocked.",
      counts: { Network: asn != null ? `AS${asn}` : "unknown" },
      abuse: true,
    }, now, waitUntil);
  } catch (error) {
    reportCloudFailure("cloud.free_models.own_network_note_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * One card for a turn, shown at the end of its reply. The client asks only
 * while a person has the chat open; every rule is checked again here. An
 * answer of no card is a 200 with its reason, never an error: the client
 * shows nothing either way.
 *
 * Two asks per turn from a current app, both under the turn's id (`turnId`,
 * `CloudSponsoredAdRequest.phase`):
 * - `phase: "send"`, sent with the turn's message while the model works:
 *   Gravity is asked (once per turn) and the answer is kept. It is the card
 *   request, so a DAEX Free Models chat's meter starts over (once the request
 *   goes, or the day's limit alone refused it, `DAILY_LIMITED`), a cloud
 *   chat's look is noted here (`noteCardRequest`), and its targets are backed
 *   (`noteSendCardRequest`: the mark that lets the person's messages there
 *   count), a new chat's computer too, before any computer saved the chat. It
 *   counts no proof, delivers no notice, and the client draws nothing of it.
 *   One that reads the turn's kept answer marks nothing.
 * - no phase, at the reply's end while the card's place is on screen: every
 *   rule again, the notice, the kept answer, and the proof, which is written
 *   only once the ask is a card request (`backCard`: its own request went, the
 *   day's limit refused it, or it read the answer of one that went), never for
 *   an ask with no reply text, and never for one that asks nothing. Read from
 *   a kept answer, the proof backs from that request's time, never later, and
 *   only the targets that request named; its window runs from now.
 *   A send that got no card had only the message: the reply's end asks once
 *   more with the reply's own text (`claimRetry`, one screen of several, also
 *   one that lost the turn's first claim to the send), under its own daily
 *   count (`ad_retry`), with no second card event or proof, and never a third
 *   request. One that takes over a first claim that died before Gravity
 *   answered stands in for that first: it is the turn's card event. A kept
 *   card is never replaced. A turn nobody asked for at its send
 *   (an older app, which asks only here, or one sent while nobody watched)
 *   is asked for here, as always.
 *
 * Behind their own settings (`sponsoredCards.ts`), two more asks from a
 * current app, each under a key this server makes, never a turn id:
 * - `phase: "timed"`, while a long turn runs: every rule of the ask at the
 *   reply's end, its proof and its daily limits, once the slot is claimed by
 *   this server's clock (`claimCardSlot`). Docked above the prompt box.
 * - `phase: "routed"` (`handleRoutedAd`): a card for a lane the chat made.
 */
async function handleAd(request: Request, env: GravityEnv, userId: string, now: number, waitUntil?: CloudWaitUntil): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const chatId = shortString(body.chatId, 160);
  const turnId = shortString(body.turnId, 160);
  const device = readDevice(body.device);
  if (!chatId || !ROW_ID.test(chatId) || !turnId || !ROW_ID.test(turnId) || !device) return badRequest("Name the chat, its reply and the device.");
  const none = (reason: CloudSponsoredNoAdReason, more: Omit<CloudSponsoredAdAnswer, "ad" | "reason"> = {}) => json({ ad: null, reason, ...more } satisfies CloudSponsoredAdAnswer);
  // A turn id under a prefix of the rows this server writes itself (`ask:`, `fmr:`, a message's `msg:`, the rest):
  // no card, nothing counted, on every ask and whatever the settings, so no reply's proof is read as one of them.
  if (isServerRowId(turnId)) return none("no_fill");
  // Sent with the turn's message, before the reply (see above): the request to Gravity, never a proof.
  const atSend = body.phase === "send";
  // A running turn's docked card, or a card for a lane this chat made (`sponsoredCards.ts`): each behind its setting,
  // read only for these asks and for a turn id under one of their keys' prefixes.
  const cardPhase = body.phase === "timed" || body.phase === "routed";
  const cardRules = cardPhase || isServerCardKey(turnId) ? await cardRulesOf(env, userId) : null;
  // A key only this server makes is never a client's turn while either kind reaches the account: no card, nothing
  // counted. With both off, such a turn id is any turn's, as before them.
  if (isServerCardKey(turnId) && (cardRules?.timed || cardRules?.routed)) return none("no_fill");
  if (body.phase === "routed") return cardRules?.routed ? handleRoutedAd(request, env, userId, body, { chatId, device }, cardRules, now, waitUntil) : none("off");
  const timed = body.phase === "timed";
  // A timed card only while its setting reaches the account, from an app that knows Pricing v3: never an older
  // app's look on Free's Small.
  if (timed && (!cardRules?.timed || !knowsPricingV3(request))) return none("off");
  // The text Gravity would get. Every app sends some: the person's message at the send, and at the reply's end
  // the person's message with the reply (or the message alone after a DAEX Free Models `no_cards` refusal).
  const messages = readMessages(body.messages, 2);

  const who = sponsoredRequester(request);
  // Independent reads at once. Every one that can refuse is still checked, in order, before Gravity is asked.
  // The ones only some requests need (`early`) fail a request only where it uses them.
  const [account, settings, free, computerRead, phoneRead] = await Promise.all([
    loadAccount(env, userId, now),
    readCloudSettings(env),
    // A chat ADE Free Models served lately, on any machine and plan, has its own rules. The ask sent with a
    // message counts a chat the app reported open with them as one too: a new chat's first message reaches here
    // before its first model call.
    freeModelAdGate(env, userId, chatId, who, now, { reportedOpen: atSend }),
    early(ownCloudComputer(env, userId, body.instanceId)),
    early(ownLivePhone(env, userId, body.phoneId)),
  ]);
  // Pricing v3 (`adPrice.ts`): every plan, the notice first, a chat that holds the cloud iPhone, and the request is a proof.
  const [v3, switchesRead] = await Promise.all([v3For(env, userId, settings), early(gravitySwitches(env, settings))]);
  // A timed card is Pricing v3's (its turn is read from that request's rows): never while Pricing v3 doesn't reach the account.
  if (timed && !v3) return none("off");
  // An app that doesn't send `X-ADE-Pricing: 3` (an older build): on Free its old ads question counts as the notice.
  const legacy = !knowsPricingV3(request);
  const phoneId = v3 ? used(phoneRead) : null;
  /** The DAEX Cloud computer the chat runs on, once the cloud path checked it is the account's own. */
  let cloudInstanceId: string | null = null;
  if (free && "reason" in free) return none(free.reason);
  let live: boolean;
  let emailHash: string | null;
  // The yes a real ADE Cloud chat's card request counts as a look under (Free's Small).
  let lookUnder: ConsentRow | null = null;
  // What this request proves in use under Pricing v3: the computer the chat runs on, the phone it holds.
  let targets: ProofTargets = { instanceId: null, phoneId };
  // Pricing v3 where ads start on, the notice not delivered yet: this request delivers it (the proof, no ad).
  let deliversNotice = false;
  // A timed ask from DAEX Cloud's network: noted once its slot is claimed, as its proof counts.
  let timedFromCloudNetwork: { asn: number | null } | null = null;
  if (free) {
    live = free.live;
    emailHash = free.emailHash;
    if (v3) {
      const computer = used(computerRead);
      // The ask sent with a new chat's first message backs its computer before any computer saved the chat; so
      // does a timed card in a new chat's first turn (a computer saves a chat after its turn), for only what
      // that turn's send named (`namedByTurn`, below).
      if (computer && (await chatRunsOn(env, userId, chatId, computer.instance_id, { newChat: atSend || timed }))) targets = { instanceId: computer.instance_id, phoneId };
      // A first reply on the account's own cloud computer, asked about before that computer saved the
      // chat's copy: a proof is kept once per reply, so one counted now could never name the computer.
      // Nothing is counted or asked of Gravity; the app asks once more a little later (`not_cloud`), as for
      // any chat. A chat with no cloud computer named (the person's own machine) gets its ad as before.
      else if (!atSend && !timed && computer && (await chatRunsOn(env, userId, chatId, computer.instance_id, { newChat: true }))) return none("not_cloud");
    }
  } else {
    // And the chat itself runs there: that computer saved a copy of it after a
    // turn (`chats.ts`), and it is a person's chat, not a subagent's. Never
    // stored, so the first reply's ask may come again once its copy is saved.
    // Under Pricing v3 the ask sent with a new chat's first message (no copy
    // anywhere yet) is that computer's: its mark backs only the account's own
    // computer, and its request counts under the day's limits as any other.
    const switches = used(switchesRead);
    const soonComputer = computerRead.ok ? computerRead.value : null;
    const [blocked, read, runsThere] = await Promise.all([
      // An older build on a paid plan has no ads under Pricing v3 either (its account state has no `sponsored`).
      blockedReason(env, account, who.country, switches, v3 && !(legacy && shownPlanIdOf(account) !== "free")),
      early(readConsent(env, userId)),
      // A timed card in a new chat's first turn too, for only what that turn's send named (`namedByTurn`, below).
      early(soonComputer ? chatRunsOn(env, userId, chatId, soonComputer.instance_id, { newChat: (atSend || timed) && v3 }) : Promise.resolve(false)),
    ]);
    if (blocked) return none(blocked);
    // A browser's Global Privacy Control from the US opts the whole account out, not just this card.
    const consent = await honorGpc(env, account, used(read), who, now);
    const holds = yesHolds(env, consent, who);
    // Pricing v3: never an ad before the account saw the notice. On Free a yes
    // given before Pricing v3 counts as seen (`adsOnOf`), for any app.
    const yesOn = holds && adsOnOf(consent, account);
    // Where ads start on, from an app that knows Pricing v3, with no no (`toldHere`): the person is told, not
    // asked. The first reply's ad request delivers the notice: it counts as the reply's proof below, gets no
    // ad, and marks the notice shown, with nothing sent to Gravity or kept for it (no card request noted).
    // Ads show from the next reply, as after a yes, but with no hashed email until the person answers.
    const told = v3 && !legacy && !yesOn && toldHere(env, consent, who);
    if (!holds && !told) return none("consent");
    if (v3 && !yesOn && !told) return none("notice");
    deliversNotice = told && account.ad_notice_shown_at == null;
    // Only a chat on one of the account's own DAEX Cloud computers (or, under Pricing v3, one
    // that holds its cloud iPhone): never one on the person's own machine otherwise.
    const computer = used(computerRead);
    const onComputer = computer && used(runsThere) ? computer.instance_id : null;
    if (!onComputer && !phoneId) return none("not_cloud");
    targets = { instanceId: onComputer, phoneId };
    cloudInstanceId = onComputer;
    live = switches.live;
    emailHash = consent?.email_hash ?? null;
    // Pricing v3 replaces Free Small's look with the ad price, except for an older app on Free: its
    // card request still moves the look, so its Small stays as free as today (`adPrice.ts` `smallLookUntil`).
    lookUnder = v3 && !legacy ? null : consent;
  }
  // An ask with no text asks nothing: no card (a kept one included), no proof, no mark, no notice, no meter
  // start over. Checked before any kept answer is read, so a kept answer never backs an ask that asks nothing.
  if (!messages.length) return none("no_fill");
  // From the network of the account's own cloud computers: no proof, nothing sent to Gravity, no DAEX Free
  // Models meter start over. Under Pricing v3 for every chat; with it off, for a DAEX Free Models chat (the
  // Free plan's cards then keep their own rules). From DAEX Cloud's network otherwise (a VPN there): under
  // Pricing v3 it counts, and the owner hears of it.
  const asn = requestNetwork(request);
  const network = v3 || free ? await cloudNetworkOf(env, userId, asn, now) : null;
  // The ask at the send is refused the same way, and noted only once: by the ask at the reply's end.
  if (network === "own") {
    if (!atSend) await (v3 ? noteUnverified(env, account, targets, asn, now, waitUntil) : noteFreeModelsOwnNetwork(env, userId, asn, now, waitUntil));
    return none("unverified");
  }
  if (v3) {
    // The ask at the send proves nothing and delivers no notice: both stay with the ask at the
    // reply's end, made only while the card's place is on screen in a window in front. A timed
    // card delivers no notice either (the notice is a reply's), and its proof counts (and a proof
    // from DAEX Cloud's network is noted) only once its slot is claimed, below.
    if (atSend || timed) {
      if (deliversNotice) return none("notice");
      if (timed && network === "cloud") timedFromCloudNetwork = { asn };
    } else {
      if (network === "cloud") await noteCloudNetworkProof(env, account, asn, now, waitUntil);
      // The notice's delivery is the reply's proof with no request (once per account: it marks the notice shown).
      if (deliversNotice) {
        await countAdProof(env, account, { chatId, turnId, kind: "reply", freeModel: free != null, ...targets }, now).catch((error: unknown) => {
          reportCloudFailure("cloud.ad_price.proof_failed", { message: error instanceof Error ? error.message : "unknown" });
        });
        await markNoticeShown(env, userId, now);
        return none("notice");
      }
    }
  }
  // A timed card is always docked above the prompt box, whatever the account's format.
  const format = timed ? "above_prompt" : isSponsoredFormat(body.format) ? body.format : "below_reply";
  // The inline format is ADE's own linked sentence at the reply's end, never a
  // card, so it never asks for Gravity's design.
  const renderer = format === "inline" ? null : CLOUD_SPONSORED_RENDERERS.find((entry) => entry === body.renderer) ?? null;
  const placementId = `ade-${surfaceOf(body.surface, device)}-${PLACEMENTS[format].slug}`;
  const ask: GravityAsk = { userId, sessionChatId: chatId, device, emailHash, messages, format, placementId, renderer, live, freeModel: free != null, usage: free?.usage ?? null, kind: "reply" };
  if (timed) {
    // The turn's own card request (the ask sent with its message: its mark, or its turn row), kept by this server
    // in the last `TIMED_TURN_MS`, and no reply's-end proof of it yet. A turn no ask was sent with (an older app,
    // the iPhone app, an agent's own continuation) gets none (`no_turn`). The card is for the targets that request
    // named only, never one this ask adds.
    const turn = await timedTurnOf(env, userId, chatId, turnId, now);
    if (!turn) return none("no_turn");
    const named = namedByTurn(targets, turn.named);
    // Outside DAEX Free Models (whose meter the card starts over), a card that backs nothing is not asked for.
    if (!free && !named.instanceId && !named.phoneId) return none("not_cloud");
    // Answered within the apps' wait: a request whose reads ran long asks nothing, and the app asks again soon.
    if (Date.now() + ASK_COST_MS > now + ANSWER_BY_MS) return none("unavailable", { retryInMs: CARD_RETRY_MS });
    // The slot, by this server's clock: none sooner than the setting's minutes after the chat's last card request
    // or counted proof (a message sent in the turn starts them again), the turn's own send (its mark, whatever
    // that request's answer), or a timed card on one of its targets from any chat, nor the account's gap. The
    // claim reads the turn's rules above again in its own statement: a reply's end that proved the turn since
    // that read takes the slot from it.
    const key = `${TIMED_KEY_PREFIX}${now}`;
    const slot: CardSlot = { userId, chatId, key, placementId, chatEveryMs: cardRules!.everyMs, targets: named, gapMs: cardRules!.gapMs, afterNoCardMs: null, turn: { turnId } };
    if (!(await claimCardSlot(env, slot, now))) {
      if (!(await timedTurnOf(env, userId, chatId, turnId, now))) return none("no_turn");
      return none("too_soon", { retryInMs: await slotRetryInMs(env, slot, now) });
    }
    // The day's timed requests (`card_request`). Refused, no request goes: no proof, no mark, no meter start over,
    // until the next UTC day. Nothing of the slot is kept, so the ask at midnight UTC is never refused for this one.
    if (!(await reserveRequest(env, now, userId, cardRequests(settings), live))) {
      await releaseCardSlot(env, userId, chatId, key);
      return none("limit", { retryInMs: nextProofDayAt(now) - now });
    }
    // The request goes. Its proof is written before the partner is asked (`writeCardProof`): it backs the turn's
    // own targets as a reply's does, whatever the partner answers. One that left no row gives the slot back and
    // shows no card (nothing else was written): the app asks again in a minute. One whose row stands goes on.
    if (timedFromCloudNetwork) await noteCloudNetworkProof(env, account, timedFromCloudNetwork.asn, now, waitUntil);
    const proof = await writeCardProof(env, userId, chatId, key, () => countAdProof(env, account, { chatId, turnId: key, kind: "reply", freeModel: free != null, ...named, liveComputer: "kept", ownTurn: true }, now));
    if (!proof) {
      await releaseCardSlot(env, userId, chatId, key);
      return none("unavailable", { retryInMs: CARD_RETRY_MS, proved: false });
    }
    // Only then a DAEX Free Models chat's meter starts over, once per slot (`fmr:timed:<ms>`), so it never starts
    // over for a request that never went. One that fails twice loses only the start over (the owner hears of it).
    if (free) await twice(() => startMeterOverOnce(env, userId, chatId, key, now), "cloud.sponsored.card_event_failed");
    const answer = await askGravity(env, request, { ...ask, kind: "card" }, now, waitUntil) ?? { ad: null, reason: "unavailable" as const };
    await saveTurn(env, userId, chatId, key, now, answer);
    return json({ ...answer, key } satisfies CloudSponsoredAdAnswer);
  }
  // One request per turn: the ask at the reply's end after the one at the send, a reload or a
  // second screen reads the first answer. Except one: the send's request answered no card (it had
  // only the message, not the reply), so the reply's end asks once more, for its own placement, with
  // the reply's own text. A card kept is never replaced, whatever placement asks after it.
  // One wait per request, from its start: answered by `ANSWER_BY_MS`, and a request of its own only
  // with `ASK_COST_MS` still left before that.
  const answerBy = now + ANSWER_BY_MS;
  // `ASK_COST_MS` is checked only after a wait for another request's answer: a first claim that waited for
  // nothing asks, however long this request's reads took.
  let waited = false;
  const whenAnswered = () => {
    waited = true;
    return turnWhenAnswered(env, userId, chatId, turnId, placementId, format, now, answerBy);
  };
  const late = () => waited && Date.now() + ASK_COST_MS > answerBy;
  let backed = false;
  /**
   * This ask is a card request (Pricing v3), once: its own request went, the day's limit refused it
   * (`DAILY_LIMITED`), or it read the answer of the turn's request that went (`kept`: that request's claim
   * time). At the send: the mark that backs its targets, only for the turn's own request (a kept answer
   * read at the send marks and repairs nothing). At the reply's end, with the reply's text: the proof, once
   * per reply, under the account's day (`PROOFS_A_DAY`), the card request that backs its targets; read from
   * a kept answer it backs from that request's time and only the targets that request named
   * (`turnRequestTargets`), its window from now. A free-model chat on the person's own machine counts only
   * for the owner's report.
   */
  const backCard = async (kept: { at: number } | null): Promise<void> => {
    if (backed || !v3) return;
    backed = true;
    try {
      if (atSend) {
        if (!kept) await noteSendCardRequest(env, account, { chatId, turnId, freeModel: free != null, ...targets }, now);
        return;
      }
      const named = kept ? await turnRequestTargets(env, userId, chatId, turnId, targets) : targets;
      if (!(named.instanceId || named.phoneId || free)) return;
      await countAdProof(env, account, { chatId, turnId, kind: "reply", freeModel: free != null, ...named, ...(kept ? { cardAt: kept.at } : {}) }, now);
    } catch (error) {
      reportCloudFailure("cloud.ad_price.proof_failed", { message: error instanceof Error ? error.message : "unknown" });
    }
  };
  /**
   * A DAEX Free Models chat's meter starts over, once per turn (`startMeterOverOnce`), whatever Pricing v3
   * says: at the turn's card request (its first, one standing in for a first that died, or one the day's
   * limit alone refused), and at the reply's end once a request of the turn went (a second one after the
   * send's no card, or a kept answer read), for a send that went before the chat was one of these.
   */
  const meterStartsOver = async (): Promise<void> => {
    if (!free) return;
    try {
      await startMeterOverOnce(env, userId, chatId, turnId, now);
    } catch (error) {
      reportCloudFailure("cloud.sponsored.card_event_failed", { message: error instanceof Error ? error.message : "unknown", onCloudComputer: cloudInstanceId != null });
    }
  };
  /** This ask read the answer of the turn's request made at `at`: its card request, and at the reply's end the meter's. */
  const keptCard = async (at: number): Promise<void> => {
    await backCard({ at });
    if (!atSend) await meterStartsOver();
  };
  let stored = await readTurn(env, userId, chatId, turnId, placementId, format, now);
  // A request for this reply still out (the send's ask, or another screen's): its answer, once in.
  if (!atSend && stored && (stored.state === "pending" || stored.state === "retrying")) stored = await whenAnswered();
  // When this request took the turn for its second request (`claimRetry`): the row's claim time, which
  // its answer is saved under. Null for a first request.
  let retryAt: number | null = null;
  // The row it took was a first claim that died before Gravity answered it (never the send's answered no
  // card): this request stands in for the turn's first, its card request.
  let tookOver = false;
  /** The reply's end may take a turn with no card for its second request: after the send's no card, or a first claim that died. */
  const mayRetry = (found: StoredTurn | null): boolean => !atSend && messages.length > 0 && found != null
    && (found.state === "send_no_fill" || (found.state === "pending" && Date.now() - found.claimedAt > STALE_CLAIM_MS));
  /**
   * Takes the turn `found` read for its second request (`took`: the claim's time, by the same clock that
   * judged the row stale; `over`: the row was a dead first claim); or, when another ask at the reply's end
   * took it, that one's answer (`found`). `late`: too little time left in this request for a request of
   * its own (a later look asks).
   */
  // After the send's no card: when the send's request was made (the turn's request behind this ask).
  let sendAt: number | null = null;
  const takeRetry = async (found: StoredTurn): Promise<{ took: number; over: boolean; sendAt: number | null } | { found: StoredTurn | null } | { late: true }> => {
    if (late()) {
      // The send's request went: this ask read its no card.
      if (found.state === "send_no_fill") await keptCard(found.claimedAt);
      return { late: true };
    }
    const claimAt = Date.now();
    const from = found.state === "send_no_fill" ? "send_no_fill" : "pending";
    if (await claimRetry(env, userId, chatId, turnId, format, placementId, claimAt, from)) return { took: claimAt, over: from === "pending", sendAt: from === "send_no_fill" ? found.claimedAt : null };
    // The dead first claim answered meanwhile with the send's no card: that one, once, never as a dead claim.
    if (from === "pending") {
      const again = await readTurn(env, userId, chatId, turnId, placementId, format, now);
      if (again?.state === "send_no_fill" && await claimRetry(env, userId, chatId, turnId, format, placementId, claimAt, "send_no_fill")) return { took: claimAt, over: false, sendAt: again.claimedAt };
    }
    return { found: await whenAnswered() };
  };
  if (stored && mayRetry(stored)) {
    const taken = await takeRetry(stored);
    if ("late" in taken) return none("unavailable");
    if ("took" in taken) ({ took: retryAt, over: tookOver, sendAt } = taken);
    else stored = taken.found;
  }
  // Still out after the wait: no card yet, and the app asks on its next look (`unavailable` is never kept).
  if (retryAt == null && !atSend && stored && (stored.state === "pending" || (stored.state === "retrying" && Date.now() - stored.claimedAt <= STALE_CLAIM_MS))) {
    return none("unavailable");
  }
  /**
   * The card this reply's-end ask draws (made only while its place is on screen): marked shown on this
   * placement first, so a reply shows its one card once, on whichever surface reaches it first
   * (`markTurnShown`). One shown on another surface meanwhile is no card here. A mark that failed shows
   * nothing yet (`unavailable`, never kept: the app asks again at its next look), so no surface draws a
   * card it doesn't hold. The ask at the send draws nothing and marks nothing.
   */
  const drawn = async (answer: CloudSponsoredAdAnswer): Promise<Response> => {
    if (atSend || !answer.ad) return json(answer);
    try {
      if (!(await markTurnShown(env, userId, chatId, turnId, placementId))) return none("no_fill");
    } catch (error) {
      reportCloudFailure("cloud.sponsored.shown_failed", { message: error instanceof Error ? error.message : "unknown" });
      return none("unavailable");
    }
    return json(answer);
  };
  // A real ad saved before ads went back to test ads still keeps to the countries, tester or not.
  const kept = (found: StoredTurn) => (found.answer.ad && !found.answer.ad.test && outsideCountryList(env, who.country) ? none("country") : drawn(found.answer));
  /**
   * The turn's row as another request left it: its answer, or no card yet (`unavailable`) while one is
   * still out or none is kept. A second request that never answered (its Worker stopped) was the
   * turn's last: no card, kept by the app, never a third request.
   */
  const keptOf = async (found: StoredTurn | null) => {
    if (!found || found.state === "pending" || (found.state === "retrying" && Date.now() - found.claimedAt <= STALE_CLAIM_MS)) return none("unavailable");
    // A request went for this turn at its claim: its answer, read here, makes this ask a card request then.
    await keptCard(found.claimedAt);
    if (found.state === "retrying") return none("no_fill");
    return found.state === "answer" ? kept(found) : none("no_fill");
  };
  if (retryAt == null && stored) return keptOf(stored);
  // A first claim of its own, made now (after any wait above, then only with time left for its request).
  let firstAt: number | null = null;
  if (retryAt == null) {
    if (late()) return none("unavailable");
    firstAt = Date.now();
    if (!(await claimTurn(env, userId, chatId, turnId, format, placementId, firstAt))) {
      // Another ask claimed the turn between the read above and this claim (the send's, or another
      // screen's): its answer, once in. After a send's no card, the reply's end asks once more, as above.
      const found = await whenAnswered();
      if (!found || !mayRetry(found)) return keptOf(found);
      const taken = await takeRetry(found);
      if ("late" in taken) return none("unavailable");
      if (!("took" in taken)) return keptOf(taken.found);
      ({ took: retryAt, over: tookOver, sendAt } = taken);
    }
  }
  const retry = retryAt != null;
  /** When this request's claim was made: the row it saves its answer under. */
  const claimedAt = retryAt ?? firstAt ?? now;
  /**
   * This request is the turn's card request (its first, or one standing in for a first that died): its one
   * card event, below. In a DAEX Free Models chat that starts the meter over once the request is really
   * made for the person: it goes to Gravity (whatever Gravity answers, or if it fails: that is the
   * partner's, never theirs; started over before Gravity is asked, so the message's own model call finds it
   * done), or the day's limit alone refused it. A second request after the send's no card starts it over
   * only when nothing of the turn did (`meterStartsOver`).
   */
  const cardRequest = !retry || tookOver;
  // The second request counts under its own kind (`ad_retry`): refused, the send's no card stands as the turn's.
  if (!(await reserveRequest(env, now, userId, retry ? (free ? "free_model_ad_retry" : "ad_retry") : free ? "free_model_ad" : "ad", live))) {
    // A card request the limit refused counts as one only a day's first requests' worth of times (`DAILY_LIMITED`).
    const limited = cardRequest && await countUnder(env, utcDay(now), userId, DAILY_LIMITED[free ? "free_model_ad" : "ad"].kind, DAILY_LIMITED[free ? "free_model_ad" : "ad"].limit);
    if (limited) {
      await meterStartsOver();
      await backCard(null);
    }
    if (retry) {
      // A takeover of a dead first claim that the limits refused: no request went for this turn, so it keeps
      // no answer a later read could take for one (that read would back and start the meter over for nothing).
      if (tookOver && !limited) {
        await releaseTurn(env, userId, chatId, turnId, claimedAt, { retry: true });
        return none("limit");
      }
      // After the send's no card, that request stands behind this ask.
      if (!tookOver && sendAt != null) await keptCard(sendAt);
      await saveTurn(env, userId, chatId, turnId, claimedAt, { ad: null, reason: "no_fill" });
      return none("no_fill");
    }
    // A DAEX Free Models chat keeps a counted refusal as the turn's answer, so a repeat of the turn reads it and
    // starts the meter over no second time. Any other first claim goes, so a later ask may try.
    if (free && limited) await saveTurn(env, userId, chatId, turnId, claimedAt, { ad: null, reason: "limit" });
    else await releaseTurn(env, userId, chatId, turnId, claimedAt);
    return none("limit");
  }
  // The request goes: this ask is a card request (a second one too, with the reply's own text).
  await backCard(null);
  await meterStartsOver();
  // A real DAEX Cloud chat's card event (an older app's look on Free's Small).
  if (cardRequest && !free && lookUnder) await noteCardRequest(env, account, request, who, { chatId, turnId, instanceId: cloudInstanceId }, lookUnder, now, waitUntil);
  const replyAsk: GravityAsk = { ...ask, kind: retry ? "retry" : "reply" };
  const answer = await askGravity(env, request, replyAsk, now, waitUntil);
  if (!answer) {
    // A second one was the turn's last: no card is kept. A first claim goes, so a later ask may try
    // (a request of its own again, under the day's limit).
    if (retry) {
      await saveTurn(env, userId, chatId, turnId, claimedAt, { ad: null, reason: "no_fill" });
      return none("no_fill");
    }
    // A DAEX Free Models chat keeps it as no card (the send's: the reply's end may ask once more), so asking
    // this turn again never starts the meter over again. Any other first claim goes, so a later ask may try.
    if (free) {
      if (!(await saveTurn(env, userId, chatId, turnId, claimedAt, { ad: null, reason: "no_fill" }, { fromSend: atSend }))) return keptOf(await readTurn(env, userId, chatId, turnId, placementId, format, now));
      return none("no_fill");
    }
    await releaseTurn(env, userId, chatId, turnId, claimedAt);
    return none("unavailable");
  }
  // Its claim was taken over meanwhile (`claimRetry`, a stale claim): the turn's kept answer, never a second card.
  if (!(await saveTurn(env, userId, chatId, turnId, claimedAt, answer, { fromSend: atSend }))) return keptOf(await readTurn(env, userId, chatId, turnId, placementId, format, now));
  return drawn(answer);
}

/** A timed or routed ask the server could not answer in time, or whose proof it could not write: the app asks again this soon. */
const CARD_RETRY_MS = 60_000;

/**
 * A write a timed or routed card's request buys, tried twice: its result, or
 * null when both tries failed (the owner hears of each). Every write it
 * wraps is one per key, so a try that wrote before it failed is read as a
 * repeat the second time.
 */
async function twice<T>(write: () => Promise<T>, failure: string): Promise<{ value: T } | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return { value: await write() };
    } catch (error) {
      reportCloudFailure(failure, { message: error instanceof Error ? error.message : "unknown", attempt });
    }
  }
  return null;
}

/**
 * A timed or routed card's proof (`write`, `countAdProof` under the slot's key), written once its request is
 * reserved and before the partner is asked, tried twice. Null only when no row of it stands: the slot goes back
 * and no request goes, so a reserved request that never went backs nothing. A try can fail after its row went
 * in (its windows not set yet), and its retry can fail too: then the row stands, so the slot stays and the
 * request goes, never a proof with no request behind it, and the proof is written once more. The key is this
 * request's own (`ownTurn`), so a try that finds its row lands the cut try's settle in full, in the window this
 * request names (a DAEX Free Models card's own), before the meter starts over, and never counts it twice. A row
 * that can't be read is taken as standing. `proved`: it counted, its windows set.
 */
async function writeCardProof(env: GravityEnv, userId: string, chatId: string, key: string, write: () => Promise<ProofAnswer>): Promise<{ proved: boolean } | null> {
  const proof = await twice(write, "cloud.ad_price.proof_failed");
  if (proof) return { proved: provedBy(proof.value) };
  const stands = await env.DB.prepare("select 1 as hit from cloud_ad_proofs where user_id = ? and chat_id = ? and turn_id = ? limit 1")
    .bind(userId, chatId, key).first<{ hit: number }>()
    .then((row) => row != null, (error: unknown) => {
      reportCloudFailure("cloud.ad_price.proof_failed", { message: error instanceof Error ? error.message : "unknown", read: true });
      return true;
    });
  if (!stands) return null;
  return {
    proved: await write().then(provedBy, (error: unknown) => {
      reportCloudFailure("cloud.ad_price.proof_failed", { message: error instanceof Error ? error.message : "unknown", attempt: 2 });
      return false;
    }),
  };
}

/**
 * A routed card (`phase: "routed"`, `sponsoredCards.ts`): in `chatId`, a chat
 * whose agent made a lane on one of the account's cloud computers (the
 * launch's `madeBy`, the app's word), a card for that lane's computer, docked
 * above the prompt box. What it buys: one window for that one computer, never
 * a card request's backing nor a clear of its openings (nobody looked at that
 * lane), never the chat's own machine and never a phone. The server finds the
 * lane itself (`owedRoutedCard`). Every rule a sent message's proof needs:
 * the setting, Pricing v3, the ad switch, the country, ads on with the notice
 * already shown (a DAEX Free Models chat's exception never makes one), and the
 * network. At most one computer, the one whose ad time ends first; the slot is
 * the account's gap (a minute after a request that showed no card), claimed
 * in one statement, so two screens get one card. Its own day's count
 * (`routed_request`) bounds it. Its proof is written before the partner is
 * asked, once its request goes, and counts whatever the partner answers (a
 * card, none, or a failure after a real try), only while the lane's computer
 * is still the account's and awake (read in the proof's own insert); `proved`
 * says it counted.
 *
 * An ask with no text answers whether a card is owed and asks nothing
 * (`needs_text`: ask again with the chat's text), so the chat's text leaves
 * the app only when a card is owed and could be asked for now (the account's
 * gap passed, the day's routed requests and, for live ads, the day's live
 * ceiling not used up). The request carries the text of the chat on screen
 * under that chat's own session: the client holding it has nothing
 * of the lane's chat. Where the chat runs is checked, failing closed: a chat
 * any cloud computer saved names that computer, which must be the account's
 * own and hold the chat as a person's; a chat named on no computer must have
 * no copy on any. Starts no DAEX Free Models meter over.
 */
async function handleRoutedAd(
  request: Request,
  env: GravityEnv,
  userId: string,
  body: Record<string, unknown>,
  { chatId, device }: { chatId: string; device: CloudSponsoredDevice },
  rules: CardRules,
  now: number,
  waitUntil?: CloudWaitUntil,
): Promise<Response> {
  const none = (reason: CloudSponsoredNoAdReason, more: Omit<CloudSponsoredAdAnswer, "ad" | "reason"> = {}) => json({ ad: null, reason, ...more } satisfies CloudSponsoredAdAnswer);
  const who = sponsoredRequester(request);
  const [account, settings] = await Promise.all([loadAccount(env, userId, now), readCloudSettings(env)]);
  // Only where the ad price exists, from an app that knows it.
  if (!knowsPricingV3(request) || !(await v3For(env, userId, settings))) return none("off");
  const switches = await gravitySwitches(env, settings);
  const blocked = await blockedReason(env, account, who.country, switches, true);
  if (blocked) return none(blocked);
  // A browser's Global Privacy Control from the US opts the whole account out, not just this card.
  const consent = await honorGpc(env, account, await readConsent(env, userId), who, now);
  if (!adsOnHere(env, consent, account, who, true, now)) return none("consent");
  // The notice is a reply's to deliver: never a routed card.
  if (!(yesHolds(env, consent, who) && adsOnOf(consent, account)) && account.ad_notice_shown_at == null) return none("notice");
  // Where the chat runs, failing closed. A computer it names must be the account's own and hold the chat as a
  // person's; a chat it names on no computer must have no copy on any. The chat's own computer is never its
  // own routed card's.
  let own: string | null = null;
  if (body.instanceId != null) {
    const computer = await ownCloudComputer(env, userId, body.instanceId);
    if (!computer || !(await chatRunsOn(env, userId, chatId, computer.instance_id))) return none("not_cloud");
    own = computer.instance_id;
  } else if (await env.DB.prepare("select 1 as hit from cloud_chat_copies where user_id = ? and chat_id = ? limit 1").bind(userId, chatId).first<{ hit: number }>()) {
    return none("not_cloud");
  }
  const found = await owedRoutedCard(env, account, chatId, own, rules.gapMs, now);
  if ("retryInMs" in found) return none("none_owed", { retryInMs: found.retryInMs });
  const routed = found.owed;
  const placementId = `ade-${surfaceOf(body.surface, device)}-${PLACEMENTS.above_prompt.slug}`;
  const key = `${ROUTED_KEY_PREFIX}${now}`;
  // Kept under the lane's chat, so the chat on screen spaces its own timed cards by its own requests only. Never
  // given back once its request went: one whose request got no card still spaces the next, by a minute.
  const slot: CardSlot = { userId, chatId: routed.chatId, key, placementId, chatEveryMs: null, targets: null, gapMs: rules.gapMs, afterNoCardMs: ROUTED_AFTER_NO_CARD_MS, turn: null };
  // Owed: only now does the chat's text come (an ask with none asks nothing, and writes nothing), and only once
  // the card could be asked for now: the account's gap passed, and neither the day's routed requests nor (live ads
  // only) the day's live ceiling used up, as `reserveRequest` reads them.
  const messages = readMessages(body.messages, 2);
  if (!messages.length) {
    const wait = await slotWaitMs(env, slot, now);
    if (wait > 0) return none("too_soon", { retryInMs: Math.max(1_000, Math.ceil(wait)) });
    if (await dayCountUsed(env, now, userId, routedRequests(settings), switches.live)) return none("limit", { routed, retryInMs: nextProofDayAt(now) - now });
    return none("needs_text", { routed });
  }
  const asn = requestNetwork(request);
  const network = await cloudNetworkOf(env, userId, asn, now);
  if (network === "own") {
    await noteUnverified(env, account, { instanceId: null, phoneId: null }, asn, now, waitUntil);
    return none("unverified");
  }
  // Answered within the apps' wait: a request whose reads ran long asks nothing, and the app asks again soon.
  if (Date.now() + ASK_COST_MS > now + ANSWER_BY_MS) return none("unavailable", { retryInMs: CARD_RETRY_MS });
  if (!(await claimCardSlot(env, slot, now))) return none("too_soon", { retryInMs: await slotRetryInMs(env, slot, now) });
  // The day's routed requests (or live ceiling) used up: nothing of the slot is kept, so the ask at midnight UTC is never refused for this one.
  if (!(await reserveRequest(env, now, userId, routedRequests(settings), switches.live))) {
    await releaseCardSlot(env, userId, routed.chatId, key);
    return none("limit", { routed, retryInMs: nextProofDayAt(now) - now });
  }
  // The request goes: the lane's proof first (`writeCardProof`), only while the lane's computer is still the
  // account's and awake (read in the insert); a write that left no row gives the slot back and shows no card.
  if (network === "cloud") await noteCloudNetworkProof(env, account, asn, now, waitUntil);
  const proof = await writeCardProof(
    env, userId, routed.chatId, key,
    () => countAdProof(env, account, { chatId: routed.chatId, turnId: key, kind: "reply", freeModel: false, instanceId: routed.instanceId, phoneId: null, liveComputer: "awake", ownTurn: true }, now),
  );
  if (!proof) {
    await releaseCardSlot(env, userId, routed.chatId, key);
    return none("unavailable", { retryInMs: CARD_RETRY_MS, routed, proved: false });
  }
  const { proved } = proof;
  const renderer = CLOUD_SPONSORED_RENDERERS.find((entry) => entry === body.renderer) ?? null;
  const cardAsk: GravityAsk = {
    userId, sessionChatId: chatId, device, emailHash: consent?.email_hash ?? null, messages, format: "above_prompt", placementId, renderer, live: switches.live, freeModel: false, usage: null, kind: "card",
  };
  const answer = await askGravity(env, request, cardAsk, now, waitUntil) ?? { ad: null, reason: "unavailable" as const };
  await saveTurn(env, userId, routed.chatId, key, now, answer);
  return json({ ...answer, key, routed, proved } satisfies CloudSponsoredAdAnswer);
}

/** A card's proof counted: written now, or already there (a write that landed before its try failed). */
const provedBy = (answer: ProofAnswer): boolean => answer.counted || answer.reason === "repeat";

/** One card request to Gravity: who asks, for which chat's session, with what text, in which place. */
type GravityAsk = {
  userId: string;
  /** The chat whose session Gravity groups the request under: the chat the card shows in. */
  sessionChatId: string;
  device: CloudSponsoredDevice;
  emailHash: string | null;
  messages: CloudSponsoredMessage[];
  format: CloudSponsoredFormat;
  placementId: string;
  renderer: (typeof CLOUD_SPONSORED_RENDERERS)[number] | null;
  live: boolean;
  /** A DAEX Free Models chat's card: counted as one of theirs. */
  freeModel: boolean;
  usage: ModelUsage | null;
  /**
   * Which request this is, for the owner's counts, each in its own columns so the reply's fill rates and the
   * formats' A/B test hold only the turn's first requests: `reply`, a turn's first; `retry`, its second
   * (`claimRetry`); `card`, a timed or routed card (its request counted as `card_request` when reserved).
   */
  kind: "reply" | "retry" | "card";
};

/** The owner's counts when a request goes (`request`) and when it got a card (`fill`). */
function askCounts(ask: Pick<GravityAsk, "kind" | "format" | "freeModel">): { request: string[]; fill: string[] } {
  const { kind, format, freeModel } = ask;
  if (kind === "card") return { request: [], fill: ["card_fill"] };
  if (kind === "retry") return { request: [`ad_retry:${format}`], fill: ["ad_retry_fill", `ad_retry_fill:${format}`] };
  return { request: [`ad_request:${format}`], fill: ["ad_fill", `ad_fill:${format}`, ...(freeModel ? ["fm_ad_fill"] : [])] };
}

/**
 * The owner's counts (the A/B test's requests, fills and hides per format) only add up for the owner's
 * numbers: after the answer (`waitUntil`), and a failed one never holds the reply's claim or its card.
 */
async function countLater(env: GravityEnv, now: number, userId: string, kinds: string[], waitUntil?: CloudWaitUntil): Promise<void> {
  if (kinds.length === 0) return;
  const work = count(env, now, userId, kinds).catch(() => reportCloudFailure("cloud.sponsored.count_failed", {}));
  if (waitUntil) waitUntil(work);
  else await work;
}

/**
 * Asks Gravity for one card, the end user's address and device forwarded: the
 * answer (a card, or none to show), or null when Gravity didn't answer (the
 * owner hears of it). The request's count for the owner's numbers goes
 * here, and its fill when it got a card.
 */
async function askGravity(env: GravityEnv, request: Request, ask: GravityAsk, now: number, waitUntil?: CloudWaitUntil): Promise<CloudSponsoredAdAnswer | null> {
  const { userId, device, format, placementId, renderer, live } = ask;
  const slot = PLACEMENTS[format];
  const ip = clientIp(request);
  await countLater(env, now, userId, askCounts(ask).request, waitUntil);
  const hashedEmail = hashedEmailFor(device, ask.emailHash);
  const result = await gravityAds(
    {
      body: {
        gravity_context: {
          sessionId: await gravitySessionId(userId, ask.sessionChatId),
          user: { id: await gravityUserId(userId), ...(hashedEmail ? { hashed_email: hashedEmail } : {}) },
          device: {
            ua: clientUa(request, device) ?? undefined,
            device_type: device.type,
            os: device.os,
            ...(device.osVersion ? { os_version: device.osVersion } : {}),
          },
        },
      },
      headers: ip ? { "x-forwarded-for": ip } : {},
    },
    ask.messages,
    [{
      placement: slot.placement,
      placement_id: placementId,
      ...(slot.maxChars ? { max_ad_text_chars: slot.maxChars } : {}),
      // No data units or image layouts: their pictures come from the
      // advertiser's own hosts, which ADE's pages don't load, and the Swift
      // SDK draws neither. Left out as Gravity's Swift SDK leaves it out (the
      // web SDK would otherwise declare them), so the engine sends its design.
      capabilities: undefined,
    }],
    // Gravity's design only for a client that draws it with Gravity's renderer
    // (`renderer`); never a frame, which no ADE client hosts.
    {
      apiKey: env.GRAVITY_API_KEY,
      production: live,
      supportsSpec: renderer !== null,
      ...(renderer ? { specCapabilities: renderer } : {}),
      enableFrames: false,
      timeoutMs: REQUEST_TIMEOUT_MS,
      // The chat's last model call, for Gravity's dashboard (ADE Free Models only).
      ...(ask.usage ? { usage: ask.usage } : {}),
    },
  ).catch(() => null);
  if (!result || (result.status !== 200 && result.status !== 204 && result.status !== 202)) {
    // Gravity's answer is never an error for the person: no card, and the owner hears of it.
    reportCloudFailure("cloud.sponsored.ad_failed", { status: result?.status ?? 0 });
    return null;
  }
  const ad = adOfGravity(result.ads[0], !live, renderer);
  if (ad?.gravity?.favicon && renderer === "web1") {
    const inlined = await inlineFavicon(ad.gravity.favicon);
    if (inlined) ad.gravity.favicon = inlined;
    else delete ad.gravity.favicon;
  }
  if (ad) await countLater(env, now, userId, askCounts(ask).fill, waitUntil);
  return ad ? { ad } : { ad: null, reason: "no_fill" };
}

/**
 * The most one request of this server's for a card takes: DAEX's own time
 * limit on Gravity's answer, the icon's, and a second for the writes.
 */
const ASK_COST_MS = REQUEST_TIMEOUT_MS + FAVICON_TIMEOUT_MS + 1_000;
/**
 * Every ask is answered by this long after it began, waits included: well
 * inside the apps' 10 s limit, and past another request's `ASK_COST_MS`.
 */
const ANSWER_BY_MS = 8_000;
const TURN_WAIT_STEP_MS = 250;

/** The reply's row once no request for it is out, or as it is at `answerBy` (this request's one wait). */
async function turnWhenAnswered(env: GravityEnv, userId: string, chatId: string, turnId: string, placementId: string, format: CloudSponsoredFormat, now: number, answerBy: number): Promise<StoredTurn | null> {
  let stored = await readTurn(env, userId, chatId, turnId, placementId, format, now);
  while (stored && (stored.state === "pending" || stored.state === "retrying") && Date.now() + TURN_WAIT_STEP_MS <= answerBy) {
    // A claim never answered (its Worker stopped) won't be: no use waiting for it.
    if (Date.now() - stored.claimedAt > STALE_CLAIM_MS) break;
    await new Promise((resolve) => setTimeout(resolve, TURN_WAIT_STEP_MS));
    stored = await readTurn(env, userId, chatId, turnId, placementId, format, now);
  }
  return stored;
}

/**
 * The one card event, at a turn's card request (its first, or one standing
 * in for a first that died): the ask sent with the turn's message from a
 * current app, or the ask at the reply's end from an older one. DAEX's apps
 * ask only while the chat's card place is on screen in a window in front,
 * and nothing rewards a view or a click. A real DAEX Cloud chat's request
 * from the US is a look that keeps Free's Small free, its network read by the
 * tripwire (`sponsoredSmall.ts`), once the day's limit took it, whatever
 * Gravity answers. (A DAEX Free Models chat's meter starts over in
 * `handleAd`'s `meterStartsOver`, once per turn.) Never fails the card.
 */
async function noteCardRequest(
  env: GravityEnv,
  account: AccountRow,
  request: Request,
  who: SponsoredRequester,
  /** The reply the ad was asked for, and the account's own DAEX Cloud computer it runs on (null for a free-model chat elsewhere). */
  reply: { chatId: string; turnId: string; instanceId: string | null },
  lookUnder: ConsentRow,
  now: number,
  waitUntil?: CloudWaitUntil,
): Promise<void> {
  try {
    await noteSmallLook(env, account, lookUnder, who.country, requestNetwork(request), now, waitUntil);
  } catch (error) {
    reportCloudFailure("cloud.sponsored.card_event_failed", {
      message: error instanceof Error ? error.message : "unknown",
      onCloudComputer: reply.instanceId != null,
    });
  }
}

/**
 * The person hid a reply's card: counted once per reply, under the format it
 * was asked in, for the A/B test. A timed or routed card's hide (its key) is
 * counted apart (`card_hide`): those cards are no arm's. Only a reply that got
 * a card counts; the answer is always a 200, and nothing is kept but the count.
 */
async function handleHide(request: Request, env: GravityEnv, userId: string, now: number): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const chatId = shortString(body.chatId, 160);
  const turnId = shortString(body.turnId, 160);
  if (!chatId || !ROW_ID.test(chatId) || !turnId || !ROW_ID.test(turnId)) return badRequest("Name the chat and its reply.");
  // The counts and the reply's mark in one transaction: a hide is counted exactly when it is marked.
  const unhidden = "user_id = ? and chat_id = ? and turn_id = ? and ad_json is not null and hidden_at is null and created_at >= ?";
  const since = now - TURN_TTL_MS;
  const countHide = (who: string) => env.DB.prepare(`
    insert into cloud_sponsored_days (day, user_id, kind, count)
    select ?, ?, case when ${serverKeySql()} then 'card_hide' else 'ad_hide:' || coalesce(format, 'below_reply') end, 1 from cloud_sponsored_turns where ${unhidden}
    on conflict (day, user_id, kind) do update set count = count + 1
  `).bind(utcDay(now), who, userId, chatId, turnId, since);
  const results = await env.DB.batch([
    countHide(userId),
    countHide(ALL),
    env.DB.prepare(`update cloud_sponsored_turns set hidden_at = ? where ${unhidden}`).bind(now, userId, chatId, turnId, since),
  ]);
  return json({ ok: true, counted: (results[2]?.meta?.changes ?? 0) > 0 });
}

/**
 * An agent on an ADE Cloud computer asks the Index for a service the person
 * needs. Only from the account's own cloud computer, only while a person has
 * one of its chats or terminals open (their address and device go with it),
 * and only on an account that may see cards and said yes.
 */
async function handleIndex(request: Request, env: GravityEnv, userId: string, now: number): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const need = typeof body.need === "string" ? body.need.replace(/\s+/g, " ").trim().slice(0, CLOUD_SPONSORED_NEED_MAX_CHARS) : "";
  if (need.length < 3) return badRequest("Say what the person needs.");
  const none = (reason: CloudSponsoredIndexAnswer["reason"]) => json({ pick: null, reason } satisfies CloudSponsoredIndexAnswer);

  const account = await loadAccount(env, userId, now);
  const computer = await ownCloudComputer(env, userId, body.instanceId);
  if (!computer) return none("not_cloud");
  const viewer = await env.DB.prepare("select * from cloud_sponsored_viewers where user_id = ? and instance_id = ?")
    .bind(userId, computer.instance_id).first<{ ip: string | null; ua: string | null; os: string; tracking: string | null; country: string | null; region: string | null; seen_at: number }>();
  // The country is the person's, from their last look at the chat: the agent's computer is not where they are.
  const settings = await readCloudSettings(env);
  const switches = await gravitySwitches(env, settings);
  const blocked = await blockedReason(env, account, viewer?.country ?? null, switches, await v3For(env, userId, settings));
  if (blocked) return none(blocked);
  // Gravity's Index has no test mode, so before go-live only the testers' searches reach it,
  // and a tester abroad gets none: its picks are real recommendations.
  if (!switches.live && switches.mode !== "testers") return none("off");
  if (outsideCountryList(env, viewer?.country ?? null)) return none("country");
  const consent = await readConsent(env, userId);
  // The person's country, state and browser are those of their last look at the chat (a viewer row exists only after a yes that held there).
  if (!yesHolds(env, consent, { country: viewer?.country ?? null, region: viewer?.region ?? null, gpc: false })) return none("consent");
  if (!viewer?.ip || now - viewer.seen_at > SPONSORED_VIEWER_FRESH_MS) return none("nobody_watching");
  const chatId = shortString(body.chatId, 160);
  if (chatId && ROW_ID.test(chatId)) {
    // A chat with no copy yet is on its first turn, before its copy is saved.
    if (!(await chatRunsOn(env, userId, chatId, computer.instance_id, { newChat: true }))) return none("not_cloud");
  }
  if (!(await reserveRequest(env, now, userId, "index", switches.live))) return none("limit");
  const messages = readMessages(body.messages, INDEX_CONTEXT_MESSAGES);
  // The person's own device decides, as for a card: an iPhone without tracking allowed sends no email.
  const hashedEmail = hashedEmailFor(viewer, consent.email_hash);

  let response: Response;
  try {
    response = await fetch(INDEX_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.GRAVITY_API_KEY! },
      body: JSON.stringify({
        query: need,
        user_ip: viewer.ip,
        ...(viewer.ua ? { user_agent: viewer.ua } : {}),
        ...(chatId && ROW_ID.test(chatId) ? { session_id: await gravitySessionId(userId, chatId) } : {}),
        ...(hashedEmail ? { hashed_email: hashedEmail } : {}),
        ...(viewer.country ? { country: viewer.country } : {}),
        ...(messages.length ? { context: { messages } } : {}),
        max_options: 1,
        vertical: "developer",
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2),
    });
  } catch {
    reportCloudFailure("cloud.sponsored.index_failed", { status: 0 });
    return none("unavailable");
  }
  if (!response.ok) {
    reportCloudFailure("cloud.sponsored.index_failed", { status: response.status });
    return none(response.status === 429 ? "limit" : "unavailable");
  }
  const pick = pickOfIndex(await response.json().catch(() => {
    reportCloudFailure("cloud.sponsored.index_unreadable", { status: response.status });
    return null;
  }));
  if (pick) await count(env, now, userId, ["index_pick"]);
  return json({ pick, ...(pick ? {} : { reason: "no_fill" as const }) } satisfies CloudSponsoredIndexAnswer);
}
