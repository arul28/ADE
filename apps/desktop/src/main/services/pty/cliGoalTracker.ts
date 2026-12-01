/**
 * A Claude terminal's goal (`/goal`), as its row and header show it. Claude's
 * hooks say most of it (`claudeHookGoalChange`, `claudeHookTranscriptGoal`);
 * a Stop with a goal in force becomes "reached" once the screen goes quiet;
 * and the line the person types covers `/goal clear`, which fires no hook.
 * The PTY service owns the entries and calls in; this module only reads and
 * writes each entry's goal fields.
 */
import { parseClaudeGoalCommand } from "../../../shared/chatGoals";
import {
  claudeHookGoalChange,
  claudeHookTranscriptGoal,
  reduceCliGoal,
  sameCliGoalCondition,
  type CliGoalHookChange,
  type CliGoalState,
  type CliTurnState,
} from "./cliTurnSignals";

/** The goal fields of a PTY entry. */
export type CliGoalEntry = {
  sessionId: string;
  disposed: boolean;
  cliTurn: CliTurnState | null;
  cliGoal: CliGoalState | null;
  cliGoalCheckTimer: ReturnType<typeof setTimeout> | null;
  cliGoalTypedLine?: string;
};

export type CliGoalTrackerDeps = {
  /** Tells the session's watchers its row changed. */
  notifyChanged: (sessionId: string) => void;
  /** When the terminal last printed anything, if known. */
  lastActivityAt: (sessionId: string) => number | undefined;
};

const CLI_GOAL_REACHED_QUIET_MS = 3_000;
const CLI_GOAL_REACHED_WATCH_MS = 120_000;

export type CliGoalTracker<E extends CliGoalEntry> = {
  /** Sets the goal; the row hears of a change in condition or status only. */
  set(entry: E, goal: CliGoalState | null): void;
  cancelReachedCheck(entry: E): void;
  scheduleReachedCheck(entry: E): void;
  /** One Claude hook's meaning for the terminal's goal. */
  applyClaudeHook(entry: E, payload: Record<string, unknown>): void;
  /** Follows the line the person types, for a submitted `/goal …`. */
  noteTypedLine(entry: E, data: string, submitted: boolean): void;
};

