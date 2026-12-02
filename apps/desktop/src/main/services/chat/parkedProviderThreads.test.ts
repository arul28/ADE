import { describe, expect, it } from "vitest";

import {
  decideParkedThreadReuse,
  normalizeParkedProviderThreads,
  type ParkedProviderThread,
  type ParkedThreadTarget,
} from "./parkedProviderThreads";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const parked: ParkedProviderThread = {
  provider: "claude",
  pointer: { sdkSessionId: "sdk-1" },
  ref: "sdk-1",
  instanceId: "claude-work",
  presetId: null,
  credentialId: null,
  routeKey: null,
  laneWorktreePath: "/repo/lane",
  heardThroughSequence: 7,
  historyGeneration: 1,
  contextTokens: 40_000,
  lastActiveAt: new Date(NOW - 10 * 60 * 1000).toISOString(),
  cacheTtlMs: HOUR,
  parkedAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
};

const target: ParkedThreadTarget = {
  provider: "claude",
  instanceId: "claude-work",
  presetId: null,
  credentialId: null,
  routeKey: null,
  laneWorktreePath: "/repo/lane",
  historyGeneration: 1,
  contextWindowTokens: 200_000,
};

const coldAt = new Date(NOW - 2 * HOUR).toISOString();

describe("decideParkedThreadReuse", () => {
  it.each<[string, Partial<ParkedProviderThread>, Partial<ParkedThreadTarget>, string | true]>([
    ["warm and small", {}, {}, true],
    ["warm and large", { contextTokens: 150_000 }, {}, true],
    ["cold and small", { lastActiveAt: coldAt }, {}, true],
    ["cold and large", { lastActiveAt: coldAt, contextTokens: 150_000 }, {}, "cold_and_large"],
    ["a cache that never expires, large and old", { lastActiveAt: coldAt, contextTokens: 150_000, cacheTtlMs: null }, {}, true],
    ["an unknown size, cold", { lastActiveAt: coldAt, contextTokens: null }, {}, true],
    ["another provider", {}, { provider: "codex" }, "provider"],
    ["another account", {}, { instanceId: "claude-personal" }, "account"],
    ["another preset", {}, { presetId: "deepseek" }, "route"],
    ["another stored key", {}, { credentialId: "key-2" }, "route"],
    ["another Pi profile", { routeKey: "default" }, { routeKey: "work" }, "route"],
    ["another worktree", {}, { laneWorktreePath: "/repo/other" }, "worktree"],
    ["a history rewritten since", {}, { historyGeneration: 2 }, "history_rewritten"],
    ["a thread too big for the new model", { contextTokens: 150_000 }, { contextWindowTokens: 128_000 }, "too_large_for_model"],
  ])("%s", (_label, parkedPatch, targetPatch, expected) => {
    const decision = decideParkedThreadReuse({ ...parked, ...parkedPatch }, { ...target, ...targetPatch }, NOW);
    expect(decision.reuse ? true : decision.reason).toBe(expected);
  });
});

describe("normalizeParkedProviderThreads", () => {
  it.each<[string, unknown, boolean]>([
    ["a saved record", parked, true],
    ["a pointer of another provider's field", { ...parked, pointer: { threadId: "sdk-1" } }, false],
    ["a ref that does not match its pointer", { ...parked, ref: "sdk-2" }, false],
    ["no heard point", { ...parked, heardThroughSequence: "7" }, false],
  ])("reads back %s: %s", (_label, record, valid) => {
    expect(normalizeParkedProviderThreads({ claude: record })?.claude !== undefined).toBe(valid);
  });
});
