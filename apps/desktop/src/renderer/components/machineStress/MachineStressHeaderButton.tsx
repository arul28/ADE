import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Cpu } from "@phosphor-icons/react";
import { ADE_CLOUD_NAME } from "../../../shared/adeCloudMachine";
import { THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { machineScopeDomainAnswered, machineScopePin } from "../../../shared/machineScope";
import type { RemoteRuntimeConnectionStatus } from "../../../shared/types/remoteRuntime";
import type { MachineMemoryPressure } from "../../../shared/types/machineStats";
import { navigateToAppTarget } from "../../lib/openExternal";
import { fixedFrameOf, fixedRect, fixedViewport } from "../../lib/webZoom";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import {
  adeCloudLaneComputerForMachine,
  isAdeCloudComputer,
  machineLabelForMachine,
  useAdeCloudLaneComputers,
  type AdeCloudIndexState,
} from "../../state/adeCloudLaneIndex";
import { connectionOnline } from "../../state/laneMachineRouting";
import {
  useMachinesMemoryPressure,
  type MachineMemoryPressureEntry,
  type MachineMemoryWatchTarget,
} from "../../state/machineStats";
import { HeaderSheet } from "../app/HeaderSheet";
import { settingsRouteFor, type SettingsTabId } from "../settings/settingsManifest";
import { Button } from "../ui/Button";
import { SmartTooltip, type SmartTooltipContent } from "../ui/SmartTooltip";
import { cn } from "../ui/cn";
import { MemoryHogList, memoryPressureSummary, MemoryStressSummary } from "./MachineMemoryPanel";

/*
 * The early memory-stress indicator in the app top bar, beside
 * ResponsivenessIndicator and StoragePressureIndicator. Watches this computer
 * (desktop only) and every connected remote machine without ever dialing an
 * offline machine or waking a resting DAEX Cloud computer. Hidden while every
 * watched machine is healthy or hidden for its incident.
 *
 * - Hover (`SmartTooltip`): one concise line per stressed machine, worst-first.
 * - Click (`HeaderSheet`): top apps and confirmed Close / Force close for each
 *   stressed machine, with a machine switcher row when two or more machines
 *   need attention.
 */

export type MachineStressHeaderButtonProps = {
  /** False reads nothing (e.g. cold welcome screen). Default true. */
  enabled?: boolean;
  /** Hosted web has no local computer; watches connected remote machines only. */
  webMode?: boolean;
  /** Live remote-runtime connections from the top bar's connection snapshot. */
  connections?: readonly RemoteRuntimeConnectionStatus[] | null;
  /** Active tab's machine id, used only to break severity ties in ordering. */
  activeMachineId?: string | null;
  /** Opens Service status for This computer; defaults to Settings › Service status. */
  onOpenServiceStatus?: () => void;
  /** Stable focus target when recovery or Hide removes the badge while focused. */
  focusFallback?: React.RefObject<HTMLElement>;
};

type StressedMachineEntry = MachineMemoryPressureEntry & {
  pressure: MachineMemoryPressure & { level: "warn" | "critical" };
};

const SHEET_WIDTH_PX = 380;
/** Matches the width class's 24px: 12px each side. */
const SHEET_EDGE_PX = 12;
const SHEET_GAP_PX = 6;
const SHEET_MIN_HEIGHT_PX = 160;
const CRITICAL_COLOR = "#F87171";
const WARNING_COLOR = "#FBBF24";

function levelRank(level: "warn" | "critical"): number {
  return level === "critical" ? 0 : 1;
}

function levelWord(level: "warn" | "critical"): string {
  return level === "critical" ? "Almost full" : "Running low";
}

/**
 * Connected machines whose memory the top bar may read: This computer on
 * desktop, plus every online non-reconnecting remote machine whose brain can
 * answer `machine_stats` on the machine route and is not a resting DAEX Cloud
 * computer.
 */
function buildMemoryPressureWatchTargets(args: {
  webMode: boolean;
  connections: readonly RemoteRuntimeConnectionStatus[] | null | undefined;
  cloudIndex: Pick<AdeCloudIndexState, "computers" | "cloudComputers">;
}): MachineMemoryWatchTarget[] {
  const { webMode, connections, cloudIndex } = args;
  const targets: MachineMemoryWatchTarget[] = [];
  const seenKeys = new Set<string>();

  if (!webMode) {
    const localPin = machineScopePin({ kind: "this", name: THIS_MACHINE_NAME });
    seenKeys.add(localPin.key);
    targets.push({
      id: THIS_MACHINE_ID,
      pin: localPin,
      label: THIS_MACHINE_NAME,
    });
  }

  const eligibleRemote: Array<{
    connection: RemoteRuntimeConnectionStatus;
    hostname: string | null;
    machineKey: string | null;
    isCloud: boolean;
    cloudLaneLabel: string | null;
  }> = [];

  for (const connection of connections ?? []) {
    if (!connectionOnline(connection) || connection.reconnectingSinceMs != null) continue;
    const caps = connection.capabilities;
    if (caps) {
      if (caps.machineScope === false) continue;
      if (caps.machineScopeDomains && !machineScopeDomainAnswered(caps.machineScopeDomains, "machine_stats")) {
        continue;
      }
    }
    const hostname = connection.target.hostname ?? null;
    const machineKey = connection.target.pairedMachine?.machineKey ?? null;
    const laneComputer = adeCloudLaneComputerForMachine(
      { hostname, machineKey, targetId: connection.target.id },
      cloudIndex.computers,
    );
    // Never poll a DAEX Cloud computer that is resting, stopping, or still starting.
    if (laneComputer && laneComputer.state !== "running") continue;
    const isCloud = laneComputer != null || isAdeCloudComputer(
      { hostname, machineKey, targetId: connection.target.id },
      cloudIndex,
    );
    const cloudLaneLabel = laneComputer?.laneName?.trim() || null;
    eligibleRemote.push({ connection, hostname, machineKey, isCloud, cloudLaneLabel });
  }

  const awakeCloudCount = eligibleRemote.filter((item) => item.isCloud).length;
  for (const { connection, hostname, machineKey, isCloud, cloudLaneLabel } of eligibleRemote) {
    const rawName = connection.target.name?.trim() || hostname?.trim() || connection.target.id;
    let label: string;
    if (isCloud) {
      label = awakeCloudCount > 1 && cloudLaneLabel ? `${ADE_CLOUD_NAME} · ${cloudLaneLabel}` : ADE_CLOUD_NAME;
    } else {
      label = machineLabelForMachine(
        { hostname, machineKey, targetId: connection.target.id, name: rawName },
        cloudIndex.computers,
      );
    }
    const pin = machineScopePin({
      kind: "remote",
      targetId: connection.target.id,
      name: label,
      hostname,
    });
    if (seenKeys.has(pin.key)) continue;
    seenKeys.add(pin.key);
    targets.push({
      id: connection.target.id,
      pin,
      label,
    });
  }

  return targets;
}

/** Filters to visible stressed machines sorted worst-first, active tab's machine ahead of ties. */
function sortStressedMachines(
  entries: readonly MachineMemoryPressureEntry[],
  activeMachineId?: string | null,
): StressedMachineEntry[] {
  const stressed: StressedMachineEntry[] = [];
  for (const entry of entries) {
    if (entry.hidden || !entry.pressure || entry.pressure.level === "ok") continue;
    stressed.push(entry as StressedMachineEntry);
  }
  stressed.sort((left, right) => {
    const bySeverity = levelRank(left.pressure.level) - levelRank(right.pressure.level);
    if (bySeverity !== 0) return bySeverity;
    const leftActive = activeMachineId != null && left.id === activeMachineId ? 0 : 1;
    const rightActive = activeMachineId != null && right.id === activeMachineId ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    const leftThis = left.id === THIS_MACHINE_ID ? 0 : 1;
    const rightThis = right.id === THIS_MACHINE_ID ? 0 : 1;
    if (leftThis !== rightThis) return leftThis - rightThis;
    return left.label.localeCompare(right.label);
  });
  return stressed;
}

function nbspUnits(text: string): string {
  return text.replace(/(\d)\s+(B|KB|MB|GB|TB)\b/g, "$1\u00A0$2");
}

function buildTooltipContent(stressed: readonly StressedMachineEntry[]): SmartTooltipContent {
  if (stressed.length === 1) {
    const entry = stressed[0]!;
    const summary = nbspUnits(memoryPressureSummary(entry.pressure));
    const word = levelWord(entry.pressure.level);
    const staleSuffix = entry.failed ? " (stale)" : "";
    return {
      label: `Memory pressure on ${entry.label}`,
      description: summary ? `${word}${staleSuffix} · ${summary}` : `${word}${staleSuffix}`,
      effect: "Click to see what's using memory.",
    };
  }
  const lines = stressed.map((entry) => {
    const summary = nbspUnits(memoryPressureSummary(entry.pressure));
    const word = levelWord(entry.pressure.level);
    const staleSuffix = entry.failed ? " (stale)" : "";
    return summary ? `${entry.label} · ${word}${staleSuffix} — ${summary}` : `${entry.label} · ${word}${staleSuffix}`;
  });
  return {
    label: `Memory pressure (${stressed.length} machines)`,
    description: lines.join("\n"),
    effect: "Click to inspect apps on each machine.",
  };
}

export function MachineStressHeaderButton({
  enabled = true,
  webMode = false,
  connections = null,
  activeMachineId = null,
  onOpenServiceStatus,
  focusFallback,
}: MachineStressHeaderButtonProps) {
  const cloudIndex = useAdeCloudLaneComputers();
  const targets = useMemo(
    () => buildMemoryPressureWatchTargets({ webMode, connections, cloudIndex }),
    [webMode, connections, cloudIndex],
  );
  const entries = useMachinesMemoryPressure(targets, enabled);
  const stressed = useMemo(
    () => sortStressedMachines(entries, activeMachineId),
    [entries, activeMachineId],
  );
  if (stressed.length === 0) return null;
  return (
    <StressTopBarControl
      stressed={stressed}
      onOpenServiceStatus={onOpenServiceStatus}
      focusFallback={focusFallback}
    />
  );
}

function StressTopBarControl({
  stressed,
  onOpenServiceStatus,
  focusFallback,
}: {
  stressed: readonly StressedMachineEntry[];
  onOpenServiceStatus?: () => void;
  focusFallback?: React.RefObject<HTMLElement>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [position, setPosition] = useState({ top: 0, left: 0, maxHeight: SHEET_MIN_HEIGHT_PX });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const titleId = useId();

  const active = stressed.find((entry) => entry.id === selectedId) ?? stressed[0]!;
  const multiple = stressed.length > 1;
  const critical = stressed.some((entry) => entry.pressure.level === "critical");
  const allStale = stressed.every((entry) => entry.failed);
  const color = critical ? CRITICAL_COLOR : WARNING_COLOR;
  const ariaLabel = multiple
    ? `Memory pressure on ${stressed.length} machines`
    : `Memory pressure on ${active.label}`;
  const sheetTitle = multiple ? "Memory pressure" : `Memory pressure on ${active.label}`;
  const tooltip = useMemo(() => buildTooltipContent(stressed), [stressed]);

  // Clear a recovered/hidden selection so it does not jump back if that machine stresses again later.
  useEffect(() => {
    if (selectedId && !stressed.some((entry) => entry.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, stressed]);

  // Recovery or Hide removes both the sheet and its trigger. Return keyboard
  // focus to a stable top-bar container when either still held focus.
  useLayoutEffect(() => () => {
    const activeElement = document.activeElement;
    if (activeElement === triggerRef.current || panelRef.current?.contains(activeElement)) {
      focusFallback?.current?.focus({ preventScroll: true });
    }
  }, [focusFallback]);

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
    setSelectedId(stressed[0]!.id);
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

  const openMachineSettings = () => {
    setOpen(false);
    if (active.pin.kind === "remote") {
      navigateToAppTarget({
        kind: "settings",
        tab: "machines" satisfies SettingsTabId,
        anchor: "memory",
        machineId: active.pin.targetId,
      });
    } else if (onOpenServiceStatus) {
      onOpenServiceStatus();
    } else {
      navigate(settingsRouteFor("storage.diagnostics"));
    }
  };

  const handleHide = () => {
    active.hide();
  };

  const selectTabByIndex = (nextIndex: number) => {
    const next = stressed[nextIndex];
    if (!next) return;
    setSelectedId(next.id);
    tabRefs.current[nextIndex]?.focus();
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      selectTabByIndex((index + 1) % stressed.length);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      selectTabByIndex((index - 1 + stressed.length) % stressed.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectTabByIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectTabByIndex(stressed.length - 1);
    }
  };

  const tabId = (entryId: string) => `${titleId}-tab-${entryId}`;
  const tabPanelId = `${titleId}-panel`;

  const activeContent = (
    <div className="space-y-3">
      <MemoryStressSummary pressure={active.pressure} machineLabel={active.label} />
      <MemoryHogList key={active.key} pin={active.pin} pressureKey={active.key} machineLabel={active.label} />
      <p className="text-xs leading-relaxed text-fg/60">
        {multiple
          ? `Hide keeps ${active.label} out of the badge until memory recovers. ${active.pin.kind === "remote" ? "Machine settings" : "Service status"} shows it any time.`
          : `Hide keeps the badge out of the way until memory recovers. ${active.pin.kind === "remote" ? "Machine settings" : "Service status"} shows it any time.`}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" casing="sentence" onClick={openMachineSettings}>
          {active.pin.kind === "remote" ? "Machine settings" : "Service status"}
        </Button>
        <Button type="button" size="sm" casing="sentence" onClick={handleHide}>
          Hide
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <SmartTooltip
        forceEnabled={!open}
        side="bottom"
        content={tooltip}
        wrapperStyle={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <button
          ref={triggerRef}
          type="button"
          className={cn(
            "ade-shell-control inline-flex h-[24px] shrink-0 items-center justify-center rounded-md",
            "border transition-[background-color,color,border-color,box-shadow] duration-150",
            multiple ? "gap-1 px-1.5" : "w-[24px]",
            allStale && "opacity-80",
          )}
          style={{
            WebkitAppRegion: "no-drag",
            color,
            borderColor: `${color}80`,
            background: `${color}1f`,
            boxShadow: critical
              ? `0 0 0 1px ${color}44, 0 0 20px -6px ${color}`
              : `0 0 0 1px ${color}22, 0 0 16px -10px ${color}`,
            outline: "none",
          } as React.CSSProperties}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-memory-stress={critical ? "critical" : "warn"}
          data-memory-stress-count={stressed.length}
          onClick={(event) => toggle(event.currentTarget)}
        >
          <Cpu size={14} weight="fill" aria-hidden />
          {multiple ? (
            <span className="kit-num text-[11px] font-semibold leading-none">{stressed.length}</span>
          ) : null}
        </button>
      </SmartTooltip>
      <HeaderSheet
        open={open}
        panelRef={panelRef}
        icon={
          <Cpu
            size={15}
            weight="fill"
            className={active.pressure.level === "critical" ? "text-[color:var(--color-error)]" : "text-[color:var(--color-warning)]"}
            aria-hidden
          />
        }
        title={sheetTitle}
        ariaLabelledBy={titleId}
        width="w-[min(380px,calc(100vw_/_var(--ade-web-zoom-factor,1)_-_24px))]"
        panelStyle={{ right: "auto", ...position }}
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        <div className="space-y-3 p-4">
          {multiple ? (
            <>
              <div
                role="tablist"
                aria-label="Machines short of memory"
                className="flex flex-wrap gap-1.5"
              >
                {stressed.map((entry, index) => {
                  const isSelected = entry.id === active.id;
                  const entryCritical = entry.pressure.level === "critical";
                  return (
                    <button
                      key={entry.id}
                      ref={(node) => {
                        tabRefs.current[index] = node;
                      }}
                      id={tabId(entry.id)}
                      type="button"
                      role="tab"
                      tabIndex={isSelected ? 0 : -1}
                      aria-selected={isSelected}
                      aria-controls={tabPanelId}
                      onClick={() => setSelectedId(entry.id)}
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                      className={cn(
                        "inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                        isSelected
                          ? "border-fg/20 bg-fg/[0.1] text-fg"
                          : "border-fg/[0.08] bg-fg/[0.02] text-fg/65 hover:border-fg/15 hover:text-fg/90",
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          entryCritical ? "bg-[color:var(--color-error)]" : "bg-[color:var(--color-warning)]",
                        )}
                        aria-hidden
                      />
                      <span className="truncate">{entry.label}</span>
                    </button>
                  );
                })}
              </div>
              <div role="tabpanel" id={tabPanelId} aria-labelledby={tabId(active.id)}>
                {activeContent}
              </div>
            </>
          ) : activeContent}
        </div>
      </HeaderSheet>
    </>
  );
}
