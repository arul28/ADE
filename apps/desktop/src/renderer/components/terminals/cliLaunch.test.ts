import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildClaudeForkLaunchCommand,
  buildCliIdentityResumeMetadata,
  claudeArgsResumeExistingSession,
  preassignedSessionIdInArgs,
  providerArgsResumeExistingSession,
  withPreassignedSessionIdInCommandLine,
  buildPtyContinuationLaunchFields,
  buildTrackedCliSessionActivityGuidance,
  buildTrackedCliLaunchCommand,
  buildTrackedCliResumeLaunchCommand,
  buildTrackedCliResumeCommand,
  buildTrackedCliStartupCommand,
  defaultTrackedCliStartupCommand,
  deriveTrackedCliInitialInputSessionMeta,
  mergeContinuationLaunch,
  resolveCleanShellLaunchFields,
  resolvePiCliModelForLaunch,
  piThinkingFlags,
  piThinkingLevel,
  piSdkToolPolicyForPermissionMode,
  piToolsForPermissionMode,
  piToolFlags,
  validateLaunchProfilePermissionMode,
  resolveTrackedCliResumeCommand,
  trackedCliResumeInstanceId,
  withClaudeSessionIdInCommandLine,
  withCodexNoAltScreen,
} from "./cliLaunch";
// Built inside each test: the file runs as Linux, and the guidance lists only the skills the host can run.
import { buildAdeCliAgentGuidance } from "../../../shared/adeCliGuidance";
import { PI_THINKING_LEVELS } from "../../../shared/cliLaunch";
import { PI_THINKING_LEVELS as PI_SDK_THINKING_LEVELS } from "../../../main/services/chat/piSdkProtocol";
import { ADE_AGENT_SKILLS_DIRS_ENV } from "../../../shared/agentSkillRoots";
import { GROK_CLAUDE_MARKER_OVERRIDE_ENV } from "../../../shared/grokSupervision";
import { createDynamicAcpModelDescriptor, replaceDynamicAcpModelDescriptors } from "../../../shared/modelRegistry";
import type { AgentChatPermissionMode, OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";

const originalPlatform = process.platform;

function withProcessPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const previousPlatform = process.platform;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", { value: previousPlatform, configurable: true });
  }
}

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "linux", configurable: true });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
});

describe("buildCliIdentityResumeMetadata", () => {
  it("keeps local and sync identity metadata on one contract", () => {
    expect(buildCliIdentityResumeMetadata({
      provider: "codex",
      targetId: null,
      permissionMode: "full-auto",
      droidPermissionMode: null,
      model: "gateway/model",
      reasoningEffort: "high",
      fastMode: false,
      instanceId: " work ",
      presetId: " preset ",
      credentialId: " credential ",
    })).toEqual({
      provider: "codex",
      targetKind: "thread",
      targetId: null,
      launch: {
        permissionMode: "full-auto",
        droidPermissionMode: null,
        model: "gateway/model",
        reasoningEffort: "high",
        fastMode: false,
        instanceId: "work",
        presetId: "preset",
        credentialId: "credential",
      },
      instanceId: "work",
      presetId: "preset",
      credentialId: "credential",
    });
  });
});

describe("buildPtyContinuationLaunchFields", () => {
  it("forwards trimmed continuation controls and preserves explicit false fast mode", () => {
    expect(buildPtyContinuationLaunchFields({
      model: "  openai/gpt-5.4  ",
      reasoningEffort: " high ",
      fastMode: false,
      codexFastMode: true,
      permissionMode: "plan",
      codexApprovalPolicy: "on-request",
      codexSandbox: "read-only",
      codexConfigSource: "flags",
    })).toEqual({
      model: "openai/gpt-5.4",
      reasoningEffort: "high",
      fastMode: false,
      permissionMode: "plan",
      codexApprovalPolicy: "on-request",
      codexSandbox: "read-only",
      codexConfigSource: "flags",
    });
  });

  it("uses the legacy fast-mode field and omits empty continuation controls", () => {
    expect(buildPtyContinuationLaunchFields({
      model: "  ",
      reasoningEffort: null,
      fastMode: null,
      codexFastMode: true,
      permissionMode: null,
      codexApprovalPolicy: null,
      codexSandbox: null,
      codexConfigSource: null,
    })).toEqual({ fastMode: true });
    expect(buildPtyContinuationLaunchFields(null)).toEqual({});
  });
});

describe("mergeContinuationLaunch", () => {
  it("prefers stored launch choices while filling missing exact controls", () => {
    expect(mergeContinuationLaunch({
      model: "recovered-model",
      reasoningEffort: "high",
      fastMode: true,
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    }, {
      model: " stored-model ",
      reasoningEffort: null,
      fastMode: false,
      permissionMode: null,
      codexApprovalPolicy: null,
      codexSandbox: null,
      codexConfigSource: null,
    })).toMatchObject({
      model: "stored-model",
      reasoningEffort: "high",
      fastMode: false,
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });
  });

  it("does not mix recovered granular Codex controls with a stored coarse permission", () => {
    expect(mergeContinuationLaunch({
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    }, {
      permissionMode: "full-auto",
    })).toMatchObject({
      permissionMode: "full-auto",
      codexApprovalPolicy: null,
      codexSandbox: null,
      codexConfigSource: null,
    });
  });
});

describe("recoverImportedContinuationLaunch", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-22T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** The machine the imported session lives on. */
  const STUDIO = { kind: "remote", key: "remote:studio:project-1" } as unknown as OpenProjectBinding;

  async function loadRecoveryWith(list: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("window", {
      ade: {
        externalSessions: { list },
      },
    });
    const module = await import("./cliLaunch");
    return (
      provider: Parameters<typeof module.recoverImportedContinuationLaunch>[0],
      importedProvider: Parameters<typeof module.recoverImportedContinuationLaunch>[1],
      targetId: string,
      pin: OpenProjectBinding = STUDIO,
    ) => module.recoverImportedContinuationLaunch(provider, importedProvider, targetId, pin);
  }

  it("deduplicates concurrent lookups and reuses the result within the TTL", async () => {
    let resolveLookup!: (sessions: Array<{ id: string; launch: { model: string } }>) => void;
    const list = vi.fn(() => new Promise<Array<{ id: string; launch: { model: string } }>>((resolve) => {
      resolveLookup = resolve;
    }));
    const recover = await loadRecoveryWith(list);

    const first = recover("codex", "codex", "session-dedup");
    const concurrent = recover("codex", "codex", "session-dedup");
    expect(concurrent).toBe(first);
    expect(list).toHaveBeenCalledTimes(1);

    resolveLookup([{ id: "session-dedup", launch: { model: "gpt-5.6-sol" } }]);
    await expect(first).resolves.toMatchObject({ model: "gpt-5.6-sol" });
    vi.advanceTimersByTime(59_999);

    const withinTtl = recover("codex", "codex", "session-dedup");
    expect(withinTtl).toBe(first);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "session-dedup" }), STUDIO);

    // The same session id on another machine is another rollout: its own lookup, on that machine.
    const laptop = { kind: "remote", key: "remote:laptop:project-1" } as unknown as OpenProjectBinding;
    expect(recover("codex", "codex", "session-dedup", laptop)).not.toBe(first);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "session-dedup" }), laptop);
  });

  it("starts a new lookup after the cached entry expires", async () => {
    const list = vi.fn(async () => []);
    const recover = await loadRecoveryWith(list);

    const first = recover("codex", "codex", "session-expired");
    vi.advanceTimersByTime(60_000);
    const refreshed = recover("codex", "codex", "session-expired");

    expect(refreshed).not.toBe(first);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("evicts the least-recently-used lookup when the cache reaches its bound", async () => {
    const list = vi.fn(async ({ sessionId }: { sessionId: string }) => [{
      id: sessionId,
      launch: null,
    }]);
    const recover = await loadRecoveryWith(list);

    for (let index = 0; index < 101; index += 1) {
      recover("codex", "codex", `session-${index}`);
    }
    expect(list).toHaveBeenCalledTimes(101);

    recover("codex", "codex", "session-1");
    expect(list).toHaveBeenCalledTimes(101);
    recover("codex", "codex", "session-0");
    expect(list).toHaveBeenCalledTimes(102);
  });

  it("does not let an expired request rejection delete its newer replacement", async () => {
    let rejectFirst!: (error: Error) => void;
    let resolveSecond!: (sessions: Array<{ id: string; launch: { model: string } }>) => void;
    const list = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => {
        rejectFirst = reject;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveSecond = resolve;
      }));
    const recover = await loadRecoveryWith(list);

    const stale = recover("codex", "codex", "session-race");
    vi.advanceTimersByTime(60_000);
    const current = recover("codex", "codex", "session-race");
    expect(current).not.toBe(stale);
    expect(list).toHaveBeenCalledTimes(2);

    rejectFirst(new Error("stale lookup failed"));
    await expect(stale).rejects.toThrow("stale lookup failed");

    expect(recover("codex", "codex", "session-race")).toBe(current);
    expect(list).toHaveBeenCalledTimes(2);
    resolveSecond([{ id: "session-race", launch: { model: "newer-model" } }]);
    await expect(current).resolves.toMatchObject({ model: "newer-model" });
  });

  it("evicts the current failed lookup so the next call retries", async () => {
    let rejectLookup!: (error: Error) => void;
    const list = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => {
        rejectLookup = reject;
      }))
      .mockResolvedValueOnce([]);
    const recover = await loadRecoveryWith(list);

    const failed = recover("codex", "codex", "session-retry");
    rejectLookup(new Error("current lookup failed"));
    await expect(failed).rejects.toThrow("current lookup failed");

    const retry = recover("codex", "codex", "session-retry");
    expect(retry).not.toBe(failed);
    expect(list).toHaveBeenCalledTimes(2);
    await expect(retry).resolves.toBeNull();
  });
});

describe("withCodexNoAltScreen", () => {
  it("returns non-codex commands unchanged", () => {
    expect(withCodexNoAltScreen("claude")).toBe("claude");
    expect(withCodexNoAltScreen("  claude --help  ")).toBe("claude --help");
  });

  it("adds --no-alt-screen to bare 'codex'", () => {
    expect(withCodexNoAltScreen("codex")).toBe("codex --no-alt-screen");
  });

  it("adds --no-alt-screen to 'codex' with arguments", () => {
    expect(withCodexNoAltScreen("codex --sandbox workspace-write")).toBe("codex --no-alt-screen --sandbox workspace-write");
  });

  it("does not add flag if already present", () => {
    expect(withCodexNoAltScreen("codex --no-alt-screen")).toBe("codex --no-alt-screen");
    expect(withCodexNoAltScreen("codex --no-alt-screen --sandbox workspace-write")).toBe("codex --no-alt-screen --sandbox workspace-write");
  });

  it("trims whitespace from input", () => {
    expect(withCodexNoAltScreen("  codex  ")).toBe("codex --no-alt-screen");
  });

  it("does not match codex as a substring", () => {
    expect(withCodexNoAltScreen("mycodex")).toBe("mycodex");
    expect(withCodexNoAltScreen("codex-fork --arg")).toBe("codex-fork --arg");
  });
});

