import {
  FIRST_TOUCH_STORAGE_KEY,
  firstTouchProperties,
  MarketingAnalytics,
  marketingCurrentUrl,
  marketingLandingProperties,
  readMarketingLanding,
  MARKETING_ERROR_KINDS,
  type MarketingErrorKind,
  type MarketingFeature,
  type MarketingCtaLabel,
  type MarketingCtaPosition,
  type MarketingScreen,
  normalizeMarketingScreen,
  type PostHogCapturePayload,
  type StorageLike,
} from "./marketingAnalytics";

const PREFERENCE_STORAGE_KEY = "ade.analytics.enabled.v1";
/** Set by `index.html` once ade-app.dev handed an opt-out to daex.dev; a new choice hands over again. */
const OPT_OUT_CARRIED_STORAGE_KEY = "ade.analytics.opt-out-carried.v1";
const PREFERENCE_EVENT = "ade:analytics-preference-changed";
const LANDING_STORAGE_KEY = "ade.analytics.marketing.landing.v1";
const HUMAN_STORAGE_KEY = "ade.analytics.marketing.human.v1";
const HUMAN_EVENT = "ade:marketing-visitor-verified";
const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

type AnalyticsPreferenceDetail = { enabled: boolean };

let preferenceOverride: boolean | undefined;
let preferenceApiInstalled = false;

declare global {
  interface Window {
    adeAnalytics?: Readonly<{
      isEnabled: () => boolean;
      setEnabled: (enabled: boolean) => void;
    }>;
  }

  interface WindowEventMap {
    "ade:analytics-preference-changed": CustomEvent<AnalyticsPreferenceDetail>;
  }
}

/** Headless browsers and known link-preview clients. They are not visitors. */
function isAutomatedBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  if (navigator.webdriver === true) return true;
  // `bot` is a suffix (`bingbot`, `Googlebot`), not its own word. A leading
  // boundary would miss both, and would also match `bottom`.
  return /(?:(?:bot|crawler|spider|slurp|headless)\b|HeadlessChrome|facebookexternalhit|TelegramBot|Slackbot|Discordbot|LinkedInBot|Applebot|bingbot|Embedly|Pinterestbot|redditbot)/i.test(
    navigator.userAgent,
  );
}

// Analytics are on unless the visitor has explicitly opted out on /privacy,
// or the browser is a bot. PostHog also drops known bots at ingestion; this
// stops them creating a person when that transformation is not in front.
function safePreferenceRead(): boolean {
  if (isAutomatedBrowser()) return false;
  try {
    return window.localStorage.getItem(PREFERENCE_STORAGE_KEY) !== "false";
  } catch {
    return preferenceOverride ?? true;
  }
}

/**
 * Link scanners (mail link-safety checks, chat link previews, search
 * crawlers) open every `ade-app.dev/open` link in a real browser that claims
 * to be an ordinary one, run the page and press its links. They made about
 * 95% of the site's visits. A scanner never moves a mouse the way a person
 * does, so nothing is sent until the page sees a person: several trusted
 * mouse moves, a touch, a key press or a scroll wheel. Events captured before
 * that wait in memory (`heldUntil`, before any quota or dedupe) and go out with
 * their own page and time once it happens; a page that never sees one sends
 * nothing. A browser that passed once is remembered.
 */
const HUMAN_POINTER_MOVES = 3;
const HUMAN_SIGNALS = ["pointermove", "pointerdown", "touchstart", "keydown", "wheel"] as const;

let humanVerified = false;
let humanWatchInstalled = false;
/** Windows watched for a person: this page, and the same-origin live demo frame. */
const watchedWindows = new Set<Window>();
/** This page load's arrival may become the first touch once, after a person shows up. */
let arrivalUsed = false;
let persistArrivalFirstTouch: (() => void) | null = null;

