import { useSyncExternalStore } from "react";
import { cloudMachineSettling, type CloudMachine, type CloudMachinesResult } from "../../../shared/adeCloud";
import { cloudMacPhaseOf, cloudMacPhaseSettling } from "../../../shared/cloudMac";
import { captureError } from "../../../shared/sentry/capture";
import { extractError, ipcErrorMessage } from "../../lib/format";
import { accountScopeGeneration, onAccountScopeChange } from "../../state/accountScopedStorage";
import { cloudLaneIndexFresh, noteCloudLaneMachines } from "../../state/adeCloudLaneIndex";
import { noteCloudAccountRead, setCloudAccountFed } from "../../state/cloudAccountStore";
import { chatLaunchStore } from "../../state/chatLaunchStore";
import { isChatLaunchSucceeded } from "../../../shared/chatLaunch";

/** While a box is waking, sleeping or resizing, how often its state is read again. */
const SETTLING_POLL_MS = 4_000;
/** After the first minute of settling (a Mac waiting in the queue, a long save), the re-reads slow down to this. */
const SETTLING_POLL_SLOW_MS = 15_000;
const SETTLING_POLL_FAST_FOR_MS = 60_000;
/** A box that never settles stops the quick re-reads after this; focus reads again. */
const SETTLING_POLL_LIMIT_MS = 5 * 60_000;
/** A surface that opens this soon after a read shares it instead of asking again. */
const JOIN_LAST_READ_MS = 2_000;

export type CloudMachinesState = {
  /** The last answer; it stays while a refresh runs, so the cards never flicker. */
  result: CloudMachinesResult | null;
  loading: boolean;
  /** ADE could not ask at all (the call threw). */
  loadError: string | null;
  refresh: () => void;
};

type Snapshot = Omit<CloudMachinesState, "refresh">;

const EMPTY: Snapshot = { result: null, loading: false, loadError: null };

let snapshot = EMPTY;
/**
 * The last answer with an account, kept after the last surface closes, for
 * Settings › DAEX Cloud to draw at once on its next open while its fresh
 * read runs (`lastCloudMachinesResult`). In memory only, dropped on another
 * account: never a copy anything decides from.
 */
let retained: CloudMachinesResult | null = null;
const listeners = new Set<() => void>();
/**
 * Surfaces that want the quick re-reads while a box settles (the machine
 * cards). A surface that only needs the list in memory (the composer's Run
 * on menu) subscribes without them, so it never starts that timer itself.
 */
let settlingSubscribers = 0;
let generation = 0;
let lastReadAt = 0;
let lastCompletedAt = 0;
let unsubscribedRefreshPromise: Promise<void> | null = null;
let unsubscribedRefreshQueued = false;
let settlingSince: number | null = null;
let settlingTimer: number | null = null;
let stopWatching: (() => void) | null = null;

