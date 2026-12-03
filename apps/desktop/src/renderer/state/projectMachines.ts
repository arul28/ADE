/**
 * Every machine the active project can be reached on, as one list, plus the
 * small shared pieces every cross-machine surface reads through: the remote
 * connection snapshot, a timeout for one machine's read, and a cache key for a
 * pin.
 *
 * The machine list is `buildAllMachineLanes` (see `laneMachineRouting`) with
 * its enrichment inputs: the remote-runtime connection snapshot (identity,
 * version, machines connected without this repo) and This computer's sync
 * identity. The CTO's home-machine chooser and the per-machine settings pages
 * read it, so they agree with Lanes and PRs about which machines exist and
 * which are online.
 *
 * Nothing here opens its own polling loop. The union is joined through
 * `useCrossMachineLaneSync` (ref-counted), and the snapshot is a push feed.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { LaneSummary, OpenProjectBinding, RemoteRuntimeConnectionSnapshot } from "../../shared/types";
import { isRelayHostOfflineError, isRemoteMachineAwayError } from "../../shared/runtimeErrors";
import { isProjectHostTransportDrop } from "../../shared/syncHostRecoveryUi";
import { isPersonFixConnectionFailure, type RemoteRuntimeConnectionStatus } from "../../shared/types/remoteRuntime";
import { connectionPhaseKind, type RemoteConnectionPhase } from "../../shared/remoteConnectionPhase";
import { connectionLinkSlow, machineReadTimeoutForConnection } from "./machineReadTimeout";
import { FAR_RTT_ON_MS } from "../../shared/slowLinkMode";
import { machineIdOfSlot, THIS_MACHINE_ID } from "../../shared/machineIdentity";
import { readLocalSyncStatus } from "../lib/localSyncStatusReader";
import { useAppStore, useRootAppStore } from "./appStore";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "./adeCloudLaneIndex";
import { ADE_CLOUD_NAME } from "../../shared/adeCloudMachine";
import { useCrossMachineLaneSync } from "./crossMachineLanes";
import { buildAllMachineLanes, connectedPersonRemoteCount, connectionOnline, type LaneMachine } from "./laneMachineRouting";

/** A machine of the active project, with its identity and version filled in. */
export type ProjectMachine = LaneMachine;

export type ProjectMachinesState = {
  /**
   * This computer first, then the tab's machine when it is another one, then
   * every other machine with this repo, then connected machines without it.
   */
  machines: ProjectMachine[];
  /** The local sync device name ("Arul's MacBook Pro"), when known. */
  thisMachineDeviceName: string | null;
  /**
   * True once the snapshot and local identity reads have each settled (either
   * way). Before that, a short list may just mean "not read yet".
   */
  settled: boolean;
  /**
   * True once the snapshot alone has settled (either way): no more machines
   * are on the way. It answers from memory, long before a slow identity read.
   */
  listed: boolean;
  /** Connected remote machines, counted from the snapshot. */
  connectedRemoteCount: number;
};

/**
 * The remote-runtime connection snapshot, subscribed while `active`.
 *
 * `loaded` is true once the snapshot has answered since the shared feed last
 * started (or at once while another caller keeps it live), and resolves even
 * when the bridge is missing (tests, the hosted web client), so callers never
 * wait forever. The last snapshot is kept while inactive.
 *
 * Every caller reads the one shared feed below: one snapshot read and one
 * window listener however many panes, chips and pickers ask. A listener per
 * hook added one IPC listener per mounted caller, enough to trip Node's
 * MaxListeners warning on a desktop with a few chats and computers open.
 */
export function useRemoteConnectionSnapshot(active: boolean): {
  snapshot: RemoteRuntimeConnectionSnapshot | null;
  loaded: boolean;
} {
  const state = useSyncExternalStore(
    active ? subscribeSharedSnapshot : subscribeNothing,
    readSharedSnapshotState,
    readSharedSnapshotState,
  );
  return active ? state : { snapshot: state.snapshot, loaded: false };
}

// ── One shared connection snapshot feed for the window ──────────────────────

type SharedSnapshotState = { snapshot: RemoteRuntimeConnectionSnapshot | null; loaded: boolean };

