/**
 * Exact turn status for tracked agent CLIs, from the CLIs' own signals.
 *
 * A chat knows when its turn starts, ends and waits on the person because the
 * SDK says so. A CLI in a terminal only shows a screen, so ADE used to guess
 * from output (any output = working, 12 s quiet = idle) and asked a classifier
 * whether an idle screen wanted an answer. Two CLIs say it themselves:
 *
 * - Claude Code runs hooks. ADE adds hook settings to the launch
 *   (`--settings`), and each hook runs `ade __ade-cli-turn-hook claude <id>`,
 *   which hands the hook's JSON to this runtime. UserPromptSubmit starts a
 *   turn, Stop / StopFailure end it, PermissionRequest and the permission /
 *   elicitation Notification mean it waits on the person.
 * - Codex 0.167+ prints `ESC ] 7501 ; state=<s>:app=codex ST` on every change:
 *   working, done, idle, and blocked (`kind=permission`) while it waits for an
 *   approval. Re-checked in 0.172.0: the same four states; the `error` state
 *   0.169 also had (never mapped here) is gone. A Stop hook DAEX adds hands
 *   over the reply's line for the Work row (`buildCodexReplyHookConfigArgs`).
 *
 * Every other CLI keeps the old guesses; they feed the same tracker as
 * `heuristic`, so a turn's start and end are announced the same way for all.
 *
 * This module is pure: it holds no timers and touches no service.
 */

import { parseClaudeGoalCommand } from "../../../shared/chatGoals";
import { commandArrayToLine, commandArrayToWindowsShellLine } from "../../../shared/shell";
import { CLAUDE_SET_GOAL_TOOL, claudeSetGoalCondition } from "../chat/claudeMachineLaunch";

export type CliTurnPhase = "working" | "idle" | "needs-input";
export type CliTurnExactSource = "claude-hooks" | "copilot-hooks" | "codex-osc" | "antigravity-osc" | "vendor-osc" | "opencode-events";
export type CliTurnSource = CliTurnExactSource | "heuristic";

export type CliTurnSignal =
  | { kind: "working"; promptId?: string | null }
  | {
    kind: "needs-input";
    message: string;
    promptId?: string | null;
    /**
     * `approval`: a permission prompt that the CLI's own approve/deny keys
     * answer. `question`: it asks for an answer in words (Claude's
     * AskUserQuestion or an MCP elicitation); pressing a key would pick blindly.
     */
    prompt?: "approval" | "question";
  }
  | {
    kind: "ended";
    promptId?: string | null;
    /**
     * `stop`: the CLI said its turn is over. `failure`: it ended on an error.
     * `interrupted`: the person stopped it (Esc / Ctrl-C, which Claude reports
     * with no hook). `quiet`: no output long after a missed end.
     */
    reason: "stop" | "failure" | "interrupted" | "quiet";
  };

export type CliTurnState = {
  /** The best source this session has reported through; exact sources stick. */
  source: CliTurnSource;
  phase: CliTurnPhase;
  turnStartedAt: number | null;
  /** What the CLI waits on, while `phase` is `needs-input`. */
  needsInputMessage: string | null;
  /** Whether that wait is a permission prompt or a question; null when the signal did not say. */
  needsInputPrompt: "approval" | "question" | null;
  /** A line was submitted since the last turn ended. */
  submittedSinceEnd: boolean;
  /**
   * A prompt reached this CLI at some point: the launch carried one or a line
   * was submitted. Never cleared. Once it is set, a CLI's own OSC 7501
   * `working` is a turn, not startup chatter.
   */
  promptSent: boolean;
  /**
   * The CLI reported `working` over OSC 7501 at least once. Before that, its
   * `idle` is the report it sends as it starts (Devin: idle, working, done),
   * which ends no prompt's turn.
   */
  oscWorkingSeen: boolean;
  /**
   * A line was submitted while a Claude turn ran: Claude queues it and may run
   * it as a turn of its own without another UserPromptSubmit, so the next Stop
   * does not prove the CLI is idle.
   */
  submittedWhileWorking: boolean;
  /** This turn's start was announced, so its end is too. */
  turnAnnounced: boolean;
  /**
   * When a line was submitted to an idle Claude that reports through hooks,
   * until its UserPromptSubmit arrives. Hooks that stopped arriving (the `ade`
   * they run is gone) would otherwise leave the row idle while Claude works.
   */
  awaitingHookSince: number | null;
  /**
   * Claude prompt ids whose Stop already arrived. Hooks run asynchronously, so
   * a UserPromptSubmit can land after its own Stop; it must not reopen the turn.
   */
  endedPromptIds: string[];
  /**
   * A Copilot approval was answered and its tool has not reported done
   * (`postToolUse`). The approved command can run for a long time with no
   * output, and Copilot's HTTP hooks are separate posts that can land out of
   * order, so until then neither a quiet screen nor an `agentStop` ends the
   * turn (`copilotStopHeldByApprovedTool`).
   */
  approvedToolSince: number | null;
  /** An `agentStop` that came while an approved tool ran: when, so a post that only lost a race can still end the turn. */
  heldStopAt: number | null;
};

