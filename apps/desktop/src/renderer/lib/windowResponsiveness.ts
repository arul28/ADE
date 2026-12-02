import { useEffect, useSyncExternalStore } from "react";

const STALL_MS = 250;
const MAX_STALL_GAP_MS = 5_000;
const SUSTAINED_SLOWDOWN_MS = 30_000;
const RECOVERY_MS = 60_000;

type Responsiveness = "responsive" | "slow" | "hidden";

let status: Responsiveness = "responsive";
const listeners = new Set<() => void>();

function setStatus(next: Responsiveness): void {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWindowResponsiveness(): Responsiveness {
  return useSyncExternalStore(subscribe, () => status);
}

export function hideWindowSlowdown(): void {
  if (status === "slow") setStatus("hidden");
}

export function useWindowResponsivenessMonitor(): void {
  useEffect(() => {
    if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes.includes("longtask")) return;

    let visibleSince = Infinity;
    let firstStallStart = 0;
    let lastStallEnd: number | null = null;
    let recoveryTimer: number | undefined;

    const recordStalls = (entries: PerformanceEntryList) => {
      for (const { startTime, duration } of entries) {
        const start = Math.max(startTime, visibleSince);
        const end = startTime + duration;
        if (end - start < STALL_MS) continue;

        const gap = lastStallEnd === null ? Infinity : start - lastStallEnd;
        if (gap >= RECOVERY_MS) setStatus("responsive");
        if (gap > MAX_STALL_GAP_MS) firstStallStart = start;
        lastStallEnd = end;

        if (status === "responsive" && end - firstStallStart >= SUSTAINED_SLOWDOWN_MS) {
          setStatus("slow");
        }
      }
    };

    // Only an active incident needs a timer. Drain queued observations before
    // declaring recovery in case a stall delayed the timer itself.
    const scheduleRecovery = () => {
      if (status === "responsive" || lastStallEnd === null || recoveryTimer !== undefined) return;
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = undefined;
        if (document.visibilityState !== "visible") return;
        recordStalls(observer.takeRecords());
        if (lastStallEnd !== null && performance.now() - lastStallEnd >= RECOVERY_MS) {
          setStatus("responsive");
          lastStallEnd = null;
        }
        scheduleRecovery();
      }, Math.max(0, lastStallEnd + RECOVERY_MS - performance.now()));
    };

    const observer = new PerformanceObserver((list) => {
      if (document.visibilityState !== "visible") return;
      recordStalls(list.getEntries());
      scheduleRecovery();
    });

    const updateVisibility = () => {
      observer.disconnect();
      window.clearTimeout(recoveryTimer);
      recoveryTimer = undefined;
      if (document.visibilityState !== "visible") return;

      visibleSince = performance.now();
      // An unobserved interval can't establish either a new slowdown or the
      // minute of recovery that clears an existing dismissal.
      firstStallStart = visibleSince;
      lastStallEnd = status === "responsive" ? null : visibleSince;
      observer.observe({ type: "longtask" });
      scheduleRecovery();
    };

    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      observer.disconnect();
      window.clearTimeout(recoveryTimer);
      document.removeEventListener("visibilitychange", updateVisibility);
      setStatus("responsive");
    };
  }, []);
}
