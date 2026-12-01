/**
 * The spend cap's decision before work starts (ADE-233), through
 * `checkSpendCap` and the machine's counted dollars (`spendCapAccount.ts`).
 * Money and limits: what a person depends on is that a reached cap blocks or
 * warns as they chose for chats and for automations, that a CLI is only
 * warned, that a raised cap lets work through at once, and that an account
 * server that can't be reached never blocks work (the last totals plus this
 * computer's own turns stand in). The network (`SpendCapAccountApi`) is the
 * only thing faked; the account settings store is an in-memory copy.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBudgetCapService, type SpendCapAccountSource } from "./budgetCapService";
import { createSpendCapAccount, type SpendCapAccountApi } from "./spendCapAccount";
import type { AccountSpendTotals } from "../../../../../account-directory/src/cloud/contract";
import { SPEND_CAP_SETTING_KEY, type SpendCapRule } from "../../../shared/spendCap";
import type { BudgetCapConfig, UsageSnapshot, UsageWindow } from "../../../shared/types/usage";
import type { AdeTurnUsageRecord } from "../../../shared/types/turnUsage";

const REPO = "repo:github.com/acme/app";
const ROOT = "/work/acme-app";
// A Wednesday afternoon, UTC.
const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;

function kv() {
  const map = new Map<string, unknown>();
  return { getJson: <T,>(key: string) => (map.get(key) as T | undefined) ?? null, setJson: (key: string, value: unknown) => void map.set(key, value) } as never;
}

function rule(patch: Partial<SpendCapRule>): SpendCapRule {
  return { id: "cap-1", kind: "usd-per-week", provider: "any", limit: 20, chats: "block", automations: "warn", ...patch };
}

function sums(usd: number, provider = "claude"): AccountSpendTotals["allProjects"]["day"] {
  return { usd, estimated: false, byProvider: usd ? { [provider]: { usd, estimated: false } } : {}, machines: 1 };
}

function totalsAnswer(week: number, day = week): AccountSpendTotals {
  return { asOf: NOW, dayStart: 0, weekStart: 0, project: { day: sums(day), week: sums(week) }, allProjects: { day: sums(day), week: sums(week) } };
}

function turn(key: string, usd: number, patch: Partial<AdeTurnUsageRecord> = {}): AdeTurnUsageRecord {
  return {
    v: 1, key, at: new Date(NOW - 60_000).toISOString(), startedAt: null, sessionId: key.split(":")[0]!, turnId: key.split(":")[1]!,
    projectRoot: ROOT, laneId: null, surface: "work", parentSessionId: null, provider: "claude", status: "completed",
    requestedModel: null, servedModel: null, reasoningEffort: null, account: { provider: "claude", kind: "api_key" },
    accountKey: "claude:local", inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null,
    cacheWrite1hTokens: null, reasoningTokens: null, contextTokens: null, contextWindow: null, requestCount: null,
    subagentTokens: null, costUsd: usd, costSource: "provider", apiEquivalentUsd: null, planUsage: null,
    factoryCreditsSessionTotal: null, usageConfidence: null, durationMs: null, compactions: 0, ...patch,
  };
}

function setup(options: {
  rows?: Record<string, unknown>;
  local?: BudgetCapConfig;
  signedIn?: boolean;
  windows?: UsageWindow[];
  ledgerTurns?: AdeTurnUsageRecord[];
} = {}) {
  const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "spend-cap-"));
  tempDirs.push(adeHome);
  const rows = new Map<string, unknown>(Object.entries(options.rows ?? {}));
  let signedIn = options.signedIn ?? true;
  const server = {
    totals: totalsAnswer(0) as AccountSpendTotals | null,
    reachable: true,
    reported: [] as string[],
    reads: 0,
    /** When set, a report is stored at once but its answer waits for this. */
    holdAnswer: null as Promise<void> | null,
    /** When set, a totals read takes the sums when it starts but answers after this. */
    holdTotals: null as Promise<void> | null,
  };
  const api: SpendCapAccountApi = {
    async reportSpendTurns(report) {
      if (!server.reachable) throw new Error("offline");
      server.reported.push(...report.turns.map((entry) => entry.turnKey));
      if (server.holdAnswer) await server.holdAnswer;
      return { results: report.turns.map((entry) => ({ turnKey: entry.turnKey, ok: true as const, stored: "inserted" as const })) };
    },
    async spendTotals() {
      server.reads += 1;
      if (!server.reachable) throw new Error("offline");
      const answer = server.totals;
      if (server.holdTotals) await server.holdTotals;
      return answer;
    },
  };
  let clock = NOW;
  const spend = createSpendCapAccount({
    adeHome,
    api: async () => (signedIn ? api : null),
    accountUserId: () => (signedIn ? "user_1" : null),
    machineKey: () => "mac-1",
    repoKeyFor: () => REPO,
    now: () => clock,
  });
  let local = options.local ?? {};
  const account: SpendCapAccountSource = {
    readSetting: (scope, key) => rows.get(`${scope}|${key}`),
    writeSetting: (scope, key, value) => void rows.set(`${scope}|${key}`, value),
    signedIn: () => signedIn,
    accountUserId: () => (signedIn ? "user_1" : null),
    repositoryKeys: () => ({ own: REPO, write: REPO, read: [REPO], unproven: [], aliasesKnown: true }),
    spend: () => spend,
    computerName: () => "Studio",
  };
  const snapshot: UsageSnapshot = {
    windows: options.windows ?? [],
    pacing: { status: "on-track", projectedWeeklyPercent: 0, weekElapsedPercent: 0, expectedPercent: 0, deltaPercent: 0, etaHours: null, willLastToReset: true, resetsInHours: 0 },
    costs: [], extraUsage: [], lastPolledAt: new Date(NOW).toISOString(), errors: [],
  };
  const service = createBudgetCapService({
    db: kv(),
    logger,
    projectConfigService: {
      get: () => ({ local: { usage: local } }),
      save: ({ local: next }) => {
        local = (next?.usage as BudgetCapConfig) ?? {};
        return { local: next };
      },
    },
    usageTrackingService: { getUsageSnapshot: () => snapshot },
    projectRoot: ROOT,
    account,
    ledger: { readTurns: async () => options.ledgerTurns ?? [] },
    now: () => clock,
  });
  return {
    service,
    spend,
    server,
    rows,
    setCaps: (caps: SpendCapRule[], scope = REPO) => rows.set(`${scope}|${SPEND_CAP_SETTING_KEY}`, { v: 1, caps, timeZone: "UTC" }),
    signOut: () => { signedIn = false; },
    advance: (ms: number) => { clock += ms; },
  };
}