let sharedSnapshot: RemoteRuntimeConnectionSnapshot | null = null;
let sharedSnapshotState: SharedSnapshotState = { snapshot: null, loaded: false };
const sharedSnapshotListeners = new Set<() => void>();
let stopSharedSnapshot: (() => void) | null = null;

function subscribeNothing(): () => void {
  return () => undefined;
}

function readSharedSnapshotState(): SharedSnapshotState {
  return sharedSnapshotState;
}

function publishSharedSnapshot(loaded: boolean): void {
  if (sharedSnapshotState.snapshot === sharedSnapshot && sharedSnapshotState.loaded === loaded) return;
  sharedSnapshotState = { snapshot: sharedSnapshot, loaded };
  for (const listener of sharedSnapshotListeners) listener();
}

// ── A machine's link coming back ────────────────────────────────────────────

/**
 * Per target: whether its link is ready now, and how many times it has become
 * ready. A target not seen yet counts as not ready at epoch 0, so its first
 * ready snapshot is a "came back" too: a read sent before the feed listed the
 * machine (right after a connect) still reads again.
 */
const linkReadiness = new Map<string, { ready: boolean; epoch: number }>();

/**
 * Ready to answer: connected, and not a dropped link ADE Web still shows as
 * connected while it comes back (`reconnectHold` marks those with
 * `reconnectingSinceMs`).
 */
function linkReady(connection: RemoteRuntimeConnectionStatus): boolean {
  return connectionOnline(connection) && connection.reconnectingSinceMs == null;
}

function noteLinkReadiness(snapshot: RemoteRuntimeConnectionSnapshot): void {
  for (const connection of snapshot.connections) {
    const targetId = connection.target.id;
    const ready = linkReady(connection);
    const previous = linkReadiness.get(targetId);
    if (previous?.ready === ready) continue;
    linkReadiness.set(targetId, { ready, epoch: (previous?.epoch ?? 0) + (ready ? 1 : 0) });
  }
}

function linkEpoch(targetId: string | null): number {
  return targetId ? linkReadiness.get(targetId)?.epoch ?? 0 : 0;
}

/** The read lost its way to the machine (the link dropped, or was not up yet), not an answer from it. */
export function isLinkLostReadError(error: unknown): boolean {
  return isRemoteMachineAwayError(error) || isProjectHostTransportDrop(error) || isRelayHostOfflineError(error);
}

function startSharedSnapshot(): () => void {
  const bridge = typeof window === "undefined" ? undefined : window.ade?.remoteRuntime;
  if (typeof bridge?.getConnectionSnapshot !== "function") {
    // No other machines can exist without the remote runtime bridge.
    publishSharedSnapshot(true);
    return () => undefined;
  }
  // A restarted feed has not answered yet; its last snapshot stays readable.
  publishSharedSnapshot(false);
  let stopped = false;
  const apply = (next: RemoteRuntimeConnectionSnapshot | null | undefined) => {
    if (stopped) return;
    if (next && !(sharedSnapshot && sharedSnapshot.updatedAt > next.updatedAt)) {
      sharedSnapshot = next;
      noteLinkReadiness(next);
    }
    for (const targetId of slowLinkChipClosed) {
      if (!connectionLinkSlow(sharedSnapshot?.connections.find((entry) => entry.target.id === targetId))) {
        slowLinkChipClosed.delete(targetId);
      }
    }
    publishSharedSnapshot(true);
  };
  void bridge.getConnectionSnapshot().then(apply, () => apply(null));
  const unsubscribe = typeof bridge.onConnectionSnapshotChanged === "function"
    ? bridge.onConnectionSnapshotChanged((next) => apply(next))
    : undefined;
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

function subscribeSharedSnapshot(listener: () => void): () => void {
  sharedSnapshotListeners.add(listener);
  if (sharedSnapshotListeners.size === 1) stopSharedSnapshot = startSharedSnapshot();
  return () => {
    sharedSnapshotListeners.delete(listener);
    if (sharedSnapshotListeners.size > 0) return;
    stopSharedSnapshot?.();
    stopSharedSnapshot = null;
    // Nobody listens: the next caller waits for a fresh answer, not this one.
    sharedSnapshotState = { snapshot: sharedSnapshot, loaded: false };
  };
}

/**
 * The shared feed for a hook that selects its own slice and keeps it stable
 * (`useMachineUpdatingVerdict`): subscribe, then read the snapshot now.
 */
export const subscribeRemoteConnectionSnapshot = subscribeSharedSnapshot;

/** The window's last connection snapshot, or null before the first read. */
export function remoteConnectionSnapshotNow(): RemoteRuntimeConnectionSnapshot | null {
  return sharedSnapshot;
}

/**
 * "offline" when the connection snapshot lists the target and it is not
 * connected; "online" when it is connected; "unknown" before the first
 * snapshot, and for a target the snapshot does not list (the hosted web
 * client lists none). Pure.
 */
function remoteTargetState(
  snapshot: Pick<RemoteRuntimeConnectionSnapshot, "connections"> | null,
  targetId: string,
): "online" | "offline" | "unknown" {
  const connection = snapshot?.connections.find((entry) => entry.target.id === targetId);
  if (!connection) return "unknown";
  return connectionOnline(connection) ? "online" : "offline";
}

/**
 * Whether the remote target is connected, from one shared snapshot feed for
 * every caller (one read and one listener in the window, however many hooks
 * ask). Returns a string, so a snapshot push that changes nothing for this
 * target renders nothing. Null target: "unknown", and no feed.
 */
export function useRemoteTargetState(targetId: string | null): "online" | "offline" | "unknown" {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => (targetId ? remoteTargetState(sharedSnapshot, targetId) : "unknown"),
    () => "unknown",
  );
}

