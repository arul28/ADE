import { describe, expect, it } from "vitest";
import type { AgentChatEvent, AgentChatProvider } from "../../../shared/types/chat";
import { newCtoQuietTurnState, startCtoQuietTurn, stepCtoQuietTurn, type CtoQuietTurnState } from "./ctoQuietTurn";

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
      end: { quiet: null, reactTarget: "message:m-1", replyTarget: { targetKey: "message:m-1", preview: "hi" } },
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
});
