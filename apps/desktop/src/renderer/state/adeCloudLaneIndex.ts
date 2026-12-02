import { useSyncExternalStore } from "react";
import type { CloudMachine } from "../../shared/adeCloud";
import type { CloudLaneMachine } from "../../shared/cloudLaneLaunch";
import { laneComputersOf, parseSavedLaneComputers, savedLaneComputers, type LaneComputer } from "../../shared/laneComputer";
import { accountScopedCopy } from "./accountScopedStorage";
import { machineIdOfSlot, machineNameForBinding } from "../../shared/machineIdentity";
import { savedChatsMachineKey } from "../../shared/cloudSavedChats";
import { isAdeCloudTargetId } from "../../shared/adeCloud/binding";
import type { OpenProjectBinding } from "../../shared/types/core";
import { chatLaunchStore } from "./chatLaunchStore";
import { ADE_CLOUD_NAME } from "../../shared/adeCloudMachine";
import { cloudConnectionMachineKey, isCloudConnectionTarget, subscribeCloudConnectionTargets } from "./cloudSavedChats";

/**
 * The account's ADE Cloud lane computers as last read, kept after the read's
 * surface closes and across a restart (this computer's storage, for the
 * account signed in here only; ADE Web keeps it in memory). It holds no
 * secret: lane names, ids, project origins and computer ids.
 *
 * Two readers need it without a read of their own:
 * - the composer's Run on menu, which opens with the last list in hand while
 *   the account's list is read again;
 * - a chat's machine chip, which says "ADE Cloud" for a chat on a cloud
 *   computer instead of the computer's own name.
 *
 * `useCloudMachines` fills it on every good read. Nothing here reads the
 * network or sets a timer.
 */

/** A lane and the computer it is on now (contract C3's `LaneComputer`). */
export type AdeCloudLaneComputer = LaneComputer;

const STORAGE_KEY = "ade.cloudLaneComputers.v1";
/** Where older builds kept every ADE Cloud computer's ids (now in the copy above). */
const LEGACY_CLOUD_COMPUTERS_STORAGE_KEY = "ade.cloudComputerIds.v1";

/**
 * An ADE Cloud computer as the account names it: its id on the provider and
 * its account key. `hasLane`: its metadata names a lane, also while the lane
 * index puts that lane on another computer (a move's new computer, the
 * computer of an older launch).
 */
export type AdeCloudComputerId = { instanceId: string; machineKey: string | null; hasLane?: true };

export type AdeCloudIndexState = IndexState;
type IndexState = {
  computers: readonly AdeCloudLaneComputer[];
  /**
   * Every ADE Cloud computer of the last read, a lane computer or not: a
   * computer made without a lane is an ADE Cloud computer too (it sleeps and
   * wakes the same way).
   */
  cloudComputers: readonly AdeCloudComputerId[];
  /** True once a read (or the saved copy) filled it. */
  known: boolean;
  /** When a read in this window last filled it (the saved copy doesn't count), or null. */
  readAtMs: number | null;
};

/** How long a read of the account's computers is fresh enough to call a computer missing from it deleted. */
const FRESH_LANE_INDEX_MS = 10 * 60_000;

const EMPTY_INDEX: IndexState = { computers: [], cloudComputers: [], known: false, readAtMs: null };
let state: IndexState = EMPTY_INDEX;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function parseSavedCloudComputers(raw: unknown): AdeCloudComputerId[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { instanceId, machineKey, hasLane } = entry as Record<string, unknown>;
    return typeof instanceId === "string" && instanceId
      ? [{
          instanceId,
          machineKey: typeof machineKey === "string" && machineKey ? machineKey : null,
          ...(hasLane === true ? { hasLane: true as const } : {}),
        }]
      : [];
  });
}

