// ---------------------------------------------------------------------------
// Shared permission option definitions used by chat, PR resolver, and
// automation UIs to keep per-provider permission choices in sync.
// ---------------------------------------------------------------------------

import type { AgentChatPermissionMode, ChatSurfaceProfile } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";

export type SafetyLevel = "safe" | "semi-auto" | "full-auto" | "danger" | "custom";

export type PermissionOption = {
  value: AgentChatPermissionMode;
  label: string;
  shortDesc: string;
  detail: string;
  allows: string[];
  gates?: string[];
  blocks?: string[];
  warning?: string;
  safety: SafetyLevel;
};

function normalizePermissionFamily(family: string): string {
  if (family === "claude") return "anthropic";
  if (family === "codex") return "openai";
  return family;
}

/**
 * Model families ADE drives over the Agent Client Protocol.
 *
 * They share one permission vocabulary because they share one host: the
 * permission round-trip is `session/request_permission` in every dialect, and
 * ADE writes an abstract posture that each dialect maps to its own flags. So
 * they get one permission key and one option list, not four.
 */
const ACP_PERMISSION_FAMILIES: ReadonlySet<string> = new Set([
  "qwen",
  "moonshot",
  "xai",
  "github-copilot",
  // agy 1.5 has `plan` and `auto`; Full access is ADE answering each request.
  "antigravity",
]);

export function resolvePersistentIdentityGuardedPermissionMode(opts: {
  family: string;
  isCliWrapped: boolean;
}): AgentChatPermissionMode {
  const family = normalizePermissionFamily(opts.family);
  return opts.isCliWrapped && family === "anthropic" ? "default" : "edit";
}

export function normalizePermissionModeForProfile(opts: {
  profile?: ChatSurfaceProfile;
  family: string;
  isCliWrapped: boolean;
  mode?: AgentChatPermissionMode;
}): AgentChatPermissionMode {
  if (opts.profile !== "persistent_identity") {
    return opts.mode ?? "plan";
  }
  if (opts.mode === "full-auto") {
    return "full-auto";
  }
  return resolvePersistentIdentityGuardedPermissionMode(opts);
}

/**
 * Return the list of permission options appropriate for a given model family.
 *
 * @param opts.family   - ProviderFamily string (e.g. "anthropic", "openai", …)
 * @param opts.isCliWrapped - whether the model is invoked through a CLI wrapper
 */
