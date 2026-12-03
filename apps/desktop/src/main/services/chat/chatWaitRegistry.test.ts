import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentChatMessageSessionArgs } from "../../../shared/types";
import { ChatWakeDeferredError, createChatWaitRegistry } from "./chatWaitRegistry";

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

type Summary = Record<string, unknown> | null | Error;

function harness(
  initial: Record<string, Summary>,
  ownedByAnotherBrain: Set<string> = new Set(),
  overrides: Partial<Pick<
    Parameters<typeof createChatWaitRegistry>[0],
    "callerToldOfUserWait" | "callerIsLiveHere" | "wakeDeferred" | "isAgentCliSession" | "messageSession"
  >> = {},
) {
  const summaries = new Map<string, Summary>(Object.entries(initial));
  const sent: AgentChatMessageSessionArgs[] = [];
  let store: unknown = null;
  // Each read resolves on the next macrotask, so a check spans real awaits.
  const readSummary = vi.fn(async (sessionId: string) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const value = summaries.get(sessionId) ?? null;
    if (value instanceof Error) throw value;
    return value;
  });
  const registry = createChatWaitRegistry({
    logger,
    db: { getJson: () => store, setJson: (_key, value) => { store = value; } },
    readSummary,
    describeTarget: async (sessionId) => `- ${sessionId}`,
    sessionExists: (sessionId) => summaries.has(sessionId),
    messageSession: async (args) => { sent.push(args); },
    ownedByAnotherBrain: (sessionId) => ownedByAnotherBrain.has(sessionId),
    assertDeliverableHere: (sessionId) => {
      if (ownedByAnotherBrain.has(sessionId)) throw new Error(`${sessionId} runs under another brain`);
    },
    whenReady: async () => {},
    ...overrides,
  });
  // `arm` reads each target once (the fake read waits on a timer).
  const arm = async (args: Parameters<typeof registry.arm>[0]) => {
    const armed = registry.arm(args);
    await vi.advanceTimersByTimeAsync(150);
    return armed;
  };
  return { registry, arm, summaries, sent, readSummary };
}

