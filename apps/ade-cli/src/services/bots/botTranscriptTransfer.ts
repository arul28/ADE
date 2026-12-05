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
      olderPartLeftOut = true;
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
    // An explicit session id must match verbatim — never substitute a different
    // chat on the same computer when the scout's own chat isn't saved yet.
    return chats.find((row) => row.chatId === hints.sessionId) ?? null;
  }
  // No session id was recorded (e.g. an older build's copy): only pick a saved
  // chat when there is a single unambiguous top-level chat on this computer.
  const topLevel = chats.filter((row) => !row.parentChatId);
  return topLevel.length === 1 ? topLevel[0]! : null;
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
): Promise<{ sourceSessionId: string; envelopes: AgentChatEventEnvelope[]; complete: boolean } | null> {
  const bridge = await deps.machineBridge().catch((error: unknown) => {
    deps.logger.warn("bots.transcript_transfer_step_failed", { step: "machine_bridge", botId: args.botId, error: errorText(error) });
    return null;
  });
  if (!bridge) return null;
  const machines = await bridge.listAccountMachines().catch((error: unknown) => {
    deps.logger.warn("bots.transcript_transfer_step_failed", { step: "list_account_machines", botId: args.botId, error: errorText(error) });
    return [] as AccountMachineLike[];
  });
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
  }).catch((error: unknown) => {
    deps.logger.warn("bots.transcript_transfer_step_failed", { step: "peer_history_head", botId: args.botId, error: errorText(error) });
    return null;
  });
  const snapshot = first?.result as AgentChatEventHistorySnapshot | null | undefined;
  if (!snapshot || !Array.isArray(snapshot.events) || snapshot.sessionFound === false) return null;

  const returnedSessionId = typeof snapshot.sessionId === "string" && snapshot.sessionId.trim()
    ? snapshot.sessionId.trim()
    : null;
  // If we asked for a specific former session and the peer answered with a
  // different session id, do not silently import the wrong session.
  if (args.sourceSessionId && returnedSessionId && returnedSessionId !== args.sourceSessionId) {
    return null;
  }
  const sessionId = returnedSessionId || args.sourceSessionId || `${args.botId}:peer`;
  const pagesNewestFirst: AgentChatEventEnvelope[][] = [snapshot.events];
  let hasMore = Boolean(snapshot.hasOlderHistory && typeof snapshot.tailStartOffset === "number" && snapshot.tailStartOffset > 0);
  let beforeOffset = typeof snapshot.tailStartOffset === "number" ? snapshot.tailStartOffset : 0;
  let complete = !hasMore;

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
    }).catch((error: unknown) => {
      deps.logger.warn("bots.transcript_transfer_step_failed", { step: "peer_history_page", botId: args.botId, pageIndex, error: errorText(error) });
      return null;
    });
    const page = next?.result as AgentChatEventHistoryPage | null | undefined;
    if (!page || !Array.isArray(page.events) || page.events.length === 0) {
      complete = false;
      break;
    }
    pagesNewestFirst.push(page.events);
    const nextOffset = typeof page.startOffset === "number" ? page.startOffset : 0;
    if (!page.hasMore || nextOffset <= 0) {
      hasMore = false;
      complete = true;
      break;
    }
    if (nextOffset >= beforeOffset) {
      complete = false;
      break;
    }
    beforeOffset = nextOffset;
  }

  if (hasMore && beforeOffset > 0) complete = false;
  const envelopes = pagesNewestFirst.reverse().flat();
  return { sourceSessionId: sessionId, envelopes, complete };
}