describe("withClaudeSessionIdInCommandLine", () => {
  const sessionId = "123e4567-e89b-12d3-a456-426614174000";

  it("injects the flag for a bare claude token", () => {
    expect(withClaudeSessionIdInCommandLine("claude --model sonnet", sessionId))
      .toBe(`claude --session-id ${sessionId} --model sonnet`);
  });

  it("injects the flag after env-var prefixes", () => {
    expect(withClaudeSessionIdInCommandLine("FOO=1 claude --model sonnet", sessionId))
      .toBe(`FOO=1 claude --session-id ${sessionId} --model sonnet`);
  });

  // resolveDirectProviderCommand hands callers an absolute executable, so the
  // startup line and argv must both accept path-shaped invocations or they
  // disagree about the assigned id.
  it("injects the flag for an absolute claude path", () => {
    expect(withClaudeSessionIdInCommandLine("/usr/local/bin/claude --model sonnet", sessionId))
      .toBe(`/usr/local/bin/claude --session-id ${sessionId} --model sonnet`);
  });

  it("injects the flag for a quoted path with spaces", () => {
    expect(withClaudeSessionIdInCommandLine("'/Users/me/my tools/claude' --model sonnet", sessionId))
      .toBe(`'/Users/me/my tools/claude' --session-id ${sessionId} --model sonnet`);
  });

  it("injects the flag for a quoted Windows claude.exe path", () => {
    expect(withClaudeSessionIdInCommandLine("\"C:\\Users\\me\\claude.exe\" --model sonnet", sessionId))
      .toBe(`"C:\\Users\\me\\claude.exe" --session-id ${sessionId} --model sonnet`);
  });

  it("leaves an already-assigned id and non-claude lines alone", () => {
    expect(withClaudeSessionIdInCommandLine(`claude --session-id ${sessionId}`, sessionId))
      .toBe(`claude --session-id ${sessionId}`);
    expect(withClaudeSessionIdInCommandLine("codex --model gpt", sessionId)).toBe("codex --model gpt");
  });
});

describe("defaultTrackedCliStartupCommand", () => {
  it("returns 'claude' for claude provider", () => {
    expect(defaultTrackedCliStartupCommand("claude")).toBe("claude");
  });

  it("returns 'codex --no-alt-screen' for codex provider", () => {
    expect(defaultTrackedCliStartupCommand("codex")).toBe("codex --no-alt-screen");
  });

  it("returns launch binaries for the other tracked CLI providers", () => {
    expect(defaultTrackedCliStartupCommand("cursor")).toBe("cursor-agent --model auto");
    expect(defaultTrackedCliStartupCommand("droid")).toBe("droid");
    expect(defaultTrackedCliStartupCommand("opencode")).toBe("opencode");
    expect(defaultTrackedCliStartupCommand("pi")).toBe("pi");
  });

  it("returns launch binaries for the ACP providers", () => {
    expect(defaultTrackedCliStartupCommand("qwen")).toBe("qwen");
    expect(defaultTrackedCliStartupCommand("kimi")).toBe("kimi");
    expect(defaultTrackedCliStartupCommand("grok")).toBe("grok --no-alt-screen");
    expect(defaultTrackedCliStartupCommand("copilot")).toBe("copilot");
  });
});

describe("ACP CLI providers", () => {
  it("assigns a Qwen session id and keeps --yolo off the approval-mode flag", () => {
    const launch = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({
      provider: "qwen",
      permissionMode: "full-auto",
      sessionId: "11111111-2222-3333-4444-555555555555",
      model: "qwen/qwen3-coder-plus",
      initialPrompt: "Fix the failing test.",
    }));
    expect(launch.command).toBe("qwen");
    expect(launch.assignedSessionId).toBe("11111111-2222-3333-4444-555555555555");
    expect(launch.args).toContain("--session-id");
    expect(launch.args).toEqual(expect.arrayContaining(["-m", "qwen3-coder-plus"]));
    expect(launch.args).toEqual(expect.arrayContaining(["--approval-mode", "yolo"]));
    expect(launch.args).not.toContain("--yolo");
    // POSIX keeps the prompt in argv; the guidance blob stays off the shell line.
    expect(launch.args).toEqual(expect.arrayContaining(["-i", "Fix the failing test."]));
    expect(launch.startupCommand).not.toContain("--append-system-prompt");
    expect(launch.initialInput).toBeUndefined();
  });

  it("moves the Qwen prompt onto the PTY on Windows", () => {
    const launch = withProcessPlatform("win32", () => buildTrackedCliLaunchCommand({
      provider: "qwen",
      permissionMode: "default",
      initialPrompt: "Fix the failing test.",
    }));
    expect(launch.args).not.toContain("-i");
    expect(launch.initialInput).toBe("Fix the failing test.");
    expect(launch.initialInputDelayMs).toBe(750);
  });

  it("gives Kimi no argv prompt and no assigned session id", () => {
    const launch = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({
      provider: "kimi",
      permissionMode: "plan",
      sessionId: "11111111-2222-3333-4444-555555555555",
      model: "moonshot/k3",
      initialPrompt: "Review this lane.",
    }));
    expect(launch.command).toBe("kimi");
    // `-m` takes a namespaced alias, so the registry prefix is replaced, not dropped.
    expect(launch.args).toEqual(["-m", "kimi-code/k3", "--plan"]);
    expect(launch.assignedSessionId).toBeUndefined();
    expect(launch.startupCommand).not.toContain("Review this lane.");
    // The user prompt opens the first message (CLIs title a thread after it); DAEX guidance follows.
    expect(launch.initialInput?.startsWith("Review this lane.")).toBe(true);
    expect(launch.initialInput).toMatch(/\n---\n\nDAEX session guidance\b/u);
    expect(launch.initialInputDelayMs).toBe(750);
  });

  it("assigns a Grok session with -s and never passes --worktree", () => {
    const launch = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({
      provider: "grok",
      permissionMode: "edit",
      sessionId: "11111111-2222-3333-4444-555555555555",
      model: "xai/grok-4-6",
      reasoningEffort: "ultracode",
      initialPrompt: "Ship it.",
    }));
    expect(launch.command).toBe("grok");
    expect(launch.args).toEqual(expect.arrayContaining(["-s", "11111111-2222-3333-4444-555555555555"]));
    // The row's own CLI id (`xai/grok-4-6` is `grok-4.6`), not its slug.
    expect(launch.args).toEqual(expect.arrayContaining(["-m", "grok-4.6"]));
    // ADE's ladder runs past Grok's, so `ultracode` lands on its top tier.
    expect(launch.args).toEqual(expect.arrayContaining(["--reasoning-effort", "xhigh"]));
    expect(launch.args).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"]));
    expect(launch.args).not.toContain("-w");
    expect(launch.args).not.toContain("--worktree");
    expect(launch.args.at(-1)).toBe("Ship it.");
    expect(launch.startupCommand).not.toContain("--rules");
    // Both halves of the neutralization, on the tracked CLI too: the flag only
    // overrides `~/.grok/config.toml`, and the marker only cancels the Claude
    // settings import. Neither works alone.
    expect(launch.env?.[GROK_CLAUDE_MARKER_OVERRIDE_ENV]).toBe("1");
    expect(launch.args).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"]));
  });

  it("carries the Grok claude-import kill switch on resume as well as on launch", () => {
    // A resumed TUI re-reads the user's Claude settings on start, so a resume
    // that dropped the variable would change the chat's posture on reattach.
    const resumed = buildTrackedCliResumeLaunchCommand({
      provider: "grok",
      targetKind: "session",
      targetId: "11111111-2222-3333-4444-555555555555",
      launch: { permissionMode: "default" },
    });
    expect(resumed.env?.[GROK_CLAUDE_MARKER_OVERRIDE_ENV]).toBe("1");
    expect(resumed.args).toEqual(expect.arrayContaining(["--permission-mode", "default"]));
  });

  it("normalizes Codex resume model aliases unless a preset enables passthrough", () => {
    const metadata = {
      provider: "codex" as const,
      targetKind: "thread" as const,
      targetId: "thread-1",
      launch: { model: "openai/gpt-x" },
    };

    const native = buildTrackedCliResumeLaunchCommand(metadata);
    expect(native.args).toEqual(expect.arrayContaining(["--model", "gpt-x"]));

    const preset = buildTrackedCliResumeLaunchCommand(metadata, {
      preset: { passthroughModelId: true },
    });
    expect(preset.args).toEqual(expect.arrayContaining(["--model", "openai/gpt-x"]));
  });

  // ADE runs its own native copilot.exe on Windows (no .cmd shim), so the first
  // prompt rides `-i` there too; a typed one can land before the composer.
  it.each(["darwin", "win32"] as const)("assigns a Copilot session through --session-id and maps plan to tool denials on %s", (platform) => {
    const launch = withProcessPlatform(platform, () => buildTrackedCliLaunchCommand({
      provider: "copilot",
      permissionMode: "plan",
      sessionId: "11111111-2222-3333-4444-555555555555",
      model: "github-copilot/gpt-5.4",
      initialPrompt: "Plan the change.",
    }));
    expect(launch.command).toBe("copilot");
    expect(launch.assignedSessionId).toBe("11111111-2222-3333-4444-555555555555");
    // `copilot --help` documents `--session-id=<uuid>` for a NEW session;
    // `--resume=<id>` is documented only for an existing one.
    expect(launch.args).toContain("--session-id=11111111-2222-3333-4444-555555555555");
    expect(launch.args.some((arg) => arg.startsWith("--resume"))).toBe(false);
    expect(launch.args).toEqual(expect.arrayContaining(["--model", "gpt-5.4"]));
    expect(launch.args).toEqual(expect.arrayContaining(["--deny-tool=write", "--deny-tool=shell"]));
    // The first prompt is the user prompt alone; DAEX guidance rides Copilot's
    // custom instructions, out of view.
    const iIndex = launch.args.indexOf("-i");
    expect(iIndex).toBeGreaterThan(-1);
    expect(launch.args[iIndex + 1]).toBe("Plan the change.");
    expect(launch.customInstructions).toMatch(/^DAEX session guidance\b/u);
    expect(launch.initialInput).toBeUndefined();

    // A resume with a message, by id and of the latest session: `-i` beside
    // the selector, nothing left to type.
    const prompt = `Continue a" & calc & "b %TEMP%\nsecond line`;
    for (const targetId of ["11111111-2222-3333-4444-555555555555", null]) {
      const resume = buildTrackedCliResumeLaunchCommand({
        provider: "copilot",
        targetKind: "session",
        targetId,
        launch: { permissionMode: "default" },
      }, { prompt }, { platform });
      expect(resume.args.slice(-2)).toEqual(["-i", prompt]);
      expect(resume.args).toContain(targetId ? `--resume=${targetId}` : "--continue");
      expect(resume.initialInput).toBeUndefined();
    }
  });

  it("rejects the permission modes each ACP provider has no mapping for", () => {
    expect(() => validateLaunchProfilePermissionMode("copilot", "auto")).toThrow(/GitHub Copilot/u);
    expect(() => validateLaunchProfilePermissionMode("kimi", "config-toml")).toThrow(/Kimi/u);
    expect(() => validateLaunchProfilePermissionMode("qwen", "config-toml")).toThrow(/qwen/u);
    expect(() => validateLaunchProfilePermissionMode("grok", "config-toml")).toThrow(/grok/u);
    // Both providers with a native auto tier accept it.
    expect(() => validateLaunchProfilePermissionMode("qwen", "auto")).not.toThrow();
    expect(() => validateLaunchProfilePermissionMode("grok", "auto")).not.toThrow();
  });

  it("never emits an assign-at-launch session id on an ACP resume", () => {
    const resumeMetadata = (provider: "qwen" | "kimi" | "grok" | "copilot") => ({
      provider,
      targetKind: "session" as const,
      targetId: "11111111-2222-3333-4444-555555555555",
      launch: { permissionMode: "default" as const },
    });
    const qwen = buildTrackedCliResumeLaunchCommand(resumeMetadata("qwen"));
    expect(qwen.args).not.toContain("--session-id");
    expect(qwen.args).toEqual(expect.arrayContaining(["--resume", "11111111-2222-3333-4444-555555555555"]));

    const kimi = buildTrackedCliResumeLaunchCommand(resumeMetadata("kimi"));
    expect(kimi.args).toEqual(expect.arrayContaining(["-S", "11111111-2222-3333-4444-555555555555"]));

    const grok = buildTrackedCliResumeLaunchCommand(resumeMetadata("grok"));
    expect(grok.args).not.toContain("-s");
    expect(grok.args).toEqual(expect.arrayContaining(["-r", "11111111-2222-3333-4444-555555555555"]));

    const copilot = buildTrackedCliResumeLaunchCommand(resumeMetadata("copilot"));
    expect(copilot.args).toContain("--resume=11111111-2222-3333-4444-555555555555");
  });

  it("continues the most recent ACP session when no target id was captured", () => {
    for (const provider of ["qwen", "copilot"] as const) {
      const launch = buildTrackedCliResumeLaunchCommand({
        provider,
        targetKind: "session",
        targetId: null,
        launch: { permissionMode: "default" },
      });
      expect(launch.args).toContain("--continue");
    }
    const grok = buildTrackedCliResumeLaunchCommand({
      provider: "grok",
      targetKind: "session",
      targetId: null,
      launch: { permissionMode: "default" },
    });
    expect(grok.args).toContain("-c");
    const kimi = buildTrackedCliResumeLaunchCommand({
      provider: "kimi",
      targetKind: "session",
      targetId: null,
      launch: { permissionMode: "default" },
    });
    // Kimi spells continue with a lowercase short flag, not `--continue`.
    expect(kimi.args).toContain("-c");
  });

  // agy ignores a `--mode` it does not know and starts in its own default,
  // Auto (1.5.7+), so every ADE permission needs a switch agy honors, on a
  // fresh launch and on a resume alike.
  it.each([
    ["default", ["--settings", "{\"agentMode\":\"\"}"]],
    [undefined, ["--settings", "{\"agentMode\":\"\"}"]],
    ["plan", ["--mode", "plan"]],
    ["edit", ["--mode", "accept-edits"]],
    ["auto", ["--mode", "auto"]],
    ["full-auto", ["--dangerously-skip-permissions"]],
  ] as const)("opens an Antigravity terminal for permission %s with %j", (permissionMode, flags) => {
    // A fresh launch always names a mode; only a resume can have none saved.
    const launch = buildTrackedCliLaunchCommand({ provider: "antigravity", permissionMode: permissionMode ?? "default" });
    const resumed = buildTrackedCliResumeLaunchCommand({
      provider: "antigravity",
      targetKind: "session",
      targetId: "11111111-2222-3333-4444-555555555555",
      launch: permissionMode ? { permissionMode } : {},
    });
    for (const args of [launch.args, resumed.args]) {
      const at = args.indexOf(flags[0]);
      expect(args.slice(at, at + flags.length)).toEqual(flags);
      if (flags[0] !== "--mode") expect(args).not.toContain("--mode");
    }
  });

  // Full access has no sandbox and no prompts on any provider (owner's rule).
  // Each row is the run of flags that turns both off for that CLI.
  it.each([
    ["claude", ["--settings", JSON.stringify({ sandbox: { enabled: false } })]],
    ["cursor", ["--force", "--sandbox", "disabled", "--approve-mcps"]],
    ["muse", ["--approval-mode", "never", "--disable-sandbox"]],
    ["qwen", ["--approval-mode", "yolo", "--sandbox", "false"]],
    ["grok", ["--permission-mode", "bypassPermissions", "--sandbox", "off"]],
    ["copilot", ["--allow-all"]],
  ] as const)("opens a Full access %s terminal with %j", (provider, flags) => {
    const { args } = buildTrackedCliLaunchCommand({ provider, permissionMode: "full-auto" });
    const at = args.indexOf(flags[0]);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(args.slice(at, at + flags.length)).toEqual(flags);
  });

  // `agy --effort` on a model that takes no such level drops the model and
  // runs the account's default, so only a level the model's row lists is sent.
  it.each([
    ["antigravity/gemini-3.8-flash", "low", ["--model", "gemini-3.8-flash", "--effort", "low"]],
    ["antigravity/gemini-3.8-flash", "xhigh", ["--model", "gemini-3.8-flash"]],
    ["antigravity/claude-sonnet-4-6", "low", ["--model", "claude-sonnet-4-6"]],
    ["antigravity/gemini-9-unlisted", "low", ["--model", "gemini-9-unlisted", "--effort", "low"]],
  ] as const)("opens an Antigravity terminal on %s with effort %s as %j", (model, reasoningEffort, flags) => {
    replaceDynamicAcpModelDescriptors("antigravity", [
      createDynamicAcpModelDescriptor("antigravity", "gemini-3.8-flash", { reasoningTiers: ["low", "medium", "high"] }),
      createDynamicAcpModelDescriptor("antigravity", "claude-sonnet-4-6"),
    ]);
    try {
      const launch = buildTrackedCliLaunchCommand({ provider: "antigravity", permissionMode: "default", model, reasoningEffort });
      const resumed = buildTrackedCliResumeLaunchCommand({
        provider: "antigravity",
        targetKind: "session",
        targetId: "11111111-2222-3333-4444-555555555555",
        launch: { permissionMode: "default", model, reasoningEffort },
      });
      for (const args of [launch.args, resumed.args]) {
        const at = args.indexOf("--model");
        expect(args.slice(at, at + flags.length)).toEqual(flags);
        if (flags.length === 2) expect(args).not.toContain("--effort");
      }
    } finally {
      replaceDynamicAcpModelDescriptors("antigravity", []);
    }
  });

  // Devin's own terminal mode wins over the generic word; Ask and Plan are REPL
  // modes (`--permission-mode` rejects plan), so they ride the first message,
  // over Normal so the session never takes a broader mode from Devin's config.
  // A generic word alone reads as the mode it always ran as.
  it.each([
    [{ devinPermissionMode: "normal" }, "normal", null],
    [{ devinPermissionMode: "accept-edits" }, "accept-edits", null],
    [{ devinPermissionMode: "smart" }, "smart", null],
    [{ devinPermissionMode: "bypass" }, "dangerous", null],
    [{ devinPermissionMode: "ask" }, "normal", "/ask"],
    [{ devinPermissionMode: "plan" }, "normal", "/plan"],
    [{ permissionMode: "default" }, "normal", null],
    [{ permissionMode: "auto" }, "smart", null],
    [{ permissionMode: "full-auto" }, "dangerous", null],
    [{ permissionMode: "plan" }, "normal", "/plan"],
  ] as const)("opens a Devin terminal for %j with --permission-mode %s and command %s", (mode, flag, command) => {
    const permissionMode = "permissionMode" in mode ? mode.permissionMode : "full-auto";
    const devinPermissionMode = "devinPermissionMode" in mode ? mode.devinPermissionMode : undefined;
    const launch = buildTrackedCliLaunchCommand({ provider: "devin", permissionMode, devinPermissionMode, initialPrompt: "fix it" });
    const resumed = buildTrackedCliResumeLaunchCommand(
      {
        provider: "devin",
        targetKind: "session",
        targetId: "cliff-watcher",
        launch: { permissionMode, ...(devinPermissionMode ? { devinPermissionMode } : {}) },
      },
      { prompt: "fix it" },
    );
    for (const args of [launch.args, resumed.args]) {
      const at = args.indexOf("--permission-mode");
      expect(at < 0 ? null : args[at + 1]).toBe(flag);
      const message = args[args.indexOf("--") + 1] ?? "";
      if (command) expect(message.split("\n")[0]).toBe(command);
      else expect(message.startsWith("/")).toBe(false);
    }
  });
});

