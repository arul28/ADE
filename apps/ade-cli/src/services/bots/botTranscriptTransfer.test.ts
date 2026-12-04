import { describe, expect, it, vi } from "vitest";
import type { CloudChatRow, CloudInstance } from "../../../../account-directory/src/cloud/contract";
import type { CtoAccountCopy } from "../../../../desktop/src/shared/ctoAccountCopy";
import type { AgentChatEventEnvelope } from "../../../../desktop/src/shared/types";
import type { BotId, BotSummary } from "../../../../desktop/src/shared/types/bots";
import {
  parseTailToEnvelopes,
  proveCloudBotConversationSafe,
  transferMovedBotTranscript,
} from "./botTranscriptTransfer";

const BOT_ID = "bot_0123456789abcdef" as BotId;
const LOGGER = { info: vi.fn(), warn: vi.fn() };

function makeCopy(overrides: Partial<CtoAccountCopy> = {}): CtoAccountCopy {
  return {
    v: 1,
    ownerDeviceId: "dev-old",
    ownerName: "DAEX Cloud",
    savedAt: "2026-12-04T10:00:00.000Z",
    identity: { name: "Test Scout", modelPreferences: { provider: "claude", model: "claude-sonnet-4-6", modelId: "claude-sonnet-4-6" } },
    projectNotes: "",
    userNotes: "",
    openWork: null,
    routines: [],
    tail: "User: hello\nAssistant: hi there",
    sourceChat: {
      sessionId: "sess-old",
      machineKey: "mk-cloud-old",
      cloudInstanceId: "inst-old",
      eventCount: 4,
    },
    ...overrides,
  };
}

function makeBot(overrides: Partial<BotSummary> = {}): BotSummary {
  return {
    v: 1,
    id: BOT_ID,
    kind: "bot",
    name: "Test Scout",
    look: { animal: "fox", color: "amber", skin: "natural" },
    project: null,
    home: { kind: "machine", deviceId: "dev-new", name: "MacBook", hostname: "macbook", chosenAt: "2026-12-04T11:00:00.000Z" },
    brain: null,
    muted: false,
    status: {
      v: 1,
      homeDeviceId: "dev-old",
      sessionId: "sess-old",
      working: false,
      needsYou: false,
      needsYouSince: null,
      lastReplySeq: 2,
      lastReplyAt: "2026-12-04T10:00:00.000Z",
      activity: null,
      updatedAt: "2026-12-04T10:00:00.000Z",
    },
    readSeq: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    createdBy: { kind: "person" },
    ...overrides,
  };
}

function makeComputer(overrides: Partial<CloudInstance> = {}): CloudInstance {
  return {
    id: "inst-old",
    name: "scout-box",
    status: "sleeping",
    botId: BOT_ID,
    metadata: { ade_machine_key: "mk-cloud-old" },
    backups: { saved: true, problems: [], restedAt: 1700000000000 },
    ...overrides,
  } as CloudInstance;
}

