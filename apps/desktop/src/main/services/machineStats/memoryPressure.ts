import os from "node:os";
import type { MachineMemoryPressure, MachineMemoryStressReason } from "../../../shared/types/machineStats";
import { readHostMemorySignals, type HostMemorySignals } from "./hostMemorySignals";

/*
 * The early memory-stress warning (`machine_stats.getMemoryPressure`): is this
 * machine heading for the wall, and how far along is it?
 *
 * Earlier than the brain's resource-pressure episode (`resourcePressureMonitor.ts`),
 * which records a machine already in trouble: this one has to warn while a
 * person can still close something. On 2026-12-01 a Windows PC reached 99.3%
 * of its commit limit (a browser's GPU process leaking) and stopped answering
 * while its owner was on another computer; at 85% there was still time.
 *
 * - Windows: the commit charge against the commit limit (85% warn, 95%
 *   critical; Windows never overcommits, so 100% is out of memory), or little
 *   physical memory left.
 * - macOS: the kernel's own pressure level, counted at `warn` only when less
 *   than a quarter of RAM is available (macOS raises `warn` long before it is
 *   short), plus heavy swap with little available.
 * - Linux: MemAvailable, PSI stalls, swap nearly full.
 * - Everywhere: under 10% of RAM available is a warning, under 5% critical.
 *
 * A reader answers from one cache per brain (15 s), so every window, phone
 * and chat header that asks shares one read. Windows reads free memory from
 * `os` and starts PowerShell (the commit charge) only when memory looks short,
 * when the last commit read was already high, or every 5 minutes otherwise.
 */

const MB = 1024 * 1024;

const AVAILABLE_WARN_SHARE = 0.10;
const AVAILABLE_CRITICAL_SHARE = 0.05;
const COMMIT_WARN_SHARE = 0.85;
const COMMIT_CRITICAL_SHARE = 0.95;
const DARWIN_OS_WARN_AVAILABLE_SHARE = 0.25;
const DARWIN_SWAP_OF_RAM_SHARE = 1 / 3;
const SWAP_USED_SHARE = 0.85;

const ANSWER_TTL_MS = 15_000;
/** Windows: start PowerShell for the commit charge below this share of free RAM. */
const WINDOWS_FULL_READ_FREE_SHARE = 0.30;
/** Windows: …or while the last commit charge read was at least this high. */
const WINDOWS_FULL_READ_COMMIT_SHARE = 0.70;
/** Windows: …or when the last full read is this old. */
const WINDOWS_FULL_READ_MAX_AGE_MS = 5 * 60_000;

type Signals = Pick<
  HostMemorySignals,
  "platform" | "totalMb" | "availableMb" | "pressure" | "swapUsedMb" | "swapTotalMb" | "commitUsedMb" | "commitLimitMb"
>;

/** How stressed a machine's memory is, from its signals. Pure. */
export function memoryStressOf(signals: Signals): Pick<MachineMemoryPressure, "level" | "reasons"> {
  const reasons = new Set<MachineMemoryStressReason>();
  let critical = false;
  const total = signals.totalMb;
  const availableShare = signals.availableMb !== null && total > 0 ? signals.availableMb / total : null;
  if (availableShare !== null && availableShare < AVAILABLE_WARN_SHARE) {
    reasons.add("available");
    if (availableShare < AVAILABLE_CRITICAL_SHARE) critical = true;
  }
  if (signals.commitUsedMb !== null && signals.commitLimitMb !== null && signals.commitLimitMb > 0) {
    const commitShare = signals.commitUsedMb / signals.commitLimitMb;
    if (commitShare >= COMMIT_WARN_SHARE) {
      reasons.add("commit");
      if (commitShare >= COMMIT_CRITICAL_SHARE) critical = true;
    }
  }
  // Windows' own verdict is its commit charge, read above with earlier lines.
  if (signals.platform !== "win32") {
    if (signals.pressure === "critical") {
      reasons.add("os");
      critical = true;
    } else if (
      signals.pressure === "warn"
      && (signals.platform !== "darwin" || availableShare === null || availableShare < DARWIN_OS_WARN_AVAILABLE_SHARE)
    ) {
      reasons.add("os");
    }
  }
  if (signals.swapUsedMb !== null) {
    const swapped = signals.platform === "darwin"
      // macOS grows swap as it needs it; a third of RAM swapped out, with little left, is the sign.
      ? total > 0 && signals.swapUsedMb > total * DARWIN_SWAP_OF_RAM_SHARE
        && availableShare !== null && availableShare < DARWIN_OS_WARN_AVAILABLE_SHARE
      : signals.swapTotalMb !== null && signals.swapTotalMb > 0 && signals.swapUsedMb / signals.swapTotalMb > SWAP_USED_SHARE;
    if (swapped) reasons.add("swap");
  }
  const order: MachineMemoryStressReason[] = ["commit", "available", "os", "swap"];
  const list = order.filter((reason) => reasons.has(reason));
  return { level: critical ? "critical" : list.length > 0 ? "warn" : "ok", reasons: list };
}

