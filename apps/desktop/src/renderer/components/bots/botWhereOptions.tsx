import React, { useMemo } from "react";
import { Cloud, Desktop, Laptop } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import type { BotHome } from "../../../shared/types/bots";
import type { OpenProjectBinding } from "../../../shared/types";
import { machineScopePin } from "../../../shared/machineScope";
import { isWebClientMode } from "../../lib/webClientMode";
import { peekLocalSyncStatus } from "../../lib/localSyncStatusReader";
import { connectionOnline } from "../../state/laneMachineRouting";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { useLocalDeviceId } from "./botHome";

/**
 * The places a scout can live, as the new-scout sheet and the Move sheet list
 * them: this computer (desktop only), the person's other computers that are
 * connected now (a cloud lane's computer is not one of them), and DAEX Cloud.
 */
export type BotWhereOption = {
  /** `this`, `machine:<deviceId>` or `cloud`. */
  id: string;
  label: string;
  detail: string | null;
  icon: React.ReactNode;
  home: () => BotHome;
  /** Where its models are read before it exists: that computer's machine pin, or DAEX Cloud's list. */
  models: { kind: "cloud" } | { kind: "machine"; pin: OpenProjectBinding };
};

/** The option id a home is listed under (`useBotWhereOptions`). */
export function botWhereIdOf(home: BotHome | null, localDeviceId: string | null): string | null {
  if (!home) return null;
  if (home.kind === "cloud") return "cloud";
  const deviceId = home.deviceId.trim();
  return localDeviceId && deviceId === localDeviceId ? "this" : `machine:${deviceId}`;
}

export function useBotWhereOptions(): { options: BotWhereOption[]; localDeviceId: string | null; web: boolean } {
  const web = isWebClientMode();
  const localDeviceId = useLocalDeviceId();
  const { snapshot } = useRemoteConnectionSnapshot(true);
  const cloudIndex = useAdeCloudLaneComputers();
  const options = useMemo<BotWhereOption[]>(() => {
    const now = () => new Date().toISOString();
    const out: BotWhereOption[] = [];
    if (!web && localDeviceId) {
      const local = peekLocalSyncStatus()?.localDevice;
      out.push({
        id: "this",
        label: "This computer",
        detail: local?.name ?? null,
        icon: <Laptop size={15} />,
        home: () => ({ kind: "machine", deviceId: localDeviceId, name: local?.name || "This computer", hostname: local?.lastHost ?? null, chosenAt: now() }),
        models: { kind: "machine", pin: machineScopePin({ kind: "this", name: local?.name || "This computer" }) },
      });
    }
    for (const connection of snapshot?.connections ?? []) {
      const deviceId = connection.target.pairedMachine?.hostIdentity?.trim();
      if (!deviceId || deviceId === localDeviceId || !connectionOnline(connection)) continue;
      if (isAdeCloudComputer({ hostname: connection.target.hostname, machineKey: connection.target.pairedMachine?.machineKey ?? null, targetId: connection.target.id }, cloudIndex)) continue;
      if (out.some((option) => option.id === `machine:${deviceId}`)) continue;
      out.push({
        id: `machine:${deviceId}`,
        label: connection.target.name,
        detail: null,
        icon: <Desktop size={15} />,
        home: () => ({ kind: "machine", deviceId, name: connection.target.name, hostname: connection.target.hostname, chosenAt: now() }),
        models: {
          kind: "machine",
          pin: machineScopePin({ kind: "remote", targetId: connection.target.id, name: connection.target.name, hostname: connection.target.hostname ?? null }),
        },
      });
    }
    out.push({
      id: "cloud",
      label: BRAND.CLOUD_NAME,
      detail: "Works while your computers are off",
      icon: <Cloud size={15} />,
      home: () => ({ kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: now() }),
      models: { kind: "cloud" },
    });
    return out;
  }, [cloudIndex, localDeviceId, snapshot?.connections, web]);
  return { options, localDeviceId, web };
}