export type ReadRetryOnReconnect = {
  /** Changes once after a read lost its link, when that machine's link is ready again. Put it in the read's effect deps. */
  retryKey: number;
  /**
   * Call as a read goes out; call what it returns with the read's error. It
   * answers whether the read will run again (the link was lost, not refused).
   */
  begin: () => (error: unknown) => boolean;
};

/**
 * Runs a read again once the link it lost is back. A read sent to another
 * machine just as its link drops (or before it is ready, right after a
 * connect) fails with "Connection lost — outcome unknown"; nothing in the
 * read's own keys changes, so without this it stays failed until a reload.
 *
 * Reads only: the caller re-runs its own effect, so a write never goes out
 * twice. `pin` is the machine the read went to (the same pin it was sent
 * with, or the tab's binding for a null pin); a pin on this computer has no
 * link to lose and never retries. Keyed on the pin's target, not the object.
 */
export function useReadRetryOnReconnect(pin: OpenProjectBinding | null | undefined): ReadRetryOnReconnect {
  const targetId = pin?.kind === "remote" ? pin.targetId : null;
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  const epoch = useSyncExternalStore(subscribe, () => linkEpoch(targetId), () => 0);
  // The link epoch a lost read went out at; the read runs again once the link has come back since.
  const [lostAt, setLostAt] = useState<{ targetId: string; epoch: number } | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const targetRef = useRef(targetId);
  targetRef.current = targetId;
  useEffect(() => {
    if (!lostAt || lostAt.targetId !== targetId || epoch <= lostAt.epoch) return;
    setLostAt(null);
    setRetryKey((key) => key + 1);
  }, [epoch, lostAt, targetId]);
  const begin = useCallback(() => {
    const sentTo = targetRef.current;
    const sentAt = linkEpoch(sentTo);
    return (error: unknown) => {
      if (!sentTo || sentTo !== targetRef.current || !isLinkLostReadError(error)) return false;
      setLostAt((current) => (current?.targetId === sentTo && current.epoch <= sentAt ? current : { targetId: sentTo, epoch: sentAt }));
      return true;
    };
  }, []);
  return useMemo(() => ({ retryKey, begin }), [begin, retryKey]);
}

/**
 * The phase of the connection to this machine (`shared/remoteConnectionPhase.ts`):
 * `live`, `held` (declared down, shown connected while main redials and holds
 * calls), `redialing` (dropped, and dialled again: by this app on its own or
 * by a Reconnect the person pressed) or
 * `offline` (a first connect and a deliberate Disconnect included). Each caller
 * says which phases it means. Same shared feed; null target: `offline`, no feed.
 */
export function useRemoteTargetPhase(targetId: string | null): RemoteConnectionPhase {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!targetId) return "offline";
      const connection = sharedSnapshot?.connections.find((entry) => entry.target.id === targetId);
      return connectionPhaseKind(connection);
    },
    () => "offline",
  );
}

