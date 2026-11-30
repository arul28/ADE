import type { HookInput, Options as ClaudeSDKOptions } from "@anthropic-ai/claude-agent-sdk";
import { BRAND } from "../../../shared/brand";
import {
  CLAUDE_KEEP_HISTORY_CLEANUP_DAYS,
  type ProviderMachineSettings,
} from "../../../shared/providerMachineSettings";

/**
 * This machine's Claude choices (Settings › Providers › Claude), applied to the
 * Claude runs DAEX starts there: chats (Agent SDK options) and Claude Code in a
 * DAEX terminal (`--settings` plus the hook DAEX's CLI answers).
 *
 * Only the launch changes. Nothing here writes `~/.claude` or the account's
 * config home, so a `claude` the person starts outside DAEX keeps its own
 * settings, including its own 30-day sweep.
 */

/** Claude Code's tools that move the session into a worktree of its own. */
export const CLAUDE_WORKTREE_TOOLS = ["EnterWorktree", "ExitWorktree"] as const;

/** The subagent tool's names (`Agent`; `Task` in older builds). */
const CLAUDE_AGENT_TOOL_NAMES = new Set(["Agent", "Task"]);
export const CLAUDE_AGENT_TOOL_MATCHER = "Agent|Task";

/** Hidden `ade __ade-cli-turn-hook` mode the CLI's PreToolUse hook runs. */
export const CLAUDE_WORKTREE_GUARD_HOOK_MODE = "claude-worktree-guard";

/**
 * Hidden `ade __ade-cli-turn-hook` mode the CLI's WorktreeCreate hook runs.
 * Claude Code makes every worktree of its own through WorktreeCreate when one
 * is set (`--worktree`, `isolation: "worktree"`, EnterWorktree, a background
 * agent), and a hook that fails stops it, so this one refusal covers every
 * path the PreToolUse guard and the denied tools might miss.
 */
export const CLAUDE_WORKTREE_CREATE_GUARD_HOOK_MODE = "claude-worktree-create-guard";

export const CLAUDE_WORKTREE_REFUSAL = `${BRAND.NAME} lanes own the worktrees here, so Claude doesn't make its own. Run this subagent without worktree isolation, in this lane. For separate work, ask the person for a new ${BRAND.NAME} lane. (They can allow Claude's own worktrees in Settings › Providers › Claude.)`;

export const CLAUDE_LANES_NOT_WORKTREES_PROMPT = [
  `# Worktrees`,
  `${BRAND.NAME} runs this session in a lane: the lane owns its folder, its branch and its machine. Do not create git worktrees of your own: EnterWorktree and ExitWorktree are not available, and subagents run without \`isolation: "worktree"\`. When work needs a separate checkout, ask for a new ${BRAND.NAME} lane instead.`,
].join("\n");

/** Claude Code's tool the model sets a session goal with (`/goal`'s model-side twin). */
export const CLAUDE_SET_GOAL_TOOL = "SetGoal";

/**
 * The goal a SetGoal call set directly, or null. Claude Code 2.1.332's input
 * is `{ condition, ask_user? }` and its result `{ condition, askUser }`; with
 * `askUser` true the condition is only proposed, and the person's approval
 * comes back later as Claude's own `active_goal`.
 */
export function claudeSetGoalCondition(toolInput: unknown, toolResponse: unknown): string | null {
  const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const input = record(toolInput);
  const response = record(toolResponse);
  const askedUser = typeof response?.askUser === "boolean" ? response.askUser : input?.ask_user !== false;
  if (askedUser) return null;
  const condition = typeof response?.condition === "string" ? response.condition : input?.condition;
  return typeof condition === "string" && condition.trim() ? condition.trim() : null;
}

/** True for an Agent/Task call that asks for its own worktree. */
export function claudeAgentCallAsksForWorktree(toolName: unknown, toolInput: unknown): boolean {
  if (typeof toolName !== "string" || !CLAUDE_AGENT_TOOL_NAMES.has(toolName)) return false;
  const input = toolInput && typeof toolInput === "object" ? toolInput as Record<string, unknown> : null;
  return typeof input?.isolation === "string" && input.isolation.trim().toLowerCase() === "worktree";
}

/** The PreToolUse answer that refuses such a call, the same shape for the SDK hook and the CLI hook. */
export function claudeWorktreeDenyOutput(): {
  hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "deny"; permissionDecisionReason: string };
} {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: CLAUDE_WORKTREE_REFUSAL,
    },
  };
}

/** Claude settings keys this machine's choices name (flag tier for chats, `--settings` for terminals). */
export function claudeMachineSettingsLayer(settings: ProviderMachineSettings): Record<string, unknown> {
  return settings.claudeKeepChatHistory ? { cleanupPeriodDays: CLAUDE_KEEP_HISTORY_CLEANUP_DAYS } : {};
}

