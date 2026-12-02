import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionSummary } from "../../../shared/types";
import type { AdeDb } from "../state/kvDb";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { createSessionService } from "./sessionService";
import { createSettleLifecycleWriter } from "./settleLifecycleWriter";
import { createSettleWiring } from "./settleWiring";
import { setSessionLifecycleSettings } from "./sessionLifecycleSettings";
import { createSettledLaneReleaseService, SETTLED_LANE_RELEASE_DELAY_MS } from "./settledLaneReleaseService";
import type { SettleAbortedReason, SettleSessionsOutcome } from "./settlingStateRegistry";

/**
 * The settle-lifecycle chokepoint.
 *
 * `settled_at` is written and cleared from ten call paths, four of them not
 * named "settle" or "unsettle" and one of them running per terminal output
 * chunk. Attaching an async teardown to that was tried and cut in PR #1059: it
 * produced a P1 every review round, because a decision taken at t0 and applied
 * at t0+T has no way to know the world moved in between.
 *
 * These pin the two properties that fix the class: every mutation goes through
 * one function, and every mutation moves a revision a later write can be made
 * conditional on.
 */

function createLogger() {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as const;
}

function makeProjectRoot(prefix = "ade-settle-chokepoint-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(root, ".ade", "artifacts"), { recursive: true });
  return root;
}

