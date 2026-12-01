import { describe, expect, it } from "vitest";
import { TIMED_NO_TURN_TRIES, TIMED_RETRY_MS, timedNext } from "./sponsoredPresence";

// What a timed ask's answer does to the next one, where a wrong answer loses the person's cards: a refusal that
// passes must never end the turn's cards. When the first ask is due (the turn's own start) is the slot's
// contract, tested through it (`SponsoredReplySlot.test.tsx`).
const MINUTE = 60_000;
const EVERY = 15 * MINUTE;
const NOW = Date.UTC(2026, 10, 30, 23, 0);
// The next UTC midnight, an hour away.
const TO_MIDNIGHT = Date.UTC(2026, 11, 1) - NOW;
const STOPS = new Set<string | undefined>(["off", "consent", "not_cloud"]);

describe("timed card: the next ask", () => {
  it.each([
    // The day's limit: due again at the next UTC midnight, never a stop for the turn.
    ["the day's limit", { reason: "limit", retryInMs: TO_MIDNIGHT }, 0, { stop: false, anchor: NOW + TO_MIDNIGHT - EVERY, retryInMs: null }],
    // The server has no send of the turn yet (its ask at the send still on its way): a minute, a few times.
    ["the first no_turn", { reason: "no_turn" }, 1, { stop: false, anchor: null, retryInMs: TIMED_RETRY_MS }],
    ["the last no_turn asked again", { reason: "no_turn" }, TIMED_NO_TURN_TRIES, { stop: false, anchor: null, retryInMs: TIMED_RETRY_MS }],
    ["no_turn past the tries", { reason: "no_turn" }, TIMED_NO_TURN_TRIES + 1, { stop: true, anchor: null, retryInMs: null }],
  ])("%s", (_name, answer, noTurnTries, next) => {
    expect(timedNext(answer, STOPS, EVERY, NOW, noTurnTries)).toEqual(next);
  });
});
