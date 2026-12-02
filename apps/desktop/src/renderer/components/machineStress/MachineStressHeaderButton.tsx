import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock, Memory } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import type { MachineMemoryPressure, MemoryHogGroup } from "../../../shared/types/machineStats";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { formatBytes } from "../../lib/format";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import { useAppStore } from "../../state/appStore";
import { useMachineEntryForBinding } from "../../state/crossMachineLanes";
import {
  noteMemoryPressure,
  readMemoryHogs,
  stopMachineProcessGroup,
  useMachineMemoryPressure,
} from "../../state/machineStats";
import { HeaderSheet } from "../app/HeaderSheet";
import { showToast } from "../app/toast/toastStore";
import { settingsRouteFor } from "../settings/settingsManifest";
import { Button } from "../ui/Button";
import { confirmDialog } from "../ui/dialog";

/*
 * The early memory-stress warning for one machine, in a chat or terminal
 * header beside its other status icons, and the panel Settings › Service
 * status shows for any machine. Hidden while the machine is healthy.
 *
 * The badge opens a sheet: how full memory is, the apps using the most, and
 * Close on the ones a person may close, behind a confirm (graceful first,
 * Force close only after a second confirm). DAEX never closes anything on
 * its own; the brain re-checks every Close (`machineStats/memoryHogs.ts`).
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

/** "89% of commit used · 4.2 GB of 64 GB free". Pure. */
export function memoryPressureSummary(pressure: MachineMemoryPressure): string {
  const parts: string[] = [];
  if (pressure.commitUsedBytes !== null && pressure.commitLimitBytes) {
    parts.push(`${Math.round((pressure.commitUsedBytes / pressure.commitLimitBytes) * 100)}% of commit used`);
  }
  if (pressure.availableBytes !== null) {
    parts.push(`${formatBytes(pressure.availableBytes)} of ${formatBytes(pressure.totalBytes)} free`);
  }
  if (pressure.reasons.includes("swap") && pressure.swapUsedBytes) parts.push(`${formatBytes(pressure.swapUsedBytes)} swapped`);
  return parts.join(" · ");
}

