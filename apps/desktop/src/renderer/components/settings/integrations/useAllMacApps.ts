/**
 * Multi-Mac native app state across every Mac on the person's DAEX account
 * (This Mac when running on macOS + every paired remote Mac, even when viewed
 * from Windows, Linux, or another Mac).
 *
 * - Local Mac reads `window.ade.macApps.listStatuses()` directly.
 * - Remote Macs route through their machine pin (`routedPageFor(scope, "mac_apps")`).
 * - Offline Macs keep their last known read (read-only) with an offline reason.
 * - Older Macs lacking `mac_apps` on the machine route report `needsUpdate`.
 * - Remote-Mac reads are stored in an account-owned cache registered with
 *   `registerAccountOwnedCache`, so sign-out or account switches drop them cleanly.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { MacAppId, MacAppSettings, MacAppStatus } from "../../../../shared/types/macAppsIntegration";
import type { WhereMachineOption } from "../../../../shared/whereScope";
import { BRAND } from "../../../../shared/brand";
import { isWebClientMode } from "../../../lib/webClientMode";
import { ipcErrorMessage } from "../../../lib/format";
import { withMachineTimeout } from "../../../state/projectMachines";
import { accountReadStamp } from "../../../state/accountScopedStorage";
import {
  deleteAccountOwnedKeys,
  isReadStillOwned,
  registerAccountOwnedCache,
  useAccountOwnedDropEpoch,
} from "../../../state/accountOwnedCaches";
import { useThisMachineKey } from "../../../state/useRepositoryCopies";
import { showToast } from "../../app/toast/toastStore";
import { useAutoUpdateSnapshot } from "../../app/useAutoUpdateSnapshot";
import { useSettingsMachines } from "../machines/settingsMachinesContext";
import { useMachineFacts } from "../machines/machineFacts";
import { machineRouteNeedsUpdate, routedPageFor, settingsMachinePageFor } from "../SettingsMachinesNav";

export type MacHostEntry = {
  machineId: string;
  name: string;
  colorKey: string;
  isThisMachine: boolean;
  online: boolean;
  pin: OpenProjectBinding | null;
  phase: "loading" | "ready" | "offline" | "needs_update" | "unsupported" | "error";
  statuses: MacAppStatus[];
  error: string | null;
};

export type AllMacAppsState = {
  /** Every Mac on the account: This Mac first, then online remote Macs, then offline Macs. */
  hosts: MacHostEntry[];
  /** True when the account has at least one Mac (even when viewing from Windows/Linux/web). */
  hasAnyMac: boolean;
  reload: () => void;
  update: (machineId: string, id: MacAppId, patch: Partial<MacAppSettings>) => Promise<MacAppStatus | null>;
};

const macStatusesCache = new Map<string, MacAppStatus[]>();
registerAccountOwnedCache("allMacAppsStatuses", () => {
  deleteAccountOwnedKeys(macStatusesCache);
});

