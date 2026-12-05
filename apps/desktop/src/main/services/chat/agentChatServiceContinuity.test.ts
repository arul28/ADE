import {
  AgentChatEventEnvelope,
  claudeSdkCreateSessionCompat,
  claudeSdkResumeSessionCompat,
  createScheduledWorkDb,
  createService,
  detectAllAuth,
  flushAllQueuedTranscriptWrites,
  fs,
  gzipSync,
  injectFsFault,
  mockState,
  os,
  parseAgentChatTranscript,
  path,
  readPersistedChatState,
  readThreadPointerLedger,
  startup,
  storedWakeup,
  tmpRoot,
  waitFor,
  waitForEvent,
  waitForFakeTimerCondition,
  writePersistedChatState,
} from "./agentChatService.testHarness";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

describe("suggestLaneNameFromPrompt", () => {
  function createProjectConfigServiceWithTitleOptions(
    options: { titleGenerationEnabled?: boolean; titleModelId?: string | null; legacyTitleModelId?: string } = {},
  ) {
    const titleOptions: Record<string, unknown> = {};
    if (typeof options.titleGenerationEnabled === "boolean") titleOptions.enabled = options.titleGenerationEnabled;
    if (options.titleModelId !== undefined) titleOptions.modelId = options.titleModelId;
    const sessionIntelligence = Object.keys(titleOptions).length ? { titles: titleOptions } : {};
    return {
      get: vi.fn(() => ({
        effective: {
          ai: {
            permissions: {
              cli: { mode: "edit" },
              inProcess: { mode: "edit" },
            },
            chat: {
              ...(options.legacyTitleModelId ? { autoTitleModelId: options.legacyTitleModelId } : {}),
            },
            sessionIntelligence,
          },
        },
      })),
      getAll: vi.fn(() => ({})),
      set: vi.fn(),
    } as any;
  }

  function createSuggestService(options: { titleGenerationEnabled?: boolean; titleModelId?: string | null; legacyTitleModelId?: string } = {}) {
    return createService({
      projectConfigService: createProjectConfigServiceWithTitleOptions(options),
    });
  }

  it.each([
    ["an empty prompt", "", "parallel-task"],
    ["a whitespace-only prompt", "   \t\n  ", "parallel-task"],
    ["a short prompt (fallback slug, no auth = no models)", "Fix the login bug", "fix-login-bug"],
    ["a long prompt (first 5 meaningful words)", "Refactor the authentication service to use JWT tokens", "refactor-authentication-service-jwt-tokens"],
    ["special characters", "Fix bug #123 in module!", "fix-bug-123-module"],
    ["repeated whitespace", "  fix   the   bug   now   please  ", "fix-bug-now"],
  ])("suggests a lane name from %s", async (_label, prompt, expected) => {
    const { service } = createSuggestService();
    const result = await service.suggestLaneNameFromPrompt({
      prompt,
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });
    expect(result).toBe(expected);
  });

  it("truncates the fallback slug to 48 characters", async () => {
    const { service } = createSuggestService();
    const result = await service.suggestLaneNameFromPrompt({
      prompt: "superlongwordthatexceedsfortyeightcharacterswhenalone secondword thirdword fourthword",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });
    expect(result.length).toBeLessThanOrEqual(48);
  });

  it("falls back when the model runtime throws an error", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);

    const { service, logger, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockRejectedValue(new Error("API rate limited"));
    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Write a test suite",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result).toBe("write-test-suite");
    expect(logger.warn).toHaveBeenCalledWith(
      "agent_chat.suggest_lane_name_failed",
      expect.objectContaining({ error: "API rate limited" }),
    );
  });

  it("still names with AI when title generation is disabled in Settings", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);

    const { service, aiIntegrationService } = createSuggestService({ titleGenerationEnabled: false });
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: "Login Bug Fix",
      inputTokens: 10,
      outputTokens: 5,
    } as any);
    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Fix the authentication login failure in the dashboard",
      modelId: "anthropic/claude-haiku-4-5",
      provider: "claude",
      laneId: "lane-1",
      fallbackName: "chat-20260514-010203",
    });

    expect(result).toBe("login-bug-fix");
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalled();
  });

  it("preserves the generated suffix when the prompt fallback is generic", async () => {
    const { service } = createSuggestService();
    const result = await service.suggestLaneNameFromPrompt({
      prompt: "!!!",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
      fallbackName: "chat-20260514-010203",
    });

    expect(result).toBe("parallel-task-20260514-010203");
  });

  it("uses AI-generated name when the model runtime succeeds", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: "Login Bug Fix",
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Fix the authentication login failure in the dashboard",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result).toBe("login-bug-fix");
  });

  it("prefers the cheap helper for the ADE provider over the requested session model", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService({ titleModelId: "openai/gpt-5.4-mini" });
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: "Auto Create Lane Fix",
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Fix auto create lane routing and naming",
      modelId: "openai/gpt-5.5",
      provider: "codex",
      laneId: "lane-1",
      fallbackName: "chat-20260514-010203",
    });

    expect(result).toBe("auto-create-lane-fix");
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({
      model: "openai/gpt-6-luna",
      taskType: "session_title",
    }));
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
  });

  it("does not fall back to a legacy title model when session intelligence model is explicitly cleared", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService({
      titleModelId: null,
      legacyTitleModelId: "openai/gpt-5.4-mini",
    });
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: "Fallback Title",
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Fix null model clearing for background jobs",
      modelId: "anthropic/claude-sonnet-5",
      laneId: "lane-1",
    });

    expect(result).toBe("fallback-title");
    expect(aiIntegrationService.summarizeTerminal).not.toHaveBeenCalledWith(expect.objectContaining({
      model: "openai/gpt-5.4-mini",
    }));
    expect(aiIntegrationService.summarizeTerminal).not.toHaveBeenCalledWith(expect.objectContaining({
      model: "anthropic/claude-haiku-4-5",
    }));
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({
      model: "anthropic/claude-sonnet-5",
    }));
  });

  it("normalizes AI-generated name: strips special chars and lowercases", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: "JWT Auth Refactor!",
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Refactor auth to use JWT",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result).toBe("jwt-auth-refactor");
  });

  it("normalizes AI-generated name: truncates to 60 characters", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const longName = "a".repeat(70);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: longName,
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Do a very long task",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result.length).toBeLessThanOrEqual(60);
  });

  it("trims edge hyphens after AI title truncation", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: `${"a".repeat(55)}- tail`,
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Trim the generated lane name",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result).toBe("a".repeat(55));
  });

  it("falls back when AI returns empty text after sanitization", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValue({
      text: "!!!",
      inputTokens: 10,
      outputTokens: 5,
    } as any);

    const result = await service.suggestLaneNameFromPrompt({
      prompt: "Something useful",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
    });

    expect(result).toBe("something-useful");
  });

  it("handles null/undefined args fields gracefully", async () => {
    const { service } = createSuggestService();
    const result = await service.suggestLaneNameFromPrompt({
      prompt: null as any,
      modelId: null as any,
      laneId: null as any,
    });
    expect(result).toBe("parallel-task");
  });

  it("generates one structured lane and branch identity with low reasoning", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({
        laneTitle: "Naming Auto Created Lanes",
        branchFragment: "naming-auto-created-lanes",
      }),
      inputTokens: 10,
      outputTokens: 8,
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "Can we discuss how ADE names auto-created lanes?",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      fallbackName: "Naming Auto Created Lanes",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(result).toMatchObject({
      laneTitle: "Naming Auto Created Lanes",
      branchFragment: "naming-auto-created-lanes",
      source: "ai",
    });
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledWith(expect.objectContaining({
      model: "openai/gpt-5.4",
    }));
  });

  it("previews Claude's lane-naming account without placing a chat on it", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    const accountUsage = {
      getUsageSnapshot: vi.fn(() => ({ windows: [], accounts: [] })),
      resolveBalancedInstance: vi.fn(() => ({ instanceId: "claude", reason: "most room to spend before reset" })),
      peekBalancedInstance: vi.fn(() => ({ instanceId: "work", reason: "preview" })),
      getAccountBalanceLoad: vi.fn(() => new Map()),
    };
    const { service, aiIntegrationService } = createService({
      getAccountUsage: () => accountUsage as any,
    });
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Capacity Rotation", branchFragment: "capacity-rotation" }),
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "Use the reserve Claude account for one of every three chats.",
      provider: "claude",
      modelId: "anthropic/claude-haiku-4-5",
      laneId: "lane-1",
      temporaryBranch: "ade/capacity-rotation",
    });

    expect(result).toMatchObject({ source: "ai", laneTitle: "Capacity Rotation" });
    expect(accountUsage.peekBalancedInstance).toHaveBeenCalledWith("claude");
    expect(accountUsage.resolveBalancedInstance).not.toHaveBeenCalled();
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
  });

  it("preserves a valid title when structured branch output is invalid", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Claude OAuth Login", branchFragment: "refs/heads/NOPE" }),
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "The Claude auth login button hangs after OAuth redirects.",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(result.laneTitle).toBe("Claude OAuth Login");
    expect(result.branchFragment).toBe("claude-oauth-login");
  });

  it("does not let a mentioned lane's branch fragment override this prompt's title", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({
        laneTitle: "Ok Something Super Weird Happened",
        branchFragment: "chat-mention-tags",
      }),
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "ok something super weird happened. why is Chat Mention Tags showing pr 1068?",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      fallbackName: "Ok Something Super Weird Happened",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(result.laneTitle).toBe("Ok Something Super Weird Happened");
    expect(result.branchFragment).toBe("ok-something-super-weird-happened");
    expect(result.source).toBe("ai");
  });

  it("clamps an over-long AI identity instead of discarding it for a slug", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    // Six words is guidance for the model, not a gate: a seven-word answer is
    // trimmed, never thrown away in favour of the deterministic slug.
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({
        laneTitle: "Rework Session Naming Fallback Chain For Chats",
        branchFragment: "rework-session-naming-fallback-chain-for-chats",
      }),
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "Rework the session naming fallback chain",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(result.source).toBe("ai");
    expect(result.laneTitle).toBe("Rework Session Naming Fallback Chain For");
    expect(result.branchFragment).toBe("rework-session-naming-fallback-chain-for");
  });

  it("retries the next model when structured fields are unusable, then falls back deterministically", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Fix", branchFragment: "refs/heads/NOPE" }),
    } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "The Claude auth login button hangs after OAuth redirects.",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(result).toMatchObject({
      laneTitle: "Claude Auth Login Button Hangs",
      branchFragment: "claude-auth-login-button-hangs",
      source: "deterministic",
    });
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({
      model: "openai/gpt-5.4",
    }));
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
  });

  it("keeps the deterministic identity when the cheap helper answers unusably, without asking the launched model", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService({ titleModelId: "openai/gpt-5.4-mini" });
    vi.mocked(aiIntegrationService.summarizeTerminal)
      .mockResolvedValueOnce({
        text: JSON.stringify({ laneTitle: "Fix", branchFragment: "refs/heads/NOPE" }),
      } as any)
      .mockResolvedValueOnce({
        text: JSON.stringify({ laneTitle: "Claude OAuth Login", branchFragment: "claude-oauth-login" }),
      } as any);

    const result = await service.generateAutoLaneIdentity({
      prompt: "The Claude auth login button hangs after OAuth redirects.",
      modelId: "openai/gpt-5.4",
      provider: "codex",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    // One model per chat provider: a Codex chat names only on Luna.
    expect(result).toMatchObject({ source: "deterministic" });
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledWith(expect.objectContaining({
      model: "openai/gpt-6-luna",
    }));
  });

  it("uses the cheap helper before the launched model", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService({ titleModelId: "openai/gpt-5.4-mini" });
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Lane Naming", branchFragment: "lane-naming" }),
    } as any);

    await service.generateAutoLaneIdentity({
      prompt: "Rename automatic lanes",
      modelId: "openai/gpt-5.4",
      provider: "codex",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(aiIntegrationService.summarizeTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({
      model: "openai/gpt-6-luna",
    }));
  });

  it("uses the launched chat model when no title model is configured", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Lane Naming", branchFragment: "lane-naming" }),
    } as any);

    await service.generateAutoLaneIdentity({
      prompt: "Rename automatic lanes",
      modelId: "openai/gpt-5.4",
      chatModelId: "openai/gpt-5.4",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
    });

    expect(aiIntegrationService.summarizeTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({
      model: "openai/gpt-5.4",
    }));
  });

  it("passes bounded existing image attachments to capable naming providers", async () => {
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
    ]);
    const imagePath = path.join(tmpRoot, "settings.png");
    fs.writeFileSync(imagePath, "png");
    const { service, aiIntegrationService } = createSuggestService();
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Settings Panel Spacing", branchFragment: "settings-panel-spacing" }),
    } as any);

    await service.generateAutoLaneIdentity({
      prompt: "Please fix this spacing",
      modelId: "openai/gpt-5.4",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
      attachments: [
        { type: "image", path: imagePath },
        { type: "file", path: path.join(tmpRoot, "large.zip") },
      ],
    });

    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledWith(expect.objectContaining({
      imagePaths: [fs.realpathSync(imagePath)],
    }));

    // Non-vision providers omit imagePaths when text is present and skip blind image-only calls.
    vi.mocked(aiIntegrationService.summarizeTerminal).mockClear();
    vi.mocked(detectAllAuth).mockResolvedValue([
      { type: "cli-subscription" as any, cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
    ]);
    vi.mocked(aiIntegrationService.summarizeTerminal).mockResolvedValueOnce({
      text: JSON.stringify({ laneTitle: "Settings Panel Spacing", branchFragment: "settings-panel-spacing" }),
    } as any);
    await service.generateAutoLaneIdentity({
      prompt: "[Image #1] Please fix this spacing",
      provider: "claude",
      modelId: "anthropic/claude-sonnet-5-5",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
      attachments: [{ type: "image", path: imagePath }],
    });
    expect(aiIntegrationService.summarizeTerminal).toHaveBeenCalledTimes(1);
    expect(aiIntegrationService.summarizeTerminal).not.toHaveBeenCalledWith(expect.objectContaining({
      imagePaths: expect.anything(),
    }));

    vi.mocked(aiIntegrationService.summarizeTerminal).mockClear();
    const imageOnly = await service.generateAutoLaneIdentity({
      prompt: "[Image #1]",
      provider: "claude",
      modelId: "anthropic/claude-sonnet-5-5",
      laneId: "lane-1",
      temporaryBranch: "ade/1a2b3c4d",
      attachments: [{ type: "image", path: imagePath }],
    });
    expect(aiIntegrationService.summarizeTerminal).not.toHaveBeenCalled();
    expect(imageOnly.source).toBe("deterministic");
  });
});


