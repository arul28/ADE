import type {
  AgentChatEventEnvelope,
  AgentChatEventHistoryPage,
  AgentChatEventHistorySnapshot,
  AgentChatListScheduledWorkArgs,
  AgentChatModelCatalog,
  AgentChatScheduledWorkItem,
  AgentChatRespondToInputArgs,
  AgentChatSessionSummary,
} from "../../../shared/types";
import type { AgentChatFallbackChainView } from "../../../shared/chatFallbackChain";
import { BRAND } from "../../../shared/brand";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { isBotQueuedSend, type BotId, type BotMachineTarget, type BotsCallMethod } from "../../../shared/types/bots";
import type { MachineBoundAgentChatApi } from "../chat/agentChatApi";
import { CONSERVATIVE_ATTACHMENT_STAGING_MODE } from "../chat/chatAttachmentStaging";
import { boundChatRefusal, boundChatRefusals, type PartialAgentChatApi } from "../chat/boundAgentChatApi";
import { createChatEventDrain } from "../personalChats/personalAgentChatApi";
import { savedChatHistoryPage, savedChatSnapshot } from "../../state/cloudSavedChats";
import { noteBotSendQueued } from "../../state/botsStore";
import type { PersonalChatStreamEventsResult } from "../../../shared/types";
import type { CtoHomeBridge } from "../cto/ctoHomeBridge";

/**
 * `window.ade.agentChat`, re-pointed at one scout's never-ending chat on its
 * home (`window.ade.bots.call(req, target)`). The one place a scout's chat
 * calls are translated:
 *
 * - Every call names the scout's home (`target`), never the project tab's
 *   machine; the pin a pane passes is ignored. The home brain lands every
 *   `chat.*` call on the scout's own chat, whatever session id it carries.
 * - Live events come from the home's event buffer (`chat.streamEvents`)
 *   through the same drain the project-less Chats page uses, only while a
 *   pane listens and the window is visible.
 * - A DAEX Cloud home that rests is read from the account (its saved chat)
 *   and never called: reading never wakes it. A send goes through the
 *   account's queue (the desktop router answers `BotQueuedSend`) and shows as
 *   on its way. A cloud scout whose computer is not made yet gets its first
 *   message through this computer's brain (`chat.startScout`), which keeps
 *   it and starts the computer.
 */

export type BotChatHome = {
  /** Where calls go; null while nothing can be sent there yet. */
  target: BotMachineTarget | null;
  /** A DAEX Cloud home whose computer is not connected: read from the account. */
  resting: boolean;
  /** The cloud home's account machine key (its saved chat's address). */
  machineKey: string | null;
  /** The scout's chat id as its status row last said (the saved chat's id). */
  sessionId: string | null;
  /** While resting: the chat as the page names it (its model is the scout's brain), so the pane can send. */
  restingSummary?: AgentChatSessionSummary | null;
};

function where(): string {
  return `in a ${BRAND.BOT_NOUN}'s chat`;
}

