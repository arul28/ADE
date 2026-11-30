import { describe, expect, it } from "vitest";
import { TIMED_RETRY_MS, timedDueIn, timedNext } from "./sponsoredPresence";

// The timed ask's clock: when it is due, and what each answer does to the next one. The server keeps the real
// spacing; a wrong wait here either never asks in an honest turn or burns the chat's minutes on a failure.
const MINUTE = 60_000;
const EVERY = 15 * MINUTE;
const NOW = Date.UTC(2026, 10, 30, 23, 0);
// The next UTC midnight, an hour away.
const TO_MIDNIGHT = Date.UTC(2026, 11, 1) - NOW;
const STOPS = new Set<string | undefined>(["off", "consent", "not_cloud", "no_turn"]);

describe("timed card timing", () => {
  it.each([
    // A window opened 10 minutes into a turn: due 5 minutes on, from the turn's own start, not from now.
    ["a window opened mid-turn", null, NOW - 10 * MINUTE, 5 * MINUTE],
    ["the chat's later card request", NOW - 2 * MINUTE, NOW - 10 * MINUTE, 13 * MINUTE],
    ["a turn started an hour ago", null, NOW - 60 * MINUTE, -45 * MINUTE],
  ])("due: %s", (_name, anchor, startedAt, due) => {
    expect(timedDueIn(anchor, startedAt, EVERY, NOW)).toBe(due);
  });

  it.each([
    // A failure before the server answered consumes nothing: a minute, the anchor kept.
    ["a failure here", null, { stop: false, anchor: null, retryInMs: TIMED_RETRY_MS }],
    // The day's limit: due again at the next UTC midnight, never a stop for the turn.
    ["the day's limit", { reason: "limit", retryInMs: TO_MIDNIGHT }, { stop: false, anchor: NOW + TO_MIDNIGHT - EVERY, retryInMs: null }],
    ["too soon by the server's clock", { reason: "too_soon", retryInMs: 4 * MINUTE }, { stop: false, anchor: NOW + 4 * MINUTE - EVERY, retryInMs: null }],
    ["a proof the server could not write", { reason: "unavailable", retryInMs: MINUTE }, { stop: false, anchor: NOW + MINUTE - EVERY, retryInMs: null }],
    ["a turn with no ask at its send", { reason: "no_turn" }, { stop: true, anchor: null, retryInMs: null }],
    ["a card", { reason: undefined }, { stop: false, anchor: NOW, retryInMs: null }],
    ["no fill", { reason: "no_fill" }, { stop: false, anchor: NOW, retryInMs: null }],
  ])("next: %s", (_name, answer, next) => {
    expect(timedNext(answer, STOPS, EVERY, NOW)).toEqual(next);
  });
});
