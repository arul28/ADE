import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import initSqlJs from "sql.js";
import type { Database, SqlJsStatic } from "sql.js";
import {
  createAutomationService,
  dispatchLaneAutomation,
  normalizeRuntimeRule,
  presetToTemplate,
  resolveLaneNameTemplate,
  scopeAutomationAdeActionArgs,
  triggerMatches,
} from "./automationService";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { createTestDirectoryLink } from "../../../test/symlinks";
import { advanceLaneToPrHead, resolvePrBranchLane } from "./automationPrBranchLane";
import { buildLinearAutomationDispatches } from "./linearAutomationDispatch";
import { SessionTurnAbandonedError } from "../chat/sessionTurnLimits";
import type { LinearIngressEventRecord } from "../../../shared/types/linearSync";
import {
  INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT,
  INGRESS_EVENT_MAX_ROWS_PER_PROJECT,
  RETENTION_PRUNE_INTERVAL_MS,
  RETENTION_PRUNE_WRITE_BUDGET,
} from "../state/dbMaintenanceApi";

type SqlValue = string | number | null | Uint8Array;

/** A run-command that prints the folder it runs in, the same through `sh -lc` and `cmd.exe /c` (`pwd` is not a Windows command). */
const PRINT_CWD = `"${process.execPath}" -e "process.stdout.write(process.cwd())"`;

type AdeDb = {
  run: (sql: string, params?: SqlValue[]) => void;
  runChanged: (sql: string, params?: SqlValue[]) => number;
  get: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T | null;
  all: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T[];
};

function mapExecRows(rows: { columns: string[]; values: unknown[][] }[]): Record<string, unknown>[] {
  const first = rows[0];
  if (!first) return [];
  const { columns, values } = first;
  const out: Record<string, unknown>[] = [];
  for (const row of values) {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i] ?? String(i)] = row[i];
    }
    out.push(obj);
  }
  return out;
}

let SQL: SqlJsStatic;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  const wasmDir = path.dirname(wasmPath);
  SQL = await initSqlJs({
    locateFile: (file) => path.join(wasmDir, file)
  });
});

describe("triggerMatches", () => {
  it("matches PR comment and review branch filters against the PR head branch", () => {
    const trigger = {
      source: "github-polling" as const,
      triggerType: "github.pr_commented" as const,
      branch: "feat/demo",
      targetBranch: "main",
      pr: {
        number: 42,
        title: "Demo",
        repo: "acme/ade",
        headBranch: "feat/demo",
        baseBranch: "main",
      },
    };

    expect(triggerMatches(
      { type: "github.pr_commented", branch: "feat/*" },
      trigger,
      undefined,
      undefined,
    )).toBe(true);
    expect(triggerMatches(
      { type: "github.pr_review_submitted", branch: "feat/*" },
      { ...trigger, triggerType: "github.pr_review_submitted" },
      undefined,
      undefined,
    )).toBe(true);
    expect(triggerMatches(
      { type: "github.pr_commented", branch: "release/*" },
      trigger,
      undefined,
      undefined,
    )).toBe(false);
  });

  it("matches linear.issue_labeled against the added labels only", () => {
    // The dispatch carries only the added label names in `labels`; the issue's
    // full label set lives in `linear.issue.labels`.
    const trigger = {
      triggerType: "linear.issue_labeled" as const,
      labels: ["ready-for-ade"],
      linear: {
        issue: {
          id: "issue-1",
          title: "Fix OAuth",
          team: "ENG",
          labels: ["bug", "ready-for-ade", "p1"],
        },
      },
    };

    // Configured label is among the added labels → matches.
    expect(triggerMatches(
      { type: "linear.issue_labeled", labels: ["ready-for-ade"] },
      trigger,
      undefined,
      undefined,
    )).toBe(true);

    // A label that's on the issue but was NOT just added must not match.
    expect(triggerMatches(
      { type: "linear.issue_labeled", labels: ["p1"] },
      trigger,
      undefined,
      undefined,
    )).toBe(false);
  });

  it("requires at least one added label for a label rule with no configured label", () => {
    const base = {
      triggerType: "linear.issue_labeled" as const,
      linear: { issue: { id: "issue-2", title: "X", team: "ENG", labels: ["x"] } },
    };
    expect(triggerMatches(
      { type: "linear.issue_labeled" },
      { ...base, labels: ["x"] },
      undefined,
      undefined,
    )).toBe(true);
    expect(triggerMatches(
      { type: "linear.issue_labeled" },
      { ...base, labels: [] },
      undefined,
      undefined,
    )).toBe(false);
  });

  it("matches lane.merged name and branch globs against lane context", () => {
    const trigger = {
      triggerType: "lane.merged" as const,
      laneId: "lane-42",
      laneName: "Release train",
      branch: "release/2026-07",
      pr: { number: 42, title: "Release", merged: true },
    };

    expect(triggerMatches(
      { type: "lane.merged", namePattern: "Release*", branch: "release/*" },
      trigger,
      trigger.branch,
      trigger.laneName,
    )).toBe(true);
    expect(triggerMatches(
      { type: "lane.merged", namePattern: "Nightly*" },
      trigger,
      trigger.branch,
      trigger.laneName,
    )).toBe(false);
    expect(triggerMatches(
      { type: "lane.created", namePattern: "Release*" },
      trigger,
      trigger.branch,
      trigger.laneName,
    )).toBe(false);
  });

  it.each([
    ["the exact bot login", ["dependabot[bot]"], "dependabot[bot]", true],
    ["the bot name without [bot]", ["dependabot"], "dependabot[bot]", true],
    ["an @-prefixed, mixed-case login", ["@Dependabot"], "dependabot[bot]", true],
    ["one of several authors", ["renovate[bot]", "dependabot[bot]"], "dependabot[bot]", true],
    ["a person when only the bot is allowed", ["dependabot[bot]"], "octocat", false],
    ["a different bot", ["dependabot"], "renovate[bot]", false],
  ])("matches a PR author filter against %s", (_label, authors, author, expected) => {
    const trigger = {
      triggerType: "github.pr_opened" as const,
      pr: { number: 7, title: "Bump @openai/codex", author, repo: "acme/ade" },
    };
    expect(triggerMatches({ type: "github.pr_opened", authors }, trigger, undefined, undefined)).toBe(expected);
  });
});

describe("dispatchLaneAutomation", () => {
  const lane = { branchRef: "refs/heads/feature", folder: "web" } as never;
  it.each([
    ["a lane a person made runs lane.created", { type: "lane-created", laneId: "l1", laneName: "Feature", lane }, "created"],
    ["an automation's own lane does not", { type: "lane-created", laneId: "l1", laneName: "Feature", lane, origin: "automation" }, null],
    ["a moved chat's copy does not", { type: "lane-created", laneId: "l1", laneName: "Feature", lane, origin: "move" }, null],
    ["an archive runs lane.archived", { type: "lane-archived", laneId: "l1", laneName: "Feature", branchRef: "refs/heads/feature", folder: "web" }, "archived"],
    ["a rename runs nothing", { type: "lane-renamed", laneId: "l1", laneName: "Feature" }, null],
  ] as const)("%s", (_name, event, expected) => {
    const automations = { onLaneCreated: vi.fn(), onLaneArchived: vi.fn() };
    dispatchLaneAutomation(automations, event as never);
    const lane = { laneId: "l1", laneName: "Feature", branchRef: "refs/heads/feature", folder: "web" };
    if (expected === "created") expect(automations.onLaneCreated).toHaveBeenCalledWith(lane);
    else expect(automations.onLaneCreated).not.toHaveBeenCalled();
    if (expected === "archived") expect(automations.onLaneArchived).toHaveBeenCalledWith(lane);
    else expect(automations.onLaneArchived).not.toHaveBeenCalled();
  });
});

