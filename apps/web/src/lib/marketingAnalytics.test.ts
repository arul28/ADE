import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MarketingAnalytics,
  MARKETING_ANALYTICS_EVENTS,
  MARKETING_FEATURES,
  MARKETING_CTA_LABELS,
  MARKETING_CTA_POSITIONS,
  MARKETING_SCREENS,
  marketingCurrentUrl,
  marketingLandingProperties,
  normalizeMarketingScreen,
  readMarketingLanding,
  routeMarketingAnalyticsClick,
  type PostHogCapturePayload,
  type StorageLike,
} from "./marketingAnalytics.ts";

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

class BlockedStorage implements StorageLike {
  getItem(): string | null {
    throw new Error("storage blocked");
  }

  setItem(): void {
    throw new Error("storage blocked");
  }

  removeItem(): void {
    throw new Error("storage blocked");
  }
}

function createHarness(options: { enabled?: boolean; now?: Date; context?: () => Record<string, string> } = {}) {
  const storage = new MemoryStorage();
  const payloads: PostHogCapturePayload[] = [];
  let enabled = options.enabled ?? true;
  let now = options.now ?? new Date("2026-07-13T12:00:00.000Z");
  const analytics = new MarketingAnalytics({
    projectToken: "phc_public_project_token",
    storage,
    isEnabled: () => enabled,
    now: () => now,
    idFactory: () => "stable_analytics_identifier_123",
    ...(options.context ? { context: options.context } : {}),
    transport: (payload) => {
      payloads.push(payload);
    },
  });
  return {
    analytics,
    payloads,
    storage,
    setEnabled(value: boolean) {
      enabled = value;
    },
    advance(milliseconds: number) {
      now = new Date(now.getTime() + milliseconds);
    },
  };
}

test("normalizes only allowlisted pathnames and ignores the OG renderer", () => {
  assert.equal(normalizeMarketingScreen("/"), MARKETING_SCREENS.HOME);
  assert.equal(normalizeMarketingScreen("/open"), MARKETING_SCREENS.OPEN_LINK);
  assert.equal(normalizeMarketingScreen("/download/"), MARKETING_SCREENS.DOWNLOAD);
  assert.equal(normalizeMarketingScreen("/_og"), null);
  assert.equal(normalizeMarketingScreen("/anything/private"), MARKETING_SCREENS.NOT_FOUND);
});

test("routes an annotated browser CTA once without duplicating its feature event", () => {
  const captured: string[] = [];
  const attributes = new Map([
    ["data-ade-analytics-cta", MARKETING_CTA_LABELS.DOWNLOAD_MAC],
    ["data-ade-analytics-position", MARKETING_CTA_POSITIONS.HERO],
    ["data-ade-analytics-feature", MARKETING_FEATURES.INSTALL_DIALOG_MAC],
  ]);
  const annotatedTarget = {
    closest(selector: string) {
      return selector === "[data-ade-analytics-cta]" || selector === "[data-ade-analytics-feature]"
        ? { getAttribute: (name: string) => attributes.get(name) ?? null }
        : null;
    },
  };

  assert.equal(routeMarketingAnalyticsClick(annotatedTarget, "/", {
    captureCta: (label, screen, position) => captured.push(`cta:${label}:${screen}:${position}`),
    captureFeature: (feature, screen) => captured.push(`feature:${feature}:${screen}`),
  }), "cta");
  assert.deepEqual(captured, ["cta:download_for_mac:home:hero"]);
});

test("routes the Windows download CTA through the allowlists", () => {
  const captured: string[] = [];
  const attributes = new Map([
    ["data-ade-analytics-cta", MARKETING_CTA_LABELS.DOWNLOAD_WINDOWS],
    ["data-ade-analytics-position", MARKETING_CTA_POSITIONS.DOWNLOAD_PAGE],
    ["data-ade-analytics-feature", MARKETING_FEATURES.INSTALL_DIALOG_WINDOWS],
  ]);
  const annotatedTarget = {
    closest(selector: string) {
      return selector === "[data-ade-analytics-cta]" || selector === "[data-ade-analytics-feature]"
        ? { getAttribute: (name: string) => attributes.get(name) ?? null }
        : null;
    },
  };

  assert.equal(routeMarketingAnalyticsClick(annotatedTarget, "/download", {
    captureCta: (label, screen, position) => captured.push(`cta:${label}:${screen}:${position}`),
    captureFeature: (feature, screen) => captured.push(`feature:${feature}:${screen}`),
  }), "cta");
  assert.deepEqual(captured, ["cta:download_for_windows:download:download_page"]);
});
test("manual payload contains only anonymous allowlisted properties", () => {
  const { analytics, payloads } = createHarness();
  assert.equal(analytics.captureFeature(MARKETING_FEATURES.INSTALL_DIALOG_MAC, MARKETING_SCREENS.HOME), "sent");
  assert.equal(payloads.length, 1);
  assert.deepEqual(payloads[0], {
    api_key: "phc_public_project_token",
    distinct_id: "stable_analytics_identifier_123",
    event: MARKETING_ANALYTICS_EVENTS.FEATURE_USED,
    properties: {
      surface: "web",
      route_kind: "marketing",
      $process_person_profile: false,
      $geoip_disable: true,
      action: "clicked",
      feature: MARKETING_FEATURES.INSTALL_DIALOG_MAC,
      screen: MARKETING_SCREENS.HOME,
    },
  });
  const serialized = JSON.stringify(payloads[0]);
  assert.doesNotMatch(serialized, /prompt|branch|message|stack/i);
});