/**
 * Apply this machine's choices to a chat's Agent SDK options, in place.
 * Lists and hooks are merged, never replaced.
 */
export function applyClaudeMachineSettingsToSdkOptions(opts: ClaudeSDKOptions, settings: ProviderMachineSettings): void {
  const layer = claudeMachineSettingsLayer(settings);
  if (Object.keys(layer).length) {
    const existing = opts.settings && typeof opts.settings === "object" ? opts.settings as Record<string, unknown> : {};
    opts.settings = { ...existing, ...layer } as ClaudeSDKOptions["settings"];
  }
  if (settings.claudeAllowOwnWorktrees) return;
  opts.disallowedTools = Array.from(new Set([...(opts.disallowedTools ?? []), ...CLAUDE_WORKTREE_TOOLS]));
  const hooks = { ...(opts.hooks ?? {}) } as NonNullable<ClaudeSDKOptions["hooks"]>;
  hooks.PreToolUse = [
    ...(hooks.PreToolUse ?? []),
    {
      matcher: CLAUDE_AGENT_TOOL_MATCHER,
      hooks: [async (input: HookInput) => (
        input.hook_event_name === "PreToolUse" && claudeAgentCallAsksForWorktree(input.tool_name, input.tool_input)
          ? claudeWorktreeDenyOutput()
          : { continue: true }
      )],
    },
  ];
  // Every worktree Claude would make goes through WorktreeCreate; a hook that
  // throws fails the creation with this reason ("WorktreeCreate hook failed: …").
  hooks.WorktreeCreate = [
    ...(hooks.WorktreeCreate ?? []),
    {
      hooks: [async () => {
        throw new Error(CLAUDE_WORKTREE_REFUSAL);
      }],
    },
  ];
  opts.hooks = hooks;
  // Only on Claude Code's own prompt with DAEX's append: an embedder's whole
  // custom prompt is theirs, and the refusal still explains itself there.
  const prompt = opts.systemPrompt;
  if (prompt && typeof prompt === "object" && !Array.isArray(prompt) && "type" in prompt && prompt.type === "preset") {
    const append = typeof prompt.append === "string" && prompt.append.trim() ? `${prompt.append}\n\n` : "";
    opts.systemPrompt = { ...prompt, append: `${append}${CLAUDE_LANES_NOT_WORKTREES_PROMPT}` };
  }
}

/**
 * The `--settings` addition for a Claude terminal: retention, the denied
 * worktree tools, and (when DAEX's CLI is there to answer it) the PreToolUse
 * hook that refuses a worktree-isolated subagent.
 */
export function claudeCliMachineSettings(
  settings: ProviderMachineSettings,
  hookCommand: { cliPath: string; hookArg: string } | null,
): Record<string, unknown> {
  const layer: Record<string, unknown> = { ...claudeMachineSettingsLayer(settings) };
  if (!settings.claudeAllowOwnWorktrees) {
    layer.permissions = { deny: [...CLAUDE_WORKTREE_TOOLS] };
    if (hookCommand) {
      layer.hooks = {
        PreToolUse: [{
          matcher: CLAUDE_AGENT_TOOL_MATCHER,
          hooks: [{
            type: "command",
            command: hookCommand.cliPath,
            args: [hookCommand.hookArg, CLAUDE_WORKTREE_GUARD_HOOK_MODE],
            timeout: 10,
          }],
        }],
        // Fails every worktree creation with the refusal on stderr.
        WorktreeCreate: [{
          hooks: [{
            type: "command",
            command: hookCommand.cliPath,
            args: [hookCommand.hookArg, CLAUDE_WORKTREE_CREATE_GUARD_HOOK_MODE],
            timeout: 10,
          }],
        }],
      };
    }
  }
  return layer;
}

/**
 * Merge an addition into a `--settings` object the launch already passes:
 * top-level keys are set, `permissions.deny` is a union, hook lists are
 * appended per event.
 */
export function mergeClaudeLaunchSettings(
  existing: Record<string, unknown>,
  addition: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  const asRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(addition)) {
    if (key === "hooks") {
      const current = asRecord(existing.hooks);
      const next: Record<string, unknown> = { ...current };
      for (const [event, matchers] of Object.entries(asRecord(value))) {
        const prior = Array.isArray(current[event]) ? current[event] as unknown[] : [];
        next[event] = [...prior, ...(Array.isArray(matchers) ? matchers : [])];
      }
      merged.hooks = next;
    } else if (key === "permissions") {
      const current = asRecord(existing.permissions);
      const add = asRecord(value);
      const deny = [...new Set([
        ...(Array.isArray(current.deny) ? current.deny : []),
        ...(Array.isArray(add.deny) ? add.deny : []),
      ])];
      merged.permissions = { ...current, ...add, deny };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}
