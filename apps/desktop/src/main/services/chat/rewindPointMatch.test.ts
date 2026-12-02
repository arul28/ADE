import { describe, expect, it } from "vitest";
import { matchRewindPoint, type RewindMessage, type RewindPointCandidate } from "./rewindPointMatch";

// A wrong match rolls the agent's conversation back to the wrong prompt while
// DAEX restores files from another, so a doubt must answer null.
describe("matchRewindPoint", () => {
  const point = (at: number | null, value: string): RewindPointCandidate<string> => ({ at, value });

  it.each<{ name: string; messages: RewindMessage[]; points: RewindPointCandidate<string>[]; target: string; expected: string | null }>([
    {
      name: "each message takes its own point",
      messages: [{ id: "a", at: 1_000 }, { id: "b", at: 20_000 }],
      points: [point(1_100, "pa"), point(20_100, "pb")],
      target: "b",
      expected: "pb",
    },
    {
      name: "a short turn's point inside the next message's slack stays with its own message",
      messages: [{ id: "a", at: 1_000 }, { id: "b", at: 3_000 }],
      points: [point(1_100, "pa"), point(3_100, "pb")],
      target: "b",
      expected: "pb",
    },
    {
      name: "a steer the agent recorded is taken by the inline message, not the next prompt",
      messages: [{ id: "a", at: 1_000 }, { id: "s", at: 2_000, inline: true }, { id: "b", at: 9_000 }],
      points: [point(1_100, "pa"), point(7_000, "ps"), point(9_100, "pb")],
      target: "b",
      expected: "pb",
    },
    {
      name: "a message rewound away earlier has no point left",
      messages: [{ id: "a", at: 1_000 }, { id: "gone", at: 20_000 }, { id: "c", at: 40_000 }],
      points: [point(1_100, "pa"), point(40_100, "pc")],
      target: "gone",
      expected: null,
    },
    {
      name: "an inline message is never a rewind point",
      messages: [{ id: "a", at: 1_000 }, { id: "s", at: 2_000, inline: true }],
      points: [point(1_100, "pa"), point(2_100, "ps")],
      target: "s",
      expected: null,
    },
    {
      name: "without times, the place among prompts when the counts agree",
      messages: [{ id: "a", at: null }, { id: "b", at: null }],
      points: [point(null, "pa"), point(null, "pb")],
      target: "b",
      expected: "pb",
    },
    {
      name: "without times, no answer when the counts differ",
      messages: [{ id: "a", at: 1_000 }, { id: "b", at: 2_000 }],
      points: [point(null, "pa"), point(null, "pb"), point(null, "pc")],
      target: "b",
      expected: null,
    },
    {
      name: "an unknown message has no point",
      messages: [{ id: "a", at: 1_000 }],
      points: [point(1_100, "pa")],
      target: "missing",
      expected: null,
    },
  ])("$name", ({ messages, points, target, expected }) => {
    expect(matchRewindPoint({ messages, points, messageId: target })).toBe(expected);
  });
});
