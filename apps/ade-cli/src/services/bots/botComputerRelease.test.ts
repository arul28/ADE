import { describe, expect, it, vi } from "vitest";
import type { CloudInstance } from "../../../../account-directory/src/cloud/contract";
import type { BotSummary } from "../../../../desktop/src/shared/types/bots";
import { BOT_MOVED_DELETE_REASON, createBotComputerReleaser } from "./botComputerRelease";

const BOT_ID = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const CHOSEN_AT = "2026-12-04T12:00:00.000Z";

function makeBot(): BotSummary {
  return {
    v: 1,
    id: BOT_ID,
    kind: "bot",
    name: "test scout",
    look: { animal: "fox", color: "amber", skin: "natural" },
    createdAt: "2026-12-01T00:00:00.000Z",
    createdBy: { kind: "person" },
    project: null,
    home: { kind: "machine", deviceId: "dev-local", name: "Mac", hostname: null, chosenAt: CHOSEN_AT },
    brain: null,
    muted: false,
    status: null,
    readSeq: 0,
  };
}

function makeRestedComputer(): CloudInstance {
  return {
    id: "inst-cloud-1",
    botId: BOT_ID,
    metadata: { ade_machine_key: "mk-cloud-1" },
    backups: { saved: true, restedAt: Date.parse("2026-12-04T11:55:00.000Z") },
  } as unknown as CloudInstance;
}

describe("botComputerRelease", () => {
  it("refuses deleting the left cloud computer while proveConversationSafe returns false, then deletes with keepChats: true once proved", async () => {
    const bot = makeBot();
    const computer = makeRestedComputer();
    const deleteComputer = vi.fn(async () => ({ deleted: true }));
    const timers: Array<() => void> = [];
    let proved = false;
    const releaser = createBotComputerReleaser({
      listBots: () => [bot],
      hostsHere: () => true,
      cloudApi: async () => ({
        listComputers: async () => [computer],
        deleteComputer: deleteComputer as unknown as import("../../../../desktop/src/shared/cloudApiClient").CloudApiClient["deleteComputer"],
        savedChats: async () => ({ chats: [], nextCursor: null }),
        savedChat: async () => null,
      }),
      proveConversationSafe: async () => (proved
        ? { safe: true, reason: "saved_chat_and_local_verified" }
        : { safe: false, reason: "not_adopted_yet" }),
      logger: { info: () => {}, warn: () => {} },
      now: () => Date.parse("2026-12-04T12:05:00.000Z"),
      setTimer: (fn) => {
        timers.push(fn);
        return { cancel: () => {} };
      },
    });

    releaser.noteRegistry();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(deleteComputer).not.toHaveBeenCalled();
    expect(timers.length).toBe(1);

    proved = true;
    timers.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(deleteComputer).toHaveBeenCalledTimes(1);
    expect(deleteComputer).toHaveBeenCalledWith("inst-cloud-1", expect.objectContaining({
      onlyIfRestedAt: computer.backups!.restedAt,
      reason: BOT_MOVED_DELETE_REASON,
      keepChats: true,
    }));
  });
});
