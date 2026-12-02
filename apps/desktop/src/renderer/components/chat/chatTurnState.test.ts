import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentChatEvent, AgentChatEventEnvelope } from "../../../shared/types";
import { chatSendStartPhase, chatSendStartShowsStarting, composerSendStarting } from "./chatTurnState";
import {
  CHAT_SEND_START_ACCEPTED_MS,
  CHAT_SEND_START_MAX_MS,
  CHAT_SEND_START_MESSAGE_MS,
  clearAllChatSendStarts,
  clearChatSendStart,
  noteChatSendAccepted,
  noteChatSendMessageShown,
  noteChatSendStarting,
  peekChatSendStart,
  subscribeChatSendStarts,
} from "./chatSendStarts";

let clock = 0;
function envelope(event: AgentChatEvent): AgentChatEventEnvelope {
  clock += 1;
  return { sessionId: "chat-1", timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, clock)).toISOString(), event } as AgentChatEventEnvelope;
}
const userMessage = (clientSendId?: string) => envelope({ type: "user_message", text: "hi", ...(clientSendId ? { clientSendId } : {}) } as AgentChatEvent);
const started = (turnId: string) => envelope({ type: "status", turnStatus: "started", turnId } as AgentChatEvent);
const done = (turnId: string) => envelope({ type: "done", turnId, status: "completed" } as AgentChatEvent);
const failed = (turnId: string) => envelope({ type: "error", message: "boom", turnId } as AgentChatEvent);
const text = () => envelope({ type: "text", text: "…" } as AgentChatEvent);

describe("chatSendStartPhase", () => {
  // An earlier finished turn, then whatever the send's own events are.
  const history = () => [userMessage("old"), started("t0"), done("t0")];

  it.each([
    ["nothing of the send yet", () => [], "awaiting"],
    ["its message, no turn mark", () => [userMessage("send-1")], "starting"],
    ["its turn started", () => [userMessage("send-1"), started("t1"), text()], "running"],
    ["its turn already done (a fast turn)", () => [userMessage("send-1"), started("t1"), done("t1")], "ended"],
    ["an error before any start", () => [userMessage("send-1"), failed("t1")], "ended"],
    ["another send's message only", () => [userMessage("other")], "awaiting"],
  ] as const)("with %s after a finished turn: %s", (_label, tail, phase) => {
    const before = history();
    const baseline = { attemptId: "send-1", baselineMarkKey: null as string | null };
    // The baseline is the newest mark when the send went.
    noteChatSendStarting("chat-phase", "send-1", before);
    baseline.baselineMarkKey = peekChatSendStart("chat-phase")!.baselineMarkKey;
    clearAllChatSendStarts();
    expect(chatSendStartPhase([...before, ...tail()], baseline)).toBe(phase);
  });

  it.each([
    ["no new mark", () => [], "awaiting"],
    ["a turn started after the send", () => [envelope({ type: "user_message", text: "hi" } as AgentChatEvent), started("t1")], "running"],
    ["that turn done", () => [envelope({ type: "user_message", text: "hi" } as AgentChatEvent), started("t1"), done("t1")], "ended"],
  ] as const)("a host that writes no clientSendId, %s: %s", (_label, tail, phase) => {
    const before = [userMessage(), started("t0"), done("t0")];
    noteChatSendStarting("chat-old-host", "send-1", before);
    const start = peekChatSendStart("chat-old-host")!;
    clearAllChatSendStarts();
    expect(chatSendStartPhase([...before, ...tail()], start)).toBe(phase);
  });
});

describe("chatSendStartShowsStarting", () => {
  it.each([
    [{}, "awaiting", false, true],
    [{}, "starting", false, true],
    [{}, "running", false, false],
    [{}, "ended", false, false],
    [{}, null, false, false],
    // A queued send waits only while the account's queue still lists it.
    [{ viaQueue: true as const }, "awaiting", true, true],
    [{ viaQueue: true as const }, "awaiting", false, false],
    [{ viaQueue: true as const }, "starting", false, true],
  ] as const)("%o in %s (queue holds it: %s) shows starting: %s", (start, phase, queueHoldsIt, shows) => {
    expect(chatSendStartShowsStarting(start, phase, queueHoldsIt)).toBe(shows);
  });
});