describe("resolveCleanShellLaunchFields", () => {
  it("starts zsh without reading user startup files", () => {
    expect(resolveCleanShellLaunchFields({ platform: "darwin", shell: "/bin/zsh" })).toEqual({
      command: "/bin/zsh",
      args: ["-f"],
      env: { ZDOTDIR: "/var/empty" },
    });
  });

  it("starts bash without profile or rc files", () => {
    expect(resolveCleanShellLaunchFields({ platform: "linux", shell: "/bin/bash" })).toEqual({
      command: "/bin/bash",
      args: ["--noprofile", "--norc"],
      env: { BASH_ENV: "" },
    });
  });

  it("starts Windows PowerShell without profile scripts", () => {
    expect(resolveCleanShellLaunchFields({ platform: "win32", comSpec: "cmd.exe" })).toEqual({
      command: "powershell.exe",
      args: ["-NoLogo", "-NoProfile"],
    });
  });

  it("honors native PowerShell 7, cmd, and Git Bash shell selections", () => {
    expect(resolveCleanShellLaunchFields({
      platform: "win32",
      shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    })).toEqual({
      command: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      args: ["-NoLogo", "-NoProfile"],
    });
    expect(resolveCleanShellLaunchFields({ platform: "win32", shell: "cmd.exe" })).toEqual({
      command: "cmd.exe",
      args: ["/d"],
    });
    expect(resolveCleanShellLaunchFields({
      platform: "win32",
      shell: '"C:\\Program Files\\Git\\bin\\bash.exe"',
    })).toEqual({
      command: "C:\\Program Files\\Git\\bin\\bash.exe",
      args: ["--noprofile", "--norc"],
      env: { BASH_ENV: "" },
    });
    expect(resolveCleanShellLaunchFields({
      platform: "win32",
      shell: "D:\\PortableGit\\usr\\bin\\bash.exe",
    })).toEqual({
      command: "D:\\PortableGit\\usr\\bin\\bash.exe",
      args: ["--noprofile", "--norc"],
      env: { BASH_ENV: "" },
    });
  });

  it("does not treat WSL or an ambiguous bash alias as a native Windows shell", () => {
    expect(resolveCleanShellLaunchFields({ platform: "win32", shell: "wsl.exe" })).toEqual({
      command: "powershell.exe",
      args: ["-NoLogo", "-NoProfile"],
    });
    expect(resolveCleanShellLaunchFields({ platform: "win32", shell: "bash.exe" })).toEqual({
      command: "powershell.exe",
      args: ["-NoLogo", "-NoProfile"],
    });
    for (const shell of [
      "\\\\wsl$\\Ubuntu\\usr\\bin\\bash.exe",
      "\\\\wsl.localhost\\Ubuntu\\usr\\bin\\bash.exe",
    ]) {
      expect(resolveCleanShellLaunchFields({ platform: "win32", shell })).toEqual({
        command: "powershell.exe",
        args: ["-NoLogo", "-NoProfile"],
      });
    }
  });
});

