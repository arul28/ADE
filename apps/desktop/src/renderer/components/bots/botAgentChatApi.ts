import type {
  AgentChatEventEnvelope,
  OpenProjectBinding,
  AgentChatEventHistoryPage,
  AgentChatEventHistorySnapshot,
  AgentChatListScheduledWorkArgs,
  AgentChatModelCatalog,
  AgentChatReactToMessageArgs,
  AgentChatReactToMessageResult,
  AgentChatScheduledWorkItem,
  AgentChatRespondToInputArgs,
  AgentChatSession,
  AgentChatSessionSummary,
} from "../../../shared/types";
import type { AgentChatFallbackChainView } from "../../../shared/chatFallbackChain";
import { BRAND } from "../../../shared/brand";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { BOT_ASK_MAX_TEXT_CHARS, isBotQueuedSend, type BotChatPushPayload, type BotId, type BotMachineTarget, type BotsCallMethod } from "../../../shared/types/bots";
import type { MachineBoundAgentChatApi } from "../chat/agentChatApi";
import { CONSERVATIVE_ATTACHMENT_STAGING_MODE } from "../chat/chatAttachmentStaging";
import { boundChatRefusal, boundChatRefusals, type PartialAgentChatApi } from "../chat/boundAgentChatApi";
import { personalEnvelopeFromPayload } from "../personalChats/personalAgentChatApi";
import { savedChatHistoryPage, savedChatSnapshot } from "../../state/cloudSavedChats";
import { botsSnapshot, forgetBotSendQueued, isBotSendQueued, noteBotSendQueued, subscribeBots } from "../../state/botsStore";
import { noteAdeCloudQueuedSend, refreshAdeCloudChatQueue, rememberAdeCloudChatAddress } from "../../state/adeCloudChatQueue";
import { newClientSendId, queuedMessageOpen } from "../../../shared/adeCloud/chatQueue";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import { isWebClientMode } from "../../lib/webClientMode";
import { parseCtoCopyTailEnvelopes } from "../../../shared/ctoTailParser";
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
 * - Live events: a project's CTO scout's chat lives in that project's
 *   runtime on its home, so they come from that runtime's own pushed chat
 *   stream (`agentChat.onEvent` with the home's project pin). A scout in its
 *   home's scouts space gets its chat's events pushed from its home
 *   (`window.ade.bots.onChatEvent`, the home's `bots.subscribeChatEvents`);
 *   a push that drops is tried again and reads only the events it missed.
 *   Only a home whose DAEX is older than that push, and the hosted web
 *   client, have its event buffer (`chat.streamEvents`) read instead, backed
 *   off: at most every 2 s, only while it works or worked in the last 30 s,
 *   woken by its `status` event, a send from here, or the window showing again.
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
  /**
   * The home's binding for the scout's project when its chat runs in that
   * project's runtime there (a project's CTO scout): live events come from
   * that runtime's pushed chat stream instead of a read of the home.
   */
  projectPin?: OpenProjectBinding | null;
  /** The home's answer that opens the chat, while it is out: the page shows the chat meanwhile, and a send waits for it. */
  opening?: () => Promise<void> | null;
};

/** No read of a scout's event buffer comes sooner than this after the last. */
const BOT_EVENT_READ_GAP_MS = 2_000;
/** Reads go on this long after the last sign of a turn (an event, a send, `working`). */
const BOT_EVENT_ACTIVE_WINDOW_MS = 30_000;

/**
 * The fallback reader of a scout's event buffer (`chat.streamEvents`) for a
 * scout with no pushed chat stream: one reader for every subscriber, reading
 * only while a pane listens, the window shows, and a turn runs or ran in the
 * last 30 s (the scout's `status` says it works, or an event or a send was
 * seen), never sooner than 2 s after the last read. Idle, it reads nothing
 * until the scout's `status` says it started working or a send goes from here.
 */
function createBotEventDrain(
  botId: BotId,
  streamEvents: (cursor: number) => Promise<PersonalChatStreamEventsResult>,
): { subscribe: (listener: (event: AgentChatEventEnvelope) => void) => () => void; noteActive: () => void } {
  const listeners = new Set<(event: AgentChatEventEnvelope) => void>();
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let lastReadAt = 0;
  let lastActiveAt = 0;
  let working = false;
  let stopStatus: (() => void) | null = null;
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  const statusWorking = () => botsSnapshot().byId.get(botId)?.status?.working === true;
  const active = () => working || Date.now() - lastActiveAt < BOT_EVENT_ACTIVE_WINDOW_MS;
  const schedule = () => {
    if (timer != null || reading || !listeners.size || hidden() || !active()) return;
    const wait = Math.max(0, lastReadAt + BOT_EVENT_READ_GAP_MS - Date.now());
    timer = setTimeout(() => void read(), wait);
  };
  const read = async () => {
    timer = null;
    if (reading || !listeners.size || hidden()) return;
    // A timer may fire a hair early: never read sooner than the gap.
    const early = lastReadAt + BOT_EVENT_READ_GAP_MS - Date.now();
    if (lastReadAt && early > 0) {
      timer = setTimeout(() => void read(), early);
      return;
    }
    reading = true;
    lastReadAt = Date.now();
    try {
      const result = await streamEvents(cursor);
      cursor = result.nextCursor ?? cursor;
      const events = result.events ?? [];
      if (events.length) lastActiveAt = Date.now();
      for (const entry of events) {
        const envelope = personalEnvelopeFromPayload((entry.payload ?? {}) as Record<string, unknown>);
        if (!envelope) continue;
        for (const listener of [...listeners]) {
          try { listener(envelope); } catch { /* a listener's failure is its own */ }
        }
      }
    } catch {
      // Transient: the next read retries while the turn is active. The pane's own recovery re-reads history.
    } finally {
      reading = false;
      schedule();
    }
  };
  const onVisibility = () => {
    // Showing again: catch up once from where it stopped, then go on only if active.
    if (!hidden() && listeners.size && timer == null && !reading) {
      timer = setTimeout(() => void read(), Math.max(0, lastReadAt + BOT_EVENT_READ_GAP_MS - Date.now()));
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        working = statusWorking();
        // The scout's status rides the scouts stream (no poll): "started working" wakes the reader.
        stopStatus = subscribeBots(() => {
          const next = statusWorking();
          if (next === working) return;
          working = next;
          lastActiveAt = Date.now();
          schedule();
        });
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
        // One catch-up read on open; more only while a turn is active.
        if (timer == null && !reading) void read();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        stopStatus?.();
        stopStatus = null;
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
        if (timer != null) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },
    noteActive() {
      lastActiveAt = Date.now();
      schedule();
    },
  };
}

/** A push that is not live is tried again after this, doubling up to the cap. */
const BOT_PUSH_RETRY_FIRST_MS = 2_000;
const BOT_PUSH_RETRY_MAX_MS = 30_000;
/** Pages of the scout's buffer a push reads at most to catch up when it goes live. */
const BOT_PUSH_CATCH_UP_PAGES = 5;

/**
 * One push of the scout's chat events from its home for every listener on the
 * page (`window.ade.bots.onChatEvent`).
 *
 * - The backed-off buffer read (`drain`) runs only where there is no push to
 *   have: a home whose DAEX is older than the push (`older_home`), or the
 *   hosted web client (no `onChatEvent`).
 * - A push that ends (the connection dropped) or cannot start now (the home is
 *   off, a call failed) is tried again, from 2 s doubling to 30 s.
 * - Each time it goes live it reads the scout's buffer past its last cursor
 *   (`chat.streamEvents`, a few pages at most; the whole buffer on a first
 *   open or after the home restarted, as the buffer read did) before it
 *   passes on the events held meanwhile, in order and once.
 */
function createBotChatPush(
  botId: BotId,
  target: () => BotMachineTarget | null,
  drain: { subscribe: (listener: (event: AgentChatEventEnvelope) => void) => () => void },
  streamEvents: (cursor: number) => Promise<PersonalChatStreamEventsResult>,
): { subscribe: (listener: (event: AgentChatEventEnvelope) => void) => () => void } {
  const listeners = new Set<(event: AgentChatEventEnvelope) => void>();
  let stopPush: (() => void) | null = null;
  let stopDrain: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = BOT_PUSH_RETRY_FIRST_MS;
  // Where this page is in the home's buffer: null until the first push's mark.
  let cursor: number | null = null;
  let epoch: string | null = null;
  // Going live: pushed events wait here while the buffer past the cursor is read.
  let held: BotChatPushPayload[] | null = null;
  // Bumped on every start and stop: a late answer of an old push does nothing.
  let generation = 0;

  const fanout = (envelope: AgentChatEventEnvelope) => {
    for (const listener of [...listeners]) {
      try { listener(envelope); } catch { /* a listener's failure is its own */ }
    }
  };
  const deliver = (next: number, envelope: Record<string, unknown> | null) => {
    if (cursor != null && next <= cursor) return;
    cursor = next;
    const parsed = envelope ? personalEnvelopeFromPayload(envelope) : null;
    if (parsed) fanout(parsed);
  };
  const take = (payload: BotChatPushPayload) => {
    if (held) {
      held.push(payload);
      return;
    }
    if (typeof payload.cursor !== "number") return;
    if (payload.epoch !== epoch) {
      // The first mark, or a home that restarted: start from here.
      epoch = payload.epoch;
      cursor = null;
    }
    deliver(payload.cursor, payload.envelope);
  };
  const catchUp = async (run: number) => {
    // The stream's mark comes first: its epoch says which buffer the cursor is in.
    const mark = held?.[0];
    if (mark && typeof mark.cursor === "number") {
      if (mark.epoch !== epoch) {
        // A first open, or a home that restarted: everything in its buffer is new here.
        epoch = mark.epoch;
        cursor = null;
      }
      try {
        let at = cursor ?? 0;
        for (let page = 0; page < BOT_PUSH_CATCH_UP_PAGES; page += 1) {
          const result = await streamEvents(at);
          if (run !== generation) return;
          if (result.eventEpoch && result.eventEpoch !== epoch) break;
          for (const entry of result.events ?? []) deliver(entry.id, (entry.payload ?? null) as Record<string, unknown> | null);
          at = Math.max(at, result.nextCursor ?? at);
          if (!result.hasMore) break;
        }
      } catch {
        // The gap stays unread; the pane's own history read covers it.
      }
      if (run !== generation) return;
    }
    const queued = held ?? [];
    held = null;
    for (const payload of queued) take(payload);
  };
  const startDrain = () => {
    if (!stopDrain && listeners.size) stopDrain = drain.subscribe(fanout);
  };
  const retryLater = () => {
    if (retryTimer != null || !listeners.size) return;
    const wait = retryMs;
    retryMs = Math.min(retryMs * 2, BOT_PUSH_RETRY_MAX_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (listeners.size && !stopPush && !stopDrain) start();
    }, wait);
  };
  const start = () => {
    const onChatEvent = window.ade.bots.onChatEvent;
    if (!onChatEvent) {
      // The hosted web client has no push.
      startDrain();
      return;
    }
    const home = target();
    if (!home) return;
    const run = ++generation;
    stopPush = onChatEvent(botId, home, (payload) => {
      if (run === generation) take(payload);
    }, (state, reason) => {
      if (run !== generation) return;
      if (state === "live") {
        retryMs = BOT_PUSH_RETRY_FIRST_MS;
        // Read what the buffer holds past this page's cursor (all of it on a
        // first open, as the buffer read did) before the events that wait.
        // The mark and anything since are flushed to `held` right after this.
        held = [];
        queueMicrotask(() => void catchUp(run));
        return;
      }
      stopPush = null;
      held = null;
      if (state === "unsupported" && reason === "older_home") startDrain();
      else retryLater();
    });
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        generation += 1;
        stopPush?.();
        stopPush = null;
        stopDrain?.();
        stopDrain = null;
        if (retryTimer != null) clearTimeout(retryTimer);
        retryTimer = null;
        retryMs = BOT_PUSH_RETRY_FIRST_MS;
        // A page opened again reads its history itself: nothing to catch up from here.
        cursor = null;
        epoch = null;
        held = null;
      };
    },
  };
}

