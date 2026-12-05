import { describe, expect, it, vi, beforeEach } from "vitest";
import { createCtoOperatorTools, type CtoOperatorToolDeps } from "./ctoOperatorTools";
import { AGENT_CHAT_PERMISSION_MODE_VALUES } from "../../../../shared/types/chat";

// Mock async execFile on node:child_process (and keep off-thread spawn disabled
// in this unit suite so Windows and POSIX exercise the same deterministic path).
const execFileSyncMock = vi.fn();
vi.mock("../../shared/offThreadSpawn", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    offThreadSpawnEnabled: () => false,
  };
});
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    execFile: (cmd: unknown, argv: unknown, opts: unknown, cb: (err: unknown, stdout?: string) => void) => {
      try {
        const out = execFileSyncMock(cmd, argv, opts);
        queueMicrotask(() => cb(null, typeof out === "string" ? out : ""));
      } catch (error) {
        queueMicrotask(() => cb(error));
      }
    },
  };
});

const baseSession = {
  id: "chat-1",
  laneId: "lane-1",
  provider: "codex",
  model: "gpt-5",
  modelId: "openai/gpt-5-chat-latest",
  status: "idle",
  createdAt: "2026-03-16T00:00:00.000Z",
  lastActivityAt: "2026-03-16T00:00:00.000Z",
} as const;

const issueFixture = {
  id: "issue-1",
  identifier: "ADE-42",
  title: "Fix workflow regression",
  description: "Regression details",
  url: "https://linear.app/acme/issue/ADE-42",
  projectSlug: "ade",
  stateName: "Todo",
  priorityLabel: "high",
  labels: ["bug"],
  assigneeName: "CTO",
  teamKey: "ADE",
};

function buildDeps(overrides: Partial<CtoOperatorToolDeps> = {}): CtoOperatorToolDeps {
  return {
    currentSessionId: "cto-current",
    logger: { warn: vi.fn() },
    defaultLaneId: "lane-1",
    defaultReasoningEffort: "medium",
    resolveExecutionLane: vi.fn().mockResolvedValue("lane-1"),
    laneService: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
    } as any,
    prService: null,
    fileService: null,
    sessionService: {
      updateMeta: vi.fn(),
    } as any,
    issueTracker: null,
    listChats: vi.fn().mockResolvedValue([]),
    getChatStatus: vi.fn().mockResolvedValue(null),
    getChatTranscript: vi.fn().mockResolvedValue({
      sessionId: "chat-1",
      entries: [{ role: "user", text: "status?", timestamp: "2026-03-16T00:00:00.000Z" }],
      truncated: false,
      totalEntries: 1,
    }),
    steerChat: vi.fn().mockResolvedValue({ steerId: "steer-1", queued: true }),
    cancelSteer: vi.fn().mockResolvedValue(undefined),
    listSubagents: vi.fn().mockResolvedValue([]),
    approveToolUse: vi.fn().mockResolvedValue(undefined),
    createChat: vi.fn().mockResolvedValue(baseSession),
    updateChatSession: vi.fn().mockResolvedValue(baseSession),
    sendChatMessage: vi.fn().mockResolvedValue(undefined),
    interruptChat: vi.fn().mockResolvedValue(undefined),
    ensureCtoSession: vi.fn().mockResolvedValue({ ...baseSession, id: "cto-session" }),
    ...overrides,
  };
}

