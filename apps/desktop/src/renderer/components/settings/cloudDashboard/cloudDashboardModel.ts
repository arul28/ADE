import {
  isCloudMachineDefaultName,
  CLOUD_PLAN_LABELS,
  cloudCatalogOf,
  cloudHoursLeftMilli,
  cloudPlanIdOf,
  formatCloudDate,
  type CloudAccountState,
  type CloudDiskUsage,
  type CloudIdleCleanupEntry,
  type CloudLaneWork,
  type CloudMachine,
} from "../../../../shared/adeCloud";
import type { CloudLaneMachine, CloudLaneWithoutComputer } from "../../../../shared/cloudLaneLaunch";
import { cloudTierHoursAt, cloudTierOfMachine, cloudTierRank, cloudTiers, type CloudTier } from "../../../../shared/cloudTiers";
import { cloudCreditScaleOf, cloudUnitWords, cloudWholeParts, type CloudUnitWords } from "../../../../shared/cloudUnitWords";
import {
  cloudAdsViewOf,
  cloudComputerPriceOf,
  cloudFullPriceReasonLine,
  cloudHoursBothText,
  cloudPriceNowText,
  cloudPricingOf,
  cloudRateText,
  cloudTierRatePair,
} from "../../../../shared/cloudAdPriceWords";
import { formatAgo } from "../../../lib/format";
import {
  CLOUD_MAC_PHASE_LABEL,
  cloudMacDriveText,
  cloudMacOfferOf,
  cloudMacPhaseOf,
  cloudMacPhaseTone,
  cloudMacPricePerMinute,
  cloudMacRateText,
  cloudMacSentence,
  type CloudMacPhase,
} from "../../../../shared/cloudMac";

/**
 * The ADE Cloud dashboard's facts, from reads already in memory (the account's
 * computer list and the lanes without a computer). Nothing here wakes a
 * computer: disk parts and work come from the computer's own last report.
 */

/** A size's rate as a label beside its name, in the rate table's short words: "2.5 credits an hour", "Uses no credits". */
function rateLabelOf(rate: number | null, words: CloudUnitWords): string | null {
  if (rate == null) return null;
  return rate > 0 ? `${words.count(rate)} an hour` : "Uses no credits";
}

/** A lane not used for this long gets the "not used for a long time" mark. */
const CLOUD_LANE_OLD_MS = 14 * 86_400_000;

export type DashLaneState = "awake" | "asleep" | "updating" | "starting" | "failed" | "none";

export type DashLane = {
  /** The computer id, or `none:<laneId>` for a lane without a computer. */
  key: string;
  instanceId: string | null;
  name: string;
  tier: CloudTier | null;
  /** 1 (Small) to 4 (X-Large); 1 when the size is unknown. */
  tierRank: number;
  rateLabel: string | null;
  /**
   * Pricing v3: what the computer costs now ("8 credits an hour with ads · 10
   * with no ads") and, at the full price while ads are on, why in one line.
   * Null without Pricing v3 (the size's rate shows instead) and for a lane
   * with no computer.
   */
  /** `full`: it has the full price now (its reason reads as a warning); false for the ad price or a size's two prices. */
  price: { text: string; reason: string | null; full: boolean } | null;
  /** The disk it holds against the plan (its size), or 0 for a lane without a computer. */
  diskGb: number;
  state: DashLaneState;
  lastActiveAt: number | null;
  old: boolean;
  usage: CloudDiskUsage | null;
  work: CloudLaneWork | null;
  /** Pull request merged and nothing unpushed, as the computer last read it; null when it hasn't said. */
  safe: boolean | null;
  machine: CloudLaneMachine | null;
  without: CloudLaneWithoutComputer | null;
  /** A computer the account pays for that holds no lane (made before lanes had their own computer). */
  noLane: boolean;
  /** The idle cleanup's warning for its computer (or its kept-after-a-failed-save state), else null. */
  idle: CloudIdleCleanupEntry | null;
  /** A DAEX Cloud Mac's own state, from the server's `mac` (null on Linux and for a lane without a computer). */
  mac: DashMac | null;
  /** The server's sentence for a computer it can't wake or send to now (`CloudMachine.unavailable`). */
  unavailable: string | null;
  /** A Mac computer, or a lane whose next computer is a Mac (`type: "mac"`, sent only while the server offers one). */
  isMac: boolean;
};