/**
 * A dropped link to this machine is being dialled again (by ADE on its own,
 * or by a Reconnect the person pressed): the `redialing` phase only. A call made while the link is `held` still goes out
 * (main holds it for the redial), so a caller that gates an action or a read
 * (the draft's "Run on" default, the Work list's read) means this, not `held`.
 */
export function useRemoteTargetReconnecting(targetId: string | null): boolean {
  return useRemoteTargetPhase(targetId) === "redialing";
}

/**
 * The target's last connect failed in a way only the person fixes (pair
 * again, sign in): that failure and its message, else null. The service then
 * stops redialing it (`recovery` is not "reconnecting"). Same shared feed.
 */
export function useRemoteTargetPersonFixFailure(
  targetId: string | null,
): { failure: "pairing" | "authentication" | "identity"; message: string } | null {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  // A string, so an unchanged failure in a new snapshot renders nothing.
  const key = useSyncExternalStore(
    subscribe,
    () => {
      if (!targetId) return "";
      const connection = sharedSnapshot?.connections.find((entry) => entry.target.id === targetId);
      const failure = connection?.state === "error" ? connection.lastErrorInfo?.failure : undefined;
      if (!isPersonFixConnectionFailure(failure)) return "";
      return `${failure}\u0000${connection?.lastErrorInfo?.message ?? connection?.lastError ?? ""}`;
    },
    () => "",
  );
  return useMemo(() => {
    if (!key) return null;
    const split = key.indexOf("\u0000");
    return {
      failure: key.slice(0, split) as "pairing" | "authentication" | "identity",
      message: key.slice(split + 1),
    };
  }, [key]);
}

/**
 * A mark for the target's current connection: its `connectedAt` while it is
 * connected (not held after a drop), else "". A new connection, such as an
 * ADE Cloud computer's new brain after a wake, gives a new mark. Same shared
 * feed as `useRemoteTargetState`; null target: "", and no feed.
 */
export function useRemoteConnectionMark(targetId: string | null): string {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(subscribe, () => remoteConnectionMarkNow(targetId), () => "");
}

/** `useRemoteTargetPhase` read once, for a timer that runs outside render. */
export function remoteTargetPhaseNow(targetId: string | null): RemoteConnectionPhase {
  if (!targetId) return "offline";
  return connectionPhaseKind(sharedSnapshot?.connections.find((entry) => entry.target.id === targetId));
}

/** `useRemoteConnectionMark` read once, for a timer that runs outside render. */
export function remoteConnectionMarkNow(targetId: string | null): string {
  if (!targetId) return "";
  const connection = sharedSnapshot?.connections.find((entry) => entry.target.id === targetId);
  if (!connection || connection.state !== "connected" || typeof connection.reconnectingSinceMs === "number") return "";
  return String(connection.connectedAt ?? "");
}


/**
 * Whether slow-connection mode is on for the connection to this machine
 * (`shared/slowLinkMode.ts`). Same shared feed; null target: false, no feed.
 */
export function useSlowLinkActive(targetId: string | null): boolean {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => (targetId ? connectionLinkSlow(sharedSnapshot?.connections.find((entry) => entry.target.id === targetId)) : false),
    () => false,
  );
}

/**
 * Machines whose slow-connection chip the person closed. It stays closed in
 * every chat on that machine until the link is good again (the shared feed
 * clears it); the next slow spell shows it again.
 */
const slowLinkChipClosed = new Set<string>();

/** Close the slow-connection chip for this machine (`useSlowLinkChipShown`). */
export function closeSlowLinkChip(targetId: string): void {
  if (slowLinkChipClosed.has(targetId)) return;
  slowLinkChipClosed.add(targetId);
  for (const listener of sharedSnapshotListeners) listener();
}

/**
 * `useSlowLinkActive`, unless the person closed the chip during this slow
 * spell (`closeSlowLinkChip`). Same shared feed; null target: false.
 */
export function useSlowLinkChipShown(targetId: string | null): boolean {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => (targetId
      ? !slowLinkChipClosed.has(targetId)
        && connectionLinkSlow(sharedSnapshot?.connections.find((entry) => entry.target.id === targetId))
      : false),
    () => false,
  );
}