describe("botTranscriptTransfer", () => {
  it("imports the full saved transcript from DAEX Cloud without waking any computer", async () => {
    const line1 = JSON.stringify({ sessionId: "sess-old", timestamp: "2026-12-04T09:58:00.000Z", sequence: 1, event: { type: "user_message", text: "first question" } });
    const line2 = JSON.stringify({ sessionId: "sess-old", timestamp: "2026-12-04T09:59:00.000Z", sequence: 2, event: { type: "text", text: "first answer" } });
    const savedChat = vi.fn(async () => ({
      chat: { machineKey: "mk-cloud-old", chatId: "sess-old", lastSeq: 1 } as CloudChatRow,
      parts: [{ seq: 1, text: `${line1}\n${line2}\n` }],
      hasMore: false,
      nextBefore: null,
    }));
    const importIntoChat = vi.fn(async (args: { envelopes: AgentChatEventEnvelope[]; full: boolean }) => ({
      sessionId: "sess-new",
      imported: args.envelopes.length,
      totalEvents: args.envelopes.length,
    }));

    const result = await transferMovedBotTranscript(
      {
        cloudApi: async () => ({ listComputers: async () => [], savedChats: async () => ({ chats: [], nextCursor: null }), savedChat }),
        machineBridge: async () => ({ call: vi.fn(), listAccountMachines: async () => [] }),
        localDeviceId: () => "dev-new",
        localMachineKey: () => "mk-new",
        logger: LOGGER,
      },
      {
        botId: BOT_ID,
        chatBotId: BOT_ID,
        copy: makeCopy(),
        importIntoChat,
      },
    );

    expect(result).toEqual({
      outcome: "full",
      imported: 2,
      totalEvents: 2,
      sourceMachineKey: "mk-cloud-old",
      sourceSessionId: "sess-old",
    });
    expect(importIntoChat).toHaveBeenCalledWith(expect.objectContaining({
      full: true,
      sourceSessionId: "sess-old",
      envelopes: expect.arrayContaining([
        expect.objectContaining({ event: expect.objectContaining({ type: "user_message", text: "first question" }) }),
      ]),
    }));
  });

  it("pulls the full verbatim transcript from an online former home over peer sync (wake: false)", async () => {
    const bridgeCall = vi.fn(async (input: { method: string; wake?: boolean; params?: Record<string, unknown> }) => {
      expect(input.wake).toBe(false);
      if (input.params?.method === "chat.getEventHistory") {
        return {
          result: {
            sessionId: "sess-peer",
            events: [
              { sessionId: "sess-peer", timestamp: "2026-12-04T09:50:00.000Z", sequence: 1, event: { type: "user_message", text: "from laptop" } },
            ],
            hasOlderHistory: false,
            tailStartOffset: 0,
            sessionFound: true,
          },
        };
      }
      return { result: null };
    });
    const importIntoChat = vi.fn(async (args: { envelopes: AgentChatEventEnvelope[]; full: boolean }) => ({
      sessionId: "sess-cloud",
      imported: args.envelopes.length,
      totalEvents: args.envelopes.length,
    }));

    const result = await transferMovedBotTranscript(
      {
        cloudApi: async () => null,
        machineBridge: async () => ({
          call: bridgeCall,
          listAccountMachines: async () => [{ machineKey: "mk-laptop", deviceId: "dev-old", name: "Laptop", online: true }],
        }),
        localDeviceId: () => "dev-cloud",
        localMachineKey: () => "mk-cloud",
        logger: LOGGER,
      },
      {
        botId: BOT_ID,
        chatBotId: BOT_ID,
        copy: makeCopy({ sourceChat: { sessionId: "sess-peer", machineKey: "mk-laptop", cloudInstanceId: null } }),
        importIntoChat,
      },
    );

    expect(result).toEqual({
      outcome: "full",
      imported: 1,
      totalEvents: 1,
      sourceMachineKey: "mk-laptop",
      sourceSessionId: "sess-peer",
    });
    expect(bridgeCall).toHaveBeenCalledTimes(1);
  });

  it("falls back to complete saved chat when peer pagination fails, and never substitutes an unrelated saved chat", async () => {
    const savedLine1 = JSON.stringify({ sessionId: "sess-old", timestamp: "2026-12-04T09:50:00.000Z", sequence: 1, event: { type: "user_message", text: "older turn" } });
    const savedLine2 = JSON.stringify({ sessionId: "sess-old", timestamp: "2026-12-04T09:51:00.000Z", sequence: 2, event: { type: "user_message", text: "newer turn" } });
    const bridgeCall = vi.fn(async (input: { params?: Record<string, unknown> }) => {
      if (input.params?.method === "chat.getEventHistory") {
        return {
          result: {
            sessionId: "sess-old",
            events: [
              { sessionId: "sess-old", timestamp: "2026-12-04T09:51:00.000Z", sequence: 2, event: { type: "user_message", text: "newer turn" } },
            ],
            hasOlderHistory: true,
            tailStartOffset: 100,
            sessionFound: true,
          },
        };
      }
      throw new Error("peer timed out on older page");
    });
    const importIntoChat = vi.fn(async (args: { envelopes: AgentChatEventEnvelope[]; full: boolean }) => ({
      sessionId: "sess-new",
      imported: args.envelopes.length,
      totalEvents: args.envelopes.length,
    }));

    // 1. Peer page 2 fails -> incomplete peer result must fall back to complete account saved chat.
    const recovered = await transferMovedBotTranscript(
      {
        cloudApi: async () => ({
          listComputers: async () => [],
          savedChats: async () => ({ chats: [], nextCursor: null }),
          savedChat: async () => ({
            chat: { machineKey: "mk-cloud-old", chatId: "sess-old", lastSeq: 2 } as CloudChatRow,
            parts: [{ seq: 1, text: `${savedLine1}\n${savedLine2}\n` }],
            hasMore: false,
            nextBefore: null,
          }),
        }),
        machineBridge: async () => ({
          call: bridgeCall,
          listAccountMachines: async () => [{ machineKey: "mk-cloud-old", deviceId: "dev-old", name: "Cloud", online: true }],
        }),
        localDeviceId: () => "dev-new",
        localMachineKey: () => "mk-new",
        logger: LOGGER,
      },
      {
        botId: BOT_ID,
        chatBotId: BOT_ID,
        copy: makeCopy(),
        importIntoChat,
      },
    );
    expect(recovered).toEqual({
      outcome: "full",
      imported: 2,
      totalEvents: 2,
      sourceMachineKey: "mk-cloud-old",
      sourceSessionId: "sess-old",
    });
    expect(importIntoChat).toHaveBeenLastCalledWith(expect.objectContaining({ full: true, sourceSessionId: "sess-old" }));

    // 2. Explicit sessionId missing from savedChats -> must NOT substitute another chat on that computer.
    const unrelatedImport = vi.fn(async (args: { envelopes: AgentChatEventEnvelope[]; full: boolean }) => ({
      sessionId: "sess-new",
      imported: args.envelopes.length,
      totalEvents: args.envelopes.length,
    }));
    const noWrongSub = await transferMovedBotTranscript(
      {
        cloudApi: async () => ({
          listComputers: async () => [],
          savedChats: async () => ({
            chats: [{ machineKey: "mk-cloud-old", chatId: "sess-someone-else", lastSeq: 5 } as CloudChatRow],
            nextCursor: null,
          }),
          savedChat: async ({ chatId }) => (chatId === "sess-someone-else"
            ? {
              chat: { machineKey: "mk-cloud-old", chatId: "sess-someone-else", lastSeq: 5 } as CloudChatRow,
              parts: [{ seq: 1, text: `${savedLine1}\n` }],
              hasMore: false,
              nextBefore: null,
            }
            : null),
        }),
        machineBridge: async () => null,
        localDeviceId: () => "dev-new",
        localMachineKey: () => "mk-new",
        logger: LOGGER,
      },
      {
        botId: BOT_ID,
        chatBotId: BOT_ID,
        copy: makeCopy({ sourceChat: { sessionId: "sess-missing", machineKey: "mk-cloud-old", cloudInstanceId: "inst-old" } }),
        importIntoChat: unrelatedImport,
      },
    );
    expect(noWrongSub.outcome).toBe("tail");
    expect(unrelatedImport).toHaveBeenCalledWith(expect.objectContaining({ full: false, sourceSessionId: "sess-missing" }));
  });

  it("falls back to structured tail envelopes when the old home is offline and has no saved cloud chat", async () => {
    const importIntoChat = vi.fn(async (args: { envelopes: AgentChatEventEnvelope[]; full: boolean }) => ({
      sessionId: "sess-new",
      imported: args.envelopes.length,
      totalEvents: args.envelopes.length,
    }));
    const result = await transferMovedBotTranscript(
      {
        cloudApi: async () => null,
        machineBridge: async () => ({ call: vi.fn(), listAccountMachines: async () => [] }),
        localDeviceId: () => "dev-new",
        localMachineKey: () => "mk-new",
        logger: LOGGER,
      },
      {
        botId: BOT_ID,
        chatBotId: BOT_ID,
        copy: makeCopy({ ownerName: "Work Laptop", tail: "Earlier, on DAEX Cloud:\nUser: ship it\nAssistant: done\nline two" }),
        importIntoChat,
      },
    );

    expect(result.outcome).toBe("tail");
    expect(importIntoChat).toHaveBeenCalledWith(expect.objectContaining({ full: false }));
    const parsed = parseTailToEnvelopes("User: ship it\nAssistant: done\nline two", {
      savedAt: "2026-12-04T10:00:00.000Z",
      fromName: "Work Laptop",
      sourceSessionId: "sess-old",
      handoffId: "h1",
    });
    expect(parsed.map((e) => e.event.type)).toEqual(["system_notice", "user_message", "text", "done"]);
  });

  it("refuses freeing a left DAEX Cloud computer until its saved chat is proved readable and imported on the new home", async () => {
    const bot = makeBot();
    const computer = makeComputer();
    const row = { machineKey: "mk-cloud-old", chatId: "sess-old", lastSeq: 2 } as CloudChatRow;

    // 1. Saved chat part unreadable -> unsafe.
    const unreadable = await proveCloudBotConversationSafe({
      bot,
      computer,
      api: {
        savedChats: async () => ({ chats: [row], nextCursor: null }),
        savedChat: async () => null,
      },
      ensureAdoptedAndImported: async () => ({ adopted: true, localEventCount: 5 }),
      logger: LOGGER,
    });
    expect(unreadable.safe).toBe(false);

    // 2. Saved chat readable, but new home hasn't imported it -> unsafe.
    const notOnNewHome = await proveCloudBotConversationSafe({
      bot,
      computer,
      api: {
        savedChats: async () => ({ chats: [row], nextCursor: null }),
        savedChat: async () => ({ chat: row, parts: [{ seq: 2, text: "{}\n" }], hasMore: false, nextBefore: null }),
      },
      ensureAdoptedAndImported: async () => ({ adopted: true, localEventCount: 0, fullImported: false }),
      logger: LOGGER,
    });
    expect(notOnNewHome.safe).toBe(false);

    // 2b. Saved chat readable, but new home only has a partial/intro transcript -> unsafe.
    const onlyPartial = await proveCloudBotConversationSafe({
      bot,
      computer,
      api: {
        savedChats: async () => ({ chats: [row], nextCursor: null }),
        savedChat: async () => ({ chat: row, parts: [{ seq: 2, text: "{}\n" }], hasMore: false, nextBefore: null }),
      },
      ensureAdoptedAndImported: async () => ({ adopted: true, localEventCount: 2, fullImported: false }),
      logger: LOGGER,
    });
    expect(onlyPartial.safe).toBe(false);
    expect(onlyPartial.reason).toBe("full_transcript_not_imported");

    // 3. Saved chat readable AND adopted + full transcript imported on the new home -> safe.
    const safe = await proveCloudBotConversationSafe({
      bot,
      computer,
      api: {
        savedChats: async () => ({ chats: [row], nextCursor: null }),
        savedChat: async () => ({ chat: row, parts: [{ seq: 2, text: "{}\n" }], hasMore: false, nextBefore: null }),
      },
      ensureAdoptedAndImported: async () => ({ adopted: true, localEventCount: 6, fullImported: true }),
      logger: LOGGER,
    });
    expect(safe.safe).toBe(true);
  });
});
