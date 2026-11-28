import { describe, expect, it } from "vitest";
import type { TerminalSessionSummary } from "../../shared/types";
import { isSessionSnoozed } from "../../shared/sessionCanonicalState";
import {
  OPTIMISTIC_TTL_MS,
  RECONCILE_GRACE_MS,
  SessionLifecycleOverlay,
} from "./sessionLifecycleOverlay";

function row(overrides: Partial<TerminalSessionSummary> & { id: string }): TerminalSessionSummary {
  return overrides as TerminalSessionSummary;
}

describe("SessionLifecycleOverlay", () => {
  it("paints a snooze onto the host row so the shared derivation files it as snoozed", () => {
    const overlay = new SessionLifecycleOverlay();
    const untilIso = new Date(Date.now() + 3_600_000).toISOString();
    const host = row({ id: "s1" });

    expect(isSessionSnoozed(overlay.decorate(host))).toBe(false);
    overlay.begin("s1", { snoozedUntil: untilIso, snoozedAt: new Date().toISOString() });

    expect(isSessionSnoozed(overlay.decorate(host))).toBe(true);
    // The authoritative row is never mutated — only the copy handed to the UI.
    expect(host.snoozedUntil).toBeUndefined();
  });

  it("retires a patch on agreement even though the host stamps its own instant", () => {
    const overlay = new SessionLifecycleOverlay();
    overlay.begin("s1", { snoozedUntil: "2026-07-26T10:00:00.000Z", snoozedAt: "2026-07-26T09:00:00.000Z" });

    // The deadline is echoed back verbatim; only `snoozedAt` is the host's own
    // clock, and that one is reconciled by presence.
    const report = overlay.reconcile([
      row({ id: "s1", snoozedUntil: "2026-07-26T10:00:00.000Z", snoozedAt: "2026-07-26T09:00:01.000Z" }),
    ]);

    expect(report).toEqual({ reconciled: ["s1"], rolledBack: [] });
    expect(overlay.size).toBe(0);
  });

  it("does not let a re-snooze reconcile against the row's OLD deadline", () => {
    const overlay = new SessionLifecycleOverlay();
    // Row is already snoozed until 10:00; the user snoozes again, to 18:00.
    overlay.begin("s1", {
      snoozedUntil: "2026-07-26T18:00:00.000Z",
      snoozedAt: "2026-07-26T09:30:00.000Z",
      wokeAt: null,
      wokeReason: null,
    });

    const stale = row({
      id: "s1",
      snoozedUntil: "2026-07-26T10:00:00.000Z",
      snoozedAt: "2026-07-26T09:00:00.000Z",
    });
    expect(overlay.reconcile([stale])).toEqual({ reconciled: [], rolledBack: [] });
    expect(overlay.decorate(stale).snoozedUntil).toBe("2026-07-26T18:00:00.000Z");

    const fresh = row({
      id: "s1",
      snoozedUntil: "2026-07-26T18:00:00.000Z",
      snoozedAt: "2026-07-26T09:30:01.000Z",
    });
    expect(overlay.reconcile([fresh])).toEqual({ reconciled: ["s1"], rolledBack: [] });
    expect(overlay.size).toBe(0);
  });

  it("treats an equivalently spelled deadline as agreement", () => {
    const overlay = new SessionLifecycleOverlay();
    overlay.begin("s1", { snoozedUntil: "2026-07-26T18:00:00+00:00" });

    expect(overlay.reconcile([row({ id: "s1", snoozedUntil: "2026-07-26T18:00:00.000Z" })]))
      .toEqual({ reconciled: ["s1"], rolledBack: [] });
  });

  it("keeps a patch pending while the host row still disagrees", () => {
    const overlay = new SessionLifecycleOverlay();
    overlay.begin("s1", { snoozedUntil: "2026-07-26T10:00:00.000Z" });

    const report = overlay.reconcile([row({ id: "s1" })]);

    expect(report).toEqual({ reconciled: [], rolledBack: [] });
    expect(overlay.has("s1")).toBe(true);
  });

  it("compares enum columns exactly, so a different override is not agreement", () => {
    const overlay = new SessionLifecycleOverlay();
    overlay.begin("s1", { settleOverride: "active" });

    expect(overlay.reconcile([row({ id: "s1", settleOverride: "settled" })]).reconciled).toEqual([]);
    expect(overlay.reconcile([row({ id: "s1", settleOverride: "active" })]).reconciled).toEqual(["s1"]);
  });

  it("drops an unconfirmed patch at its TTL so a lost ack cannot wedge the row", () => {
    let nowMs = 1_000;
    const overlay = new SessionLifecycleOverlay({ now: () => nowMs });
    overlay.begin("s1", { settledAt: "2026-07-26T10:00:00.000Z" });

    nowMs += OPTIMISTIC_TTL_MS - 1;
    expect(overlay.reconcile([row({ id: "s1" })]).rolledBack).toEqual([]);

    nowMs += 2;
    expect(overlay.reconcile([row({ id: "s1" })]).rolledBack).toEqual(["s1"]);
    expect(overlay.size).toBe(0);
  });

  it("shortens the window to the reconcile grace once the host acks", () => {
    let nowMs = 1_000;
    const overlay = new SessionLifecycleOverlay({ now: () => nowMs });
    const token = overlay.begin("s1", { settledAt: "2026-07-26T10:00:00.000Z" });
    overlay.confirm("s1", token);

    nowMs += RECONCILE_GRACE_MS + 1;
    expect(overlay.reconcile([row({ id: "s1" })]).rolledBack).toEqual(["s1"]);
  });

  it("layers a second action over the first, and a failed write drops only its own columns", () => {
    const overlay = new SessionLifecycleOverlay();
    const first = overlay.begin("s1", { snoozedUntil: "2026-07-26T10:00:00.000Z" });
    const second = overlay.begin("s1", { snoozedUntil: "2026-07-26T18:00:00.000Z" });

    // The first write losing a race must not tear down the second write's patch.
    overlay.reject("s1", first);
    expect(overlay.decorate(row({ id: "s1" })).snoozedUntil).toBe("2026-07-26T18:00:00.000Z");

    overlay.reject("s1", second);
    expect(overlay.size).toBe(0);

    // Settle, then Undo before either lands: the Undo writes only `settledAt`,
    // so the host's stale "active" pin must not show through the settle's clear.
    const host = row({ id: "s2", settleOverride: "active" });
    const settle = overlay.begin("s2", { settledAt: "2026-07-26T10:00:00.000Z", settleOverride: null });
    const undo = overlay.begin("s2", { settledAt: null });
    expect(overlay.decorate(host)).toMatchObject({ settledAt: null, settleOverride: null });

    // A row read from before the Settle matches the Undo, but the Settle can
    // still land after it: nothing retires while an older write runs.
    const preSettle = row({ id: "s2", settledAt: null, settleOverride: null });
    expect(overlay.reconcile([preSettle]).reconciled).toEqual([]);
    overlay.confirm("s2", settle);
    overlay.confirm("s2", undo);
    expect(overlay.reconcile([preSettle]).reconciled).toEqual(["s2"]);
    const retry = overlay.begin("s2", { settledAt: "2026-07-26T10:00:00.000Z", settleOverride: null });
    overlay.begin("s2", { settledAt: null });

    // The settle aborts (the Undo moved the row): only its columns go back.
    overlay.reject("s2", retry);
    expect(overlay.decorate(host)).toMatchObject({ settledAt: null, settleOverride: "active" });
  });

  it("returns the original list untouched when nothing is pending", () => {
    const overlay = new SessionLifecycleOverlay();
    const rows = [row({ id: "s1" })];
    expect(overlay.decorateAll(rows)).toBe(rows);
  });
});
