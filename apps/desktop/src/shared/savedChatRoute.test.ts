import { describe, expect, it } from "vitest";

import type { CloudSavedChatList, CloudSavedChatsListArgs } from "./cloudSavedChats";
import {
  computerGoneByOwnRead,
  openInAttentionHost,
  openOnMachineOrSavedCopy,
  readSavedChatAccount,
  SAVED_CHAT_MACHINE_GONE_MESSAGE,
  type SavedChatAccountRead,
  type SavedChatCopy,
} from "./savedChatRoute";

const CLOUD_KEY = "a".repeat(32);
/** The machine key of the new computer a chat was continued on. */
const NEW_KEY = "b".repeat(32);
const COPY: SavedChatCopy = { machineKey: CLOUD_KEY, chatId: "chat-1", laneId: "lane-1", projectKey: "github.com/acme/ade" };
const read = (copy: SavedChatCopy | null, computerDeleted: boolean | null): SavedChatAccountRead => ({ copy, computerDeleted, instanceId: null });

/**
 * One rule for every surface that opens another machine's chat (the desktop's
 * Activity and deeplinks, the web): only the saved chats' own "deleted" skips
 * the pair. The computer's own read can name an older computer of a lane that
 * moved (it keeps its machine key), so it only picks the sentence after a
 * failed pair.
 */
