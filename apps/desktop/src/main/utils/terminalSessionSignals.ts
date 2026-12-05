import type {
  AgentChatClaudePermissionMode,
  AgentChatCodexApprovalPolicy,
  AgentChatCodexSandbox,
  AgentChatDevinPermissionMode,
  AgentChatDroidPermissionMode,
  AgentChatMusePermissionMode,
  AgentChatPermissionMode,
  TerminalResumeLaunchConfig,
  TerminalResumeMetadata,
  TerminalResumeProvider,
  TerminalRuntimeState,
  TerminalToolType,
} from "../../shared/types";
import {
  buildTrackedCliResumeCommand as buildCanonicalTrackedCliResumeCommand,
  isProviderBinaryCommand,
  normalizeCliFlagValue,
  preassignedSessionIdInArgs,
  readOpenCodeLaunchIntent,
  type PreassignedSessionIdProvider,
  sanitizeTrackedCliResumeTargetId,
} from "../../shared/cliLaunch";
import { parseCommandLine } from "../../shared/shell";
import {
  legacyPermissionModeFromDevinPermissionMode,
  legacyPermissionModeFromMusePermissionMode,
} from "../../shared/modelPermissions";

const OSC_133_REGEX = /\u001b\]133;([ABCD])(?:;[^\u0007\u001b]*)?(?:\u0007|\u001b\\)/g;
const RESUME_BACKTICK_REGEX = /`([^`\r\n]*(?:claude|codex|cursor-agent|droid|opencode|pi|qwen|kimi|grok|copilot)\s+[^`\r\n]*(?:--resume|-r|resume|--continue|-c|--session|-s)[^`\r\n]*)`/gi;
const RESUME_HINT_PREFIX_REGEX = /\b(?:resume|continue)\s+with\s+(.+)$/i;
const RESUME_COMMAND_LINE_REGEX = /^(?:.*?(?:[%$#❯›]\s+))?((?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+)*(?:claude|codex|cursor-agent|droid|opencode|pi)\s+.+)$/i;

export const sanitizeResumeTargetId = sanitizeTrackedCliResumeTargetId;

/**
 * Muse prints its session id twice, never as a bare command line: on exit,
 * "To continue this session, run muse resume <uuid>", and after a resume,
 * "resumed session <uuid>" (muse 1.4.7). Both carry the id of the session
 * this terminal is running.
 */
const MUSE_EXIT_RESUME_HINT_REGEX = /\brun\s+(muse\s+resume\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
// Drawn with cursor positioning, not on its own line, so it is not anchored.
const MUSE_RESUMED_SESSION_REGEX = /\bresumed session ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

/**
 * The Cursor CLI's exit hint, "To resume this session: agent --resume=<id>"
 * (2026.10.16 and 2026.11.22 print the same line). The command word is the
 * name the CLI was started as (`CURSOR_INVOKED_AS`): `agent` when DAEX runs
 * the pinned `node index.js`, `cursor-agent` or `agent` from the launchers.
 * The status bar is drawn onto the same line after it, so it is not anchored.
 */
const CURSOR_EXIT_RESUME_HINT_REGEX = /\bTo resume this session:\s+(?:\S*[\\/])?(?:cursor-)?agent(?:-local)?(?:\.(?:exe|cmd|ps1))?\s+--resume(?:=|\s+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

/**
 * Devin's exit hint (3000.15.14; `devin` off Windows): "devin.exe -r <id>",
 * the id in bold, then a line break and "resumes this session · devin.exe -r
 * lists recent sessions". Older builds put it on one line after an em dash.
 * It is the only place Devin names the session a terminal ran: it takes no id
 * at launch, and on Windows its lock file is held open while it runs and then
 * names the child `devin.exe acp` process, not the terminal's. Matched on the
 * hint's words, at most two line breaks after the id, so the "lists recent
 * sessions" half is never read as an id. Run on text with ANSI stripped.
 */
const DEVIN_EXIT_RESUME_HINT_REGEX = /(?:^|[\s"'`(])(?:\S*[\\/])?devin(?:\.exe)?[^\S\r\n]+(?:-r|--resume)[^\S\r\n]+["']?([A-Za-z0-9][A-Za-z0-9_.:@%+=,/-]*?)["']?[^\S\r\n]*(?:(?:[—–]|-{1,2}(?=\s))[^\S\r\n]*)?(?:(?:\r*\n|\r)[^\S\r\n]*){0,2}(?:(?:[—–]|-{1,2}(?=\s))[^\S\r\n]*)?resumes this session\b/gi;

const RESUME_NATIVE_ACP_COMMAND_LINE_REGEX = /^((?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+)*(?:qwen|kimi|grok|copilot|agy)\s.+)$/i;

function normalizeCommand(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[)\].,;:!?]+$/g, "")
    .trim();
}

function stripLeadingEnvAssignments(command: string): string {
  let next = command.trim();
  for (;;) {
    const before = next;
    next = next.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+/, "").trim();
    if (next === before) return next;
  }
}

function extractCliFlagValue(command: string, flag: string): string | null {
  const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = command.match(new RegExp(String.raw`(?:^|\s)${escapedFlag}(?:=(?:"([^"]*)"|'([^']*)'|([^\s]+))|\s+(?:"([^"]*)"|'([^']*)'|([^\s]+)))`, "i"));
  const value = match ? (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? "") : "";
  return normalizeCliFlagValue(value);
}

