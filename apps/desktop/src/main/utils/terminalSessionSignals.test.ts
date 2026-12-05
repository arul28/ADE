import { describe, expect, it } from "vitest";
import type { AgentChatPermissionMode } from "../../shared/types";
import {
  buildTrackedCliLaunchCommand,
  LAUNCH_PROFILE_TOOL_TYPE,
  TRACKED_CLI_PERMISSION_MODES,
  validateLaunchProfilePermissionMode,
  type CliProvider,
  type LaunchProfile,
} from "../../shared/cliLaunch";
import {
  agentCliStateFromChunk,
  buildTrackedCliResumeCommand,
  defaultResumeCommandForTool,
  extractResumeCommandFromOutput,
  parseTrackedCliLaunchConfig,
  parseTrackedCliResumeCommand,
  normalizeResumeCommand,
  providerFromTool,
  runtimeStateFromOsc133Chunk,
  sanitizeResumeTargetId,
} from "./terminalSessionSignals";
import { createPreviewCursorState, derivePreviewFromChunk } from "./terminalPreview";

describe("terminalSessionSignals", () => {
  it("extracts and normalizes concrete Claude resume commands from backticks", () => {
    const chunk = "Resume with `claude resume 01HF4F5J1A3R8NBV3K` whenever needed.";
    expect(extractResumeCommandFromOutput(chunk, "claude")).toBe("claude --resume 01HF4F5J1A3R8NBV3K");
  });

  it("extracts plain resume command lines", () => {
    const chunk = "codex resume session_abc123 --last";
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBe("codex resume session_abc123 --last");
  });

  it("extracts native ACP resume command lines", () => {
    expect(extractResumeCommandFromOutput("grok -r grok-session-1", "grok")).toBe("grok -r grok-session-1");
    expect(extractResumeCommandFromOutput("qwen --resume qwen-session-1", "qwen")).toBe("qwen --resume qwen-session-1");
  });

  it("extracts resume commands from shell-prompted lines", () => {
    const chunk = "arul@host project % codex resume thread_abc123";
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBe("codex resume thread_abc123");
  });

  it("does not extract resume-looking words from user prompts", () => {
    const chunk = "ADE dev resume verification for codex. Reply exactly: codex resume ok";
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBeNull();
  });

  it("does not treat terminal CSI replies as Codex resume targets", () => {
    const chunk = "codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume \u001b[>7u";
    expect(parseTrackedCliResumeCommand(chunk, "codex")).toBeNull();
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBe(
      "codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume",
    );
  });

  it("sanitizes resume target ids through the shared CLI launch helper", () => {
    expect(sanitizeResumeTargetId(" thread_abc123 ")).toBe("thread_abc123");
    expect(sanitizeResumeTargetId("-dangerous")).toBeNull();
    expect(sanitizeResumeTargetId("bad\nid")).toBeNull();
  });

  it("does not treat Codex prompt glyphs as resume targets", () => {
    const chunk = "codex --no-alt-screen --sandbox workspace-write --ask-for-approval on-request resume ›";
    expect(parseTrackedCliResumeCommand(chunk, "codex")).toBeNull();
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBeNull();
  });

  it("respects preferred tool when both tools appear", () => {
    const chunk = [
      "claude --resume abc",
      "codex resume def"
    ].join("\n");
    expect(extractResumeCommandFromOutput(chunk, "codex")).toBe("codex resume def");
  });

  it("normalizes legacy Claude resume commands stored in older sessions", () => {
    expect(normalizeResumeCommand("claude resume abc123", "claude")).toBe("claude --resume abc123");
    expect(normalizeResumeCommand("claude -r abc123", "claude")).toBe("claude --resume abc123");
  });

  it("does not infer waiting-input from OSC 133 prompt markers", () => {
    const marker = "\u001b]133;A\u0007";
    expect(runtimeStateFromOsc133Chunk(marker, "running")).toBe("running");
  });

  it("maps OSC 133 command markers to running", () => {
    const marker = "\u001b]133;B\u001b\\";
    expect(runtimeStateFromOsc133Chunk(marker, "waiting-input")).toBe("running");
  });

  it("returns default resume command for known tools", () => {
    expect(defaultResumeCommandForTool("claude")).toBe("claude --resume");
    expect(defaultResumeCommandForTool("codex")).toBe("codex resume");
    // Cursor, like Pi below, has no safe default: `--continue` opens the most
    // recent chat, which need not be this terminal's.
    expect(defaultResumeCommandForTool("cursor-cli")).toBeNull();
    expect(defaultResumeCommandForTool("droid")).toBe("droid --resume");
    expect(defaultResumeCommandForTool("opencode")).toBe("opencode --continue");
    expect(defaultResumeCommandForTool("opencode-orchestrated")).toBe("opencode --continue");
    expect(defaultResumeCommandForTool("grok")).toBe("grok -c");
    expect(defaultResumeCommandForTool("copilot")).toBe("copilot --continue");
    // Pi has no safe default. `pi --continue` means "the most recent session
    // for this directory", and chat and the tracked CLI share one native Pi
    // store — a brand new terminal reopened a four-day-old transcript, and the
    // user's typed message went into it. Pi resumes only by a captured id.
    expect(defaultResumeCommandForTool("pi")).toBeNull();
    expect(defaultResumeCommandForTool("shell")).toBeNull();
  });

  it("treats orchestrated OpenCode terminals as OpenCode resume sessions", () => {
    expect(providerFromTool("opencode-orchestrated")).toBe("opencode");
    expect(providerFromTool("copilot-chat")).toBe("copilot");
    expect(normalizeResumeCommand("opencode --session open-1", "opencode-orchestrated")).toBe("opencode --session open-1");
  });

  it("parses tracked Claude and Codex launch configs from startup commands", () => {
    expect(parseTrackedCliLaunchConfig("claude --permission-mode default", "claude")).toEqual({
      permissionMode: "default",
      claudePermissionMode: "default",
    });
    expect(parseTrackedCliLaunchConfig("claude --permission-mode auto", "claude")).toEqual({
      permissionMode: "auto",
      claudePermissionMode: "auto",
    });
    expect(parseTrackedCliLaunchConfig("codex --no-alt-screen --sandbox workspace-write --ask-for-approval untrusted", "codex")).toEqual({
      permissionMode: "edit",
      codexApprovalPolicy: "untrusted",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });
    expect(parseTrackedCliLaunchConfig("cursor-agent --mode plan", "cursor-cli")).toEqual({
      permissionMode: "plan",
    });
    expect(parseTrackedCliLaunchConfig("cursor-agent --mode plan --model auto", "cursor-cli")).toEqual({
      permissionMode: "plan",
      model: "auto",
    });
    expect(parseTrackedCliLaunchConfig("cursor-agent --mode ask", "cursor-cli")).toEqual({
      permissionMode: "edit",
    });
    expect(parseTrackedCliLaunchConfig("qwen -m qwen3-coder-plus --approval-mode auto-edit", "qwen")).toEqual({
      permissionMode: "edit",
      model: "qwen3-coder-plus",
    });
    expect(parseTrackedCliLaunchConfig("kimi -m kimi-code/k3 --plan", "kimi")).toEqual({
      permissionMode: "plan",
      model: "kimi-code/k3",
    });
    expect(parseTrackedCliLaunchConfig("grok -m grok-4.6 --permission-mode bypassPermissions", "grok")).toEqual({
      permissionMode: "full-auto",
      model: "grok-4.6",
    });
    expect(parseTrackedCliLaunchConfig("copilot --model gpt-5.4 --deny-tool=write --deny-tool=shell", "copilot")).toEqual({
      permissionMode: "plan",
      model: "gpt-5.4",
    });
    expect(parseTrackedCliLaunchConfig(
      "claude --permission-mode default --model claude-opus-4-8 --settings '{\"fastMode\":true}'",
      "claude",
    )).toEqual({
      permissionMode: "default",
      model: "claude-opus-4-8",
      fastMode: true,
      claudePermissionMode: "default",
    });
    expect(parseTrackedCliLaunchConfig(
      "claude --permission-mode default --model claude-opus-4-8 --settings '{\"fastMode\":false}'",
      "claude",
    )).toEqual({
      permissionMode: "default",
      model: "claude-opus-4-8",
      fastMode: false,
      claudePermissionMode: "default",
    });
    expect(parseTrackedCliLaunchConfig("droid --settings /tmp/ade.json", "droid")).toEqual({
      permissionMode: "plan",
    });
    expect(parseTrackedCliLaunchConfig(
      "ADE_DROID_SETTINGS=\"$(mktemp \"${TMPDIR:-/tmp}/ade-droid-settings.XXXXXX.json\")\" && printf %s \"{\\\"sessionDefaultSettings\\\":{\\\"interactionMode\\\":\\\"auto\\\",\\\"autonomyLevel\\\":\\\"low\\\"},\\\"model\\\":\\\"gpt-5.4\\\",\\\"reasoningEffort\\\":\\\"xhigh\\\"}\" > \"$ADE_DROID_SETTINGS\" && droid --settings \"$ADE_DROID_SETTINGS\"",
      "droid",
    )).toEqual({
      permissionMode: "edit",
      droidPermissionMode: "auto-low",
      model: "gpt-5.4",
      reasoningEffort: "xhigh",
    });
    expect(parseTrackedCliLaunchConfig(
      "ADE_DROID_SETTINGS=\"$(mktemp \"${TMPDIR:-/tmp}/ade-droid-settings.XXXXXX.json\")\" && printf %s \"{\\\"sessionDefaultSettings\\\":{\\\"interactionMode\\\":\\\"spec\\\",\\\"autonomyLevel\\\":\\\"off\\\",\\\"specModeModel\\\":\\\"claude-sonnet-5\\\",\\\"specModeReasoningEffort\\\":\\\"high\\\"}}\" > \"$ADE_DROID_SETTINGS\" && droid --settings \"$ADE_DROID_SETTINGS\"",
      "droid",
    )).toEqual({
      permissionMode: "plan",
      droidPermissionMode: "read-only",
      model: "claude-sonnet-5",
      reasoningEffort: "high",
    });
    expect(parseTrackedCliLaunchConfig(
      "ADE_DROID_SETTINGS=\"$(mktemp \"${TMPDIR:-/tmp}/ade-droid-settings.XXXXXX.json\")\" && printf %s \"{\\\"sessionDefaultSettings\\\":{\\\"interactionMode\\\":\\\"agi\\\",\\\"autonomyLevel\\\":\\\"off\\\"}}\" > \"$ADE_DROID_SETTINGS\" && droid --settings \"$ADE_DROID_SETTINGS\"",
      "droid",
    )).toEqual({
      permissionMode: "plan",
      droidPermissionMode: "agi",
    });
    expect(parseTrackedCliLaunchConfig("ADE_OPENCODE_LAUNCH='{\"permissionMode\":\"config-toml\"}' opencode --server http://127.0.0.1:4310 --session ses_1", "opencode")).toEqual({
      permissionMode: "config-toml",
    });
  });

  // Resume and relaunch rebuild a terminal from the mode read back off its
  // launch line, so a misread changes the permission posture it comes back in.
  // Where a CLI has one flag set for two DAEX modes, the line reads as the
  // mode that set is canonical for; the rebuilt line must still be identical.
  const sharedFlagModes: Partial<Record<string, AgentChatPermissionMode>> = {
    "codex:edit": "default",
    "kimi:edit": "default",
    "pi:default": "plan",
    "muse:auto": "default",
  };
  const roundTripCases = (Object.keys(LAUNCH_PROFILE_TOOL_TYPE) as LaunchProfile[])
    .filter((profile): profile is CliProvider => profile !== "shell")
    .flatMap((provider) => TRACKED_CLI_PERMISSION_MODES
      .filter((mode) => {
        try {
          validateLaunchProfilePermissionMode(provider, mode);
          return true;
        } catch {
          return false;
        }
      })
      .map((mode) => [provider, mode] as const));

  it.each(roundTripCases)("reads a %s launch in %s back as the mode it launched in", (provider, mode) => {
    const toolType = LAUNCH_PROFILE_TOOL_TYPE[provider];
    const line = buildTrackedCliLaunchCommand({ provider, permissionMode: mode }).startupCommand;
    const parsed = parseTrackedCliLaunchConfig(line, toolType);
    expect(parsed?.permissionMode).toBe(sharedFlagModes[`${provider}:${mode}`] ?? mode);
    const relaunched = buildTrackedCliLaunchCommand({
      provider,
      permissionMode: parsed?.permissionMode ?? "default",
      droidPermissionMode: parsed?.droidPermissionMode ?? null,
      musePermissionMode: parsed?.musePermissionMode ?? null,
      devinPermissionMode: parsed?.devinPermissionMode ?? null,
    }).startupCommand;
    expect(relaunched).toBe(line);
  });

  it.each(["ask", "plan", "normal", "accept-edits", "smart", "bypass"] as const)(
    "reads a Devin launch in its own %s mode back, with or without a prompt",
    (devinPermissionMode) => {
      for (const initialPrompt of [null, "fix it\nthen test"]) {
        const line = buildTrackedCliLaunchCommand({
          provider: "devin",
          permissionMode: "default",
          devinPermissionMode,
          initialPrompt,
        }).startupCommand;
        expect(parseTrackedCliLaunchConfig(line, "devin")?.devinPermissionMode).toBe(devinPermissionMode);
      }
    },
  );

  it("builds permission-aware resume commands with or without a concrete target", () => {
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
      provider: "codex",
      targetKind: "thread",
      targetId: null,
      launch: { permissionMode: "full-auto" },
    })).toBe("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume");

    expect(buildTrackedCliResumeCommand({
      provider: "grok",
      targetKind: "session",
      targetId: "grok-session-1",
      launch: { permissionMode: "default" },
    })).toBe("grok --no-alt-screen --permission-mode default -r grok-session-1");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "chat-1",
      launch: { permissionMode: "edit" },
    })).toBe("cursor-agent --mode ask --resume chat-1");

    expect(buildTrackedCliResumeCommand({
      provider: "cursor",
      targetKind: "session",
      targetId: "chat-2",
      launch: { permissionMode: "full-auto", model: "cursor/composer-2.5" },
    })).toBe("cursor-agent --force --sandbox disabled --approve-mcps --model composer-2.5 --resume chat-2");

  });

  it("applies resume-time model, reasoning, and permission overrides", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "claude",
      targetKind: "session",
      targetId: "claude-session-1",
      launch: { permissionMode: "default" },
    }, { model: "anthropic/claude-haiku-4-5", reasoningEffort: "low", permissionMode: "auto", prompt: "keep going" })).toBe(
      "claude --permission-mode auto --model claude-haiku-5-5 --effort low --resume claude-session-1 \"keep going\"",
    );

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit" },
    }, { model: "gpt-5.4", reasoningEffort: "high", permissionMode: "plan", prompt: "fix tests" })).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"high\\\"\" --sandbox read-only --ask-for-approval on-request resume thread-99 \"fix tests\"",
    );

    const droidModelOnly = buildTrackedCliResumeCommand({
      provider: "droid",
      targetKind: "session",
      targetId: "droid-session-1",
      launch: {},
    }, { model: "droid/gpt-5.4" });
    expect(droidModelOnly).toContain("\\\"model\\\":\\\"gpt-5.4\\\"");
    expect(droidModelOnly).not.toContain("sessionDefaultSettings");
  });

  it("preserves parsed model and reasoning when resuming without overrides", () => {
    expect(parseTrackedCliLaunchConfig(
      "codex --no-alt-screen --model gpt-5.4 -c 'model_reasoning_effort=\"medium\"' --sandbox workspace-write --ask-for-approval untrusted",
      "codex",
    )).toEqual({
      permissionMode: "edit",
      model: "gpt-5.4",
      reasoningEffort: "medium",
      codexApprovalPolicy: "untrusted",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });
    expect(parseTrackedCliLaunchConfig(
      "codex --no-alt-screen -c 'service_tier=\"fast\"' -c features.fast_mode=true --sandbox workspace-write --ask-for-approval on-request",
      "codex",
    )).toEqual({
      permissionMode: "default",
      fastMode: true,
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });
    expect(parseTrackedCliLaunchConfig(
      "codex --no-alt-screen -c 'service_tier=\"default\"' --sandbox workspace-write --ask-for-approval on-request",
      "codex",
    )).toEqual({
      permissionMode: "default",
      fastMode: false,
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });

    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit", model: "gpt-5.4", reasoningEffort: "medium", fastMode: true },
    })).toBe(
      "codex --no-alt-screen --model gpt-5.4 -c \"model_reasoning_effort=\\\"medium\\\"\" -c \"service_tier=\\\"fast\\\"\" -c features.fast_mode=true --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-99",
    );
  });

  it("resumes pre-rename sessions that only stored the deprecated codexFastMode", () => {
    expect(buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread-99",
      launch: { permissionMode: "edit", codexFastMode: true },
    })).toBe(
      "codex --no-alt-screen -c \"service_tier=\\\"fast\\\"\" -c features.fast_mode=true --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume thread-99",
    );
  });

  it("parses codex --full-auto as default permission mode", () => {
    expect(parseTrackedCliLaunchConfig("codex --no-alt-screen --full-auto", "codex")).toEqual({
      permissionMode: "default",
      codexApprovalPolicy: "on-request",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });
  });

  it("parses codex plan mode flags", () => {
    expect(
      parseTrackedCliLaunchConfig("codex --no-alt-screen --sandbox read-only --ask-for-approval on-request", "codex"),
    ).toEqual({
      permissionMode: "plan",
      codexApprovalPolicy: "on-request",
      codexSandbox: "read-only",
      codexConfigSource: "flags",
    });
  });

  it("builds codex resume command with default permission mode", () => {
    expect(
      buildTrackedCliResumeCommand({
        provider: "codex",
        targetKind: "thread",
        targetId: null,
        launch: { permissionMode: "default" },
      }),
    ).toBe("codex --no-alt-screen --sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request resume");
  });

  it("parses legacy codex approval_policy=untrusted sandbox_mode=read-only as plan", () => {
    const parsed = parseTrackedCliLaunchConfig(
      "codex -c approval_policy=untrusted -c sandbox_mode=read-only",
      "codex",
    );
    expect(parsed?.permissionMode).toBe("plan");
  });

  it("extracts resume targets from Claude and Codex picker commands", () => {
    expect(parseTrackedCliResumeCommand("claude --resume 01HF4F5J1A3R8NBV3K", "claude")).toEqual({
      provider: "claude",
      targetId: "01HF4F5J1A3R8NBV3K",
    });
    expect(parseTrackedCliResumeCommand("claude --permission-mode default --resume 01HF4F5J1A3R8NBV3K", "claude")).toEqual({
      provider: "claude",
      targetId: "01HF4F5J1A3R8NBV3K",
    });
    expect(parseTrackedCliResumeCommand("codex resume thread_abc123", "codex")).toEqual({
      provider: "codex",
      targetId: "thread_abc123",
    });
    expect(parseTrackedCliResumeCommand("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume thread_abc123", "codex")).toEqual({
      provider: "codex",
      targetId: "thread_abc123",
    });
    expect(parseTrackedCliResumeCommand("codex --no-alt-screen --dangerously-bypass-approvals-and-sandbox resume", "codex")).toEqual({
      provider: "codex",
      targetId: null,
    });
    expect(parseTrackedCliResumeCommand("cursor-agent --force --resume chat-abc", "cursor-cli")).toEqual({
      provider: "cursor",
      targetId: "chat-abc",
    });
    expect(parseTrackedCliResumeCommand("droid --resume 29f8d3bf-6620-4c89-a72e-5327670acc69", "droid")).toEqual({
      provider: "droid",
      targetId: "29f8d3bf-6620-4c89-a72e-5327670acc69",
    });
    expect(parseTrackedCliResumeCommand("copilot --resume copilot-session-1", "copilot")).toEqual({
      provider: "copilot",
      targetId: "copilot-session-1",
    });
    expect(parseTrackedCliResumeCommand("copilot --resume", "copilot")).toEqual({
      provider: "copilot",
      targetId: null,
    });
    expect(parseTrackedCliResumeCommand("kimi -S kimi-session-1", "kimi")).toEqual({
      provider: "kimi",
      targetId: "kimi-session-1",
    });
    expect(parseTrackedCliResumeCommand("kimi --session", "kimi")).toEqual({
      provider: "kimi",
      targetId: null,
    });
    expect(parseTrackedCliResumeCommand("kimi --resume", "kimi")).toBeNull();
    expect(parseTrackedCliResumeCommand("grok -r grok-session-1", "grok")).toEqual({
      provider: "grok",
      targetId: "grok-session-1",
    });
    expect(parseTrackedCliResumeCommand("grok -c", "grok")).toEqual({
      provider: "grok",
      targetId: null,
    });
    expect(parseTrackedCliResumeCommand("OPENCODE_CONFIG_CONTENT='{\"permission\":\"allow\"}' opencode --session ses_abc", "opencode")).toEqual({
      provider: "opencode",
      targetId: "ses_abc",
    });
    expect(parseTrackedCliResumeCommand("opencode run --interactive --session ses_abc --replay --replay-limit 40 -- continue", "opencode")).toEqual({
      provider: "opencode",
      targetId: "ses_abc",
    });
  });

  it("preserves Codex resume targets after quoted Computer Use config values with spaces", () => {
    const command = buildTrackedCliResumeCommand({
      provider: "codex",
      targetKind: "thread",
      targetId: "thread_computer_use_123",
      launch: { permissionMode: "default" },
    }, {
      codexComputerUse: {
        command: "/Applications/Codex Computer Use.app/Contents/MacOS/Sky Computer Use Client",
        args: ["mcp", "--profile", "ADE Computer Use"],
      },
    });

    expect(command).toContain("Codex Computer Use.app");
    expect(parseTrackedCliResumeCommand(command, "codex")).toEqual({
      provider: "codex",
      targetId: "thread_computer_use_123",
    });
  });

  it.each([
    ["[ADE] Resume with cursor-agent --resume chat-abc", "cursor-agent --resume chat-abc"],
    // The pinned CLI's own exit hint (2026.11.22 bytes from a DAEX terminal):
    // named `agent`, `=`-joined, with the status bar drawn onto the same line.
    [
      "  Press Ctrl+C again to exit\r\n\r\n  \x1b[90mTo resume this session: \x1b[36m\x1b[1magent --resume=62369c27-9801-4788-a771-63a8a058017e\x1b[m\x1b[25;1H  \x1b[2mGrok 4.5 High Fast\x1b[22m \x1b[2m·\x1b[22m \x1b[2m17.4%\x1b[22m\x1b[K",
      "cursor-agent --resume=62369c27-9801-4788-a771-63a8a058017e",
    ],
    [
      "To resume this session: cursor-agent --resume=62369C27-9801-4788-A771-63A8A058017E",
      "cursor-agent --resume=62369c27-9801-4788-a771-63a8a058017e",
    ],
  ])("extracts the Cursor resume command from %j", (chunk, expected) => {
    expect(extractResumeCommandFromOutput(chunk, "cursor-cli")).toBe(expected);
  });

  // Devin's exit hint is the only place it names a terminal's session
  // (3000.15.14 on Windows: `devin.exe`, the id in bold, a line break, then
  // "resumes this session" and the "lists" half; older builds: one line).
  it.each([
    [
      "\r\n\x1b[2mdevin.exe -r \x1b[1mswift-otter-42\x1b[22m\r\n  resumes this session · devin.exe -r lists recent sessions\x1b[0m\r\n",
      "devin --resume swift-otter-42",
    ],
    [
      "\r\n\x1b[2mdevin.exe -r swift-otter-42 — resumes this session · devin.exe -r lists recent sessions\x1b[0m\r\n",
      "devin --resume swift-otter-42",
    ],
    ["devin -r 0f6c2a1e-1d2b-4c3d-9e8f-001122334455 — resumes this session", "devin --resume 0f6c2a1e-1d2b-4c3d-9e8f-001122334455"],
    ["C:\\Users\\me\\bin\\devin.exe --resume \"fix-bug-1\" -- resumes this session", "devin --resume fix-bug-1"],
    // The "lists recent sessions" half alone names no session.
    ["devin.exe -r lists recent sessions", null],
  ])("extracts the Devin resume command from %j", (chunk, expected) => {
    expect(extractResumeCommandFromOutput(chunk, "devin")).toBe(expected);
  });

  it.each([
    ["qwen --session-id 11111111-1111-4111-8111-111111111111 --approval-mode default", "11111111-1111-4111-8111-111111111111"],
    ["qwen --session-id=11111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-111111111111"],
    ["qwen -r 11111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-111111111111"],
    ["qwen -c", null],
    // A fork mints a new id; the source it resumes from is not this launch's target.
    ["qwen --resume 11111111-1111-4111-8111-111111111111 --fork-session", null],
    ["grok --no-alt-screen -s 22222222-2222-4222-8222-222222222222 --permission-mode default", "22222222-2222-4222-8222-222222222222"],
    ["grok --session-id=22222222-2222-4222-8222-222222222222", "22222222-2222-4222-8222-222222222222"],
    ["grok -r 33333333-3333-4333-8333-333333333333 --fork-session -s 22222222-2222-4222-8222-222222222222", "22222222-2222-4222-8222-222222222222"],
    ["grok -r 33333333-3333-4333-8333-333333333333 --fork-session", null],
    ["copilot --no-alt-screen --session-id=44444444-4444-4444-8444-444444444444", "44444444-4444-4444-8444-444444444444"],
    ["copilot --session-id 44444444-4444-4444-8444-444444444444", "44444444-4444-4444-8444-444444444444"],
    ["copilot --resume=44444444-4444-4444-8444-444444444444", "44444444-4444-4444-8444-444444444444"],
    ["copilot --continue", null],
  ] as const)("reads the resume target of `%s`", (command, targetId) => {
    const provider = command.split(" ")[0];
    expect(parseTrackedCliResumeCommand(command, provider as "qwen" | "grok" | "copilot")).toEqual({ provider, targetId });
  });

  it("treats a plain fresh ACP launch as having no resume target", () => {
    expect(parseTrackedCliResumeCommand("qwen --approval-mode default", "qwen")).toBeNull();
    // qwen's `-s` is --sandbox, not a session id.
    expect(parseTrackedCliResumeCommand("qwen -s --approval-mode default", "qwen")).toBeNull();
    expect(parseTrackedCliResumeCommand("grok --no-alt-screen", "grok")).toBeNull();
  });

  it("reads a Claude fork's own id, never the source it forks from", () => {
    expect(parseTrackedCliResumeCommand(
      "claude --resume 11111111-1111-4111-8111-111111111111 --fork-session --session-id 22222222-2222-4222-8222-222222222222",
      "claude",
    )).toEqual({ provider: "claude", targetId: "22222222-2222-4222-8222-222222222222" });
    expect(parseTrackedCliResumeCommand(
      "claude --permission-mode default --resume 11111111-1111-4111-8111-111111111111 --fork-session",
      "claude",
    )).toEqual({ provider: "claude", targetId: null });
    expect(parseTrackedCliResumeCommand("claude --resume 11111111-1111-4111-8111-111111111111", "claude"))
      .toEqual({ provider: "claude", targetId: "11111111-1111-4111-8111-111111111111" });
  });

  it.each(["claude", "codex", "cursor", "droid", "opencode", "pi", "qwen", "kimi", "grok", "copilot"] as const)(
    "round-trips a captured %s id through the canonical resume builder",
    (provider) => {
      const targetId = provider === "kimi" ? "session_0f0e0d0c-0b0a-4908-8706-050403020100" : "0f0e0d0c-0b0a-4908-8706-050403020100";
      const command = buildTrackedCliResumeCommand({
        provider,
        targetKind: provider === "codex" ? "thread" : "session",
        targetId,
        launch: {},
      });
      const toolType = provider === "cursor" ? "cursor-cli" : provider;
      expect(parseTrackedCliResumeCommand(command, toolType)).toEqual({ provider, targetId });
    },
  );
});

