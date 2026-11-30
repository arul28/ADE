import { describe, expect, it } from "vitest";
import {
  cliTurnQuietEndAllowed,
  copilotHookTurnSignalFor,
  createCliTurnState,
  reduceCliTurn,
  type CliTurnState,
} from "./cliTurnSignals";

/** Feed Copilot hook posts (event, ms) to a tracker, as the PTY does. */
function runCopilotHooks(state: CliTurnState, posts: ReadonlyArray<readonly [string, number]>): void {
  for (const [event, at] of posts) {
    const signal = copilotHookTurnSignalFor(state, event, { toolName: "bash" }, at);
    if (signal) reduceCliTurn(state, signal, "copilot-hooks", at);
  }
}

describe("Copilot hook turn state around an approved tool", () => {
  // Copilot's hooks are separate HTTP posts: an `agentStop` can land while the
  // approved command still runs, or just ahead of that tool's `postToolUse`.
  it.each([
    ["a stop while the approved tool runs, its tool done much later", [["agentStop", 1_000], ["postToolUse", 60_000]], "working", true],
    ["a stop that raced its tool's postToolUse", [["agentStop", 60_000], ["postToolUse", 60_400]], "idle", true],
    ["a stop with no approved tool's post yet", [["agentStop", 1_000]], "working", true],
    ["an approved tool still running, no stop", [], "working", false],
  ] as const)("%s", (_label, posts, phase, quietMayEnd) => {
    const state = createCliTurnState("copilot-hooks");
    runCopilotHooks(state, [["userPromptSubmitted", 0], ["permissionRequest", 100]]);
    expect(state.phase).toBe("needs-input");
    // The person answers the approval (the PTY's keystroke path).
    reduceCliTurn(state, { kind: "working" }, "copilot-hooks", 500);
    state.approvedToolSince = 500;

    runCopilotHooks(state, posts);
    expect(state.phase).toBe(phase);
    expect(cliTurnQuietEndAllowed(state)).toBe(quietMayEnd);
  });

  it("ends the turn on the stop when no approval is pending", () => {
    const state = createCliTurnState("copilot-hooks");
    runCopilotHooks(state, [["userPromptSubmitted", 0], ["agentStop", 5_000]]);
    expect(state.phase).toBe("idle");
  });
});