describe("advanceLaneToPrHead", () => {
  const git = (cwd: string, ...args: string[]) => {
    return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
  };
  /** An origin with PR #7's head at `refs/pull/7/head`, and a lane cloned at its first commit. */
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-pr-advance-"));
    const origin = path.join(root, "origin.git");
    const seed = path.join(root, "seed");
    const lane = path.join(root, "lane");
    git(root, "init", "-q", "--bare", origin);
    git(root, "init", "-q", seed);
    fs.writeFileSync(path.join(seed, "a.txt"), "one\n");
    git(seed, "add", ".");
    git(seed, "commit", "-q", "-m", "one");
    git(seed, "push", "-q", origin, "HEAD:refs/heads/bump", "HEAD:refs/pull/7/head");
    git(root, "clone", "-q", "--branch", "bump", origin, lane);
    // The bot pushes again.
    fs.writeFileSync(path.join(seed, "a.txt"), "two\n");
    git(seed, "commit", "-q", "-am", "two");
    git(seed, "push", "-q", origin, "HEAD:refs/heads/bump", "+HEAD:refs/pull/7/head");
    return { root, seed, lane, prHead: git(seed, "rev-parse", "HEAD") };
  };

  it("moves a clean lane to the PR's latest commit", async () => {
    const { root, lane, prHead } = setup();
    try {
      await advanceLaneToPrHead(lane, "Bump", 7);
      expect(git(lane, "rev-parse", "HEAD")).toBe(prHead);
      // The content is the contract; git may check it out with CRLF on Windows (core.autocrlf).
      expect(fs.readFileSync(path.join(lane, "a.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("two\n");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["has uncommitted changes", (lane: string) => fs.writeFileSync(path.join(lane, "a.txt"), "local edit\n"), /uncommitted changes/],
    ["has diverged from the PR", (lane: string) => {
      fs.writeFileSync(path.join(lane, "b.txt"), "lane-only\n");
      git(lane, "add", ".");
      git(lane, "commit", "-q", "-m", "lane only");
    }, /diverged from PR #7/],
  ] as const)("leaves a lane that %s where it is and fails the run", async (_label, prepare, message) => {
    const { root, lane } = setup();
    try {
      prepare(lane);
      const before = git(lane, "rev-parse", "HEAD");
      await expect(advanceLaneToPrHead(lane, "Bump", 7)).rejects.toThrow(message);
      expect(git(lane, "rev-parse", "HEAD")).toBe(before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("resolvePrBranchLane", () => {
  const pr = { number: 7, title: "Bump", repo: "acme/ade", url: "https://github.com/acme/ade/pull/7" };
  const lane = { id: "lane-7", name: "Bump", branchRef: "dependabot/npm/codex" };
  const preflight = (block: Record<string, unknown> | null, canCreate = !block) => ({
    preflight: { canCreate, blockingConflict: block, headBranch: "dependabot/npm/codex" },
    lane: null,
    pr: null,
  });

  it("reuses the lane already linked to the PR, so a second event runs where the first did", async () => {
    const createLaneFromPrBranch = vi.fn();
    const advanceLaneToPrHead = vi.fn(async () => {});
    const result = await resolvePrBranchLane({
      pr,
      triggerLane: null,
      laneName: "",
      prService: {
        preflightCreateLaneFromPrBranch: vi.fn(async () => preflight({ code: "already_mapped", message: "linked", laneId: "lane-7" })),
        createLaneFromPrBranch,
      } as never,
      listActiveLanes: async () => [lane],
      advanceLaneToPrHead,
    });
    expect(result).toEqual(lane);
    expect(createLaneFromPrBranch).not.toHaveBeenCalled();
    // A bot may have pushed since: the reused lane moves to the PR's head first.
    expect(advanceLaneToPrHead).toHaveBeenCalledWith(lane, 7);
  });

  it("imports the PR's branch by its URL with the rule's lane name when no lane is linked", async () => {
    const createLaneFromPrBranch = vi.fn(async () => ({ lane, pr: {}, preflight: {} }));
    const result = await resolvePrBranchLane({
      pr,
      triggerLane: null,
      laneName: "Dependabot: Bump",
      prService: { preflightCreateLaneFromPrBranch: vi.fn(async () => preflight(null)), createLaneFromPrBranch } as never,
      listActiveLanes: async () => [],
      advanceLaneToPrHead: async () => {},
    });
    expect(result).toEqual(lane);
    expect(createLaneFromPrBranch).toHaveBeenCalledWith({ prUrlOrNumber: pr.url, laneName: "Dependabot: Bump" }, { origin: "automation" });
  });

  it("uses the lane a racing event just imported instead of failing", async () => {
    const preflightCreateLaneFromPrBranch = vi.fn()
      .mockResolvedValueOnce(preflight(null))
      .mockResolvedValueOnce(preflight({ code: "already_mapped", message: "linked", laneId: "lane-7" }));
    const result = await resolvePrBranchLane({
      pr,
      triggerLane: null,
      laneName: "",
      prService: {
        preflightCreateLaneFromPrBranch,
        createLaneFromPrBranch: vi.fn(async () => { throw new Error("worktree already exists"); }),
      } as never,
      listActiveLanes: async () => [lane],
      advanceLaneToPrHead: async () => {},
    });
    expect(result).toEqual(lane);
    expect(preflightCreateLaneFromPrBranch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the linked lane is archived", { pr, block: { code: "already_mapped", message: "PR #7 is linked to 'Old'.", laneId: "lane-old" } }, /archived/],
    ["the linked lane is on another branch", { pr, block: { code: "already_mapped", message: "linked", laneId: "lane-main" } }, /not on the PR's branch 'dependabot\/npm\/codex'/],
    ["the import is blocked", { pr, block: { code: "branch_owned", message: "Branch is checked out in another lane." } }, /checked out in another lane/],
    ["the trigger carries no PR", { pr: null, block: null }, /trigger has no pull request/],
  ] as const)("fails without falling back to another lane when %s", async (_label, { pr: triggerPr, block }, message) => {
    const createLaneFromPrBranch = vi.fn();
    await expect(resolvePrBranchLane({
      pr: triggerPr,
      triggerLane: null,
      laneName: "",
      prService: { preflightCreateLaneFromPrBranch: vi.fn(async () => preflight(block, false)), createLaneFromPrBranch } as never,
      listActiveLanes: async () => [lane, { id: "lane-main", name: "Primary", branchRef: "refs/heads/main" }],
      advanceLaneToPrHead: async () => {},
    })).rejects.toThrow(message);
    expect(createLaneFromPrBranch).not.toHaveBeenCalled();
  });
});

describe("normalizeRuntimeRule", () => {
  it("normalizes legacy prompt-at-run lane mode to require-on-trigger", () => {
    const normalized = normalizeRuntimeRule({
      id: "legacy-prompt-at-run",
      name: "Legacy prompt at run",
      enabled: true,
      mode: "review",
      triggers: [{ type: "manual" }],
      trigger: { type: "manual" },
      execution: { kind: "agent-session", laneMode: "prompt-at-run" } as any,
      executor: { mode: "automation-bot" },
      prompt: "Run in the supplied lane.",
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:test",
      actions: [],
    });

    expect(normalized.execution?.laneMode).toBe("require-on-trigger");
  });
});

describe("automation ingress enable gating", () => {
  function makeProjectConfigHarness(rule: any, ui: Record<string, unknown> = {}) {
    let snapshot: any = {
      trust: { sharedHash: "", localHash: "" },
      shared: {},
      local: { automations: [{ id: rule.id, enabled: rule.enabled }] },
      effective: { automations: [rule], providerMode: "guest", ui },
    };
    return {
      service: {
        get: () => snapshot,
        save: (next: any) => {
          const nextLocal = next.local ?? snapshot.local;
          snapshot = {
            ...snapshot,
            ...next,
            effective: {
              ...snapshot.effective,
              ui: nextLocal.ui ?? snapshot.effective.ui,
              automations: nextLocal.automations?.map((entry: any) => ({ ...rule, ...entry })) ?? snapshot.effective.automations,
            },
          };
          return snapshot;
        },
        // No account store here, so the rule methods edit the local file, as the real service does.
        saveAutomationRule(next: any) {
          const automations = [...(snapshot.local.automations ?? []).filter((entry: any) => entry.id !== next.id), next];
          return this.save({ shared: snapshot.shared, local: { ...snapshot.local, automations } });
        },
      } as any,
      getSnapshot: () => snapshot,
    };
  }

  function createServiceForRule(
    rule: any,
    ui: Record<string, unknown> = {},
    capabilities: { githubPollingAvailable?: () => boolean; linearIngressAvailable?: () => boolean } = {},
  ) {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectConfig = makeProjectConfigHarness(rule, ui);
    const service = createAutomationService({
      db: db as any,
      logger,
      projectId: "proj",
      projectRoot: "/tmp",
      laneService: {
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: "/tmp" }),
        getLaneWorktreePath: () => "/tmp",
      } as any,
      projectConfigService: projectConfig.service,
      ...capabilities,
    });
    return { service, projectConfig };
  }


  it("allows manually running a disabled automation", async () => {
    const rule = normalizeRuntimeRule({
      id: "manual-disabled",
      name: "Manual disabled",
      enabled: false,
      mode: "review",
      triggers: [{ type: "manual" }],
      trigger: { type: "manual" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: [],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:manual-disabled",
      actions: [],
    });
    const { service } = createServiceForRule(rule);

    try {
      await expect(service.triggerManually({ id: rule.id })).resolves.toMatchObject({
        automationId: rule.id,
        status: "succeeded",
      });
    } finally {
      service.dispose();
    }
  });

  it("blocks Linear rules without event ingress and allows them once the capability is connected", () => {
    const rule = normalizeRuntimeRule({
      id: "linear-label",
      name: "Linear label",
      enabled: false,
      mode: "review",
      triggers: [{ type: "linear.issue_labeled" }],
      trigger: { type: "linear.issue_labeled" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Smoke test",
      reviewProfile: "quick",
      toolPalette: ["linear"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:linear-label",
      actions: [],
    });
    const { service } = createServiceForRule(rule);

    expect(() => service.toggle({ id: rule.id, enabled: true })).toThrow("Connect Linear events in Automations settings.");
    service.setLinearIngressAvailable(() => true);
    expect(() => service.toggle({ id: rule.id, enabled: true })).not.toThrow();
    expect(service.list()[0]?.enabled).toBe(true);
    expect(service.hasEnabledLinearRules()).toBe(true);
  });

  it("allows GitHub rules with direct polling and blocks them without any ingress path", () => {
    const rule = normalizeRuntimeRule({
      id: "github-polling-gate",
      name: "GitHub polling gate",
      enabled: false,
      mode: "review",
      triggers: [{ type: "github.issue_labeled" }],
      trigger: { type: "github.issue_labeled" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:github-polling-gate",
      actions: [],
    });
    const blocked = createServiceForRule(rule, {}, { githubPollingAvailable: () => false });
    expect(() => blocked.service.toggle({ id: rule.id, enabled: true })).toThrow(/Connect a GitHub repository/);

    const allowed = createServiceForRule(rule, {}, { githubPollingAvailable: () => true });
    expect(() => allowed.service.toggle({ id: rule.id, enabled: true })).not.toThrow();
    expect(allowed.service.hasEnabledGithubRules()).toBe(true);
  });

  it("allows external event automations when a public gateway URL is configured", () => {
    const rule = normalizeRuntimeRule({
      id: "github-label",
      name: "GitHub label",
      enabled: false,
      mode: "review",
      triggers: [{ type: "github.issue_labeled" }],
      trigger: { type: "github.issue_labeled" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Smoke test",
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:github-label",
      actions: [],
    });
    const { service, projectConfig } = createServiceForRule(rule, {
      webhookGatewayPublicUrl: "https://ade.example.com/ade-webhooks",
    });

    expect(() => service.toggle({ id: rule.id, enabled: true })).not.toThrow();
    expect(projectConfig.getSnapshot().local.automations[0]?.enabled).toBe(true);
  });

  it("does not treat a saved Tailscale URL as ready before Funnel is verified", () => {
    const rule = normalizeRuntimeRule({
      id: "github-label",
      name: "GitHub label",
      enabled: false,
      mode: "review",
      triggers: [{ type: "github.issue_labeled" }],
      trigger: { type: "github.issue_labeled" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Smoke test",
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:github-label",
      actions: [],
    });
    const { service } = createServiceForRule(rule, {
      webhookGatewayPublicUrl: "https://ade-dev.tail000000.ts.net/ade-webhooks",
    });

    const status = service.getIngressStatus().webhookGateway;
    expect(status.publicUrl).toBe("https://ade-dev.tail000000.ts.net/ade-webhooks");
    expect(status.ready).toBe(false);
    expect(status.status).toBe("pending-approval");
    expect(() => service.toggle({ id: rule.id, enabled: true })).toThrow(/Connect a GitHub repository/);
  });

  it("reports GitHub relay delivery as ready", () => {
    const rule = normalizeRuntimeRule({
      id: "github-relay-delivery",
      name: "GitHub relay delivery",
      enabled: false,
      mode: "review",
      triggers: [{ type: "github.issue_labeled" }],
      trigger: { type: "github.issue_labeled" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:github-relay-delivery",
      actions: [],
    });
    const { service } = createServiceForRule(rule, {}, { githubPollingAvailable: () => false });

    service.updateIngressStatus({
      githubRelay: { configured: true, healthy: true, status: "ready" },
    });

    expect(service.getIngressStatus().delivery?.github).toEqual({
      ready: true,
      via: "github-relay",
      setupError: null,
    });
  });

  it("does not count an errored GitHub relay as a delivery path", () => {
    const rule = normalizeRuntimeRule({
      id: "github-relay-error",
      name: "GitHub relay error",
      enabled: false,
      mode: "review",
      triggers: [{ type: "github.issue_labeled" }],
      trigger: { type: "github.issue_labeled" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:github-relay-error",
      actions: [],
    });
    const { service } = createServiceForRule(rule, {}, { githubPollingAvailable: () => false });

    service.updateIngressStatus({
      githubRelay: { configured: true, healthy: false, status: "error" },
    });

    expect(service.getIngressStatus().delivery?.github).toEqual({
      ready: false,
      via: null,
      setupError: "Connect a GitHub repository, configure the GitHub relay, or start the local webhook server in Automations settings.",
    });
    expect(() => service.toggle({ id: rule.id, enabled: true })).toThrow(/Connect a GitHub repository/);
  });

  it("treats legacy git.pr_* triggers as GitHub delivery for enable-gating", () => {
    const rule = normalizeRuntimeRule({
      id: "legacy-git-pr",
      name: "Legacy git.pr trigger",
      enabled: false,
      mode: "review",
      triggers: [{ type: "git.pr_opened" }],
      trigger: { type: "git.pr_opened" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: ["github"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:legacy-git-pr",
      actions: [],
    });
    const { service } = createServiceForRule(rule, {}, { githubPollingAvailable: () => false });

    expect(() => service.toggle({ id: rule.id, enabled: true })).toThrow(/Connect a GitHub repository/);

    service.updateIngressStatus({
      githubRelay: { configured: true, healthy: true, status: "ready" },
    });
    const summaries = service.toggle({ id: rule.id, enabled: true });
    expect(summaries.find((r) => r.id === rule.id)?.enabled).toBe(true);
    expect(service.getIngressStatus().delivery?.github.ready).toBe(true);
  });

  it("reports unavailable GitHub delivery and mirrors Linear ingress capability", () => {
    const rule = normalizeRuntimeRule({
      id: "ingress-delivery-status",
      name: "Ingress delivery status",
      enabled: false,
      mode: "review",
      triggers: [{ type: "manual" }],
      trigger: { type: "manual" },
      execution: { kind: "built-in", builtIn: { actions: [] } },
      executor: { mode: "automation-bot" },
      reviewProfile: "quick",
      toolPalette: [],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:ingress-delivery-status",
      actions: [],
    });
    let linearAvailable = true;
    const { service } = createServiceForRule(rule, {}, {
      githubPollingAvailable: () => false,
      linearIngressAvailable: () => linearAvailable,
    });

    const available = service.getIngressStatus().delivery;
    expect(available?.github).toEqual({
      ready: false,
      via: null,
      setupError: "Connect a GitHub repository, configure the GitHub relay, or start the local webhook server in Automations settings.",
    });
    expect(available?.linear).toEqual({
      ready: true,
      via: "linear-relay",
      setupError: null,
    });

    linearAvailable = false;
    expect(service.getIngressStatus().delivery?.linear).toEqual({
      ready: false,
      via: null,
      setupError: "Connect Linear events in Automations settings.",
    });
  });

  it("saves and clears the public gateway URL through the automation runtime", async () => {
    const rule = normalizeRuntimeRule({
      id: "manual-smoke",
      name: "Manual smoke",
      enabled: true,
      mode: "review",
      triggers: [{ type: "manual" }],
      trigger: { type: "manual" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Smoke test",
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:manual-smoke",
      actions: [],
    });
    const { service, projectConfig } = createServiceForRule(rule);

    const saved = await service.setWebhookGatewayPublicUrl({
      publicUrl: "https://ade.example.com/ade-webhooks/",
    });
    expect(saved.publicUrl).toBe("https://ade.example.com/ade-webhooks");
    expect(saved.ready).toBe(true);
    expect(projectConfig.getSnapshot().local.ui.webhookGatewayPublicUrl).toBe("https://ade.example.com/ade-webhooks");

    const cleared = await service.setWebhookGatewayPublicUrl({ publicUrl: null });
    expect(cleared.publicUrl).toBeNull();
    expect(projectConfig.getSnapshot().local.ui.webhookGatewayPublicUrl).toBeUndefined();
  });

  it("rejects non-HTTPS public gateway URLs", async () => {
    const rule = normalizeRuntimeRule({
      id: "manual-smoke",
      name: "Manual smoke",
      enabled: true,
      mode: "review",
      triggers: [{ type: "manual" }],
      trigger: { type: "manual" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Smoke test",
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:manual-smoke",
      actions: [],
    });
    const { service } = createServiceForRule(rule);

    await expect(service.setWebhookGatewayPublicUrl({ publicUrl: "http://localhost:3000" })).rejects.toThrow(/HTTPS/);
  });
});

function createInMemoryAdeDb(): { db: AdeDb; raw: Database } {
  const raw = new SQL.Database();
  raw.run(`
    create table automation_runs(
      id text primary key,
      project_id text not null,
      automation_id text not null,
      chat_session_id text,
      worker_run_id text,
      worker_agent_id text,
      queue_item_id text,
      ingress_event_id text,
      trigger_type text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      execution_kind text,
      queue_status text,
      executor_mode text,
      actions_completed integer not null,
      actions_total integer not null,
      error_message text,
      verification_required integer not null default 0,
      spend_usd real not null default 0,
      trigger_metadata text,
      summary text,
      confidence_json text,
      billing_code text,
      linked_procedure_ids_json text,
      procedure_feedback_json text
    )
  `);
  raw.run(`
    create table automation_action_results(
      id text primary key,
      project_id text not null,
      run_id text not null,
      action_index integer not null,
      action_type text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      error_message text,
      output text
    )
  `);
  raw.run(`
    create table automation_ingress_events(
      id text primary key,
      project_id text not null,
      source text not null,
      event_key text not null,
      automation_ids_json text not null,
      trigger_type text not null,
      event_name text,
      status text not null,
      summary text,
      error_message text,
      cursor text,
      raw_payload_json text,
      received_at text not null
    )
  `);
  raw.run(`
    create table automation_ingress_cursors(
      project_id text not null,
      source text not null,
      cursor text,
      updated_at text not null,
      primary key(project_id, source)
    )
  `);
  raw.run("create table kv(key text primary key, value text not null)");

  const run = (sql: string, params: SqlValue[] = []) => raw.run(sql, params);
  const runChanged = (sql: string, params: SqlValue[] = []): number => {
    raw.run(sql, params);
    return raw.getRowsModified();
  };
  const all = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] =>
    mapExecRows(raw.exec(sql, params)) as T[];
  const get = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T | null =>
    all<T>(sql, params)[0] ?? null;

  return { raw, db: { run, runChanged, all, get } };
}

function createLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {}
  } as any;
}

describe("automationService integration", () => {
  it("creates one run and chat for a scheduled occurrence shared by concurrent service instances", async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-occurrence-"));
    const dbPath = path.join(tempRoot, "ade.db");
    const firstDb = await openFreshKvDb(dbPath, createLogger());
    const secondDb = await openFreshKvDb(dbPath, createLogger());
    firstDb.run(
      `
        insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
        values (?, ?, ?, ?, ?, ?)
      `,
      ["proj", "/tmp", "Test", "main", new Date().toISOString(), new Date().toISOString()],
    );
    const callbacks: Array<(scheduledAt?: Date | string) => void> = [];
    const cronScheduler = {
      validate: vi.fn(() => true),
      schedule: vi.fn((_expression: string, callback: (scheduledAt?: Date | string) => void) => {
        callbacks.push(callback);
        return { stop: vi.fn() };
      }),
    };
    const rule = normalizeRuntimeRule({
      id: "release-ade",
      name: "Release ADE",
      enabled: true,
      mode: "review",
      triggers: [{ type: "schedule", cron: "0 9 * * 1-5" }],
      trigger: { type: "schedule", cron: "0 9 * * 1-5" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Run the release.",
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:release-ade",
      actions: [],
    });
    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        local: { automations: [rule] },
        effective: { automations: [rule], providerMode: "guest" },
      }),
    } as any;
    const laneService = {
      list: vi.fn(async () => [{
        id: "lane-primary",
        name: "Main",
        laneType: "primary",
        branchRef: "main",
        worktreePath: "/tmp",
      }]),
      getLaneWorktreePath: vi.fn(() => "/tmp"),
      getLaneBaseAndBranch: vi.fn(() => ({
        baseRef: "main",
        branchRef: "main",
        worktreePath: "/tmp",
      })),
    } as any;
    const agentChatService = {
      createSession: vi.fn(async (args: any) => ({
        id: "release-chat",
        laneId: args.laneId,
      })),
      runSessionTurn: vi.fn(async () => ({ outputText: "Release complete." })),
    } as any;

    const createService = (db: typeof firstDb) => createAutomationService({
      db,
      logger: createLogger(),
      projectId: "proj",
      projectRoot: "/tmp",
      laneService,
      projectConfigService,
      agentChatService,
      cronScheduler,
    });
    const first = createService(firstDb);
    const second = createService(secondDb);
    try {
      expect(callbacks).toHaveLength(2);
      const scheduledAt = new Date("2026-07-30T13:00:00.000Z");
      await Promise.all(callbacks.map((callback) =>
        Promise.resolve().then(() => callback(scheduledAt))));

      await vi.waitFor(() => {
        expect(agentChatService.createSession).toHaveBeenCalledTimes(1);
        expect(firstDb.all(
          "select id from automation_runs where automation_id = 'release-ade'",
        )).toHaveLength(1);
      });
      expect(firstDb.all(
        "select occurrence_key, trigger_index, cron_expression, scheduled_slot from automation_schedule_occurrences",
      )).toEqual([
        expect.objectContaining({
          trigger_index: 0,
          cron_expression: "0 9 * * 1-5",
          scheduled_slot: scheduledAt.toISOString(),
        }),
      ]);
    } finally {
      first.dispose();
      second.dispose();
      firstDb.close();
      secondDb.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("uses the current rule config when a schedule callback fires after a config reload or a freeze", async () => {
    const { db } = createInMemoryAdeDb();
    const callbacks: Array<(scheduledAt?: Date | string) => void> = [];
    const stops: Array<ReturnType<typeof vi.fn>> = [];
    let rule = normalizeRuntimeRule({
      id: "release-ade",
      name: "Release ADE",
      enabled: true,
      mode: "review",
      triggers: [{ type: "schedule", cron: "0 9 * * 1-5" }],
      trigger: { type: "schedule", cron: "0 9 * * 1-5" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Run the release.",
      modelConfig: { modelId: "anthropic/claude-opus-5" },
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:release-ade",
      actions: [],
    });
    let configReadFails = false;
    const projectConfigService = {
      get: () => {
        if (configReadFails) throw new Error("config busy");
        return {
          trust: { sharedHash: "", localHash: "" },
          local: { automations: [rule] },
          effective: { automations: [rule], providerMode: "guest" },
        };
      },
    } as any;
    const laneService = {
      list: vi.fn(async () => [{
        id: "lane-primary",
        name: "Main",
        laneType: "primary",
        branchRef: "main",
        worktreePath: "/tmp",
      }]),
      getLaneWorktreePath: vi.fn(() => "/tmp"),
      getLaneBaseAndBranch: vi.fn(() => ({
        baseRef: "main",
        branchRef: "main",
        worktreePath: "/tmp",
      })),
    } as any;
    const agentChatService = {
      createSession: vi.fn(async (args: any) => ({
        id: "release-chat",
        laneId: args.laneId,
      })),
      runSessionTurn: vi.fn(async () => ({ outputText: "Release complete." })),
    } as any;
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot: "/tmp",
      laneService,
      projectConfigService,
      agentChatService,
      cronScheduler: {
        validate: vi.fn(() => true),
        schedule: vi.fn((_expression: string, callback: (scheduledAt?: Date | string) => void) => {
          callbacks.push(callback);
          const stop = vi.fn();
          stops.push(stop);
          return { stop };
        }),
      },
    });

    try {
      rule = normalizeRuntimeRule({
        ...rule,
        modelConfig: { modelId: "openai/gpt-5.6-luna", thinkingLevel: "xhigh" },
      });
      service.reloadFromConfig();
      callbacks[0]!(new Date("2026-07-30T13:00:00.000Z"));

      await vi.waitFor(() => {
        expect(agentChatService.createSession).toHaveBeenCalledTimes(1);
      });
      expect(agentChatService.createSession).toHaveBeenCalledWith(expect.objectContaining({
        provider: "codex",
        model: "gpt-5.6-luna",
        modelId: "openai/gpt-5.6-luna",
        reasoningEffort: "xhigh",
      }));
      // No limits on the rule means no clock on the turn, like a chat started by hand.
      expect(agentChatService.runSessionTurn).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: "release-chat",
        timeoutMs: null,
        idleTimeoutMs: null,
      }));

      rule = normalizeRuntimeRule({
        ...rule,
        triggers: [{ type: "schedule", cron: "0 10 * * 1-5" }],
        trigger: { type: "schedule", cron: "0 10 * * 1-5" },
      });
      service.reloadFromConfig();
      expect(stops[0]).toHaveBeenCalledTimes(1);
      expect(callbacks).toHaveLength(2);

      callbacks[0]!(new Date("2026-07-30T13:01:00.000Z"));
      expect(agentChatService.createSession).toHaveBeenCalledTimes(1);
      callbacks[1]!(new Date("2026-07-30T13:01:00.000Z"));
      await vi.waitFor(() => {
        expect(agentChatService.createSession).toHaveBeenCalledTimes(2);
      });

      // A config that can't be read at the wake leaves the armed task running.
      configReadFails = true;
      service.rearmSchedulesAfterFreeze();
      configReadFails = false;
      expect(stops[1]).not.toHaveBeenCalled();
      expect(callbacks).toHaveLength(2);

      // After a freeze the cron task is scheduled again from the wall clock,
      // and the new task still runs the rule.
      service.rearmSchedulesAfterFreeze();
      expect(stops[1]).toHaveBeenCalledTimes(1);
      expect(callbacks).toHaveLength(3);
      callbacks[2]!(new Date("2026-07-31T14:00:00.000Z"));
      await vi.waitFor(() => {
        expect(agentChatService.createSession).toHaveBeenCalledTimes(3);
      });
    } finally {
      service.dispose();
    }
  });

  it("skips a queued scheduled occurrence after config reload", async () => {
    const { db } = createInMemoryAdeDb();
    const callbacks: Array<(scheduledAt?: Date | string) => void> = [];
    let releaseFirstRun!: (result: { outputText: string }) => void;
    const firstRun = new Promise<{ outputText: string }>((resolve) => {
      releaseFirstRun = resolve;
    });
    let rule = normalizeRuntimeRule({
      id: "queued-reload",
      name: "Queued reload",
      enabled: true,
      mode: "review",
      triggers: [{ type: "schedule", cron: "0 9 * * 1-5" }],
      trigger: { type: "schedule", cron: "0 9 * * 1-5" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Run the queued job.",
      modelConfig: { modelId: "openai/gpt-5.6-luna" },
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:queued-reload",
      actions: [],
    });
    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        local: { automations: [rule] },
        effective: { automations: [rule], providerMode: "guest" },
      }),
    } as any;
    const laneService = {
      list: vi.fn(async () => [{
        id: "lane-primary",
        name: "Main",
        laneType: "primary",
        branchRef: "main",
        worktreePath: "/tmp",
      }]),
      getLaneWorktreePath: vi.fn(() => "/tmp"),
      getLaneBaseAndBranch: vi.fn(() => ({
        baseRef: "main",
        branchRef: "main",
        worktreePath: "/tmp",
      })),
    } as any;
    const agentChatService = {
      createSession: vi.fn(async () => ({ id: "queued-chat", laneId: "lane-primary" })),
      runSessionTurn: vi.fn(() => firstRun),
    } as any;
    const logger = createLogger();
    logger.info = vi.fn();
    const service = createAutomationService({
      db: db as any,
      logger,
      projectId: "proj",
      projectRoot: "/tmp",
      laneService,
      projectConfigService,
      agentChatService,
      cronScheduler: {
        validate: vi.fn(() => true),
        schedule: vi.fn((_expression: string, callback: (scheduledAt?: Date | string) => void) => {
          callbacks.push(callback);
          return { stop: vi.fn() };
        }),
      },
    });

    try {
      callbacks[0]!(new Date("2026-07-30T13:00:00.000Z"));
      await vi.waitFor(() => {
        expect(agentChatService.createSession).toHaveBeenCalledTimes(1);
      });

      callbacks[0]!(new Date("2026-07-30T13:01:00.000Z"));
      rule = normalizeRuntimeRule({ ...rule, enabled: false });
      service.reloadFromConfig();
      releaseFirstRun({ outputText: "First run complete." });

      await vi.waitFor(() => {
        expect(logger.info).toHaveBeenCalledWith(
          "automations.trigger.suppressed",
          expect.objectContaining({ automationId: "queued-reload", triggerType: "schedule", reason: "disabled" }),
        );
      });
      expect(agentChatService.createSession).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
    }
  });

  it("preserves cancellation when a deleted automation chat rejects its active turn", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const callbacks: Array<(scheduledAt?: Date | string) => void> = [];
    let rejectTurn!: (error: Error) => void;
    const turn = new Promise<never>((_resolve, reject) => {
      rejectTurn = reject;
    });
    const rule = normalizeRuntimeRule({
      id: "delete-race",
      name: "Delete race",
      enabled: true,
      mode: "review",
      triggers: [{ type: "schedule", cron: "* * * * *" }],
      trigger: { type: "schedule", cron: "* * * * *" },
      execution: { kind: "agent-session", session: {} },
      executor: { mode: "automation-bot" },
      prompt: "Keep running.",
      reviewProfile: "quick",
      toolPalette: ["repo"],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only", createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" },
      billingCode: "auto:delete-race",
      actions: [],
    });
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot: "/tmp",
      laneService: {
        list: vi.fn(async () => [{ id: "lane-primary", laneType: "primary" }]),
        getLaneWorktreePath: vi.fn(() => "/tmp"),
        getLaneBaseAndBranch: vi.fn(() => ({
          baseRef: "main",
          branchRef: "main",
          worktreePath: "/tmp",
        })),
      } as any,
      projectConfigService: {
        get: () => ({
          trust: { sharedHash: "", localHash: "" },
          local: { automations: [rule] },
          effective: { automations: [rule], providerMode: "guest" },
        }),
      } as any,
      agentChatService: {
        createSession: vi.fn(async () => ({ id: "deleted-chat", laneId: "lane-primary" })),
        runSessionTurn: vi.fn(() => turn),
      } as any,
      cronScheduler: {
        validate: () => true,
        schedule: (_expression, callback) => {
          callbacks.push(callback);
          return { stop: vi.fn() };
        },
      },
    });

    callbacks[0]!(new Date("2026-07-30T13:00:00.000Z"));
    await vi.waitFor(() => {
      expect(mapExecRows(raw.exec(
        "select status from automation_runs where automation_id = 'delete-race'",
      ))).toEqual([{ status: "running" }]);
    });
    const run = mapExecRows(raw.exec(
      "select id from automation_runs where automation_id = 'delete-race'",
    ))[0]!;

    service.cancelRunForDeletedChat({
      sessionId: "deleted-chat",
      runId: String(run.id),
    });
    rejectTurn(new Error("Chat session was deleted."));

    await vi.waitFor(() => {
      expect(mapExecRows(raw.exec(
        "select status, queue_status, error_message from automation_runs where automation_id = 'delete-race'",
      ))).toEqual([{
        status: "cancelled",
        queue_status: "archived",
        error_message: "Automation chat was deleted.",
      }]);
      expect(mapExecRows(raw.exec(
        "select status, error_message from automation_action_results where run_id = ?",
        [String(run.id)],
      ))).toEqual([{
        status: "cancelled",
        error_message: "Automation chat was deleted.",
      }]);
    });
    service.dispose();
  });

  it("pauses lane.created rules during a burst of new lanes until lanes stop coming", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-11-30T12:00:00Z"));
    const { db } = createInMemoryAdeDb();
    const logger = { ...createLogger(), error: vi.fn() };
    // A lane.created rule that matches none of these lanes, so no run starts;
    // each dispatch still looks the lane up once.
    const rule = {
      id: "on-release-lane",
      name: "On release lane",
      trigger: { type: "lane.created" as const, namePattern: "Release*" },
      actions: [{ type: "run-command" as const, command: "echo lane", timeoutMs: 10_000 }],
      enabled: true,
    };
    const getLaneBaseAndBranch = vi.fn(() => ({ baseRef: "main", branchRef: "feature", worktreePath: "/tmp" }));
    const service = createAutomationService({
      db: db as any,
      logger,
      projectId: "proj",
      projectRoot: "/tmp",
      laneService: { list: async () => [], getLaneWorktreePath: () => "/tmp", getLaneBaseAndBranch } as any,
      projectConfigService: {
        get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }),
      } as any,
    });
    const newLane = (n: number) => service.onLaneCreated({ laneId: `lane-${n}`, laneName: `Feature ${n}` });
    try {
      for (let n = 0; n < 20; n += 1) newLane(n);
      expect(getLaneBaseAndBranch).toHaveBeenCalledTimes(12);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith("automations.lane_created.paused", expect.objectContaining({ limit: 12 }));

      // Lanes still coming keep it paused, past the first ten minutes.
      vi.setSystemTime(Date.now() + 9 * 60_000);
      newLane(20);
      vi.setSystemTime(Date.now() + 9 * 60_000);
      newLane(21);
      expect(getLaneBaseAndBranch).toHaveBeenCalledTimes(12);

      // Ten quiet minutes later the rules hear new lanes again.
      vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
      newLane(22);
      expect(getLaneBaseAndBranch).toHaveBeenCalledTimes(13);
      expect(logger.error).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
      vi.useRealTimers();
    }
  });

  it("dispatches commit trigger and logs the run", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "on-commit",
      name: "On commit",
      trigger: { type: "git.commit" as const, branch: "main" },
      actions: [{ type: "run-command" as const, command: "echo commit", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane1", laneType: "primary", branchRef: "main" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    service.onHeadChanged({ laneId: "lane1", preHeadSha: null, postHeadSha: "abc", reason: "test" });

    const start = Date.now();
    while (Date.now() - start < 3_000) {
      const rows = mapExecRows(raw.exec("select status from automation_runs where automation_id = 'on-commit'"));
      if (rows.length) {
        expect(String(rows[0]?.status)).toMatch(/succeeded|failed|running/);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("Timed out waiting for commit automation run");
  });

  it("logs a successful run-command execution", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "echo",
      name: "Echo",
      trigger: { type: "manual" as const },
      actions: [{ type: "run-command" as const, command: "echo hello", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      }),
      save: () => {
        throw new Error("not used");
      }
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    const run = await service.triggerManually({ id: "echo" });
    expect(run.status).toBe("succeeded");

    const actionRows = raw.exec("select status, output from automation_action_results");
    const mapped = mapExecRows(actionRows);
    expect(mapped.length).toBe(1);
    expect(String(mapped[0]?.status)).toBe("succeeded");
    expect(String(mapped[0]?.output ?? "")).toContain("hello");
  });

  it("serializes concurrent manual triggers into distinct runs", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "slow-manual",
      name: "Slow manual",
      trigger: { type: "manual" as const },
      actions: [{ type: "run-command" as const, command: "node -e \"setTimeout(() => {}, 150)\"", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      }),
      save: () => {
        throw new Error("not used");
      }
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    const [first, second] = await Promise.all([
      service.triggerManually({ id: "slow-manual" }),
      service.triggerManually({ id: "slow-manual" }),
    ]);

    expect(first.id).not.toBe(second.id);
    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    const mapped = mapExecRows(raw.exec("select id from automation_runs where automation_id = 'slow-manual'"));
    expect(mapped).toHaveLength(2);
  });

  it("runs built-in commands from the configured target lane", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-project-root-"));
    const laneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-target-lane-"));

    const rule = {
      id: "lane-command",
      name: "Lane command",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      execution: { kind: "built-in" as const, targetLaneId: "lane-target", builtIn: { actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }] } },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }, { id: "lane-target", laneType: "child" }],
      getLaneWorktreePath: (laneId: string) => laneId === "lane-target" ? laneRoot : projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    try {
      const run = await service.triggerManually({ id: "lane-command", laneId: "lane-primary" });
      expect(run.status).toBe("succeeded");
      const mapped = mapExecRows(raw.exec("select output from automation_action_results"));
      expect(String(mapped[0]?.output ?? "")).toContain(laneRoot);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(laneRoot, { recursive: true, force: true });
    }
  });

  it("requires manual triggers to pass laneId when laneMode is require-on-trigger", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-require-lane-"));

    const rule = {
      id: "manual-require-lane",
      name: "Manual require lane",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      execution: {
        kind: "built-in" as const,
        laneMode: "require-on-trigger" as const,
        builtIn: { actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }] },
      },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    try {
      await expect(service.triggerManually({ id: "manual-require-lane" })).rejects.toThrow(/requires a lane/);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("uses the supplied laneId for require-on-trigger manual runs", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-require-project-"));
    const suppliedLaneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-require-supplied-"));
    const actionLaneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-require-action-"));

    const rule = {
      id: "manual-supplied-lane",
      name: "Manual supplied lane",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      execution: {
        kind: "built-in" as const,
        laneMode: "require-on-trigger" as const,
        builtIn: { actions: [{ type: "run-command" as const, command: PRINT_CWD, targetLaneId: "lane-action", timeoutMs: 10_000 }] },
      },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, targetLaneId: "lane-action", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }, { id: "lane-supplied", laneType: "worktree" }, { id: "lane-action", laneType: "worktree" }],
      getLaneWorktreePath: (laneId: string) => laneId === "lane-supplied" ? suppliedLaneRoot : laneId === "lane-action" ? actionLaneRoot : projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    try {
      const run = await service.triggerManually({ id: "manual-supplied-lane", laneId: "lane-supplied" });
      expect(run.status).toBe("succeeded");
      const mapped = mapExecRows(raw.exec("select output from automation_action_results"));
      expect(String(mapped[0]?.output ?? "")).toContain(suppliedLaneRoot);
      expect(String(mapped[0]?.output ?? "")).not.toContain(actionLaneRoot);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(suppliedLaneRoot, { recursive: true, force: true });
      fs.rmSync(actionLaneRoot, { recursive: true, force: true });
    }
  });

  it("resumes an ingress event whose run never started exactly once, and never a legacy or started one", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-ingress-resume-"));
    const rule = {
      id: "resume-rule",
      name: "Resume rule",
      trigger: { type: "github.issue_opened" as const },
      triggers: [{ type: "github.issue_opened" as const }],
      execution: { kind: "built-in" as const, builtIn: { actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }] } },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }],
      enabled: true,
    };
    const insertAcceptedEvent = (id: string, eventKey: string) => raw.run(
      `insert into automation_ingress_events(id, project_id, source, event_key, automation_ids_json, trigger_type, status, received_at)
       values (?, ?, 'local-webhook', ?, '["resume-rule"]', 'github.issue_opened', 'dispatched', ?)`,
      [id, projectId, eventKey, new Date().toISOString()],
    );
    // Written by an ADE without run claims: it ran or was dropped long ago.
    insertAcceptedEvent("ing-legacy", "key-legacy");
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId,
      projectRoot,
      laneService: {
        list: async () => [{ id: "lane-primary", laneType: "primary" }],
        getLaneWorktreePath: () => projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
      } as any,
      projectConfigService: {
        get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }),
      } as any,
    });
    const runsFor = (ingressId: string) =>
      mapExecRows(raw.exec("select id from automation_runs where ingress_event_id = ?", [ingressId])).length;
    const dispatch = (eventKey: string, resume?: boolean) => service.dispatchIngressTrigger({
      source: "local-webhook",
      eventKey,
      triggerType: "github.issue_opened",
      automationId: "resume-rule",
      ...(resume ? { resume: true } : {}),
    } as any);

    try {
      // The state a restart leaves behind: accepted, answered, never started.
      insertAcceptedEvent("ing-pending", "key-pending");
      expect(service.listUnstartedIngressEventKeys(["local-webhook"])).toEqual(["key-pending"]);

      // An ordinary redelivery is still a duplicate; a resume (the restart
      // replay racing a still-queued original) starts exactly one run.
      await dispatch("key-pending");
      expect(runsFor("ing-pending")).toBe(0);
      await Promise.all([dispatch("key-pending", true), dispatch("key-pending", true)]);
      expect(runsFor("ing-pending")).toBe(1);

      // Once a run started, nothing resumes it again.
      await dispatch("key-pending", true);
      expect(runsFor("ing-pending")).toBe(1);
      expect(service.listUnstartedIngressEventKeys(["local-webhook"])).toEqual([]);
      await dispatch("key-legacy", true);
      expect(runsFor("ing-legacy")).toBe(0);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("fails non-manual require-on-trigger runs when the event has no lane", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-require-event-"));

    const rule = {
      id: "event-require-lane",
      name: "Event require lane",
      trigger: { type: "github.issue_opened" as const },
      triggers: [{ type: "github.issue_opened" as const }],
      execution: {
        kind: "built-in" as const,
        laneMode: "require-on-trigger" as const,
        builtIn: { actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }] },
      },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    try {
      const event = await service.dispatchIngressTrigger({
        source: "github-polling",
        eventKey: "issue:require-lane",
        triggerType: "github.issue_opened",
        eventName: "github.issue_opened",
        issue: { number: 1, title: "No lane", labels: [] },
      } as any);
      expect(event?.status).toBe("dispatched");
      const runs = mapExecRows(raw.exec("select status, error_message from automation_runs where automation_id = 'event-require-lane'"));
      expect(runs[0]?.status).toBe("failed");
      expect(String(runs[0]?.error_message ?? "")).toContain("trigger payload to include a laneId");
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("attaches built-in agent-session actions to the automation run", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-built-in-chat-"));
    const createSession = vi.fn(async () => ({ id: "session-built-in" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "done" }));

    const rule = {
      id: "built-in-chat",
      name: "Built-in chat",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "built-in" as const,
        builtIn: { actions: [{ type: "agent-session" as const, prompt: "Summarize", sessionTitle: "Summary" }] },
      },
      actions: [{ type: "agent-session" as const, prompt: "Summarize", sessionTitle: "Summary" }],
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
        runSessionTurn,
      } as any,
    });

    try {
      const run = await service.triggerManually({ id: "built-in-chat" });
      expect(run.status).toBe("succeeded");
      expect(run.chatSessionId).toBe("session-built-in");
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        automationId: "built-in-chat",
        automationRunId: run.id,
      }));
      const row = db.get<{ chat_session_id: string }>("select chat_session_id from automation_runs where id = ?", [run.id]);
      expect(row?.chat_session_id).toBe("session-built-in");
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  describe("agent turns that do not finish", () => {
    const baseRule = {
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
    };

    const createHarness = (rule: Record<string, unknown>, runSessionTurn: (...args: any[]) => Promise<unknown>) => {
      const { db } = createInMemoryAdeDb();
      const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-unfinished-"));
      const service = createAutomationService({
        db: db as any,
        logger: createLogger(),
        projectId: "proj",
        projectRoot,
        laneService: {
          list: async () => [{ id: "lane-primary", laneType: "primary" }],
          getLaneWorktreePath: () => projectRoot,
          getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
        } as any,
        projectConfigService: {
          get: () => ({
            trust: { sharedHash: "", localHash: "" },
            effective: { automations: [rule], providerMode: "guest" },
          }),
        } as any,
        agentChatService: {
          createSession: vi.fn(async () => ({ id: "session-unfinished" })),
          runSessionTurn: vi.fn(runSessionTurn),
        } as any,
      });
      const actionStatuses = (runId: string) => db.all<{ status: string }>(
        "select status from automation_action_results where run_id = ? order by action_index",
        [runId],
      ).map((row) => row.status);
      return { db, service, projectRoot, actionStatuses };
    };

    const chainRule = (id: string) => {
      const actions = [
        { type: "agent-session" as const, prompt: "Ship the release", retry: 2 },
        { type: "run-command" as const, command: "echo next", timeoutMs: 10_000 },
      ];
      return { ...baseRule, id, name: id, execution: { kind: "built-in" as const, builtIn: { actions } }, actions };
    };

    it("fails a chained agent step whose turn was stopped, skips the rest, and never retries it", async () => {
      const runSessionTurn = vi.fn(async () => ({ outputText: "partial work", status: "interrupted", errorMessage: null }));
      const { service, projectRoot, actionStatuses } = createHarness(chainRule("stopped-chain"), runSessionTurn);
      try {
        const run = await service.triggerManually({ id: "stopped-chain" });
        expect(run.status).toBe("failed");
        expect(run.errorMessage).toMatch(/stopped before it finished/);
        // A deliberate stop must not start a fresh agent, even with retry: 2.
        expect(runSessionTurn).toHaveBeenCalledTimes(1);
        // Only the agent step recorded a result: the command after it never ran.
        expect(actionStatuses(run.id)).toEqual(["failed"]);
      } finally {
        fs.rmSync(projectRoot, { recursive: true, force: true });
      }
    });

    it("does not retry a chained agent step whose chat went away, but retries a provider failure", async () => {
      const abandoned = vi.fn(async () => {
        throw new SessionTurnAbandonedError("The chat session ended before the turn finished.");
      });
      const gone = createHarness(chainRule("abandoned-chain"), abandoned);
      const providerFailed = vi.fn(async () => ({ outputText: "", status: "failed", errorMessage: "Overloaded" }));
      const flaky = createHarness(chainRule("provider-failed-chain"), providerFailed);
      try {
        const goneRun = await gone.service.triggerManually({ id: "abandoned-chain" });
        expect(goneRun.status).toBe("failed");
        expect(goneRun.errorMessage).toMatch(/ended before the turn finished/);
        expect(abandoned).toHaveBeenCalledTimes(1);

        const flakyRun = await flaky.service.triggerManually({ id: "provider-failed-chain" });
        expect(flakyRun.status).toBe("failed");
        expect(flakyRun.errorMessage).toBe("Overloaded");
        // retry: 2 means three attempts for a failure a retry might fix.
        expect(providerFailed).toHaveBeenCalledTimes(3);
      } finally {
        fs.rmSync(gone.projectRoot, { recursive: true, force: true });
        fs.rmSync(flaky.projectRoot, { recursive: true, force: true });
      }
    });

    it("records a stopped single-agent run as failed with the reason", async () => {
      const rule = {
        ...baseRule,
        id: "stopped-solo",
        name: "Stopped solo",
        execution: { kind: "agent-session" as const },
        prompt: "Ship the release",
      };
      const runSessionTurn = vi.fn(async () => ({ outputText: "half done", status: "interrupted", errorMessage: null }));
      const { db, service, projectRoot } = createHarness(rule, runSessionTurn);
      try {
        await expect(service.triggerManually({ id: "stopped-solo" })).rejects.toThrow(/stopped before it finished/);
        const row = db.get<{ status: string; error_message: string | null; chat_session_id: string | null }>(
          "select status, error_message, chat_session_id from automation_runs where automation_id = ?",
          ["stopped-solo"],
        );
        expect(row?.status).toBe("failed");
        expect(row?.error_message).toMatch(/stopped before it finished/);
        // The chat stays linked so the user can open what the agent did.
        expect(row?.chat_session_id).toBe("session-unfinished");
      } finally {
        fs.rmSync(projectRoot, { recursive: true, force: true });
      }
    });
  });

  it("creates a lane from a GitHub issue before launching a configured agent step", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-issue-lane-"));
    const createLane = vi.fn(async () => ({
      id: "lane-issue",
      name: "Fix checkout",
      branchRef: "fix-checkout",
      laneType: "feature",
      worktreePath: projectRoot,
    }));
    const createSession = vi.fn(async () => ({ id: "session-issue" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "fixed" }));

    const rule = {
      id: "issue-pipeline",
      name: "Issue pipeline",
      enabled: true,
      mode: "fix",
      reviewProfile: "quick",
      trigger: { type: "github.issue_opened" as const },
      triggers: [{ type: "github.issue_opened" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId: "opencode/openai/gpt-5.4", thinkingLevel: "medium" },
      permissionConfig: { providers: { opencode: "edit" } },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "built-in" as const,
        builtIn: {
          actions: [
            {
              type: "create-lane" as const,
              laneNameTemplate: "{{trigger.issue.title}}",
              laneDescriptionTemplate: "{{trigger.issue.url}}",
            },
            {
              type: "agent-session" as const,
              prompt: "Fix {{trigger.issue.title}}",
              sessionTitle: "Fix issue",
              modelConfig: { modelId: "opencode/openai/gpt-5.4", thinkingLevel: "high" as const },
              permissionConfig: { providers: { opencode: "full-auto" as const } },
              // A legacy step time limit must not cap an agent step.
              timeoutMs: 15_000,
              stopAfterMin: 90,
              stopWhenIdleMin: 30,
            },
          ],
        },
      },
      actions: [],
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      create: createLane,
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
        runSessionTurn,
      } as any,
    });

    try {
      const event = await service.dispatchIngressTrigger({
        source: "github-polling",
        eventKey: "arul28/ADE#123:opened",
        triggerType: "github.issue_opened",
        eventName: "github.issue_opened",
        repo: "arul28/ADE",
        issue: {
          number: 123,
          title: "Fix checkout",
          body: "Broken checkout flow",
          author: "arul28",
          labels: ["bug"],
          repo: "arul28/ADE",
          url: "https://github.com/arul28/ADE/issues/123",
        },
      });

      expect(event?.status).toBe("dispatched");
      expect(createLane).toHaveBeenCalledWith(expect.objectContaining({
        name: "Fix checkout",
        description: "https://github.com/arul28/ADE/issues/123",
      }), { origin: "automation" });
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        laneId: "lane-issue",
        modelId: "opencode/openai/gpt-5.4",
        reasoningEffort: "high",
        permissionMode: "full-auto",
      }));
      expect(runSessionTurn).toHaveBeenCalledWith(expect.objectContaining({
        text: "Fix Fix checkout",
        reasoningEffort: "high",
        timeoutMs: 90 * 60_000,
        idleTimeoutMs: 30 * 60_000,
      }));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("rejects run-command cwd values that escape through symlinks", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-runtime-root-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-runtime-outside-"));
    const symlinkPath = path.join(projectRoot, "linked-outside");
    createTestDirectoryLink(outsideDir, symlinkPath);

    const rule = {
      id: "escape",
      name: "Escape",
      trigger: { type: "manual" as const },
      actions: [{ type: "run-command" as const, command: "echo hello", cwd: "linked-outside", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    try {
      const run = await service.triggerManually({ id: "escape" });
      expect(run.status).toBe("failed");
      expect(run.errorMessage).toContain("Unsafe cwd");
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("computes nextRunAt for scheduled rules", async () => {
    // Saturday noon, local time: the weekday 09:00 rule next fires on Monday.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 26, 12, 0, 0));
    try {
      const { db } = createInMemoryAdeDb();
      const logger = createLogger();
      const projectId = "proj";
      const projectRoot = "/tmp";

      const rule = {
        id: "daily",
        name: "Daily summary",
        triggers: [{ type: "schedule" as const, cron: "0 9 * * 1-5" }],
        trigger: { type: "schedule" as const, cron: "0 9 * * 1-5" },
        actions: [],
        enabled: true,
      };

      const projectConfigService = {
        get: () => ({
          trust: { sharedHash: "", localHash: "" },
          shared: {},
          local: { automations: [rule] },
          effective: { automations: [rule], providerMode: "guest" }
        })
      } as any;

      const laneService = {
        list: async () => [],
        getLaneWorktreePath: () => projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
      } as any;

      const service = createAutomationService({
        db: db as any,
        logger,
        projectId,
        projectRoot,
        laneService,
        projectConfigService
      });

      const listed = service.list();
      expect(Date.parse(listed[0]?.nextRunAt ?? "")).toBe(new Date(2026, 8, 28, 9, 0, 0).getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispatches git.pr_merged automations on merge transitions", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "on-pr-merge",
      name: "On PR merge",
      triggers: [{ type: "git.pr_merged" as const, targetBranch: "main" }],
      trigger: { type: "git.pr_merged" as const, targetBranch: "main" },
      actions: [{ type: "run-command" as const, command: "echo merged", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "feat/demo", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    service.onPullRequestChanged({
      pr: {
        id: "pr-1",
        laneId: "lane1",
        projectId: "proj",
        repoOwner: "acme",
        repoName: "ade",
        githubPrNumber: 42,
        githubUrl: "https://github.com/acme/ade/pull/42",
        githubNodeId: null,
        title: "Ship automation upgrades",
        state: "merged",
        baseBranch: "main",
        headBranch: "feat/demo",
        checksStatus: "passing",
        reviewStatus: "approved",
        additions: 10,
        deletions: 2,
        lastSyncedAt: null,
        createdAt: "2026-03-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
      },
      previousState: "open",
    });

    const start = Date.now();
    while (Date.now() - start < 3_000) {
      const rows = mapExecRows(raw.exec("select status from automation_runs where automation_id = 'on-pr-merge'"));
      if (rows.length) {
        expect(String(rows[0]?.status)).toMatch(/succeeded|failed|running/);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    throw new Error("Timed out waiting for PR merge automation run");
  });

  it("runs local-only automations while shared config trust is required", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "echo",
      name: "Echo",
      trigger: { type: "manual" as const },
      actions: [{ type: "run-command" as const, command: "echo hello", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { requiresSharedTrust: true },
        shared: { automations: [] },
        local: { automations: [rule] },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    await expect(service.triggerManually({ id: "echo" })).resolves.toMatchObject({
      status: "succeeded",
      automationId: "echo",
    });
  });

  // This test used to assert that a shared rule refused to run while the
  // committed config was unapproved. Both the gate and the committed config are
  // gone: an automation is personal now, so no rule reaches this service that
  // the signed-in user did not write. What matters instead is that a rule which
  // once would have been blocked simply runs.
  it("runs a shared rule that has no trust record", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = "/tmp";

    const rule = {
      id: "shared-echo",
      name: "Shared echo",
      trigger: { type: "manual" as const },
      actions: [{ type: "run-command" as const, command: "echo hello", timeoutMs: 10_000 }],
      enabled: true
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        shared: { automations: [{ id: rule.id }] },
        local: {},
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService
    });

    await expect(service.triggerManually({ id: rule.id })).resolves.toMatchObject({
      automationId: rule.id,
      status: "succeeded",
    });
  });


  it("simulates manual dry runs without starting automation side effects", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-manual-dry-run-"));
    const createSession = vi.fn(async () => ({ id: "session-1" }));

    const rule = {
      id: "agent-manual-dry-run",
      name: "Agent manual dry run",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "agent-session" as const,
      },
      prompt: "Summarize the current state.",
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-1", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
      } as any,
    });

    try {
      const run = await service.triggerManually({ id: "agent-manual-dry-run", dryRun: true });
      expect(run.status).toBe("succeeded");
      const row = db.get<{ queue_status: string }>("select queue_status from automation_runs where automation_id = 'agent-manual-dry-run'");
      expect(row?.queue_status).toBe("completed-clean");
      expect(createSession).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("passes Codex fast mode to rule-level agent-session automations", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-fast-rule-"));
    const createSession = vi.fn(async () => ({ id: "session-fast-rule" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "ok" }));

    const rule = {
      id: "agent-fast-rule",
      name: "Agent fast rule",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId: "openai/gpt-5.5", thinkingLevel: "xhigh" as const },
      permissionConfig: { providers: { codex: "default" as const } },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "agent-session" as const,
        session: { fastMode: true, reasoningEffort: "xhigh" },
      },
      prompt: "Summarize the current state.",
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-1", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
        runSessionTurn,
      } as any,
    });

    try {
      const run = await service.triggerManually({ id: "agent-fast-rule" });
      expect(run.status).toBe("succeeded");
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        modelId: "openai/gpt-5.5",
        fastMode: true,
        reasoningEffort: "xhigh",
      }));
      expect(runSessionTurn).toHaveBeenCalledWith(expect.objectContaining({
        reasoningEffort: "xhigh",
      }));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("blocks agent-session automations when the budget cap rejects the run", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-budget-"));
    const createSession = vi.fn(async () => ({ id: "session-1" }));

    const rule = {
      id: "agent-budget",
      name: "Agent budget",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "agent-session" as const,
      },
      prompt: "Summarize the current state.",
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-1", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;
    const budgetCapService = {
      checkSpendCap: vi.fn(async () => ({ action: "block", message: "Budget exceeded", noticeKey: "k", capSource: "account" })),
    };

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
      } as any,
      budgetCapService: budgetCapService as any,
    });

    try {
      await expect(service.triggerManually({ id: "agent-budget" })).rejects.toThrow("Budget exceeded");
      expect(budgetCapService.checkSpendCap).toHaveBeenCalledWith({
        surface: "automation",
        provider: expect.any(String),
        automationRuleId: "agent-budget",
      });
      expect(createSession).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("falls back to rule.name when create-lane template renders empty", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-create-lane-fallback-"));
    const createLane = vi.fn(async () => ({
      id: "lane-new",
      name: "Fallback rule name",
      branchRef: "fallback-rule-name",
      laneType: "feature",
      worktreePath: projectRoot,
    }));

    const rule = {
      id: "create-lane-only",
      name: "Fallback rule name",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "built-in" as const,
        builtIn: {
          actions: [
            // Embedded (non-whole-match) placeholders that don't resolve become empty
            // strings, so the rendered name should be empty and fall back to rule.name.
            { type: "create-lane" as const, laneNameTemplate: "{{trigger.issue.title}}{{trigger.issue.body}}" },
          ],
        },
      },
      actions: [],
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      create: createLane,
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
    });

    try {
      const run = await service.triggerManually({ id: "create-lane-only" });
      expect(run.status).toBe("succeeded");
      expect(createLane).toHaveBeenCalledWith(expect.objectContaining({
        name: "Fallback rule name",
      }), { origin: "automation" });
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("uses per-action targetLaneId for run-command instead of rule.execution.targetLaneId", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-action-lane-root-"));
    const ruleLane = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-action-lane-rule-"));
    const actionLane = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-action-lane-action-"));

    const rule = {
      id: "per-action-lane",
      name: "Per-action lane",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      execution: {
        kind: "built-in" as const,
        targetLaneId: "lane-rule",
        builtIn: {
          actions: [
            { type: "run-command" as const, command: PRINT_CWD, targetLaneId: "lane-action", timeoutMs: 10_000 },
          ],
        },
      },
      actions: [{ type: "run-command" as const, command: PRINT_CWD, targetLaneId: "lane-action", timeoutMs: 10_000 }],
      enabled: true,
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [
        { id: "lane-rule", laneType: "primary" },
        { id: "lane-action", laneType: "child" },
      ],
      getLaneWorktreePath: (laneId: string) => laneId === "lane-action" ? actionLane : laneId === "lane-rule" ? ruleLane : projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
    });

    try {
      const run = await service.triggerManually({ id: "per-action-lane" });
      expect(run.status).toBe("succeeded");
      const mapped = mapExecRows(raw.exec("select output from automation_action_results"));
      const output = String(mapped[0]?.output ?? "");
      expect(output).toContain(actionLane);
      expect(output).not.toContain(ruleLane);
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(ruleLane, { recursive: true, force: true });
      fs.rmSync(actionLane, { recursive: true, force: true });
    }
  });

  it("prefers per-action modelConfig.modelId and thinkingLevel over the rule defaults for agent-session", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-action-model-"));
    const createSession = vi.fn(async () => ({ id: "session-action-model" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "ok" }));

    const rule = {
      id: "action-model",
      name: "Action model",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId: "openai/gpt-5.4", thinkingLevel: "low" },
      permissionConfig: { providers: { codex: "default" as const, opencode: "edit" as const } },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "built-in" as const,
        builtIn: {
          actions: [
            {
              type: "agent-session" as const,
              prompt: "Summarize",
              sessionTitle: "Summary",
              modelConfig: { modelId: "openai/gpt-5.5", thinkingLevel: "high" as const },
              fastMode: true,
              permissionConfig: { providers: { codex: "full-auto" as const } },
            },
          ],
        },
      },
      actions: [],
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
        runSessionTurn,
      } as any,
    });

    try {
      const run = await service.triggerManually({ id: "action-model" });
      expect(run.status).toBe("succeeded");
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        modelId: "openai/gpt-5.5",
        fastMode: true,
        reasoningEffort: "high",
        permissionMode: "full-auto",
      }));
      expect(runSessionTurn).toHaveBeenCalledWith(expect.objectContaining({
        reasoningEffort: "high",
      }));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: "a Claude step with no mode runs full-auto",
      modelId: "anthropic/claude-sonnet-5",
      expected: { permissionMode: "full-auto" },
    },
    {
      name: "a Codex step with no mode gets full-auto and full access",
      modelId: "openai/gpt-5.5",
      expected: { permissionMode: "full-auto", codexSandbox: "danger-full-access" },
    },
    {
      name: "a rule held for review before publishing keeps its narrower default",
      modelId: "openai/gpt-5.5",
      gated: true,
      expected: { permissionMode: "default", codexSandbox: "workspace-write" },
    },
    {
      name: "a picked mode stays as picked",
      modelId: "anthropic/claude-sonnet-5",
      permissionConfig: { providers: { claude: "edit" as const } },
      expected: { permissionMode: "edit" },
    },
    {
      name: "picking Codex full-auto without a sandbox does not widen the sandbox",
      modelId: "openai/gpt-5.5",
      permissionConfig: { providers: { codex: "full-auto" as const } },
      expected: { permissionMode: "full-auto", codexSandbox: "workspace-write" },
    },
  ])("agent step permissions: $name", async ({ modelId, gated, permissionConfig, expected }) => {
    const { db } = createInMemoryAdeDb();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-default-mode-"));
    const createSession = vi.fn(async () => ({ id: "session-default-mode" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "ok" }));
    const rule = {
      id: "default-mode",
      name: "Default mode",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId },
      ...(permissionConfig ? { permissionConfig } : {}),
      toolPalette: gated ? ["github"] : [],
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: Boolean(gated), mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "built-in" as const,
        builtIn: { actions: [{ type: "agent-session" as const, prompt: "Summarize", sessionTitle: "Summary" }] },
      },
      actions: [],
    };
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot,
      laneService: {
        list: async () => [{ id: "lane-primary", laneType: "primary" }],
        getLaneWorktreePath: () => projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
      } as any,
      projectConfigService: {
        get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }),
      } as any,
      agentChatService: { createSession, runSessionTurn } as any,
    });

    try {
      await service.triggerManually({ id: "default-mode" });
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining(expected));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("launches a Cursor SDK model in full-auto when Full Auto was saved on the opencode slot", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-cursor-full-auto-"));
    const createSession = vi.fn(async () => ({ id: "session-cursor-full-auto" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "ok" }));

    const rule = {
      id: "cursor-full-auto",
      name: "Cursor full auto",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId: "cursor/grok-4.7", thinkingLevel: "high" },
      permissionConfig: {
        providers: {
          claude: "edit" as const,
          codex: "plan" as const,
          opencode: "full-auto" as const,
          codexSandbox: "danger-full-access" as const,
        },
      },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      prompt: "Ship it",
      execution: { kind: "agent-session" as const, laneMode: "reuse" as const, targetLaneId: "lane-primary" },
      actions: [],
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" },
      }),
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: { createSession, runSessionTurn } as any,
    });

    try {
      const run = await service.triggerManually({ id: "cursor-full-auto" });
      expect(run.status).toBe("succeeded");
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        provider: "cursor",
        modelId: "cursor/grok-4.7",
        permissionMode: "full-auto",
        cursorModeId: "full-auto",
      }));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("lets an action's legacy OpenCode Full Auto override the rule Cursor mode", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-cursor-action-"));
    const createSession = vi.fn(async () => ({ id: "session-cursor-action" }));
    const runSessionTurn = vi.fn(async () => ({ outputText: "ok" }));
    const action = {
      type: "agent-session" as const,
      prompt: "Ship the action",
      sessionTitle: "Action",
      modelConfig: { modelId: "cursor/grok-4.7" },
      permissionConfig: {
        providers: { opencode: "full-auto" as const },
      },
    };
    const rule = {
      id: "cursor-action-override",
      name: "Cursor action override",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      modelConfig: { modelId: "cursor/grok-4.7" },
      permissionConfig: {
        providers: { cursor: "plan" as const },
      },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: { kind: "built-in" as const, builtIn: { actions: [action] } },
      actions: [action],
    };
    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" },
      }),
    } as any;
    const laneService = {
      list: async () => [{ id: "lane-primary", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
    } as any;
    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: { createSession, runSessionTurn } as any,
    });

    try {
      const run = await service.triggerManually({ id: "cursor-action-override" });
      expect(run.status).toBe("succeeded");
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
        permissionMode: "full-auto",
        cursorModeId: "full-auto",
      }));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("checks the budget cap against the resolved provider group", async () => {
    const { db } = createInMemoryAdeDb();
    const logger = createLogger();
    const projectId = "proj";
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-budget-provider-"));
    const createSession = vi.fn(async () => ({ id: "session-1" }));
    const checkSpendCap = vi.fn(async () => ({ action: "block", message: "Budget exceeded", noticeKey: "k", capSource: "account" }));

    const rule = {
      id: "agent-budget-provider",
      name: "Agent budget provider",
      enabled: true,
      mode: "review",
      reviewProfile: "quick",
      trigger: { type: "manual" as const },
      triggers: [{ type: "manual" as const }],
      executor: { mode: "automation-bot", targetId: null },
      toolPalette: [] as const,
      contextSources: [],
      guardrails: {},
      outputs: { disposition: "comment-only" as const, createArtifact: true },
      verification: { verifyBeforePublish: false, mode: "intervention" as const },
      billingCode: "auto:test",
      execution: {
        kind: "agent-session" as const,
      },
      modelConfig: {
          modelId: "openai/gpt-5.4",
          thinkingLevel: "medium",
        },
      prompt: "Summarize the current state.",
    };

    const projectConfigService = {
      get: () => ({
        trust: { sharedHash: "", localHash: "" },
        effective: { automations: [rule], providerMode: "guest" }
      })
    } as any;

    const laneService = {
      list: async () => [{ id: "lane-1", laneType: "primary" }],
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
    } as any;

    const service = createAutomationService({
      db: db as any,
      logger,
      projectId,
      projectRoot,
      laneService,
      projectConfigService,
      agentChatService: {
        createSession,
      } as any,
      budgetCapService: {
        checkSpendCap,
      } as any,
    });

    try {
      await expect(service.triggerManually({ id: "agent-budget-provider" })).rejects.toThrow("Budget exceeded");
      expect(checkSpendCap).toHaveBeenCalledWith({ surface: "automation", provider: "codex", automationRuleId: "agent-budget-provider" });
      expect(createSession).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  describe("lane lifecycle automation contracts", () => {
    const buildRule = (args: {
      id: string;
      actions: any[];
      trigger?: { type: "manual" | "lane.merged"; namePattern?: string };
    }) => {
      const trigger = args.trigger ?? { type: "manual" as const };
      return {
        id: args.id,
        name: args.id,
        enabled: true,
        mode: "review" as const,
        reviewProfile: "quick" as const,
        trigger,
        triggers: [trigger],
        executor: { mode: "automation-bot" as const },
        toolPalette: ["repo"] as const,
        contextSources: [],
        guardrails: {},
        outputs: { disposition: "comment-only" as const, createArtifact: true },
        verification: { verifyBeforePublish: false, mode: "intervention" as const },
        billingCode: `auto:${args.id}`,
        execution: { kind: "built-in" as const, builtIn: { actions: args.actions } },
        actions: [],
      };
    };

    const createHarness = (rule: ReturnType<typeof buildRule>, laneOverrides: Record<string, unknown> = {}) => {
      const { db, raw } = createInMemoryAdeDb();
      const laneService = {
        list: async () => [{ id: "lane-1", name: "Feature lane", laneType: "worktree", branchRef: "feature/lane" }],
        getLaneWorktreePath: () => "/tmp",
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "feature/lane", worktreePath: "/tmp" }),
        ...laneOverrides,
      } as any;
      const service = createAutomationService({
        db: db as any,
        logger: createLogger(),
        projectId: "proj",
        projectRoot: "/tmp",
        laneService,
        projectConfigService: {
          get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }),
        } as any,
      });
      return { service, raw, laneService };
    };

    it("deduplicates lane.merged delivery while preserving lane and PR trigger context", async () => {
      const rule = buildRule({
        id: "lane-merged-dedupe",
        trigger: { type: "lane.merged", namePattern: "Feature*" },
        actions: [{ type: "run-command", command: "echo merged", timeoutMs: 10_000 }],
      });
      const { service, raw } = createHarness(rule);
      try {
        const notification = {
          laneId: "lane-1",
          laneName: "Feature lane",
          branch: "feature/lane",
          prNumber: 42,
          prUrl: "https://github.com/acme/repo/pull/42",
          prTitle: "Ship feature",
          targetBranch: "main",
          repo: "acme/repo",
        };
        await expect(service.notifyLaneMerged(notification)).resolves.toBe(true);
        await expect(service.notifyLaneMerged(notification)).resolves.toBe(false);
        const started = Date.now();
        while (Date.now() - started < 2_000) {
          const rows = mapExecRows(raw.exec("select trigger_metadata from automation_runs where automation_id = 'lane-merged-dedupe'"));
          if (rows.length > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const runs = mapExecRows(raw.exec("select trigger_metadata from automation_runs where automation_id = 'lane-merged-dedupe'"));
        expect(runs).toHaveLength(1);
        expect(JSON.parse(String(runs[0]?.trigger_metadata))).toMatchObject({
          laneId: "lane-1",
          laneName: "Feature lane",
          branch: "feature/lane",
          pr: { number: 42, url: "https://github.com/acme/repo/pull/42", merged: true },
        });
      } finally {
        service.dispose();
      }
    });

    it("deletes the explicitly targeted lane immediately with configured options", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({
        id: "delete-lane-now",
        actions: [{
          type: "delete-lane",
          targetLaneId: "lane-1",
          laneDeleteOptions: { deleteBranch: false, deleteRemoteBranch: true, force: true },
        }],
      });
      const { service, raw } = createHarness(rule, { delete: deleteLane });
      try {
        const run = await service.triggerManually({ id: rule.id });
        expect(run.status).toBe("succeeded");
        expect(deleteLane).toHaveBeenCalledWith({
          laneId: "lane-1",
          deleteBranch: false,
          deleteRemoteBranch: true,
          force: true,
        });
        expect(mapExecRows(raw.exec("select status, output from automation_action_results"))).toMatchObject([
          { status: "succeeded", output: expect.stringContaining('"status":"deleted"') },
        ]);
      } finally {
        service.dispose();
      }
    });

    it("refuses a manual delete-lane run when no lane can be resolved", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({ id: "delete-lane-no-target", actions: [{ type: "delete-lane" }] });
      const { service, raw } = createHarness(rule, { delete: deleteLane });
      try {
        await expect(service.triggerManually({ id: rule.id })).rejects.toThrow(/lane/i);
        expect(deleteLane).not.toHaveBeenCalled();
        expect(mapExecRows(raw.exec("select id from automation_runs"))).toEqual([]);
      } finally {
        service.dispose();
      }
    });

    it("runs alwaysRun cleanup after an earlier step aborts and preserves the original failure", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({
        id: "always-run-delete",
        actions: [
          { type: "run-command", command: "exit 9", timeoutMs: 10_000 },
          { type: "delete-lane", targetLaneId: "lane-1", alwaysRun: true },
        ],
      });
      const { service, raw } = createHarness(rule, { delete: deleteLane });
      try {
        const run = await service.triggerManually({ id: rule.id });
        expect(run.status).toBe("failed");
        expect(run.errorMessage).toContain("Command exited with code 9");
        expect(deleteLane).toHaveBeenCalledWith({ laneId: "lane-1" });
        expect(mapExecRows(raw.exec("select action_type, status from automation_action_results order by action_index"))).toEqual([
          { action_type: "run-command", status: "failed" },
          { action_type: "delete-lane", status: "succeeded" },
        ]);
      } finally {
        service.dispose();
      }
    });

    it("persists deferred cleanup and executes due work with an appended history result", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({
        id: "delete-lane-deferred",
        actions: [{ type: "delete-lane", targetLaneId: "lane-1", afterMinutes: 10, laneDeleteOptions: { force: true } }],
      });
      const { service, raw } = createHarness(rule, { delete: deleteLane });
      try {
        const run = await service.triggerManually({ id: rule.id });
        const scheduled = service.listScheduledCleanups();
        expect(run.status).toBe("succeeded");
        expect(deleteLane).not.toHaveBeenCalled();
        expect(scheduled).toMatchObject([{ laneId: "lane-1", status: "scheduled", options: { force: true } }]);

        raw.run("update automation_scheduled_cleanups set due_at = '2000-01-01T00:00:00.000Z'");
        await service.runScheduledCleanupSweep();

        expect(deleteLane).toHaveBeenCalledWith({ laneId: "lane-1", force: true });
        expect(service.listScheduledCleanups()[0]?.status).toBe("executed");
        expect(mapExecRows(raw.exec("select action_type, status from automation_action_results order by action_index"))).toEqual([
          { action_type: "delete-lane", status: "succeeded" },
          { action_type: "delete-lane", status: "succeeded" },
        ]);
      } finally {
        service.dispose();
      }
    });

    it("treats an already-missing deferred lane as executed instead of failed", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({
        id: "delete-lane-missing",
        actions: [{ type: "delete-lane", targetLaneId: "lane-gone", afterMinutes: 1 }],
      });
      const { service, raw } = createHarness(rule, { list: async () => [], delete: deleteLane });
      try {
        await service.triggerManually({ id: rule.id });
        raw.run("update automation_scheduled_cleanups set due_at = '2000-01-01T00:00:00.000Z'");
        await service.runScheduledCleanupSweep();

        expect(deleteLane).not.toHaveBeenCalled();
        expect(service.listScheduledCleanups()).toMatchObject([{ status: "executed", error: null }]);
        expect(mapExecRows(raw.exec("select status, output from automation_action_results order by action_index desc limit 1"))).toMatchObject([
          { status: "succeeded", output: expect.stringContaining("already deleted") },
        ]);
      } finally {
        service.dispose();
      }
    });

    it("cancels scheduled cleanup idempotently and excludes it from later sweeps", async () => {
      const deleteLane = vi.fn(async () => undefined);
      const rule = buildRule({
        id: "delete-lane-cancel",
        actions: [{ type: "delete-lane", targetLaneId: "lane-1", afterMinutes: 1 }],
      });
      const { service, raw } = createHarness(rule, { delete: deleteLane });
      try {
        await service.triggerManually({ id: rule.id });
        const cleanupId = service.listScheduledCleanups()[0]!.id;
        expect(service.cancelScheduledCleanup(cleanupId)).toBe(true);
        expect(service.cancelScheduledCleanup(cleanupId)).toBe(false);
        raw.run("update automation_scheduled_cleanups set due_at = '2000-01-01T00:00:00.000Z'");
        await service.runScheduledCleanupSweep();
        expect(deleteLane).not.toHaveBeenCalled();
        expect(service.listScheduledCleanups()[0]?.status).toBe("cancelled");
      } finally {
        service.dispose();
      }
    });
  });

  describe("laneMode: 'create'", () => {
    it("presetToTemplate maps known presets and returns empty for custom/unknown", () => {
      expect(presetToTemplate("issue-title")).toBe("{{trigger.issue.title}}");
      expect(presetToTemplate("issue-num-title")).toBe("Issue #{{trigger.issue.number}} – {{trigger.issue.title}}");
      expect(presetToTemplate("pr-title-author")).toBe("{{trigger.pr.title}} – {{trigger.pr.author}}");
      expect(presetToTemplate("custom")).toBe("");
      expect(presetToTemplate(undefined)).toBe("");
    });

    it("resolves date, time, rule.name, and trigger placeholders in lane names", () => {
      const scheduled = new Date(2026, 6, 9, 21, 7, 0);
      const resolved = resolveLaneNameTemplate(
        "{{rule.name}} {{date}} {{time}} {{trigger.laneName}}",
        { triggerType: "schedule", scheduledAt: scheduled.toISOString(), laneName: "audit" },
        "Nightly audit",
      );

      expect(resolved).toContain("Nightly audit");
      expect(resolved).toContain("2026-07-09 21:07");
      expect(resolved.endsWith("audit")).toBe(true);
    });

    function buildLaneModeFixtures() {
      const { db, raw } = createInMemoryAdeDb();
      const logger = createLogger();
      const projectId = "proj";
      const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-lane-mode-"));
      return { db, raw, logger, projectId, projectRoot };
    }

    it("reuses the created lane for every built-in step in the run", async () => {
      const { db, raw, logger, projectId, projectRoot } = buildLaneModeFixtures();
      const laneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-automation-lane-mode-created-"));
      const createLane = vi.fn(async ({ name }: { name: string }) => ({
        id: "lane-fresh",
        name,
        branchRef: name.replace(/\s+/g, "-").toLowerCase(),
        laneType: "feature",
        worktreePath: laneRoot,
      }));

      const rule = {
        id: "built-in-create-lane",
        name: "Built-in create lane",
        enabled: true,
        mode: "review",
        reviewProfile: "quick",
        trigger: { type: "manual" as const },
        triggers: [{ type: "manual" as const }],
        executor: { mode: "automation-bot", targetId: null },
        toolPalette: [] as const,
        contextSources: [],
        guardrails: {},
        outputs: { disposition: "comment-only" as const, createArtifact: true },
        verification: { verifyBeforePublish: false, mode: "intervention" as const },
        billingCode: "auto:test",
        execution: {
          kind: "built-in" as const,
          laneMode: "create" as const,
          laneNamePreset: "issue-title" as const,
          builtIn: {
            actions: [
              { type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 },
              { type: "run-command" as const, command: PRINT_CWD, timeoutMs: 10_000 },
            ],
          },
        },
        actions: [],
      };

      const projectConfigService = {
        get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } })
      } as any;
      const laneService = {
        create: createLane,
        list: async () => [{ id: "lane-primary", name: "primary", laneType: "primary" }],
        getLaneWorktreePath: (laneId: string) => laneId === "lane-fresh" ? laneRoot : projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot })
      } as any;

      const service = createAutomationService({
        db: db as any,
        logger,
        projectId,
        projectRoot,
        laneService,
        projectConfigService,
      });

      try {
        const run = await service.triggerManually({ id: "built-in-create-lane" });
        expect(run.status).toBe("succeeded");
        expect(createLane).toHaveBeenCalledTimes(1);
        const commandRows = mapExecRows(raw.exec("select output from automation_action_results where action_type = 'run-command' order by action_index asc"));
        expect(commandRows).toHaveLength(2);
        expect(String(commandRows[0]?.output ?? "")).toContain(laneRoot);
        expect(String(commandRows[1]?.output ?? "")).toContain(laneRoot);
        const setupRows = mapExecRows(raw.exec("select status from automation_action_results where action_type = 'lane-setup'"));
        expect(setupRows).toHaveLength(1);
      } finally {
        fs.rmSync(projectRoot, { recursive: true, force: true });
        fs.rmSync(laneRoot, { recursive: true, force: true });
      }
    });

  });

});

