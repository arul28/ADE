import { describe, expect, it } from "vitest";
import type { SessionTokenUsageParams, TokenUsage } from "@muse-code/sdk/dist/src/msp.js";
import type { MuseNotification } from "./museSdkHost";
import {
  addUsage,
  createMuseEventMapperState,
  mapMuseNotification,
  museCompletionUsage,
  museTurnAggregateUsage,
  museUsageToDoneUsage,
} from "./museSdkEventMapper";

function tokenUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return { cachedTokens: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, ...overrides };
}

function tokenUsageNotification(
  promptTokens: number,
  usage: TokenUsage,
  turnId = "turn-1",
): MuseNotification {
  return {
    method: "session/tokenUsage",
    params: { promptTokens, usage, turnId, modelId: null } as unknown as SessionTokenUsageParams,
  };
}

describe("museCompletionUsage", () => {
  it.each([
    ["derives uncached input from the counted-once prompt total", 100, tokenUsage({ cachedTokens: 30, outputTokens: 5 }), 70, 30],
    ["prefers explicit cache write/read splits over the provider's cachedTokens", 100, tokenUsage({ cachedTokens: 99, cacheReadTokens: 20, cacheWriteTokens: 10, outputTokens: 5 }), 70, 20],
    ["clamps uncached input at zero rather than going negative", 10, tokenUsage({ cacheReadTokens: 20, outputTokens: 5 }), 0, 20],
  ])("%s", (_label, promptTokens, usage, expectedInput, expectedCacheRead) => {
    const mapped = museCompletionUsage({ promptTokens, usage });

    expect(mapped.inputTokens).toBe(expectedInput);
    expect(mapped.cacheReadTokens).toBe(expectedCacheRead);
    expect(mapped.cacheWriteTokens).toBe(usage.cacheWriteTokens ?? 0);
    expect(mapped.reasoningTokens).toBe(usage.reasoningTokens);
  });
});

describe("addUsage", () => {
  it("starts from the first completion and sums every counter", () => {
    const first = museCompletionUsage({ promptTokens: 100, usage: tokenUsage({ cacheReadTokens: 10, cacheWriteTokens: 5, outputTokens: 20, reasoningTokens: 2 }) });
    const second = museCompletionUsage({ promptTokens: 50, usage: tokenUsage({ cacheReadTokens: 4, outputTokens: 8, reasoningTokens: 1 }) });

    expect(addUsage(null, first)).toEqual(first);
    expect(addUsage(first, second)).toEqual({
      inputTokens: 85 + 46,
      outputTokens: 28,
      cacheReadTokens: 14,
      cacheWriteTokens: 5,
      reasoningTokens: 3,
    });
  });
});

describe("museTurnAggregateUsage", () => {
  it("falls back to the provider input count when no counted-once prompt total exists", () => {
    const aggregate = museTurnAggregateUsage(tokenUsage({ inputTokens: 100, cachedTokens: 30, outputTokens: 7, reasoningTokens: 3 }));

    expect(aggregate).toEqual({
      inputTokens: 70,
      outputTokens: 7,
      cacheReadTokens: 30,
      cacheWriteTokens: 0,
      reasoningTokens: 3,
    });
  });
});

describe("mapMuseNotification session/tokenUsage", () => {
  it("accumulates the turn's usage across completions and emits each completion's tokens", () => {
    const state = createMuseEventMapperState();
    const context = { activeTurnId: "turn-1", cwd: "/workspace" };

    const first = mapMuseNotification(tokenUsageNotification(100, tokenUsage({ cachedTokens: 30, outputTokens: 20 })), context, state);
    const second = mapMuseNotification(tokenUsageNotification(50, tokenUsage({ cacheReadTokens: 4, outputTokens: 8 })), context, state);

    expect(first).toEqual([expect.objectContaining({ type: "tokens", turnId: "turn-1", inputTokens: 70, outputTokens: 20 })]);
    expect(second).toEqual([expect.objectContaining({ type: "tokens", turnId: "turn-1", inputTokens: 46, outputTokens: 8 })]);
    // The per-completion events sum to the turn total emitted on `done`.
    expect(state.turnUsage).toMatchObject({ inputTokens: 116, outputTokens: 28, cacheReadTokens: 34 });
    expect(museUsageToDoneUsage(state.turnUsage, 200_000)).toMatchObject({
      inputTokens: 116,
      outputTokens: 28,
      cacheReadTokens: 34,
      contextWindow: 200_000,
    });
  });
});

