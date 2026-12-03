import {
  cloudCatalogOf,
  cloudHoursLeftMilli,
  type CloudAccountState,
  type CloudComputerStatus,
  type CloudMachineState,
} from "../../../shared/adeCloud";
import type { CloudLaneMachine } from "../../../shared/cloudLaneLaunch";
import { cloudLaneJobIsLive, type CloudLaneJobSnapshot } from "../../../shared/cloudLaneLife";
import {
  cloudAdsViewOf,
  cloudComputerPriceOf,
  cloudPriceNowRate,
  cloudPriceWhyLine,
  cloudPricingOf,
  cloudRateNumber,
  cloudRateText,
  cloudTierRatePair,
} from "../../../shared/cloudAdPriceWords";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import {
  CLOUD_COMPUTER_UNAVAILABLE_LABEL,
  CLOUD_MAC_DRIVE_FILLING_NEXT,
  CLOUD_MAC_PHASE_LABEL,
  CLOUD_MAC_START_WORDS,
  cloudMacDriveSlowWakeHint,
  cloudMacDriveText,
  cloudMacOfferOf,
  cloudMacPhaseOf,
  cloudMacIdlePriceText,
  cloudMacPricePerMinute,
  cloudMacRateText,
  cloudMacSentence,
  isCloudMacMachine,
  type CloudMacPhase,
} from "../../../shared/cloudMac";
import { cloudTierOfMachine, cloudTiers } from "../../../shared/cloudTiers";
import { formatAgo } from "../../lib/format";
import { usageLeftLevel } from "../usage/usageDesign";
import { heroPeriodChip } from "../settings/cloudDashboard/cloudDashboardModel";
import { cloudLaneJobPresentation } from "./cloudLaneJobPresentation";

/**
 * What a cloud lane's chat header says about its computer: the state mark on
 * the cloud button, and the status lines at the top of its menu. Pure: the
 * reads are the lane index, the account, the chat's wake, the list read the
 * menu opens, the status read (`GET .../status`) and the lane's size change
 * or move. Nothing here wakes it.
 */

/** The cloud button's mark. */
export type CloudLanePower = "awake" | "asleep" | "waking" | "stopping" | "trouble";

export const CLOUD_LANE_POWER_TEXT: Record<CloudLanePower, string> = {
  awake: "Awake",
  asleep: "Asleep",
  waking: "Waking",
  stopping: "Going to sleep",
  trouble: "Needs a look",
};

/**
 * The computer's state as the header shows it. This chat's own wake wins (it
 * is the freshest), then the chat's connection (online is awake, whatever an
 * older list read says), then the account's last list read.
 */
export function cloudLanePower(input: {
  state: CloudMachineState;
  /** The chat's wake (`useChatMachineWake`): one from here, a list's, or the box reading "starting" while it rests. */
  waking: boolean;
  /** The chat's machine is an asleep cloud computer (offline by design). */
  resting: boolean;
  /** The chat's connection to the computer is up. */
  online: boolean;
  /** A DAEX Cloud Mac's phase (`LaneComputer.macPhase`): a start that failed or a lost drive needs a look. */
  macPhase?: CloudMacPhase | null;
  /** The server can't wake it now (`computer_unavailable`): no wake to offer. */
  unavailable?: boolean;
}): CloudLanePower {
  if (input.waking) return "waking";
  // A Mac saving its drive reads stopped on the server: it is still stopping, so no Start yet. Its
  // connection can still be up while it saves, and the server's phase wins over it ("Stop now" was asked).
  if (input.macPhase === "stopping") return "stopping";
  if (input.online) return "awake";
  if (input.unavailable) return "trouble";
  if (input.macPhase === "start_failed" || input.macPhase === "drive_lost") return "trouble";
  if (input.macPhase === "queued" || input.macPhase === "starting") return "waking";
  if (input.resting) return input.state === "starting" ? "waking" : input.state === "stopping" ? "stopping" : "asleep";
  return cloudLanePowerOfState(input.state);
}

/** The mark for a computer's state as the account's list last read it, with nothing live to go on. */
export function cloudLanePowerOfState(state: CloudMachineState): CloudLanePower {
  switch (state) {
    case "running":
      return "awake";
    case "asleep":
    case "stopped":
      return "asleep";
    case "starting":
      return "waking";
    case "stopping":
      return "stopping";
    default:
      return "trouble";
  }
}