/** A Mac row's state: the word, the server's sentence, and its drive as the last stop saved it. */
export type DashMac = {
  phase: CloudMacPhase;
  label: string;
  sentence: string | null;
  /** "7.4 of 20 GB", or null before its first save. */
  drive: string | null;
  savedAt: number | null;
};

function dashMacOf(machine: CloudLaneMachine): DashMac | null {
  if (machine.os !== "mac") return null;
  const phase = cloudMacPhaseOf(machine.mac, machine.status);
  return {
    phase,
    label: CLOUD_MAC_PHASE_LABEL[phase],
    sentence: cloudMacSentence(machine.mac),
    drive: cloudMacDriveText(machine.mac),
    savedAt: machine.mac?.drive.savedAt ?? null,
  };
}

/** A Mac phase as the State column's dot. */
const MAC_DOT: Readonly<Record<ReturnType<typeof cloudMacPhaseTone>, DashLaneState>> = { on: "awake", busy: "starting", off: "asleep", bad: "failed" };

function stateOf(machine: CloudMachine): DashLaneState {
  if (machine.update?.state === "updating") return "updating";
  switch (machine.state) {
    case "running":
      return "awake";
    case "asleep":
    case "stopped":
      return "asleep";
    case "starting":
    case "stopping":
    case "deleting":
      return "starting";
    default:
      return "failed";
  }
}

/** Safe to delete: the pull request is merged and nothing is only on the computer. */
function laneSafety(work: CloudLaneWork | null | undefined): boolean | null {
  if (!work) return null;
  return work.prState === "merged" && !work.unpushed;
}