export function createBotAgentChatApi(botId: BotId, home: BotChatHome): MachineBoundAgentChatApi {
  const call = async <T>(method: string, args?: unknown): Promise<T> => {
    const target = home.target;
    if (!target) throw new Error(`This ${BRAND.BOT_NOUN}'s ${BRAND.CLOUD_NAME} computer isn't made yet. Send it a message and it starts.`);
    return await window.ade.bots.call<T>({ botId, method: `chat.${method}` as BotsCallMethod, ...(args === undefined ? {} : { args }) }, target);
  };

  const savedRead = async (args: { before?: number | null } = {}) => {
    const savedChats = window.ade?.cloud?.savedChats;
    if (!savedChats || !home.machineKey || !home.sessionId) return null;
    return await savedChats.read({ machineKey: home.machineKey, chatId: home.sessionId, ...(args.before != null ? { before: args.before } : {}) });
  };

  const drain = createChatEventDrain((cursor) =>
    call<PersonalChatStreamEventsResult>("streamEvents", { cursor, limit: 200 }));

  const send = async (args: Record<string, unknown>): Promise<void> => {
    if (!home.target && home.resting) {
      // No computer yet: this computer's brain keeps the message and starts one.
      const text = typeof args.text === "string" ? args.text : "";
      await window.ade.bots.call({ botId, method: "chat.startScout", args: { text } }, { machineId: THIS_MACHINE_ID });
      noteBotSendQueued(botId);
      return;
    }
    const result = await call<unknown>("send", args);
    if (isBotQueuedSend(result)) noteBotSendQueued(botId);
  };

  const api = {
    ...boundChatRefusals(where()),
    list: async () => (home.resting
      ? (home.restingSummary ? [home.restingSummary] : [])
      : call<AgentChatSessionSummary[]>("list").then((rows) => (Array.isArray(rows) ? rows : []))),
    getSummary: async (_args: { sessionId: string }) => (home.resting ? home.restingSummary ?? null : call<AgentChatSessionSummary | null>("getSummary")),
    create: boundChatRefusal(`Starting another chat`, where()),
    send,
    steer: (args: Record<string, unknown>) => call("steer", args),
    cancelSteer: (args: unknown) => call<void>("cancelSteer", args),
    editSteer: (args: unknown) => call<void>("editSteer", args),
    moveSteer: (args: unknown) => call<void>("moveSteer", args),
    dispatchSteer: (args: unknown) => call("dispatchSteer", args),
    cancelDispatchedSteer: (args: unknown) => call("cancelDispatchedSteer", args),
    interrupt: (args: unknown) => call("interrupt", args),
    stopTask: (args: unknown) => call("stopTask", args),
    restoreCancelledQueue: (args: unknown) => call("restoreCancelledQueue", args),
    recoverTurn: (args: unknown) => call("recoverTurn", args),
    resolveUnprocessedMessage: (args: unknown) => call("resolveUnprocessedMessage", args),
    dismissPendingInput: (args: unknown) => call("dismissPendingInput", args),
    respondToInput: (args: AgentChatRespondToInputArgs) => args.planAction === "new_chat"
      ? boundChatRefusal("Implementing a plan in a new chat", where())()
      : call<void>("respondToInput", args),
    approve: (args: unknown) => call<void>("approve", args),
    updateSession: (args: unknown) => call("updateSession", args),
    archive: boundChatRefusal("Archiving", where()),
    unarchive: boundChatRefusal("Unarchiving", where()),
    delete: boundChatRefusal(`Deleting a ${BRAND.BOT_NOUN}'s chat (delete the ${BRAND.BOT_NOUN} in its settings)`, where()),
    listScheduledWork: (args?: AgentChatListScheduledWorkArgs) =>
      call<AgentChatScheduledWorkItem[]>("listScheduledWork", { includeTerminal: args?.includeTerminal === true }),
    setScheduledWorkItemPaused: (args: unknown) => call("setScheduledWorkItemPaused", args),
    runScheduledWorkNow: (args: unknown) => call("runScheduledWorkNow", args),
    cancelScheduledWork: (args: unknown) => call("cancelScheduledWork", args),
    setScheduledWorkPaused: (args: unknown) => call("setScheduledWorkPaused", args),
    // Model reads go to a live home only: a call to a resting cloud home wakes it.
    getFallbackChain: (args: { sessionId: string }) => (home.resting
      ? Promise.resolve<AgentChatFallbackChainView>({
          sessionId: args.sessionId,
          provider: home.restingSummary?.provider ?? "claude",
          modelId: home.restingSummary?.modelId ?? null,
          fallbackChain: null,
          fallbackChainState: null,
          supported: false,
          unsupportedReason: "Backup models show once it wakes.",
          canFallFromCurrent: false,
          notes: [],
        })
      : call<AgentChatFallbackChainView>("getFallbackChain", args)),
    models: (args: unknown) => (home.resting ? Promise.resolve([]) : call("models", args)),
    modelCatalog: (args?: unknown) => (home.resting
      ? Promise.resolve<AgentChatModelCatalog>({ groups: [], fetchedAt: new Date(0).toISOString(), stale: true })
      : call<AgentChatModelCatalog>("modelCatalog", args)),
    slashCommands: (args: { sessionId?: string; provider?: string | null }) =>
      (home.resting
        ? Promise.resolve([])
        : call("slashCommands", args.provider ? { provider: args.provider } : {}).then((rows) => (Array.isArray(rows) ? rows : []))),
    getEventHistory: async (args: { sessionId: string; maxEvents?: number; maxBytes?: number }): Promise<AgentChatEventHistorySnapshot> => {
      if (home.resting) {
        const page = await savedRead();
        return page
          ? savedChatSnapshot(page, args.sessionId)
          : { sessionId: args.sessionId, events: [], truncated: false, sessionFound: true, hasOlderHistory: false, tailStartOffset: 0 } as AgentChatEventHistorySnapshot;
      }
      return await call<AgentChatEventHistorySnapshot>("getEventHistory", args);
    },
    getEventHistoryPage: async (args: { sessionId: string; beforeOffset: number }): Promise<AgentChatEventHistoryPage> => {
      if (home.resting) {
        const page = await savedRead({ before: args.beforeOffset || null });
        return page
          ? savedChatHistoryPage(page, args.sessionId)
          : { sessionId: args.sessionId, events: [], startOffset: 0, hasMore: false, sessionFound: true } as AgentChatEventHistoryPage;
      }
      return await call<AgentChatEventHistoryPage>("getEventHistoryPage", args);
    },
    getAttachmentStagingMode: async () => CONSERVATIVE_ATTACHMENT_STAGING_MODE,
    saveTempAttachment: (args: { data: string; filename: string }) =>
      call<{ path: string }>("saveTempAttachment", { base64: args.data, filename: args.filename }),
    getImageDataUrl: (path: string) => call<{ dataUrl: string }>("getImageDataUrl", { path }),
    // A resting cloud home is never read live: its stream would wake it.
    onEvent: (listener: (event: AgentChatEventEnvelope) => void) => (home.resting || !home.target ? () => undefined : drain.subscribe(listener)),
  } satisfies PartialAgentChatApi;
  return api as PartialAgentChatApi as unknown as MachineBoundAgentChatApi;
}

