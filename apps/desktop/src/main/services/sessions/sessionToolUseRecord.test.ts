import { describe, expect, it, vi } from "vitest";
import type { SessionToolUse } from "../../../shared/sessionToolUse";
import { createSessionToolUseRecord, type SessionToolHold } from "./sessionToolUseRecord";

const TURN_START = "2026-12-01T10:00:00.000Z";
const BEFORE_TURN = Date.parse("2026-12-01T09:59:00.000Z");
const IN_TURN = Date.parse("2026-12-01T10:00:30.000Z");

/** A record whose clock and holds the test moves. */
function harness() {
  let now = IN_TURN;
  let holds: SessionToolHold[] = [];
  const changed = vi.fn<[string[]], void>();
  const record = createSessionToolUseRecord({ now: () => now, onChanged: changed });
  record.setHoldSource("leases", () => holds);
  return {
    record,
    changed,
    at(ms: number) { now = ms; },
    hold(next: SessionToolHold[]) { holds = next; },
  };
}

const running = { runtimeState: "running", currentTurnStartedAt: TURN_START } as const;
const idle = { runtimeState: "idle", currentTurnStartedAt: null } as const;
const waiting = { runtimeState: "waiting-input", currentTurnStartedAt: TURN_START } as const;

describe("sessionToolUseRecord: a session's marks", () => {
  it.each([
    { name: "a use in the running turn", useAt: IN_TURN, hold: false, row: running, ended: false, marks: ["browser:false"] },
    { name: "a use while the turn waits on the person", useAt: IN_TURN, hold: false, row: waiting, ended: false, marks: ["browser:false"] },
    { name: "a use of an earlier turn", useAt: BEFORE_TURN, hold: false, row: running, ended: false, marks: [] },
    { name: "a use once the turn ended", useAt: IN_TURN, hold: false, row: idle, ended: false, marks: [] },
    { name: "a use in a turn whose start is unknown", useAt: BEFORE_TURN, hold: false, row: { runtimeState: "running", currentTurnStartedAt: null }, ended: false, marks: ["browser:false"] },
    { name: "a hold past the turn", useAt: null, hold: true, row: idle, ended: false, marks: ["ios-simulator:true"] },
    { name: "a hold and a use of another tool", useAt: IN_TURN, hold: true, row: running, ended: false, marks: ["ios-simulator:true", "browser:false"] },
    { name: "a hold and a use of the same tool", useAt: IN_TURN, hold: true, row: running, ended: false, tool: "ios-simulator" as const, marks: ["ios-simulator:true"] },
    { name: "an ended session's hold", useAt: IN_TURN, hold: true, row: running, ended: true, marks: [] },
    // A read that guessed idle (a chat with no summary) must not erase the running turn's marks.
    { name: "a use read once as idle, then in its running turn", useAt: IN_TURN, hold: false, row: running, ended: false, readFirst: idle, marks: ["browser:false"] },
    // A shared agent process stamps every chat's calls with one chat's id: no mark beats a wrong one.
    { name: "a use and a hold of a chat whose calls may be another chat's", useAt: IN_TURN, hold: true, row: running, ended: false, ambiguous: true, marks: [] },
    // A guard that cannot answer (a chat service without one) hides nobody's marks.
    { name: "a use and a hold when the guard that tells chats apart throws", useAt: IN_TURN, hold: true, row: running, ended: false, guardThrows: true, marks: ["ios-simulator:true", "browser:false"] },
    // A call to another machine is noted when it reaches there; it counts for the turn it began in.
    { name: "a call that began before the turn, noted in it", useAt: IN_TURN, usedAt: BEFORE_TURN, hold: false, row: running, ended: false, marks: [] },
    { name: "a call that began in the turn, noted later in it", useAt: IN_TURN + 5_000, usedAt: IN_TURN, hold: false, row: running, ended: false, marks: ["browser:false"] },
    // Archiving hides; it does not end the turn's uses, so unarchiving mid-turn shows them again.
    { name: "a use read once as archived, then unarchived in its running turn", useAt: IN_TURN, hold: false, row: running, ended: false, readFirst: { ...running, hidden: true }, marks: ["browser:false"] },
  ])("$name", ({ useAt, usedAt, hold, row, ended, tool, readFirst, ambiguous, guardThrows, marks }) => {
    const h = harness();
    if (ambiguous) h.record.setCallerGuard((sessionId) => sessionId === "s1");
    if (guardThrows) h.record.setCallerGuard(() => { throw new TypeError("toolCallerIsAmbiguous is not a function"); });
    if (useAt != null) {
      h.at(useAt);
      h.record.noteUse({ sessionId: "s1", tool: tool ?? "browser", ...(usedAt != null ? { usedAt } : {}) });
    }
    if (hold) h.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    h.at(IN_TURN);
    if (readFirst) h.record.forSession({ id: "s1", ...readFirst });
    const shown = h.record.forSession({ id: "s1", ended, ...row }) ?? [];
    expect(shown.map((use) => `${use.tool}:${use.held}`)).toEqual(marks);
  });

  it("keeps each session's marks to itself, and one mark per tool and machine", () => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-a", name: "Studio", platform: "darwin" } });
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-a", name: "Studio", platform: "darwin" } });
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-b", name: "Box", platform: "linux" } });
    h.hold([{ sessionId: "s2", tool: "desktop", desktopKind: "mac" }]);
    const rows = h.record.withToolUse<{ id: string; status: string; runtimeState: string; currentTurnStartedAt: string | null; toolUse?: SessionToolUse[] }>([
      { id: "s1", status: "running", ...running },
      { id: "s2", status: "running", ...idle },
      { id: "s3", status: "running", ...running },
    ]);
    expect(rows.map((row) => (row.toolUse ?? []).map((use) => `${use.tool}@${use.machineKey ?? "here"}`))).toEqual([
      ["machine@mk-b", "machine@mk-a"],
      ["desktop@here"],
      [],
    ]);
  });

  // A row's status can leave `running` while the chat's turn runs (a dispose by id).
  it.each([
    { name: "a row disposed while its turn runs keeps the turn's uses", first: { status: "disposed", runtimeState: "running" }, marks: ["browser"] },
    { name: "a row archived while its turn runs hides them, and keeps them", first: { status: "running", runtimeState: "running", archivedAt: TURN_START }, marks: ["browser"] },
    { name: "a row that ended forgets them", first: { status: "completed", runtimeState: "exited" }, marks: [] },
  ])("$name", ({ first, marks }) => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    type Row = { id: string; status: string; runtimeState: string; currentTurnStartedAt: string | null; archivedAt?: string | null; toolUse?: SessionToolUse[] };
    const [then] = h.record.withToolUse<Row>([{ id: "s1", currentTurnStartedAt: TURN_START, ...first }]);
    if (first.archivedAt) expect(then?.toolUse).toBeUndefined();
    const [now] = h.record.withToolUse<Row>([{ id: "s1", status: "running", ...running }]);
    expect((now?.toolUse ?? []).map((use) => use.tool)).toEqual(marks);
  });

  it("drops a released hold at the next read", () => {
    const h = harness();
    h.hold([{ sessionId: "s1", tool: "android-emulator" }]);
    expect(h.record.forSession({ id: "s1", ...idle })).not.toBeNull();
    h.hold([]);
    expect(h.record.forSession({ id: "s1", ...idle })).toBeNull();
  });

  it("after a brain restart shows the holds that survived and no use", () => {
    const before = harness();
    before.record.noteUse({ sessionId: "s1", tool: "browser" });
    before.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    // The new brain's record reads the same claim; the old record's uses are gone with it.
    const after = createSessionToolUseRecord({ now: () => IN_TURN });
    after.setHoldSource("leases", () => [{ sessionId: "s1", tool: "ios-simulator" }]);
    expect((after.forSession({ id: "s1", ...running }) ?? []).map((use) => use.tool)).toEqual(["ios-simulator"]);
  });
});

