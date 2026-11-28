import { useEffect } from "react";
import { dialogBus, type DialogBusEvent } from "./dialogBus";
import { useProjectPageShown } from "../components/app/projectPageShown";

export type UseDialogBusHandlers = {
  onOpen?: (props?: Record<string, unknown>) => void;
  onClose?: () => void;
};

// Subscribe a dialog-hosting page to the dialog bus. Shared actions dispatch
// `dialogBus.open("lanes.create")` etc; the page that owns the dialog state
// listens with this hook and flips its local open flag. A project page kept
// mounted behind another project does not listen while it is parked, so only
// the page on screen answers; outside a project page it always listens.
export function useDialogBus(id: string, handlers: UseDialogBusHandlers): void {
  const { onOpen, onClose } = handlers;
  const pageShown = useProjectPageShown();
  useEffect(() => {
    if (!pageShown) return undefined;
    const unsubscribe = dialogBus.subscribe(id, (event: DialogBusEvent) => {
      if (event.type === "open") {
        onOpen?.(event.props);
      } else {
        onClose?.();
      }
    });
    return unsubscribe;
  }, [id, onOpen, onClose, pageShown]);
}
