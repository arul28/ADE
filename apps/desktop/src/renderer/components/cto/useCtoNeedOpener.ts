import { useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import type { CtoNeed, OpenProjectBinding } from "../../../shared/types";
import { sameMachineKey } from "../../../shared/machineAddress";
import { useAppStore } from "../../state/appStore";
import { useActiveRepositoryCopies } from "../../state/repositoryScope";
import { showToast } from "../app/toast/toastStore";
import { openCtoChat } from "./ctoNavigation";

/**
 * Opening a "Waiting on you" row. A need's chat runs on the CTO's home
 * (`ctoPin`) unless the need names another machine (`need.machine`, a chat
 * the CTO started there). Then it opens with that machine's pin, from the
 * open repository's copies; when that machine is offline or not connected
 * here, a toast says so and nothing opens on the wrong machine.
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
    const pin = copy?.online ? copy.address : null;
    if (!pin) {
      const name = copy?.machineName || need.machine.name || "That machine";
      showToast({
        id: `cto-need-unreachable:${need.childSessionId}`,
        tone: "warning",
        title: "Couldn't open the chat",
        message: copy ? `${name} is offline.` : `${name} isn't connected to this computer.`,
      });
      return;
    }
    openCtoChat(navigate, need.childSessionId, need.laneId, pin, pin.key === tabKey);
  }, [copyFor, ctoPin, navigate, pinTargetsTab, tabKey]);

  return useMemo(() => ({ open, machineName }), [machineName, open]);
}
