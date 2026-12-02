import { describe, expect, it } from "vitest";
import type { AgentChatEventEnvelope } from "../../../shared/types";
import { deriveRuntimeState } from "./chatRuntimeState";
import {
  appendNewerChatHistoryPage,
  detachedLiveBufferSeed,
  isChatHistoryWindowPage,
  mergeOlderChatHistoryPageWithCap,
  newerHistoryCursorAfterTailTrim,
  noteChatHistoryRowOffsets,
  planChatHistoryWindowJump,
  type ChatHistoryWindowPage,
} from "./chatHistoryWindow";

/**
 * A transcript of `count` rows, 100 bytes each: row `n` has sequence `n`,
 * starts at byte `(n - 1) * 100` and is dated `n` seconds after 10:00.
 */
function row(sequence: number): AgentChatEventEnvelope {
  return {
    sessionId: "session-1",
    timestamp: new Date(Date.UTC(2026, 5, 10, 10, 0, sequence)).toISOString(),
    sequence,
    event: { type: "text", text: `row-${sequence}` },
  };
}
const offsetOf = (sequence: number) => (sequence - 1) * 100;
const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => row(from + index));
const sequences = (events: readonly AgentChatEventEnvelope[]) => events.map((entry) => entry.sequence ?? entry.event.type);

/** The host's page of rows `from..to` of a transcript `total` rows long. */
function page(from: number, to: number, total: number): ChatHistoryWindowPage {
  const events = rows(from, to);
  return {
    events,
    envelopeStartOffsets: events.map((entry) => offsetOf(entry.sequence!)),
    startOffset: offsetOf(from),
    hasMore: from > 1,
    endOffset: offsetOf(to + 1),
    hasNewer: to < total,
  };
}

const CAPS = { maxEvents: 1_000, maxBytes: Number.POSITIVE_INFINITY };

describe("planChatHistoryWindowJump", () => {
  // The live tail holds rows 900..1000 (cursor at row 900) of a 1,000-row chat.
  const tail = () => rows(900, 1_000);
  const tailCursor = offsetOf(900);

  it("detaches to a window far back, with cursors both ways across the gap", () => {
    const plan = planChatHistoryWindowJump({
      window: page(95, 400, 1_000),
      held: tail(),
      heldOlderCursor: tailCursor,
      heldDetached: false,
      ...CAPS,
    });
    expect(plan.kind).toBe("detach");
    expect(sequences(plan.events)).toEqual(sequences(rows(95, 400)));
    expect(plan.olderCursor).toBe(offsetOf(95));
    expect(plan.newerCursor).toBe(offsetOf(401));
  });

  it("joins a window that reaches the held rows above them, with no gap and no duplicate", () => {
    const plan = planChatHistoryWindowJump({
      window: page(700, 950, 1_000),
      held: tail(),
      heldOlderCursor: tailCursor,
      heldDetached: false,
      ...CAPS,
    });
    expect(plan.kind).toBe("join");
    expect(sequences(plan.events)).toEqual(sequences(rows(700, 1_000)));
    expect(plan.olderCursor).toBe(offsetOf(700));
    expect(plan.newerCursor).toBeNull();
  });

  it("joins a window that reached the transcript's end even when the held position is unknown", () => {
    const plan = planChatHistoryWindowJump({
      window: page(850, 1_000, 1_000),
      held: tail(),
      heldOlderCursor: null,
      heldDetached: false,
      ...CAPS,
    });
    expect(plan.kind).toBe("join");
    expect(sequences(plan.events)).toEqual(sequences(rows(850, 1_000)));
  });

  it("keeps the held position when the window is not older than the held rows", () => {
    const plan = planChatHistoryWindowJump({
      window: page(950, 1_000, 1_000),
      held: tail(),
      heldOlderCursor: tailCursor,
      heldDetached: false,
      ...CAPS,
    });
    expect(plan.kind).toBe("join");
    expect(plan.olderCursor).toBe(tailCursor);
    expect(sequences(plan.events)).toEqual(sequences(tail()));
  });

  it("rejoins the live tail from a detached slice when the window reaches the end, keeping the buffered live rows", () => {
    const plan = planChatHistoryWindowJump({
      window: page(950, 1_000, 1_000),
      held: rows(100, 300),
      heldOlderCursor: offsetOf(100),
      heldDetached: true,
      buffered: rows(990, 1_003),
      ...CAPS,
    });
    expect(plan.kind).toBe("rejoin");
    expect(sequences(plan.events)).toEqual(sequences(rows(950, 1_003)));
    expect(plan.newerCursor).toBeNull();
    expect(plan.olderCursor).toBe(offsetOf(950));
  });

  it("replaces a detached slice with another far window, never joining the two", () => {
    const plan = planChatHistoryWindowJump({
      window: page(500, 600, 1_000),
      held: rows(100, 300),
      heldOlderCursor: offsetOf(100),
      heldDetached: true,
      ...CAPS,
    });
    expect(plan.kind).toBe("detach");
    expect(sequences(plan.events)).toEqual(sequences(rows(500, 600)));
  });

  it("reports a join over the resident cap", () => {
    const plan = planChatHistoryWindowJump({
      window: page(700, 950, 1_000),
      held: tail(),
      heldOlderCursor: tailCursor,
      heldDetached: false,
      maxEvents: 200,
      maxBytes: Number.POSITIVE_INFINITY,
    });
    expect(plan.kind).toBe("join");
    expect(plan.hitResidentCap).toBe(true);
    expect(plan.events).toHaveLength(200);
    expect(plan.events[0]!.sequence).toBe(700);
    // The dropped live-tail rows carry no offsets: newer paging starts at the
    // newest kept row with one, so no dropped row is skipped.
    expect(plan.newerCursor).toBe(offsetOf(899));
    const next = appendNewerChatHistoryPage({
      page: page(899, 1_000, 1_000),
      held: plan.events,
      heldOlderCursor: plan.olderCursor,
      ...CAPS,
    });
    expect(sequences(next.events)).toEqual(sequences(rows(700, 1_000)));
  });

  it("pages newer from the first row a capped detach dropped, not past them", () => {
    const plan = planChatHistoryWindowJump({
      window: page(100, 400, 1_000),
      held: rows(900, 1_000),
      heldOlderCursor: offsetOf(900),
      heldDetached: false,
      maxEvents: 100,
      maxBytes: Number.POSITIVE_INFINITY,
    });
    expect(plan.kind).toBe("detach");
    expect(sequences(plan.events)).toEqual(sequences(rows(100, 199)));
    expect(plan.newerCursor).toBe(offsetOf(200));
  });
});

