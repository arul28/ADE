import type {
  CloudAccountState,
  CloudAdsState,
  CloudComputerPrice,
  CloudFullPriceReason,
  CloudPrice,
  CloudPricingState,
} from "../../../account-directory/src/cloud/contract";
import { BRAND } from "./brand";
import type { CloudUnitWords } from "./cloudUnitWords";

/**
 * Pricing v3's words: both prices at every price, what a computer costs now
 * and why, the ads notice and switch, and the CLI and automation notices. One
 * source for the desktop, the web client and `daex cloud status`; the phone
 * writes the same (`/Volumes/Dev/scratch/pricing-v3/copy.md` is the list).
 *
 * The server decides every number (`CloudAccountState.pricing`, the catalog's
 * `adMultiplierMilli`). Nothing here computes a price: it only says the two
 * the server sent, in the order the person's setting makes them.
 */

/** What a person's account says about ads, read from `pricing`. Null without Pricing v3: every screen is today's. */
export type CloudAdsView = CloudAdsState & {
  /** A second price shows: the country has ads and the discount is above 0. */
  second: boolean;
  /** The account is on the Free plan: the notice says Small is free with ads. */
  freePlan: boolean;
};

export function cloudPricingOf(account: { pricing?: CloudPricingState | null } | null | undefined): CloudPricingState | null {
  const pricing = account?.pricing;
  return pricing && typeof pricing === "object" && pricing.ads && typeof pricing.ads === "object" ? pricing : null;
}

export function cloudAdsViewOf(account: (Pick<CloudAccountState, "plan"> & { pricing?: CloudPricingState | null }) | null | undefined): CloudAdsView | null {
  const pricing = cloudPricingOf(account);
  if (!pricing) return null;
  const ads = pricing.ads;
  const discountPct = Number.isFinite(ads.discountPct) ? Math.max(0, ads.discountPct) : 0;
  return {
    ...ads,
    discountPct,
    second: ads.available === true && discountPct > 0,
    freePlan: account?.plan === "free",
  };
}

/** A product's two prices, in thousandths of a Medium-hour unit, an hour (computers) or a minute (the iPhone, a Mac). */
export type CloudRatePair = { fullMilli: number; adMilli: number | null };

export type CloudRateUnit = "hour" | "minute";

const per = (unit: CloudRateUnit) => (unit === "hour" ? "an hour" : "a minute");
const shortPer = (unit: CloudRateUnit) => (unit === "hour" ? "/h" : "/min");

/**
 * A rate's shown number of credits ("8", "2.5"), rounded to the nearest
 * hundredth: not floored like a balance (`words.num`).
 */
export function cloudRateNumber(milli: number, words: CloudUnitWords): string {
  return words.count(Math.max(0, milli) / 1000).split(" ")[0]!;
}

function creditsPer(milli: number, words: CloudUnitWords, unit: CloudRateUnit): string {
  return `${words.count(Math.max(0, milli) / 1000)} ${per(unit)}`;
}

/**
 * A product's price, both prices where they differ: the first is what the
 * person pays with their setting now (`leadAd`, default the account's ads
 * switch), the second the other one.
 *
 * - ads on: "8 credits an hour with ads · 10 with no ads"
 * - ads off: "10 credits an hour · 8 with ads"
 * - no ads here, a discount of 0, or no ad rate: "10 credits an hour"
 * - free either way: "Free"; Free's Small: "Free with ads · 5 credits an hour with no ads"
 */
export function cloudRateText(
  pair: CloudRatePair,
  view: CloudAdsView | null,
  words: CloudUnitWords,
  unit: CloudRateUnit = "hour",
  leadAd: boolean = view?.on === true,
): string {
  const full = Math.max(0, pair.fullMilli);
  const ad = pair.adMilli == null ? null : Math.max(0, pair.adMilli);
  const single = full === 0 ? "Free" : creditsPer(full, words, unit);
  // A discount of 0 makes both prices equal (no second price), except Free's Small, free with ads.
  if (!view || !view.available || ad == null || ad === full) return single;
  if (leadAd) {
    if (ad === 0) return `Free with ads · ${full === 0 ? "Free" : creditsPer(full, words, unit)} with no ads`;
    return `${creditsPer(ad, words, unit)} with ads · ${cloudRateNumber(full, words)} with no ads`;
  }
  return `${single} · ${ad === 0 ? "Free" : cloudRateNumber(ad, words)} with ads`;
}

