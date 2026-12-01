import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

import {
  isMarketingLinkScreen,
  normalizeMarketingScreen,
  routeMarketingAnalyticsClick,
} from "../lib/marketingAnalytics";
import {
  captureMarketingAppOpened,
  captureMarketingCta,
  captureMarketingFeature,
  captureMarketingScreen,
  captureUnhandledRejection,
  captureWindowError,
  installMarketingAnalyticsPreferenceApi,
  isMarketingAnalyticsEnabled,
  onMarketingAnalyticsPreferenceChange,
  onMarketingVisitorVerified,
} from "../lib/marketingAnalyticsBrowser";
import { markMarketingReplayRoute, syncMarketingReplay } from "../lib/marketingReplay";
import { LINKS } from "../lib/links";
import { decorateWebClientLink } from "../lib/signupSource";

/** Session replay starts once the page is idle, so the SDK never competes with first paint. */
function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 5_000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 2_000);
  return () => window.clearTimeout(id);
}

export function MarketingAnalyticsBridge() {
  const location = useLocation();
  const appOpenedSent = useRef(false);

  useEffect(() => {
    installMarketingAnalyticsPreferenceApi();
    const cancelReplayStart = whenIdle(syncMarketingReplay);
    const offPreference = onMarketingAnalyticsPreferenceChange(() => {
      syncMarketingReplay();
    });
    // Replay waits for a person (link scanners load pages too), then starts.
    const offVerified = onMarketingVisitorVerified(syncMarketingReplay);

    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      // A link into the web app carries the first-touch slug, for a sign-up there.
      decorateWebClientLink(event.target, LINKS.webClient, isMarketingAnalyticsEnabled());
      routeMarketingAnalyticsClick(event.target, window.location.pathname, {
        captureCta: captureMarketingCta,
        captureFeature: captureMarketingFeature,
      });
    };
    const onError = () => captureWindowError();
    const onUnhandledRejection = () => captureUnhandledRejection();

    document.addEventListener("click", onClick, { capture: true });
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      cancelReplayStart();
      offPreference();
      offVerified();
      document.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  // A layout effect, so /open and /pair are marked for text masking before the
  // recorder sees their content.
  useLayoutEffect(() => {
    markMarketingReplayRoute(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    const screen = normalizeMarketingScreen(location.pathname);
    if (!screen) return;
    // The visit counts once per page load, on the first page that is not a
    // link page (/open, /pair, /invite): scanners that only load a link page
    // send the screen view alone.
    if (!appOpenedSent.current && !isMarketingLinkScreen(screen)) {
      appOpenedSent.current = true;
      captureMarketingAppOpened(screen);
    }
    captureMarketingScreen(screen);
  }, [location.pathname]);

  return null;
}