export type CliTurnTransition = {
  from: CliTurnPhase;
  to: CliTurnPhase;
  source: CliTurnSource;
  /** Start of the turn this transition belongs to (ms), when known. */
  turnStartedAt: number | null;
  /** Announce it to turn listeners: a real turn, not startup chatter. */
  announce: boolean;
  /** For a move to idle: why the turn ended (`failure` is a turn that failed). */
  endReason?: "stop" | "failure" | "interrupted" | "quiet";
};

/**
 * A tracked CLI's turn started: it went to working from idle or from waiting
 * on the person. Startup chatter (a CLI busy before anyone typed) is not a turn.
 */
export type TrackedCliTurnStartedEvent = {
  laneId: string;
  sessionId: string;
  startedAt: string;
  source: CliTurnSource;
};

/**
 * A tracked CLI's turn stopped: it went idle (`done`, including an interrupt)
 * or it waits on the person (`needs-input`). A turn that waited and then
 * finished reports both, in that order.
 */
export type TrackedCliTurnEndedEvent = {
  laneId: string;
  sessionId: string;
  turnStartedAt: string | null;
  endedAt: string;
  /**
   * `failed`: the CLI said the turn ended on an error (Claude's StopFailure).
   * `interrupted`: the person stopped the turn (Ctrl-C, Esc, the CLI's own
   * cancel); the same rule that makes the row read Stopped.
   */
  outcome: "done" | "needs-input" | "failed" | "interrupted";
  source: CliTurnSource;
};

const ENDED_PROMPT_IDS_LIMIT = 16;

/**
 * `source`: a Claude launch that carries ADE's turn hooks starts as
 * `claude-hooks`, so its startup output (and a resume's replayed history) is
 * not read as a turn before its first hook. A hook that never arrives drops
 * it back to the heuristics (`cliTurnHooksOverdue`).
 */
export function createCliTurnState(
  source: CliTurnSource = "heuristic",
  options: {
    /** The launch command carried the first prompt: its turn is a real one. */
    promptSubmitted?: boolean;
  } = {},
): CliTurnState {
  return {
    source,
    phase: "idle",
    turnStartedAt: null,
    needsInputMessage: null,
    needsInputPrompt: null,
    submittedSinceEnd: options.promptSubmitted === true,
    promptSent: options.promptSubmitted === true,
    oscWorkingSeen: false,
    submittedWhileWorking: false,
    turnAnnounced: false,
    awaitingHookSince: null,
    endedPromptIds: [],
    approvedToolSince: null,
    heldStopAt: null,
  };
}

/** How long a submitted line may go without its UserPromptSubmit before hooks count as lost. */
export const CLI_TURN_HOOK_OVERDUE_MS = 8_000;

/**
 * Hooks count as lost: a line was submitted to an idle Claude and no hook came
 * back in time. The caller drops the session to the heuristics, and the next
 * hook that does arrive makes it exact again. A local slash command (`/model`)
 * fires no hook either; the cost is a few seconds of guessed status.
 */
export function cliTurnHooksOverdue(state: CliTurnState, now: number): boolean {
  return isHookCliTurnSource(state.source)
    && state.awaitingHookSince != null
    && now - state.awaitingHookSince >= CLI_TURN_HOOK_OVERDUE_MS;
}

export function isExactCliTurnSource(source: CliTurnSource): source is CliTurnExactSource {
  return source !== "heuristic";
}

/**
 * A source that reports through hooks DAEX adds to the launch (Claude Code's,
 * Copilot's). Hooks run apart from the CLI's screen and some turn ends (an
 * interrupt) fire none, so these keep the quiet fallback and the overdue check.
 */
export function isHookCliTurnSource(source: CliTurnSource): source is "claude-hooks" | "copilot-hooks" {
  return source === "claude-hooks" || source === "copilot-hooks";
}

/** A source that is the CLI's own OSC 7501 report (Codex, Antigravity, the vendor CLIs). */
function isOscCliTurnSource(source: CliTurnSource): boolean {
  return source === "codex-osc" || source === "antigravity-osc" || source === "vendor-osc";
}

/** The terminal runtime state that stands for a tracker phase. */
export function runtimeStateForCliTurnPhase(phase: CliTurnPhase): "running" | "idle" | "waiting-input" {
  return phase === "working" ? "running" : phase === "needs-input" ? "waiting-input" : "idle";
}

/**
 * A submitted line (Enter) for this session. `phaseBefore` is the phase before
 * the keystroke was applied: a line typed while Claude works is queued.
 */