describe("composerSendStarting", () => {
  const queuedSend = { attemptId: "send-q", viaQueue: true as const };
  it.each([
    ["a queued send the queue still holds", false, [{ messageId: "send-q", state: "queued" }], true],
    // A sign-in wait needs the person: no "Thinking".
    ["a queued send that waits for a sign-in", false, [{ messageId: "send-q", state: "waiting_for_sign_in" }], false],
    ["a queued send while a turn runs", true, [{ messageId: "send-q", state: "queued" }], false],
  ] as const)("%s shows starting: %s", (_name, turnActive, queuedOpen, shows) => {
    expect(composerSendStarting({
      turnActive,
      hasSession: true,
      computerGone: false,
      queuedOpen,
      awakeSendTurnHeldAsResting: false,
      start: queuedSend,
      phase: "awaiting",
    })).toBe(shows);
  });
});

describe("open sends", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  });
  afterEach(() => {
    clearAllChatSendStarts();
    vi.useRealTimers();
  });

  it("only the same attempt's failure clears it, and a Stop or an account change clears any", () => {
    noteChatSendStarting("chat-a", "send-1", []);
    clearChatSendStart("chat-a", "send-0");
    expect(peekChatSendStart("chat-a")?.attemptId).toBe("send-1");
    // A second send replaces the first; the first one's late failure leaves it.
    noteChatSendStarting("chat-a", "send-2", []);
    clearChatSendStart("chat-a", "send-1");
    expect(peekChatSendStart("chat-a")?.attemptId).toBe("send-2");
    clearChatSendStart("chat-a", "send-2");
    expect(peekChatSendStart("chat-a")).toBeNull();

    noteChatSendStarting("chat-a", "send-3", []);
    clearChatSendStart("chat-a");
    expect(peekChatSendStart("chat-a")).toBeNull();

    noteChatSendStarting("chat-a", "send-4", []);
    noteChatSendStarting("chat-b", "send-5", []);
    clearAllChatSendStarts();
    expect(peekChatSendStart("chat-a")).toBeNull();
    expect(peekChatSendStart("chat-b")).toBeNull();
  });

  it("expires on its own: sooner once the machine took it, later while the account's queue holds it", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeChatSendStarts(listener);
    noteChatSendStarting("direct", "send-d", []);
    noteChatSendStarting("queued", "send-q", []);
    noteChatSendAccepted("direct", "send-d");
    noteChatSendAccepted("queued", "send-q", { viaQueue: true });
    expect(peekChatSendStart("queued")?.viaQueue).toBe(true);

    vi.advanceTimersByTime(CHAT_SEND_START_ACCEPTED_MS - 1);
    expect(peekChatSendStart("direct")).not.toBeNull();
    listener.mockClear();
    vi.advanceTimersByTime(1);
    expect(peekChatSendStart("direct")).toBeNull();
    expect(listener).toHaveBeenCalled();
    expect(peekChatSendStart("queued")).not.toBeNull();

    vi.advanceTimersByTime(CHAT_SEND_START_MAX_MS - CHAT_SEND_START_ACCEPTED_MS);
    expect(peekChatSendStart("queued")).toBeNull();
    unsubscribe();
  });

  it("gives a send whose message showed its own time for the turn to start", () => {
    noteChatSendStarting("shown", "send-s", []);
    noteChatSendMessageShown("shown", "send-s");
    // The answer landing after the message does not cut that time short.
    noteChatSendAccepted("shown", "send-s");
    vi.advanceTimersByTime(CHAT_SEND_START_ACCEPTED_MS);
    expect(peekChatSendStart("shown")).not.toBeNull();
    vi.advanceTimersByTime(CHAT_SEND_START_MESSAGE_MS - CHAT_SEND_START_ACCEPTED_MS);
    expect(peekChatSendStart("shown")).toBeNull();
  });
});