/** The price paid now of a pair, and whether that is the price with ads. */
function compactRate(pair: CloudRatePair, view: CloudAdsView | null, leadAd: boolean): { value: number; withAds: boolean } {
  const full = Math.max(0, pair.fullMilli);
  const ad = pair.adMilli == null ? null : Math.max(0, pair.adMilli);
  const withAds = Boolean(view?.available && ad != null && ad !== full && leadAd);
  return { value: withAds ? ad! : full, withAds };
}

/** The compact form for narrow places: "8/h with ads", "10/h", "Free", "4/min with ads". */
export function cloudRateCompact(
  pair: CloudRatePair,
  view: CloudAdsView | null,
  words: CloudUnitWords,
  unit: CloudRateUnit = "hour",
  leadAd: boolean = view?.on === true,
): string {
  const { value, withAds } = compactRate(pair, view, leadAd);
  if (value === 0) return withAds ? "Free with ads" : "Free";
  return `${cloudRateNumber(value, words)}${shortPer(unit)}${withAds ? " with ads" : ""}`;
}

/** The compact form with the account's unit, where nothing else names it: "5 credits/min", "4 credits/min with ads", "Free". */
export function cloudRateCompactCounted(
  pair: CloudRatePair,
  view: CloudAdsView | null,
  words: CloudUnitWords,
  unit: CloudRateUnit = "hour",
  leadAd: boolean = view?.on === true,
): string {
  const { value, withAds } = compactRate(pair, view, leadAd);
  if (value === 0) return withAds ? "Free with ads" : "Free";
  return `${words.count(value / 1000)}${shortPer(unit)}${withAds ? " with ads" : ""}`;
}

/** A catalog size's two prices. */
export function cloudTierRatePair(tier: { multiplierMilli: number; adMultiplierMilli?: number | null }): CloudRatePair {
  return { fullMilli: tier.multiplierMilli, adMilli: tier.adMultiplierMilli ?? null };
}

/**
 * A size's credits an hour (thousandths) at the price paid now: its price
 * with ads while ads are on here (Settings' size table and its "Left at this
 * size"), else the full price. A start that always pays the full price (a CLI
 * session, an automation, an outside agent) passes no `view`.
 */
export function cloudTierRateNowMilli(tier: { multiplierMilli: number; adMultiplierMilli?: number | null }, view: CloudAdsView | null): number {
  const pair = cloudTierRatePair(tier);
  return view?.available === true && view.on && pair.adMilli != null ? pair.adMilli : pair.fullMilli;
}

/** A computer's or the iPhone's price now, as its two prices (`rateMilli` is now, `otherRateMilli` the other). */
export function cloudPriceNowPair(price: Pick<CloudPrice, "now" | "rateMilli" | "otherRateMilli">): CloudRatePair {
  return price.now === "ad"
    ? { fullMilli: price.otherRateMilli, adMilli: price.rateMilli }
    : { fullMilli: price.rateMilli, adMilli: price.otherRateMilli };
}

/** "8 credits an hour with ads · 10 with no ads" for the ad price now, "10 credits an hour · 8 with ads" for the full price. */
export function cloudPriceNowText(price: CloudPrice, view: CloudAdsView | null, words: CloudUnitWords, unit: CloudRateUnit = "hour"): string {
  return cloudRateText(cloudPriceNowPair(price), view, words, unit, price.now === "ad");
}

export function cloudPriceNowCompact(price: CloudPrice, view: CloudAdsView | null, words: CloudUnitWords, unit: CloudRateUnit = "hour"): string {
  return cloudRateCompact(cloudPriceNowPair(price), view, words, unit, price.now === "ad");
}

/** "for an hour", "for 30 minutes", "for 2 hours", "for a day"; null for a value with no plain word. */
function windowWords(minutes: number): string | null {
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes === 60) return "for an hour";
  if (minutes === 1440) return "for a day";
  if (minutes < 60 || minutes === 90) return `for ${minutes} minutes`;
  if (minutes % 60 === 0 && minutes < 1440) return `for ${minutes / 60} hours`;
  return null;
}

/** Why a computer has the ad price while ads read off here: an ad time that began earlier has not ended. */
export const CLOUD_AD_TIME_HOLDS_LINE = "This computer keeps the price with ads until its current ad time ends.";
/** `CLOUD_AD_TIME_HOLDS_LINE` for the cloud iPhone. */
export const CLOUD_PHONE_AD_TIME_HOLDS_LINE = "The phone keeps the price with ads until its current ad time ends.";

/**
 * Why a computer's price is not the one the switch suggests, in one line: why
 * it has the full price while ads are on, or why it has the ad price while
 * ads are off. Null otherwise, and where there are no ads (nothing about ads
 * shows there). A full-price reason the app doesn't know reads "Full price".
 */