describe("appendNewerChatHistoryPage", () => {
  it("pages newer from a detached window until it rejoins the live tail with the buffered rows", () => {
    const jump = planChatHistoryWindowJump({
      window: page(100, 200, 400),
      held: rows(350, 400),
      heldOlderCursor: offsetOf(350),
      heldDetached: false,
      ...CAPS,
    });
    expect(jump.kind).toBe("detach");
    // Live rows that came while the window was detached, some also on disk.
    const buffered = rows(395, 405);

    const first = appendNewerChatHistoryPage({
      page: page(201, 300, 400),
      held: jump.events,
      buffered,
      heldOlderCursor: jump.olderCursor,
      ...CAPS,
    });
    expect(first.rejoined).toBe(false);
    expect(first.newerCursor).toBe(offsetOf(301));
    expect(first.olderCursor).toBe(offsetOf(100));
    expect(sequences(first.events)).toEqual(sequences(rows(100, 300)));

    const last = appendNewerChatHistoryPage({
      page: page(301, 400, 400),
      held: first.events,
      buffered,
      heldOlderCursor: first.olderCursor,
      ...CAPS,
    });
    expect(last.rejoined).toBe(true);
    expect(last.newerCursor).toBeNull();
    expect(sequences(last.events)).toEqual(sequences(rows(100, 405)));
  });

  it("keeps the window inside the cap, moving the older cursor to the oldest row still held", () => {
    const held = rows(100, 200);
    noteChatHistoryRowOffsets(held, held.map((entry) => offsetOf(entry.sequence!)));
    const next = appendNewerChatHistoryPage({
      page: page(201, 260, 1_000),
      held,
      heldOlderCursor: offsetOf(100),
      maxEvents: 100,
      maxBytes: Number.POSITIVE_INFINITY,
    });
    expect(next.trimmedHead).toBe(true);
    expect(next.events.length).toBeLessThanOrEqual(100);
    const head = next.events[0]!.sequence!;
    expect(next.olderCursor).toBe(offsetOf(head));
    expect(next.events.at(-1)!.sequence).toBe(260);
  });

  it("keeps an unanswered approval when the cap drops the window's head", () => {
    const approval: AgentChatEventEnvelope = {
      sessionId: "session-1",
      timestamp: new Date(Date.UTC(2026, 5, 10, 9, 0, 0)).toISOString(),
      sequence: 1,
      event: { type: "approval_request", itemId: "approval-1", kind: "tool_call", description: "Run it?", turnId: "turn-1" },
    } as AgentChatEventEnvelope;
    const held = [approval, ...rows(2, 50)];
    const next = appendNewerChatHistoryPage({
      page: page(51, 120, 1_000),
      held,
      heldOlderCursor: 0,
      maxEvents: 40,
      maxBytes: Number.POSITIVE_INFINITY,
    });
    expect(next.trimmedHead).toBe(true);
    expect(next.events[0]).toBe(approval);
  });
});