export function getPermissionOptions(opts: {
  family: string;
  isCliWrapped: boolean;
  profile?: ChatSurfaceProfile;
}): PermissionOption[] {
  if (opts.profile === "persistent_identity") {
    const guardedMode = resolvePersistentIdentityGuardedPermissionMode(opts);
    return [
      {
        value: guardedMode,
        label: "Default",
        shortDesc: "Persistent session with the backend's default guardrails",
        detail: "Run this long-lived identity with the active backend's default operating mode. The agent keeps session continuity, but sensitive actions still respect the provider's normal safety checks.",
        allows: ["Persistent session continuity", "Normal model/tool access for this identity"],
        gates: ["Sensitive writes or commands according to the active backend"],
        safety: "semi-auto",
      },
      {
        value: "full-auto",
        label: "Full Access",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: "Run this long-lived identity with full access. This is the trusted persistent-operator mode for a project operator that can work continuously without per-action permission prompts.",
        allows: ["All configured tools for this session", "Model switches that follow the surface's chat policy while keeping the same identity"],
        warning: "Use this when you want the agent to operate as a trusted persistent teammate.",
        safety: "danger",
      },
    ];
  }

  // Claude CLI models (anthropic)
  if (opts.isCliWrapped && opts.family === "anthropic") {
    return [
      {
        value: "default",
        label: "Manual",
        shortDesc: "Prompts before each tool type on first use",
        detail: "Standard behavior. Read operations are free; writes, edits, and Bash commands require your approval on first use per session.",
        allows: ["File reads", "Grep / Glob / LS", "Plan generation"],
        gates: ["File writes & edits", "Bash commands", "WebFetch / WebSearch", "Subagent (Task) spawning"],
        safety: "safe",
      },
      {
        value: "auto",
        label: "Auto",
        shortDesc: "Claude judges each tool call",
        detail: "Claude judges each tool call. Uses a model classifier instead of asking you.",
        allows: ["Claude-classified safe tool calls"],
        gates: ["Tool calls Claude classifies as needing review"],
        safety: "semi-auto",
      },
      {
        value: "edit",
        label: "Accept Edits",
        shortDesc: "File ops auto-approved; shell still gates",
        detail: "Read, Write, Edit, and MultiEdit are auto-approved for the session. Bash, WebFetch, and Task spawning still require manual approval on first invocation.",
        allows: ["File reads", "File writes & edits", "Grep / Glob / LS"],
        gates: ["Bash commands", "WebFetch / WebSearch", "Subagent (Task) spawning"],
        safety: "semi-auto",
      },
      {
        value: "plan",
        label: "Plan",
        shortDesc: "Read-only - no file edits",
        detail: "Analysis-only mode. Claude can read files, search the codebase, run exploratory commands with normal approvals, and produce an implementation plan - but cannot write or edit files.",
        allows: ["Read", "Grep", "Glob", "LS", "Exploratory Bash with approval"],
        blocks: ["Write", "Edit", "MultiEdit"],
        safety: "safe",
      },
      {
        value: "full-auto",
        label: "Bypass",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: "Every Claude Code tool runs without asking, anywhere on this computer, and commands run outside any sandbox (a Bash sandbox turned on in your Claude settings is turned off for this session). Only an organization's managed settings can still limit it.",
        allows: ["All tools \u2014 unrestricted", "Files and commands outside the lane", "Network access"],
        warning: "\u26a0 Only safe in containers, VMs, or sandboxed environments where actions can be reverted.",
        safety: "danger",
      },
    ];
  }

  // Codex CLI (openai)
  if (opts.isCliWrapped && opts.family === "openai") {
    return [
      {
        value: "default",
        label: "Default permissions",
        shortDesc: "Codex's default permission preset",
        detail: "Workspace-write sandbox with approval policy set to on-request. Codex can read, edit, and run commands in the workspace, and its commands can reach the network; it asks before editing outside the workspace.",
        allows: ["File reads", "File writes & patches inside the workspace", "Shell commands in workspace-write sandbox", "Network access"],
        gates: ["Edits outside the workspace"],
        safety: "semi-auto",
      },
      {
        value: "edit",
        label: "Edit mode",
        shortDesc: "Auto-approve trusted workspace changes",
        detail: "Workspace-write sandbox with approval policy set to untrusted. Codex can read, edit, and run trusted workspace commands; untrusted operations still ask before running.",
        allows: ["File reads", "Trusted file writes & patches inside the workspace", "Trusted shell commands in workspace-write sandbox", "Network access"],
        gates: ["Untrusted operations", "Edits outside the workspace"],
        safety: "semi-auto",
      },
      {
        value: "auto",
        label: "Auto",
        shortDesc: "Codex's reviewer answers for you",
        detail: "Workspace-write sandbox, with Codex's own reviewer answering the requests that would stop and ask you. It allows low-risk work and refuses the rest.",
        allows: ["File reads", "File writes & patches inside the workspace", "Shell commands in workspace-write sandbox", "Network access"],
        gates: ["Requests Codex's reviewer refuses"],
        safety: "semi-auto",
      },
      {
        value: "plan",
        label: "Plan mode",
        shortDesc: "Safe read-only browsing",
        detail: "Read-only sandbox with approval policy set to on-request. Codex can read files and answer questions, and in a chat its commands reach the network; it needs approval to make edits or run commands that write.",
        allows: ["File exploration", "Code search", "Plan generation", "Network access"],
        gates: ["File writes & patches", "Shell commands that write"],
        safety: "safe",
      },
      {
        value: "full-auto",
        label: "Full access",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: "No sandbox, no prompts, no limits. Codex runs shell commands and applies patches anywhere on this computer without asking. Use only in an externally sandboxed environment.",
        allows: ["shell \u2014 unrestricted", "apply_patch \u2014 unrestricted", "Network access"],
        warning: "\u26a0 Removes all sandboxing. Only safe in trusted, isolated environments.",
        safety: "danger",
      },
      {
        value: "config-toml",
        label: "Custom (config.toml)",
        shortDesc: "No flags passed - uses config.toml",
        detail: "No --ask-for-approval or --sandbox flags are passed to the Codex runtime. Runtime behavior is controlled by Codex config files (for example, ~/.codex/config.toml).",
        allows: ["Determined by config.toml"],
        gates: [],
        safety: "custom",
      },
    ];
  }

  // Factory Droid CLI
  if (opts.isCliWrapped && opts.family === "factory") {
    return [
      {
        value: "plan",
        label: "Plan",
        shortDesc: "Droid reads and plans first",
        detail: "Launches Droid without --auto. Best for inspection, planning, and low-risk review work.",
        allows: ["File reads", "Code search", "Plan generation"],
        gates: ["File writes", "Shell commands"],
        safety: "safe",
      },
      {
        value: "edit",
        label: "Auto low",
        shortDesc: "Droid with --auto low",
        detail: "Allows safe file edits and non-destructive operations while keeping Droid on its lower-risk autonomy tier.",
        allows: ["File reads", "File writes in project scope"],
        gates: ["Higher-risk operations per Droid policy"],
        safety: "semi-auto",
      },
      {
        value: "default",
        label: "Auto medium",
        shortDesc: "Droid with --auto medium",
        detail: "Allows local development operations such as package installs, builds, tests, and local git commands.",
        allows: ["Project file edits", "Builds and tests", "Local development commands"],
        gates: ["Production changes", "sudo", "git push", "Sensitive operations"],
        safety: "semi-auto",
      },
      {
        value: "full-auto",
        label: "Auto high",
        shortDesc: "Droid's top autonomy, no prompts in chat",
        detail: `Droid with --auto high, its top autonomy. In a chat ${BRAND.NAME} also allows each command Droid would still ask about. In a terminal Droid still asks before commands on its own denylist: its terminal has no switch that turns that off (--skip-permissions-unsafe is only for droid exec).`,
        allows: ["Every tool and command in chat", "Every command but Droid's denylist in a terminal"],
        warning: "\u26a0 Review Droid permissions and Factory docs before enabling.",
        safety: "danger",
      },
    ];
  }

  // Meta Muse Code. The generic words map onto Muse's own approval modes
  // (`musePermissionModeFromLegacyPermissionMode`): plan -> denyUnmatched,
  // edit -> promptUnmatched, default -> onRequest, full-auto -> allowAll.
  if (opts.isCliWrapped && opts.family === "muse") {
    return [
      {
        value: "plan",
        label: "Read-only",
        shortDesc: "Muse refuses unmatched tool calls",
        detail: `Muse's denyUnmatched mode, plus ${BRAND.NAME}'s plan guidance in chat. Muse refuses any tool call its rules do not already allow.`,
        allows: ["File reads", "Code search", "Plan generation"],
        gates: ["File writes", "Shell commands"],
        safety: "safe",
      },
      {
        value: "edit",
        label: "Ask",
        shortDesc: "Muse asks before unmatched tool calls",
        detail: "Muse's promptUnmatched mode. Muse asks before any tool call its rules do not already allow.",
        allows: ["File reads", "Tool calls your Muse rules allow"],
        gates: ["Every other tool call"],
        safety: "semi-auto",
      },
      {
        value: "default",
        label: "Auto",
        shortDesc: "Muse's default approval mode",
        detail: "Muse's onRequest mode: sandboxed work runs, and Muse asks when it needs more.",
        allows: ["File reads", "Sandboxed edits and commands"],
        gates: ["Work outside the sandbox"],
        safety: "semi-auto",
      },
      {
        value: "full-auto",
        label: "Full access",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: "Muse's allowAll mode with its sandbox off (--disable-sandbox): Muse never asks, and commands run unconfined, so Windows needs no sandbox setup.",
        allows: ["Every tool call", "Commands outside the sandbox"],
        warning: "\u26a0 Muse never asks. Only safe in trusted, isolated environments.",
        safety: "danger",
      },
    ];
  }

  // Cursor Agent CLI
  if (opts.isCliWrapped && opts.family === "cursor") {
    return [
      {
        value: "default",
        label: "Agent",
        shortDesc: "Cursor Agent's normal approval flow",
        detail: "Starts Cursor Agent in its default coding mode. The CLI asks before terminal commands and follows Cursor's configured workspace policy.",
        allows: ["File reads", "Edits through Cursor Agent", "Command proposals with approval"],
        gates: ["Terminal commands unless allowed by Cursor policy"],
        safety: "semi-auto",
      },
      {
        value: "plan",
        label: "Plan",
        shortDesc: "Read-only planning mode",
        detail: "Starts Cursor Agent with --mode plan for analysis and planning without edits.",
        allows: ["Code search", "File reads", "Plan generation"],
        blocks: ["File edits", "Command execution"],
        safety: "safe",
      },
      {
        value: "edit",
        label: "Ask",
        shortDesc: "Read-only Q&A mode",
        detail: "Starts Cursor Agent with --mode ask for explanations and questions without code changes.",
        allows: ["Questions", "Explanations", "Read-only context use"],
        blocks: ["File edits", "Command execution"],
        safety: "safe",
      },
      {
        value: "full-auto",
        label: "Force",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: "Starts Cursor Agent with --force, --sandbox disabled and --approve-mcps: every command runs without asking, outside any sandbox, and the workspace's MCP servers start without asking.",
        allows: ["Every edit and command", "Files outside the lane", "Workspace MCP servers"],
        warning: "Use only when you trust the lane and Cursor workspace policy.",
        safety: "danger",
      },
    ];
  }

  // OpenCode CLI
  if (opts.isCliWrapped && opts.family === "opencode") {
    return [
      {
        value: "default",
        label: "Ask",
        shortDesc: "Ask before tool actions",
        detail: "Starts OpenCode with an inline permission policy that asks before tool actions.",
        allows: ["Reads and tool calls after approval"],
        gates: ["Bash, edits, and other tools"],
        safety: "safe",
      },
      {
        value: "plan",
        label: "Plan",
        shortDesc: "OpenCode plan agent",
        detail: "Starts OpenCode in its plan agent, which disables write, edit, patch, and bash tools by default.",
        allows: ["Read-only analysis", "Plan generation"],
        blocks: ["File writes", "Edits", "Patch application", "Shell commands"],
        safety: "safe",
      },
      {
        value: "edit",
        label: "Edit",
        shortDesc: "Allow edits; ask for the rest",
        detail: "Starts OpenCode with edit permission allowed while other tool actions still ask.",
        allows: ["File edits"],
        gates: ["Bash and other tools"],
        safety: "semi-auto",
      },
      {
        value: "full-auto",
        label: "Allow",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: `Every OpenCode permission is set to allow, with no ${BRAND.NAME} lane limits: edits, commands, other folders, .env reads and worktree tools all run without asking.`,
        allows: ["Every OpenCode tool without prompts", "Files outside the lane", "Worktree and session tools"],
        warning: "Only use in trusted or isolated lanes.",
        safety: "danger",
      },
      {
        value: "config-toml",
        label: "Config",
        shortDesc: "Use OpenCode config",
        detail: "No inline permission environment is passed. OpenCode uses opencode.json and your global configuration.",
        allows: ["Determined by OpenCode config"],
        safety: "custom",
      },
    ];
  }

  // ACP providers (Qwen, Kimi, Grok, GitHub Copilot, Antigravity)
  //
  // One arm for all of them. ADE writes an abstract posture and each dialect maps
  // it to its own native flags at the launch boundary, so the labels describe
  // what the user gets rather than any one vendor's vocabulary. The ladder
  // matches `AgentChatAcpPermissionMode`; `edit` and `full-auto` are ADE's
  // spellings of that type's `auto-edit` and `yolo`.
  if (opts.isCliWrapped && ACP_PERMISSION_FAMILIES.has(normalizePermissionFamily(opts.family))) {
    return [
      {
        value: "plan",
        label: "Plan",
        shortDesc: "Read-only — no file edits or commands",
        detail: "The agent reads, searches, and proposes a plan. Nothing it suggests runs until you switch modes.",
        allows: ["File reads", "Code search", "Plan generation"],
        blocks: ["File writes & edits", "Shell commands"],
        safety: "safe",
      },
      {
        value: "default",
        label: "Ask",
        shortDesc: "Prompts before each write or command",
        detail: "The agent asks permission for every file change and every shell command, one at a time.",
        allows: ["File reads", "Code search"],
        gates: ["File writes & edits", "Shell commands", "Web access"],
        safety: "safe",
      },
      {
        value: "edit",
        label: "Accept edits",
        shortDesc: "File edits auto-approved; commands still ask",
        detail: "The agent edits files without asking, and still pauses before running shell commands.",
        allows: ["File reads", "File writes & edits", "Code search"],
        gates: ["Shell commands", "Web access"],
        safety: "semi-auto",
      },
      {
        value: "auto",
        label: "Auto",
        shortDesc: "The agent judges each request itself",
        detail: "The agent decides which actions are safe to take on its own and asks only for the rest.",
        allows: ["File reads", "File writes & edits", "Most shell commands"],
        gates: ["Actions the agent judges risky"],
        safety: "semi-auto",
      },
      {
        value: "full-auto",
        label: "Full access",
        shortDesc: "No sandbox, no prompts, no limits",
        detail: `Nothing prompts and nothing is sandboxed. Where the provider cannot be told to stop asking, ${BRAND.NAME} approves each request for you and records it in the transcript.`,
        allows: ["Everything"],
        warning: "⚠ Only use in isolated or disposable working copies.",
        safety: "danger",
      },
    ];
  }

  // API and local models
  return [
    {
      value: "plan",
      label: "Supervised",
      shortDesc: "Agent requests approval before any file edits or commands",
      detail: "Safest mode for API/local models \u2014 every modification requires your go-ahead before execution.",
      allows: ["File reads", "Code search", "Plan generation"],
      gates: ["File writes & edits", "Bash commands", "Web access", "Agent spawning"],
      safety: "safe",
    },
    {
      value: "edit",
      label: "Auto-Edit",
      shortDesc: "File reads and edits auto-approved; commands need approval",
      detail: "Agent modifies files autonomously but pauses for shell commands, web fetches, and subagent spawning.",
      allows: ["File reads", "File writes & edits", "Code search"],
      gates: ["Bash commands", "Web access", "Agent spawning"],
      safety: "semi-auto",
    },
    {
      value: "full-auto",
      label: "Full Auto",
      shortDesc: "No sandbox, no prompts, no limits",
      detail: "Agent proceeds without prompting across reads, edits, commands, and web, with no sandbox and no limits. Recommended only in sandboxed environments.",
      allows: ["Everything"],
      warning: "\u26a0 Only use in isolated/containerized environments.",
      safety: "danger",
    },
  ];
}

export type PermissionFamilyKey = "claude" | "codex" | "cursor" | "droid" | "muse" | "acp" | "opencode";

/**
 * Map a ProviderFamily string to the permission-family key used by
 * provider permission config.
 *
 * Only CLI-wrapped anthropic → "claude" and CLI-wrapped openai → "codex".
 * Cursor is "cursor" whether or not the model is CLI-wrapped. Cursor SDK
 * models are not CLI-wrapped, and filing their picker value under "opencode"
 * made a Full Auto automation launch in Agent mode.
 * The four ACP families collapse to one "acp" key: they share a host, a
 * permission round-trip, and an abstract posture, so a per-vendor key would
 * duplicate the same setting four times.
 * All API / local models (even anthropic-api or openai-api) use "opencode".
 */
export function familyToPermissionKey(
  family: string,
  isCliWrapped: boolean,
): PermissionFamilyKey {
  if (family === "cursor") return "cursor";
  if (isCliWrapped) {
    if (family === "anthropic") return "claude";
    if (family === "openai") return "codex";
    if (family === "factory") return "droid";
    if (family === "muse") return "muse";
    if (ACP_PERMISSION_FAMILIES.has(family)) return "acp";
  }
  return "opencode";
}
