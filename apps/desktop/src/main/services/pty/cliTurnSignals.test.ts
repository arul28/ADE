import { describe, expect, it } from "vitest";
import {
  claudeHookGoalChange,
  claudeHookPayloadSummary,
  claudeHookSubtitle,
  cliTurnQuietEndAllowed,
  copilotHookTurnSignalFor,
  createCliTurnState,
  reduceCliGoal,
  reduceCliTurn,
  vendorFirstRunPromptOnScreen,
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

});

describe("the one line of a Claude prompt or reply that leaves the hook process", () => {
  // Through the hook's summary (all that crosses to the runtime) to the Work
  // row's line. No text past that line may cross: "SECOND" marks it.
  const long = "word ".repeat(60).trim();
  it.each<[string, Record<string, unknown>, { kind: "reply" | "prompt"; line: string } | null]>([
    ["a prompt's first line", { hook_event_name: "UserPromptSubmit", prompt: "fix the login bug\nSECOND line" }, { kind: "prompt", line: "fix the login bug" }],
    ["a slash command is no prompt line", { hook_event_name: "UserPromptSubmit", prompt: "/model opus SECOND" }, null],
    ["a /goal line is a goal, not a prompt line", { hook_event_name: "UserPromptSubmit", prompt: "/goal tests pass" }, null],
    [
      "a reply's first line of words, past code and markdown marks",
      { hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "```ts\nconst SECOND = 1;\n```\n\n---\n## **Fixed** the `login` bug\nSECOND paragraph" },
      { kind: "reply", line: "Fixed the login bug" },
    ],
    ["a failed turn's reply", { hook_event_name: "StopFailure", last_assistant_message: "API Error: 401 · Please run /login\nSECOND" }, { kind: "reply", line: "API Error: 401 · Please run /login" }],
    ["a long line, clipped", { hook_event_name: "Stop", last_assistant_message: `${long}\nSECOND` }, { kind: "reply", line: `${long.slice(0, 139).trimEnd()}…` }],
    ["a reply with no words", { hook_event_name: "Stop", last_assistant_message: "```\nSECOND\n```\n- 1" }, null],
    ["an older Claude with no reply text", { hook_event_name: "Stop" }, null],
    ["no line on other events", { hook_event_name: "Notification", notification_type: "idle_prompt", last_assistant_message: "SECOND" }, null],
  ])("%s", (_label, payload, expected) => {
    const summary = claudeHookPayloadSummary(payload);
    expect(JSON.stringify(summary)).not.toContain("SECOND");
    expect(claudeHookSubtitle(summary)).toEqual(expected);
  });
});

describe("vendor first-run prompts on a CLI's screen", () => {
  // No hook or OSC 7501 state reports these, so the screen is the only signal.
  const claudeDialog = [
    "╭──────────────────────────────────────────╮",
    "│ Claude in Chrome extension detected       │",
    "│ Turn browser tools off for future         │",
    "│ sessions with /chrome.                    │",
    "│ Enter to confirm · Esc to keep browser    │",
    "│ tools off                                 │",
    "╰──────────────────────────────────────────╯",
  ].join("\n");
  const grokConsent = "  Help improve Grok\n  [Opt out]  [Opt in]\n  Read Terms and Privacy Policy";
  it.each([
    ["Claude's Chrome extension dialog", "claude", claudeDialog, "Claude is asking"],
    ["Claude's dialog wrapped mid-phrase", "claude", "Claude in Chrome\nextension detected\nbrowser tools", "Claude is asking"],
    ["Grok's consent", "grok", grokConsent, "Grok is asking"],
    ["Grok's consent in another case", "grok", "HELP IMPROVE GROK [OPT OUT] [OPT IN]", "Grok is asking"],
    ["a reply that only names the dialog", "claude", "The Claude in Chrome extension detected nothing.", null],
    ["Grok's consent without its choices", "grok", "Thanks for helping improve Grok", null],
    ["Claude's dialog text in another CLI", "codex", claudeDialog, null],
    ["Grok's consent in Claude", "claude", grokConsent, null],
    ["no provider", null, grokConsent, null],
  ])("%s", (_label, provider, screen, expected) => {
    const message = vendorFirstRunPromptOnScreen(provider, screen);
    if (expected == null) expect(message).toBeNull();
    else expect(message).toMatch(new RegExp(`^${expected}`));
  });
});
