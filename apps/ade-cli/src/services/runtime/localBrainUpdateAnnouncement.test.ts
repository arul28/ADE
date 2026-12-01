import { afterEach, describe, expect, it, vi } from "vitest";
import { announceUpdateTransitionToLocalBrain } from "./localBrainUpdateAnnouncement";

describe("announceUpdateTransitionToLocalBrain", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells a listening brain about the install and hangs up", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const close = vi.fn();
    const accepted = await announceUpdateTransitionToLocalBrain(
      "/tmp/brain.sock",
      { kind: "installing", targetVersion: "2.0.0", budgetMs: 1_500 },
      async () => ({
        request: (async (method: string, params: unknown) => {
          requests.push({ method, params });
          return method === "machine.reportUpdateTransition" ? { accepted: true } : {};
        }) as never,
        close,
      }),
    );
    expect(accepted).toBe(true);
    expect(requests.at(-1)).toEqual({
      method: "machine.reportUpdateTransition",
      params: { kind: "installing", targetVersion: "2.0.0", budgetMs: 1_500 },
    });
    expect(close).toHaveBeenCalled();
  });

  it.each([
    ["no brain is listening", () => Promise.reject(new Error("ENOENT"))],
    ["the brain never answers", () => new Promise<never>(() => {})],
  ])("returns within its budget when %s", async (_label, connect) => {
    vi.useFakeTimers();
    let answer: boolean | null = null;
    void announceUpdateTransitionToLocalBrain(
      "/tmp/brain.sock",
      { kind: "installing", targetVersion: "2.0.0", budgetMs: 1_500 },
      connect as never,
    ).then((value) => {
      answer = value;
    });
    await vi.advanceTimersByTimeAsync(1_800);
    expect(answer).toBe(false);
  });
});