/** How long a message the account's queue delivered still shows (the queue's own row hold) while the saved copy may lack it. */
const HELD_DELIVERED_SHOW_MS = 10 * 60_000;

/**
 * The first messages this window showed as it sent them, by scout (the words
 * the brain keeps, and the bubble shown). A history read gives that same
 * bubble back for the brain's kept copy (its time and send id), so the pane
 * merges them into one message instead of showing it twice.
 */
const shownHeldStarts = new Map<BotId, Array<{ text: string; at: number; envelope: AgentChatEventEnvelope }>>();
/** Hosted web client (no local computer): start messages held in memory + tab-scoped sessionStorage while the scout's cloud computer boots. */
type WebPendingStartEntry = { text: string; at: string; clientSendId: string; paneSessionId: string; envelope: AgentChatEventEnvelope };
const webPendingStarts = new Map<BotId, WebPendingStartEntry[]>();
const WEB_PENDING_STORAGE_KEY = "daex.webPendingBotStarts.v1";
const WEB_PENDING_MAX_AGE_MS = 60 * 60_000;

function persistWebPendingStarts(): void {
  if (!isWebClientMode() || typeof window === "undefined") return;
  try {
    if (webPendingStarts.size === 0) {
      window.sessionStorage.removeItem(WEB_PENDING_STORAGE_KEY);
      return;
    }
    const payload: Record<string, Array<{ text: string; at: string; clientSendId: string; paneSessionId: string }>> = {};
    for (const [botId, entries] of webPendingStarts.entries()) {
      if (!entries.length) continue;
      payload[botId] = entries.map(({ text, at, clientSendId, paneSessionId }) => ({ text, at, clientSendId, paneSessionId }));
    }
    window.sessionStorage.setItem(WEB_PENDING_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Private browsing or quota full: keep in-memory map cleanly.
  }
}

function hydrateWebPendingStarts(): void {
  if (!isWebClientMode() || typeof window === "undefined") return;
  try {
    const raw = window.sessionStorage.getItem(WEB_PENDING_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return;
    const cutoff = Date.now() - WEB_PENDING_MAX_AGE_MS;
    let hydratedAny = false;
    for (const [botId, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const entries: WebPendingStartEntry[] = [];
      for (const item of value) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const text = typeof rec.text === "string" ? rec.text : "";
        const at = typeof rec.at === "string" ? rec.at : "";
        const clientSendId = typeof rec.clientSendId === "string" ? rec.clientSendId : "";
        const paneSessionId = typeof rec.paneSessionId === "string" ? rec.paneSessionId : `bot-resting:${botId}`;
        const parsedAt = Date.parse(at);
        if (!text || !clientSendId || !Number.isFinite(parsedAt) || parsedAt < cutoff) continue;
        entries.push({ text, at, clientSendId, paneSessionId, envelope: heldEnvelope(paneSessionId, text, at, clientSendId) });
      }
      if (entries.length) {
        webPendingStarts.set(botId as BotId, entries);
        noteBotSendQueued(botId as BotId);
        hydratedAny = true;
      }
    }
    if (hydratedAny) ensureWebPendingFlushListener();
  } catch {
    // Ignore unreadable sessionStorage state.
  }
}
function makeLaunchId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`;
}

/** Active cloud launch id per scout (both desktop & web) so the UI shows live stage progress. */
const activeBotLaunches = new Map<BotId, string>();
/** Incremented on explicit cancel/reset so overlapping web sends whose server launchId differs are never dropped as cancelled. */
const botLaunchCancelGeneration = new Map<BotId, number>();
const launchListeners = new Set<(botId: BotId) => void>();

export function getBotActiveLaunchId(botId: BotId): string | null {
  return activeBotLaunches.get(botId) ?? null;
}

export function noteBotActiveLaunchId(botId: BotId, launchId: string | null): void {
  const prev = activeBotLaunches.get(botId) ?? null;
  if (prev === launchId) return;
  if (launchId) activeBotLaunches.set(botId, launchId);
  else activeBotLaunches.delete(botId);
  for (const listener of [...launchListeners]) {
    try { listener(botId); } catch { /* ignore */ }
  }
}

export function subscribeBotActiveLaunch(listener: (botId: BotId) => void): () => void {
  launchListeners.add(listener);
  return () => { launchListeners.delete(listener); };
}

let webPendingHydrated = false;
function ensureWebPendingHydrated(): void {
  if (webPendingHydrated) return;
  webPendingHydrated = true;
  hydrateWebPendingStarts();
}

/** Drops in-memory and sessionStorage pending start bubbles and active launch tracking for one scout (e.g. after Cancel). */
export function clearBotPendingStarts(botId: BotId): void {
  ensureWebPendingHydrated();
  botLaunchCancelGeneration.set(botId, (botLaunchCancelGeneration.get(botId) ?? 0) + 1);
  shownHeldStarts.delete(botId);
  webPendingStarts.delete(botId);
  persistWebPendingStarts();
  noteBotActiveLaunchId(botId, null);
}

/** Cancels both disk-persisted deferred starts on this computer's brain and local pending state. */
export async function cancelBotPendingStarts(botId: BotId): Promise<void> {
  if (!isWebClientMode() && window.ade?.bots?.call) {
    await window.ade.bots.call({ botId, method: "chat.cancelStart" }, { machineId: THIS_MACHINE_ID });
  }
  clearBotPendingStarts(botId);
}

let webFlushAttached = false;
const webFlushingBots = new Set<BotId>();
/** Count of in-flight web `botLaunchStart` sends per scout so history reads never clear "On its way" prematurely. */
const inFlightWebLaunchSends = new Map<BotId, number>();

async function flushWebPendingStartsFor(botId: BotId): Promise<void> {
  ensureWebPendingHydrated();
  if (webFlushingBots.has(botId)) return;
  const queued = webPendingStarts.get(botId);
  if (!queued?.length) return;
  webFlushingBots.add(botId);
  try {
    while (true) {
      const current = webPendingStarts.get(botId);
      const next = current?.[0];
      if (!next) break;
      // Re-read the scout's current home & session on every iteration so a
      // mid-flush move never sends a queued message to its former computer.
      const snap = botsSnapshot();
      const bot = snap.byId.get(botId);
      if (!bot) {
        if (snap.load === "ready") {
          webPendingStarts.delete(botId);
          persistWebPendingStarts();
        }
        break;
      }
      const home = bot.home;
      const machineKey = home?.kind === "cloud" ? home.machineKey : null;
      const sessionId = bot.status?.sessionId ?? null;
      if (!machineKey || !sessionId) break;
      try {
        await window.ade.bots.call(
          { botId, method: "chat.send", args: { sessionId, text: next.text, clientSendId: next.clientSendId } },
          { machineId: machineKey },
        );
        const remaining = (webPendingStarts.get(botId) ?? []).filter((entry) => entry.clientSendId !== next.clientSendId);
        if (remaining.length) webPendingStarts.set(botId, remaining);
        else webPendingStarts.delete(botId);
        persistWebPendingStarts();
      } catch {
        // Keep in queue and try again on the next bots registry update.
        break;
      }
    }
  } finally {
    webFlushingBots.delete(botId);
  }
}

function ensureWebPendingFlushListener(): void {
  if (webFlushAttached) return;
  webFlushAttached = true;
  subscribeBots(() => {
    for (const botId of [...webPendingStarts.keys()]) {
      void flushWebPendingStartsFor(botId);
    }
  });
}

// The person's words: a sign-out or another account drops them.
registerAccountOwnedCache("botShownHeldStarts", () => {
  for (const botId of [...activeBotLaunches.keys(), ...webPendingStarts.keys(), ...shownHeldStarts.keys()]) {
    botLaunchCancelGeneration.set(botId, (botLaunchCancelGeneration.get(botId) ?? 0) + 1);
  }
  shownHeldStarts.clear();
  webPendingStarts.clear();
  inFlightWebLaunchSends.clear();
  persistWebPendingStarts();
  activeBotLaunches.clear();
});
/** A shown bubble whose message the brain no longer keeps is dropped after this (a read during its send sees nothing kept yet). */
const SHOWN_HELD_START_KEEP_MS = 60_000;

/**
 * A message kept for a resting scout: its queued bubble ("On its way"), or
 * (`queued: false`) a plain sent bubble for one its computer already took.
 */
function heldEnvelope(sessionId: string, text: string, timestamp: string, clientSendId: string | null, queued = true): AgentChatEventEnvelope {
  return {
    sessionId,
    timestamp,
    event: {
      type: "user_message",
      text,
      ...(queued ? { deliveryState: "queued" } : {}),
      ...(clientSendId ? { clientSendId } : {}),
    },
  } as AgentChatEventEnvelope;
}

/**
 * Whether the saved chat already has this held message: the same send id, or
 * the same words sent at or after it was kept (an earlier line with the same
 * words is another message).
 */
function savedChatHas(events: readonly AgentChatEventEnvelope[], held: AgentChatEventEnvelope): boolean {
  if (held.event.type !== "user_message") return true;
  const { text, clientSendId } = held.event;
  const heldAt = Date.parse(held.timestamp);
  return events.some((envelope) => {
    if (envelope.event.type !== "user_message") return false;
    if (clientSendId && envelope.event.clientSendId === clientSendId) return true;
    if (envelope.event.text !== text) return false;
    const at = Date.parse(envelope.timestamp);
    return !Number.isFinite(heldAt) || !Number.isFinite(at) || at >= heldAt;
  });
}

function where(): string {
  return `in a ${BRAND.BOT_NOUN}'s chat`;
}

export function createBotAgentChatApi(botId: BotId, home: BotChatHome): MachineBoundAgentChatApi {
  if (isWebClientMode()) {
    // Hydrate and flush any tab-stored pending start messages even if a reload
    // opens directly onto a now-live cloud scout.
    ensureWebPendingHydrated();
    if (webPendingStarts.get(botId)?.length) {
      ensureWebPendingFlushListener();
      void flushWebPendingStartsFor(botId);
    }
  }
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

  const drain = createBotEventDrain(botId, (cursor) =>
    call<PersonalChatStreamEventsResult>("streamEvents", { cursor, limit: 200 }));
  const chatPush = createBotChatPush(botId, () => home.target, drain, (cursor) =>
    call<PersonalChatStreamEventsResult>("streamEvents", { cursor, limit: 200 }));
  // A project's CTO scout: one subscription to its project runtime's pushed
  // chat stream on the home, shared by every listener on the page.
  const pushListeners = new Set<(event: AgentChatEventEnvelope) => void>();
  let stopPush: (() => void) | null = null;
  const subscribePushed = (pin: OpenProjectBinding, listener: (event: AgentChatEventEnvelope) => void) => {
    pushListeners.add(listener);
    if (!stopPush) {
      stopPush = window.ade.agentChat.onEvent((envelope: AgentChatEventEnvelope) => {
        for (const each of [...pushListeners]) {
          try { each(envelope); } catch { /* a listener's failure is its own */ }
        }
      }, pin);
    }
    return () => {
      pushListeners.delete(listener);
      if (pushListeners.size || !stopPush) return;
      stopPush();
      stopPush = null;
    };
  };
  // A call that starts or moves a turn: the fallback reader reads while it runs.
  const acting = <A, R>(fn: (args: A) => Promise<R>) => async (args: A): Promise<R> => {
    try {
      return await fn(args);
    } finally {
      drain.noteActive();
    }
  };

  // Sends the account's queue took, by chat: the pane asks once per send
  // (`consumeQueuedByAccount`) so it starts no turn and keeps the composer free.
  const queuedByAccount = new Set<string>();
  // While resting, the first message of a scout whose computer is not made
  // yet shows as a waiting bubble from here (no queue row names it).
  const restingListeners = new Set<(event: AgentChatEventEnvelope) => void>();

  /**
   * The first messages this computer's brain still keeps for the scout
   * (`chat.heldStart`, from its kept asks on disk), as queued bubbles. Read
   * with the history, so the bubble is there again after the page reopens.
   * Only while resting: a live home's chat has them.
   */
  /** `waiting`: the account's queue still holds a message for the chat (its rows are the pane's own). */
  const readHeld = async (sessionId: string): Promise<{ envelopes: AgentChatEventEnvelope[]; waiting: boolean }> => {
    if (!home.resting) return { envelopes: [], waiting: false };
    if (isWebClientMode()) {
      ensureWebPendingHydrated();
      const webQueued = webPendingStarts.get(botId) ?? [];
      if (webQueued.length) {
        return { envelopes: webQueued.map((entry) => ({ ...entry.envelope, sessionId })), waiting: true };
      }
      return await readAccountQueue(sessionId);
    }
    let held: AgentChatEventEnvelope[] = [];
    try {
      const answer = await window.ade.bots.call<{ held?: Array<{ text?: unknown; at?: unknown }> }>(
        { botId, method: "chat.heldStart" },
        { machineId: THIS_MACHINE_ID },
      );
      const shown = [...(shownHeldStarts.get(botId) ?? [])];
      held = (Array.isArray(answer?.held) ? answer.held : [])
        .filter((entry): entry is { text: string; at: string } => typeof entry?.text === "string" && typeof entry.at === "string")
        .map((entry) => {
          // The bubble this window showed when it sent these words: the same one again.
          const index = shown.findIndex((each) => each.text === entry.text);
          // Its send id keeps it one bubble with the one on screen; its words and time
          // are the kept copy's, so the saved line that later carries it replaces it.
          if (index >= 0) {
            const { envelope } = shown.splice(index, 1)[0]!;
            return { ...envelope, sessionId, timestamp: entry.at, event: { ...envelope.event, text: entry.text } } as AgentChatEventEnvelope;
          }
          // Otherwise display only, so no send id: an id here would read as delivered
          // to the pane and hide the queue row the same message gets once it is handed on.
          return heldEnvelope(sessionId, entry.text, entry.at, null);
        });
      if (!held.length) {
        const fresh = (shownHeldStarts.get(botId) ?? []).filter((each) => Date.now() - each.at < SHOWN_HELD_START_KEEP_MS);
        if (fresh.length) shownHeldStarts.set(botId, fresh);
        else shownHeldStarts.delete(botId);
      }
    } catch {
      // An older brain, or none (the hosted web client): the account's queue below, if anything.
    }
    if (held.length) return { envelopes: held, waiting: false };
    // Handed on already: the account's queue keeps it for the scout's chat until its computer takes it.
    return await readAccountQueue(sessionId);
  };
  /**
   * The account's queue for the scout's chat: one chat on one computer (its
   * machine key and chat id), read only; it wakes nothing. Waiting messages
   * are the pane's own queue rows (`useAdeCloudChatQueue`, with Cancel and
   * failures): this names the chat's address for it and reads it, so they
   * show on a reopen. Only delivered ones (its computer took them, the saved
   * copy may not have them yet) come back here, as sent bubbles.
   */
  const readAccountQueue = async (sessionId: string): Promise<{ envelopes: AgentChatEventEnvelope[]; waiting: boolean }> => {
    const read = window.ade?.adeCloud?.chatMessages;
    if (!read || !home.machineKey || !home.sessionId) return { envelopes: [], waiting: false };
    rememberAdeCloudChatAddress(home.sessionId, home.machineKey);
    try {
      const messages = await read({ machineKey: home.machineKey, chatId: home.sessionId });
      void refreshAdeCloudChatQueue(home.machineKey, home.sessionId);
      const rows = messages ?? [];
      const envelopes = rows
        .filter((message) => message.state === "delivered" && Date.now() - message.updatedAt < HELD_DELIVERED_SHOW_MS)
        .sort((left, right) => left.seq - right.seq)
        .map((message) => heldEnvelope(sessionId, message.text, new Date(message.createdAt).toISOString(), message.messageId, false));
      return { envelopes, waiting: rows.some(queuedMessageOpen) };
    } catch {
      // Not readable now (offline, an older server): the next open reads again.
      return { envelopes: [], waiting: false };
    }
  };
  const withHeld = async <T extends { events: AgentChatEventEnvelope[] }>(sessionId: string, read: T): Promise<T> => {
    const { envelopes, waiting } = await readHeld(sessionId);
    const fresh = envelopes.filter((envelope) => !savedChatHas(read.events, envelope));
    // The header says it too (after a restart of this window as well), only
    // for a message still waiting: a taken one would hold "On its way" past its reply.
    // `waiting`: the account's queue still holds one; a brain-held bubble counts while the saved chat lacks it.
    const stillWaiting = waiting
      || (inFlightWebLaunchSends.get(botId) ?? 0) > 0
      || fresh.some((envelope) => envelope.event.type === "user_message" && envelope.event.deliveryState === "queued");
    if (stillWaiting) noteBotSendQueued(botId);
    else forgetBotSendQueued(botId);
    return fresh.length ? { ...read, events: [...read.events, ...fresh] } : read;
  };

  const hasFiles = (args: Record<string, unknown>): boolean =>
    (Array.isArray(args.attachments) && args.attachments.length > 0)
    || (Array.isArray(args.contextAttachments) && args.contextAttachments.length > 0);

  const send = async (args: Record<string, unknown>): Promise<void> => {
    const paneSessionId = typeof args.sessionId === "string" ? args.sessionId : "";
    const text = typeof args.text === "string" ? args.text : "";
    if (home.resting && (!home.target || !home.sessionId || !home.machineKey)) {
      // No computer (or no chat) yet: this computer's brain keeps the message
      // and starts one. Only words go: files wait until it is up.
      if (hasFiles(args)) throw new Error(`Send the words first; files can go once its ${BRAND.CLOUD_NAME} computer is up.`);
      // "On its way" from the moment it goes: the brain's answer waits on the
      // account's launch start, and nothing runs here meanwhile.
      const wasQueued = isBotSendQueued(botId);
      noteBotSendQueued(botId);
      const clientSendId = typeof args.clientSendId === "string" && args.clientSendId.trim()
        ? args.clientSendId.trim()
        : newClientSendId();
      const envelope = heldEnvelope(
        paneSessionId,
        typeof args.displayText === "string" && args.displayText ? args.displayText : text,
        new Date().toISOString(),
        clientSendId,
      );
      const trimmedText = text.trim().slice(0, BOT_ASK_MAX_TEXT_CHARS);
      if (isWebClientMode()) {
        // Hosted web client (no local computer): launch the scout's DAEX Cloud
        // computer directly via the account server and hold the message(s) in
        // memory until the computer joins and writes its home & chat id.
        const accountCall = window.ade?.adeCloud?.accountCall;
        if (!accountCall) {
          if (!wasQueued) forgetBotSendQueued(botId);
          throw new Error(`This window can't start ${BRAND.CLOUD_NAME} computers yet.`);
        }
        const bot = botsSnapshot().byId.get(botId);
        const startOneLaunch = async (id: string) => await accountCall({
          call: "botLaunchStart",
          launchId: id,
          botId,
          name: bot?.name || BRAND.BOT_NOUN,
          projectOrigin: bot?.project?.origin ?? null,
        });
        const cachedLaunchId = getBotActiveLaunchId(botId);
        let launchId = cachedLaunchId ?? makeLaunchId();
        const cancelGen = botLaunchCancelGeneration.get(botId) ?? 0;
        // Publish launchId BEFORE awaiting `botLaunchStart` (which blocks during
        // VM provisioning) so BotCloudLaunchStrip immediately shows Cancel & polls stages.
        noteBotActiveLaunchId(botId, launchId);
        inFlightWebLaunchSends.set(botId, (inFlightWebLaunchSends.get(botId) ?? 0) + 1);
        let answer;
        try {
          answer = await startOneLaunch(launchId);
          // If cancelled while `botLaunchStart` was in flight, drop silently.
          if ((botLaunchCancelGeneration.get(botId) ?? 0) !== cancelGen) return;
          // If a cached launch ID already failed or was cancelled, clear it and
          // start a fresh launch instead of treating the terminal record as active.
          if (answer.ok && (answer.result.state === "failed" || answer.result.state === "cancelled")) {
            noteBotActiveLaunchId(botId, null);
            if (cachedLaunchId) {
              launchId = makeLaunchId();
              noteBotActiveLaunchId(botId, launchId);
              answer = await startOneLaunch(launchId);
              if ((botLaunchCancelGeneration.get(botId) ?? 0) !== cancelGen) return;
            }
          }
        } catch (error) {
          if (getBotActiveLaunchId(botId) === launchId) noteBotActiveLaunchId(botId, null);
          if (!wasQueued) forgetBotSendQueued(botId);
          throw error;
        } finally {
          const left = (inFlightWebLaunchSends.get(botId) ?? 1) - 1;
          if (left > 0) inFlightWebLaunchSends.set(botId, left);
          else inFlightWebLaunchSends.delete(botId);
        }
        if (!answer.ok) {
          if (getBotActiveLaunchId(botId) === launchId) noteBotActiveLaunchId(botId, null);
          if (!wasQueued) forgetBotSendQueued(botId);
          throw new Error(answer.message || `Couldn't start ${bot?.name || `this ${BRAND.BOT_NOUN}`}'s ${BRAND.CLOUD_NAME} computer.`);
        }
        if (answer.result.state === "failed" || answer.result.state === "cancelled") {
          if (getBotActiveLaunchId(botId) === launchId) noteBotActiveLaunchId(botId, null);
          if (!wasQueued) forgetBotSendQueued(botId);
          throw new Error(answer.result.error || `Couldn't start ${bot?.name || `this ${BRAND.BOT_NOUN}`}'s ${BRAND.CLOUD_NAME} computer.`);
        }
        noteBotActiveLaunchId(botId, answer.result.launchId || launchId);
        noteBotSendQueued(botId);
        ensureWebPendingHydrated();
        ensureWebPendingFlushListener();
        const existing = webPendingStarts.get(botId) ?? [];
        webPendingStarts.set(botId, [...existing, { text: trimmedText, at: new Date().toISOString(), clientSendId, paneSessionId, envelope }]);
        persistWebPendingStarts();
        void flushWebPendingStartsFor(botId);
        queuedByAccount.add(paneSessionId);
        for (const listener of restingListeners) listener(envelope);
        return;
      }
      // Publish launchId BEFORE awaiting `chat.startScout` (whose server
      // `POST /cloud/launches` blocks ~45s while provisioning the VM) so
      // BotCloudLaunchStrip immediately shows Cancel and polls live stages.
      const existingLaunchId = getBotActiveLaunchId(botId);
      const proposedLaunchId = existingLaunchId ?? makeLaunchId();
      noteBotActiveLaunchId(botId, proposedLaunchId);
      // Noted before the call: a history read while it is out matches it too.
      // Shaped as the brain keeps it (`chat.startScout`: trimmed, capped), so a read matches it.
      const shown = { text: trimmedText, at: Date.now(), envelope };
      shownHeldStarts.set(botId, [...(shownHeldStarts.get(botId) ?? []), shown]);
      try {
        const started = await window.ade.bots.call<{ launchId?: string | null }>(
          { botId, method: "chat.startScout", args: { text, clientSendId, launchId: proposedLaunchId } },
          { machineId: THIS_MACHINE_ID },
        );
        // If the user cancelled while `chat.startScout` was in flight, do not
        // re-publish the cancelled launch id or emit the cancelled bubble.
        if (!(shownHeldStarts.get(botId) ?? []).includes(shown)) return;
        if (started?.launchId) noteBotActiveLaunchId(botId, started.launchId);
      } catch (error) {
        const left = (shownHeldStarts.get(botId) ?? []).filter((each) => each !== shown);
        if (left.length) shownHeldStarts.set(botId, left);
        else shownHeldStarts.delete(botId);
        if (!existingLaunchId && getBotActiveLaunchId(botId) === proposedLaunchId) {
          noteBotActiveLaunchId(botId, null);
        }
        if (!wasQueued) forgetBotSendQueued(botId);
        throw error;
      }
      queuedByAccount.add(paneSessionId);
      for (const listener of restingListeners) listener(envelope);
      return;
    }
    if (home.resting && home.machineKey && home.sessionId && !hasFiles(args)) {
      // Plain words for a resting home: the account's queue keeps them and
      // wakes the computer, which sends them. Only the chat and the text go
      // (anything more needs the computer itself, which a send then wakes).
      const result = await call<unknown>("send", {
        sessionId: home.sessionId,
        text,
        ...(typeof args.clientSendId === "string" ? { clientSendId: args.clientSendId } : {}),
      });
      if (isBotQueuedSend(result)) {
        noteBotSendQueued(botId);
        noteAdeCloudQueuedSend(
          { machineKey: home.machineKey, chatId: home.sessionId },
          { state: "sent", messageId: result.messageId, wake: result.wake },
          { text, provider: home.restingSummary?.provider ?? null, modelId: home.restingSummary?.modelId ?? null },
        );
        queuedByAccount.add(paneSessionId);
      }
      return;
    }
    await home.opening?.();
    const result = await call<unknown>("send", args);
    if (isBotQueuedSend(result)) noteBotSendQueued(botId);
    else drain.noteActive();
  };

  const api = {
    ...boundChatRefusals(where()),
    list: async () => (home.resting
      ? (home.restingSummary ? [home.restingSummary] : [])
      : call<AgentChatSessionSummary[]>("list").then((rows) => (Array.isArray(rows) ? rows : []))),
    getSummary: async (_args: { sessionId: string }) => (home.resting ? home.restingSummary ?? null : call<AgentChatSessionSummary | null>("getSummary")),
    create: boundChatRefusal(`Starting another chat`, where()),
    send,
    steer: acting((args: Record<string, unknown>) => call("steer", args)),
    cancelSteer: (args: unknown) => call<void>("cancelSteer", args),
    editSteer: (args: unknown) => call<void>("editSteer", args),
    moveSteer: (args: unknown) => call<void>("moveSteer", args),
    dispatchSteer: acting((args: unknown) => call("dispatchSteer", args)),
    cancelDispatchedSteer: (args: unknown) => call("cancelDispatchedSteer", args),
    interrupt: acting((args: unknown) => call("interrupt", args)),
    stopTask: acting((args: unknown) => call("stopTask", args)),
    restoreCancelledQueue: (args: unknown) => call("restoreCancelledQueue", args),
    recoverTurn: acting((args: unknown) => call("recoverTurn", args)),
    resolveUnprocessedMessage: (args: unknown) => call("resolveUnprocessedMessage", args),
    dismissPendingInput: (args: unknown) => call("dismissPendingInput", args),
    respondToInput: (args: AgentChatRespondToInputArgs) => args.planAction === "new_chat"
      ? boundChatRefusal("Implementing a plan in a new chat", where())()
      : acting((input: AgentChatRespondToInputArgs) => call<void>("respondToInput", input))(args),
    approve: acting((args: unknown) => call<void>("approve", args)),
    // A resting cloud home takes no live change (none exists before its first
    // computer, and a call would wake it): the composer's pick-sync before a
    // send is a no-op, and the home applies the scout's brain when the send
    // lands. The model is changed in the scout's settings (Brain).
    // It answers the chat as it stands (nothing changed).
    updateSession: (args: unknown) => (home.resting
      ? Promise.resolve((home.restingSummary ?? {}) as unknown as AgentChatSession)
      : call<AgentChatSession>("updateSession", args)),
    archive: boundChatRefusal("Archiving", where()),
    unarchive: boundChatRefusal("Unarchiving", where()),
    delete: boundChatRefusal(`Deleting a ${BRAND.BOT_NOUN}'s chat (delete the ${BRAND.BOT_NOUN} in its settings)`, where()),
    listScheduledWork: (args?: AgentChatListScheduledWorkArgs) =>
      call<AgentChatScheduledWorkItem[]>("listScheduledWork", { includeTerminal: args?.includeTerminal === true }),
    reactToMessage: acting((args: AgentChatReactToMessageArgs) =>
      call<AgentChatReactToMessageResult>("reactToMessage", {
        targetKey: args.targetKey,
        emoji: args.emoji,
        ...(args.part ? { part: args.part } : {}),
      })),
    setScheduledWorkItemPaused: (args: unknown) => call("setScheduledWorkItemPaused", args),
    runScheduledWorkNow: acting((args: unknown) => call("runScheduledWorkNow", args)),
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
        if (page) return await withHeld(args.sessionId, savedChatSnapshot(page, args.sessionId));
        // A scout moved onto DAEX Cloud whose new computer has not booted yet
        // has no saved chat under its new key yet: render the account copy's
        // carried tail (waking nothing) so it never shows an empty welcome.
        let tailEvents: AgentChatEventEnvelope[] = [];
        try {
          const origin = botsSnapshot().byId.get(botId)?.project?.origin ?? undefined;
          const answer = await window.ade?.adeCloud?.accountCall?.({
            call: "botCopy",
            botId,
            ...(origin ? { origin } : {}),
          });
          const copy = answer?.ok && answer.result?.available ? answer.result.copy : null;
          if (copy?.tail) {
            tailEvents = parseCtoCopyTailEnvelopes(copy.tail, {
              sessionId: args.sessionId,
              savedAt: copy.savedAt ?? null,
              fromName: copy.ownerName ?? null,
              includeNotice: true,
            });
          }
        } catch {
          // Best effort: fall back to held/empty.
        }
        return await withHeld(args.sessionId, {
          sessionId: args.sessionId,
          events: tailEvents,
          truncated: false,
          sessionFound: true,
          hasOlderHistory: false,
          tailStartOffset: 0,
        } as AgentChatEventHistorySnapshot);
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
    onEvent: (listener: (event: AgentChatEventEnvelope) => void) => {
      if (home.resting || !home.target) {
        restingListeners.add(listener);
        return () => { restingListeners.delete(listener); };
      }
      // A project's CTO scout: its project runtime on the home pushes its chat's events.
      if (home.projectPin) return subscribePushed(home.projectPin, listener);
      return chatPush.subscribe(listener);
    },
  } satisfies PartialAgentChatApi;
  const bound: Pick<MachineBoundAgentChatApi, "consumeQueuedByAccount" | "holdsSend"> = {
    consumeQueuedByAccount: (sessionId: string) => queuedByAccount.delete(sessionId),
    // Words to a resting home are always held (this brain or the account's queue keeps them).
    holdsSend: (args) => home.resting && !hasFiles(args as Record<string, unknown>),
  };
  return Object.assign(api, bound) as PartialAgentChatApi as unknown as MachineBoundAgentChatApi;
}

/** The chats a scout started (its Activity), from its home. Never called while a cloud home rests. */
export async function listBotChildren(botId: BotId, target: BotMachineTarget): Promise<AgentChatSessionSummary[]> {
  const rows = await window.ade.bots.call<AgentChatSessionSummary[]>({ botId, method: "chat.listChildren", args: {} }, target);
  return Array.isArray(rows) ? rows : [];
}

/**
 * The CTO components' home bridge for a scout (`cto/ctoHomeBridge.tsx`):
 * memory, skills, routines and live state, all through `bots.call` to the
 * scout's home. Its chat events ride the pane's own event source
 * (`agentChat.onEvent`), so a scout page has one, however many parts listen.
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