function machineLabelOf(name: string | null | undefined): string {
  return name?.trim() || THIS_MACHINE_NAME;
}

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

  const openServiceStatus = () => {
    setOpen(false);
    if (onOpenServiceStatus) onOpenServiceStatus();
    else if (pin?.kind === "remote") {
      navigate(`/settings?tab=machines&machine=${encodeURIComponent(pin.targetId)}#memory`);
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
        onClick={() => setOpen(!open)}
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
        width="w-[min(380px,calc(100vw_-_24px))]"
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

function MemoryStressSummary({ pressure, machineLabel }: { pressure: MachineMemoryPressure; machineLabel: string }) {
  const summary = memoryPressureSummary(pressure);
  return (
    <div className="space-y-1">
      {summary ? <p className="kit-num text-xs text-fg/85">{summary}</p> : null}
      <p className="text-xs leading-relaxed text-fg/70">
        {pressure.level === "critical"
          ? `${machineLabel} is almost out of memory and may stop responding, with its chats. Close something you don't need.`
          : `If memory fills up, ${machineLabel} can stop responding, with its chats. Closing an app you don't need frees it.`}
      </p>
    </div>
  );
}

type HogState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; groups: MemoryHogGroup[] };

/**
 * The biggest memory users on one machine, read when the list mounts and on
 * Retry; Close on the ones a person may close.
 */
export function MemoryHogList({
  pin,
  pressureKey,
  machineLabel,
}: {
  pin: OpenProjectBinding | null;
  pressureKey: string;
  machineLabel: string;
}) {
  const [state, setState] = useState<HogState>({ status: "loading" });
  const [closing, setClosing] = useState<string | null>(null);
  const requestRef = useRef(0);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;

  const load = useCallback(() => {
    const request = ++requestRef.current;
    setState({ status: "loading" });
    readMemoryHogs(pinRef.current).then(
      (hogs) => {
        if (request === requestRef.current) setState({ status: "ready", groups: hogs.groups });
      },
      () => {
        if (request === requestRef.current) setState({ status: "failed" });
      },
    );
  }, []);

  useEffect(() => {
    load();
    return () => {
      requestRef.current += 1;
    };
  }, [load, pinKey]);

  const close = async (group: MemoryHogGroup) => {
    setClosing(group.groupKey);
    try {
      const done = await closeMemoryHog(pinRef.current, group, machineLabel);
      if (done) {
        noteMemoryPressure(pressureKey, done);
        load();
      }
    } finally {
      setClosing(null);
    }
  };

  if (state.status === "loading") {
    return <p className="text-xs text-fg/60">Reading what uses memory…</p>;
  }
  if (state.status === "failed") {
    // Never an empty list for a read that failed.
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-fg/70">Couldn't load process details.</p>
        <Button type="button" variant="ghost" size="sm" casing="sentence" onClick={load}>
          Retry
        </Button>
      </div>
    );
  }
  if (state.groups.length === 0) return <p className="text-xs text-fg/60">No processes reported.</p>;
  return (
    <ul className="divide-y divide-fg/[0.06] rounded-md border border-fg/[0.08]" aria-label={`What uses memory on ${machineLabel}`}>
      {state.groups.map((group) => (
        <li key={group.groupKey} className="flex items-center gap-2 px-2.5 py-1.5">
          <div className="min-w-0 flex-1" title={group.cannotStopReason ?? undefined}>
            <div className="truncate text-xs text-fg/90">{group.displayName}</div>
            <div className="kit-num text-[11px] text-fg/55">
              {group.processCount === 1 ? "1 process" : `${group.processCount} processes`} · {formatBytes(hogBytes(group))}
            </div>
          </div>
          {group.canStop ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              casing="sentence"
              disabled={closing !== null}
              onClick={() => void close(group)}
            >
              {closing === group.groupKey ? "Closing…" : "Close"}
            </Button>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-fg/45" title={group.cannotStopReason ?? undefined}>
              <Lock size={11} />
              Protected
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function hogBytes(group: MemoryHogGroup): number {
  return Math.max(group.memoryBytes, group.commitBytes ?? 0);
}

/**
 * Close one app after the person confirms: graceful first, then, when some
 * of it is still running, Force close behind a second confirm. Answers the
 * machine's memory afterwards, or null when nothing ran (cancelled, failed).
 *
 * Toast titles name no app: an error toast is a Sentry log, and process names
 * never leave the person's machines.
 */
export async function closeMemoryHog(
  pin: OpenProjectBinding | null,
  group: MemoryHogGroup,
  machineLabel: string,
): Promise<MachineMemoryPressure | null> {
  const name = group.displayName;
  const count = group.processCount === 1 ? "1 process" : `${group.processCount} processes`;
  const confirmed = await confirmDialog({
    title: `Close ${name}?`,
    message: `${name} on ${machineLabel} (${count}, about ${formatBytes(hogBytes(group))}) is asked to quit. Unsaved work in ${name} may be lost.`,
    confirmLabel: "Close",
    destructive: true,
  });
  if (!confirmed) return null;
  try {
    let result = await stopMachineProcessGroup(pin, { groupKey: group.groupKey });
    if (result.stillRunning) {
      const force = await confirmDialog({
        title: `${name} is still running`,
        message: `${result.remainingCount === 1 ? "1 process" : `${result.remainingCount} processes`} didn't quit. Force close ends them now, and anything unsaved in them is lost.`,
        confirmLabel: "Force close",
        destructive: true,
      });
      if (force) result = await stopMachineProcessGroup(pin, { groupKey: group.groupKey, force: true });
    }
    const freed = result.freedBytesEstimate > 0 ? `Freed about ${formatBytes(result.freedBytesEstimate)}.` : "";
    const after = result.memoryAfter?.availableBytes != null ? ` ${formatBytes(result.memoryAfter.availableBytes)} free now.` : "";
    showToast({
      tone: result.stillRunning ? "warning" : "success",
      title: result.notFound ? `${name} had already quit` : result.stillRunning ? `${name} is still running` : `Closed ${name}`,
      message: `${freed}${after}`.trim() || undefined,
    });
    return result.memoryAfter;
  } catch (error) {
    showToast({
      tone: "error",
      title: "Couldn't close the app",
      message: error instanceof Error ? error.message : String(error),
      report: { surface: "machine_stress", code: "stop_process_group_failed" },
    });
    return null;
  }
}

/**
 * Settings › Service status: one machine's memory stress, the biggest users
 * and Close, and the header badge brought back after Hide. Shown for any
 * machine; reads through `pin`.
 */
export function MachineMemoryPanel({ pin, machineName }: { pin: OpenProjectBinding | null; machineName?: string | null }) {
  const memory = useMachineMemoryPressure(pin);
  const machineLabel = machineLabelOf(machineName);
  const pressure = memory.pressure;
  if (pressure === undefined) {
    return <span className="ade-modern-muted">{memory.failed ? "Couldn't read memory." : "Reading…"}</span>;
  }
  if (pressure === null) return <span className="ade-modern-muted">Not available</span>;
  const tone = pressure.level === "critical" ? "crit" : pressure.level === "warn" ? "warn" : undefined;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="kit-tag" data-tone={tone}>
          {pressure.level === "critical" ? "Almost full" : pressure.level === "warn" ? "Running low" : "Healthy"}
        </span>
        <span className="kit-num ade-modern-muted">{memoryPressureSummary(pressure)}</span>
        {memory.failed ? <span className="ade-modern-muted">Couldn't refresh.</span> : null}
      </div>
      {memory.hidden ? (
        <p className="ade-modern-note">
          The header badge is hidden until memory recovers.{" "}
          <button type="button" className="ade-modern-btn" data-variant="ghost" onClick={memory.showAgain}>
            Show again
          </button>
        </p>
      ) : null}
      <MemoryHogList pin={pin} pressureKey={memory.key} machineLabel={machineLabel} />
    </div>
  );
}
