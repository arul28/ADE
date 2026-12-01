import { describe, expect, it } from "vitest";
import { balanceTitleDelimiters, tidyGeneratedTitle } from "./titleDelimiters";

describe("title quote and bracket cleanup", () => {
  const clean = { balance: balanceTitleDelimiters, tidy: tidyGeneratedTitle } as const;

  it.each([
    // A quoted word whose closing quote was trimmed off is closed again.
    ["balance", "Reply with only \"ok", "Reply with only \"ok\""],
    ["tidy", "Reply with only \"ok\".", "Reply with only \"ok\""],
    ["balance", "Reply with only \"ok\"", "Reply with only \"ok\""],
    // A stray quote that opens nothing goes.
    ["balance", "Replying with only ok\"", "Replying with only ok"],
    // A pair around the whole title goes, also one the cleanup just closed.
    ["balance", "\"Fix the parser", "Fix the parser"],
    ["balance", "\"Fix the parser\"", "Fix the parser"],
    ["balance", "'Fix the parser'", "Fix the parser"],
    ["balance", "(Fix the parser)", "Fix the parser"],
    ["balance", "`npm test` fails on CI", "`npm test` fails on CI"],
    // Brackets: a cut one is closed, a stray closer goes.
    ["balance", "Fix login (OAuth", "Fix login (OAuth)"],
    ["balance", "Fix login) flow", "Fix login flow"],
    ["balance", "Fix (the \"parser", "Fix the parser"],
    // Apostrophes and possessives are no quotes.
    ["balance", "Don't drop users' settings", "Don't drop users' settings"],
    ["balance", "Rename 'foo", "Rename 'foo'"],
    ["balance", "Fix it'", "Fix it"],
  ] as const)("%s %j -> %j", (kind, raw, expected) => {
    expect(clean[kind](raw)).toBe(expected);
  });
});
