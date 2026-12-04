import { useCallback, useEffect, useRef, useState } from "react";
import {
  peerToRuntimeDeviceState,
  type SyncDeviceRuntimeState,
  type SyncRoleSnapshot,
} from "../../../shared/types";
import { showToast } from "../app/toast/toastStore";
import { plainErrorText } from "../../lib/plainError";
import { isDegradedSyncSnapshot, readLocalSyncStatus } from "../../lib/localSyncStatusReader";
import { useDocumentVisible } from "../../lib/useDocumentVisible";
import { BRAND } from "../../../shared/brand";

export type SyncConnections = ReturnType<typeof useSyncConnections>;

/** Display name for a machine snapshot, preferring its per-runtime name. */
function machineDisplayName(status: SyncRoleSnapshot | null): string {
  if (!status) return "This computer";
  return status.runtimeName?.trim() || status.localDevice.name || "This computer";
}

function isRemoteBinding(
  localStatus: SyncRoleSnapshot | null,
  routedStatus: SyncRoleSnapshot | null,
): boolean {
  return Boolean(
    localStatus
      && routedStatus
      && localStatus.localDevice.deviceId !== routedStatus.localDevice.deviceId,
  );
}

function errorMessage(error: unknown, fallback = `${BRAND.NAME} couldn't read the sync status.`): string {
  return plainErrorText(error, fallback);
}

