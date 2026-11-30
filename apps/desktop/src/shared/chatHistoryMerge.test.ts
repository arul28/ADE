import { describe, expect, it } from "vitest";

import type { AgentChatEventEnvelope } from "./types/chat";
import {
  agentChatEventIdentityKey,
  captureAgentChatHistoryArrivalWatermark,
  mergeAgentChatHistorySnapshot,
  mergeAgentChatLiveEvents,
} from "./chatHistoryMerge";
import { unresolvedApprovalRequestEnvelopes } from "./chatPendingInputRetention";

function envelope(timestamp: string, text: string): AgentChatEventEnvelope {
  return {
    sessionId: "session-1",
    timestamp,
    event: { type: "text", text },
  };
}

function toolEnvelope(
  timestamp: string,
  event: AgentChatEventEnvelope["event"],
): AgentChatEventEnvelope {
  return { sessionId: "session-1", timestamp, event };
}

describe("chat history ordering", () => {
  it("caches serialized identity across long-thread merge passes", () => {
    let serializations = 0;
    const cached = {
      sessionId: "session-1",
      timestamp: "2026-07-29T10:00:00.000Z",
      event: {
        type: "text",
        text: "cached",
        toJSON: () => {
          serializations += 1;
          return { type: "text", text: "cached" };
        },
      },
    } as unknown as AgentChatEventEnvelope;

    expect(agentChatEventIdentityKey(cached)).toBe(agentChatEventIdentityKey(cached));
    expect(serializations).toBe(1);
    expect(mergeAgentChatLiveEvents([cached], [cached])).toEqual([cached]);
    expect(serializations).toBe(1);
  });

  it("keeps the append-only live path stable and deduped", () => {
    const first = envelope("2026-07-29T10:00:00.000Z", "first");
    const second = envelope("2026-07-29T10:00:01.000Z", "second");
    const existing = [first];

    expect(mergeAgentChatLiveEvents(existing, [first])).toBe(existing);
    expect(mergeAgentChatLiveEvents(existing, [second])).toEqual([first, second]);
  });

  it("upserts streamed tool input in place without losing its completed result", () => {
    const call = toolEnvelope("2026-07-29T10:00:00.000Z", {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-1", logicalItemId: "logical-1", turnId: "turn-1",
    });
    const result = toolEnvelope("2026-07-29T10:00:02.000Z", {
      type: "tool_result", tool: "bash", result: "passed", itemId: "call-1", logicalItemId: "logical-1",
      turnId: "turn-1", status: "completed",
    });
    const updated = toolEnvelope("2026-07-29T10:00:03.000Z", {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-1",
      logicalItemId: "logical-1", turnId: "turn-1",
    });

    const merged = mergeAgentChatLiveEvents([call, result], [updated]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ timestamp: call.timestamp, event: { type: "tool_call", args: { command: "npm test" } } });
    expect(merged[1]).toBe(result);
  });

  it("keeps resends and replays deduped across several live merges of one thread", () => {
    const call = (itemId: string, timestamp: string, args: Record<string, unknown>) => toolEnvelope(timestamp, {
      type: "tool_call", tool: "bash", args, itemId, logicalItemId: itemId, turnId: "turn-1",
    });
    const first = call("call-1", "2026-07-29T10:00:00.000Z", {});
    const text = envelope("2026-07-29T10:00:01.000Z", "working");

    // A call and its own resend arrive in one batch: one row, the later payload.
    const second = call("call-2", "2026-07-29T10:00:02.000Z", {});
    const secondResent = call("call-2", "2026-07-29T10:00:03.000Z", { command: "npm test" });
    const once = mergeAgentChatLiveEvents([first, text], [second, secondResent]);
    expect(once).toHaveLength(3);
    expect(once[2]).toMatchObject({ timestamp: second.timestamp, event: { itemId: "call-2", args: { command: "npm test" } } });

    // A later batch resends the oldest call of the merged list.
    const twice = mergeAgentChatLiveEvents(once, [call("call-1", "2026-07-29T10:00:04.000Z", { command: "ls" })]);
    expect(twice).toHaveLength(3);
    expect(twice[0]).toMatchObject({ timestamp: first.timestamp, event: { itemId: "call-1", args: { command: "ls" } } });
    expect(twice[1]).toBe(text);
    expect(twice[2]).toBe(once[2]);

    // A replay of rows the list already holds changes nothing.
    expect(mergeAgentChatLiveEvents(twice, [text, twice[0]!, twice[2]!])).toBe(twice);
    const tail = envelope("2026-07-29T10:00:05.000Z", "done");
    expect(mergeAgentChatLiveEvents(twice, [text, tail])).toEqual([...twice, tail]);
  });

  it("drops a preexisting tool result omitted by the authoritative snapshot", () => {
    const call = toolEnvelope("2026-07-29T10:00:00.000Z", {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-2", logicalItemId: "logical-2", turnId: "turn-2",
    });
    const result = toolEnvelope("2026-07-29T10:00:02.000Z", {
      type: "tool_result", tool: "bash", result: "passed", itemId: "call-2", logicalItemId: "logical-2",
      turnId: "turn-2", status: "completed",
    });
    const updated = toolEnvelope("2026-07-29T10:00:03.000Z", {
      type: "tool_call", tool: "bash", args: { command: "pnpm test" }, itemId: "call-2",
      logicalItemId: "logical-2", turnId: "turn-2",
    });

    const arrivalWatermark = captureAgentChatHistoryArrivalWatermark([call, result]);
    const merged = mergeAgentChatHistorySnapshot([updated], [call, result], { arrivalWatermark });

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ event: { type: "tool_call", args: { command: "pnpm test" } } });
  });

  it("retains a tool result that arrives while history is loading", () => {
    const call = toolEnvelope("2026-07-29T10:00:00.000Z", {
      type: "tool_call", tool: "bash", args: { command: "pnpm test" }, itemId: "call-3",
      logicalItemId: "logical-3", turnId: "turn-3",
    });
    const result = toolEnvelope("2026-07-29T10:00:02.000Z", {
      type: "tool_result", tool: "bash", result: "passed", itemId: "call-3", logicalItemId: "logical-3",
      turnId: "turn-3", status: "completed",
    });
    const tail = envelope("2026-07-29T10:00:03.000Z", "tail");
    const arrivalWatermark = captureAgentChatHistoryArrivalWatermark([call]);

    const merged = mergeAgentChatHistorySnapshot(
      [call, tail],
      [call, result, tail],
      { arrivalWatermark },
    );

    expect(merged).toEqual([call, result, tail]);
  });

  it("keeps newer streamed tool arguments inside a stale snapshot range", () => {
    const anchor = envelope("2026-07-29T10:00:00.000Z", "anchor");
    const snapshotCall = toolEnvelope("2026-07-29T10:00:02.000Z", {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-stale", logicalItemId: "logical-stale", turnId: "turn-stale",
    });
    const streamedCall = toolEnvelope("2026-07-29T10:00:03.000Z", {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-stale",
      logicalItemId: "logical-stale", turnId: "turn-stale",
    });
    const tail = envelope("2026-07-29T10:00:04.000Z", "tail");

    const merged = mergeAgentChatHistorySnapshot(
      [anchor, snapshotCall, tail],
      [anchor, streamedCall, tail],
    );

    expect(merged).toHaveLength(3);
    expect(merged[1]).toMatchObject({
      timestamp: snapshotCall.timestamp,
      event: { type: "tool_call", args: { command: "npm test" } },
    });
  });

  it("uses arrival order to resolve equal-millisecond tool-call updates", () => {
    const timestamp = "2026-07-29T10:00:02.000Z";
    const stale = toolEnvelope(timestamp, {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-equal", logicalItemId: "logical-equal", turnId: "turn-equal",
    });
    const latest = toolEnvelope(timestamp, {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-equal",
      logicalItemId: "logical-equal", turnId: "turn-equal",
    });

    const merged = mergeAgentChatHistorySnapshot([stale, latest], []);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ event: { type: "tool_call", args: { command: "npm test" } } });
  });

  it("keeps equal-millisecond streamed tool arguments over a stale snapshot", () => {
    const timestamp = "2026-07-29T10:00:02.000Z";
    const stale = toolEnvelope(timestamp, {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-live-tie", logicalItemId: "logical-live-tie", turnId: "turn-live-tie",
    });
    const streamed = toolEnvelope(timestamp, {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-live-tie",
      logicalItemId: "logical-live-tie", turnId: "turn-live-tie",
    });

    const merged = mergeAgentChatHistorySnapshot([stale], [streamed]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      timestamp,
      event: { type: "tool_call", args: { command: "npm test" } },
    });
  });

  it("consolidates repeated tool calls on the first history snapshot", () => {
    const call = toolEnvelope("2026-07-29T10:00:00.000Z", {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-first", logicalItemId: "logical-first", turnId: "turn-first",
    });
    const updated = toolEnvelope("2026-07-29T10:00:01.000Z", {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-first",
      logicalItemId: "logical-first", turnId: "turn-first",
    });

    const merged = mergeAgentChatHistorySnapshot([call, updated], []);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      timestamp: call.timestamp,
      event: { type: "tool_call", args: { command: "npm test" } },
    });
  });

  it("hands back the held list when a snapshot with a resent tool call changed nothing", () => {
    const say = envelope("2026-07-29T09:59:59.000Z", "running the tests");
    const call = toolEnvelope("2026-07-29T10:00:00.000Z", {
      type: "tool_call", tool: "bash", args: {}, itemId: "call-first", logicalItemId: "logical-first", turnId: "turn-first",
    });
    const resend = toolEnvelope("2026-07-29T10:00:01.000Z", {
      type: "tool_call", tool: "bash", args: { command: "npm test" }, itemId: "call-first",
      logicalItemId: "logical-first", turnId: "turn-first",
    });
    const done = envelope("2026-07-29T10:00:02.000Z", "all green");
    // A history read parses fresh objects every time.
    const read = () => structuredClone([say, call, resend, done]);

    const held = mergeAgentChatHistorySnapshot(read(), []);
    expect(held).toHaveLength(3);

    // The pane renders again for a new list, so an unchanged read must be the same one.
    expect(mergeAgentChatHistorySnapshot(read(), held)).toBe(held);

    const later = envelope("2026-07-29T10:00:03.000Z", "one more line");
    const grown = mergeAgentChatHistorySnapshot([...read(), later], held);
    expect(grown).not.toBe(held);
    expect(grown.slice(0, 3)).toEqual(held);
    expect(grown.slice(0, 3).every((entry, index) => entry === held[index])).toBe(true);
    expect(grown[3]).toEqual(later);
  });

  it("inserts a delayed old envelope before the completed tail", () => {
    const prompt = envelope("2026-07-29T10:00:00.000Z", "prompt");
    const done = envelope("2026-07-29T10:00:03.000Z", "done");
    const delayed = envelope("2026-07-29T10:00:01.000Z", "delayed");

    expect(mergeAgentChatLiveEvents([prompt, done], [delayed])).toEqual([
      prompt,
      delayed,
      done,
    ]);
  });

  it("drops replayed rows after an overlapping authoritative tail", () => {
    const older = envelope("2026-07-29T10:00:00.000Z", "older");
    const tail = envelope("2026-07-29T10:00:03.000Z", "tail");
    const replayed = envelope("2026-07-29T10:00:01.000Z", "replayed");

    expect(mergeAgentChatHistorySnapshot(
      [{ ...tail }],
      [older, tail, replayed],
    )).toEqual([older, tail]);
  });

  it("keeps only post-snapshot rows when there is no overlap", () => {
    const replayed = envelope("2026-07-29T10:00:01.000Z", "replayed");
    const snapshotTail = envelope("2026-07-29T10:00:03.000Z", "snapshot tail");
    const live = envelope("2026-07-29T10:00:04.000Z", "live");

    expect(mergeAgentChatHistorySnapshot(
      [snapshotTail],
      [replayed, live],
    )).toEqual([snapshotTail, live]);
  });

  it("preserves non-duplicate paged rows before the first overlap", () => {
    const older = envelope("2026-07-29T10:00:00.000Z", "older");
    const tailFirst = envelope("2026-07-29T10:00:01.000Z", "tail first");
    const tailLast = envelope("2026-07-29T10:00:02.000Z", "tail last");
    const parsedFirst = envelope("2026-07-29T10:00:01.000Z", "tail first");
    const parsedLast = envelope("2026-07-29T10:00:02.000Z", "tail last");

    const merged = mergeAgentChatHistorySnapshot(
      [parsedFirst, parsedLast],
      [older, tailFirst, tailLast],
    );

    expect(merged).toEqual([older, tailFirst, tailLast]);
    expect(merged[0]).toBe(older);
    expect(merged[1]).toBe(tailFirst);
    expect(merged[2]).toBe(tailLast);
  });

  it("excludes old replay after a matched tail while retaining valid live rows", () => {
    const older = envelope("2026-07-29T10:00:00.000Z", "older");
    const tail = envelope("2026-07-29T10:00:03.000Z", "tail");
    const replayed = envelope("2026-07-29T10:00:01.000Z", "replayed");
    const sameTimeLive = envelope("2026-07-29T10:00:03.000Z", "same-time live");
    const laterLive = envelope("2026-07-29T10:00:04.000Z", "later live");
    const existing = [older, tail, replayed, sameTimeLive, laterLive];
    const arrivalWatermark = captureAgentChatHistoryArrivalWatermark(existing);

    const merged = mergeAgentChatHistorySnapshot(
      [{ ...tail }],
      existing,
      { arrivalWatermark },
    );

    expect(merged).toEqual([older, tail, sameTimeLive, laterLive]);
    expect(merged[0]).toBe(older);
    expect(merged[1]).toBe(tail);
    expect(merged[2]).toBe(sameTimeLive);
    expect(merged[3]).toBe(laterLive);
  });

  it("preserves an in-flight delayed event that sorts inside the snapshot range", () => {
    const prompt = envelope("2026-07-29T10:00:00.000Z", "prompt");
    const done = envelope("2026-07-29T10:00:03.000Z", "done");
    const arrivalWatermark = captureAgentChatHistoryArrivalWatermark([prompt, done]);
    const delayedLive = envelope("2026-07-29T10:00:01.000Z", "delayed live");
    const existing = mergeAgentChatLiveEvents([prompt, done], [delayedLive]);

    const merged = mergeAgentChatHistorySnapshot(
      [{ ...prompt }, { ...done }],
      existing,
      { arrivalWatermark },
    );

    expect(merged).toBe(existing);
    expect(merged).toEqual([prompt, delayedLive, done]);
  });
});