/** The chats a scout started (its Activity), from its home. Never called while a cloud home rests. */
export async function listBotChildren(botId: BotId, target: BotMachineTarget): Promise<AgentChatSessionSummary[]> {
  const rows = await window.ade.bots.call<AgentChatSessionSummary[]>({ botId, method: "chat.listChildren", args: {} }, target);
  return Array.isArray(rows) ? rows : [];
}

/**
 * The CTO components' home bridge for a scout (`cto/ctoHomeBridge.tsx`):
 * memory, skills, routines and live state, all through `bots.call` to the
 * scout's home. Its chat events ride the pane's own drain (`agentChat`), so a
 * scout page polls its home once, however many parts of the page listen.
 * Built only while the home is live: a resting cloud home is read from the
 * account instead, and an own computer that is off is not called.
 */
export function createBotCtoBridge(
  botId: BotId,
  target: BotMachineTarget,
  agentChat: MachineBoundAgentChatApi,
  key: string,
): CtoHomeBridge {
  const call = <T>(method: BotsCallMethod, args?: unknown): Promise<T> =>
    window.ade.bots.call<T>({ botId, method, ...(args === undefined ? {} : { args }) }, target);
  return {
    key: `bot:${botId}:${key}`,
    getMemory: () => call("getMemory"),
    updateNotes: (args) => call("updateNotes", args),
    updateOpenWork: (args) => call("updateOpenWork", args),
    recallArchivedNote: (args) => call("recallArchivedNote", args),
    searchMemoryArchive: (args) => call("searchMemoryArchive", args),
    getSkill: (args) => call("getSkill", args),
    writeSkill: (args) => call("writeSkill", args),
    deleteSkill: (args) => call("deleteSkill", args),
    undoLearned: (args) => call("undoLearned", args),
    previewSystemPrompt: () => call("previewSystemPrompt"),
    refreshContext: () => call("refreshContext"),
    getSummary: (args) => agentChat.getSummary(args, null as never),
    listScheduledWork: (args) => agentChat.listScheduledWork(args, null as never),
    setScheduledWorkItemPaused: (args) => agentChat.setScheduledWorkItemPaused(args, null as never),
    runScheduledWorkNow: (args) => agentChat.runScheduledWorkNow(args, null as never),
    cancelScheduledWork: (args) => agentChat.cancelScheduledWork(args, null as never),
    setScheduledWorkPaused: (args) => agentChat.setScheduledWorkPaused(args, null as never),
    onEvent: (listener) => agentChat.onEvent(listener),
  };
}