// Folded from the former linearAutomationDispatch.test.ts: the Linear webhook →
// automation-trigger mapping (label-add one-shot diffing) is part of the same
// automation-trigger contract, so it lives here rather than in its own file.
function makeLinearEvent(overrides: Partial<LinearIngressEventRecord> = {}): LinearIngressEventRecord {
  return {
    id: "row-1",
    source: "relay",
    deliveryId: "delivery-1",
    kind: "issue.update",
    eventId: "evt-1",
    entityType: "Issue",
    action: "update",
    issueId: "issue-1",
    issueIdentifier: "ENG-1",
    summary: "ENG-1: Fix OAuth",
    payload: null,
    createdAt: "2026-05-29T00:00:00.000Z",
    ...overrides,
  };
}

describe("buildLinearAutomationDispatches", () => {
  it("returns nothing for events without an issue id", () => {
    expect(buildLinearAutomationDispatches(makeLinearEvent({ issueId: null }))).toEqual([]);
  });

  it("emits issue_updated for a plain edit with no label change", () => {
    const event = makeLinearEvent({
      payload: {
        data: { title: "Fix OAuth", labelIds: ["l1"], labels: [{ id: "l1", name: "bug" }] },
        updatedFrom: { title: "Old" },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    expect(dispatches.map((d) => d.triggerType)).toEqual(["linear.issue_updated"]);
  });

  it("emits a one-shot issue_labeled and suppresses issue_updated for a pure label add", () => {
    const event = makeLinearEvent({
      payload: {
        data: {
          labelIds: ["l1", "l2"],
          labels: [
            { id: "l1", name: "bug" },
            { id: "l2", name: "ready-for-ade" },
          ],
        },
        updatedFrom: { labelIds: ["l1"] },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    // Only the labeled event fires — no duplicate issue_updated.
    expect(dispatches.map((d) => d.triggerType)).toEqual(["linear.issue_labeled"]);
    const labeled = dispatches[0]!;
    // The matchable labels are the *added* names only.
    expect(labeled.labels).toEqual(["ready-for-ade"]);
    expect(labeled.eventKey).toContain("labeled");
    expect((labeled.rawPayload as { addedLabels?: string[] })?.addedLabels).toEqual(["ready-for-ade"]);
  });

  it("keeps a concurrent status change alongside the labeled event", () => {
    const event = makeLinearEvent({
      payload: {
        data: {
          state: { name: "In Progress" },
          labelIds: ["l1", "l2"],
          labels: [
            { id: "l1", name: "bug" },
            { id: "l2", name: "ready-for-ade" },
          ],
        },
        updatedFrom: { labelIds: ["l1"], state: { name: "Todo" } },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    // Both fire: the labeled one-shot and the real status transition.
    expect(dispatches.map((d) => d.triggerType).sort()).toEqual([
      "linear.issue_labeled",
      "linear.issue_status_changed",
    ]);
    const status = dispatches.find((d) => d.triggerType === "linear.issue_status_changed")!;
    expect(status.stateTransition).toBe("Todo->In Progress");
  });

  it("keeps a concurrent assignment alongside the labeled event", () => {
    const event = makeLinearEvent({
      payload: {
        data: {
          assigneeId: "user-2",
          labelIds: ["l1", "l2"],
          labels: [
            { id: "l1", name: "bug" },
            { id: "l2", name: "ready-for-ade" },
          ],
        },
        updatedFrom: { labelIds: ["l1"], assigneeId: "user-1" },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    expect(dispatches.map((d) => d.triggerType).sort()).toEqual([
      "linear.issue_assigned",
      "linear.issue_labeled",
    ]);
  });

  it("does not treat a removed label as an add", () => {
    const event = makeLinearEvent({
      payload: {
        data: { labelIds: ["l1"], labels: [{ id: "l1", name: "bug" }] },
        updatedFrom: { labelIds: ["l1", "l2"] },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    expect(dispatches.map((d) => d.triggerType)).toEqual(["linear.issue_updated"]);
  });

  it("does not emit issue_labeled on create even when labels are present", () => {
    const event = makeLinearEvent({
      action: "create",
      payload: {
        data: { labelIds: ["l1"], labels: [{ id: "l1", name: "bug" }] },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    expect(dispatches.map((d) => d.triggerType)).toEqual(["linear.issue_created"]);
  });

  it("ignores an added label id with no resolvable name", () => {
    const event = makeLinearEvent({
      payload: {
        // l2 was added but has no entry in `labels`, so we can't name it → skip.
        data: { labelIds: ["l1", "l2"], labels: [{ id: "l1", name: "bug" }] },
        updatedFrom: { labelIds: ["l1"] },
      },
    });
    const dispatches = buildLinearAutomationDispatches(event);
    // No nameable added label → fall through to the plain update event.
    expect(dispatches.map((d) => d.triggerType)).toEqual(["linear.issue_updated"]);
  });
});

describe("automation ingress storage bounds", () => {
  function createIngressService(
    db: AdeDb,
    logger = createLogger(),
  ): ReturnType<typeof createAutomationService> {
    return createAutomationService({
      db: db as any,
      logger,
      projectId: "proj",
      projectRoot: "/tmp",
      laneService: {
        list: async () => [],
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: "/tmp" }),
        getLaneWorktreePath: () => "/tmp",
      } as any,
      projectConfigService: {
        get: () => ({
          trust: { sharedHash: "", localHash: "" },
          effective: { automations: [], providerMode: "guest" },
        }),
      } as any,
    });
  }

  it("caps never-dispatched rows during an insert storm and preserves dispatched dedupe history", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const service = createIngressService(db);

    try {
      for (let index = 0; index < 10_000; index += 1) {
        await service.dispatchIngressTrigger({
          source: "github-relay",
          eventKey: `storm-${index}`,
          triggerType: "github.issue_opened",
          eventName: "github.issue_opened",
          rawPayload: { index, body: "payload that must never reach disk" },
        });
      }

      const count = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count ?? 0);
      // The overflow sweep is throttled, so the count may sit above the active
      // cap by up to one write budget, never more.
      expect(count).toBeGreaterThanOrEqual(INGRESS_EVENT_MAX_ROWS_PER_PROJECT);
      expect(count).toBeLessThanOrEqual(INGRESS_EVENT_MAX_ROWS_PER_PROJECT + RETENTION_PRUNE_WRITE_BUDGET);
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where raw_payload_json is not null",
      ))[0]?.count).toBe(0);

      const unexpiredReplay = await service.dispatchIngressTrigger({
        source: "github-relay",
        eventKey: "storm-9999",
        triggerType: "github.issue_opened",
        rawPayload: { replay: "within-window" },
      });
      expect(unexpiredReplay).not.toBeNull();
      const storedOriginal = mapExecRows(raw.exec(
        "select id from automation_ingress_events where event_key = 'storm-9999'",
      ));
      expect(storedOriginal).toHaveLength(1);
      expect(unexpiredReplay?.id).toBe(storedOriginal[0]?.id);

      raw.run(
        "update automation_ingress_events set received_at = ? where event_key = 'storm-9999'",
        [new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString()],
      );
      const replayed = await service.dispatchIngressTrigger({
        source: "github-relay",
        eventKey: "storm-9999",
        triggerType: "github.issue_opened",
        rawPayload: { replay: "after-window" },
      });
      expect(replayed?.id).not.toBe(unexpiredReplay?.id);
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where raw_payload_json is not null",
      ))[0]?.count).toBe(0);

      // Dispatched and failed-after-dispatch rows are exempt from the count cap;
      // an equally-old ignored row beyond the newest 2,000 is not. All are
      // within the 7-day window so only the count cap acts.
      const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1_000).toISOString();
      raw.run(
        `insert into automation_ingress_events(id, project_id, source, event_key, automation_ids_json, trigger_type, status, raw_payload_json, received_at)
         values ('keep-dispatched', 'proj', 'github-relay', 'keep-dispatched', '[]', 'github.issue_opened', 'dispatched', null, ?)`,
        [fiveDaysAgo],
      );
      raw.run(
        `insert into automation_ingress_events(id, project_id, source, event_key, automation_ids_json, trigger_type, status, raw_payload_json, received_at)
         values ('keep-failed', 'proj', 'github-relay', 'keep-failed', '[]', 'github.issue_opened', 'failed', null, ?)`,
        [fiveDaysAgo],
      );
      raw.run(
        `insert into automation_ingress_events(id, project_id, source, event_key, automation_ids_json, trigger_type, status, raw_payload_json, received_at)
         values ('drop-ignored', 'proj', 'github-relay', 'drop-ignored', '[]', 'github.issue_opened', 'ignored', null, ?)`,
        [fiveDaysAgo],
      );
      // Move the clock past the prune interval so this dispatch is the one
      // that runs prune-on-insert.
      const realNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow + RETENTION_PRUNE_INTERVAL_MS + 1_000);
      try {
        await service.dispatchIngressTrigger({
          source: "github-relay",
          eventKey: "count-cap-trigger",
          triggerType: "github.issue_opened",
        });
      } finally {
        nowSpy.mockRestore();
      }
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where event_key = 'keep-dispatched'",
      ))[0]?.count).toBe(1);
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where event_key = 'keep-failed'",
      ))[0]?.count).toBe(1);
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where event_key = 'drop-ignored'",
      ))[0]?.count).toBe(0);
    } finally {
      service.dispose();
    }
  }, 120_000);

  it("hard-caps total rows across all statuses so dispatched rows can't bloat within the window", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const service = createIngressService(db);

    // Regression for the CRR-rebuild wedge: dispatched/failed rows are exempt
    // from the 2,000 active cap, so before the hard cap they were bounded ONLY
    // by the 7-day age prune. Seed far more than the hard cap in dispatched
    // rows — all inside the window — plus more than the active cap in active
    // rows, then confirm the overflow prune trims TOTAL rows to the hard cap
    // (deleting oldest dispatched by received_at) while still enforcing the
    // active-row cap and keeping the most-recent rows of each kind.
    const dispatchedCount = INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT + 500;
    const activeCount = INGRESS_EVENT_MAX_ROWS_PER_PROJECT + 100;
    const totalSeeded = dispatchedCount + activeCount;
    // Ascending received_at, all in the recent past (within the 7-day window);
    // the live trigger dispatched below gets now() and is strictly newest.
    const baseMs = Date.now() - (totalSeeded + 10) * 1_000;
    const isoAt = (index: number) => new Date(baseMs + index * 1_000).toISOString();

    try {
      const insert = raw.prepare(
        `insert into automation_ingress_events(
          id, project_id, source, event_key, automation_ids_json, trigger_type,
          status, raw_payload_json, received_at
        ) values (?, 'proj', 'github-relay', ?, '[]', 'github.issue_opened', ?, null, ?)`,
      );
      raw.run("begin");
      // Oldest block: dispatched rows (received_at indices 0..dispatchedCount-1).
      for (let i = 0; i < dispatchedCount; i += 1) {
        insert.run([`disp-${i}`, `disp-${i}`, "dispatched", isoAt(i)]);
      }
      // Newer block: active ('ignored') rows, all newer than every dispatched row.
      for (let j = 0; j < activeCount; j += 1) {
        insert.run([`act-${j}`, `act-${j}`, "ignored", isoAt(dispatchedCount + j)]);
      }
      raw.run("commit");
      insert.free();

      expect(Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count ?? 0)).toBe(totalSeeded);

      // A fresh dispatch (no rules match → status 'ignored') runs prune-on-insert.
      await service.dispatchIngressTrigger({
        source: "github-relay",
        eventKey: "hard-cap-trigger",
        triggerType: "github.issue_opened",
      });

      const total = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count ?? 0);
      const activeRemaining = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj' and status not in ('dispatched', 'failed')",
      ))[0]?.count ?? 0);
      const dispatchedRemaining = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj' and status = 'dispatched'",
      ))[0]?.count ?? 0);

      // Hard cap holds: total is trimmed to the ceiling (dispatched rows, once
      // unbounded within the window, are now bounded).
      expect(total).toBe(INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT);
      // Active cap still holds after the hard cap runs.
      expect(activeRemaining).toBe(INGRESS_EVENT_MAX_ROWS_PER_PROJECT);
      // The remainder is dispatched, and the oldest dispatched rows were dropped.
      expect(dispatchedRemaining).toBe(
        INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT - INGRESS_EVENT_MAX_ROWS_PER_PROJECT,
      );

      const keyPresent = (eventKey: string) => Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where event_key = ?",
        [eventKey],
      ))[0]?.count ?? 0);
      // Most-recent rows of each kind survive; the oldest of each kind are gone.
      expect(keyPresent(`disp-${dispatchedCount - 1}`)).toBe(1);
      expect(keyPresent("disp-0")).toBe(0);
      expect(keyPresent(`act-${activeCount - 1}`)).toBe(1);
      expect(keyPresent("act-0")).toBe(0);
    } finally {
      service.dispose();
    }
  }, 120_000);

  it("preserves the OLDEST active rows under the hard cap, trimming only terminal rows", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const service = createIngressService(db);

    // Regression: an active ('ignored'/'received') row that is the OLDEST must
    // survive the hard cap even when far more NEWER dispatched rows exceed it.
    // An oldest-first hard cap would delete it, losing its audit record and
    // breaking redelivery dedup (double-run risk). Active rows are seeded oldest.
    const activeCount = 50; // well under the 2,000 active cap
    const dispatchedCount = INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT + 500;
    const totalSeeded = activeCount + dispatchedCount;
    const baseMs = Date.now() - (totalSeeded + 10) * 1_000;
    const isoAt = (index: number) => new Date(baseMs + index * 1_000).toISOString();

    try {
      const insert = raw.prepare(
        `insert into automation_ingress_events(
          id, project_id, source, event_key, automation_ids_json, trigger_type,
          status, raw_payload_json, received_at
        ) values (?, 'proj', 'github-relay', ?, '[]', 'github.issue_opened', ?, null, ?)`,
      );
      raw.run("begin");
      // Oldest block: active rows.
      for (let i = 0; i < activeCount; i += 1) {
        insert.run([`act-${i}`, `act-${i}`, "ignored", isoAt(i)]);
      }
      // Newer block: dispatched rows, all newer than every active row.
      for (let j = 0; j < dispatchedCount; j += 1) {
        insert.run([`disp-${j}`, `disp-${j}`, "dispatched", isoAt(activeCount + j)]);
      }
      raw.run("commit");
      insert.free();

      await service.dispatchIngressTrigger({
        source: "github-relay",
        eventKey: "hard-cap-active-trigger",
        triggerType: "github.issue_opened",
      });

      const total = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count ?? 0);
      const oldActiveRemaining = Number(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj' and event_key like 'act-%'",
      ))[0]?.count ?? 0);

      expect(total).toBe(INGRESS_EVENT_HARD_MAX_ROWS_PER_PROJECT);
      // Every OLD active row survived — none were sacrificed to the hard cap.
      expect(oldActiveRemaining).toBe(activeCount);
    } finally {
      service.dispose();
    }
  }, 120_000);

  it("runs the ingress prune at most once across a relay poll burst", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const service = createIngressService(db);

    try {
      // Steady-state table: at the active cap plus dispatched history, all in the window.
      const seeded = 3_000;
      const baseMs = Date.now() - 60 * 60 * 1_000;
      const insert = raw.prepare(
        `insert into automation_ingress_events(
          id, project_id, source, event_key, automation_ids_json, trigger_type,
          status, raw_payload_json, received_at
        ) values (?, 'proj', 'github-relay', ?, '[]', 'github.issue_opened', ?, null, ?)`,
      );
      raw.run("begin");
      for (let i = 0; i < seeded; i += 1) {
        insert.run([`seed-${i}`, `seed-${i}`, i < 2_000 ? "ignored" : "dispatched", new Date(baseMs + i * 1_000).toISOString()]);
      }
      raw.run("commit");
      insert.free();

      // Count only the prune statements (age sweep + the two overflow DELETEs).
      const pruneSql = /delete from automation_ingress_events\s+where (project_id = \? and received_at|rowid in)/;
      let pruneStatements = 0;
      const run = db.run.bind(db);
      db.run = ((sql: string, params?: unknown[]) => {
        if (pruneSql.test(sql)) pruneStatements += 1;
        return run(sql, params as any);
      }) as typeof db.run;

      const polls = 50;
      for (let index = 0; index < polls; index += 1) {
        await service.dispatchIngressTrigger({
          source: "github-relay",
          eventKey: `burst-${index}`,
          triggerType: "github.issue_opened",
        });
      }
      expect(pruneStatements).toBeLessThanOrEqual(3);
    } finally {
      service.dispose();
    }
  }, 120_000);

  it("runs startup retention even when no legacy ingress payloads remain", () => {
    const { db, raw } = createInMemoryAdeDb();
    raw.run("create table pull_request_snapshots(pr_id text primary key, updated_at text not null)");
    const oldIngress = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString();
    const oldSnapshot = new Date(Date.now() - 61 * 24 * 60 * 60 * 1_000).toISOString();
    raw.run(
      `insert into automation_ingress_events(
        id, project_id, source, event_key, automation_ids_json, trigger_type,
        status, raw_payload_json, received_at
      ) values ('stale-ingress', 'proj', 'github-relay', 'stale-ingress', '[]', 'github.issue_opened', 'ignored', null, ?)`,
      [oldIngress],
    );
    raw.run("insert into pull_request_snapshots values ('stale-pr', ?)", [oldSnapshot]);

    const service = createIngressService(db);
    try {
      expect(mapExecRows(raw.exec("select id from automation_ingress_events"))).toEqual([]);
      expect(mapExecRows(raw.exec("select pr_id from pull_request_snapshots"))).toEqual([]);
    } finally {
      service.dispose();
    }
  });

  it("reclaims legacy payloads and local caches once, in bounded chunks", () => {
    const { db, raw } = createInMemoryAdeDb();
    raw.run("create table pull_request_snapshots(pr_id text primary key, updated_at text not null)");

    const recent = new Date().toISOString();
    const oldIngress = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString();
    const oldSnapshot = new Date(Date.now() - 61 * 24 * 60 * 60 * 1_000).toISOString();
    raw.run("begin");
    const insert = raw.prepare(`
      insert into automation_ingress_events(
        id, project_id, source, event_key, automation_ids_json, trigger_type,
        status, raw_payload_json, received_at
      ) values (?, 'proj', 'github-relay', ?, '[]', 'github.issue_opened', ?, ?, ?)
    `);
    for (let index = 0; index < 2_205; index += 1) {
      insert.run([
        `legacy-${index}`,
        `legacy-key-${index}`,
        index < 2_202 ? "ignored" : "dispatched",
        JSON.stringify({ index, body: "legacy payload" }),
        index < 100 ? oldIngress : recent,
      ]);
    }
    insert.free();
    raw.run("commit");
    raw.run("insert into pull_request_snapshots values ('old-pr', ?), ('new-pr', ?)", [oldSnapshot, recent]);

    const info = vi.fn();
    const logger = { ...createLogger(), info } as any;
    const first = createIngressService(db, logger);
    try {
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where raw_payload_json is not null",
      ))[0]?.count).toBe(0);
      // 2,000 newest non-dispatched rows + the 3 dispatched rows (exempt from
      // the count cap) survive; the 100 aged-out rows are pruned by age.
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count).toBe(2_003);
      expect(mapExecRows(raw.exec("select pr_id from pull_request_snapshots order by pr_id"))).toEqual([{ pr_id: "new-pr" }]);
      expect(info).toHaveBeenCalledWith("automations.ingress_payload_reclaim", {
        rowsCleared: 2_205,
        bytesCleared: expect.any(Number),
      });
      expect(Number(info.mock.calls[0]?.[1]?.bytesCleared ?? 0)).toBeGreaterThan(0);

      const logCount = info.mock.calls.length;
      const second = createIngressService(db, logger);
      second.dispose();
      expect(info).toHaveBeenCalledTimes(logCount);
      expect(mapExecRows(raw.exec(
        "select count(*) as count from automation_ingress_events where project_id = 'proj'",
      ))[0]?.count).toBe(2_003);
    } finally {
      first.dispose();
    }
  });

  it("survives a failure while reclaiming legacy ingress payloads", () => {
    const { db, raw } = createInMemoryAdeDb();
    raw.run(
      `insert into automation_ingress_events(id, project_id, source, event_key, automation_ids_json, trigger_type, status, raw_payload_json, received_at)
       values ('legacy-1', 'proj', 'github-relay', 'legacy-key-1', '[]', 'github.issue_opened', 'ignored', ?, ?)`,
      [JSON.stringify({ body: "legacy" }), new Date().toISOString()],
    );
    const warn = vi.fn();
    const logger = { ...createLogger(), warn } as any;
    // Force the reclaim UPDATE to throw; every other statement runs normally.
    const failingDb: AdeDb = {
      ...db,
      run: (sql: string, params?: SqlValue[]) => {
        if (typeof sql === "string" && sql.includes("set raw_payload_json = null")) {
          throw new Error("reclaim boom");
        }
        return db.run(sql, params);
      },
    };
    const service = createIngressService(failingDb, logger);
    service.dispose();
    expect(warn).toHaveBeenCalledWith(
      "automations.ingress_payload_reclaim_failed",
      expect.objectContaining({ error: expect.stringContaining("reclaim boom") }),
    );
    // Construction still succeeded and the legacy row is left in place to retry.
    expect(mapExecRows(raw.exec(
      "select count(*) as count from automation_ingress_events where raw_payload_json is not null",
    ))[0]?.count).toBe(1);
  });
});

