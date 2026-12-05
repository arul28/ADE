import {
  SCHEDULED_WORK_STATE_KEY,
  buildCodingAgentSystemPrompt,
  claudeSdkCreateSessionCompat,
  claudeSdkResumeSessionCompat,
  codexAppServerSpawns,
  createAgentChatService,
  createCtoMemoryService,
  createCtoStateService,
  createLogger,
  createScheduledWorkDb,
  createService,
  fs,
  installClaudeResponseFixture,
  mapPermissionToClaude,
  mapPermissionToCodex,
  mockState,
  path,
  readPersistedChatState,
  runGit,
  storedWakeup,
  streamText,
  tmpHomeRoot,
  tmpRoot,
  waitFor,
  waitForCondition,
  writePersistedChatState,
} from "./agentChatService.testHarness";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { getMachineProviderInstanceStore } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { userMessageReactionKey, type AgentChatEvent, type AgentChatEventEnvelope } from "../../../shared/types/chat";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

const originalCodexExecutable = process.env.CODEX_EXECUTABLE;
beforeEach(() => {
  // Chat launch tests use the fake app-server transport; pin the CLI resolver
  // to a stable test executable instead of inheriting the host's tools cache.
  process.env.CODEX_EXECUTABLE = "/ade-test/tools/codex";
});
afterEach(() => {
  if (originalCodexExecutable === undefined) delete process.env.CODEX_EXECUTABLE;
  else process.env.CODEX_EXECUTABLE = originalCodexExecutable;
});

