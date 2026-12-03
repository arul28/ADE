import {
  AgentChatEventEnvelope,
  claudeSdkCreateSessionCompat,
  claudeSdkResumeSessionCompat,
  createAgentChatService,
  createClaudeStreamFixture,
  createService,
  detectAllAuth,
  fs,
  installClaudeResponseFixture,
  installRealTranscriptParser,
  makeDefaultClaudeSession,
  mockState,
  path,
  query,
  readPersistedChatState,
  renameSession,
  streamText,
  tmpRoot,
  waitFor,
  waitForEvent,
  waitForSessionTitle,
  writeTestTranscriptEnvelopes,
} from "./agentChatService.testHarness";
import { COMPACT_REPLAY_HEADER, MISSED_TURNS_REPLAY_HEADER } from "./crossProviderReplayFork";
import { acquireCopilotSdkConnection } from "./copilotSdkPool";
import { describe, expect, it, test, vi } from "vitest";

function installAutoTitleAuth(): void {
  // Auto-titling is skipped outright when no model is reachable.
  vi.mocked(detectAllAuth).mockResolvedValue([
    { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
  ] as never);
}


function installAutoTitleClaudeStream(): void {
  let streamCall = 0;
  vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
    send: vi.fn().mockResolvedValue(undefined),
    stream: vi.fn(() => (async function* () {
      streamCall += 1;
      if (streamCall === 1) {
        yield { type: "system", subtype: "init", session_id: "sdk-session-1", slash_commands: [] };
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
        return;
      }
      yield {
        type: "assistant",
        message: { content: [{ type: "text", text: "Done" }], usage: { input_tokens: 1, output_tokens: 1 } },
      };
      yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
    })()),
    close: vi.fn(),
    sessionId: "sdk-session-1",
    setPermissionMode: vi.fn().mockResolvedValue(undefined),
  } as any);
}