// This computer's copy, for the account signed in here only (`accountScopedStorage.ts`):
// lane names and computer ids of one account never show for the next one, and ADE Web keeps none.
const saved = accountScopedCopy({
  key: STORAGE_KEY,
  restore: (value) => {
    // A read in this window already filled it: that list is newer.
    if (state.known || !value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    state = {
      computers: parseSavedLaneComputers(row.computers),
      cloudComputers: parseSavedCloudComputers(row.cloudComputers),
      known: true,
      readAtMs: null,
    };
    emit();
  },
  forget: () => {
    state = EMPTY_INDEX;
    emit();
  },
});
// Which connections are cloud computers is part of the answer `isAdeCloudComputer`
// gives: a list that subscribes to the index folds a connection into ADE Cloud the
// moment the saved chats list names it (it notifies only on a change).
subscribeCloudConnectionTargets(() => {
  state = { ...state };
  emit();
});
// Older builds kept the account's computer ids apart, with no account named: dropped.
try {
  if (typeof window !== "undefined") window.localStorage.removeItem(LEGACY_CLOUD_COMPUTERS_STORAGE_KEY);
} catch {
  // Storage unavailable: nothing was kept.
}

function signature(computers: readonly AdeCloudLaneComputer[], cloudComputers: readonly AdeCloudComputerId[]): string {
  return [
    ...computers.map((computer) => [computer.instanceId, computer.laneId, computer.laneName, computer.projectOrigin ?? "", computer.machineKey ?? "", computer.state, computer.os ?? "", computer.macPhase ?? "", computer.unsupported?.join(",") ?? "", computer.unavailable ? 1 : 0].join("\u0001")),
    ...cloudComputers.map((computer) => `box\u0001${computer.instanceId}\u0001${computer.machineKey ?? ""}\u0001${computer.hasLane ? "lane" : ""}`),
  ].join("\u0002");
}

/** Records the lane computers of a good read of the account's computers. */
export function noteCloudLaneMachines(machines: readonly CloudMachine[]): void {
  // One computer per lane, the same rule as the main process's follower: while
  // a move runs, the lane stays on the old computer.
  const computers = laneComputersOf(machines as readonly CloudLaneMachine[])
    .sort((a, b) => a.laneName.localeCompare(b.laneName) || a.instanceId.localeCompare(b.instanceId));
  const cloudComputers = machines
    .map((machine): AdeCloudComputerId => ({
      instanceId: machine.instanceId,
      machineKey: machine.machineKey?.trim() || null,
      ...((machine as CloudLaneMachine).lane ? { hasLane: true as const } : {}),
    }))
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId));
  noteCloudLaneComputers(computers, cloudComputers);
}

function noteCloudLaneComputers(
  computers: readonly AdeCloudLaneComputer[],
  cloudComputers: readonly AdeCloudComputerId[] = state.cloudComputers,
): void {
  const readAtMs = Date.now();
  if (state.known && signature(computers, cloudComputers) === signature(state.computers, state.cloudComputers)) {
    // Same list: fresher, but nothing for a listener to redraw.
    state = { ...state, readAtMs };
    return;
  }
  state = { computers, cloudComputers, known: true, readAtMs };
  saved.save({
    computers: savedLaneComputers(computers),
    cloudComputers,
  });
  emit();
}

/**
 * DAEX Cloud computers this window deleted (`forgetCloudLaneComputer`), by id
 * and machine key: the machine lists can still show one as online for a while
 * after, under its own name, so a suggestion never offers it.
 */
const forgotten = new Set<string>();

/** Whether a machine is a DAEX Cloud computer this window deleted (`forgetCloudLaneComputer`). */
export function isForgottenAdeCloudComputer(machine: { hostname?: string | null; machineKey?: string | null }): boolean {
  const host = machine.hostname?.trim().toLowerCase() ?? "";
  const key = machine.machineKey?.trim() ?? "";
  return (host !== "" && forgotten.has(host)) || (key !== "" && forgotten.has(key));
}

/**
 * Drops one lane computer at once, after this window freed or deleted it, so a
 * chat's chip and the machine lists stop naming it before the next read.
 */
