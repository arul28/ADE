import { describe, expect, it } from "vitest";
import {
  abbreviateTokenCount,
  buildContextCompactMetadataChips,
  compactionFailLabel,
  contextCompactMergeKey,
  detectCompactionSignalText,
  formatCompactDuration,
  formatCompactTokenCount,
  mergeNormalizedContextCompact,
  normalizeContextCompactEvent,
  isManualCompactCommand,
  providerSupportsManualCompact,
  resolveContextCompactControl,
  toContextCompactChatEvent,
} from "./contextCompaction";

describe("contextCompaction", () => {
  it("normalizes codex compaction into the shared shape", () => {
    const normalized = normalizeContextCompactEvent({
      type: "codex_context_compaction",
      state: "started",
      trigger: "auto",
      turnId: "turn-1",
      compactionId: "item-1",
    });
    expect(normalized).toMatchObject({
      state: "started",
      trigger: "auto",
      turnId: "turn-1",
      compactionId: "item-1",
    });
  });

  it("builds metadata chips for completed compaction", () => {
    const chips = buildContextCompactMetadataChips({
      trigger: "auto",
      state: "completed",
      preTokens: 142_000,
      postTokens: 38_000,
      durationMs: 12_000,
    });
    expect(chips.map((chip) => chip.label)).toEqual(["AUTO", "142k → 38k", "12s"]);
  });

  it("merges started and completed events in place", () => {
    const started = normalizeContextCompactEvent({
      type: "context_compact",
      trigger: "auto",
      state: "started",
      turnId: "turn-1",
      provider: "claude",
    })!;
    const completed = normalizeContextCompactEvent({
      type: "context_compact",
      trigger: "auto",
      state: "completed",
      turnId: "turn-1",
      preTokens: 120_000,
      postTokens: 40_000,
      durationMs: 4_500,
      provider: "claude",
      sessionCompactionCount: 2,
      fallback: true,
    })!;
    const merged = mergeNormalizedContextCompact(started, completed);
    expect(toContextCompactChatEvent(merged)).toMatchObject({
      type: "context_compact",
      state: "completed",
      preTokens: 120_000,
      postTokens: 40_000,
      sessionCompactionCount: 2,
      fallback: true,
    });
  });

  it.each([
    [999, "999"],
    [999.6, "1k"],
    [6279, "6.3k"],
    [12_400, "12.4k"],
    [400_000, "400k"],
    [999_949, "999.9k"],
    [999_960, "1M"],
    [1_250_000, "1.3M"],
  ])("abbreviates %s tokens as %s", (value, expected) => {
    expect(abbreviateTokenCount(value)).toBe(expected);
  });

  it("formats token counts and durations", () => {
    expect(formatCompactTokenCount(142_000)).toBe("142k");
    expect(formatCompactDuration(12_000)).toBe("12s");
  });

  it("detects compaction signals in free-form status text", () => {
    expect(detectCompactionSignalText("Summarizing conversation history")).toBe(true);
    expect(detectCompactionSignalText("Running tests")).toBe(false);
  });

  it("labels failed compaction from failReason", () => {
    const timedOut = normalizeContextCompactEvent({
      type: "codex_context_compaction",
      state: "failed",
      trigger: "auto",
      turnId: "turn-1",
      failReason: "timed_out",
    })!;
    expect(compactionFailLabel(timedOut.failReason)).toBe("Compaction timed out");
    // An aborted compaction was cancelled, not broken — Claude Code's own
    // `/compact` prints "Compaction canceled.", and ACP maps a cancelled
    // compaction to this same reason.
    expect(compactionFailLabel("interrupted")).toBe("Compaction cancelled");
    expect(compactionFailLabel("teardown")).toBe("Compaction failed");
  });

  it("uses compactionId as the merge key when present", () => {
    expect(contextCompactMergeKey({ compactionId: "item-1", turnId: "turn-2" })).toBe("item-1");
  });

  it("recognizes /compact the same way the host slash matcher does", () => {
    expect(isManualCompactCommand("/compact")).toBe(true);
    expect(isManualCompactCommand(" /Compact ")).toBe(true);
    expect(isManualCompactCommand("/compact keep the tests")).toBe(true);
    expect(isManualCompactCommand("/compaction")).toBe(false);
    expect(isManualCompactCommand("please compact")).toBe(false);
    expect(isManualCompactCommand(null)).toBe(false);
  });

  it("limits manual compact to the providers ADE can run it for", () => {
    expect(providerSupportsManualCompact("claude")).toBe(true);
    expect(providerSupportsManualCompact("codex")).toBe(true);
    expect(providerSupportsManualCompact("pi")).toBe(true);
    expect(providerSupportsManualCompact("opencode")).toBe(true);
    expect(providerSupportsManualCompact("cursor")).toBe(true);
    // Droid compacts through `droid.compact_session` (a new session id).
    expect(providerSupportsManualCompact("droid")).toBe(true);
    // Antigravity runs `/compact` typed, but reports no context to meter.
    expect(providerSupportsManualCompact("antigravity")).toBe(false);
    expect(providerSupportsManualCompact(null)).toBe(false);
  });

  it("hides compact when the composer is locked or the provider cannot compact", () => {
    expect(resolveContextCompactControl({
      provider: "claude",
      state: "measured",
      enabled: true,
      inputLocked: true,
    })).toEqual({ status: "hidden" });
    expect(resolveContextCompactControl({
      provider: "antigravity",
      state: "measured",
      enabled: true,
    })).toEqual({ status: "hidden" });
  });

  it("gates Cursor compact on the chat having one; OpenCode compacts on every chat", () => {
    const cursor = { provider: "cursor", state: "measured" as const, enabled: true };
    expect(resolveContextCompactControl(cursor)).toEqual({ status: "hidden" });
    expect(resolveContextCompactControl({ ...cursor, compactAvailableOnChat: false })).toEqual({ status: "hidden" });
    expect(resolveContextCompactControl({ ...cursor, compactAvailableOnChat: true })).toEqual({ status: "ready" });
    expect(resolveContextCompactControl({ ...cursor, compactAvailableOnChat: true, turnActive: true })).toMatchObject({ status: "disabled" });
    // OpenCode 2.4.3 lists no `compact` command; DAEX calls `session.compact`.
    const opencode = { provider: "opencode", state: "measured" as const, enabled: true };
    expect(resolveContextCompactControl({ ...opencode, compactAvailableOnChat: false })).toEqual({ status: "ready" });
    expect(resolveContextCompactControl({ ...opencode, turnActive: true })).toMatchObject({ status: "disabled" });
  });

  it("disables compact during a turn or pending input, and is ready when idle", () => {
    expect(resolveContextCompactControl({
      provider: "codex",
      state: "measured",
      enabled: true,
      pendingInput: true,
    })).toEqual({
      status: "disabled",
      reason: "Answer or decline the pending request before compacting.",
    });
    expect(resolveContextCompactControl({
      provider: "pi",
      state: "measured",
      enabled: true,
      turnActive: true,
    })).toEqual({
      status: "disabled",
      reason: "Wait for this turn to finish before compacting.",
    });
    expect(resolveContextCompactControl({
      provider: "claude",
      state: "measured",
      enabled: true,
    })).toEqual({ status: "ready" });
  });
});