function insertProjectGraph(db: AdeDb) {
  const now = "2026-08-11T00:00:00.000Z";
  db.run(
    `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
     values (?, ?, ?, ?, ?, ?)`,
    ["project-1", "/repo/ade", "ADE", "main", now, now],
  );
  db.run(
    `insert into lanes(
      id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path, attached_root_path,
      is_edit_protected, parent_lane_id, color, icon, tags_json, folder, status, created_at, archived_at
    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "lane-1", "project-1", "Lane 1", null, "worktree", "main", "ade/lane-1",
      "/repo/ade/.ade/worktrees/lane-1", null, 0, null, null, null, "[]", null, "active", now, null,
    ],
  );
}

describe("settle-lifecycle writer", () => {
  const activeDisposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (activeDisposers.length) await activeDisposers.pop()?.();
  });

  async function withService(): Promise<ReturnType<typeof createSessionService>> {
    const projectRoot = makeProjectRoot();
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-1",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Chat",
      startedAt: "2026-08-11T00:01:00.000Z",
      transcriptPath: "/tmp/session-1.log",
      toolType: "codex-chat",
    });
    return service;
  }

  /**
   * The load-bearing one. A guard belongs to the writer, not the callers — so
   * the guarantee is only real if no other writer exists. This scans the source
   * rather than trusting review, because the failure mode is someone adding an
   * eleventh path in six months.
   */

  it("bumps the revision on every settle-lifecycle path", async () => {
    const service = await withService();
    let previous = service.getSettleLifecycleRevision("session-1");
    expect(previous).toBe(0);

    const bumped = (label: string) => {
      const next = service.getSettleLifecycleRevision("session-1");
      expect(next, `${label} must move the revision`).toBeGreaterThan(previous);
      previous = next;
    };

    service.settleSessions(["session-1"]);
    bumped("settleSessions (W1)");

    service.unsettleSession("session-1");
    bumped("unsettleSession (C1)");

    service.settleSession("session-1");
    bumped("settleSession (W2)");

    service.unsettleSessions(["session-1"]);
    bumped("unsettleSessions (C2)");

    // `settle_override` never touches `settled_at`, but a `'settled'` pin makes
    // the row read as settled all the same — so it has to move the revision or
    // the guard is blind to it.
    service.setSettleOverride("session-1", "settled");
    bumped("setSettleOverride (W3)");

    service.setSettleOverrides(["session-1"], null);
    bumped("setSettleOverrides (W3 bulk)");

    service.clearTurnStartMarkers("session-1");
    bumped("clearTurnStartMarkers (C3)");

    service.setLastOutputPreview("session-1", "output", { clearSettled: true });
    bumped("setLastOutputPreview (C4)");

    service.touchSessionActivity("session-1");
    bumped("touchSessionActivity (C5)");

    service.markLastTurnFailed("session-1");
    bumped("markLastTurnFailed (C6)");

    service.requestAttention("session-1", "need you");
    bumped("requestAttention (C7)");
  });

  /**
   * The counterpart: a write that does NOT touch the settle tuple must leave
   * the revision alone, or a guard built on it would reject settles for reasons
   * that have nothing to do with settling.
   */
  it("leaves the revision alone for writes that do not touch the settle tuple", async () => {
    const service = await withService();
    service.settleSessions(["session-1"]);
    const settled = service.getSettleLifecycleRevision("session-1");

    // Explicitly opted out of clearing the settle — the agent-CLI case.
    service.setLastOutputPreview("session-1", "trailing agent output");
    service.touchSessionActivity("session-1", "2026-08-11T00:05:00.000Z", { clearSettled: false });
    service.setSummary("session-1", "a summary");

    expect(service.getSettleLifecycleRevision("session-1")).toBe(settled);
    expect(service.get("session-1")?.settledAt).toBeTruthy();
  });

  it("keeps revisions per session", async () => {
    const service = await withService();
    service.create({
      sessionId: "session-2",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Other",
      startedAt: "2026-08-11T00:02:00.000Z",
      transcriptPath: "/tmp/session-2.log",
      toolType: "codex-chat",
    });

    service.settleSessions(["session-1"]);

    expect(service.getSettleLifecycleRevision("session-1")).toBe(1);
    expect(service.getSettleLifecycleRevision("session-2")).toBe(0);
  });

  it("bumps every id in a bulk mutation, not just the first", async () => {
    const service = await withService();
    service.create({
      sessionId: "session-2",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Other",
      startedAt: "2026-08-11T00:02:00.000Z",
      transcriptPath: "/tmp/session-2.log",
      toolType: "codex-chat",
    });

    service.settleSessions(["session-1", "session-2"]);

    expect(service.getSettleLifecycleRevision("session-1")).toBe(1);
    expect(service.getSettleLifecycleRevision("session-2")).toBe(1);
  });

  /**
   * A bump can land in either store — the table normally, memory when the table
   * write fails. If the table then starts working it begins its own count at 1,
   * so a reader that preferred one store could hand back a LOWER number than it
   * had already returned. A revision that moves backwards is worse than none: it
   * lets a stale settle match a token it should have missed.
   */
  it("never reports a revision lower than one it has already reported", async () => {
    const projectRoot = makeProjectRoot();
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);

    // Force the persisted bump to fail so it falls back to memory.
    const realRun = db.run.bind(db);
    (db as unknown as { run: typeof db.run }).run = (sql: string, params?: unknown[]) => {
      if (sql.includes("session_lifecycle_revisions")) throw new Error("table unavailable");
      return realRun(sql, params as never);
    };

    const service = createSessionService({ db });
    service.create({
      sessionId: "session-1",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Chat",
      startedAt: "2026-08-11T00:01:00.000Z",
      transcriptPath: "/tmp/session-1.log",
      toolType: "codex-chat",
    });

    service.settleSessions(["session-1"]);
    service.unsettleSessions(["session-1"]);
    service.settleSessions(["session-1"]);
    const afterFallback = service.getSettleLifecycleRevision("session-1");
    expect(afterFallback).toBeGreaterThanOrEqual(3);

    // The table starts working again; its own count restarts at 1.
    (db as unknown as { run: typeof db.run }).run = realRun;
    service.unsettleSessions(["session-1"]);

    expect(service.getSettleLifecycleRevision("session-1")).toBeGreaterThan(afterFallback);
  });

  /**
   * The dangerous direction, and the subtle one. Another ADE process can push
   * the persisted revision ahead of this process's private counter. If a local
   * mutation's table write then fails, incrementing the private counter alone
   * can leave `max(persisted, inProcess)` UNCHANGED across a real change — and a
   * teardown holding that token would accept a decision the world has already
   * invalidated.
   */
  it("still advances when a sibling process is ahead and the local write fails", async () => {
    const projectRoot = makeProjectRoot();
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());
    insertProjectGraph(db);
    const service = createSessionService({ db });
    service.create({
      sessionId: "session-1",
      laneId: "lane-1",
      ptyId: null,
      tracked: true,
      title: "Chat",
      startedAt: "2026-08-11T00:01:00.000Z",
      transcriptPath: "/tmp/session-1.log",
      toolType: "codex-chat",
    });

    // A sibling process advanced the token to 5; this process has seen nothing.
    db.run(
      "insert into session_lifecycle_revisions (session_id, revision) values (?, 5)"
      + " on conflict(session_id) do update set revision = 5",
      ["session-1"],
    );
    const before = service.getSettleLifecycleRevision("session-1");
    expect(before).toBe(5);

    // Now this process mutates, and its own token write fails.
    const realRun = db.run.bind(db);
    (db as unknown as { run: typeof db.run }).run = (sql: string, params?: unknown[]) => {
      if (sql.includes("session_lifecycle_revisions")) throw new Error("token write failed");
      return realRun(sql, params as never);
    };
    service.settleSessions(["session-1"]);
    (db as unknown as { run: typeof db.run }).run = realRun;

    expect(
      service.getSettleLifecycleRevision("session-1"),
      "a real mutation must be visible even when its token write failed",
    ).toBeGreaterThan(before);
  });

  /**
   * Documents a deliberate choice rather than a bug. `sqlite3_changes` counts
   * matched rows, not differing values, so re-clearing an already-clear tuple
   * spends a revision. Predicating the UPDATE on "would actually change" was
   * tried and reverted: it gates the caller's own columns too, and the preview
   * silently stopped being written. Over-bumping is the safe direction — a spent
   * revision costs a re-taken settle, a missed one accepts a stale decision —
   * and step 2's swallow rule is what stops a session's idle output
   * invalidating its own teardown.
   */
  it("spends a revision on a no-op clear, and still writes the caller's columns", async () => {
    const service = await withService();
    const before = service.getSettleLifecycleRevision("session-1");

    service.setLastOutputPreview("session-1", "tick one", { clearSettled: true });

    expect(service.getSettleLifecycleRevision("session-1")).toBeGreaterThan(before);
    expect(service.get("session-1")?.lastOutputPreview).toBe("tick one");
  });

  it("keeps the host-local settle tables out of CRR replication", async () => {
    const projectRoot = makeProjectRoot();
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    activeDisposers.push(async () => db.close());

    const clockTable = (table: string) =>
      db.get<{ present: number }>(
        "select 1 as present from sqlite_master where type = 'table' and name = ?",
        [`${table}__crsql_clock`],
      );

    // cr-sqlite ships macOS-only binaries; on Linux CI the extension is absent
    // (`db.crsqlite_unavailable`) and NO table has a clock, so "excluded from
    // CRR" is trivially true and unfalsifiable there. Assert it where it can
    // actually fail, and say plainly why it cannot elsewhere — a green assertion
    // that could never go red is exactly what the first version of this test was.
    const crrLoaded = db.get<{ present: number }>(
      "select 1 as present from sqlite_master where type = 'table' and name like '%__crsql_clock' limit 1",
    ) !== null;

    if (crrLoaded) {
      // A host-local concurrency token must never reach another device: it is
      // meaningless there, and on the CRR `terminal_sessions` row it would add a
      // per-column clock entry to the throttled preview write path.
      expect(clockTable("session_lifecycle_revisions")).toBeNull();
      // Positive control: proves the assertions above can fail.
      expect(clockTable("terminal_sessions")).not.toBeNull();
    }

    for (const table of ["session_lifecycle_revisions"]) {
      expect(
        db.get<{ name: string }>(
          "select name from sqlite_master where type = 'table' and name = ?",
          [table],
        )?.name,
        `${table} must exist locally even though it never replicates`,
      ).toBe(table);
    }
  });

});

/**
 * The race matrix from the settle design (§2), tested directly against the
 * lifecycle revision and the settling window — with a real, awaited check.
 *
 * A settle reads whether the session's turn is running and only then writes.
 * The check callback is a seam we drive by hand: whatever it does is what the
 * world would have been doing while that read was in flight.
 */

describe("settle race matrix", () => {
  const disposers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (disposers.length) await disposers.pop()?.();
  });

  async function fixture() {
    const projectRoot = makeProjectRoot("ade-settle-race-");
    const db = await openFreshKvDb(path.join(projectRoot, ".ade", "ade.db"), createLogger() as any);
    disposers.push(async () => db.close());
    insertProjectGraph(db);
    // The check seam the race matrix drives. Whatever this does is what the
    // world was doing while the settle's turn read was in flight.
    let duringCheck: (sessionId: string) => void | Promise<void> = () => {};
    // What a check that refused reports back (a working chat).
    let checkAbortedBy: SettleAbortedReason | null = null;
    const remoteWrites: Array<{ columns: string[]; changesetSessionCount: number }> = [];
    const service = createSessionService({
      db,
      onRemoteSettleWrite: (args) => { remoteWrites.push(args); },
      checkSettle: async (sessionId) => {
        await duringCheck(sessionId);
        return checkAbortedBy ? { abortedBy: checkAbortedBy } : {};
      },
    });
    const setDuringCheck = (fn: (sessionId: string) => void | Promise<void>) => {
      duringCheck = fn;
    };
    const setCheckAbortedBy = (reason: SettleAbortedReason | null) => {
      checkAbortedBy = reason;
    };
    const create = (id: string) =>
      service.create({
        sessionId: id,
        laneId: "lane-1",
        ptyId: null,
        tracked: true,
        title: "Chat",
        startedAt: "2026-08-11T00:01:00.000Z",
        transcriptPath: `/tmp/${id}.log`,
        toolType: "codex-chat",
      });
    create("session-1");
    return {
      db,
      service,
      create,
      setDuringCheck,
      setCheckAbortedBy,
      remoteWrites,
    };
  }

  /**
   * A leaked window makes every later settle of the session join one that
   * never ends, so the session can never be settled again. Proven through
   * behavior: the next settle must not come back `joined_in_flight`.
   */
  async function expectWindowClosed(
    service: Awaited<ReturnType<typeof fixture>>["service"],
    sessionId = "session-1",
  ): Promise<void> {
    const next = await service.settleSessionsReportingAborts([sessionId]);
    expect(next.aborted.map((entry) => entry.reason)).not.toContain("joined_in_flight");
  }

  /**
   * R1 — settle vs turn start. The worst case: the user is actively working and
   * the row goes quiet. C3 fires during the check; the settle must be abandoned,
   * not applied afterwards.
   */
  it("R1: a turn starting during the check abandons the settle", async () => {
    const { service, setDuringCheck } = await fixture();
    await service.settleSessions(["session-1"]);
    service.unsettleSession("session-1");

    setDuringCheck(() => {
      service.clearTurnStartMarkers("session-1");
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    expect(outcome.settled).toEqual([]);
    expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason: "turn_start" }]);
    expect(service.get("session-1")?.settledAt).toBeNull();
    // A leaked window would swallow this session's output forever and leave it
    // permanently unsettleable — the mechanism's worst failure mode.
    service.unsettleSession("session-1");
    await expectWindowClosed(service);
  });

  /**
   * A working chat cannot be settled, whoever asks, and settling stops nothing.
   *
   * Through the real wiring the hosts use: a running turn and a turn accepted
   * but not yet started both refuse with `turn_running`; a read that never
   * answers, or a chat another brain runs, refuses with `status_unknown` rather
   * than filing a chat it could not see; a resting chat settles.
   */
  it.each([
    ["user", { status: "active" }, "turn_running"],
    ["operator", { status: "active" }, "turn_running"],
    ["pr_merge", { status: "active" }, "turn_running"],
    ["user", { status: "idle", turnAcceptedAt: "2026-08-11T00:02:00.000Z" }, "turn_running"],
    ["pr_merge", { status: "idle", turnAcceptedAt: "2026-08-11T00:02:00.000Z" }, "turn_running"],
    ["user", "never", "status_unknown"],
    ["pr_merge", { status: "idle", runtimeOwnedElsewhere: { pid: 4242 } }, "status_unknown"],
    ["user", { status: "idle" }, null],
    ["pr_merge", { status: "idle" }, null],
  ] as const)("a %s settle of a chat reading %j is refused with %s", async (source, summary, reason) => {
    const { db } = await fixture();
    const service = createSessionService({
      db,
      checkSettle: createSettleWiring({
        surface: "desktop",
        agentChatService: {
          getSessionSummary: async () => (summary === "never" ? await new Promise<never>(() => {}) : summary),
        },
      }).checkSettle,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = service.settleSessionsReportingAborts(["session-1"], { source });
      await vi.advanceTimersByTimeAsync(10_000);
      const outcome = await pending;
      if (reason) {
        expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason }]);
        expect(outcome.settled).toEqual([]);
        expect(service.get("session-1")?.settledAt).toBeNull();
      } else {
        expect(outcome.aborted).toEqual([]);
        expect(outcome.settled).toEqual(["session-1"]);
        expect(service.get("session-1")?.settledAt).toBeTruthy();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not settle a session whose check refused", async () => {
    const { service, setCheckAbortedBy } = await fixture();
    setCheckAbortedBy("turn_running");

    const outcome = await service.settleSessionsReportingAborts(["session-1"], { source: "pr_merge" });

    expect(outcome.settled).toEqual([]);
    expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason: "turn_running" }]);
    expect(service.get("session-1")?.settledAt).toBeNull();
    setCheckAbortedBy(null);
    await expectWindowClosed(service);
  });

  /**
   * Any turn start — a scheduled wake, a cron, a background job reporting back
   * — takes a chat out of settled, and touches nothing else: the question the
   * agent raised stays up, a keep-active pin survives, and a settle still in
   * its window is abandoned rather than landing on a working chat.
   */
  it("a host-started turn unsettles the chat and touches nothing else", async () => {
    const { db, service, setDuringCheck } = await fixture();
    await service.settleSessionsReportingAborts(["session-1"]);
    // An `ade chat ask` hand raised after the settle, written as the agent's
    // request lands (a settle clears attention, so it cannot come first).
    db.run(
      "update terminal_sessions set attention_requested_at = ?, attention_source = 'agent_explicit' where id = ?",
      ["2026-08-11T00:05:00.000Z", "session-1"],
    );

    expect(service.clearSettleOnTurnStart("session-1")).toBe(true);
    expect(service.get("session-1")?.settledAt).toBeNull();
    expect(service.get("session-1")?.attentionRequestedAt).toBe("2026-08-11T00:05:00.000Z");

    // Not settled, pinned keep-active: nothing to clear, so nothing is written.
    service.setSettleOverride("session-1", "active");
    const revision = service.getSettleLifecycleRevision("session-1");
    expect(service.clearSettleOnTurnStart("session-1")).toBe(false);
    expect(service.getSettleLifecycleRevision("session-1")).toBe(revision);
    expect(service.get("session-1")?.settleOverride).toBe("active");

    // A turn that starts while a settle is mid-check abandons it, pin intact.
    setDuringCheck(() => { service.clearSettleOnTurnStart("session-1"); });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);
    expect(outcome).toEqual({ settled: [], aborted: [{ sessionId: "session-1", reason: "turn_start" }] });
    expect(service.get("session-1")?.settleOverride).toBe("active");
  });

  /**
   * R2 — settle abandoned after the check ran. What this pins is the reporting
   * half: the caller is told, and never sees silent success. #1059 returned
   * success and that is what a caller built on.
   */
  it("R2: an abandoned settle reports the reason instead of silent success", async () => {
    const { service, setDuringCheck } = await fixture();
    let checkRan = false;

    setDuringCheck(() => {
      checkRan = true;
      service.requestAttention("session-1", "need you");
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    expect(checkRan).toBe(true);
    expect(outcome.settled).toEqual([]);
    expect(outcome.aborted[0]).toMatchObject({ sessionId: "session-1", reason: "attention_requested" });
  });

  it("rejects lifecycle activity arriving after the check but before the guarded commit", async () => {
    const { db, service } = await fixture();
    const sibling = createSessionService({ db });
    const result = await service.settleSessionsReportingAborts(["session-1"], { source: "pr_merge" }, () => {
      // A separate service has its own in-memory revision map; the final
      // commit must see its shared database revision, not just local state.
      sibling.clearTurnStartMarkers("session-1");
      return true;
    });
    expect(result.settled).toEqual([]);
    expect(result.aborted).toEqual([{ sessionId: "session-1", reason: "lifecycle_changed" }]);
    expect(service.get("session-1")?.settledAt).toBeNull();
  });

  /**
   * R4 — concurrent settle sources. PR-merge auto-settle racing a user settle
   * must not file one session twice.
   */
  it("R4: a second settle joins the in-flight one instead of settling twice", async () => {
    const { service, setDuringCheck } = await fixture();
    let checks = 0;

    let inner: Awaited<ReturnType<typeof service.settleSessionsReportingAborts>> | null = null;
    setDuringCheck(async () => {
      checks += 1;
      // Re-entrant settle, exactly as a PR-merge poll landing mid-user-settle.
      // The window is already open, so this must JOIN rather than check
      // again — the check counter is what proves it.
      inner = await service.settleSessionsReportingAborts(["session-1"]);
    });

    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    expect(checks, "the joined settle must not start its own check").toBe(1);
    expect(outcome.settled).toEqual(["session-1"]);
    // The joiner does NOT report success. It filed nothing, and a caller with a
    // durable consequence — the PR poller marking a merge handled — must not
    // consume that merge on the strength of someone else's in-flight settle,
    // which may yet abort. It is also not counted as settled, so a bulk caller
    // cannot see one session twice.
    expect(inner).toMatchObject({
      settled: [],
      aborted: [{ sessionId: "session-1", reason: "joined_in_flight" }],
    });
  });

  /**
   * R6 — output during the check, the high-frequency shape of R1. Settle stops
   * nothing, so a background shell keeps printing while the settle is in its
   * window. C4/C5 must be swallowed on all three axes or a chat with live
   * background work could never be settled.
   */
  it("R6: output during the check is swallowed on all three axes", async () => {
    const { service, setDuringCheck } = await fixture();
    const revisionBefore = service.getSettleLifecycleRevision("session-1");

    setDuringCheck(() => {
      service.setLastOutputPreview("session-1", "final chunk", { clearSettled: true });
      service.touchSessionActivity("session-1", "2026-08-11T00:09:00.000Z");
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    // 1. did not abort
    expect(outcome.aborted).toEqual([]);
    expect(outcome.settled).toEqual(["session-1"]);
    // 2. did not bump the revision (only the settle itself did)
    expect(service.getSettleLifecycleRevision("session-1")).toBe(revisionBefore + 1);
    // 3. did not clear the tuple — and the preview still landed, so the row
    //    keeps showing live output while it settles.
    const row = service.get("session-1");
    expect(row?.settledAt).toBeTruthy();
    expect(row?.lastOutputPreview).toBe("final chunk");
  });

  it("R6b: the same output OUTSIDE the settling window clears normally", async () => {
    const { service } = await fixture();
    await service.settleSessions(["session-1"]);
    expect(service.get("session-1")?.settledAt).toBeTruthy();

    service.setLastOutputPreview("session-1", "later output", { clearSettled: true });

    // The swallow is scoped to the window and nothing else.
    expect(service.get("session-1")?.settledAt).toBeNull();
  });

  /**
   * R7 — a peer's settle bypassing the writer.
   *
   * Not in the original matrix: it surfaced while implementing step 1. A paired
   * DESKTOP peer's settle arrives through `crsql_changes` and never passes the
   * chokepoint, so this host's revision does not move for it. Step 0
   * deliberately left desktop peers replicating, so this is reachable in
   * production.
   *
   * This test exists to show the BLAST RADIUS of a bypassing write, per the
   * coordinator's step-3 review scope — it asserts today's real behavior, not
   * the behavior we want.
   */
  /**
   * NOTE (step 3): R7 and R7b below still write the row with a raw `db.run`,
   * which is a bypass NO inbound changeset can produce any more — the apply
   * layer now hands settle-tuple writes to `reconcileRemoteSettleTuple`. They
   * are kept, unchanged, because they still pin the underlying property they
   * always pinned: a write that reaches the tuple without the chokepoint is
   * invisible to the guard. That is the reason the apply layer must intercept,
   * so deleting these would delete the evidence for the fix. The reconciled
   * path is asserted immediately after them.
   */
  it("R7: a peer-style write that bypasses the writer is invisible to the guard", async () => {
    const { db, service, setDuringCheck } = await fixture();
    const revisionBefore = service.getSettleLifecycleRevision("session-1");

    setDuringCheck(() => {
      // Exactly what a replicated peer settle looks like locally: the row's
      // settle tuple changes without the writer being involved.
      db.run(
        "update terminal_sessions set settled_at = ?, settle_source = ? where id = ?",
        ["2026-08-11T00:07:00.000Z", "user", "session-1"],
      );
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    // Observed behaviour, not the behaviour we would have guessed.
    //
    // The revision does NOT move: the write bypassed the chokepoint, so the
    // guard is blind to it exactly as §3a says.
    expect(service.getSettleLifecycleRevision("session-1")).toBe(revisionBefore);

    // And `settleMany`'s own guard — `settled_at is null or settle_override is
    // not null` — then finds nothing to do, so the settle silently no-ops.
    // The id appears in NEITHER list.
    expect(outcome.settled).toEqual([]);
    expect(outcome.aborted).toEqual([]);

    // The peer's value stands.
    expect(service.get("session-1")?.settledAt).toBe("2026-08-11T00:07:00.000Z");
  });

  /**
   * The blast radius of R7, stated as a contract so step 3 has to confront it.
   *
   * For a peer SETTLE the data outcome is benign — both parties wanted the row
   * settled — but the REPORTING is not: the caller asked to settle a session,
   * and got back an id that is neither settled nor aborted. That is precisely
   * the silent absence the typed outcome exists to eliminate, reappearing
   * through a path the writer never sees.
   *
   * A peer UNSETTLE is the dangerous shape: it moves the tuple the other way
   * without bumping the revision, so a revision-conditional apply in step 3
   * would not notice it either.
   */
  it("R7b: a bypassing peer write leaves the caller unable to tell what happened", async () => {
    const { db, service, setDuringCheck } = await fixture();

    setDuringCheck(() => {
      db.run(
        "update terminal_sessions set settled_at = ?, settle_source = ? where id = ?",
        ["2026-08-11T00:07:00.000Z", "user", "session-1"],
      );
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    const accountedFor = [
      ...outcome.settled,
      ...outcome.aborted.map((entry) => entry.sessionId),
    ];
    expect(
      accountedFor,
      "an id the writer never saw change must not vanish from both lists",
    ).toEqual([]);
  });

  /**
   * `clearOnActivity` is single-session by construction, and the writer now says
   * so rather than carrying a per-session partition no test could reach.
   *
   * This replaced two tests that were green against the bug they were written to
   * catch: a multi-id MECHANICAL clear is not expressible through the service
   * API, so any test built from C4/C5 calls filters to a single id and proves
   * nothing about batching.
   */
  it("refuses a multi-id clear rather than guessing one disposition for the batch", async () => {
    const { service, db, create } = await fixture();
    create("session-2");
    await service.settleSessions(["session-1", "session-2"]);

    // The service API cannot express a multi-id `clearOnActivity`, so reach the
    // writer directly — otherwise the refusal this test is named for is never
    // executed and the test passes on unrelated behavior.
    const writer = createSettleLifecycleWriter(db);
    expect(() =>
      writer.write({
        intent: { kind: "clearOnActivity", cause: "turn_start" },
        sessionIds: ["session-1", "session-2"],
      }),
    ).toThrow();

    // A declared multi-id unsettle is a different intent and stays allowed.
    service.unsettleSessions(["session-1", "session-2"]);
    expect(service.get("session-1")?.settledAt).toBeNull();
    expect(service.get("session-2")?.settledAt).toBeNull();
  });

  /**
   * A check whose read throws could not tell whether the chat is working. It
   * must refuse rather than file it, must not leak the window, and must not
   * discard the accounting for the rest of the batch.
   */
  it("refuses a session whose check throws and still closes its window", async () => {
    const { service, create, setDuringCheck } = await fixture();
    create("session-2");

    setDuringCheck((sessionId) => {
      if (sessionId === "session-1") throw new Error("chat service unavailable");
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1", "session-2"]);

    expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason: "status_unknown" }]);
    // The rest of the batch was still attempted and accounted for.
    expect(outcome.settled).toEqual(["session-2"]);
    setDuringCheck(() => {});
    await expectWindowClosed(service);
  });

  /**
   * A delete force-closes the window mid-check. Whatever occupies the id
   * afterwards — a recreated session — is not this settle's, and a settle
   * reading `abortedBy` alone would see "not aborted" and file the new row.
   */
  it("does not file a recreated session whose old window was force-closed", async () => {
    const { service, create, setDuringCheck } = await fixture();

    setDuringCheck(() => {
      service.deleteSession("session-1");
      create("session-1");
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    expect(outcome.settled).toEqual([]);
    expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason: "lifecycle_changed" }]);
    expect(service.get("session-1")?.settledAt).toBeNull();
  });

  it("crash safety: the settling window does not survive the process", async () => {
    const { db, service, setDuringCheck } = await fixture();

    // A fresh service on the same database is what a restart sees. Captured,
    // not asserted, inside the callback: a failing `expect` in there throws,
    // the check catch turns it into `status_unknown`, and the test stays green
    // while proving nothing.
    let afterRestart: SettleSessionsOutcome | null = null;
    setDuringCheck(async () => {
      afterRestart = await createSessionService({ db }).settleSessionsReportingAborts(["session-1"]);
    });
    const outcome = await service.settleSessionsReportingAborts(["session-1"]);

    // The restarted service holds no window, so it settles rather than joining.
    expect(afterRestart).toEqual({ settled: ["session-1"], aborted: [] });
    // And the original, whose revision moved under it, does not file twice.
    expect(outcome).toEqual({ settled: [], aborted: [{ sessionId: "session-1", reason: "lifecycle_changed" }] });
    setDuringCheck(() => {});
    service.unsettleSession("session-1");
    await expectWindowClosed(service);
  });

  it("stops the queue when a persistence failure propagates", async () => {
    const { service, db, create, setDuringCheck } = await fixture();
    const ids = ["session-1"];
    for (let n = 2; n <= 12; n += 1) {
      create(`session-${n}`);
      ids.push(`session-${n}`);
    }

    // Fail the write for one session only. The pool must stop taking new work
    // rather than settling rows the caller has already given up on.
    const realRunChanged = db.runChanged.bind(db);
    let checked = 0;
    setDuringCheck(() => { checked += 1; });
    db.runChanged = ((sql: string, params?: unknown[]) => {
      if (typeof sql === "string" && /update\s+terminal_sessions/i.test(sql)
        && Array.isArray(params) && params.includes("session-2")) {
        throw new Error("database is locked");
      }
      return realRunChanged(sql, params as never);
    }) as typeof db.runChanged;

    await expect(service.settleSessionsReportingAborts(ids)).rejects.toThrow(/locked/);
    db.runChanged = realRunChanged;

    // Far short of all twelve: the queue was drained, so the pool stopped
    // taking new sessions instead of running on past the caller. The few
    // already in flight when it failed still finish, which is the point —
    // nothing is abandoned half-written.
    expect(checked, "the pool must stop taking new sessions after a failure").toBeLessThan(ids.length);
    // And every window closed, or those rows would be unsettleable for the
    // life of the process.
    await expectWindowClosed(service, "session-2");
  });

  it("keeps a persistence failure distinct from a failed check", async () => {
    const { service, db, setDuringCheck } = await fixture();
    let checked = 0;
    setDuringCheck(() => {
      checked += 1;
    });
    // The check passes; saving the row is what breaks. The settle tuple lands
    // via `runChanged` (the bump needs the matched-row count), so patching
    // `run` alone would sail straight past it.
    const realRunChanged = db.runChanged.bind(db);
    db.runChanged = ((sql: string, params?: unknown[]) => {
      if (typeof sql === "string" && /update\s+terminal_sessions/i.test(sql)) {
        throw new Error("database is locked");
      }
      return realRunChanged(sql, params as never);
    }) as typeof db.runChanged;

    // It must NOT come back as `status_unknown`: the check answered, and
    // labelling a lock as "could not tell" hides the real failure.
    await expect(service.settleSessionsReportingAborts(["session-1"])).rejects.toThrow(/locked/);
    expect(checked, "the check ran, so it must not be reported as failed").toBe(1);
    db.runChanged = realRunChanged;
    // The window still closed, or the session would be permanently unsettleable.
    await expectWindowClosed(service);
  });

  it("does not erase an existing status note when a re-settle supplies none", async () => {
    const { service, db } = await fixture();
    expect(await service.settleSession("session-1", { outcome: "shipped the fix" })).toBe(true);
    service.unsettleSession("session-1");

    // Re-settling with no outcome must leave the previous note alone.
    expect(await service.settleSession("session-1")).toBe(true);
    const row = db.get<{ status_note: string | null }>(
      "select status_note from terminal_sessions where id = ?",
      ["session-1"],
    );
    expect(row?.status_note).toBe("shipped the fix");
  });

  it("tells an aborted single-session settle apart from a missing one", async () => {
    const { service, setDuringCheck } = await fixture();
    // A turn starts while the settle is mid-check, exactly as in R1.
    setDuringCheck(() => {
      service.clearTurnStartMarkers("session-1");
    });

    // The boolean form must not claim success...
    expect(await service.settleSession("session-1")).toBe(false);
    // ...and the typed form must say WHY, so a caller does not report a session
    // that is sitting right there working as "not found".
    const aborted = await service.settleSessionReportingAbort("session-1");
    expect(aborted).toEqual({ found: true, settled: false, abortedBy: "turn_start" });
    expect(await service.settleSessionReportingAbort("no-such-session")).toEqual({
      found: false,
      settled: false,
    });
  });
  /**
   * Decision 1 for step 3: finish host authority instead of building consensus
   * machinery. A replicated settle-tuple write is routed back through the
   * chokepoint, so it gains the revision, the settling window and the abort
   * semantics a local decision has — no peer-visible concurrency token.
   */
  it("checks sessions concurrently, and still reports in the caller's order", async () => {
    const { service, create, setDuringCheck } = await fixture();
    for (const id of ["session-2", "session-3"]) create(id);

    let inFlight = 0;
    let peakInFlight = 0;
    const release: Array<() => void> = [];
    setDuringCheck(async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise<void>((resolve) => { release.push(resolve); });
      inFlight -= 1;
    });

    const pending = service.settleSessionsReportingAborts(["session-3", "session-1", "session-2"]);
    // Let all three checks start before any finishes.
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    // Asserted BEFORE draining: serial checks park two of the three behind
    // the first, and the drain below would then hang until vitest's timeout —
    // a real failure, but reported as "test timed out" instead of as this.
    expect(release.length, "bulk settle must not check one session at a time").toBeGreaterThan(1);
    while (release.length) release.pop()!();
    const outcome = await pending;

    // Serial checks were the regression: a slow read is paid once per session,
    // and iOS gives the whole command 30s.
    expect(peakInFlight, "bulk settle must not check one session at a time").toBeGreaterThan(1);
    // Order follows the request, not whichever check finished first.
    expect(outcome.settled).toEqual(["session-3", "session-1", "session-2"]);
  });

  describe("remote settle-tuple reconciliation", () => {
    /** Stands in for `applyChanges` having merged the peer's columns. */
    const applyPeerWrite = (db: Awaited<ReturnType<typeof fixture>>["db"], sql: string, params: unknown[]) => {
      db.run(sql, params as never);
    };

    it("bumps the revision for a peer settle, without re-deciding the value", async () => {
      const { db, service, remoteWrites } = await fixture();
      const revisionBefore = service.getSettleLifecycleRevision("session-1");
      applyPeerWrite(
        db,
        "update terminal_sessions set settled_at = ?, settle_source = ? where id = ?",
        ["2026-08-11T00:07:00.000Z", "user", "session-1"],
      );

      service.reconcileRemoteSettleTuple([
        { sessionId: "session-1", column: "settled_at" },
        { sessionId: "session-1", column: "settle_source" },
      ]);

      // The peer's value stands exactly as CRR merged it.
      expect(service.get("session-1")?.settledAt).toBe("2026-08-11T00:07:00.000Z");
      // And an in-flight settle can now see that the world moved.
      expect(service.getSettleLifecycleRevision("session-1")).toBeGreaterThan(revisionBefore);
      expect(remoteWrites).toEqual([{ columns: ["settle_source", "settled_at"], changesetSessionCount: 1 }]);
    });

    it("makes a peer reactivation abort an in-flight settle instead of being overwritten", async () => {
      const { db, service, setDuringCheck } = await fixture();
      await service.settleSessionsReportingAborts(["session-1"]);
      service.unsettleSession("session-1");

      setDuringCheck(() => {
        // The mirror case Codex raised: a peer reactivates the session while
        // this host is mid-settle.
        applyPeerWrite(
          db,
          "update terminal_sessions set settle_override = ? where id = ?",
          ["active", "session-1"],
        );
        service.reconcileRemoteSettleTuple([
          { sessionId: "session-1", column: "settle_override" },
        ]);
      });
      const outcome = await service.settleSessionsReportingAborts(["session-1"]);

      expect(outcome.aborted).toEqual([{ sessionId: "session-1", reason: "remote_lifecycle_changed" }]);
      expect(outcome.settled).toEqual([]);
      // `remote_lifecycle_changed`, not `lifecycle_changed`: the abort tripped
      // while the check was still in flight, not only via the revision after.
      // The peer's reactivation survives.
      expect(service.get("session-1")?.settleOverride).toBe("active");
      expect(service.get("session-1")?.settledAt).toBeNull();
    });

    it("ignores a change for a row this host does not have", async () => {
      const { service, remoteWrites } = await fixture();

      service.reconcileRemoteSettleTuple([{ sessionId: "not-here", column: "settled_at" }]);

      expect(remoteWrites).toEqual([]);
    });

    it("keeps reconciling the rest of the batch when one session is unknown", async () => {
      const { db, service, create, remoteWrites } = await fixture();
      create("session-2");
      applyPeerWrite(db, "update terminal_sessions set settled_at = ? where id = ?", ["2026-08-11T00:07:00.000Z", "session-2"]);

      service.reconcileRemoteSettleTuple([
        { sessionId: "not-here", column: "settled_at" },
        { sessionId: "session-2", column: "settled_at" },
      ]);

      // The missing row must not cost session-2 its revision bump — and the
      // report is ONE event for the batch, not one per session.
      expect(remoteWrites).toEqual([{ columns: ["settled_at"], changesetSessionCount: 2 }]);
    });
  });
});