export function forgetCloudLaneComputer(instanceId: string, machineKey: string | null = null): void {
  const gone = state.cloudComputers.find((computer) => computer.instanceId === instanceId);
  forgotten.add(instanceId.toLowerCase());
  for (const key of [gone?.machineKey, machineKey]) if (key?.trim()) forgotten.add(key.trim());
  const computers = state.computers.filter((computer) => computer.instanceId !== instanceId);
  const cloudComputers = state.cloudComputers.filter((computer) => computer.instanceId !== instanceId);
  if (computers.length === state.computers.length && cloudComputers.length === state.cloudComputers.length) return;
  noteCloudLaneComputers(computers, cloudComputers);
}

/**
 * Whether a read (or this account's copy) filled the index. ADE Web keeps no
 * copy, so a page that just loaded knows no ADE Cloud computer yet: a miss
 * then says nothing about a machine.
 */
export function adeCloudLaneIndexKnown(): boolean {
  return state.known;
}

/** Hears each change of the lane computers (not a fresher read of the same list). */
export function subscribeAdeCloudLaneComputers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const readState = () => state;

/** Every ADE Cloud computer of the last read, a lane computer or not, for code outside React. */
export function adeCloudCloudComputersNow(): readonly AdeCloudComputerId[] {
  return state.cloudComputers;
}

/** The lane computers as last read, for code outside React. */
export function adeCloudLaneComputersNow(): readonly AdeCloudLaneComputer[] {
  return state.computers;
}

/**
 * Whether this window read the account's computers in the last few minutes:
 * only then may a computer missing from the index be called deleted. The saved
 * copy from an earlier run, or an old read, can miss a computer made since.
 */
export function cloudLaneIndexFresh(nowMs: number = Date.now()): boolean {
  return state.readAtMs != null && nowMs - state.readAtMs < FRESH_LANE_INDEX_MS;
}

/** The lane computers as last read, and whether any read filled the list yet. */
export function useAdeCloudLaneComputers(): IndexState {
  return useSyncExternalStore(subscribeAdeCloudLaneComputers, readState, readState);
}

/**
 * The ADE Cloud computer of one lane, or null for a lane that isn't on ADE
 * Cloud (or no lane). The chat header's cloud button and the chat's wake line
 * read the same answer, so one shows exactly when the other stands down.
 */
export function useCloudLaneComputer(laneId: string | null | undefined): AdeCloudLaneComputer | null {
  const { computers } = useAdeCloudLaneComputers();
  return laneId ? computers.find((entry) => entry.laneId === laneId) ?? null : null;
}

/** A chat's ADE Cloud lane, and its computer's ADE Cloud id once known. */
export type AdeCloudLaneOfBinding = {
  laneId: string;
  laneName: string;
  instanceId: string | null;
  /** A DAEX Cloud Mac (the index's, or the launch's while it makes one). */
  os?: "mac";
  /** What the server refuses on the computer (`LaneComputer.unsupported`). */
  unsupported?: LaneComputer["unsupported"];
};

/**
 * The ADE Cloud lane a chat's binding points at, or null for any other
 * machine. A lane computer's remote target carries the computer's id as its
 * host name; a launch made in this window also names its binding.
 */
export function adeCloudLaneForBinding(
  binding: OpenProjectBinding | null | undefined,
  computers: readonly AdeCloudLaneComputer[] = state.computers,
): AdeCloudLaneOfBinding | null {
  if (!binding || binding.kind !== "remote") return null;
  const computer = adeCloudLaneComputerForMachine({ hostname: binding.hostname, targetId: binding.targetId }, computers);
  if (computer) {
    return {
      laneId: computer.laneId,
      laneName: computer.laneName,
      instanceId: computer.instanceId,
      ...(computer.os ? { os: computer.os } : {}),
      ...(computer.unsupported?.length ? { unsupported: computer.unsupported } : {}),
    };
  }
  for (const entry of Object.values(chatLaunchStore.getState().entries)) {
    const cloud = entry.snapshot.cloud;
    if (cloud?.binding && cloud.binding.targetId === binding.targetId) {
      return { laneId: entry.snapshot.laneId, laneName: entry.snapshot.laneName, instanceId: cloud.instanceId ?? null, ...(cloud.os === "mac" ? { os: "mac" as const } : {}) };
    }
  }
  return null;
}