export function useSyncConnections() {
  // `status` is always the LOCAL physical machine (via getLocalStatus) so the
  // This-Mac card, pairing code, and its device tabs describe the Mac the user
  // is sitting at — never the machine a remote-bound project routes to.
  const [status, setStatus] = useState<SyncRoleSnapshot | null>(null);
  // The binding-routed snapshot; only used to detect remote binding and name
  // the machine this window is currently working on.
  const [routedStatus, setRoutedStatus] = useState<SyncRoleSnapshot | null>(null);
  const [routedDevices, setRoutedDevices] = useState<SyncDeviceRuntimeState[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshGeneration = useRef(0);

  // `force` bypasses the local-status backoff window for reads a person asked
  // for (Try again, or the read that follows a device mutation).
  const refresh = useCallback(async (options?: { force?: boolean }) => {
    const generation = ++refreshGeneration.current;
    // Settle each read independently. The local snapshot is authoritative for
    // the This-Mac card; the routed status/devices are best-effort context
    // (remote-binding detection + the working machine's name). A remote-bound
    // window whose routed runtime is offline must still render the physical Mac,
    // so a routed failure never clears the local snapshot or surfaces an error.
    const [routedResult, localResult, devicesResult] = await Promise.all([
      window.ade.sync.getStatus().then(
        // A synthesized snapshot is not a reading of the routed machine.
        (routed) => ({ status: isDegradedSyncSnapshot(routed) ? null : routed }),
        () => ({ status: null }),
      ),
      // Shared reader: coalesces with every other subscriber's read of the
      // same broadcast and backs off while the local runtime is unhealthy.
      readLocalSyncStatus({ force: options?.force === true }).then(
        (localStatus) => ({ status: localStatus, error: null }),
        (localError: unknown) => ({ status: null, error: localError }),
      ),
      window.ade.sync.listDevices().then(
        (list) => ({ devices: list }),
        () => ({ devices: null }),
      ),
    ]);
    if (generation !== refreshGeneration.current) return;
    // Keep the last known routed context on failure rather than flickering it
    // away during a transient outage.
    if (routedResult.status !== null) setRoutedStatus(routedResult.status);
    if (devicesResult.devices !== null) setRoutedDevices(devicesResult.devices);
    if (!localResult.status) {
      // A routed status may describe another machine. Never substitute it for
      // an unavailable local snapshot or expose its device mutations as local.
      setStatus(null);
      setError(errorMessage(localResult.error));
      return;
    }
    setStatus(localResult.status);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // Opening Connections is user intent: issue a real read even if an
        // earlier degraded read left the shared reader inside its backoff
        // window. The broadcast- and interval-driven refreshes below stay
        // unforced so a sick runtime is still only polled at the backoff rate.
        await refresh({ force: true });
      } catch (refreshError) {
        if (!cancelled) setError(errorMessage(refreshError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    const dispose = window.ade.sync.onEvent((event) => {
      if (event.type !== "sync-status" || cancelled) return;
      void refresh().catch(() => {});
    });
    const refreshOnFocus = () => {
      if (!cancelled) void refresh().catch(() => {});
    };
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      cancelled = true;
      refreshGeneration.current += 1;
      window.removeEventListener("focus", refreshOnFocus);
      dispose();
    };
  }, [refresh]);

  const documentVisible = useDocumentVisible();
  const hasVisibleHydratedRef = useRef(false);
  useEffect(() => {
    if (!documentVisible) {
      hasVisibleHydratedRef.current = true;
      return;
    }
    if (hasVisibleHydratedRef.current) {
      void refresh().catch(() => {});
    }
    hasVisibleHydratedRef.current = true;
    const interval = window.setInterval(() => {
      void refresh().catch(() => {});
    }, 5_000);
    return () => window.clearInterval(interval);
  }, [documentVisible, refresh]);

  // When remote-bound, routed listDevices() describes that remote machine.
  // Derive this computer's connected devices from the local snapshot's live peers;
  // offline-but-paired rows are not available until a local-scoped IPC exists.
  const isRemoteBound = isRemoteBinding(status, routedStatus);
  const boundMachineName = isRemoteBound ? machineDisplayName(routedStatus) : null;
  const localMachineName = machineDisplayName(status);
  const devices = !status
    ? []
    : isRemoteBound
      ? status.connectedPeers.map((peer) => peerToRuntimeDeviceState(peer))
      : routedDevices;

  const runAction = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      await refresh({ force: true });
    } catch (actionError) {
      showToast({ tone: "error", title: "That did not work", message: errorMessage(actionError, `${BRAND.NAME} couldn't reach that computer's sync service.`) });
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  // Throwing setter for the inline PIN editor so it can surface errors next to
  // the control. Returns the authoritative snapshot rather than re-fetching.
  const setPinValue = useCallback(async (pin: string) => {
    const nextStatus = await window.ade.sync.setPin(pin);
    setStatus(nextStatus);
  }, []);

  const generatePin = useCallback(() => runAction(async () => {
    await window.ade.sync.generatePin();
    showToast({ tone: "success", title: "Pairing code generated" });
  }), [runAction]);

  const clearPin = useCallback(() => runAction(async () => {
    await window.ade.sync.clearPin();
    showToast({ tone: "success", title: "Pairing code removed", message: "New devices can no longer connect." });
  }), [runAction]);

  const saveRuntimeName = useCallback((name: string) => runAction(async () => {
    const trimmed = name.trim();
    if (trimmed) {
      await window.ade.sync.setRuntimeName(trimmed);
      showToast({ tone: "success", title: "Machine name updated" });
    } else {
      await window.ade.sync.clearRuntimeName();
      showToast({ tone: "success", title: "Machine name cleared" });
    }
  }), [runAction]);

  const forgetDevice = useCallback((device: SyncDeviceRuntimeState) => runAction(async () => {
    await window.ade.sync.forgetDevice(device.deviceId);
    showToast({ tone: "success", title: device.connectionState === "connected" ? "Device revoked" : "Device removed" });
  }), [runAction]);

  const retryInitialLoad = useCallback(() => {
    setLoading(true);
    setError(null);
    void refresh({ force: true })
      .catch((refreshError) => setError(errorMessage(refreshError)))
      .finally(() => setLoading(false));
  }, [refresh]);

  return {
    status,
    /**
     * The window's project's own sync status (the routed read). `status` above
     * describes the machine, which can host while this project follows another
     * machine, so whether the project follows is read from here. Null until the
     * first read answers.
     */
    projectStatus: routedStatus,
    devices,
    loading,
    busy,
    error,
    /** True when this window's project is bound to a different (remote) machine. */
    isRemoteBound,
    /** Name of the machine this window is currently working on, when remote-bound. */
    boundMachineName,
    /** Display name of this physical Mac (from the local snapshot). */
    localMachineName,
    /** Whether device/pairing mutations are known to land on this computer. */
    canManageDevices: status !== null && !isRemoteBound,
    setPinValue,
    generatePin,
    clearPin,
    saveRuntimeName,
    forgetDevice,
    retryInitialLoad,
    /** One-shot re-read of the snapshots, without the initial-load spinner. */
    refresh,
  };
}