/** Resolves a cloud computer's `machineKey` from copy/hint or the account's computer list (no wake). */
async function resolveSourceCloudMachineKey(
  api: Pick<CloudApiClient, "listComputers">,
  args: { botId: BotId; copy: CtoAccountCopy; fromHome?: CtoAdoptFromHomeHint | null; preferFromHome?: boolean; logger: Logger },
): Promise<string | null> {
  const direct = args.preferFromHome
    ? (args.fromHome?.machineKey?.trim() || "")
    : (args.copy.sourceChat?.machineKey?.trim() || args.fromHome?.machineKey?.trim() || "");
  if (direct) return direct;
  const instanceId = args.preferFromHome
    ? (args.fromHome?.cloudInstanceId?.trim() || "")
    : (args.copy.sourceChat?.cloudInstanceId?.trim() || args.fromHome?.cloudInstanceId?.trim() || "");
  const computers = await api.listComputers().catch((error: unknown) => {
    args.logger.warn("bots.transcript_transfer_step_failed", { step: "list_cloud_computers", botId: args.botId, error: errorText(error) });
    return [] as CloudInstance[];
  });
  // Match the exact cloud instance first so a newer computer for the same
  // scout never shadows the former instance's saved transcript.
  const matched = instanceId
    ? computers.find((computer) => computer.id === instanceId)
    : computers.find((computer) => computer.botId === args.botId);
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
  // When the mover explicitly named a former home that differs from the
  // vault copy's older owner (e.g. C -> A -> B before A flushed its copy),
  // prefer the named former home's tuple instead of pulling stale C history.
  const hintNamesDifferentHome = Boolean(
    args.fromHome
    && (
      (args.fromHome.deviceId?.trim() && args.copy.ownerDeviceId?.trim() && !sameId(args.fromHome.deviceId, args.copy.ownerDeviceId))
      || (args.fromHome.machineKey?.trim() && args.copy.sourceChat?.machineKey?.trim() && !sameId(args.fromHome.machineKey, args.copy.sourceChat.machineKey))
      || (args.fromHome.cloudInstanceId?.trim() && args.copy.sourceChat?.cloudInstanceId?.trim() && !sameId(args.fromHome.cloudInstanceId, args.copy.sourceChat.cloudInstanceId))
    ),
  );
  const fromDeviceId = hintNamesDifferentHome
    ? (args.fromHome?.deviceId?.trim() || null)
    : (args.copy.ownerDeviceId?.trim() || args.fromHome?.deviceId?.trim() || null);
  const fromMachineKeyHint = hintNamesDifferentHome
    ? (args.fromHome?.machineKey?.trim() || null)
    : (args.copy.sourceChat?.machineKey?.trim() || args.fromHome?.machineKey?.trim() || null);
  const sourceSessionIdHint = hintNamesDifferentHome
    ? (args.fromHome?.sessionId?.trim() || args.statusSessionId?.trim() || null)
    : (args.copy.sourceChat?.sessionId?.trim()
        || args.fromHome?.sessionId?.trim()
        || args.statusSessionId?.trim()
        || null);
  const handoffBase = `bot-move:${args.botId}:${args.copy.savedAt}`;
  let resolvedSourceMachineKey: string | null = fromMachineKeyHint;

  // 1. Live peer pull (already-online old home only, `wake: false`).
  let fullEnvelopes: AgentChatEventEnvelope[] | null = null;
  let partialEnvelopes: AgentChatEventEnvelope[] | null = null;
  let confirmedEmpty = args.copy.sourceChat?.eventCount === 0 && !(args.copy.tail ?? "").trim();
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
  if (peer) {
    if (peer.envelopes.length > 0) {
      if (peer.complete) {
        fullEnvelopes = peer.envelopes;
        resolvedSourceSessionId = peer.sourceSessionId;
      } else {
        partialEnvelopes = peer.envelopes;
        resolvedSourceSessionId = peer.sourceSessionId;
      }
    } else if (peer.complete && !(args.copy.tail ?? "").trim()) {
      confirmedEmpty = true;
    }
  }

  // 2. Account saved chat (DAEX Cloud source — asleep or awake; never wakes).
  if (!fullEnvelopes) {
    const api = await deps.cloudApi().catch((error: unknown) => {
      deps.logger.warn("bots.transcript_transfer_step_failed", { step: "cloud_api", botId: args.botId, error: errorText(error) });
      return null;
    });
    if (api) {
      const cloudMachineKey = await resolveSourceCloudMachineKey(api, {
        botId: args.botId,
        copy: args.copy,
        fromHome: args.fromHome,
        preferFromHome: hintNamesDifferentHome,
        logger: deps.logger,
      });
      if (cloudMachineKey) {
        resolvedSourceMachineKey = cloudMachineKey;
        let saved: { chat: CloudChatRow; envelopes: AgentChatEventEnvelope[]; olderPartLeftOut: boolean } | null = null;
        if (sourceSessionIdHint) {
          saved = await readAccountSavedTranscript(api, cloudMachineKey, sourceSessionIdHint).catch((error: unknown) => {
            deps.logger.warn("bots.transcript_transfer_step_failed", { step: "saved_chat_by_id", botId: args.botId, error: errorText(error) });
            return null;
          });
        }
        if (!saved) {
          const discovered = await discoverSavedChatRow(api, cloudMachineKey, { sessionId: sourceSessionIdHint }).catch((error: unknown) => {
            deps.logger.warn("bots.transcript_transfer_step_failed", { step: "discover_saved_chat", botId: args.botId, error: errorText(error) });
            return null;
          });
          if (discovered) {
            saved = await readAccountSavedTranscript(api, cloudMachineKey, discovered.chatId).catch((error: unknown) => {
              deps.logger.warn("bots.transcript_transfer_step_failed", { step: "saved_chat_discovered", botId: args.botId, error: errorText(error) });
              return null;
            });
          }
        }
        if (saved) {
          if (saved.envelopes.length > 0) {
            if (!saved.olderPartLeftOut) {
              fullEnvelopes = saved.envelopes;
              resolvedSourceSessionId = saved.chat.chatId;
            } else if (!partialEnvelopes || saved.envelopes.length > partialEnvelopes.length) {
              partialEnvelopes = saved.envelopes;
              resolvedSourceSessionId = saved.chat.chatId;
            }
          } else if (saved.chat.lastSeq === 0 && !(args.copy.tail ?? "").trim()) {
            confirmedEmpty = true;
          }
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
      sourceMachineKey: resolvedSourceMachineKey,
      sourceSessionId: resolvedSourceSessionId,
    };
  }

  if (partialEnvelopes && partialEnvelopes.length > 0) {
    const sourceSessionId = resolvedSourceSessionId || `${args.botId}:partial`;
    const result = await args.importIntoChat({
      botId: args.chatBotId,
      sourceSessionId,
      handoffId: `${handoffBase}:partial`,
      envelopes: partialEnvelopes,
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

  return { outcome: "none", imported: 0, totalEvents: 0, ...(confirmedEmpty ? { confirmedEmpty: true } : {}) };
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
  }) => Promise<{ adopted: boolean; localEventCount: number; fullImported?: boolean }>;
  logger: Logger;
}): Promise<{ safe: boolean; reason: string }> {
  const machineKey = args.computer.metadata?.ade_machine_key?.trim() || "";
  if (!machineKey) {
    return { safe: false, reason: "missing_machine_key" };
  }
  const savedChats: CloudChatRow[] = [];
  const MAX_SAVED_CHAT_LIST_PAGES = 20;
  let cursor: string | null = null;
  for (let listPage = 0; listPage < MAX_SAVED_CHAT_LIST_PAGES; listPage += 1) {
    let listed: { chats: CloudChatRow[]; nextCursor?: string | null };
    try {
      listed = await args.api.savedChats({ machineKey, limit: 100, ...(cursor ? { cursor } : {}) });
    } catch (error) {
      args.logger.warn("bots.release_saved_chats_read_failed", {
        botId: args.bot.id,
        instanceId: args.computer.id,
        error: errorText(error),
      });
      return { safe: false, reason: "saved_chats_unreadable" };
    }
    savedChats.push(...(listed.chats ?? []));
    if (!listed.nextCursor) {
      cursor = null;
      break;
    }
    cursor = listed.nextCursor;
  }
  if (cursor) {
    return { safe: false, reason: "saved_chats_list_truncated" };
  }

  const primaryChat = (args.bot.status?.sessionId
    ? savedChats.find((row) => row.chatId === args.bot.status?.sessionId)
    : null)
    ?? savedChats.find((row) => !row.parentChatId)
    ?? savedChats[0]
    ?? null;

  // Prove every saved chat and every part on this computer is readable from R2/D1.
  const MAX_SAVED_CHAT_PART_PAGES = 200;
  for (const row of savedChats) {
    let before: number | null = null;
    let totalParts = 0;
    let reachedStart = false;
    for (let pageIdx = 0; pageIdx < MAX_SAVED_CHAT_PART_PAGES; pageIdx += 1) {
      try {
        const page = await args.api.savedChat({ machineKey, chatId: row.chatId, before, limit: SAVED_CHAT_PAGE_LIMIT });
        if (!page) {
          return { safe: false, reason: "saved_chat_part_unreadable" };
        }
        totalParts += page.parts.length;
        if (!page.hasMore) {
          reachedStart = true;
          break;
        }
        if (page.nextBefore == null || (before != null && page.nextBefore >= before)) {
          return { safe: false, reason: "saved_chat_cursor_stalled" };
        }
        before = page.nextBefore;
      } catch (error: unknown) {
        args.logger.warn("bots.release_saved_chat_read_failed", {
          botId: args.bot.id,
          instanceId: args.computer.id,
          chatId: row.chatId,
          error: errorText(error),
        });
        return { safe: false, reason: "saved_chat_read_failed" };
      }
    }
    if (!reachedStart || (row.lastSeq > 0 && totalParts === 0)) {
      return { safe: false, reason: "saved_chat_part_unreadable" };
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
  // named a session, require the full verbatim conversation (not merely a
  // welcome turn or truncated tail) to be present on the new home before
  // freeing the old computer.
  if (primaryChat && primaryChat.lastSeq > 0) {
    if (state.localEventCount === 0) {
      return { safe: false, reason: "conversation_not_on_new_home" };
    }
    if (state.fullImported !== true) {
      return { safe: false, reason: "full_transcript_not_imported" };
    }
  }
  if (!primaryChat && args.bot.status?.sessionId && state.fullImported !== true) {
    // Status claims a chat existed, yet the former computer has no saved row
    // and the new home has not proven a full import of that session: wait
    // rather than delete a computer whose chat was never saved.
    return { safe: false, reason: "cloud_chat_not_saved_yet" };
  }
  return { safe: true, reason: `${BRAND.NAME} proved the conversation is safe` };
}
