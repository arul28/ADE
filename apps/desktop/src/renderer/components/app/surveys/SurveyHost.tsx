import { lazy, Suspense, useEffect, useState } from "react";
import type { ProductSurvey } from "../../../../shared/types/productSurveys";
import { onboardingSettledBeforeThisLaunch } from "../../../onboarding/onboardingProgress";
import { markUnaskedShown, unaskedAllowed } from "../../../onboarding/unaskedBudget";

const SurveyCard = lazy(() => import("./SurveyCard"));

/**
 * How long the window must have been in use (focused) before a survey may
 * appear. A minute after opening, the first design, put the card in front of
 * people 15 seconds after their project opened, as they started to work: two
 * of the first seven hid it within half a minute and one called ADE "in your
 * face" (2026-11-05). Ten minutes of use is a session that is under way.
 */
const ASK_AFTER_USE_MS = 10 * 60_000;

/**
 * When the shared unasked budget is spent at that point (an automatic What's
 * new opened today), the window checks again after this much more use instead
 * of giving up until the next launch: a window left open for days could
 * otherwise never show a survey. The budget still decides; this only re-asks.
 */
const RECHECK_AFTER_USE_MS = 45 * 60_000;

/**
 * Asks the main process once per window, after ten minutes of use, whether
 * this install should see an in-app survey (`surveyService.ts` decides from
 * local history, analytics consent and PostHog's real-user flag; at most one
 * window gets one per launch), and again every 45 minutes of use while the
 * shared budget holds it back. Use is time with the window focused, counted
 * with one timer that runs only while it is: no poll, no subscription, and
 * the card's code loads only when there is a survey to show. Never during the
 * first session's onboarding, and only within the shared unasked budget
 * (`unaskedBudget.ts`: one unasked thing a day, none in a new account's first
 * three days), which a survey that shows then spends.
 *
 * Desktop only: the hosted web client has no `surveys` bridge.
 */
export function SurveyHost(): JSX.Element | null {
  const [survey, setSurvey] = useState<ProductSurvey | null>(null);

  useEffect(() => {
    const bridge = window.ade?.analytics?.surveys;
    if (!bridge || !onboardingSettledBeforeThisLaunch()) return undefined;
    let cancelled = false;
    let usedMs = 0;
    let askAfterMs = ASK_AFTER_USE_MS;
    let focusedAt: number | null = null;
    let timer: number | null = null;
    const stop = () => {
      if (focusedAt != null) usedMs += performance.now() - focusedAt;
      focusedAt = null;
      if (timer != null) window.clearTimeout(timer);
      timer = null;
    };
    const stopCounting = () => {
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", stop);
      stop();
    };
    const ask = () => {
      timer = null;
      // Asked before the service picks one, so a survey is never used up on a
      // day it may not show. Held back: count another stretch of use and ask again.
      if (!unaskedAllowed()) {
        usedMs = 0;
        askAfterMs = RECHECK_AFTER_USE_MS;
        focusedAt = null;
        if (document.hasFocus()) start();
        return;
      }
      stopCounting();
      bridge.getEligible().then(
        (next) => {
          if (cancelled || !next || !onboardingSettledBeforeThisLaunch() || !unaskedAllowed()) return;
          markUnaskedShown();
          setSurvey(next);
        },
        () => undefined,
      );
    };
    function start() {
      if (focusedAt != null) return;
      focusedAt = performance.now();
      timer = window.setTimeout(ask, Math.max(0, askAfterMs - usedMs));
    }
    window.addEventListener("focus", start);
    window.addEventListener("blur", stop);
    if (document.hasFocus()) start();
    return () => {
      cancelled = true;
      stopCounting();
    };
  }, []);

  if (!survey) return null;
  return (
    <Suspense fallback={null}>
      <SurveyCard survey={survey} onDone={() => setSurvey(null)} />
    </Suspense>
  );
}