// These tests poll the real filesystem for a write the service performs
// asynchronously with no completion receipt to await. vitest's default
// `vi.waitFor` budget is one second, which is simply too tight for that I/O
// inside a 1150-test file under parallel load — it was the second-largest
// source of flakes here. The bound below is explicit and generous; a genuine
// regression still fails the assertion, just later.
describe("durable chat metadata and transcript continuity", () => {
  const chatSessionsDir = () => path.join(tmpRoot, ".ade", "cache", "chat-sessions");
  const metadataPath = (sessionId: string) => path.join(chatSessionsDir(), `${sessionId}.json`);
  const ledgerPath = () => path.join(chatSessionsDir(), "thread-pointers.jsonl");

  async function completeCodexTurn(turnPromise: Promise<unknown>, text = "done"): Promise<void> {
    await vi.waitFor(() => {
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    }, { timeout: 10_000, interval: 25 });
    const turnNumber = mockState.codexTurnCounter;
    mockState.emitCodexPayload({
      jsonrpc: "2.0",
      method: "turn/started",
      params: { turn: { id: `turn-${turnNumber}`, status: "inProgress" } },
    });
    mockState.emitCodexPayload({
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: { turnId: `turn-${turnNumber}`, delta: text },
    });
    mockState.emitCodexPayload({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: { turn: { id: `turn-${turnNumber}`, status: "completed" } },
    });
    await turnPromise;
  }

  it("preserves prior metadata on ENOSPC and succeeds on the next persist", async () => {
    const first = createService();
    const session = await first.service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });
    first.service.forceDisposeAll();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      threadId: "thread-resumed",
    });

    const { service, logger } = createService();
    await service.resumeSession({ sessionId: session.id });
    const before = fs.readFileSync(metadataPath(session.id));
    const renameFault = injectFsFault({
      op: "renameSync",
      matchPath: (candidate) => path.resolve(candidate) === path.resolve(metadataPath(session.id)),
    });

    mockState.emitCodexPayload({
      jsonrpc: "2.0",
      method: "thread/deleted",
      params: { threadId: "thread-resumed" },
    });
    await vi.waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        "agent_chat.persist_failed",
        expect.objectContaining({ sessionId: session.id, lkgUpdated: true }),
      );
    }, { timeout: 10_000, interval: 25 });
    expect(fs.readFileSync(metadataPath(session.id))).toEqual(before);
    expect(readPersistedChatState(session.id).threadId).toBe("thread-resumed");
    expect(fs.readdirSync(chatSessionsDir()).filter((name) => name.includes(".tmp-"))).toEqual([]);

    renameFault.restore();
    await service.updateSession({ sessionId: session.id, title: "Persist after ENOSPC" });
    expect(readPersistedChatState(session.id).threadId).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(`${metadataPath(session.id)}.lkg`, "utf8")).threadId).toBe("thread-resumed");
  });

  it("recovers a corrupt primary from the lkg and logs the recovery", async () => {
    const first = createService();
    const session = await first.service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });
    first.service.forceDisposeAll();
    const recoveredState = {
      ...readPersistedChatState(session.id),
      threadId: "thread-from-lkg",
    };
    fs.writeFileSync(`${metadataPath(session.id)}.lkg`, JSON.stringify(recoveredState, null, 2));
    fs.writeFileSync(metadataPath(session.id), "{");

    const { service, logger } = createService();
    const resumed = await service.resumeSession({ sessionId: session.id });
    expect(resumed.threadId).toBe("thread-from-lkg");
    expect(logger.warn).toHaveBeenCalledWith(
      "agent_chat.persisted_state_recovered_lkg",
      { sessionId: session.id },
    );
  });

  it("records pointer changes, avoids restart duplicates, and compacts above 64 KiB", async () => {
    const first = createService();
    const session = await first.service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });
    const firstTurn = first.service.runSessionTurn({ sessionId: session.id, text: "start a thread" });
    await vi.waitFor(() => {
      expect(readThreadPointerLedger(chatSessionsDir()).get(session.id)?.pointer).toBe("thread-1");
    }, { timeout: 10_000, interval: 25 });
    await completeCodexTurn(firstTurn);
    first.service.forceDisposeAll();
    await flushAllQueuedTranscriptWrites();
    const lineCountBeforeRestart = fs.readFileSync(ledgerPath(), "utf8").trim().split("\n").length;

    const second = createService();
    await second.service.resumeSession({ sessionId: session.id });
    expect(fs.readFileSync(ledgerPath(), "utf8").trim().split("\n")).toHaveLength(lineCountBeforeRestart);

    const oldEntry = {
      sessionId: "older-session",
      provider: "codex",
      pointer: "old",
      prevPointer: null,
      reason: "persist_change",
      at: "2026-01-01T00:00:00.000Z",
    };
    const newEntry = { ...oldEntry, pointer: "new", prevPointer: "old", at: "2026-01-02T00:00:00.000Z" };
    fs.appendFileSync(
      ledgerPath(),
      `${JSON.stringify(oldEntry)}\n${JSON.stringify(newEntry)}\n${"x".repeat(70 * 1024)}\n`,
    );
    mockState.emitCodexPayload({
      jsonrpc: "2.0",
      method: "thread/deleted",
      params: { threadId: "thread-1" },
    });
    await vi.waitFor(() => {
      expect(fs.statSync(ledgerPath()).size).toBeLessThanOrEqual(64 * 1024);
      expect(readThreadPointerLedger(chatSessionsDir()).get(session.id)?.pointer).toBeNull();
    }, { timeout: 10_000, interval: 25 });
    expect(readThreadPointerLedger(chatSessionsDir()).get("older-session")?.pointer).toBe("new");
  });

  it("isolates a truncated transcript tail before the next user event", async () => {
    const { service, logger } = createService();
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.4",
    });
    const transcriptFile = path.join(tmpRoot, ".ade", "transcripts", "chat", `${session.id}.jsonl`);
    const prefix: AgentChatEventEnvelope = {
      sessionId: session.id,
      sequence: 1,
      timestamp: "2026-01-01T00:00:00.000Z",
      event: { type: "text", text: "valid prefix" },
    };
    const fragment = "{\"id\":\"truncated";
    fs.writeFileSync(transcriptFile, `${JSON.stringify(prefix)}\n${fragment}`, "utf8");

    const turn = service.runSessionTurn({ sessionId: session.id, text: "fresh user event" });
    await vi.waitFor(() => {
      const raw = fs.readFileSync(transcriptFile, "utf8");
      expect(raw).toContain(`${fragment}\n{`);
      expect(raw).toContain("fresh user event");
    }, { timeout: 10_000, interval: 25 });
    await completeCodexTurn(turn, "fresh response");

    const raw = fs.readFileSync(transcriptFile, "utf8");
    const lines = raw.trimEnd().split("\n");
    expect(JSON.parse(lines[0]!)).toEqual(prefix);
    expect(lines[1]).toBe(fragment);
    expect(JSON.parse(lines[2]!).event).toMatchObject({ type: "user_message", text: "fresh user event" });
    const actualTranscript = await vi.importActual<typeof import("../../../shared/chatTranscript")>("../../../shared/chatTranscript");
    const parsed = actualTranscript.parseAgentChatTranscript(raw);
    expect(parsed).toEqual(expect.arrayContaining([
      expect.objectContaining({ timestamp: prefix.timestamp, event: expect.objectContaining({ text: "valid prefix" }) }),
      expect.objectContaining({ event: expect.objectContaining({ type: "user_message", text: "fresh user event" }) }),
    ]));
    expect(logger.warn).toHaveBeenCalledWith(
      "agent_chat.transcript_tail_healed",
      { path: path.resolve(transcriptFile), priorSize: Buffer.byteLength(`${JSON.stringify(prefix)}\n${fragment}`) },
    );
  });
});


