/* @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalAde = globalThis.window.ade;
const listMachines = vi.fn();

function listOf(machine: Record<string, unknown>) {
  return { state: "ok", machines: [{ instanceId: "i-1", machineKey: "mk-1", ...machine }] };
}

/** A surface that wants the settle re-reads opens on a fresh window. */
async function openSurface() {
  vi.resetModules();
  const { useCloudMachines } = await import("./useCloudMachines");
  const view = renderHook(() => useCloudMachines(true));
  await vi.advanceTimersByTimeAsync(0);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  listMachines.mockReset();
  globalThis.window.ade = {
    cloud: { listMachines, onStatusChanged: () => () => undefined },
  } as unknown as typeof window.ade;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.window.ade = originalAde;
});

describe("useCloudMachines settle re-reads", () => {
  // A Mac's `state` is the server's status, which reads "stopped" while it saves its drive or waits in the queue.
  it.each([
    ["a Mac saving its drive", { state: "stopped", mac: { state: "stopping" } }, true],
    ["a Mac waiting in the queue", { state: "stopped", mac: { state: "queued" } }, true],
    ["a Linux computer going to sleep", { state: "stopping" }, true],
    ["a stopped Mac", { state: "stopped", mac: { state: "stopped" } }, false],
    ["a Mac whose start failed", { state: "stopped", mac: { state: "stopped", startFailed: true } }, false],
    ["a running Mac", { state: "running", mac: { state: "running" } }, false],
  ])("%s", async (_name, machine, rereads) => {
    listMachines.mockResolvedValue(listOf(machine));
    const view = await openSurface();
    expect(listMachines).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(listMachines).toHaveBeenCalledTimes(rereads ? 2 : 1);
    view.unmount();
  });

  it("slows after a minute and ends when the Mac rests", async () => {
    listMachines.mockResolvedValue(listOf({ state: "stopped", mac: { state: "stopping" } }));
    const view = await openSurface();
    // Every 4 s for the first minute: the read at 0 s and fifteen more.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listMachines).toHaveBeenCalledTimes(16);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(listMachines).toHaveBeenCalledTimes(16);
    listMachines.mockResolvedValue(listOf({ state: "stopped", mac: { state: "stopped" } }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(listMachines).toHaveBeenCalledTimes(17);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(listMachines).toHaveBeenCalledTimes(17);
    view.unmount();
  });
});