function itemNotification(method: "item/started" | "item/completed", item: Record<string, unknown>): MuseNotification {
  return { method, params: { item: { status: "completed", turnId: "turn-1", ...item } } } as unknown as MuseNotification;
}

describe("mapMuseNotification settled-only item kinds", () => {
  // A background shell call ADE already shows as a row; later receipts name it by provider call id.
  const shellCall = itemNotification("item/started", {
    itemId: "tool-1",
    kind: "toolCall",
    tool: "bash",
    callId: "call-1",
    args: JSON.stringify({ command: "npm test" }),
    status: "inProgress",
  });

  it.each([
    ["keeps a system notice's severity", { kind: "systemNotice", fallbackText: "Disk is almost full", noticeSeverity: "warning" },
      [expect.objectContaining({ type: "system_notice", severity: "warning" })]],
    ["adds nothing for a subagent result the subagent row already shows", { kind: "subagentResult", fallbackText: "Subagent finished", resultStatus: "completed" }, []],
    ["adds nothing for a subagent input", { kind: "subagentInput", fallbackText: "Queued a message", inputPhase: "queued" }, []],
    ["finishes the background command's own row", {
      kind: "backgroundTerminalCompletion",
      backgroundTerminalCompletion: { toolCallId: "call-1", command: "title", output: "ok", outputTruncated: false, terminalStatus: "completed", exitCode: 0 },
    }, [expect.objectContaining({ type: "command", itemId: "tool-1", command: "npm test", status: "completed", exitCode: 0 })]],
    ["gives a completion for an unseen call a finished row of its own", {
      kind: "backgroundTerminalCompletion",
      backgroundTerminalCompletion: { toolCallId: "call-unknown", command: "make", output: "", outputTruncated: false, terminalStatus: "failed", exitCode: 2 },
    }, [expect.objectContaining({ type: "command", itemId: "item-x", command: "make", status: "failed", exitCode: 2 })]],
    ["folds restored earlier history into one notice", {
      kind: "earlierHistory",
      earlierHistory: { messages: [{ role: "user", text: "first ask" }, { role: "assistant", text: "first answer" }, { role: "tool", text: "skipped" }] },
    }, [expect.objectContaining({ type: "system_notice", detail: expect.stringMatching(/first ask[\s\S]*first answer/) })]],
    ["warns about a damaged stretch of saved history", { kind: "damagedRange", damagedRange: { missingRecords: 3, unreadableLines: 1, readableAfterAt: "2026-11-28T00:00:00Z" } },
      [expect.objectContaining({ type: "system_notice", severity: "warning" })]],
    ["shows a peer session's message body", { kind: "peerMessage", peerMessage: { body: "hello from lane b", remote: false, senderLabel: "lane b" } },
      [expect.objectContaining({ type: "system_notice", detail: "hello from lane b" })]],
  ])("%s", (_label, item, expected) => {
    const state = createMuseEventMapperState();
    const context = { activeTurnId: "turn-1", cwd: "/workspace" };
    mapMuseNotification(shellCall, context, state);

    const started = mapMuseNotification(itemNotification("item/started", { itemId: "item-x", ...item, status: "inProgress" }), context, state);
    const completed = mapMuseNotification(itemNotification("item/completed", { itemId: "item-x", ...item }), context, state);

    // Settled facts never show as a "working" line while they open.
    expect(started).toEqual([]);
    expect(completed).toEqual(expected);
  });
});