describe("createCtoOperatorTools", () => {
  // ── Tool set structure ──────────────────────────────────────────

  it("returns all expected operator tool keys", () => {
    const deps = buildDeps();
    const tools = createCtoOperatorTools(deps);
    const toolKeys = Object.keys(tools);

    // Core chat tools
    expect(toolKeys).toContain("listChats");
    expect(toolKeys).toContain("spawnChat");
    expect(toolKeys).toContain("sendChatMessage");
    expect(toolKeys).toContain("interruptChat");
    expect(toolKeys).toContain("getChatStatus");
    expect(toolKeys).toContain("getChatTranscript");

    // Lane tools
    expect(toolKeys).toContain("listLanes");
    expect(toolKeys).toContain("inspectLane");
    expect(toolKeys).toContain("createLane");

    // PR tools
    expect(toolKeys).toContain("listPullRequests");
    expect(toolKeys).toContain("getPullRequestStatus");
    expect(toolKeys).toContain("commentOnPullRequest");
    expect(toolKeys).toContain("updatePullRequestTitle");
    expect(toolKeys).toContain("updatePullRequestBody");

    // Linear issue tools
    expect(toolKeys).toContain("commentOnLinearIssue");
    expect(toolKeys).toContain("updateLinearIssueState");

    // File workspace tools
    expect(toolKeys).toContain("listFileWorkspaces");
    expect(toolKeys).toContain("readWorkspaceFile");
    expect(toolKeys).toContain("searchWorkspaceText");

    // PR creation & management tools
    expect(toolKeys).toContain("createPrFromLane");
    expect(toolKeys).toContain("landPullRequest");
    expect(toolKeys).toContain("closePullRequest");
    expect(toolKeys).toContain("requestPrReviewers");

    // Lane management tools
    expect(toolKeys).toContain("deleteLane");

    // Test management tools
    expect(toolKeys).toContain("listTestSuites");
    expect(toolKeys).toContain("runTests");
    expect(toolKeys).toContain("stopTestRun");
    expect(toolKeys).toContain("listTestRuns");
    expect(toolKeys).toContain("getTestLog");

    // Terminal management tools
    expect(toolKeys).toContain("createTerminal");

    // Linear issue discovery tools
    expect(toolKeys).toContain("listLinearIssues");
    expect(toolKeys).toContain("getLinearIssue");
    expect(toolKeys).toContain("updateLinearIssueAssignee");
    expect(toolKeys).toContain("addLinearIssueLabel");

    // Automation management tools
    expect(toolKeys).toContain("listAutomations");
    expect(toolKeys).toContain("triggerAutomation");
    expect(toolKeys).toContain("listAutomationRuns");
  });

  // A scout is changed only from a turn the person typed: a routine, a wake,
  // a webhook or another scout's ask must not rename or re-brain one.
  it.each([
    { personTyped: false, writes: 0 },
    { personTyped: true, writes: 1 },
  ])("updateBot writes the registry only in a turn the person typed ($personTyped)", async ({ personTyped, writes }) => {
    const scout = {
      v: 1, id: "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa", kind: "bot", name: "Research",
      look: { animal: "fox", color: "sky" }, createdAt: "2026-12-01T00:00:00.000Z", createdBy: { kind: "person" },
      project: null, home: null, brain: null, muted: false, status: null, readSeq: 0,
    };
    const write = vi.fn().mockResolvedValue(undefined);
    const tools = createCtoOperatorTools(buildDeps({
      bots: {
        selfBotId: () => "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb",
        list: vi.fn().mockResolvedValue([scout]),
        write,
        ask: vi.fn(),
        personAskedThisTurn: () => personTyped,
      } as any,
    }));

    const result = await (tools.updateBot as any).execute({ changes: [{ botId: scout.id, name: "Market Watch" }] });

    expect(result.success).toBe(personTyped);
    expect(write).toHaveBeenCalledTimes(writes);
    if (writes) expect(write.mock.calls[0]![0]).toEqual([expect.objectContaining({ part: "bot", botId: scout.id, value: expect.objectContaining({ name: "Market Watch" }) })]);
  });

  it("refuses to pop a stash, named lane or not", async () => {
    const gitService = {
      listStashes: vi.fn().mockResolvedValue([
        { oid: "oid-3", ref: "stash@{3}", subject: "feature/lane: latest branch stash", createdAt: "2026-03-16T00:00:00.000Z" },
      ]),
      stashPop: vi.fn().mockResolvedValue({ operationId: "stash-pop" }),
    };
    const deps = buildDeps({ gitService: gitService as any });
    const tools = createCtoOperatorTools(deps);

    const result = await (tools.gitStashPop as any).execute({ laneId: "lane-1" });

    expect(gitService.listStashes).not.toHaveBeenCalled();
    expect(gitService.stashPop).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error).toContain("does not write repository code");
  });

  it("refuses a named stash ref before looking it up", async () => {
    const gitService = {
      listStashes: vi.fn().mockResolvedValue([
        { oid: "oid-3", ref: "stash@{3}", subject: "feature/lane: latest branch stash", createdAt: "2026-03-16T00:00:00.000Z" },
      ]),
      stashPop: vi.fn(),
    };
    const deps = buildDeps({ gitService: gitService as any });
    const tools = createCtoOperatorTools(deps);

    await expect((tools.gitStashPop as any).execute({ laneId: "lane-1", stashRef: "stash@{0}" }))
      .resolves.toMatchObject({ success: false });

    expect(gitService.listStashes).not.toHaveBeenCalled();
    expect(gitService.stashPop).not.toHaveBeenCalled();
  });

  // The CTO session is pinned to the project's primary lane, so `defaultLaneId`
  // IS primary. A mutating git call with the lane omitted used to mean "write to
  // the primary worktree" — the thing lanes exist to prevent.
  describe("mutating git tools refuse to default the lane", () => {
    const MUTATIONS: Array<[string, Record<string, unknown>]> = [
      ["gitCommit", { message: "wip" }],
      ["gitPush", {}],
      ["gitPull", {}],
      ["gitUndoLastHeadChange", {}],
      ["gitRedoLastHeadChange", {}],
      ["gitStashPush", {}],
      ["gitStashPop", {}],
      ["gitCheckoutBranch", { branch: "feature" }],
      ["gitRebaseContinue", {}],
      ["gitRebaseAbort", {}],
      ["gitMergeAbort", {}],
    ];

    it.each(MUTATIONS)("%s errors instead of falling back to the CTO's lane", async (toolName, args) => {
      const gitService = {
        commit: vi.fn(), push: vi.fn(), pull: vi.fn(),
        undoLastHeadChange: vi.fn(), redoLastHeadChange: vi.fn(),
        stashPush: vi.fn(), stashPop: vi.fn(), listStashes: vi.fn().mockResolvedValue([]),
        checkoutBranch: vi.fn(), rebaseContinue: vi.fn(), rebaseAbort: vi.fn(), mergeAbort: vi.fn(),
      };
      const deps = buildDeps({ gitService: gitService as any });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools[toolName] as any).execute(args);

      expect(result.success).toBe(false);
      expect(result.error).toContain("needs an explicit laneId");
      for (const [name, call] of Object.entries(gitService)) {
        expect(call, `${name} must not run without an explicit lane`).not.toHaveBeenCalled();
      }
    });

    it("refuses the mutation even when the lane is named", async () => {
      const gitService = { commit: vi.fn().mockResolvedValue({ operationId: "commit-1" }) };
      const deps = buildDeps({ gitService: gitService as any });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.gitCommit as any).execute({ laneId: "lane-9", message: "real work" });

      expect(gitService.commit).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      expect(result.error).toContain("does not write repository code");
    });

  });

  // These four were wired to `undefined`, so they were advertised in the prompt
  // manifest and registered on every transport but could only ever answer
  // "not available" — the same defect the live-registration work exists to fix.
  describe("supervision tools reach their real implementations", () => {
    // A steer with no mode waits for the next turn, which can be minutes; the
    // CTO asks for the live mode and stages only what the provider refuses.
    it.each([
      {
        name: "joins the running turn",
        steer: [{ steerId: "steer-1", queued: false }],
        calls: [{ dispatchMode: "inline" }],
        result: { success: true, steerId: "steer-1", delivery: "live" },
      },
      {
        name: "stages it once when the provider cannot take it mid-turn",
        steer: [new Error('Kimi sessions don\'t support the "inline" active-turn dispatch mode; it can only be staged for the next turn.'), { steerId: "steer-2", queued: true }],
        calls: [{ dispatchMode: "inline" }, { dispatchMode: undefined }],
        result: { success: true, steerId: "steer-2", delivery: "queued" },
      },
      {
        name: "does not retry any other failure",
        steer: [new Error("Chat session 'chat-7' was not found.")],
        calls: [{ dispatchMode: "inline" }],
        result: { success: false, error: "Chat session 'chat-7' was not found." },
      },
    ])("steerChat $name", async ({ steer, calls, result }) => {
      const steerChat = vi.fn();
      for (const answer of steer) {
        if (answer instanceof Error) steerChat.mockRejectedValueOnce(answer);
        else steerChat.mockResolvedValueOnce(answer);
      }
      const tools = createCtoOperatorTools(buildDeps({ steerChat }));

      const answer = await (tools.steerChat as any).execute({ sessionId: "chat-7", instruction: "focus on the failing shard" });

      expect(steerChat.mock.calls.map(([args]) => ({ dispatchMode: args.dispatchMode }))).toEqual(calls);
      expect(steerChat).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "chat-7", instruction: "focus on the failing shard" }));
      expect(answer).toMatchObject(result);
    });

    it("steers, cancels and interrupts a chat on the machine named, with the live mode there too", async () => {
      const studio = { machineId: "studio-id", name: "Studio", isThisMachine: false };
      const runAction = vi.fn(async (_target: unknown, call: { action: string }) => (
        call.action === "steer" ? { steerId: "steer-9", queued: false } : null
      ));
      const deps = buildDeps({
        crossMachine: {
          homeMachine: () => ({ machineId: "home-id", name: "Home", isThisMachine: true }),
          resolveMachine: vi.fn(async () => studio),
          listMachines: vi.fn(),
          runAction,
          listActions: vi.fn(),
          peekRoster: () => null,
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const steered = await (tools.steerChat as any).execute({ sessionId: "chat-7", instruction: "stop", machine: "Studio" });
      const cancelled = await (tools.cancelSteer as any).execute({ sessionId: "chat-7", steerId: "steer-9", machine: "Studio" });
      const interrupted = await (tools.interruptChat as any).execute({ sessionId: "chat-7", machine: "Studio" });

      expect(runAction.mock.calls.map(([target, call]) => [(target as typeof studio).machineId, call])).toEqual([
        ["studio-id", { domain: "chat", action: "steer", args: { sessionId: "chat-7", text: "stop", dispatchMode: "inline", metadata: { sentBy: { kind: "cto", sessionId: "cto-current" } } } }],
        ["studio-id", { domain: "chat", action: "cancelSteer", args: { sessionId: "chat-7", steerId: "steer-9" } }],
        ["studio-id", { domain: "chat", action: "interrupt", args: { sessionId: "chat-7" } }],
      ]);
      expect(deps.steerChat).not.toHaveBeenCalled();
      expect(deps.interruptChat).not.toHaveBeenCalled();
      expect(steered).toMatchObject({ success: true, machineId: "studio-id", steerId: "steer-9", delivery: "live" });
      expect(cancelled).toMatchObject({ success: true, machineId: "studio-id" });
      expect(interrupted).toMatchObject({ success: true, machineId: "studio-id" });
    });

    it("cancelSteer requires the steerId the underlying API needs", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.cancelSteer as any).execute({ sessionId: "chat-7", steerId: "steer-1" });

      expect(deps.cancelSteer).toHaveBeenCalledWith({ sessionId: "chat-7", steerId: "steer-1" });
      expect(result).toMatchObject({ success: true, sessionId: "chat-7" });
    });

    it("approveToolUse maps toolUseId onto the service's itemId", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.approveToolUse as any).execute({
        sessionId: "chat-7", toolUseId: "item-3", decision: "accept",
      });

      expect(deps.approveToolUse).toHaveBeenCalledWith({
        sessionId: "chat-7", toolUseId: "item-3", decision: "accept",
      });
      expect(result).toMatchObject({ success: true });
    });

  });

  it("rejects a missing lane at the schema layer, not just at execute()", () => {
    const tools = createCtoOperatorTools(buildDeps());

    // The model reads the schema as the contract. Enforcement that lives only
    // in execute() lets it call, fail, and burn a turn.
    for (const name of ["gitCommit", "gitPush", "gitPull", "gitUndoLastHeadChange", "gitMergeAbort"]) {
      const parsed = (tools[name] as any).inputSchema.safeParse({ message: "x", branch: "y" });
      expect(parsed.success, `${name} must require laneId`).toBe(false);
    }

    // Read-only inspection still accepts an omitted lane.
    expect((tools.gitStatus as any).inputSchema.safeParse({}).success).toBe(true);
  });

  // ── Chat tools ──────────────────────────────────────────────────

  describe("chat tools", () => {
    it("returns bounded chat transcript reads through the chat service helper", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.getChatTranscript as any).execute({
        sessionId: "chat-1",
        limit: 5,
        maxChars: 500,
      });

      expect(deps.getChatTranscript).toHaveBeenCalledWith({ sessionId: "chat-1", limit: 5, maxChars: 500 });
      expect(result).toMatchObject({
        success: true,
        sessionId: "chat-1",
        count: 1,
        truncated: false,
      });
    });

    it("omits permissionMode entirely when spawnChat is not given one", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      await (tools.spawnChat as any).execute({ title: "Default worker", modelId: "openai/gpt-5.6-sol" });

      // A substituted default here would be persisted as a real selection and
      // pin the spawned chat to it. Absence has to stay absent.
      expect(deps.createChat).toHaveBeenCalledWith(
        expect.not.objectContaining({ permissionMode: expect.anything() }),
      );
    });

    it("stamps spawn lineage so a chat the CTO started reports back to it", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      await (tools.spawnChat as any).execute({ title: "Implementation worker", modelId: "openai/gpt-5.6-sol" });

      // Without the parent id the child finishes in silence and the CTO is left
      // polling transcripts to find out. `subagent` is the default because the
      // CTO almost always needs the result.
      expect(deps.createChat).toHaveBeenCalledWith(expect.objectContaining({
        orchestrationParentSessionId: "cto-current",
        spawnKind: "subagent",
      }));
    });

    it("lets only a read-only helper run on the main checkout", async () => {
      const deps = buildDeps({
        resolveExecutionLane: vi.fn(async ({ requestedLaneId }) => requestedLaneId ?? "lane-fresh"),
        laneService: {
          list: vi.fn().mockResolvedValue([
            { id: "lane-main", laneType: "primary" },
            { id: "lane-work", laneType: "worktree" },
          ]),
          create: vi.fn(),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);
      const modelId = "openai/gpt-5.6-sol";

      for (const permissionMode of [undefined, "edit", "full-auto"] as const) {
        const refused = await (tools.spawnChat as any).execute({ modelId, laneId: "lane-main", permissionMode });
        expect(refused.success, String(permissionMode)).toBe(false);
      }
      expect(deps.createChat).not.toHaveBeenCalled();

      await (tools.spawnChat as any).execute({ modelId, laneId: "lane-main", permissionMode: "plan" });
      await (tools.spawnChat as any).execute({ modelId, laneId: "lane-work", permissionMode: "full-auto" });
      await (tools.spawnChat as any).execute({ modelId });
      // A read-only helper (`permissionMode: "plan"`) omitting laneId reuses the scout's own lane instead of creating a worktree.
      await (tools.spawnChat as any).execute({ modelId, permissionMode: "plan" });
      expect((deps.createChat as any).mock.calls.map(([args]: any[]) => [args.laneId, args.permissionMode ?? null])).toEqual([
        ["lane-main", "plan"],
        ["lane-work", "full-auto"],
        ["lane-fresh", null],
        ["lane-1", "plan"],
      ]);
    });

    it("lets a projectless scout start and manage local read-only background helpers without a project while isolating other scouts", async () => {
      // Native session rows do NOT carry orchestrationParentSessionId — lineage
      // lives in the chat summary returned by getChatStatus / listChats.
      const nativeRows = new Map<string, any>([
        ["other-scout-chat", { id: "other-scout-chat" }],
        ["helper-1", { id: "helper-1" }],
      ]);
      const summaries = new Map<string, any>([
        ["other-scout-chat", { sessionId: "other-scout-chat", orchestrationParentSessionId: "scout-b", status: "idle" }],
        ["helper-1", { sessionId: "helper-1", orchestrationParentSessionId: "cto-current", status: "idle" }],
      ]);
      const deps = buildDeps({
        hasRuntimeProject: false,
        scoutProject: () => null,
        defaultLaneId: "bots-primary",
        sessionService: {
          get: vi.fn((id: string) => nativeRows.get(id) ?? null),
        } as any,
        listChats: vi.fn().mockResolvedValue([
          { sessionId: "helper-1", orchestrationParentSessionId: "cto-current", laneId: "bots-primary", status: "idle" },
          { sessionId: "other-scout-chat", orchestrationParentSessionId: "scout-b", laneId: "bots-primary", status: "idle" },
        ]),
        createChat: vi.fn().mockResolvedValue({
          id: "helper-1",
          laneId: "bots-primary",
          provider: "codex",
          model: "gpt-5.6-sol",
          modelId: "openai/gpt-5.6-sol",
          permissionMode: "plan",
          spawnKind: "subagent",
        }),
        getChatStatus: vi.fn(async (id: string) => summaries.get(id) ?? null),
        getChatTranscript: vi.fn().mockResolvedValue({ entries: [{ role: "assistant", text: "All clear." }] }),
      });
      const tools = createCtoOperatorTools(deps);

      // Write-capable spawnChat without a project still refuses.
      const refusedWrite = await (tools.spawnChat as any).execute({ modelId: "openai/gpt-5.6-sol", title: "Edit repo" });
      expect(refusedWrite.success).toBe(false);
      expect(String(refusedWrite.error)).toContain("pass project");

      // Read-only background helper succeeds locally on the bots-scope lane without calling resolveExecutionLane.
      const spawned = await (tools.spawnChat as any).execute({
        modelId: "openai/gpt-5.6-sol",
        permissionMode: "plan",
        title: "Check logs",
        initialPrompt: "Inspect the error log.",
      });
      expect(spawned.success).toBe(true);
      expect(deps.resolveExecutionLane).not.toHaveBeenCalled();
      expect(deps.createChat).toHaveBeenCalledWith(expect.objectContaining({
        laneId: "bots-primary",
        permissionMode: "plan",
        orchestrationParentSessionId: "cto-current",
      }));

      // The scout can list, inspect, read, message, steer, and interrupt its own local helper without naming a project.
      const listed = await (tools.listChats as any).execute({});
      expect(listed.success).toBe(true);
      expect(listed.chats.map((c: any) => c.sessionId)).toEqual(["helper-1"]);

      const status = await (tools.getChatStatus as any).execute({ sessionId: "helper-1" });
      expect(status.success).toBe(true);
      const transcript = await (tools.getChatTranscript as any).execute({ sessionId: "helper-1" });
      expect(transcript.success).toBe(true);
      const sent = await (tools.sendChatMessage as any).execute({ sessionId: "helper-1", text: "Also check stderr." });
      expect(sent.success).toBe(true);
      const interrupted = await (tools.interruptChat as any).execute({ sessionId: "helper-1" });
      expect(interrupted.success).toBe(true);

      // Another scout's chat in the same bots scope is NOT reachable locally.
      const otherStatus = await (tools.getChatStatus as any).execute({ sessionId: "other-scout-chat" });
      expect(otherStatus.success).toBe(false);
      expect(String(otherStatus.error)).toContain("pass project");
    });

    it("routes a project-attached bots-scope scout's plan helper to its attached project primary lane without creating a worktree", async () => {
      const target = {
        machineId: "home-id",
        name: "MacBook",
        isThisMachine: true,
        project: { name: "ADE", origin: "https://github.com/arul28/ADE" },
      };
      const runAction = vi.fn(async (_machine: unknown, req: { domain: string; action: string; args?: Record<string, unknown> }) => {
        if (req.domain === "lane" && req.action === "list") {
          return [
            { id: "lane-primary", name: "main", laneType: "primary" },
            { id: "lane-feature", name: "feature", laneType: "feature" },
          ];
        }
        if (req.domain === "chat" && req.action === "createSession") {
          return { id: "remote-helper-1", laneId: req.args?.laneId, permissionMode: "plan" };
        }
        return {};
      });
      const crossMachine = {
        homeMachine: () => target,
        resolveMachine: vi.fn(async () => target),
        listMachines: vi.fn(async () => ({ state: "ok", projectOrigin: null, machines: [] })),
        runAction,
        listActions: vi.fn(async () => ({ count: 0, actions: [] })),
        peekRoster: () => null,
      };
      const deps = buildDeps({
        hasRuntimeProject: false,
        scoutProject: () => ({ name: "ADE", origin: "https://github.com/arul28/ADE" }),
        defaultLaneId: "bots-primary",
        crossMachine: crossMachine as any,
      });
      const tools = createCtoOperatorTools(deps);

      const spawned = await (tools.spawnChat as any).execute({
        modelId: "openai/gpt-5.6-sol",
        permissionMode: "plan",
        title: "Check repo",
        initialPrompt: "Inspect recent commits.",
      });
      expect(spawned.success).toBe(true);
      expect(deps.createChat).not.toHaveBeenCalled();
      expect(runAction).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ domain: "lane", action: "create" }));
      expect(runAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        domain: "chat",
        action: "createSession",
        args: expect.objectContaining({ laneId: "lane-primary", permissionMode: "plan" }),
      }));
    });

    it("accepts only the two spawn kinds at the schema layer, defaulting to subagent", () => {
      const tools = createCtoOperatorTools(buildDeps());

      const modelId = "openai/gpt-5.6-sol";
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId }).data.spawnKind).toBe("subagent");
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId, spawnKind: "peer" }).success).toBe(true);
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId, spawnKind: "none" }).success).toBe(false);
    });

    it("exposes the complete ADE permission contract at the schema layer", () => {
      const tools = createCtoOperatorTools(buildDeps());

      // The model reads the schema as the contract; values that fail deeper in
      // the stack burn a turn. Keep this in lockstep with AgentChatPermissionMode
      // and the ADE RPC spawnChat action.
      const modelId = "openai/gpt-5.6-sol";
      for (const permissionMode of AGENT_CHAT_PERMISSION_MODE_VALUES) {
        expect((tools.spawnChat as any).inputSchema.safeParse({ modelId, permissionMode }).success).toBe(true);
      }
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId, droidPermissionMode: "auto-high" }).success).toBe(true);
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId, permissionMode: "yolo" }).success).toBe(false);
      expect((tools.spawnChat as any).inputSchema.safeParse({ modelId }).success).toBe(true);
      // ADE never picks the model: the schema requires one.
      expect((tools.spawnChat as any).inputSchema.safeParse({}).success).toBe(false);
    });

    it("persists a requested chat title and returns navigation metadata when spawning chats", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.spawnChat as any).execute({
        title: "Backend follow-up",
        modelId: "openai/gpt-5.6-sol",
        initialPrompt: "Inspect the failing tests.",
        openInUi: true,
      });

      expect(deps.createChat).toHaveBeenCalled();
      expect(deps.resolveExecutionLane).toHaveBeenCalledWith(expect.objectContaining({
        requestedLaneId: undefined,
        purpose: "Backend follow-up",
      }));
      expect(deps.updateChatSession).toHaveBeenCalledWith({
        sessionId: "chat-1",
        title: "Backend follow-up",
      });
      expect(deps.sendChatMessage).toHaveBeenCalledWith({
        sessionId: "chat-1",
        text: "Inspect the failing tests.",
        metadata: { sentBy: { kind: "cto", sessionId: "cto-current" } },
      });
      expect(result).toMatchObject({
        success: true,
        sessionId: "chat-1",
        navigation: {
          surface: "work",
          laneId: "lane-1",
          sessionId: "chat-1",
          href: "/work?laneId=lane-1&sessionId=chat-1",
          label: "Open in Work",
        },
        navigationSuggestions: [{
          surface: "work",
          laneId: "lane-1",
          sessionId: "chat-1",
          href: "/work?laneId=lane-1&sessionId=chat-1",
          label: "Open in Work",
        }],
        requestedTitle: "Backend follow-up",
      });
    });

    it("spawns a chat without title or initial prompt, but never without a model", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      // ADE never picks the model for the CTO.
      const refused = await (tools.spawnChat as any).execute({ openInUi: false });
      expect(refused.success).toBe(false);
      expect(String(refused.error)).toMatch(/Send modelId/);
      expect(deps.createChat).not.toHaveBeenCalled();

      const result = await (tools.spawnChat as any).execute({
        modelId: "openai/gpt-5.6-sol",
        openInUi: false,
      });

      expect(result.success).toBe(true);
      expect(deps.updateChatSession).not.toHaveBeenCalled();
      expect(deps.sendChatMessage).not.toHaveBeenCalled();
      expect(result.requestedTitle).toBeNull();
    });

    it("lists chats with default options", async () => {
      const chatList = [{ id: "chat-1", status: "idle" }];
      const deps = buildDeps({
        listChats: vi.fn().mockResolvedValue(chatList),
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listChats as any).execute({});

      expect(result).toMatchObject({ success: true, count: 1, chats: chatList });
    });

    it("sends a message to a chat session", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.sendChatMessage as any).execute({
        sessionId: "chat-1",
        text: "Hello from CTO",
      });

      expect(deps.sendChatMessage).toHaveBeenCalledWith({
        sessionId: "chat-1",
        text: "Hello from CTO",
        metadata: { sentBy: { kind: "cto", sessionId: "cto-current" } },
      });
      expect(result).toMatchObject({ success: true, sessionId: "chat-1" });
    });

    it("interrupts a chat session", async () => {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.interruptChat as any).execute({
        sessionId: "chat-1",
      });

      expect(deps.interruptChat).toHaveBeenCalledWith({ sessionId: "chat-1" });
      expect(result).toMatchObject({ success: true, sessionId: "chat-1" });
    });

    it("gets chat status and returns not found for missing sessions", async () => {
      const deps = buildDeps({
        getChatStatus: vi.fn().mockResolvedValue(null),
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.getChatStatus as any).execute({
        sessionId: "nonexistent",
      });

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("Chat not found") });
    });

    it("gets chat status successfully", async () => {
      const session = { id: "chat-1", status: "idle" };
      const deps = buildDeps({
        getChatStatus: vi.fn().mockResolvedValue(session),
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.getChatStatus as any).execute({
        sessionId: "chat-1",
      });

      expect(result).toMatchObject({ success: true, session });
    });
  });

  // ── Session lifecycle tools ─────────────────────────────────────

  describe("session lifecycle tools", () => {
    function lifecycleDeps(row: Record<string, unknown> = {}) {
      const sessionService = {
        updateMeta: vi.fn(),
        get: vi.fn(() => ({
          id: "chat-1",
          settledAt: null,
          settleOverride: null,
          snoozedUntil: null,
          snoozedAt: null,
          wokeAt: null,
          wokeReason: null,
          ...row,
        })),
        settleSession: vi.fn(() => true),
        settleSessionReportingAbort: vi.fn(() => ({ found: true, settled: true })),
        unsettleSession: vi.fn(() => true),
        setSettleOverride: vi.fn(() => true),
        snoozeSession: vi.fn(() => true),
        wakeSession: vi.fn(() => true),
        clearWokeMarker: vi.fn(() => true),
      };
      return {
        sessionService,
        deps: buildDeps({
          sessionService: sessionService as any,
          getChatStatus: vi.fn().mockResolvedValue({ ...baseSession }),
        }),
      };
    }

    it("surfaces the wake reason so the CTO can explain why a row resurfaced", async () => {
      const { deps } = lifecycleDeps({
        wokeAt: "2026-07-26T12:00:00.000Z",
        wokeReason: "needs_you",
        snoozedUntil: "2026-07-26T18:00:00.000Z",
        snoozedAt: "2026-07-26T10:00:00.000Z",
      });
      const tools = createCtoOperatorTools(deps);

      await expect((tools.getSessionLifecycle as any).execute({ sessionId: "chat-1" }))
        .resolves.toMatchObject({
          success: true,
          sessionId: "chat-1",
          wokeReason: "needs_you",
          wokeAt: "2026-07-26T12:00:00.000Z",
        });

      const status = await (tools.getChatStatus as any).execute({ sessionId: "chat-1" });
      expect(status.lifecycle).toMatchObject({ wokeReason: "needs_you" });
    });

    it("reports expired snoozes as inactive", async () => {
      const { deps } = lifecycleDeps({ snoozedUntil: "2000-01-01T00:00:00.000Z" });
      const tools = createCtoOperatorTools(deps);
      await expect((tools.getSessionLifecycle as any).execute({ sessionId: "chat-1" }))
        .resolves.toMatchObject({ snoozed: false });
    });

    it("settles, unsettles, and pins settle state", async () => {
      const { deps, sessionService } = lifecycleDeps();
      const tools = createCtoOperatorTools(deps);

      await expect((tools.settleSession as any).execute({
        sessionId: "chat-1",
        outcome: "CI green",
      })).resolves.toMatchObject({ success: true });
      expect(sessionService.settleSessionReportingAbort).toHaveBeenCalledWith("chat-1", {
        outcome: "CI green",
        source: "operator",
      });

      await (tools.unsettleSession as any).execute({ sessionId: "chat-1" });
      expect(sessionService.unsettleSession).toHaveBeenCalledWith("chat-1");

      await (tools.setSessionSettleOverride as any).execute({ sessionId: "chat-1", override: "active" });
      expect(sessionService.setSettleOverride).toHaveBeenCalledWith("chat-1", "active", "operator");
      await (tools.setSessionSettleOverride as any).execute({ sessionId: "chat-1", override: "clear" });
      expect(sessionService.setSettleOverride).toHaveBeenLastCalledWith("chat-1", null, "operator");
    });

    it("snoozes by duration or explicit deadline and rejects neither", async () => {
      const { deps, sessionService } = lifecycleDeps();
      const tools = createCtoOperatorTools(deps);

      await expect((tools.snoozeSession as any).execute({
        sessionId: "chat-1",
        untilIso: "2099-07-26T18:00:00Z",
      })).resolves.toMatchObject({ success: true });
      expect(sessionService.snoozeSession).toHaveBeenCalledWith("chat-1", "2099-07-26T18:00:00.000Z");

      await (tools.snoozeSession as any).execute({ sessionId: "chat-1", durationMinutes: 60 });
      const deadline = String(
        (sessionService.snoozeSession.mock.calls[1] as unknown as unknown[])[1],
      );
      expect(Date.parse(deadline)).toBeGreaterThan(Date.now());

      await expect((tools.snoozeSession as any).execute({ sessionId: "chat-1" }))
        .resolves.toMatchObject({ success: false });
      await expect((tools.snoozeSession as any).execute({
        sessionId: "chat-1",
        untilIso: "tomorrow",
      })).resolves.toMatchObject({ success: false });
      // A past deadline parses but would be a silent no-op: snoozed is
      // `snoozedUntil > now`, so the row would stay visible while the tool
      // reported success.
      await expect((tools.snoozeSession as any).execute({
        sessionId: "chat-1",
        untilIso: "2020-01-01T00:00:00Z",
      })).resolves.toMatchObject({ success: false, error: expect.stringMatching(/future/) });
      expect(sessionService.snoozeSession).toHaveBeenCalledTimes(2);
    });

  });

  // ── Lane tools ──────────────────────────────────────────────────

  describe("lane tools", () => {
    it("lists lanes", async () => {
      const lane = { id: "lane-1", name: "primary", status: "active" };
      const deps = buildDeps({
        laneService: {
          list: vi.fn().mockResolvedValue([lane]),
          create: vi.fn(),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listLanes as any).execute({ includeArchived: false });

      expect(result).toMatchObject({ success: true, count: 1 });
      expect(result.lanes[0]).toMatchObject({ id: "lane-1", name: "primary" });
    });

    it("inspects a lane by ID and returns not found for missing lanes", async () => {
      const deps = buildDeps({
        laneService: {
          list: vi.fn().mockResolvedValue([]),
          create: vi.fn(),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.inspectLane as any).execute({ laneId: "nonexistent" });

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("Lane not found") });
    });

    it("inspects a lane successfully", async () => {
      const lane = { id: "lane-1", name: "primary", branchRef: "refs/heads/primary" };
      const deps = buildDeps({
        laneService: {
          list: vi.fn().mockResolvedValue([lane]),
          create: vi.fn(),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.inspectLane as any).execute({ laneId: "lane-1" });

      expect(result).toMatchObject({ success: true, lane });
    });

    it("returns lane navigation suggestions for operator-created ADE objects", async () => {
      const lane = { id: "lane-2", name: "ops", branchRef: "refs/heads/ops" };
      const deps = buildDeps({
        laneService: {
          list: vi.fn().mockResolvedValue([lane]),
          create: vi.fn().mockResolvedValue(lane),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const createdLane = await (tools.createLane as any).execute({
        name: "ops",
      });

      expect(createdLane).toMatchObject({
        success: true,
        navigation: {
          surface: "lanes",
          laneId: "lane-2",
          sessionId: null,
          href: "/lanes?laneId=lane-2",
          label: "Open lane",
        },
      });
    });

    it("handles lane creation errors gracefully", async () => {
      const deps = buildDeps({
        laneService: {
          list: vi.fn().mockResolvedValue([]),
          create: vi.fn().mockRejectedValue(new Error("Branch conflict")),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.createLane as any).execute({ name: "conflict-lane" });

      expect(result).toMatchObject({ success: false, error: "Branch conflict" });
    });
  });

  // ── PR tools ────────────────────────────────────────────────────

  describe("PR tools", () => {
    it("lists pull requests", async () => {
      const prs = [{ id: "pr-1", title: "Fix bug" }];
      const deps = buildDeps({
        prService: {
          refresh: vi.fn().mockResolvedValue(prs),
          listAll: vi.fn().mockReturnValue(prs),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listPullRequests as any).execute({ refresh: true });

      expect(result).toMatchObject({ success: true, count: 1, prs });
    });

    it("returns error when prService is null", async () => {
      const deps = buildDeps({ prService: null });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listPullRequests as any).execute({});

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("PR service") });
    });

    it("comments on a pull request", async () => {
      const comment = { id: "comment-1", body: "LGTM" };
      const deps = buildDeps({
        prService: {
          addComment: vi.fn().mockResolvedValue(comment),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.commentOnPullRequest as any).execute({
        prId: "pr-1",
        body: "LGTM",
      });

      expect(result).toMatchObject({ success: true, comment });
    });

    it("updates pull request title", async () => {
      const deps = buildDeps({
        prService: {
          updateTitle: vi.fn().mockResolvedValue(undefined),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.updatePullRequestTitle as any).execute({
        prId: "pr-1",
        title: "New title",
      });

      expect(result).toMatchObject({ success: true, prId: "pr-1", title: "New title" });
    });

    it("updates pull request body", async () => {
      const deps = buildDeps({
        prService: {
          updateDescription: vi.fn().mockResolvedValue(undefined),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.updatePullRequestBody as any).execute({
        prId: "pr-1",
        body: "New description",
      });

      expect(result).toMatchObject({ success: true, prId: "pr-1" });
    });

  });

  // ── Linear issue tools ──────────────────────────────────────────

  describe("Linear issue tools", () => {
    it("comments on a Linear issue", async () => {
      const comment = { id: "comment-1" };
      const deps = buildDeps({
        issueTracker: {
          createComment: vi.fn().mockResolvedValue(comment),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.commentOnLinearIssue as any).execute({
        issueId: "issue-1",
        body: "Working on it.",
      });

      expect(result).toMatchObject({ success: true, comment });
    });

    it("returns error when issue tracker is not available for commenting", async () => {
      const deps = buildDeps({ issueTracker: null });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.commentOnLinearIssue as any).execute({
        issueId: "issue-1",
        body: "test",
      });

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("issue tracker") });
    });

    it("updates a Linear issue state by stateId", async () => {
      const deps = buildDeps({
        issueTracker: {
          updateIssueState: vi.fn().mockResolvedValue(undefined),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.updateLinearIssueState as any).execute({
        issueId: "issue-1",
        stateId: "state-done",
      });

      expect(result).toMatchObject({ success: true, issueId: "issue-1", stateId: "state-done" });
    });

    it("returns error when neither stateId nor stateName is provided", async () => {
      const deps = buildDeps({
        issueTracker: {} as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.updateLinearIssueState as any).execute({
        issueId: "issue-1",
      });

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("Provide either stateId or stateName") });
    });
  });

  // ── File workspace tools ────────────────────────────────────────

  describe("file workspace tools", () => {
    it("lists file workspaces", async () => {
      const workspaces = [{ id: "ws-1", laneId: "lane-1" }];
      const deps = buildDeps({
        fileService: {
          listWorkspaces: vi.fn().mockReturnValue(workspaces),
        } as any,
      });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listFileWorkspaces as any).execute({});

      expect(result).toMatchObject({ success: true, count: 1, workspaces });
    });

    it("returns error when fileService is null", async () => {
      const deps = buildDeps({ fileService: null });
      const tools = createCtoOperatorTools(deps);

      const result = await (tools.listFileWorkspaces as any).execute({});

      expect(result).toMatchObject({ success: false, error: expect.stringContaining("File service") });
    });
  });

  // ── searchCodebase tool ─────────────────────────────────────────
  describe("searchCodebase tool (execFileSync-backed rg)", () => {
    beforeEach(() => {
      execFileSyncMock.mockReset();
    });

    function getTool() {
      const deps = buildDeps();
      const tools = createCtoOperatorTools(deps);
      const tool = tools.searchCodebase as any;
      expect(tool, "searchCodebase tool must be registered").toBeTruthy();
      return tool;
    }

    it("invokes execFileSync('rg', argv, opts) with the expected argv order and cwd", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();

      await tool.execute({
        pattern: "spawnChat",
        fileGlob: "services/**/*.ts",
        maxResults: 3,
        contextLines: 2,
      });

      expect(execFileSyncMock).toHaveBeenCalledTimes(1);
      const [cmd, argv, opts] = execFileSyncMock.mock.calls[0];
      expect(cmd, "command must be rg, not a shell string").toBe("rg");
      expect(Array.isArray(argv), "argv must be an array (execFileSync form, not shell)").toBe(true);
      expect(argv).toEqual([
        "--no-heading",
        "--line-number",
        "--max-count=3",
        "--context=2",
        "--glob",
        "services/**/*.ts",
        "--",
        "spawnChat",
        ".",
      ]);
      const optsRec = opts as Record<string, unknown>;
      expect(optsRec.encoding).toBe("utf8");
      expect(optsRec.maxBuffer).toBe(512 * 1024);
      expect(optsRec.timeout).toBe(10_000);
      expect(typeof optsRec.cwd, "cwd must be a string path to ADE root").toBe("string");
      expect((optsRec.cwd as string).length, "cwd path must be non-empty").toBeGreaterThan(0);
    });

    it("defaults fileGlob to '*.ts' when not provided (executor-level fallback)", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();

      await tool.execute({ pattern: "foo", contextLines: 2 });

      const argv = execFileSyncMock.mock.calls[0][1] as string[];
      const globIdx = argv.indexOf("--glob");
      expect(globIdx, "--glob must appear").toBeGreaterThanOrEqual(0);
      expect(argv[globIdx + 1]).toBe("*.ts");
    });

    it("empty/whitespace fileGlob falls back to '*.ts'", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();

      await tool.execute({ pattern: "foo", fileGlob: "   ", contextLines: 2 });

      const argv = execFileSyncMock.mock.calls[0][1] as string[];
      const globIdx = argv.indexOf("--glob");
      expect(argv[globIdx + 1]).toBe("*.ts");
    });

    it("dedupes output lines by filename so duplicate-file matches do not exhaust maxResults", async () => {
      // Same file a.ts has 3 matches, then b.ts has 1, then c.ts has 1.
      // With maxResults=2 we should still include a.ts + b.ts (2 unique files) but NOT c.ts.
      const rgOutput = [
        "a.ts:10:first",
        "a.ts:20:second",
        "a.ts:30:third",
        "b.ts:5:first",
        "c.ts:1:first",
      ].join("\n");
      execFileSyncMock.mockReturnValue(rgOutput);
      const tool = getTool();

      const result = await tool.execute({
        pattern: "xyz",
        maxResults: 2,
        contextLines: 0,
      });

      expect(result.success).toBe(true);
      // Output must contain a.ts and b.ts content but NOT c.ts (dedup stops before adding c.ts).
      expect(result.output).toContain("a.ts:10:first");
      expect(result.output).toContain("a.ts:20:second");
      expect(result.output).toContain("a.ts:30:third");
      expect(result.output).toContain("b.ts:5:first");
      expect(result.output, "maxResults=2 should cut c.ts out").not.toContain("c.ts:1:first");
      expect(result.truncated, "hitting maxResults must mark result truncated").toBe(true);
    });

    it("marks truncated=true when unique-file count reaches maxResults", async () => {
      const rgOutput = ["a.ts:1:m", "b.ts:1:m", "c.ts:1:m"].join("\n");
      execFileSyncMock.mockReturnValue(rgOutput);
      const tool = getTool();

      const result = await tool.execute({
        pattern: "m",
        maxResults: 3,
        contextLines: 0,
      });

      expect(result.success).toBe(true);
      expect(result.truncated).toBe(true);
    });

    it("marks truncated=true when output exceeds 200 lines", async () => {
      // 210 matches from distinct files so no dedup cap trips before the 200-line cap.
      const lines: string[] = [];
      for (let i = 0; i < 210; i += 1) {
        lines.push(`file${i}.ts:1:match`);
      }
      execFileSyncMock.mockReturnValue(lines.join("\n"));
      const tool = getTool();

      const result = await tool.execute({
        pattern: "match",
        maxResults: 30,
        contextLines: 0,
      });

      expect(result.success).toBe(true);
      expect(result.truncated, "output over 200 lines must be truncated").toBe(true);
      expect(result.output.split("\n").length).toBeLessThanOrEqual(200);
    });

    it("returns success with matchCount=0 and empty output when rg exits with status 1 (no matches)", async () => {
      const err: any = new Error("rg exit 1");
      err.status = 1;
      execFileSyncMock.mockImplementation(() => {
        throw err;
      });
      const tool = getTool();

      const result = await tool.execute({ pattern: "never-matches", contextLines: 0 });

      expect(result).toMatchObject({
        success: true,
        matchCount: 0,
        truncated: false,
      });
      expect(typeof result.output).toBe("string");
    });

    it("returns success=false with error message for non-1 execution failures", async () => {
      const err: any = new Error("boom");
      err.status = 2;
      execFileSyncMock.mockImplementation(() => {
        throw err;
      });
      const tool = getTool();

      const result = await tool.execute({ pattern: "[bad-regex", contextLines: 0 });

      expect(result.success).toBe(false);
      expect(typeof result.error).toBe("string");
      expect(result.error.length, "error message must not be empty").toBeGreaterThan(0);
    });

    it("truncates pattern to 500 chars before passing to argv", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();
      const longPattern = "x".repeat(700);

      await tool.execute({ pattern: longPattern, contextLines: 0 });

      const argv = execFileSyncMock.mock.calls[0][1] as string[];
      // The pattern sits at the position right after "--" separator.
      const sep = argv.indexOf("--");
      expect(sep, "-- separator must be present").toBeGreaterThan(0);
      const sentPattern = argv[sep + 1];
      expect(sentPattern.length, "pattern must be capped at 500 chars").toBe(500);
      expect(sentPattern).toBe("x".repeat(500));
    });

    it("truncates fileGlob to 200 chars before passing to argv", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();
      const longGlob = "*".repeat(300);

      await tool.execute({ pattern: "p", fileGlob: longGlob, contextLines: 0 });

      const argv = execFileSyncMock.mock.calls[0][1] as string[];
      const globIdx = argv.indexOf("--glob");
      expect(globIdx).toBeGreaterThanOrEqual(0);
      const sentGlob = argv[globIdx + 1];
      expect(sentGlob.length, "fileGlob must be capped at 200 chars").toBe(200);
      expect(sentGlob).toBe("*".repeat(200));
    });

    it("passes dangerous shell characters through argv verbatim (execFileSync avoids shell injection)", async () => {
      execFileSyncMock.mockReturnValue("");
      const tool = getTool();
      const evil = "foo; rm -rf / && echo pwned `whoami` $(id)";

      await tool.execute({ pattern: evil, contextLines: 0 });

      const [cmd, argv] = execFileSyncMock.mock.calls[0];
      expect(cmd, "must call rg directly, not through a shell").toBe("rg");
      expect(Array.isArray(argv), "argv must be an array (no shell string)").toBe(true);
      const sep = (argv as string[]).indexOf("--");
      const sentPattern = (argv as string[])[sep + 1];
      expect(sentPattern, "dangerous chars must be passed through as a literal argv element").toBe(evil);
      // Make sure no arg was concatenated into a shell string.
      for (const a of argv as string[]) {
        expect(typeof a).toBe("string");
      }
    });
  });

  // A project-wide listScheduledWork returned every field of every job with
  // full prompts — one real call came back at 50 KB and tipped a live CTO
  // thread into provider auto-compaction.
  describe("listScheduledWork result size", () => {
    const makeItem = (index: number) => ({
      id: `sched-${index}`,
      sessionId: `chat-${index}`,
      kind: "cron" as const,
      status: "scheduled" as const,
      title: `Job ${index}`,
      prompt: `Job ${index}: ${"x".repeat(4000)}`,
      reason: "y".repeat(500),
      outcomeSummary: "z".repeat(2000),
      cron: "0 9 * * *",
      nextRunAt: "2026-09-17T09:00:00.000Z",
      createdAt: "2026-09-01T09:00:00.000Z",
      durable: true,
      cancellable: true,
    });

    const listTool = (items: unknown[]) => createCtoOperatorTools(buildDeps({
      scheduledWorkService: {
        create: vi.fn(),
        list: vi.fn().mockResolvedValue(items),
        getState: vi.fn(),
        cancel: vi.fn(),
        setPaused: vi.fn(),
      },
    } as Partial<CtoOperatorToolDeps>)).listScheduledWork!;

    it("truncates prompts and drops the bulky fields", async () => {
      const result = await listTool([makeItem(1)]).execute({ includeTerminal: true } as never) as {
        success: boolean;
        count: number;
        truncated: boolean;
        result: Array<Record<string, unknown>>;
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(1);
      expect(result.truncated).toBe(false);
      const row = result.result[0]!;
      expect(row.id).toBe("sched-1");
      expect(row.sessionId).toBe("chat-1");
      expect(row.kind).toBe("cron");
      expect(row.status).toBe("scheduled");
      expect(row.cron).toBe("0 9 * * *");
      expect(row.nextRunAt).toBe("2026-09-17T09:00:00.000Z");
      expect(String(row.prompt).length).toBeLessThanOrEqual(120);
      expect(String(row.prompt).startsWith("Job 1:")).toBe(true);
      expect(row).not.toHaveProperty("reason");
      expect(row).not.toHaveProperty("outcomeSummary");
      expect(JSON.stringify(result).length).toBeLessThan(1_000);
    });

    // The compact record spreads its optional fields in conditionally. If any of
    // them ever leaked as an explicit `undefined`, the key would still show up
    // in the model's view of the job and read as a field it should reason about.
    it("emits only the populated keys for a minimal record", async () => {
      const result = await listTool([{
        id: "sched-min",
        sessionId: "chat-min",
        kind: "wakeup" as const,
        status: "scheduled" as const,
        title: "Minimal job",
        prompt: "wake up",
        createdAt: "2026-09-01T09:00:00.000Z",
        durable: true,
        cancellable: true,
      }]).execute({ includeTerminal: true } as never) as {
        result: Array<Record<string, unknown>>;
      };

      expect(result.result[0]).toEqual({
        id: "sched-min",
        sessionId: "chat-min",
        kind: "wakeup",
        status: "scheduled",
        prompt: "wake up",
      });
      expect(Object.keys(result.result[0]!)).toEqual([
        "id",
        "sessionId",
        "kind",
        "status",
        "prompt",
      ]);
    });

    // The row type promises a `prompt`, but these rows arrive over the runtime
    // RPC and the type is a promise about the sender, not about the bytes. A
    // row from an older brain without one threw and took the whole listing down.
    it("survives a row that arrived without a prompt at all", async () => {
      const result = await listTool([{
        id: "sched-old",
        sessionId: "chat-old",
        kind: "wakeup" as const,
        status: "scheduled" as const,
        title: "From an older brain",
        createdAt: "2026-09-01T09:00:00.000Z",
        durable: true,
        cancellable: true,
      }]).execute({ includeTerminal: true } as never) as {
        success: boolean;
        result: Array<Record<string, unknown>>;
      };

      expect(result.success).toBe(true);
      expect(result.result[0]).not.toHaveProperty("prompt");
      expect(result.result[0]!.id).toBe("sched-old");
    });

    it("caps the list at 50 items and says so", async () => {
      const result = await listTool(
        Array.from({ length: 200 }, (_unused, index) => makeItem(index)),
      ).execute({ includeTerminal: true } as never) as {
        count: number;
        truncated: boolean;
        result: unknown[];
      };

      expect(result.count).toBe(200);
      expect(result.result).toHaveLength(50);
      expect(result.truncated).toBe(true);
      // 200 uncapped rows with full prompts is the ~50 KB blob that caused the
      // compaction; the capped answer has to stay small enough to be harmless.
      expect(JSON.stringify(result).length).toBeLessThan(16_000);
    });

    it("reports a service failure as a recoverable tool error", async () => {
      const tools = createCtoOperatorTools(buildDeps({
        scheduledWorkService: {
          create: vi.fn(),
          list: vi.fn().mockRejectedValue(new Error("scheduler offline")),
          getState: vi.fn(),
          cancel: vi.fn(),
          setPaused: vi.fn(),
        },
      } as Partial<CtoOperatorToolDeps>));
      const result = await tools.listScheduledWork!.execute({} as never) as {
        success: boolean;
        error: string;
      };
      expect(result.success).toBe(false);
      expect(result.error).toContain("scheduler offline");
    });
  });

  it("routes generic machine actions by owner, confirms simulate, and refuses secret results", async () => {
    const home = { machineId: "home-id", name: "Home", isThisMachine: true };
    const studio = { machineId: "studio-id", name: "Studio", isThisMachine: false };
    const runAction = vi.fn(async () => ({ lanes: [] }));
    const requestApproval = vi.fn(async () => ({ approved: false, reason: "Not yet" }));
    const crossMachine = {
      homeMachine: () => home,
      resolveMachine: vi.fn(async (query: string) => query === "Studio" ? studio : home),
      listMachines: vi.fn(async () => ({ state: "ok", projectOrigin: null, machines: [] })),
      runAction,
      listActions: vi.fn(async () => ({ count: 0, actions: [] })),
      peekRoster: () => null,
    };
    const tools = createCtoOperatorTools(buildDeps({
      crossMachine: crossMachine as any,
      requestApproval,
    }));

    const onHome = await tools.runMachineAction!.execute({ domain: "lane", action: "list" } as never) as any;
    const onStudio = await tools.runMachineAction!.execute({
      machine: "Studio",
      domain: "lane",
      action: "list",
    } as never) as any;
    const secret = await tools.runMachineAction!.execute({
      domain: "account_vault",
      action: "get",
    } as never) as any;
    const simulated = await tools.runMachineAction!.execute({
      machine: "Studio",
      domain: "automation_planner",
      action: "simulate",
      purpose: "try the new automation",
    } as never) as any;

    expect(onHome).toMatchObject({ success: true, machineId: "home-id", isThisMachine: true, readOnly: true });
    expect(onStudio).toMatchObject({ success: true, machineId: "studio-id", isThisMachine: false, readOnly: true });
    expect(secret).toMatchObject({ success: false });
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(simulated).toMatchObject({ success: false, error: "Declined by the user: Not yet" });
  });

  it("gates runMachineAction directly from ADE_ACTION_ACCESS, fails closed on writes/unknown, and asks for sensitive personal reads", async () => {
    const home = { machineId: "home-id", name: "MacBook", isThisMachine: true };
    const win = { machineId: "win-id", name: "windows", isThisMachine: false };
    const runAction = vi.fn(async () => ({ ok: true }));
    const requestApproval = vi.fn(async () => ({ approved: true }));
    const crossMachine = {
      homeMachine: () => home,
      resolveMachine: vi.fn(async (query: string) => query === "windows" ? win : home),
      listMachines: vi.fn(async () => ({ state: "ok", projectOrigin: null, machines: [] })),
      runAction,
      listActions: vi.fn(async () => ({ count: 0, actions: [] })),
      peekRoster: () => null,
    };
    const tools = createCtoOperatorTools(buildDeps({
      crossMachine: crossMachine as any,
      requestApproval,
    }));

    // Declared reads without a read-verb prefix run straight away with no approval card.
    const agStatus = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "ai",
      action: "antigravitySignInStatus",
    } as never) as any;
    const cliStatus = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "ai",
      action: "cliLoginStatus",
    } as never) as any;
    expect(agStatus).toMatchObject({ success: true, readOnly: true });
    expect(cliStatus).toMatchObject({ success: true, readOnly: true });
    expect(requestApproval).not.toHaveBeenCalled();

    // Declared writes whose names start with a read verb still require approval.
    const portLease = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "lane",
      action: "portGetLease",
    } as never) as any;
    const webhookList = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "automations",
      action: "webhookList",
    } as never) as any;
    const unknownAction = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "future_domain",
      action: "getSomethingNew",
    } as never) as any;
    expect(portLease).toMatchObject({ success: false, error: expect.stringContaining("changes something") });
    expect(webhookList).toMatchObject({ success: false, error: expect.stringContaining("changes something") });
    expect(unknownAction).toMatchObject({ success: false, error: expect.stringContaining("changes something") });

    // Sensitive personal-data reads still ask with "Access on <machine>" and report readOnly: true.
    const textsMissingPurpose = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "messages",
      action: "recent",
    } as never) as any;
    expect(textsMissingPurpose).toMatchObject({ success: false, error: expect.stringContaining("personal data") });

    const textsApproved = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "messages",
      action: "recent",
      purpose: "check for the verification code",
    } as never) as any;
    expect(textsApproved).toMatchObject({ success: true, readOnly: true });
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({
      title: "Access on windows",
    }));

    // Cloud and Cloud iPhone self-approved actions delegate to their own approval
    // gate on the home machine with callerChatSessionId — no double confirmDestructive card.
    requestApproval.mockClear();
    runAction.mockClear();
    const cloudWake = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "cloud",
      action: "wake",
      args: { machine: "inst_1" },
    } as never) as any;
    const phoneStart = await tools.runMachineAction!.execute({
      domain: "cloud_phone",
      action: "start",
      args: { device: "iphone" },
    } as never) as any;
    expect(cloudWake).toMatchObject({ success: true, isThisMachine: true });
    expect(phoneStart).toMatchObject({ success: true, isThisMachine: true });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(runAction).toHaveBeenNthCalledWith(1, home, expect.objectContaining({
      domain: "cloud",
      action: "wake",
      callerChatSessionId: "cto-current",
    }));
    expect(runAction).toHaveBeenNthCalledWith(2, home, expect.objectContaining({
      domain: "cloud_phone",
      action: "start",
      callerChatSessionId: "cto-current",
    }));

    // Machine-local cloud actions (`cloud.clear_caches`, `cloud_phone.installApp`) on a remote machine
    // stay on the selected remote machine so they read its files/caches, and confirm once at home.
    requestApproval.mockClear();
    runAction.mockClear();
    const remoteCaches = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "cloud",
      action: "clear_caches",
      purpose: "free disk space on windows",
    } as never) as any;
    const remoteInstall = await tools.runMachineAction!.execute({
      machine: "windows",
      domain: "cloud_phone",
      action: "installApp",
      args: { appPath: "/tmp/App.app" },
      purpose: "install the iOS Simulator build from windows",
    } as never) as any;
    expect(remoteCaches).toMatchObject({ success: true, isThisMachine: false });
    expect(remoteInstall).toMatchObject({ success: true, isThisMachine: false });
    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(runAction).toHaveBeenNthCalledWith(1, expect.objectContaining({ isThisMachine: false }), expect.objectContaining({ domain: "cloud", action: "clear_caches" }));
    expect(runAction).toHaveBeenNthCalledWith(2, expect.objectContaining({ isThisMachine: false }), expect.objectContaining({ domain: "cloud_phone", action: "installApp", args: { appPath: "/tmp/App.app" } }));
  });

  it("answers a usage summary by default and the full breakdowns only when asked", async () => {
    // The owner's 2026-10-24 run: the whole snapshot is about 1 MB, more than
    // an agent can read, and the daily breakdowns are nearly all of it. The
    // CTO needs the windows, the accounts and the spend; the rest is opt-in.
    const snapshot = {
      windows: [{ provider: "claude", usedPercent: 40 }],
      accounts: [{ instanceId: "claude" }],
      pacing: { state: "ok" },
      costs: [{
        provider: "claude",
        last30dCostUsd: 120.5,
        todayCostUsd: 3.25,
        tokenBreakdown: {
          "claude-opus-4": { costUsd: 100.4 },
          "claude-sonnet-4": { costUsd: 20.1 },
        },
        dailyTokenBreakdownByPreset: { week: { claude: { "claude-opus-4": { costUsd: 100.4 } } } },
      }],
      adeCosts: [{
        provider: "codex",
        last30dCostUsd: 9,
        todayCostUsd: 1,
        tokenBreakdown: { "gpt-5": { costUsd: 9 } },
        dailyTokenBreakdownByPreset: { week: { codex: { "gpt-5": { costUsd: 9 } } } },
      }],
      extraUsage: [],
      lastPolledAt: "2026-10-25T00:00:00.000Z",
      errors: [],
    };
    const usageService = { getUsageSnapshot: vi.fn().mockResolvedValue(snapshot) };
    const tools = createCtoOperatorTools(buildDeps({ usageService } as never));

    const summary = await (tools.getUsageSnapshot as any).execute({ detail: "summary" });
    expect(summary).toMatchObject({ success: true });
    expect(summary.result).toMatchObject({
      detail: "summary",
      accounts: snapshot.accounts,
      costs: [{
        provider: "claude",
        last30dCostUsd: 120.5,
        todayCostUsd: 3.25,
        topModels30d: [
          { model: "claude-opus-4", costUsd: 100.4 },
          { model: "claude-sonnet-4", costUsd: 20.1 },
        ],
      }],
      adeCosts: [{ provider: "codex", last30dCostUsd: 9 }],
    });
    // The breakdowns are what made the answer unreadable; they are opt-in.
    expect(summary.result.costs[0].dailyTokenBreakdownByPreset).toBeUndefined();
    expect(summary.result.costs[0].tokenBreakdown).toBeUndefined();
    expect(summary.result.adeCosts[0].dailyTokenBreakdownByPreset).toBeUndefined();

    const full = await (tools.getUsageSnapshot as any).execute({ detail: "full" });
    expect(full.result).toBe(snapshot);
  });
});