const T0 = Date.parse("2026-11-09T12:00:00.000Z");
const AFTER_WAIT = T0 + SETTLED_LANE_RELEASE_DELAY_MS + 1;
const SETTLED_AT = new Date(T0).toISOString();

function chat(overrides: Partial<TerminalSessionSummary> & { id: string }): TerminalSessionSummary {
  return { laneId: "lane-1", toolType: "claude-chat", archivedAt: null, endedAt: null, settledAt: null, settleOverride: null, ...overrides } as TerminalSessionSummary;
}

function memoryDb() {
  const values = new Map<string, unknown>();
  return {
    getJson: <T,>(key: string) => (values.has(key) ? (values.get(key) as T) : null),
    setJson: (key: string, value: unknown) => void values.set(key, value),
  };
}

function setup(page: TerminalSessionSummary[], db = memoryDb(), lane: () => TerminalSessionSummary[] = () => page) {
  const steps = {
    stopDevServers: vi.fn(async (_laneId: string, _chatIds: ReadonlySet<string>): Promise<{ released: string[] }> => ({ released: [":3000"] })),
    powerOffAppleDevices: vi.fn(async () => ({ released: [] as string[] })),
    stopAndroidEmulators: vi.fn(async () => ({ released: [] as string[] })),
    releaseMacDesktop: vi.fn(async () => ({ released: [] as string[] })),
  };
  const notify = vi.fn();
  const start = (now: number) => createSettledLaneReleaseService({
    ...steps,
    db,
    listSessions: () => page,
    listLaneSessions: lane,
    notify,
    now: () => now,
    everyMs: 3_600_000,
  });
  return { steps, notify, db, start };
}