describe("warm switch onto a resident transcript with a resent tool call", () => {
  // The resident window holds a tool call the provider sent twice; the next snapshot page starts on the resend.
  const toolCall = (timestamp: string, args: Record<string, unknown>) => toolEnvelope(timestamp, { type: "tool_call", tool: "bash", args, itemId: "toolu_resend", logicalItemId: "toolu_resend", turnId: "turn-37" });
  const toolResult = (timestamp: string) => toolEnvelope(timestamp, { type: "tool_result", tool: "bash", result: { ok: true }, itemId: "toolu_resend", logicalItemId: "toolu_resend", turnId: "turn-37" } as AgentChatEventEnvelope["event"]);
  const seq = (entry: AgentChatEventEnvelope, sequence: number) => ({ ...entry, sequence });

  it("keeps the resident prefix when the snapshot head is a resend of a held call", () => {
    const firstSend = toolCall("2026-10-17T07:03:36.821Z", { command: "rg foo" });
    // The resend as the pane holds it: first send's time, resend's payload.
    const heldResend = toolCall("2026-10-17T07:03:36.821Z", { command: "rg foo --hidden" });
    const result = toolResult("2026-10-17T07:04:40.581Z");
    const late = [envelope("2026-10-17T07:04:41.000Z", "activity two"), envelope("2026-10-17T07:04:42.000Z", "text")];
    const resident = [
      envelope("2026-10-17T07:00:00.000Z", "older one"), envelope("2026-10-17T07:03:00.000Z", "older two"), firstSend,
      envelope("2026-10-17T07:03:37.100Z", "activity"), envelope("2026-10-17T07:03:37.500Z", "ade card"), heldResend, result, ...late,
    ];
    const snapshot = [toolCall("2026-10-17T07:03:38.765Z", { command: "rg foo --hidden" }), result, ...late];

    const merged = mergeAgentChatHistorySnapshot(structuredClone(snapshot), resident);

    // One row for the call, at the first send's place and time, with the resend's payload.
    expect(merged.map((entry) => entry.event.type)).toEqual(["text", "text", "tool_call", "text", "text", "tool_result", "text", "text"]);
    expect(merged[0]).toBe(resident[0]);
    expect(merged[2]).toMatchObject({ timestamp: firstSend.timestamp, event: { args: { command: "rg foo --hidden" } } });
    expect(merged.slice(3)).toEqual(resident.slice(3).filter((entry) => entry !== heldResend));
  });

  it("keeps the resident prefix when the resend was already collapsed into the first send's row", () => {
    // The merge holds one row for the call, so the sequence numbers are what join the head to it.
    const result = seq(toolResult("2026-10-17T07:04:40.581Z"), 1242);
    const late = [seq(envelope("2026-10-17T07:04:41.000Z", "activity two"), 1243), seq(envelope("2026-10-17T07:04:42.000Z", "text"), 1244)];
    const resident = [
      seq(envelope("2026-10-17T07:00:00.000Z", "older one"), 1), seq(envelope("2026-10-17T07:03:00.000Z", "older two"), 2),
      seq(toolCall("2026-10-17T07:03:36.821Z", { command: "rg foo --hidden" }), 1238), seq(envelope("2026-10-17T07:03:37.100Z", "activity"), 1239),
      seq(envelope("2026-10-17T07:03:37.500Z", "ade card"), 1240), result, ...late,
    ];
    const snapshot = [seq(toolCall("2026-10-17T07:03:38.765Z", { command: "rg foo --hidden" }), 1241), result, ...late];

    const merged = mergeAgentChatHistorySnapshot(structuredClone(snapshot), resident);

    expect(merged.map((entry) => entry.event.type)).toEqual(resident.map((entry) => entry.event.type));
    expect(merged[2]).toMatchObject({ timestamp: "2026-10-17T07:03:36.821Z" });
  });

  const otherCall = (timestamp: string, itemId: string) => toolEnvelope(timestamp, { type: "tool_call", tool: "bash", args: {}, itemId, logicalItemId: itemId, turnId: "turn-37" });
  it.each([
    // Events 1236..1240 sit on neither side of the hole, so keeping the prefix would pin it.
    ["the prefix holds the first send", [
      seq(toolCall("2026-10-17T07:03:36.821Z", { command: "rg foo" }), 1234),
      seq(envelope("2026-10-17T07:03:37.000Z", "stale activity"), 1235),
    ]],
    // Two other calls within reach stand for no number: 1239 and 1240 are rows the pane never had.
    ["other held calls sit just before the hole", [
      seq(otherCall("2026-10-17T07:03:36.000Z", "toolu_a"), 1236),
      seq(otherCall("2026-10-17T07:03:36.500Z", "toolu_b"), 1237),
      seq(envelope("2026-10-17T07:03:37.000Z", "stale activity"), 1238),
    ]],
  ])("still drops a prefix that ends at a sequence hole: %s", (_name, stale) => {
    const result = seq(toolResult("2026-10-17T07:04:40.581Z"), 1242);

    const merged = mergeAgentChatHistorySnapshot([seq(toolCall("2026-10-17T07:03:38.765Z", { command: "rg foo --hidden" }), 1241), result], [...stale, result]);

    expect(merged.map((entry) => entry.sequence)).toEqual([1241, 1242]);
  });
});

