import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickPromptHostRequest } from "../../../shared/quickPrompt";
import { createQuickPromptRelay } from "./quickPromptRelay";

const SUBMIT = { kind: "submit" as const, submit: { target: { kind: "cto" as const }, text: "hello", files: [], clientSendId: "send-1", projectKey: "/repo" } };
const SENT = {
  kind: "submit" as const,
  result: { ok: true as const, sent: { target: { kind: "cto" as const }, sessionId: "s1", projectName: "ADE", machineName: null } },
};

function harness(options: { liveHosts?: number[] } = {}) {
  const live = new Set(options.liveHosts ?? [7, 8]);
  const delivered: Array<{ hostId: number; request: QuickPromptHostRequest }> = [];
  let seq = 0;
  const relay = createQuickPromptRelay({
    send: (hostId, request) => {
      if (!live.has(hostId)) return false;
      delivered.push({ hostId, request });
      return true;
    },
    newId: () => `req-${++seq}`,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  return { relay, delivered, live };
}

describe("quick prompt relay", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("ends a send with window-closed the moment its project window goes, not after the timeout", async () => {
    const { relay, delivered } = harness();
    const pending = relay.request(7, SUBMIT, 90_000);
    expect(delivered).toHaveLength(1);

    relay.hostGone(7);
    await expect(pending).resolves.toEqual({ ok: false, reason: "window-closed" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers not-delivered at once when the window is already gone", async () => {
    const { relay } = harness({ liveHosts: [] });
    await expect(relay.request(7, SUBMIT, 90_000)).resolves.toEqual({ ok: false, reason: "not-delivered" });
  });

  it("times out a window that never answers", async () => {
    const { relay } = harness();
    const pending = relay.request(7, SUBMIT, 90_000);
    vi.advanceTimersByTime(90_000);
    await expect(pending).resolves.toEqual({ ok: false, reason: "timed-out" });
  });

  it("takes the answer only from the window it asked, once", async () => {
    const { relay, delivered } = harness();
    const pending = relay.request(7, SUBMIT, 90_000);
    const requestId = delivered[0]!.request.requestId;

    expect(relay.answer(8, requestId, SENT)).toBe(false);
    expect(relay.answer(7, requestId, { kind: "open", ok: true })).toBe(false);
    // Another window closing does not end this request.
    relay.hostGone(8);
    expect(relay.answer(7, requestId, SENT)).toBe(true);
    expect(relay.answer(7, requestId, SENT)).toBe(false);
    await expect(pending).resolves.toEqual({ ok: true, answer: SENT });
  });
});
