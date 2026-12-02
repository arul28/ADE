import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  createBrowserFocusedFrameInput,
  FOCUSED_FRAME_GONE_MESSAGE,
  FOCUSED_FRAME_ROUTE_DEADLINE_MS,
  type SendDebuggerCommand,
} from "./builtInBrowserHitTest";

type Call = { method: string; params: Record<string, unknown>; sessionId?: string };

/**
 * A tab whose focus sits in a chain of cross-site frames: `chain[0]` is the
 * frame the top document focuses, `chain[1]` the one that frame focuses, and
 * so on. Each attach answers `<frameId>-session`.
 */
function fakeTab(options: {
  chain: string[];
  focused?: boolean;
  /** Frames with no target of their own (a same-process sandboxed frame). */
  noTarget?: string[];
  /** Fails a command, or holds it forever with "hang". */
  fail?: (call: Call) => Error | "hang" | null;
}) {
  const calls: Call[] = [];
  const sessionFrame = new Map<string | undefined, number>([[undefined, 0]]);
  const send: SendDebuggerCommand = async <T,>(_wc: WebContents, method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const call = { method, params, sessionId };
    calls.push(call);
    const failure = options.fail?.(call);
    if (failure === "hang") return new Promise<T>(() => {});
    if (failure) throw failure;
    const level = sessionFrame.get(sessionId) ?? 0;
    if (method === "Runtime.evaluate") {
      return (level < options.chain.length ? { result: { objectId: `focused-${level}` } } : { result: { type: "object" } }) as T;
    }
    if (method === "DOM.describeNode") return { node: { frameId: options.chain[level] } } as T;
    if (method === "Target.attachToTarget") {
      const frameId = String(params.targetId);
      if (options.noTarget?.includes(frameId)) throw new Error("No target with given id found");
      const childSession = `${frameId}-session`;
      sessionFrame.set(childSession, options.chain.indexOf(frameId) + 1);
      return { sessionId: childSession } as T;
    }
    return {} as T;
  };
  const wc = { isFocused: () => options.focused === true } as unknown as WebContents;
  return { calls, send, wc };
}

const typeHello = (send: SendDebuggerCommand, wc: WebContents) => async (sessionId: string | undefined) => {
  await send(wc, "Input.insertText", { text: "hello" }, sessionId);
};

const inputSessions = (calls: Call[]) => calls.filter((call) => call.method.startsWith("Input.")).map((call) => call.sessionId);
const detached = (calls: Call[]) => calls.filter((call) => call.method === "Target.detachFromTarget").map((call) => call.params.sessionId);

describe("createBrowserFocusedFrameInput", () => {
  it.each([
    { name: "focus in the top document", chain: [], expected: undefined, attaches: [] },
    { name: "a cross-site frame", chain: ["card"], expected: "card-session", attaches: ["card-session"] },
    { name: "a frame inside a cross-site frame", chain: ["checkout", "card"], expected: "card-session", attaches: ["checkout-session", "card-session"] },
  ])("sends an unfocused tab's input to the frame holding focus: $name", async ({ chain, expected, attaches }) => {
    const tab = fakeTab({ chain });
    const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withInputSession(tab.wc, typeHello(tab.send, tab.wc));

    expect(inputSessions(tab.calls)).toEqual([expected]);
    // Every frame session attached for the input is let go afterwards, innermost first.
    expect(detached(tab.calls)).toEqual(attaches.slice().reverse());
  });

  it("leaves a focused tab's input on its own session without looking for frames", async () => {
    const tab = fakeTab({ chain: ["card"], focused: true });
    const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withInputSession(tab.wc, typeHello(tab.send, tab.wc));

    expect(tab.calls.map((call) => call.method)).toEqual(["Input.insertText"]);
    expect(inputSessions(tab.calls)).toEqual([undefined]);
  });

  it("stops at the deepest frame it can attach to", async () => {
    const tab = fakeTab({ chain: ["checkout", "sandboxed"], noTarget: ["sandboxed"] });
    const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withInputSession(tab.wc, typeHello(tab.send, tab.wc));

    expect(inputSessions(tab.calls)).toEqual(["checkout-session"]);
    expect(detached(tab.calls)).toEqual(["checkout-session"]);
  });

  it("falls back to the tab's own session when finding the frame misses the deadline", async () => {
    vi.useFakeTimers();
    try {
      const tab = fakeTab({
        chain: ["card"],
        fail: (call) => call.method === "DOM.describeNode" ? "hang" : null,
      });
      const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

      const done = router.withInputSession(tab.wc, typeHello(tab.send, tab.wc));
      await vi.advanceTimersByTimeAsync(FOCUSED_FRAME_ROUTE_DEADLINE_MS);
      await done;

      expect(inputSessions(tab.calls)).toEqual([undefined]);
      expect(tab.calls.some((call) => call.method === "Target.attachToTarget")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the tab's own session when the frame search fails", async () => {
    const tab = fakeTab({
      chain: ["card"],
      fail: (call) => call.method === "Runtime.evaluate" ? new Error("Execution context was destroyed.") : null,
    });
    const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withInputSession(tab.wc, typeHello(tab.send, tab.wc));

    expect(inputSessions(tab.calls)).toEqual([undefined]);
  });

  it("fails clearly, without retrying on the tab's session, when the frame goes away mid-input", async () => {
    const tab = fakeTab({
      chain: ["card"],
      fail: (call) => call.method === "Input.insertText" && call.sessionId ? new Error("No session with given id") : null,
    });
    const router = createBrowserFocusedFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await expect(router.withInputSession(tab.wc, typeHello(tab.send, tab.wc))).rejects.toThrow(FOCUSED_FRAME_GONE_MESSAGE);

    // The rest of the text never lands in another document.
    expect(inputSessions(tab.calls)).toEqual(["card-session"]);
    expect(detached(tab.calls)).toEqual(["card-session"]);
  });
});