/**
 * The last measured round trip to this machine, in ms, while it is connected;
 * null before the first measure. Same shared feed; null target: null.
 */
export function useLinkRoundTripMs(targetId: string | null): number | null {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!targetId) return null;
      const connection = sharedSnapshot?.connections.find((entry) => entry.target.id === targetId);
      if (connection?.state !== "connected") return null;
      const rtt = connection.slowLink?.rttMs ?? connection.route?.latencyMs;
      return typeof rtt === "number" ? rtt : null;
    },
    () => null,
  );
}

/** A connected link on which typing shows at once (`SlowLinkStatus.far`; an older desktop sends only `active`). */
function connectionLinkFar(connection: RemoteRuntimeConnectionStatus | undefined): boolean {
  if (connection?.state !== "connected" || !connection.slowLink) return false;
  return connection.slowLink.far ?? connection.slowLink.active;
}

/**
 * The round trip to this machine when its terminals should guess typed
 * characters (`terminalTypeAhead.ts`), else null: the link is far
 * (`connectionLinkFar`; the machine's "Off" setting turns it off). Same
 * shared feed; null target: null.
 */
export function useTypeAheadRoundTripMs(targetId: string | null): number | null {
  const subscribe = useMemo(
    () => (targetId ? subscribeSharedSnapshot : () => () => undefined),
    [targetId],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!targetId) return null;
      const connection = sharedSnapshot?.connections.find((entry) => entry.target.id === targetId);
      if (!connectionLinkFar(connection)) return null;
      const rtt = connection?.slowLink?.rttMs ?? connection?.route?.latencyMs ?? null;
      return typeof rtt === "number" ? rtt : FAR_RTT_ON_MS;
    },
    () => null,
  );
}

/** This computer's sync identity, read once per activation through the shared reader. */
function useThisMachineIdentity(active: boolean): {
  deviceId: string | null;
  name: string | null;
  loaded: boolean;
} {
  const [identity, setIdentity] = useState<{ deviceId: string | null; name: string | null; loaded: boolean }>({
    deviceId: null,
    name: null,
    loaded: false,
  });
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    if (typeof window === "undefined" || typeof window.ade?.sync?.getLocalStatus !== "function") {
      setIdentity((current) => (current.loaded ? current : { ...current, loaded: true }));
      return () => { cancelled = true; };
    }
    void readLocalSyncStatus().then(
      (status) => {
        if (cancelled) return;
        const deviceId = status?.localDevice?.deviceId?.trim() || null;
        const name = status?.localDevice?.name?.trim() || null;
        setIdentity({ deviceId, name, loaded: true });
      },
      () => {
        if (cancelled) return;
        setIdentity((current) => ({ ...current, loaded: true }));
      },
    );
    return () => { cancelled = true; };
  }, [active]);
  return identity;
}

const NO_LANES: readonly LaneSummary[] = [];

/** Whether a machine of the list is one of the account's ADE Cloud computers (a lane's, a CTO home, any). */
export function isAdeCloudProjectMachine(
  machine: Pick<ProjectMachine, "hostname" | "machineId" | "isThisMachine"> & Partial<Pick<ProjectMachine, "isAdeCloud">>,
  index?: Parameters<typeof isAdeCloudComputer>[1],
): boolean {
  return !machine.isThisMachine && (machine.isAdeCloud === true || isAdeCloudComputer({ hostname: machine.hostname, machineKey: machine.machineId }, index));
}

/**
 * The machine list for the active project tab. Every ADE Cloud computer in it
 * reads "ADE Cloud", never its own name. `ownOnly` leaves ADE Cloud computers
 * out: for a list of the person's own computers (machine-level settings, the
 * `.env` tip), where ADE Cloud has its own place.
 */