describe("explicit provider-thread continuity recovery", () => {
  const metadataPath = (sessionId: string) => path.join(tmpRoot, ".ade", "cache", "chat-sessions", `${sessionId}.json`);
  const ledgerPath = () => path.join(tmpRoot, ".ade", "cache", "chat-sessions", "thread-pointers.jsonl");
  const transcriptPath = (sessionId: string) => path.join(tmpRoot, ".ade", "transcripts", "chat", `${sessionId}.jsonl`);

  // Rollout-probe classification must not depend on the machine's real
  // ~/.codex tree: an empty CODEX_HOME gives a deterministic completed
  // probe (definitive absence); tests that want "local history exists"
  // write a rollout fixture with writeCodexRolloutFixture.
  let codexHomeDir: string | null = null;
  beforeEach(() => {
    codexHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-codex-home-"));
    process.env.CODEX_HOME = codexHomeDir;
  });
  afterEach(() => {
    if (codexHomeDir) {
      fs.rmSync(codexHomeDir, { recursive: true, force: true });
      codexHomeDir = null;
    }
  });

  function writeCodexRolloutFixture(threadId: string): string {
    const rolloutDir = path.join(process.env.CODEX_HOME!, "sessions", "2026", "07", "12");
    fs.mkdirSync(rolloutDir, { recursive: true });
    const rolloutPath = path.join(rolloutDir, `rollout-2026-07-12T01-00-00-${threadId}.jsonl`);
    fs.writeFileSync(rolloutPath, `${JSON.stringify({ type: "session_meta" })}\n`, "utf8");
    return rolloutPath;
  }

  async function createPersistedCodexThread() {
    const first = createService();
    const session = await first.service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
    const turn = first.service.runSessionTurn({ sessionId: session.id, text: "Keep the original thread." });
    await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true));
    mockState.emitCodexPayload({ jsonrpc: "2.0", method: "turn/started", params: { turn: { id: "turn-1", status: "inProgress" } } });
    mockState.emitCodexPayload({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
    await turn;
    first.service.forceDisposeAll();
    // `forceDisposeAll()` fires `flushAllQueuedTranscriptWrites()` without
    // awaiting it; drain the background libuv append before returning so tests
    // that overwrite or replace `.jsonl` with `.jsonl.gz` cannot race with it.
    await flushAllQueuedTranscriptWrites();
    mockState.codexRequestPayloads = [];
    return session;
  }

  it("preserves the pointer and emits a failed turn plus recovery notice when resume reports not found", async () => {
    const session = await createPersistedCodexThread();
    // The provider claims the thread is gone but local history still exists,
    // so classification must not trust the deletion (reason "unknown").
    writeCodexRolloutFixture("thread-1");
    const resumeCommand = mockState.sessions.get(session.id)?.resumeCommand;
    mockState.codexResponseOverrides.set("thread/resume", { error: { code: -32000, message: "thread not found" } });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });

    await expect(service.sendMessage({ sessionId: session.id, text: "Continue." }, { awaitDispatch: true }))
      .rejects.toThrow("Could not resume the original Codex thread");
    await vi.waitFor(() => expect(events.some((entry) => entry.event.type === "done" && entry.event.status === "failed")).toBe(true));

    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(false);
    expect(readPersistedChatState(session.id)).toMatchObject({
      threadId: "thread-1",
      continuityRecovery: { state: "required", reason: "unknown", originalThreadId: "thread-1" },
    });
    expect(mockState.sessions.get(session.id)?.resumeCommand).toBe(resumeCommand);
    expect(events.some((entry) => entry.event.type === "system_notice"
      && typeof entry.event.detail === "object"
      && entry.event.detail?.kind === "continuity_recovery")).toBe(true);
  });

  it.each([
    { cause: "MCP startup failures", message: "MCP server startup failed", kind: "provider_environment", resumes: 1 },
  ])("keeps $cause retryable without continuity recovery", async ({ message, kind, resumes }) => {
    const session = await createPersistedCodexThread();
    mockState.codexResponseOverrides.set("thread/resume", { error: { code: -32000, message } });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });

    await expect(service.sendMessage({ sessionId: session.id, text: "Retry later." }, { awaitDispatch: true })).rejects.toThrow();
    await vi.waitFor(() => expect(events.some((entry) => entry.event.type === "error")).toBe(true));

    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    expect(readPersistedChatState(session.id).threadId).toBe("thread-1");
    expect(events.find((entry) => entry.event.type === "error")?.event).toMatchObject({
      errorInfo: { resumeFailure: { kind } },
    });
    expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/resume")).toHaveLength(resumes);
  });

  it.each([
    { entry: "a send", retry: false },
    // The receipt says the chat moved to a copy, not that it got the original back.
    { entry: "Try again", retry: true },
  ])("continues on a fork of a thread another process keeps holding via $entry", async ({ retry }) => {
    const session = await createPersistedCodexThread();
    if (retry) {
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        continuityRecovery: {
          state: "required",
          reason: "unknown",
          provider: "codex",
          originalThreadId: "thread-1",
          at: new Date().toISOString(),
        },
      });
    }
    mockState.codexResponseOverrides.set("thread/resume", (payload) => {
      const threadId = (payload.params as { threadId?: string } | undefined)?.threadId;
      return threadId === "thread-1"
        ? { error: { code: -32000, message: "thread thread-1 already has an active writer" } }
        : { thread: { id: threadId } };
    });
    mockState.codexResponseOverrides.set("thread/fork", { thread: { id: "thread-fork" } });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const done = retry
        ? service.recoverContinuity({ sessionId: session.id, mode: "retry_original" })
        : service.sendMessage({ sessionId: session.id, text: "Carry on." }, { awaitDispatch: true });
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await done;
      if (retry) expect(result).toMatchObject({ ok: true, threadId: "thread-fork" });
    } finally {
      vi.useRealTimers();
    }

    expect(mockState.codexRequestPayloads.find((payload) => payload.method === "thread/fork"))
      .toMatchObject({ params: { threadId: "thread-1" } });
    expect(readPersistedChatState(session.id)).toMatchObject({ threadId: "thread-fork" });
    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    expect(events.some((entry) => entry.event.type === "system_notice"
      && entry.event.message.includes("continued on a copy"))).toBe(true);
    if (retry) {
      const receipt = events.filter((entry) => entry.event.type === "system_notice"
        && typeof entry.event.detail === "object"
        && entry.event.detail?.kind === "continuity_recovery").at(-1)?.event as { message: string; detail?: unknown } | undefined;
      expect(receipt?.message).not.toBe("Reconnected to the original thread.");
      expect(receipt?.detail).toMatchObject({ state: "reconstructed", originalThreadId: "thread-1", reconstructedThreadId: "thread-fork" });
    } else {
      await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true));
      expect(mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start"))
        .toMatchObject({ params: { threadId: "thread-fork" } });
    }
    service.forceDisposeAll();
  });

  it("a Stop during the fork past a writer lock ends the send at once", async () => {
    const session = await createPersistedCodexThread();
    mockState.codexResponseOverrides.set("thread/resume", { error: { code: -32000, message: "thread thread-1 already has an active writer" } });
    mockState.codexResponseOverrides.set("thread/fork", { thread: { id: "thread-fork" } });
    // The fork's process never answers.
    mockState.delayedCodexMethods.add("thread/fork");
    const { service } = createService();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let outcome: unknown = null;
      const sent = service.sendMessage({ sessionId: session.id, text: "Then stop." }, { awaitDispatch: true })
        .then(() => "sent", (error: unknown) => error);
      void sent.then((value) => { outcome = value; });
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/fork")).toBe(true));
      await service.interrupt({ sessionId: session.id });
      // Well short of the fork's own 30 s deadline.
      await vi.advanceTimersByTimeAsync(100);
      expect(outcome).toBeInstanceOf(Error);
      expect((outcome as Error).message).toContain("Stopped before the turn started");
    } finally {
      vi.useRealTimers();
    }
    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(false);
    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    expect(readPersistedChatState(session.id).threadId).toBe("thread-1");
  });

  it("fails new turns fast while recovery is required without contacting the provider", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "thread_missing",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    mockState.codexRequestPayloads = [];

    await expect(service.sendMessage({ sessionId: session.id, text: "Do not dispatch." }))
      .rejects.toMatchObject({ code: "continuity_recovery_required" });

    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start" || payload.method === "thread/resume")).toBe(false);
    expect(events.some((entry) => entry.event.type === "system_notice" && entry.event.message.includes("original AI thread"))).toBe(true);
  });

  it.each([
    { entry: "a send", retry: false },
    // An older build called it "unknown" and left the chat blocked.
    { entry: "Try again", retry: true },
  ])("reconnects a thread whose rollout Codex never wrote via $entry", async ({ retry }) => {
    const session = await createPersistedCodexThread();
    if (retry) {
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        continuityRecovery: { state: "required", reason: "unknown", provider: "codex", originalThreadId: "thread-1", at: new Date().toISOString() },
      });
    }
    mockState.codexResponseOverrides.set("thread/resume", { error: { code: -32600, message: "no rollout found for thread id thread-1" } });
    const { service } = createService();

    if (retry) {
      await expect(service.recoverContinuity({ sessionId: session.id, mode: "retry_original" })).resolves.toMatchObject({ ok: true });
    } else {
      await expect(service.sendMessage({ sessionId: session.id, text: "Continue." }, { awaitDispatch: true })).rejects.toThrow("no rollout found");
    }
    await vi.waitFor(() => expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({ state: "reconstructed", originalThreadId: "thread-1" }));
    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    service.forceDisposeAll();
  });

  it.each([
    { left: "by the switch", olderBuild: false },
    { left: "by an older build's switch", olderBuild: true },
  ])("a lost Codex thread $left to Claude no longer blocks the chat", async ({ olderBuild }) => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      ...(olderBuild ? { provider: "claude", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5", threadId: undefined } : {}),
      continuityRecovery: {
        state: "required",
        reason: "unknown",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    if (!olderBuild) await service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" });

    // The message box reads the summary: it must not hold the send back.
    expect((await service.getSessionSummary(session.id))?.continuityRecovery).toBeUndefined();
    const sent = await service.sendMessage({ sessionId: session.id, text: "Go on." }).then(() => null, (error: unknown) => error);
    expect(sent).toBeNull();
    // The old failure card is settled in the transcript.
    expect(events.filter((entry) => entry.event.type === "system_notice"
      && typeof entry.event.detail === "object"
      && entry.event.detail?.kind === "continuity_recovery").at(-1)?.event)
      .toMatchObject({ detail: { state: "reconstructed", originalThreadId: "thread-1" } });
    service.forceDisposeAll();
  });

  it("retries the original pointer explicitly and clears recovery on success", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "unknown",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    mockState.codexResponseOverrides.set("thread/resume", () => ({ thread: { id: "thread-1" } }));
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });

    await expect(service.recoverContinuity({ sessionId: session.id, mode: "retry_original" }))
      .resolves.toEqual(expect.objectContaining({ ok: true, mode: "retry_original", threadId: "thread-1" }));
    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    // Tagged so a reopened transcript settles the failure notice for this thread,
    // and keeps the failed turn's Retry because nothing resent that message.
    const receipt = events.find((entry) => entry.event.type === "system_notice" && entry.event.message === "Reconnected to the original thread.")?.event;
    expect(receipt).toMatchObject({
      detail: { kind: "continuity_recovery", state: "reconstructed", originalThreadId: "thread-1", originalThreadResumed: true },
    });
  });

  type ContinuityService = ReturnType<typeof createService>["service"];
  it.each([
    {
      entry: "a send",
      recovering: false,
      act: (service: ContinuityService, sessionId: string) =>
        expect(service.sendMessage({ sessionId, text: "Continue." }, { awaitDispatch: true }))
          .rejects.toThrow("already has an active writer"),
    },
    {
      entry: "Try again",
      recovering: true,
      act: (service: ContinuityService, sessionId: string) =>
        expect(service.recoverContinuity({ sessionId, mode: "retry_original" }))
          .resolves.toMatchObject({ ok: true, threadId: "thread-2" }),
    },
  ])("rebuilds from history when $entry meets a Codex thread another process will not release", async ({ recovering, act }) => {
    const session = await createPersistedCodexThread();
    if (recovering) {
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        continuityRecovery: {
          state: "required",
          reason: "unknown",
          provider: "codex",
          originalThreadId: "thread-1",
          at: new Date().toISOString(),
        },
      });
    }
    // Held by a process no DAEX app-server owns (the person's own `codex`).
    mockState.codexResponseOverrides.set("thread/resume", {
      error: { code: -32600, message: "thread thread-1 already has an active writer" },
    });
    const { service } = createService();
    mockState.codexRequestPayloads = [];

    await act(service, session.id);
    await vi.waitFor(() => expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({
      state: "reconstructed",
      originalThreadId: "thread-1",
      reconstructedThreadId: "thread-2",
    }));
    expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/start")).toHaveLength(1);
  });

  it("rejects a concurrent continuity recovery, and a model change, for the same session", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "unknown",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    mockState.codexResponseOverrides.set("thread/resume", { thread: { id: "thread-1" } });
    mockState.delayedCodexMethods.add("thread/resume");
    const { service } = createService();

    const first = service.recoverContinuity({ sessionId: session.id, mode: "retry_original" });
    await vi.waitFor(() => {
      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/resume")).toHaveLength(1);
    });

    await expect(service.recoverContinuity({ sessionId: session.id, mode: "retry_original" }))
      .resolves.toEqual({ ok: false, mode: "retry_original", reason: "recovery_failed" });
    expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/resume")).toHaveLength(1);
    // The thread it gets would be written over the new model's.
    await expect(service.updateSession({ sessionId: session.id, modelId: "anthropic/claude-sonnet-5" })).rejects.toThrow("reconnecting this chat");

    mockState.pendingCodexResponses.splice(0).forEach((respond) => respond());
    await expect(first).resolves.toEqual(expect.objectContaining({ ok: true, mode: "retry_original" }));
  });

  it("retires an app-server that never answers thread/resume instead of reusing it", async () => {
    const session = await createPersistedCodexThread();
    // The app-server answers initialize but never answers resume: a wedged
    // process that stays "ready" from the outside.
    mockState.delayedCodexMethods.add("thread/resume");
    vi.useFakeTimers();
    const { service } = createService();
    try {
      const firstSend = service.sendMessage({ sessionId: session.id, text: "Continue." }, { awaitDispatch: true });
      firstSend.catch(() => {});
      await waitForFakeTimerCondition(
        () => mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume"),
        "the app-server to receive thread/resume",
      );
      // The per-request deadline is the only signal the process gives.
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(firstSend).rejects.toThrow(/Could not resume the original Codex thread/);
      const initializesBefore = mockState.codexRequestPayloads
        .filter((payload) => payload.method === "initialize").length;
      expect(initializesBefore).toBe(1);

      mockState.delayedCodexMethods.clear();
      const secondSend = service.sendMessage({ sessionId: session.id, text: "Continue." }, { awaitDispatch: true });
      secondSend.catch(() => {});
      // The wedged process must be forgotten: the next send starts a fresh one.
      await waitForFakeTimerCondition(
        () => mockState.codexRequestPayloads.filter((payload) => payload.method === "initialize").length
          > initializesBefore,
        "a fresh app-server to be started",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("retires an app-server whose resume hit its deadline after a Stop, without recovery", async () => {
    const session = await createPersistedCodexThread();
    // Initialize is answered; the resume never is.
    mockState.delayedCodexMethods.add("thread/resume");
    vi.useFakeTimers();
    const { service } = createService();
    try {
      const firstSend = service.sendMessage({ sessionId: session.id, text: "Then stop." }, { awaitDispatch: true });
      firstSend.catch(() => {});
      await waitForFakeTimerCondition(
        () => mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume"),
        "the app-server to receive thread/resume",
      );
      await service.interrupt({ sessionId: session.id });
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(firstSend).rejects.toThrow("Stopped before the turn started");
      expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
      const initializesBefore = mockState.codexRequestPayloads.filter((payload) => payload.method === "initialize").length;

      mockState.delayedCodexMethods.clear();
      const secondSend = service.sendMessage({ sessionId: session.id, text: "Continue." }, { awaitDispatch: true });
      secondSend.catch(() => {});
      // The silent process is not handed back: the next send starts a fresh one.
      await waitForFakeTimerCondition(
        () => mockState.codexRequestPayloads.filter((payload) => payload.method === "initialize").length > initializesBefore,
        "a fresh app-server to be started",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("retires an app-server that never answers thread/resume on an explicit retry", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "unknown",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    mockState.codexResponseOverrides.set("thread/resume", { thread: { id: "thread-1" } });
    // The app-server answers initialize but never answers the retry's resume.
    mockState.delayedCodexMethods.add("thread/resume");
    vi.useFakeTimers();
    const { service } = createService();
    try {
      const firstRetry = service.recoverContinuity({ sessionId: session.id, mode: "retry_original" });
      firstRetry.catch(() => {});
      await waitForFakeTimerCondition(
        () => mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume"),
        "the app-server to receive thread/resume",
      );
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(firstRetry).resolves.toMatchObject({ ok: false, mode: "retry_original" });
      const initializesBefore = mockState.codexRequestPayloads
        .filter((payload) => payload.method === "initialize").length;
      expect(initializesBefore).toBe(1);

      // The wedged process must not be handed back to the next "Try again".
      mockState.delayedCodexMethods.clear();
      const secondRetry = service.recoverContinuity({ sessionId: session.id, mode: "retry_original" });
      await expect(secondRetry).resolves.toMatchObject({ ok: true, mode: "retry_original", threadId: "thread-1" });
      expect(mockState.codexRequestPayloads
        .filter((payload) => payload.method === "initialize").length).toBe(initializesBefore + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves required recovery untouched when disk pressure blocks history reconstruction", async () => {
    const session = await createPersistedCodexThread();
    const continuityRecovery = {
      state: "required" as const,
      reason: "thread_missing" as const,
      provider: "codex" as const,
      originalThreadId: "thread-1",
      at: new Date().toISOString(),
    };
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery,
    });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({
      diskPressureMonitor: {
        canPerform: vi.fn(() => ({
          allowed: false,
          state: "exhausted",
          code: "disk_full",
          message: "Your computer is almost out of storage. ADE paused new agent work to protect your chats and projects. Free up space, then resume.",
        })),
      },
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
    });
    mockState.codexRequestPayloads = [];

    await expect(service.recoverContinuity({ sessionId: session.id, mode: "recover_from_history" }))
      .resolves.toEqual({ ok: false, mode: "recover_from_history", reason: "recovery_failed" });

    expect(readPersistedChatState(session.id)).toMatchObject({
      threadId: "thread-1",
      continuityRecovery,
    });
    expect(mockState.codexRequestPayloads).toEqual([]);
    expect(events.filter((entry) => entry.event.type === "error"
      && typeof entry.event.errorInfo === "object"
      && entry.event.errorInfo?.code === "disk_full")).toHaveLength(1);
  });

  it("restores required recovery and the original pointer when capsule dispatch rejects", async () => {
    const session = await createPersistedCodexThread();
    const continuityRecovery = {
      state: "required" as const,
      reason: "thread_missing" as const,
      provider: "codex" as const,
      originalThreadId: "thread-1",
      at: new Date().toISOString(),
    };
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery,
    });
    const { service, sessionService } = createService();
    const originalResumeCommand = sessionService.get(session.id)?.resumeCommand;
    mockState.codexRequestPayloads = [];
    mockState.codexResponseOverrides.set("turn/start", {
      error: { code: -32000, message: "capsule dispatch rejected" },
    });

    await expect(service.recoverContinuity({ sessionId: session.id, mode: "recover_from_history" }))
      .resolves.toEqual({ ok: false, mode: "recover_from_history", reason: "recovery_failed" });

    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
    expect(readPersistedChatState(session.id)).toMatchObject({
      threadId: "thread-1",
      continuityRecovery,
    });
    expect(readThreadPointerLedger(path.dirname(metadataPath(session.id))).get(session.id)?.pointer).toBe("thread-1");
    expect(sessionService.get(session.id)?.resumeCommand).toBe(originalResumeCommand);

    mockState.codexResponseOverrides.delete("turn/start");
    mockState.codexRequestPayloads = [];
    await expect(service.recoverContinuity({ sessionId: session.id, mode: "retry_original" }))
      .resolves.toMatchObject({ ok: true, mode: "retry_original", threadId: "thread-1" });
    mockState.codexRequestPayloads = [];
    await service.sendMessage({ sessionId: session.id, text: "Continue after recovery failed." }, { awaitDispatch: true });
    const ordinaryTurnStart = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
    const ordinaryParams = ordinaryTurnStart?.params as {
      threadId?: string;
      input?: Array<{ text?: unknown }>;
    } | undefined;
    const ordinaryInputText = ordinaryParams?.input
      ?.map((item) => typeof item.text === "string" ? item.text : "")
      .join("\n") ?? "";
    expect(ordinaryParams?.threadId).toBe("thread-1");
    expect(ordinaryInputText).toContain("Continue after recovery failed.");
    expect(ordinaryInputText).not.toContain("[DAEX launch directive]");
    service.forceDisposeAll();
  });

  it("reconstructs a bounded hidden history capsule in the same chat", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "thread_missing",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    const actualTranscript = await vi.importActual<typeof import("../../../shared/chatTranscript")>("../../../shared/chatTranscript");
    vi.mocked(parseAgentChatTranscript).mockImplementation(actualTranscript.parseAgentChatTranscript);
    const envelope = (sequence: number, event: Record<string, unknown>) => JSON.stringify({
      sessionId: session.id,
      sequence,
      timestamp: new Date(1_760_000_000_000 + sequence).toISOString(),
      event,
    });
    fs.writeFileSync(transcriptPath(session.id), [
      envelope(1, { type: "user_message", text: "Original task" }),
      `{"oversized":"${"x".repeat(3 * 1024 * 1024)}"}`,
      envelope(2, { type: "user_message", text: "Most recent request" }),
      envelope(3, { type: "todo_update", items: [{ id: "one", description: "Keep continuity", status: "in_progress" }] }),
    ].join("\n") + "\n");
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    mockState.codexRequestPayloads = [];

    const result = await service.recoverContinuity({ sessionId: session.id, mode: "recover_from_history" });

    expect(result).toMatchObject({ ok: true, mode: "recover_from_history", threadId: "thread-2" });
    expect(Buffer.byteLength(result.capsulePreview ?? "", "utf8")).toBeLessThanOrEqual(24 * 1024);
    expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({
      state: "reconstructed",
      originalThreadId: "thread-1",
      reconstructedThreadId: "thread-2",
    });
    expect(events.some((entry) => entry.event.type === "user_message"
      && entry.event.displayText === "Rebuilt this chat's AI thread from DAEX history."
      && entry.event.metadata?.hideFullPrompt === true)).toBe(true);
    expect(readThreadPointerLedger(path.dirname(metadataPath(session.id))).get(session.id)).toMatchObject({
      pointer: "thread-2",
      prevPointer: "thread-1",
    });
  });

  it("decompresses a gzipped transcript when building the recovery capsule", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "thread_missing",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    const actualTranscript = await vi.importActual<typeof import("../../../shared/chatTranscript")>("../../../shared/chatTranscript");
    vi.mocked(parseAgentChatTranscript).mockImplementation(actualTranscript.parseAgentChatTranscript);
    const envelope = (sequence: number, event: Record<string, unknown>) => JSON.stringify({
      sessionId: session.id,
      sequence,
      timestamp: new Date(1_760_000_000_000 + sequence).toISOString(),
      event,
    });
    // Compress the transcript and remove the plain file, as the sweep would,
    // so only the .gz remains for the capsule to read.
    const plain = transcriptPath(session.id);
    fs.mkdirSync(path.dirname(plain), { recursive: true });
    fs.rmSync(plain, { force: true });
    fs.writeFileSync(`${plain}.gz`, gzipSync([
      envelope(1, { type: "user_message", text: "Compressed original task" }),
      envelope(2, { type: "text", text: "Assistant reply worth keeping" }),
    ].join("\n") + "\n"));
    const { service } = createService();
    mockState.codexRequestPayloads = [];

    const result = await service.recoverContinuity({ sessionId: session.id, mode: "recover_from_history" });

    expect(result).toMatchObject({ ok: true, mode: "recover_from_history" });
    // The capsule must carry the original task from the compressed history,
    // not be empty because the gzip bytes failed to parse.
    expect(result.capsulePreview).toContain("Compressed original task");
  });

  it("creates a distinct same-lane chat and records the recovery relationship", async () => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      continuityRecovery: {
        state: "required",
        reason: "thread_missing",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
      },
    });
    const events: AgentChatEventEnvelope[] = [];
    const scheduledWork = createScheduledWorkDb({
      version: 1,
      schedules: [storedWakeup(session.id, {
        durable: true,
        provider: "claude",
        providerScheduleId: "provider-old-chat",
      })],
      pausedSessionIds: [],
    });
    const { service } = createService({
      db: scheduledWork.db,
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
    });

    const result = await service.recoverContinuity({ sessionId: session.id, mode: "start_new_chat" });
    expect(result.ok).toBe(true);
    expect(result.newSessionId).not.toBe(session.id);
    expect(readPersistedChatState(result.newSessionId!).recoveredFromSessionId).toBe(session.id);
    expect(readPersistedChatState(session.id).continuityRecovery).toMatchObject({
      state: "required",
      supersededBySessionId: result.newSessionId,
    });
    expect(scheduledWork.readState()?.schedules).toEqual([
      expect.objectContaining({
        sessionId: session.id,
        status: "paused",
        pausedFlag: true,
        providerScheduleId: "provider-old-chat",
      }),
    ]);
    await expect(service.listScheduledWork({ sessionId: result.newSessionId })).resolves.toEqual([]);
    expect(events.some((entry) => entry.sessionId === session.id
      && entry.event.type === "system_notice"
      && typeof entry.event.detail === "object"
      && entry.event.detail?.spawnedSession?.sessionId === result.newSessionId)).toBe(true);
  });

  it.each([
    { via: "the card's start-new-chat", superseded: false },
    // A CTO an older build already moved to a "(recovered)" chat: its card has
    // no action left, so the next message is what frees it.
    { via: "the next message", superseded: true },
  ])("gives a CTO in continuity recovery a fresh thread in the same chat via $via", async ({ via, superseded }) => {
    const session = await createPersistedCodexThread();
    writePersistedChatState(session.id, {
      ...readPersistedChatState(session.id),
      identityKey: "cto",
      continuityRecovery: {
        state: "required",
        reason: "unknown",
        provider: "codex",
        originalThreadId: "thread-1",
        at: new Date().toISOString(),
        detail: "thread thread-1 already has an active writer",
        ...(superseded ? { supersededBySessionId: "older-recovered-chat" } : {}),
      },
    });
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const sessionCount = mockState.sessions.size;

    if (via === "the next message") {
      await service.sendMessage({ sessionId: session.id, text: "Still there?" }, { awaitDispatch: true });
      await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true));
      // The old, locked thread is never asked for again.
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(false);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
    } else {
      const result = await service.recoverContinuity({ sessionId: session.id, mode: "start_new_chat" });
      expect(result).toMatchObject({ ok: true, mode: "start_new_chat" });
      expect(result.newSessionId).toBeUndefined();
      const persisted = readPersistedChatState(session.id);
      expect(persisted.threadId).toBeUndefined();
    }
    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    expect(mockState.sessions.size).toBe(sessionCount);
    // The old thread's card is settled in the transcript, so a reopened chat
    // draws it resolved rather than the failure (or the "(recovered)" link).
    const lastNotice = events.filter((entry) => entry.event.type === "system_notice"
      && typeof entry.event.detail === "object"
      && entry.event.detail?.kind === "continuity_recovery").at(-1)?.event;
    expect(lastNotice).toMatchObject({ detail: { state: "reconstructed", originalThreadId: "thread-1" } });
    expect((lastNotice as { detail?: { supersededBySessionId?: string } } | undefined)?.detail?.supersededBySessionId).toBeUndefined();
    service.forceDisposeAll();
  });

  it.each([
    { outcome: "succeeds", answer: { thread: { id: "thread-1" } } },
    // A resume that fails after Stop is the Stop's, not a lost thread.
    { outcome: "fails", answer: { error: { code: -32000, message: "thread not found" } } },
  ])("a Stop during an in-flight resume that then $outcome starts no turn and leaves the thread out of recovery", async ({ answer }) => {
    const session = await createPersistedCodexThread();
    mockState.codexResponseOverrides.set("thread/resume", answer);
    mockState.delayedCodexMethods.add("thread/resume");
    const { service } = createService();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sent = service.sendMessage({ sessionId: session.id, text: "Then stop." }, { awaitDispatch: true });
      const settled = expect(sent).rejects.toThrow("Stopped before the turn started");
      await vi.waitFor(() => expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(true));
      await service.interrupt({ sessionId: session.id });
      mockState.pendingCodexResponses.splice(0).forEach((respond) => respond());
      await vi.advanceTimersByTimeAsync(30_000);
      await settled;
    } finally {
      vi.useRealTimers();
    }

    expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(false);
    expect(readPersistedChatState(session.id).continuityRecovery).toBeUndefined();
    expect(readPersistedChatState(session.id).threadId).toBe("thread-1");
  });

  it.each([
    { surfacedBy: "the turn's stream", streamError: "session not found", permissionModeError: null },
    // The permission-mode switch is the first call on a resumed query, so a
    // missing thread usually surfaces there; it must not quietly start fresh.
    {
      surfacedBy: "the permission-mode switch",
      streamError: null,
      permissionModeError: "Claude Code returned an error result: No conversation found with session ID: sdk-stale",
    },
  ])("moves a stale Claude SDK pointer into continuity recovery when $surfacedBy reports it", async ({ streamError, permissionModeError }) => {
    let streamCall = 0;
    const handle = {
      send: vi.fn().mockResolvedValue(undefined),
      stream: vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield { type: "system", subtype: "init", session_id: "sdk-stale", slash_commands: [] };
          return;
        }
        // The first turn writes the thread; it goes stale after.
        if (streamCall === 2) {
          yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
          return;
        }
        if (streamError) throw new Error(streamError);
        yield { type: "result", usage: { input_tokens: 1, output_tokens: 1 } };
      })()),
      close: vi.fn(),
      sessionId: "sdk-stale",
      // Stale only once the first turn has written the thread.
      setPermissionMode: vi.fn(async () => {
        if (permissionModeError && streamCall >= 2) throw new Error(permissionModeError);
      }),
    };
    vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue(handle as any);
    vi.mocked(claudeSdkResumeSessionCompat).mockReturnValue(handle as any);
    const events: AgentChatEventEnvelope[] = [];
    const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "claude-sonnet-5" });
    await service.runSessionTurn({ sessionId: session.id, text: "Start the Claude task." });
    await vi.waitFor(() => expect(readPersistedChatState(session.id).sdkSessionId).toBeTruthy());
    const originalSdkSessionId = readPersistedChatState(session.id).sdkSessionId as string;
    const continuityNotices = () => events.flatMap((entry) =>
      entry.event.type === "system_notice"
      && typeof entry.event.detail === "object"
      && entry.event.detail?.kind === "continuity_recovery"
        ? [entry.event.detail]
        : []);

    await service.sendMessage({ sessionId: session.id, text: "Continue the Claude task." });
    // The lost thread is rebuilt by itself, once. This mock loses the rebuilt
    // thread too; that second loss must wait for the user, not rebuild again
    // (each rebuild is a billed turn).
    await vi.waitFor(() => {
      const notices = continuityNotices();
      expect(notices[0]).toMatchObject({ originalThreadId: originalSdkSessionId, autoRecovery: "pending" });
      expect(notices.some((detail) => detail.originalThreadId !== originalSdkSessionId && detail.autoRecovery !== "pending"))
        .toBe(true);
    });
    const handOffs = events.filter((entry) =>
      entry.event.type === "user_message" && entry.event.metadata?.kind === "continuity_recovery");
    expect(handOffs).toHaveLength(1);
    expect(continuityNotices().filter((detail) => detail.autoRecovery === "pending")).toHaveLength(1);

    const recovery = readPersistedChatState(session.id).continuityRecovery;
    expect(recovery).toMatchObject({ state: "required", provider: "claude" });
    expect(readPersistedChatState(session.id).sdkSessionId).toBeUndefined();
    expect(readThreadPointerLedger(path.dirname(metadataPath(session.id))).get(session.id)).toMatchObject({
      pointer: null,
      prevPointer: recovery?.originalThreadId,
    });
  });

  it("reconciles missing metadata from ledger, resume command, transcript, or marks recovery required", async () => {
    const actualTranscript = await vi.importActual<typeof import("../../../shared/chatTranscript")>("../../../shared/chatTranscript");
    vi.mocked(parseAgentChatTranscript).mockImplementation(actualTranscript.parseAgentChatTranscript);
    const { service, sessionService } = createService();
    const sessions = await Promise.all(["ledger", "resume", "transcript", "none"].map((title) =>
      service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4", title })));
    service.forceDisposeAll();
    const [ledger, resume, transcript, none] = sessions;
    for (const session of sessions) {
      fs.rmSync(metadataPath(session.id), { force: true });
      fs.rmSync(`${metadataPath(session.id)}.lkg`, { force: true });
    }
    fs.writeFileSync(ledgerPath(), `${JSON.stringify({
      sessionId: ledger.id, provider: "codex", pointer: "thread-ledger", prevPointer: null,
      reason: "persist_change", at: new Date().toISOString(),
    })}\n`);
    sessionService.setResumeCommand(resume.id, "chat:codex:thread-resume");
    sessionService.setResumeCommand(transcript.id, null);
    sessionService.setResumeCommand(none.id, "chat:codex:   ");
    fs.writeFileSync(transcriptPath(transcript.id), `${JSON.stringify({
      sessionId: transcript.id,
      timestamp: new Date().toISOString(),
      event: { type: "codex_token_usage", usage: { threadId: "thread-transcript" } },
    })}\n`);

    service.reconcileThreadPointerFromRedundantSources(ledger.id);
    service.reconcileThreadPointerFromRedundantSources(resume.id);
    service.reconcileThreadPointerFromRedundantSources(transcript.id);
    service.reconcileThreadPointerFromRedundantSources(none.id);

    expect(readPersistedChatState(ledger.id).threadId).toBe("thread-ledger");
    expect(readPersistedChatState(resume.id).threadId).toBe("thread-resume");
    expect(readPersistedChatState(transcript.id).threadId).toBe("thread-transcript");
    expect(readPersistedChatState(none.id).continuityRecovery).toMatchObject({ state: "required", reason: "unknown" });

    const acp = await service.createSession({
      laneId: "lane-1",
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
      title: "Qwen chat",
    });
    fs.rmSync(metadataPath(acp.id), { force: true });
    fs.rmSync(metadataPath(acp.id) + ".lkg", { force: true });
    sessionService.setResumeCommand(acp.id, "chat:qwen:" + acp.id);
    service.reconcileThreadPointerFromRedundantSources(acp.id);
    expect(readPersistedChatState(acp.id).acpSessionId).toBeUndefined();
    expect(readPersistedChatState(acp.id).continuityRecovery).toMatchObject({
      state: "required",
      reason: "unknown",
      provider: "qwen",
    });
  });
});