export function cloudFullPriceReasonLine(
  price: Pick<CloudPrice, "now" | "reason"> & Partial<Pick<CloudPrice, "rateMilli" | "otherRateMilli">>,
  view: CloudAdsView | null,
): string | null {
  if (!view || !view.available) return null;
  // One price (a paid plan's Small, the iPhone started before Pricing v3): the two prices are the same, so no reason.
  if (price.rateMilli != null && price.rateMilli === price.otherRateMilli) return null;
  // Ads read off here, yet the ad price: an ad time that began earlier holds it (a Free Models chat, another place
  // or app, a time that began before the 24 hours ran out, an older app's Small look). The line names no cause.
  if (!view.on) return price.now === "ad" ? CLOUD_AD_TIME_HOLDS_LINE : null;
  if (price.now !== "full") return null;
  const reason = price.reason as CloudFullPriceReason | null;
  if (reason === "ads_off" || reason === "no_ads_here") return null;
  switch (reason) {
    case "cli_session":
      return "Full price: a CLI session runs here";
    case "automation":
      return "Full price: an automation runs here";
    case "outside_agent":
      return "Full price: an outside agent works here";
    case "not_in_use": {
      const span = windowWords(view.windowMinutes);
      return span ? `Full price: no chat in use ${span}` : "Full price: no chat in use lately";
    }
    case "unverified":
      return "Full price: ads cannot show on this connection";
    default:
      return "Full price";
  }
}

/** The account's price for one computer, or null when the server lists none (or Pricing v3 is off). */
export function cloudComputerPriceOf(
  account: { pricing?: CloudPricingState | null } | null | undefined,
  instanceId: string | null | undefined,
): CloudComputerPrice | null {
  if (!instanceId) return null;
  return cloudPricingOf(account)?.computers.find((entry) => entry.instanceId === instanceId) ?? null;
}

/**
 * The sentence of the notice and the switch. `state`: "on" where ads start on
 * (the notice) or are on (the switch), "ask" where the person is asked first
 * or ads are off.
 */
export function cloudAdsSentence(view: Pick<CloudAdsView, "discountPct" | "freePlan">, state: "on" | "ask"): string {
  const pct = view.discountPct;
  if (view.freePlan) {
    if (pct <= 0) return state === "on" ? "Ads are on, so Small computers are free." : "Turn on ads, so Small computers are free.";
    return state === "on"
      ? `Ads are on: Small computers are free, and bigger ones cost ${pct}% less.`
      : `Turn on ads: Small computers are free, and bigger ones cost ${pct}% less.`;
  }
  if (pct <= 0) return state === "on" ? `Ads are on in your ${BRAND.CLOUD_NAME} chats.` : `Turn on ads in your ${BRAND.CLOUD_NAME} chats?`;
  return state === "on" ? `Ads are on, so ${BRAND.CLOUD_NAME} costs ${pct}% less.` : `Turn on ads to pay ${pct}% less.`;
}

/**
 * Whether the words may say ads are on. Once the person answered, or on a
 * server that delivers the notice itself (`noticeDue` present), the server's
 * `on`: past the first 24 hours with the notice still due it is false, and
 * nothing may claim ads are on or show the price with ads. An older server
 * leaves `noticeDue` out and holds `on` false until the answer: there the
 * notice's own words, where ads start on.
 */
export function cloudAdsSaysOn(view: Pick<CloudAdsView, "on" | "startsOn" | "noticeSeen" | "noticeDue">): boolean {
  return view.noticeSeen || view.noticeDue !== undefined ? view.on : view.startsOn;
}

/** The fixed words of the notice, the switch and the two full-price notices. */
export const CLOUD_ADS_WORDS = {
  label: "Ads",
  keep: "Keep ads",
  turnOff: "Turn off ads",
  turnOn: "Turn on ads",
  noThanks: "No thanks",
  keepOff: "Keep ads off",
  confirmTitle: "Turn on ads?",
  howItWorks: "How it works",
  fineLine: `One ad under a finished reply. You can turn ads off any time in Settings › ${BRAND.CLOUD_NAME}.`,
  whereShown: `Ads show under replies in chats that use ${BRAND.CLOUD_NAME}. Starting or waking a computer yourself counts as use, so it gets the price with ads from its first minute. CLI sessions, automations and work an outside agent starts always use the full price.`,
  /** What Gravity gets: the same facts as the consent copy before Pricing v3 (`SponsoredReplySlot`). */
  sends: `To pick an ad, ${BRAND.NAME} sends Gravity, our ad partner, your last message and the reply (or the agent's search), your IP address, your device type and a hashed copy of your account email. Ads are for people 18 or older.`,
  openAsChat: "Open as a chat",
  startCli: "Start CLI",
} as const;

