/**
 * Claude Code's hooks: the settings DAEX adds to a Claude launch, what each
 * hook means for the turn, the subagents beside it and the terminal's goal.
 * Each hook runs `ade __ade-cli-turn-hook claude <id>`, which hands the hook's
 * JSON (summarized: `claudeHookPayloadSummary`) to this runtime.
 * UserPromptSubmit starts a turn, Stop / StopFailure end it, PermissionRequest
 * and the permission / elicitation Notification mean it waits on the person.
 */
import { parseClaudeGoalCommand } from "../../../../shared/chatGoals";
import { CLAUDE_SET_GOAL_TOOL, claudeSetGoalCondition } from "../../chat/claudeMachineLaunch";
import { AGENT_CLI_SUBTITLE_MAX_CHARS, agentCliSubtitleLine, clip, stringField } from "./text";
import type { CliTurnSignal } from "./turnState";

/** Hidden `ade` command a Claude hook runs; see apps/ade-cli/src/cliTurnHook.ts. */
export const CLI_TURN_HOOK_COMMAND = "__ade-cli-turn-hook";
/** Env var carrying the runtime endpoint the hook reports to. */
export const CLI_TURN_HOOK_SOCKET_ENV = "ADE_CLI_TURN_HOOK_SOCKET";
/**
 * Env var carrying a secret ADE makes for each Claude launch. Its hook sends
 * it back with every report, so a report is taken only from that terminal's
 * own Claude: another CLI under the same chat cannot report for it.
 */
export const CLI_TURN_HOOK_TOKEN_ENV = "ADE_CLI_TURN_HOOK_TOKEN";

/**
 * The hook events ADE listens to, and nothing else: each one costs a process.
 * SubagentStart / SubagentStop track, by agent id, the agents that outlive the
 * turn (Claude sends Stop as soon as it starts a background agent); SessionEnd
 * clears them when the conversation ends (`/clear`, exit). PostToolUse is
 * added too, matched on SetGoal only (`buildClaudeTurnHookSettings`).
 */
export const CLAUDE_TURN_HOOK_EVENTS = [
  "UserPromptSubmit",
  "Stop",
  "StopFailure",
  "PermissionRequest",
  "Notification",
  "Elicitation",
  "SubagentStart",
  "SubagentStop",
  "SessionEnd",
] as const;

/**
 * Claude settings that add ADE's turn hooks. Exec form (`command` + `args`),
 * so no shell parses it and it runs the same on Windows. `async` keeps Claude
 * from waiting on ADE; a hook that cannot reach ADE exits 0 and changes nothing.
 */
export function buildClaudeTurnHookSettings(args: { cliPath: string; sessionId: string }): {
  hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
} {
  const hook = {
    type: "command",
    command: args.cliPath,
    args: [CLI_TURN_HOOK_COMMAND, "claude", args.sessionId],
    async: true,
    timeout: 10,
  };
  const hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>> = {};
  for (const event of CLAUDE_TURN_HOOK_EVENTS) hooks[event] = [{ hooks: [{ ...hook }] }];
  // A goal Claude sets itself (`claudeHookGoalChange`). Matched on the one
  // tool, so no other tool call starts a hook process.
  hooks.PostToolUse = [{ matcher: CLAUDE_SET_GOAL_TOOL, hooks: [{ ...hook }] }];
  return { hooks };
}

/**
 * Merge ADE's hooks into a `--settings` JSON object the launch already passes
 * (fast mode, ultracode). Claude reads only the last `--settings`, so a second
 * flag would drop one of them. Hook lists are appended, never replaced.
 */
export function mergeClaudeHookSettings(
  existing: Record<string, unknown>,
  addition: { hooks: Record<string, unknown[]> },
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  const current = existing.hooks && typeof existing.hooks === "object" && !Array.isArray(existing.hooks)
    ? existing.hooks as Record<string, unknown>
    : {};
  const hooks: Record<string, unknown> = { ...current };
  for (const [event, matchers] of Object.entries(addition.hooks)) {
    const prior = Array.isArray(current[event]) ? current[event] as unknown[] : [];
    const alreadyThere = prior.some((matcher) => JSON.stringify(matcher).includes(CLI_TURN_HOOK_COMMAND));
    hooks[event] = alreadyThere ? prior : [...prior, ...matchers];
  }
  merged.hooks = hooks;
  return merged;
}