describe("checkSpendCap", () => {
  it("blocks or warns as the person chose for chats and for automations, and a CLI is only warned", async () => {
    const env = setup();
    env.setCaps([rule({ limit: 20, chats: "block", automations: "warn" })]);
    env.server.totals = totalsAnswer(18);
    // Under the cap: $18 on the server.
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "pay_per_use" })).action).toBe("allow");

    // This computer's own turn the server has not counted yet takes it over.
    env.server.reachable = false;
    env.spend.noteTurn(turn("s1:t1", 3));
    const chat = await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "pay_per_use" });
    expect(chat).toMatchObject({ action: "block", capSource: "account" });
    expect(chat.message).toContain("$20.00");
    expect((await env.service.checkSpendCap({ surface: "automation", provider: "claude", billing: "unknown" })).action).toBe("warn");
    expect((await env.service.checkSpendCap({ surface: "cli", provider: "claude" })).action).toBe("warn");
    // A plan turn adds no dollars, so a dollar cap never stops it.
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "plan" })).action).toBe("allow");
    // Another provider's cap does not stop Claude.
    env.setCaps([rule({ provider: "codex" })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "pay_per_use" })).action).toBe("allow");
  });

  it("lets a blocked chat send again as soon as the cap is raised or removed", async () => {
    const env = setup();
    env.server.totals = totalsAnswer(25);
    env.setCaps([rule({ limit: 20 })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("block");
    env.setCaps([rule({ limit: 50 })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    env.setCaps([rule({ limit: 20, chats: "warn" })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("warn");
    env.rows.clear();
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
  });

  it("never blocks because the account server can't be reached: the last totals plus own turns stand, else own turns alone", async () => {
    const env = setup();
    env.setCaps([rule({ limit: 10, kind: "usd-per-day" })]);
    // Never read, unreachable, no own turns: nothing is known to be spent.
    env.server.reachable = false;
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    // Own turns alone count while the server has never answered.
    env.spend.noteTurn(turn("s1:t1", 11));
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("block");

    // The server answers once ($4 today, the turn above included after it was accepted)...
    const fresh = setup();
    fresh.setCaps([rule({ limit: 10, kind: "usd-per-day" })]);
    fresh.server.totals = totalsAnswer(4);
    expect((await fresh.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    // ...then goes away. Its last answer stands, and a new own turn adds to it.
    fresh.server.reachable = false;
    fresh.advance(5 * 60_000);
    fresh.spend.noteTurn(turn("s2:t1", 5));
    expect((await fresh.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    fresh.spend.noteTurn(turn("s2:t2", 2));
    expect((await fresh.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("block");

    // A weekly cap across midnight: Wednesday's answer ($15 this week) still
    // counts on Thursday while the server is out of reach.
    const week = setup();
    week.setCaps([rule({ limit: 20, kind: "usd-per-week" })]);
    week.server.totals = totalsAnswer(15, 15);
    expect((await week.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    week.server.reachable = false;
    week.advance(12 * 60 * 60_000);
    week.spend.noteTurn(turn("s3:t1", 6, { at: new Date(NOW + 12 * 60 * 60_000 - 60_000).toISOString() }));
    expect((await week.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("block");
  });

  it("counts a turn once when the server's answer already includes it", async () => {
    const env = setup();
    env.setCaps([rule({ limit: 10 })]);
    env.spend.noteTurn(turn("s1:t1", 6));
    await env.spend.flush();
    expect(env.server.reported).toEqual(["s1:t1"]);
    // The server's sum includes the accepted turn: $6, not $12.
    env.server.totals = totalsAnswer(6);
    env.advance(2 * 60_000);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");

    // A totals read while the next report is in flight: the server already
    // stored that turn and counts it ($6 + $3), and its acceptance comes back
    // after the read. Once accepted, the turn counts once: $9, under $10.
    let answer!: () => void;
    env.server.holdAnswer = new Promise<void>((resolve) => { answer = resolve; });
    env.advance(2 * 60_000);
    env.spend.noteTurn(turn("s1:t2", 3));
    await vi.waitFor(() => expect(env.server.reported).toEqual(["s1:t1", "s1:t2"]));
    env.server.totals = totalsAnswer(9);
    env.advance(1_000);
    // Read during the report: that answer may or may not hold the turn.
    await env.service.checkSpendCap({ surface: "chat", provider: "claude" });
    env.advance(1_000);
    answer();
    await env.spend.flush();
    env.advance(1_000);
    const readsBefore = env.server.reads;
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
    // The answer read during the report is read again, not trusted as is.
    expect(env.server.reads).toBe(readsBefore + 1);

    // A read that starts before a turn is accepted and answers after: its
    // sums ($9) may lack the turn, so the turn ($3) still counts: $12 blocks.
    env.setCaps([rule({ limit: 12 })]);
    let totalsBack!: () => void;
    env.server.holdTotals = new Promise<void>((resolve) => { totalsBack = resolve; });
    env.advance(2 * 60_000);
    const readsBeforeSlow = env.server.reads;
    const check = env.service.checkSpendCap({ surface: "chat", provider: "claude" });
    await vi.waitFor(() => expect(env.server.reads).toBe(readsBeforeSlow + 1));
    env.server.holdTotals = null;
    env.advance(1_000);
    env.spend.noteTurn(turn("s1:t3", 3));
    await env.spend.flush();
    env.server.totals = totalsAnswer(12);
    env.advance(1_000);
    totalsBack();
    expect((await check).action).toBe("block");

    // A correction ($3 to $5) against an answer that held the first figure:
    // only the $2 difference adds. $14 stays under $15 while the server is away.
    env.setCaps([rule({ limit: 15 })]);
    env.advance(1_000);
    env.spend.noteTurn(turn("s1:t3", 5));
    await env.spend.flush();
    env.server.reachable = false;
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).action).toBe("allow");
  });

  it("blocks a plan turn at the plan window's percent, per login when the cap names one", async () => {
    const window = (accountId: string, percentUsed: number): UsageWindow => ({
      provider: "claude", windowType: "weekly", accountId, percentUsed, resetsAt: new Date(NOW + 86_400_000).toISOString(), resetsInMs: 86_400_000,
    });
    const env = setup({ windows: [window("claude:a", 85), window("claude:b", 40)] });
    env.setCaps([rule({ kind: "weekly-percent", provider: "claude", limit: 80 })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "plan" })).action).toBe("block");
    // A pay-per-use turn moves no plan window.
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "pay_per_use" })).action).toBe("allow");
    env.setCaps([rule({ kind: "weekly-percent", provider: "claude", limit: 80, loginId: "claude:b" })]);
    expect((await env.service.checkSpendCap({ surface: "chat", provider: "claude", billing: "plan" })).action).toBe("allow");
  });

  it("counts every project for an all-projects cap, and only this computer's cap when signed out", async () => {
    const env = setup({
      local: { spendCap: { v: 1, caps: [rule({ limit: 5 })] } },
      ledgerTurns: [turn("old:1", 3), turn("old:2", 1, { projectRoot: "/elsewhere" })],
    });
    env.setCaps([rule({ limit: 30 })], "all");
    env.server.totals = { ...totalsAnswer(2), allProjects: { day: sums(31), week: sums(31) } };
    const everywhere = await env.service.checkSpendCap({ surface: "chat", provider: "claude" });
    expect(everywhere.action).toBe("block");
    expect(everywhere.message).toContain("across all projects");

    // Signed out: no account cap; this computer's $5 cap counts its own $3 here.
    env.signOut();
    expect(await env.service.checkSpendCap({ surface: "chat", provider: "claude" })).toMatchObject({ action: "allow", capSource: "computer" });
  });
});

describe("moveLocalCapToAccount", () => {
  it("moves the old cap once, keeps the stricter of two computers' old caps, and never replaces a cap a person set", async () => {
    const old: BudgetCapConfig = { budgetCaps: [{ scope: "global", capType: "weekly-percent", provider: "claude", limit: 70, action: "block" }] };
    const first = setup({ local: old });
    // Before the move the old cap still applies.
    expect(first.service.moveLocalCapToAccount()).toEqual({ moved: true, merged: false });
    const moved = first.rows.get(`${REPO}|${SPEND_CAP_SETTING_KEY}`) as { caps: SpendCapRule[]; moved: boolean };
    expect(moved.moved).toBe(true);
    expect(moved.caps).toEqual([expect.objectContaining({ kind: "weekly-percent", provider: "claude", limit: 70, chats: "warn", automations: "block" })]);
    expect(first.service.moveLocalCapToAccount()).toEqual({ moved: false, merged: false });

    // A second computer with a stricter old cap joins the moved one.
    const second = setup({
      local: { budgetCaps: [{ scope: "global", capType: "weekly-percent", provider: "claude", limit: 60, action: "warn" }] },
      rows: { [`${REPO}|${SPEND_CAP_SETTING_KEY}`]: moved },
    });
    expect(second.service.moveLocalCapToAccount()).toEqual({ moved: true, merged: true });
    const joined = second.rows.get(`${REPO}|${SPEND_CAP_SETTING_KEY}`) as { caps: SpendCapRule[]; note: string };
    expect(joined.caps).toEqual([expect.objectContaining({ limit: 60, automations: "block" })]);
    expect(joined.note).toContain("stricter");

    // A cap a person saved (no move mark) stays as they set it.
    const third = setup({ local: old, rows: { [`${REPO}|${SPEND_CAP_SETTING_KEY}`]: { v: 1, caps: [rule({ limit: 90, kind: "weekly-percent" })] } } });
    expect(third.service.moveLocalCapToAccount()).toEqual({ moved: false, merged: false });
    expect((third.rows.get(`${REPO}|${SPEND_CAP_SETTING_KEY}`) as { caps: SpendCapRule[] }).caps[0]?.limit).toBe(90);
  });
});