describe("agentCliStateFromChunk", () => {
  const report = (state: string) => `\x1b]7501;state=${state}:app=codex\x07`;

  it("returns every state report in order, and reads one split across chunks", () => {
    // A fast turn can fit in one chunk; reading only the last report would
    // lose the turn that `working` started.
    const whole = agentCliStateFromChunk("", `out ${report("working")} more ${report("done")} tail`);
    expect(whole.states).toEqual(["working", "done"]);
    expect(whole.state).toBe("done");
    expect(whole.carry).toBe("");

    // A report cut in two is carried and read once whole, not twice.
    const cut = report("idle");
    const first = agentCliStateFromChunk("", `text ${cut.slice(0, 12)}`);
    expect(first.states).toEqual([]);
    expect(first.carry).toBe(cut.slice(0, 12));
    const second = agentCliStateFromChunk(first.carry, `${cut.slice(12)} after`);
    expect(second.states).toEqual(["idle"]);
    expect(second.carry).toBe("");
  });
});

describe("derivePreviewFromChunk", () => {
  it("preserves cursor row across large chunks with CSI positioning and fast-paths pure SGR bursts", () => {
    const padding = "x".repeat(260);
    const positioned = derivePreviewFromChunk({
      previousLine: "",
      previousPreview: null,
      previousCursor: createPreviewCursorState(),
      chunk: `\u001b[1;1H${padding}\nhello`,
    });
    expect(positioned.nextCursor.row).toBe(2);
    expect(positioned.preview).toBe("hello");

    const moved = derivePreviewFromChunk({
      previousLine: positioned.nextLine,
      previousPreview: positioned.preview,
      previousCursor: positioned.nextCursor,
      chunk: "\u001b[3;1HX",
    });
    expect(moved.nextLine).toBe("X");
    expect(moved.nextCursor.row).toBe(3);

    const sgrBurst = derivePreviewFromChunk({
      previousLine: "",
      previousPreview: null,
      previousCursor: createPreviewCursorState(),
      chunk: `${"\u001b[32mcompiling module.ts ok\u001b[0m\n".repeat(12)}\u001b[1mfinal status line\u001b[0m`,
    });
    expect(sgrBurst.preview).toBe("final status line");
    expect(sgrBurst.nextCursor.row).toBeNull();
  });
});
