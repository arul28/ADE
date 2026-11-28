import { useSyncExternalStore } from "react";
import { adeCloudLaneComputersNow, subscribeAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { refreshCloudMachines } from "../remoteTargets/useCloudMachines";

/**
 * A stop or start a person just asked for on a lane's computer, shown from the
 * click. A Mac's stop takes several seconds to answer, and until the account's
 * list reads again the computer still reads On: without this the header kept
 * offering "Stop now" and changed nothing for those seconds.
 *
 * In memory, per window, one entry per computer: an entry is the action in
 * flight, so a second click finds it and does nothing. It ends when a read
 * shows the computer in another state than at the click, or a short while
 * after the server answered, whichever comes first; a refusal ends it at once.
 */
export type CloudLanePendingPower = "stopping" | "waking";

/** After the server's answer, how long the mark waits for a read that shows the change. */
const HOLD_AFTER_ANSWER_MS = 15_000;
/**
 * While it waits, the list is read again this often (at most three reads): the
 * read right after the answer can still be the server's short-cached list.
 */
const REREAD_WHILE_HELD_MS = 4_000;

const pending = new Map<string, CloudLanePendingPower>();
const listeners = new Set<() => void>();
/** Moves on every change, for a list that reads many computers' marks at once. */
let version = 0;

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The computer's state as the lane index last read it, to tell when a read shows the change. */
function stateNow(instanceId: string): string {
  const computer = adeCloudLaneComputersNow().find((entry) => entry.instanceId === instanceId);
  return computer ? `${computer.state}\u0001${computer.macPhase ?? ""}` : "";
}

export function cloudLanePendingPower(instanceId: string): CloudLanePendingPower | null {
  return pending.get(instanceId) ?? null;
}

/** The action in flight on this computer, for its marks and menus. */
export function useCloudLanePendingPower(instanceId: string | null | undefined): CloudLanePendingPower | null {
  return useSyncExternalStore(
    subscribe,
    () => (instanceId ? pending.get(instanceId) ?? null : null),
    () => null,
  );
}

/** Changes whenever any computer's mark does: a list (Settings) re-reads `cloudLanePendingPower` for its rows. */
export function useCloudLanePendingVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

export type CloudLanePowerHold = {
  /** The server refused or could not be asked: the mark goes now. */
  release: () => void;
  /** The server took it: the mark stays until a read shows the change (at most a short while). */
  answered: () => void;
};

/**
 * Marks `instanceId` as `power` until the hold ends. Null when an action is
 * already in flight there: the caller does nothing (no second stop or start).
 */
export function holdCloudLanePendingPower(instanceId: string, power: CloudLanePendingPower): CloudLanePowerHold | null {
  if (pending.has(instanceId)) return null;
  pending.set(instanceId, power);
  emit();
  const atClick = stateNow(instanceId);
  let ended = false;
  let stopListening: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reread: ReturnType<typeof setInterval> | null = null;
  const release = () => {
    if (ended) return;
    ended = true;
    stopListening?.();
    if (timer != null) clearTimeout(timer);
    if (reread != null) clearInterval(reread);
    pending.delete(instanceId);
    emit();
  };
  const answered = () => {
    if (ended) return;
    if (stateNow(instanceId) !== atClick) {
      release();
      return;
    }
    stopListening = subscribeAdeCloudLaneComputers(() => {
      if (stateNow(instanceId) !== atClick) release();
    });
    timer = setTimeout(release, HOLD_AFTER_ANSWER_MS);
    reread = setInterval(refreshCloudMachines, REREAD_WHILE_HELD_MS);
  };
  return { release, answered };
}
