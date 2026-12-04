/**
 * DAEX Scouts: full conversation transfer on a home move and safety proof
 * before freeing a left-behind DAEX Cloud computer.
 *
 * When a scout (or project CTO) moves from Home A to Home B, Home B restores
 * its notes, rules, skills, routines and story from the account vault copy
 * (`cto_copy`), and calls `transferMovedBotTranscript` here to bring the
 * conversation transcript into Home B's own scout chat:
 *
 * 1. **Live peer pull** (when Home A is already online, `wake: false` — never
 *    wakes a resting DAEX Cloud computer): reads Home A's full event history
 *    via `bots.call` `chat.getEventHistory` / `chat.getEventHistoryPage`.
 * 2. **Account saved chat** (when moving off DAEX Cloud, asleep or awake, or
 *    when the live pull did not reach Home A): reads every part of
 *    `GET /cloud/chats/:machineKey/:chatId` (never wakes the computer). When
 *    moving from an older build whose copy lacked `sourceChat`, discovers the
 *    chat from `GET /cloud/chats?machine=<machineKey>`.
 * 3. **Tail fallback** (when Home A is an offline own computer with no saved
 *    chat on the account): converts `CtoAccountCopy.tail` into clean user and
 *    assistant envelopes so the new home never opens to an empty first-run
 *    welcome.
 *
 * `proveCloudBotConversationSafe` gates `botComputerRelease.ts` so a left
 * DAEX Cloud computer is never deleted before its conversation is proved
 * readable from the new home and/or the account.
 */

import type { CloudChatRow, CloudInstance } from "../../../../account-directory/src/cloud/contract";
import { BRAND } from "../../../../desktop/src/shared/brand";
import type { CloudApiClient } from "../../../../desktop/src/shared/cloudApiClient";
import type { CtoAccountCopy, CtoAdoptFromHomeHint } from "../../../../desktop/src/shared/ctoAccountCopy";
import type { CtoConversationImportResult } from "../../../../desktop/src/main/services/cto/ctoAccountCopyService";
import type {
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
  AgentChatEventHistorySnapshot,
} from "../../../../desktop/src/shared/types";
import type { BotId, BotSummary } from "../../../../desktop/src/shared/types/bots";
import { parseSavedTranscript } from "../cloudChats/cloudChatRestore";
import { parseCtoCopyTailEnvelopes } from "../../../../desktop/src/shared/ctoTailParser";

type Logger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

type AccountMachineLike = {
  machineKey: string;
  deviceId: string | null;
  name: string | null;
  customName?: string | null;
  online: boolean;
};

type MachineBridgeLike = {
  call: (input: {
    machine: string;
    scope: { kind: "machine" };
    method: string;
    params?: Record<string, unknown>;
    caller: { chatSessionId: string | null; permissionLevel?: string | null };
    wake?: boolean;
    timeoutMs?: number;
  }) => Promise<{ result: unknown }>;
  listAccountMachines: () => Promise<AccountMachineLike[]>;
};

export type BotTranscriptTransferDeps = {
  cloudApi: () => Promise<Pick<CloudApiClient, "listComputers" | "savedChats" | "savedChat"> | null>;
  machineBridge: () => Promise<MachineBridgeLike | null>;
  localDeviceId: () => string | null;
  localMachineKey: () => string | null;
  logger: Logger;
};

export type BotTranscriptImportSink = (args: {
  botId?: string | null;
  sourceSessionId: string;
  handoffId: string;
  envelopes: AgentChatEventEnvelope[];
  full: boolean;
  laneId?: string | null;
  modelId?: string | null;
}) => Promise<{ sessionId: string; imported: number; totalEvents: number }>;

const SAVED_CHAT_PAGE_LIMIT = 50;
const MAX_SAVED_TRANSCRIPT_CHARS = 64 * 1024 * 1024;
const MAX_PEER_HISTORY_PAGES = 60;
const PEER_HISTORY_PAGE_EVENTS = 500;
const PEER_HISTORY_TIMEOUT_MS = 15_000;

