/**
 * An OpenCode terminal's turn, goal and reply line, read from the events of
 * DAEX's own OpenCode server that its TUI is attached to.
 */
import { CLI_GOAL_CONDITION_LIMIT, type CliGoalState } from "./claudeHooks";
import { clip } from "./text";
import type { CliTurnPhase, CliTurnSignal } from "./turnState";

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
