import React, { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Memory } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { MachineMemoryPressure } from "../../../shared/types/machineStats";
import { navigateToAppTarget } from "../../lib/openExternal";
import { fixedFrameOf, fixedRect, fixedViewport } from "../../lib/webZoom";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import { useAppStore } from "../../state/appStore";
import { machineEntryForBinding, useMachineEntryForBinding } from "../../state/crossMachineLanes";
import { useMachineMemoryPressure } from "../../state/machineStats";
import { HeaderSheet } from "../app/HeaderSheet";
import { settingsRouteFor, type SettingsTabId } from "../settings/settingsManifest";
import { Button } from "../ui/Button";
import { machineLabelOf, MemoryHogList, memoryPressureSummary, MemoryStressSummary } from "./MachineMemoryPanel";

/*
 * The early memory-stress warning for one machine, in a chat or terminal
 * header beside its other status icons. Hidden while the machine is healthy.
 *
 * The badge opens a sheet beside it: how full memory is, the apps using the
 * most, and Close on the ones a person may close, behind a confirm (graceful
 * first, Force close only after a second confirm). The list and Close live in
 * `MachineMemoryPanel`, which Settings shows too.
 *
 * One read per machine, shared by every header that shows it
 * (`useMachineMemoryPressure`); nothing is read while the machine is offline,
 * so a poll never wakes a resting DAEX Cloud computer.
 */

export type MachineStressHeaderButtonProps = {
  /** The machine's pin: a chat's `chatRuntimePin`, a terminal's `runtimePin`. Null reaches the tab's machine. */
  pin: OpenProjectBinding | null;
  /** The machine's name as the header shows it; omitted or null reads "This computer". */
  machineName?: string | null;
  /** False reads nothing (the machine is offline, or its cloud computer rests). Default true. */
  active?: boolean;
  /** Opens Service status; by default the badge navigates to Settings › Service status. */
  onOpenServiceStatus?: () => void;
};

const SHEET_WIDTH_PX = 380;
/** Matches the width class's 24px: 12px each side. */
const SHEET_EDGE_PX = 12;
const SHEET_GAP_PX = 6;
const SHEET_MIN_HEIGHT_PX = 160;

/** Whether a pinned machine is known to be offline. The tab's own machine is the window's concern. */
function usePinOnline(pin: OpenProjectBinding | null): boolean {
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const entry = useMachineEntryForBinding(pin);
  return !pin || pin.key === boundKey || entry?.online !== false;
}

export function MachineStressHeaderButton({ pin, machineName, active = true, onOpenServiceStatus }: MachineStressHeaderButtonProps) {
  const online = usePinOnline(pin);
  const memory = useMachineMemoryPressure(pin, active && online);
  const level = memory.pressure?.level;
  if (!memory.pressure || level === "ok" || level === undefined || memory.hidden) return null;
  return (
    <StressControl
      pin={pin}
      pressure={memory.pressure}
      pressureKey={memory.key}
      machineLabel={machineLabelOf(machineName)}
      onHide={memory.hide}
      onOpenServiceStatus={onOpenServiceStatus}
    />
  );
}

function StressControl({
  pin,
  pressure,
  pressureKey,
  machineLabel,
  onHide,
  onOpenServiceStatus,
}: {
  pin: OpenProjectBinding | null;
  pressure: MachineMemoryPressure;
  pressureKey: string;
  machineLabel: string;
  onHide: () => void;
  onOpenServiceStatus?: () => void;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0, maxHeight: SHEET_MIN_HEIGHT_PX });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const critical = pressure.level === "critical";
  const title = `Memory pressure on ${machineLabel}`;

  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_START_EVENT));
    return () => {
      window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_END_EVENT));
    };
  }, [open]);

  // The sheet is placed from the badge's rectangle once; a resize would strand it.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [open]);

  const toggle = (trigger: HTMLElement) => {
    if (open) {
      setOpen(false);
      return;
    }
    // Screen rect and window, converted into the viewport frame the sheet is written in.
    const frame = fixedFrameOf(null);
    const rect = fixedRect(frame, trigger.getBoundingClientRect());
    const viewport = fixedViewport(frame);
    const width = Math.min(SHEET_WIDTH_PX, viewport.width - 2 * SHEET_EDGE_PX);
    const top = rect.bottom + SHEET_GAP_PX;
    // Under the badge, right-aligned to it, kept inside the window.
    setPosition({
      top,
      left: Math.max(SHEET_EDGE_PX, Math.min(rect.right - width, viewport.width - width - SHEET_EDGE_PX)),
      maxHeight: Math.max(SHEET_MIN_HEIGHT_PX, viewport.height - top - SHEET_EDGE_PX),
    });
    setOpen(true);
  };

  const openServiceStatus = () => {
    setOpen(false);
    if (onOpenServiceStatus) onOpenServiceStatus();
    else if (pin?.kind === "remote") {
      // The machine's own page, by its machine id (a pin's target id can differ).
      const machineId = machineEntryForBinding(useAppStore.getState(), pin)?.machineId ?? pin.targetId;
      navigateToAppTarget({ kind: "settings", tab: "machines" satisfies SettingsTabId, anchor: "memory", machineId });
    } else {
      navigate(settingsRouteFor("storage.diagnostics"));
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-opacity hover:opacity-80"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${title}: ${memoryPressureSummary(pressure)}`}
        data-memory-stress={pressure.level}
        onClick={(event) => toggle(event.currentTarget)}
      >
        <Memory
          size={15}
          weight="fill"
          className={critical ? "text-[color:var(--color-error)]" : "text-[color:var(--color-warning)]"}
        />
      </button>
      <HeaderSheet
        open={open}
        panelRef={panelRef}
        title={title}
        ariaLabelledBy={titleId}
        width="w-[min(380px,calc(100vw_/_var(--ade-web-zoom-factor,1)_-_24px))]"
        panelStyle={{ right: "auto", ...position }}
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        <div className="space-y-3 p-4">
          <MemoryStressSummary pressure={pressure} machineLabel={machineLabel} />
          <MemoryHogList pin={pin} pressureKey={pressureKey} machineLabel={machineLabel} />
          <p className="text-xs leading-relaxed text-fg/60">
            Hide keeps the badge out of the way until memory recovers. {pin?.kind === "remote" ? "Machine settings" : "Service status"} shows it any time.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" casing="sentence" onClick={openServiceStatus}>
              {pin?.kind === "remote" ? "Machine settings" : "Service status"}
            </Button>
            <Button
              type="button"
              size="sm"
              casing="sentence"
              onClick={() => {
                setOpen(false);
                onHide();
              }}
            >
              Hide
            </Button>
          </div>
        </div>
      </HeaderSheet>
    </>
  );
}
