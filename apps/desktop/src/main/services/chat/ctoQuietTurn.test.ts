import { describe, expect, it } from "vitest";
import type { AgentChatEvent, AgentChatProvider } from "../../../shared/types/chat";
import {
  ctoNoReplyRefusal,
  ctoPendingMidTaskReactTarget,
  ctoSilentPersonTurnFallback,
  ctoTurnEndsQuiet,
  newCtoQuietTurnState,
  noteCtoSteerStarted,
  resolveCtoFinalReplyTarget,
  startCtoQuietTurn,
  stepCtoQuietTurn,
  type CtoQuietTurnState,
} from "./ctoQuietTurn";

const said = (text: string, turnId?: string): AgentChatEvent => ({ type: "text", text, ...(turnId ? { turnId } : {}) });
const done = (turnId: string): AgentChatEvent => ({ type: "done", turnId, status: "completed" });
const person = (
  messageId: string,
  extra: Partial<Extract<AgentChatEvent, { type: "user_message" }>> = {},
): AgentChatEvent => ({ type: "user_message", text: "hi", messageId, ...extra });

/** Steps every event; returns the text the chat would show and the end state. */
function run(start: Partial<CtoQuietTurnState>, events: AgentChatEvent[], provider: AgentChatProvider = "claude") {
  const state: CtoQuietTurnState = { ...newCtoQuietTurnState(), ...start };
  const shown = events.flatMap((event) => (
    !stepCtoQuietTurn(state, event, provider) && (event.type === "text" || event.type === "reasoning") ? [event.text] : []
  ));
  return { shown, state };
}

const review = person("m-review", { metadata: { hostContinuation: { reason: "cto_review" } } });

const quietIn = (turnId: string | null): Partial<CtoQuietTurnState> => ({ quiet: { turnId } });

type Case = {
  name: string;
  start: Partial<CtoQuietTurnState>;
  events: AgentChatEvent[];
  shown: string[];
  end: Partial<CtoQuietTurnState>;
};