/** The answer for signals read at `at`. Pure. */
export function memoryPressureFromSignals(signals: Signals, at: number): MachineMemoryPressure {
  const bytes = (mb: number | null) => (mb === null ? null : mb * MB);
  return {
    at,
    platform: signals.platform,
    ...memoryStressOf(signals),
    totalBytes: signals.totalMb * MB,
    availableBytes: bytes(signals.availableMb),
    commitUsedBytes: bytes(signals.commitUsedMb),
    commitLimitBytes: bytes(signals.commitLimitMb),
    swapUsedBytes: bytes(signals.swapUsedMb),
    swapTotalBytes: bytes(signals.swapTotalMb),
    osPressure: signals.pressure,
  };
}

export type MemoryPressureReaderDeps = {
  platform?: NodeJS.Platform;
  now?: () => number;
  readSignals?: typeof readHostMemorySignals;
  /** Windows' cheap first read, bytes. */
  freeBytes?: () => number;
  totalBytes?: () => number;
};

export function createMemoryPressureReader(deps: MemoryPressureReaderDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? Date.now;
  const readSignals = deps.readSignals ?? readHostMemorySignals;
  const freeBytes = deps.freeBytes ?? (() => os.freemem());
  const totalBytes = deps.totalBytes ?? (() => os.totalmem());
  let answer: { at: number; value: Promise<MachineMemoryPressure> } | null = null;
  let lastFull: { at: number; signals: Signals } | null = null;

  const readWindows = async (): Promise<Signals> => {
    const totalMb = Math.round(totalBytes() / MB);
    const availableMb = Math.round(freeBytes() / MB);
    const freeShare = totalMb > 0 ? availableMb / totalMb : 0;
    const lastCommitShare = lastFull?.signals.commitUsedMb != null && lastFull.signals.commitLimitMb
      ? lastFull.signals.commitUsedMb / lastFull.signals.commitLimitMb
      : null;
    const needFull = !lastFull
      || freeShare < WINDOWS_FULL_READ_FREE_SHARE
      || (lastCommitShare !== null && lastCommitShare >= WINDOWS_FULL_READ_COMMIT_SHARE)
      || now() - lastFull.at >= WINDOWS_FULL_READ_MAX_AGE_MS;
    if (needFull) {
      const signals = await readSignals({ platform, pagingSampleMs: 0 });
      lastFull = { at: now(), signals };
      return signals;
    }
    // Free memory now; the commit charge from the last full read (under 5 minutes old, and low then).
    return { ...lastFull!.signals, platform, totalMb, availableMb };
  };

  const compute = async (): Promise<MachineMemoryPressure> => {
    const signals = platform === "win32" ? await readWindows() : await readSignals({ platform, pagingSampleMs: 0 });
    return memoryPressureFromSignals(signals, now());
  };

  return {
    /** `fresh` skips the answer cache (right after a Close, to show what it freed). */
    get(options: { fresh?: boolean } = {}): Promise<MachineMemoryPressure> {
      if (!options.fresh && answer && now() - answer.at < ANSWER_TTL_MS) return answer.value;
      if (options.fresh && platform === "win32") lastFull = null;
      const value = compute();
      answer = { at: now(), value };
      value.catch(() => {
        if (answer?.value === value) answer = null;
      });
      return value;
    },
  };
}

let shared: ReturnType<typeof createMemoryPressureReader> | null = null;

/** The brain's one reader, shared by every project scope and client. */
export function memoryPressureReader(): ReturnType<typeof createMemoryPressureReader> {
  shared ??= createMemoryPressureReader();
  return shared;
}
