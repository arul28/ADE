import { describe, expect, it } from "vitest";

import type { CloudSavedChatList, CloudSavedChatsListArgs } from "./cloudSavedChats";
import {
  openOnMachineOrSavedCopy,
  readSavedChatAccount,
  SAVED_CHAT_MACHINE_GONE_MESSAGE,
  type SavedChatAccountRead,
  type SavedChatCopy,
} from "./savedChatRoute";

const CLOUD_KEY = "a".repeat(32);
const COPY: SavedChatCopy = { machineKey: CLOUD_KEY, chatId: "chat-1", laneId: "lane-1", projectKey: "github.com/acme/ade" };

/**
 * One rule for every surface that opens another machine's chat (the desktop's
 * Activity and deeplinks, the web): a computer the account confirms deleted
 * is never paired, and nothing else may read as deleted.
 */
describe("openOnMachineOrSavedCopy", () => {
  it.each([
    { name: "a confirmed deleted computer opens the saved copy and never pairs", read: { copy: COPY, computerDeleted: true }, pairFails: false, calls: ["read", "saved"] },
    { name: "a live computer a list left out pairs as before", read: { copy: COPY, computerDeleted: false }, pairFails: false, calls: ["read", "pair"] },
    { name: "an account that can't say pairs as before", read: { copy: null, computerDeleted: null }, pairFails: false, calls: ["read", "pair"] },
    { name: "an asleep computer that won't pair opens the saved copy", read: { copy: COPY, computerDeleted: false }, pairFails: true, calls: ["read", "pair", "saved"] },
  ])("$name", async ({ read, pairFails, calls: expected }) => {
    const calls: string[] = [];
    await openOnMachineOrSavedCopy({ machineKey: CLOUD_KEY, chatId: "chat-1", checkFirst: true }, {
      readAccount: async () => {
        calls.push("read");
        return read as SavedChatAccountRead;
      },
      openOnMachine: async () => {
        calls.push("pair");
        if (pairFails) throw new Error("connect ETIMEDOUT");
      },
      openSavedChat: async (copy) => {
        expect(copy).toEqual(COPY);
        calls.push("saved");
      },
    });
    expect(calls).toEqual(expected);
  });

  it("answers a deleted computer with no saved copy in one sentence, never a pair", async () => {
    let paired = false;
    await expect(openOnMachineOrSavedCopy({ machineKey: CLOUD_KEY, chatId: null, checkFirst: true }, {
      readAccount: async () => ({ copy: null, computerDeleted: true }),
      openOnMachine: async () => { paired = true; },
      openSavedChat: async () => undefined,
    })).rejects.toThrow(SAVED_CHAT_MACHINE_GONE_MESSAGE);
    expect(paired).toBe(false);
  });
});

/** Only the saved chats' own state, or the computer's own read, may say "deleted". */
describe("readSavedChatAccount", () => {
  type Row = CloudSavedChatList["chats"][number];
  const row = (computer: Row["computer"]): Row => ({
    machineKey: CLOUD_KEY, chatId: "chat-1", instanceId: "i-1", laneId: "lane-1", projectKey: "github.com/acme/ade",
    lastSeq: 1, updatedAt: 1, computer,
  } as Row);

  it.each([
    { name: "the saved chats name the computer deleted", chats: [row({ state: "deleted", deletedAt: 1, reason: "user" } as Row["computer"])], live: false, own: undefined, deleted: true },
    { name: "the saved chats say it exists, whatever a list says", chats: [row({ state: "exists" })], live: false, own: null, deleted: false },
    { name: "no ADE Cloud computer saved it (a lane moved to an own machine)", chats: [row(null)], live: false, own: null, deleted: false },
    { name: "no saved chat says, a recent list names it live", chats: [], live: true, own: null, deleted: false },
    { name: "no saved chat says, its own read answers 404", chats: [], live: false, own: null, deleted: true },
    { name: "no saved chat says, its own read answers deleted", chats: [], live: false, own: { status: "deleted" }, deleted: true },
    { name: "no saved chat says, its own read finds it running", chats: [], live: false, own: { status: "running" }, deleted: false },
    { name: "no saved chat says, its own read couldn't ask", chats: [], live: false, own: undefined, deleted: null },
  ])("$name", async ({ chats, live, own, deleted }) => {
    const answer = await readSavedChatAccount(CLOUD_KEY, "chat-1", {
      listSavedChats: async (_args: CloudSavedChatsListArgs) => ({ chats, nextCursor: null }),
      liveComputerListed: () => live,
      savedSessionInstanceId: async () => "i-2",
      ownRead: async () => own,
    });
    expect(answer.computerDeleted).toBe(deleted);
    expect(answer.copy).toEqual(chats.length ? COPY : null);
  });
});