describe("approval cards at the edge of a history read", () => {
  // Critical path: data loss and a card shown after its answer. The host puts
  // each unanswered approval older than its window back ahead of it; a
  // resumed read starts at its seam, which can be a held card.
  const at = (n: number) => new Date(Date.UTC(2026, 6, 28, 12, 0, 0, 0) + n * 10).toISOString();
  const row = (n: number, numbered = true): AgentChatEventEnvelope => ({
    ...envelope(at(n), `row-${n}`),
    ...(numbered ? { sequence: n } : {}),
  });
  const card = (n: number, itemId: string, numbered = true): AgentChatEventEnvelope => ({
    ...toolEnvelope(at(n), { type: "approval_request", itemId, kind: "command", description: "Run it?" }),
    ...(numbered ? { sequence: n } : {}),
  });
  const receipt = (n: number, itemId: string, numbered = true): AgentChatEventEnvelope => ({
    ...toolEnvelope(at(n), { type: "pending_input_resolved", itemId, resolution: "accepted" }),
    ...(numbered ? { sequence: n } : {}),
  });
  const range = (from: number, to: number, numbered = true) => Array.from({ length: to - from + 1 }, (_, index) => row(from + index, numbered));

  it.each([
    ["numbered rows", true],
    // Without numbers only the read being resumed says the card is its seam.
    ["rows without numbers", false],
  ])("a resumed read whose seam is a held card keeps every held row (%s)", (_name, numbered) => {
    // 101 held rows, then the card the last read ended on; answered elsewhere since.
    const held = [...range(200, 300, numbered), card(301, "ap-301", numbered)];
    const delta = [card(301, "ap-301", numbered), receipt(302, "ap-301", numbered), ...range(303, 320, numbered)];

    const merged = mergeAgentChatHistorySnapshot(structuredClone(delta), held, {
      arrivalWatermark: captureAgentChatHistoryArrivalWatermark(held),
      resumed: true,
    });

    expect(merged.map(agentChatEventIdentityKey)).toEqual([...held, ...delta.slice(1)].map(agentChatEventIdentityKey));
  });

  it.each([
    ["its receipt is among the held rows", [...range(10, 14), receipt(15, "ap-1"), ...range(16, 20)]],
    // The receipt sits in rows neither side has (a jump to the newest window, rows missed while asleep).
    ["its receipt is in rows neither side has", range(10, 20)],
  ])("a card held ahead of rows a read went past is not put back after its answer: %s", (_name, rows) => {
    const held = [card(5, "ap-1"), ...rows];
    const newest = range(40, 50);

    const merged = mergeAgentChatHistorySnapshot(structuredClone(newest), held);

    expect(merged.map(agentChatEventIdentityKey)).toEqual(newest.map(agentChatEventIdentityKey));
    expect(unresolvedApprovalRequestEnvelopes(merged)).toEqual([]);
  });
});