describe("Claude resume_return dialog and MCP elicitations", () => {
  type ClaudeOptionsWithDialogs = {
    onUserDialog?: (
      request: { dialogKind: string; payload: Record<string, unknown>; toolUseID?: string },
      options: { signal: AbortSignal; requestId: string },
    ) => Promise<{ behavior: "completed"; result: unknown } | { behavior: "cancelled" } | null>;
    supportedDialogKinds?: string[];
    onElicitation?: (
      request: Record<string, unknown>,
      options: { signal: AbortSignal; requestId: string },
    ) => Promise<{ action: string; content?: Record<string, unknown> } | null>;
  };

  const capturedClaudeOptions = (): ClaudeOptionsWithDialogs | undefined =>
    vi.mocked(claudeSdkCreateSessionCompat).mock.calls[0]?.[0] as ClaudeOptionsWithDialogs | undefined;

  const startClaudeChat = async (
    events: AgentChatEventEnvelope[],
    overrides: Record<string, unknown> = {},
    sessionArgs: Record<string, unknown> = {},
  ) => {
    const { service } = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      ...overrides,
    });
    const session = await service.createSession({
      laneId: "lane-1",
      provider: "claude",
      model: "sonnet",
      ...sessionArgs,
    });
    await vi.waitFor(() => {
      expect(claudeSdkCreateSessionCompat).toHaveBeenCalled();
    });
    return { service, session };
  };

  it("declares only resume_return", async () => {
    const events: AgentChatEventEnvelope[] = [];
    await startClaudeChat(events);
    const opts = capturedClaudeOptions();
    expect(typeof opts?.onUserDialog).toBe("function");
    // `refusal_fallback_prompt` is deliberately withheld — declaring a kind ADE
    // cannot draw parks a dialog nobody can answer.
    expect(opts?.supportedDialogKinds).toEqual(["resume_return"]);
  });

  it("maps each answer to the SDK result", async () => {
    for (const [label, expected] of [
      ["Compact and continue", "compact"],
      ["Keep full history", "continue"],
    ] as const) {
      vi.mocked(claudeSdkCreateSessionCompat).mockClear();
      const events: AgentChatEventEnvelope[] = [];
      const { service, session } = await startClaudeChat(events);
      const onUserDialog = capturedClaudeOptions()?.onUserDialog;
      expect(onUserDialog).toBeTruthy();

      const controller = new AbortController();
      const answered = onUserDialog!(
        {
          dialogKind: "resume_return",
          payload: { sessionAgeMinutes: 145, estimatedTokens: 275_123 },
          toolUseID: `tool-${expected}`,
        },
        { signal: controller.signal, requestId: `req-${expected}` },
      );

      const card = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } =>
          event.event.type === "approval_request"
          && String(event.event.itemId).startsWith("claude-resume-return:"),
      );
      const itemId = String(card.event.itemId);
      expect((card.event as { detail?: { request?: any } }).detail?.request.description)
        .toBe("This session is 2h 25m old and uses 275,123 tokens. Compact it before continuing?");

      await service.respondToInput({
        sessionId: session.id,
        itemId,
        decision: "accept",
        answers: { resume_decision: label },
      });
      await expect(answered).resolves.toEqual({ behavior: "completed", result: expected });
    }
  });

  it("cancels an unrecognized dialog kind without drawing a card", async () => {
    const events: AgentChatEventEnvelope[] = [];
    await startClaudeChat(events);
    const onUserDialog = capturedClaudeOptions()?.onUserDialog;
    const controller = new AbortController();
    await expect(onUserDialog!(
      { dialogKind: "refusal_fallback_prompt", payload: {} },
      { signal: controller.signal, requestId: "req-unknown" },
    )).resolves.toEqual({ behavior: "cancelled" });
    expect(events.some((entry) => entry.event.type === "approval_request")).toBe(false);
  });

  it("cancels and writes a receipt when the dialog is aborted", async () => {
    const events: AgentChatEventEnvelope[] = [];
    await startClaudeChat(events);
    const onUserDialog = capturedClaudeOptions()?.onUserDialog;
    const controller = new AbortController();
    const answered = onUserDialog!(
      { dialogKind: "resume_return", payload: { sessionAgeMinutes: 10, estimatedTokens: 100 }, toolUseID: "tool-abort" },
      { signal: controller.signal, requestId: "req-abort" },
    );
    const card = await waitForEvent(
      events,
      (event): event is AgentChatEventEnvelope & {
        event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
      } =>
        event.event.type === "approval_request"
        && String(event.event.itemId).startsWith("claude-resume-return:"),
    );
    const cardItemId = card.event.itemId;
    controller.abort();
    await expect(answered).resolves.toEqual({ behavior: "cancelled" });
    // The card had no answer, so nothing else wrote a receipt — and without one
    // it would be redrawn with no waiter behind it.
    await waitForEvent(
      events,
      (event): event is AgentChatEventEnvelope =>
        event.event.type === "pending_input_resolved" && event.event.itemId === cardItemId,
    );
  });

  it("remembers Don't ask again and stops declaring the kind", async () => {
    let dismissed = false;
    const preference = {
      isDismissed: () => dismissed,
      markDismissed: () => { dismissed = true; },
    };
    const events: AgentChatEventEnvelope[] = [];
    const { service, session } = await startClaudeChat(events, {
      claudeResumeDialogPreference: preference,
    });
    const onUserDialog = capturedClaudeOptions()?.onUserDialog;
    const controller = new AbortController();
    const answered = onUserDialog!(
      { dialogKind: "resume_return", payload: { sessionAgeMinutes: 10, estimatedTokens: 100 }, toolUseID: "tool-never" },
      { signal: controller.signal, requestId: "req-never" },
    );
    const card = await waitForEvent(
      events,
      (event): event is AgentChatEventEnvelope & {
        event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
      } =>
        event.event.type === "approval_request"
        && String(event.event.itemId).startsWith("claude-resume-return:"),
    );
    await service.respondToInput({
      sessionId: session.id,
      itemId: String(card.event.itemId),
      decision: "accept",
      answers: { resume_decision: "Don't ask again" },
    });
    await expect(answered).resolves.toEqual({ behavior: "completed", result: "never" });
    expect(dismissed).toBe(true);

    vi.mocked(claudeSdkCreateSessionCompat).mockClear();
    const { service: nextService } = createService({ claudeResumeDialogPreference: preference });
    await nextService.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
    await vi.waitFor(() => {
      expect(claudeSdkCreateSessionCompat).toHaveBeenCalled();
    });
    // The callback stays wired; only the declaration is withheld, which is what
    // makes the CLI stop emitting the dialog.
    expect(capturedClaudeOptions()?.supportedDialogKinds).toBeUndefined();
    expect(typeof capturedClaudeOptions()?.onUserDialog).toBe("function");
  });

  // Nobody answers a full-auto chat or an automation run; a card there would
  // stall the MCP tool, and the turn with it, for as long as the server waits.
  it.each([
    ["a yes/no", { message: "OK?", requestedSchema: { type: "object", properties: {} } }, { action: "accept", content: {} }],
    [
      "a form whose required fields have defaults",
      {
        message: "Size?",
        requestedSchema: {
          type: "object",
          properties: { size: { type: "string", enum: ["S", "M"], default: "M" }, count: { type: "integer", default: 2 }, gift: { type: "boolean", default: true } },
          required: ["size", "count"],
        },
      },
      { action: "accept", content: { size: "M", count: 2, gift: true } },
    ],
    [
      "a form that needs a value only a person has",
      { message: "Color?", requestedSchema: { type: "object", properties: { color: { type: "string" } }, required: ["color"] } },
      { action: "decline" },
    ],
    ["a sign-in link", { mode: "url", message: "Sign in", url: "https://example.com/auth" }, { action: "decline" }],
  ])("answers %s on its own in full-auto chats and automation runs", async (_label, request, expected) => {
    for (const sessionArgs of [{ claudePermissionMode: "bypassPermissions" }, { automationRunId: "run-1" }]) {
      await expectUnattendedAnswer(sessionArgs, request, expected);
    }
  });

  it("declines even a yes/no in a dry-run (plan mode) automation", async () => {
    await expectUnattendedAnswer(
      { automationRunId: "run-1", permissionMode: "plan" },
      { message: "OK?", requestedSchema: { type: "object", properties: {} } },
      { action: "decline" },
    );
  });

  async function expectUnattendedAnswer(
    sessionArgs: Record<string, unknown>,
    request: Record<string, unknown>,
    expected: unknown,
  ): Promise<void> {
    {
      vi.mocked(claudeSdkCreateSessionCompat).mockClear();
      const events: AgentChatEventEnvelope[] = [];
      await startClaudeChat(events, {}, sessionArgs);
      const answered = capturedClaudeOptions()!.onElicitation!(
        { serverName: "askme", ...request },
        { signal: new AbortController().signal, requestId: "req-unattended" },
      );
      await expect(answered).resolves.toEqual(expected);
      // The receipt and notice are what tell the user what was answered for them.
      expect(events.some((entry) => entry.event.type === "pending_input_resolved")).toBe(true);
      expect(events.some((entry) => entry.event.type === "system_notice" && /automatically/.test(entry.event.message))).toBe(true);
    }
  }

  it("gives up on an unanswered elicitation card so the turn can go on", async () => {
    const events: AgentChatEventEnvelope[] = [];
    await startClaudeChat(events);
    vi.useFakeTimers();
    try {
      const answered = capturedClaudeOptions()!.onElicitation!(
        { serverName: "askme", message: "OK?", requestedSchema: { type: "object", properties: {} } },
        { signal: new AbortController().signal, requestId: "req-timeout" },
      );
      expect(events.some((entry) => entry.event.type === "approval_request")).toBe(true);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await expect(answered).resolves.toEqual({ action: "cancel" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("declares no dialog kinds for a lightweight session", async () => {
    vi.mocked(claudeSdkCreateSessionCompat).mockClear();
    const events: AgentChatEventEnvelope[] = [];
    await startClaudeChat(events, {}, { sessionProfile: "light" });
    const opts = capturedClaudeOptions();
    expect(opts?.supportedDialogKinds).toBeUndefined();
    expect(opts?.onUserDialog).toBeUndefined();
  });
});
