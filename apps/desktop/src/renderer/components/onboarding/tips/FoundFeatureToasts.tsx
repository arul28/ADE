import { useEffect } from "react";
import { foundFeaturesNow, onFeaturesFound } from "../../../onboarding/foundFeatures";
import { onboardingSettledBeforeThisLaunch } from "../../../onboarding/onboardingProgress";
import { suggestionsTestMode, tipCardsOff } from "../../../onboarding/situationalSuggestions";
import { markUnaskedShown, unaskedAllowed } from "../../../onboarding/unaskedBudget";
import { showToast } from "../../app/toast/toastStore";
import { openAdeTips } from "./adeTipsEvents";
import type { FoundFeatureId, FoundFeatures } from "../../../../shared/foundFeatures";

/**
 * How long the account must have been recording finds before one is news.
 * Someone who used DAEX before this shipped finds their everyday features in
 * the first days (lanes, PRs, `@`); those are filed quietly, so a toast later
 * means something they had not used before.
 */
const SETTLING_MS = 3 * 24 * 3_600_000;

/** Whether a find may be a toast now: every rule DAEX keeps for things nobody asked for. */
function mayAnnounce(found: FoundFeatures, now: number): boolean {
  if (document.hidden || !document.hasFocus()) return false;
  if (tipCardsOff() || !onboardingSettledBeforeThisLaunch()) return false;
  if (suggestionsTestMode()) return true;
  const times = Object.values(found).filter((at): at is number => typeof at === "number");
  if (!times.length || now - Math.min(...times) < SETTLING_MS) return false;
  return unaskedAllowed(now);
}

/**
 * A quiet toast when a feature is found while this window is open, here or
 * on any of the account's machines: what it was, and how many of the features
 * DAEX can spot are found now. Several at once are one toast.
 *
 * It is unasked, so it keeps the shared budget (`unaskedBudget.ts`: at most one
 * unasked thing a day, none in a new account's first days) and spends it. It
 * also waits until the account has been recording for a few days, stays off
 * with tip cards ("Turn off" in ADE Tips), during the tour and onboarding's
 * launch, and shows only in the focused window. A find it does not announce is
 * still checked in ADE Tips. Mounted once in the app shell.
 */
export function FoundFeatureToastHost() {
  useEffect(() => {
    let active = true;
    const unsubscribe = onFeaturesFound((ids: FoundFeatureId[]) => {
      const now = Date.now();
      const found = foundFeaturesNow();
      if (!mayAnnounce(found, now)) return;
      void import("../../../onboarding/adeTips").then(({ ADE_TIPS, adeTipGroup, foundProgress }) => {
        if (!active) return;
        const currentNow = Date.now();
        const currentFound = foundFeaturesNow();
        if (!mayAnnounce(currentFound, currentNow)) return;
        const tips = ids.map((id) => ADE_TIPS.find((tip) => tip.id === id)).filter((tip) => tip != null);
        const first = tips[0];
        if (!first) return;
        const { found: count, total } = foundProgress(currentFound);
        const TipIcon = first.icon;
        markUnaskedShown(currentNow);
        showToast({
          id: "feature-found",
          tone: "accent",
          badge: "Found",
          eyebrow: `${count} of ${total}`,
          title: tips.length === 1 ? first.title : `${first.title} and ${tips.length - 1} more`,
          message: tips.length === 1 ? first.sentence : undefined,
          icon: <TipIcon size={18} weight="duotone" color={adeTipGroup(first.group).hue} />,
          actions: [{ label: "See all", onClick: () => openAdeTips(first.id) }],
        });
      }).catch(() => undefined);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return null;
}
