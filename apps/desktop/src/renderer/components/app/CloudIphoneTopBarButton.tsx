import { DeviceMobile } from "@phosphor-icons/react";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import {
  cloudPhoneIsUp,
  cloudPhoneMinutesLeft,
  useCloudPhoneBackgroundReads,
  useCloudPhoneIdleCountdown,
  useCloudPhoneLive,
  useCloudPhoneMarkShown,
} from "../../state/cloudPhoneLive";
import { useTabCopyPin } from "../../state/repositoryScope";
import { cn } from "../ui/cn";
import { BRAND } from "../../../shared/brand";
import { CloudIphoneSheet, useCloudIphoneSheetAnchor } from "./CloudIphoneSheet";

/**
 * The ADE Cloud iPhone in the top bar, only while one runs or starts and no
 * session on screen carries its mark (that session's mark opens the same
 * sheet, and says which chat uses it): a phone
 * icon (a dot for its state) that opens what the phone is doing: its model,
 * how long it has been on, the credits left, when it stops with nothing
 * to do, and Keep on / Stop. One phone per account, so it is the same phone
 * whichever chat or machine started it.
 *
 * The phone is read through the tab's machine: it is the account's, so any
 * brain answers the same. Reads are `useCloudPhoneBackgroundReads`'s, shared
 * with the tools pane. A tab bound to ADE Cloud has no brain of its own to
 * ask (ADE Cloud as a machine refuses calls): there the icon follows only
 * what a tools pane reads.
 */
export function CloudIphoneTopBarButton({ enabled }: { enabled: boolean }) {
  const pin = useTabCopyPin();
  const reads = enabled && typeof window !== "undefined" && typeof window.ade?.cloudPhone?.status === "function";
  useCloudPhoneBackgroundReads(pin, reads && !isAdeCloudBinding(pin));
  const live = useCloudPhoneLive();
  const up = cloudPhoneIsUp(live);
  // A session on screen that drives the phone carries it (`SessionToolUseMarks`): the top bar then shows nothing.
  const markShown = useCloudPhoneMarkShown();
  const sheet = useCloudIphoneSheetAnchor();
  // Minutes on the button need a slow tick; the open sheet keeps its own.
  const { now, warn } = useCloudPhoneIdleCountdown(live, up && !markShown, false);
  if (!reads || !up || (markShown && !sheet.open)) return null;
  const starting = live.status?.phone?.state === "starting";
  const left = cloudPhoneMinutesLeft(live, now);
  const title = starting
    ? `${BRAND.CLOUD_NAME} iPhone starting`
    : `${BRAND.CLOUD_NAME} iPhone on${left != null ? ` · ${left} min left` : ""}${warn ? " · stopping soon with no input" : ""}`;
  return (
    <>
      <button
        ref={sheet.buttonRef}
        type="button"
        aria-label={`${BRAND.CLOUD_NAME} iPhone`}
        aria-haspopup="dialog"
        aria-expanded={sheet.open}
        title={title}
        data-cloud-iphone-button=""
        data-state={starting ? "starting" : warn ? "warn" : "on"}
        className={cn(
          "ade-shell-control relative inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center transition-[background-color,color,border-color,box-shadow] duration-150",
          sheet.open && "text-accent",
        )}
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        onClick={sheet.toggle}
      >
        <DeviceMobile size={13} weight="regular" />
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full border border-black/30",
            starting ? "animate-pulse bg-warning" : warn ? "bg-warning" : "bg-success",
          )}
        />
      </button>
      {sheet.pos ? <CloudIphoneSheet pos={sheet.pos} pin={pin} onClose={sheet.close} /> : null}
    </>
  );
}