/** Every cloud lane: the lane computers first, then the lanes kept without one. */
export function dashLanes(input: {
  machines: readonly CloudLaneMachine[];
  account: CloudAccountState | null;
  without: readonly CloudLaneWithoutComputer[];
  now: number;
}): DashLane[] {
  const tiers = cloudTiers(cloudCatalogOf(input.account));
  const words = cloudUnitWords(input.account);
  const idle = new Map((input.account?.dueForDeletion ?? []).map((entry) => [entry.instanceId, entry]));
  const priced = cloudPricingOf(input.account) != null;
  const view = cloudAdsViewOf(input.account);
  const macOffer = cloudMacOfferOf(input.account);
  // The server lists every computer's price now; one it doesn't list yet shows its size's two prices.
  // A Mac's price comes an hour from the server and reads a minute; unlisted, the catalog's two Mac prices.
  const priceOf = (machine: CloudLaneMachine, tier: CloudTier | null, mac: boolean): DashLane["price"] => {
    if (!priced) return null;
    const listed = cloudComputerPriceOf(input.account, machine.instanceId);
    if (listed && mac) {
      const now = cloudMacPricePerMinute(listed);
      return { text: cloudPriceNowText(now, view, words, "minute"), reason: cloudFullPriceReasonLine(now, view), full: now.now === "full" };
    }
    if (listed) return { text: cloudPriceNowText(listed, view, words), reason: cloudFullPriceReasonLine(listed, view), full: listed.now === "full" };
    if (mac) return macOffer ? { text: cloudMacRateText(macOffer, words, view), reason: null, full: false } : null;
    return tier ? { text: cloudRateText(cloudTierRatePair(tier), view, words), reason: null, full: false } : null;
  };
  // Every computer the account pays for: a lane's own, and one that holds no lane.
  const withComputer = input.machines
    .map((machine): DashLane => {
      const mac = dashMacOf(machine);
      const tier = mac ? null : cloudTierOfMachine(machine, tiers);
      const lastActiveAt = machine.lastActiveAtMs ?? null;
      return {
        key: machine.instanceId,
        instanceId: machine.instanceId,
        name: machine.lane?.laneName ?? noLaneName(machine),
        tier,
        tierRank: tier ? cloudTierRank(tier.id) : 1,
        // Under Pricing v3 the "Costs now" cell says the price; the size stands alone.
        rateLabel: priced ? null
          : mac ? macOffer ? cloudMacRateText(macOffer, words) : null
          : rateLabelOf(tier ? tier.multiplierMilli / 1000 : machine.hoursRate ?? null, words),
        price: priceOf(machine, tier, mac != null),
        // A Mac's drive isn't plan disk (the server counts it apart).
        diskGb: mac ? 0 : machine.resources?.diskGb ?? 0,
        state: mac ? MAC_DOT[cloudMacPhaseTone(mac.phase)] : stateOf(machine),
        lastActiveAt,
        old: lastActiveAt != null ? input.now - lastActiveAt >= CLOUD_LANE_OLD_MS : machine.createdAtMs != null && input.now - machine.createdAtMs >= CLOUD_LANE_OLD_MS,
        usage: machine.diskUsage ?? null,
        work: machine.laneWork ?? null,
        safe: laneSafety(machine.laneWork),
        machine,
        without: null,
        noLane: !machine.lane,
        idle: idle.get(machine.instanceId) ?? null,
        mac,
        isMac: mac != null,
        unavailable: machine.unavailable ?? null,
      };
    });
  const known = new Set(withComputer.map((lane) => lane.machine?.lane?.laneId));
  const withoutComputer = input.without
    .filter((lane) => !known.has(lane.laneId))
    .map((lane): DashLane => {
      const tier = tiers.find((entry) => entry.type === lane.type && entry.cpu === lane.cpu && entry.memoryGb === lane.memoryGb) ?? null;
      return {
        key: `none:${lane.laneId}`,
        instanceId: null,
        name: lane.laneName,
        tier,
        tierRank: tier ? cloudTierRank(tier.id) : 1,
        // No computer, so nothing uses credits: the size is the one its next computer starts at.
        rateLabel: null,
        price: null,
        diskGb: 0,
        state: "none",
        lastActiveAt: null,
        old: false,
        usage: null,
        work: null,
        safe: null,
        machine: null,
        without: lane,
        noLane: false,
        idle: null,
        mac: null,
        isMac: lane.type === "mac" && macOffer != null,
        unavailable: null,
      };
    });
  // Lanes first (awake, then the most recent), then lanes without a computer, then computers with no lane.
  const sorted = withComputer.slice().sort((left, right) => Number(right.state === "awake") - Number(left.state === "awake")
    || (right.lastActiveAt ?? 0) - (left.lastActiveAt ?? 0));
  return [...sorted.filter((lane) => !lane.noLane), ...withoutComputer, ...sorted.filter((lane) => lane.noLane)];
}

/** A computer with no lane: its own name when ADE gave it one, else its short id. */
function noLaneName(machine: CloudMachine): string {
  const name = machine.name?.trim();
  // Never the computer's id: ADE Cloud names lanes, not computers.
  return name && !isCloudMachineDefaultName(name) ? name : "Computer without a lane";
}

/** The plan's name, for the header tag. */
export function planName(account: CloudAccountState): string {
  if (account.plan === "free") return "Free plan";
  return `${CLOUD_PLAN_LABELS[account.planId ?? "plus"] ?? "Paid"} plan`;
}

/**
 * "At this pace your credits last until Nov 24.", from the credits the
 * meter charged over the last days, counting earned ones (used after the
 * plan's). Null when the server doesn't send them, or nothing was used (no
 * pace to read). Dates are UTC (`formatCloudDate`): the period ends at
 * midnight UTC.
 */
