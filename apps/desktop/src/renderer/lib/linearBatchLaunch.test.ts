import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentChatEventEnvelope, LaneLinearIssue, LaneSummary } from "../../shared/types";
import { createDynamicCursorCliModelDescriptor } from "../../shared/modelRegistry";
import { descriptorsFromAgentChatModelCatalog, resetRuntimeCatalogDescriptorCacheForTests } from "../components/shared/ModelPicker/modelCatalog";
import { findIssueConflicts, isBatchLaunchInFlight, runBatchLaunch, BatchLaunchAgentReadinessTracker, type BatchLaunchDeps, type BatchLaunchIssueConfig } from "./linearBatchLaunch";
import { applyUnifiedPermissionToNativeControls, defaultNativeControls } from "./nativeLaunchControls";

afterEach(() => {
  resetRuntimeCatalogDescriptorCacheForTests();
});

/** A no-op CLI launch dep for chat-focused tests (BatchLaunchDeps requires it). */
function makeLaunchCli(): BatchLaunchDeps["launchCli"] {
  return vi.fn(async () => ({ sessionId: "cli-sess" }));
}

function makeIssue(overrides: Partial<LaneLinearIssue> = {}): LaneLinearIssue {
  return {
    id: overrides.id ?? "issue-1",
    identifier: overrides.identifier ?? "ENG-1",
    title: overrides.title ?? "Fix OAuth",
    url: null,
    projectId: "proj-1",
    projectSlug: "core",
    teamId: "team-1",
    teamKey: "ENG",
    stateId: "state-1",
    stateName: "Todo",
    stateType: "unstarted",
    priority: 2,
    priorityLabel: "normal",
    labels: [],
    assigneeId: null,
    assigneeName: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeConfig(overrides: Partial<BatchLaunchIssueConfig> = {}): BatchLaunchIssueConfig {
  return {
    modelId: "anthropic/claude-opus-4-8",
    reasoningEffort: null,
    fastMode: false,
    kickoffPrompt: "",
    branchOverride: "",
    ...overrides,
  };
}

function makeLane(overrides: Partial<LaneSummary> = {}): LaneSummary {
  return {
    id: overrides.id ?? "lane-1",
    name: overrides.name ?? "ade/eng-1",
    laneType: "worktree",
    baseRef: "main",
    branchRef: "ade/eng-1",
    worktreePath: "/tmp/lane",
    status: { dirty: false, ahead: 0, behind: 0, remoteBehind: -1, rebaseInProgress: false },
    ...overrides,
  } as LaneSummary;
}

function seedCursorRuntimeDescriptor(): { modelId: string; concreteFastModel: string } {
  const concreteFastModel = "claude-opus-4-7-thinking-medium-fast";
  const descriptor = createDynamicCursorCliModelDescriptor("claude-opus-4-7-thinking", "Opus 4.7 1M Thinking", {
    reasoningTiers: ["low", "medium"],
    serviceTiers: ["fast"],
    cursorAvailability: { cli: true, sdk: false },
    cursorCliVariants: [
      { modelId: "claude-opus-4-7-thinking-low", reasoningEffort: "low", fastMode: false },
      { modelId: "claude-opus-4-7-thinking-low-fast", reasoningEffort: "low", fastMode: true },
      { modelId: "claude-opus-4-7-thinking-medium", reasoningEffort: "medium", fastMode: false },
      { modelId: concreteFastModel, reasoningEffort: "medium", fastMode: true },
    ],
  });
  descriptorsFromAgentChatModelCatalog({
    fetchedAt: "2026-06-07T00:00:00.000Z",
    groups: [{
      key: "cursor",
      displayName: "Cursor",
      providers: [{
        key: "cursor",
        displayName: "Cursor",
        badgeColor: "#8B5CF6",
        modelCount: 1,
        subsections: [{
          key: "cursor",
          label: "Cursor",
          models: [{
            id: descriptor.id,
            runtimeModelId: descriptor.providerModelId,
            provider: "cursor",
            providerKey: "cursor",
            groupKey: "cursor",
            displayName: descriptor.displayName,
            isDefault: true,
            isAvailable: true,
            reasoningEfforts: [
              { effort: "low", description: "low reasoning" },
              { effort: "medium", description: "medium reasoning" },
            ],
            serviceTiers: ["fast"],
            supportsReasoning: true,
            supportsTools: true,
            family: "cursor",
            cursorAvailability: { cli: true, sdk: false },
            cursorCliVariants: descriptor.cursorCliVariants,
          }],
        }],
      }],
    }],
  });
  return { modelId: descriptor.id, concreteFastModel };
}

describe("findIssueConflicts", () => {
  it("flags issues already attached to a lane as the primary issue", () => {
    const issues = [makeIssue({ id: "a" }), makeIssue({ id: "b" })];
    const lanes = [makeLane({ id: "lane-a", name: "Lane A", linearIssue: makeIssue({ id: "a" }) })];
    const conflicts = findIssueConflicts(issues, lanes);
    expect(conflicts.get("a")).toEqual({ laneId: "lane-a", laneName: "Lane A", reason: "lane" });
    expect(conflicts.has("b")).toBe(false);
  });

  it("flags issues attached to a lane's chat/CLI session", () => {
    const issues = [makeIssue({ id: "a" })];
    const lanes = [
      makeLane({
        id: "lane-x",
        name: "Lane X",
        linearIssueLinks: [
          {
            id: "link-1",
            laneId: "lane-x",
            issue: makeIssue({ id: "a" }),
            role: "primary",
            source: "chat_attach",
            includeInPr: true,
            closeOnMerge: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    ];
    const conflicts = findIssueConflicts(issues, lanes);
    expect(conflicts.get("a")).toEqual({ laneId: "lane-x", laneName: "Lane X", reason: "session" });
  });

  it("prefers the primary-lane reason over a session attachment", () => {
    const issues = [makeIssue({ id: "a" })];
    const lanes = [
      makeLane({ id: "lane-a", name: "Lane A", linearIssue: makeIssue({ id: "a" }) }),
      makeLane({
        id: "lane-x",
        name: "Lane X",
        linearIssueLinks: [
          {
            id: "link-1",
            laneId: "lane-x",
            issue: makeIssue({ id: "a" }),
            role: "primary",
            source: "chat_attach",
            includeInPr: true,
            closeOnMerge: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    ];
    const conflicts = findIssueConflicts(issues, lanes);
    expect(conflicts.get("a")?.reason).toBe("lane");
    expect(conflicts.get("a")?.laneId).toBe("lane-a");
  });
});

describe("BatchLaunchAgentReadinessTracker", () => {
  const envelope = (sessionId: string, event: AgentChatEventEnvelope["event"]): AgentChatEventEnvelope => ({
    sessionId,
    timestamp: "2026-07-10T12:00:00.000Z",
    event,
  });

  it("reconciles lifecycle events that arrive before the launch IPC returns", () => {
    const tracker = new BatchLaunchAgentReadinessTracker();
    tracker.beginBatch();

    expect(tracker.observe(envelope("session-1", { type: "user_message", text: "Start." }))).toBeNull();
    expect(tracker.registerSession("issue-1", "session-1")).toEqual({ status: "done", error: null });
    expect(tracker.observe(envelope("session-1", { type: "error", message: "Runtime failed after start" }))).toEqual({
      issueId: "issue-1",
      outcome: { status: "agent-error", error: "Runtime failed after start" },
    });
  });

  it("reports kickoff errors as non-retryable attention after session creation", () => {
    const tracker = new BatchLaunchAgentReadinessTracker();
    tracker.beginBatch();
    expect(tracker.registerSession("issue-1", "session-1")).toBeNull();

    expect(tracker.observe(envelope("session-1", { type: "error", message: "Claude login required" }))).toEqual({
      issueId: "issue-1",
      outcome: { status: "agent-error", error: "Claude login required" },
    });
  });

  it("stops buffering unrelated chat events after batch registration finishes", () => {
    const tracker = new BatchLaunchAgentReadinessTracker();
    tracker.beginBatch();
    tracker.finishRegistration();
    expect(tracker.observe(envelope("unrelated", { type: "user_message", text: "Other chat" }))).toBeNull();
    expect(tracker.registerSession("issue-1", "unrelated")).toBeNull();
  });

  it("uses one canonical in-flight status classification", () => {
    expect(isBatchLaunchInFlight("pending")).toBe(true);
    expect(isBatchLaunchInFlight("initializing-agent")).toBe(true);
    expect(isBatchLaunchInFlight("done")).toBe(false);
    expect(isBatchLaunchInFlight("agent-error")).toBe(false);
    expect(isBatchLaunchInFlight("failed")).toBe(false);
  });
});

describe("runBatchLaunch", () => {
  it("launches every issue: lane → headless launch (session + kickoff)", async () => {
    const createLane = vi.fn(async (args: { name: string; linearIssue: LaneLinearIssue; branchName?: string }) => ({ id: `lane-${args.name}` }));
    const launch = vi.fn(async (args: { kickoffText: string; contextAttachments?: unknown[] }) => {
      void args;
      return { id: "sess" };
    });
    const onItem = vi.fn();

    const entries = [
      { issue: makeIssue({ id: "a", identifier: "ENG-1" }), config: makeConfig() },
      { issue: makeIssue({ id: "b", identifier: "ENG-2" }), config: makeConfig() },
    ];
    const result = await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem });

    expect(createLane).toHaveBeenCalledTimes(2);
    expect(createLane.mock.calls[0]?.[0]).not.toHaveProperty("branchName");
    expect(createLane.mock.calls[0]?.[0]?.linearIssue).toMatchObject({ id: "a", identifier: "ENG-1" });
    expect(launch).toHaveBeenCalledTimes(2);
    // The kickoff text is GENERIC (names no issue); each agent's specific issue
    // rides on its own context attachment — so agents never cross-wire.
    expect(launch.mock.calls[0]?.[0]?.kickoffText).not.toMatch(/[A-Z]{2,}-\d+/);
    expect(launch.mock.calls[0]?.[0]?.contextAttachments?.[0]).toMatchObject({ type: "linear_issue" });
    expect(JSON.stringify(launch.mock.calls[0]?.[0]?.contextAttachments)).toContain("ENG-1");
    expect(JSON.stringify(launch.mock.calls[1]?.[0]?.contextAttachments)).toContain("ENG-2");
    expect(result.createdLaneIds).toHaveLength(2);
    expect(result.createdSessionIds).toHaveLength(2);
    expect(result.failedIssueIds).toHaveLength(0);
    expect(onItem).toHaveBeenCalledWith("a", expect.objectContaining({
      sessionId: "sess",
      status: "initializing-agent",
    }));
    expect(onItem).toHaveBeenCalledWith("b", expect.objectContaining({
      sessionId: "sess",
      status: "initializing-agent",
    }));
  });

  it("passes only user branch overrides as explicit branch names", async () => {
    const createLane = vi.fn(async (_args: { name: string; linearIssue: LaneLinearIssue; branchName?: string }) => ({ id: "lane-a" }));
    const launch = vi.fn(async () => ({ id: "sess" }));

    await runBatchLaunch(
      [{ issue: makeIssue({ id: "a" }), config: makeConfig({ branchOverride: "custom/branch" }) }],
      { createLane, launch, launchCli: makeLaunchCli() },
      { onItem: vi.fn() },
    );

    expect(createLane.mock.calls[0]?.[0]).toMatchObject({
      branchName: "custom/branch",
      linearIssue: expect.objectContaining({ id: "a" }),
    });
  });

  it("keeps siblings alive when one issue fails and records the failure", async () => {
    const createLane = vi.fn(async (args: { name: string; linearIssue?: LaneLinearIssue }) => {
      if (args.linearIssue!.id === "b") throw new Error("worktree add failed");
      return { id: `lane-${args.linearIssue!.id}` };
    });
    const launch = vi.fn(async () => ({ id: "sess" }));
    const onItem = vi.fn();

    const entries = [
      { issue: makeIssue({ id: "a" }), config: makeConfig() },
      { issue: makeIssue({ id: "b" }), config: makeConfig() },
      { issue: makeIssue({ id: "c" }), config: makeConfig() },
    ];
    const result = await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem });

    expect(result.failedIssueIds).toEqual(["b"]);
    expect(result.createdLaneIds).toEqual(expect.arrayContaining(["lane-a", "lane-c"]));
    expect(result.createdSessionIds).toHaveLength(2);
  });

  it("rolls back the lane when the agent launch fails after lane creation", async () => {
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => {
      throw new Error("model unavailable");
    });
    const deleteLane = vi.fn(async () => undefined);
    const onItem = vi.fn();

    const entries = [{ issue: makeIssue({ id: "a" }), config: makeConfig() }];
    const result = await runBatchLaunch(
      entries,
      { createLane, launch, launchCli: makeLaunchCli(), deleteLane },
      { onItem },
    );

    expect(deleteLane).toHaveBeenCalledWith({
      laneId: "lane-a",
      force: true,
      deleteBranch: true,
      deleteRemoteBranch: true,
      remoteName: "origin",
    });
    expect(result.createdLaneIds).toHaveLength(0);
    expect(result.failedIssueIds).toEqual(["a"]);
  });

  it("surfaces the orphan (never silently) when both launch and rollback fail", async () => {
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => {
      throw new Error("model unavailable");
    });
    const deleteLane = vi.fn(async () => {
      throw new Error("worktree busy");
    });
    const onItem = vi.fn();

    const entries = [{ issue: makeIssue({ id: "a" }), config: makeConfig() }];
    const result = await runBatchLaunch(
      entries,
      { createLane, launch, launchCli: makeLaunchCli(), deleteLane },
      { onItem },
    );

    expect(deleteLane).toHaveBeenCalledWith({
      laneId: "lane-a",
      force: true,
      deleteBranch: true,
      deleteRemoteBranch: true,
      remoteName: "origin",
    });
    // Rollback failed, so the lane stays visible instead of becoming an invisible orphan.
    expect(result.createdLaneIds).toEqual(["lane-a"]);
    expect(result.failedIssueIds).toEqual(["a"]);
    const failedCalls = onItem.mock.calls.filter(([, patch]) => patch && patch.status === "failed");
    const failed = failedCalls[failedCalls.length - 1];
    expect(failed?.[1].laneId).toBe("lane-a");
    expect(failed?.[1].error).toMatch(/manual cleanup/i);
  });

  it("respects the concurrency cap", async () => {
    let active = 0;
    let maxActive = 0;
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { id: `lane-${args.linearIssue!.id}` };
    });
    const launch = vi.fn(async () => ({ id: "sess" }));

    const entries = Array.from({ length: 8 }, (_, i) => ({
      issue: makeIssue({ id: `i${i}` }),
      config: makeConfig(),
    }));
    await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem: vi.fn(), concurrency: 3 });
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("creates the lane only when laneOnly is set (no agent launch)", async () => {
    const createLane = vi.fn(async () => ({ id: "lane-a" }));
    const launch = vi.fn(async () => ({ id: "sess" }));

    const entries = [{ issue: makeIssue({ id: "a" }), config: makeConfig({ laneOnly: true }) }];
    const result = await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem: vi.fn() });

    expect(createLane).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
    expect(result.createdLaneIds).toEqual(["lane-a"]);
  });

  // The provider's own mode goes beside the word, as the Work CLI launch sends
  // it, but only to the provider the form showed: a preset that runs another
  // harness gets no stale Droid default.
  it.each([
    { name: "Claude in plan", config: { nativeControls: applyUnifiedPermissionToNativeControls("anthropic/claude-opus-4-8", "plan", defaultNativeControls()) }, sent: { provider: "claude", permissionMode: "plan" } },
    { name: "Droid AGI", config: { modelId: "droid/claude-opus-4-5", nativeControls: { ...defaultNativeControls(), droidPermissionMode: "agi" as const } }, sent: { provider: "droid", permissionMode: "default", droidPermissionMode: "agi" } },
    { name: "Devin Ask", config: { modelId: "devin/swe", nativeControls: { ...defaultNativeControls(), devinPermissionMode: "ask" as const } }, sent: { provider: "devin", permissionMode: "plan", devinPermissionMode: "ask" } },
    { name: "a Droid preset picked on a Claude form", config: { nativeControls: applyUnifiedPermissionToNativeControls("anthropic/claude-opus-4-8", "plan", defaultNativeControls()), presetLaunch: { presetId: "preset-1", harness: "droid" as const, model: "claude-opus-4-5" } }, sent: { provider: "droid", permissionMode: "plan", presetId: "preset-1" } },
  ])("dispatches a CLI session to launchCli with its own mode: $name", async ({ config, sent }) => {
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => ({ id: "sess" }));
    const launchCli = vi.fn(async (args: Parameters<NonNullable<BatchLaunchDeps["launchCli"]>>[0]) => {
      void args;
      return { sessionId: "cli-1" };
    });

    const entries = [{ issue: makeIssue({ id: "a", identifier: "ENG-7" }), config: makeConfig({ sessionType: "cli", ...config }) }];
    const result = await runBatchLaunch(entries, { createLane, launch, launchCli }, { onItem: vi.fn() });

    expect(launch).not.toHaveBeenCalled();
    expect(launchCli).toHaveBeenCalledTimes(1);
    const args = launchCli.mock.calls[0]![0];
    expect(args).toMatchObject({
      laneId: "lane-a",
      ...sent,
      // Generic kickoff; the issue identity rides on linearIssues (per-issue).
      linearIssues: [expect.objectContaining({ id: "a" })],
    });
    const nativeModes = Object.fromEntries(Object.entries(args).filter(([key]) => key === "droidPermissionMode" || key === "devinPermissionMode"));
    expect(nativeModes).toEqual(Object.fromEntries(Object.entries(sent).filter(([key]) => key in { droidPermissionMode: 1, devinPermissionMode: 1 })));
    expect(args.kickoffPrompt).not.toMatch(/[A-Z]{2,}-\d+/);
    expect(result.createdSessionIds).toEqual(["cli-1"]);
  });

  it("passes native permission payload through to chat launches (plan mode)", async () => {
    const createLane = vi.fn(async () => ({ id: "lane-a" }));
    const launch = vi.fn(async () => ({ id: "chat-1" }));
    const entries = [{
      issue: makeIssue({ id: "a" }),
      config: makeConfig({
        modelId: "openai/gpt-5.5",
        nativeControls: applyUnifiedPermissionToNativeControls(
          "openai/gpt-5.5",
          "plan",
          defaultNativeControls(),
        ),
      }),
    }];
    await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem: vi.fn() });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      permissionMode: "plan",
      codexApprovalPolicy: "on-request",
      codexSandbox: "read-only",
    }));
  });

  it("leaves headless chat permissions unset when native controls are omitted", async () => {
    type LaunchArgs = Parameters<BatchLaunchDeps["launch"]>[0];
    const createLane = vi.fn(async () => ({ id: "lane-a" }));
    const launch = vi.fn(async (_args: LaunchArgs) => ({ id: "chat-1" }));
    const entries = [{
      issue: makeIssue({ id: "a" }),
      config: makeConfig({
        modelId: "openai/gpt-5.5",
      }),
    }];

    await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem: vi.fn() });

    const args = launch.mock.calls[0]?.[0];
    expect(args).not.toHaveProperty("permissionMode");
    expect(args).not.toHaveProperty("codexApprovalPolicy");
    expect(args).not.toHaveProperty("codexSandbox");
    expect(args).not.toHaveProperty("codexConfigSource");
  });

  it("passes the visible full-auto defaults through to headless chat launches", async () => {
    const createLane = vi.fn(async () => ({ id: "lane-a" }));
    const launch = vi.fn(async () => ({ id: "chat-1" }));
    const entries = [{
      issue: makeIssue({ id: "a" }),
      config: makeConfig({
        modelId: "openai/gpt-5.5",
        nativeControls: defaultNativeControls(),
      }),
    }];

    await runBatchLaunch(entries, { createLane, launch, launchCli: makeLaunchCli() }, { onItem: vi.fn() });

    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      permissionMode: "full-auto",
      codexApprovalPolicy: "never",
      codexSandbox: "danger-full-access",
      codexConfigSource: "flags",
    }));
  });

  it("passes fast mode through to CLI launches for fast-capable models", async () => {
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => ({ id: "sess" }));
    const launchCli = vi.fn(async () => ({ sessionId: "cli-1" }));

    await runBatchLaunch(
      [
        {
          issue: makeIssue({ id: "a", identifier: "ENG-7" }),
          config: makeConfig({
            modelId: "openai/gpt-5.4",
            sessionType: "cli",
            fastMode: true,
          }),
        },
      ],
      { createLane, launch, launchCli },
      { onItem: vi.fn() },
    );

    expect(launch).not.toHaveBeenCalled();
    expect(launchCli).toHaveBeenCalledWith(expect.objectContaining({
      fastMode: true,
      model: "gpt-5.4",
      provider: "codex",
    }));
  });

  it("resolves Cursor batch CLI launches to the concrete fast variant", async () => {
    const { modelId, concreteFastModel } = seedCursorRuntimeDescriptor();
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => ({ id: "sess" }));
    const launchCli = vi.fn(async () => ({ sessionId: "cli-1" }));

    await runBatchLaunch(
      [
        {
          issue: makeIssue({ id: "a", identifier: "ENG-7" }),
          config: makeConfig({
            modelId,
            sessionType: "cli",
            reasoningEffort: "medium",
            fastMode: true,
          }),
        },
      ],
      { createLane, launch, launchCli },
      { onItem: vi.fn() },
    );

    expect(launch).not.toHaveBeenCalled();
    expect(launchCli).toHaveBeenCalledWith(expect.objectContaining({
      model: concreteFastModel,
      provider: "cursor",
    }));
  });

  it("records every concurrent delayed CLI launch by its returned terminal session id", async () => {
    type LaunchCliArgs = Parameters<NonNullable<BatchLaunchDeps["launchCli"]>>[0];
    const createDeferred = () => {
      let resolve!: (value: { sessionId: string }) => void;
      const promise = new Promise<{ sessionId: string }>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const deferredByIssue = new Map([
      ["a", createDeferred()],
      ["b", createDeferred()],
      ["c", createDeferred()],
    ]);
    let resolveAllLaunchesStarted!: () => void;
    const allLaunchesStarted = new Promise<void>((resolve) => {
      resolveAllLaunchesStarted = resolve;
    });
    const createLane = vi.fn(async (args: { linearIssue?: LaneLinearIssue }) => ({ id: `lane-${args.linearIssue!.id}` }));
    const launch = vi.fn(async () => ({ id: "chat-sess" }));
    const launchCli = vi.fn(async (args: LaunchCliArgs) => {
      const issueId = args.linearIssues?.[0]?.id;
      const deferred = issueId ? deferredByIssue.get(issueId) : null;
      if (!deferred) throw new Error(`missing deferred for ${issueId ?? "unknown issue"}`);
      if (launchCli.mock.calls.length === deferredByIssue.size) {
        resolveAllLaunchesStarted();
      }
      return deferred.promise;
    });
    const onItem = vi.fn();
    const entries = ["a", "b", "c"].map((id) => ({
      issue: makeIssue({ id, identifier: `ENG-${id.toUpperCase()}` }),
      config: makeConfig({ sessionType: "cli" }),
    }));

    const launched = runBatchLaunch(
      entries,
      { createLane, launch, launchCli },
      { onItem, concurrency: 3 },
    );
    await allLaunchesStarted;
    expect(launchCli).toHaveBeenCalledTimes(3);

    deferredByIssue.get("b")?.resolve({ sessionId: "cli-b" });
    deferredByIssue.get("c")?.resolve({ sessionId: "cli-c" });
    deferredByIssue.get("a")?.resolve({ sessionId: "cli-a" });

    const result = await launched;
    expect(launch).not.toHaveBeenCalled();
    expect(result.failedIssueIds).toHaveLength(0);
    expect(result.createdSessionIds).toEqual(expect.arrayContaining(["cli-a", "cli-b", "cli-c"]));
    expect(result.createdSessionIds).toHaveLength(3);
    expect(onItem).toHaveBeenCalledWith("a", expect.objectContaining({ sessionId: "cli-a", status: "done" }));
    expect(onItem).toHaveBeenCalledWith("b", expect.objectContaining({ sessionId: "cli-b", status: "done" }));
    expect(onItem).toHaveBeenCalledWith("c", expect.objectContaining({ sessionId: "cli-c", status: "done" }));
  });

  it("launches into an existing lane without creating or rolling one back", async () => {
    const createLane = vi.fn(async () => ({ id: "lane-new" }));
    const launch = vi.fn(async (args: { laneId: string }) => {
      void args;
      return { id: "sess" };
    });
    const deleteLane = vi.fn(async () => undefined);

    const entries = [
      { issue: makeIssue({ id: "a" }), config: makeConfig({ existingLaneId: "lane-existing" }) },
    ];
    const result = await runBatchLaunch(
      entries,
      { createLane, launch, launchCli: makeLaunchCli(), deleteLane },
      { onItem: vi.fn() },
    );

    expect(createLane).not.toHaveBeenCalled();
    expect(launch.mock.calls[0]?.[0]).toMatchObject({ laneId: "lane-existing" });
    // An existing lane is never recorded as created (so it is never highlighted
    // as fresh) nor rolled back.
    expect(result.createdLaneIds).toHaveLength(0);
    expect(result.createdSessionIds).toEqual(["sess"]);
  });

  it("does not roll back an existing lane when the agent launch fails", async () => {
    const createLane = vi.fn(async () => ({ id: "lane-new" }));
    const launch = vi.fn(async () => {
      throw new Error("model unavailable");
    });
    const deleteLane = vi.fn(async () => undefined);

    const entries = [
      { issue: makeIssue({ id: "a" }), config: makeConfig({ existingLaneId: "lane-existing" }) },
    ];
    const result = await runBatchLaunch(
      entries,
      { createLane, launch, launchCli: makeLaunchCli(), deleteLane },
      { onItem: vi.fn() },
    );

    expect(deleteLane).not.toHaveBeenCalled();
    expect(result.failedIssueIds).toEqual(["a"]);
    expect(result.createdLaneIds).toHaveLength(0);
  });
});