/** Parse an inline `--settings` value; null for a path or anything not an object. */
export function parseInlineClaudeSettings(value: string | undefined): Record<string, unknown> | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * Claude argv with ADE's hooks: merged into an inline `--settings`, or a new
 * `--settings` in front. Unchanged (null) when `--settings` names a file, which
 * ADE does not rewrite; that launch keeps the screen heuristics.
 */
export function withClaudeTurnHookArgs(args: readonly string[], settings: { hooks: Record<string, unknown[]> }): string[] | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--settings") {
      const existing = parseInlineClaudeSettings(args[index + 1]);
      if (!existing) return null;
      const next = args.slice();
      next[index + 1] = JSON.stringify(mergeClaudeHookSettings(existing, settings));
      return next;
    }
    if (arg.startsWith("--settings=")) {
      const existing = parseInlineClaudeSettings(arg.slice("--settings=".length));
      if (!existing) return null;
      const next = args.slice();
      next[index] = `--settings=${JSON.stringify(mergeClaudeHookSettings(existing, settings))}`;
      return next;
    }
  }
  return ["--settings", JSON.stringify(settings), ...args];
}

/**
 * What one Claude hook payload means for the turn, or null for events that do
 * not move it (an idle reminder, a sign-in notice).
 */
export function claudeHookTurnSignal(payload: Record<string, unknown>): CliTurnSignal | null {
  const event = stringField(payload, "hook_event_name");
  const promptId = stringField(payload, "prompt_id");
  switch (event) {
    case "UserPromptSubmit":
      return { kind: "working", promptId };
    case "Stop":
      return { kind: "ended", reason: "stop", promptId };
    case "StopFailure":
      return { kind: "ended", reason: "failure", promptId };
    case "PermissionRequest": {
      const tool = stringField(payload, "tool_name");
      const message = tool === "AskUserQuestion"
        ? "Claude is asking you a question"
        : tool === "ExitPlanMode"
          ? "Claude wants you to approve its plan"
          : tool
            ? `Claude wants permission to use ${tool}`
            : "Claude wants your permission";
      return { kind: "needs-input", message, promptId, prompt: tool === "AskUserQuestion" ? "question" : "approval" };
    }
    case "Elicitation":
      return { kind: "needs-input", message: "Claude is asking for input", promptId, prompt: "question" };
    case "Notification": {
      const type = stringField(payload, "notification_type");
      if (type !== "permission_prompt" && type !== "elicitation_dialog") return null;
      const message = stringField(payload, "message");
      return {
        kind: "needs-input",
        message: message ? clip(message) : "Claude is waiting for you",
        promptId,
        prompt: type === "permission_prompt" ? "approval" : "question",
      };
    }
    default:
      return null;
  }
}

/**
 * What one Claude hook payload means for the agents that run beside the turn,
 * or null when it does not touch them. Feed it to `applyCliSubagentChange`.
 */
export function claudeHookSubagentChange(
  payload: Record<string, unknown>,
): { kind: "start" | "stop"; agentId: string } | { kind: "reset" } | null {
  const event = stringField(payload, "hook_event_name");
  if (event === "SessionEnd") return { kind: "reset" };
  if (event !== "SubagentStart" && event !== "SubagentStop") return null;
  const agentId = stringField(payload, "agent_id");
  if (!agentId) return null;
  return { kind: event === "SubagentStart" ? "start" : "stop", agentId };
}

export type CliSubagentChange = NonNullable<ReturnType<typeof claudeHookSubagentChange>>;

/**
 * The agents a CLI reported running beside its turn (Claude's SubagentStart /
 * SubagentStop hooks): agent id -> start time (ms). The hooks run as separate
 * async processes, so a short agent's stop can arrive before its start;
 * `stopped` remembers those ids so the late start is dropped. Claude also
 * sends SubagentStop for its own helpers with no start, so `stopped` is capped.
 */
export type CliSubagentTracker = {
  live: Map<string, number>;
  stopped: Set<string>;
};

const STOPPED_SUBAGENT_MEMORY = 64;

export function createCliSubagentTracker(): CliSubagentTracker {
  return { live: new Map(), stopped: new Set() };
}