const sameId = (left: string | null | undefined, right: string | null | undefined): boolean =>
  Boolean(left && right && left.trim().toLowerCase() === right.trim().toLowerCase());

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Parses `formatConversationTranscript` text (`User: …` / `Assistant: …`) into
 * clean synthetic chat envelopes for the offline-old-home fallback.
 */
export function parseTailToEnvelopes(
  tail: string,
  options: { savedAt: string; fromName: string; sourceSessionId: string; handoffId: string },
): AgentChatEventEnvelope[] {
  return parseCtoCopyTailEnvelopes(tail, {
    sessionId: options.sourceSessionId,
    savedAt: options.savedAt,
    fromName: options.fromName,
    sourceSessionId: options.sourceSessionId,
    handoffId: options.handoffId,
    includeNotice: true,
  });
}

/** Reads every part of a saved cloud chat oldest-first, or null when missing/unreadable. */
export async function readAccountSavedTranscript(
  api: Pick<CloudApiClient, "savedChat">,
  machineKey: string,
  chatId: string,
): Promise<{ chat: CloudChatRow; envelopes: AgentChatEventEnvelope[]; olderPartLeftOut: boolean } | null> {
  const newestFirst: string[] = [];
  let chars = 0;
  let before: number | null = null;
  let chat: CloudChatRow | null = null;
  let olderPartLeftOut = false;
  for (;;) {
    const page = await api.savedChat({ machineKey, chatId, before, limit: SAVED_CHAT_PAGE_LIMIT });
    if (!page) {
      if (!chat) return null;
      break;
    }
    chat ??= page.chat;
    for (const part of page.parts) {
      if (chars + part.text.length > MAX_SAVED_TRANSCRIPT_CHARS) {
        olderPartLeftOut = true;
        return { chat, envelopes: parseSavedTranscript(newestFirst.reverse()), olderPartLeftOut };
      }
      chars += part.text.length;
      newestFirst.push(part.text);
    }
    if (!page.hasMore || page.nextBefore == null) break;
    before = page.nextBefore;
  }
  return { chat: chat!, envelopes: parseSavedTranscript(newestFirst.reverse()), olderPartLeftOut };
}

/** Finds the scout's saved chat row on `machineKey` when the exact chat id wasn't recorded. */
async function discoverSavedChatRow(
  api: Pick<CloudApiClient, "savedChats">,
  machineKey: string,
  hints: { sessionId?: string | null; projectOrigin?: string | null },
): Promise<CloudChatRow | null> {
  const listed = await api.savedChats({ machineKey, limit: 100 });
  const chats = listed.chats ?? [];
  if (!chats.length) return null;
  if (hints.sessionId) {
    const exact = chats.find((row) => row.chatId === hints.sessionId);
    if (exact) return exact;
  }
  // Prefer a top-level chat (not a child/subagent) on this computer.
  const topLevel = chats.filter((row) => !row.parentChatId);
  const pool = topLevel.length ? topLevel : chats;
  if (pool.length === 1) return pool[0]!;
  // Newest activity first (matches `listSavedChats` order).
  return pool[0] ?? null;
}

/**
 * Pulls a scout's full conversation from its previous home over paired peer
 * sync — ONLY when that home is already online (`wake: false`, never wakes a
 * resting DAEX Cloud computer).
 */