function extractCodexReasoningEffort(command: string): string | null {
  const match = command.match(/model_reasoning_effort=(?:\\?["']?)([A-Za-z0-9_-]+)/i);
  return normalizeCliFlagValue(match?.[1] ?? "");
}

function extractFastMode(command: string): boolean | undefined {
  const serviceTier = command.match(/service_tier=(?:\\?["']?)([A-Za-z0-9_-]+)/i)?.[1]?.toLowerCase();
  if (serviceTier === "fast") return true;
  if (serviceTier === "default" || serviceTier === "standard") return false;
  const featureFastMode = command.match(/features\.fast_mode=(true|false)/i)?.[1]?.toLowerCase();
  if (featureFastMode === "true") return true;
  if (featureFastMode === "false") return false;
  return undefined;
}

/**
 * A launch line as stored is ADE's canonical POSIX rendering on every OS
 * (`resolveCanonicalCommandLineLaunch`), so its `--settings '{…}'` is read
 * with POSIX quoting first; a line in this OS's own quoting is read after.
 */
function extractClaudeFastMode(command: string): boolean | undefined {
  const line = stripLeadingEnvAssignments(command);
  const posix = extractClaudeFastModeFromLine(line, "linux");
  if (posix !== undefined || process.platform !== "win32") return posix;
  return extractClaudeFastModeFromLine(line, "win32");
}

function extractClaudeFastModeFromLine(line: string, platform: "linux" | "win32"): boolean | undefined {
  let parts: string[];
  try {
    parts = parseCommandLine(line, { platform });
  } catch {
    return undefined;
  }
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const inlinePrefix = "--settings=";
    const settings = part === "--settings"
      ? parts[i + 1]
      : part.startsWith(inlinePrefix)
        ? part.slice(inlinePrefix.length)
        : null;
    if (!settings) continue;
    try {
      const parsed = JSON.parse(settings);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const value = (parsed as Record<string, unknown>).fastMode;
        if (value === true) return true;
        if (value === false) return false;
      }
    } catch {
      // Non-JSON --settings values are paths; they do not carry an ADE fast override.
    }
  }
  return undefined;
}

function extractDroidSettings(command: string): Record<string, unknown> | null {
  const match = command.match(/\bprintf\s+%s\s+(.+?)\s+>\s+(?:"\$ADE_DROID_SETTINGS"|'?\$ADE_DROID_SETTINGS'?)/i);
  const encoded = match?.[1]?.trim();
  if (!encoded) return null;
  try {
    const [json] = parseCommandLine(encoded);
    if (!json) return null;
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function droidNativePermissionModeFromSettings(settings: Record<string, unknown> | null): AgentChatDroidPermissionMode | null {
  const defaults = settings?.sessionDefaultSettings;
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) return null;
  const defaultRecord = defaults as Record<string, unknown>;
  const interactionMode = String(defaultRecord.interactionMode ?? "").toLowerCase();
  const autonomyLevel = String(defaultRecord.autonomyLevel ?? "").toLowerCase();
  if (interactionMode === "agi") return "agi";
  if (interactionMode === "spec" || autonomyLevel === "off") return "read-only";
  if (autonomyLevel === "high") return "auto-high";
  if (autonomyLevel === "medium") return "auto-medium";
  if (autonomyLevel === "low") return "auto-low";
  return null;
}

function droidPermissionModeFromSettings(settings: Record<string, unknown> | null): AgentChatPermissionMode | null {
  const nativeMode = droidNativePermissionModeFromSettings(settings);
  if (nativeMode === "read-only" || nativeMode === "agi") return "plan";
  if (nativeMode === "auto-high") return "full-auto";
  if (nativeMode === "auto-medium") return "default";
  if (nativeMode === "auto-low") return "edit";
  return null;
}

function droidStringSetting(settings: Record<string, unknown> | null, key: string): string | null {
  const value = settings?.[key];
  return typeof value === "string" ? normalizeCliFlagValue(value) : null;
}

function droidSpecStringSetting(settings: Record<string, unknown> | null, key: string): string | null {
  const defaults = settings?.sessionDefaultSettings;
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) return null;
  const value = (defaults as Record<string, unknown>)[key];
  return typeof value === "string" ? normalizeCliFlagValue(value) : null;
}

function toolFromCommand(raw: string): TerminalToolType | null {
  const normalized = stripLeadingEnvAssignments(raw).trim().toLowerCase();
  if (/^claude(?:\s|$)/.test(normalized)) return "claude";
  if (/^codex(?:\s|$)/.test(normalized)) return "codex";
  if (/^cursor-agent(?:\s|$)/.test(normalized)) return "cursor-cli";
  if (/^droid(?:\s|$)/.test(normalized)) return "droid";
  if (/^opencode(?:\s|$)/.test(normalized)) return "opencode";
  if (/^qwen(?:\s|$)/.test(normalized)) return "qwen";
  if (/^kimi(?:\s|$)/.test(normalized)) return "kimi";
  if (/^grok(?:\s|$)/.test(normalized)) return "grok";
  if (/^copilot(?:\s|$)/.test(normalized)) return "copilot";
  if (/^pi(?:\s|$)/.test(normalized)) return "pi";
  if (/^devin(?:\s|$)/.test(normalized)) return "devin";
  if (/^agy(?:\s|$)/.test(normalized)) return "antigravity";
  // Muse usually runs as ADE's pinned binary, so its first word is a path.
  const firstWord = normalized.match(/^(?:"[^"]*"|'[^']*'|\S+)/)?.[0] ?? "";
  if (isProviderBinaryCommand(firstWord, "muse")) return "muse";
  return null;
}

export function providerFromTool(toolType: TerminalToolType | null | undefined): TerminalResumeProvider | null {
  if (toolType === "claude" || toolType === "claude-orchestrated" || toolType === "claude-chat") return "claude";
  if (toolType === "codex" || toolType === "codex-orchestrated" || toolType === "codex-chat") return "codex";
  if (toolType === "cursor-cli") return "cursor";
  if (toolType === "droid") return "droid";
  if (toolType === "opencode" || toolType === "opencode-orchestrated" || toolType === "opencode-chat") return "opencode";
  if (toolType === "pi" || toolType === "pi-chat") return "pi";
  if (toolType === "muse" || toolType === "muse-chat") return "muse";
  if (toolType === "qwen" || toolType === "qwen-chat") return "qwen";
  if (toolType === "kimi" || toolType === "kimi-chat") return "kimi";
  if (toolType === "grok" || toolType === "grok-chat") return "grok";
  if (toolType === "copilot" || toolType === "copilot-chat") return "copilot";
  if (toolType === "devin" || toolType === "devin-chat") return "devin";
  if (toolType === "antigravity" || toolType === "antigravity-chat") return "antigravity";
  return null;
}

function extractTrackedCliPermissionMode(command: string, provider: TerminalResumeProvider): AgentChatPermissionMode | undefined {
  const normalized = command.trim().toLowerCase();
  if (provider === "claude") {
    if (normalized.includes("--dangerously-skip-permissions")) return "full-auto";
    if (normalized.includes("--permission-mode acceptedits")) return "edit";
    if (normalized.includes("--permission-mode auto")) return "auto";
    if (normalized.includes("--permission-mode default")) return "default";
    if (normalized.includes("--permission-mode plan")) return "plan";
    return undefined;
  }

  if (provider === "codex") {
    if (normalized.includes("--dangerously-bypass-approvals-and-sandbox") || normalized.includes("--yolo")) return "full-auto";
    if (normalized.includes("--full-auto")) return "default";
    if (normalized.includes("--approve-for-me") || /approvals_reviewer="?auto_review/.test(normalized)) return "auto";
    if (
      (normalized.includes("--ask-for-approval untrusted") || normalized.includes("-a untrusted") || normalized.includes("approval_policy=untrusted"))
      && (normalized.includes("--sandbox workspace-write") || normalized.includes("-s workspace-write") || normalized.includes("sandbox_mode=workspace-write"))
    ) return "edit";
    if (
      (normalized.includes("--ask-for-approval on-request") || normalized.includes("-a on-request") || normalized.includes("approval_policy=on-request"))
      && (normalized.includes("--sandbox read-only") || normalized.includes("-s read-only") || normalized.includes("sandbox_mode=read-only"))
    ) return "plan";
    if (
      (normalized.includes("--ask-for-approval on-request") || normalized.includes("-a on-request") || normalized.includes("approval_policy=on-request"))
      && (normalized.includes("--sandbox workspace-write") || normalized.includes("-s workspace-write") || normalized.includes("sandbox_mode=workspace-write"))
    ) return "default";
    if (normalized.includes("approval_policy=on-failure") || normalized.includes("sandbox_mode=workspace-write")) return "edit";
    if (normalized.includes("approval_policy=untrusted") || normalized.includes("sandbox_mode=read-only")) return "plan";
    if (normalized.includes("approval_policy=") || normalized.includes("sandbox_mode=") || normalized.includes("--ask-for-approval") || normalized.includes("--sandbox")) return "plan";
    return "config-toml";
  }

  if (provider === "cursor") {
    if (normalized.includes("--force") || normalized.includes("--yolo")) return "full-auto";
    if (normalized.includes("--mode plan") || normalized.includes("--plan")) return "plan";
    if (normalized.includes("--auto-review")) return "auto";
    // Edit launches as `--mode ask` (`permissionModeToCursorFlags`).
    if (normalized.includes("--mode ask")) return "edit";
    return "default";
  }

  if (provider === "droid") {
    if (normalized.includes("autonomylevel\":\"high") || normalized.includes("--auto high")) return "full-auto";
    if (normalized.includes("autonomylevel\":\"medium") || normalized.includes("--auto medium")) return "default";
    if (normalized.includes("autonomylevel\":\"low") || normalized.includes("--auto low")) return "edit";
    if (normalized.includes("--skip-permissions-unsafe")) return "full-auto";
    return "plan";
  }

  if (provider === "pi") {
    const tools = extractCliFlagValue(normalized, "--tools")?.split(",").map((entry) => entry.trim()) ?? [];
    if (tools.includes("bash")) return "full-auto";
    if (tools.includes("edit") || tools.includes("write")) return "edit";
    if (tools.length > 0) return "plan";
    // No `--tools` allowlist: Pi's own settings decide (`piToolFlags`). Reading
    // it as `default` would resume the terminal read-only.
    return "config-toml";
  }

  if (provider === "qwen") {
    const approvalMode = extractCliFlagValue(normalized, "--approval-mode")?.toLowerCase();
    if (approvalMode === "yolo" || normalized.includes("--yolo")) return "full-auto";
    if (approvalMode === "auto") return "auto";
    if (approvalMode === "auto-edit") return "edit";
    if (approvalMode === "plan") return "plan";
    if (approvalMode === "default") return "default";
    return "default";
  }

  if (provider === "kimi") {
    // Kimi's `--auto` is its broadest mode (Never Ask) and `--yolo` asks
    // before dangerous commands (`permissionModeToKimiFlags`). A command line
    // from before that mapping reads as the mode it really ran.
    if (/(?:^|\s)--auto(?:\s|$)/.test(normalized)) return "full-auto";
    if (/(?:^|\s)(?:--yolo|-y|--yes|--auto-approve)(?:\s|$)/.test(normalized)) return "auto";
    if (/(?:^|\s)--plan(?:\s|$)/.test(normalized)) return "plan";
    return "default";
  }

  if (provider === "grok") {
    const permission = extractCliFlagValue(normalized, "--permission-mode")?.toLowerCase();
    if (permission === "bypasspermissions") return "full-auto";
    if (permission === "auto") return "auto";
    if (permission === "acceptedits") return "edit";
    if (permission === "plan") return "plan";
    if (permission === "default") return "default";
    return "default";
  }

  if (provider === "antigravity") {
    if (normalized.includes("--dangerously-skip-permissions")) return "full-auto";
    const mode = extractCliFlagValue(normalized, "--mode")?.toLowerCase();
    if (mode === "plan") return "plan";
    if (mode === "accept-edits") return "edit";
    if (mode === "auto") return "auto";
    return "default";
  }

  if (provider === "devin") {
    return legacyPermissionModeFromDevinPermissionMode(extractDevinPermissionMode(command));
  }

  if (provider === "copilot") {
    // Full access launches as `--allow-all` (alias `--yolo`); lines from
    // before 1.0.117 carry `--allow-all-tools`. `--allow-all-paths` and
    // `--allow-all-urls` alone are not full access.
    if (/(?:^|\s)(?:--allow-all|--allow-all-tools|--yolo)(?:\s|=|$)/.test(normalized)) return "full-auto";
    if (normalized.includes("--deny-tool=write") && normalized.includes("--deny-tool=shell")) return "plan";
    if (normalized.includes("--allow-tool=write")) return "edit";
    return "default";
  }

  if (provider === "muse") {
    return legacyPermissionModeFromMusePermissionMode(extractMusePermissionMode(command)) ?? "config-toml";
  }

  if (provider === "opencode") {
    // No intent means ADE set no policy: the user's own OpenCode config rules.
    return readOpenCodeLaunchIntent(command)?.permissionMode ?? "config-toml";
  }

  return undefined;
}

/** The Muse approval mode a launch line sets, read back from the flags ADE writes. */
function extractMusePermissionMode(command: string): AgentChatMusePermissionMode | undefined {
  const normalized = command.toLowerCase();
  if (/(?:^|\s)--yolo(?:\s|$)/.test(normalized)) return "allowAll";
  const profile = extractCliFlagValue(normalized, "--permission-profile");
  if (profile === ":read-only") return "denyUnmatched";
  if (profile === ":unrestricted") return "allowAll";
  if (profile === ":ask-me") return "promptUnmatched";
  if (profile === ":auto-review") return "onRequest";
  const approvalMode = extractCliFlagValue(normalized, "--approval-mode");
  if (approvalMode === "never") return "allowAll";
  if (approvalMode === "on-request") return "onRequest";
  if (approvalMode === "untrusted") return "promptUnmatched";
  return undefined;
}

/**
 * The Devin mode a launch line sets: Ask and Plan are an `/ask` or `/plan`
 * first message after `--` (`devinFirstMessageForMode`), the rest Devin's own
 * `--permission-mode` value (`dangerous` is Bypass).
 */
function extractDevinPermissionMode(command: string): AgentChatDevinPermissionMode | undefined {
  const normalized = command.toLowerCase();
  const firstMessageMode = normalized.match(/(?:^|\s)--\s+(?:\$?['"])?\/(ask|plan)(?=\\n|\n|['"\s]|$)/)?.[1];
  if (firstMessageMode === "ask" || firstMessageMode === "plan") return firstMessageMode;
  const flag = extractCliFlagValue(normalized, "--permission-mode");
  if (flag === "dangerous" || flag === "bypass") return "bypass";
  if (flag === "normal" || flag === "accept-edits" || flag === "smart") return flag;
  return undefined;
}

export function parseTrackedCliLaunchConfig(
  startupCommand: string,
  toolType: TerminalToolType | null | undefined,
): TerminalResumeLaunchConfig | null {
  const provider = providerFromTool(toolType);
  if (!provider) return null;
  const normalized = startupCommand.trim();
  if (!normalized.length) return null;

  const droidSettings = provider === "droid" ? extractDroidSettings(normalized) : null;
  const droidPermissionMode = provider === "droid"
    ? droidNativePermissionModeFromSettings(droidSettings)
    : null;
  const musePermissionMode = provider === "muse" ? extractMusePermissionMode(normalized) ?? null : null;
  const devinPermissionMode = provider === "devin" ? extractDevinPermissionMode(normalized) ?? null : null;
  const permissionMode = droidPermissionModeFromSettings(droidSettings)
    ?? extractTrackedCliPermissionMode(normalized, provider);
  const openCodeIntent = provider === "opencode" ? readOpenCodeLaunchIntent(normalized) : null;
  const model = droidStringSetting(droidSettings, "model")
    ?? droidSpecStringSetting(droidSettings, "specModeModel")
    ?? openCodeIntent?.model
    ?? extractCliFlagValue(normalized, "--model")
    // `-m` is the short `--model` for these CLIs (Codex and OpenCode too), so
    // a launch that used it records its model as well.
    ?? (provider === "qwen" || provider === "kimi" || provider === "grok" || provider === "codex" || provider === "opencode"
      ? extractCliFlagValue(normalized, "-m")
      : null);
  const reasoningEffort = droidStringSetting(droidSettings, "reasoningEffort")
    ?? droidSpecStringSetting(droidSettings, "specModeReasoningEffort")
    ?? (provider === "codex"
    ? extractCodexReasoningEffort(normalized)
    : provider === "opencode"
      ? openCodeIntent?.reasoningEffort ?? null
      : (extractCliFlagValue(normalized, provider === "pi" ? "--thinking" : "--effort")
        ?? extractCliFlagValue(normalized, "--reasoning-effort")));
  const fastMode = provider === "codex"
    ? extractFastMode(normalized)
    : provider === "claude"
      ? extractClaudeFastMode(normalized)
      : undefined;

  if (provider === "claude") {
    const effectivePermissionMode = permissionMode ?? "default";
    let claudePermissionMode: AgentChatClaudePermissionMode;
    if (effectivePermissionMode === "full-auto") {
      claudePermissionMode = "bypassPermissions";
    } else if (effectivePermissionMode === "edit") {
      claudePermissionMode = "acceptEdits";
    } else if (effectivePermissionMode === "auto" || effectivePermissionMode === "plan") {
      claudePermissionMode = effectivePermissionMode;
    } else {
      claudePermissionMode = "default";
    }
    return {
      permissionMode: effectivePermissionMode,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
      claudePermissionMode,
    };
  }

  if (provider === "codex") {
    const base = {
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
    };
    const codexPolicies: Record<string, { codexApprovalPolicy: AgentChatCodexApprovalPolicy; codexSandbox: AgentChatCodexSandbox }> = {
      "full-auto": { codexApprovalPolicy: "never", codexSandbox: "danger-full-access" },
      edit: { codexApprovalPolicy: "untrusted", codexSandbox: "workspace-write" },
      default: { codexApprovalPolicy: "on-request", codexSandbox: "workspace-write" },
      plan: { codexApprovalPolicy: "on-request", codexSandbox: "read-only" },
      auto: { codexApprovalPolicy: "auto-review", codexSandbox: "workspace-write" },
    };
    const policy = permissionMode ? codexPolicies[permissionMode] : undefined;
    if (policy) {
      return { permissionMode, ...base, ...policy, codexConfigSource: "flags" };
    }
    return { permissionMode: "config-toml", ...base, codexConfigSource: "config-toml" };
  }

  return {
    ...(permissionMode ? { permissionMode } : {}),
    ...(droidPermissionMode ? { droidPermissionMode } : {}),
    ...(musePermissionMode ? { musePermissionMode } : {}),
    ...(devinPermissionMode ? { devinPermissionMode } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
  };
}

function extractWrappedProviderCommand(command: string, binary: string): string {
  const escaped = binary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = command.match(new RegExp(String.raw`(?:^|&&\s+|;\s+)(${escaped}\b[^;&|]*)`, "i"));
  return match?.[1] ?? command;
}

const ACP_RESUME_SELECTORS: Record<PreassignedSessionIdProvider, { withTarget: readonly string[]; latest: readonly string[] }> = {
  qwen: { withTarget: ["-r", "--resume"], latest: ["-c", "--continue"] },
  grok: { withTarget: ["-r", "--resume"], latest: ["-c", "--continue"] },
  copilot: { withTarget: ["-r", "--resume"], latest: ["--continue"] },
};

/**
 * Qwen, Grok, and Copilot resume targets. A pre-assigned id (`--session-id` /
 * Grok `-s`) names the session this launch runs — a fresh launch, or the
 * forked copy of a Grok resume — so it wins over any resume selector. A fork
 * without one mints its own id, so the source id it resumes from is NOT this
 * launch's target.
 */
function parseAcpResumeTarget(provider: PreassignedSessionIdProvider, command: string): string | null | undefined {
  let parts: string[];
  try {
    parts = parseCommandLine(command);
  } catch {
    return undefined;
  }
  if (parts[0]?.toLowerCase() !== provider) return undefined;
  const args = parts.slice(1);
  const assigned = preassignedSessionIdInArgs(provider, args);
  if (assigned) return sanitizeResumeTargetId(assigned) ?? undefined;
  const { withTarget, latest } = ACP_RESUME_SELECTORS[provider];
  const resumeIndex = args.findIndex((part) => {
    const lower = part.toLowerCase();
    return withTarget.includes(part)
      || latest.includes(part)
      || lower.startsWith("--resume=")
      || lower.startsWith("-r=");
  });
  if (resumeIndex < 0) return undefined;
  if (args.includes("--fork-session")) return null;
  const selector = args[resumeIndex]!;
  const lower = selector.toLowerCase();
  const inlineTarget = lower.startsWith("--resume=")
    ? selector.slice("--resume=".length)
    : lower.startsWith("-r=")
      ? selector.slice(3)
      : null;
  const next = args[resumeIndex + 1];
  const raw = inlineTarget ?? (
    withTarget.includes(selector) && next && !next.startsWith("-")
      ? next
      : null
  );
  if (raw == null) return null;
  return sanitizeResumeTargetId(raw) ?? undefined;
}

/**
 * `claude --resume <source> --fork-session [--session-id <new>]` runs a NEW
 * conversation: its target is the pre-assigned id when present, else unknown.
 * Returning `<source>` would make a later resume reopen the original.
 */
function parseClaudeForkResumeTarget(command: string): string | null | undefined {
  let parts: string[];
  try {
    parts = parseCommandLine(command);
  } catch {
    return undefined;
  }
  if (parts[0]?.toLowerCase() !== "claude" || !parts.includes("--fork-session")) return undefined;
  const args = parts.slice(1);
  const resumes = args.some((arg) =>
    arg === "--resume" || arg === "-r" || arg === "--continue" || arg === "-c"
    || arg.startsWith("--resume=") || arg.startsWith("--continue="),
  );
  if (!resumes) return undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const raw = arg === "--session-id"
      ? args[index + 1]
      : arg.startsWith("--session-id=") ? arg.slice("--session-id=".length) : undefined;
    if (raw !== undefined) return sanitizeResumeTargetId(raw) ?? null;
  }
  return null;
}

function parseProviderResumeTarget(provider: TerminalResumeProvider, command: string): string | null | undefined {
  if (provider === "claude") {
    const fork = parseClaudeForkResumeTarget(command);
    if (fork !== undefined) return fork;
    const match = command.match(/^claude(?:(?:\s+--[^\s]+)(?:\s+[^\s]+)?)*\s+(?:--resume|-r|resume)(?:\s+([^\s]+))?(?:\s|$)/i);
    if (!match) return undefined;
    if (match[1] == null) return null;
    return sanitizeResumeTargetId(match[1]) ?? undefined;
  }

  if (provider === "codex") {
    let parts: string[];
    try {
      parts = parseCommandLine(command);
    } catch {
      return undefined;
    }
    if (parts[0]?.toLowerCase() !== "codex") return undefined;
    const resumeIndex = parts.findIndex((part, index) => index > 0 && part.toLowerCase() === "resume");
    if (resumeIndex < 0) return undefined;
    const raw = parts[resumeIndex + 1];
    if (raw == null) return null;
    return sanitizeResumeTargetId(raw) ?? undefined;
  }

  if (provider === "cursor") {
    const match = command.match(/^cursor-agent\b.*?(?:--resume(?:=|\s+)([^\s]+)|--continue\b|\bresume\b)(?:\s|$)/i);
    if (!match) return undefined;
    if (match[1] == null) return null;
    return sanitizeResumeTargetId(match[1]) ?? undefined;
  }

  if (provider === "droid") {
    const droidCommand = extractWrappedProviderCommand(command, "droid");
    const match = droidCommand.match(
      /^droid\b.*?(?:--resume(?:=|\s+)?([^;\s]+)?|-r\s+([^;\s]+)|\bexec\b.*?(?:--session-id|-s)\s+([^;\s]+))(?=\s*(?:[;&]|$))/i,
    );
    if (!match) return undefined;
    const raw = match[1] ?? match[2] ?? match[3];
    if (raw == null) return null;
    return sanitizeResumeTargetId(raw) ?? undefined;
  }

  if (provider === "grok" || provider === "qwen" || provider === "copilot") {
    return parseAcpResumeTarget(provider, command);
  }

  if (provider === "muse") {
    let parts: string[];
    try {
      parts = parseCommandLine(command);
    } catch {
      return undefined;
    }
    if (!isProviderBinaryCommand(parts[0], "muse")) return undefined;
    // `resume` is position-independent among Muse's root flags. A bare
    // `resume` (picker) or `resume --last` names no session ADE can own.
    const resumeIndex = parts.findIndex((part, index) => index > 0 && part === "resume");
    if (resumeIndex < 0) return undefined;
    const raw = parts[resumeIndex + 1];
    if (raw == null || raw.startsWith("-")) return null;
    return sanitizeResumeTargetId(raw) ?? undefined;
  }

  if (provider === "antigravity") {
    let parts: string[];
    try {
      parts = parseCommandLine(command);
    } catch {
      return undefined;
    }
    if (parts[0]?.toLowerCase() !== "agy") return undefined;
    // `--conversation <id>` (or `=<id>`) names one conversation, which the
    // TUI prints on exit; `-c`/`--continue` is the latest one, not an id.
    for (let index = 1; index < parts.length; index += 1) {
      const part = parts[index]!;
      if (part.toLowerCase().startsWith("--conversation=")) {
        return sanitizeResumeTargetId(part.slice("--conversation=".length)) ?? undefined;
      }
      if (part === "--conversation") {
        const next = parts[index + 1];
        return next && !next.startsWith("-") ? sanitizeResumeTargetId(next) ?? undefined : undefined;
      }
    }
    return parts.some((part, index) => index > 0 && (part === "-c" || part === "--continue")) ? null : undefined;
  }

  if (provider === "devin") {
    let parts: string[];
    try {
      parts = parseCommandLine(command);
    } catch {
      return undefined;
    }
    if (!isProviderBinaryCommand(parts[0], "devin")) return undefined;
    // `--resume <id>` / `-r <id>` names one session; `--continue` / `-c` is
    // the latest one here. Nothing after `--` is a flag (the first message).
    const separator = parts.indexOf("--");
    const flags = separator > 0 ? parts.slice(1, separator) : parts.slice(1);
    const resumeIndex = flags.findIndex((part) => part === "--resume" || part === "-r" || part.startsWith("--resume="));
    if (resumeIndex >= 0) {
      const selector = flags[resumeIndex]!;
      const raw = selector.startsWith("--resume=") ? selector.slice("--resume=".length) : flags[resumeIndex + 1];
      if (!raw || raw.startsWith("-")) return null;
      return sanitizeResumeTargetId(raw) ?? undefined;
    }
    return flags.some((part) => part === "-c" || part === "--continue") ? null : undefined;
  }

  if (provider === "kimi") {
    let parts: string[];
    try {
      parts = parseCommandLine(command);
    } catch {
      return undefined;
    }
    if (parts[0]?.toLowerCase() !== "kimi") return undefined;
    const sessionIndex = parts.findIndex((part, index) =>
      index > 0 && (part === "-S" || part === "--session" || part.toLowerCase().startsWith("--session=")),
    );
    const continueIndex = parts.findIndex((part, index) => index > 0 && part === "-c");
    const resumeIndex = sessionIndex >= 0 ? sessionIndex : continueIndex;
    if (resumeIndex < 0) return undefined;
    if (resumeIndex === continueIndex && sessionIndex < 0) return null;
    const selector = parts[resumeIndex]!;
    const inlineTarget = selector.toLowerCase().startsWith("--session=")
      ? selector.slice("--session=".length)
      : null;
    const next = parts[resumeIndex + 1];
    const raw = inlineTarget ?? (next && !next.startsWith("-") ? next : null);
    if (raw == null) return null;
    return sanitizeResumeTargetId(raw) ?? undefined;
  }

  const match = (provider === "pi"
    ? command.match(/^pi\b.*?(?:--session(?:=|\s+)([^\s]+)|--continue\b|-c\b|-r\b)(?:\s|$)/i)
    : command.match(/^opencode\b.*?(?:--session(?:=|\s+)([^\s]+)|-s\s+([^\s]+)|--continue\b|-c\b)(?:\s|$)/i));
  if (!match) return undefined;
  const raw = match[1] ?? match[2];
  if (raw == null) return null;
  return sanitizeResumeTargetId(raw) ?? undefined;
}

export function parseTrackedCliResumeCommand(
  raw: string | null | undefined,
  preferredTool?: TerminalToolType | null,
): { provider: TerminalResumeProvider; targetId: string | null } | null {
  const normalized = normalizeCommand(raw ?? "");
  if (!normalized) return null;

  const command = stripLeadingEnvAssignments(normalized);
  const cmdTool = toolFromCommand(command);
  const provider = cmdTool ? providerFromTool(cmdTool) : providerFromTool(preferredTool);
  if (!provider) return null;

  const target = parseProviderResumeTarget(provider, command);
  if (target === undefined) return null;
  return { provider, targetId: target };
}

export function buildTrackedCliResumeCommand(
  metadata: TerminalResumeMetadata | null | undefined,
  overrides: {
    model?: string | null;
    reasoningEffort?: string | null;
    fastMode?: boolean | null;
    permissionMode?: AgentChatPermissionMode | null;
    prompt?: string | null;
    codexComputerUse?: { command: string; args?: readonly string[] } | null;
  } = {},
): string | null {
  if (!metadata) return null;
  return buildCanonicalTrackedCliResumeCommand(metadata, overrides);
}

function canonicalizePreferredTool(preferredTool: TerminalToolType | null | undefined): TerminalToolType | null | undefined {
  if (preferredTool === "claude-orchestrated") return "claude";
  if (preferredTool === "codex-orchestrated") return "codex";
  if (preferredTool === "opencode-orchestrated") return "opencode";
  return preferredTool;
}

function prefersTool(raw: string, preferredTool: TerminalToolType | null | undefined): boolean {
  const canonicalPreferredTool = canonicalizePreferredTool(preferredTool);
  if (!canonicalPreferredTool) return true;
  const cmdTool = toolFromCommand(raw);
  if (!cmdTool) return true;
  return cmdTool === canonicalPreferredTool;
}

export function normalizeResumeCommand(
  raw: string | null | undefined,
  preferredTool?: TerminalToolType | null,
): string | null {
  const normalized = normalizeCommand(raw ?? "");
  if (!normalized) return null;
  if (!prefersTool(normalized, preferredTool)) return null;

  const command = stripLeadingEnvAssignments(normalized);
  if (/^claude\s+/i.test(command)) {
    return command
      .replace(/^claude\s+resume\b/i, "claude --resume")
      .replace(/^claude\s+-r\b/i, "claude --resume");
  }
  return normalized;
}

export function defaultResumeCommandForTool(toolType: TerminalToolType | null | undefined): string | null {
  if (toolType === "claude" || toolType === "claude-orchestrated") return "claude --resume";
  if (toolType === "codex" || toolType === "codex-orchestrated") return "codex resume";
  // Null for Cursor too, for the same reason as Pi below: `--continue` reopens
  // the most recent chat, which need not be this terminal's.
  if (toolType === "cursor-cli") return null;
  if (toolType === "droid") return "droid --resume";
  if (toolType === "opencode" || toolType === "opencode-orchestrated") return "opencode --continue";
  if (toolType === "qwen") return "qwen --continue";
  if (toolType === "kimi") return "kimi -c";
  if (toolType === "grok") return "grok -c";
  if (toolType === "copilot") return "copilot --continue";
  // Deliberately null for Pi. `pi --continue` means "the most recent session
  // for this directory", and since ADE chat and the tracked CLI share one
  // native Pi store that can be another terminal's session or a chat's — a
  // fresh terminal reopened a four-day-old transcript this way. Pi is resumed
  // only by a session id ADE actually captured for that terminal.
  if (toolType === "pi") return null;
  // Null for Muse for the same reason: `muse resume --last` is "the most
  // recent session in this workspace", which can be an ADE chat's.
  if (toolType === "muse") return null;
  // Null for Antigravity too: `agy -c` is the latest conversation on the
  // machine, which can be a chat's. The TUI prints its own id on exit.
  if (toolType === "antigravity") return null;
  return null;
}

/** Strip ANSI escape codes so resume-command regexes can match TUI output. */
function stripAnsiCodes(text: string): string {
  return text.replace(/\x1b\[[0-9;?=><]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]/g, "");
}

export function extractResumeCommandFromOutput(
  text: string,
  preferredTool?: TerminalToolType | null
): string | null {
  if (!text.trim()) return null;

  const cleaned = stripAnsiCodes(text);
  const candidates = [
    ...Array.from(cleaned.matchAll(RESUME_BACKTICK_REGEX)).map((m) => m[1] ?? ""),
    // Devin's hint spans two lines, so it is read before the per-line split.
    ...(cleaned.includes("resumes this session")
      ? Array.from(cleaned.matchAll(DEVIN_EXIT_RESUME_HINT_REGEX)).map((m) => `devin --resume ${m[1] ?? ""}`)
      : []),
    ...cleaned
      .split(/\r?\n/)
      .flatMap((line) => {
        const trimmed = line.trim();
        if (!trimmed) return [];
        const museExit = trimmed.match(MUSE_EXIT_RESUME_HINT_REGEX)?.[1];
        if (museExit) return [museExit];
        const museResumed = trimmed.match(MUSE_RESUMED_SESSION_REGEX)?.[1];
        if (museResumed) return [`muse resume ${museResumed}`];
        const cursorExit = trimmed.match(CURSOR_EXIT_RESUME_HINT_REGEX)?.[1];
        if (cursorExit) return [`cursor-agent --resume=${cursorExit.toLowerCase()}`];
        const hinted = trimmed.match(RESUME_HINT_PREFIX_REGEX)?.[1]?.trim();
        if (hinted && toolFromCommand(hinted)) return [hinted];
        const command = (
          trimmed.match(RESUME_COMMAND_LINE_REGEX)
          ?? trimmed.match(RESUME_NATIVE_ACP_COMMAND_LINE_REGEX)
        )?.[1]?.trim();
        return command ? [command] : [];
      }),
  ];

  for (const candidate of candidates) {
    const normalized = normalizeResumeCommand(candidate, preferredTool);
    if (normalized && parseTrackedCliResumeCommand(normalized, preferredTool)) {
      return normalized;
    }
  }

  return null;
}

// The agent-state OSC that agent CLIs emit on every change, e.g. Codex 0.167:
// `ESC ] 7501 ; state=idle:app=codex ST`. Values seen: working, idle, done,
// blocked, error, clear. Pairs after `state` are `key=value` joined by `:`
// (`kind=permission`, `app=muse`, `id=<child>`, `msg=…`).
const OSC_7501_STATE_REGEX = /\x1b\]7501;state=([A-Za-z_-]+)([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
// The support probe a CLI sends before it reports (`ESC ] 7501 ; ? ST`).
const OSC_7501_QUERY_REGEX = /\x1b\]7501;\?[^\x07\x1b]*(?:\x07|\x1b\\)/;
const OSC_7501_PREFIX = "\x1b]7501;";
const OSC_7501_CARRY_CHARS = 160;

/** One main-agent OSC 7501 report: its state and, for `blocked`, what it waits on. */
export type AgentCliStateReport = { state: string; kind: string | null };

/**
 * The agent-state reports in `carry + chunk`, oldest first (`state` is the
 * newest), and what to carry into the next chunk: only an unfinished report
 * (or the start of one) at the end, so a report split across two chunks is
 * still read and a finished one is not. Every report is returned because one
 * chunk can hold a whole turn (`working` then `done`), and reading only the
 * last would lose the turn.
 *
 * A report with an `id` pair is a child agent's (Kimi, Muse and Grok report
 * each subagent beside the main agent), so it is left out: a subagent that
 * finishes does not end the main turn. `queried` is true when the chunk holds
 * the CLI's support probe.
 */
export function agentCliStateFromChunk(
  carry: string,
  chunk: string,
): { state: string | null; states: string[]; reports: AgentCliStateReport[]; queried: boolean; carry: string } {
  const text = carry + chunk;
  const states: string[] = [];
  const reports: AgentCliStateReport[] = [];
  let consumedTo = 0;
  for (const match of text.matchAll(OSC_7501_STATE_REGEX)) {
    consumedTo = (match.index ?? 0) + match[0].length;
    const reported = (match[1] ?? "").toLowerCase();
    const pairs = new Map<string, string>();
    for (const pair of (match[2] ?? "").split(":")) {
      const eq = pair.indexOf("=");
      if (eq > 0) pairs.set(pair.slice(0, eq).toLowerCase(), pair.slice(eq + 1));
    }
    if (!reported || pairs.has("id")) continue;
    states.push(reported);
    reports.push({ state: reported, kind: pairs.get("kind")?.toLowerCase() || null });
  }
  const state = states[states.length - 1] ?? null;
  const queried = OSC_7501_QUERY_REGEX.test(text);
  const open = text.lastIndexOf(OSC_7501_PREFIX);
  if (open >= consumedTo && open >= 0) {
    const rest = text.slice(open);
    return { state, states, reports, queried, carry: rest.length <= OSC_7501_CARRY_CHARS && !/[\x07]|\x1b\\/.test(rest) ? rest : "" };
  }
  for (let len = Math.min(OSC_7501_PREFIX.length - 1, text.length); len > 0; len -= 1) {
    if (text.endsWith(OSC_7501_PREFIX.slice(0, len))) return { state, states, reports, queried, carry: text.slice(-len) };
  }
  return { state, states, reports, queried, carry: "" };
}

export function runtimeStateFromOsc133Chunk(
  chunk: string,
  previous: TerminalRuntimeState,
  onMarker?: (marker: "A" | "B" | "C" | "D") => void,
): TerminalRuntimeState {
  let next = previous;
  if (!chunk || !chunk.includes("\x1b]133;")) return next;
  for (const match of chunk.matchAll(OSC_133_REGEX)) {
    const marker = (match[1] ?? "").toUpperCase();
    onMarker?.(marker as "A" | "B" | "C" | "D");
    if (marker === "B" || marker === "C") {
      next = "running";
    }
  }
  return next;
}
