import { describe, expect, it } from "vitest";
import type { UsageSnapshot } from "./types/usage";
import { buildUsageLimitsReport, usageLimitsLeftText, usageLimitsPaceText } from "./usageLimitsReport";

const NOW_MS = Date.parse("2026-10-23T12:00:00.000Z");
const LATER = "2026-10-23T18:00:00.000Z";
const EARLIER = "2026-10-23T06:00:00.000Z";

function snapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    windows: [],
    accounts: [],
    pacing: {} as UsageSnapshot["pacing"],
    costs: [],
    extraUsage: [],
    lastPolledAt: "2026-10-23T11:55:00.000Z",
    errors: [],
    ...overrides,
  };
}

describe("buildUsageLimitsReport", () => {
  it("marks the account the asking chat runs on and the one smart balance would start", () => {
    const report = buildUsageLimitsReport(snapshot({
      accounts: [
        { id: "claude:claude-2", provider: "claude", instanceId: "claude-2", email: "work@example.com", machines: [] },
        { id: "claude:claude-3", provider: "claude", instanceId: "claude-3", email: "home@example.com", machines: [] },
      ],
      windows: [
        { provider: "claude", windowType: "weekly", accountId: "claude:claude-2", percentUsed: 40, resetsAt: LATER, resetsInMs: 1 },
        { provider: "claude", windowType: "weekly", accountId: "claude:claude-3", percentUsed: 20, resetsAt: LATER, resetsInMs: 1 },
      ],
      // The asking chat is on claude-3, while smart balance would pick claude-2.
      balanceNext: [{ provider: "claude", instanceId: "claude-2" }],
    }), {
      nowMs: NOW_MS,
      chat: { provider: "claude", instanceId: "claude-3" },
    });

    const byId = new Map(report.accounts.map((account) => [account.instanceId, account]));
    expect(byId.get("claude-3")).toMatchObject({ thisChat: true, nextChat: false });
    expect(byId.get("claude-2")).toMatchObject({ thisChat: false, nextChat: true });
    expect(report.chat).toEqual({ provider: "claude", instanceId: "claude-3" });
  });

  it("reads a window whose reset passed since the reading as full again", () => {
    const report = buildUsageLimitsReport(snapshot({
      lastPolledAt: "2026-10-23T05:00:00.000Z",
      accounts: [{ id: "claude:claude-2", provider: "claude", instanceId: "claude-2", machines: [] }],
      windows: [
        // 92% used, but the reset happened after that reading and before now.
        { provider: "claude", windowType: "five_hour", accountId: "claude:claude-2", percentUsed: 92, resetsAt: EARLIER, resetsInMs: 0 },
        { provider: "claude", windowType: "weekly", accountId: "claude:claude-2", percentUsed: 40, resetsAt: LATER, resetsInMs: 1 },
        // A reset before the reading is already reflected in its number.
        { provider: "claude", windowType: "monthly", accountId: "claude:claude-2", percentUsed: 30, resetsAt: "2026-10-23T04:00:00.000Z", resetsInMs: 0 },
      ],
    }), { nowMs: NOW_MS });

    const [account] = report.accounts;
    const fiveHour = account?.windows.find((window) => window.type === "five_hour");
    const weekly = account?.windows.find((window) => window.type === "weekly");
    const monthly = account?.windows.find((window) => window.type === "monthly");
    expect(fiveHour).toMatchObject({ percentLeft: 100, hasReset: true, resetsInMinutes: null });
    expect(fiveHour?.pace).toBeUndefined();
    expect(usageLimitsLeftText(fiveHour!)).toBe("100%");
    expect(usageLimitsPaceText(fiveHour!)).toMatch(/full again/);
    // A reading whose reset has not passed keeps its fill.
    expect(weekly).toMatchObject({ percentLeft: 60 });
    expect(weekly?.hasReset).toBeUndefined();
    expect(monthly).toMatchObject({ percentLeft: 70 });
    expect(monthly?.hasReset).toBeUndefined();
  });

  it("reports every unblocked reset kind as usable now without enforcing an order", () => {
    const report = buildUsageLimitsReport(snapshot({
      accounts: [{
        id: "claude:claude-2",
        provider: "claude",
        instanceId: "claude-2",
        machines: [],
        resetCredits: {
          availableCount: 5,
          groups: [
            { kind: "full", count: 2, next: true },
            { kind: "fable", count: 3 },
            { kind: "session", count: 1, blocked: "needs_limit" },
          ],
        },
      }],
    }), { nowMs: NOW_MS });

    expect(report.accounts[0]?.resets).toEqual([
      "Full reset ×2: Usable now",
      "Fable reset ×3: Usable now",
      "5-hour reset ×1: Usable once you reach a limit it refills",
    ]);
  });

  it("keeps signed_out state even when another computer supplies live windows", () => {
    const report = buildUsageLimitsReport(snapshot({
      accounts: [{
        id: "claude:claude",
        provider: "claude",
        instanceId: "claude",
        email: "primary@example.com",
        login: "signed_out",
        readingFrom: { machineKey: "studio", label: "Mac Studio", checkedAt: "2026-10-23T11:55:00.000Z" },
        machines: [{ label: "Mac Studio", checkedAt: "2026-10-23T11:55:00.000Z" }],
      }],
      windows: [
        { provider: "claude", windowType: "five_hour", accountId: "claude:claude", percentUsed: 25, resetsAt: LATER, resetsInMs: 1 },
      ],
    }), { nowMs: NOW_MS });

    expect(report.accounts[0]).toMatchObject({
      state: "signed_out",
      note: "signed out; can't take a chat until it signs in again (limits read on Mac Studio)",
    });
  });
});