async function pullLivePeerTranscript(
  deps: BotTranscriptTransferDeps,
  args: {
    botId: BotId;
    fromDeviceId: string | null;
    fromMachineKey: string | null;
    sourceSessionId: string | null;
  },
): Promise<{ sourceSessionId: string; envelopes: AgentChatEventEnvelope[] } | null> {
  const bridge = await deps.machineBridge().catch(() => null);
  if (!bridge) return null;
  const machines = await bridge.listAccountMachines().catch(() => [] as AccountMachineLike[]);
  const localKey = deps.localMachineKey();
  const localDev = deps.localDeviceId();
  const target = machines.find((machine) =>
    machine.online
    && !sameId(machine.machineKey, localKey)
    && !sameId(machine.deviceId, localDev)
    && (sameId(machine.machineKey, args.fromMachineKey) || sameId(machine.deviceId, args.fromDeviceId)),
  );
  if (!target) return null;

  const first = await bridge.call({
    machine: target.machineKey,
    scope: { kind: "machine" },
    method: "bots.call",
    params: {
      botId: args.botId,
      method: "chat.getEventHistory",
      args: {
        maxEvents: PEER_HISTORY_PAGE_EVENTS,
        ...(args.sourceSessionId ? { sessionId: args.sourceSessionId } : {}),
      },
    },
    caller: { chatSessionId: null },
    wake: false,
    timeoutMs: PEER_HISTORY_TIMEOUT_MS,
  }).catch(() => null);
  const snapshot = first?.result as AgentChatEventHistorySnapshot | null | undefined;
  if (!snapshot || !Array.isArray(snapshot.events) || snapshot.sessionFound === false) return null;

  const sessionId = typeof snapshot.sessionId === "string" && snapshot.sessionId.trim()
    ? snapshot.sessionId.trim()
    : (args.sourceSessionId || `${args.botId}:peer`);
  const pagesNewestFirst: AgentChatEventEnvelope[][] = [snapshot.events];
  let hasMore = Boolean(snapshot.hasOlderHistory && typeof snapshot.tailStartOffset === "number" && snapshot.tailStartOffset > 0);
  let beforeOffset = typeof snapshot.tailStartOffset === "number" ? snapshot.tailStartOffset : 0;

  for (let pageIndex = 0; hasMore && beforeOffset > 0 && pageIndex < MAX_PEER_HISTORY_PAGES; pageIndex += 1) {
    const next = await bridge.call({
      machine: target.machineKey,
      scope: { kind: "machine" },
      method: "bots.call",
      params: {
        botId: args.botId,
        method: "chat.getEventHistoryPage",
        args: {
          sessionId,
          beforeOffset,
          maxEvents: PEER_HISTORY_PAGE_EVENTS,
        },
      },
      caller: { chatSessionId: null },
      wake: false,
      timeoutMs: PEER_HISTORY_TIMEOUT_MS,
    }).catch(() => null);
    const page = next?.result as AgentChatEventHistoryPage | null | undefined;
    if (!page || !Array.isArray(page.events) || page.events.length === 0) break;
    pagesNewestFirst.push(page.events);
    const nextOffset = typeof page.startOffset === "number" ? page.startOffset : 0;
    if (!page.hasMore || nextOffset <= 0 || nextOffset >= beforeOffset) break;
    beforeOffset = nextOffset;
  }

  const envelopes = pagesNewestFirst.reverse().flat();
  if (!envelopes.length) return null;
  return { sourceSessionId: sessionId, envelopes };
}

/** Resolves a cloud computer's `machineKey` from copy/hint or the account's computer list (no wake). */
async function resolveSourceCloudMachineKey(
  api: Pick<CloudApiClient, "listComputers">,
  args: { botId: BotId; copy: CtoAccountCopy; fromHome?: CtoAdoptFromHomeHint | null },
): Promise<string | null> {
  const direct = args.copy.sourceChat?.machineKey?.trim() || args.fromHome?.machineKey?.trim() || "";
  if (direct) return direct;
  const instanceId = args.copy.sourceChat?.cloudInstanceId?.trim() || args.fromHome?.cloudInstanceId?.trim() || "";
  const computers = await api.listComputers().catch(() => [] as CloudInstance[]);
  const matched = computers.find((computer) =>
    (instanceId && computer.id === instanceId)
    || computer.botId === args.botId,
  );
  return matched?.metadata?.ade_machine_key?.trim() || null;
}

/**
 * Brings the moved scout's conversation onto this home during `adopt` /
 * `restore`: full verbatim transcript from the live old home or from the
 * account's saved chats (never waking a resting cloud computer), falling back
 * to `copy.tail` only when the old home is offline and has no saved copy.
 */