describe("piSdkToolPolicyForPermissionMode", () => {
  it("keeps plan mode read-only and states it, rather than leaving it inferred", () => {
    const plan = piSdkToolPolicyForPermissionMode("plan", "linux");
    // The shells come along; a read-only worker runs only commands that read.
    expect(plan.tools).toEqual(["read", "grep", "find", "ls", "bash"]);
    expect(piSdkToolPolicyForPermissionMode("plan", "win32").tools).toEqual(["read", "grep", "find", "ls", "bash", "powershell"]);
    expect(plan.approvalTools).toEqual([]);
    // Chat gates real capabilities (extension loading) on this flag, so it must
    // not be re-derived from the tool list.
    expect(plan.readOnly).toBe(true);
    // An MCP tool can change anything, so plan mode starts no MCP server.
    expect(plan.mcp).toBe("off");
  });

  it("offers the write tools behind an approval card for the ask-first modes", () => {
    for (const mode of ["default", "auto", "config-toml"] as const) {
      const policy = piSdkToolPolicyForPermissionMode(mode, "linux");
      expect(policy.tools).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls"]);
      expect(policy.approvalTools).toEqual(["bash", "edit", "write"]);
      expect(policy.readOnly).toBe(false);
      expect(policy.mcp).toBe("ask");
    }
    // On Windows the shell is PowerShell too, behind the same card as bash.
    const windows = piSdkToolPolicyForPermissionMode("default", "win32");
    expect(windows.tools).toContain("powershell");
    expect(windows.approvalTools).toEqual(["bash", "powershell", "edit", "write"]);
  });

  it("pre-approves the modes the user already widened, and never gates a tool it withholds", () => {
    expect(piSdkToolPolicyForPermissionMode("full-auto", "linux")).toMatchObject({ approvalTools: [], readOnly: false, mcp: "allow" });
    expect(piSdkToolPolicyForPermissionMode("edit", "linux")).toMatchObject({
      tools: ["read", "edit", "write", "grep", "find", "ls"],
      approvalTools: [],
      // Edit mode allows edits, but an MCP call can do anything, so it asks.
      mcp: "ask",
    });
    for (const mode of ["default", "auto", "config-toml", "edit", "plan", "full-auto"] as const) {
      const policy = piSdkToolPolicyForPermissionMode(mode, "win32");
      expect(policy.approvalTools.every((tool) => policy.tools.includes(tool))).toBe(true);
    }
  });

  it("lets a Pi terminal defer to Pi's own settings, which the picker already offers", () => {
    // The picker lists config-toml for Pi, so rejecting it here made a listed
    // mode fail the launch.
    expect(() => validateLaunchProfilePermissionMode("pi", "config-toml")).not.toThrow();
    expect(piToolFlags("config-toml")).toEqual([]);
    expect(piToolFlags("full-auto")).toEqual(["--tools", "read,bash,edit,write,grep,find,ls"]);
    // A read-only terminal turns MCP off too: Pi keeps MCP tools through a
    // `--tools` allowlist that names none of them.
    expect(piToolFlags("plan")).toEqual(["--tools", "read,grep,find,ls", "--no-mcp"]);
    // Pi has no equivalent of Claude's auto, so that one still fails loudly.
    expect(() => validateLaunchProfilePermissionMode("pi", "auto")).toThrow(/not supported for Pi/u);
  });

  it("marks exactly the modes that may load extensions, since extension tools cannot be gated", () => {
    // Chat loads Pi extensions only where the mode grants its tools outright.
    // A read-only or ask-first mode makes a promise an ungated extension tool
    // would break, so those must stay identifiable from the policy alone.
    const grantsOutright = (mode: Parameters<typeof piSdkToolPolicyForPermissionMode>[0]) => {
      const policy = piSdkToolPolicyForPermissionMode(mode);
      return !policy.readOnly && policy.approvalTools.length === 0;
    };
    expect(grantsOutright("edit")).toBe(true);
    expect(grantsOutright("full-auto")).toBe(true);
    expect(grantsOutright("plan")).toBe(false);
    for (const mode of ["default", "auto", "config-toml"] as const) {
      expect(grantsOutright(mode)).toBe(false);
    }
  });

  it("leaves the tracked-terminal mapping stricter, because a CLI has no approval gate", () => {
    expect(piToolsForPermissionMode("default")).toEqual(["read", "grep", "find", "ls"]);
    expect(piSdkToolPolicyForPermissionMode("default", "linux").tools).toContain("bash");
  });
});

describe("tracked CLI activity guidance", () => {
  it.each(["codex", "opencode"] as const)(
    "offers activity reporting for %s outside Plan mode",
    (provider) => {
      const guidance = buildTrackedCliSessionActivityGuidance({ provider, permissionMode: "default" });
      expect(guidance).toContain('"$DAEX_CLI_PATH" chat activity testing');
      expect(guidance).toContain("planning, exploring, implementing, testing, debugging, reviewing, shipping, monitoring");
      expect(guidance).toContain("DAEX_ACTIVITY_SESSION_ID");
      expect(guidance).toContain("tracked terminal row");
      expect(buildTrackedCliSessionActivityGuidance({ provider, permissionMode: "plan" })).toBeNull();
    },
  );

  it("omits activity reporting when the runtime has no RPC endpoint", () => {
    expect(buildTrackedCliSessionActivityGuidance({
      provider: "codex",
      permissionMode: "default",
      sessionActivityReportingEnabled: false,
    })).toBeNull();
    const launch = buildTrackedCliLaunchCommand({
      provider: "codex",
      permissionMode: "default",
      sessionActivityReportingEnabled: false,
    });
    expect(JSON.stringify(launch)).not.toContain("chat activity testing");
  });

  it("requires a write-capable Droid mode and Pi full-auto Bash", () => {
    expect(buildTrackedCliSessionActivityGuidance({
      provider: "droid",
      permissionMode: "default",
      droidPermissionMode: "agi",
    })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({
      provider: "droid",
      permissionMode: "default",
      droidPermissionMode: "auto-medium",
    })).not.toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "pi", permissionMode: "default" })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "pi", permissionMode: "full-auto" })).not.toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "pi", permissionMode: "edit" })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "pi", permissionMode: "config-toml" })).toBeNull();
  });

  it("omits external permission configs and unverified CLI guidance paths", () => {
    expect(buildTrackedCliSessionActivityGuidance({ provider: "codex", permissionMode: "config-toml" })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "opencode", permissionMode: "config-toml" })).toBeNull();
    for (const provider of ["qwen", "kimi", "grok", "copilot"] as const) {
      expect(buildTrackedCliSessionActivityGuidance({ provider, permissionMode: "default" })).toBeNull();
    }
  });

  it("provides shell-specific tracked CLI guidance on Windows", () => {
    const guidance = withProcessPlatform("win32", () => buildTrackedCliSessionActivityGuidance({
      provider: "codex",
      permissionMode: "default",
    }));
    expect(guidance).toContain('In PowerShell, report activity with `& "$env:DAEX_CLI_PATH" chat activity testing`');
    expect(guidance).toContain('In cmd.exe, use `"%DAEX_CLI_PATH%" chat activity testing`');
    expect(guidance).toContain("In Git Bash, use `powershell.exe -NoProfile -Command '& \"$env:DAEX_CLI_PATH\" chat activity testing'`");
    expect(guidance).toContain("if none matches, leave activity unchanged");
  });

  it("omits guidance when Claude fallback or a blank Cursor launch cannot preserve it", () => {
    expect(buildTrackedCliSessionActivityGuidance({ provider: "claude", permissionMode: "default" })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({ provider: "cursor", permissionMode: "default" })).toBeNull();
    expect(buildTrackedCliSessionActivityGuidance({
      provider: "cursor",
      permissionMode: "default",
      hasInitialPrompt: true,
    })).not.toBeNull();
  });

  it("adds guidance through each verified CLI prompt channel and omits it in Plan", () => {
    const claude = buildTrackedCliLaunchCommand({ provider: "claude", permissionMode: "default" });
    expect(claude.args.join("\n")).not.toContain("chat activity testing");

    // Codex: Codex's own developer instructions, not a first prompt.
    const codex = buildTrackedCliLaunchCommand({ provider: "codex", permissionMode: "default" });
    expect(codex.initialInput).toBeUndefined();
    expect(codex.args.join("\n")).toContain('\\"$DAEX_CLI_PATH\\" chat activity testing');
    const codexPlan = buildTrackedCliLaunchCommand({ provider: "codex", permissionMode: "plan" });
    expect(codexPlan.args.join("\n")).not.toContain("chat activity testing");

    const pi = buildTrackedCliLaunchCommand({ provider: "pi", permissionMode: "default" });
    expect(pi.args.join("\n")).not.toContain("chat activity testing");
    const piFullAuto = buildTrackedCliLaunchCommand({ provider: "pi", permissionMode: "full-auto" });
    expect(piFullAuto.args.join("\n")).toContain('"$DAEX_CLI_PATH" chat activity testing');
    const piEdit = buildTrackedCliLaunchCommand({ provider: "pi", permissionMode: "edit" });
    expect(piEdit.args.join("\n")).not.toContain("chat activity testing");

    const cursorBlank = buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "default" });
    expect(cursorBlank.initialInput).toBeUndefined();
    const cursorKickoff = buildTrackedCliLaunchCommand({
      provider: "cursor",
      permissionMode: "default",
      initialPrompt: "Fix the bug",
    });
    expect(cursorKickoff.initialInput).toContain("DAEX_ACTIVITY_SESSION_ID");
  });
});

