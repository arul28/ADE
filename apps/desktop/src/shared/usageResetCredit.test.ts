import { describe, expect, it } from "vitest";

import {
  RESET_CREDIT_OUTCOME_TEXT,
  boundResetCreditGroups,
  resetCreditOutcomeKey,
  resetCreditOutcomeText,
  resetCreditPreview,
  resetGroupCounts,
  resetKindEffect,
} from "./usageResetCredit";
import type { UsageResetCreditResult } from "./types";

describe("resetCreditOutcomeText", () => {
  it("phrases the four real outcomes itself", () => {
    expect(resetCreditOutcomeText({ ok: true, status: "reset" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.reset);
    expect(resetCreditOutcomeText({ ok: false, status: "nothingToReset" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.nothingToReset);
    expect(resetCreditOutcomeText({ ok: false, status: "noCredit" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.noCredit);
    expect(resetCreditOutcomeText({ ok: false, status: "alreadyRedeemed" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.alreadyRedeemed);
  });

  it("prefers the host's sentence over the generic failure line", () => {
    // `failure` is the catch-all bucket, so a host that also said WHY must not
    // be flattened into "Could not use the reset credit." — the real sentence
    // is the one that tells the reader what to do next.
    expect(resetCreditOutcomeText({
      ok: false,
      status: "failure",
      message: "That Codex account is not signed in on this computer.",
    })).toBe("That Codex account is not signed in on this computer.");
  });

  it("falls back to the generic failure line when there is nothing else to say", () => {
    expect(resetCreditOutcomeText({ ok: false, status: "failure" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
    expect(resetCreditOutcomeText({ ok: false, status: "failure", message: "   " }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
    expect(resetCreditOutcomeText(null)).toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
  });

  it("shows a statusless host's own prose verbatim", () => {
    expect(resetCreditOutcomeText({ ok: false, message: "This machine cannot spend credits." }))
      .toBe("This machine cannot spend credits.");
  });

  it("never reports a reset that did not happen", () => {
    // ok without a status is the old host's success shape; ok WITH `failure`
    // is contradictory, and the safe reading is the failure.
    expect(resetCreditOutcomeText({ ok: true })).toBe(RESET_CREDIT_OUTCOME_TEXT.reset);
    expect(resetCreditOutcomeText({ ok: true, status: "failure" }))
      .toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
  });

  it("tolerates a status this build has never heard of", () => {
    // A newer host may name an outcome this build does not know. `ok` is the
    // only thing that says the credit was really spent, so an unknown status
    // reads as a reset only when the host also said it succeeded — and never
    // otherwise. Mirrored by `workResetCreditOutcomeText` on iOS.
    const unknown = (ok: boolean) =>
      resetCreditOutcomeText({ ok, status: "futureStatus" } as unknown as UsageResetCreditResult);
    expect(unknown(true)).toBe(RESET_CREDIT_OUTCOME_TEXT.reset);
    expect(unknown(false)).toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
  });

  it("does not mistake an inherited object key for a known status", () => {
    // A hostile or buggy host naming `toString` must not resolve to a function
    // through the prototype chain; it is just another unknown status.
    const inherited = (ok: boolean) =>
      resetCreditOutcomeText({ ok, status: "toString" } as unknown as UsageResetCreditResult);
    expect(inherited(false)).toBe(RESET_CREDIT_OUTCOME_TEXT.failure);
    expect(inherited(true)).toBe(RESET_CREDIT_OUTCOME_TEXT.reset);
  });
});

describe("resetCreditOutcomeKey", () => {
  it("reads an older host's statusless success as an applied reset", () => {
    // The key is what analytics records, so this shape must not be filed as a
    // failure on one surface and a reset on another.
    expect(resetCreditOutcomeKey({ ok: true })).toBe("reset");
  });

  it("names the host's own sentence as its own outcome", () => {
    expect(resetCreditOutcomeKey({ ok: false, message: "This machine cannot spend credits." }))
      .toBe("hostMessage");
  });
});


describe("boundResetCreditGroups", () => {
  // Groups from a snapshot another machine built. What survives decides
  // whether "Use one" is offered, so a group must never come out spendable
  // when the host would refuse the spend.
  it.each([
    {
      name: "no spendable reset means no spendable group, whatever the group claims",
      availableCount: 0,
      groups: [{ kind: "fable", count: 2, next: true }],
      expected: [{ kind: "fable", count: 2, blocked: "unavailable" }],
      counts: { available: 0, waiting: 2 },
    },
    {
      name: "a kind whose every reset waits is not spendable",
      availableCount: 1,
      groups: [{ kind: "weekly", count: 2, waiting: 2, next: true }],
      expected: [{ kind: "weekly", count: 2, blocked: "unavailable" }],
      counts: { available: 0, waiting: 2 },
    },
    {
      name: "waiting resets of a spendable kind stay counted apart",
      availableCount: 2,
      groups: [{ kind: "full", count: 6, waiting: 4, next: true }],
      expected: [{ kind: "full", count: 6, waiting: 4, next: true }],
      counts: { available: 2, waiting: 4 },
    },
    {
      name: "an unknown kind drops, a repeated kind keeps its first, one group stays next",
      availableCount: 3,
      groups: [
        { kind: "turbo", count: 9, next: true },
        { kind: "session", count: 1, next: true },
        { kind: "session", count: 5 },
        { kind: "weekly", count: 2, next: true },
      ],
      expected: [{ kind: "session", count: 1, next: true }, { kind: "weekly", count: 2 }],
      counts: { available: 3, waiting: 0 },
    },
    {
      name: "a reason sent as null or unknown reads as blocked, never as usable",
      availableCount: 1,
      groups: [{ kind: "session", count: 1, blocked: null, next: true }, { kind: "weekly", count: 1, blocked: "future_reason" }],
      expected: [{ kind: "session", count: 1, blocked: "unavailable" }, { kind: "weekly", count: 1, blocked: "unavailable" }],
      counts: { available: 0, waiting: 2 },
    },
  ])("$name", ({ availableCount, groups, expected, counts }) => {
    const bounded = boundResetCreditGroups(groups, availableCount);
    expect(bounded).toEqual(expected);
    expect(bounded.filter((group) => group.next).length).toBeLessThanOrEqual(1);
    expect(resetGroupCounts(bounded)).toEqual(counts);
  });
});

describe("Fable reset wording and preview", () => {
  it("never claims a weekly percentage or fabricates a weekly preview bar for Fable", () => {
    expect(resetKindEffect("fable")).toBe("Gives back what Fable used this week. It does not reset the whole week.");
    expect(resetCreditPreview({ kind: "fable" }, { fiveHour: 40, weekly: 80 })).toBeNull();
    expect(resetCreditPreview({ kind: "session" }, { fiveHour: 100, weekly: 80 })).toEqual({
      limit: "5-hour",
      leftBefore: 0,
      leftAfter: 100,
    });
    expect(resetCreditPreview({ kind: "full" }, { fiveHour: 100, weekly: 80 })).toEqual({
      limit: "Weekly",
      leftBefore: 20,
      leftAfter: 100,
    });
  });
});