function readHumanFlag(): boolean {
  try {
    return window.localStorage.getItem(HUMAN_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function markHuman(): void {
  if (humanVerified) return;
  humanVerified = true;
  for (const target of watchedWindows) {
    try {
      for (const type of HUMAN_SIGNALS) target.removeEventListener(type, onHumanSignal, { capture: true });
    } catch {
      // A frame that navigated away has nothing left to remove.
    }
  }
  watchedWindows.clear();
  try {
    window.localStorage.setItem(HUMAN_STORAGE_KEY, "true");
  } catch {
    // Remembered for this page load only.
  }
  if (safePreferenceRead()) persistArrivalFirstTouch?.();
  analytics?.releaseHeld();
  window.dispatchEvent(new CustomEvent(HUMAN_EVENT));
}

let pointerMoves = 0;
let lastPointer = "";

function onHumanSignal(event: Event): void {
  if (!event.isTrusted) return;
  if (event.type === "pointermove" || event.type === "pointerdown") {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "touch") return markHuman();
    if (event.type === "pointerdown") {
      // An automated click moves the pointer once, straight to its target, then
      // presses: the moves have to come between presses, never add up across them.
      pointerMoves = 0;
      return;
    }
    const position = `${pointer.screenX},${pointer.screenY}`;
    if (position === lastPointer) return;
    lastPointer = position;
    pointerMoves += 1;
    if (pointerMoves >= HUMAN_POINTER_MOVES) markHuman();
    return;
  }
  markHuman();
}

function watchForHuman(): void {
  if (humanWatchInstalled || typeof window === "undefined") return;
  humanWatchInstalled = true;
  if (readHumanFlag()) {
    humanVerified = true;
    return;
  }
  listenForHuman(window);
}

function listenForHuman(target: Window): void {
  if (watchedWindows.has(target)) return;
  watchedWindows.add(target);
  for (const type of HUMAN_SIGNALS) target.addEventListener(type, onHumanSignal, { capture: true, passive: true });
}

/**
 * The live demo is a same-origin frame, and its mouse, keys and wheel never
 * reach this page: watch it with the same rules, so a person who only uses the
 * demo counts.
 */
export function watchMarketingFrameForHuman(frame: Window | null | undefined): void {
  // Already a person (this page, or this browser before): nothing to watch.
  if (!frame || isMarketingVisitorVerified()) return;
  try {
    listenForHuman(frame);
  } catch {
    // A cross-origin frame cannot be watched.
  }
}

/** Whether this page has seen a person (or this browser did before). */
export function isMarketingVisitorVerified(): boolean {
  if (typeof window === "undefined") return false;
  watchForHuman();
  return humanVerified;
}

export function onMarketingVisitorVerified(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(HUMAN_EVENT, listener);
  return () => window.removeEventListener(HUMAN_EVENT, listener);
}

function browserStorage(): StorageLike | null {
  try {
    const storage = window.localStorage;
    storage.getItem(PREFERENCE_STORAGE_KEY);
    return storage;
  } catch {
    return null;
  }
}

/**
 * On the production site, analytics and replay go through this site's own
 * `/_t/` path, which `vercel.json` rewrites to PostHog's US hosts. Content
 * blockers drop requests to PostHog's own domain, and much of ADE's audience
 * runs one. Elsewhere (previews, local dev) the configured host is used.
 */
const FIRST_PARTY_HOSTS = new Set(["daex.dev", "www.daex.dev", "ade-app.dev", "www.ade-app.dev"]);

function firstPartyPostHogHost(): string | null {
  if (typeof window === "undefined") return null;
  return FIRST_PARTY_HOSTS.has(window.location.hostname) && window.location.protocol === "https:"
    ? `${window.location.origin}/_t`
    : null;
}

function captureUrlFromEnv(): string | null {
  const token = (import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined)?.trim();
  if (!token || !/^phc_[A-Za-z0-9_-]{8,}$/.test(token)) return null;
  const rawHost = firstPartyPostHogHost()
    ?? ((import.meta.env.VITE_POSTHOG_HOST as string | undefined)?.trim() || DEFAULT_POSTHOG_HOST);
  try {
    const host = new URL(rawHost);
    if (host.protocol !== "https:" || host.username || host.password || host.search || host.hash) return null;
    host.pathname = `${host.pathname.replace(/\/+$/, "")}/i/v0/e/`;
    return host.toString();
  } catch {
    return null;
  }
}

function projectTokenFromEnv(): string {
  return (import.meta.env.VITE_POSTHOG_PROJECT_TOKEN as string | undefined)?.trim() ?? "";
}

async function sendToPostHog(captureUrl: string, payload: PostHogCapturePayload): Promise<void> {
  const response = await fetch(captureUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    credentials: "omit",
    keepalive: true,
    mode: "cors",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error(`PostHog capture failed with ${response.status}`);
}

/**
 * The visit's landing, read once per browser tab session (sessionStorage), so
 * moving between pages keeps the referrer and campaign the visit arrived with.
 * The first landing this browser ever had is kept in localStorage.
 */
function landingContext(): (() => Record<string, string>) | undefined {
  if (typeof window === "undefined") return undefined;
  let landing: Record<string, string> | null = null;
  try {
    const stored = window.sessionStorage.getItem(LANDING_STORAGE_KEY);
    if (stored) landing = JSON.parse(stored) as Record<string, string>;
  } catch {
    landing = null;
  }
  const arrival = readMarketingLanding(window.location.href, document.referrer);
  // A new landing is written to session storage only once the page has seen
  // a person, like the first touch below.
  let landingSaved = landing !== null;
  const sessionLanding = landing ?? marketingLandingProperties(arrival);
  const saveLanding = () => {
    if (landingSaved) return;
    landingSaved = true;
    try {
      window.sessionStorage.setItem(LANDING_STORAGE_KEY, JSON.stringify(sessionLanding));
    } catch {
      // Without session storage the landing lives for this page load only.
    }
  };
  // This page load's arrival can be the first touch once. After an opt-out
  // clears it, a later opt-in on the same page does not bring it back. It is
  // written only once the page has seen a person (`markHuman`); until then the
  // held events carry it from memory.
  persistArrivalFirstTouch = () => {
    saveLanding();
    if (arrivalUsed) return;
    arrivalUsed = true;
    try {
      if (!window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY)) {
        window.localStorage.setItem(FIRST_TOUCH_STORAGE_KEY, JSON.stringify(firstTouchProperties(arrival)));
      }
    } catch {
      // Without local storage the first touch lives for this page load only.
    }
  };
  return () => {
    let firstTouch: Record<string, string> | null = null;
    if (humanVerified) saveLanding();
    try {
      const stored = window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY);
      if (stored) {
        firstTouch = JSON.parse(stored) as Record<string, string>;
        arrivalUsed = true;
      } else if (!arrivalUsed) {
        firstTouch = firstTouchProperties(arrival);
        if (humanVerified) persistArrivalFirstTouch?.();
      }
    } catch {
      firstTouch = null;
    }
    const page = marketingCurrentUrl(window.location.href);
    // PostHog classifies bots, crawlers and headless browsers from the
    // user-agent string; without it every site event counts as a person.
    const userAgent = navigator.userAgent.slice(0, 512);
    return {
      ...(firstTouch ?? {}),
      ...sessionLanding,
      ...(page ? { $current_url: page.url, $host: page.host, $pathname: page.pathname } : {}),
      ...(userAgent ? { $raw_user_agent: userAgent } : {}),
    };
  };
}

const captureUrl = typeof window === "undefined" ? null : captureUrlFromEnv();
const analyticsStorage = typeof window === "undefined" ? null : browserStorage();
const analytics =
  typeof window !== "undefined" && captureUrl && analyticsStorage
    ? new MarketingAnalytics({
        projectToken: projectTokenFromEnv(),
        storage: analyticsStorage,
        isEnabled: safePreferenceRead,
        context: landingContext(),
        heldUntil: isMarketingVisitorVerified,
        transport: (payload) => sendToPostHog(captureUrl, payload),
      })
    : null;

export function isMarketingAnalyticsEnabled(): boolean {
  return typeof window === "undefined" ? false : safePreferenceRead();
}

export function isMarketingAnalyticsConfigured(): boolean {
  return analytics !== null;
}

const NO_REPLAY_STORAGE_KEY = "ade.marketing.noReplay";

/**
 * The ADE team's own browsers are never recorded: opening any page once with
 * `?ade_no_replay=1` remembers that in this browser (`=0` forgets it). The
 * site cannot know who you are, so this is a per-browser switch; the apps rely
 * on the project's linked recording flag instead.
 */
function replayOptedOut(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get("ade_no_replay");
    if (param === "1") window.localStorage.setItem(NO_REPLAY_STORAGE_KEY, "true");
    if (param === "0") window.localStorage.removeItem(NO_REPLAY_STORAGE_KEY);
    return window.localStorage.getItem(NO_REPLAY_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/**
 * What the session replay (`marketingReplay.ts`) records under: this site's
 * public project token, its PostHog host, and the anonymous id the site's
 * events already carry. Null while analytics is off, not configured, or this
 * browser opted out of replay.
 */
export function marketingReplayConfig(): { projectToken: string; apiHost: string; distinctId: string } | null {
  if (!analytics || !captureUrl) return null;
  if (replayOptedOut()) return null;
  // Replay starts once the visit is a person's (see `watchForHuman`).
  if (!isMarketingVisitorVerified()) return null;
  const distinctId = analytics.replayDistinctId();
  if (!distinctId) return null;
  return { projectToken: projectTokenFromEnv(), apiHost: captureUrl.replace(/\/i\/v0\/e\/$/, ""), distinctId };
}

export function setMarketingAnalyticsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFERENCE_STORAGE_KEY, enabled ? "true" : "false");
    window.localStorage.removeItem(OPT_OUT_CARRIED_STORAGE_KEY);
    preferenceOverride = undefined;
  } catch {
    // Keep the in-page API stable when storage is unavailable.
    preferenceOverride = enabled;
  }
  if (!enabled) {
    analytics?.reset();
    arrivalUsed = true;
  }
  window.dispatchEvent(new CustomEvent(PREFERENCE_EVENT, { detail: { enabled } }));
  if (enabled) {
    const screen = normalizeMarketingScreen(window.location.pathname);
    if (screen) {
      analytics?.captureAppOpened(screen);
      analytics?.captureScreen(screen);
    }
  }
}

