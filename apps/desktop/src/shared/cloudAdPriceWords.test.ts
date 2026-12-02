import { describe, expect, it } from "vitest";
import { CLOUD_AD_TIME_HOLDS_LINE, cloudAdsViewOf, cloudFullPriceReasonLine, cloudPriceWhyLine } from "./cloudAdPriceWords";
import { cloudUnitWords } from "./cloudUnitWords";

const view = (ads: { available?: boolean; on: boolean }) =>
  cloudAdsViewOf({
    plan: "free",
    pricing: {
      creditScale: 1000,
      ads: { available: ads.available ?? true, on: ads.on, startsOn: true, noticeSeen: true, discountPct: 20, windowMinutes: 60 },
      computers: [],
      phone: null,
    },
  } as never);

const AD = { now: "ad" as const, reason: null, rateMilli: 8000, otherRateMilli: 10000 };
const FULL = { now: "full" as const, reason: "not_in_use" as const, rateMilli: 10000, otherRateMilli: 8000 };
const ADS_OFF = { now: "full" as const, reason: "ads_off" as const, rateMilli: 10000, otherRateMilli: 8000 };

// The price shown is the one the account's switch does not suggest: the line says why; otherwise no line.
describe("why a computer's price is not the switch's", () => {
  it.each([
    ["ads off, ad price: an earlier ad time holds it", AD, view({ on: false }), CLOUD_AD_TIME_HOLDS_LINE],
    ["ads off, full price: as the switch says", ADS_OFF, view({ on: false }), null],
    ["ads on, ad price: as the switch says", AD, view({ on: true }), null],
    ["ads on, full price: a reason", FULL, view({ on: true }), "reason"],
    ["no ads in this country: nothing about ads", AD, view({ available: false, on: false }), null],
    ["one price: nothing to explain", { ...AD, otherRateMilli: 8000 }, view({ on: false }), null],
  ])("%s", (_name, price, adsView, expected) => {
    const line = cloudFullPriceReasonLine(price, adsView);
    // A full-price reason: some line, never the ad-time one.
    if (expected === "reason") expect([null, CLOUD_AD_TIME_HOLDS_LINE]).not.toContain(line);
    else expect(line).toBe(expected);
  });
});

// The computer menu's one sentence: which kind of sentence follows from the server's own fields, and nothing about ads where there are none.
describe("the computer menu's reason for its price", () => {
  const at = (ms: number) => `t${ms}`;
  const ad = { ...AD, adUntil: 5 };
  const full = (reason: string | null) => ({ ...FULL, reason, adUntil: null }) as never;
  it.each([
    ["ad price, ads on: until when", ad, view({ on: true }), "until"],
    ["ad price, ads off: an earlier ad time, until when", ad, view({ on: false }), "until"],
    ["ad price, no end sent: no time", { ...AD, adUntil: null }, view({ on: true }), "reason"],
    ["full price, ads off: a reason", { ...ADS_OFF, adUntil: null }, view({ on: false }), "reason"],
    ["full price, not in use: a reason", full("not_in_use"), view({ on: true }), "reason"],
    ["full price, a CLI session: a reason", full("cli_session"), view({ on: true }), "reason"],
    ["full price, an automation: a reason", full("automation"), view({ on: true }), "reason"],
    ["full price, an outside agent: a reason", full("outside_agent"), view({ on: true }), "reason"],
    ["full price, not checked yet: a reason", full("unverified"), view({ on: true }), "reason"],
    ["full price, a reason this app doesn't know", full(null), view({ on: true }), "reason"],
    ["no ads in this country: nothing", ad, view({ available: false, on: false }), null],
    ["full price, no ads here: nothing", full("no_ads_here"), view({ on: true }), null],
    ["one price: nothing", { ...ad, otherRateMilli: 8000 }, view({ on: true }), null],
  ])("%s", (_name, price, adsView, expected) => {
    const line = cloudPriceWhyLine(price, adsView, at);
    if (expected === null) expect(line).toBeNull();
    else if (expected === "until") expect(line).toContain(at(5));
    else expect(line && !line.includes(at(5))).toBe(true);
  });

  it("tells the full-price reasons apart", () => {
    const reasons = ["ads_off", "not_in_use", "cli_session", "automation", "outside_agent", "unverified", null];
    const lines = reasons.map((reason) => cloudPriceWhyLine(full(reason), view({ on: true }), at));
    expect(new Set(lines).size).toBe(reasons.length);
  });

  // In a chat the next message brings the price with ads: the line names that price instead of the time no chat used it.
  it.each([
    ["an ad price in credits", 8000, /\b8\b/],
    ["a free ad price", 0, /\bfree\b/i],
  ])("in a chat, a computer no chat used names %s", (_name, otherRateMilli, rate) => {
    const price = { ...FULL, otherRateMilli, adUntil: null };
    const inChat = cloudPriceWhyLine(price, view({ on: true }), at, { words: cloudUnitWords(null), unit: "hour" });
    expect(inChat).toMatch(rate);
    expect(inChat).not.toBe(cloudPriceWhyLine(price, view({ on: true }), at));
  });
});
