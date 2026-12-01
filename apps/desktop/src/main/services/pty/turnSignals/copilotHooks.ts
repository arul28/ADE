/**
 * Copilot CLI's hooks: HTTP posts from a plugin DAEX hands the terminal
 * (`--plugin-dir`) to this runtime's loopback listener, and what each one
 * means for the turn and the subagents beside it.
 */
import type { CliSubagentChange } from "./claudeHooks";
import { stringField } from "./text";
import type { CliTurnSignal, CliTurnState } from "./turnState";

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