export function installMarketingAnalyticsPreferenceApi(): void {
  if (typeof window === "undefined") return;
  Object.defineProperty(window, "adeAnalytics", {
    configurable: true,
    value: Object.freeze({
      isEnabled: isMarketingAnalyticsEnabled,
      setEnabled: setMarketingAnalyticsEnabled,
    }),
  });
  if (preferenceApiInstalled) return;
  preferenceApiInstalled = true;
  // An opt-out handed over from ade-app.dev (`index.html`) also drops the id this domain already had.
  if (!safePreferenceRead()) {
    analytics?.reset();
    arrivalUsed = true;
  }
  window.addEventListener("storage", (event) => {
    if (event.key !== PREFERENCE_STORAGE_KEY) return;
    preferenceOverride = undefined;
    const enabled = safePreferenceRead();
    if (!enabled) {
      analytics?.reset();
      arrivalUsed = true;
    }
    window.dispatchEvent(new CustomEvent(PREFERENCE_EVENT, { detail: { enabled } }));
  });
}

export function captureMarketingAppOpened(screen: MarketingScreen): void {
  analytics?.captureAppOpened(screen);
}

export function captureMarketingScreen(screen: MarketingScreen): void {
  analytics?.captureScreen(screen);
}

export function captureMarketingFeature(feature: MarketingFeature, screen?: MarketingScreen): void {
  analytics?.captureFeature(feature, screen);
}

export function captureMarketingCta(
  ctaLabel: MarketingCtaLabel,
  screen: MarketingScreen,
  position: MarketingCtaPosition,
): void {
  analytics?.captureCta(ctaLabel, screen, position);
}

export function captureMarketingError(errorKind: MarketingErrorKind): void {
  analytics?.captureError(errorKind);
}

export function captureWindowError(): void {
  captureMarketingError(MARKETING_ERROR_KINDS.WINDOW_ERROR);
}

export function captureUnhandledRejection(): void {
  captureMarketingError(MARKETING_ERROR_KINDS.UNHANDLED_REJECTION);
}

export function onMarketingAnalyticsPreferenceChange(listener: (enabled: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: CustomEvent<AnalyticsPreferenceDetail>) => listener(event.detail.enabled);
  window.addEventListener(PREFERENCE_EVENT, handler);
  return () => window.removeEventListener(PREFERENCE_EVENT, handler);
}