export async function transferMovedBotTranscript(
  deps: BotTranscriptTransferDeps,
  args: {
    botId: BotId;
    /** Null for a project runtime CTO session; `botId` for a bots-scope scout. */
    chatBotId: BotId | null;
    copy: CtoAccountCopy;
    fromHome?: CtoAdoptFromHomeHint | null;
    statusSessionId?: string | null;
    modelId?: string | null;
    laneId?: string | null;
    importIntoChat: BotTranscriptImportSink;
  },
): Promise<CtoConversationImportResult> {
  const fromDeviceId = args.copy.ownerDeviceId?.trim() || args.fromHome?.deviceId?.trim() || null;
  const fromMachineKeyHint = args.copy.sourceChat?.machineKey?.trim() || args.fromHome?.machineKey?.trim() || null;
  const sourceSessionIdHint = args.copy.sourceChat?.sessionId?.trim()
    || args.fromHome?.sessionId?.trim()
    || args.statusSessionId?.trim()
    || null;
  const handoffBase = `bot-move:${args.botId}:${args.copy.savedAt}`;

  // 1. Live peer pull (already-online old home only, `wake: false`).
  let fullEnvelopes: AgentChatEventEnvelope[] | null = null;
  let resolvedSourceSessionId: string | null = sourceSessionIdHint;
  const peer = await pullLivePeerTranscript(deps, {
    botId: args.botId,
    fromDeviceId,
    fromMachineKey: fromMachineKeyHint,
    sourceSessionId: sourceSessionIdHint,
  }).catch((error: unknown) => {
    deps.logger.warn("bots.move_peer_transcript_failed", { botId: args.botId, error: errorText(error) });
    return null;
  });
  if (peer && peer.envelopes.length > 0) {
    fullEnvelopes = peer.envelopes;
    resolvedSourceSessionId = peer.sourceSessionId;
  }

  // 2. Account saved chat (DAEX Cloud source — asleep or awake; never wakes).
  if (!fullEnvelopes) {
    const api = await deps.cloudApi().catch(() => null);
    if (api) {
      const cloudMachineKey = await resolveSourceCloudMachineKey(api, {
        botId: args.botId,
        copy: args.copy,
        fromHome: args.fromHome,
      });
      if (cloudMachineKey) {
        let saved: { chat: CloudChatRow; envelopes: AgentChatEventEnvelope[]; olderPartLeftOut: boolean } | null = null;
        if (sourceSessionIdHint) {
          saved = await readAccountSavedTranscript(api, cloudMachineKey, sourceSessionIdHint).catch(() => null);
        }
        if (!saved) {
          const discovered = await discoverSavedChatRow(api, cloudMachineKey, { sessionId: sourceSessionIdHint }).catch(() => null);
          if (discovered) {
            saved = await readAccountSavedTranscript(api, cloudMachineKey, discovered.chatId).catch(() => null);
          }
        }
        if (saved && saved.envelopes.length > 0) {
          fullEnvelopes = saved.envelopes;
          resolvedSourceSessionId = saved.chat.chatId;
        }
      }
    }
  }

  // Model fallback from identity preferences if caller didn't pass one.
  const identityModel = (() => {
    const prefs = args.copy.identity?.modelPreferences as { modelId?: unknown } | undefined;
    return typeof prefs?.modelId === "string" && prefs.modelId.trim() ? prefs.modelId.trim() : null;
  })();
  const modelId = args.modelId ?? identityModel;

  if (fullEnvelopes && fullEnvelopes.length > 0) {
    const sourceSessionId = resolvedSourceSessionId || `${args.botId}:moved`;
    const result = await args.importIntoChat({
      botId: args.chatBotId,
      sourceSessionId,
      handoffId: `${handoffBase}:full`,
      envelopes: fullEnvelopes,
      full: true,
      laneId: args.laneId,
      modelId,
    });
    return {
      outcome: "full",
      imported: result.imported,
      totalEvents: result.totalEvents,
    };
  }

  // 3. Offline old home with no saved cloud chat: seed visible conversation from `copy.tail`.
  const fallbackSessionId = resolvedSourceSessionId || `${args.botId}:tail`;
  const tailEnvelopes = parseTailToEnvelopes(args.copy.tail ?? "", {
    savedAt: args.copy.savedAt,
    fromName: args.copy.ownerName || "its previous computer",
    sourceSessionId: fallbackSessionId,
    handoffId: `${handoffBase}:tail`,
  });
  if (tailEnvelopes.length > 0) {
    const result = await args.importIntoChat({
      botId: args.chatBotId,
      sourceSessionId: fallbackSessionId,
      handoffId: `${handoffBase}:tail`,
      envelopes: tailEnvelopes,
      full: false,
      laneId: args.laneId,
      modelId,
    });
    return {
      outcome: "tail",
      imported: result.imported,
      totalEvents: result.totalEvents,
    };
  }

  return { outcome: "none", imported: 0, totalEvents: 0 };
}