/** `adeCloudLaneForBinding` for a component: it follows the index as reads arrive. */
export function useAdeCloudLaneForBinding(binding: OpenProjectBinding | null | undefined): AdeCloudLaneOfBinding | null {
  const { computers } = useAdeCloudLaneComputers();
  return adeCloudLaneForBinding(binding, computers);
}

/**
 * The account keys a machine may go by. Lists name a machine by whatever id
 * they hold: its account key, a `cloud-saved:<key>` slice id, or its
 * connection's target id (which the saved chats list maps to the computer's
 * key, `cloudConnectionMachineKey`). Each is tried, so a caller that passes a
 * target id as `machineKey` still finds the computer.
 */
function accountKeysOf(machine: { machineKey?: string | null; targetId?: string | null }): string[] {
  const keys = new Set<string>();
  for (const [raw, isKey] of [[machine.machineKey, true], [machine.targetId, false]] as const) {
    const id = raw?.trim() ?? "";
    if (!id) continue;
    const slot = machineIdOfSlot(id);
    const saved = savedChatsMachineKey(slot);
    if (saved) keys.add(saved);
    else if (isKey) keys.add(slot);
    const connected = cloudConnectionMachineKey(id) ?? cloudConnectionMachineKey(slot);
    if (connected) keys.add(connected);
  }
  return [...keys];
}

function matchesComputer(
  computer: { instanceId: string; machineKey: string | null },
  host: string,
  keys: readonly string[],
): boolean {
  return (host !== "" && computer.instanceId.toLowerCase() === host)
    || (computer.machineKey != null && keys.includes(computer.machineKey));
}

/**
 * The ADE Cloud lane computer a machine stands for, by its remote host name
 * (a lane computer's target carries its ADE Cloud id), its machine key, or its
 * connection's id. A computer reached through the relay has the relay's host
 * name, so the account key its connection maps to decides.
 */
export function adeCloudLaneComputerForMachine(
  machine: { hostname?: string | null; machineKey?: string | null; targetId?: string | null },
  computers: readonly AdeCloudLaneComputer[] = state.computers,
): AdeCloudLaneComputer | null {
  const host = machine.hostname?.trim().toLowerCase() ?? "";
  const keys = accountKeysOf(machine);
  if (!host && keys.length === 0) return null;
  return computers.find((computer) => matchesComputer(computer, host, keys)) ?? null;
}

/**
 * Whether a machine is an ADE Cloud lane computer: one the lane index puts a
 * lane on, or one whose metadata names a lane while the index keeps that lane
 * on another computer (a move's new computer, an older launch's). Such a
 * computer exists for its one lane; its main checkout is only the clone the
 * lane came from. A computer made without a lane is not one.
 */
export function isAdeCloudLaneComputerMachine(
  machine: { hostname?: string | null; machineKey?: string | null; targetId?: string | null },
  computers: readonly AdeCloudLaneComputer[] = state.computers,
  cloudComputers: readonly AdeCloudComputerId[] = state.cloudComputers,
): boolean {
  if (adeCloudLaneComputerForMachine(machine, computers)) return true;
  const host = machine.hostname?.trim().toLowerCase() ?? "";
  const keys = accountKeysOf(machine);
  if (!host && keys.length === 0) return false;
  return cloudComputers.some((computer) => computer.hasLane === true && matchesComputer(computer, host, keys));
}

/**
 * Whether a machine is one of the account's ADE Cloud computers, with a lane
 * or not, asleep, awake or never connected here. ADE Cloud is one machine to
 * the person, so every list that names machines folds these into one "ADE
 * Cloud" entry; this is the test they share.
 *
 * Signs that need no index come first, so a list built before the account's
 * computers are read still folds them: the ADE Cloud target itself, a
 * `cloud-saved:` slice (only cloud computers save chats to the account), and a
 * connection the saved chats list names as a cloud computer's. Then the index:
 * the host name (the computer's ADE Cloud id), or any account key the machine
 * goes by (`accountKeysOf`). A React caller passes the index it subscribes to.
 */