describe("settled lane release", () => {
  let home: string;
  const previousHome = process.env.ADE_HOME;

  const turnOn = (db: ReturnType<typeof memoryDb>) => setSessionLifecycleSettings({
    db,
    settings: { autoSettleLaneSessionsOnPrMerge: true, releaseLaneResourcesOnSettle: true },
    currentPrs: [],
  });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-settled-release-"));
    process.env.ADE_HOME = home;
  });

  afterEach(() => {
    if (previousHome === undefined) delete process.env.ADE_HOME;
    else process.env.ADE_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([
    { name: "the setting is off", on: false, page: [chat({ id: "a", settledAt: SETTLED_AT })], at: AFTER_WAIT },
    { name: "the wait has not passed", on: true, page: [chat({ id: "a", settledAt: SETTLED_AT })], at: AFTER_WAIT - 2 },
    { name: "another chat is active", on: true, page: [chat({ id: "a", settledAt: SETTLED_AT }), chat({ id: "b" })], at: AFTER_WAIT },
    { name: "a keep-active pin outranks an old settle", on: true, page: [chat({ id: "a", settledAt: SETTLED_AT, settleOverride: "active" })], at: AFTER_WAIT },
    {
      name: "an active chat sits past the listing page",
      on: true,
      page: [chat({ id: "a", settledAt: SETTLED_AT })],
      lane: [chat({ id: "a", settledAt: SETTLED_AT }), chat({ id: "old-active" })],
      at: AFTER_WAIT,
    },
    {
      name: "a chat past the listing page settled just now",
      on: true,
      page: [chat({ id: "a", settledAt: SETTLED_AT })],
      lane: [chat({ id: "a", settledAt: SETTLED_AT }), chat({ id: "old", settledAt: new Date(AFTER_WAIT - 1_000).toISOString() })],
      at: AFTER_WAIT,
    },
  ])("stops nothing when $name", async ({ on, page, lane, at }) => {
    const { steps, notify, db, start } = setup(page, memoryDb(), () => lane ?? page);
    if (on) turnOn(db);
    const service = start(at);
    await service.sweep();
    service.dispose();
    expect(steps.stopDevServers).not.toHaveBeenCalled();
    expect(steps.powerOffAppleDevices).not.toHaveBeenCalled();
    expect(steps.stopAndroidEmulators).not.toHaveBeenCalled();
    expect(steps.releaseMacDesktop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("times a pinned chat from when it was first seen, across a restart, and releases once", async () => {
    const page = [chat({ id: "settled", settledAt: SETTLED_AT }), chat({ id: "pinned", settleOverride: "settled" })];
    const { steps, notify, db, start } = setup(page);
    turnOn(db);

    const first = start(T0);
    await first.sweep();
    first.dispose();
    expect(steps.stopDevServers).not.toHaveBeenCalled();

    const restarted = start(AFTER_WAIT);
    await restarted.sweep();
    await restarted.sweep();
    restarted.dispose();
    expect(steps.stopDevServers).toHaveBeenCalledTimes(1);
    expect([...steps.stopDevServers.mock.calls[0]![1]].sort()).toEqual(["pinned", "settled"]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("retries a failed step on a later sweep, and a chat waking during it keeps the rest", async () => {
    const settled = [chat({ id: "a", settledAt: SETTLED_AT })];
    let awake = false;
    const { steps, db, start } = setup(settled, memoryDb(), () => (awake ? [chat({ id: "a" })] : settled));
    turnOn(db);
    steps.stopDevServers.mockRejectedValueOnce(new Error("port scan failed"));
    const service = start(AFTER_WAIT);

    await service.sweep();
    expect(steps.stopDevServers).toHaveBeenCalledTimes(1);
    expect(steps.powerOffAppleDevices).toHaveBeenCalledTimes(1);

    steps.stopDevServers.mockImplementationOnce(async () => {
      awake = true;
      return { released: [] };
    });
    await service.sweep();
    service.dispose();
    expect(steps.stopDevServers).toHaveBeenCalledTimes(2);
    expect(steps.powerOffAppleDevices).toHaveBeenCalledTimes(1);
    expect(steps.releaseMacDesktop).toHaveBeenCalledTimes(1);
  });
});
