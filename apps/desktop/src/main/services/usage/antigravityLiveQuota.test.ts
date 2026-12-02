import { describe, expect, it } from "vitest";
import { parseAntigravityCredits, parseAntigravityUsage } from "./antigravityLiveQuota";

// agy 1.5.20's `-p /usage` and `-p /credits --output-format json`, captured 2026-11-30.
const USAGE = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.621984601020813, reset_time: "2026-12-07T00:53:21Z" },
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.61, reset_time: "2026-12-01T04:33:00Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
          ],
        },
      ],
    },
  },
});
const CREDITS = JSON.stringify({
  conversation_id: "",
  command: { name: "credits", data: { remaining_credits: 250, upgrade_uri: "https://antigravity.google/g1-upgrade" } },
});

describe("antigravity headless output", () => {
  it.each([
    {
      name: "usage groups, with the epoch read as no reset",
      parse: () => parseAntigravityUsage(USAGE),
      expected: [
        {
          name: "Gemini Models",
          buckets: [
            { window: "weekly", remainingFraction: 0.621984601020813, resetsAtMs: Date.parse("2026-12-07T00:53:21Z") },
            { window: "5h", remainingFraction: 0.61, resetsAtMs: Date.parse("2026-12-01T04:33:00Z") },
          ],
        },
        { name: "Claude and GPT models", buckets: [{ window: "weekly", remainingFraction: 1, resetsAtMs: null }] },
      ],
    },
    { name: "usage that is not JSON (a key sign-in's error text)", parse: () => parseAntigravityUsage("Error: no quota"), expected: null },
    { name: "usage with no groups", parse: () => parseAntigravityUsage(JSON.stringify({ command: { name: "usage", data: {} } })), expected: null },
    { name: "credits balance", parse: () => parseAntigravityCredits(CREDITS), expected: 250 },
    { name: "credits from another command's result", parse: () => parseAntigravityCredits(USAGE), expected: null },
  ])("$name", ({ parse, expected }) => {
    expect(parse()).toEqual(expected);
  });
});