export function isAdeCloudComputer(
  machine: { hostname?: string | null; machineKey?: string | null; targetId?: string | null },
  index: Pick<IndexState, "computers" | "cloudComputers"> = state,
): boolean {
  for (const raw of [machine.machineKey, machine.targetId]) {
    const id = raw?.trim() ?? "";
    if (!id) continue;
    const slot = machineIdOfSlot(id);
    if (isAdeCloudTargetId(slot) || savedChatsMachineKey(slot) != null || isCloudConnectionTarget(id) || isCloudConnectionTarget(slot)) return true;
  }
  return adeCloudInstanceIdForMachine(machine, index) != null;
}

/** The ADE Cloud id of a machine that is one of the account's ADE Cloud computers; else null. */
export function adeCloudInstanceIdForMachine(
  machine: { hostname?: string | null; machineKey?: string | null; targetId?: string | null },
  index: Pick<IndexState, "computers" | "cloudComputers"> = state,
): string | null {
  const lane = adeCloudLaneComputerForMachine(machine, index.computers);
  if (lane) return lane.instanceId;
  const host = machine.hostname?.trim().toLowerCase() ?? "";
  const keys = accountKeysOf(machine);
  if (!host && keys.length === 0) return null;
  return index.cloudComputers.find((computer) => matchesComputer(computer, host, keys))?.instanceId ?? null;
}

/**
 * The name a person sees for the machine a binding targets: "ADE Cloud" for
 * any of the account's ADE Cloud computers, else the machine's own (device)
 * name or "This computer" (`machineNameForBinding`). A label only: routing
 * keeps the binding itself.
 *
 * For code outside React and for event-time reads (a callback, a toast),
 * which read the index as it is then. A component that renders the label
 * uses `useMachineLabelForBinding`, or the label goes stale when the lane
 * computers are read after it rendered. The machine-row sibling is
 * `useMachineLabelForMachine` (`components/cloudLane`, apart from here
 * because it reads the app store, which imports this module).
 */
export function machineLabelForBinding(
  binding: OpenProjectBinding | null | undefined,
  computers: readonly AdeCloudLaneComputer[] = state.computers,
): string {
  if (adeCloudLaneForBinding(binding, computers)) return ADE_CLOUD_NAME;
  if (binding?.kind === "remote" && isAdeCloudComputer({ hostname: binding.hostname, targetId: binding.targetId }, { computers, cloudComputers: state.cloudComputers })) {
    return ADE_CLOUD_NAME;
  }
  return machineNameForBinding(binding);
}

/** `machineLabelForBinding` for a component: it follows the index as reads arrive. */
export function useMachineLabelForBinding(binding: OpenProjectBinding | null | undefined): string {
  const { computers } = useAdeCloudLaneComputers();
  return machineLabelForBinding(binding, computers);
}

/**
 * The name a person sees for a machine listed by host name or machine key
 * (account machine rows, machine pickers): "ADE Cloud" for any ADE Cloud
 * computer, else `name`.
 */
export function machineLabelForMachine(
  machine: { hostname?: string | null; machineKey?: string | null; name: string },
  computers: readonly AdeCloudLaneComputer[] = state.computers,
): string {
  return adeCloudMachineLabel(machine, { computers, cloudComputers: state.cloudComputers }) ?? machine.name;
}

/**
 * What a machine row shows for an ADE Cloud computer: "ADE Cloud", with a
 * lane or not; else null (not ADE Cloud: the row keeps the machine's own
 * name). Never the instance id.
 */
export function adeCloudMachineLabel(
  machine: { hostname?: string | null; machineKey?: string | null },
  index: Pick<IndexState, "computers" | "cloudComputers"> = state,
): string | null {
  return isAdeCloudComputer(machine, index) ? ADE_CLOUD_NAME : null;
}