describe("buildTrackedCliStartupCommand", () => {
  it("preserves Pi's native max thinking level", () => {
    expect(piThinkingFlags("max")).toEqual(["--thinking", "max"]);
    expect(piThinkingFlags("ultracode")).toEqual(["--thinking", "xhigh"]);
  });

  it("gives the Pi chat worker only a level Pi accepts", () => {
    // The worker rejects anything else, so an effort carried over from another
    // provider failed every launch.
    expect(piThinkingLevel("HIGH")).toBe("high");
    expect(piThinkingLevel("ultracode")).toBe("xhigh");
    expect(piThinkingLevel("ultra")).toBe("xhigh");
    expect(piThinkingLevel("none")).toBeNull();
    expect(piThinkingLevel("default")).toBeNull();
    expect(piThinkingLevel(null)).toBeNull();
  });

  it("maps onto the one Pi thinking-level list the worker protocol checks", () => {
    expect(PI_SDK_THINKING_LEVELS).toBe(PI_THINKING_LEVELS);
    for (const level of PI_THINKING_LEVELS) expect(piThinkingLevel(level)).toBe(level);
  });

  describe("claude provider", () => {
    it("adds --dangerously-skip-permissions for full-auto", () => {
      const command = buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "full-auto" });
      expect(command).toContain("--dangerously-skip-permissions");
      expect(command).not.toContain("--append-system-prompt");
    });

    it("adds --permission-mode acceptEdits for edit", () => {
      const command = buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "edit" });
      expect(command).toContain("--permission-mode acceptEdits");
      expect(command).not.toContain("--append-system-prompt");
    });

    it("adds --permission-mode default for default", () => {
      const command = buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "default" });
      expect(command).toContain("--permission-mode default");
      expect(command).not.toContain("--append-system-prompt");
    });

    it("adds --permission-mode auto for Claude auto", () => {
      const command = buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "auto" });
      expect(command).toContain("--permission-mode auto");
      expect(command).not.toContain("--append-system-prompt");
    });

    it("adds --permission-mode plan for plan (else branch)", () => {
      const command = buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "plan" });
      expect(command).toContain("--permission-mode plan");
      expect(command).not.toContain("--append-system-prompt");
    });

    it("rejects config-toml before building unsupported Claude commands", () => {
      expect(() => buildTrackedCliStartupCommand({ provider: "claude", permissionMode: "config-toml" })).toThrow(
        "config-toml is only supported for Codex",
      );
    });

    it("keeps Claude's system-prompt guidance but omits unverified activity reporting", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
      });
      expect(launch.command).toBe("claude");
      expect(launch.args).toEqual(expect.arrayContaining([
        "--session-id",
        "00000000-0000-0000-0000-000000000001",
        "--append-system-prompt",
        expect.stringContaining(buildAdeCliAgentGuidance()),
        "--permission-mode",
        "default",
      ]));
      expect(launch.startupCommand).not.toContain("--append-system-prompt");
      expect(launch.args).toContain("--append-system-prompt");
      const promptIndex = launch.args.indexOf("--append-system-prompt");
      const prompt = launch.args[promptIndex + 1] ?? "";
      expect(prompt).toContain(buildAdeCliAgentGuidance());
      expect(prompt).not.toContain('"$DAEX_CLI_PATH" chat activity testing');
      expect(launch.env?.[ADE_AGENT_SKILLS_DIRS_ENV]).toContain("agent-skills");
    });

    it("keeps the Claude prompt in argv on POSIX and off the command line on Windows", () => {
      const args = {
        provider: "claude" as const,
        permissionMode: "default" as const,
        initialPrompt: "Ship the %USERPROFILE% fix\nand explain it",
      };

      withProcessPlatform("darwin", () => {
        const launch = buildTrackedCliLaunchCommand(args);
        expect(launch.args).toContain(args.initialPrompt);
        expect(launch.initialInput).toBeUndefined();
      });

      // On Windows a bare `claude` that resolves to a shim is spawned through
      // `cmd.exe /d /s /c "…"`, which expands `%USERPROFILE%`, flattens the
      // newline to a space, and hard-fails past 8191 characters. The ~2KB
      // guidance blob already eats a quarter of that budget.
      withProcessPlatform("win32", () => {
        const launch = buildTrackedCliLaunchCommand(args);
        expect(launch.args).not.toContain(args.initialPrompt);
        expect(launch.startupCommand).not.toContain("Ship the");
        expect(launch.initialInput).toBe(args.initialPrompt);
        expect(launch.initialInputDelayMs).toBe(750);
      });
    });

    it("keeps Claude Code in interactive TUI mode", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
      });
      expect(launch.command).toBe("claude");
      expect(launch.args).not.toContain("--print");
      expect(launch.args).not.toContain("-p");
      expect(launch.args).not.toContain("--output-format");
      expect(launch.args).not.toContain("stream-json");
      expect(launch.startupCommand).not.toContain("--print");
      expect(launch.startupCommand).not.toContain("--output-format");
      expect(launch.startupCommand).not.toContain("stream-json");
    });

    it("forwards a retired Claude Opus 4.8 alias to Opus 5 for fresh launches", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        model: "anthropic/claude-opus-4-8",
      });
      expect(launch.args).toEqual(expect.arrayContaining(["--model", "claude-opus-5"]));
      expect(launch.startupCommand).toContain("--model");
      expect(launch.startupCommand).toContain("claude-opus-5");
    });

    it("launches Claude Opus 5 with its supported effort and fast-mode settings", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        model: "anthropic/claude-opus-5",
        reasoningEffort: "high",
        fastMode: true,
      });

      expect(launch.args).toEqual(expect.arrayContaining([
        "--model",
        "claude-opus-5",
        "--effort",
        "high",
      ]));
      const settingsIndex = launch.args.indexOf("--settings");
      expect(launch.args.slice(settingsIndex, settingsIndex + 2)).toEqual([
        "--settings",
        JSON.stringify({ fastMode: true }),
      ]);
      expect(launch.startupCommand).toContain("--model claude-opus-5");
      expect(launch.startupCommand).toContain("--effort high");
      expect(launch.startupCommand).toContain('--settings "{\\"fastMode\\":true}"');
    });

    it("passes Claude fast mode as per-session settings for fresh launches", () => {
      const fastLaunch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        model: "anthropic/claude-opus-4-8",
        fastMode: true,
      });
      expect(fastLaunch.args).toEqual(expect.arrayContaining([
        "--settings",
        JSON.stringify({ fastMode: true }),
      ]));
      expect(fastLaunch.startupCommand).toContain("fastMode");
      expect(fastLaunch.startupCommand).toContain("true");

      const standardLaunch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        model: "anthropic/claude-opus-4-8",
        fastMode: false,
      });
      expect(standardLaunch.args).toEqual(expect.arrayContaining([
        "--settings",
        JSON.stringify({ fastMode: false }),
      ]));
      expect(standardLaunch.startupCommand).toContain("fastMode");
      expect(standardLaunch.startupCommand).toContain("false");
    });

    it("translates Claude ultracode to xhigh effort plus per-session settings", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "claude",
        permissionMode: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        model: "anthropic/claude-fable-5-1",
        reasoningEffort: "ultracode",
        fastMode: true,
      });

      expect(launch.args).toEqual(expect.arrayContaining([
        "--model",
        "claude-fable-5-1",
        "--effort",
        "xhigh",
        "--settings",
        JSON.stringify({ fastMode: true, ultracode: true }),
      ]));
      expect(launch.args).not.toEqual(expect.arrayContaining(["--effort", "ultracode"]));
      expect(launch.startupCommand).toContain("--model claude-fable-5-1");
      expect(launch.startupCommand).toContain("--effort xhigh");
      expect(launch.startupCommand).toContain("ultracode");
    });
  });

  describe("codex provider", () => {
    it("adds the dangerous bypass flag for full-auto", () => {
      const command = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: "full-auto" });
      expect(command).toContain("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox");
      expect(command).not.toContain("control plane for ADE state");
    });

    it("adds supported workspace-write defaults for default", () => {
      const command = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: "default" });
      expect(command).toContain("codex --no-alt-screen --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request");
      expect(command).not.toContain("mcp_servers.linear");
      expect(command).not.toContain("control plane for ADE state");
    });

    it("does not synthesize Codex MCP server config for any permission preset", () => {
      const modes = ["default", "plan", "edit", "full-auto", "config-toml"] as const;
      for (const permissionMode of modes) {
        const launch = buildTrackedCliLaunchCommand({ provider: "codex", permissionMode });
        expect(launch.args.join("\n")).not.toContain("mcp_servers.");
        expect(launch.startupCommand).not.toContain("mcp_servers.");
      }
    });

    it("injects the signed Computer Use MCP client only when main selects it", () => {
      const command = "/Users/test/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient";
      const launch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        codexComputerUse: { command, args: ["mcp"] },
      });
      expect(launch.args).toEqual(expect.arrayContaining([
        "-c",
        `mcp_servers.computer_use.command=${JSON.stringify(command)}`,
        "-c",
        'mcp_servers.computer_use.args=["mcp"]',
        "-c",
        "mcp_servers.computer_use.enabled=true",
      ]));
      expect(launch.startupCommand).toContain("mcp_servers.computer_use.command");
      expect(launch.startupCommand).not.toContain("mcp_servers.computer-use");

      const resumed = buildTrackedCliResumeCommand({
        provider: "codex",
        targetKind: "thread",
        targetId: "thread-cu",
        launch: { permissionMode: "default" },
      }, { codexComputerUse: { command, args: ["mcp"] } });
      expect(resumed).toContain("mcp_servers.computer_use.command");
      expect(resumed).toContain("resume thread-cu");
    });

    it("keeps empty Codex CLI launches at Ready, with the guidance in Codex's developer instructions", () => {
      const launch = buildTrackedCliLaunchCommand({ provider: "codex", permissionMode: "default" });

      // Nothing is typed: guidance as a first prompt ran a turn on its own.
      expect(launch.initialInput).toBeUndefined();
      const instructions = launch.args[launch.args.findIndex((arg) => arg.startsWith("developer_instructions=")) ];
      expect(launch.args[launch.args.indexOf(instructions!) - 1]).toBe("-c");
      expect(JSON.parse(instructions!.slice("developer_instructions=".length))).toContain("DAEX session guidance");
      // The shell fallback's line leaves the long value off, as Claude's does.
      expect(launch.startupCommand).not.toContain("developer_instructions");
    });

    it("passes no extra flags for config-toml", () => {
      const command = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: "config-toml" });
      expect(command).toContain("codex --no-alt-screen");
      expect(command).not.toContain("--full-auto");
      expect(command).not.toContain("mcp_servers.linear");
      expect(command).not.toContain("control plane for ADE state");
    });

    it("adds on-request approval and workspace-write sandbox for edit", () => {
      const command = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: "edit" });
      expect(command).toContain("codex --no-alt-screen --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request");
      expect(command).not.toContain("control plane for ADE state");
    });

    it("adds on-request approval and read-only sandbox for plan", () => {
      const command = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: "plan" });
      expect(command).toContain("codex --no-alt-screen --sandbox read-only --ask-for-approval on-request");
      expect(command).not.toContain("control plane for ADE state");
    });

    it("uses the selected lane worktree to seed skill roots", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        initialPrompt: "Check this lane.",
        laneWorktreePath: "/repo/.ade/worktrees/chat-lane",
      });

      const guidance = launch.args.join("\n");
      expect(guidance).toContain("/repo/.ade/worktrees/chat-lane/.claude/skills");
      expect(guidance).toContain("/repo/.ade/worktrees/chat-lane/.agents/skills");
      expect(guidance).toContain("/repo/.ade/worktrees/chat-lane/apps/desktop/resources/agent-skills");
      expect(launch.initialInput).toBe("Check this lane.");
      expect(launch.startupCommand).not.toContain("/repo/.ade/worktrees/chat-lane/.claude/skills");
      expect(launch.env?.[ADE_AGENT_SKILLS_DIRS_ENV]?.startsWith(
        "/repo/.ade/worktrees/chat-lane/.cursor/skills",
      )).toBe(true);
    });

    it("submits the first user prompt without dropping ADE guidance, model, or reasoning effort", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "plan",
        model: "gpt-5.4",
        reasoningEffort: "medium",
        initialPrompt: "Fix the failing Work tests.",
      });
      expect(launch.args).toEqual(expect.arrayContaining([
        "--model",
        "gpt-5.4",
        "-c",
        "model_reasoning_effort=\"medium\"",
      ]));
      // The guidance is Codex's developer instructions; the first message is the person's alone.
      expect(launch.args.join("\n")).toContain("DAEX session guidance");
      expect(launch.initialInput).toBe("Fix the failing Work tests.");
      expect(launch.startupCommand).toContain("model_reasoning_effort");
      expect(launch.startupCommand).not.toContain("Fix the failing Work tests.");
    });

    it("derives initial metadata from the user task inside ADE guidance", () => {
      const meta = deriveTrackedCliInitialInputSessionMeta({
        provider: "codex",
        title: "Codex",
        initialInput: [
          "ADE session guidance. Treat this as operating guidance for the CLI session.",
          "Start working on that user prompt immediately.",
          "",
          "User prompt:",
          "You are working in ADE lane:",
          "/repo/.ade/worktrees/context-iphone-17-simulator",
          "",
          "Edits and mutating commands must stay inside that worktree.",
          "",
          "The user is debugging the ADE iOS Work chat scroll/layout bugs.",
        ].join("\n"),
      });

      expect(meta.goal).toBe("The user is debugging the ADE iOS Work chat scroll/layout bugs.");
      expect(meta.title).toBe("The user is debugging the ADE iOS Work chat scroll/layout bugs");
      expect(meta.promptTitle).toBe("The user is debugging the ADE iOS Work chat scroll/layout bugs");
    });

    it("derives metadata from ADE lane guidance without a blank separator", () => {
      const meta = deriveTrackedCliInitialInputSessionMeta({
        provider: "codex",
        title: "Codex",
        initialInput: [
          "You are working in ADE lane:",
          "/repo/.ade/worktrees/context-iphone-17-simulator",
          "Redesign the ADE mobile project hub.",
        ].join("\n"),
      });

      expect(meta.goal).toBe("Redesign the ADE mobile project hub.");
      expect(meta.title).toBe("Redesign the ADE mobile project hub");
      expect(meta.promptTitle).toBe("Redesign the ADE mobile project hub");
    });

    it("does not unwrap ordinary prompts that mention ADE guidance text", () => {
      const meta = deriveTrackedCliInitialInputSessionMeta({
        provider: "codex",
        title: "Codex",
        initialInput: "Explain why docs say Start working on that user prompt immediately.",
      });

      expect(meta.goal).toBe("Explain why docs say Start working on that user prompt immediately.");
      expect(meta.title).toBe("Explain why docs say Start working on that user prompt immediately");
      expect(meta.promptTitle).toBe("Explain why docs say Start working on that user prompt immediately");
    });

    it("passes explicit Codex service tier overrides for fast mode", () => {
      const fastLaunch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        fastMode: true,
      });
      expect(fastLaunch.args).toEqual(expect.arrayContaining([
        "-c",
        "service_tier=\"fast\"",
        "-c",
        "features.fast_mode=true",
      ]));
      expect(fastLaunch.startupCommand).toContain("service_tier");
      expect(fastLaunch.startupCommand).toContain("features.fast_mode");

      const defaultLaunch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        fastMode: false,
      });
      expect(defaultLaunch.args).toEqual(expect.arrayContaining([
        "-c",
        "service_tier=\"default\"",
      ]));
      expect(defaultLaunch.args).not.toContain("features.fast_mode=true");

      const inheritedLaunch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
      });
      expect(inheritedLaunch.args.join("\n")).not.toContain("service_tier");

      // Ultrafast is Fast's tier: it asks for that tier while Fast is on and
      // means nothing while Fast is off.
      const ultrafastLaunch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        fastMode: true,
        fastTier: "ultrafast",
      });
      expect(ultrafastLaunch.args).toEqual(expect.arrayContaining(["-c", "service_tier=\"ultrafast\""]));
      expect(ultrafastLaunch.args).toContain("features.fast_mode=true");
      expect(ultrafastLaunch.args).not.toContain("service_tier=\"fast\"");
      const tierWithoutFast = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        fastMode: false,
        fastTier: "ultrafast",
      });
      expect(tierWithoutFast.args).toContain("service_tier=\"default\"");
      expect(tierWithoutFast.args.join("\n")).not.toContain("ultrafast");
    });

    it("keeps legacy Codex migration-prompt models on the argv prompt path", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "codex",
        permissionMode: "default",
        model: "gpt-5.3-codex",
        initialPrompt: "Use the legacy model.",
      });
      expect(launch.args.at(-1)).toContain("Use the legacy model.");
      expect(launch.initialInput).toBeUndefined();
    });
  });

  describe("additional CLI providers", () => {
    it.each([
      ["droid", "droid/vendor/model", "vendor/model"],
      ["opencode", "opencode/vendor/model", "vendor/model"],
      ["qwen", "qwen/vendor/model", "vendor/model"],
      ["kimi", "moonshot/vendor/model", "vendor/model"],
      ["grok", "xai/vendor/model", "vendor/model"],
      ["copilot", "github-copilot/vendor/model", "vendor/model"],
      ["pi", "pi/default/vendor/model", "vendor/model"],
    ] as const)("passes a %s preset model through its provider normalizer", (provider, model, expected) => {
      const launch = buildTrackedCliLaunchCommand({
        provider,
        permissionMode: "default",
        model,
        preset: { passthroughModelId: true },
      });

      expect(`${launch.args.join("\n")}\n${launch.startupCommand}`).toContain(expected);
    });

    it("launches Cursor with initial prompts submitted through PTY input", () => {
      const launch = buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "plan", model: "cursor-fast", initialPrompt: "Review this lane." });
      expect(launch.command).toBe("cursor-agent");
      expect(launch.args).toEqual(["--mode", "plan", "--model", "cursor-fast"]);
      expect(launch.startupCommand).toContain("cursor-agent --mode plan --model cursor-fast");
      expect(launch.startupCommand).not.toContain("Review this lane.");
      expect(launch.startupCommand).not.toContain("DAEX session guidance");
      expect(launch.startupCommand).not.toContain("cursor-agent create-chat");
      expect(launch.startupCommand).not.toContain("--resume");
      expect(launch.initialInput).toContain("DAEX session guidance");
      expect(launch.initialInput).toContain("Review this lane.");
      expect(launch.initialInputDelayMs).toBe(750);
      expect(launch.env?.[ADE_AGENT_SKILLS_DIRS_ENV]).toContain("agent-skills");
    });

    it("keeps empty Cursor launches idle instead of submitting ADE guidance as work", () => {
      const launch = buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "default", model: "cursor-fast" });
      expect(launch.command).toBe("cursor-agent");
      expect(launch.args).toEqual(["--model", "cursor-fast"]);
      expect(launch.startupCommand).toBe("cursor-agent --model cursor-fast");
      expect(launch.initialInput).toBeUndefined();
      expect(launch.initialInputDelayMs).toBeUndefined();
    });

    it("launches Cursor edit and Ask through Cursor --mode ask", () => {
      const launch = buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "edit", model: "cursor-fast" });
      expect(launch.command).toBe("cursor-agent");
      expect(launch.args).toEqual(["--mode", "ask", "--model", "cursor-fast"]);
      expect(launch.startupCommand).toBe("cursor-agent --mode ask --model cursor-fast");
    });

    it("rejects Cursor permissionMode auto rather than passing --mode auto", () => {
      expect(() => validateLaunchProfilePermissionMode("cursor", "auto")).toThrow(
        /permissionMode auto is only supported for Claude/u,
      );
      expect(() => buildTrackedCliLaunchCommand({
        provider: "cursor",
        permissionMode: "auto",
        model: "cursor-fast",
      })).toThrow(/permissionMode auto is only supported for Claude/u);
    });

    it("normalizes Cursor registry model ids and forces full-auto interactive workspaces", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "cursor",
        permissionMode: "full-auto",
        model: "cursor/composer-2.5",
        initialPrompt: "Review this lane.",
      });

      expect(launch.startupCommand).toContain("cursor-agent --force --sandbox disabled --approve-mcps --model composer-2.5");
      expect(launch.startupCommand).not.toContain("--trust");
      expect(launch.startupCommand).not.toContain("--model cursor/composer-2.5");
      expect(launch.args).toEqual(expect.arrayContaining(["--force", "--model", "composer-2.5"]));
      expect(launch.args).not.toContain("--trust");
      expect(launch.args).not.toContain(expect.stringContaining("Review this lane."));
      expect(launch.initialInput).toContain("Review this lane.");
    });

    it("keeps Cursor launch direct on Windows", () => {
      withProcessPlatform("win32", () => {
        const launch = buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "plan", model: "cursor-fast", initialPrompt: "Review this lane." });
        expect(launch.command).toBe("cursor-agent");
        expect(launch.args).toEqual(["--mode", "plan", "--model", "cursor-fast"]);
        expect(launch.initialInput).toContain("Review this lane.");
        expect(launch.initialInputDelayMs).toBe(750);
      });
    });

    // `--continue` means "the most recent session for this directory". Since
    // chat and the tracked CLI share one native Pi store, that could be another
    // terminal's session or an ADE chat's — terminals were silently reopening
    // days-old transcripts. With no captured id, start fresh instead.
    it("resumes Pi only by captured session id, never by --continue", () => {
      const withId = buildTrackedCliResumeLaunchCommand({
        provider: "pi",
        targetKind: "session",
        targetId: "019fecac-13b8-7a10-9f24-c9f3afa33120",
        launch: { permissionMode: "full-auto", model: "pi/xai/grok-4.5" },
      });
      expect(withId.args).toContain("--session");
      expect(withId.args).toContain("019fecac-13b8-7a10-9f24-c9f3afa33120");
      expect(withId.args).not.toContain("--continue");

      const withoutId = buildTrackedCliResumeLaunchCommand({
        provider: "pi",
        targetKind: "session",
        targetId: null,
        launch: { permissionMode: "full-auto", model: "pi/xai/grok-4.5" },
      });
      expect(withoutId.args).not.toContain("--continue");
      expect(withoutId.args).not.toContain("--session");
    });

    it("launches Pi with safe model/thinking argv, ADE guidance, and skill environment", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "pi",
        permissionMode: "full-auto",
        model: "pi/openai/gpt-5.4",
        reasoningEffort: "high",
        initialPrompt: "Run the Pi path.",
      });
      expect(launch).toMatchObject({
        command: "pi",
        initialInputDelayMs: 750,
      });
      expect(launch.args).toEqual(expect.arrayContaining([
        "--model", "openai/gpt-5.4", "--thinking", "high", "--append-system-prompt",
      ]));
      expect(launch.args.join("\n")).toContain(buildAdeCliAgentGuidance());
      expect(launch.startupCommand).toBe("pi --model \"openai/gpt-5.4\" --thinking high --tools read,bash,edit,write,grep,find,ls --tui-mode regular");
      expect(launch.initialInput).toBe("Run the Pi path.");
      expect(launch.args.join("\n")).toContain("DAEX permission policy for this Pi session: full-auto");
      expect(launch.initialInput).not.toContain("--dangerously");
      expect(launch.args).not.toEqual(expect.arrayContaining(["--permission-mode", "full-auto"]));
      expect(launch.env?.[ADE_AGENT_SKILLS_DIRS_ENV]).toContain("agent-skills");
    });

    it("keeps Pi launches direct on Windows and preserves encoded model ids", () => {
      expect(resolvePiCliModelForLaunch(`pi/openrouter/${encodeURIComponent("org/model")}`)).toBe("openrouter/org%2Fmodel");
      withProcessPlatform("win32", () => {
        const launch = buildTrackedCliLaunchCommand({
          provider: "pi",
          permissionMode: "plan",
          model: `pi/openrouter/${encodeURIComponent("org/model")}`,
          reasoningEffort: "medium",
          initialPrompt: "Continue in C:\\Program Files\\ADE's $lane %TEMP% & café",
        });
        expect(launch.command).toBe("pi");
        expect(launch.args.slice(0, 4)).toEqual(["--model", "openrouter/org%2Fmodel", "--thinking", "medium"]);
        expect(launch.args).toContain("--append-system-prompt");
        expect(launch.startupCommand).not.toContain("C:\\Program Files");
        expect(launch.initialInput).toContain("C:\\Program Files\\ADE's $lane %TEMP% & café");
      });
    });

    it("launches Droid as an interactive CLI with model, reasoning, autonomy, guidance, and prompt", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "droid",
        permissionMode: "edit",
        model: "droid/claude-sonnet-5",
        reasoningEffort: "high",
        initialPrompt: "Run the Droid path.",
      });
      expect(launch.command).toBe("/bin/bash");
      expect(launch.args).toEqual(["-lc", launch.startupCommand]);
      expect(launch.startupCommand).toContain("droid --settings \"$ADE_DROID_SETTINGS\"");
      expect(launch.startupCommand).toContain("Run the Droid path.");
      expect(launch.startupCommand).toContain("DAEX session guidance");
      expect(launch.startupCommand).toContain("\\\"model\\\":\\\"claude-sonnet-5\\\"");
      expect(launch.startupCommand).toContain("\\\"reasoningEffort\\\":\\\"high\\\"");
      expect(launch.startupCommand).toContain("\\\"autonomyLevel\\\":\\\"low\\\"");
      expect(launch.env?.[ADE_AGENT_SKILLS_DIRS_ENV]).toContain("agent-skills");
      // POSIX carries the prompt in argv, where it round-trips intact.
      expect(launch.initialInput).toBeUndefined();
    });

    it("uses an explicit Droid native autonomy tier instead of the generic permission fallback", () => {
      const launch = buildTrackedCliLaunchCommand({
        provider: "droid",
        permissionMode: "default",
        droidPermissionMode: "agi",
      });

      expect(launch.startupCommand).toContain('\\\"interactionMode\\\":\\\"agi\\\"');
      expect(launch.startupCommand).toContain('\\\"autonomyLevel\\\":\\\"off\\\"');
      expect(launch.startupCommand).not.toContain('\\\"autonomyLevel\\\":\\\"medium\\\"');
    });

    it("launches Droid through PowerShell on Windows with the prompt off the command line", () => {
      withProcessPlatform("win32", () => {
        const launch = buildTrackedCliLaunchCommand({
          provider: "droid",
          permissionMode: "edit",
          model: "droid/claude-sonnet-5",
          reasoningEffort: "high",
          initialPrompt: "Run the Droid path.",
        });
        expect(launch.command).toBe("powershell.exe");
        expect(launch.args).toEqual(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", launch.startupCommand]);
        expect(launch.startupCommand).toContain("$env:ADE_DROID_SETTINGS");
        expect(launch.startupCommand).toContain(
          "[System.IO.File]::WriteAllText($env:ADE_DROID_SETTINGS",
        );
        expect(launch.startupCommand).toContain(
          "[System.Text.UTF8Encoding]::new($false)",
        );
        expect(launch.startupCommand).not.toContain("Set-Content");
        expect(launch.startupCommand).toContain("& 'droid' '--settings' $env:ADE_DROID_SETTINGS");
        expect(launch.startupCommand).toContain("\"model\":\"claude-sonnet-5\"");
        // `& 'droid' … '<multi-line>'` reaches a droid.cmd shim truncated at the
        // first newline, and the ADE preamble is always multi-line, so the whole
        // prompt used to be lost. It rides the PTY instead now.
        expect(launch.startupCommand).not.toContain("Run the Droid path.");
        expect(launch.initialInput).toBe("Run the Droid path.");
        expect(launch.initialInputDelayMs).toBe(750);
        // DAEX's guidance is Droid's system prompt, from a temp file the line
        // writes from one base64 line (no newline a typed fallback could submit).
        expect(launch.startupCommand).toContain("'--append-system-prompt-file' $env:ADE_DROID_GUIDANCE");
        const encoded = /FromBase64String\('([^']+)'\)/.exec(launch.startupCommand)?.[1] ?? "";
        expect(Buffer.from(encoded, "base64").toString("utf8")).toContain("DAEX session guidance");
        expect(launch.startupCommand).not.toContain("\n");
      });
    });

    it("rejects config-toml for providers that do not support it", () => {
      expect(() => buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "config-toml" })).toThrow(
        "config-toml is only supported for Codex and OpenCode",
      );
      expect(() => buildTrackedCliLaunchCommand({ provider: "droid", permissionMode: "config-toml" })).toThrow(
        "config-toml is only supported for Codex and OpenCode",
      );
    });

    it("rejects auto for non-Claude CLI providers", () => {
      expect(() => buildTrackedCliLaunchCommand({ provider: "codex", permissionMode: "auto" })).toThrow(
        "auto is only supported for Claude",
      );
      expect(() => buildTrackedCliLaunchCommand({ provider: "cursor", permissionMode: "auto" })).toThrow(
        "auto is only supported for Claude",
      );
      expect(() => buildTrackedCliLaunchCommand({ provider: "droid", permissionMode: "auto" })).toThrow(
        "auto is only supported for Claude",
      );
    });
  });

  it("covers supported AgentChatPermissionMode values for each provider", () => {
    const modes = ["default", "auto", "plan", "edit", "full-auto", "config-toml"] as const satisfies readonly AgentChatPermissionMode[];
    for (const mode of modes) {
      if (mode === "auto") {
        expect(buildTrackedCliStartupCommand({ provider: "claude", permissionMode: mode }).length).toBeGreaterThan(0);
        continue;
      }
      const codex = buildTrackedCliStartupCommand({ provider: "codex", permissionMode: mode });
      expect(codex.length).toBeGreaterThan(0);
      if (mode !== "config-toml") {
        expect(buildTrackedCliStartupCommand({ provider: "claude", permissionMode: mode }).length).toBeGreaterThan(0);
        expect(buildTrackedCliStartupCommand({ provider: "cursor", permissionMode: mode }).length).toBeGreaterThan(0);
        expect(buildTrackedCliStartupCommand({ provider: "droid", permissionMode: mode }).length).toBeGreaterThan(0);
      }
      expect(buildTrackedCliStartupCommand({ provider: "opencode", permissionMode: mode }).length).toBeGreaterThan(0);
    }
  });
});

