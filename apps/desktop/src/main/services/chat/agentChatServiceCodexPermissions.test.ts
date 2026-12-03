import {
  AgentChatEventEnvelope,
  createAgentChatService,
  createService,
  mapPermissionToClaude,
  mapPermissionToCodex,
  mockState,
  path,
  readPersistedChatState,
  tmpRoot,
  waitFor,
} from "./agentChatService.testHarness";
import { describe, expect, it, test, vi } from "vitest";

describe("createAgentChatService", () => {
  describe("permission ceiling for agents", () => {
    it.each([
      ["full-auto", "claude", undefined, "full-auto"],
      ["full-auto", "codex", undefined, "full-auto"],
      ["full-auto", "claude", "plan", "plan"],
      ["full-auto", "codex", "default", "default"],
      ["auto", "claude", undefined, "auto"],
      ["auto", "codex", undefined, "auto"],
      ["auto", "codex", "full-auto", "auto"],
      ["edit", "claude", "auto", "edit"],
    ] as const)("resolves a %s parent's %s subagent with child choice %s", async (parentMode, provider, permissionMode, expectedMode) => {
      const mapping = await vi.importActual<typeof import("./permissionMapping")>("./permissionMapping");
      const previousClaudeMapping = vi.mocked(mapPermissionToClaude).getMockImplementation()!;
      const previousCodexMapping = vi.mocked(mapPermissionToCodex).getMockImplementation()!;
      try {
        vi.mocked(mapPermissionToClaude).mockImplementation(mapping.mapPermissionToClaude);
        vi.mocked(mapPermissionToCodex).mockImplementation(mapping.mapPermissionToCodex);
        const { service } = createService();
        const parent = await service.createSession({
          laneId: "lane-1", provider: "claude", model: "sonnet", permissionMode: parentMode,
        });
        const child = await service.createSession({
          laneId: "lane-1", provider, model: provider === "codex" ? "gpt-5.5" : "sonnet",
          orchestrationParentSessionId: parent.id, spawnKind: "subagent", permissionMode,
          runtimeActor: { kind: "agent", chatSessionId: parent.id },
        });
        if (provider === "codex") {
          expect(child.codexSandbox).toBe(expectedMode === "full-auto" ? "danger-full-access" : "workspace-write");
          expect(child.codexApprovalPolicy).toBe({ "full-auto": "never", auto: "auto-review" }[expectedMode as string] ?? "on-request");
        } else {
          expect(child.claudePermissionMode)
            .toBe({ "full-auto": "bypassPermissions", auto: "auto", edit: "acceptEdits" }[expectedMode as string] ?? "default");
          expect(child.interactionMode).toBe(expectedMode === "plan" ? "plan" : "default");
        }
        expect(readPersistedChatState(child.id).permissionMode).toBe(expectedMode);
      } finally {
        vi.mocked(mapPermissionToClaude).mockImplementation(previousClaudeMapping);
        vi.mocked(mapPermissionToCodex).mockImplementation(previousCodexMapping);
      }
    });

    it.each([
      ["full-auto", "bypassPermissions", "danger-full-access", "never"],
      ["ask", "default", "workspace-write", "on-request"],
    ] as const)("caps a child of a tracked CLI caller at the level that CLI launched with (%s)", async (
      _level, launchedClaudeMode, expectedSandbox, expectedApproval,
    ) => {
      const { service, sessionService } = createService();
      const defaultGet = sessionService.get.getMockImplementation()!;
      sessionService.get.mockImplementation((sessionId: string) => (sessionId === "cli-tracked-1"
        ? {
          id: sessionId,
          laneId: "lane-1",
          tracked: true,
          toolType: "claude",
          resumeMetadata: { provider: "claude", launch: { claudePermissionMode: launchedClaudeMode } },
        }
        : defaultGet(sessionId)) as any);

      const child = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        codexSandbox: "danger-full-access",
        codexApprovalPolicy: "never",
        runtimeActor: { kind: "agent", chatSessionId: "cli-tracked-1" },
      });
      expect(child.codexSandbox).toBe(expectedSandbox);
      expect(child.codexApprovalPolicy).toBe(expectedApproval);
      expect(sessionService.get).toHaveBeenCalledWith("cli-tracked-1");
      // The level this brain hands another machine for a child the CLI starts
      // there (`machines.call` caller) is the same one, not unknown (`ask`).
      expect(service.permissionLevelOf("cli-tracked-1")).toBe(_level);
    });

    it("caps what an agent can start or raise at its own level, and leaves a person free", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const parent = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        claudePermissionMode: "default",
      });
      const defaultsBefore = service.getLaunchDefaults();
      expect(defaultsBefore?.provider).toBe("claude");
      const actor = { kind: "agent" as const, chatSessionId: parent.id };

      const child = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        codexSandbox: "danger-full-access",
        codexApprovalPolicy: "never",
        runtimeActor: actor,
      });
      // Unparented, yet capped at the calling agent's own level (ask), in Codex's vocabulary.
      expect(child.codexSandbox).toBe("workspace-write");
      expect(child.codexApprovalPolicy).toBe("on-request");
      await vi.waitFor(() => expect(events.some((event) =>
        event.sessionId === child.id
        && event.event.type === "system_notice"
        && /capped/i.test(event.event.message),
      )).toBe(true));
      // An agent's launch never moves the machine's defaults.
      expect(service.getLaunchDefaults()).toEqual(defaultsBefore);

      // Every route to more access is refused for the agent: the native
      // fields and a model switch onto an open provider.
      await expect(service.updateSession({
        sessionId: child.id,
        codexSandbox: "danger-full-access",
        codexApprovalPolicy: "never",
        runtimeActor: actor,
      })).rejects.toThrow(/more access/i);
      await expect(service.updateSession({
        sessionId: child.id,
        modelId: "anthropic/claude-opus-5",
        claudePermissionMode: "bypassPermissions",
        runtimeActor: actor,
      })).rejects.toThrow(/more access/i);
      // Nor can the agent raise its own chat.
      await expect(service.updateSession({ sessionId: parent.id, claudePermissionMode: "bypassPermissions", runtimeActor: actor }))
        .rejects.toThrow(/more access/i);

      // A person is not capped.
      const raised = await service.updateSession({
        sessionId: child.id,
        codexSandbox: "danger-full-access",
        codexApprovalPolicy: "never",
      });
      expect(raised.codexSandbox).toBe("danger-full-access");
      expect(raised.codexApprovalPolicy).toBe("never");

      // Nor can the agent queue, as a fallback step, a model switch it could
      // not make itself on that chat now.
      expect(() => service.setFallbackChain({
        sessionId: child.id,
        chain: { steps: [{ modelId: "openai/gpt-5.4" }], end: "wait" },
        runtimeActor: actor,
      })).toThrow(/more access/i);
      expect(service.getFallbackChain({ sessionId: child.id }).fallbackChain).toBeNull();
    });

    it("never raises a chat past its current level on a provider switch that names no level", async () => {
      const { service } = createService();
      const chat = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        codexSandbox: "danger-full-access",
        codexApprovalPolicy: "never",
      });
      // The picker moves the chat to Claude with Claude's own control: Ask.
      await service.updateSession({ sessionId: chat.id, modelId: "anthropic/claude-sonnet-5", claudePermissionMode: "default" });

      // The fallback chain moves it back with no permission fields at all.
      const back = await service.updateSession({ sessionId: chat.id, modelId: "openai/gpt-5.5" });

      expect(back.provider).toBe("codex");
      expect(back.codexSandbox).toBe("workspace-write");
      expect(back.codexApprovalPolicy).toBe("on-request");
    });

    // Devin reads its mode from its own field, then the ACP value, then the
    // generic word (where `default` is Code, which edits). The ceiling must
    // judge the mode Devin will run, by every route an agent has.
    it.each([
      { route: "update", request: { acpPermissionMode: "yolo" } },
      { route: "update", request: { devinPermissionMode: "bypass" } },
      { route: "update", request: { permissionMode: "edit" } },
      { route: "create", request: { permissionMode: "default" } },
      { route: "create", request: { acpPermissionMode: "yolo" } },
    ] as const)("holds an Ask agent to Ask on a Devin chat $route with $request", async ({ route, request }) => {
      const { service } = createService();
      const parent = await service.createSession({
        laneId: "lane-1", provider: "claude", model: "sonnet", claudePermissionMode: "default",
      });
      const actor = { kind: "agent" as const, chatSessionId: parent.id };
      const devin = { laneId: "lane-1", provider: "devin" as const, model: "adaptive", modelId: "devin/adaptive" };
      if (route === "update") {
        const chat = await service.createSession({ ...devin, devinPermissionMode: "plan" });
        await expect(service.updateSession({ sessionId: chat.id, ...request, runtimeActor: actor }))
          .rejects.toThrow(/more access/i);
      } else {
        const chat = await service.createSession({ ...devin, ...request, runtimeActor: actor });
        expect(chat.devinPermissionMode).toBe("ask");
      }
    });

    // The word replaces the mode an ACP chat last opened with, so the ceiling
    // must judge the word, not that mode.
    it.each(["auto", "full-auto"] as const)("refuses an Ask agent that raises a planning Grok chat to %s", async (permissionMode) => {
      const { service } = createService();
      const parent = await service.createSession({
        laneId: "lane-1", provider: "claude", model: "sonnet", claudePermissionMode: "default",
      });
      const chat = await service.createSession({
        laneId: "lane-1", provider: "grok", model: "grok-4.6", modelId: "xai/grok-4.6", acpPermissionMode: "plan",
      });
      await expect(service.updateSession({
        sessionId: chat.id, permissionMode, runtimeActor: { kind: "agent", chatSessionId: parent.id },
      })).rejects.toThrow(/more access/i);
    });
  });

  describe("Codex permissions and reasoning", () => {
    it("keeps fast mode switching away from Codex only onto a model with a fast tier", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        fastMode: true,
        fastTier: "ultrafast",
      });

      const onOpus = await service.updateSession({
        sessionId: session.id,
        modelId: "anthropic/claude-opus-5",
      });
      expect(onOpus.provider).toBe("claude");
      expect(onOpus.fastMode).toBe(true);
      // Fast carries over; Codex's Ultrafast tier does not.
      expect(onOpus.fastTier).toBeUndefined();
      expect(readPersistedChatState(session.id).fastTier).toBeUndefined();
      expect(readPersistedChatState(session.id).fastMode).toBe(true);

      const onSonnet = await service.updateSession({
        sessionId: session.id,
        modelId: "anthropic/claude-sonnet-5",
      });
      expect(onSonnet.fastMode).not.toBe(true);
      expect((await service.getSessionSummary(session.id))?.fastMode).not.toBe(true);
      expect(readPersistedChatState(session.id).fastMode).not.toBe(true);
    });

    it("runs Codex turns on Ultrafast until Fast turns off, whatever Fast-only clients send", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        fastMode: true,
        fastTier: "ultrafast",
      });
      expect(session.fastTier).toBe("ultrafast");
      expect(readPersistedChatState(session.id).fastTier).toBe("ultrafast");

      await service.sendMessage({ sessionId: session.id, text: "Ultrafast turn." });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      // No catalog has said this model lacks the tier, so the chosen tier is sent.
      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect((turnStart?.params as { serviceTier?: unknown } | undefined)?.serviceTier).toBe("ultrafast");

      // The phone knows Fast only and resend it with other changes.
      const fromFastOnlyClient = await service.updateSession({
        sessionId: session.id,
        fastMode: true,
        reasoningEffort: "high",
      });
      expect(fromFastOnlyClient.fastTier).toBe("ultrafast");

      const off = await service.updateSession({ sessionId: session.id, fastMode: false });
      expect(off.fastTier).toBeUndefined();
      const backOn = await service.updateSession({ sessionId: session.id, fastMode: true });
      expect(backOn.fastMode).toBe(true);
      expect(backOn.fastTier).toBeUndefined();
      expect(readPersistedChatState(session.id).fastTier).toBeUndefined();
    });

    it("never stores Ultrafast for a provider that has no such tier", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "claude-opus-5",
        fastMode: true,
        fastTier: "ultrafast",
      });
      expect(session.fastMode).toBe(true);
      expect(session.fastTier).toBeUndefined();
      const updated = await service.updateSession({ sessionId: session.id, fastTier: "ultrafast" });
      expect(updated.fastTier).toBeUndefined();
    });

    it("re-resumes Codex threads when fast mode changes mid-session", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Initial standard turn.",
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          turn: {
            id: `turn-${mockState.codexTurnCounter}`,
            status: "completed",
          },
        },
      });
      await vi.waitFor(async () => {
        expect((await service.getSessionSummary(session.id))?.status).toBe("idle");
      });

      mockState.codexRequestPayloads = [];
      const updated = await service.updateSession({
        sessionId: session.id,
        fastMode: true,
      });
      expect(updated.fastMode).toBe(true);

      await service.sendMessage({
        sessionId: session.id,
        text: "Next turn should re-resume fast.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const resumeRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/resume");
      expect((resumeRequest?.params as { serviceTier?: unknown } | undefined)?.serviceTier).toBe("fast");
      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect((turnStartRequest?.params as { serviceTier?: unknown } | undefined)?.serviceTier).toBe("fast");
    });

    it("preserves Codex edit sessions as untrusted workspace-write", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        codexApprovalPolicy: "untrusted",
        codexSandbox: "workspace-write",
        codexConfigSource: "flags",
      });

      expect(session.permissionMode).toBe("edit");
      expect(session.codexApprovalPolicy).toBe("untrusted");
      expect(session.codexSandbox).toBe("workspace-write");

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.permissionMode).toBe("edit");
    });

    it("starts Codex full-auto sessions with danger-full-access and never approval", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        if (mode === "edit") {
          return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        }
        if (mode === "config-toml") {
          return null;
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "full-auto",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo and then edit files if needed.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const params = threadStartRequest?.params as {
        approvalPolicy?: unknown;
        sandbox?: unknown;
        reasoningEffort?: unknown;
        reasoning_effort?: unknown;
        effort?: unknown;
        config?: { model_reasoning_effort?: unknown };
      } | undefined;
      expect(params?.approvalPolicy).toBe("never");
      expect(params?.sandbox).toBe("danger-full-access");
      expect(params?.config?.model_reasoning_effort).toBe("medium");
      expect(params?.effort).toBeUndefined();
      expect(params?.reasoningEffort).toBeUndefined();
      expect(params?.reasoning_effort).toBeUndefined();

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnStartParams = turnStartRequest?.params as {
        approvalPolicy?: unknown;
        sandboxPolicy?: { type?: unknown };
        effort?: unknown;
        reasoningEffort?: unknown;
        reasoning_effort?: unknown;
      } | undefined;
      expect(turnStartParams?.approvalPolicy).toBe("never");
      expect(turnStartParams?.sandboxPolicy?.type).toBe("dangerFullAccess");
      expect(turnStartParams?.effort).toBe("medium");
      expect(turnStartParams?.reasoningEffort).toBeUndefined();
      expect(turnStartParams?.reasoning_effort).toBeUndefined();
    });

    it("serializes every Codex permission mode to the app-server wire shapes", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") return { approvalPolicy: "never", sandbox: "danger-full-access" };
        if (mode === "edit") return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        if (mode === "auto") return { approvalPolicy: "auto-review", sandbox: "workspace-write" };
        if (mode === "default") return { approvalPolicy: "on-request", sandbox: "workspace-write" };
        if (mode === "config-toml") return null;
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });

      const cases = [
        {
          mode: "plan" as const,
          approvalPolicy: "on-request",
          lifecycleSandbox: "read-only",
          turnSandboxPolicy: { type: "readOnly", networkAccess: true },
        },
        {
          mode: "default" as const,
          approvalPolicy: "on-request",
          lifecycleSandbox: "workspace-write",
          turnSandboxPolicy: { type: "workspaceWrite", networkAccess: true },
        },
        {
          mode: "edit" as const,
          approvalPolicy: "untrusted",
          lifecycleSandbox: "workspace-write",
          turnSandboxPolicy: { type: "workspaceWrite", networkAccess: true },
        },
        {
          mode: "auto" as const,
          approvalPolicy: "on-request",
          approvalsReviewer: "auto_review",
          lifecycleSandbox: "workspace-write",
          turnSandboxPolicy: { type: "workspaceWrite", networkAccess: true },
        },
        {
          mode: "full-auto" as const,
          approvalPolicy: "never",
          lifecycleSandbox: "danger-full-access",
          turnSandboxPolicy: { type: "dangerFullAccess" },
        },
        {
          mode: "config-toml" as const,
          approvalPolicy: undefined,
          lifecycleSandbox: undefined,
          turnSandboxPolicy: undefined,
        },
      ];

      for (const scenario of cases) {
        mockState.codexRequestPayloads = [];
        const { service } = createService();
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
          permissionMode: scenario.mode,
        });

        await service.sendMessage({
          sessionId: session.id,
          text: `Probe ${scenario.mode} permissions.`,
        });

        await vi.waitFor(() => {
          expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
          expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
        });

        const threadStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
        const threadParams = threadStartRequest?.params as {
          approvalPolicy?: unknown;
          approvalsReviewer?: unknown;
          sandbox?: unknown;
        } | undefined;
        expect(threadParams?.approvalPolicy).toBe(scenario.approvalPolicy);
        expect(threadParams?.approvalsReviewer).toBe(scenario.approvalsReviewer);
        expect(threadParams?.sandbox).toBe(scenario.lifecycleSandbox);

        const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
        const turnParams = turnStartRequest?.params as {
          approvalPolicy?: unknown;
          approvalsReviewer?: unknown;
          sandboxPolicy?: unknown;
        } | undefined;
        expect(turnParams?.approvalPolicy).toBe(scenario.approvalPolicy);
        expect(turnParams?.approvalsReviewer).toBe(scenario.approvalsReviewer);
        // Commands reach the network in every mode; the sandbox keeps only its file limits.
        expect(turnParams?.sandboxPolicy).toEqual(scenario.turnSandboxPolicy);
      }
    });

    // Codex keeps the reviewer on the thread, so a chat that leaves Auto would
    // go on approving its own requests.
    it.each([
      ["gives approvals back to the person", {}, "user"],
      ["keeps the reviewer the person's own Codex config names", { approvals_reviewer: "auto_review" }, undefined],
    ])("after Auto, %s", async (_label, config, expectedReviewer) => {
      mockState.codexResponseOverrides.set("config/read", () => ({ config }));
      const thread = { thread: { id: "thread-auto" }, approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: "workspace-write" };
      mockState.codexResponseOverrides.set("thread/start", () => thread);
      mockState.codexResponseOverrides.set("thread/resume", () => thread);
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1", provider: "codex", model: "gpt-5.5", codexApprovalPolicy: "auto-review", codexSandbox: "workspace-write",
      });
      const turnReviewer = async (text: string) => {
        mockState.codexRequestPayloads = [];
        await service.sendMessage({ sessionId: session.id, text });
        await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true));
        const turn = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
        mockState.emitCodexPayload({
          jsonrpc: "2.0", method: "turn/completed",
          params: { turn: { id: `turn-${mockState.codexTurnCounter}`, status: "completed" } },
        });
        await vi.waitFor(async () => expect((await service.getSessionSummary(session.id))?.status).toBe("idle"));
        return (turn?.params as { approvalsReviewer?: unknown }).approvalsReviewer;
      };

      expect(await turnReviewer("Auto turn.")).toBe("auto_review");
      expect((await service.getSessionSummary(session.id))?.codexApprovalPolicy).toBe("auto-review");
      await service.updateSession({ sessionId: session.id, codexApprovalPolicy: "on-request" });
      expect(await turnReviewer("Ask turn.")).toBe(expectedReviewer);
    });

    it("keeps the requested Codex reasoning effort while applying effective thread policy", async () => {
      mockState.codexResponseOverrides.set("thread/start", () => ({
        thread: { id: "thread-effective-start" },
        approvalPolicy: "onFailure",
        sandbox: {
          type: "workspaceWrite",
          writableRoots: [],
          readOnlyAccess: { type: "fullAccess" },
          networkAccess: true,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
        reasoningEffort: "high",
      }));

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        reasoningEffort: "xhigh",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const threadStartParams = threadStartRequest?.params as {
        config?: { model_reasoning_effort?: unknown };
        reasoningEffort?: unknown;
        reasoning_effort?: unknown;
        effort?: unknown;
      } | undefined;
      expect(threadStartParams?.config?.model_reasoning_effort).toBe("xhigh");
      expect(threadStartParams?.effort).toBeUndefined();
      expect(threadStartParams?.reasoningEffort).toBeUndefined();
      expect(threadStartParams?.reasoning_effort).toBeUndefined();
      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnStartParams = turnStartRequest?.params as {
        approvalPolicy?: unknown;
        sandboxPolicy?: { type?: unknown };
        effort?: unknown;
        reasoningEffort?: unknown;
        reasoning_effort?: unknown;
      } | undefined;
      expect(turnStartParams?.approvalPolicy).toBe("on-request");
      expect(turnStartParams?.sandboxPolicy?.type).toBe("workspaceWrite");
      expect(turnStartParams?.effort).toBe("xhigh");
      expect(turnStartParams?.reasoningEffort).toBeUndefined();
      expect(turnStartParams?.reasoning_effort).toBeUndefined();

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.codexApprovalPolicy).toBe("on-failure");
      expect(summary?.codexSandbox).toBe("workspace-write");
      expect(summary?.permissionMode).toBe("default");
      expect(summary?.reasoningEffort).toBe("xhigh");

      const persisted = readPersistedChatState(session.id);
      expect(persisted.codexApprovalPolicy).toBe("on-failure");
      expect(persisted.codexSandbox).toBe("workspace-write");
      expect(persisted.reasoningEffort).toBe("xhigh");
    });

    it("applies fresh Codex thread effective sandbox when it differs from requested flags", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "default") return { approvalPolicy: "on-request", sandbox: "workspace-write" };
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      mockState.codexResponseOverrides.set("thread/start", () => ({
        thread: { id: "thread-effective-start-readonly" },
        approvalPolicy: "onRequest",
        sandbox: "read-only",
      }));

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "default",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const threadStartParams = threadStartRequest?.params as { approvalPolicy?: unknown; sandbox?: unknown } | undefined;
      expect(threadStartParams?.approvalPolicy).toBe("on-request");
      expect(threadStartParams?.sandbox).toBe("workspace-write");

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnStartParams = turnStartRequest?.params as {
        approvalPolicy?: unknown;
        sandboxPolicy?: { type?: unknown };
      } | undefined;
      expect(turnStartParams?.approvalPolicy).toBe("on-request");
      expect(turnStartParams?.sandboxPolicy?.type).toBe("readOnly");

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.codexApprovalPolicy).toBe("on-request");
      expect(summary?.codexSandbox).toBe("read-only");
      expect(summary?.permissionMode).toBe("plan");
    });

    it("re-resumes Codex threads when permission mode changes mid-session", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        if (mode === "edit") {
          return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        }
        if (mode === "config-toml") {
          return null;
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "plan",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Read the repo.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          turn: {
            id: "turn-1",
            status: "completed",
          },
        },
      });

      mockState.codexRequestPayloads = [];
      mockState.codexResponseOverrides.set("thread/resume", () => ({
        thread: { id: "thread-after-mode-switch" },
        approvalPolicy: "onRequest",
        sandbox: "read-only",
      }));

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Now make the needed changes.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadResumeRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/resume");
      const params = threadResumeRequest?.params as {
        approvalPolicy?: unknown;
        sandbox?: unknown;
        reasoningEffort?: unknown;
        effort?: unknown;
        config?: { model_reasoning_effort?: unknown };
      } | undefined;
      expect(params?.approvalPolicy).toBe("never");
      expect(params?.sandbox).toBe("danger-full-access");
      expect(params?.config?.model_reasoning_effort).toBe("medium");
      expect(params?.effort).toBeUndefined();
      expect(params?.reasoningEffort).toBeUndefined();

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnStartParams = turnStartRequest?.params as {
        approvalPolicy?: unknown;
        sandboxPolicy?: { type?: unknown };
        collaborationMode?: { mode?: unknown };
        effort?: unknown;
      } | undefined;
      expect(turnStartParams?.approvalPolicy).toBe("never");
      expect(turnStartParams?.sandboxPolicy?.type).toBe("dangerFullAccess");
      expect(turnStartParams?.collaborationMode?.mode).toBe("default");
      expect(turnStartParams?.effort).toBe("medium");
    });

    it("auto-approves pending Codex approvals when switched to full-auto during an active turn", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        if (mode === "edit") {
          return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "edit",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Make the change.",
      }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-switch-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-switch-1",
          turnId: "  turn-1  ",
          command: "/bin/zsh -lc 'npm test'",
          reason: "Need approval for API_KEY=fixture",
        },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-switch-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-switch-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          permissions: {
            fileSystem: {
              write: [path.join(tmpRoot, "generated.txt")],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "cmd-switch-1"
        )).toBe(true);
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "perm-switch-1"
        )).toBe(true);
      });
      expect(events.find((event) =>
        event.event.type === "approval_request"
        && event.event.itemId === "cmd-switch-1"
      )?.event).toMatchObject({
        description: "Need approval for API_KEY=<redacted>",
      });

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-switch-1")).toMatchObject({
          result: { decision: "accept" },
        });
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-switch-1")).toMatchObject({
          result: {
            permissions: {
              fileSystem: {
                write: [path.join(tmpRoot, "generated.txt")],
              },
            },
            scope: "turn",
          },
        });
        expect(events.some((event) =>
          event.event.type === "pending_input_resolved"
          && event.event.itemId === "cmd-switch-1"
          && event.event.resolution === "accepted"
          && event.event.turnId === "turn-1"
        )).toBe(true);
        expect(events.some((event) =>
          event.event.type === "pending_input_resolved"
          && event.event.itemId === "perm-switch-1"
          && event.event.resolution === "accepted"
          && event.event.turnId === "turn-1"
        )).toBe(true);
      });

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.permissionMode).toBe("full-auto");
      expect(summary?.codexApprovalPolicy).toBe("never");
      expect(summary?.codexSandbox).toBe("danger-full-access");
    });

    it("keeps escaped Codex command and file-change approvals manual in full-auto", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "full-auto",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Make the change.",
      }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      mockState.codexRequestPayloads = [];

      const outsideLane = path.dirname(tmpRoot);
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-escape-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-escape-1",
          turnId: "turn-1",
          cwd: outsideLane,
          command: "/bin/zsh -lc 'pwd'",
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "cmd-escape-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-escape-1")).toBeUndefined();

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-additional-perms-escape-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-additional-perms-escape-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          command: "/bin/zsh -lc 'cat /tmp/escape.txt'",
          additionalPermissions: {
            fileSystem: {
              read: [path.join(outsideLane, "escape.txt")],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "cmd-additional-perms-escape-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-additional-perms-escape-1")).toBeUndefined();

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "file-escape-1",
        method: "item/fileChange/requestApproval",
        params: {
          itemId: "file-escape-1",
          turnId: "turn-1",
          grantRoot: outsideLane,
          reason: "Edit outside the lane",
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "file-escape-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "file-escape-1")).toBeUndefined();

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-escape-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-escape-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          permissions: {
            fileSystem: {
              write: [path.join(outsideLane, "escape.txt")],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "perm-escape-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-escape-1")).toBeUndefined();

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-project-roots-escape-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-project-roots-escape-1",
          turnId: "turn-1",
          cwd: path.join(tmpRoot, "src"),
          permissions: {
            fileSystem: {
              entries: [{
                access: "write",
                path: {
                  type: "special",
                  value: {
                    kind: "project_roots",
                    subpath: "..",
                  },
                },
              }],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "perm-project-roots-escape-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-project-roots-escape-1")).toBeUndefined();

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-project-roots-whole-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-project-roots-whole-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          permissions: {
            fileSystem: {
              entries: [{
                access: "write",
                path: {
                  type: "special",
                  value: {
                    kind: "project_roots",
                  },
                },
              }],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "perm-project-roots-whole-1"
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-project-roots-whole-1")).toBeUndefined();
    });

    it("keeps escaped pending Codex approvals manual when switched to full-auto", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        if (mode === "edit") {
          return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "edit",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Make the change.",
      }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      mockState.codexRequestPayloads = [];

      const outsideLane = path.dirname(tmpRoot);
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-pending-escape-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-pending-escape-1",
          turnId: "turn-1",
          cwd: outsideLane,
          command: "/bin/zsh -lc 'pwd'",
        },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "file-pending-escape-1",
        method: "item/fileChange/requestApproval",
        params: {
          itemId: "file-pending-escape-1",
          turnId: "turn-1",
          grantRoot: outsideLane,
          reason: "Edit outside the lane",
        },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-pending-additional-perms-escape-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-pending-additional-perms-escape-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          command: "/bin/zsh -lc 'cat /tmp/escape.txt'",
          additionalPermissions: {
            fileSystem: {
              read: [path.join(outsideLane, "escape.txt")],
            },
          },
        },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-pending-escape-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-pending-escape-1",
          turnId: "turn-1",
          cwd: outsideLane,
          permissions: {
            fileSystem: {
              write: [path.join(outsideLane, "escape.txt")],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "cmd-pending-escape-1"
        )).toBe(true);
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "file-pending-escape-1"
        )).toBe(true);
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "cmd-pending-additional-perms-escape-1"
        )).toBe(true);
        expect(events.some((event) =>
          event.event.type === "approval_request"
          && event.event.itemId === "perm-pending-escape-1"
        )).toBe(true);
      });

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-pending-escape-1")).toBeUndefined();
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "file-pending-escape-1")).toBeUndefined();
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-pending-additional-perms-escape-1")).toBeUndefined();
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-pending-escape-1")).toBeUndefined();
      expect(events.some((event) =>
        event.event.type === "pending_input_resolved"
        && (
          event.event.itemId === "cmd-pending-escape-1"
          || event.event.itemId === "file-pending-escape-1"
          || event.event.itemId === "cmd-pending-additional-perms-escape-1"
          || event.event.itemId === "perm-pending-escape-1"
        )
      )).toBe(false);

      await service.respondToInput({
        sessionId: session.id,
        itemId: "cmd-pending-escape-1",
        decision: "decline",
      });
      await service.respondToInput({
        sessionId: session.id,
        itemId: "file-pending-escape-1",
        decision: "decline",
      });
      await service.respondToInput({
        sessionId: session.id,
        itemId: "cmd-pending-additional-perms-escape-1",
        decision: "decline",
      });
      await service.respondToInput({
        sessionId: session.id,
        itemId: "perm-pending-escape-1",
        decision: "decline",
      });
    });

    it("keeps Codex planner approval guard scoped to the turn that started in plan mode", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "plan",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Plan the investigation.",
      }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/started",
        params: {
          turn: {
            id: "turn-1",
          },
        },
      });

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-plan-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-plan-1",
          turnId: "turn-1",
          command: "/bin/zsh -lc 'ade lanes create planned-lane --text'",
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "error"
          && event.event.turnId === "turn-1"
          && event.event.message.includes("PLANNER CONTRACT VIOLATION")
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-plan-1")).toMatchObject({
        result: { decision: "decline" },
      });

      // A plan still reads: a command that only reads leaves the sandbox once
      // (on Windows the sandbox cannot reach ADE's pipe), with no card.
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-plan-read",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-plan-read",
          turnId: "turn-1",
          command: "/bin/zsh -lc 'ade linear issue ADE-296 --text'",
        },
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-plan-read")).toMatchObject({
          result: { decision: "accept" },
        });
      });
      expect(events.some((event) =>
        event.event.type === "approval_request"
        && event.event.itemId === "cmd-plan-read"
      )).toBe(false);

      // A read still keeps to the containment root.
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-plan-read-outside",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-plan-read-outside",
          turnId: "turn-1",
          cwd: path.dirname(path.dirname(tmpRoot)),
          command: "/bin/zsh -lc 'ade linear issue ADE-296 --text'",
        },
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-plan-read-outside")).toMatchObject({
          result: { decision: "decline" },
        });
      });

      // Other reads run inside the sandbox; one asking to leave it was refused
      // by the sandbox (a managed deny_read), so it is not answered for it.
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-plan-read-sandboxed",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-plan-read-sandboxed",
          turnId: "turn-1",
          command: "/bin/zsh -lc 'cat src/a.ts'",
        },
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-plan-read-sandboxed")).toMatchObject({
          result: { decision: "decline" },
        });
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "perm-plan-1",
        method: "item/permissions/requestApproval",
        params: {
          itemId: "perm-plan-1",
          turnId: "turn-1",
          cwd: tmpRoot,
          reason: "Allow write access",
          permissions: {
            fileSystem: {
              write: [path.join(tmpRoot, "planned-edit.txt")],
            },
          },
        },
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "perm-plan-1")).toMatchObject({
          result: {
            permissions: {},
            scope: "turn",
          },
        });
      });
      expect(events.some((event) =>
        event.event.type === "approval_request"
        && event.event.itemId === "perm-plan-1"
      )).toBe(false);

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          turn: {
            id: "turn-1",
            status: "completed",
          },
        },
      });

      await vi.waitFor(async () => {
        expect((await service.getSessionSummary(session.id))?.status).toBe("idle");
      });
      mockState.codexRequestPayloads = [];

      await service.sendMessage({
        sessionId: session.id,
        text: "Now inspect with the updated permissions.",
      }, { awaitDispatch: true });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-full-auto-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-full-auto-1",
          turnId: "turn-2",
          command: "/bin/zsh -lc 'ade --socket chat list --text'",
        },
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-full-auto-1")).toMatchObject({
          result: { decision: "accept" },
        });
      });
      expect(events.some((event) =>
        event.event.type === "approval_request"
        && event.event.itemId === "cmd-full-auto-1"
      )).toBe(false);
      expect(events.some((event) =>
        event.event.type === "error"
        && event.event.turnId === "turn-2"
        && event.event.message.includes("PLANNER CONTRACT VIOLATION")
      )).toBe(false);
    });

    it("carries Codex planner approval guard through async turn/started when turn/start has no id", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      mockState.codexResponseOverrides.set("turn/start", { turn: {} });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        permissionMode: "plan",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Plan the investigation.",
      }, { awaitDispatch: true });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/started",
        params: {
          turn: {},
        },
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/started",
        params: {
          turn: {
            id: "turn-async-1",
          },
        },
      });

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-plan-async-1",
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "cmd-plan-async-1",
          turnId: "turn-async-1",
          command: "/bin/zsh -lc 'ade --socket lanes list --text'",
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "error"
          && event.event.turnId === "turn-async-1"
          && event.event.message.includes("PLANNER CONTRACT VIOLATION")
        )).toBe(true);
      });
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-plan-async-1")).toMatchObject({
        result: { decision: "decline" },
      });
    });

    it("uses each updated Codex reasoning effort on the next post-turn send", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.6-sol",
        modelId: "openai/gpt-5.6-sol",
      });

      const completeLatestTurn = async (): Promise<void> => {
        mockState.emitCodexPayload({
          jsonrpc: "2.0",
          method: "turn/completed",
          params: {
            turn: {
              id: `turn-${mockState.codexTurnCounter}`,
              status: "completed",
            },
          },
        });
        await vi.waitFor(async () => {
          expect((await service.getSessionSummary(session.id))?.status).toBe("idle");
        });
      };

      await service.sendMessage({
        sessionId: session.id,
        text: "Initial turn.",
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      await completeLatestTurn();

      for (const effort of ["low", "medium", "high", "xhigh", "ultra"]) {
        await service.updateSession({
          sessionId: session.id,
          reasoningEffort: effort,
        });
        mockState.codexRequestPayloads = [];

        await service.sendMessage({
          sessionId: session.id,
          text: `Use ${effort} reasoning now.`,
        });

        await vi.waitFor(() => {
          expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
        });
        const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
        expect((turnStartRequest?.params as { effort?: unknown } | undefined)?.effort).toBe(effort);
        await completeLatestTurn();
      }
    });

    it("applies Codex reasoning effort changes made during an active turn to the next turn", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        reasoningEffort: "low",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Start with low reasoning.",
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const firstTurnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect((firstTurnStartRequest?.params as { effort?: unknown } | undefined)?.effort).toBe("low");

      await service.updateSession({
        sessionId: session.id,
        reasoningEffort: "xhigh",
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          turn: {
            id: `turn-${mockState.codexTurnCounter}`,
            status: "completed",
          },
        },
      });
      await vi.waitFor(async () => {
        expect((await service.getSessionSummary(session.id))?.status).toBe("idle");
      });

      mockState.codexRequestPayloads = [];
      await service.sendMessage({
        sessionId: session.id,
        text: "Now use the updated reasoning.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      const secondTurnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect((secondTurnStartRequest?.params as { effort?: unknown } | undefined)?.effort).toBe("xhigh");
    });

    it("re-resumes Codex threads when switching from config-toml to full-auto flags", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") {
          return { approvalPolicy: "never", sandbox: "danger-full-access" };
        }
        if (mode === "edit") {
          return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        }
        if (mode === "config-toml") {
          return null;
        }
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        codexConfigSource: "config-toml",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
      });

      const startRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const startParams = startRequest?.params as Record<string, unknown> | undefined;
      expect(startParams?.approvalPolicy).toBeUndefined();
      expect(startParams?.sandbox).toBeUndefined();

      const startTurnRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const startTurnParams = startTurnRequest?.params as {
        approvalPolicy?: unknown;
        sandboxPolicy?: unknown;
      } | undefined;
      expect(startTurnParams?.approvalPolicy).toBeUndefined();
      expect(startTurnParams?.sandboxPolicy).toBeUndefined();

      mockState.codexRequestPayloads = [];

      await service.updateSession({
        sessionId: session.id,
        permissionMode: "full-auto",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Now make the needed changes.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(true);
      });

      const resumeRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/resume");
      const resumeParams = resumeRequest?.params as { approvalPolicy?: unknown; sandbox?: unknown } | undefined;
      expect(resumeParams?.approvalPolicy).toBe("never");
      expect(resumeParams?.sandbox).toBe("danger-full-access");
    });

    it("does not auto-upgrade default Codex chats into plan mode", async () => {
      mockState.codexCollaborationModes = [{ mode: "plan" }];
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const params = turnStartRequest?.params as { collaborationMode?: Record<string, unknown> } | undefined;
      expect(params?.collaborationMode).toBeUndefined();
    });

    it("falls back to default collaboration mode when plan is not advertised", async () => {
      mockState.codexCollaborationModes = [{ mode: "default" }];
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        codexApprovalPolicy: "untrusted",
        codexSandbox: "read-only",
        codexConfigSource: "flags",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Ask one planning question before coding.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "collaborationMode/list")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const params = turnStartRequest?.params as { collaborationMode?: Record<string, unknown> } | undefined;
      const collaborationMode = params?.collaborationMode as { mode?: unknown } | undefined;

      expect(collaborationMode?.mode).toBe("default");
      await vi.waitFor(async () => {
        expect((await service.getSessionSummary(session.id))?.codexEffectiveCollaborationMode).toBe("default");
      });
      expect(events.some(({ event }) =>
        event.type === "session_meta_updated" && event.codexEffectiveCollaborationMode === "default",
      )).toBe(true);
    });
  });
});
