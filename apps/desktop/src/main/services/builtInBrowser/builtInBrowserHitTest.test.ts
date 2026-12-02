import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  createBrowserFocusedFrameInput,
  createBrowserPointFrameInput,
  FOCUSED_FRAME_GONE_MESSAGE,
  FOCUSED_FRAME_ROUTE_DEADLINE_MS,
  POINT_FRAME_GONE_MESSAGE,
  type BrowserPointFrameTarget,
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

/** A cross-site frame drawn at `content` (left, top, right, bottom) in its parent's viewport. */
type FrameLevel = { frameId: string; content: [number, number, number, number] };

/**
 * A tab whose point lies over a chain of cross-site frames: `chain[0]` is the
 * <iframe> the top document hits, `chain[1]` the one hit inside it, and so on;
 * past the chain the hit is a field. Each attach answers `<frameId>-session`.
 */
function fakePointTab(options: {
  chain: FrameLevel[];
  focused?: boolean;
  /** The top document's scroll offset. */
  pageY?: number;
  /** Past the chain, the hit is the document's own root element, which names its own frame. */
  rootElementNamesFrame?: boolean;
  noTarget?: string[];
  fail?: (call: Call) => Error | "hang" | null;
}) {
  const calls: Call[] = [];
  const sessionLevel = new Map<string | undefined, number>([[undefined, 0]]);
  const send: SendDebuggerCommand = async <T,>(_wc: WebContents, method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const call = { method, params, sessionId };
    calls.push(call);
    const failure = options.fail?.(call);
    if (failure === "hang") return new Promise<T>(() => {});
    if (failure) throw failure;
    const level = sessionLevel.get(sessionId) ?? 0;
    const owner = options.chain[level];
    if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { pageX: 0, pageY: level === 0 ? options.pageY ?? 0 : 0 } } as T;
    if (method === "DOM.getNodeForLocation") return { backendNodeId: 7 } as T;
    if (method === "DOM.describeNode") {
      if (owner) return { node: { nodeName: "IFRAME", frameId: owner.frameId } } as T;
      return (options.rootElementNamesFrame ? { node: { nodeName: "HTML", frameId: "TOP" } } : { node: { nodeName: "INPUT" } }) as T;
    }
    if (method === "DOM.getBoxModel") {
      // Past the chain, the hit element covers the whole viewport.
      const [left, top, right, bottom] = owner?.content ?? [0, 0, 1000, 1000];
      return { model: { content: [left, top, right, top, right, bottom, left, bottom], width: right - left, height: bottom - top } } as T;
    }
    if (method === "Target.attachToTarget") {
      const frameId = String(params.targetId);
      if (options.noTarget?.includes(frameId)) throw new Error("No target with given id found");
      const childSession = `${frameId}-session`;
      sessionLevel.set(childSession, options.chain.findIndex((entry) => entry.frameId === frameId) + 1);
      return { sessionId: childSession } as T;
    }
    return {} as T;
  };
  const wc = { isFocused: () => options.focused === true } as unknown as WebContents;
  return { calls, send, wc };
}

