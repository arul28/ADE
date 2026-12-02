/**
 * The turn tracker every tracked agent CLI feeds: one state per terminal,
 * moved by signals from the CLI's own source (hooks, OSC 7501, server events)
 * or from the screen guesses (`heuristic`). Pure: no timers, no services.
 */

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
