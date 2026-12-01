import { describe, expect, it } from "vitest";
import { fallbackRunSkip, parseFallbackStepSpec, sameFallbackStep, withLimitedRun } from "./chatFallbackChain";

describe("parseFallbackStepSpec", () => {
  it.each([
    ["openai/gpt-6.2-sol", { modelId: "openai/gpt-6.2-sol" }],
    ["openai/gpt-6.2-sol:high", { modelId: "openai/gpt-6.2-sol", reasoningEffort: "high" }],
    ["anthropic/claude-sonnet-5-5@auto", { modelId: "anthropic/claude-sonnet-5-5", account: "auto" }],
    ["anthropic/claude-opus-5-5:max@me@work.com", { modelId: "anthropic/claude-opus-5-5", reasoningEffort: "max", account: "me@work.com" }],
    // A local model's tag is not an effort, so it stays in the id.
    ["opencode/ollama/qwen2.5:7b", { modelId: "opencode/ollama/qwen2.5:7b" }],
  ])("reads %s", (spec, expected) => {
    expect(parseFallbackStepSpec(spec)).toEqual(expected);
  });

  it.each(["", "  ", "gpt-5.5@", ":high"])("refuses %j", (spec) => {
    expect(() => parseFallbackStepSpec(spec)).toThrow();
  });
});

describe("fallbackRunSkip", () => {
  const nowMs = Date.parse("2026-11-30T12:00:00Z");
  const later = "2026-11-30T13:00:00Z";
  const earlier = "2026-11-30T11:00:00Z";

  const opus = "claude/anthropic/claude-opus-5-5";
  const sonnet = "claude/anthropic/claude-sonnet-5-5";
  it.each([
    // The model that just hit the limit, on the same account (or one-account provider).
    { provider: "claude", instanceId: "a", modelKey: opus, limitedKey: "claude@a", limited: [], expected: "same_account" },
    { provider: "cursor", instanceId: null, modelKey: "cursor/x", limitedKey: "cursor@", limitedModelKey: "cursor/x", limited: [], expected: "same_account" },
    { provider: "cursor", instanceId: null, modelKey: "cursor/y", limitedKey: "cursor@", limitedModelKey: "cursor/x", limited: [], expected: null },
    // Another model on that same account may run (Claude limits per model).
    { provider: "claude", instanceId: "a", modelKey: sonnet, limitedKey: "claude@a", limited: [], expected: null },
    // The same model on another account is free.
    { provider: "claude", instanceId: "b", modelKey: opus, limitedKey: "claude@a", limited: [], expected: null },
    // Left at a limit that has not reset yet: skipped; once reset: free again.
    { provider: "claude", instanceId: "b", modelKey: opus, limitedKey: "codex@work", limited: [{ provider: "claude", instanceId: "b", modelKey: opus, until: later, resetKnown: true }], expected: "still_limited" },
    { provider: "claude", instanceId: "b", modelKey: opus, limitedKey: "codex@work", limited: [{ provider: "claude", instanceId: "b", modelKey: opus, until: earlier, resetKnown: true }], expected: null },
    // A limit another model hit there does not block this one; an old record with no model blocks the account.
    { provider: "claude", instanceId: "b", modelKey: sonnet, limitedKey: "codex@work", limited: [{ provider: "claude", instanceId: "b", modelKey: opus, until: later, resetKnown: true }], expected: null },
    { provider: "claude", instanceId: "b", modelKey: sonnet, limitedKey: "codex@work", limited: [{ provider: "claude", instanceId: "b", until: later, resetKnown: true }], expected: "still_limited" },
    // A provider with one account ignores an instance id.
    { provider: "kimi", instanceId: "stray", modelKey: "kimi/k", limitedKey: "codex@work", limited: [{ provider: "kimi", instanceId: null, modelKey: "kimi/k", until: later, resetKnown: false }], expected: "still_limited" },
  ])("$provider/$instanceId $modelKey against $limitedKey -> $expected", ({ provider, instanceId, modelKey, limitedKey, limitedModelKey, limited, expected }) => {
    expect(fallbackRunSkip({
      provider, instanceId, modelKey, limitedKey, limitedModelKey: limitedModelKey ?? opus, limited, nowMs,
    })?.reason ?? null).toBe(expected);
  });
});

describe("sameFallbackStep", () => {
  // An edited chain keeps the chat's place only on the same step: model, provider and account rule.
  const base = { modelId: "anthropic/claude-sonnet-5-5", provider: "claude", account: { kind: "account" as const, instanceId: "a" } };
  it.each([
    [{ ...base }, true],
    [{ ...base, modelId: "ANTHROPIC/claude-sonnet-5-5" }, true],
    [{ ...base, modelId: "anthropic/claude-opus-5-5" }, false],
    [{ ...base, account: { kind: "account" as const, instanceId: "b" } }, false],
    [{ ...base, account: { kind: "most_room" as const } }, false],
    [{ ...base, account: null }, false],
  ])("%j -> %s", (other, expected) => {
    expect(sameFallbackStep(base, other)).toBe(expected);
  });
});

describe("withLimitedRun", () => {
  it("replaces the same account's entry and drops ones whose time has passed", () => {
    const nowMs = Date.parse("2026-11-30T12:00:00Z");
    const next = withLimitedRun([
      { provider: "codex", instanceId: "work", until: "2026-11-30T12:30:00Z", resetKnown: false },
      { provider: "claude", instanceId: "a", until: "2026-11-30T11:00:00Z", resetKnown: true },
      { provider: "cursor", instanceId: null, until: "2026-11-30T14:00:00Z", resetKnown: true },
    ], { provider: "codex", instanceId: "work", until: "2026-11-30T15:00:00Z", resetKnown: true }, nowMs);
    expect(next).toEqual([
      { provider: "cursor", instanceId: null, until: "2026-11-30T14:00:00Z", resetKnown: true },
      { provider: "codex", instanceId: "work", until: "2026-11-30T15:00:00Z", resetKnown: true },
    ]);
  });
});
