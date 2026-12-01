import { describe, expect, it } from "vitest";

import type { SavedChatAccountRead, SavedChatCopy } from "../../../../shared/savedChatRoute";
import { resolveChatLink, type OwnedLinkFailureKind, type OwnedLinkResult } from "../ownedLinkResolution";

const MACHINE_KEY = "a".repeat(32);
const COPY: SavedChatCopy = { machineKey: MACHINE_KEY, chatId: "chat-1", laneId: "lane-1", projectKey: "github.com/acme/ade" };
const NO_ANSWER: SavedChatAccountRead = { copy: null, computerDeleted: null, instanceId: null };
const failed = (kind: OwnedLinkFailureKind): OwnedLinkResult => ({ ok: false, failure: { kind, title: kind, retryable: true, offerComputers: true } });

/**
 * A chat link on ADE Web takes the shared saved-chat route: a deleted
 * computer's chat opens from its saved copy, one with no copy says the
 * computer is gone, and a link the account couldn't answer for never says
 * "not in your account" or "can't be opened".
 */
describe("resolveChatLink", () => {
  it.each([
    {
      name: "a deleted computer's saved chat opens from its copy, with no pair",
      online: false, account: { copy: COPY, computerDeleted: true, instanceId: null }, readFails: false, owned: failed("machine-unknown"),
      calls: ["read", "saved"], outcome: "opened",
    },
    {
      name: "a deleted computer with no copy of the chat says it is gone",
      online: false, account: { copy: null, computerDeleted: true, instanceId: null }, readFails: false, owned: failed("machine-unknown"),
      calls: ["read"], outcome: "machine-deleted",
    },
    {
      name: "a computer the account couldn't answer for asks to try again",
      online: false, account: NO_ANSWER, readFails: true, owned: failed("machine-unknown"),
      calls: ["read", "pair", "own-read"], outcome: "directory-unavailable",
    },
    {
      name: "an online computer that can't be reached opens the saved copy",
      online: true, account: { copy: COPY, computerDeleted: false, instanceId: null }, readFails: false, owned: failed("connect-failed"),
      calls: ["pair", "read", "saved"], outcome: "opened",
    },
    {
      name: "an offline computer with nothing saved keeps its own sentence",
      online: false, account: NO_ANSWER, readFails: false, owned: failed("machine-offline"),
      calls: ["read", "pair", "own-read"], outcome: "machine-offline",
    },
    {
      name: "a chat missing on an online computer is that computer's answer, with no account read",
      online: true, account: { copy: COPY, computerDeleted: false, instanceId: null }, readFails: false, owned: failed("entity-missing"),
      calls: ["pair"], outcome: "entity-missing",
    },
  ])("$name", async ({ online, account, readFails, owned, calls: expected, outcome }) => {
    const calls: string[] = [];
    const result = await resolveChatLink({ kind: "session", sessionId: "chat-1" }, { accountMachineKey: MACHINE_KEY, projectId: "project_1" }, {
      machineOnline: online,
      readAccount: async () => {
        calls.push("read");
        return account;
      },
      computerGone: async () => {
        calls.push("own-read");
        return null;
      },
      openOwned: async () => {
        calls.push("pair");
        return owned;
      },
      openSavedChat: async (copy) => {
        expect(copy).toEqual(COPY);
        calls.push("saved");
      },
      readFailed: () => readFails,
    });
    expect(calls).toEqual(expected);
    expect(result.ok ? "opened" : result.failure.kind).toBe(outcome);
  });
});
