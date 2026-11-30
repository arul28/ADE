import { describe, expect, it } from "vitest";
import {
  claudeHookGoalChange,
  claudeHookPayloadSummary,
  cliTurnQuietEndAllowed,
  copilotHookTurnSignalFor,
  createCliTurnState,
  reduceCliGoal,
  reduceCliTurn,
  type CliGoalState,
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

describe("a Claude terminal's goal from its hooks", () => {
  // Raw hook payloads, through the hook process's summary (all that crosses
  // to the runtime), into the goal. "reached" stands for the PTY's quiet check
  // after a Stop that asked for one.
  const prompt = (text: string) => ({ hook_event_name: "UserPromptSubmit", prompt: text });
  const setGoal = (input: Record<string, unknown>, response: Record<string, unknown>) =>
    ({ hook_event_name: "PostToolUse", tool_name: "SetGoal", tool_input: input, tool_response: response });
  const stop = (active = false) => ({ hook_event_name: "Stop", stop_hook_active: active });
  type Step = Record<string, unknown> | "reached";
  it.each<[string, Step[], Pick<CliGoalState, "condition" | "status"> | null]>([
    ["/goal sets it; any later Stop asks for the check", [prompt("/goal tests pass"), stop()], { condition: "tests pass", status: "active" }],
    ["reached after the quiet, and gone at the next prompt", [prompt("/goal tests pass"), stop(), "reached", prompt("thanks")], null],
    ["a blocked stop after \"reached\" puts it back", [prompt("/goal tests pass"), stop(), "reached", stop(true)], { condition: "tests pass", status: "active" }],
    ["/goal clear clears it", [prompt("/goal tests pass"), prompt("/goal clear")], null],
    ["/clear (SessionEnd) clears it", [prompt("/goal tests pass"), { hook_event_name: "SessionEnd", reason: "clear" }], null],
    ["a bare /goal only shows it", [prompt("/goal ship it"), stop(), "reached", prompt("/goal")], { condition: "ship it", status: "reached" }],
    ["SetGoal set directly", [setGoal({ condition: "lint clean", ask_user: false }, { condition: "lint clean", askUser: false })], { condition: "lint clean", status: "active" }],
    ["SetGoal only proposed (ask_user) is no goal", [setGoal({ condition: "lint clean" }, { condition: "lint clean", askUser: true })], null],
    ["StopFailure leaves it in force", [prompt("/goal tests pass"), { hook_event_name: "StopFailure" }], { condition: "tests pass", status: "active" }],
    ["an ordinary prompt is not a goal", [prompt("fix the /goal parser"), stop()], null],
  ])("%s", (_label, steps, expected) => {
    let goal = null as CliGoalState | null;
    let checkAsked = false;
    for (const [index, step] of steps.entries()) {
      if (step === "reached") {
        expect(checkAsked).toBe(true);
        if (goal) goal = { ...goal, status: "reached" };
        continue;
      }
      const change = claudeHookGoalChange(claudeHookPayloadSummary(step));
      if (!change) continue;
      const next = reduceCliGoal(goal, change, index);
      goal = next.goal;
      checkAsked = next.checkReached;
    }
    expect(goal ? { condition: goal.condition, status: goal.status } : null).toEqual(expected);
  });

  it("sends no prompt text but a /goal line's", () => {
    expect(claudeHookPayloadSummary(prompt("my secret plan"))).toEqual({ hook_event_name: "UserPromptSubmit" });
  });
});
