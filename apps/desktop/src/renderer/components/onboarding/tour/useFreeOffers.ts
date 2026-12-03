import { useMemo } from "react";
import { cloudCatalogOf, cloudFreePlanRefusedText, formatCloudFreeGithubDay, type CloudAccountState } from "../../../../shared/adeCloud";
import { cloudUnitWords } from "../../../../shared/cloudUnitWords";
import { navigateToAppTarget } from "../../../lib/openExternal";
import { refreshCloudAccount, useCloudAccount } from "../../../state/cloudAccountStore";
import { useAdeCloudAccess, type AdeCloudAccess } from "../../../state/cloudAccess";
import type { NoticeAction } from "../../ui/notice";
import {
  cloudFreeCreditsHoldActions,
  cloudFreeGithubHoldDetail,
  freePlanGithubHold,
  openGithubSettings,
  useCloudFreeUnlock,
  type CloudFreeGithubHoldFacts,
} from "../../settings/cloudDashboard/CloudFreeGithubNotice";

/**
 * What the account gets from DAEX itself, for the tour: DAEX Free Models, a
 * DAEX Cloud computer and the DAEX Cloud iPhone, and the one step that unlocks
 * the free credits when the account can't use them yet. The account server
 * decides all of it; this only words its answer. Account level, so no pin.
 *
 * DAEX Cloud always shows (locked reads as an invitation). Free Models and the
 * iPhone show only where the server offers them: the server hides them
 * everywhere else too.
 */
export type FreeOffers = {
  /** "500 free credits a month", or null when there is no number to promise. */
  cloudCredits: string | null;
  freeModels: boolean;
  /** The same GitHub rule that holds the free credits can hold the models too. */
  freeModelsLocked: boolean;
  iphone: boolean;
  /** On a paid plan nothing here is "free": the card says it comes with the plan. */
  paid: boolean;
  /** Why DAEX Cloud can't be used yet and what to do about it, or null when it can. */
  locked: { line: string; actions: NoticeAction[] } | null;
};

/** The lock's sentence, worded as what the person gets. */
function holdLine(hold: CloudFreeGithubHoldFacts, credits: string | null, plusIncludedMilli: number | undefined): string {
  const what = credits ?? "your free credits";
  if (hold.reason === "no_github") return `Connect GitHub to get ${what}.`;
  if (hold.reason === "too_new" && hold.oldEnoughAt != null) {
    const day = formatCloudFreeGithubDay(hold.oldEnoughAt);
    return hold.canUnlockWithCard
      ? `You get ${what} from ${day}, or today with a saved card. No charge.`
      : `You get ${what} from ${day}.`;
  }
  return cloudFreeGithubHoldDetail(hold, "credits", plusIncludedMilli);
}

function openCloudPlans(): void {
  navigateToAppTarget({ kind: "settings", entryId: "integrations.ade-cloud", machineId: null });
}

function freeOffersOf(
  account: CloudAccountState | null,
  access: AdeCloudAccess,
  unlock: { busy: boolean; addCard: () => Promise<unknown> },
): FreeOffers {
  const paid = account?.rules === "paid";
  const catalog = account ? cloudCatalogOf(account) : null;
  const included = account ? (paid ? account.hours.includedMilli : catalog?.plans.free.includedMilli ?? 0) : 0;
  const amount = account && included > 0 ? `${cloudUnitWords(account).num(included)} ${paid ? "" : "free "}credits a month` : null;

  let locked: FreeOffers["locked"] = null;
  const hold = freePlanGithubHold(account);
  const refused = account && !paid ? cloudFreePlanRefusedText(account) : null;
  if (access.state === "blocked") {
    locked = { line: access.reason ?? "", actions: [] };
  } else if (hold) {
    locked = {
      line: holdLine(hold, amount, catalog?.plans.plus?.includedMilli),
      actions: cloudFreeCreditsHoldActions(hold, {
        addCard: () => void unlock.addCard(),
        cardBusy: unlock.busy,
        connectGithub: openGithubSettings,
        seePlans: openCloudPlans,
        checkAgain: refreshCloudAccount,
      }),
    };
  } else if (refused) {
    locked = { line: refused, actions: [{ label: "See plans", variant: "secondary", onClick: openCloudPlans }] };
  }
  return {
    cloudCredits: amount,
    freeModels: account?.freeModels?.available === true,
    freeModelsLocked: account?.freeModels?.locked != null,
    iphone: account?.phone?.access === "on",
    paid,
    locked,
  };
}

export function useFreeOffers(): FreeOffers {
  const access = useAdeCloudAccess();
  const account = useCloudAccount();
  const { busy, addCard } = useCloudFreeUnlock({ purpose: "credits", onUnlocked: refreshCloudAccount });
  return useMemo(() => freeOffersOf(account, access, { busy, addCard }), [access, account, addCard, busy]);
}
