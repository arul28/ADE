import { useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import type { CtoNeed, OpenProjectBinding } from "../../../shared/types";
import { sameMachineKey } from "../../../shared/machineAddress";
import { rootAppStoreApi, useAppStore } from "../../state/appStore";
import { adeCloudLaneComputersNow } from "../../state/adeCloudLaneIndex";
import { claimSessionsLiveFirst, machineShowsConnected } from "../../state/cloudRestingRows";
import { useActiveRepositoryCopies } from "../../state/repositoryScope";
import { showToast } from "../app/toast/toastStore";
import { openCtoChat } from "./ctoNavigation";

/**
 * The pin of the machine list that shows this chat while its cloud computer
 * sleeps (`claimSessionsLiveFirst`, as Work routes it). Read when the row is
 * opened, so the page does not render again with every machine list read.
 */
function restingPinFor(sessionId: string): OpenProjectBinding | null {
  const cloudLaneComputers = adeCloudLaneComputersNow();
  const listed = Object.values(rootAppStoreApi.getState().crossMachineLanesByMachineId ?? {})
    .filter((entry) => entry.binding && machineShowsConnected(entry, cloudLaneComputers));
  return claimSessionsLiveFirst(listed).find(({ session }) => session.id === sessionId)?.entry.binding ?? null;
}

/**
 * Opening a "Waiting on you" row. A need's chat runs on the CTO's home
 * (`ctoPin`) unless the need names another machine (`need.machine`, a chat
 * the CTO started there). Then it opens with that machine's pin, from the
 * open repository's copies. A DAEX Cloud lane computer that sleeps opens by
 * the pin of the list that shows its saved chat (as the Work page does), so
 * reading it never wakes the computer. When the machine is offline or not
 * connected here, a toast says so and nothing opens on the wrong machine.
 */
export function useCtoNeedOpener(args: {
  needs: readonly CtoNeed[];
  ctoPin: OpenProjectBinding | null;
  pinTargetsTab: boolean;
  active: boolean;
}): { open: (need: CtoNeed) => void; machineName: (need: CtoNeed) => string | null } {
  const { needs, ctoPin, pinTargetsTab, active } = args;
  const navigate = useNavigate();
  // The copy list is read only while some need names another machine.
  const copies = useActiveRepositoryCopies(active && needs.some((need) => need.machine?.id));
  const tabKey = useAppStore((state) => state.projectBinding?.key ?? null);

  const copyFor = useCallback(
    (need: CtoNeed) => (need.machine?.id ? copies.find((copy) => sameMachineKey(copy.machineKey, need.machine?.id)) ?? null : null),
    [copies],
  );

  const machineName = useCallback((need: CtoNeed): string | null => {
    if (!need.machine?.id) return null;
    return copyFor(need)?.machineName || need.machine.name || "another machine";
  }, [copyFor]);

  const open = useCallback((need: CtoNeed) => {
    if (!need.machine?.id) {
      openCtoChat(navigate, need.childSessionId, need.laneId, ctoPin, pinTargetsTab);
      return;
    }
    const copy = copyFor(need);
    const pin = (copy?.online ? copy.address : null) ?? restingPinFor(need.childSessionId);
    if (!pin) {
      const name = copy?.machineName || need.machine.name || "That machine";
      showToast({
        id: `cto-need-unreachable:${need.childSessionId}`,
        tone: "error",
        title: "Couldn't open the chat",
        message: copy ? `${name} is offline.` : `${name} isn't connected to this computer.`,
        // The person fixes it: the machine must be online.
        report: false,
      });
      return;
    }
    openCtoChat(navigate, need.childSessionId, need.laneId, pin, pin.key === tabKey);
  }, [copyFor, ctoPin, navigate, pinTargetsTab, tabKey]);

  return useMemo(() => ({ open, machineName }), [machineName, open]);
}
