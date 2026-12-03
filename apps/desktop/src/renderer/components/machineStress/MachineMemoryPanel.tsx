import React, { useCallback, useEffect, useRef, useState } from "react";
import { Lock } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types";
import { memoryHogBytes, type MachineMemoryPressure, type MemoryHogGroup } from "../../../shared/types/machineStats";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { formatBytes } from "../../lib/format";
import { useAppStore } from "../../state/appStore";
import {
  noteMemoryPressure,
  readMemoryHogs,
  stopMachineProcessGroup,
  useMachineMemoryPressure,
} from "../../state/machineStats";
import { showToast } from "../app/toast/toastStore";
import { Button } from "../ui/Button";
import { confirmDialog } from "../ui/dialog";
import { Banner } from "../ui/notice/Banner";

/*
 * One machine's memory stress: how full memory is, the apps using the most,
 * and Close on the ones a person may close. Shown in the app top-bar badge's
 * sheet (`MachineStressHeaderButton`) and in Settings (Service status, a
 * machine's own page). DAEX never closes anything on its own; the brain
 * re-checks every Close (`machineStats/memoryHogs.ts`).
 */

/** "1 process", "42 processes". Pure. */
function processCountLabel(count: number): string {
  return count === 1 ? "1 process" : `${count} processes`;
}

export function machineLabelOf(name: string | null | undefined): string {
  return name?.trim() || THIS_MACHINE_NAME;
}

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

export function MemoryStressSummary({ pressure, machineLabel }: { pressure: MachineMemoryPressure; machineLabel: string }) {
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
 *
 * A null pin means the tab's machine. The list resolves it to the tab's binding
 * when it reads, and every Close goes to that same binding: a tab that is
 * rebound while a confirm is open never closes an app on the other computer.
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
  /** The machine the shown list was read from; every Close goes there. */
  const loadedPinRef = useRef<OpenProjectBinding | null>(null);
  const boundKey = useAppStore((s) => s.projectBinding?.key ?? null);
  const loadKey = pin ? pin.key : `tab:${boundKey ?? ""}`;

  const load = useCallback(() => {
    const request = ++requestRef.current;
    const frozenPin = pinRef.current ?? useAppStore.getState().projectBinding ?? null;
    loadedPinRef.current = frozenPin;
    setState({ status: "loading" });
    readMemoryHogs(frozenPin).then(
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
  }, [load, loadKey]);

  const close = async (group: MemoryHogGroup) => {
    setClosing(group.groupKey);
    try {
      const done = await closeMemoryHog(loadedPinRef.current, group, machineLabel);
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
      <Banner
        layout="inline"
        model={{
          id: "machine-stress-hogs-failed",
          tone: "error",
          title: "Couldn't load process details",
          actions: [{ label: "Retry", onClick: load }],
          report: { surface: "machine_stress", code: "list_memory_hogs_failed" },
        }}
      />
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
              {processCountLabel(group.processCount)} · {formatBytes(memoryHogBytes(group))}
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

/**
 * A null target reaches the window's own machine only while the tab has no
 * binding. Once the tab is bound (to a project on another machine, say), the
 * same null call would go there, so a Close confirmed for the list read before
 * is refused instead.
 */
function unboundTargetMoved(target: OpenProjectBinding | null, title: string): boolean {
  if (target !== null || useAppStore.getState().projectBinding == null) return false;
  showToast({
    tone: "warning",
    title,
    message: "This tab now opens a project on another machine. Open the list again to close an app there.",
  });
  return true;
}

/**
 * Close one app after the person confirms: graceful first, then, when some
 * of it is still running, Force close behind a second confirm. Answers the
 * machine's memory afterwards, or null when nothing ran (cancelled, refused,
 * failed). `target` is the machine the list was read from (never re-resolved
 * here), or null for the window's own machine with no binding.
 *
 * The app's name is the person's content, so session replay never shows it:
 * the confirms keep it out of the title and wrap it in a masked span in the
 * message, and the toasts that name it set `replayMask`. The failure toast,
 * also a Sentry log, names no app in its title.
 */
async function closeMemoryHog(
  target: OpenProjectBinding | null,
  group: MemoryHogGroup,
  machineLabel: string,
): Promise<MachineMemoryPressure | null> {
  const name = <span data-ph-mask="">{group.displayName}</span>;
  const confirmed = await confirmDialog({
    title: "Close this app?",
    message: (
      <>
        {name} on {machineLabel} ({processCountLabel(group.processCount)}, about {formatBytes(memoryHogBytes(group))}) is
        asked to quit. Unsaved work in it may be lost.
      </>
    ),
    confirmLabel: "Close",
    destructive: true,
  });
  if (!confirmed || unboundTargetMoved(target, "Nothing was closed")) return null;
  try {
    let result = await stopMachineProcessGroup(target, { groupKey: group.groupKey });
    if (result.stillRunning) {
      const force = await confirmDialog({
        title: "Still running",
        message: (
          <>
            {processCountLabel(result.remainingCount)} of {name} didn't quit. Force close ends them now, and anything
            unsaved in them is lost.
          </>
        ),
        confirmLabel: "Force close",
        destructive: true,
      });
      if (force) {
        if (unboundTargetMoved(target, "Force close wasn't sent")) return result.memoryAfter;
        result = await stopMachineProcessGroup(target, { groupKey: group.groupKey, force: true });
      }
    }
    const appName = group.displayName;
    const freed = result.freedBytesEstimate > 0 ? `Freed about ${formatBytes(result.freedBytesEstimate)}.` : "";
    const after = result.memoryAfter?.availableBytes != null ? ` ${formatBytes(result.memoryAfter.availableBytes)} free now.` : "";
    showToast({
      tone: result.stillRunning ? "warning" : "success",
      title: result.notFound ? `${appName} had already quit` : result.stillRunning ? `${appName} is still running` : `Closed ${appName}`,
      message: `${freed}${after}`.trim() || undefined,
      replayMask: { title: true },
    });
    return result.memoryAfter;
  } catch (error) {
    showToast({
      tone: "error",
      title: "Couldn't close the app",
      message: error instanceof Error ? error.message : String(error),
      // The brain's error can name the app.
      replayMask: { message: true },
      report: { surface: "machine_stress", code: "stop_process_group_failed" },
    });
    return null;
  }
}

/**
 * Settings › Service status and a machine's own page: one machine's memory
 * stress, the biggest users and Close, and the header badge brought back after
 * Hide. Shown for any machine; reads through `pin`.
 */
export function MachineMemoryPanel({ pin, machineName }: { pin: OpenProjectBinding | null; machineName?: string | null }) {
  const memory = useMachineMemoryPressure(pin);
  const machineLabel = machineLabelOf(machineName);
  const pressure = memory.pressure;
  if (pressure === undefined) {
    return memory.failed ? (
      <Banner
        layout="inline"
        model={{
          id: "machine-stress-pressure-failed",
          tone: "error",
          title: "Couldn't read memory",
          actions: [{ label: "Retry", onClick: memory.refresh }],
          report: { surface: "machine_stress", code: "get_memory_pressure_failed" },
        }}
      />
    ) : (
      <span className="ade-modern-muted">Reading…</span>
    );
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
      </div>
      {memory.failed ? (
        <Banner
          layout="inline"
          model={{
            id: "machine-stress-pressure-stale",
            tone: "warning",
            title: "Couldn't refresh memory",
            detail: "These numbers are from the last read.",
            actions: [{ label: "Retry", onClick: memory.refresh }],
          }}
        />
      ) : null}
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
