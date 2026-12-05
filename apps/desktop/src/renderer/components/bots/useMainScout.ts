import { useMemo } from "react";
import type { BotId, BotProjectNote } from "../../../shared/types/bots";
import { useAppStore } from "../../state/appStore";
import { useProjectMainScout } from "../../state/botsStore";
import { useRemoteConnectionSnapshot } from "../../state/projectMachines";
import { originUrlForBinding } from "../lanes/laneMachines";
import { useLocalDeviceId } from "./botHome";

/** The open project as a scout's project note names it; null until it can be named. */
function useOpenProjectNote(): BotProjectNote {
  const origin = useAppStore((s) => originUrlForBinding(s.projectBinding));
  const name = useAppStore((s) => s.project?.displayName ?? "");
  const targetId = useAppStore((s) => (s.projectBinding?.kind === "remote" ? s.projectBinding.targetId : null));
  const thisDeviceId = useLocalDeviceId();
  // A project with no repository address is named by the computer it is on.
  const { snapshot } = useRemoteConnectionSnapshot(Boolean(targetId && !origin));
  const deviceId = targetId
    ? snapshot?.connections.find((connection) => connection.target.id === targetId)?.target.pairedMachine?.hostIdentity?.trim() || null
    : thisDeviceId;
  return useMemo(() => {
    if (origin) return { origin, name };
    return deviceId && name ? { origin: null, name, localDeviceId: deviceId } : null;
  }, [deviceId, name, origin]);
}

/** The open project's main scout: what the start switch shows beside Chat and CLI. */
export function useMainScout(): ReturnType<typeof useProjectMainScout> {
  return useProjectMainScout(useOpenProjectNote());
}

/** A scout's page, for callers that don't load the Scouts tab (`botPath` there). */
export function scoutRoute(botId: BotId): string {
  return `/bots/${encodeURIComponent(botId)}`;
}
