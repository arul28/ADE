import { describe, expect, it, vi } from "vitest";
import { initialPrWatchState, type PrWatchState } from "../../../shared/prWatch";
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
    expect(snapshots.map((snapshot) => [snapshot.watchId, snapshot.checksPending])).toEqual([
      ["w-running", true],
      ["w-passed", false],
      ["w-failed", false],
      ["w-rerun", true],
      ["w-no-ci-told", false],
    ]);
    expect(snapshots[0]).toEqual({
      watchId: "w-running",
      prId: "pr-1",
      sessionId: "chat-a",
      repoOwner: "acme",
      repoName: "app",
      githubPrNumber: 1,
      headSha: "sha-pr-1",
      updatedAt: "2026-12-01T10:00:00.000Z",
      mode: "watch",
      checksPending: true,
    });
    // A PR row with no head yet falls back to the head the watch last saw.
    expect(snapshots[3]!.headSha).toBe("sha-seen");
    service.dispose();
    expect(service.listActiveWatchSnapshots()).toEqual([]);
  });
});