export function createCliGoalTracker<E extends CliGoalEntry>(deps: CliGoalTrackerDeps): CliGoalTracker<E> {
  const set = (entry: E, goal: CliGoalState | null): void => {
    const before = entry.cliGoal;
    entry.cliGoal = goal;
    if (before?.condition === goal?.condition && before?.status === goal?.status) return;
    try { deps.notifyChanged(entry.sessionId); } catch { /* best effort */ }
  };

  const cancelReachedCheck = (entry: E): void => {
    if (entry.cliGoalCheckTimer) clearTimeout(entry.cliGoalCheckTimer);
    entry.cliGoalCheckTimer = null;
  };

  /**
   * A Stop with a goal in force may be the end or a stop Claude's goal hook
   * blocked (`claudeHookGoalChange`). Claude's spinner redraws while it works
   * on, so the screen going quiet after the Stop, with the turn still idle,
   * says the goal was met. If Claude goes on after all, its next Stop arrives
   * with `stop_hook_active` and puts the goal back in force (`reduceCliGoal`).
   * A screen that never goes quiet within the watch leaves the goal in force;
   * an Esc / Ctrl-C cancels the check (an interrupt does not meet a goal).
   */
  const scheduleReachedCheck = (entry: E): void => {
    cancelReachedCheck(entry);
    const stoppedAt = Date.now();
    const check = (): void => {
      entry.cliGoalCheckTimer = null;
      const goal = entry.cliGoal;
      if (entry.disposed || !goal || goal.status !== "active") return;
      if (entry.cliTurn && entry.cliTurn.phase !== "idle") return;
      const now = Date.now();
      const lastOutputAt = Math.max(stoppedAt, deps.lastActivityAt(entry.sessionId) ?? stoppedAt);
      const quietMs = now - lastOutputAt;
      if (quietMs >= CLI_GOAL_REACHED_QUIET_MS) {
        set(entry, { ...goal, status: "reached", updatedAt: now });
        return;
      }
      if (now - stoppedAt >= CLI_GOAL_REACHED_WATCH_MS) return;
      entry.cliGoalCheckTimer = setTimeout(check, CLI_GOAL_REACHED_QUIET_MS - quietMs + 50);
    };
    entry.cliGoalCheckTimer = setTimeout(check, CLI_GOAL_REACHED_QUIET_MS);
  };

  const applyClaudeHook = (entry: E, payload: Record<string, unknown>): void => {
    if (entry.disposed) return;
    // What Claude's transcript says first (`claudeTranscriptGoalSummary`): a
    // goal the person approved inside the TUI fired no hook of its own. Only
    // a change counts, so a goal DAEX already shows keeps its state; its
    // "reached" check runs on the Stop below as before.
    const recorded = claudeHookTranscriptGoal(payload);
    if (recorded) {
      const goal = entry.cliGoal;
      const same = sameCliGoalCondition(goal?.condition, recorded.condition);
      if (recorded.state === "active" && !same) {
        cancelReachedCheck(entry);
        set(entry, reduceCliGoal(goal, { kind: "set", condition: recorded.condition }, Date.now()).goal);
      } else if (recorded.state === "reached" && same && goal?.status === "active") {
        cancelReachedCheck(entry);
        set(entry, { ...goal, status: "reached", updatedAt: Date.now() });
      } else if (recorded.state === "cleared" && same) {
        cancelReachedCheck(entry);
        set(entry, null);
      }
    }
    const change = claudeHookGoalChange(payload);
    if (!change) return;
    // Anything but a Stop says Claude is not resting: a pending check is stale.
    if (change.kind !== "stop") cancelReachedCheck(entry);
    const next = reduceCliGoal(entry.cliGoal, change, Date.now());
    set(entry, next.goal);
    if (next.checkReached) scheduleReachedCheck(entry);
  };

  /**
   * Claude's `/goal` command runs inside the TUI (a local command): `/goal
   * clear` fires no UserPromptSubmit and no other hook (Claude Code 2.1.325),
   * so a "Goal reached" or a cleared goal would stay on the row. The line the
   * person types is followed here, and a submitted `/goal …` line applies as
   * its hook would. Keys that move the cursor make the line unknowable, so
   * they drop it; a line with no `/goal` is never kept past its Enter.
   */
  const noteTypedLine = (entry: E, data: string, submitted: boolean): void => {
    let line = entry.cliGoalTypedLine ?? "";
    // Bracketed paste markers carry no text of their own.
    const text = data.replace(/\x1b\[20[01]~/g, "");
    for (const char of text) {
      if (char === "\r" || char === "\n") {
        const command = line.length <= 4_096 && /^\s*\/goal(?:\s|$)/u.test(line) ? parseClaudeGoalCommand(line) : null;
        line = "";
        if (!command || command.kind === "show") continue;
        cancelReachedCheck(entry);
        const change: CliGoalHookChange = command.kind === "clear"
          ? { kind: "clear" }
          : { kind: "set", condition: command.condition.slice(0, 500) };
        set(entry, reduceCliGoal(entry.cliGoal, change, Date.now()).goal);
        continue;
      }
      if (char === "\x7f" || char === "\b") {
        line = line.slice(0, -1);
      } else if (char === "\x15" || char === "\x03" || char === "\x1b") {
        // Ctrl-U, Ctrl-C, or the start of an escape sequence (Esc, arrows).
        line = "";
        if (char === "\x1b") break;
      } else if (char >= " ") {
        line += char;
      }
    }
    entry.cliGoalTypedLine = submitted ? "" : line.slice(-4_096);
  };

  return { set, cancelReachedCheck, scheduleReachedCheck, applyClaudeHook, noteTypedLine };
}
