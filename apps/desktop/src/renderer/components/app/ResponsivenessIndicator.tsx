import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { WarningCircle } from "@phosphor-icons/react";
import { BRAND } from "../../../shared/brand";
import {
  hideWindowSlowdown,
  useWindowResponsiveness,
  useWindowResponsivenessMonitor,
} from "../../lib/windowResponsiveness";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import { Button } from "../ui/Button";
import { HeaderSheet } from "./HeaderSheet";

const TITLE = `${BRAND.NAME} is responding slowly`;

type ResponsivenessIndicatorProps = {
  onOpenServiceStatus: () => void;
  focusFallback: React.RefObject<HTMLDivElement>;
};

export function ResponsivenessIndicator(props: ResponsivenessIndicatorProps) {
  useWindowResponsivenessMonitor();
  const responsiveness = useWindowResponsiveness();
  return responsiveness === "slow" ? <SlowdownControl {...props} /> : null;
}

function SlowdownControl({ onOpenServiceStatus, focusFallback }: ResponsivenessIndicatorProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Hide or recovery removes both the sheet and its trigger. Give keyboard
  // users a stable place to continue tabbing when either still has focus.
  useLayoutEffect(() => () => {
    const active = document.activeElement;
    if (active === triggerRef.current || panelRef.current?.contains(active)) {
      focusFallback.current?.focus({ preventScroll: true });
    }
  }, [focusFallback]);

  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_START_EVENT));
    return () => {
      window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_END_EVENT));
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="ade-shell-control inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
        data-variant="ghost"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        aria-label={TITLE}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={TITLE}
        onClick={() => setOpen(!open)}
      >
        <WarningCircle size={14} weight="fill" className="text-[color:var(--color-warning)]" />
      </button>
      <HeaderSheet
        open={open}
        panelRef={panelRef}
        title={TITLE}
        ariaLabelledBy={titleId}
        width="w-[min(340px,calc(100vw_-_24px))]"
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        <div className="space-y-3 p-4">
          <p className="text-xs leading-relaxed text-fg/70">
            This window has been slow to draw updates or respond to input.
            Hide keeps the badge out of the way until this slowdown clears.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              casing="sentence"
              onClick={() => {
                setOpen(false);
                onOpenServiceStatus();
              }}
            >
              Service status
            </Button>
            <Button type="button" size="sm" casing="sentence" onClick={hideWindowSlowdown}>
              Hide
            </Button>
          </div>
        </div>
      </HeaderSheet>
    </>
  );
}