describe("createAgentChatService", () => {
  // --------------------------------------------------------------------------
  // getSlashCommands
  // --------------------------------------------------------------------------

  describe("getSlashCommands", () => {

    it("returns Claude commands for a draft lane before a chat session exists", async () => {
      const commandsDir = path.join(tmpRoot, ".claude", "commands");
      fs.mkdirSync(commandsDir, { recursive: true });
      fs.writeFileSync(path.join(commandsDir, "shipLane.md"), [
        "---",
        "description: Ship the active lane",
        "---",
        "",
        "Ship lane.",
        "",
      ].join("\n"));
      const { service } = createService();

      const commands = await service.getSlashCommands({ laneId: "lane-1", provider: "claude" });
      const names = commands.map((command) => command.name);

      expect(names).toContain("/agents");
      expect(names).toContain("/output-style");
      expect(names).not.toContain("/exit");
      expect(names).not.toContain("/quit");
      expect(names).not.toContain("/statusline");
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "/shipLane",
          description: "Ship the active lane",
          source: "sdk",
        }),
      ]));
      expect(names).not.toContain("/login");
    });

    it("returns Codex commands for a draft lane before a chat session exists", async () => {
      const promptsDir = path.join(tmpRoot, ".codex", "prompts");
      fs.mkdirSync(promptsDir, { recursive: true });
      fs.writeFileSync(path.join(promptsDir, "audit.md"), "Audit recent work.");
      const { service } = createService();

      const commands = await service.getSlashCommands({ laneId: "lane-1", provider: "codex" });
      const names = commands.map((command) => command.name);

      expect(names).toContain("/permissions");
      expect(names).toContain("/review");
      expect(names).toContain("/shell");
      expect(names).toContain("/memory");
      expect(names).toContain("/memory-reset");
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "/audit",
          description: "Audit recent work.",
          source: "sdk",
        }),
      ]));
      expect(names).not.toContain("/apps");
    });


    it("returns Claude and Codex prompt commands plus /clear for a droid lane", async () => {
      const claudeCommandsDir = path.join(tmpRoot, ".claude", "commands");
      fs.mkdirSync(claudeCommandsDir, { recursive: true });
      fs.writeFileSync(path.join(claudeCommandsDir, "deploy.md"), [
        "---",
        "description: Deploy the active branch",
        "---",
        "",
        "Deploy.",
        "",
      ].join("\n"));
      const codexPromptsDir = path.join(tmpRoot, ".codex", "prompts");
      fs.mkdirSync(codexPromptsDir, { recursive: true });
      fs.writeFileSync(path.join(codexPromptsDir, "triage.md"), "Triage the inbox.");
      const { service } = createService();

      const commands = await service.getSlashCommands({ laneId: "lane-1", provider: "droid" });
      const names = commands.map((command) => command.name);

      expect(names).toContain("/clear");
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "/deploy",
          description: "Deploy the active branch",
          source: "sdk",
        }),
        expect.objectContaining({
          name: "/triage",
          description: "Triage the inbox.",
          source: "sdk",
        }),
      ]));
    });

    it("returns Cursor commands, subagents, skills, and /clear for a Cursor lane", async () => {
      const commandDir = path.join(tmpRoot, ".cursor", "commands");
      const agentsDir = path.join(tmpRoot, ".cursor", "agents");
      const skillDir = path.join(tmpRoot, ".cursor", "skills", "sdk-audit");
      fs.mkdirSync(commandDir, { recursive: true });
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(commandDir, "write-tests.md"), [
        "---",
        "description: Write Cursor-backed tests",
        "---",
        "",
        "Write tests.",
        "",
      ].join("\n"));
      fs.writeFileSync(path.join(agentsDir, "verifier.md"), [
        "---",
        "description: Verify the implementation",
        "---",
        "",
        "Verify work.",
        "",
      ].join("\n"));
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), [
        "---",
        "name: sdk-audit",
        "description: Audit the Cursor SDK wiring",
        "---",
        "",
        "Audit Cursor.",
        "",
      ].join("\n"));
      const { service } = createService();

      const commands = await service.getSlashCommands({ laneId: "lane-1", provider: "cursor" });
      const names = commands.map((command) => command.name);

      expect(names).toContain("/clear");
      expect(names).toContain("/explore");
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "/write-tests",
          description: "Write Cursor-backed tests",
          source: "sdk",
        }),
        expect.objectContaining({
          name: "/verifier",
          description: "Verify the implementation",
          source: "sdk",
        }),
        expect.objectContaining({
          name: "/sdk-audit",
          description: "Audit the Cursor SDK wiring",
          source: "sdk",
        }),
      ]));
    });

    it("filters SDK terminal_slash_commands extras from a live Claude session palette", async () => {
      let warmupComplete = false;
      const stream = vi.fn(() => (async function* () {
        yield {
          type: "system",
          subtype: "init",
          session_id: "sdk-terminal-slash",
          slash_commands: ["/compact", "/exit", "/foo-cli"],
          terminal_slash_commands: ["/foo-cli"],
        };
        warmupComplete = true;
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
      })());
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        send: vi.fn().mockResolvedValue(undefined),
        stream,
        close: vi.fn(),
        sessionId: "sdk-terminal-slash",
        setPermissionMode: vi.fn().mockResolvedValue(undefined),
      } as any);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await vi.waitFor(() => {
        expect(warmupComplete).toBe(true);
      });

      const names = (await service.getSlashCommands({ sessionId: session.id })).map((command) => command.name);
      expect(names).toContain("/compact");
      expect(names).not.toContain("/exit");
      expect(names).not.toContain("/quit");
      expect(names).not.toContain("/statusline");
      expect(names).not.toContain("/foo-cli");
    });

    it("does not let a filesystem /login command replace provider auth guidance", async () => {
      const commandsDir = path.join(tmpRoot, ".claude", "commands");
      fs.mkdirSync(commandsDir, { recursive: true });
      fs.writeFileSync(path.join(commandsDir, "login.md"), [
        "---",
        "description: Project login override",
        "---",
        "",
        "This should not replace ADE's login command.",
        "",
      ].join("\n"));

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      const commands = await service.getSlashCommands({ sessionId: session.id });
      const loginCmd = commands.find((c: any) => c.name === "/login");
      expect(loginCmd).toBeUndefined();
    });

    it("includes project Claude command files for Codex-backed sessions", async () => {
      const commandsDir = path.join(tmpRoot, ".claude", "commands");
      const promptsDir = path.join(tmpRoot, ".codex", "prompts");
      fs.mkdirSync(commandsDir, { recursive: true });
      fs.mkdirSync(promptsDir, { recursive: true });
      fs.writeFileSync(path.join(commandsDir, "shipLane.md"), [
        "---",
        "description: Ship the active lane",
        "---",
        "",
        "Ship lane.",
        "",
      ].join("\n"));
      fs.writeFileSync(path.join(promptsDir, "shipLane.md"), "# Codex ship lane prompt\n");

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const commands = await service.getSlashCommands({ sessionId: session.id });
      expect(commands.filter((command: any) => command.name.toLowerCase() === "/shiplane")).toHaveLength(1);
      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "/shipLane",
          description: "Ship the active lane",
          source: "sdk",
        }),
      ]));
    });

    it("lists OpenCode's own command and skill files for an OpenCode lane before its server starts", async () => {
      const skillDir = path.join(tmpRoot, ".opencode", "skills", "audit");
      const commandDir = path.join(tmpRoot, ".opencode", "command");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.mkdirSync(commandDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), ["---", "name: audit", "description: Audit the lane", "---", "", "Audit.", ""].join("\n"));
      fs.writeFileSync(path.join(commandDir, "triage.md"), ["---", "description: Triage the inbox", "---", "", "Triage.", ""].join("\n"));
      const { service } = createService();

      const commands = await service.getSlashCommands({ laneId: "lane-1", provider: "opencode" });

      expect(commands).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "/audit", description: "Audit the lane", kind: "skill", origin: "project" }),
        expect.objectContaining({ name: "/triage", description: "Triage the inbox", kind: "command", origin: "project" }),
        expect.objectContaining({ name: "/clear", source: "local" }),
      ]));
    });

    it("merges a live OpenCode server's commands and skills, and lists a skill added after the first read once OpenCode announces it", async () => {
      mockState.openCodeCommands = ["goal"];
      mockState.openCodeSkills = [{ id: "mcp_docs", name: "docs", description: "Docs from an MCP server" }];
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text: "hello" }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "done")).toBe(true);
      });

      const first = await service.getSlashCommands({ sessionId: session.id });
      expect(first).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "/goal", kind: "command", origin: "provider" }),
        expect.objectContaining({ name: "/docs", description: "Docs from an MCP server", kind: "skill", origin: "provider" }),
      ]));

      // A SKILL.md written while the chat is open: listed only after OpenCode
      // says the directory's skills changed.
      const reviewPath = path.join(path.dirname(tmpRoot), "opencode-user-config", "skills", "review", "SKILL.md");
      mockState.openCodeSkills = [...mockState.openCodeSkills, { id: "review", name: "review", path: reviewPath }];
      expect((await service.getSlashCommands({ sessionId: session.id })).map((command) => command.name)).not.toContain("/review");
      mockState.openCodeServer!.publish({ type: "skill.updated", location: { directory: tmpRoot }, data: {} });
      await vi.waitFor(async () => {
        expect(await service.getSlashCommands({ sessionId: session.id })).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: "/review", kind: "skill", origin: "user" }),
        ]));
      });
    });
  });

  describe("Claude output styles", () => {
    it("lists built-in and project-local output styles for a Claude session", async () => {
      const stylesDir = path.join(tmpRoot, ".claude", "output-styles");
      fs.mkdirSync(stylesDir, { recursive: true });
      fs.writeFileSync(path.join(stylesDir, "reviewer.md"), [
        "---",
        "name: Reviewer",
        "description: Review first",
        "---",
        "",
        "Review first.",
        "",
      ].join("\n"));
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      expect(service.listClaudeOutputStyles({ sessionId: session.id })).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "Default", source: "builtin" }),
        expect.objectContaining({ name: "Reviewer", source: "project", description: "Review first" }),
      ]));
    });

    it("persists and applies an output style to a live Claude query", async () => {
      const applyFlagSettings = vi.fn(async () => undefined);
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        ...makeDefaultClaudeSession(),
        applyFlagSettings,
      });
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      await service.sendMessage({ sessionId: session.id, text: "hello" });
      const updated = await service.setClaudeOutputStyle({ sessionId: session.id, outputStyle: "Learning" });

      expect(updated.claudeOutputStyle).toBe("Learning");
      expect(applyFlagSettings).toHaveBeenCalledWith({ outputStyle: "Learning" });
      expect(JSON.parse(fs.readFileSync(path.join(tmpRoot, ".claude", "settings.local.json"), "utf8"))).toMatchObject({
        outputStyle: "Learning",
      });
    });
  });

  describe("Claude context usage", () => {
    it("normalizes used and free context categories against the full context window", async () => {
      const getContextUsage = vi.fn(async () => ({
        categories: [
          { name: "System", tokens: 10_000 },
          { name: "Messages", tokens: 30_000 },
        ],
        totalTokens: 40_000,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage: 20,
        gridRows: [],
        model: "claude-sonnet",
      }));
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        ...makeDefaultClaudeSession(),
        getContextUsage,
      });
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      await service.sendMessage({ sessionId: session.id, text: "hello" });
      const usage = await service.getContextUsage({ sessionId: session.id });

      expect(getContextUsage).toHaveBeenCalled();
      expect(usage?.categories).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "System", percentage: 5 }),
        expect.objectContaining({ name: "Messages", percentage: 15 }),
        expect.objectContaining({ name: "Free", percentage: 80 }),
      ]));
      expect(usage?.percentage).toBe(20);
    });
  });

  describe("Claude plugins", () => {
    it("lists discovered local Claude plugins", async () => {
      const pluginRoot = path.join(tmpRoot, ".claude", "plugins", "team-tools", "review-plugin");
      fs.mkdirSync(path.join(pluginRoot, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(pluginRoot, ".claude-plugin", "plugin.json"), JSON.stringify({
        name: "review-plugin",
        description: "Review helpers",
      }));
      fs.writeFileSync(path.join(tmpRoot, ".claude", "settings.json"), JSON.stringify({
        enabledPlugins: { "review-plugin@local": true },
      }));
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      expect(service.listClaudePlugins({ sessionId: session.id })).toEqual([
        expect.objectContaining({
          name: "review-plugin",
          description: "Review helpers",
          path: fs.realpathSync(pluginRoot),
        }),
      ]);
    });

    it("reloads plugins through the live Claude query", async () => {
      const reloadPlugins = vi.fn(async () => ({
        plugins: [{ name: "review-plugin", path: "/tmp/review-plugin" }],
        commands: [{ name: "review-plugin:audit", description: "Audit" }],
        agents: [{ name: "reviewer", description: "Review code" }],
        error_count: 0,
      }));
      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        ...makeDefaultClaudeSession(),
        reloadPlugins,
      });
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      await service.sendMessage({ sessionId: session.id, text: "hello" });
      const result = await service.reloadClaudePlugins({ sessionId: session.id });

      expect(reloadPlugins).toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({
        plugins: [expect.objectContaining({ name: "review-plugin", path: "/tmp/review-plugin" })],
        commands: [expect.objectContaining({ name: "review-plugin:audit", description: "Audit" })],
        agents: [expect.objectContaining({ name: "reviewer", description: "Review code" })],
        errorCount: 0,
      }));
      expect(await service.getSlashCommands({ sessionId: session.id })).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "/review-plugin:audit", description: "Audit" }),
      ]));
    });
  });

  it("sends Claude provider slash commands as the raw SDK prompt", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    let streamCall = 0;
    const stream = vi.fn(() => (async function* () {
      streamCall += 1;
      if (streamCall === 1) {
        yield {
          type: "system",
          subtype: "init",
          session_id: "sdk-session-slash-command",
          slash_commands: ["/automate"],
        };
        yield {
          type: "result",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
        return;
      }
      yield {
        type: "result",
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    })());

    vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
      send,
      stream,
      close: vi.fn(),
      sessionId: "sdk-session-slash-command",
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
    } as any);

    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      modelId: "anthropic/claude-sonnet-5",
    });

    await service.sendMessage({
      sessionId: session.id,
      text: "/automate chat slash commands",
    });

    await vi.waitFor(() => {
      expect(send).toHaveBeenLastCalledWith("/automate chat slash commands");
    });
  });

  it("does not forward Claude /login into the Agent SDK", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
      send,
      stream: vi.fn(() => (async function* () {
        yield {
          type: "system",
          subtype: "init",
          session_id: "sdk-session-login-command",
          slash_commands: ["/login"],
        };
      })()),
      close: vi.fn(),
      sessionId: "sdk-session-login-command",
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
    } as any);

    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      modelId: "anthropic/claude-sonnet-5",
    });

    await expect(service.sendMessage({
      sessionId: session.id,
      text: "/login",
    })).rejects.toThrow("/login is not an SDK-dispatchable command");
    expect(send).not.toHaveBeenCalledWith("/login");
  });

  it("expands project Claude command files before sending to the SDK", async () => {
    const commandsDir = path.join(tmpRoot, ".claude", "commands");
    fs.mkdirSync(commandsDir, { recursive: true });
    fs.writeFileSync(path.join(commandsDir, "audit.md"), [
      "---",
      "description: Audit recent work",
      "---",
      "",
      "Audit the work you just did.",
      "",
      "Focus: $ARGUMENTS",
      "",
    ].join("\n"));

    const send = vi.fn().mockResolvedValue(undefined);
    let streamCall = 0;
    const stream = vi.fn(() => (async function* () {
      streamCall += 1;
      if (streamCall === 1) {
        yield {
          type: "system",
          subtype: "init",
          session_id: "sdk-session-project-slash-command",
          slash_commands: [],
        };
        yield {
          type: "result",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
        return;
      }
      yield {
        type: "result",
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    })());

    vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
      send,
      stream,
      close: vi.fn(),
      sessionId: "sdk-session-project-slash-command",
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
    } as any);

    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      modelId: "anthropic/claude-sonnet-5",
    });

    await service.sendMessage({
      sessionId: session.id,
      text: "/audit command menus",
    });

    await vi.waitFor(() => {
      expect(send).toHaveBeenLastCalledWith("Audit the work you just did.\n\nFocus: command menus");
    });
  });

  it("expands Codex prompt files before sending to the app server", async () => {
    const promptsDir = path.join(tmpRoot, ".codex", "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, "audit.md"), [
      "Audit the Codex chat work.",
      "",
      "Focus: $ARGUMENTS",
      "",
    ].join("\n"));

    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });

    await service.sendMessage({
      sessionId: session.id,
      text: "/audit command menus",
    });

    await vi.waitFor(() => {
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    });
    const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start") as any;
    expect(turnStartRequest.params.input).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "text",
        text: "Audit the Codex chat work.\n\nFocus: command menus",
      }),
    ]));
  });

  it("expands project Claude command files before sending to Codex", async () => {
    const commandsDir = path.join(tmpRoot, ".claude", "commands");
    const promptsDir = path.join(tmpRoot, ".codex", "prompts");
    fs.mkdirSync(commandsDir, { recursive: true });
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(commandsDir, "audit.md"), [
      "---",
      "description: Audit recent work",
      "---",
      "",
      "Audit the work.",
      "",
      "Focus: $ARGUMENTS",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(promptsDir, "audit.md"), [
      "Audit the Codex prompt.",
      "",
      "Focus: $ARGUMENTS",
      "",
    ].join("\n"));

    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.5",
      modelId: "openai/gpt-5.5",
    });

    await service.sendMessage({
      sessionId: session.id,
      text: "/audit command rendering",
    }, { awaitDispatch: true });

    await vi.waitFor(() => {
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    });
    const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start") as any;
    expect(turnStartRequest.params.input).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "text",
        text: "Audit the work.\n\nFocus: command rendering",
      }),
    ]));
  });

  it("keeps built-in Codex slash commands routed to the app server", async () => {
    const promptsDir = path.join(tmpRoot, ".codex", "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    fs.writeFileSync(path.join(promptsDir, "review.md"), "This project prompt must not replace built-in review.");
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription", cli: "claude", authenticated: true },
    ] as any);

    const { service, aiIntegrationService } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });

    await service.sendMessage({
      sessionId: session.id,
      text: "/review",
    }, { awaitDispatch: true });

    await vi.waitFor(() => {
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "review/start")).toBe(true);
    });
    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(false);
    expect(aiIntegrationService.summarizeTerminal).not.toHaveBeenCalled();
  });

  describe("leading-slash prompts on OpenCode", () => {
    // OpenCode fails the whole turn with "Command not found: <name>" for a
    // name it does not list, so only its own commands may reach its command
    // endpoint. ADE's skills arrive expanded; any other `/word` is text.
    it.each([
      {
        label: "expands an ADE project skill",
        text: "/ship resume for lane x",
        prompt: "Ship the lane.\n\nTask: resume for lane x",
      },
      {
        label: "sends an unknown name as the user's text",
        text: "/nonexistentcmd hello",
        prompt: "/nonexistentcmd hello",
      },
      {
        label: "runs a command OpenCode lists",
        text: "/init the repo",
        command: { name: "init", text: "the repo" },
      },
      {
        // The chat's first turn: nothing has listed OpenCode's commands yet.
        label: "runs OpenCode's own command over a same-named ADE skill on the first turn",
        text: "/ship resume for lane x",
        openCodeCommands: ["init", "ship"],
        command: { name: "ship", text: "resume for lane x" },
      },
      {
        // OpenCode's own composer attaches a skill to the prompt; DAEX does
        // the same for a skill the server lists, over its own expansion.
        label: "attaches a skill OpenCode lists to the prompt",
        text: "/ship resume for lane x",
        prompt: "/ship resume for lane x",
        openCodeSkills: [{ id: "skill_ship", name: "ship" }],
        skills: [{ id: "skill_ship" }],
      },
    ])("$label", async ({ text, prompt, command, openCodeCommands, openCodeSkills, skills }) => {
      const skillDir = path.join(tmpRoot, ".claude", "skills", "ship");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), [
        "---",
        "name: ship",
        "description: Ship the lane",
        "---",
        "",
        "Ship the lane.",
        "",
        "Task: $ARGUMENTS",
        "",
      ].join("\n"));
      mockState.openCodeCommands = openCodeCommands ?? ["init"];
      mockState.openCodeSkills = openCodeSkills ?? [];

      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "done")).toBe(true);
      });
      expect(events.filter((entry) => entry.event.type === "error")).toEqual([]);
      if (command) {
        expect(mockState.openCodeCommandCalls).toEqual([expect.objectContaining(command)]);
        expect(mockState.openCodePromptCalls).toEqual([]);
      } else {
        expect(mockState.openCodeCommandCalls).toEqual([]);
        expect(mockState.openCodePromptCalls).toEqual([expect.objectContaining({ text: prompt })]);
        expect((mockState.openCodePromptCalls[0] as { skills?: unknown }).skills).toEqual(skills);
      }
    });

    // An OpenCode server older than `skill.list`: its commands are kept, so
    // each `/` open does not ask (and warn) again until the list changes.
    it("keeps the command list when the server cannot list skills", async () => {
      mockState.openCodeCommands = ["init"];
      mockState.openCodeSkillListError = new Error("Not Found: /skill");
      const events: AgentChatEventEnvelope[] = [];
      const { service, logger } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text: "hello" }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "done")).toBe(true);
      });
      const catalogWarnings = () => logger.warn.mock.calls
        .filter(([event]) => event === "agent_chat.opencode_slash_catalog_failed").length;

      for (let open = 0; open < 2; open += 1) {
        const commands = await service.getSlashCommands({ sessionId: session.id });
        expect(commands.map((command) => command.name)).toContain("/init");
      }
      expect(catalogWarnings()).toBe(1);

      mockState.openCodeServer!.publish({ type: "command.updated", location: { directory: tmpRoot }, data: {} });
      await vi.waitFor(async () => {
        await service.getSlashCommands({ sessionId: session.id });
        expect(catalogWarnings()).toBe(2);
      });

      // A transient error (timeout/500) must NOT poison the cache: once it
      // clears, the next menu open retries and surfaces MCP skills.
      mockState.openCodeSkillListError = new Error("OpenCode skill list timed out after 2000ms.");
      mockState.openCodeServer!.publish({ type: "command.updated", location: { directory: tmpRoot }, data: {} });
      await vi.waitFor(async () => {
        const commands = await service.getSlashCommands({ sessionId: session.id });
        expect(commands.map((command) => command.name)).toContain("/init");
        expect(catalogWarnings()).toBe(3);
      });
      mockState.openCodeSkillListError = null;
      mockState.openCodeSkills = [{ id: "mcp:linear:triage", name: "linear-triage", description: "Triage Linear issues" }];
      const recovered = await service.getSlashCommands({ sessionId: session.id });
      expect(recovered.map((command) => command.name)).toContain("/linear-triage");
    });

    // A list read that an update overtook is old: it must not become the
    // command names a later send routes by when the send's own read fails.
    it("does not route a send by a command list an update made stale while it was read", async () => {
      const skillDir = path.join(tmpRoot, ".claude", "skills", "ship");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), ["---", "name: ship", "description: Ship the lane", "---", "", "Ship the lane.", "", "Task: $ARGUMENTS", ""].join("\n"));
      mockState.openCodeCommands = ["init"];
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text: "hello" }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "done")).toBe(true);
      });
      const { client, publish } = mockState.openCodeServer!;

      // The `/` menu's read is in flight when OpenCode drops `/ship`.
      let answerStaleList!: () => void;
      client.command.list.mockImplementationOnce(() => new Promise((resolve) => {
        answerStaleList = () => resolve({ data: [{ name: "init" }, { name: "ship" }] });
      }));
      const menuRead = service.getSlashCommands({ sessionId: session.id });
      await vi.waitFor(() => expect(answerStaleList).toBeTypeOf("function"));
      publish({ type: "command.updated", location: { directory: tmpRoot }, data: {} });
      // The event stream is a microtask chain; one macrotask turn drains it.
      await new Promise((resolve) => setImmediate(resolve));
      answerStaleList();
      await menuRead;

      // The send's own list read fails, so the last good names decide.
      client.command.list.mockRejectedValueOnce(new Error("list failed"));
      const before = events.filter((entry) => entry.event.type === "done").length;
      await service.sendMessage({ sessionId: session.id, text: "/ship resume" }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(events.filter((entry) => entry.event.type === "done").length).toBeGreaterThan(before);
      });

      expect(mockState.openCodeCommandCalls).toEqual([]);
      expect(mockState.openCodePromptCalls.at(-1)).toEqual(expect.objectContaining({ text: "Ship the lane.\n\nTask: resume" }));
    });

    it("logs a failed turn and does not call a harness refusal a missing CLI", async () => {
      mockState.openCodePromptError = new Error("Command not found: ship");
      const events: AgentChatEventEnvelope[] = [];
      const { service, logger } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text: "please ship it" }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "error")).toBe(true);
      });
      const error = events.find((entry) => entry.event.type === "error")!.event as any;
      expect(error.errorInfo?.category).not.toBe("agent_cli_missing");
      expect(error.errorInfo?.agentCli).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith("agent_chat.turn_error", expect.objectContaining({
        sessionId: session.id,
        provider: "opencode",
        category: expect.any(String),
        message: expect.stringContaining("Command not found: ship"),
      }));
    });

    it("redacts secrets in a failed turn's log and never logs the user prompt", async () => {
      // Low-entropy and built at runtime: a real-looking key literal would trip
      // the repo's gitleaks secret-scan, and `redactSecrets` still strips it.
      const secret = "z".repeat(40);
      mockState.openCodePromptError = new Error(`Command not found: ship — Bearer ${secret} rejected`);
      const events: AgentChatEventEnvelope[] = [];
      const { service, logger } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/openai/gpt-5.4",
      });
      await service.sendMessage({ sessionId: session.id, text: "PROMPTMARKER please ship it" }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(events.some((entry) => entry.event.type === "error")).toBe(true);
      });
      const logCall = logger.warn.mock.calls.find(([event]) => event === "agent_chat.turn_error");
      const logged = logCall?.[1] as { message?: string } | undefined;
      expect(logged?.message, "the failed turn is logged").toBeTruthy();
      expect(logged?.message).not.toContain(secret);
      expect(logged?.message).not.toContain("PROMPTMARKER");
      expect(logged?.message?.length).toBeLessThanOrEqual(300);
    });
  });

  describe("Codex 0.149 app-server composer commands", () => {
    const pin149 = () => {
      mockState.codexResponseOverrides.set("initialize", { userAgent: "codex/0.149.1" });
    };

    const setupQueuedCodexTurn = async () => {
      pin149();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: { turnId: "turn-1", item: { id: "compact-1", type: "contextCompaction" } },
      });
      return { service, session, events };
    };

    it("sends ! and /shell drafts through thread/shellCommand", async () => {
      pin149();
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "!git status --short",
      }, { awaitDispatch: true });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/shellCommand")).toBe(true);
      });
      const shell = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/shellCommand");
      expect(shell?.params).toEqual(expect.objectContaining({
        command: "git status --short",
      }));
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(false);
    });

    it("adopts the thread/shellCommand turn so the composer can settle", async () => {
      pin149();
      mockState.codexResponseOverrides.set("thread/shellCommand", { turn: { id: "shell-turn-1" } });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "!pwd",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { id: "shell-turn-1", status: "completed" } },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "done"
          && event.event.turnId === "shell-turn-1",
        )).toBe(true);
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Continue after the shell command.",
      }, { awaitDispatch: true });
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    });

    it("settles idle user shell when thread/shellCommand has no turn id", async () => {
      pin149();
      mockState.codexResponseOverrides.set("thread/shellCommand", {});
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "!pwd",
      }, { awaitDispatch: true });
      await service.sendMessage({
        sessionId: session.id,
        text: "Continue after the shell command.",
      }, { awaitDispatch: true });
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    });

    it("does not reset memory until /memory-reset confirm", async () => {
      pin149();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "/memory-reset",
      }, { awaitDispatch: true });

      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "memory/reset")).toBe(false);
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && String(event.event.message).includes("/memory-reset confirm"),
      )).toBe(true);

      await service.sendMessage({
        sessionId: session.id,
        text: "/memory-reset confirm",
      }, { awaitDispatch: true });

      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "memory/reset")).toBe(true);
    });

    it("sets memory mode with /memory on", async () => {
      pin149();
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "/memory on",
      }, { awaitDispatch: true });

      expect(mockState.codexRequestPayloads.some((payload) =>
        payload.method === "thread/memoryMode/set"
        && (payload.params as { mode?: string }).mode === "enabled",
      )).toBe(true);
    });

    it("queues a follow-up during compaction instead of steering", async () => {
      pin149();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          turnId: "turn-1",
          item: { id: "compact-1", type: "contextCompaction" },
        },
      });

      const queued = await service.steer({
        sessionId: session.id,
        text: "are u still alive",
      });
      expect(queued.queued).toBe(true);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/queue/add")).toBe(true);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/steer")).toBe(false);

      const coalesced = await service.steer({
        sessionId: session.id,
        text: "are u still alive",
      });
      expect(coalesced.queued).toBe(true);
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && event.event.message === "Duplicate check-in ignored.",
      )).toBe(true);
    });

    it("runs the turn Codex starts from its own queue as the queued message's turn", async () => {
      // Codex 0.172 starts a queued submission itself when the running turn
      // ends; DAEX sends no turn/start, and the turn names its message only in
      // the userMessage item's clientId (the steer id DAEX queued it under).
      const { service, session, events } = await setupQueuedCodexTurn();
      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { id: "turn-1", status: "completed" } },
      });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "done" && event.event.turnId === "turn-1")).toBe(true);
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/started",
        params: { turn: { id: "queue-turn-2", status: "inProgress", items: [] } },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          turnId: "queue-turn-2",
          item: { id: "user-item-2", type: "userMessage", clientId: steerId, content: [{ type: "text", text: "check in" }] },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "user_message"
          && event.event.steerId === steerId
          && event.event.deliveryState === "delivered"
          && event.event.turnId === "queue-turn-2",
        )).toBe(true);
      });
      expect(events.some((event) =>
        event.event.type === "status"
        && event.event.turnStatus === "started"
        && event.event.turnId === "queue-turn-2",
      )).toBe(true);
    });

    it("cancels a queued Codex message and clears the staged chip", async () => {
      const { service, session, events } = await setupQueuedCodexTurn();

      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });
      await service.cancelSteer({ sessionId: session.id, steerId });

      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/queue/delete")).toBe(true);
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && event.event.message === "Queued message cancelled."
        && event.event.steerId === steerId,
      )).toBe(true);
    });

    it("recovers the Codex queue submission id when the in-memory mapping is missing", async () => {
      // `queuedSubmissionBySteerId` lives only on the runtime object, so a
      // restart, a rehydration, or a remote-handled cancel arrives with it
      // empty while the transcript still renders the staged chip. The server
      // is the durable half of the mapping.
      const { service, session } = await setupQueuedCodexTurn();

      // A queue/add that reports no id leaves the runtime with no mapping —
      // the same state a restart or a rehydrated session produces — while the
      // server still holds the submission under the steerId ADE sent it as.
      mockState.codexResponseOverrides.set("thread/queue/add", (payload) => ({
        queuedSubmission: {
          clientUserMessageId: (payload.params as { clientUserMessageId?: string }).clientUserMessageId,
        },
      }));
      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });
      mockState.codexResponseOverrides.set("thread/queue/list", {
        data: [{ id: "recovered-submission", clientUserMessageId: steerId }],
        nextCursor: null,
      });

      await service.cancelSteer({ sessionId: session.id, steerId, requireQueued: true });

      expect(mockState.codexRequestPayloads.some((payload) =>
        payload.method === "thread/queue/delete"
        && (payload.params as { queuedSubmissionId?: string }).queuedSubmissionId === "recovered-submission",
      )).toBe(true);
    });

    it("raises instead of reporting a cancellation Codex refused", async () => {
      // Swallowing this cleared the chip while the submission stayed queued and
      // still ran — a false success, which is worse than a visible failure.
      const { service, session, events } = await setupQueuedCodexTurn();

      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });
      mockState.codexResponseOverrides.set("thread/queue/delete", {
        error: { code: -32000, message: "queue is locked" },
      });

      await expect(service.cancelSteer({ sessionId: session.id, steerId })).rejects.toThrow("queue is locked");
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && event.event.message === "Queued message cancelled."
        && event.event.steerId === steerId,
      )).toBe(false);
    });

    it("keeps the staged Codex message when queue recovery itself fails", async () => {
      const { service, session, events } = await setupQueuedCodexTurn();

      mockState.codexResponseOverrides.set("thread/queue/add", (payload) => ({
        queuedSubmission: {
          clientUserMessageId: (payload.params as { clientUserMessageId?: string }).clientUserMessageId,
        },
      }));
      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });
      mockState.codexResponseOverrides.set("thread/queue/list", {
        error: { code: -32000, message: "queue temporarily unavailable" },
      });

      await expect(service.cancelSteer({ sessionId: session.id, steerId })).rejects.toThrow(
        "Could not inspect Codex's queued messages: queue temporarily unavailable",
      );
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && event.event.message === "Queued message cancelled."
        && event.event.steerId === steerId,
      )).toBe(false);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/queue/delete")).toBe(false);
    });

    it("clears an unrecoverable staged Codex message instead of silently doing nothing", async () => {
      const { service, session, events } = await setupQueuedCodexTurn();

      // Mapping never recorded AND the server queue is empty: nothing can
      // deliver this message, so the chip has to clear rather than sit there
      // with a button that does nothing every time it is pressed.
      mockState.codexResponseOverrides.set("thread/queue/add", (payload) => ({
        queuedSubmission: {
          clientUserMessageId: (payload.params as { clientUserMessageId?: string }).clientUserMessageId,
        },
      }));
      const { steerId } = await service.steer({ sessionId: session.id, text: "check in" });

      await service.cancelSteer({ sessionId: session.id, steerId });

      expect(events.some((event) =>
        event.event.type === "system_notice"
        && event.event.message === "Queued message cancelled."
        && event.event.steerId === steerId,
      )).toBe(true);
      await expect(
        service.cancelSteer({ sessionId: session.id, steerId, requireQueued: true }),
      ).rejects.toThrow("no longer queued");
    });

    it("runs mid-turn ! commands as user shell instead of steer", async () => {
      pin149();
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });

      await service.steer({
        sessionId: session.id,
        text: "!pwd",
      });

      expect(mockState.codexRequestPayloads.some((payload) =>
        payload.method === "thread/shellCommand"
        && (payload.params as { command?: string }).command === "pwd",
      )).toBe(true);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/steer")).toBe(false);
    });

    it("keeps the parent turn active when a mid-turn user shell fails", async () => {
      pin149();
      mockState.codexResponseOverrides.set("thread/shellCommand", {
        error: { code: -32000, message: "shell failed" },
      });
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });

      await service.sendMessage({
        sessionId: session.id,
        text: "!pwd",
      }, { awaitDispatch: true });
      expect(events.some((event) =>
        event.event.type === "system_notice"
        && String(event.event.message).includes("user shell failed"),
      )).toBe(true);
      await expect(service.sendMessage({
        sessionId: session.id,
        text: "Continue the original turn.",
      }, { awaitDispatch: true })).rejects.toThrow(/turn is already active/i);
    });

    it("sends revalidated effort when switching Codex models on a live thread", async () => {
      pin149();
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        modelId: "openai/gpt-5.5",
        reasoningEffort: "high",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this thread live.",
      }, { awaitDispatch: true });

      await service.updateSession({
        sessionId: session.id,
        modelId: "openai/gpt-5.6-sol",
      });
      const settings = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/settings/update");
      expect(settings?.params).toEqual(expect.objectContaining({
        effort: expect.any(String),
      }));
    });

    it("fail-opens compaction when the turn is interrupted", async () => {
      pin149();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: {
          turnId: "turn-1",
          item: { id: "compact-stall", type: "contextCompaction" },
        },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          (event.event.type === "context_compact" || event.event.type === "codex_context_compaction")
          && event.event.state === "started",
        )).toBe(true);
      });

      await service.interrupt({ sessionId: session.id });
      expect(events.some((event) =>
        (event.event.type === "context_compact" || event.event.type === "codex_context_compaction")
        && event.event.state === "failed"
        && event.event.failReason === "interrupted",
      )).toBe(true);
    });

    it("fail-opens compaction after a stall", async () => {
      pin149();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Keep this turn active.",
      }, { awaitDispatch: true });
      vi.useFakeTimers();
      try {
        mockState.emitCodexPayload({
          jsonrpc: "2.0",
          method: "item/started",
          params: {
            turnId: "turn-1",
            item: { id: "compact-timeout", type: "contextCompaction" },
          },
        });
        let started = false;
        for (let i = 0; i < 20 && !started; i += 1) {
          await Promise.resolve();
          started = events.some((event) =>
            (event.event.type === "context_compact" || event.event.type === "codex_context_compaction")
            && event.event.state === "started"
            && event.event.compactionId === "compact-timeout",
          );
        }
        expect(started).toBe(true);
        await vi.advanceTimersByTimeAsync(180_000);
      } finally {
        vi.useRealTimers();
      }
      expect(events.some((event) =>
        (event.event.type === "context_compact" || event.event.type === "codex_context_compaction")
        && event.event.compactionId === "compact-timeout"
        && event.event.state === "failed"
        && event.event.failReason === "timed_out",
      )).toBe(true);
    });
  });

  describe("runtime-native chat titles", () => {
    it("adopts Codex app-server thread names from lifecycle responses", async () => {
      mockState.codexResponseOverrides.set("thread/start", () => ({
        thread: { id: "thread-runtime-title", name: "Runtime Naming Investigation" },
      }));
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({ sessionId: session.id, text: "Check session names." });

      await waitForSessionTitle(sessionService, session.id, "Runtime Naming Investigation");
      expect(sessionService.get(session.id)?.manuallyNamed).toBe(false);
    });

    it("allows a later runtime title after an explicit non-manual title write", async () => {
      mockState.codexResponseOverrides.set("thread/start", () => ({
        thread: { id: "thread-runtime-title-reset", name: "Initial Runtime Title" },
      }));
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({ sessionId: session.id, text: "Use the initial runtime title." });
      await waitForSessionTitle(sessionService, session.id, "Initial Runtime Title");

      await service.updateSession({
        sessionId: session.id,
        title: "ADE Reset",
        manuallyNamed: false,
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "thread/name/updated",
        params: { threadId: "thread-runtime-title-reset", name: "Runtime Title After Reset" },
      });

      await waitForSessionTitle(sessionService, session.id, "Runtime Title After Reset");
    });

    it("adopts Codex thread/name/updated notifications without overwriting manual names", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({ sessionId: session.id, text: "Name this from runtime." });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "thread/name/updated",
        params: { threadId: "thread-1", threadName: "Captured Runtime Title" },
      });
      await waitForSessionTitle(sessionService, session.id, "Captured Runtime Title");

      await service.updateSession({ sessionId: session.id, title: "Manual Title", manuallyNamed: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "thread/name/updated",
        params: { threadId: "thread-1", name: "Should Not Win" },
      });
      await waitForSessionTitle(sessionService, session.id, "Manual Title");
    });


    it("adopts Droid SDK session_title_updated titles", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "droid",
        model: "custom:claude-sonnet-5-thinking-32000",
        modelId: "droid/custom:claude-sonnet-5-thinking-32000",
      });

      await service.sendMessage({ sessionId: session.id, text: "Use SDK title." }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(typeof mockState.droidPooled.bridge.onEvent).toBe("function");
      }, { timeout: 1_000 });
      mockState.droidPooled.bridge.onEvent?.({
        type: "session_title_updated",
        title: "Droid Native Title",
      });

      await waitForSessionTitle(sessionService, session.id, "Droid Native Title");
    });

    it("turns a Droid context sample that trails done into a meter reading without touching the finished turn", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "droid",
        model: "custom:claude-sonnet-5-thinking-32000",
        modelId: "droid/custom:claude-sonnet-5-thinking-32000",
      });

      await service.sendMessage({ sessionId: session.id, text: "Do it." }, { awaitDispatch: true });
      const done = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "done" }>;
        } => event.event.type === "done",
      );
      expect(done.event.status).toBe("completed");
      // A Stop after the run settled has nothing to flip.
      await service.interrupt({ sessionId: session.id });

      // The worker's background `droid.get_context_stats` read lands after done.
      mockState.droidPooled.bridge.onEvent?.({
        type: "context_stats",
        contextStats: { used: 900, remaining: 1_100, limit: 2_000, accuracy: "exact", updatedAt: "2026-09-23T12:00:00.000Z" },
      });
      const usage = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "context_usage" }>;
        } => event.event.type === "context_usage",
      );
      expect(usage.event.usage).toMatchObject({ totalTokens: 900, maxTokens: 2_000 });
      expect(events.filter((event) => event.event.type === "done")).toHaveLength(1);
      expect(events.some((event) =>
        event.event.type === "status" && event.event.turnStatus === "interrupted")).toBe(false);
    });

    it("never takes a trailing Droid context sample as the next turn's dispatch ack, and keeps it on its own turn", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "droid",
        model: "custom:claude-sonnet-5-thinking-32000",
        modelId: "droid/custom:claude-sonnet-5-thinking-32000",
      });

      await service.sendMessage({ sessionId: session.id, text: "First." }, { awaitDispatch: true });
      const firstDone = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "done" }>;
        } => event.event.type === "done",
      );
      const firstTurnId = firstDone.event.turnId;
      expect(mockState.droidPromptCalls[0]?.turnId).toBe(firstTurnId);

      let releaseTurn: () => void = () => {};
      mockState.droidPromptGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
      let dispatched = false;
      const second = service.sendMessage({ sessionId: session.id, text: "Second." }, { awaitBackendDispatch: true })
        .then(() => { dispatched = true; });
      await vi.waitFor(() => expect(mockState.droidPromptCalls).toHaveLength(2));
      const secondTurnId = mockState.droidPromptCalls[1]?.turnId;
      expect(typeof secondTurnId).toBe("string");
      expect(secondTurnId).not.toBe(firstTurnId);

      // Turn one's trailing sample lands while turn two waits on Droid.
      mockState.droidPooled.bridge.onEvent?.({
        type: "context_stats",
        contextStats: { used: 900, remaining: 1_100, limit: 2_000, accuracy: "exact", updatedAt: "2026-09-23T12:00:00.000Z" },
        turnId: firstTurnId,
      });
      const usage = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "context_usage" }>;
        } => event.event.type === "context_usage",
      );
      expect(usage.event.turnId).toBe(firstTurnId);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(dispatched).toBe(false);

      // A real stream event from turn two is the acknowledgement.
      mockState.droidPooled.bridge.onEvent?.({ type: "working_state_changed", state: "streaming_assistant_message" });
      await vi.waitFor(() => expect(dispatched).toBe(true));
      releaseTurn();
      await second;
    });
  });

  // --------------------------------------------------------------------------
  // updateSession
  // --------------------------------------------------------------------------

  describe("updateSession", () => {
    it("does not let a stale Claude title sync overwrite a newer rename", async () => {
      const { service, sessionService, session } = await createClaudeStreamFixture({
        sdkSessionId: "sdk-session-title-race",
        messages: [
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "Ready" }], usage: { input_tokens: 1, output_tokens: 1 } },
          },
          {
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "sdk-session-title-race",
          },
        ],
      });

      let releaseGenerated!: () => void;
      const generatedGate = new Promise<void>((resolve) => { releaseGenerated = resolve; });
      let markGeneratedStarted!: () => void;
      const generatedStarted = new Promise<void>((resolve) => { markGeneratedStarted = resolve; });
      const renameTitles: string[] = [];
      vi.mocked(renameSession)
        .mockImplementationOnce(async (_sessionId, title) => {
          renameTitles.push(title);
          markGeneratedStarted();
          await generatedGate;
        })
        .mockImplementationOnce(async (_sessionId, title) => {
          renameTitles.push(title);
        });

      const generated = service.updateSession({
        sessionId: session.id,
        title: "Generated Title",
        manuallyNamed: true,
      });
      await generatedStarted;

      const manual = service.updateSession({
        sessionId: session.id,
        title: "User Title",
        manuallyNamed: true,
      });
      await vi.waitFor(() => expect(sessionService.get(session.id)?.title).toBe("User Title"));

      releaseGenerated();
      await Promise.all([generated, manual]);

      expect(renameTitles).toEqual(["Generated Title", "User Title"]);
      expect(sessionService.getClaudeSessionPointerByChatSessionId(session.id)?.title).toBe("User Title");
    });

    it("broadcasts a session_meta_updated event with mode fields on a mode change", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      events.length = 0;

      await service.updateSession({
        sessionId: session.id,
        opencodePermissionMode: "plan",
      });

      const metaEvent = events
        .map((envelope) => envelope.event)
        .find((event): event is Extract<typeof event, { type: "session_meta_updated" }> =>
          event.type === "session_meta_updated");
      expect(metaEvent).toBeDefined();
      expect(metaEvent?.opencodePermissionMode).toBe("plan");
    });

    it("tells the open copies the model and effort when a save changes them, and only then", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      const modelNotices = () => events
        .map((envelope) => envelope.event)
        .filter((event): event is Extract<typeof event, { type: "session_meta_updated" }> =>
          event.type === "session_meta_updated" && "modelId" in event);
      events.length = 0;

      await service.updateSession({ sessionId: session.id, modelId: "opencode/openai/gpt-5.5" });
      expect(modelNotices()).toHaveLength(1);
      expect(modelNotices()[0]).toMatchObject({
        provider: "opencode",
        modelId: "opencode/openai/gpt-5.5",
        presetId: null,
      });
      expect(modelNotices()[0]?.model).toBe((await service.getSessionSummary(session.id))?.model);

      await service.updateSession({ sessionId: session.id, reasoningEffort: "high" });
      expect(modelNotices()).toHaveLength(2);
      expect(modelNotices()[1]).toMatchObject({
        modelId: "opencode/openai/gpt-5.5",
        reasoningEffort: "high",
      });

      // A save that leaves the model as it is sends no model notice.
      await service.updateSession({ sessionId: session.id, title: "Renamed" });
      await service.updateSession({ sessionId: session.id, opencodePermissionMode: "plan" });
      expect(modelNotices()).toHaveLength(2);
    });

    it("replays the full transcript when switching to an out-of-family model", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.sendMessage({
        sessionId: session.id,
        text: "Seamless replay-fork on model change.",
      }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(session.status).toBe("idle");
      });

      const updated = await service.updateSession({
        sessionId: session.id,
        modelId: "openai/gpt-5.5",
      });
      const persisted = readPersistedChatState(updated.id);

      expect(updated.provider).toBe("codex");
      expect(persisted.pendingTranscriptReplay).toContain("Seamless replay-fork on model change.");
      expect(persisted.pendingTranscriptReplay).toContain(COMPACT_REPLAY_HEADER);
    });

    it("resumes the Claude thread it left on a round trip, with only the turns it missed", async () => {
      // A restart below reads the conversation back from its file.
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      const { send } = installClaudeResponseFixture({ sdkSessionId: "sdk-round-trip", responseText: "Noted." });
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
      await service.sendMessage({ sessionId: session.id, text: "Remember the round trip." }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(readPersistedChatState(session.id).sdkSessionId).toBe("sdk-round-trip");
        expect(events.some((entry) => entry.event.type === "done")).toBe(true);
      });

      // A turn on another provider, which the Claude thread never heard.
      await service.updateSession({ sessionId: session.id, modelId: "opencode/openai/gpt-5.4" });
      mockState.openCodePromptCalls.length = 0;
      const doneBefore = events.filter((entry) => entry.event.type === "done").length;
      await service.sendMessage({ sessionId: session.id, text: "Said while away." }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(mockState.openCodePromptCalls).toHaveLength(1);
        expect(events.filter((entry) => entry.event.type === "done").length).toBeGreaterThan(doneBefore);
      });
      // Its first time in the chat: the whole conversation, compact.
      expect(mockState.openCodePromptCalls[0]!.text).toContain(COMPACT_REPLAY_HEADER);
      expect(mockState.openCodePromptCalls[0]!.text).toContain("Remember the round trip.");
      vi.mocked(claudeSdkCreateSessionCompat).mockClear();
      vi.mocked(claudeSdkResumeSessionCompat).mockClear();
      // The kept thread outlives a restart: a new service knows it only from disk.
      service.forceDisposeAll();
      const { service: restarted } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });

      const back = await restarted.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });

      expect(back.provider).toBe("claude");
      const persisted = readPersistedChatState(session.id);
      expect(persisted.claudeFreshThreadPending).not.toBe(true);
      expect(persisted.sdkSessionId).toBe("sdk-round-trip");

      await restarted.sendMessage({ sessionId: session.id, text: "Still there?" }, { awaitDispatch: true });
      await vi.waitFor(() => expect(send.mock.calls.some((call) => JSON.stringify(call[0]).includes("Still there?"))).toBe(true));
      const prompt = send.mock.calls
        .map((call) => JSON.stringify(call[0]))
        .find((sent) => sent.includes("Still there?"));
      // Only what it missed: the thread already holds its own turns.
      expect(prompt).toContain(MISSED_TURNS_REPLAY_HEADER);
      expect(prompt).toContain("Said while away.");
      expect(prompt).not.toContain("Remember the round trip.");
      expect(prompt).not.toContain("Recent Conversation Tail");
      expect(claudeSdkResumeSessionCompat).toHaveBeenCalled();
      expect(claudeSdkCreateSessionCompat).not.toHaveBeenCalled();
    });

    it.each([
      ["accepts the insert", false],
      ["refuses the insert", true],
    ])("puts a resumed Codex thread's missed turns in its history natively, or as text when Codex %s", async (_label, refused) => {
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      installClaudeResponseFixture({ sdkSessionId: "sdk-codex-trip", responseText: "Noted." });
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "Remember the Codex thread." }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { threadId: readPersistedChatState(session.id).threadId, turn: { id: `turn-${mockState.codexTurnCounter}`, status: "completed" } },
      });
      await vi.waitFor(() => expect(events.some((entry) => entry.event.type === "done")).toBe(true));

      await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });
      const doneBefore = events.filter((entry) => entry.event.type === "done").length;
      await service.sendMessage({ sessionId: session.id, text: "Said while Codex was away." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(events.filter((entry) => entry.event.type === "done").length).toBeGreaterThan(doneBefore));

      if (refused) mockState.codexResponseOverrides.set("thread/inject_items", { error: { code: -32601, message: "Method not found" } });
      mockState.codexRequestPayloads = [];
      await service.updateSession({ sessionId: session.id, modelId: "openai/gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "Back on Codex?" }, { awaitDispatch: true });
      await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true));

      const inject = mockState.codexRequestPayloads.find((payload) => payload.method === "thread/inject_items");
      const injected = JSON.stringify(inject?.params ?? null);
      expect(injected).toContain("Said while Codex was away.");
      expect(injected).not.toContain("Remember the Codex thread.");
      const turnInput = JSON.stringify(mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start")?.params);
      expect(turnInput).toContain("Back on Codex?");
      if (refused) {
        // Nothing went in: the missed turns ride the message as text.
        expect(turnInput).toContain(MISSED_TURNS_REPLAY_HEADER);
        expect(turnInput).toContain("Said while Codex was away.");
      } else {
        // In the thread already: never sent twice, a restart included.
        expect(turnInput).not.toContain(MISSED_TURNS_REPLAY_HEADER);
        expect(turnInput).not.toContain("Said while Codex was away.");
        expect(readPersistedChatState(session.id).pendingTranscriptReplay ?? null).toBeNull();
      }
    });

    it("imports a resumed Copilot session's missed turns, dropping only the import's own echoes", async () => {
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      installClaudeResponseFixture({ sdkSessionId: "sdk-copilot-trip", responseText: "Noted." });
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({
        laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
      } as never);
      const doneCount = () => events.filter((entry) => entry.event.type === "done").length;
      await service.sendMessage({ sessionId: session.id, text: "Remember the Copilot session." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(doneCount()).toBe(1));

      await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });
      await service.sendMessage({ sessionId: session.id, text: "Said while Copilot was away." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(doneCount()).toBe(2));

      expect(readPersistedChatState(session.id).parkedProviderThreads?.copilot).toBeTruthy();
      const imported: Array<{ role: string; text: string }> = [];
      // The move back opens a new connection: give it Copilot's import, which
      // echoes each imported message as a live event before the call answers,
      // and a turn whose real answer has the same text as an imported one.
      const acquire = vi.mocked(acquireCopilotSdkConnection);
      const opener = acquire.getMockImplementation()!;
      acquire.mockImplementationOnce(async (...args: Parameters<typeof acquireCopilotSdkConnection>) => {
        const acquired = await opener(...args);
        const pooled = acquired.pooled as any;
        pooled.importConversation = vi.fn(async (chatId: string, messages: Array<{ role: string; text: string }>) => {
          imported.push(...messages);
          for (const message of messages) {
            pooled.bridge.onEvent?.(chatId, {
              type: message.role === "user" ? "user.message" : "assistant.message",
              data: { content: message.text, messageId: `imported-${imported.length}` },
            });
          }
        });
        pooled.send.mockImplementation(async (chatId: string) => {
          queueMicrotask(() => {
            pooled.bridge.onEvent?.(chatId, { type: "assistant.message", data: { content: "Noted.", messageId: "real-answer" } });
            pooled.bridge.onEvent?.(chatId, { type: "session.idle", data: {} });
          });
          return "copilot-message-2";
        });
        return acquired;
      });
      await service.updateSession({ sessionId: session.id, modelId: "github-copilot/auto" });
      const shownBefore = events.length;
      await service.sendMessage({ sessionId: session.id, text: "Back on Copilot?" }, { awaitDispatch: true });
      await vi.waitFor(() => expect(doneCount()).toBe(3));

      expect(imported.map((message) => message.text).join("\n")).toContain("Said while Copilot was away.");
      expect(imported.some((message) => message.role === "assistant" && message.text.includes("Noted."))).toBe(true);
      const prompt = String((mockState.copilotPooled as any).send.mock.calls.at(-1)?.[1] ?? "");
      expect(prompt).toContain("Back on Copilot?");
      expect(prompt).not.toContain(MISSED_TURNS_REPLAY_HEADER);
      const shown = events.slice(shownBefore).map((entry) => entry.event);
      // The echoes are not this turn's prompt or answer; the real answer is.
      expect(shown.filter((event) => event.type === "user_message" && String((event as { text?: string }).text).includes("Said while Copilot was away."))).toHaveLength(0);
      expect(shown.filter((event) => event.type === "text" && (event as { text?: string }).text === "Noted.")).toHaveLength(1);
    });

    it.each([
      ["a move back to it", true],
      ["another model on the same provider", false],
    ])("sends the whole conversation when OpenCode opens a new session instead of the kept one, after %s", async (_label, viaOtherProvider) => {
      const events: AgentChatEventEnvelope[] = [];
      installClaudeResponseFixture({ sdkSessionId: "sdk-kept-gone", responseText: "Noted." });
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
      const doneCount = () => events.filter((entry) => entry.event.type === "done").length;
      const turn = async (text: string) => {
        const before = doneCount();
        await service.sendMessage({ sessionId: session.id, text }, { awaitDispatch: true });
        await vi.waitFor(() => expect(doneCount()).toBeGreaterThan(before));
      };
      await turn("First said on Claude.");
      await service.updateSession({ sessionId: session.id, modelId: "opencode/openai/gpt-5.4" });
      mockState.openCodePromptCalls.length = 0;
      await turn("Said on OpenCode.");
      const keptSessionId = mockState.openCodePromptCalls[0]!.sessionID;
      if (viaOtherProvider) {
        await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });
        await turn("Said on Claude again.");
      }
      // OpenCode no longer has the kept session; it opens an empty one.
      mockState.openCodeMissingSessionIds.add(keptSessionId);

      await service.updateSession({
        sessionId: session.id,
        modelId: viaOtherProvider ? "opencode/openai/gpt-5.4" : "opencode/anthropic/claude-sonnet-5",
      });
      mockState.openCodePromptCalls.length = 0;
      await turn("Back on OpenCode.");

      const call = mockState.openCodePromptCalls[0]!;
      expect(call.sessionID).not.toBe(keptSessionId);
      // The new session has heard nothing, so it gets all of it, not only
      // what the kept one missed.
      expect(call.text).toContain(COMPACT_REPLAY_HEADER);
      expect(call.text).not.toContain(MISSED_TURNS_REPLAY_HEADER);
      expect(call.text).toContain("First said on Claude.");
      expect(call.text).toContain("Said on OpenCode.");
      if (viaOtherProvider) expect(call.text).toContain("Said on Claude again.");
    });

    it("keeps the missed turns for the next send when the first turn after a switch back fails before Claude gets it", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
      await service.sendMessage({ sessionId: session.id, text: "Said on Claude." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(events.some((entry) => entry.event.type === "done")).toBe(true));
      await service.updateSession({ sessionId: session.id, modelId: "opencode/openai/gpt-5.4" });
      mockState.openCodePromptCalls.length = 0;
      const doneBefore = events.filter((entry) => entry.event.type === "done").length;
      await service.sendMessage({ sessionId: session.id, text: "Carry this across." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(events.filter((entry) => entry.event.type === "done").length).toBeGreaterThan(doneBefore));
      // Claude cannot start: the turn fails before its message is written.
      let launchFailures = 0;
      const failLaunch = () => {
        launchFailures += 1;
        throw new Error("Claude Code failed to start.");
      };
      vi.mocked(claudeSdkCreateSessionCompat).mockImplementation(failLaunch);
      vi.mocked(claudeSdkResumeSessionCompat).mockImplementation(failLaunch);
      await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });

      await service.sendMessage({ sessionId: session.id, text: "First turn on Claude." }).catch(() => undefined);
      await vi.waitFor(() => expect(session.status).toBe("idle"));
      // The injected launch failure is what this turn hit.
      expect(launchFailures).toBeGreaterThan(0);

      // The next launch succeeds and still carries what the Claude thread missed.
      const { send } = installClaudeResponseFixture({ sdkSessionId: "sdk-after-failure", responseText: "Noted." });
      await service.sendMessage({ sessionId: session.id, text: "Second try." }, { awaitDispatch: true });
      await vi.waitFor(() => expect(send.mock.calls.some((call) => JSON.stringify(call[0]).includes("Second try."))).toBe(true));
      const prompt = send.mock.calls.map((call) => JSON.stringify(call[0])).find((sent) => sent.includes("Second try."));
      expect(prompt).toContain("Carry this across.");
    });

    it("changes only the model when switching models with independent settings selected", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
        modelId: "openai/gpt-5.5",
        reasoningEffort: "high",
        fastMode: true,
        permissionMode: "plan",
        codexApprovalPolicy: "on-failure",
        codexSandbox: "workspace-write",
        codexConfigSource: "flags",
      });
      const before = {
        reasoningEffort: session.reasoningEffort,
        permissionMode: session.permissionMode,
        codexApprovalPolicy: session.codexApprovalPolicy,
        codexSandbox: session.codexSandbox,
        codexConfigSource: session.codexConfigSource,
      };

      const updated = await service.updateSession({
        sessionId: session.id,
        modelId: "anthropic/claude-sonnet-5",
      });

      expect(updated.provider).toBe("claude");
      expect(updated.modelId).toBe("anthropic/claude-sonnet-5");
      expect(updated).toMatchObject(before);
      // Fast is the one control that belongs to the model: Sonnet has no fast
      // tier, so the switch clears it.
      expect(updated.fastMode).not.toBe(true);
    });

    it("does not broadcast mode fields when no mode field is updated", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      events.length = 0;

      await service.updateSession({
        sessionId: session.id,
        reasoningEffort: "high",
      });

      const metaEventsWithMode = events
        .map((envelope) => envelope.event)
        .filter((event) => event.type === "session_meta_updated")
        .filter((event) => "opencodePermissionMode" in event
          || "permissionMode" in event
          || "codexApprovalPolicy" in event
          || "cursorModeId" in event);
      expect(metaEventsWithMode).toHaveLength(0);
    });

    it("resets title to default when set to empty string", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      await service.updateSession({
        sessionId: session.id,
        title: "",
      });

      expect(sessionService.updateMeta).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: session.id, title: "OpenCode chat" }),
      );
    });

    it("normalizes reasoning effort trimming and lowercase", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      const updated = await service.updateSession({
        sessionId: session.id,
        reasoningEffort: "  MEDIUM  ",
      });

      expect(updated.reasoningEffort).toBe("medium");
    });

    it("throws when updating with unknown model id", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      await expect(
        service.updateSession({
          sessionId: session.id,
          modelId: "totally-fake-model-123",
        }),
      ).rejects.toThrow(/unknown model/i);
    });

    it("throws when updating with empty model id", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      await expect(
        service.updateSession({
          sessionId: session.id,
          modelId: "",
        }),
      ).rejects.toThrow(/modelId is required/i);
    });

    it("manuallyNamed suppresses auto-titling after sendMessage", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const send = vi.fn().mockResolvedValue(undefined);
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;

      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        send,
        stream: vi.fn(() => (async function* () {
          streamCall += 1;
          if (streamCall === 1) {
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
            message: {
              content: [{ type: "text", text: "Done" }],
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          };
          yield {
            type: "result",
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        })()),
        close: vi.fn(),
        sessionId: "sdk-session-1",
        setPermissionMode,
      } as any);

      const { service, sessionService, aiIntegrationService } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });

      // Set the title manually with manuallyNamed flag
      await service.updateSession({
        sessionId: session.id,
        title: "My Title",
        manuallyNamed: true,
      });

      expect(sessionService.updateMeta).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: session.id, title: "My Title" }),
      );

      // Send a message — this would normally trigger auto-titling
      await service.sendMessage({
        sessionId: session.id,
        text: "Build me a new feature",
      });

      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "done",
      );

      // Give auto-title / idle status-line a chance to fire (void promises)
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(sessionService.get(session.id)?.title).toBe("My Title");
      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalled();
      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: expect.stringContaining("Write a short statusLine"),
          systemPrompt: expect.stringContaining("Copy these current values unchanged: chatTitle, laneName"),
        }),
      );
    });

    it("does not clobber a manual rename that lands while auto-titling is in flight", async () => {
      const events: AgentChatEventEnvelope[] = [];
      installAutoTitleClaudeStream();
      installAutoTitleAuth();

      let renameDuringNaming: Promise<unknown> | null = null;
      const { service, sessionService, aiIntegrationService } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });

      // The naming request only resolves after the user has renamed the chat,
      // which is exactly the race that used to overwrite their title and clear
      // the manuallyNamed flag.
      aiIntegrationService.summarizeTerminal.mockImplementation(async () => {
        if (renameDuringNaming) return { text: "Model Picked That" } as never;
        renameDuringNaming = service.updateSession({
          sessionId: session.id,
          title: "User Picked This",
          manuallyNamed: true,
        });
        await renameDuringNaming;
        return { text: "Model Picked That" } as never;
      });

      await service.sendMessage({ sessionId: session.id, text: "Build me a new feature" });
      await waitForEvent(events, (event): event is AgentChatEventEnvelope => event.event.type === "done");
      await waitFor(() => Boolean(renameDuringNaming));
      await renameDuringNaming;
      // Wait for the clobber itself rather than a fixed delay: a clobber lands as
      // soon as the naming call resolves. It must not happen, so the timeout is
      // the passing path here.
      await waitFor(() => sessionService.get(session.id)?.title === "Model Picked That", 1_000)
        .catch(() => undefined);

      expect(renameDuringNaming, "auto-title never ran, so the race was not exercised").not.toBeNull();
      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalled();
      expect(sessionService.get(session.id)?.title).toBe("User Picked This");
      expect(sessionService.get(session.id)?.manuallyNamed).toBe(true);
      expect(sessionService.updateMeta).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Model Picked That" }),
      );
    });

    it("falls back to a deterministic title when every naming model fails", async () => {
      const events: AgentChatEventEnvelope[] = [];
      installAutoTitleClaudeStream();
      installAutoTitleAuth();

      const { service, sessionService, aiIntegrationService } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      // A provider-level failure condemns each provider in turn, so the chain
      // runs out of models — the chat must still never sit on "Claude chat".
      aiIntegrationService.summarizeTerminal.mockRejectedValue(
        new Error("The model is not supported when using Codex with a ChatGPT account."),
      );

      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
      await service.sendMessage({ sessionId: session.id, text: "Rewrite the lane naming fallback chain" });
      await waitForEvent(events, (event): event is AgentChatEventEnvelope => event.event.type === "done");
      await waitFor(() => (sessionService.get(session.id)?.title ?? "") !== "Claude chat");

      const title = sessionService.get(session.id)?.title ?? "";
      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalled();
      expect(title).not.toBe("Claude chat");
      expect(title.split(/\s+/).filter(Boolean).length).toBeGreaterThanOrEqual(2);
      expect(title.toLowerCase()).toContain("lane");
    });
  });

  describe("regenerateSessionMetadata", () => {
    const generatedMetadata = {
      chatTitle: "Refresh Session Metadata",
      laneName: "Metadata Refresh",
      statusLine: "Regenerating visible session details",
    };

    it("lets an explicit request replace a manual title and updates all three fields", async () => {
      installAutoTitleAuth();
      const { service, sessionService, laneService, aiIntegrationService } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      await service.updateSession({
        sessionId: session.id,
        title: "The user's chosen title",
        manuallyNamed: true,
      });
      aiIntegrationService.summarizeTerminal.mockResolvedValue({
        text: JSON.stringify(generatedMetadata),
        structuredOutput: generatedMetadata,
      } as never);

      const result = await service.regenerateSessionMetadata({ sessionId: session.id });

      expect(result.applied).toEqual(["title", "statusLine", "laneName"]);
      expect(result.skipped).toEqual([]);
      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
      expect(sessionService.updateMeta).toHaveBeenLastCalledWith({
        sessionId: session.id,
        title: generatedMetadata.chatTitle,
        manuallyNamed: true,
      });
      expect(sessionService.setStatusNote).toHaveBeenCalledWith(session.id, generatedMetadata.statusLine);
      expect(laneService.rename).toHaveBeenCalledWith({
        laneId: "lane-2",
        name: generatedMetadata.laneName,
      });
      expect(sessionService.get(session.id)).toMatchObject({
        title: generatedMetadata.chatTitle,
        manuallyNamed: true,
        statusNote: generatedMetadata.statusLine,
      });
    });

    it("applies a usable title when the model leaves the status line empty", async () => {
      installAutoTitleAuth();
      const { service, sessionService, aiIntegrationService } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      const sparseMetadata = { ...generatedMetadata, statusLine: "" };
      aiIntegrationService.summarizeTerminal.mockResolvedValue({
        text: JSON.stringify(sparseMetadata),
        structuredOutput: sparseMetadata,
      } as never);

      const result = await service.regenerateSessionMetadata({
        sessionId: session.id,
        fields: ["title", "statusLine"],
      });

      expect(result.applied).toEqual(["title"]);
      expect(result.skipped).toEqual(["statusLine"]);
      expect(sessionService.get(session.id)?.title).toBe(generatedMetadata.chatTitle);
      expect(sessionService.setStatusNote).not.toHaveBeenCalled();
    });

    it("hands the namer each streamed reply as whole words, one paragraph per message", async () => {
      installAutoTitleAuth();
      installRealTranscriptParser();
      const { service, aiIntegrationService } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      const at = "2026-10-09T21:25:49.000Z";
      writeTestTranscriptEnvelopes(session.id, [
        { sessionId: session.id, timestamp: at, event: { type: "user_message", text: "What can you do alone?" } },
        ...["Anything that raises a", " Windows admin (UAC) prompt,", " I can't click through."].map((text) => ({
          sessionId: session.id,
          timestamp: at,
          event: { type: "text" as const, text, turnId: "turn-1", messageId: "msg-1" },
        })),
        { sessionId: session.id, timestamp: at, event: { type: "text", text: "Nothing is started yet.", turnId: "turn-1", messageId: "msg-2" } },
      ] as AgentChatEventEnvelope[]);
      aiIntegrationService.summarizeTerminal.mockResolvedValue({
        text: JSON.stringify(generatedMetadata),
        structuredOutput: generatedMetadata,
      } as never);

      await service.regenerateSessionMetadata({ sessionId: session.id, fields: ["statusLine"] });

      expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledWith(expect.objectContaining({
        prompt: expect.stringContaining(
          "Anything that raises a Windows admin (UAC) prompt, I can't click through.\n\nNothing is started yet.",
        ),
      }));
    });

    it("keeps a same-text manual rename made while generation is in flight", async () => {
      installAutoTitleAuth();
      const { service, sessionService, laneService, aiIntegrationService } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      const existingTitle = sessionService.get(session.id)?.title;
      expect(existingTitle).toBeTruthy();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      aiIntegrationService.summarizeTerminal.mockImplementation(async () => {
        await gate;
        return {
          text: JSON.stringify(generatedMetadata),
          structuredOutput: generatedMetadata,
        } as never;
      });

      const regeneration = service.regenerateSessionMetadata({ sessionId: session.id });
      await vi.waitFor(() => expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1));
      await service.updateSession({
        sessionId: session.id,
        title: existingTitle!,
        manuallyNamed: true,
      });
      release();

      const result = await regeneration;

      expect(result.applied).toEqual(["statusLine", "laneName"]);
      expect(result.skipped).toEqual(["title"]);
      expect(sessionService.get(session.id)).toMatchObject({
        title: existingTitle,
        manuallyNamed: true,
        statusNote: generatedMetadata.statusLine,
      });
      expect(sessionService.updateMeta).not.toHaveBeenCalledWith(expect.objectContaining({
        title: generatedMetadata.chatTitle,
      }));
      expect(laneService.rename).toHaveBeenCalledWith({ laneId: "lane-2", name: generatedMetadata.laneName });
    });

    it("does not let a newer request apply a stale lane name", async () => {
      installAutoTitleAuth();
      const { service, laneService, aiIntegrationService } = createService();
      const session = await service.createSession({
        laneId: "lane-2",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });
      const staleMetadata = { ...generatedMetadata, laneName: "Stale Lane Name" };
      const freshMetadata = { ...generatedMetadata, laneName: "Fresh Lane Name" };
      let aiCall = 0;
      let releaseFirstModel!: () => void;
      const firstModelGate = new Promise<void>((resolve) => { releaseFirstModel = resolve; });
      let releaseStaleLaneLookup!: () => void;
      const staleLaneLookup = new Promise<void>((resolve) => { releaseStaleLaneLookup = resolve; });
      let summaryCall = 0;
      const originalGetSummary = laneService.getSummary;
      laneService.getSummary = vi.fn(async (laneId: string) => {
        summaryCall += 1;
        if (summaryCall === 2) await staleLaneLookup;
        return await originalGetSummary(laneId);
      });
      aiIntegrationService.summarizeTerminal.mockImplementation(async () => {
        aiCall += 1;
        if (aiCall === 1) await firstModelGate;
        const metadata = aiCall === 1 ? staleMetadata : freshMetadata;
        return { text: JSON.stringify(metadata), structuredOutput: metadata } as never;
      });

      const staleRequest = service.regenerateSessionMetadata({ sessionId: session.id, fields: ["laneName"] });
      await vi.waitFor(() => expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1));
      releaseFirstModel();
      await vi.waitFor(() => expect(summaryCall).toBe(2));

      const freshRequest = service.regenerateSessionMetadata({ sessionId: session.id, fields: ["laneName"] });
      await expect(freshRequest).resolves.toMatchObject({ applied: ["laneName"], skipped: [] });
      releaseStaleLaneLookup();

      await expect(staleRequest).resolves.toMatchObject({ applied: [], skipped: ["laneName"] });
      expect(laneService.rename).toHaveBeenCalledTimes(1);
      expect(laneService.rename).toHaveBeenCalledWith({ laneId: "lane-2", name: freshMetadata.laneName });
    });
  });
});


describe("claude output style listing", () => {
  it("does not persist an output style just because the list was shown", async () => {
    // A persisted style reads as the user's selection, and ADE then sends it
    // at flag tier over Claude's own resolution. Listing must not create one.
    const { service } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
    });

    await service.sendMessage({ sessionId: session.id, text: "/output-style" });

    expect(readPersistedChatState(session.id).claudeOutputStyle ?? null).toBeNull();
    expect((await service.getSessionSummary(session.id))?.claudeOutputStyle ?? null).toBeNull();
  });
});