describe("tracked CLI resume helpers", () => {
  it("keeps the prompt out of the Windows Droid resume command line", () => {
    const prompt = "Continue in C:\\Program Files\\ADE's $lane %TEMP% & café\nsecond line";
    const launch = buildTrackedCliResumeLaunchCommand({
      provider: "droid",
      targetKind: "session",
      targetId: "droid-session-1",
      launch: { permissionMode: "edit", model: "droid/claude-sonnet-5" },
    }, { prompt }, { platform: "win32" });

    expect(launch.command).toBe("powershell.exe");
    expect(launch.args.slice(0, 5)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
    ]);
    // Quoting was never the problem: PowerShell hands argv to a droid.cmd shim
    // that truncates the value at the first newline and expands %TEMP% on the
    // way through. The resume path re-sends the text over the PTY instead.
    expect(launch.startupCommand).not.toContain("Continue in");
    expect(launch.startupCommand).not.toContain("%TEMP%");
    expect(launch.initialInput).toBe(prompt);
    expect(launch.startupCommand).toContain("& 'droid' '--settings' $env:ADE_DROID_SETTINGS '--resume' 'droid-session-1'");
    expect(launch.startupCommand).toContain("[System.Text.UTF8Encoding]::new($false)");
    expect(launch.startupCommand).not.toContain("Set-Content");
    expect(launch.startupCommand).not.toContain("$(mktemp");
    expect(launch.startupCommand).not.toContain("ADE_DROID_SETTINGS=\"");
  });

  it("keeps Pi resume launches direct while moving the prompt off Windows argv", () => {
    const prompt = "Continue in C:\\Program Files\\ADE's $lane %TEMP% & café";
    const launch = buildTrackedCliResumeLaunchCommand({
      provider: "pi",
      targetKind: "session",
      targetId: "pi-session-1",
      launch: { permissionMode: "plan", model: "pi/openai/gpt-5.4", reasoningEffort: "medium" },
    }, { prompt }, { platform: "win32" });

    expect(launch.command).toBe("pi");
    expect(launch.args).toEqual([
      "--model", "openai/gpt-5.4",
      "--thinking", "medium",
      "--tools", "read,grep,find,ls", "--no-mcp",
      "--tui-mode", "regular",
      "--session", "pi-session-1",
    ]);
    expect(launch.initialInput).toBe(prompt);
    expect(launch.initialInputDelayMs).toBe(750);
    expect(launch.startupCommand).toContain("pi --model \"openai/gpt-5.4\" --thinking medium --tools read,grep,find,ls --no-mcp --tui-mode regular --session pi-session-1");
    expect(launch.startupCommand).not.toContain("Continue in");
    expect(launch.startupCommand).not.toContain("%TEMP%");
    expect(launch.startupCommand).not.toContain("powershell");
    expect(launch.startupCommand).not.toContain("-lc");
  });

  it("keeps the Pi resume prompt in argv on POSIX", () => {
    const prompt = "Continue in /repo's $lane\nsecond line";
    const launch = buildTrackedCliResumeLaunchCommand({
      provider: "pi",
      targetKind: "session",
      targetId: "pi-session-1",
      launch: { permissionMode: "plan", model: "pi/openai/gpt-5.4", reasoningEffort: "medium" },
    }, { prompt }, { platform: "darwin" });

    expect(launch.args.at(-1)).toBe(prompt);
    expect(launch.initialInput).toBeUndefined();
    expect(launch.initialInputDelayMs).toBeUndefined();
  });

  it("keeps the POSIX Droid resume prompt in argv", () => {
    const prompt = "Continue in /repo's $lane\nsecond line";
    const launch = buildTrackedCliResumeLaunchCommand({
      provider: "droid",
      targetKind: "session",
      targetId: "droid-session-1",
      launch: { permissionMode: "edit", model: "droid/claude-sonnet-5" },
    }, { prompt }, { platform: "darwin" });

    expect(launch.command).toBe("/bin/bash");
    expect(launch.startupCommand).toContain("Continue in /repo");
    expect(launch.startupCommand).toContain("second line");
    expect(launch.initialInput).toBeUndefined();
  });

  it("rebuilds permission-aware resume commands from metadata", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default" },
    })).toBe("claude --permission-mode default --resume claude-session-1");

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit" },
    })).toBe("codex --no-alt-screen --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-99");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "chat-99",
      launch: { permissionMode: "edit" },
    })).toBe("cursor-agent --mode ask --resume chat-99");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "chat-99",
      launch: { permissionMode: "full-auto" },
    })).toBe("cursor-agent --force --sandbox disabled --approve-mcps --resume chat-99");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "chat-99",
      launch: { permissionMode: "default", model: "cursor/composer-2.5" },
    })).toBe("cursor-agent --model composer-2.5 --resume chat-99");

    expect(buildTrackedCliResumeCommand({
      provider: "pi",
      targetKind: "session",
      targetId: "pi-session-1",
      launch: { permissionMode: "full-auto", model: "pi/anthropic/claude-sonnet-5", reasoningEffort: "high" },
    })).toBe("pi --model \"anthropic/claude-sonnet-5\" --thinking high --tools read,bash,edit,write,grep,find,ls --tui-mode regular --session pi-session-1");
  });

  it("preserves Codex native approval and sandbox pairs without escalating access", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-danger-on-request",
      launch: {
        permissionMode: "full-auto",
        codexApprovalPolicy: "on-request",
        codexSandbox: "danger-full-access",
        codexConfigSource: "flags",
      },
    })).toBe(
      "codex --no-alt-screen --sandbox danger-full-access --ask-for-approval on-request resume thread-danger-on-request",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-workspace-on-request",
      launch: {
        codexApprovalPolicy: "on-request",
        codexSandbox: "workspace-write",
        codexConfigSource: "flags",
      },
    })).toBe(
      "codex --no-alt-screen --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-workspace-on-request",
    );
  });

  it("adds provider model overrides to resumable CLI commands", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default" },
    }, { model: "anthropic/claude-haiku-4-5", reasoningEffort: "low", permissionMode: "auto" })).toBe(
      "claude --permission-mode auto --model claude-haiku-5-5 --effort low --resume claude-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default", model: "anthropic/claude-opus-4-8", fastMode: true },
    })).toBe(
      "claude --permission-mode default --model claude-opus-5 --settings \"{\\\"fastMode\\\":true}\" --resume claude-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default", model: "anthropic/claude-opus-4-8", fastMode: false },
    })).toBe(
      "claude --permission-mode default --model claude-opus-5 --settings \"{\\\"fastMode\\\":false}\" --resume claude-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: {
        permissionMode: "default",
        model: "anthropic/claude-fable-5-1",
        reasoningEffort: "ultracode",
      },
    })).toBe(
      "claude --permission-mode default --model claude-fable-5-1 --effort xhigh --settings \"{\\\"ultracode\\\":true}\" --resume claude-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default", model: "anthropic/claude-opus-4.5" },
    }, { preset: { passthroughModelId: true } })).toBe(
      "claude --permission-mode default --model \"anthropic/claude-opus-4.5\" --resume claude-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "cursor-session-1",
      launch: { permissionMode: "default", model: "cursor/gateway/composer" },
    }, { preset: { passthroughModelId: true } })).toBe(
      "cursor-agent --model \"cursor/gateway/composer\" --resume cursor-session-1",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit" },
    }, { model: "gpt-5.4", reasoningEffort: "high", permissionMode: "plan" })).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"high\\\"\" --sandbox read-only --ask-for-approval on-request resume thread-99",
    );

    const droidResume = buildTrackedCliResumeCommand({
      provider: "droid",
      targetKind: "session",
      targetId: "droid-session-1",
      launch: { permissionMode: "default" },
    }, { model: "droid/gpt-5.4", reasoningEffort: "xhigh", permissionMode: "full-auto" });
    expect(droidResume).toContain("droid --settings \"$ADE_DROID_SETTINGS\" --resume droid-session-1");
    expect(droidResume).toContain("\\\"model\\\":\\\"gpt-5.4\\\"");
    expect(droidResume).toContain("\\\"reasoningEffort\\\":\\\"xhigh\\\"");
    expect(droidResume).toContain("\\\"autonomyLevel\\\":\\\"high\\\"");
  });

  it("adds provider prompt overrides to resumable CLI commands", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "plan" },
    }, { prompt: "fix failing tests" })).toBe(
      "codex --no-alt-screen --sandbox read-only --ask-for-approval on-request resume thread-99 \"fix failing tests\"",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "opencode",
      targetKind: "session",
      targetId: "ses_99",
      launch: { permissionMode: "default" },
    }, { prompt: "continue from here" })).toContain("--session ses_99 --prompt \"continue from here\"");
  });

  it("preserves stored model and reasoning when resuming tracked CLI sessions without overrides", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit", model: "gpt-5.4", reasoningEffort: "medium", fastMode: true },
    })).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"medium\\\"\" -c \"service_tier=\\\"fast\\\"\" -c features.fast_mode=true --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-99",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit", model: "gpt-5.4", reasoningEffort: "medium", fastMode: false },
    })).toContain("-c \"service_tier=\\\"default\\\"\"");

    // A session launched on Ultrafast resumes on it, unless the resume sets
    // Fast itself, which means plain Fast.
    const ultrafastSession = {
      provider: "codex" as const,
      targetKind: "thread" as const,
      targetId: "thread-99",
      launch: { permissionMode: "edit" as const, model: "gpt-5.4", fastMode: true, fastTier: "ultrafast" as const },
    };
    expect(buildTrackedCliResumeCommand(ultrafastSession)).toContain("-c \"service_tier=\\\"ultrafast\\\"\"");
    expect(buildTrackedCliResumeCommand(ultrafastSession, { fastMode: true })).toContain("-c \"service_tier=\\\"fast\\\"\"");

  });

  it("falls back to the provider resume picker when the concrete target is missing", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: null,
      launch: { permissionMode: "default" },
    })).toBe("claude --permission-mode default --resume");

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: null,
      launch: { permissionMode: "full-auto" },
    })).toBe("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: null,
      launch: { permissionMode: "plan" },
    })).toBe("cursor-agent --mode plan");

    expect(buildTrackedCliResumeCommand({
      provider: "droid",
      targetKind: "session",
      targetId: null,
      launch: { permissionMode: "default" },
    })).toContain("droid --settings \"$ADE_DROID_SETTINGS\" --resume");
  });

  it("rejects unsupported resume permission/provider combinations", () => {
    expect(() => buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "config-toml" },
    })).toThrow("config-toml is only supported for Codex");
  });

  it("prefers structured metadata over the legacy resume command string", () => {
    const session = {
      resumeCommand: "codex resume picker",
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: "thread-99",
        launch: { permissionMode: "full-auto" },
      },
    } satisfies Pick<TerminalSessionSummary, "resumeCommand" | "resumeMetadata">;

    expect(resolveTrackedCliResumeCommand(session)).toBe("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume thread-99");
  });

});