describe("createAgentChatService", () => {
  describe("lane launch directives", () => {



    it("starts Codex sessions without ADE-owned tool server injection", async () => {
      const laneRootPath = path.join(tmpRoot, "lane-2");
      fs.mkdirSync(laneRootPath, { recursive: true });
      const bundledSkillRoot = path.join(tmpRoot, "codex-agent-skills");
      fs.mkdirSync(bundledSkillRoot, { recursive: true });

      const { service } = createService({
        getAdeCliAgentEnv: () => ({
          ...process.env,
          ADE_AGENT_SKILLS_DIRS: bundledSkillRoot,
        }),
      });
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo and fix the lane launch bug.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
      });

      expect(mockState.codexRequestPayloads).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: "skills/extraRoots/set",
          params: { extraRoots: [bundledSkillRoot] },
        }),
        expect.objectContaining({
          method: "skills/list",
          params: expect.objectContaining({
            cwds: [expect.stringContaining("lane-2")],
            perCwdExtraUserRoots: [{
              cwd: expect.stringContaining("lane-2"),
              extraUserRoots: [bundledSkillRoot],
            }],
          }),
        }),
      ]));
      const startPayload = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      expect(startPayload?.params).toMatchObject({
        cwd: expect.stringContaining("lane-2"),
        developerInstructions: "system prompt",
      });

      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnParams = turnStartRequest?.params as {
        input?: Array<{ text?: unknown }>;
        collaborationMode?: { settings?: { developer_instructions?: unknown } };
      } | undefined;
      const textInput = turnParams?.input?.map((entry) => String(entry.text ?? "")).join("\n") ?? "";
      expect(turnParams?.collaborationMode?.settings?.developer_instructions).toBe("system prompt");
      expect(textInput).not.toContain("CLI controls DAEX state");
      expect(textInput).not.toContain("daex actions list --text");
      expect(textInput).toContain("Inspect the repo and fix the lane launch bug.");
    });

    it("keeps ADE skill roots and commands out of personal Codex sessions", async () => {
      const bundledSkillRoot = path.join(tmpRoot, "codex-agent-skills");
      fs.mkdirSync(bundledSkillRoot, { recursive: true });
      mockState.codexResponseOverrides.set("skills/list", (payload) => {
        const params = payload.params as { cwds?: unknown } | undefined;
        const cwd = Array.isArray(params?.cwds) ? params.cwds[0] : undefined;
        return {
          data: [{
            cwd,
            skills: [
              { name: "ade-proof-artifacts", description: "Capture ADE proof." },
              { name: "personal-helper", description: "Help with personal tasks." },
            ],
          }],
        };
      });

      const { service } = createService({
        getAdeCliAgentEnv: () => ({
          ...process.env,
          ADE_AGENT_SKILLS_DIRS: bundledSkillRoot,
        }),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        surface: "personal",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Help me organize my week.",
      });

      await vi.waitFor(async () => {
        expect(await service.getSlashCommands({ sessionId: session.id }))
          .toEqual(expect.arrayContaining([
            expect.objectContaining({ name: "/personal-helper" }),
          ]));
      });

      expect(mockState.codexRequestPayloads.some((payload) =>
        payload.method === "skills/extraRoots/set"
      )).toBe(false);
      const skillsListPayload = mockState.codexRequestPayloads.find(
        (payload) => payload.method === "skills/list",
      );
      expect(skillsListPayload?.params).toEqual({
        cwds: [expect.any(String)],
        forceReload: true,
      });
      expect(JSON.stringify(skillsListPayload?.params)).not.toContain(bundledSkillRoot);
      expect((await service.getSlashCommands({ sessionId: session.id }))
        .some((command) => /^\/ade(?:-|$)/i.test(command.name))).toBe(false);
    });

    it.each([
      ["append", "append", true],
      ["replace", "replace", false],
    ] as const)(
      "carries host instructions to Codex developerInstructions on %s",
      async (_label, mode, keepsAdeText) => {
        const { service } = createService();
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.4",
          surface: "personal",
          instructions: { mode, text: "You are the Halyard assistant." },
        } as never);

        await service.sendMessage({ sessionId: session.id, text: "Hello." });

        await vi.waitFor(() => {
          expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start"))
            .toBe(true);
        });
        const startPayload = mockState.codexRequestPayloads.find(
          (payload) => payload.method === "thread/start",
        );
        const instructions = String(
          (startPayload?.params as { developerInstructions?: unknown } | undefined)
            ?.developerInstructions ?? "",
        );
        expect(instructions).toContain("You are the Halyard assistant.");
        expect(instructions.includes("DAEX personal chat")).toBe(keepsAdeText);
      },
    );

    it("passes the selected Codex reasoning effort per thread, not on the process", async () => {
      const laneRootPath = path.join(tmpRoot, "lane-2");
      fs.mkdirSync(laneRootPath, { recursive: true });

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "codex",
        model: "gpt-5.4",
        reasoningEffort: "low",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Inspect the repo and report status.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
      });

      // Reasoning effort is a per-chat choice, so it must ride the thread and
      // never the process: `-c` is the highest config layer (above the user's
      // ~/.codex/config.toml and their per-project .codex/config.toml) and a
      // spawn arg would apply to every thread on this app-server.
      const appServer = codexAppServerSpawns()[0];
      expect(appServer).toBeDefined();
      expect(appServer?.args.join(" ")).not.toContain("model_reasoning_effort");

      const startPayload = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const startParams = startPayload?.params as {
        config?: { model_reasoning_effort?: unknown };
        effort?: unknown;
        reasoningEffort?: unknown;
        reasoning_effort?: unknown;
      } | undefined;
      expect(startParams?.config?.model_reasoning_effort).toBe("low");
      expect(startParams?.effort).toBeUndefined();
      expect(startParams?.reasoningEffort).toBeUndefined();
      expect(startParams?.reasoning_effort).toBeUndefined();
    });

    it("routes new Codex chats to GPT-6.2 Sol with its low default", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "",
      });

      expect(session).toMatchObject({
        model: "gpt-6.2-sol",
        modelId: "openai/gpt-6.2-sol",
        reasoningEffort: "low",
      });
      await service.sendMessage({ sessionId: session.id, text: "Reply only OK." });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStart = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      expect(threadStart?.params).toMatchObject({
        model: "gpt-6.2-sol",
        config: { model_reasoning_effort: "low" },
      });
      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect(turnStart?.params).toMatchObject({
        model: "gpt-6.2-sol",
        effort: "low",
      });
    });

    it("routes new Codex chats to GPT-5.6 Sol with its low default", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.6-sol",
        modelId: "openai/gpt-5.6-sol",
      });

      expect(session).toMatchObject({
        model: "gpt-5.6-sol",
        modelId: "openai/gpt-5.6-sol",
        reasoningEffort: "low",
      });
      await service.sendMessage({ sessionId: session.id, text: "Reply only OK." });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStart = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      expect(threadStart?.params).toMatchObject({
        model: "gpt-5.6-sol",
        config: { model_reasoning_effort: "low" },
      });
      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect(turnStart?.params).toMatchObject({
        model: "gpt-5.6-sol",
        effort: "low",
      });
    });

    it("sends literal Ultra effort for Sol without aliasing it to xhigh", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.6-sol",
        modelId: "openai/gpt-5.6-sol",
        reasoningEffort: "ultra",
      });

      await service.sendMessage({ sessionId: session.id, text: "Inspect the repo." });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStart = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      expect((threadStart?.params as { config?: { model_reasoning_effort?: unknown } })?.config?.model_reasoning_effort).toBe("ultra");
      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect((turnStart?.params as { effort?: unknown })?.effort).toBe("ultra");
    });

    it("spawns Codex with ADE CLI agent env injected", async () => {
      const laneRootPath = path.join(tmpRoot, "lane-2");
      fs.mkdirSync(laneRootPath, { recursive: true });
      const getAdeCliAgentEnv = vi.fn(() => ({
        PATH: "/tmp/ade-cli/bin",
        ADE_CLI_PATH: "/tmp/ade-cli/bin/ade",
        ADE_CLI_BIN_DIR: "/tmp/ade-cli/bin",
      }));

      const { service } = createService({ getAdeCliAgentEnv });
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Run doctor and inspect lane status.",
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
      });

      expect(getAdeCliAgentEnv).toHaveBeenCalled();
      const appServer = codexAppServerSpawns()[0];
      expect(appServer?.options?.env).toEqual(expect.objectContaining({
        PATH: "/tmp/ade-cli/bin",
        ADE_CLI_PATH: "/tmp/ade-cli/bin/ade",
        ADE_CLI_BIN_DIR: "/tmp/ade-cli/bin",
        ADE_DEFAULT_ROLE: "agent",
      }));
      const spawnArgs = appServer?.args;
      expect(spawnArgs).toBeDefined();
      // One app-server serves many chats, so the process env names none of
      // them; this chat's identity rides on its thread, where its shell
      // commands (and `ade`) read it.
      const spawnEnv = appServer?.options?.env ?? {};
      expect(spawnEnv.ADE_CHAT_SESSION_ID).toBeUndefined();
      expect(spawnEnv.ADE_LANE_ID).toBeUndefined();
      expect(spawnEnv.DAEX_CHAT_SESSION_ID).toBeUndefined();
      expect(spawnEnv.DAEX_LANE_ID).toBeUndefined();
      const threadStart = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const threadShellEnv = (threadStart?.params as { config?: { shell_environment_policy?: { set?: Record<string, string> } } } | undefined)
        ?.config?.shell_environment_policy?.set;
      expect(threadShellEnv).toEqual(expect.objectContaining({
        ADE_CHAT_SESSION_ID: session.id,
        ADE_LANE_ID: "lane-2",
        ADE_WORKSPACE_ROOT: fs.realpathSync(laneRootPath),
        DAEX_CHAT_SESSION_ID: session.id,
        DAEX_LANE_ID: "lane-2",
      }));
      expect(spawnArgs).not.toContain("--disable");
      expect(spawnArgs).not.toContain("browser_use");
      expect(spawnArgs).not.toContain("computer_use");
    });

    it("routes Codex activity reports through the runtime that owns the chat", async () => {
      const cliPath = path.join(tmpRoot, "activity-cli", "ade");
      fs.mkdirSync(path.dirname(cliPath), { recursive: true });
      fs.writeFileSync(cliPath, "#!/bin/sh\nexit 0\n");
      fs.chmodSync(cliPath, 0o755);
      const runtimeSocketPath = "/Users/admin/.ade-beta/sock/ade.sock";
      const staleRuntimeSocketPath = "/Users/admin/.ade/sock/ade.sock";
      const getAdeCliAgentEnv = vi.fn(() => ({
        PATH: path.dirname(cliPath),
        ADE_CLI_PATH: cliPath,
        ADE_RUNTIME_SOCKET_PATH: staleRuntimeSocketPath,
        ADE_RPC_SOCKET_PATH: staleRuntimeSocketPath,
        ADE_RPC_URL: staleRuntimeSocketPath,
      }));
      const { service } = createService({ getAdeCliAgentEnv, runtimeSocketPath });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      try {
        await service.sendMessage(
          { sessionId: session.id, text: "Run the checks." },
          { awaitDispatch: true },
        );

        await vi.waitFor(() => {
          expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
        });

        const spawnEnv = codexAppServerSpawns()[0]?.options?.env;
        expect(spawnEnv).toMatchObject({
          ADE_RPC_URL: runtimeSocketPath,
          ADE_RPC_SOCKET_PATH: runtimeSocketPath,
          ADE_RUNTIME_SOCKET_PATH: runtimeSocketPath,
        });
      } finally {
        await service.dispose({ sessionId: session.id });
      }
    });

    it("passes raw CLI access env to the Cursor SDK pool for worker sanitization", async () => {
      process.env.CURSOR_API_KEY = "cursor-test-key";
      const getAdeCliAgentEnv = vi.fn(() => ({
        PATH: "/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin:/usr/bin",
        ADE_PACKAGE_CHANNEL: "beta",
        ADE_HOME: "/Users/admin/.ade-beta",
        ADE_RUNTIME_SOCKET_PATH: "/Users/admin/.ade-beta/sock/ade.sock",
        ADE_RPC_SOCKET_PATH: "/Users/admin/.ade-beta/sock/ade.sock",
        ADE_CLI_PATH: "/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin/ade-beta",
        ADE_CLI_BIN_DIR: "/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin",
        ADE_CLI_ENTRY_PATH: "/Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs",
        ADE_CLI_JS: "/Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs",
        ADE_CLI_INSTALL_NAME: "ade-beta",
      }));

      const { service } = createService({ getAdeCliAgentEnv });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "cursor",
        model: "composer-2",
        modelId: "cursor/composer-2",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Run locally.",
      }, { awaitDispatch: true });

      expect(getAdeCliAgentEnv).toHaveBeenCalled();
      const baseEnv = mockState.cursorSdkAcquireCalls.at(-1)?.baseEnv as NodeJS.ProcessEnv | undefined;
      expect(baseEnv).toEqual(expect.objectContaining({
        ADE_CLI_PATH: "/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin/ade-beta",
        ADE_CLI_BIN_DIR: "/Applications/ADE Beta.app/Contents/Resources/ade-cli/bin",
        ADE_PACKAGE_CHANNEL: "beta",
        ADE_HOME: "/Users/admin/.ade-beta",
        ADE_RUNTIME_SOCKET_PATH: "/Users/admin/.ade-beta/sock/ade.sock",
        ADE_RPC_SOCKET_PATH: "/Users/admin/.ade-beta/sock/ade.sock",
        ADE_CLI_ENTRY_PATH: "/Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs",
        ADE_CLI_JS: "/Applications/ADE.app/Contents/Resources/ade-cli/cli.cjs",
        ADE_CLI_INSTALL_NAME: "ade-beta",
        ADE_DEFAULT_ROLE: "agent",
        ADE_CHAT_SESSION_ID: session.id,
        ADE_LANE_ID: "lane-1",
        ADE_PROJECT_ROOT: tmpRoot,
      }));
      await service.dispose({ sessionId: session.id });
    });

    it("targets Cursor SDK activity reports at the service runtime and disables them without an exact socket", async () => {
      process.env.CURSOR_API_KEY = "cursor-test-key";
      const cliPath = path.join(tmpRoot, "activity-cli", "ade");
      fs.mkdirSync(path.dirname(cliPath), { recursive: true });
      fs.writeFileSync(cliPath, "#!/bin/sh\nexit 0\n");
      fs.chmodSync(cliPath, 0o755);
      const runtimeSocketPath = "/Users/admin/.ade-beta/sock/ade.sock";
      const getAdeCliAgentEnv = vi.fn(() => ({
        PATH: path.dirname(cliPath),
        ADE_CLI_PATH: cliPath,
        // The service's socket is authoritative if a launcher carries stale env.
        ADE_RUNTIME_SOCKET_PATH: "/Users/admin/.ade/sock/ade.sock",
      }));

      const { service } = createService({ getAdeCliAgentEnv, runtimeSocketPath });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "cursor",
        model: "composer-2",
        modelId: "cursor/composer-2",
      });
      await service.sendMessage({ sessionId: session.id, text: "Run locally." }, { awaitDispatch: true });

      expect(mockState.cursorSdkAcquireCalls.at(-1)).toEqual(expect.objectContaining({
        activityRuntimeSocketPath: runtimeSocketPath,
      }));
      expect(String(mockState.cursorSdkSendCalls.at(-1)?.promptText ?? ""))
        .toContain(`chat activity debugging --session '${session.id}'`);
      await service.dispose({ sessionId: session.id });

      mockState.cursorSdkAcquireCalls = [];
      mockState.cursorSdkSendCalls = [];
      const fallbackSocketPath = "/runtime/fallback.sock";
      const { service: fallbackService } = createService({
        runtimeSocketPath: "   ",
        getAdeCliAgentEnv: () => ({
          PATH: path.dirname(cliPath),
          ADE_CLI_PATH: cliPath,
          ADE_RUNTIME_SOCKET_PATH: fallbackSocketPath,
        }),
      });
      const fallbackSession = await fallbackService.createSession({
        laneId: "lane-1",
        provider: "cursor",
        model: "composer-2",
        modelId: "cursor/composer-2",
      });
      await fallbackService.sendMessage({ sessionId: fallbackSession.id, text: "Run locally." }, { awaitDispatch: true });

      expect(mockState.cursorSdkAcquireCalls.at(-1)).toEqual(expect.objectContaining({
        activityRuntimeSocketPath: fallbackSocketPath,
      }));
      await fallbackService.dispose({ sessionId: fallbackSession.id });

      mockState.cursorSdkAcquireCalls = [];
      mockState.cursorSdkSendCalls = [];
      const { service: noSocketService } = createService({
        getAdeCliAgentEnv: () => ({ PATH: path.dirname(cliPath), ADE_CLI_PATH: cliPath }),
      });
      const noSocketSession = await noSocketService.createSession({
        laneId: "lane-1",
        provider: "cursor",
        model: "composer-2",
        modelId: "cursor/composer-2",
      });
      await noSocketService.sendMessage({ sessionId: noSocketSession.id, text: "Run locally." }, { awaitDispatch: true });

      expect(mockState.cursorSdkAcquireCalls.at(-1)).not.toHaveProperty("activityRuntimeSocketPath");
      expect(String(mockState.cursorSdkSendCalls.at(-1)?.promptText ?? ""))
        .not.toContain("chat activity testing --session");
      await noSocketService.dispose({ sessionId: noSocketSession.id });
    });
  });

  // --------------------------------------------------------------------------
  // listSessions
  // --------------------------------------------------------------------------

  describe("listSessions", () => {

    it("returns created sessions", async () => {
      const { service } = createService();

      await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      const sessions = await service.listSessions();
      expect(sessions.length).toBe(1);
      expect(sessions[0]!.provider).toBe("opencode");
    });

    it("lists chat sessions even when newer shell sessions exceed the terminal list cap", async () => {
      const { service, sessionService } = createService();

      const chat = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5-codex",
      });

      for (let i = 0; i < 505; i++) {
        sessionService.create({
          sessionId: `shell-session-${i}`,
          laneId: "lane-1",
          toolType: "shell",
          title: `Shell ${i}`,
          startedAt: new Date(Date.UTC(2026, 2, 17, 0, 10, i)).toISOString(),
        });
      }

      const sessions = await service.listSessions("lane-1");
      expect(sessions.map((session) => session.sessionId)).toContain(chat.id);
      expect(sessionService.list).toHaveBeenLastCalledWith(expect.objectContaining({
        laneId: "lane-1",
        limit: 500,
        toolTypes: expect.arrayContaining(["codex-chat", "claude-chat", "opencode-chat", "cursor", "droid-chat"]),
      }));
    });

    it("excludes identity sessions by default", async () => {
      const { service } = createService();

      await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
        identityKey: "cto",
      });

      const sessions = await service.listSessions();
      expect(sessions.length).toBe(0);

      const sessionsWithIdentity = await service.listSessions(undefined, { includeIdentity: true });
      expect(sessionsWithIdentity.length).toBe(1);
    });

    it("excludes automation sessions by default", async () => {
      const { service } = createService();

      await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
        surface: "automation",
      });

      const sessions = await service.listSessions();
      expect(sessions.length).toBe(0);

      const sessionsWithAutomation = await service.listSessions(undefined, { includeAutomation: true });
      expect(sessionsWithAutomation.length).toBe(1);
    });

    it("keeps archived sessions by default and can filter them out", async () => {
      const { service } = createService();

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      await service.archiveSession({ sessionId: session.id });

      const sessions = await service.listSessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.archivedAt).toEqual(expect.any(String));

      await expect(service.listSessions(undefined, { includeArchived: false })).resolves.toEqual([]);
    });

    it("does not expose completion summaries as the session summary before the chat is ended", async () => {
      const { service } = createService();

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        completion: {
          status: "completed",
          summary: "Wrapped up the first pass and proposed a follow-up.",
        },
      });

      const sessions = await service.listSessions();
      expect(sessions[0]?.summary).toBeNull();
    });

    it("hydrates requestedCwd, cursorConfigValues, and awaitingInput from persisted summaries", async () => {
      const { service, sessionService } = createService();
      sessionService.create({
        sessionId: "restored-cursor-session",
        laneId: "lane-1",
        toolType: "cursor",
        title: "Restored Cursor chat",
        startedAt: "2026-03-25T00:00:00.000Z",
      });

      writePersistedChatState("restored-cursor-session", {
        version: 2,
        sessionId: "restored-cursor-session",
        laneId: "lane-1",
        provider: "cursor",
        model: "auto",
        modelId: "cursor/auto",
        cursorModeId: "ask",
        cursorConfigValues: {
          voice: true,
          temperature: 0.5,
          notes: "mobile",
        },
        awaitingInput: true,
        requestedCwd: "apps/ios/ADE",
        updatedAt: "2026-03-25T00:00:05.000Z",
      });

      await expect(service.listSessions()).resolves.toMatchObject([
        expect.objectContaining({
          sessionId: "restored-cursor-session",
          cursorModeId: "ask",
          cursorConfigValues: {
            voice: true,
            temperature: 0.5,
            notes: "mobile",
          },
          awaitingInput: true,
          requestedCwd: "apps/ios/ADE",
        }),
      ]);
    });

    it("keeps lifecycle projection when one session's scheduled-work summary is malformed", async () => {
      let brokenSessionId = "";
      const scheduledWorkScheduler = {
        start: vi.fn(async () => undefined),
        dispose: vi.fn(),
        upsert: vi.fn(async () => { throw new Error("not used"); }),
        cancel: vi.fn(async () => null),
        setSchedulePaused: vi.fn(async () => null),
        setSessionPaused: vi.fn(async () => undefined),
        refreshGlobalPause: vi.fn(async () => undefined),
        list: vi.fn(() => []),
        isSessionPaused: vi.fn(() => false),
        nextWakeAt: vi.fn((sessionId: string) => {
          if (sessionId === brokenSessionId) throw new Error("malformed scheduled-work row");
          return null;
        }),
        claimNativeFire: vi.fn(() => null),
        recordTurnStarted: vi.fn(async () => undefined),
        recordTurnFinished: vi.fn(async () => undefined),
      };
      const { service, logger } = createService({
        createScheduledWorkScheduler: () => scheduledWorkScheduler,
      });

      const broken = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5-codex",
      });
      brokenSessionId = broken.id;
      const healthy = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      writePersistedChatState(broken.id, {
        ...readPersistedChatState(broken.id),
        awaitingInput: true,
      });

      await expect(service.listSessions()).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({
          sessionId: broken.id,
          awaitingInput: true,
          scheduledWork: [],
          nextWakeAt: null,
        }),
        expect.objectContaining({
          sessionId: healthy.id,
        }),
      ]));
      expect(logger.warn).toHaveBeenCalledWith(
        "agent_chat.scheduled_work_summary_failed",
        expect.objectContaining({
          sessionId: broken.id,
          error: "malformed scheduled-work row",
        }),
      );
    });
  });

  describe("ensureIdentitySession", () => {
    it("hosts canonical identity sessions on the primary lane", async () => {
      // With no stored preference the CTO now starts on Claude rather than on
      // OpenCode, which it could never steer mid-turn. The file-wide
      // mapPermissionToClaude mock collapses every mode to "plan", so map it
      // properly here or the pinned full-auto is unobservable.
      vi.mocked(mapPermissionToClaude).mockImplementation((mode) => {
        if (mode === "full-auto") return "bypassPermissions";
        if (mode === "edit") return "acceptEdits";
        if (mode === "default") return "default";
        return "plan";
      });
      const { service } = createService();

      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-2",
      });

      expect(session.laneId).toBe("lane-1");
      expect(session.provider).toBe("claude");
      expect(session.permissionMode).toBe("full-auto");
    });

    it("reuses a foreign-lane CTO session and rebinds it onto the canonical lane", async () => {
      // The CTO is a single project-level thread (D5): a session left on a
      // non-canonical lane must be reused and rebound to the canonical lane
      // rather than forking a second parallel thread.
      const { service, sessionService } = createService();

      const legacy = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
        identityKey: "cto",
      });

      const canonical = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-2",
      });

      expect(canonical.id).toBe(legacy.id);
      expect(canonical.laneId).toBe("lane-1");
      expect(sessionService.get(legacy.id)?.laneId).toBe("lane-1");
      expect(sessionService.get(legacy.id)?.status).not.toBe("ended");

      const reused = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-2",
      });

      expect(reused.id).toBe(canonical.id);
      expect(reused.laneId).toBe("lane-1");
    });

    it("pins CTO execution state to the primary lane even when a foreign lane is requested", async () => {
      vi.mocked(runGit).mockImplementation(async (_args, opts) => ({
        stdout: String(opts?.cwd ?? "").includes(path.join(tmpRoot, "lane-2")) ? "lane-2-sha\n" : "lane-1-sha\n",
        stderr: "",
        exitCode: 0,
      }));

      const { service, sessionService } = createService();
      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-2",
      });

      expect(sessionService.setHeadShaStart).toHaveBeenLastCalledWith(session.id, "lane-1-sha");
    });

    it("does not wait for the best-effort HEAD lookup before creating a chat", async () => {
      let finishGit!: (result: { stdout: string; stderr: string; exitCode: number }) => void;
      vi.mocked(runGit).mockImplementation(() => new Promise<Awaited<ReturnType<typeof runGit>>>((resolve) => {
        finishGit = resolve;
      }));

      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      expect(session.id).toBeTruthy();
      expect(sessionService.setHeadShaStart).not.toHaveBeenCalled();

      finishGit({ stdout: "lane-1-sha\n", stderr: "", exitCode: 0 });
      await vi.waitFor(() => {
        expect(sessionService.setHeadShaStart).toHaveBeenCalledWith(session.id, "lane-1-sha");
      });
    });

    it("ignores native provider permission overrides for pinned identities on create", async () => {
      const { service } = createService();
      // Callers over IPC could previously pass through `claudePermissionMode:
      // "plan"` to keep a CTO session from ever running automatically — the
      // identity pin must strip these so full-auto still wins.
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "claude-sonnet-4-7",
        modelId: "claude-sonnet-4-7",
        identityKey: "cto",
        claudePermissionMode: "plan",
        interactionMode: "plan",
      });

      // `plan` must never be persisted on the claude native fields for a
      // pinned identity — otherwise the runtime will ignore full-auto at turn
      // start. We do not assert on the synthesized permissionMode here because
      // the top-level mock for mapPermissionToClaude collapses to "plan" in
      // this test file; the native fields are the real source of truth the
      // runtime consults.
      expect(session.claudePermissionMode).not.toBe("plan");
      expect(session.interactionMode).not.toBe("plan");
    });

    it("ignores native codex permission overrides for the CTO identity on create", async () => {
      // Locally map modes so full-auto => danger-full-access / never and the
      // default mapping (used when no permissionMode is passed) stays on the
      // on-request / read-only baseline. This lets us prove the IPC-provided
      // `codexApprovalPolicy: "untrusted"` / `codexSandbox: "read-only"` never
      // land on the session — the full-auto derivation is used instead.
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") return { approvalPolicy: "never", sandbox: "danger-full-access" };
        if (mode === "edit") return { approvalPolicy: "untrusted", sandbox: "workspace-write" };
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5-codex",
        modelId: "gpt-5-codex",
        identityKey: "cto",
        codexApprovalPolicy: "untrusted",
        codexSandbox: "read-only",
      });

      expect(session.codexApprovalPolicy).toBe("never");
      expect(session.codexSandbox).toBe("danger-full-access");
    });

    it("ignores native permission overrides for pinned identities on update", async () => {
      const { service } = createService();
      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-1",
      });
      const claudeBefore = session.claudePermissionMode;
      const opencodeBefore = session.opencodePermissionMode;

      const updated = await service.updateSession({
        sessionId: session.id,
        claudePermissionMode: "plan",
        interactionMode: "plan",
        codexApprovalPolicy: "untrusted",
        codexSandbox: "read-only",
        opencodePermissionMode: "plan",
      });

      // None of the stricter native modes should have landed on the session.
      expect(updated.interactionMode).not.toBe("plan");
      if (claudeBefore !== undefined) {
        expect(updated.claudePermissionMode).toBe(claudeBefore);
      }
      if (opencodeBefore !== undefined) {
        expect(updated.opencodePermissionMode).toBe(opencodeBefore);
      }
      expect(updated.codexApprovalPolicy).not.toBe("untrusted");
      expect(updated.codexSandbox).not.toBe("read-only");
    });
  });

  describe("CTO memory + model-switch-safe thread", () => {
    async function createCtoServices({ seedIntro = false }: { seedIntro?: boolean } = {}) {
      const adeDir = path.join(tmpRoot, ".ade");
      fs.mkdirSync(adeDir, { recursive: true });
      const db = await openFreshKvDb(path.join(adeDir, "ade.db"), createLogger() as any);
      const ctoMemoryService = createCtoMemoryService({ adeDir });
      const ctoStateService = createCtoStateService({
        db,
        projectId: "project-test",
        adeDir,
        ctoMemoryService,
      });
      if (seedIntro) {
        // The opening turn is dispatched for real, so it needs a runtime stream.
        vi.mocked(streamText).mockReturnValue({
          fullStream: (async function* () {
            yield { type: "finish", totalUsage: { inputTokens: 1, outputTokens: 1 } };
          })(),
        } as any);
      } else {
        // Creating a CTO session dispatches its opening turn. Tests that are not
        // about the intro must opt out: the send is fire-and-forget, so it would
        // otherwise outlive the test and hit a `streamText` mock that beforeEach
        // has already reset — surfacing as an unhandled rejection.
        ctoStateService.completeOnboardingStep("intro");
      }
      return { db, ctoStateService, ctoMemoryService };
    }

    it("persists a CTO model switch back into identity model preferences", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-1",
      });

      await service.updateSession({
        sessionId: session.id,
        modelId: "openai/gpt-5.5",
      });

      const prefs = ctoStateService.getIdentity().modelPreferences;
      expect(prefs?.modelId).toBe("openai/gpt-5.5");
      expect(prefs?.provider).toBe("codex");

      db.close();
    });

    // Race: several scouts live in one runtime. Ensures that land at once must
    // give each scout exactly one chat of its own, and leave the project's CTO
    // on its own botless chat.
    it("gives each scout one chat when ensures race, and one chat per scout", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const scoutA = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
      const scoutB = "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb";
      const scoutSet = (botId: string) => {
        const adeDir = path.join(tmpRoot, "bots-state", "memory", botId);
        fs.mkdirSync(adeDir, { recursive: true });
        const memory = createCtoMemoryService({ adeDir });
        const state = createCtoStateService({ db, projectId: botId, adeDir, ctoMemoryService: memory });
        return { botId, host: { kind: "machine" as const }, state, memory, learning: memory, accountCopy: null, kvSuffix: `:${botId}` };
      };
      const sets = [scoutSet(scoutA), scoutSet(scoutB)];
      const botServices = {
        get: (botId: string) => sets.find((set) => set.botId === botId) ?? null,
        forSession: () => null,
        list: () => sets,
      };
      const { service } = createService({ ctoStateService, ctoMemoryService, botServices });

      const [a1, b1, a2, b2, cto] = await Promise.all([
        service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1", botId: scoutA }),
        service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1", botId: scoutB }),
        service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1", botId: scoutA }),
        service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1", botId: scoutB }),
        service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" }),
      ]);

      expect(a2.id).toBe(a1.id);
      expect(b2.id).toBe(b1.id);
      expect(new Set([a1.id, b1.id, cto.id]).size).toBe(3);
      expect(a1.botId).toBe(scoutA);
      expect(b1.botId).toBe(scoutB);
      expect(cto.botId).toBeUndefined();
      expect((await service.listBotSessions(scoutA)).map((entry) => entry.sessionId)).toEqual([a1.id]);
      expect((await service.listBotSessions(scoutB)).map((entry) => entry.sessionId)).toEqual([b1.id]);
      expect((await service.listBotSessions()).map((entry) => entry.sessionId)).toEqual([cto.id]);

      // One home at a time: a scout the scope let go of (moved away, deleted)
      // has no services left here, and its chat refuses a send instead of running.
      sets.splice(sets.findIndex((set) => set.botId === scoutB), 1);
      await expect(service.sendMessage({ sessionId: b1.id, text: "Still there?" })).rejects.toThrow(/doesn't live on this computer/);

      db.close();
    });

    // Data-loss path: an older build's backup list becomes the CTO chat's
    // fallback chain once, and is never applied again.
    it("turns the CTO's stored backup list into its fallback chain once", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const preferencesPath = path.join(tmpRoot, ".ade", "cto", "preferences.json");
      fs.writeFileSync(preferencesPath, JSON.stringify({
        version: 1,
        fallbackModels: [
          { provider: "openai", model: "gpt-5.5", modelId: "openai/gpt-5.5", reasoningEffort: "high" },
          // Droid cannot be the CTO, and nothing names this one: both are dropped.
          { provider: "droid", model: "gpt-6-luna", modelId: "droid/gpt-6-luna" },
          { provider: "nobody", model: "no-such-model" },
        ],
        updatedAt: "2026-11-01T00:00:00.000Z",
      }));
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

      const chain = service.getFallbackChain({ sessionId: session.id }).fallbackChain;
      // The old list moved on every failure another model would not hit, so every trigger stays on.
      expect(chain).toMatchObject({
        end: "wait",
        returnWhenReset: true,
        triggers: ["usage_limit", "overloaded", "model_unavailable", "budget", "access", "cli_missing"],
      });
      expect(chain?.steps).toEqual([{ modelId: "openai/gpt-5.5", provider: "codex", reasoningEffort: "high" }]);
      expect(JSON.parse(fs.readFileSync(preferencesPath, "utf8")).fallbackModels).toBeUndefined();

      // The person clears the chain: the next load does not bring the old list back.
      service.setFallbackChain({ sessionId: session.id, chain: null });
      await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });
      expect(service.getFallbackChain({ sessionId: session.id }).fallbackChain).toBeNull();

      db.close();
    });

    // Data-loss path: an older build had the CTO on one of its backups at the
    // upgrade. The list becomes the chain after the main model (not after the
    // backup it runs on), the thread stays on that backup as the chain's
    // place, and the return that build planned stands.
    it("keeps an older CTO on the backup it was on when its list becomes the chain", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      ctoStateService.updateIdentity({
        modelPreferences: { provider: "claude", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5" },
      });
      const preferencesPath = path.join(tmpRoot, ".ade", "cto", "preferences.json");
      fs.writeFileSync(preferencesPath, JSON.stringify({
        version: 1,
        fallbackModels: [
          // No model names this one: left out before the chain's checks.
          { provider: "nobody", model: "no-such-model" },
          // The older build moved the thread here (its index 1).
          { provider: "openai", model: "gpt-5.5", modelId: "openai/gpt-5.5", reasoningEffort: "high" },
          { provider: "anthropic", model: "claude-haiku-5-5", modelId: "anthropic/claude-haiku-5-5" },
        ],
        updatedAt: "2026-11-01T00:00:00.000Z",
      }));
      const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });
      const sessionId = "cto-on-older-backup";
      sessionService.create({
        sessionId,
        laneId: "lane-1",
        toolType: "codex-chat",
        title: "CTO",
        startedAt: "2026-11-30T00:00:00.000Z",
      });
      const retryAt = Date.parse("2026-12-01T18:00:00.000Z");
      fs.mkdirSync(path.join(tmpRoot, ".ade", "cache", "chat-sessions"), { recursive: true });
      writePersistedChatState(sessionId, {
        version: 2,
        sessionId,
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        modelId: "openai/gpt-5.5",
        identityKey: "cto",
        ctoFallback: { index: 1, since: retryAt - 30 * 60_000, retryAt },
        updatedAt: "2026-11-30T00:00:05.000Z",
      });

      const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

      expect(session.id).toBe(sessionId);
      // Still on the backup: the reconcile to the main model did not run, and the chain stayed.
      expect(session.modelId).toBe("openai/gpt-5.5");
      const view = service.getFallbackChain({ sessionId });
      expect(view.fallbackChain?.steps).toEqual([
        { modelId: "openai/gpt-5.5", provider: "codex", reasoningEffort: "high" },
        { modelId: "anthropic/claude-haiku-5-5", provider: "claude" },
      ]);
      expect(view.fallbackChainState).toMatchObject({
        stepIndex: 0,
        origin: { provider: "claude", modelId: "anthropic/claude-sonnet-5" },
        returnAt: new Date(retryAt).toISOString(),
      });
      expect(JSON.parse(fs.readFileSync(preferencesPath, "utf8")).fallbackModels).toBeUndefined();
      // A second load changes nothing.
      await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });
      expect(service.getFallbackChain({ sessionId })).toMatchObject({
        modelId: "openai/gpt-5.5",
        fallbackChainState: { stepIndex: 0 },
      });

      // The person makes the backup it runs on its main model: that step leaves
      // the chain (a chain never lists its own model), the others stay, and
      // the thread is off any step.
      ctoStateService.updateIdentity({
        modelPreferences: { provider: "codex", model: "gpt-5.5", modelId: "openai/gpt-5.5", reasoningEffort: "high" },
      });
      await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });
      const settled = service.getFallbackChain({ sessionId });
      expect(settled.modelId).toBe("openai/gpt-5.5");
      expect(settled.fallbackChain?.steps).toEqual([{ modelId: "anthropic/claude-haiku-5-5", provider: "claude" }]);
      expect(settled.fallbackChainState?.stepIndex ?? null).toBeNull();
      expect(settled.fallbackChainState?.origin ?? null).toBeNull();

      db.close();
    });

    // Data-loss path: a chain carried over for the CTO's main model waits for
    // the reconcile that puts the thread on that model. A restart in between
    // must not turn that reconcile into a person's pick that removes it.
    it("keeps a carried-over CTO chain across a restart before its reconcile", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      ctoStateService.updateIdentity({
        modelPreferences: { provider: "claude", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5" },
      });
      const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });
      const sessionId = "cto-carried-chain";
      sessionService.create({
        sessionId,
        laneId: "lane-1",
        toolType: "codex-chat",
        title: "CTO",
        startedAt: "2026-11-30T00:00:00.000Z",
      });
      fs.mkdirSync(path.join(tmpRoot, ".ade", "cache", "chat-sessions"), { recursive: true });
      // As the carry-over left it on disk: the chain is in, the reconcile is not.
      writePersistedChatState(sessionId, {
        version: 2,
        sessionId,
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        modelId: "openai/gpt-5.5",
        identityKey: "cto",
        fallbackChain: {
          steps: [{ modelId: "openai/gpt-5.5", provider: "codex", reasoningEffort: "high" }],
          end: "wait",
          returnWhenReset: true,
          updatedAt: "2026-11-30T00:00:04.000Z",
        },
        ctoChainAdoptedAwaitingReconcile: true,
        updatedAt: "2026-11-30T00:00:05.000Z",
      });

      const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

      expect(session.modelId).toBe("anthropic/claude-sonnet-5");
      expect(service.getFallbackChain({ sessionId }).fallbackChain?.steps).toEqual([
        { modelId: "openai/gpt-5.5", provider: "codex", reasoningEffort: "high" },
      ]);
      // Done waiting, on disk too: a later main-model change is the person's.
      expect(readPersistedChatState(sessionId).ctoChainAdoptedAwaitingReconcile).toBeUndefined();

      db.close();
    });

    it("refuses to move the CTO onto a provider that cannot steer a live turn", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-1",
      });
      const providerBefore = session.provider;

      // Droid can only stage a mid-turn message, which is the one thing a CTO
      // thread cannot live with: it would hold every child report until the
      // turn ends. The switch is refused, so the CTO and its stored preference
      // stay where they were.
      await expect(service.updateSession({
        sessionId: session.id,
        modelId: "droid/gpt-6-luna",
      })).rejects.toThrow(/steer a live turn/);

      expect((await service.getSessionSummary(session.id))?.provider).toBe(providerBefore);
      expect(ctoStateService.getIdentity().modelPreferences?.modelId).not.toBe("droid/gpt-6-luna");

      db.close();
    });

    // A scout in the bots scope (its chat carries its id) runs on the same
    // providers as the project's CTO, OpenCode included: an OpenCode scout's
    // shell names its own chat (checked live 2026-12-03).
    it("lets a bots-scope scout run on OpenCode, as the project's CTO does", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const scoutId = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
      const adeDir = path.join(tmpRoot, "bots-state", "memory", scoutId);
      fs.mkdirSync(adeDir, { recursive: true });
      const memory = createCtoMemoryService({ adeDir });
      const state = createCtoStateService({ db, projectId: scoutId, adeDir, ctoMemoryService: memory });
      const set = { botId: scoutId, host: { kind: "machine" as const }, state, memory, learning: memory, accountCopy: null, kvSuffix: `:${scoutId}` };
      const { service } = createService({
        ctoStateService,
        ctoMemoryService,
        botServices: { get: (botId: string) => (botId === scoutId ? set : null), forSession: () => null, list: () => [set] },
      });
      const openCodeModel = "opencode/anthropic/claude-sonnet-5";

      const scout = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1", botId: scoutId });
      await service.updateSession({ sessionId: scout.id, modelId: openCodeModel });
      expect((await service.getSessionSummary(scout.id))?.provider).toBe("opencode");
      // A queue-only provider stays refused for a scout, as for the CTO.
      await expect(service.updateSession({ sessionId: scout.id, modelId: "droid/gpt-6-luna" })).rejects.toThrow(/steer a live turn/);
      expect((await service.getSessionSummary(scout.id))?.provider).toBe("opencode");

      service.forceDisposeAll();
      db.close();
    });

    it("keeps CTO full access when a model switch crosses providers", async () => {
      vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
        if (mode === "full-auto") return { approvalPolicy: "never", sandbox: "danger-full-access" };
        return { approvalPolicy: "on-request", sandbox: "read-only" };
      });
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      try {
        const { service } = createService({ ctoStateService, ctoMemoryService });
        const session = await service.ensureIdentitySession({
          identityKey: "cto",
          laneId: "lane-1",
        });

        const updated = await service.updateSession({
          sessionId: session.id,
          modelId: "openai/gpt-5.5",
        });

        expect(updated.provider).toBe("codex");
        expect(updated.permissionMode).toBe("full-auto");
        expect(updated.codexApprovalPolicy).toBe("never");
        expect(updated.codexSandbox).toBe("danger-full-access");
        expect(ctoStateService.getIdentity().modelPreferences?.modelId).toBe("openai/gpt-5.5");
      } finally {
        db.close();
      }
    });

    it("injects durable memory into the CTO reconstruction context", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      ctoMemoryService.remember({ note: "The build long-pole is the Windows runner." });
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const session = await service.ensureIdentitySession({
        identityKey: "cto",
        laneId: "lane-1",
      });

      // ensureIdentitySession refreshes the reconstruction context; the durable
      // memory fact must be present so it survives a fresh provider thread.
      const reconstruction = ctoStateService.buildMemoryContextSections().map((section) => section.text).join("\n");
      expect(reconstruction).toContain("## Notes (project)");
      expect(reconstruction).toContain("The build long-pole is the Windows runner.");
      expect(session.identityKey).toBe("cto");

      db.close();
    });

    /**
     * The CTO prefix is two halves with very different lifetimes, and only one
     * of them is worth re-sending. The immutable half (doctrine, the ADE
     * architecture document, the capability manifest) is ~21 KB that a live
     * provider thread already holds; re-staging it every turn grew a real CTO
     * thread from 46k to 237k input tokens in 18 turns and tripped Codex
     * auto-compaction.
     */
    /**
     * One Claude SDK double for every test in this block, typed at the seam
     * rather than cast to `any` at each site: the handle shape is the contract
     * these tests depend on, and three hand-rolled copies of it drift.
     */
    function installClaudeSdkDouble(args: {
      sessionId: string;
      send: ReturnType<typeof vi.fn>;
      stream: ReturnType<typeof vi.fn>;
    }): void {
      const sdkHandle = {
        send: args.send,
        stream: args.stream,
        close: vi.fn(),
        sessionId: args.sessionId,
        setPermissionMode: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof claudeSdkCreateSessionCompat>;
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(sdkHandle);
      vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(sdkHandle);
    }

    function mockClaudeCtoSdk() {
      const send = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield { type: "system", subtype: "init", session_id: "sdk-cto-prefix", slash_commands: [] };
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
          return;
        }
        yield {
          type: "assistant",
          session_id: "sdk-cto-prefix",
          message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
        };
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
      })());
      installClaudeSdkDouble({ sessionId: "sdk-cto-prefix", send, stream });
      return send;
    }

    it("stages the CTO's prefix once per provider thread, and each part of its memory again only when it changes", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      ctoMemoryService.remember({ note: "The build long-pole is the Windows runner." });
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });
      const turn = async (text: string): Promise<string> => {
        send.mockClear();
        await service.sendMessage({ sessionId: session.id, text });
        await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
        return String(send.mock.calls.at(-1)?.[0] ?? "");
      };

      const first = await turn("What is on fire?");
      expect(first).toContain("CTO Runtime Identity");
      expect(first).toContain("Immutable DAEX doctrine");
      expect(first).toContain("DAEX Architecture");
      expect(first).toContain("CTO Context");
      expect(first).toContain("## Rules");
      expect(first).toContain("The build long-pole is the Windows runner.");
      expect(first).toContain("## Open work");
      expect(first).toContain("- Running now:");
      // Status is never sent with a message; the CTO reads it with a tool.
      expect(first).not.toContain("Project status (captured");

      // Turn two talks to the same Claude SDK session, which holds all of the
      // above verbatim. Only the person's clock rides again.
      const second = await turn("And now?");
      for (const held of ["CTO Runtime Identity", "Immutable DAEX doctrine", "DAEX Architecture", "CTO Context", "## Rules", "## Notes (project)", "## Open work", "- Running now:"]) {
        expect(second).not.toContain(held);
      }
      expect(second).toContain("The person's time:");

      // A changed rule re-sends the rules, and nothing else of the memory.
      ctoMemoryService.addRule({ rule: "Never merge on a Friday", why: "nobody watches the deploy." });
      const third = await turn("Noted?");
      expect(third).toContain("## Rules");
      expect(third).toContain("Never merge on a Friday");
      expect(third).not.toContain("## Notes (project)");
      expect(third).not.toContain("CTO Context");
      expect(third).not.toContain("CTO Runtime Identity");

      // The prompt changing under a live thread re-stages the static block on
      // the very next turn, and the identity lines that name it.
      ctoStateService.updateIdentity({ name: "Ada" });
      const fourth = await turn("Who are you?");
      expect(fourth).toContain("CTO Runtime Identity");
      expect(fourth).toContain("You are Ada.");
      expect(fourth).toContain("- Name: Ada");
      expect(fourth).not.toContain("## Rules");

      const fifth = await turn("Carry on.");
      expect(fifth).not.toContain("CTO Runtime Identity");
      expect(fifth).not.toContain("CTO Context");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * Codex is the one provider that cuts the prefix to a size budget (its
     * app-server input cap), keeping the tail. A section the cut ate was never
     * heard, so it must ride the next send; one that survived must not.
     */
    it("re-sends the CTO sections a budget cut and only those", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        identityKey: "cto",
      });
      mockState.codexRequestPayloads = [];
      const turnStarts = () => mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start");
      const contextOf = (index: number): string => {
        const input = (turnStarts()[index]?.params as { input?: Array<{ text?: unknown }> } | undefined)?.input ?? [];
        return input.map((entry) => (typeof entry.text === "string" ? entry.text : "")).join("\n");
      };

      // A message near the cap leaves room for only the last lines of the prefix.
      const big = `${"x".repeat(1_048_576 - 1_200)} end`;
      await service.sendMessage({ sessionId: session.id, text: big });
      await vi.waitFor(() => { expect(turnStarts().length).toBeGreaterThanOrEqual(1); });
      const cut = contextOf(0);
      // The identity section starts before the cut (its first lines are
      // gone), so it was not heard whole and counts as not delivered.
      expect(cut).not.toContain("CTO Runtime Identity");
      expect(cut).not.toContain("CTO Context");
      expect(cut).toContain("- Running now:");
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { id: `turn-${mockState.codexTurnCounter}`, status: "completed" } },
      });

      await service.sendMessage({ sessionId: session.id, text: "And now?" });
      await vi.waitFor(() => { expect(turnStarts().length).toBeGreaterThanOrEqual(2); });
      const next = contextOf(1);
      expect(next).toContain("CTO Runtime Identity");
      expect(next).toContain("CTO Context");
      expect(next).not.toContain("- Running now:");

      service.forceDisposeAll();
      db.close();
    });

    it("re-stages the CTO's immutable prefix onto a thread that has never seen it", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });
      const turn = async (sessionId: string, text: string): Promise<string> => {
        send.mockClear();
        await service.sendMessage({ sessionId, text });
        await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
        return String(send.mock.calls.at(-1)?.[0] ?? "");
      };

      expect(await turn(session.id, "First.")).toContain("CTO Runtime Identity");
      expect(await turn(session.id, "Second.")).not.toContain("CTO Runtime Identity");

      // A fresh provider thread is a model that has been told nothing. The
      // reconstruction context has to be complete again, on the same session.
      expect((await service.refreshCtoContext()).refreshed).toBe(true);
      const afterRefresh = await turn(session.id, "Still there?");
      expect(afterRefresh).toContain("CTO Runtime Identity");
      expect(afterRefresh).toContain("DAEX Architecture");
      expect(afterRefresh).toContain("CTO Context");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * The doc claims the static block re-stages on "rotation, handoff, resume
     * onto a new thread, provider/model switch, fresh session". Rotation is
     * pinned above; these pin the rest, because every one of them is a claim
     * about a thread that has been told nothing, and an unpinned claim about a
     * ~21 KB block is how the CTO silently loses its own role on a provider.
     */
    it("re-stages the CTO's immutable prefix after a provider handoff", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "First." });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).toContain("CTO Runtime Identity");

      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "Second." });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).not.toContain("CTO Runtime Identity");

      // The handoff moves the same ADE chat onto a codex thread that has never
      // heard a word of it — including the doctrine that makes it the CTO.
      mockState.codexRequestPayloads = [];
      await service.updateSession({ sessionId: session.id, modelId: "openai/gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "Still there?" });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const handedOff = JSON.stringify(turnStart?.params ?? {});
      expect(handedOff).toContain("CTO Runtime Identity");
      expect(handedOff).toContain("DAEX Architecture");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * A restart wipes the in-memory staging, and the resumed chat may or may
     * not land on the same provider thread. Re-sending ~21 KB once after a
     * restart is the cheap side of that bet; leaving a thread believing it was
     * told its own doctrine is not.
     */
    it("re-stages the CTO's immutable prefix on a resume after a restart", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "First." });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).toContain("CTO Runtime Identity");
      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "Second." });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).not.toContain("CTO Runtime Identity");
      service.forceDisposeAll();

      const resumed = createService({ ctoStateService, ctoMemoryService }).service;
      await resumed.resumeSession({ sessionId: session.id });
      send.mockClear();
      await resumed.runSessionTurn({ sessionId: session.id, text: "After the restart.", timeoutMs: 15_000 });
      const afterResume = String(send.mock.calls.at(-1)?.[0] ?? "");
      expect(afterResume).toContain("CTO Runtime Identity");
      expect(afterResume).toContain("CTO Context");

      resumed.forceDisposeAll();
      db.close();
    });

    /**
     * A same-provider model switch that keeps the SDK session is NOT a new
     * thread: the model on the other end still holds the doctrine verbatim, so
     * the block stays put. This is pinned because the obvious reading of "model
     * switch re-stages" would have it re-sent on every reasoning-tier change.
     */
    it("keeps the CTO's immutable prefix off a model switch that keeps the thread", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "First." });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).toContain("CTO Runtime Identity");

      await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-opus-4-8" });
      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "After the switch." });
      // The switch also fires an initialization probe on the same handle, so the
      // turn is found by its text rather than by being the last call.
      await vi.waitFor(() => {
        expect(send.mock.calls.some((call) => String(call[0] ?? "").includes("After the switch."))).toBe(true);
      });
      const afterSwitch = String(
        send.mock.calls.map((call) => String(call[0] ?? "")).find((text) => text.includes("After the switch.")) ?? "",
      );
      // The running-model line moved, so it rides again.
      expect(afterSwitch).toContain("- Running now:");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * A CTO model switch on OpenCode drops the provider session, so the next
     * send opens a new one. The CTO rebuilds its context before the runtime
     * starts. That thread has never seen the conversation, and its id
     * is unknown until after the first send, so only the teardown can know the
     * tail is owed.
     */
    it("keeps the CTO's OpenCode session across a model switch, with no tail re-sent", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        ctoStateService,
        ctoMemoryService,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
        identityKey: "cto",
      });
      const turn = async (text: string): Promise<{ sessionID: string; text?: string }> => {
        const before = events.filter((entry) => entry.event.type === "done").length;
        mockState.openCodePromptCalls.length = 0;
        await service.sendMessage({ sessionId: session.id, text }, { awaitDispatch: true });
        await vi.waitFor(() => {
          expect(mockState.openCodePromptCalls).toHaveLength(1);
          expect(events.filter((entry) => entry.event.type === "done").length).toBeGreaterThan(before);
        });
        return mockState.openCodePromptCalls[0]!;
      };

      await turn("Remember the code word KIWI-7.");
      // A thread that has run a turn: its key is a real id and nothing is armed.
      await turn("Got it?");
      const settled = await turn("Good.");
      expect(settled.text).not.toContain("Recent Conversation Tail");
      await service.updateSession({ sessionId: session.id, modelId: "opencode/anthropic/claude-sonnet-5" });
      const afterSwitch = await turn("Which code word did I give you?");

      // The same session goes on under the new model; it already holds the
      // conversation, so nothing of it is sent again.
      expect(afterSwitch.sessionID).toBe(settled.sessionID);
      expect(afterSwitch.text).not.toContain("Recent Conversation Tail");
      expect(afterSwitch.text).not.toContain("KIWI-7");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * A provider-side conversation reset opens a brand-new Claude conversation
     * under the SAME runtime handle. Nothing the staging looks at moves — the
     * handle is the thread's identity of last resort — so the doctrine that
     * makes this thread the CTO was never re-sent, and it went on answering as
     * a generic coding agent with nothing in the product saying so.
     */
    it("re-stages the CTO's immutable prefix after a provider-side conversation reset", async () => {
      const send = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      let emitConversationReset = false;
      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield { type: "system", subtype: "init", session_id: "sdk-cto-reset-1", slash_commands: [] };
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
          return;
        }
        if (emitConversationReset) {
          emitConversationReset = false;
          // Claude discarded the conversation and named its replacement.
          yield { type: "conversation_reset", new_conversation_id: "sdk-cto-reset-2" };
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
          return;
        }
        yield {
          type: "assistant",
          session_id: "sdk-cto-reset-1",
          message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
        };
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
      })());
      installClaudeSdkDouble({ sessionId: "sdk-cto-reset-1", send, stream });

      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });
      const turn = async (text: string): Promise<string> => {
        send.mockClear();
        await service.sendMessage({ sessionId: session.id, text });
        await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
        return String(send.mock.calls.at(-1)?.[0] ?? "");
      };

      expect(await turn("What is on fire?")).toContain("CTO Runtime Identity");
      expect(await turn("And now?")).not.toContain("CTO Runtime Identity");

      // This turn is the one the provider resets under.
      emitConversationReset = true;
      await turn("Carry on.");
      await vi.waitFor(() => { expect(emitConversationReset).toBe(false); });

      const afterReset = await turn("Who are you?");
      expect(afterReset).toContain("CTO Runtime Identity");
      expect(afterReset).toContain("DAEX Architecture");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * The other way a Claude thread ends under us: not a reset the provider
     * announces, but a resume onto a thread that is simply gone. The recovery
     * clears the SDK session id and the next send opens a brand new
     * conversation — which has been told none of the doctrine.
     */
    it("re-stages the CTO's immutable prefix after Claude's thread goes missing", async () => {
      const send = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      let failWithMissingThread = false;
      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield { type: "system", subtype: "init", session_id: "sdk-cto-missing", slash_commands: [] };
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
          return;
        }
        if (failWithMissingThread) {
          failWithMissingThread = false;
          throw new Error("No conversation found with session ID sdk-cto-missing");
        }
        yield {
          type: "assistant",
          session_id: "sdk-cto-missing",
          message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
        };
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
      })());
      installClaudeSdkDouble({ sessionId: "sdk-cto-missing", send, stream });

      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });
      const turn = async (text: string): Promise<string> => {
        send.mockClear();
        await service.sendMessage({ sessionId: session.id, text });
        await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
        return String(send.mock.calls.at(-1)?.[0] ?? "");
      };

      expect(await turn("What is on fire?")).toContain("CTO Runtime Identity");
      expect(await turn("And now?")).not.toContain("CTO Runtime Identity");

      // The turn the thread goes missing under. It fails, and ADE rebuilds the
      // thread by itself. The new thread has heard nothing, so the rebuild
      // states the CTO's prefix again.
      send.mockClear();
      failWithMissingThread = true;
      try {
        await service.sendMessage({ sessionId: session.id, text: "Carry on." });
      } catch {
        // The failure is the point; the recovery is what is under test.
      }
      await vi.waitFor(() => {
        const restated = send.mock.calls.map((call) => String(call[0])).find((text) => text.includes("CTO Runtime Identity"));
        expect(restated).toContain("DAEX Architecture");
      });
      expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({ state: "reconstructed" });

      service.forceDisposeAll();
      db.close();
    });

    /**
     * Droid can hand back a DIFFERENT session id on a re-ready of a runtime
     * that otherwise survived — same handle, new conversation on the other end.
     * Nothing else watches the id, so nothing else would notice.
     */
    it("re-stages the CTO's immutable prefix when Droid re-readies onto a new session id", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "droid",
        model: "custom:claude-sonnet-5-thinking-32000",
        modelId: "droid/custom:claude-sonnet-5-thinking-32000",
        identityKey: "cto",
      });
      const turn = async (text: string): Promise<string> => {
        const before = mockState.droidPromptCalls.length;
        await service.sendMessage({ sessionId: session.id, text });
        await vi.waitFor(() => {
          expect(mockState.droidPromptCalls.length).toBeGreaterThan(before);
        });
        return String(mockState.droidPromptCalls.at(-1)?.promptText ?? "");
      };

      expect(await turn("What is on fire?")).toContain("CTO Runtime Identity");
      expect(await turn("And now?")).not.toContain("CTO Runtime Identity");

      // Same pooled connection, new conversation id.
      const pooled = mockState.droidPooled;
      pooled.bridge.onReady?.({
        sessionId: "droid-sdk-session-re-readied",
        currentModelId: pooled.currentModelId,
        availableModels: [],
      });

      expect(await turn("Who are you?")).toContain("CTO Runtime Identity");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * The tail rule, on the provider whose thread id lives on the session
     * rather than in a runtime handle. A live intact codex thread holds the
     * conversation verbatim; replaying 40 turns of it every send is what walks
     * a long CTO thread into auto-compaction.
     */
    it("sends no conversation tail to a live intact codex thread", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        identityKey: "cto",
      });

      mockState.codexRequestPayloads = [];
      const turnStarts = () => mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start");
      // The mock names turns `turn-<n>`; settling one is what lets the next
      // send start a turn of its own rather than steer into the live one.
      const settleCodexTurn = (index: number): void => {
        mockState.emitCodexPayload({
          jsonrpc: "2.0",
          method: "turn/completed",
          params: { turn: { id: `turn-${index}`, status: "completed" } },
        });
      };

      await service.sendMessage({ sessionId: session.id, text: "What is on fire?" });
      await vi.waitFor(() => { expect(turnStarts().length).toBeGreaterThanOrEqual(1); });
      settleCodexTurn(mockState.codexTurnCounter);

      // Turn two is the one send that can still carry the tail: the thread was
      // armed while it had no name and turn one had no conversation to put in
      // it, and arming is sticky until a send actually delivers the section.
      await service.sendMessage({ sessionId: session.id, text: "And now?" });
      await vi.waitFor(() => { expect(turnStarts().length).toBeGreaterThanOrEqual(2); });
      settleCodexTurn(mockState.codexTurnCounter);

      await service.sendMessage({ sessionId: session.id, text: "Carry on." });
      await vi.waitFor(() => { expect(turnStarts().length).toBeGreaterThanOrEqual(3); });
      const third = JSON.stringify(turnStarts()[2]?.params ?? {});
      expect(third).toContain("Carry on.");
      expect(third).not.toContain("Recent Conversation Tail");
      // And the doctrine does not ride again either — same thread, same rule.
      expect(third).not.toContain("CTO Runtime Identity");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * `runSessionTurn` is the headless path (wakes, routines). It follows the
     * same rule as a person's message: a section the thread already holds does
     * not ride again, and one that changed does.
     */
    it("stages the CTO's memory on the headless turn path by the same rule", async () => {
      const send = mockClaudeCtoSdk();
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      // Turn one goes through the interactive path and stages everything.
      send.mockClear();
      await service.sendMessage({ sessionId: session.id, text: "What is on fire?" });
      await vi.waitFor(() => { expect(send).toHaveBeenCalled(); });
      expect(String(send.mock.calls.at(-1)?.[0] ?? "")).toContain("CTO Runtime Identity");

      // Turn two is headless, on the same intact thread, after a note changed.
      ctoMemoryService.remember({ note: "Releases go out on Tuesdays." });
      send.mockClear();
      await service.runSessionTurn({ sessionId: session.id, text: "And now?", timeoutMs: 15_000 });
      const headless = String(send.mock.calls.at(-1)?.[0] ?? "");

      expect(headless).toContain("Releases go out on Tuesdays.");
      expect(headless).toContain("The person's time:");
      expect(headless).not.toContain("CTO Context");
      expect(headless).not.toContain("## Open work");
      expect(headless).not.toContain("CTO Runtime Identity");

      service.forceDisposeAll();
      db.close();
    });

    /**
     * The tempting shortcut is "codex already gets the doctrine in its
     * developer instructions, so skip the thread item entirely". It does not:
     * `buildCodexDeveloperInstructions` builds the generic coding-agent prompt,
     * and the CTO doctrine and capability manifest exist in exactly one place —
     * the static context block. Dropping it for codex would have silently taken
     * the CTO's whole role away on that provider.
     */
    it("does not carry the CTO doctrine in codex developer instructions", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
      const { service } = createService({ ctoStateService, ctoMemoryService });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        identityKey: "cto",
      });
      mockState.codexRequestPayloads = [];

      await service.sendMessage({ sessionId: session.id, text: "What is on fire?" });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      const threadStart = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/start");
      const developerInstructions = String(
        (threadStart?.params as Record<string, unknown> | undefined)?.developerInstructions ?? "",
      );
      expect(developerInstructions.length).toBeGreaterThan(0);
      expect(developerInstructions).not.toContain("Immutable DAEX doctrine");
      expect(developerInstructions).not.toContain("DAEX operator tools");

      const turnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      expect(JSON.stringify(turnStart?.params ?? {})).toContain("CTO Runtime Identity");

      service.forceDisposeAll();
      db.close();
    });

    // A freshly created CTO thread used to open on a blank screen. It now seeds
    // one real, visible first turn. The flag lives in onboarding state so it
    // survives restarts and cannot fire twice.
    it("seeds a visible intro turn when the CTO thread is first created", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices({ seedIntro: true });
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

      await waitForCondition(
        () => ctoStateService.getOnboardingState().completedSteps.includes("intro"),
        "CTO intro turn to be seeded",
      );

      // The turn is a real, visible user message — not a fabricated assistant
      // entry — so it must show up in the transcript as the user's own text.
      const { entries } = await service.getChatTranscript({ sessionId: session.id });
      const introTurns = entries.filter(
        (entry) => entry.role === "user" && entry.text.includes("Introduce yourself"),
      );
      expect(introTurns).toHaveLength(1);

      db.close();
    });

    it("does not re-seed the intro turn when an existing CTO thread is reused", async () => {
      const { db, ctoStateService, ctoMemoryService } = await createCtoServices({ seedIntro: true });
      const { service } = createService({ ctoStateService, ctoMemoryService });

      const first = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });
      await waitForCondition(
        () => ctoStateService.getOnboardingState().completedSteps.includes("intro"),
        "CTO intro turn to be seeded",
      );

      const reused = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });
      expect(reused.id).toBe(first.id);

      // Assert on dispatched turns, not the onboarding marker:
      // completeOnboardingStep is idempotent, so a marker count would hold even
      // if a second intro were sent. A reused thread already has content, so a
      // second opening turn would land mid-conversation.
      const { entries } = await service.getChatTranscript({ sessionId: reused.id });
      const introTurns = entries.filter(
        (entry) => entry.role === "user" && entry.text.includes("Introduce yourself"),
      );
      expect(introTurns).toHaveLength(1);

      db.close();
    });

    describe("getCtoAttention", () => {
      it("reports idle without creating a CTO session or a primary lane", async () => {
        const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
        const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });

        const before = sessionService.list({}).length;
        const attention = await service.getCtoAttention();

        expect(attention).toEqual({ status: "idle", awaitingInput: false, since: null });
        // The invariant that matters: drawing a badge must not materialize a
        // lane and a chat session as a side effect.
        expect(sessionService.list({}).length).toBe(before);

        db.close();
      });

      it("reports awaiting input when the CTO thread raises a hand", async () => {
        const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
        const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });
        const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

        expect(await service.getCtoAttention()).toEqual({ status: "idle", awaitingInput: false, since: null });

        // `ade chat ask` raises a hand on the backing session row — a separate
        // signal from the chat-level `awaitingInput` waiter, and the one a
        // hidden thread would otherwise have no way to surface.
        const row = sessionService.get(session.id)!;
        expect(row, "CTO session row").toBeTruthy();
        row.attentionRequestedAt = new Date().toISOString();
        const attention = await service.getCtoAttention();

        expect(attention.status).toBe("awaiting-input");
        expect(attention.awaitingInput).toBe(true);
        expect(attention.since).toBeTruthy();

        db.close();
      });

      it("clears once the hand-raise is resolved", async () => {
        const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
        const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });
        const session = await service.ensureIdentitySession({ identityKey: "cto", laneId: "lane-1" });

        const row = sessionService.get(session.id)!;
        expect(row, "CTO session row").toBeTruthy();
        row.attentionRequestedAt = new Date().toISOString();
        expect((await service.getCtoAttention()).awaitingInput).toBe(true);

        row.attentionRequestedAt = null;
        const attention = await service.getCtoAttention();

        expect(attention.status).toBe("idle");
        expect(attention.awaitingInput).toBe(false);
        expect(attention.since).toBeNull();

        db.close();
      });

      it("reports unknown instead of falsely clearing when the session scan fails", async () => {
        const { db, ctoStateService, ctoMemoryService } = await createCtoServices();
        const { service, sessionService } = createService({ ctoStateService, ctoMemoryService });
        vi.spyOn(sessionService, "list").mockImplementationOnce(() => {
          throw new Error("temporary session store failure");
        });

        await expect(service.getCtoAttention()).resolves.toEqual({
          status: "unknown",
          awaitingInput: false,
          since: null,
        });

        db.close();
      });
    });
  });

  describe("identity continuity", () => {
    it("replays persisted continuity context after resuming an identity session", async () => {
      const send = vi.fn().mockResolvedValue(undefined);
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall <= 2) {
          yield {
            type: "system",
            subtype: "init",
            session_id: `sdk-session-${streamCall}`,
            slash_commands: [],
          };
          yield {
            type: "result",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
          return;
        }

        yield {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Acknowledged" }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        };
        yield {
          type: "result",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      })());
      const sdkHandle = {
        send,
        stream,
        close: vi.fn(),
        sessionId: "sdk-session-1",
        setPermissionMode,
      } as any;
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(sdkHandle);
      vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(sdkHandle);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      const persisted = readPersistedChatState(session.id);
      writePersistedChatState(session.id, {
        ...persisted,
        recentConversationEntries: [
          { role: "user", text: "What lane should frontend use?" },
          { role: "assistant", text: "Use the primary-hosted coordinator first." },
        ],
      });

      const resumed = createService().service;
      await resumed.resumeSession({ sessionId: session.id });
      await new Promise((resolve) => setTimeout(resolve, 20));
      send.mockClear();

      const result = await resumed.runSessionTurn({
        sessionId: session.id,
        text: "What should we do next?",
        timeoutMs: 15_000,
      });

      expect(result.sessionId).toBe(session.id);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.stringContaining("Person: What lane should frontend use?"));
      expect(send).toHaveBeenCalledWith(expect.stringContaining("CTO: Use the primary-hosted coordinator first."));
    });

    it("reconstructs recent conversation tail for non-identity Claude sessions after resume", async () => {
      const send = vi.fn().mockResolvedValue(undefined);
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-session-non-identity",
            slash_commands: [],
          };
          yield {
            type: "result",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
          return;
        }

        yield {
          type: "assistant",
          session_id: "sdk-session-non-identity",
          message: {
            content: [{ type: "text", text: "We should keep the lane state intact." }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        };
        yield {
          type: "result",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      })());
      const sdkHandle = {
        send,
        stream,
        close: vi.fn(),
        sessionId: "sdk-session-non-identity",
        setPermissionMode,
      } as any;
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(sdkHandle);
      vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(sdkHandle);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      const persisted = readPersistedChatState(session.id);
      writePersistedChatState(session.id, {
        ...persisted,
        recentConversationEntries: [
          { role: "user", text: "Can you keep the lane warm?" },
          { role: "assistant", text: "Yes, I will keep the lane session alive." },
        ],
      });

      const resumed = createService().service;
      await resumed.resumeSession({ sessionId: session.id });
      await new Promise((resolve) => setTimeout(resolve, 20));
      send.mockClear();

      const result = await resumed.runSessionTurn({
        sessionId: session.id,
        text: "What changed?",
        timeoutMs: 15_000,
      });

      expect(result.sessionId).toBe(session.id);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.stringContaining("Recent Conversation Tail"));
      expect(send).toHaveBeenCalledWith(expect.stringContaining("User: Can you keep the lane warm?"));
      expect(send).toHaveBeenCalledWith(expect.stringContaining("Assistant: Yes, I will keep the lane session alive."));
      expect(send).not.toHaveBeenCalledWith(expect.stringContaining("Continuity Summary"));

      // The tail is re-orientation for a thread that never saw those turns. The
      // SDK session is unchanged now, so it holds the conversation verbatim and
      // replaying the tail again is pure duplicated input tokens.
      send.mockClear();
      await resumed.runSessionTurn({
        sessionId: session.id,
        text: "And now?",
        timeoutMs: 15_000,
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalledWith(expect.stringContaining("Recent Conversation Tail"));
    });

    it("recreates Claude sessions fresh when a resumed SDK session rejects bypassPermissions", async () => {
      let initialStreamCall = 0;
      const initialSession = {
        send: vi.fn().mockResolvedValue(undefined),
        stream: vi.fn(() => (async function* () {
          initialStreamCall += 1;
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-initial",
            slash_commands: [],
          };
          if (initialStreamCall > 1) {
            yield {
              type: "assistant",
              session_id: "sdk-initial",
              message: {
                content: [{ type: "text", text: "Primed" }],
                usage: { input_tokens: 1, output_tokens: 1 },
              },
            };
          }
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
        })()),
        close: vi.fn(),
        sessionId: "sdk-initial",
        setPermissionMode: vi.fn().mockResolvedValue(undefined),
      };
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(initialSession as any);

      const scheduledWork = createScheduledWorkDb();
      const { service, sessionService } = createService({ db: scheduledWork.db });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "prime",
        timeoutMs: 15_000,
      });
      const persistedAfterPrime = readPersistedChatState(session.id);
      expect(persistedAfterPrime.lastLaneDirectiveKey).toBeTruthy();
      await service.dispose({ sessionId: session.id });
      sessionService.reopen(session.id);

      writePersistedChatState(session.id, {
        ...persistedAfterPrime,
        sdkSessionId: "sdk-stale",
        lastLaneDirectiveKey: persistedAfterPrime.lastLaneDirectiveKey,
        claudePermissionMode: "bypassPermissions",
        permissionMode: "full-auto",
      });
      scheduledWork.db.setJson(SCHEDULED_WORK_STATE_KEY, {
        version: 1,
        schedules: [storedWakeup(session.id, {
          provider: "claude",
          providerSessionId: "sdk-stale",
          providerScheduleId: "provider-stale-wakeup",
          durable: true,
        })],
        pausedSessionIds: [],
      });

      const staleSession = {
        send: vi.fn().mockResolvedValue(undefined),
        stream: vi.fn(),
        close: vi.fn(),
        sessionId: "sdk-stale",
        setPermissionMode: vi.fn().mockRejectedValue(new Error("mode rejected")),
      };
      const freshSession = {
        send: vi.fn().mockResolvedValue(undefined),
        stream: vi.fn(() => (async function* () {
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-fresh",
            slash_commands: [],
          };
          yield {
            type: "assistant",
            session_id: "sdk-fresh",
            message: {
              content: [{ type: "text", text: "Recovered" }],
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
          yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
        })()),
        close: vi.fn(),
        sessionId: "sdk-fresh",
        setPermissionMode: vi.fn().mockResolvedValue(undefined),
      };
      vi.mocked(claudeSdkResumeSessionCompat).mockReset();
      vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(staleSession as any);
      vi.mocked(claudeSdkCreateSessionCompat).mockReset();
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(freshSession as any);

      const resumed = createService({ db: scheduledWork.db }).service;
      await resumed.resumeSession({ sessionId: session.id });
      const result = await resumed.runSessionTurn({
        sessionId: session.id,
        text: "continue",
        timeoutMs: 15_000,
      });

      expect(result.outputText).toContain("Recovered");
      expect(claudeSdkResumeSessionCompat).toHaveBeenCalledWith(
        "sdk-stale",
        expect.objectContaining({ resume: "sdk-stale" }),
      );
      expect(claudeSdkCreateSessionCompat).toHaveBeenCalledWith(expect.objectContaining({
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
      }));
      expect(staleSession.close).toHaveBeenCalled();
      expect(freshSession.send).toHaveBeenCalled();
      expect(readPersistedChatState(session.id).sdkSessionId).toBe("sdk-fresh");
      expect(scheduledWork.readState()?.schedules).toEqual([
        expect.objectContaining({
          providerSessionId: "sdk-stale",
          status: "paused",
          pausedFlag: true,
        }),
      ]);
    });

    // Removing an account deletes no folder: its home still holds the chat's
    // thread, so the chat moves to the default with it instead of starting over.
    it("moves a chat off a removed account with its conversation before the next turn", async () => {
      const defaultHome = path.join(tmpHomeRoot, "claude-default-home");
      process.env.CLAUDE_CONFIG_DIR = defaultHome;
      installClaudeResponseFixture({ sdkSessionId: "sdk-old-account", responseText: "Primed." });
      const scheduledWork = createScheduledWorkDb();
      const { service, sessionService } = createService({ db: scheduledWork.db });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "prime the old account thread",
        timeoutMs: 15_000,
      });
      const primed = readPersistedChatState(session.id);
      expect(primed.sdkSessionId).toBe("sdk-old-account");
      await service.dispose({ sessionId: session.id });
      sessionService.reopen(session.id);

      writePersistedChatState(session.id, {
        ...primed,
        instanceId: "gone-account",
        sdkSessionId: "sdk-old-account",
      });
      // The removed account's folder, as `remove` leaves it, with the real thread.
      const relative = path.join("projects", "-lane-1", "sdk-old-account.jsonl");
      const adeDir = path.dirname(getMachineProviderInstanceStore().registryPath);
      const removedHome = path.join(adeDir, "provider-homes", "claude", "gone-account");
      fs.mkdirSync(path.dirname(path.join(removedHome, relative)), { recursive: true });
      fs.writeFileSync(path.join(removedHome, relative), "the real conversation\n", "utf8");
      const fresh = installClaudeResponseFixture({
        sdkSessionId: "sdk-old-account",
        responseText: "Continued on the default account.",
      });
      vi.mocked(claudeSdkResumeSessionCompat).mockClear();
      const events: AgentChatEventEnvelope[] = [];

      const resumed = createService({ db: scheduledWork.db, onEvent: (event: AgentChatEventEnvelope) => events.push(event) }).service;
      await resumed.resumeSession({ sessionId: session.id });
      await resumed.runSessionTurn({
        sessionId: session.id,
        text: "continue after account removal",
        timeoutMs: 15_000,
      });

      const saved = readPersistedChatState(session.id);
      expect(claudeSdkResumeSessionCompat).toHaveBeenCalledWith("sdk-old-account", expect.anything());
      expect(fresh.send).toHaveBeenCalledWith(expect.stringContaining("continue after account removal"));
      expect(fs.readFileSync(path.join(defaultHome, relative), "utf8")).toBe("the real conversation\n");
      expect(saved.instanceId).not.toBe("gone-account");
      expect(saved.sdkSessionId).toBe("sdk-old-account");
      // One line in the chat says where it went and why.
      expect(events.filter((envelope) =>
        envelope.event.type === "system_notice" && envelope.event.message.includes("gone-account"))).toHaveLength(1);
      resumed.forceDisposeAll();
    });

    it("rebuilds the lost thread once after identity session reset errors", async () => {
      const primarySend = vi.fn().mockResolvedValue(undefined);
      const recoverySend = vi.fn().mockResolvedValue(undefined);
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      let primaryStreamCall = 0;
      const primarySession = {
        send: primarySend,
        stream: vi.fn(() => (async function* () {
          primaryStreamCall += 1;
          if (primaryStreamCall === 1) {
            yield {
              type: "system",
              subtype: "init",
              session_id: "sdk-session-1",
              slash_commands: [],
            };
            yield {
              type: "result",
              usage: { input_tokens: 1, output_tokens: 1 },
            };
            return;
          }

          yield {
            type: "assistant",
            session_id: "sdk-session-1",
            message: {
              content: [{ type: "text", text: "Partial answer" }],
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
          throw new Error("session expired");
        })()),
        close: vi.fn(),
        sessionId: "sdk-session-1",
        setPermissionMode,
      };
      const recoverySession = {
        send: recoverySend,
        stream: vi.fn(() => (async function* () {
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-session-2",
            slash_commands: [],
          };
          yield {
            type: "result",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        })()),
        close: vi.fn(),
        sessionId: "sdk-session-2",
        setPermissionMode,
      };
      vi.mocked(claudeSdkCreateSessionCompat)
        .mockReturnValueOnce(primarySession as any)
        .mockReturnValueOnce(recoverySession as any);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
      });

      const result = await service.runSessionTurn({
        sessionId: session.id,
        text: "Please keep the runtime bridge state private.",
        timeoutMs: 15_000,
      });
      expect(result.outputText).toContain("Partial answer");

      // The thread is gone, so ADE rebuilds it on a new SDK session, once.
      await vi.waitFor(() => expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({
        state: "reconstructed",
        reason: "thread_missing",
        provider: "claude",
        originalThreadId: expect.any(String),
      }));
      expect(claudeSdkCreateSessionCompat).toHaveBeenCalledTimes(2);
      expect(recoverySend).toHaveBeenCalledTimes(1);
    });

    it("rebuilds a lost non-identity thread once", async () => {
      const primarySend = vi.fn().mockResolvedValue(undefined);
      const recoverySend = vi.fn().mockResolvedValue(undefined);
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      let primaryStreamCall = 0;
      const primarySession = {
        send: primarySend,
        stream: vi.fn(() => (async function* () {
          primaryStreamCall += 1;
          if (primaryStreamCall === 1) {
            yield {
              type: "system",
              subtype: "init",
              session_id: "sdk-session-1",
              slash_commands: [],
            };
            yield {
              type: "result",
              usage: { input_tokens: 1, output_tokens: 1 },
            };
            return;
          }

          yield {
            type: "assistant",
            session_id: "sdk-session-1",
            message: {
              content: [{ type: "text", text: "Partial answer" }],
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
          throw new Error("session expired");
        })()),
        close: vi.fn(),
        sessionId: "sdk-session-1",
        setPermissionMode,
      };
      const recoverySession = {
        send: recoverySend,
        stream: vi.fn(() => (async function* () {
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-session-2",
            slash_commands: [],
          };
          yield {
            type: "result",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        })()),
        close: vi.fn(),
        sessionId: "sdk-session-2",
        setPermissionMode,
      };
      vi.mocked(claudeSdkCreateSessionCompat)
        .mockReturnValueOnce(primarySession as any)
        .mockReturnValueOnce(recoverySession as any);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      const result = await service.runSessionTurn({
        sessionId: session.id,
        text: "Please keep the bridge state private.",
        timeoutMs: 15_000,
      });
      expect(result.outputText).toContain("Partial answer");

      await vi.waitFor(() => expect(readPersistedChatState(session.id).continuityRecovery)
        .toMatchObject({ state: "reconstructed", provider: "claude" }));
      expect(recoverySend).toHaveBeenCalledTimes(1);
    });
  });
});

