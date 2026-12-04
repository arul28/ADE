import { useCallback, useEffect, useMemo, useState } from "react";
import { BRAND } from "../../../shared/brand";
import { THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { sameMachineKey } from "../../../shared/machineAddress";
import type { RemoteRuntimeConnectionStatus } from "../../../shared/types";
import type { BotHome, BotMachineTarget, BotSummary } from "../../../shared/types/bots";
import { isDegradedSyncSnapshot, peekLocalSyncStatus, readLocalSyncStatus } from "../../lib/localSyncStatusReader";
import { connectionOnline } from "../../state/laneMachineRouting";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";

/**
 * Where a scout lives, as a screen needs it, and the one place a scout's
 * `BotMachineTarget` is built (CLAUDE.md, "Built for remote machines": every
 * call for a scout goes to its home, never the project tab's machine).
 *
 * - `this`: this computer. Calls go to `THIS_MACHINE_ID`.
 * - `machine`: another of the person's computers, by its sync device id,
 *   addressed through the saved connection whose paired host is that device.
 *   Not connected: `offline` (the only home that may ever say so).
 * - `cloud`: its own DAEX Cloud computer. Never offline or asleep on screen.
 *   Connected: live calls. Resting (or not made yet): `resting`, and the page
 *   reads the account's copy and queues a send, so opening it wakes nothing.
 * - `none`: no home row yet (a scout another build made, not synced).
 */

export type BotHomeKind = "this" | "machine" | "cloud" | "none";

export type BotHomeView = {
  kind: BotHomeKind;
  /** "This computer", the computer's name, or "DAEX Cloud". */
  label: string;
  /** Where every call for this scout goes; null when nothing can be sent yet. */
  target: BotMachineTarget | null;
  /** Live calls reach the home now. */
  live: boolean;
  /** One of the person's own computers that cannot be reached. Never true for a cloud home. */
  offline: boolean;
  /** A DAEX Cloud home whose computer is not connected here: read from the account, queue sends. */
  resting: boolean;
  /** The home's account machine key, when known (connected apps' "where"). */
  machineKey: string | null;
  /** A stable key for effects: changes only when the target or its liveness changes. */
  key: string;
};

const NO_HOME: BotHomeView = { kind: "none", label: "No home yet", target: null, live: false, offline: false, resting: false, machineKey: null, key: "none" };

function connectionFor(
  connections: readonly RemoteRuntimeConnectionStatus[],
  match: (connection: RemoteRuntimeConnectionStatus) => boolean,
): RemoteRuntimeConnectionStatus | null {
  // A connected one first: a stale saved copy of the same machine must not hide it.
  return connections.find((connection) => match(connection) && connectionOnline(connection))
    ?? connections.find(match)
    ?? null;
}

/** The view of one scout's home from this computer's identity and its connections. */
export function resolveBotHome(
  home: BotHome | null,
  context: { localDeviceId: string | null; connections: readonly RemoteRuntimeConnectionStatus[] },
): BotHomeView {
  if (!home) return NO_HOME;
  if (home.kind === "cloud") {
    const machineKey = home.machineKey?.trim() || null;
    const connection = machineKey
      ? connectionFor(context.connections, (entry) => sameMachineKey(entry.target.pairedMachine?.machineKey ?? null, machineKey))
      : null;
    const live = Boolean(connection && connectionOnline(connection));
    const machineId = live && connection ? connection.target.id : machineKey;
    const target: BotMachineTarget | null = machineId || home.instanceId
      ? { machineId: machineId ?? "", cloudInstanceId: home.instanceId ?? null }
      : null;
    return {
      kind: "cloud",
      label: BRAND.CLOUD_NAME,
      target: target && target.machineId ? target : null,
      live,
      offline: false,
      resting: !live,
      machineKey,
      key: `cloud:${machineKey ?? home.instanceId ?? "pending"}:${live ? "live" : "rest"}`,
    };
  }
  const deviceId = home.deviceId.trim();
  if (context.localDeviceId && deviceId === context.localDeviceId) {
    return { kind: "this", label: THIS_MACHINE_NAME, target: { machineId: THIS_MACHINE_ID }, live: true, offline: false, resting: false, machineKey: null, key: "this" };
  }
  const connection = connectionFor(context.connections, (entry) => entry.target.pairedMachine?.hostIdentity?.trim() === deviceId);
  const live = Boolean(connection && connectionOnline(connection));
  const name = connection?.target.name?.trim() || home.name;
  // This computer's id not read yet: a home that is no saved connection is
  // most likely this computer; say nothing until it is known.
  const pending = !context.localDeviceId && !connection;
  return {
    kind: "machine",
    label: name,
    target: connection ? { machineId: connection.target.id } : null,
    live,
    offline: !live && !pending,
    resting: false,
    machineKey: connection?.target.pairedMachine?.machineKey ?? null,
    key: `machine:${connection?.target.id ?? deviceId}:${live ? "live" : pending ? "pending" : "off"}`,
  };
}

/**
 * This computer's id as the last window read it: a scout that lives here opens
 * without waiting for the brain to say it again. The read still runs and corrects it.
 */
const LOCAL_DEVICE_ID_KEY = "ade.bots.localDeviceId.v1";

function lastLocalDeviceId(): string | null {
  try {
    return window.localStorage.getItem(LOCAL_DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

function keepLocalDeviceId(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(LOCAL_DEVICE_ID_KEY, id);
  } catch {
    // Storage full or off: the next window reads it from the brain.
  }
}

let localDeviceIdCache: string | null = null;
const localDeviceIdListeners = new Set<(id: string | null) => void>();
let localDeviceIdRead: Promise<void> | null = null;

/** This computer's sync device id, read once per window (null until it answers, or on the web client). */
export function useLocalDeviceId(): string | null {
  const [id, setId] = useState<string | null>(() => localDeviceIdCache ?? peekLocalSyncStatus()?.localDevice?.deviceId?.trim() ?? lastLocalDeviceId());
  useEffect(() => {
    if (localDeviceIdCache) {
      setId(localDeviceIdCache);
      return undefined;
    }
    localDeviceIdListeners.add(setId);
    if (!localDeviceIdRead && typeof window !== "undefined" && typeof window.ade?.sync?.getLocalStatus === "function") {
      localDeviceIdRead = readLocalSyncStatus().then(
        (status) => {
          // A machine too busy to answer names no device: the next page asks again.
          if (isDegradedSyncSnapshot(status)) {
            localDeviceIdRead = null;
            return;
          }
          localDeviceIdCache = status?.localDevice?.deviceId?.trim() || null;
          keepLocalDeviceId(localDeviceIdCache);
          for (const listener of localDeviceIdListeners) listener(localDeviceIdCache);
        },
        () => {
          localDeviceIdRead = null;
        },
      );
    }
    return () => {
      localDeviceIdListeners.delete(setId);
    };
  }, []);
  return id;
}

/**
 * Resolves any scout's home from one subscription to the window's shared
 * connection feed: the rail passes each row its answer, so 40 rows add no
 * subscription of their own.
 */
export function useBotHomeResolver(active = true): (bot: Pick<BotSummary, "home"> | null) => BotHomeView {
  const { snapshot } = useRemoteConnectionSnapshot(active);
  const localDeviceId = useLocalDeviceId();
  const connections = snapshot?.connections;
  return useCallback(
    (bot) => (bot ? resolveBotHome(bot.home, { localDeviceId, connections: connections ?? [] }) : NO_HOME),
    [connections, localDeviceId],
  );
}

/** One scout's home view; stable while its key holds. */
export function useBotHome(bot: Pick<BotSummary, "home"> | null, active = true): BotHomeView {
  const resolve = useBotHomeResolver(active);
  const view = resolve(bot);
  // Same key, same object: effects keyed on the view restart nothing.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the view's key and label
  return useMemo(() => view, [view.key, view.label, view.machineKey]);
}