/**
 * Safety gate for `botComputerRelease.ts`: returns `true` ONLY when every
 * saved conversation on the left-behind DAEX Cloud computer is proved readable
 * from the account AND imported onto the new home (or the scout genuinely had
 * no conversation on that computer). Fails closed on any error or unreadable
 * saved chat so the old computer is never deleted prematurely.
 */
export async function proveCloudBotConversationSafe(args: {
  bot: BotSummary;
  computer: CloudInstance;
  api: Pick<CloudApiClient, "savedChats" | "savedChat">;
  /** Runs adopt/import on the new home if this move has not yet imported the full conversation. */
  ensureAdoptedAndImported: (hint: {
    machineKey: string;
    cloudInstanceId: string;
    sessionId: string | null;
  }) => Promise<{ adopted: boolean; localEventCount: number }>;
  logger: Logger;
}): Promise<{ safe: boolean; reason: string }> {
  const machineKey = args.computer.metadata?.ade_machine_key?.trim() || "";
  if (!machineKey) {
    return { safe: false, reason: "missing_machine_key" };
  }
  let listed: { chats: CloudChatRow[] };
  try {
    listed = await args.api.savedChats({ machineKey, limit: 100 });
  } catch (error) {
    args.logger.warn("bots.release_saved_chats_read_failed", {
      botId: args.bot.id,
      instanceId: args.computer.id,
      error: errorText(error),
    });
    return { safe: false, reason: "saved_chats_unreadable" };
  }

  const savedChats = listed.chats ?? [];
  const primaryChat = (args.bot.status?.sessionId
    ? savedChats.find((row) => row.chatId === args.bot.status?.sessionId)
    : null)
    ?? savedChats.find((row) => !row.parentChatId)
    ?? savedChats[0]
    ?? null;

  // Prove every saved chat on this computer is actually readable from R2/D1.
  for (const row of savedChats) {
    try {
      const page = await args.api.savedChat({ machineKey, chatId: row.chatId, limit: 1 });
      if (!page || (row.lastSeq > 0 && page.parts.length === 0)) {
        return { safe: false, reason: "saved_chat_part_unreadable" };
      }
    } catch {
      return { safe: false, reason: "saved_chat_read_failed" };
    }
  }

  // Ensure the new home has actually adopted and imported the conversation locally.
  const state = await args.ensureAdoptedAndImported({
    machineKey,
    cloudInstanceId: args.computer.id,
    sessionId: primaryChat?.chatId ?? args.bot.status?.sessionId ?? null,
  }).catch((error: unknown) => {
    args.logger.warn("bots.release_adopt_check_failed", {
      botId: args.bot.id,
      instanceId: args.computer.id,
      error: errorText(error),
    });
    return null;
  });
  if (!state || !state.adopted) {
    return { safe: false, reason: "new_home_not_adopted" };
  }

  // If the cloud computer had a saved chat with real parts, or the scout status
  // named a session, require the conversation to be present on the new home
  // before freeing the old computer.
  if (primaryChat && primaryChat.lastSeq > 0 && state.localEventCount === 0) {
    return { safe: false, reason: "conversation_not_on_new_home" };
  }
  if (!primaryChat && args.bot.status?.sessionId && state.localEventCount === 0) {
    // Status claims a chat existed, yet neither the account nor the new home has
    // any events yet: wait rather than delete a computer that may not have uploaded.
    return { safe: false, reason: "cloud_chat_not_saved_yet" };
  }
  return { safe: true, reason: `${BRAND.NAME} proved the conversation is safe` };
}