/**
 * Where ads show, with the timed and routed cards while the server turns them
 * on for the account (`CloudAccountState.sponsoredCards`): without them,
 * `CLOUD_ADS_WORDS.whereShown` as before.
 */
export function cloudAdsWhereShown(account: Pick<CloudAccountState, "sponsoredCards"> | null | undefined): string {
  const rules = account?.sponsoredCards;
  const more: string[] = [];
  if (rules?.timed) more.push(`During a long reply, one ad above the prompt box at most every ${rules.timed.everyMinutes} minutes.`);
  if (rules?.routed) more.push(`A chat that made a lane on ${BRAND.CLOUD_NAME}, on any of your computers, may show an ad for that lane, which keeps it at the price with ads.`);
  return more.length ? `${CLOUD_ADS_WORDS.whereShown} ${more.join(" ")}` : CLOUD_ADS_WORDS.whereShown;
}

/** The notice's line on where an ad shows: `CLOUD_ADS_WORDS.fineLine` as before, unless the server turned timed or routed cards on for the account. */
export function cloudAdsFineLine(account: Pick<CloudAccountState, "sponsoredCards"> | null | undefined): string {
  return account?.sponsoredCards?.timed || account?.sponsoredCards?.routed
    ? `One ad at a time, under a reply or above the prompt box. You can turn ads off any time in Settings › ${BRAND.CLOUD_NAME}.`
    : CLOUD_ADS_WORDS.fineLine;
}

/** The line above a card shown for a lane this chat made (`phase: "routed"`); its name as `laneDisplayName` gives it. */
export function cloudRoutedCardLabel(laneName: string | null): string {
  return laneName ? `Keeps lane "${laneName}" at the price with ads` : "Keeps a lane this chat made at the price with ads";
}

/** The notice when a person starts an agent CLI on a cloud computer while ads are on. */
export function cloudCliFullPriceSentence(view: Pick<CloudAdsView, "discountPct">): string {
  return view.discountPct > 0
    ? `CLI sessions use the full price. Chats cost ${view.discountPct}% less with ads.`
    : "CLI sessions use the full price. Small computers are free only in chats with ads.";
}

/** The line in an automation's form when it runs on a cloud computer while ads are on. */
export function cloudAutomationFullPriceSentence(view: Pick<CloudAdsView, "discountPct">): string {
  return view.discountPct > 0
    ? `Automations use the full price. Chats cost ${view.discountPct}% less with ads.`
    : "Automations use the full price. Small computers are free only in chats with ads.";
}

/**
 * Whether the full-price notices show: ads are on for the account here, and
 * there is a cheaper price to lose (a discount, or Free's free Small).
 */
export function cloudFullPriceNoticeShows(view: CloudAdsView | null): view is CloudAdsView {
  return Boolean(view && view.on && view.available && (view.discountPct > 0 || view.freePlan));
}

/**
 * How long `leftMilli` lasts at a size, both ways, in the website's form:
 * "up to 62 hours on a Medium with ads · 50 with no ads" while ads are on;
 * "50 hours on a Medium" otherwise. "Up to": CLI sessions and automations use
 * the full price. `label` is the size with its article ("a Medium").
 */
export function cloudHoursBothText(leftMilli: number, pair: CloudRatePair, view: CloudAdsView | null, label: string, first = true): string {
  const hoursAt = (rate: number) => {
    const hours = Math.max(0, leftMilli) / rate;
    return (hours >= 10 ? Math.floor(hours) : Math.floor(hours * 10) / 10).toLocaleString("en-US");
  };
  const full = hoursAt(pair.fullMilli);
  const fullText = first ? `${full} ${full === "1" ? "hour" : "hours"} on ${label}` : `${full} on ${label}`;
  const ad = pair.adMilli;
  if (!view || !view.on || !view.available || ad == null || ad <= 0 || ad >= pair.fullMilli) return fullText;
  const withAds = hoursAt(ad);
  return `up to ${withAds}${first ? ` ${withAds === "1" ? "hour" : "hours"}` : ""} on ${label} with ads · ${full} with no ads`;
}

/**
 * `cloudFullPriceReasonLine` for the iPhone. The phone has the price with ads
 * only while a message or a finished reply in the chat that drives it is
 * recent (the server's proof for the phone), so "not in use" says what brings
 * that price back, not "no chat in use": a chat can drive the phone all
 * through a long turn and still bring no proof.
 */
