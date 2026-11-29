import { describe, expect, it } from "vitest";
import { CLOUD_FREE_MODELS_AD_PRICE_LINE, cloudAdsViewOf, cloudFullPriceReasonLine } from "./cloudAdPriceWords";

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
    ["ads off, ad price: a Free Models chat holds it", AD, view({ on: false }), CLOUD_FREE_MODELS_AD_PRICE_LINE],
    ["ads off, full price: as the switch says", ADS_OFF, view({ on: false }), null],
    ["ads on, ad price: as the switch says", AD, view({ on: true }), null],
    ["ads on, full price: a reason", FULL, view({ on: true }), "reason"],
    ["no ads in this country: nothing about ads", AD, view({ available: false, on: false }), null],
    ["one price: nothing to explain", { ...AD, otherRateMilli: 8000 }, view({ on: false }), null],
  ])("%s", (_name, price, adsView, expected) => {
    const line = cloudFullPriceReasonLine(price, adsView);
    // A full-price reason: some line, never the Free Models one.
    if (expected === "reason") expect([null, CLOUD_FREE_MODELS_AD_PRICE_LINE]).not.toContain(line);
    else expect(line).toBe(expected);
  });
});