describe("scopeAutomationAdeActionArgs", () => {
  it.each([
    ["startCrossMachineHandoff", { sourceSessionId: "chat-2" }],
    ["startCrossMachineBatchMove", { sessionIds: ["chat-2"] }],
  ])("makes unattended %s moves ask the person", (action, moveArgs) => {
    const args: Record<string, unknown> = {
      ...moveArgs,
      machine: "Mac mini",
      targetModelId: "openai/gpt-5.5",
      requestedBy: "user",
      requestedFor: "self",
      requestingSessionId: "chat-forged",
      requestedBySessionId: "chat-forged",
      requestedByTitle: "Person",
      approvedByPerson: true,
      batchMove: { batchId: "forged" },
    };
    scopeAutomationAdeActionArgs("chat", args, "rule-1", action);
    expect(args).toEqual({
      ...moveArgs,
      machine: "Mac mini",
      targetModelId: "openai/gpt-5.5",
      requestedBy: "agent",
    });
  });

  it("strips host-authored chat message provenance from automation args", () => {
    const args = {
      chatSessionId: "chat-1",
      metadata: { spawnCompletion: { childSessionId: "child-1" }, note: "keep" },
    };
    scopeAutomationAdeActionArgs("chat", args, "rule-1");
    expect(args.metadata).toEqual({ note: "keep" });
    // The chat domain derives its own session scoping; only provenance is cut.
    expect(args.chatSessionId).toBe("chat-1");
  });

  it("strips forged takeover identity from mac_desktop automation args", () => {
    const args: Record<string, unknown> = {
      laneId: "lane-1",
      controllerId: "controller-the-human-minted",
      holderId: "controller-the-human-minted",
      chatSessionId: "someone-elses-chat",
      x: 10,
      y: 20,
    };
    scopeAutomationAdeActionArgs("mac_desktop", args, "rule-1");
    // The borrowed identity is replaced, not just emptied: an empty
    // `chatSessionId` collapses every rule on the host onto one shared
    // `anonymous-agent` lease holder.
    expect(args).toEqual({ laneId: "lane-1", x: 10, y: 20, chatSessionId: "automation:rule-1" });
  });

  it("strips mac_desktop identity from positional automation args too", () => {
    const args = [{ laneId: "lane-1", controllerId: "c", holderId: "h", chatSessionId: "s" }];
    scopeAutomationAdeActionArgs("mac_desktop", args, "rule-2");
    expect(args[0]).toEqual({ laneId: "lane-1", chatSessionId: "automation:rule-2" });
  });

  it("refuses to scope mac_desktop args without a rule id", () => {
    // A fallback id would put every unnamed rule on one shared lease holder.
    expect(() => scopeAutomationAdeActionArgs("mac_desktop", { laneId: "lane-1" }, "  "))
      .toThrow(/rule id/);
  });

  it("leaves other domains' args untouched", () => {
    const args = { controllerId: "c", holderId: "h" };
    scopeAutomationAdeActionArgs("lane", args, "rule-1");
    expect(args).toEqual({ controllerId: "c", holderId: "h" });
  });
});