const clickAt = (send: SendDebuggerCommand, wc: WebContents, point: { x: number; y: number }) =>
  async (target: BrowserPointFrameTarget | null) => {
    const at = target?.point ?? point;
    await send(wc, "Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y }, target?.sessionId);
  };

const clicks = (calls: Call[]) => calls
  .filter((call) => call.method === "Input.dispatchMouseEvent")
  .map((call) => ({ sessionId: call.sessionId, x: call.params.x, y: call.params.y }));

describe("createBrowserPointFrameInput", () => {
  const CARD: FrameLevel = { frameId: "card", content: [50, 80, 450, 240] };

  it.each<{
    name: string;
    chain: FrameLevel[];
    point: { x: number; y: number };
    expected: { sessionId: string | undefined; x: number; y: number };
    attaches: string[];
    boxLayout?: { width: number; height: number };
  }>([
    { name: "over the page itself", chain: [], point: { x: 100, y: 120 }, expected: { sessionId: undefined, x: 100, y: 120 }, attaches: [] },
    {
      name: "over a cross-site frame, at frame-local pixels",
      chain: [CARD],
      point: { x: 100, y: 120 },
      expected: { sessionId: "card-session", x: 50, y: 40 },
      attaches: ["card-session"],
    },
    {
      name: "over a frame inside a cross-site frame",
      chain: [{ frameId: "checkout", content: [50, 80, 450, 380] }, { frameId: "card", content: [10, 20, 310, 60] }],
      point: { x: 100, y: 120 },
      expected: { sessionId: "card-session", x: 40, y: 20 },
      attaches: ["checkout-session", "card-session"],
    },
    {
      name: "over a scaled cross-site frame",
      chain: [{ frameId: "card", content: [50, 80, 250, 160] }],
      point: { x: 100, y: 120 },
      // Drawn at half its 400x160 layout size.
      boxLayout: { width: 400, height: 160 },
      expected: { sessionId: "card-session", x: 100, y: 80 },
      attaches: ["card-session"],
    },
    { name: "over a cross-site frame's border", chain: [CARD], point: { x: 45, y: 120 }, expected: { sessionId: undefined, x: 45, y: 120 }, attaches: [] },
  ])("sends an unfocused tab's click to the deepest cross-site frame under it: $name", async ({ chain, point, expected, attaches, boxLayout }) => {
    const tab = fakePointTab({ chain });
    const send: SendDebuggerCommand = boxLayout
      ? async <T,>(wc: WebContents, method: string, params?: Record<string, unknown>, sessionId?: string) => {
        const answer = await tab.send<T>(wc, method, params, sessionId);
        if (method !== "DOM.getBoxModel") return answer;
        const model = (answer as { model: { content: number[] } }).model;
        // Layout size larger than drawn: the border quad is the content quad here.
        return { model: { ...model, border: model.content, ...boxLayout } } as T;
      }
      : tab.send;
    const router = createBrowserPointFrameInput({ sendDebuggerCommand: send, logger: () => null });

    await router.withPointSession(tab.wc, point, clickAt(tab.send, tab.wc, point));

    expect(clicks(tab.calls)).toEqual([expected]);
    // Every frame session attached for the click is let go afterwards, innermost first.
    expect(detached(tab.calls)).toEqual(attaches.slice().reverse());
  });

  it("hit-tests a scrolled page in document pixels but clicks the frame in its own viewport pixels", async () => {
    const tab = fakePointTab({ chain: [CARD], pageY: 300 });
    const router = createBrowserPointFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withPointSession(tab.wc, { x: 100, y: 120 }, clickAt(tab.send, tab.wc, { x: 100, y: 120 }));

    const lookup = tab.calls.find((call) => call.method === "DOM.getNodeForLocation" && !call.sessionId);
    expect(lookup?.params).toMatchObject({ x: 100, y: 420 });
    expect(clicks(tab.calls)).toEqual([{ sessionId: "card-session", x: 50, y: 40 }]);
  });

  it("leaves a focused tab's click on its own session without looking for frames", async () => {
    const tab = fakePointTab({ chain: [CARD], focused: true });
    const router = createBrowserPointFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withPointSession(tab.wc, { x: 100, y: 120 }, clickAt(tab.send, tab.wc, { x: 100, y: 120 }));

    expect(tab.calls.map((call) => call.method)).toEqual(["Input.dispatchMouseEvent"]);
    expect(clicks(tab.calls)).toEqual([{ sessionId: undefined, x: 100, y: 120 }]);
  });

  it.each([
    { name: "the hit is the document's own root element", options: { chain: [], rootElementNamesFrame: true } },
    { name: "the frame has no target of its own", options: { chain: [CARD], noTarget: ["card"] } },
  ])("clicks the page itself when $name", async ({ options }) => {
    const tab = fakePointTab(options);
    const router = createBrowserPointFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await router.withPointSession(tab.wc, { x: 100, y: 120 }, clickAt(tab.send, tab.wc, { x: 100, y: 120 }));

    expect(clicks(tab.calls)).toEqual([{ sessionId: undefined, x: 100, y: 120 }]);
    expect(detached(tab.calls)).toEqual([]);
  });

  it("falls back to the tab's own session when finding the frame misses the deadline", async () => {
    vi.useFakeTimers();
    try {
      const tab = fakePointTab({
        chain: [CARD],
        fail: (call) => call.method === "DOM.describeNode" ? "hang" : null,
      });
      const router = createBrowserPointFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

      const done = router.withPointSession(tab.wc, { x: 100, y: 120 }, clickAt(tab.send, tab.wc, { x: 100, y: 120 }));
      await vi.advanceTimersByTimeAsync(FOCUSED_FRAME_ROUTE_DEADLINE_MS);
      await done;

      expect(clicks(tab.calls)).toEqual([{ sessionId: undefined, x: 100, y: 120 }]);
      expect(tab.calls.some((call) => call.method === "Target.attachToTarget")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails clearly, without retrying on the tab's session, when the frame goes away mid-click", async () => {
    const tab = fakePointTab({
      chain: [CARD],
      fail: (call) => call.method === "Input.dispatchMouseEvent" && call.sessionId ? new Error("No session with given id") : null,
    });
    const router = createBrowserPointFrameInput({ sendDebuggerCommand: tab.send, logger: () => null });

    await expect(router.withPointSession(tab.wc, { x: 100, y: 120 }, clickAt(tab.send, tab.wc, { x: 100, y: 120 })))
      .rejects.toThrow(POINT_FRAME_GONE_MESSAGE);

    expect(clicks(tab.calls)).toEqual([{ sessionId: "card-session", x: 50, y: 40 }]);
    expect(detached(tab.calls)).toEqual(["card-session"]);
  });
});
