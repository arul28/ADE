import { describe, expect, it, vi } from "vitest";
import {
  initialPrWatchState,
  PR_SHIP_REVIEW_BOT_GRACE_MS,
  PR_WATCH_NO_CHECKS_GRACE_MS,
  type PrWatchState,
} from "../../../shared/prWatch";
import type { PrSummary } from "../../../shared/types/prs";
import type { PrChatWatchRecord, PrChatWatchStore } from "./prChatWatchStore";
import { createPrWatchService } from "./prWatchService";

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

function pr(id: string, patch: Partial<PrSummary> = {}): PrSummary {
  return {
    id,
    repoOwner: "acme",
    repoName: "app",
    githubPrNumber: Number(id.replace(/\D/g, "")) || 1,
    state: "open",
    checksStatus: "passing",
    headSha: `sha-${id}`,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...patch,
  } as PrSummary;
}

function watch(id: string, prId: string, sessionId: string, state: Partial<PrWatchState> = {}): PrChatWatchRecord {
  return {
    id,
    prId,
    sessionId,
    mode: "watch",
    armedBy: "agent",
    state: { ...initialPrWatchState("2026-12-01T09:00:00.000Z", null), ...state },
    startedAt: "2026-12-01T09:00:00.000Z",
    stoppedAt: null,
    stopReason: null,
    lastToldAt: null,
    lastToldSummary: null,
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
}

describe("prWatchService", () => {
  it("hands a resting computer only the live watches it would keep running, with whether CI is pending", () => {
    const records = [
      watch("w-running", "pr-1", "chat-a"),
      watch("w-passed", "pr-2", "chat-a", { passed: true }),
      watch("w-failed", "pr-3", "chat-a", { failedChecks: ["test"] }),
      watch("w-rerun", "pr-4", "chat-a", { failedChecks: ["test"], headSha: "sha-seen" }),
      watch("w-no-ci-told", "pr-5", "chat-a", { noChecksTold: true }),
      // Pushed just before the rest, before any pass read the new head.
      watch("w-new-head", "pr-7", "chat-a", { passed: true, headSha: "sha-old" }),
      watch("w-merged", "pr-6", "chat-a"),
      watch("w-missing-pr", "pr-gone", "chat-a"),
      watch("w-archived", "pr-1", "chat-archived"),
      watch("w-moved", "pr-1", "chat-moved"),
      watch("w-not-chat", "pr-1", "shell-1"),
    ];
    const prs = [
      pr("pr-1", { checksStatus: "none" }),
      pr("pr-2", { checksStatus: "passing" }),
      pr("pr-3", { checksStatus: "failing" }),
      pr("pr-4", { checksStatus: "pending", headSha: null }),
      pr("pr-5", { checksStatus: "none" }),
      pr("pr-6", { state: "merged" }),
      pr("pr-7", { checksStatus: "passing", headSha: "sha-new" }),
    ];
    const rows: Record<string, { toolType: string; archivedAt?: string | null }> = {
      "chat-a": { toolType: "claude-chat" },
      "chat-archived": { toolType: "claude-chat", archivedAt: "2026-12-01T11:00:00.000Z" },
      "chat-moved": { toolType: "claude-chat" },
      "shell-1": { toolType: "shell" },
    };
    const store = { list: vi.fn(() => records) } as unknown as PrChatWatchStore;
    const service = createPrWatchService({
      logger,
      prService: {
        listAll: () => prs,
        refresh: async () => [],
        getChecks: async () => [],
        getComments: async () => [],
        getReviews: async () => [],
        chatWatchStore: store,
      },
      sessionService: { get: (sessionId) => rows[sessionId] ?? null },
      messageSession: async () => undefined,
      isChatMovedAway: (sessionId) => sessionId === "chat-moved",
      emitPrEvent: () => {},
    });

    const snapshots = service.listActiveWatchSnapshots();
    expect(store.list).toHaveBeenCalledWith({ activeOnly: true });
    expect(snapshots.map((snapshot) => [snapshot.githubPrNumber, snapshot.checksPending])).toEqual([
      [1, true],
      [2, false],
      [3, false],
      [4, true],
      [5, false],
      [7, true],
    ]);
    expect(snapshots[0]).toEqual({
      repoOwner: "acme",
      repoName: "app",
      githubPrNumber: 1,
      headSha: "sha-pr-1",
      updatedAt: "2026-12-01T10:00:00.000Z",
      checksPending: true,
    });
    // A PR row with no head yet falls back to the head the watch last saw.
    expect(snapshots[3]!.headSha).toBe("sha-seen");
    // The head the watch evaluated goes, so the server sees GitHub's new head as news.
    expect(snapshots[5]!.headSha).toBe("sha-old");
    service.dispose();
    expect(service.listActiveWatchSnapshots()).toEqual([]);
  });

  it("names the soonest local deadline a resting computer must wake for", async () => {
    const nowMs = Date.parse("2026-12-01T12:00:00.000Z");
    const iso = (ms: number) => new Date(ms).toISOString();
    let records: PrChatWatchRecord[] = [];
    let prs: PrSummary[] = [];
    const service = createPrWatchService({
      logger,
      prService: {
        listAll: () => prs,
        refresh: async () => [],
        getChecks: async () => [],
        getComments: async () => [],
        getReviews: async () => [],
        chatWatchStore: { list: () => records, adeCommentIds: () => new Set<string>() } as unknown as PrChatWatchStore,
      },
      sessionService: { get: (sessionId) => (sessionId === "chat-archived"
        ? { toolType: "claude-chat", archivedAt: iso(nowMs) }
        : { toolType: "claude-chat" }) },
      messageSession: async () => {
        throw new Error("chat unavailable");
      },
      emitPrEvent: () => {},
      now: () => nowMs,
    });
    const ship = (id: string, prId: string, state: Partial<PrWatchState>): PrChatWatchRecord =>
      ({ ...watch(id, prId, "chat-a", state), mode: "ship" });
    const heldRemark = { kind: "remarks" as const, remarks: [] };

    const cases: Array<[string, PrChatWatchRecord[], PrSummary[], number | null]> = [
      ["nothing local to wait for", [watch("w", "pr-1", "chat-a", { headSha: "sha-pr-1", passed: true })], [pr("pr-1")], null],
      ["the no-CI warning", [watch("w", "pr-1", "chat-a", { headSha: "sha-pr-1", noChecksSince: iso(nowMs - 60_000) })],
        [pr("pr-1", { checksStatus: "none" })], nowMs - 60_000 + PR_WATCH_NO_CHECKS_GRACE_MS],
      ["no warning once the rollup settled", [watch("w", "pr-1", "chat-a", { headSha: "sha-pr-1", noChecksSince: iso(nowMs - 60_000) })],
        [pr("pr-1", { checksStatus: "passing" })], null],
      ["Ship's review-bot grace while it holds news",
        [ship("w", "pr-1", { headSha: "sha-pr-1", checksSeen: true, headSeenAt: iso(nowMs - 120_000), held: [heldRemark] })],
        [pr("pr-1")], nowMs - 120_000 + PR_SHIP_REVIEW_BOT_GRACE_MS],
      ["no grace with nothing held",
        [ship("w", "pr-1", { headSha: "sha-pr-1", checksSeen: true, headSeenAt: iso(nowMs - 120_000) })], [pr("pr-1")], null],
      ["a merge notice still to deliver", [watch("w", "pr-1", "chat-a", { headSha: "sha-pr-1" })],
        [pr("pr-1", { state: "merged" })], nowMs + 60_000],
      ["a head no pass has read", [watch("w", "pr-1", "chat-a", { headSha: "sha-old", passed: true })], [pr("pr-1")], nowMs + 60_000],
      ["an archived chat's watch", [{ ...watch("w", "pr-1", "chat-archived"), state: initialPrWatchState(iso(nowMs), "sha-old") }],
        [pr("pr-1", { state: "merged" })], null],
    ];
    for (const [label, nextRecords, nextPrs, expected] of cases) {
      records = nextRecords;
      prs = nextPrs;
      expect([label, service.nextDeadlineAt()]).toEqual([label, expected]);
    }

    // An overdue deadline before minAt never hides a later live deadline on another watch.
    records = [
      watch("w-overdue", "pr-1", "chat-a", { headSha: "sha-pr-1", noChecksSince: iso(nowMs - 30 * 60_000) }),
      ship("w-live", "pr-2", { headSha: "sha-pr-2", checksSeen: true, headSeenAt: iso(nowMs - 120_000), held: [heldRemark] }),
    ];
    prs = [pr("pr-1", { checksStatus: "none" }), pr("pr-2")];
    expect(service.nextDeadlineAt(nowMs - 10 * 60_000)).toBe(nowMs - 120_000 + PR_SHIP_REVIEW_BOT_GRACE_MS);

    // A merge notice that keeps failing to deliver stops holding the computer awake.
    records = [watch("w", "pr-1", "chat-a", { headSha: "sha-pr-1" })];
    prs = [pr("pr-1", { state: "merged" })];
    for (let attempt = 0; attempt < 9; attempt += 1) await service.evaluate();
    expect(service.nextDeadlineAt()).toBe(nowMs + 60_000);
    await service.evaluate();
    expect(service.nextDeadlineAt()).toBeNull();
    service.dispose();
    expect(service.nextDeadlineAt()).toBeNull();
  });
});
