import { useCallback, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowSquareOut, DotsThree, Eject, Play } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import { isAdeOwnedLaneDevice } from "../../../shared/types/iosSimulator";
import { showToast } from "../app/toast/toastStore";
import { Button } from "../ui/Button";
import { MENU_CONTENT_CLASS, MENU_ITEM_CLASS, MENU_LABEL_CLASS, MENU_SEPARATOR_CLASS } from "../ui/paneMenuTokens";
import { DangerConfirmMenuItem } from "../ui/DangerConfirmMenuItem";
import { MenuSettingsFooter } from "../ui/MenuSettingsFooter";
import { confirmAppleDeviceRelease } from "./appleReleaseConfirm";
import type { AppleLaneDeviceCard } from "./useAppleLaneDeviceCard";
import { useDeviceMachinePin } from "./useDeviceMachinePin";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/**
 * The Apple Development card's action menu.
 *
 * The picker card used to have exactly one thing to say about a device — its
 * name and its power state — and exactly one gesture, "open the pane". That
 * left the two questions the owner actually arrives with unanswered on the
 * card: boot it, or hand it back. The claim is invisible until you open the
 * pane, and the pane's "Choose another device" reads as switching, not
 * releasing.
 *
 * So the card grows a menu. It is the lane's device and nothing else:
 *
 * - **Boot** (or, while it is already up, **Open in Apple Development**) — the
 *   one click that turns the device on, then shows it.
 * - **Release device** — the lane gives up the claim. A simulator the user
 *   attached stays installed with everything on it; while a session is live
 *   it confirms inline first (releasing ends that session). A device ADE MADE
 *   would be deleted by the cleanup pass a few minutes later, so releasing one
 *   always opens `confirmAppleDeviceRelease`, which says so and offers to
 *   keep it as a free simulator instead.
 * - **Delete device…** — only ever offered for a device ADE MADE. It is the one
 *   action that frees disk and destroys data, so it lives behind the same
 *   two-step inline confirmation the device picker uses. An attached simulator
 *   never gets the row at all (ADE only detaches what it did not create).
 *
 * Release and delete carry `ignoreOwnership: true`, the Work pane's standing
 * rule: the pane is lane-scoped and acts for whoever is here, so it must not
 * impersonate the chat session that happens to own the device right now. Boot
 * has no such field to set — it takes the lane, not an owner.
 */
