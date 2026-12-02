import { describe, expect, it, vi } from "vitest";
import { createMemoryPressureReader, memoryStressOf } from "./memoryPressure";
import type { HostMemorySignals } from "./hostMemorySignals";

function signals(partial: Partial<HostMemorySignals>): HostMemorySignals {
  return {
    platform: "linux", totalMb: 65_536, availableMb: 32_000, pressure: null, swapTotalMb: null, swapUsedMb: null,
    commitUsedMb: null, commitLimitMb: null, psiSomeAvg10: null, pagingOutMbPerSec: null, ...partial,
  };
}

describe("memoryStressOf", () => {
  it.each([
    // The PC that locked up: 99.3% of its commit limit.
    ["Windows at 99.3% commit", signals({ platform: "win32", commitUsedMb: 99_300, commitLimitMb: 100_000, availableMb: 20_000 }), "critical", ["commit"]],
    ["Windows at 86% commit, RAM fine", signals({ platform: "win32", commitUsedMb: 86_000, commitLimitMb: 100_000 }), "warn", ["commit"]],
    ["Windows at 70% commit", signals({ platform: "win32", commitUsedMb: 70_000, commitLimitMb: 100_000 }), "ok", []],
    ["any OS under 10% free", signals({ availableMb: 6_000 }), "warn", ["available"]],
    ["any OS under 5% free", signals({ availableMb: 3_000 }), "critical", ["available"]],
    // macOS raises `warn` with plenty free: not counted until under a quarter.
    ["macOS warn with 40% free", signals({ platform: "darwin", pressure: "warn", availableMb: 26_000 }), "ok", []],
    ["macOS warn with 20% free", signals({ platform: "darwin", pressure: "warn", availableMb: 13_000 }), "warn", ["os"]],
    ["macOS critical", signals({ platform: "darwin", pressure: "critical", availableMb: 30_000 }), "critical", ["os"]],
    ["macOS heavy swap with plenty free", signals({ platform: "darwin", swapUsedMb: 30_000, availableMb: 30_000 }), "ok", []],
    ["Linux PSI warn", signals({ pressure: "warn" }), "warn", ["os"]],
    ["Linux swap nearly full", signals({ swapTotalMb: 8_000, swapUsedMb: 7_500 }), "warn", ["swap"]],
    ["nothing read", signals({ availableMb: null }), "ok", []],
  ] as const)("%s", (_name, input, level, reasons) => {
    expect(memoryStressOf(input)).toEqual({ level, reasons });
  });
});

describe("createMemoryPressureReader on Windows", () => {
  const GB = 1024 * 1024 * 1024;

  it("starts PowerShell only when memory looks short, the last commit was high, or the last read is old", async () => {
    let at = 0;
    let free = 40 * GB;
    let commit = 50_000;
    const readSignals = vi.fn(async () => signals({ platform: "win32", totalMb: 65_536, availableMb: free / (1024 * 1024), commitUsedMb: commit, commitLimitMb: 100_000 }));
    const reader = createMemoryPressureReader({ platform: "win32", now: () => at, readSignals, freeBytes: () => free, totalBytes: () => 64 * GB });

    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(1);
    at += 20_000;
    await reader.get();
    // Plenty free and the last commit low: no PowerShell, the last commit reused.
    expect(readSignals).toHaveBeenCalledTimes(1);

    at += 20_000;
    commit = 90_000;
    free = 10 * GB;
    const short = await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(2);
    expect(short).toMatchObject({ level: "warn", reasons: ["commit"] });

    // The last commit read was high: read it every time now, even with RAM free again.
    at += 20_000;
    free = 40 * GB;
    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(3);

    // Within the 15 s answer cache: no read at all; `fresh` reads anyway.
    at += 1_000;
    await reader.get();
    expect(readSignals).toHaveBeenCalledTimes(3);
    await reader.get({ fresh: true });
    expect(readSignals).toHaveBeenCalledTimes(4);
  });
});