describe("chatWaitRegistry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("wakes the caller once even when the target's events overlap a check in flight", async () => {
    const { registry, arm, summaries, sent } = harness({ caller: { status: "active" }, worker: { status: "active" } });
    await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle" });
    await vi.advanceTimersByTimeAsync(400);
    expect(sent).toHaveLength(0);

    summaries.set("worker", { status: "idle" });
    registry.signal("worker");
    await vi.advanceTimersByTimeAsync(300); // first check is now mid-read
    registry.signal("worker");
    registry.signal("worker");
    await vi.advanceTimersByTimeAsync(2_000);

    expect(sent).toHaveLength(1);
    // ADE wrote the wake, so it must not count as the user engaging the chat.
    expect(sent[0]).toMatchObject({ sessionId: "caller", kind: "wake", metadata: { hostContinuation: { reason: "chat_wait" } } });
    expect(await registry.list()).toEqual([]);
  });

  it("reports the soonest deadline it fires and fires an overdue wait at once after a freeze", async () => {
    const elsewhere = new Set<string>();
    const { registry, arm, sent } = harness(
      { caller: { status: "active" }, other: { status: "active" }, worker: { status: "active" } },
      elsewhere,
    );
    const mine = await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle", timeoutMinutes: 30 });
    const theirs = await arm({ callerSessionId: "other", targetSessionIds: ["worker"], waitFor: "idle", timeoutMinutes: 10 });
    await vi.advanceTimersByTimeAsync(400);
    expect(registry.nextExpiryAt()).toBe(Date.parse(theirs.expiresAt));
    // Another brain now runs "other": its wait is that brain's to fire.
    elsewhere.add("other");
    expect(registry.nextExpiryAt()).toBe(Date.parse(mine.expiresAt));

    // The computer slept past the deadline; no timer of this brain has run.
    vi.setSystemTime(Date.parse(mine.expiresAt) + 60_000);
    registry.rearmAfterFreeze();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: "caller", kind: "wake" });
    expect(String(sent[0]!.text)).toContain("timed out");
    expect(registry.nextExpiryAt()).toBeNull();
  });

  it("keeps a match seen while the caller cannot take a wake, and wakes it once it can", async () => {
    let callerMidTurn = true;
    const { registry, arm, summaries, sent } = harness(
      { caller: { status: "active" }, worker: { status: "active" } },
      new Set(),
      { wakeDeferred: (sessionId) => sessionId === "caller" && callerMidTurn },
    );
    await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle" });
    summaries.set("worker", { status: "idle" });
    registry.signal("worker");
    await vi.advanceTimersByTimeAsync(400);
    expect(sent).toHaveLength(0);

    // The target starts its next turn before the caller reaches a boundary.
    summaries.set("worker", { status: "active" });
    callerMidTurn = false;
    registry.signal("worker");
    await vi.advanceTimersByTimeAsync(400);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: "caller", kind: "wake" });
    expect(await registry.list()).toEqual([]);
  });

  // A text queued for an agent CLI (the Work box, the phone) waits only for
  // the CLI to take a turn. Its Work-row status ("waiting for input" over an
  // idle prompt, a guessed "running") once held such texts for good.
  it("types a queued CLI text once the CLI can take it, and keeps an explicit wait's own condition", async () => {
    let cliCannotTakeText = true;
    const { registry, arm, sent } = harness(
      { cli: { status: "active", awaitingInput: true } },
      new Set(),
      {
        isAgentCliSession: (sessionId) => sessionId === "cli",
        wakeDeferred: (sessionId) => sessionId === "cli" && cliCannotTakeText,
      },
    );
    await arm({ targetSessionIds: ["cli"], mode: "all", waitFor: "idle", sendToSessionId: "cli", text: "queued text" });
    // `ade chat send cli --after cli --for terminal`: not a queued text.
    await arm({ targetSessionIds: ["cli"], waitFor: "terminal", sendToSessionId: "cli", text: "after it exits" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent, "held while the CLI cannot take a turn").toEqual([]);

    cliCannotTakeText = false;
    registry.signalCliTurnEnded("cli");
    await vi.advanceTimersByTimeAsync(3_000);

    expect(sent).toEqual([{ sessionId: "cli", kind: "wake", text: "queued text" }]);
    expect((await registry.list()).map((waiter) => waiter.waitFor)).toEqual(["terminal"]);

    // The CLI turns busy as the first of two queued texts is typed: the
    // second waits behind it, and both are typed in the order they were sent.
    const typed: string[] = [];
    let refuseNext = true;
    const ordered = harness(
      { cli: { status: "active" } },
      new Set(),
      {
        isAgentCliSession: (sessionId) => sessionId === "cli",
        wakeDeferred: () => cliCannotTakeText,
        messageSession: async (args) => {
          if (refuseNext) {
            refuseNext = false;
            throw new ChatWakeDeferredError(args.sessionId);
          }
          typed.push(args.text);
        },
      },
    );
    cliCannotTakeText = true;
    await ordered.arm({ targetSessionIds: ["cli"], waitFor: "idle", sendToSessionId: "cli", text: "first" });
    await vi.advanceTimersByTimeAsync(5);
    await ordered.arm({ targetSessionIds: ["cli"], waitFor: "idle", sendToSessionId: "cli", text: "second" });
    cliCannotTakeText = false;
    ordered.registry.signalCliTurnEnded("cli");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual(["first", "second"]);
  });

  it("does not fire a wait cancelled while its targets were being read", async () => {
    const { registry, arm, summaries, sent } = harness({ caller: { status: "active" }, worker: { status: "active" } });
    const waiter = await arm({ callerSessionId: "caller", targetSessionIds: ["worker"] });
    summaries.set("worker", { status: "idle" });
    registry.signal("worker");
    // The arm's check fires 250 ms after arming and its read takes 100 ms:
    // cancel lands while that read is in flight.
    await vi.advanceTimersByTimeAsync(230);
    expect(await registry.cancel({ waiterId: waiter.id })).toEqual({ cancelled: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual([]);
  });

  it("treats a failed read as not yet, and sends a queued prompt once the target is really done", async () => {
    const { registry, arm, summaries, sent } = harness({ b: { status: "idle" }, a: new Error("summary read failed") });
    await arm({ targetSessionIds: ["a"], sendToSessionId: "b", text: "start the review" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual([]);

    summaries.set("a", { status: "idle" });
    registry.signal("a");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual([{ sessionId: "b", kind: "wake", text: "start the review" }]);
  });

  // Waiters live in the project database every brain on it loads. A brain
  // that does not run a chat saw it "idle" and woke the caller with a false
  // "reached idle" (2026-10-09), starting a second process for the caller.
  it.each([
    ["the target", { caller: { status: "active" }, worker: { status: "idle", runtimeOwnedElsewhere: { pid: 4242 } } }, null],
    // Armed while this brain ran the caller; another brain has taken it since.
    ["the chat to wake", { caller: { status: "idle" }, worker: { status: "idle" } }, "caller"],
  ])("leaves a wait alone when another brain runs %s", async (_label, summaries, takenOver) => {
    const owned = new Set<string>();
    const { registry, arm, sent } = harness(summaries, owned);
    await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle" });
    if (takenOver) owned.add(takenOver);
    registry.signal("worker");
    await vi.advanceTimersByTimeAsync(20_000);

    expect(sent).toEqual([]);
    expect(await registry.list()).toHaveLength(1);
  });

  it("refuses to arm a wait whose chat to wake another brain runs", async () => {
    const { registry, sent } = harness({ caller: { status: "active" }, worker: { status: "active" } }, new Set(["caller"]));
    const armed = expect(registry.arm({ callerSessionId: "caller", targetSessionIds: ["worker"] })).rejects.toThrow(/another brain/);
    await vi.advanceTimersByTimeAsync(150);
    await armed;
    expect(await registry.list()).toEqual([]);
    expect(sent).toEqual([]);
  });

  const userWaiting = { status: "active", pendingInputUserOnly: true, pendingInputItemId: "card-1" };

  it("tells the caller once when a target waits on the user, and keeps the wait armed", async () => {
    const { registry, arm, sent } = harness({ caller: { status: "active" }, worker: userWaiting });
    const waiter = await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle" });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      sessionId: "caller",
      kind: "wake",
      metadata: { hostContinuation: { reason: "chat_wait" } },
    });
    expect(sent[0]?.text).toContain("worker");
    expect((await registry.list()).map((entry) => entry.id)).toEqual([waiter.id]);

    // A later check (the 15 s backstop) does not repeat the same card.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(1);
  });

  it("leaves a target's user-wait notice to the subagent relay when it already told the caller", async () => {
    const { registry, arm, sent } = harness(
      { caller: { status: "active" }, worker: userWaiting },
      new Set(),
      { callerToldOfUserWait: () => true },
    );
    const waiter = await arm({ callerSessionId: "caller", targetSessionIds: ["worker"], waitFor: "idle" });
    await vi.advanceTimersByTimeAsync(20_000);

    expect(sent).toEqual([]);
    const listed = await registry.list();
    expect(listed.map((entry) => entry.id)).toEqual([waiter.id]);
    // The card is still recorded, so a later check does not think it is new.
    expect(listed[0]?.userWaitsNoticed).toContain("worker:card-1");
  });

  it.each([
    ["its caller runs here", (): boolean => true, 1],
    ["its caller runs on another brain", (): boolean => false, 0],
  ] as const)("tells a queued send's caller about a user wait only when %s", async (_label, callerIsLiveHere, expected) => {
    const { registry, arm, sent } = harness(
      { caller: { status: "active" }, worker: userWaiting, target: { status: "active" } },
      new Set(),
      { callerIsLiveHere },
    );
    await arm({
      callerSessionId: "caller",
      targetSessionIds: ["worker"],
      sendToSessionId: "target",
      text: "start the review",
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(sent).toHaveLength(expected);
    expect(await registry.list()).toHaveLength(1);
    if (expected) {
      expect(sent[0]).toMatchObject({ sessionId: "caller", kind: "wake" });
      expect(sent[0]?.text).toContain("worker");
    }
  });
});