describe("provider account (instance) launch env", () => {
  it("exports nothing for the base identity, even when its home is known", () => {
    // Claude Code keys its keychain entry by CLAUDE_CONFIG_DIR whenever the
    // variable is set; exporting the default path logged the CLI out.
    const claude = buildTrackedCliLaunchCommand({
      provider: "claude",
      permissionMode: "full-auto",
      instance: { id: "claude", provider: "claude", configHome: "/home/dev/.claude" },
    });
    expect(claude.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    const codex = buildTrackedCliLaunchCommand({
      provider: "codex",
      permissionMode: "full-auto",
      instance: { id: "codex", provider: "codex", configHome: "/home/dev/.codex" },
    });
    expect(codex.env?.CODEX_HOME).toBeUndefined();
  });

  it("points a fresh Claude launch at the account's config home", () => {
    const launch = buildTrackedCliLaunchCommand({
      provider: "claude",
      permissionMode: "full-auto",
      instance: { id: "acct-work", provider: "claude", configHome: "/home/dev/.claude-work" },
    });
    expect(launch.env?.CLAUDE_CONFIG_DIR).toBe("/home/dev/.claude-work");
    expect(launch.env?.CODEX_HOME).toBeUndefined();
    expect(launch.env?.HOME).toBeUndefined();
    expect(launch.env?.USERPROFILE).toBeUndefined();
  });

  it("points a fresh Codex launch at CODEX_HOME instead", () => {
    const launch = buildTrackedCliLaunchCommand({
      provider: "codex",
      permissionMode: "full-auto",
      instance: { id: "acct-work", provider: "codex", configHome: "/home/dev/.codex-work" },
    });
    expect(launch.env?.CODEX_HOME).toBe("/home/dev/.codex-work");
    expect(launch.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it("keeps the ADE skill roots it would have emitted anyway", () => {
    const withInstance = buildTrackedCliLaunchCommand({
      provider: "claude",
      permissionMode: "full-auto",
      laneWorktreePath: "/repo/.ade/worktrees/lane",
      instance: { id: "acct-work", provider: "claude", configHome: "/home/dev/.claude-work" },
    });
    const withoutInstance = buildTrackedCliLaunchCommand({
      provider: "claude",
      permissionMode: "full-auto",
      laneWorktreePath: "/repo/.ade/worktrees/lane",
    });
    expect(withInstance.env?.[ADE_AGENT_SKILLS_DIRS_ENV])
      .toBe(withoutInstance.env?.[ADE_AGENT_SKILLS_DIRS_ENV]);
  });

  it("emits nothing for a provider that has no config-home identity", () => {
    for (const provider of ["cursor", "droid", "opencode", "pi"] as const) {
      const launch = buildTrackedCliLaunchCommand({
        provider,
        permissionMode: "full-auto",
        instance: { id: "acct-work", provider: "claude", configHome: "/home/dev/.claude-work" },
      });
      expect(launch.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
      expect(launch.env?.CODEX_HOME).toBeUndefined();
    }
  });

  it("refuses an account belonging to a different provider", () => {
    const launch = buildTrackedCliLaunchCommand({
      provider: "codex",
      permissionMode: "full-auto",
      instance: { id: "acct-work", provider: "claude", configHome: "/home/dev/.claude-work" },
    });
    expect(launch.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(launch.env?.CODEX_HOME).toBeUndefined();
  });

  it("emits nothing when no account was resolved", () => {
    const launch = buildTrackedCliLaunchCommand({ provider: "claude", permissionMode: "full-auto" });
    expect(launch.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    const blank = buildTrackedCliLaunchCommand({
      provider: "claude",
      permissionMode: "full-auto",
      instance: { id: "acct-work", provider: "claude", configHome: "   " },
    });
    expect(blank.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it("re-emits the account on resume, on both platforms", () => {
    const metadata = {
      provider: "claude" as const,
      targetKind: "session" as const,
      targetId: "sess-1",
      instanceId: "acct-2",
      launch: { permissionMode: "full-auto" as AgentChatPermissionMode, instanceId: "acct-2" },
    };
    for (const platform of ["linux", "win32"] as const) {
      const resumed = buildTrackedCliResumeLaunchCommand(
        metadata,
        { instance: { id: "acct-work", provider: "claude", configHome: "/home/dev/.claude-work" } },
        { platform },
      );
      expect(resumed.env?.CLAUDE_CONFIG_DIR).toBe("/home/dev/.claude-work");
      expect(resumed.startupCommand).toContain("--resume");
    }
  });

  it("reads the account id from either the launch config or the metadata mirror", () => {
    expect(trackedCliResumeInstanceId({ launch: { instanceId: "acct-1" } })).toBe("acct-1");
    expect(trackedCliResumeInstanceId({ launch: {}, instanceId: "acct-2" })).toBe("acct-2");
    expect(trackedCliResumeInstanceId({ launch: { instanceId: "  " }, instanceId: "acct-3" })).toBe("acct-3");
    expect(trackedCliResumeInstanceId({ launch: {} })).toBeNull();
    expect(trackedCliResumeInstanceId(null)).toBeNull();
  });

  it("leaves a resume without an account untouched", () => {
    const resumed = buildTrackedCliResumeLaunchCommand(
      { provider: "codex", targetKind: "thread", targetId: "thread-1", launch: {} },
      {},
      { platform: "linux" },
    );
    expect(resumed.env?.CODEX_HOME).toBeUndefined();
  });
});

describe("pre-assigned ACP session ids", () => {
  const id = "11111111-2222-4333-8444-555555555555";

  it("inserts each provider's own assign flag right after the binary", () => {
    expect(withPreassignedSessionIdInCommandLine("qwen --approval-mode default", "qwen", id))
      .toBe(`qwen --session-id ${id} --approval-mode default`);
    expect(withPreassignedSessionIdInCommandLine("FOO=1 grok --no-alt-screen", "grok", id))
      .toBe(`FOO=1 grok -s ${id} --no-alt-screen`);
    expect(withPreassignedSessionIdInCommandLine("/opt/homebrew/bin/copilot --no-alt-screen", "copilot", id))
      .toBe(`/opt/homebrew/bin/copilot --session-id=${id} --no-alt-screen`);
  });

  it("leaves continuation launches and lines that already name an id untouched", () => {
    for (const line of ["qwen --resume abc", "qwen -c", "qwen --session-id other"]) {
      expect(withPreassignedSessionIdInCommandLine(line, "qwen", id)).toBe(line);
    }
    for (const line of ["grok -r abc", "grok --continue", "grok -s other"]) {
      expect(withPreassignedSessionIdInCommandLine(line, "grok", id)).toBe(line);
    }
    for (const line of ["copilot --resume=abc", "copilot --continue", "copilot --connect", "copilot --session-id=other"]) {
      expect(withPreassignedSessionIdInCommandLine(line, "copilot", id)).toBe(line);
    }
    expect(withPreassignedSessionIdInCommandLine("claude --model x", "qwen", id)).toBe("claude --model x");
  });

  it("reads back and classifies launch argv", () => {
    expect(preassignedSessionIdInArgs("grok", ["--no-alt-screen", "-s", id])).toBe(id);
    expect(preassignedSessionIdInArgs("copilot", [`--session-id=${id}`])).toBe(id);
    // qwen's `-s` is --sandbox, never a session id.
    expect(preassignedSessionIdInArgs("qwen", ["-s"])).toBeNull();
    expect(providerArgsResumeExistingSession("qwen", ["-r", "abc"])).toBe(true);
    expect(providerArgsResumeExistingSession("copilot", ["--resume=abc"])).toBe(true);
    expect(providerArgsResumeExistingSession("grok", ["--no-alt-screen"])).toBe(false);
  });

  it("fresh qwen and grok launches carry the assigned id; kimi never does", () => {
    const qwen = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({ provider: "qwen", permissionMode: "default", sessionId: id }));
    expect(qwen.args.slice(0, 2)).toEqual(["--session-id", id]);
    expect(qwen.startupCommand).toContain(`--session-id ${id}`);
    const grok = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({ provider: "grok", permissionMode: "default", sessionId: id }));
    expect(grok.args).toEqual(expect.arrayContaining(["-s", id]));
    expect(grok.assignedSessionId).toBe(id);
    const kimi = withProcessPlatform("darwin", () => buildTrackedCliLaunchCommand({ provider: "kimi", permissionMode: "default", sessionId: id }));
    expect(kimi.assignedSessionId).toBeUndefined();
    expect(kimi.args).not.toContain(id);
  });
});

describe("Claude fork with a pre-assigned id", () => {
  const source = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const fork = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const metadata = {
    provider: "claude" as const,
    targetKind: "session" as const,
    targetId: source,
    launch: { permissionMode: "default" as const },
  };

  it("builds `--resume <source> --fork-session --session-id <new>` with the prompt last", () => {
    const launch = buildClaudeForkLaunchCommand(metadata, fork, { prompt: "keep going" });
    expect(launch.command).toBe("claude");
    expect(launch.assignedSessionId).toBe(fork);
    const resumeIndex = launch.args.indexOf("--resume");
    expect(launch.args.slice(resumeIndex)).toEqual(["--resume", source, "--fork-session", "--session-id", fork, "keep going"]);
    expect(launch.startupCommand).toBe(`claude ${launch.args.slice(0, -1).join(" ")} "keep going"`);
  });

  it("rejects a non-Claude source, a missing source id, and a non-UUID new id", () => {
    expect(() => buildClaudeForkLaunchCommand({ ...metadata, provider: "codex", targetKind: "thread" }, fork)).toThrow(/Claude/);
    expect(() => buildClaudeForkLaunchCommand({ ...metadata, targetId: null }, fork)).toThrow(/source session id/);
    expect(() => buildClaudeForkLaunchCommand(metadata, "not-a-uuid")).toThrow(/UUID/);
  });

  it("lets a fork take --session-id while a plain resume still cannot", () => {
    expect(claudeArgsResumeExistingSession(["--resume", source])).toBe(true);
    expect(claudeArgsResumeExistingSession(["--resume", source, "--fork-session"])).toBe(false);
    expect(withClaudeSessionIdInCommandLine(`claude --resume ${source} --fork-session`, fork))
      .toBe(`claude --session-id ${fork} --resume ${source} --fork-session`);
  });
});