export function noteCliTurnSubmit(state: CliTurnState, phaseBefore: CliTurnPhase, now: number = Date.now()): void {
  state.submittedSinceEnd = true;
  state.promptSent = true;
  if (phaseBefore === "working" && isHookCliTurnSource(state.source)) state.submittedWhileWorking = true;
  if (phaseBefore === "idle" && isHookCliTurnSource(state.source) && state.awaitingHookSince == null) {
    state.awaitingHookSince = now;
  }
}

/**
 * Apply one signal. `origin` is where it came from; once a session reported
 * through an exact source, heuristic signals no longer move it, except a quiet
 * end for Claude (whose interrupts and some queued turns have no hook).
 */
export function reduceCliTurn(
  state: CliTurnState,
  signal: CliTurnSignal,
  origin: CliTurnSource,
  now: number,
): CliTurnTransition | null {
  if (origin === "heuristic" && isExactCliTurnSource(state.source)) {
    const hookFallback = isHookCliTurnSource(state.source)
      && signal.kind === "ended"
      && (signal.reason === "quiet" || signal.reason === "interrupted");
    if (!hookFallback) return null;
  }
  if (isExactCliTurnSource(origin) && state.source !== origin) state.source = origin;
  if (isHookCliTurnSource(origin)) state.awaitingHookSince = null;

  const promptId = signal.promptId?.trim() || null;
  const from = state.phase;
  const transition = (to: CliTurnPhase, announce: boolean): CliTurnTransition => ({
    from,
    to,
    source: state.source,
    turnStartedAt: state.turnStartedAt,
    announce,
  });

  if (signal.kind === "ended") {
    if (promptId && !state.endedPromptIds.includes(promptId)) {
      state.endedPromptIds.push(promptId);
      if (state.endedPromptIds.length > ENDED_PROMPT_IDS_LIMIT) state.endedPromptIds.shift();
    }
    if (from === "idle") return null;
    if (signal.reason === "stop" && state.submittedWhileWorking) {
      // A queued line may run as the next turn with no UserPromptSubmit. Stay
      // working; its Stop, or the quiet fallback, ends it.
      state.submittedWhileWorking = false;
      return null;
    }
    const announce = state.turnAnnounced;
    // An OSC CLI's `idle` before its first `working` is its startup report,
    // ending at most the output guess's working: the prompt the launch carried
    // (or a line sent meanwhile) has not run yet, so its turn is still owed.
    const startupIdle = isOscCliTurnSource(origin) && !state.oscWorkingSeen;
    state.phase = "idle";
    state.needsInputMessage = null;
    state.needsInputPrompt = null;
    if (!startupIdle) state.submittedSinceEnd = false;
    state.submittedWhileWorking = false;
    state.turnAnnounced = false;
    state.approvedToolSince = null;
    state.heldStopAt = null;
    const result = { ...transition("idle", announce), endReason: signal.reason };
    state.turnStartedAt = null;
    return result;
  }

  if (promptId && state.endedPromptIds.includes(promptId)) return null;

  if (signal.kind === "working") {
    // An OSC CLI's own `working` after a prompt reached it is a turn, even
    // when its startup `idle` came between the prompt and this report.
    const oscPromptedWork = isOscCliTurnSource(origin) && (state.promptSent || state.submittedSinceEnd);
    if (isOscCliTurnSource(origin)) state.oscWorkingSeen = true;
    if (from === "working") {
      // The output guess went working first (a TUI redraw on Enter), so that
      // start was not a turn. A source whose start is a turn by definition
      // makes it one now; otherwise a short turn ended unannounced and the
      // row never left Ready.
      const startsTurns = isHookCliTurnSource(state.source) || state.source === "opencode-events" || oscPromptedWork;
      if (!startsTurns || state.turnAnnounced || !isExactCliTurnSource(origin)) return null;
      state.turnAnnounced = true;
      return { from: "idle", to: "working", source: state.source, turnStartedAt: state.turnStartedAt, announce: true };
    }
    if (from === "idle") {
      state.turnStartedAt = now;
      // Claude's UserPromptSubmit and OpenCode's `session.execution.started`
      // are a turn by definition. Codex and the heuristics also go "working"
      // while starting up; only a prompt (submitted or carried) makes that a turn.
      state.turnAnnounced = isHookCliTurnSource(state.source)
        || state.source === "opencode-events"
        || state.submittedSinceEnd
        || oscPromptedWork;
    }
    state.phase = "working";
    state.needsInputMessage = null;
    state.needsInputPrompt = null;
    return transition("working", state.turnAnnounced);
  }

  // needs-input. A second report of the same wait (Claude's Notification after
  // its PermissionRequest) keeps the first, more specific message.
  if (from === "needs-input") return null;
  if (from === "idle") {
    state.turnStartedAt = now;
    state.turnAnnounced = true;
  }
  state.phase = "needs-input";
  state.needsInputMessage = signal.message.trim() || "Waiting for input in the terminal";
  state.needsInputPrompt = signal.prompt ?? null;
  return transition("needs-input", state.turnAnnounced);
}