/** Applies one hook change; true when the set of live agents changed. */
export function applyCliSubagentChange(
  tracker: CliSubagentTracker,
  change: CliSubagentChange,
  now: number,
): boolean {
  if (change.kind === "reset") {
    const changed = tracker.live.size > 0;
    tracker.live.clear();
    tracker.stopped.clear();
    return changed;
  }
  if (change.kind === "start") {
    if (tracker.stopped.delete(change.agentId)) return false;
    if (tracker.live.has(change.agentId)) return false;
    tracker.live.set(change.agentId, now);
    return true;
  }
  if (tracker.live.delete(change.agentId)) return true;
  tracker.stopped.add(change.agentId);
  if (tracker.stopped.size > STOPPED_SUBAGENT_MEMORY) {
    const oldest = tracker.stopped.values().next().value;
    if (oldest !== undefined) tracker.stopped.delete(oldest);
  }
  return false;
}

/**
 * How long a reported agent counts as live when ADE decides that a CLI is
 * owed a "continue" after a stop. An agent whose SubagentStop never came (a
 * lost hook process, an interrupt the screen check missed) would otherwise
 * keep an idle CLI owed one for as long as the CLI lives.
 */
export const CLI_SUBAGENT_LIVE_MAX_AGE_MS = 2 * 60 * 60 * 1000;

/**
 * The start time of the oldest agent that still counts as live at `now`
 * (younger than `CLI_SUBAGENT_LIVE_MAX_AGE_MS`), or null when none does.
 */
export function oldestCountedCliSubagentStart(
  tracker: CliSubagentTracker | null | undefined,
  now: number,
): number | null {
  if (!tracker) return null;
  let oldest: number | null = null;
  for (const startedAt of tracker.live.values()) {
    if (now - startedAt >= CLI_SUBAGENT_LIVE_MAX_AGE_MS) continue;
    if (oldest == null || startedAt < oldest) oldest = startedAt;
  }
  return oldest;
}

/**
 * Drops the agents started at or after `sinceMs`. A turn that ends with no
 * Stop (an interrupt with Esc / Ctrl-C, or the quiet fallback) cancels the
 * agents it started, and Claude sends no SubagentStop for them; agents from
 * earlier turns keep running.
 */
export function pruneCliSubagentsSince(tracker: CliSubagentTracker, sinceMs: number): boolean {
  let pruned = false;
  for (const [agentId, startedAt] of tracker.live) {
    if (startedAt >= sinceMs) {
      tracker.live.delete(agentId);
      pruned = true;
    }
  }
  return pruned;
}

/**
 * The fields of a hook payload worth sending to the runtime; the rest stays
 * local. Codex's Stop hook (`buildCodexReplyHookConfigArgs`) uses the same
 * event and field names, so it is read here too.
 */
export function claudeHookPayloadSummary(payload: Record<string, unknown>): Record<string, string> {
  const summary: Record<string, string> = {};
  for (const key of ["hook_event_name", "prompt_id", "turn_id", "notification_type", "tool_name", "session_id", "agent_id", "agent_type"]) {
    const value = stringField(payload, key);
    if (value) summary[key] = value.slice(0, 200);
  }
  const message = stringField(payload, "message");
  if (message) summary.message = clip(message, 300);
  // The goal fields (`claudeHookGoalChange`), and the one line of a prompt or
  // a reply the Work row shows (`agentCliSubtitleLine`). A full prompt or
  // reply never leaves the machine's hook process.
  const event = summary.hook_event_name;
  if (event === "UserPromptSubmit") {
    const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
    const command = /^\s*\/goal(?:\s|$)/u.test(prompt) ? parseClaudeGoalCommand(prompt) : null;
    if (command) {
      summary.goal_command = command.kind;
      if (command.kind === "set") summary.goal_condition = clip(command.condition, CLI_GOAL_CONDITION_LIMIT);
    } else if (!/^\s*\//u.test(prompt)) {
      const line = agentCliSubtitleLine(prompt);
      if (line) summary.prompt_line = line;
    }
  } else if (event === "PostToolUse" && summary.tool_name === CLAUDE_SET_GOAL_TOOL) {
    const condition = claudeSetGoalCondition(payload.tool_input, payload.tool_response);
    if (condition) summary.goal_condition = clip(condition, CLI_GOAL_CONDITION_LIMIT);
  } else if (event === "Stop" || event === "StopFailure") {
    if (event === "Stop" && payload.stop_hook_active === true) summary.stop_hook_active = "true";
    // Claude Code 2.1.x hands the reply's text to Stop and StopFailure hooks,
    // and Codex 0.172 to Stop.
    const reply = agentCliSubtitleLine(typeof payload.last_assistant_message === "string" ? payload.last_assistant_message : null);
    if (reply) summary.reply_line = reply;
  }
  return summary;
}