export function cloudPhoneFullPriceReasonLine(
  price: Pick<CloudPrice, "now" | "reason"> & Partial<Pick<CloudPrice, "rateMilli" | "otherRateMilli">>,
  view: CloudAdsView | null,
): string | null {
  const line = cloudFullPriceReasonLine(price, view);
  // Ads off, yet the ad price: the phone's own words, not "This computer".
  if (line === CLOUD_AD_TIME_HOLDS_LINE) return CLOUD_PHONE_AD_TIME_HOLDS_LINE;
  if (!line || price.reason !== "not_in_use" || !view) return line;
  // Says what brings the price with ads back, never a claim about the past:
  // a message sent before this chat took the phone brought no proof for it.
  return "Full price until the next message or reply in its chat";
}

/**
 * The cloud iPhone's price under Pricing v3: while a phone runs, what it costs
 * now (`pricing.phone`) and the full-price reason; otherwise the catalog's two
 * prices a minute. Null without Pricing v3 (today's words stay).
 */
export function cloudPhonePriceWords(
  account: (Pick<CloudAccountState, "plan"> & { pricing?: CloudPricingState | null; catalog?: CloudAccountState["catalog"] }) | null | undefined,
  words: CloudUnitWords,
  live: boolean,
): { text: string; reason: string | null } | null {
  const pricing = cloudPricingOf(account);
  if (!pricing) return null;
  const view = cloudAdsViewOf(account);
  const now = live ? pricing.phone : null;
  if (now) return { text: cloudPriceNowText(now, view, words, "minute"), reason: cloudPhoneFullPriceReasonLine(now, view) };
  const phone = account?.catalog?.phone;
  if (!phone) return null;
  return { text: cloudRateText({ fullMilli: phone.milliPerMinute, adMilli: phone.adMilliPerMinute }, view, words, "minute"), reason: null };
}

/* ── A lane computer's menu: the price now and one sentence why ───────────
   Kept apart from the words above: the chat header's computer menu reads
   only these two. */

/** "4 credits a minute", "8 credits an hour", "Free": only the price paid now. */
export function cloudPriceNowRate(price: Pick<CloudPrice, "rateMilli">, words: CloudUnitWords, unit: CloudRateUnit = "hour"): string {
  return price.rateMilli <= 0 ? "Free" : creditsPer(price.rateMilli, words, unit);
}

/**
 * Why a computer has the price it has now, in one sentence, from the
 * server's fields only (`now`, `reason`, `adUntil`). The price with ads says
 * until when; the full price says the server's reason, ads off included.
 * Null where there are no ads (nothing about ads shows there) or one price.
 * `timeText` words a time ("3:40 PM"); the caller picks the clock.
 * `chat`: the menu sits in a chat, so with ads on, a computer at the full
 * price for want of use says the next message brings the price with ads, in
 * its unit. Without it (a CLI session) the sentence says no chat used it.
 */
export function cloudPriceWhyLine(
  price: Pick<CloudPrice, "now" | "reason" | "adUntil" | "rateMilli" | "otherRateMilli">,
  view: CloudAdsView | null,
  timeText: (ms: number) => string,
  chat: { words: CloudUnitWords; unit: CloudRateUnit } | null = null,
): string | null {
  if (!view || !view.available) return null;
  if (price.rateMilli === price.otherRateMilli) return null;
  if (price.now === "ad") {
    const until = price.adUntil != null && Number.isFinite(price.adUntil) ? timeText(price.adUntil) : null;
    if (!view.on) return until ? `Price with ads until ${until}.` : CLOUD_AD_TIME_HOLDS_LINE;
    return until ? `Price with ads until ${until}, or later while you keep chatting.` : "Price with ads.";
  }
  switch (price.reason as CloudFullPriceReason | null) {
    case "ads_off":
      return "Full price: ads are off in Settings.";
    case "no_ads_here":
      return null;
    case "not_in_use": {
      if (chat && view.on) {
        const adRate = price.otherRateMilli <= 0 ? "free" : cloudPriceNowRate({ rateMilli: price.otherRateMilli }, chat.words, chat.unit);
        return `Full price until your next message. Then ${adRate} with ads.`;
      }
      const span = windowWords(view.windowMinutes);
      return span ? `Full price: no chat used it ${span}.` : "Full price: no chat used it lately.";
    }
    default: {
      const line = cloudFullPriceReasonLine({ ...price, now: "full" }, { ...view, on: true });
      return line ? `${line}.` : "Full price.";
    }
  }
}
