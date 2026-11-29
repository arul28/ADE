/**
 * cloud boxes beside the machine list: which account row is which box, what
 * runs on each one, and how fast the group uses hours. Pure functions over data the
 * list already has (account rows, Activity, the provider's own list).
 */

import {
  capitalizeCloudPhrase,
  formatCloudHoursRate,
  type CloudAccountState,
  type CloudMachine,
  type CloudMachineState,
  type CloudPricingState,
} from "../../../shared/adeCloud";
import { cloudAdsViewOf, cloudComputerPriceOf, cloudPriceNowCompact } from "../../../shared/cloudAdPriceWords";
import { cloudMacPricePerMinute, isCloudMacMachine } from "../../../shared/cloudMac";
import { buildAccountMachineSnapshot } from "../../../shared/accountMachineSnapshot";
import { CLOUD_CREDIT_WORDS, type CloudUnitWords } from "../../../shared/cloudUnitWords";
import type { AdeAccountMachine } from "../../../shared/types/account";
import type { AttentionItem } from "../../../shared/types/attention";
import { BRAND } from "../../../shared/brand";

/** Whether `box` is the one whose hostname is `host`: on the provider a box's hostname is its instance id. */
function cloudBoxHasHost(box: CloudMachine, host: string | null | undefined): boolean {
  const name = host?.trim().toLowerCase() ?? "";
  return name.length > 0 && box.instanceId.toLowerCase() === name;
}

/**
 * The box behind one machine, by the same rule as `matchCloudBoxes`: its
 * machine key first, then its hostname. For a caller that has one machine and
 * no account rows (a paired connection).
 */
export function cloudBoxForMachine(
  boxes: readonly CloudMachine[],
  machine: { machineKey?: string | null; hostname?: string | null },
): CloudMachine | null {
  const key = machine.machineKey ?? null;
  return (key ? boxes.find((box) => box.machineKey === key) : undefined)
    ?? boxes.find((box) => cloudBoxHasHost(box, machine.hostname))
    ?? null;
}

/**
 * Account row key → its box. A box names its row by `ade_machine_key` (ADE
 * writes it when the box joins); a box made before that, or signed in by hand,
 * is matched by hostname, which on the provider is the instance id.
 */
export function matchCloudBoxes(
  boxes: readonly CloudMachine[],
  accountMachines: readonly AdeAccountMachine[],
): Map<string, CloudMachine> {
  const byKey = new Map<string, CloudMachine>();
  const taken = new Set<string>();
  for (const box of boxes) {
    if (!box.machineKey) continue;
    if (accountMachines.some((machine) => machine.machineKey === box.machineKey)) {
      byKey.set(box.machineKey, box);
      taken.add(box.instanceId);
    }
  }
  for (const machine of accountMachines) {
    if (byKey.has(machine.machineKey)) continue;
    const box = boxes.find((candidate) => !taken.has(candidate.instanceId) && cloudBoxHasHost(candidate, machine.name));
    if (box) {
      byKey.set(machine.machineKey, box);
      taken.add(box.instanceId);
    }
  }
  return byKey;
}

/**
 * Whether an account row is a cloud box that no longer exists: an offline
 * Linux row named by the id of an instance that spent on the account and is
 * gone from it (a box's hostname is its instance id until someone renames
 * it). That is a box deleted on the provider site, whose row stays on the
 * account until someone removes it. Pass the ids from a list that was read.
 */
export function isDeletedCloudRow(
  machine: AdeAccountMachine,
  deletedInstanceIds: readonly string[],
): boolean {
  if (machine.online || machine.platform?.toLowerCase() !== "linux") return false;
  const host = machine.name?.trim().toLowerCase() ?? "";
  return host.length > 0 && deletedInstanceIds.includes(host);
}

export type CloudBoxWork = {
  /** Lanes with chats on this box, newest first (from account Activity). */
  lanes: Array<{ name: string; projectName: string | null }>;
  /** Chats Activity shows starting or running there right now. */
  runningChats: number;
};

const RUNNING_PHASES = new Set(["starting", "running"]);