/**
 * The Work-row line one Claude hook summary carries: the reply's line on a
 * Stop or StopFailure, the prompt's line on a UserPromptSubmit. Null for
 * every other event, and for an older hook that sends neither.
 */
export function claudeHookSubtitle(payload: Record<string, unknown>): { kind: "reply" | "prompt"; line: string } | null {
  const event = stringField(payload, "hook_event_name");
  const reply = event === "Stop" || event === "StopFailure" ? stringField(payload, "reply_line") : null;
  if (reply) return { kind: "reply", line: clip(reply, AGENT_CLI_SUBTITLE_MAX_CHARS) };
  const prompt = event === "UserPromptSubmit" ? stringField(payload, "prompt_line") : null;
  return prompt ? { kind: "prompt", line: clip(prompt, AGENT_CLI_SUBTITLE_MAX_CHARS) } : null;
}

// ---------------------------------------------------------------------------
// Claude goals in a terminal
// ---------------------------------------------------------------------------

/** How long a goal's condition may be, here and in OpenCode's goal (`openCodeEvents.ts`). */
export const CLI_GOAL_CONDITION_LIMIT = 500;

/**
 * A Claude terminal's goal as DAEX knows it from the hooks. `reached` shows
 * once, until the person's next prompt or the session's end.
 */
export type CliGoalState = {
  condition: string;
  /** `paused` is OpenCode's only (a reviewer verdict, a round limit, a restart). */
  status: "active" | "paused" | "reached";
  updatedAt: number;
  /** Whose goal: absent for Claude's (hooks), `opencode` for an attached OpenCode TUI's. */
  provider?: "opencode";
};

export type CliGoalHookChange =
  | { kind: "set"; condition: string }
  | { kind: "clear" }
  /** The person sent a prompt that is not a `/goal` command. */
  | { kind: "prompt" }
  /** Claude stopped. `continued`: this stop follows one a Stop hook blocked. */
  | { kind: "stop"; continued: boolean };

/**
 * What one Claude hook summary (`claudeHookPayloadSummary`) means for the
 * terminal's goal:
 *
 * - `/goal <condition>` and a direct SetGoal call set it; `/goal clear` and
 *   SessionEnd (`/clear`, exit) clear it. Claude runs `/goal` locally, so a
 *   typed `/goal clear` fires no hook at all (2.1.325); the PTY reads the
 *   typed line for it (`cliGoalTracker.ts` `noteTypedLine`). A SetGoal with
 *   `ask_user` only proposes one, and the person's yes inside the TUI fires no
 *   hook; Claude writes that goal into its transcript, which the hook process
 *   reads at the next Stop (`claudeTranscriptGoalSummary`).
 * - A Stop may be the end: Claude's `/goal` is a Stop hook that keeps the turn
 *   going until the condition holds, and DAEX's own Stop hook fires on every
 *   stop attempt, the blocked ones too. So a Stop only starts the check for
 *   "reached" (`cliGoalTracker.ts` `scheduleReachedCheck`: the screen going
 *   quiet after it, as Claude's spinner stops); StopFailure and an interrupt
 *   leave the goal in force.
 */
export function claudeHookGoalChange(payload: Record<string, unknown>): CliGoalHookChange | null {
  const event = stringField(payload, "hook_event_name");
  const condition = stringField(payload, "goal_condition");
  switch (event) {
    case "UserPromptSubmit": {
      const command = stringField(payload, "goal_command");
      if (command === "set" && condition) return { kind: "set", condition };
      if (command === "clear") return { kind: "clear" };
      return command ? null : { kind: "prompt" };
    }
    case "PostToolUse":
      return condition ? { kind: "set", condition } : null;
    case "Stop":
      return { kind: "stop", continued: stringField(payload, "stop_hook_active") === "true" };
    case "SessionEnd":
      return { kind: "clear" };
    default:
      return null;
  }
}

