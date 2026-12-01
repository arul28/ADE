/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDeletedCloudComputers } from "./useDeletedCloudComputers";

const MINUTE = 60_000;

/**
 * The re-ask timer's bound (the performance rule): nothing runs while no
 * Activity surface shows an offline machine's rows, and while one does, one
 * saved-chats read per machine every 5 minutes, "deleted" included.
 */
describe("useDeletedCloudComputers", () => {
  const list = vi.fn(async (_args: { machineKey: string; limit: number }) => ({
    chats: [{ computer: { state: "deleted" } }],
    nextCursor: null,
  }));

  beforeEach(() => {
    vi.useFakeTimers();
    list.mockClear();
    (window as unknown as { ade: unknown }).ade = { cloud: { savedChats: { list } } };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads nothing while no offline rows show, and nothing once the surface closes", async () => {
    const { rerender, unmount } = renderHook(({ keys }) => useDeletedCloudComputers(keys), {
      initialProps: { keys: [] as string[] },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * MINUTE); });
    expect(list).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    rerender({ keys: ["machine-closes"] });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(list).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * MINUTE); });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("asks each shown machine again every 5 minutes, a deleted answer too", async () => {
    const { result } = renderHook(() => useDeletedCloudComputers(["machine-shown"]));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.has("machine-shown")).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(5 * MINUTE - 1_000); });
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(list).toHaveBeenCalledTimes(2);
    // One act() holds React's re-render until it ends: step a timer at a time.
    for (const calls of [3, 4]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * MINUTE); });
      expect(list).toHaveBeenCalledTimes(calls);
    }
  });
});