export function hoursForecast(account: CloudAccountState, now: number, words: CloudUnitWords = cloudUnitWords(account)): string | null {
  const recent = account.recentUse;
  if (!recent || recent.days <= 0 || recent.usedMilli <= 0) return null;
  // Nothing used yet this period (a plan just bought, a month just reset): no pace to speak of.
  if (account.hours.usedMilli <= 0) return null;
  const perDay = recent.usedMilli / recent.days;
  const left = cloudHoursLeftMilli(account);
  if (left <= 0) return null;
  const endsAt = now + (left / perDay) * 86_400_000;
  if (endsAt >= account.billing.periodEnd) return `At this pace your ${words.noun} last until they reset.`;
  return `At this pace your ${words.noun} last until ${formatCloudDate(endsAt)}.`;
}

/** One part of the hero's bar: what used the plan, or what is left. */
/**
 * One part of the hero's bar. `milli` is its share of the plan's bar; `shownMilli`
 * is the exact number the legend shows (the period's whole use, past the plan too),
 * so the legend never shows the bar's proportional split as if it were counted.
 */
export type HeroBarPart = { key: "computers" | "phone" | "used" | "left"; label: string; milli: number; shownMilli: number };

/**
 * The hero's balance, as the bar and its legend show it: the whole plan,
 * split by what used it (computers, and the iPhone when the account has it) and what is left. Thousandths, clamped so the parts fill the plan.
 */
export function heroBalanceParts(account: CloudAccountState): HeroBarPart[] {
  const { includedMilli, leftMilli } = account.hours;
  const plan = Math.max(0, includedMilli);
  const left = Math.min(plan, Math.max(0, leftMilli));
  const used = Math.max(0, plan - left);
  // `phone.creditsUsedMilli` and `hours.usedMilli` count the whole period, past
  // the plan too, while the bar is the plan only. Which credits fell inside
  // the plan isn't known, so the bar splits the plan's used part in proportion
  // to what each used over the period (never below 0, always summing to
  // `used`), and the legend shows the exact period totals (Computers 600 +
  // iPhone 50 past a 600 plan: the bar 554 / 46, the legend 600 / 50).
  const phoneTotal = Math.max(0, account.phone?.creditsUsedMilli ?? 0);
  const periodTotal = Math.max(phoneTotal, account.hours.usedMilli);
  const phone = periodTotal > 0 ? Math.round((used * phoneTotal) / periodTotal) : 0;
  const computersTotal = Math.max(0, account.hours.usedMilli - phoneTotal);
  // An account without the iPhone (and nothing on it this period) has no iPhone part to show.
  const hasPhone = account.phone?.access === "on" || phoneTotal > 0;
  // Pricing v3: whole credits that add up (Computers 434 + iPhone 290 + Left 276 = 1,000).
  const [computersShown, phoneShown, leftShown] = cloudWholeParts([computersTotal, hasPhone ? phoneTotal : 0, left], cloudCreditScaleOf(account));
  return [
    { key: "computers", label: "Computers", milli: used - phone, shownMilli: computersShown! },
    ...(hasPhone ? [{ key: "phone" as const, label: "iPhone", milli: phone, shownMilli: phoneShown! }] : []),
    { key: "left", label: "Left", milli: left, shownMilli: leftShown! },
  ];
}

/**
 * "About 418 iPhone minutes, or 418 hours on a Medium computer.": what the
 * credits left buy. The iPhone part only for an account that has it.
 */
