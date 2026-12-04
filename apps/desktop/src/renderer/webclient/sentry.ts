/**
 * Sentry in the hosted web client (Cloudflare Pages), project `ade-web`.
 *
 * Loaded as its own chunk after the first paint, so the first paint in
 * `docs/perf/macos-baseline.md` ("Hosted web client") does not pay for it;
 * an error in the first few hundred milliseconds is the price. Production
 * builds only, unless `?ade_sentry_dev=1` is on the URL for testing the
 * wiring. The browser's Do Not Track setting is honoured.
 *
 * Errors report from the first page, signed in or not. The release-health
 * session starts only when the signed-in workspace opens
 * (`startWebClientSentrySession`), so the signed-out page sends no session
 * envelope (the cold-load request budget counts it).
 */
import {
  addBreadcrumb,
  addIntegration,
  browserSessionIntegration,
  captureException,
  captureFeedback,
  flush,
  getClient,
  init,
  lastEventId,
  logger,
  setTags,
  withScope,
} from "@sentry/react";
import { connectSentry, setSentryUserResolver } from "../../shared/sentry/capture";
import { resolveReleaseChannel } from "../../shared/packageChannel";
import { SENTRY_DATA_COLLECTION, SENTRY_DSNS, sentryCommonTags, sentryReleaseName } from "../../shared/sentry/config";
import { createSentryEventHooks } from "../../shared/sentry/eventFilter";
import { isAdeUnavailableError } from "../lib/adeAvailability";
import { webClientVersion } from "../lib/webClientMode";

export function initWebClientSentry(): void {
  const devOptIn = new URLSearchParams(window.location.search).get("ade_sentry_dev") === "1";
  if (!import.meta.env.PROD && !devOptIn) return;
  if (navigator.doNotTrack === "1" || navigator.webdriver) return;
  // An analytics opt-out recorded in an earlier build covers error tracking too.
  if (window.localStorage?.getItem("ade:web-product-analytics-enabled") === "false") return;
  const hooks = createSentryEventHooks();
  const version = webClientVersion();
  const releaseChannel = resolveReleaseChannel({
    env: {},
    packaged: import.meta.env.PROD,
    version,
  });
  init({
    dsn: SENTRY_DSNS.web,
    release: sentryReleaseName(version),
    environment: import.meta.env.PROD ? "production" : "development",
    dist: "web",
    // Errors only. Browser tracing would add about a third to this chunk, and
    // the cold-load budget counts it; no trace headers go anywhere.
    tracePropagationTargets: [],
    // The session starts later, with the signed-in workspace.
    integrations: (defaults) => defaults.filter((integration) => integration.name !== "BrowserSession"),
    dataCollection: SENTRY_DATA_COLLECTION,
    // A desktop-only member called on web is expected, not a crash.
    // A page the browser translated has had its text nodes swapped under
    // React, which then fails to insert or remove them: not ADE's DOM.
    beforeSend: (event, hint) => {
      if (isAdeUnavailableError(hint?.originalException) || isTranslationDomError(hint?.originalException)) return null;
      if (isReactDomMoveError(hint?.originalException)) event.tags = { ...event.tags, ...foreignDomTags() };
      return hooks.beforeSend(event, hint);
    },
    beforeBreadcrumb: hooks.beforeBreadcrumb,
    beforeSendSpan: hooks.beforeSendSpan,
    beforeSendLog: hooks.beforeSendLog,
  });
  // Pass only the methods `capture.ts` calls, not a `import * as Sentry`
  // namespace object, so the bundler tree-shakes unused integrations/features
  // (Replay, Feedback UI, Tracing, Profiler) out of this chunk.
  connectSentry({
    withScope,
    captureException,
    addBreadcrumb,
    flush,
    captureFeedback,
    lastEventId,
    getClient,
    logger,
  });
  // No team-install marker in a browser. A development build that opted in
  // (`?ade_sentry_dev=1`) is still internal. No `arch`: a browser does not
  // say it reliably.
  setTags({
    ...sentryCommonTags({
      surface: "web",
      client: "web",
      releaseChannel,
      isInternal: releaseChannel === "development" ? true : undefined,
    }),
    process: "web-client",
  });
  setSentryUserResolver(webAccountUserHash);
  void refreshAccountHash();
  if (sessionWanted) startWebClientSentrySession();
}

let sessionWanted = false;
let sessionStarted = false;

/**
 * Starts the release-health session once the signed-in workspace opens.
 * Before `initWebClientSentry` it only records the wish, and init starts it.
 * With Sentry off (dev, Do Not Track, opt-out) it does nothing.
 */
export function startWebClientSentrySession(): void {
  sessionWanted = true;
  if (sessionStarted || !getClient()) return;
  sessionStarted = true;
  addIntegration(browserSessionIntegration());
}

/**
 * The Sentry user, as on desktop: the same one-way account hash PostHog uses
 * (`ade_user_` + the first 32 hex of SHA-256 over
 * `ade-product-analytics-account-v1:<account id>`), never the account id.
 * Read at send time; hashing is async in a browser, so each send refreshes the
 * cached hash for the next one, and the first error after a sign-in goes
 * without a user. Signed out, events carry no user.
 */
let cachedAccountHash: { userId: string; hash: string } | null = null;

function webAccountUserHash(): string | null {
  void refreshAccountHash();
  return cachedAccountHash?.hash ?? null;
}

async function refreshAccountHash(): Promise<void> {
  try {
    const status = await window.ade?.account?.status?.();
    const userId = status?.signedIn ? status.userId?.trim() || "" : "";
    if (!userId) {
      cachedAccountHash = null;
      return;
    }
    if (cachedAccountHash?.userId === userId) return;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`ade-product-analytics-account-v1:${userId}`),
    );
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    cachedAccountHash = { userId, hash: `ade_user_${hex.slice(0, 32)}` };
  } catch {
    // No user is better than a wrong one.
  }
}

function isReactDomMoveError(error: unknown): boolean {
  return error instanceof Error
    && error.name === "NotFoundError"
    && /\b(?:insertBefore|removeChild)\b/.test(error.message);
}

function isTranslationDomError(error: unknown): boolean {
  return isReactDomMoveError(error) && /\btranslated-(?:ltr|rtl)\b/.test(document.documentElement.className);
}

/**
 * What else edited the page when React lost a node it placed: a translator
 * extension that does not mark the page as Chrome's does (it wraps text in
 * `<font>` and often rewrites `lang`), or nothing, which makes it ADE's own.
 * Counts and the language tag only, never page text.
 */
function foreignDomTags(): Record<string, string> {
  return {
    dom_html_lang: document.documentElement.lang || "none",
    dom_font_nodes: String(Math.min(document.getElementsByTagName("font").length, 1000)),
  };
}