/**
 * The mark's words. A DAEX Cloud Mac never sleeps: it stops (only its drive is
 * kept) and starts again, or waits in the queue for a free Mac.
 */
export function cloudLanePowerText(power: CloudLanePower, macPhase?: CloudMacPhase | null): string {
  if (!macPhase) return CLOUD_LANE_POWER_TEXT[power];
  switch (power) {
    case "awake":
      return CLOUD_MAC_PHASE_LABEL.running;
    case "waking":
      return macPhase === "queued" ? CLOUD_MAC_PHASE_LABEL.queued : CLOUD_MAC_PHASE_LABEL.starting;
    case "stopping":
      return CLOUD_MAC_PHASE_LABEL.stopping;
    case "asleep":
      return CLOUD_MAC_PHASE_LABEL.stopped;
    default:
      return macPhase === "start_failed" || macPhase === "drive_lost" ? CLOUD_MAC_PHASE_LABEL[macPhase] : CLOUD_LANE_POWER_TEXT.trouble;
  }
}

/** "42m", "3h 5m", "2d 4h": how long it has been awake. */
export function formatUptime(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

const GB = 1024 ** 3;
const gbText = (gb: number) => (gb >= 10 ? Math.round(gb).toString() : (Math.round(gb * 10) / 10).toString());

export type CloudLaneStatusTone = "ok" | "warn" | "crit" | null;
export type CloudLaneStatusLine = {
  key: string;
  text: string;
  tone: CloudLaneStatusTone;
  hint?: string;
  /** A quieter part after the text (a change's step now, the price when on). */
  detail?: string | null;
};

/** One labeled fact of a running computer: "This run", "Credits left", "When work stops". */
export type CloudLaneStatusFact = { key: string; label: string; text: string; tone: CloudLaneStatusTone };

/** The price now: the rate, the other price beside it, and one sentence why. */
export type CloudLaneStatusPrice = { text: string; other: string | null; why: string | null; reduced: boolean | null };

export type CloudLaneStatusModel = {
  os: "mac" | "linux";
  /** "Mac · 6 CPU · 8 GB", "Linux · Medium · 4 CPU · 8 GB" ("Now …" while a change runs). */
  identity: string;
  /** "On", "Setting up", "Stopped", "Starting…". */
  stateText: string;
  /** The lane's setup now while a launch still sets it up ("Cloning repository · 62%"), else null. */
  setup: string | null;
  /** The lane's size change or move while it runs or after it failed; null otherwise. */
  job: CloudLaneStatusLine | null;
  /** The lane's size change or move runs now (`cloudLaneJobIsLive`): no other change or sleep starts meanwhile. */
  changing: boolean;
  /** Stopped or asleep, with nothing wrong: the short state (`resting` lines) instead of the running facts. */
  resting: boolean;
  /** What it costs now, while it is on (or a Mac's "Nothing while it waits"); null when the account says nothing. */
  price: CloudLaneStatusPrice | null;
  /** While on: this run, credits left, what happens when work stops. */
  facts: CloudLaneStatusFact[];
  /** Stopped or asleep: at most four short lines. */
  restingLines: CloudLaneStatusLine[];
  /** Trouble and the server's sentences, always shown. */
  alerts: CloudLaneStatusLine[];
  /** The rest, behind "Details". */
  details: CloudLaneStatusLine[];
};

/** "When on: 4 credits a minute with ads · 5 with no ads", "When on: Free": a label before the rate, never an edit of it. */
const whenOnText = (rate: string) => `When on: ${rate}`;

const minutesWords = (minutes: number) => (minutes === 1 ? "1 minute" : `${minutes} minutes`);

/**
 * The cloud button's menu. Every fact is from a read in hand (the lane index,
 * the account, the list read the menu opens, the status read, the lane's
 * launch and its size change or move); a missing one is left out. The server
 * decides every price, count and reason: this only words them.
 */
export function cloudLaneStatusModel(input: {
  power: CloudLanePower;
  /** What the lane index says runs it, before the list read answers. */
  os: "mac" | "linux";
  /** The account's list read for this computer, once the menu's read answered. */
  box: CloudLaneMachine | null;
  status: CloudComputerStatus | null;
  account: CloudAccountState | null;
  now: number;
  /** The lane's newest size change or move (`cloudLaneJobFor`), or null. */
  job?: CloudLaneJobSnapshot | null;
  /** The lane's setup line while its launch still runs (`useLaneSetupStatusLine`). */
  setup?: string | null;
  /** Words a time of day ("3:40 PM"). */
  timeText: (ms: number) => string;
  /** The menu sits in a chat (not a CLI session): a next message there can bring the price with ads. */
  inChat?: boolean;
}): CloudLaneStatusModel {
  const { power, box, status, account, now } = input;
  const mac = isCloudMacMachine(box) ? box : null;
  const isMac = mac != null || input.os === "mac";
  const macPhase = mac ? cloudMacPhaseOf(mac.mac, mac.status) : null;
  const macOffer = isMac ? cloudMacOfferOf(account) : null;
  const words = cloudUnitWords(account);
  const view = cloudAdsViewOf(account);
  const priced = cloudPricingOf(account) != null;
  // A change that runs: the computer won't sleep on its idle clock, so that line is left out; the change's line says what happens.
  const changing = input.job != null && cloudLaneJobIsLive(input.job);
  const failed = input.job?.phase === "failed";
  const presented = input.job && (changing || failed) ? cloudLaneJobPresentation(input.job, account) : null;
  const job: CloudLaneStatusLine | null = presented
    ? { key: "job", text: presented.title, detail: presented.stepLine, tone: failed ? "warn" : null, hint: presented.stepLine ?? undefined }
    : null;
  const tier = !isMac && box?.resources ? cloudTierOfMachine(box, cloudTiers(cloudCatalogOf(account))) : null;

  // What it is.
  const cpu = mac?.resources?.cpu ?? (isMac ? macOffer?.cpu : box?.resources?.cpu) ?? null;
  const memory = mac?.resources?.memoryGb ?? (isMac ? macOffer?.memoryGb : box?.resources?.memoryGb) ?? null;
  const shape = [tier?.label ?? null, cpu != null ? `${cpu} CPU` : null, memory != null ? `${memory} GB` : null].filter(Boolean).join(" · ");
  const identity = [isMac ? "Mac" : "Linux", shape ? (changing ? `now ${shape}` : shape) : null].filter(Boolean).join(" · ");

  // Its state, with the setup: a computer that is on but still cloning is not ready yet.
  const setup = input.setup && (power === "awake" || power === "waking") ? input.setup : null;
  const powerWord = box?.unavailable ? CLOUD_COMPUTER_UNAVAILABLE_LABEL : cloudLanePowerText(power, macPhase);
  const stateText = setup ? "Setting up" : power === "waking" ? `${powerWord}…` : powerWord;

  const alerts: CloudLaneStatusLine[] = [];
  const details: CloudLaneStatusLine[] = [];
  // The server's sentence for a computer it can't wake now; nothing here can start it.
  if (box?.unavailable) alerts.push({ key: "unavailable", text: box.unavailable, tone: "warn" });
  if (mac && macPhase && macPhase !== "running" && macPhase !== "stopped") {
    // Where the Mac is (waiting, starting, saving its drive), or why its start failed: the server's sentence.
    const sentence = cloudMacSentence(mac.mac);
    const bad = macPhase === "start_failed" || macPhase === "drive_lost";
    if (sentence) alerts.push({ key: "mac", text: sentence, tone: bad ? "warn" : null });
  }
  if (power === "awake" && status) {
    if (status.restarts != null && status.restarts > 0) {
      alerts.push({
        key: "restarts",
        text: status.restarts === 1 ? `Restarted once since it ${isMac ? "started" : "woke"}` : `Restarted ${status.restarts} times since it ${isMac ? "started" : "woke"}`,
        tone: "warn",
      });
    }
    if (status.outOfMemory || status.memory === "critical") {
      alerts.push({ key: "memory", text: "It ran out of memory", tone: "crit", hint: isMac ? undefined : "A bigger size has more memory." });
    } else if (status.memory === "pressure") {
      alerts.push({ key: "memory", text: "Memory is running low", tone: "warn", hint: isMac ? undefined : "A bigger size has more memory." });
    }
  }

  // Its disk, behind Details unless it runs low. A running Mac's drive as this run's brain reported it (the
  // server sends it only from this run: the status read's, else the list's); otherwise as its last stop saved it.
  const macLive = mac && power === "awake"
    ? (status?.disk?.limitBytes ? { usedBytes: status.disk.usedBytes, totalBytes: status.disk.limitBytes } : mac.mac?.drive.live ?? null)
    : null;
  const limitGb = macLive ? macLive.totalBytes / GB : box?.resources?.diskGb ?? (status?.disk?.limitBytes != null ? status.disk.limitBytes / GB : null);
  const usedGb = macLive ? macLive.usedBytes / GB : status?.disk ? status.disk.usedBytes / GB : box?.diskUsage?.totalGb ?? null;
  const macDrive = mac && !macLive ? cloudMacDriveText(mac.mac) : null;
  const disk: CloudLaneStatusLine | null = macDrive
    ? { key: "disk", text: `Drive ${macDrive}`, tone: null }
    : (!mac || macLive) && usedGb != null && limitGb != null && limitGb > 0
    ? {
        key: "disk",
        text: `${mac ? "Drive" : "Disk"} ${gbText(Math.min(usedGb, limitGb))} of ${gbText(limitGb)} GB used`,
        tone: usageLeftLevel(Math.max(0, 100 - (usedGb / limitGb) * 100)) ?? null,
      }
    : null;
  if (disk) (disk.tone === "warn" || disk.tone === "crit" ? alerts : details).push(disk);
  // A filling Mac drive can't grow: one line on what happens next.
  if (mac && disk && disk.tone) alerts.push({ key: "drive-next", text: CLOUD_MAC_DRIVE_FILLING_NEXT, tone: null });
  // A big Mac drive that isn't filling: the quiet slow-start hint, under the drive line in Details (the filling line warns instead).
  const slowWake = mac && disk && !disk.tone ? cloudMacDriveSlowWakeHint(mac.mac) : null;
  if (slowWake) details.push({ key: "drive-wake", text: slowWake, tone: null });
  // What this computer used this period, as the server counted it (absent from an older server).
  const usedMilli = box?.usedMilli;
  const usedText = usedMilli != null && Number.isFinite(usedMilli) ? words.milli(Math.max(0, usedMilli))
    : box?.usedCredits != null && Number.isFinite(box.usedCredits) ? `${box.usedCredits.toLocaleString("en-US")} credit${box.usedCredits === 1 ? "" : "s"}`
    : null;
  if (usedText) details.push({ key: "used", text: `Used this period: ${usedText}`, tone: null });

  // Its work on GitHub: not there yet is always shown; all there goes behind Details.
  const work = box?.laneWork ?? null;
  if (work) {
    const checked = `Checked ${formatAgo(work.checkedAt, now)}`;
    if (work.unpushed) alerts.push({ key: "work", text: "Some work isn't on GitHub yet", tone: "warn", hint: checked });
    else details.push({ key: "work", text: work.prState === "merged" ? "All work on GitHub · pull request merged" : "All work on GitHub", tone: "ok", hint: checked });
  }

  const credits: CloudLaneStatusFact | null = account
    ? (() => {
        const left = cloudHoursLeftMilli(account);
        const included = Math.max(1, account.hours.includedMilli);
        return {
          key: "credits",
          label: "Credits left",
          text: `${words.milli(left)} · ${heroPeriodChip(account).text}`,
          tone: usageLeftLevel((left / included) * 100) ?? null,
        };
      })()
    : null;

  // What it costs when on, from the catalog's prices (both under Pricing v3), for a computer that isn't on now:
  // "4 credits a minute with ads · 5 with no ads", "Free with ads · 5 credits an hour with no ads", "Free", "2.5 credits an hour".
  const rateWhenOn = isMac
    ? (macOffer ? cloudMacRateText(macOffer, words, priced ? view : null) : null)
    : tier
    ? cloudRateText(cloudTierRatePair(tier), priced ? view : null, words)
    : box?.hoursRate != null ? cloudRateText({ fullMilli: Math.round(box.hoursRate * 1000), adMilli: null }, null, words) : null;

  // Stopped or asleep with nothing wrong: four short lines at most.
  const resting = power === "asleep" && !box?.unavailable;
  if (resting) {
    const driveGb = mac?.mac?.drive.sizeGb ?? macOffer?.driveGb ?? null;
    const restingLines: CloudLaneStatusLine[] = [
      { key: "state", text: isMac ? "Stopped. Not using credits." : "Asleep. Not using credits.", tone: null },
      {
        key: "kept",
        text: !isMac ? "Its disk and files are kept." : driveGb ? `Its ${driveGb} GB drive is kept: the lane, its chats and build caches.` : "Its drive is kept: the lane, its chats and build caches.",
        tone: null,
      },
      {
        key: "start",
        text: isMac ? `Your next message starts it ${CLOUD_MAC_START_WORDS}.` : "Your next message wakes it.",
        detail: rateWhenOn ? whenOnText(rateWhenOn) : null,
        tone: null,
      },
    ];
    const unpushed = alerts.findIndex((line) => line.key === "work");
    if (unpushed >= 0) restingLines.push(alerts.splice(unpushed, 1)[0]!);
    if (credits) details.unshift({ key: "credits", text: `${credits.label}: ${credits.text}`, tone: credits.tone });
    return { os: isMac ? "mac" : "linux", identity, stateText, setup: null, job, changing, resting, price: null, facts: [], restingLines, alerts, details };
  }

  // The price now. Pricing v3: the server's price for this computer and its reason. Before it: the size's rate.
  let price: CloudLaneStatusPrice | null = null;
  const listed = box ? cloudComputerPriceOf(account, box.instanceId) : null;
  if (power === "awake") {
    if (listed) {
      // A Mac's price comes an hour from the server; it reads a minute.
      const now = isMac ? cloudMacPricePerMinute(listed) : listed;
      const unit = isMac ? "minute" : "hour";
      const two = view?.available === true && now.rateMilli !== now.otherRateMilli;
      price = {
        text: cloudPriceNowRate(now, words, unit),
        // The other price: a bare number when the price now carries the unit, the whole rate when the price now is Free.
        other: two
          ? `${now.otherRateMilli <= 0 ? "Free" : now.rateMilli <= 0 ? cloudPriceNowRate({ rateMilli: now.otherRateMilli }, words, unit) : cloudRateNumber(now.otherRateMilli, words)} ${now.now === "ad" ? "with no ads" : "with ads"}`
          : null,
        why: cloudPriceWhyLine(now, view, input.timeText, input.inChat ? { words, unit } : null),
        reduced: two ? now.now === "ad" : null,
      };
    } else if (!priced && rateWhenOn) {
      price = { text: rateWhenOn, other: null, why: null, reduced: null };
    }
  } else if (isMac) {
    // A Mac costs something only while it is on: waiting, starting, stopping or a failed start say so.
    const idlePhase = power === "waking" ? (macPhase === "queued" ? "queued" : "starting") : macPhase === "running" ? "stopping" : macPhase;
    // A start says what is happening, then the price: nothing is charged before it is on.
    const idle = idlePhase === "starting" ? "Starting. No credits until it is on." : cloudMacIdlePriceText(idlePhase);
    if (idle) price = { text: idle, other: null, why: rateWhenOn ? whenOnText(rateWhenOn) : null, reduced: null };
  }

  const facts: CloudLaneStatusFact[] = [];
  const activity = power === "awake" ? status?.activity ?? null : null;
  if (power === "awake") {
    const awakeSince = status?.awakeSince ?? box?.awakeSinceMs ?? null;
    // Busy with no agent: someone used it in the last minutes, setup, a command or a timer due soon (`decideCloudBusy`); the report names none.
    const run = [
      awakeSince != null && awakeSince <= now ? `On for ${formatUptime(now - awakeSince)}` : null,
      activity?.busy ? (activity.runningAgents > 0 ? (activity.runningAgents === 1 ? "1 agent running" : `${activity.runningAgents} agents running`) : "In use") : null,
    ].filter(Boolean).join(" · ");
    if (run) facts.push({ key: "run", label: "This run", text: run, tone: null });
    if (credits) facts.push(credits);
    if (!changing) {
      let stops: string | null = null;
      if (activity && !activity.busy && activity.sleepsAt != null) {
        const minutes = Math.round((activity.sleepsAt - now) / 60_000);
        stops = isMac
          ? (minutes >= 1 ? `Idle. Stops in about ${minutesWords(minutes)} if nothing starts.` : "Idle. Stopping soon.")
          : minutes >= 1 ? `Idle. Sleeps in about ${minutesWords(minutes)} if nothing starts.` : "Idle. Going to sleep soon.";
      } else if (isMac) {
        stops = macOffer ? `Stops ${minutesWords(macOffer.stopAfterIdleMinutes)} after work ends. Its drive is kept.` : "Stops a few minutes after work ends. Its drive is kept.";
      } else {
        stops = "Sleeps soon after work ends. Its files are kept.";
      }
      facts.push({ key: "stops", label: "When work stops", text: stops, tone: null });
    }
  } else if (credits && power !== "trouble") {
    details.unshift({ key: "credits", text: `${credits.label}: ${credits.text}`, tone: credits.tone });
  }

  return { os: isMac ? "mac" : "linux", identity, stateText, setup, job, changing, resting, price, facts, restingLines: [], alerts, details };
}