export function AppleToolCardMenu({
  device,
  laneId,
  chatSessionId,
  runtimePin: hostPin,
  onOpenTool,
  onMutated,
}: {
  device: AppleLaneDeviceCard;
  laneId: string;
  chatSessionId: string | null;
  runtimePin: OpenProjectBinding | null;
  /** Open the Apple Development pane, after a boot or from "Open". */
  onOpenTool: () => void;
  /** A mutation succeeded: the card should re-read (the web client gets no events). */
  onMutated: () => void;
}) {
  // The lane's machine, the tab's copy included (`useDeviceMachinePin`).
  const runtimePin = useDeviceMachinePin(hostPin);
  const [pending, setPending] = useState(false);
  const [confirmingRelease, setConfirmingRelease] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // `starting` counts as "already coming up": offering Boot mid-boot would
  // queue a second start. The one useful action then is to watch it.
  const comingUp = device.state !== "off";
  const isAdeDevice = isAdeOwnedLaneDevice(device.origin);

  const run = useCallback((action: string, task: (pin: OpenProjectBinding) => Promise<unknown>, after?: () => void) => {
    if (pending || !runtimePin) return;
    setPending(true);
    // `Promise.resolve(pin).then(task)` rather than `task(pin)`: a namespace that
    // throws SYNCHRONOUSLY would escape the chain and leave `pending` stuck
    // true, disabling the trigger for the card's lifetime.
    void Promise.resolve(runtimePin)
      .then(task)
      .then(() => {
        onMutated();
        after?.();
      })
      .catch((error: unknown) => {
        showToast({
          title: `${action} failed`,
          message: plainErrorText(error, `${BRAND.NAME} couldn't finish that.`),
          tone: "error",
        });
      })
      .finally(() => setPending(false));
  }, [onMutated, pending, runtimePin]);

  const boot = useCallback(() => {
    run(
      "Boot device",
      (pin) => window.ade.iosSimulator.deviceStart({ laneId, chatSessionId, udid: device.udid }, pin),
      onOpenTool,
    );
  }, [chatSessionId, device.udid, laneId, onOpenTool, run]);

  const release = useCallback(() => {
    void confirmAppleDeviceRelease({ name: device.name, origin: device.origin, endsSession: comingUp }).then((choice) => {
      if (!choice) return;
      run("Release device", (pin) => window.ade.iosSimulator.deviceDetach({
        laneId,
        udid: device.udid,
        chatSessionId,
        ignoreOwnership: true,
        ...(choice.keep ? { keep: true } : {}),
      }, pin));
    });
  }, [chatSessionId, comingUp, device.name, device.origin, device.udid, laneId, run]);

  const remove = useCallback(() => {
    run("Delete device", (pin) => window.ade.iosSimulator.deviceDelete({
      laneId,
      udid: device.udid,
      chatSessionId,
      ignoreOwnership: true,
    }, pin));
  }, [chatSessionId, device.udid, laneId, run]);

  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (!open) {
          setConfirmingRelease(false);
          setConfirmingDelete(false);
        }
      }}
    >
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          aria-label={`Manage ${device.name}`}
          data-apple-tool-card-menu={device.udid}
          className="h-6 w-6 shrink-0 p-0 text-muted-fg"
        >
          <DotsThree size={16} weight="bold" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={MENU_CONTENT_CLASS} side="bottom" align="end" sideOffset={6}>
          <div className={MENU_LABEL_CLASS}>{device.name}</div>
          {comingUp ? (
            <DropdownMenu.Item
              className={MENU_ITEM_CLASS}
              data-apple-tool-card-open={device.udid}
              onSelect={onOpenTool}
            >
              <ArrowSquareOut size={14} />
              Open in Apple Development
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item
              className={MENU_ITEM_CLASS}
              data-apple-tool-card-boot={device.udid}
              onSelect={boot}
            >
              <Play size={14} />
              Boot device
            </DropdownMenu.Item>
          )}
          {comingUp && !isAdeDevice ? (
            <DangerConfirmMenuItem
              danger={false}
              icon={Eject}
              confirming={confirmingRelease}
              idleLabel="Release device…"
              confirmLabel="End session and release"
              idleDataAttribute={{ name: "data-apple-tool-card-release", value: device.udid }}
              confirmDataAttribute={{ name: "data-apple-tool-card-release-confirm", value: device.udid }}
              onBeginConfirm={() => setConfirmingRelease(true)}
              onConfirm={release}
            />
          ) : (
            <DropdownMenu.Item
              className={MENU_ITEM_CLASS}
              data-apple-tool-card-release={device.udid}
              onSelect={release}
            >
              <Eject size={14} />
              {isAdeDevice ? "Release device…" : "Release device"}
            </DropdownMenu.Item>
          )}
          {isAdeDevice ? (
            <>
              <DropdownMenu.Separator className={MENU_SEPARATOR_CLASS} />
              <DangerConfirmMenuItem
                confirming={confirmingDelete}
                idleLabel="Delete device…"
                confirmLabel="Delete for good"
                idleDataAttribute={{ name: "data-apple-tool-card-delete", value: device.udid }}
                confirmDataAttribute={{ name: "data-apple-tool-card-delete-confirm", value: device.udid }}
                onBeginConfirm={() => setConfirmingDelete(true)}
                onConfirm={remove}
              />
            </>
          ) : null}
          <MenuSettingsFooter variant="dropdown" entryId="apple.auto-record" label="Device display & recording…" pin={runtimePin} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