describe("stepCtoQuietTurn", () => {
  it.each<Case>([
    {
      name: "drops the quiet turn's text, untagged text too, and keeps another turn's",
      start: quietIn("t-1"),
      events: [said("Ok.", "t-1"), said("stray"), said("late", "t-0")],
      shown: ["late"],
      end: { quiet: { turnId: "t-1" }, reactTarget: null },
    },
    {
      name: "ends quiet only at its own turn's done",
      start: quietIn("t-1"),
      events: [done("t-0"), said("still quiet", "t-1"), done("t-1"), said("next turn", "t-2")],
      shown: ["next turn"],
      end: { quiet: null, reactTarget: null },
    },
    {
      name: "a message the turn never reads lifts nothing and takes no reaction",
      start: quietIn("t-1"),
      events: [
        person("m-q", { steerId: "s-1", deliveryState: "queued" }),
        person("m-u", { deliveryState: "unprocessed" }),
        person("m-f", { deliveryState: "failed" }),
        person("m-ade", { deliveryState: "queued", metadata: { hostContinuation: { reason: "cto_child_report" } } }),
        said("hidden", "t-1"),
      ],
      shown: [],
      end: { quiet: { turnId: "t-1" }, reactTarget: null },
    },
    {
      name: "a child's report the turn reads lifts quiet (its proof needs a reply) but takes no reaction",
      start: quietIn("t-1"),
      events: [person("m-ade", { metadata: { hostContinuation: { reason: "cto_child_report" } } }), said("here is its proof", "t-1")],
      shown: ["here is its proof"],
      end: { quiet: null, reactTarget: null },
    },
    {
      name: "the person's delivered message lifts quiet and becomes the reaction target",
      start: quietIn("t-1"),
      events: [person("m-1", { deliveryState: "delivered" }), said("answer", "t-1")],
      shown: ["answer"],
      end: {
        quiet: null,
        reactTarget: "message:m-1",
        replyTarget: { targetKey: "message:m-1", preview: "hi" },
        personWroteInTurn: true,
        personRespondedInTurn: true,
      },
    },
    {
      name: "a steer that comes back unread stops being the reaction target",
      start: { quiet: null, reactTarget: "steer:s-1" },
      events: [person("m-1", { steerId: "s-1", deliveryState: "unprocessed" })],
      shown: [],
      end: { quiet: null, reactTarget: null },
    },
    {
      name: "the person's correction is kept for the turn's end; a plain message keeps it",
      start: { quiet: null, reactTarget: null },
      events: [
        person("m-1", { text: "No, never push straight to main", deliveryState: "delivered" }),
        person("m-2", { text: "thanks", deliveryState: "delivered" }),
      ],
      shown: [],
      end: {
        quiet: null,
        reactTarget: "message:m-2",
        correction: "No, never push straight to main",
        replyTarget: { targetKey: "message:m-1", preview: "No, never push straight to main" },
        midTaskTargets: [{ targetKey: "message:m-2", preview: "thanks" }],
        personWroteInTurn: true,
      },
    },
    {
      name: "the hidden review's message silences its turn up to its done",
      start: { quiet: null, reactTarget: null },
      events: [
        review,
        { type: "reasoning", text: "Is there a lesson?", turnId: "t-2" },
        said("Saved a rule.", "t-2"),
        said("stray"),
        done("t-2"),
        said("next turn", "t-3"),
      ],
      shown: ["next turn"],
      end: { quiet: null, reactTarget: null, reviewPending: false },
    },
    {
      name: "the person writing during the review makes the turn's reply visible",
      start: { quiet: null, reactTarget: null },
      events: [review, person("m-1", { deliveryState: "delivered" }), said("answer", "t-2")],
      shown: ["answer"],
      end: {
        quiet: null,
        reactTarget: "message:m-1",
        reviewPending: false,
        replyTarget: { targetKey: "message:m-1", preview: "hi" },
        personWroteInTurn: true,
        personRespondedInTurn: true,
      },
    },
  ])("$name", ({ start, events, shown, end }) => {
    const result = run(start, events);
    expect(result.shown).toEqual(shown);
    expect(result.state).toEqual({ ...newCtoQuietTurnState(), ...end });
  });

  it.each([
    ["codex", "steer:s-1"],
    ["cursor", null],
    ["opencode", null],
  ] as const)("an accepted steer is read on %s only once its provider takes it", (provider, target) => {
    const { state } = run(
      { quiet: null, reactTarget: null },
      [person("m-1", { steerId: "s-1", deliveryState: "accepted" })],
      provider,
    );
    expect(state.reactTarget).toBe(target);
  });

  it("a review message committed before its turn starts still silences that turn", () => {
    const state = newCtoQuietTurnState();
    stepCtoQuietTurn(state, review, "opencode");
    startCtoQuietTurn(state);
    expect(stepCtoQuietTurn(state, said("Nothing to save.", "t-2"), "opencode")).toBe(true);
    // An ordinary next turn speaks again.
    stepCtoQuietTurn(state, done("t-2"), "opencode");
    startCtoQuietTurn(state);
    expect(stepCtoQuietTurn(state, said("hello", "t-3"), "opencode")).toBe(false);
  });

  it("refuses noReply when the person wrote in a turn without a reply or reaction, allows it after 👀 or words, and allows wakes", () => {
    const state = newCtoQuietTurnState();
    // Wake turn (child report): noReply allowed.
    const childWake: AgentChatEvent = {
      type: "user_message",
      text: "Child finished",
      metadata: { hostContinuation: { reason: "cto_child_report" } },
    };
    stepCtoQuietTurn(state, childWake, "claude");
    expect(ctoNoReplyRefusal(state)).toBeNull();

    // Mid-task person steer arrives inside that wake turn: now noReply is refused.
    stepCtoQuietTurn(state, { type: "user_message", text: "Can you also check staging?", steerId: "s-1", deliveryState: "delivered" }, "claude");
    expect(ctoNoReplyRefusal(state)).toContain("cannot end silently");

    // Reacting with 👀 satisfies the turn so 👀 + noReply still works.
    stepCtoQuietTurn(state, { type: "user_message_reaction", targetKey: "steer:s-1", emoji: "👀", turnId: "t-1" }, "claude");
    expect(ctoNoReplyRefusal(state)).toBeNull();

    // Another person message mid-turn reopens the requirement.
    stepCtoQuietTurn(state, { type: "user_message", text: "And run the smoke test", steerId: "s-2", deliveryState: "delivered" }, "claude");
    expect(ctoNoReplyRefusal(state)).toContain("cannot end silently");

    // Replying in words (e.g. replyNow) satisfies the turn.
    stepCtoQuietTurn(state, said("Queued the smoke test too.", "t-1"), "claude");
    expect(ctoNoReplyRefusal(state)).toBeNull();

    stepCtoQuietTurn(state, done("t-1"), "claude");
    expect(ctoNoReplyRefusal(state)).toBeNull();
  });

  it("produces a fallback reaction (👀 after delegation, 👍 otherwise) or short text if a person turn finishes silently", () => {
    const completedDone = (turnId: string): Extract<AgentChatEvent, { type: "done" }> => ({
      type: "done",
      turnId,
      status: "completed",
    });

    const delegated = newCtoQuietTurnState();
    stepCtoQuietTurn(delegated, { type: "user_message", text: "Fix the sidebar", messageId: "m-1", turnId: "t-1" }, "codex");
    stepCtoQuietTurn(delegated, { type: "tool_call", tool: "mcp__ade__spawnChat", itemId: "tc-1", args: {}, turnId: "t-1" }, "codex");
    expect(ctoSilentPersonTurnFallback(delegated, completedDone("t-1"))).toEqual({
      kind: "reaction",
      targetKey: "message:m-1",
      emoji: "👀",
    });

    const plain = newCtoQuietTurnState();
    stepCtoQuietTurn(plain, { type: "user_message", text: "Sounds good", messageId: "m-2", turnId: "t-2" }, "antigravity");
    expect(ctoSilentPersonTurnFallback(plain, completedDone("t-2"))).toEqual({
      kind: "reaction",
      targetKey: "message:m-2",
      emoji: "👍",
    });
    // Interrupted / failed turns never fabricate a fallback.
    expect(ctoSilentPersonTurnFallback(plain, { type: "done", turnId: "t-2", status: "interrupted" })).toBeNull();
    expect(ctoSilentPersonTurnFallback(plain, { type: "done", turnId: "t-2", status: "failed" })).toBeNull();

    // Without a reactTarget key, falls back to a brief text acknowledgement.
    const noKey = newCtoQuietTurnState();
    stepCtoQuietTurn(noKey, { type: "user_message", text: "Hand this off" }, "claude");
    stepCtoQuietTurn(noKey, { type: "subagent_started", taskId: "sub-1", description: "Helper task", turnId: "t-3" }, "claude");
    expect(ctoSilentPersonTurnFallback(noKey, completedDone("t-3"))).toEqual({
      kind: "text",
      text: "Passed that along — I'll follow up once it's done.",
    });
  });

  it("links the final reply to an unanswered mid-task message instead of an older opening message, and falls back to the opening message once mid-task messages were answered via replyNow", () => {
    const state = newCtoQuietTurnState();
    stepCtoQuietTurn(state, person("m-1", { text: "Opening request" }), "claude");
    expect(resolveCtoFinalReplyTarget(state)).toEqual({ targetKey: "message:m-1", preview: "Opening request" });

    // A mid-task message arrives and has NOT been answered by replyNow: final reply targets m-2 (not stale m-1).
    stepCtoQuietTurn(state, person("m-2", { text: "Mid-task follow-up", metadata: { ctoMidTask: true } }), "claude");
    expect(resolveCtoFinalReplyTarget(state)).toEqual({ targetKey: "message:m-2", preview: "Mid-task follow-up" });

    // Once replyNow answers m-2, the final reply once again targets the opening request m-1.
    state.answeredMidTaskKeys.add("message:m-2");
    expect(resolveCtoFinalReplyTarget(state)).toEqual({ targetKey: "message:m-1", preview: "Opening request" });
  });

  it("keeps a silent reaction wake hidden through reasoning and noReply, and promotes to visible on reply or real tool work", () => {
    const silent = newCtoQuietTurnState();
    silent.silentWakePending = true;
    startCtoQuietTurn(silent);
    expect(silent.silentWake).toBe(true);

    // Reasoning and noReply tool calls are dropped while silent.
    expect(stepCtoQuietTurn(silent, { type: "reasoning", text: "Just a 👍, no reply needed.", turnId: "t-1" }, "claude")).toBe(true);
    expect(stepCtoQuietTurn(silent, { type: "tool_call", tool: "mcp__ade__noReply", itemId: "tc-1", args: {}, turnId: "t-1" }, "claude")).toBe(true);
    expect(stepCtoQuietTurn(silent, { type: "tool_result", tool: "mcp__ade__noReply", itemId: "tc-1", result: { success: true }, turnId: "t-1" }, "claude")).toBe(true);
    expect(ctoTurnEndsQuiet(silent, "t-1")).toBe(true);
    stepCtoQuietTurn(silent, done("t-1"), "claude");
    expect(silent.silentWake).toBe(false);

    // Real tool work promotes the turn to visible immediately.
    const promotedByTool = newCtoQuietTurnState();
    promotedByTool.silentWakePending = true;
    startCtoQuietTurn(promotedByTool);
    expect(stepCtoQuietTurn(promotedByTool, { type: "tool_call", tool: "mcp__ade__spawnChat", itemId: "tc-2", args: {}, turnId: "t-2" }, "codex")).toBe(false);
    expect(promotedByTool.silentWake).toBe(false);

    // Visible reply promotes the turn to visible immediately.
    const promotedByText = newCtoQuietTurnState();
    promotedByText.silentWakePending = true;
    startCtoQuietTurn(promotedByText);
    expect(stepCtoQuietTurn(promotedByText, said("On it.", "t-3"), "claude")).toBe(false);
    expect(promotedByText.silentWake).toBe(false);

    // A staged wake outlives a `done` from the turn before it: the steer is
    // already queued, and its own turn still starts silent.
    const stagedNotStarted = newCtoQuietTurnState();
    stagedNotStarted.silentWakePending = true;
    expect(stepCtoQuietTurn(stagedNotStarted, done("t-before"), "claude")).toBe(false);
    expect(stagedNotStarted.silentWakePending).toBe(true);
    expect(stagedNotStarted.silentWake).toBe(false);
    startCtoQuietTurn(stagedNotStarted);
    expect(stagedNotStarted.silentWake).toBe(true);

    // An error before the staged wake starts clears silentWakePending so the
    // next person turn is never silently suppressed.
    const failedStaged = newCtoQuietTurnState();
    failedStaged.silentWakePending = true;
    expect(stepCtoQuietTurn(failedStaged, { type: "error", message: "dispatch failed", turnId: "t-err" }, "claude")).toBe(false);
    expect(failedStaged.silentWakePending).toBe(false);
    expect(failedStaged.silentWake).toBe(false);
  });

  it("recovers a mid-task steer target for react on the immediately following turn, and refuses after wakes or stale turns", () => {
    const midTaskSteer: AgentChatEvent = {
      type: "user_message",
      text: "Just thumbs up confirmations from now on",
      steerId: "s-mid",
      deliveryState: "inline",
      metadata: { ctoMidTask: true },
    };

    // Mid-task message arrived right before Turn 1 ended; Turn 2 is now running to handle it.
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      done("t-1"),
      { type: "status", turnStatus: "started", turnId: "t-2" },
    ], "claude")).toBe("steer:s-mid");

    // Refuses if Turn 2 was woken by a child report, schedule, or background subagent completion.
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      done("t-1"),
      { type: "user_message", text: "Child finished", metadata: { hostContinuation: { reason: "cto_child_report" } } },
    ], "claude")).toBeNull();
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      done("t-1"),
      { type: "subagent_result", taskId: "sub-1", status: "completed", summary: "Done", turnId: "t-2" },
    ], "claude")).toBeNull();

    // Refuses if the mid-task steer was already answered via replyNow, a linked final reply,
    // a prior reaction, or if a second turn ended.
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      { type: "text", text: "Got it.", phase: "partial_answer", replyTo: { targetKey: "steer:s-mid", preview: "Just thumbs up" }, turnId: "t-1" },
      done("t-1"),
    ], "claude")).toBeNull();
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      { type: "text", text: "Will do.", replyTo: { targetKey: "steer:s-mid", preview: "Just thumbs up" }, turnId: "t-1" },
      done("t-1"),
    ], "claude")).toBeNull();
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      { type: "user_message_reaction", targetKey: "steer:s-mid", emoji: "👍", turnId: "t-1" },
      done("t-1"),
    ], "claude")).toBeNull();
    // A host-synthesized fallback reaction on Turn 1's `done` does NOT block Turn 2's real `react`.
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      { type: "user_message_reaction", targetKey: "steer:s-mid", emoji: "👍", fallback: true, turnId: "t-1" },
      done("t-1"),
    ], "claude")).toBe("steer:s-mid");
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      midTaskSteer,
      done("t-1"),
      done("t-2"),
    ], "claude")).toBeNull();

    // Never matches an ordinary (non-mid-task) opening message from a completed turn.
    expect(ctoPendingMidTaskReactTarget([
      person("m-1", { text: "Check PR #12" }),
      done("t-1"),
    ], "claude")).toBeNull();

    // Explicit `noteCtoSteerStarted` (Claude command_lifecycle: started) restores reactTarget and replyTarget.
    const state = newCtoQuietTurnState();
    noteCtoSteerStarted(state, { targetKey: "steer:s-mid", preview: "Just thumbs up confirmations" });
    expect(state.reactTarget).toBe("steer:s-mid");
    expect(state.personWroteInTurn).toBe(true);
    expect(resolveCtoFinalReplyTarget(state)).toEqual({
      targetKey: "steer:s-mid",
      preview: "Just thumbs up confirmations",
    });
  });

  it("clears stale replyTarget when a non-person wake arrives after the person's message was answered or ended", () => {
    const state = newCtoQuietTurnState();
    stepCtoQuietTurn(state, person("m-1", { text: "Start the deploy check" }), "claude");
    stepCtoQuietTurn(state, said("Checking now.", "t-1"), "claude");
    expect(resolveCtoFinalReplyTarget(state)).toEqual({ targetKey: "message:m-1", preview: "Start the deploy check" });

    // A late child report / wake arrives after m-1 was already answered: no stale replyTo link!
    stepCtoQuietTurn(state, {
      type: "user_message",
      text: "Child finished deploy check",
      metadata: { hostContinuation: { reason: "cto_child_report" } },
    }, "claude");
    expect(resolveCtoFinalReplyTarget(state)).toBeNull();
  });
});