export function heroCreditsWorth(account: CloudAccountState, words: CloudUnitWords = cloudUnitWords(account)): string | null {
  // Every credit the person can spend (the plan's and invites'), as "Left at this size" counts them (`cloudHoursLeftMilli`).
  const left = Math.max(0, cloudHoursLeftMilli(account));
  const medium = cloudTiers(cloudCatalogOf(account)).find((tier) => tier.id === "medium");
  const mediumHours = medium ? cloudTierHoursAt(medium, left).replace(/ h$/, "") : null;
  // "About 0 hours" says nothing: with (nearly) nothing left the hero's own notice says what stops.
  // Pricing v3 with ads on: one clear line on a Medium, both times ("Up to 54 hours on a Medium with ads · 43 with no ads.");
  // the iPhone's two prices are in the price table.
  const view = cloudAdsViewOf(account);
  const both = medium && view?.on && view.available && medium.adMultiplierMilli != null && medium.adMultiplierMilli > 0 && medium.adMultiplierMilli < medium.multiplierMilli
    ? cloudHoursBothText(left, cloudTierRatePair(medium), view, "a Medium")
    : null;
  if (both && mediumHours && mediumHours !== "0") return `${both.charAt(0).toUpperCase()}${both.slice(1)}.`;
  const onMedium = mediumHours && mediumHours !== "0" ? `${mediumHours} ${mediumHours === "1" ? "hour" : "hours"} on a Medium computer` : null;
  const minutes = account.phone?.access === "on" ? Math.floor(left / words.phoneMilliPerMinute) : null;
  const onPhone = minutes ? `${minutes.toLocaleString("en-US")} iPhone ${minutes === 1 ? "minute" : "minutes"}` : null;
  if (onPhone && onMedium) return `About ${onPhone}, or ${onMedium}.`;
  if (onMedium) return `About ${onMedium}.`;
  return onPhone ? `About ${onPhone}.` : null;
}

/** Why a lane has no computer, in a few words (the row's tooltip), or null for one that never had one here. */
export function removedReasonText(lane: DashLane): string | null {
  const reason = lane.without?.reason;
  if (reason === "inactive") return "Removed after 30 days unused";
  if (reason === "idle_cleanup") return "Removed while unused, after its work was pushed";
  if (reason === "plan_limit") return "Removed to fit your plan, after its work was pushed";
  if (reason === "freed") return "Freed to save space";
  return null;
}

/** The last-run phrase a lane row shows: for a lane without a computer, when it went (the reason is the tooltip). */
export function lastRunText(lane: DashLane, now: number): string {
  if (lane.state === "none") {
    const since = lane.without?.since;
    if (since != null && Number.isFinite(since)) return `Removed ${formatAgo(since, now)}`;
    return removedReasonText(lane) ?? "No computer now";
  }
  if (lane.state === "awake") return "Running now";
  if (lane.lastActiveAt == null) return "Not used yet";
  return `Ran ${formatAgo(lane.lastActiveAt, now)}`;
}

export const STATE_LABEL: Record<DashLaneState, string> = {
  awake: "Awake",
  asleep: "Asleep",
  updating: "Updating",
  starting: "Changing",
  failed: "Needs a look",
  none: "No computer",
};

/** Lanes for "Free up space": biggest first, then the longest unused. A Mac holds no plan disk, so it isn't one. */
export function cleanupOrder(lanes: readonly DashLane[]): DashLane[] {
  return lanes
    .filter((lane) => lane.instanceId && !lane.mac)
    .slice()
    .sort((left, right) => right.diskGb - left.diskGb || (left.lastActiveAt ?? 0) - (right.lastActiveAt ?? 0));
}

/** Whether the person asked for less motion (the OS, or ADE's own setting). */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return true;
  return document.documentElement.dataset.motion === "reduced" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The hero's period chip: when the plan ends, fails to pay, changes, renews
 * or resets, in that order. `tone` colours the chip; null is the plain one.
 */
export function heroPeriodChip(account: CloudAccountState): { text: string; tone: "warn" | "crit" | null } {
  const { billing } = account;
  const end = formatCloudDate(billing.periodEnd);
  if (billing.cancelAtPeriodEnd) return { text: `Ends ${end}`, tone: "warn" };
  if (billing.notice === "past_due") return { text: "Payment failed", tone: "crit" };
  const nextPlanId = billing.nextPlanId ?? null;
  if (nextPlanId && nextPlanId !== cloudPlanIdOf(account)) return { text: `${CLOUD_PLAN_LABELS[nextPlanId]} from ${end}`, tone: null };
  return { text: `${account.plan === "paid" ? "Renews" : "Resets"} ${end}`, tone: null };
}