export function useAllMacApps(accountMachines: readonly WhereMachineOption[] = []): AllMacAppsState {
  const isWeb = isWebClientMode();
  const thisMachineKey = useThisMachineKey(!isWeb);
  const { machines, machineNames } = useSettingsMachines();
  const updateSnapshot = useAutoUpdateSnapshot();
  const facts = useMachineFacts(machines, updateSnapshot.currentVersion || null, !isWeb);
  const dropEpoch = useAccountOwnedDropEpoch();
  const [tick, setTick] = useState(0);
  const [reads, setReads] = useState<Record<string, { phase: MacHostEntry["phase"]; statuses: MacAppStatus[]; error: string | null }>>({});

  const macDescriptors = useMemo(() => {
    const list: Array<{
      machineId: string;
      name: string;
      colorKey: string;
      isThisMachine: boolean;
      online: boolean;
      pin: OpenProjectBinding | null;
      needsUpdate: boolean;
      cacheKey: string;
    }> = [];
    const seenIds = new Set<string>();
    const seenDeviceIds = new Set<string>();
    const seenAccountKeys = new Set<string>();

    for (const machine of machines) {
      const fact = facts.get(machine.machineId);
      if (fact?.platform !== "mac") continue;
      seenIds.add(machine.machineId);
      if (machine.deviceId) seenDeviceIds.add(machine.deviceId);
      if (machine.isThisMachine && thisMachineKey) seenAccountKeys.add(thisMachineKey);
      const page = settingsMachinePageFor(machine);
      const routed = machine.isThisMachine ? null : routedPageFor(page, "mac_apps");
      const needsUpdate = !machine.isThisMachine && machineRouteNeedsUpdate(page, "mac_apps");
      const pin = machine.isThisMachine ? null : (routed?.pin ?? null);
      const name = machineNames.get(machine.machineId) ?? machine.machineName;
      list.push({
        machineId: machine.machineId,
        name,
        colorKey: fact?.colorKey ?? machine.machineId,
        isThisMachine: machine.isThisMachine,
        online: machine.isThisMachine ? true : page.online,
        pin,
        needsUpdate,
        cacheKey: pin?.key ?? `local:${machine.machineId}`,
      });
    }

    // Include Macs from the account directory (important on hosted web where
    // `useMachineFacts` has no local connection snapshot, and for offline Macs).
    // Deduplicate against local + paired Macs by account machineKey AND deviceId.
    for (const m of accountMachines) {
      if (m.platform !== "mac") continue;
      if (seenIds.has(m.key) || seenAccountKeys.has(m.key)) continue;
      if (m.deviceId && seenDeviceIds.has(m.deviceId)) continue;
      seenAccountKeys.add(m.key);
      if (m.deviceId) seenDeviceIds.add(m.deviceId);
      list.push({
        machineId: m.key,
        name: m.name,
        colorKey: m.key,
        isThisMachine: false,
        online: false,
        pin: null,
        needsUpdate: false,
        cacheKey: `account:${m.key}`,
      });
    }

    list.sort((a, b) => {
      if (a.isThisMachine !== b.isThisMachine) return a.isThisMachine ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [accountMachines, facts, machineNames, machines, thisMachineKey]);

  const descriptorsKey = useMemo(
    () => macDescriptors.map((d) => `${d.machineId}:${d.online ? "1" : "0"}:${d.needsUpdate ? "u" : ""}:${d.pin?.key ?? "local"}`).join("|"),
    [macDescriptors],
  );

  useEffect(() => {
    let cancelled = false;
    const api = window.ade?.macApps;
    const stamp = accountReadStamp();
    const initialReads: Record<string, { phase: MacHostEntry["phase"]; statuses: MacAppStatus[]; error: string | null }> = {};
    const toFetch: typeof macDescriptors = [];

    for (const desc of macDescriptors) {
      const cached = macStatusesCache.get(desc.cacheKey) ?? [];
      if (isWeb || typeof api?.listStatuses !== "function") {
        initialReads[desc.machineId] = { phase: "unsupported", statuses: cached, error: null };
      } else if (!desc.isThisMachine && !desc.online) {
        initialReads[desc.machineId] = { phase: "offline", statuses: cached, error: null };
      } else if (desc.needsUpdate) {
        initialReads[desc.machineId] = {
          phase: "needs_update",
          statuses: [],
          error: `Update ${BRAND.NAME} on ${desc.name} to manage Mac apps from here.`,
        };
      } else if (!desc.isThisMachine && !desc.pin) {
        initialReads[desc.machineId] = { phase: "offline", statuses: cached, error: null };
      } else {
        initialReads[desc.machineId] = cached.length > 0
          ? { phase: "ready", statuses: cached, error: null }
          : { phase: "loading", statuses: [], error: null };
        toFetch.push(desc);
      }
    }

    if (Object.keys(initialReads).length > 0) {
      setReads((prev) => ({ ...prev, ...initialReads }));
    }

    for (const desc of toFetch) {
      const call = desc.isThisMachine
        ? api!.listStatuses()
        : withMachineTimeout(api!.listStatuses(desc.pin), desc.name);

      void call.then(
        (statuses) => {
          if (cancelled || !isReadStillOwned(desc.cacheKey, stamp)) return;
          macStatusesCache.set(desc.cacheKey, statuses);
          setReads((prev) => ({
            ...prev,
            [desc.machineId]: { phase: "ready", statuses, error: null },
          }));
        },
        (failure: unknown) => {
          if (cancelled || !isReadStillOwned(desc.cacheKey, stamp)) return;
          setReads((prev) => ({
            ...prev,
            [desc.machineId]: {
              phase: "error",
              statuses: macStatusesCache.get(desc.cacheKey) ?? [],
              error: ipcErrorMessage(failure) || `Couldn't read Mac apps on ${desc.name}.`,
            },
          }));
        },
      );
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [descriptorsKey, dropEpoch, isWeb, tick]);

  const hosts = useMemo<MacHostEntry[]>(() => {
    return macDescriptors.map((desc) => {
      const read = reads[desc.machineId];
      return {
        machineId: desc.machineId,
        name: desc.name,
        colorKey: desc.colorKey,
        isThisMachine: desc.isThisMachine,
        online: desc.online,
        pin: desc.pin,
        phase: read?.phase ?? "loading",
        statuses: read?.statuses ?? [],
        error: read?.error ?? null,
      };
    });
  }, [macDescriptors, reads]);

  const reload = useCallback(() => {
    setTick((n) => n + 1);
  }, []);

  const update = useCallback(async (machineId: string, id: MacAppId, patch: Partial<MacAppSettings>): Promise<MacAppStatus | null> => {
    const api = window.ade?.macApps;
    const desc = macDescriptors.find((d) => d.machineId === machineId);
    if (!api || !desc) return null;
    if (!desc.isThisMachine && (!desc.online || !desc.pin)) return null;
    try {
      const next = desc.isThisMachine
        ? await api.setSettings(id, patch)
        : await withMachineTimeout(api.setSettings(id, patch, desc.pin), desc.name);
      setReads((prev) => {
        const current = prev[machineId];
        const nextStatuses = (current?.statuses ?? []).map((s) => (s.id === id ? next : s));
        macStatusesCache.set(desc.cacheKey, nextStatuses);
        return {
          ...prev,
          [machineId]: {
            phase: "ready",
            statuses: nextStatuses,
            error: null,
          },
        };
      });
      return next;
    } catch (failure) {
      const message = ipcErrorMessage(failure) || `Couldn't update ${desc.name}.`;
      showToast({ tone: "error", title: `Couldn't update ${desc.name}`, message });
      setReads((prev) => ({
        ...prev,
        [machineId]: {
          phase: prev[machineId]?.phase ?? "error",
          statuses: prev[machineId]?.statuses ?? [],
          error: message,
        },
      }));
      return null;
    }
  }, [macDescriptors]);

  return {
    hosts,
    hasAnyMac: hosts.length > 0,
    reload,
    update,
  };
}