/** What account Activity says the box is doing. Last-known for a box that sleeps. */
export function cloudBoxWork(machine: AdeAccountMachine | null, activityItems: readonly AttentionItem[]): CloudBoxWork {
  if (!machine) return { lanes: [], runningChats: 0 };
  const snapshot = buildAccountMachineSnapshot({ machine, activityItems, recentChatLimit: 200 });
  return {
    lanes: snapshot.lanes,
    runningChats: snapshot.recentChats.filter((chat) => RUNNING_PHASES.has(chat.phase)).length,
  };
}

/** How fast the box uses hours in the state it is in now; null when it uses none. */
function cloudCurrentHoursRate(box: CloudMachine): number | null {
  if (box.state === "deleting" || box.state === "error" || box.pastDue) return null;
  if (box.state === "asleep" || box.state === "stopped") return null;
  return box.hoursRate;
}

/**
 * "Uses 2.5 hours an hour" while awake; "No hours" asleep or stopped (credits words for a credits account).
 * Under Pricing v3 an awake computer the server prices reads its price now, in the compact form ("8/h with ads").
 */
export function describeCloudRate(
  box: CloudMachine,
  words: CloudUnitWords = CLOUD_CREDIT_WORDS,
  account?: (Pick<CloudAccountState, "plan"> & { pricing?: CloudPricingState | null }) | null,
): string | null {
  if (box.pastDue) return "Suspended";
  if (box.state === "asleep" || box.state === "stopped") return `No ${words.noun}`;
  const rate = cloudCurrentHoursRate(box);
  if (rate == null) return null;
  const listed = cloudComputerPriceOf(account, box.instanceId);
  if (!listed) return capitalizeCloudPhrase(formatCloudHoursRate(rate, words));
  // A Mac's price comes an hour from the server and reads a minute.
  return isCloudMacMachine(box)
    ? cloudPriceNowCompact(cloudMacPricePerMinute(listed), cloudAdsViewOf(account), words, "minute")
    : cloudPriceNowCompact(listed, cloudAdsViewOf(account), words);
}

export const CLOUD_STATE_LABELS: Record<CloudMachineState, string> = {
  running: "Running",
  asleep: "Asleep",
  starting: "Starting",
  stopping: "Stopping",
  stopped: "Stopped",
  deleting: "Deleting",
  error: "Error",
};

/** The status tag's tone: ok for running, neutral when parked, warn while moving, crit for a failure. */
export function cloudStateTone(box: CloudMachine): "ok" | "warn" | "crit" | null {
  if (box.pastDue || box.state === "error") return "crit";
  if (box.state === "running") return "ok";
  if (box.state === "starting" || box.state === "stopping" || box.state === "deleting") return "warn";
  return null;
}

export type CloudGroupTotals = {
  /** How fast the shown boxes use hours right now, added up. */
  hoursRate: number;
  running: number;
};

/** `account`: under Pricing v3, each computer the server prices adds its price now (the ad price where it has it). */
export function cloudGroupTotals(boxes: readonly CloudMachine[], account?: { pricing?: CloudPricingState | null } | null): CloudGroupTotals {
  let hoursRate = 0;
  let running = 0;
  for (const box of boxes) {
    const rate = cloudCurrentHoursRate(box);
    const price = rate != null ? cloudComputerPriceOf(account, box.instanceId) : null;
    hoursRate += price ? price.rateMilli / 1000 : rate ?? 0;
    if (box.state === "running" || box.state === "starting") running += 1;
  }
  return { hoursRate, running };
}

/**
 * The line under the one "ADE Cloud" machine row, in the Connections panel and
 * in Settings › Machines: "2 lanes, all asleep", "1 lane, 1 awake". `laneIds`
 * holds the lanes with a computer and the lanes kept without one; a lane in
 * both counts once. `awake` is null when no read in this window says which
 * computers run (a list restored from this computer's copy), so the line
 * gives only the lanes. Before the account's computers were read it claims
 * nothing.
 */
export function adeCloudMachineLine({ known, laneIds, awake }: {
  known: boolean;
  laneIds: Iterable<string>;
  awake: number | null;
}): string {
  if (!known) return "Your account's cloud machine";
  const lanes = new Set(laneIds).size;
  if (lanes === 0) return `No lanes yet: pick ${BRAND.CLOUD_NAME} in Run on to start one`;
  const count = `${lanes} ${lanes === 1 ? "lane" : "lanes"}`;
  if (awake == null) return count;
  return `${count}, ${awake === 0 ? "all asleep" : `${awake} awake`}`;
}