describe("detachedLiveBufferSeed", () => {
  it("keeps the open cards, the queued steers and the turn state of the rows a detach replaces", () => {
    let sequence = 0;
    const at = (event: Record<string, unknown>): AgentChatEventEnvelope => {
      sequence += 1;
      return {
        sessionId: "session-1",
        timestamp: new Date(Date.UTC(2026, 5, 10, 10, 0, sequence)).toISOString(),
        sequence,
        event,
      } as AgentChatEventEnvelope;
    };
    const approval = (itemId: string, turnId: string) => at({
      type: "approval_request", itemId, kind: "command", description: "Run it?", turnId,
    });
    const held = [
      at({ type: "status", turnStatus: "started", turnId: "turn-1" }),
      approval("answered", "turn-1"),
      at({ type: "pending_input_resolved", itemId: "answered", resolution: "accepted" }),
      approval("swept", "turn-1"),
      at({ type: "tool_result", itemId: "swept", tool: "shell", result: "ok" }),
      approval("open", "turn-1"),
      at({ type: "user_message", text: "later, please", steerId: "steer-open", deliveryState: "queued" }),
      at({ type: "user_message", text: "now", steerId: "steer-sent", deliveryState: "queued" }),
      at({ type: "user_message", text: "now", steerId: "steer-sent", deliveryState: "delivered" }),
      ...rows(1_000, 1_040),
    ];
    const state = deriveRuntimeState(held);
    const seed = detachedLiveBufferSeed(held, state);
    const fromSeed = deriveRuntimeState(seed);

    expect(fromSeed.turnActive).toBe(state.turnActive);
    expect(fromSeed.pendingInputs).toEqual(state.pendingInputs);
    expect(fromSeed.pendingSteers).toEqual(state.pendingSteers);
    expect(state.pendingSteers.map((entry) => entry.steerId)).toEqual(["steer-open"]);
    expect(seed.length).toBeLessThan(15);
  });
});

describe("newerHistoryCursorAfterTailTrim", () => {
  it("moves the newer cursor back to the first row an older page's cap dropped", () => {
    const window = page(500, 600, 1_000);
    noteChatHistoryRowOffsets(window.events, window.envelopeStartOffsets);
    const older = rows(400, 499);
    const merged = mergeOlderChatHistoryPageWithCap({ older, existing: window.events, maxEvents: 150 });
    expect(merged.hitResidentCap).toBe(true);
    const untrimmed = [...older, ...window.events];
    expect(newerHistoryCursorAfterTailTrim(untrimmed, merged.events)).toBe(offsetOf(550));
  });

  it("knows no position for dropped rows without offsets", () => {
    const held = rows(1, 10);
    expect(newerHistoryCursorAfterTailTrim(held, held.slice(0, 5))).toBeNull();
  });
});

describe("isChatHistoryWindowPage", () => {
  it.each([
    { name: "a window answer", page: { endOffset: 10, hasNewer: true }, expected: true },
    { name: "an older host's plain page", page: {}, expected: false },
    { name: "a saved copy's page", page: { endOffset: 10, savedCopy: true }, expected: false },
  ])("tells $name", ({ page: extra, expected }) => {
    expect(isChatHistoryWindowPage({
      sessionId: "session-1",
      events: [],
      startOffset: 0,
      hasMore: false,
      sessionFound: true,
      ...extra,
    })).toBe(expected);
  });
});