describe("CTO quiet turns (noReply and react)", () => {
  const completeCodexTurn = async (events: AgentChatEventEnvelope[], turnId: string, text: string) => {
    mockState.emitCodexPayload({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { turnId, itemId: `msg-${turnId}`, delta: text } });
    mockState.emitCodexPayload({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: turnId, status: "completed" } } });
    await waitFor(() => events.some((envelope) => envelope.event.type === "done" && envelope.event.turnId === turnId));
  };
  const textOf = (events: AgentChatEventEnvelope[], turnId: string) => events
    .flatMap((envelope) => envelope.event.type === "text" && envelope.event.turnId === turnId ? [envelope.event.text] : [])
    .join("");

  it("reacts on the person's message, drops the turn's text, and lets the next turn reply", async () => {
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (envelope: AgentChatEventEnvelope) => events.push(envelope) });
    const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4", identityKey: "cto" });

    await service.sendMessage({ sessionId: session.id, text: "ok" }, { awaitDispatch: true });
    const person = events.find((envelope) => envelope.event.type === "user_message")?.event;
    expect(person?.type).toBe("user_message");
    // The MCP bridge hands over the model's raw arguments: an emoji outside the set is refused, not stored.
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "🔥" as never }).reacted).toBe(false);
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "👍" })).toEqual({ reacted: true });
    // A second reaction on the same message is a new event with the same key: clients keep the newest.
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "✅" })).toEqual({ reacted: true });
    await completeCodexTurn(events, "turn-1", "Got it.");

    const reactions = events.flatMap((envelope) => envelope.event.type === "user_message_reaction" ? [envelope.event] : []);
    expect(reactions.map((reaction) => reaction.emoji)).toEqual(["👍", "✅"]);
    expect(new Set(reactions.map((reaction) => reaction.targetKey))).toEqual(
      new Set([userMessageReactionKey(person as Extract<AgentChatEvent, { type: "user_message" }>)]),
    );
    expect(textOf(events, "turn-1")).toBe("");
    // No turn is running now: nothing to react in.
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "👍" }).reacted).toBe(false);
    expect(service.endCtoTurnQuietly({ sessionId: session.id }).quiet).toBe(false);

    await service.sendMessage({ sessionId: session.id, text: "What is left?" }, { awaitDispatch: true });
    await completeCodexTurn(events, "turn-2", "Two PRs.");
    expect(textOf(events, "turn-2")).toBe("Two PRs.");

    // A person-authored turn refuses bare noReply (must reply or react first);
    // 👀 followed by noReply is still allowed.
    await service.sendMessage({ sessionId: session.id, text: "Check the deploy" }, { awaitDispatch: true });
    expect(service.endCtoTurnQuietly({ sessionId: session.id }).quiet).toBe(false);
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "👀" })).toEqual({ reacted: true });
    expect(service.endCtoTurnQuietly({ sessionId: session.id })).toEqual({ quiet: true });
    await completeCodexTurn(events, "turn-3", "You're welcome.");
    expect(textOf(events, "turn-3")).toBe("");

    // A wake turn (not written by the person) still allows bare noReply.
    await service.sendMessage({
      sessionId: session.id,
      text: "Child chat finished a rebase.",
      metadata: { hostContinuation: { reason: "cto_child_report" } },
    }, { awaitDispatch: true });
    expect(service.endCtoTurnQuietly({ sessionId: session.id })).toEqual({ quiet: true });
    await completeCodexTurn(events, "turn-4", "Noted.");
    expect(textOf(events, "turn-4")).toBe("");

    // A person turn that ends silently with neither text nor reaction gets a fallback reaction.
    await service.sendMessage({ sessionId: session.id, text: "Pass this to the helper" }, { awaitDispatch: true });
    await completeCodexTurn(events, "turn-5", "");
    const turn5Reactions = events
      .filter((envelope) => envelope.event.type === "user_message_reaction" && envelope.event.turnId === "turn-5")
      .map((envelope) => (envelope.event as Extract<AgentChatEvent, { type: "user_message_reaction" }>).emoji);
    expect(turn5Reactions).toEqual(["👍"]);

    // Every client's completion chime reads the quiet ending off the `done` itself.
    const quietOf = (turnId: string) => events.find((envelope) => envelope.event.type === "done" && envelope.event.turnId === turnId)
      ?.event as Extract<AgentChatEvent, { type: "done" }> | undefined;
    expect([quietOf("turn-1")?.quiet, quietOf("turn-2")?.quiet, quietOf("turn-3")?.quiet, quietOf("turn-4")?.quiet]).toEqual([true, undefined, true, true]);
  });

  it("refuses both tools outside the CTO's own chat", async () => {
    const { service } = createService();
    const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
    await service.sendMessage({ sessionId: session.id, text: "ok" }, { awaitDispatch: true });
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "👍" }).reacted).toBe(false);
    expect(service.endCtoTurnQuietly({ sessionId: session.id }).quiet).toBe(false);
  });

  it("allows react on a mid-task steer when Claude handles it in the immediately following idle turn", async () => {
    const events: AgentChatEventEnvelope[] = [];
    let releaseTurn1!: () => void;
    const turn1Gate = new Promise<void>((resolve) => { releaseTurn1 = resolve; });
    let releaseIdle!: () => void;
    const releaseIdlePromise = new Promise<void>((resolve) => { releaseIdle = resolve; });
    let releaseTurn2!: () => void;
    const turn2Gate = new Promise<void>((resolve) => { releaseTurn2 = resolve; });
    let streamCall = 0;
    let steerReceived = false;

    const send = vi.fn(async (prompt: unknown) => {
      const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      if (text.includes("Sounds good, keep me posted")) steerReceived = true;
    });
    const stream = vi.fn(() => (async function* () {
      streamCall += 1;
      if (streamCall === 1) {
        yield { type: "system", subtype: "init", session_id: "sdk-midtask-react", slash_commands: [] };
        yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
        return;
      }
      // Turn 1: streams initial reply, waits until mid-task steer arrives, then finishes.
      yield { type: "system", subtype: "init", session_id: "sdk-midtask-react", slash_commands: [] };
      yield { type: "assistant", message: { id: "msg-1", content: [{ type: "text", text: "PR #42 checks are green." }] } };
      await turn1Gate;
      yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      // Wait for Turn 1 to hand off to the idle reader before emitting Turn 2.
      await releaseIdlePromise;
      yield {
        type: "stream_event",
        event: { type: "message_start", message: { id: "msg-2", usage: { input_tokens: 1, output_tokens: 1 } } },
      };
      await turn2Gate;
      yield { type: "assistant", message: { id: "msg-2b", content: [{ type: "text", text: "Noted." }] } };
      yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
    })());
    const sdkHandle = {
      send,
      stream,
      close: vi.fn(),
      sessionId: "sdk-midtask-react",
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
    } as any;
    vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(sdkHandle);
    vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(sdkHandle);

    const { service } = createService({ onEvent: (envelope: AgentChatEventEnvelope) => events.push(envelope) });
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      modelId: "anthropic/claude-sonnet-5",
      identityKey: "cto",
    });

    // Start Turn 1 and wait until it has streamed initial text.
    const turn1Promise = service.sendMessage({ sessionId: session.id, text: "Check PR #42" });
    await vi.waitFor(() => {
      expect(events.some((e) => e.event.type === "text" && e.event.text.includes("PR #42"))).toBe(true);
    }, { timeout: 1500 });

    // Person sends a mid-task inline steer right before Turn 1 finishes.
    const steerResult = await service.steer({
      sessionId: session.id,
      text: "Sounds good, keep me posted",
      dispatchMode: "inline",
      sentByUser: true,
    });
    await vi.waitFor(() => { expect(steerReceived).toBe(true); }, { timeout: 1500 });

    // Finish Turn 1 before Claude processes the pushed steer.
    releaseTurn1();
    await turn1Promise;
    await vi.waitFor(() => {
      expect(events.filter((e) => e.event.type === "done").length).toBeGreaterThanOrEqual(1);
    }, { timeout: 1500 });
    releaseIdle();
    await vi.waitFor(() => {
      expect(events.filter((e) => e.event.type === "status" && e.event.turnStatus === "started").length).toBeGreaterThanOrEqual(2);
    }, { timeout: 1500 });

    // Calling react in Turn 2 must succeed and target the mid-task steer.
    expect(service.reactToCtoMessage({ sessionId: session.id, emoji: "👍" })).toEqual({ reacted: true });
    releaseTurn2();
    await vi.waitFor(() => {
      expect(events.filter((e) => e.event.type === "done").length).toBeGreaterThanOrEqual(2);
    }, { timeout: 1500 });

    const reactions = events.flatMap((e) => (e.event.type === "user_message_reaction" ? [e.event] : []));
    expect(reactions).toContainEqual(expect.objectContaining({
      targetKey: `steer:${steerResult.steerId}`,
      emoji: "👍",
    }));
    // Text written after react("👍") in Turn 2 is dropped.
    expect(events.some((e) => e.event.type === "text" && e.event.text.includes("Noted."))).toBe(false);
  });
});