describe("sessionToolUseRecord: pushes", () => {
  it("pushes a session once when a use adds a mark, not on every use", () => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    h.record.noteUse({ sessionId: "s1", tool: "app-control" });
    expect(h.changed.mock.calls).toEqual([[["s1"]], [["s1"]]]);
  });

  it("pushes the sessions whose holds were taken or let go, and only those", () => {
    const h = harness();
    h.hold([{ sessionId: "s1", tool: "ios-simulator" }, { sessionId: "s2", tool: "desktop" }]);
    h.record.refreshHolds();
    expect(h.changed).toHaveBeenLastCalledWith(["s1", "s2"]);
    h.changed.mockClear();
    h.record.refreshHolds();
    expect(h.changed).not.toHaveBeenCalled();
    h.hold([{ sessionId: "s2", tool: "desktop" }]);
    h.record.refreshHolds();
    expect(h.changed.mock.calls).toEqual([[["s1"]]]);
  });

  it("takes back a failed call's use, but not when another call used the tool since", () => {
    const h = harness();
    const shown = () => (h.record.forSession({ id: "s1", ...running }) ?? []).map((use) => use.tool);
    // The first browser call of the turn shows its mark while it runs, then fails.
    const settleFailed = h.record.startUse({ sessionId: "s1", tool: "browser" });
    expect(shown()).toEqual(["browser"]);
    settleFailed(false);
    expect(shown()).toEqual([]);
    expect(h.changed.mock.calls).toEqual([[["s1"]], [["s1"]]]);
    // Two calls at once: the slow one fails after the fast one used the browser.
    const settleSlow = h.record.startUse({ sessionId: "s1", tool: "browser" });
    h.at(IN_TURN + 1_000);
    h.record.startUse({ sessionId: "s1", tool: "browser" })(true);
    settleSlow(false);
    expect(shown()).toEqual(["browser"]);
    // Two calls at once in a new turn, and both fail: the first to fail does not come back.
    const nextTurn = { runtimeState: "running", currentTurnStartedAt: new Date(IN_TURN + 10_000).toISOString() } as const;
    const shownNext = () => (h.record.forSession({ id: "s1", ...nextTurn }) ?? []).map((use) => use.tool);
    h.at(IN_TURN + 20_000);
    const settleFirst = h.record.startUse({ sessionId: "s1", tool: "browser" });
    h.at(IN_TURN + 21_000);
    const settleSecond = h.record.startUse({ sessionId: "s1", tool: "browser" });
    expect(shownNext()).toEqual(["browser"]);
    settleFirst(false);
    settleSecond(false);
    expect(shownNext()).toEqual([]);
  });

  // Overlapping calls of one tool: a call to another machine is noted when it
  // gets there, so calls start and end in any order, and one can begin in a
  // turn before the turn that runs now. Whatever the order, the mark shows in
  // a turn exactly while a call that began in it runs or after one worked;
  // a failed call leaves nothing (the record never copies one call's time
  // onto another). Every interleaving of two and of three calls, checked
  // after every step, read in each turn.
  const TURN_TWO = Date.parse("2026-12-01T10:01:00.000Z");
  const callStarts = (calls: number): Array<Array<{ call: number; start: boolean }>> => {
    const out: Array<Array<{ call: number; start: boolean }>> = [];
    const walk = (order: Array<{ call: number; start: boolean }>, started: Set<number>, settled: Set<number>) => {
      if (settled.size === calls) return void out.push(order);
      for (let call = 0; call < calls; call += 1) {
        if (!started.has(call)) walk([...order, { call, start: true }], new Set([...started, call]), settled);
        else if (!settled.has(call)) walk([...order, { call, start: false }], started, new Set([...settled, call]));
      }
    };
    walk([], new Set(), new Set());
    return out;
  };
  const callCases = [2, 3].flatMap((calls) => {
    const cases: Array<{ name: string; turns: Array<1 | 2>; worked: boolean[] }> = [];
    for (let mask = 0; mask < 1 << (2 * calls); mask += 1) {
      const turns = Array.from({ length: calls }, (_, call) => ((mask >> call) & 1 ? 2 : 1) as 1 | 2);
      const worked = Array.from({ length: calls }, (_, call) => ((mask >> (calls + call)) & 1) === 1);
      const name = turns.map((turn, call) => `turn ${turn} ${worked[call] ? "works" : "fails"}`).join(", ");
      cases.push({ name, turns, worked });
    }
    return cases;
  });
  it.each(callCases)("shows overlapping calls by their own turn and outcome, in every order: $name", ({ turns, worked }) => {
    const turnRow = (turn: 1 | 2) => ({ runtimeState: "running", currentTurnStartedAt: turn === 1 ? TURN_START : new Date(TURN_TWO).toISOString() }) as const;
    for (const order of callStarts(turns.length)) {
      const h = harness();
      // Every note arrives once both turns began; each call carries its own start.
      h.at(TURN_TWO + 60_000);
      const settle: Array<((ok: boolean) => void) | null> = turns.map(() => null);
      const state: Array<"idle" | "running" | "worked" | "failed"> = turns.map(() => "idle");
      const steps: string[] = [];
      for (const step of order) {
        if (step.start) {
          const began = (turns[step.call] === 1 ? IN_TURN : TURN_TWO + 30_000) + step.call * 1_000;
          settle[step.call] = h.record.startUse({ sessionId: "s1", tool: "browser", usedAt: began });
          state[step.call] = "running";
        } else {
          settle[step.call]?.(worked[step.call] ?? false);
          state[step.call] = worked[step.call] ? "worked" : "failed";
        }
        steps.push(`${step.start ? "start" : "end"} ${step.call}`);
        for (const turn of [1, 2] as const) {
          // Turn 1's read counts every call (each began in it or after); turn 2's only its own.
          const expected = state.some((callState, call) => (callState === "running" || callState === "worked") && (turn === 1 || turns[call] === 2));
          const shown = (h.record.forSession({ id: "s1", ...turnRow(turn) }) ?? []).length > 0;
          expect(shown, `${steps.join(", ")}: read in turn ${turn}`).toBe(expected);
        }
      }
    }
  });

  it("keeps reading the other holds when one source throws", () => {
    const h = harness();
    h.record.setHoldSource("broken", () => { throw new Error("gone"); });
    h.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    expect((h.record.forSession({ id: "s1", ...idle }) ?? []).map((use) => use.tool)).toEqual(["ios-simulator"]);
  });
});