describe("openOnMachineOrSavedCopy", () => {
  it.each([
    { name: "the saved chats say deleted: the saved copy opens and nothing pairs", account: read(COPY, true), pairFails: false, gone: true, calls: ["read", "saved"] },
    { name: "a live computer a list left out pairs as before", account: read(COPY, false), pairFails: false, gone: false, calls: ["read", "pair"] },
    { name: "no saved chat says and an old computer id answers 404: it still pairs (a moved lane)", account: read(null, null), pairFails: false, gone: true, calls: ["read", "pair"] },
    { name: "an asleep computer that won't pair opens the saved copy", account: read(COPY, false), pairFails: true, gone: false, calls: ["read", "pair", "saved"] },
  ])("$name", async ({ account, pairFails, gone, calls: expected }) => {
    const calls: string[] = [];
    await openOnMachineOrSavedCopy({ machineKey: CLOUD_KEY, chatId: "chat-1", checkFirst: true }, {
      readAccount: async () => {
        calls.push("read");
        return account;
      },
      computerGone: async () => {
        calls.push("own-read");
        return gone;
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

  it("a chat continued on a new computer opens under its new key, and nothing pairs with the old one", async () => {
    const calls: string[] = [];
    const moved = { ...COPY, machineKey: NEW_KEY };
    await openOnMachineOrSavedCopy({ machineKey: CLOUD_KEY, chatId: "chat-1", checkFirst: true }, {
      readAccount: async () => { calls.push("read"); return read(moved, null); },
      computerGone: async () => { calls.push("own-read"); return null; },
      openOnMachine: async () => { calls.push("pair"); throw new Error("DAEX could not pair with the old computer."); },
      openSavedChat: async (copy) => { calls.push(`saved:${copy.machineKey === NEW_KEY ? "new" : "old"}`); },
    });
    expect(calls).toEqual(["read", "saved:new"]);
  });

  it.each([
    { name: "the saved chats say deleted", account: read(null, true), gone: null, calls: ["read"] },
    { name: "a failed pair, then the computer's own read answers gone", account: read(null, null), gone: true, calls: ["read", "pair", "own-read"] },
  ])("ends a gone computer with no saved copy in one sentence ($name)", async ({ account, gone, calls: expected }) => {
    const calls: string[] = [];
    await expect(openOnMachineOrSavedCopy({ machineKey: CLOUD_KEY, chatId: null, checkFirst: true }, {
      readAccount: async () => { calls.push("read"); return account; },
      computerGone: async () => { calls.push("own-read"); return gone; },
      openOnMachine: async () => { calls.push("pair"); throw new Error("could not pair"); },
      openSavedChat: async () => undefined,
    })).rejects.toThrow(SAVED_CHAT_MACHINE_GONE_MESSAGE);
    expect(calls).toEqual(expected);
  });
});

/** What a machine's saved chats say: only their own state, and the newest computer id they name. */
describe("readSavedChatAccount", () => {
  type Row = CloudSavedChatList["chats"][number];
  const row = (computer: Row["computer"], instanceId = "i-1", updatedAt = 1): Row => ({
    machineKey: CLOUD_KEY, chatId: "chat-1", instanceId, laneId: "lane-1", projectKey: "github.com/acme/ade",
    lastSeq: 1, updatedAt, computer,
  } as Row);

  it.each([
    { name: "the rows name the computer deleted", chats: [row({ state: "deleted", deletedAt: 1, reason: "idle" })], deleted: true },
    { name: "the rows say it exists, whatever a list says", chats: [row({ state: "exists" })], deleted: false },
    { name: "no ADE Cloud computer saved them (a lane moved to an own machine)", chats: [row(null)], deleted: false },
    { name: "an older server's rows say nothing", chats: [row(undefined)], deleted: null },
  ])("$name", async ({ chats, deleted }) => {
    const answer = await readSavedChatAccount(CLOUD_KEY, "chat-1", {
      listSavedChats: async (_args: CloudSavedChatsListArgs) => ({ chats, nextCursor: null }),
    });
    expect(answer).toEqual({ copy: COPY, computerDeleted: deleted, instanceId: "i-1" });
  });

  it("finds a chat continued on a new computer through the chat itself, under its new key", async () => {
    const reads: string[] = [];
    const answer = await readSavedChatAccount(CLOUD_KEY, "chat-1", {
      // The move re-keyed the copy: the old key's list no longer has it.
      listSavedChats: async () => ({ chats: [], nextCursor: null }),
      readSavedChat: async (machineKey, chatId) => {
        reads.push(`${machineKey === CLOUD_KEY ? "old" : "other"}:${chatId}`);
        return { ...row(undefined), machineKey: NEW_KEY };
      },
    });
    expect(reads).toEqual(["old:chat-1"]);
    expect(answer.copy).toEqual({ ...COPY, machineKey: NEW_KEY });
  });

  it("names the newest computer a lane's saved chats came from", async () => {
    const answer = await readSavedChatAccount(CLOUD_KEY, null, {
      listSavedChats: async () => ({ chats: [row(undefined, "i-old", 1), row(undefined, "i-new", 9), row(undefined, "i-mid", 5)], nextCursor: null }),
    });
    expect(answer.instanceId).toBe("i-new");
  });
});

describe("computerGoneByOwnRead", () => {
  it.each([
    { name: "a recent list names it live", live: true, own: null, deleted: false },
    { name: "its own read answers 404", live: false, own: null, deleted: true },
    { name: "its own read answers deleted", live: false, own: { status: "deleted" }, deleted: true },
    { name: "its own read finds it running", live: false, own: { status: "running" }, deleted: false },
    { name: "its own read couldn't ask", live: false, own: undefined, deleted: null },
  ])("$name", async ({ live, own, deleted }) => {
    expect(await computerGoneByOwnRead(CLOUD_KEY, null, {
      liveComputerListed: () => live,
      savedSessionInstanceId: async () => "i-2",
      ownRead: async () => own,
    })).toBe(deleted);
  });
});

/** The windows an Activity open takes: none closes by itself on a failure. */
describe("openInAttentionHost", () => {
  type Host = { id: string; opened: boolean };
  const setup = () => {
    const events: string[] = [];
    const deps = {
      acquire: async (): Promise<Host> => ({ id: "made", opened: true }),
      alive: () => true,
      close: (host: Host) => { events.push(`close:${host.id}`); },
      showFailure: (host: Host, error: unknown) => { events.push(`failure:${host.id}:${(error as Error).message}`); },
    };
    return { events, deps };
  };

  it.each([
    {
      name: "a failed open keeps the window it made, with the sentence",
      run: async ({ take }: { take(): Promise<Host | null> }) => { await take(); throw new Error("could not pair"); },
      events: ["failure:made:could not pair"],
    },
    {
      name: "a window kept for the next step and then failed in stays",
      run: async ({ take, keepSpare }: { take(): Promise<Host | null>; keepSpare(host: Host): void }) => {
        const host = await take();
        if (host) keepSpare(host);
        throw new Error("no saved copy");
      },
      events: ["failure:made:no saved copy"],
    },
    {
      name: "a window made but left unused by an open that worked elsewhere closes",
      run: async ({ take, keepSpare }: { take(): Promise<Host | null>; keepSpare(host: Host): void }) => {
        const host = await take();
        if (host) keepSpare(host);
      },
      events: ["close:made"],
    },
  ])("$name", async ({ run, events: expected }) => {
    const { events, deps } = setup();
    await openInAttentionHost(deps, run);
    expect(events).toEqual(expected);
  });

  it("a failure before any window was taken goes back to the caller", async () => {
    const { events, deps } = setup();
    await expect(openInAttentionHost(deps, async () => { throw new Error("no window"); })).rejects.toThrow("no window");
    expect(events).toEqual([]);
  });
});