/**
 * The goal after one change, and whether a "reached" check should start (a
 * Stop with a goal in force). A Stop that follows a blocked one means the
 * earlier "reached" was wrong: the goal is in force again.
 */
export function reduceCliGoal(
  goal: CliGoalState | null,
  change: CliGoalHookChange,
  now: number,
): { goal: CliGoalState | null; checkReached: boolean } {
  switch (change.kind) {
    case "set":
      return { goal: { condition: change.condition, status: "active", updatedAt: now }, checkReached: false };
    case "clear":
      return { goal: null, checkReached: false };
    case "prompt":
      return { goal: goal?.status === "reached" ? null : goal, checkReached: false };
    case "stop":
      if (!goal) return { goal, checkReached: false };
      if (goal.status === "reached") {
        return change.continued
          ? { goal: { ...goal, status: "active", updatedAt: now }, checkReached: true }
          : { goal, checkReached: false };
      }
      return { goal, checkReached: true };
  }
}

/** Two goal conditions name the same goal: one may be clipped, or have its spaces collapsed. */
export function sameCliGoalCondition(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (text: string) => text.replace(/\s+/g, " ").trim().replace(/…$/u, "").slice(0, CLI_GOAL_CONDITION_LIMIT - 1);
  const left = norm(a);
  const right = norm(b);
  return left.length > 0 && (left === right || left.startsWith(right) || right.startsWith(left));
}

/** The hook events whose summary carries the transcript's goal (`claudeTranscriptGoalSummary`). */
export function claudeHookReadsTranscriptGoal(payload: Record<string, unknown>): boolean {
  const event = stringField(payload, "hook_event_name");
  return event === "Stop" || (event === "PostToolUse" && stringField(payload, "tool_name") === CLAUDE_SET_GOAL_TOOL);
}

/**
 * The goal Claude's own transcript last recorded, as summary fields. Claude
 * Code 2.1.332 writes its goal into the session transcript as an attachment
 * row, `{"type":"attachment","attachment":{"type":"goal_status",…}}` (read
 * from a live transcript and the binary): `met: false` with `sentinel: true`
 * while a goal is in force (written at the next request after `/goal`, after
 * a SetGoal the person approved inside the TUI, and again each turn), `met:
 * false` with a `reason` for a check that was not met, `met: true` for a goal
 * reached, `met: true` with `sentinel: true` once a goal was cleared, and
 * `failed: true` for one Claude gave up on. The newest row is the goal's
 * state, which is how Claude restores it on `--resume`. That approval fires
 * no hook, so the hook process reads the transcript's tail at a Stop (and a
 * SetGoal's PostToolUse) and hands only these fields on.
 */
export function claudeTranscriptGoalSummary(lines: readonly string[]): Record<string, string> {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.includes("\"goal_status\"")) continue;
    let row: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(line) as unknown;
      row = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
    } catch {
      row = null;
    }
    const attachment = row?.type === "attachment" && row.attachment && typeof row.attachment === "object"
      ? row.attachment as Record<string, unknown>
      : null;
    if (!attachment || attachment.type !== "goal_status") continue;
    const condition = typeof attachment.condition === "string" ? attachment.condition.trim() : "";
    if (!condition) return {};
    const state = attachment.failed === true || (attachment.met === true && attachment.sentinel === true)
      ? "cleared"
      : attachment.met === true ? "reached" : "active";
    return { transcript_goal_state: state, transcript_goal_condition: clip(condition, CLI_GOAL_CONDITION_LIMIT) };
  }
  return {};
}

/** The transcript's goal a hook summary carries (`claudeTranscriptGoalSummary`), or null. */
export function claudeHookTranscriptGoal(
  payload: Record<string, unknown>,
): { state: "active" | "reached" | "cleared"; condition: string } | null {
  const state = stringField(payload, "transcript_goal_state");
  const condition = stringField(payload, "transcript_goal_condition");
  if (!condition || (state !== "active" && state !== "reached" && state !== "cleared")) return null;
  return { state, condition };
}
