import { useMemo } from "react";
import type { BotId, BotProjectNote } from "../../../shared/types/bots";
import { useAppStore } from "../../state/appStore";
import { useProjectMainScout } from "../../state/botsStore";
import { originUrlForBinding } from "../lanes/laneMachines";
import { useLocalDeviceId } from "./botHome";

/** The open project as a scout's project note names it; null until it can be named. */
function useOpenProjectNote(): BotProjectNote {
  const origin = useAppStore((s) => originUrlForBinding(s.projectBinding));
  const name = useAppStore((s) => s.project?.displayName ?? "");
  const onThisComputer = useAppStore((s) => s.projectBinding?.kind !== "remote");
  const localDeviceId = useLocalDeviceId();
  return useMemo(() => {
    if (origin) return { origin, name };
    return onThisComputer && localDeviceId && name ? { origin: null, name, localDeviceId } : null;
  }, [localDeviceId, name, onThisComputer, origin]);
}

/** The open project's main scout: what its sidebar shows at the bottom left. */
export function useMainScout(): ReturnType<typeof useProjectMainScout> {
  return useProjectMainScout(useOpenProjectNote());
}

/** A scout's page, for callers that don't load the Scouts tab (`botPath` there). */
export function scoutRoute(botId: BotId): string {
  return `/bots/${encodeURIComponent(botId)}`;
}