describe("run values and test runs", () => {
  const builtInRule = (id: string, actions: any[], extra: Record<string, unknown> = {}) => normalizeRuntimeRule({
    id,
    name: id,
    enabled: true,
    mode: "review",
    triggers: [{ type: "git.commit" }],
    trigger: { type: "git.commit" },
    execution: { kind: "built-in", builtIn: { actions } },
    executor: { mode: "automation-bot" },
    reviewProfile: "quick",
    toolPalette: [],
    contextSources: [],
    guardrails: {},
    outputs: { disposition: "comment-only", createArtifact: true },
    verification: { verifyBeforePublish: false, mode: "intervention" },
    billingCode: `auto:${id}`,
    actions,
    ...extra,
  });

  /** The ADE action registry at its process boundary: records what each step was called with. */
  function recordingRegistry() {
    const calls: Array<{ domain: string; action: string; args: Record<string, unknown> }> = [];
    const service = (domain: string) => new Proxy({}, {
      get: (_target, action: string) => async (args: Record<string, unknown>) => {
        calls.push({ domain, action, args });
        return { ok: true };
      },
    }) as Record<string, unknown>;
    return {
      calls,
      registry: {
        isAllowed: () => true,
        getService: (domain: string) => service(domain),
        listDomains: () => [],
        listActions: () => [],
      },
    };
  }

  /** Resolves once `count` runs of these rules have ended. */
  function runsEnded(raw: Database, count: number) {
    let resolve!: () => void;
    const done = new Promise<void>((r) => { resolve = r; });
    const check = () => {
      const rows = mapExecRows(raw.exec("select id from automation_runs where ended_at is not null"));
      if (rows.length >= count) resolve();
    };
    return { done, onEvent: check };
  }

  it("keeps each rule's {{run.*}} values apart when one event starts several rules", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-run-values-"));
    // A step that awaits before the probe, as a real run does, so both runs are in flight together.
    const rules = ["rule-a", "rule-b"].map((id) => builtInRule(id, [
      { type: "run-command", command: "echo first", timeoutMs: 10_000 },
      { type: "ade-action", adeAction: { domain: "probe", action: "record", args: { runId: "{{run.id}}", rule: id } } },
    ]));
    const { calls, registry } = recordingRegistry();
    const ended = runsEnded(raw, 2);
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot,
      laneService: {
        list: async () => [{ id: "lane1", laneType: "primary", branchRef: "main" }],
        getLaneWorktreePath: () => projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
      } as any,
      projectConfigService: { get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: rules, providerMode: "guest" } }) } as any,
      adeActionRegistry: registry,
      onEvent: ended.onEvent,
    });
    try {
      service.onHeadChanged({ laneId: "lane1", preHeadSha: null, postHeadSha: "abc", reason: "test" });
      await ended.done;
      const runIdByRule = new Map(
        mapExecRows(raw.exec("select id, automation_id from automation_runs")).map((row) => [String(row.automation_id), String(row.id)]),
      );
      expect(runIdByRule.size).toBe(2);
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.args.runId).toBe(runIdByRule.get(String(call.args.rule)));
      }
      expect(calls[0]!.args.runId).not.toBe(calls[1]!.args.runId);
    } finally {
      service.dispose();
    }
  });

  function safeTestService(projectRoot: string, rule: any) {
    const lanes = new Map<string, { id: string; name: string; branchRef: string; laneType: string }>();
    const deleted: string[] = [];
    const service = createAutomationService({
      db: createInMemoryAdeDb().db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot,
      laneService: {
        list: async () => [...lanes.values()],
        create: async (args: Record<string, unknown>) => {
          const lane = { id: `lane-test-${lanes.size + 1}`, name: String(args.name), branchRef: String(args.branchName), laneType: "worktree" };
          lanes.set(lane.id, lane);
          return lane;
        },
        delete: async ({ laneId }: { laneId: string }) => {
          deleted.push(laneId);
          lanes.delete(laneId);
        },
        getLaneWorktreePath: () => projectRoot,
        getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "main", worktreePath: projectRoot }),
      } as any,
      projectConfigService: { get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }) } as any,
    });
    return { service, lanes, deleted };
  }

  it.each([
    ["git push origin HEAD", "would-run"],
    ["git -C ../other push origin HEAD", "would-run"],
    ["cd src && git -c push.default=current push", "would-run"],
    ["gh -R owner/repo pr create --fill", "would-run"],
    ["npm publish", "would-run"],
    ["curl -X POST https://example.com/hook", "would-run"],
    ["git status --short && npm test", "runs"],
    ["echo push", "runs"],
  ])("a safe test plans `%s` as %s", async (command, effect) => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-safe-plan-"));
    const rule = builtInRule("plan-check", [{ type: "run-command", command, timeoutMs: 10_000 }]);
    const { service, lanes } = safeTestService(projectRoot, rule);
    try {
      const plan = await service.planTest({ id: rule.id, mode: "safe" });
      expect(plan.problems).toEqual([]);
      expect(plan.steps).toHaveLength(1);
      expect(plan.steps[0]!.effect).toBe(effect);
      // Planning makes nothing.
      expect(lanes.size).toBe(0);
    } finally {
      service.dispose();
    }
  });

  it("refuses a safe test and removes its lane when pushes from the lane cannot be blocked", async () => {
    // Not a git repo, so the push block cannot be written.
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-safe-noblock-"));
    const rule = builtInRule("noblock", [{ type: "run-command", command: "echo hi", timeoutMs: 10_000 }]);
    const { service, lanes, deleted } = safeTestService(projectRoot, rule);
    try {
      await expect(service.runTest({ id: rule.id, mode: "safe" })).rejects.toThrow(/Could not block pushes/);
      expect(deleted).toEqual(["lane-test-1"]);
      expect(lanes.size).toBe(0);
      expect(service.listRuns({ automationId: rule.id })).toEqual([]);
    } finally {
      service.dispose();
    }
  });

  it("runs a safe test in a throwaway lane, reports outward steps, and cleans up only its own lane", async () => {
    const { db, raw } = createInMemoryAdeDb();
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-safe-test-"));
    // A real repo: the safe test refuses to start when it cannot block pushes.
    execFileSync("git", ["init", "-q"], { cwd: projectRoot });
    const lanes = new Map<string, { id: string; name: string; branchRef: string; laneType: string }>([
      ["lane-real", { id: "lane-real", name: "Real lane", branchRef: "feature", laneType: "worktree" }],
    ]);
    const created: Array<Record<string, unknown>> = [];
    const deleted: string[] = [];
    const laneService = {
      list: async () => [...lanes.values()],
      create: async (args: Record<string, unknown>) => {
        created.push(args);
        const lane = { id: `lane-test-${created.length}`, name: String(args.name), branchRef: String(args.branchName), laneType: "worktree" };
        lanes.set(lane.id, lane);
        return lane;
      },
      delete: async ({ laneId }: { laneId: string }) => {
        deleted.push(laneId);
        lanes.delete(laneId);
      },
      getLaneWorktreePath: () => projectRoot,
      getLaneBaseAndBranch: () => ({ baseRef: "main", branchRef: "feature", worktreePath: projectRoot }),
    };
    // Disabled, and its one run is spent on nothing yet: a test must use none of it.
    const rule = builtInRule("safe-check", [
      { type: "run-command", command: "echo ran-locally", timeoutMs: 10_000 },
      { type: "run-command", command: "git push origin HEAD", timeoutMs: 10_000 },
      { type: "ade-action", adeAction: { domain: "attention", action: "sendNotification", args: { title: "Done in {{run.laneId}}" } } },
      { type: "ade-action", adeAction: { domain: "lanes", action: "archive", args: { laneId: "lane-real" } } },
    ], { enabled: false, maxRuns: 1 });
    const { calls, registry } = recordingRegistry();
    const ended = runsEnded(raw, 1);
    const service = createAutomationService({
      db: db as any,
      logger: createLogger(),
      projectId: "proj",
      projectRoot,
      laneService: laneService as any,
      projectConfigService: { get: () => ({ trust: { sharedHash: "", localHash: "" }, effective: { automations: [rule], providerMode: "guest" } }) } as any,
      adeActionRegistry: registry,
      onEvent: ended.onEvent,
    });
    try {
      const run = await service.runTest({ id: rule.id, mode: "safe", event: { laneId: "lane-real" } });
      await ended.done;
      const testLane = created[0];
      expect(created).toHaveLength(1);
      expect(String(testLane?.branchName)).toMatch(/^ade-test\//);

      const detail = await service.getRunDetail({ runId: run.id });
      const byIndex = new Map((detail?.actions ?? []).map((action) => [action.actionIndex, action]));
      expect(byIndex.get(0)?.status).toBe("succeeded");
      expect(byIndex.get(0)?.output).toContain("ran-locally");
      expect(byIndex.get(1)?.status).toBe("skipped");
      expect(byIndex.get(1)?.output).toMatch(/^Test: would run `git push origin HEAD`/);
      expect(byIndex.get(3)?.status).toBe("skipped");
      // Only the notification reached the outside, marked as a test, opening the test lane.
      expect(calls).toEqual([{ domain: "attention", action: "sendNotification", args: { title: "[Test] Done in lane-test-1" } }]);
      expect(detail?.run.triggerMetadata?.test).toMatchObject({ mode: "safe", lanes: [{ id: "lane-test-1" }], cleanedUpAt: null });

      // The rule's one real run is still there.
      await expect(service.triggerManually({ id: rule.id })).resolves.toMatchObject({ automationId: rule.id });

      await expect(service.cleanUpTestRun({ runId: run.id })).resolves.toEqual({
        removed: [{ id: "lane-test-1", name: testLane?.name }],
        failed: [],
      });
      expect(deleted).toEqual(["lane-test-1"]);
      expect(lanes.has("lane-real")).toBe(true);
      await expect(service.cleanUpTestRun({ runId: run.id })).resolves.toEqual({ removed: [], failed: [] });
    } finally {
      service.dispose();
    }
  });
});