// ---------------------------------------------------------------------------
// Claude Code hooks
// ---------------------------------------------------------------------------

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

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** How long an agent CLI's Work-row subtitle (a reply's or a prompt's line) may be. */
export const AGENT_CLI_SUBTITLE_MAX_CHARS = 140;

/**
 * The line of a reply or a prompt an agent CLI's Work row shows: its first
 * line that reads as words, without markdown marks, clipped. Code blocks,
 * rules and table borders are skipped; a line with fewer than two letters is
 * no line. Null when nothing qualifies.
 *
 * An agent CLI's subtitle comes only from text the CLI hands DAEX this way
 * (a hook, a server event) or from what the person typed, never from its
 * screen: a TUI draws in pieces, so a line read back from it is a fragment.
 */
export function agentCliSubtitleLine(text: string | null | undefined): string | null {
  if (!text) return null;
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^[-*_=|:\s]+$/.test(trimmed)) continue;
    const line = trimmed
      .replace(/^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)]\s+)+/u, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if ((line.match(/\p{L}/gu)?.length ?? 0) < 2) continue;
    return clip(line, AGENT_CLI_SUBTITLE_MAX_CHARS);
  }
  return null;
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

const CLI_GOAL_CONDITION_LIMIT = 500;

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
 *   typed `/goal clear` fires no hook at all (2.1.325); ptyService reads the
 *   typed line for it (`noteCliGoalTypedLine`). A SetGoal with `ask_user` only
 *   proposes one, and the person's yes inside the TUI fires no hook; Claude
 *   writes that goal into its transcript, which the hook process reads at the
 *   next Stop (`claudeTranscriptGoalSummary`).
 * - A Stop may be the end: Claude's `/goal` is a Stop hook that keeps the turn
 *   going until the condition holds, and DAEX's own Stop hook fires on every
 *   stop attempt, the blocked ones too. So a Stop only starts the check for
 *   "reached" (`scheduleCliGoalReachedCheck` in ptyService.ts: the screen
 *   going quiet after it, as Claude's spinner stops); StopFailure and an interrupt leave
 *   the goal in force.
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

// ---------------------------------------------------------------------------
// Copilot CLI hooks
// ---------------------------------------------------------------------------

/**
 * The Copilot hook events DAEX listens to (Copilot CLI 1.0.117, `copilot help
 * hooks`): a turn's prompt and end, a permission it waits on, the subagents
 * that outlive a turn, and the session's end.
 */
export const COPILOT_TURN_HOOK_EVENTS = [
  "userPromptSubmitted",
  "agentStop",
  "permissionRequest",
  // A tool finished: the end of an approved tool (`copilotHookTurnSignalFor`).
  // Never `preToolUse`: a preToolUse hook that fails denies the call, so a
  // DAEX that is not listening would block every tool.
  "postToolUse",
  "subagentStart",
  "subagentStop",
  "sessionEnd",
] as const;
export type CopilotTurnHookEvent = (typeof COPILOT_TURN_HOOK_EVENTS)[number];

/** The header that carries a launch's secret on each Copilot HTTP hook. */
export const COPILOT_HOOK_TOKEN_HEADER = "x-daex-hook-token";

export function isCopilotTurnHookEvent(value: string): value is CopilotTurnHookEvent {
  return (COPILOT_TURN_HOOK_EVENTS as readonly string[]).includes(value);
}

/**
 * The plugin DAEX hands a Copilot terminal (`--plugin-dir`): a manifest and a
 * hooks file whose hooks are HTTP posts to this runtime's loopback listener.
 * HTTP, not command hooks: a command hook on Windows starts PowerShell and
 * then DAEX's CLI, about 400 ms per event (measured on 1.0.117), and Copilot
 * waits on some events; a loopback post costs no process. Each event has its
 * own path, and the launch's secret rides a header, so a post is taken only
 * from that terminal's own Copilot.
 */
export function buildCopilotTurnHookPlugin(args: { baseUrl: string; sessionId: string; token: string }): {
  manifest: Record<string, unknown>;
  hooks: { version: 1; hooks: Record<string, Array<Record<string, unknown>>> };
} {
  const hooks: Record<string, Array<Record<string, unknown>>> = {};
  for (const event of COPILOT_TURN_HOOK_EVENTS) {
    hooks[event] = [{
      type: "http",
      url: `${args.baseUrl}/copilot/${event}?session=${encodeURIComponent(args.sessionId)}`,
      headers: { [COPILOT_HOOK_TOKEN_HEADER]: args.token },
      timeoutSec: 5,
    }];
  }
  return {
    manifest: { name: "daex-turn-signals", version: "1.0.0", description: "Tells DAEX when this Copilot terminal's turn starts, ends or waits on you." },
    hooks: { version: 1, hooks },
  };
}

/** What one Copilot hook means for the turn, or null for one that does not move it. */
export function copilotHookTurnSignal(event: string, payload: Record<string, unknown>): CliTurnSignal | null {
  switch (event) {
    case "userPromptSubmitted":
      return { kind: "working" };
    case "agentStop":
      return { kind: "ended", reason: "stop" };
    case "permissionRequest": {
      const tool = stringField(payload, "toolName") ?? stringField(payload, "tool_name");
      return {
        kind: "needs-input",
        message: tool ? `Copilot wants permission to use ${tool}` : "Copilot wants your permission",
        prompt: "approval",
      };
    }
    default:
      return null;
  }
}

/** How close a held `agentStop` and the approved tool's `postToolUse` must land to be one end whose posts raced. */
export const COPILOT_HOOK_RACE_MS = 2_000;

/**
 * What one Copilot hook means for this terminal's turn, given an approval the
 * person answered (`approvedToolSince`, set by the PTY on that key). Copilot's
 * hooks are separate HTTP posts, so an `agentStop` can land while the approved
 * command still runs; it is held, not applied. The tool's `postToolUse` ends
 * the hold: right after the held stop (the two posts raced) it ends the turn,
 * later it drops the stop as early and the turn waits for its own. A held stop
 * on a quiet screen still ends the turn (the PTY's quiet fallback), which is
 * the end of a denied approval, whose tool never runs.
 */
export function copilotHookTurnSignalFor(
  state: CliTurnState,
  event: string,
  payload: Record<string, unknown>,
  now: number,
): CliTurnSignal | null {
  if (event === "postToolUse") {
    if (state.approvedToolSince == null) return null;
    const heldStopAt = state.heldStopAt;
    state.approvedToolSince = null;
    state.heldStopAt = null;
    return heldStopAt != null && now - heldStopAt <= COPILOT_HOOK_RACE_MS ? { kind: "ended", reason: "stop" } : null;
  }
  if (event === "agentStop" && state.approvedToolSince != null && state.phase === "working") {
    state.heldStopAt = now;
    return null;
  }
  return copilotHookTurnSignal(event, payload);
}

/**
 * Whether a quiet screen may end this hook-reported turn. Not while an
 * approved Copilot tool runs with no stop seen: a long command can print
 * nothing for minutes.
 */
export function cliTurnQuietEndAllowed(state: CliTurnState): boolean {
  return state.approvedToolSince == null || state.heldStopAt != null;
}

/** What one Copilot hook means for the agents beside the turn, or null. */
export function copilotHookSubagentChange(event: string, payload: Record<string, unknown>): CliSubagentChange | null {
  if (event === "sessionEnd") return { kind: "reset" };
  if (event !== "subagentStart" && event !== "subagentStop") return null;
  const agentId = stringField(payload, "agentId") ?? stringField(payload, "agent_id");
  if (!agentId) return null;
  return { kind: event === "subagentStart" ? "start" : "stop", agentId };
}

// ---------------------------------------------------------------------------
// Codex OSC 7501
// ---------------------------------------------------------------------------

/** What a Codex OSC 7501 state means for the turn. */
export function codexOscTurnSignal(state: string): CliTurnSignal | null {
  switch (state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    // `idle` follows `done` once the composer is touched, and ends a turn that
    // was interrupted (Esc) without a `done`.
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      return { kind: "needs-input", message: "Codex is waiting for your approval", prompt: "approval" };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Codex CLI reply hook
// ---------------------------------------------------------------------------

/**
 * Codex 0.172 runs hooks of its own (Claude's event names; `codex features
 * list` shows `hooks` as stable) and hands a Stop hook the reply's text
 * (`last_assistant_message`, with `turn_id`), seen in a live turn. DAEX adds
 * one async Stop hook to a tracked Codex launch as `-c` overrides: Codex keeps
 * those in a config layer of their own ("session flags") and merges it with
 * the person's layers, so their own hooks and their `notify` stay as they are
 * (a `-c notify=…` would replace theirs). The hook runs
 * `ade __ade-cli-turn-hook codex <session-id>`, which sends only the reply's
 * first line (`claudeHookPayloadSummary`) and the launch's token.
 *
 * Codex runs only hooks it trusts; an untrusted one waits for review in the
 * TUI and never runs. Trust is `hooks.state.<key>.trusted_hash`, and the same
 * layer carries it: the key is the session-flags layer's path plus
 * `:stop:0:0`, the hash the sha256 of the hook's canonical JSON
 * (`codexHookTrustPreimage`). Both were read back from 0.172's app-server
 * `hooks/list`; the person's own hooks keep their trust beside it.
 *
 * Turn state stays on OSC 7501. The hooks would add little to it (the same
 * approval wait, no question event) and each event costs a process; the
 * Stop hook gives the Work row its line, once per turn, after the turn.
 */
export const CODEX_REPLY_HOOK_TIMEOUT_SEC = 10;

/**
 * The line Codex's hook runs. Codex hands it to a shell: PowerShell on
 * Windows (`pwsh -NoProfile -Command <line>` in 0.172, Windows PowerShell
 * where pwsh is missing; both take this line), `sh`-style elsewhere.
 */
export function codexReplyHookCommand(cliPath: string, sessionId: string, platform: NodeJS.Platform): string {
  const argv = [cliPath, CLI_TURN_HOOK_COMMAND, "codex", sessionId];
  return platform === "win32"
    ? commandArrayToWindowsShellLine(argv, { kind: "powershell", shellPath: "pwsh.exe" })
    : commandArrayToLine(argv, { platform: "linux" });
}

/** What Codex 0.172 hashes (sha256) to trust a command hook: its canonical JSON, keys sorted. */
export function codexHookTrustPreimage(command: string): string {
  return JSON.stringify({
    event_name: "stop",
    hooks: [{ async: true, command, timeout: CODEX_REPLY_HOOK_TIMEOUT_SEC, type: "command" }],
  });
}

/**
 * The trust keys of the first Stop hook in the session-flags layer. On Windows
 * that layer's path takes a drive: `C:\<session-flags>\config.toml` in 0.172,
 * whatever the working directory's drive; the system drive is added in case
 * that is where it comes from. A key that names no hook is ignored.
 */
function codexSessionFlagStopHookKeys(platform: NodeJS.Platform, systemDrive: string | null | undefined): string[] {
  if (platform !== "win32") return ["/<session-flags>/config.toml:stop:0:0"];
  const drives = new Set(["C:"]);
  const drive = systemDrive?.trim().replace(/[\\/]+$/u, "").toUpperCase() ?? "";
  if (/^[A-Z]:$/u.test(drive)) drives.add(drive);
  return [...drives].map((entry) => `${entry}\\<session-flags>\\config.toml:stop:0:0`);
}

/**
 * The `-c` overrides that add DAEX's Stop hook to a Codex launch, trusted.
 * `trustedHash` is `sha256:<hex>` of `codexHookTrustPreimage(command)`; the
 * caller hashes it (this module stays free of Node APIs).
 */
export function buildCodexReplyHookConfigArgs(args: {
  command: string;
  trustedHash: string;
  platform: NodeJS.Platform;
  systemDrive?: string | null;
}): string[] {
  const command = JSON.stringify(args.command);
  const trust = codexSessionFlagStopHookKeys(args.platform, args.systemDrive)
    .map((key) => `${JSON.stringify(key)}={trusted_hash=${JSON.stringify(args.trustedHash)}}`)
    .join(",");
  return [
    "-c",
    `hooks.Stop=[{hooks=[{type="command",command=${command},async=true,timeout=${CODEX_REPLY_HOOK_TIMEOUT_SEC}}]}]`,
    "-c",
    `hooks.state={${trust}}`,
  ];
}

/** How much earlier than the turn DAEX saw start a Codex turn may have started and still be that turn. */
const CODEX_REPLY_TURN_SLACK_MS = 1_000;

/**
 * Whether a Codex Stop hook's reply line belongs to a turn before the one
 * running now: the hook runs after Codex reported `done`, so the person may
 * already have sent the next prompt, whose line stays on the row. Codex 0.172
 * turn ids are UUIDv7, whose first 48 bits are the turn's start (ms); any
 * other id is never called stale.
 */
export function codexHookReplyIsStale(payload: Record<string, unknown>, state: CliTurnState): boolean {
  const turnId = stringField(payload, "turn_id") ?? "";
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-/iu.exec(turnId);
  if (!match || state.phase === "idle" || state.turnStartedAt == null) return false;
  const startedAt = Number.parseInt(`${match[1]}${match[2]}`, 16);
  return startedAt < state.turnStartedAt - CODEX_REPLY_TURN_SLACK_MS;
}

/**
 * What an Antigravity (agy) OSC 7501 state means for the turn. agy 1.5.x
 * reports "whether the CLI is working, waiting for your input, done, or
 * failed" over OSC 7501 once its support probe (`ESC ] 7501 ; ?`) is
 * answered, or with `AGY_CLI_OSC7501=on`, which DAEX sets because its PTY
 * does not answer the probe. The words are the OSC 7501 proposal's (idle,
 * working, blocked, done, error), the ones Codex sends; agy's own spelling is
 * not yet checked live, so any other word is ignored and the heuristic stays.
 * A `blocked` report may be a question or an approval, so it names neither.
 */
export function antigravityOscTurnSignal(state: string): CliTurnSignal | null {
  switch (state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    case "error":
    case "failed":
      return { kind: "ended", reason: "failure" };
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      return { kind: "needs-input", message: "Antigravity is waiting for you" };
    default:
      return null;
  }
}

/**
 * CLIs whose own binary reports the main agent's turn over OSC 7501 with the
 * proposal's words and a `kind` on `blocked` (permission, question, auth),
 * keyed by tool type, with the name a needs-input line uses. Read from the
 * pinned binaries: Muse 1.4.25 (`state=…:app=muse`), Kimi 2.8.1
 * (`app=kimi-code`, pi-tui's `ProgramStatusController`), Grok 1.0.92
 * (`program_status.rs`), Devin 3000.15.14 and Qwen 0.28.7 (`app=qwen-code`).
 * Muse, Kimi and Grok report only
 * after a terminal answers their `ESC ] 7501 ; ?` probe, which the PTY does
 * for these (`OSC_7501_PROBE_REPLY`); Kimi also takes `PI_PROGRAM_STATUS=1`.
 * Grok sends no probe on Windows (it skips its terminal queries there), so the
 * Windows spawn turns its reports on in its `config.toml` instead
 * (`ensureGrokProgramStatus`); a person's own `program_status = "off"` keeps
 * that terminal on the screen guess. Not yet checked in a live turn.
 */
export const VENDOR_OSC_TURN_CLIS: Readonly<Record<string, string>> = {
  muse: "Muse",
  kimi: "Kimi",
  grok: "Grok",
  devin: "Devin",
  // Droid 1.23.0 (`state=…[:kind=question|permission]:app=droid`), only after
  // its startup probe is answered within 150 ms; it has no env switch.
  droid: "Droid",
  // Pi 1.7.0 (pi-tui, docs/terminal-setup.md "Program status"): `blocked`
  // for an extension dialog or login, with `PI_PROGRAM_STATUS=1` set at launch.
  pi: "Pi",
  // Qwen 0.28.7 (`app=qwen-code`, `useProgramStatus`): always reports while
  // stdout is a TTY, with no probe and no switch. `blocked` carries
  // `kind=auth|permission|question`, a cancelled turn reports `idle` and a
  // failed one `error`; the `msg` pair is base64 and not read.
  qwen: "Qwen",
};

/** What a terminal that supports OSC 7501 answers to the `ESC ] 7501 ; ?` probe. */
export const OSC_7501_PROBE_REPLY = "\x1b]7501;?\x1b\\";

/** What one main-agent OSC 7501 report from a `VENDOR_OSC_TURN_CLIS` CLI means for the turn. */
export function vendorOscTurnSignal(report: { state: string; kind: string | null }, cliName: string): CliTurnSignal | null {
  switch (report.state) {
    case "working":
      return { kind: "working" };
    case "done":
      return { kind: "ended", reason: "stop" };
    case "error":
      return { kind: "ended", reason: "failure" };
    case "idle":
      return { kind: "ended", reason: "interrupted" };
    case "blocked":
      if (report.kind === "permission") return { kind: "needs-input", message: `${cliName} is waiting for your approval`, prompt: "approval" };
      if (report.kind === "question") return { kind: "needs-input", message: `${cliName} is asking you a question`, prompt: "question" };
      if (report.kind === "auth") return { kind: "needs-input", message: `${cliName} needs you to sign in` };
      return { kind: "needs-input", message: `${cliName} is waiting for you` };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// OpenCode server events
// ---------------------------------------------------------------------------

/**
 * What one event from DAEX's own OpenCode server means for a terminal whose
 * TUI is attached to `sessionId` there (`openCodeTerminal.ts`). The TUI draws
 * no turn signal, but the server it runs on publishes the session's execution
 * and its asks, so the terminal's turn is read from those, the same events a
 * DAEX OpenCode chat reads. Only the session's own events count: a child
 * session (a subagent) neither ends the turn nor holds it.
 *
 * `phase` is the tracker's phase: an answered ask resumes a turn only while
 * the tracker is waiting on it, so a late reply never opens a turn.
 */
export function openCodeEventTurnSignal(
  event: { type: string; data?: unknown },
  sessionId: string,
  phase: CliTurnPhase,
): CliTurnSignal | null {
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
  const form = data?.form && typeof data.form === "object" ? data.form as Record<string, unknown> : null;
  const eventSessionId = typeof data?.sessionID === "string" ? data.sessionID : typeof form?.sessionID === "string" ? form.sessionID : null;
  if (!eventSessionId || eventSessionId !== sessionId) return null;
  switch (event.type) {
    case "session.execution.started":
      return { kind: "working" };
    case "session.execution.succeeded":
      return { kind: "ended", reason: "stop" };
    case "session.execution.failed":
      return { kind: "ended", reason: "failure" };
    case "session.execution.interrupted":
      return { kind: "ended", reason: "interrupted" };
    case "permission.asked": {
      const action = typeof data?.action === "string" && data.action.trim() ? data.action.trim() : null;
      return {
        kind: "needs-input",
        message: action ? `OpenCode wants your approval (${clip(action, 80)})` : "OpenCode is waiting for your approval",
        prompt: "approval",
      };
    }
    case "form.created":
      return { kind: "needs-input", message: "OpenCode is asking you a question", prompt: "question" };
    case "permission.replied":
    case "form.replied":
    case "form.cancelled":
      return phase === "needs-input" ? { kind: "working" } : null;
    default:
      return null;
  }
}

/** OpenCode's goal plugin (`opencode.goal`, OpenCode 2.4): its RPC id and its change event. */
export const OPENCODE_GOAL_RPC_ID = "opencode.goal";
export const OPENCODE_GOAL_CHANGED_EVENT = `rpc.${OPENCODE_GOAL_RPC_ID}.changed`;

/**
 * A terminal goal from OpenCode's `Goal.State` (`{ id, objective, status:
 * active|paused|complete, reason?, rounds, maxRounds, … }`, read from the
 * 2.4.2 binary), or null for none or a shape DAEX does not know. `complete`
 * shows as reached.
 */
export function openCodeGoalState(goal: unknown, now: number): CliGoalState | null {
  if (!goal || typeof goal !== "object") return null;
  const record = goal as Record<string, unknown>;
  const objective = typeof record.objective === "string" ? record.objective.trim() : "";
  if (!objective) return null;
  const status = record.status === "active" ? "active" : record.status === "paused" ? "paused" : record.status === "complete" ? "reached" : null;
  if (!status) return null;
  const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : now;
  return { condition: clip(objective, CLI_GOAL_CONDITION_LIMIT), status, updatedAt, provider: "opencode" };
}

/**
 * What one OpenCode server event says about the goal of a terminal attached to
 * `sessionId`: `{ goal }` (null once cleared) for its own session's
 * `rpc.opencode.goal.changed`, null for any other event.
 */
export function openCodeEventGoal(
  event: { type: string; data?: unknown },
  sessionId: string,
  now: number,
): { goal: CliGoalState | null } | null {
  if (event.type !== OPENCODE_GOAL_CHANGED_EVENT) return null;
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
  if (data?.sessionID !== sessionId) return null;
  return { goal: openCodeGoalState(data.goal, now) };
}

/**
 * The reply text one OpenCode server event carries for a terminal's session:
 * a finished text part of its own (`session.text.ended`), once per part, never
 * a delta. Null for any other event and for a child session's text.
 */
export function openCodeEventReplyText(event: { type: string; data?: unknown }, sessionId: string): string | null {
  if (event.type !== "session.text.ended") return null;
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
  return data?.sessionID === sessionId && typeof data.text === "string" ? data.text : null;
}

// ---------------------------------------------------------------------------
// Vendor first-run prompts
// ---------------------------------------------------------------------------

/**
 * First-run questions a CLI's vendor asks on screen before its prompt is
 * usable, which no hook or OSC 7501 state reports: Claude Code's hooks have
 * no event for its "Claude in Chrome extension detected" dialog (the row read
 * Ready), and Grok's "Help improve Grok [Opt out] [Opt in]" consent shows
 * while its OSC 7501 state says done (the row read Done). DAEX never answers
 * them (the owner's rule: a vendor's consent is the person's to give); the row
 * says the CLI waits on the person. Each entry needs every phrase on screen,
 * so a reply that only mentions one does not match. Phrases seen on the live
 * pass-10 screens and read back from the pinned binaries: Claude Code 0.3.332's
 * `ChromeAutoEnableDialog` (title "Claude in Chrome extension detected", body
 * "Turn browser tools off for future sessions with /chrome", Esc "keep browser
 * tools off") and Grok 1.0.92's "Help improve Grok" with "[Opt out]" "[Opt in]".
 * Keep the list to prompts seen there.
 */
const VENDOR_FIRST_RUN_PROMPTS: Readonly<Record<string, ReadonlyArray<{ phrases: readonly string[]; message: string }>>> = {
  claude: [{
    phrases: ["claude in chrome extension detected", "browser tools"],
    message: "Claude is asking about its Chrome extension. Answer it in the terminal.",
  }],
  grok: [{
    phrases: ["help improve grok", "opt out", "opt in"],
    message: "Grok is asking whether to share data to help improve Grok. Answer it in the terminal.",
  }],
};

/** Whether `provider` has a first-run prompt DAEX looks for (`vendorFirstRunPromptOnScreen`). */
export function hasVendorFirstRunPrompts(provider: string | null | undefined): boolean {
  return Boolean(provider && VENDOR_FIRST_RUN_PROMPTS[provider]);
}

/**
 * The Work row's message for a vendor first-run prompt on `screen`, or null.
 * Case and line wrapping do not matter: a TUI wraps its dialog to the width.
 */
export function vendorFirstRunPromptOnScreen(provider: string | null | undefined, screen: string): string | null {
  const prompts = provider ? VENDOR_FIRST_RUN_PROMPTS[provider] : undefined;
  if (!prompts) return null;
  const text = screen.toLowerCase().replace(/\s+/gu, " ");
  return prompts.find((prompt) => prompt.phrases.every((phrase) => text.includes(phrase)))?.message ?? null;
}