test("attribution carries the landing and page but never other query parameters or fragments", () => {
  const landing = readMarketingLanding(
    "https://ade-app.dev/?utm_source=hn&utm_campaign=launch&code=PAIR-SECRET#token",
    "https://news.ycombinator.com/item?id=123",
  );
  const page = marketingCurrentUrl("https://ade-app.dev/pair?code=PAIR-SECRET&utm_medium=social#token");
  const { analytics, payloads } = createHarness({
    context: () => ({ ...marketingLandingProperties(landing), $current_url: page?.url ?? "" }),
  });
  assert.equal(analytics.captureScreen(MARKETING_SCREENS.PAIR), "sent");
  assert.deepEqual(
    {
      referrer: payloads[0]?.properties.$referrer,
      domain: payloads[0]?.properties.$referring_domain,
      source: payloads[0]?.properties.utm_source,
      campaign: payloads[0]?.properties.utm_campaign,
      url: payloads[0]?.properties.$current_url,
    },
    {
      referrer: "https://news.ycombinator.com/item",
      domain: "news.ycombinator.com",
      source: "hn",
      campaign: "launch",
      url: "https://ade-app.dev/pair?utm_medium=social",
    },
  );
  assert.equal(payloads[0]?.properties.surface, "web");
  assert.doesNotMatch(JSON.stringify(payloads[0]), /PAIR-SECRET|#token|id=123/);

  // A visitor moving between pages of this site is not referred by it.
  assert.deepEqual(
    marketingLandingProperties(readMarketingLanding("https://ade-app.dev/download", "https://ade-app.dev/")),
    { $referrer: "$direct", $referring_domain: "$direct" },
  );
});

test("captures a dedicated CTA event without duplicating feature semantics", () => {
  const { analytics, payloads } = createHarness();
  assert.equal(analytics.captureCta(
    MARKETING_CTA_LABELS.DOWNLOAD_MAC,
    MARKETING_SCREENS.HOME,
    MARKETING_CTA_POSITIONS.HERO,
  ), "sent");
  assert.deepEqual(payloads[0], {
    api_key: "phc_public_project_token",
    distinct_id: "stable_analytics_identifier_123",
    event: MARKETING_ANALYTICS_EVENTS.CTA_CLICKED,
    properties: {
      surface: "web",
      route_kind: "marketing",
      $process_person_profile: false,
      $geoip_disable: true,
      action: "clicked",
      cta_label: "download_for_mac",
      screen: "home",
      position: "hero",
    },
  });
});

test("deduplicates bursts and enforces a per-feature daily cap", () => {
  const harness = createHarness();
  assert.equal(harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS), "sent");
  assert.equal(harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS), "dropped");
  harness.advance(2_000);
  assert.equal(harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS), "sent");
  harness.advance(2_000);
  assert.equal(harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS), "sent");
  harness.advance(2_000);
  assert.equal(harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS), "dropped");
  assert.equal(harness.payloads.length, 3);
});

test("emits one prior-day budget rollup before the next day's event", () => {
  const harness = createHarness();
  harness.analytics.captureAppOpened(MARKETING_SCREENS.HOME);
  harness.analytics.captureAppOpened(MARKETING_SCREENS.HOME);
  harness.advance(86_400_000);
  harness.analytics.captureScreen(MARKETING_SCREENS.HOME);

  assert.deepEqual(harness.payloads.map((payload) => payload.event), [
    MARKETING_ANALYTICS_EVENTS.APP_OPENED,
    MARKETING_ANALYTICS_EVENTS.ANALYTICS_BUDGET,
    MARKETING_ANALYTICS_EVENTS.SCREEN_VIEWED,
  ]);
  assert.equal(harness.payloads[1]?.properties.sent_count, 1);
  assert.equal(harness.payloads[1]?.properties.dropped_count, 1);
  assert.equal(harness.payloads[1]?.properties.drop_reason, "duplicate");
});

test("disabled analytics sends nothing and reset rotates identity without resetting quota", () => {
  const harness = createHarness({ enabled: false });
  assert.equal(harness.analytics.captureScreen(MARKETING_SCREENS.PRIVACY), "disabled");
  assert.equal(harness.payloads.length, 0);
  harness.setEnabled(true);
  harness.analytics.captureScreen(MARKETING_SCREENS.PRIVACY);
  assert.equal(harness.storage.values.size, 2);
  harness.analytics.reset();
  assert.equal(harness.storage.values.size, 1);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    harness.advance(2_000);
    harness.analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS);
    harness.analytics.reset();
  }
  assert.equal(harness.payloads.filter((payload) => payload.event === MARKETING_ANALYTICS_EVENTS.FEATURE_USED).length, 3);
});

test("blocked browser storage fails closed instead of resetting quota on reload", () => {
  const payloads: PostHogCapturePayload[] = [];
  let now = new Date("2026-07-13T12:00:00.000Z");
  const analytics = new MarketingAnalytics({
    projectToken: "phc_public_project_token",
    storage: new BlockedStorage(),
    isEnabled: () => true,
    now: () => now,
    idFactory: () => "stable_analytics_identifier_123",
    transport: (payload) => {
      payloads.push(payload);
    },
  });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    analytics.captureFeature(MARKETING_FEATURES.VIEW_DOCS);
    now = new Date(now.getTime() + 2_000);
  }

  assert.equal(payloads.length, 0);
});