export function useProjectMachines(active = true, options: { ownOnly?: boolean } = {}): ProjectMachinesState {
  const ownOnly = options.ownOnly === true;
  useCrossMachineLaneSync(active);
  const projectBinding = useAppStore((state) => state.projectBinding);
  const unionMachines = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  const { snapshot, loaded: snapshotLoaded } = useRemoteConnectionSnapshot(active);
  const local = useThisMachineIdentity(active);
  const cloudIndex = useAdeCloudLaneComputers();
  const laneComputers = cloudIndex.computers;

  const machines = useMemo<ProjectMachine[]>(() => {
    const all = buildAllMachineLanes({
      activeBinding: projectBinding ?? null,
      // Machines only; the lane rows are not read here.
      activeLanes: NO_LANES,
      machines: unionMachines ?? {},
      connections: snapshot?.connections ?? [],
      thisMachineDeviceId: local.deviceId,
      // A cloud lane's computer reads "ADE Cloud".
      adeCloud: { computers: laneComputers, cloudComputers: cloudIndex.cloudComputers },
    });
    const withRepo = [...all.machines];
    // This computer leads the list wherever it sits in the union.
    const thisIndex = withRepo.findIndex((machine) => machine.machineId === THIS_MACHINE_ID);
    if (thisIndex > 0) withRepo.unshift(...withRepo.splice(thisIndex, 1));
    const withoutRepo = all.machinesWithoutRepo;
    const thisWithoutRepo = withoutRepo.filter((machine) => machine.isThisMachine);
    const ordered = [
      ...thisWithoutRepo,
      ...withRepo,
      ...withoutRepo.filter((machine) => !machine.isThisMachine),
    ];
    // One row per computer: a second checkout of the repository is the same one.
    const computers = ordered.filter((machine, index) => {
      const id = machineIdOfSlot(machine.machineId);
      const row = ordered.findIndex((other) => other.machineId === id);
      return index === (row >= 0 ? row : ordered.findIndex((other) => machineIdOfSlot(other.machineId) === id));
    });
    // ADE Cloud is one machine: no cloud computer shows its own name.
    return computers.flatMap((machine) => {
      if (!isAdeCloudProjectMachine(machine, cloudIndex)) return [machine];
      if (ownOnly) return [];
      return [machine.machineName === ADE_CLOUD_NAME ? machine : { ...machine, machineName: ADE_CLOUD_NAME }];
    });
  }, [cloudIndex, laneComputers, local.deviceId, ownOnly, projectBinding, snapshot, unionMachines]);

  const connectedRemoteCount = useMemo(
    () => connectedPersonRemoteCount(snapshot?.connections, cloudIndex),
    [cloudIndex, snapshot],
  );

  // A snapshot kept from an earlier activation still counts as an answer.
  const listed = snapshotLoaded || snapshot != null;
  return {
    machines,
    thisMachineDeviceName: local.name,
    listed,
    settled: listed && local.loaded,
    connectedRemoteCount,
  };
}


/**
 * The read timeout of a machine named by its target id, or by its name when a
 * caller has only that (`withMachineTimeout` callers outside the cross-machine
 * state pass a name). Read from the shared connection feed; no read of its own.
 * The name form can match the wrong one of two machines of the same name; it
 * stays until those callers pass their pin.
 */
function machineReadTimeoutMs(machine: { targetId?: string | null; name?: string | null }): number {
  const connections = sharedSnapshot?.connections ?? [];
  const name = machine.name?.trim().toLowerCase() || null;
  const connection = machine.targetId
    ? connections.find((entry) => entry.target.id === machine.targetId)
    : name
      ? connections.find((entry) => entry.target.name?.trim().toLowerCase() === name)
      : undefined;
  return machineReadTimeoutForConnection(connection);
}

/**
 * Reject after `ms` (by default the machine's read timeout, longer on a slow
 * link); the underlying call is left to settle on its own.
 */
export function withMachineTimeout<T>(
  promise: Promise<T>,
  machineName: string,
  ms: number = machineReadTimeoutMs({ name: machineName }),
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${machineName} did not answer in time`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * A call sent to another machine is timed out; the tab machine's own call is
 * left as is (it never had a timeout, and its pin is set like any other).
 */
export function onMachine<T>(
  promise: Promise<T>,
  machine: { pin: OpenProjectBinding | null; machineName: string; isActiveBinding: boolean } | null | undefined,
): Promise<T> {
  if (!machine?.pin || machine.isActiveBinding) return promise;
  const targetId = machine.pin.kind === "remote" ? machine.pin.targetId : null;
  return withMachineTimeout(promise, machine.machineName, machineReadTimeoutMs({ targetId, name: machine.machineName }));
}
