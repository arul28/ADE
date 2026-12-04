import { useEffect } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { desktopSeatKind } from "../../../shared/types/macDesktop";
import { dismissToast, showToast } from "../app/toast/toastStore";
import { macDesktopStatusKey, stopMacDesktopLane, useMacDesktopStatusEntry } from "../chat/macDesktopStatusStore";
import { plainErrorText } from "../../lib/plainError";

/** Each notice shown, with its watch on the screen it is about. */
const watches = new Map<string, () => void>();

function endNotice(id: string): void {
  watches.get(id)?.();
  watches.delete(id);
  dismissToast(id);
}

/**
 * The agent works on the person's own main Windows desktop, and the person
 * closed the tab that says so. A notice with Stop stays until that ends, also
 * while another lane is in front.
 */
export function useSharedDesktopNotice({ laneId, runtimePin, tabClosed, displayGone }: {
  laneId: string | null;
  runtimePin: OpenProjectBinding | null;
  tabClosed: boolean;
  displayGone: boolean;
}): void {
  const key = laneId ? macDesktopStatusKey(laneId, runtimePin) : null;
  const status = useMacDesktopStatusEntry(key)?.status ?? null;
  const inUse = Boolean(status?.display) && !displayGone && status != null && desktopSeatKind(status) === "windows-shared";
  useEffect(() => {
    if (!key || !laneId) return;
    const id = `shared-desktop:${key}`;
    if (!tabClosed || !inUse) {
      endNotice(id);
      return;
    }
    // Not this hook's own watch: that one follows the lane in front.
    if (!watches.has(id)) {
      watches.set(id, window.ade?.macDesktop?.onEvent?.((event) => {
        if (event.type === "display-destroyed" && event.laneId === laneId) endNotice(id);
      }, runtimePin) ?? (() => {}));
    }
    showToast({
      id,
      tone: "warning",
      title: "The agent can still use your main Windows desktop",
      durationMs: 0,
      actions: [{
        label: "Stop",
        onClick: () => {
          void stopMacDesktopLane({ laneId, runtimePin }).catch((error: unknown) => showToast({
            tone: "error",
            title: "The agent's access did not stop",
            message: plainErrorText(error, "Open the Windows Desktop tool and press Stop."),
          }));
        },
      }],
    });
    // `key` stands for the lane and its machine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inUse, key, tabClosed]);
}