function publish(next: Partial<Snapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

function clearSettlingTimer(): void {
  if (settlingTimer != null) window.clearTimeout(settlingTimer);
  settlingTimer = null;
}

/**
 * A box between two states. A Mac's `state` comes from the server's status,
 * which reads "stopped" while the Mac still saves its drive (and "stopped"
 * while it waits in the queue), so its own phase counts too.
 */
function cloudMachineSettlingNow(machine: Pick<CloudMachine, "state" | "mac">): boolean {
  return cloudMachineSettling(machine.state) || (machine.mac != null && cloudMacPhaseSettling(cloudMacPhaseOf(machine.mac)));
}

function scheduleSettlingRead(result: CloudMachinesResult | null): void {
  clearSettlingTimer();
  if (settlingSubscribers === 0 || !result?.machines.some(cloudMachineSettlingNow)) {
    settlingSince = null;
    return;
  }
  settlingSince ??= Date.now();
  const settlingFor = Date.now() - settlingSince;
  if (settlingFor > SETTLING_POLL_LIMIT_MS) return;
  settlingTimer = window.setTimeout(load, settlingFor < SETTLING_POLL_FAST_FOR_MS ? SETTLING_POLL_MS : SETTLING_POLL_SLOW_MS);
}

function load(): void {
  const listMachines = window.ade?.cloud?.listMachines;
  if (!listMachines || listeners.size === 0) return;
  const current = ++generation;
  const account = accountScopeGeneration();
  lastReadAt = Date.now();
  publish({ loading: true });
  void listMachines().then(
    (result) => {
      if (current !== generation) return;
      // A read the last account started (before a sign-out or another account)
      // lands nowhere; the account signed in now is read again.
      if (account !== accountScopeGeneration()) {
        load();
        return;
      }
      // The lane computers outlive this read, for the composer and chat chips.
      // An unread list (the web app with no computer online) is not "no computers": keep the last index.
      if (result?.state === "ok" && !result.computersUnread) noteCloudLaneMachines(result.machines);
      // And the account, for the header, the invite pill and Settings › Account.
      noteCloudAccountRead(result);
      if (result?.state === "ok" && result.account) retained = result;
      else if (result?.state === "not_connected" || result?.state === "access_refused") retained = null;
      publish({ result, loadError: null });
      scheduleSettlingRead(result);
    },
    (error: unknown) => {
      if (current === generation) publish({ loadError: ipcErrorMessage(error) || extractError(error) });
    },
  ).finally(() => {
    if (current === generation) {
      lastCompletedAt = Date.now();
      publish({ loading: false });
    }
  });
}

// Another account, or none: the last account's computers leave the shared list
// now, and a surface still open reads the new account's.
onAccountScopeChange(() => {
  retained = null;
  lastReadAt = 0;
  lastCompletedAt = 0;
  unsubscribedRefreshPromise = null;
  unsubscribedRefreshQueued = false;
  publish({ result: null, loadError: null });
  if (listeners.size > 0) load();
});

function onWindowFocus(): void {
  if (snapshot.loading || unsubscribedRefreshPromise) return;
  if (Date.now() - Math.max(lastReadAt, lastCompletedAt) <= JOIN_LAST_READ_MS) return;
  load();
}

function startWatching(): void {
  const off = window.ade?.cloud?.onStatusChanged?.(load);
  window.addEventListener("focus", onWindowFocus);
  setCloudAccountFed(true);
  stopWatching = () => {
    off?.();
    window.removeEventListener("focus", onWindowFocus);
    setCloudAccountFed(false);
    stopWatching = null;
  };
}

function subscribeWith(listener: () => void, settle: boolean): () => void {
  const first = listeners.size === 0;
  listeners.add(listener);
  if (settle) settlingSubscribers += 1;
  if (first) startWatching();
  if (first || Date.now() - lastReadAt > JOIN_LAST_READ_MS) load();
  // Joined a fresh read that a quiet surface started: the settle re-reads start from it.
  else if (settle && settlingTimer == null && !snapshot.loading) scheduleSettlingRead(snapshot.result);
  return () => {
    listeners.delete(listener);
    if (settle) {
      settlingSubscribers -= 1;
      if (settlingSubscribers === 0) {
        clearSettlingTimer();
        settlingSince = null;
      }
    }
    if (listeners.size > 0) return;
    stopWatching?.();
    clearSettlingTimer();
    settlingSince = null;
    generation += 1;
    snapshot = EMPTY;
  };
}

/**
 * The last list with an account this window read, even with no surface open:
 * only for drawing a page at once while its own fresh read runs. Null after
 * a sign-out, another account, or lost access.
 */
export function lastCloudMachinesResult(): CloudMachinesResult | null {
  return retained;
}

/**
 * The list as last read, while some surface keeps it current (it is read again
 * on cloud events and window focus). Null when nothing watches it, since a
 * snapshot nobody refreshes can predate a create or a move.
 */
export function watchedCloudMachines(): CloudMachinesResult | null {
  return listeners.size > 0 ? snapshot.result : null;
}

/**
 * Reads the list again now, after an action taken where no surface watches it
 * (a cloud lane's chat header). With a surface open this is its own read;
 * without one, a single read that only refreshes the lane computer index and
 * the account, so a menu built from them stops offering what was just done.
 */
export function refreshCloudMachines(): void {
  if (listeners.size > 0) {
    load();
    return;
  }
  if (unsubscribedRefreshPromise) {
    // Preserve post-mutation refreshes that arrive while a pre-mutation read is in flight.
    unsubscribedRefreshQueued = true;
    return;
  }
  const listMachines = window.ade?.cloud?.listMachines;
  if (!listMachines) return;
  const account = accountScopeGeneration();
  lastReadAt = Date.now();
  const run = listMachines().then(
    (result) => {
      if (account !== accountScopeGeneration()) {
        if (unsubscribedRefreshPromise === run) {
          unsubscribedRefreshPromise = null;
          unsubscribedRefreshQueued = false;
        }
        refreshCloudMachines();
        return;
      }
      // An unread list (the web app with no computer online) is not "no computers": keep the last index.
      if (result?.state === "ok" && !result.computersUnread) noteCloudLaneMachines(result.machines);
      noteCloudAccountRead(result);
      if (result?.state === "ok" && result.account) retained = result;
      else if (result?.state === "not_connected" || result?.state === "access_refused") retained = null;
    },
    (error: unknown) => {
      captureError(error, { fingerprint: ["cloud", "machines_refresh"], handled: true });
    },
  ).finally(() => {
    if (unsubscribedRefreshPromise !== run) return;
    unsubscribedRefreshPromise = null;
    const runTrailing = unsubscribedRefreshQueued;
    unsubscribedRefreshQueued = false;
    if (account === accountScopeGeneration()) {
      lastCompletedAt = Date.now();
    }
    if (runTrailing) refreshCloudMachines();
  });
  unsubscribedRefreshPromise = run;
}

/**
 * Whether the last list read shows the computer with this account machine key
 * on, or done trying (a Mac whose start failed or whose drive is lost, a
 * computer in error): a wake has nothing more for the list to follow.
 */
export function cloudMachineWakeSettled(machineKey: string): boolean {
  const result = (listeners.size > 0 ? snapshot.result : null) ?? retained;
  if (result?.state !== "ok") return false;
  const key = machineKey.toLowerCase();
  const machine = result.machines.find((candidate) => candidate.machineKey?.toLowerCase() === key);
  if (!machine) return false;
  if (machine.mac) {
    const phase = cloudMacPhaseOf(machine.mac, machine.status);
    return phase === "running" || phase === "start_failed" || phase === "drive_lost";
  }
  return machine.state === "running" || machine.state === "error";
}

/** The least time between two reads that `refreshCloudMachinesIfStale` starts. */
const STALE_REFRESH_GAP_MS = 60_000;
let staleRefreshAt = 0;

/**
 * Reads the list once when no read in this window is fresh, at most once a
 * minute: a page that names a copy's computer (the no-machine page, the
 * copies menu) must know an ADE Cloud computer from its first render, not only
 * after Connections opened.
 */
export function refreshCloudMachinesIfStale(): void {
  if (cloudLaneIndexFresh()) return;
  const now = Date.now();
  if (now - staleRefreshAt < STALE_REFRESH_GAP_MS) return;
  staleRefreshAt = now;
  refreshCloudMachines();
}

/**
 * A desktop launch to ADE Cloud that just got its computer's project (clone
 * done) or its agent: read the account's computers again, once for each. The
 * lane index then knows the new computer, so its lane reads "on ADE Cloud"
 * and its main checkout stays out of the lane lists. Without this, a launch
 * made while no Connections surface was open left the index at its last read
 * (the second of two parallel lanes showed as a plain machine). ADE Web's
 * launches do the same in `accountCloudLaunches`.
 */
const cloudLaunchReadsDone = new Set<string>();
if (typeof window !== "undefined") {
  chatLaunchStore.subscribe((state) => {
    let read = false;
    for (const entry of Object.values(state.entries)) {
      const launch = entry.snapshot;
      if (!launch.cloud) continue;
      if (launch.cloud.binding && !cloudLaunchReadsDone.has(`${launch.launchId}:binding`)) {
        cloudLaunchReadsDone.add(`${launch.launchId}:binding`);
        read = true;
      }
      if (isChatLaunchSucceeded(launch) && !cloudLaunchReadsDone.has(`${launch.launchId}:started`)) {
        cloudLaunchReadsDone.add(`${launch.launchId}:started`);
        read = true;
      }
    }
    if (read) refreshCloudMachines();
  });
}

const subscribe = (listener: () => void) => subscribeWith(listener, true);
const subscribeQuiet = (listener: () => void) => subscribeWith(listener, false);
const subscribeNothing = () => () => undefined;
const readSnapshot = () => snapshot;
const readEmpty = () => EMPTY;

/**
 * The account's ADE Cloud boxes for the machine list. Account-level: it asks
 * this desktop's main process with no pin (cloud access is the account's).
 *
 * One shared read however many surfaces show it. Read when the first surface
 * opens, on window focus and when the integration changes, never on a standing
 * poll; only while a box is moving between states does it read again every few
 * seconds, until the box settles.
 */
export function useCloudMachines(enabled: boolean, options?: { settle?: boolean }): CloudMachinesState {
  const settle = options?.settle ?? true;
  const state = useSyncExternalStore(
    enabled ? (settle ? subscribe : subscribeQuiet) : subscribeNothing,
    enabled ? readSnapshot : readEmpty,
    readEmpty,
  );
  return { ...state, refresh: load };
}
