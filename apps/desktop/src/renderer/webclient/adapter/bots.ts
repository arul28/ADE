/**
 * `window.ade.bots` for the hosted web client: DAEX Scouts (`bot` in code).
 *
 * The same shape and rules as the desktop's (`preload/global.d.ts`):
 * - `list` and `registryWrite` are account data: the scope-`all` `bots.*`
 *   account settings rows, read and written through the push relay with this
 *   browser's own account token. No pin, no computer woken.
 * - `call(req, target)` goes to the scout's home and nowhere else. It runs the
 *   desktop's own router (`main/services/bots/botCallRouter.ts`), so the two
 *   cannot drift: a connected machine gets the sync command `bots.call`; a
 *   DAEX Cloud home that rests takes a plain-text send through the account's
 *   queue (`BotQueuedSend`) and is woken for anything else; one of the
 *   person's own computers that is off answers "<name> is offline". Reads a
 *   resting scout's screens need come from the account instead
 *   (`adeCloud.accountCall({ call: "botCopy" })`, the saved-chat reads).
 *   `chat.streamEvents` on a home this tab is connected to is answered from a
 *   live `chat_subscribe` (`chatScope: "bot"`) kept here, the way a
 *   project-less chat's events are; any other home's buffer is read through
 *   `bots.call` as before.
 * - `onEvent`: the `bots_event` envelopes every connected machine pushes (any
 *   one brain of the account hears every scout's rows change), each change
 *   once however many machines are connected, plus a notice after this tab's
 *   own writes. No poll, no timer.
 *
 * Nothing of a scout is kept anywhere but memory (CLAUDE.md, "Built for
 * remote machines" rule 5): every list is a fresh read, the live chat buffers
 * live in this tab only and go with it (and with `dispose`, which the
 * federated adapter runs on a sign-out or an account change).
 */

import { BRAND } from "../../../shared/brand";
import { BOT_SETTING_SCOPE, parseBotRows } from "../../../shared/botRegistry";
import { AdeExpectedError } from "../../../shared/expectedError";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { newClientSendId } from "../../../shared/adeCloud/chatQueue";
import type { AccountSettingsResult } from "../../../shared/types/accountSettings";
import type { PersonalChatStreamEventsResult, RemoteRuntimeBufferedEvent } from "../../../shared/types";
import type { SyncChatEventPayload } from "../../../shared/types/sync";
import type { BotEvent, BotId, BotMachineTarget, BotRegistryChange, BotRegistryParse, BotsCallRequest } from "../../../shared/types/bots";
// Pure modules (shared imports only) that the desktop's main process runs too.
// The coordinator moves both to `shared/` in the quality pass.
import { createBotCallRouter, readBotsCallRequest, type BotCallRouterDeps, type BotQueueAnswer } from "../../../main/services/bots/botCallRouter";
import {
  botRegistryChangeNeedsRegistry,
  botRegistryRowsOf,
  planBotRegistryChange,
  readBotRegistryChange,
} from "../../../main/services/bots/botRegistryWrites";
import type { AdeSyncClient } from "../sync";
import { chatEventDedupKey } from "./infra/chatEventDedup";

type AccountSettingsApi = Pick<NonNullable<Window["ade"]["accountSettings"]>, "list" | "set" | "onChanged">;

export type WebBotsRegistryDeps = {
  /** The account settings store on the relay (`createAccountSettingsNamespace`). */
  settings: AccountSettingsApi;
  /** Whether this browser has an account session. */
  signedIn: () => boolean;
};

/**
 * How this tab reaches the account's machines (the federated adapter's
 * manager): the router's inputs, minus the ones a browser has no use for (it
 * has no machine of its own, so no local brain and no local machine key).
 */
export type WebBotRouting = Omit<BotCallRouterDeps, "localMachineKey" | "callLocal" | "newMessageId" | "pairMachineKey" | "queueCloudSend"> & {
  /** Pairs and connects an account machine this tab never saved (waking a resting cloud computer); its target id, or null. */
  pairMachineKey: (machineKey: string) => Promise<string | null>;
  /** The account queue's send for a cloud chat (`POST /cloud/chats/:m/:c/messages`). */
  queueCloudSend: (args: { machineKey: string; chatId: string; messageId: string; text: string }) => Promise<BotQueueAnswer>;
};

/** The tab's live connections, for events and live chat. Never connects or wakes anything. */
export type WebBotsLive = {
  /** The client of the machine `target` names, when connected and its DAEX serves scouts; else null. */
  clientFor: (target: BotMachineTarget) => AdeSyncClient | null;
  /** Every machine's client this tab has now. */
  clients: () => AdeSyncClient[];
  /** Calls `cb` when the set of clients may have changed (a connect, a drop, a reconnect). */
  onClientsChanged: (cb: () => void) => () => void;
};

const signedOutAnswer = (): AccountSettingsResult<never> => ({
  ok: false,
  unavailable: true,
  message: `Sign in to ${BRAND.NAME} to see your ${BRAND.BOTS_NOUN}.`,
});

const unreadAnswer = (): AccountSettingsResult<never> => ({
  ok: false,
  unavailable: true,
  message: `Your ${BRAND.BOTS_NOUN} didn't load. Try again.`,
});

/** Events one scout's live buffer keeps; the pane reads it every moment it listens. */
const LIVE_BUFFER_MAX = 2_000;
/** Scouts' chats followed live at once; the least recently read stops first. */
const LIVE_FEEDS_MAX = 3;
/** Snapshot budget of one live subscribe (the pane already read the history). */
const LIVE_SNAPSHOT_MAX_BYTES = 1024 * 1024;

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** One scout's chat events, in this tab's own cursor space (the pane's drain reads it). */
type LiveFeed = {
  botId: BotId;
  sessionId: string;
  events: RemoteRuntimeBufferedEvent[];
  nextId: number;
  /** Event keys already in the buffer, without the stream's own numbering, so a live event and its buffered copy count once. */
  seen: Set<string>;
  seenOrder: string[];
  /** The home's own buffer cursor, for reads that go through `bots.call`. */
  homeCursor: number;
  /** The live subscription: the client it is on, and its stop. */
  client: AdeSyncClient | null;
  stop: (() => void) | null;
  /** A client whose home answered that it can't serve this scope: read through `bots.call` until it is replaced. */
  refused: AdeSyncClient | null;
};

/** The chat event envelope a buffered payload carries (the shapes the pane's drain reads). */
function envelopeOf(payload: Record<string, unknown>): (SyncChatEventPayload & Record<string, unknown>) | null {
  for (const candidate of [payload.envelope, payload.chatEvent, payload.event, payload]) {
    if (isRecordObject(candidate) && typeof candidate.sessionId === "string" && typeof candidate.timestamp === "string" && isRecordObject(candidate.event)) {
      return candidate as SyncChatEventPayload & Record<string, unknown>;
    }
  }
  return null;
}

/** An event's identity whatever stream carried it (the live stream numbers it, a home's buffer does not). */
function eventKey(payload: Record<string, unknown>): string | null {
  const envelope = envelopeOf(payload);
  if (!envelope) return null;
  const { seq: _seq, sequence: _sequence, ...rest } = envelope;
  return chatEventDedupKey(rest as SyncChatEventPayload);
}

/** A session id an answer names (a summary, a list of them, a history). */
function sessionIdOf(result: unknown): string | null {
  const rows = Array.isArray(result) ? result : [result];
  for (const row of rows) {
    if (!isRecordObject(row)) continue;
    const id = typeof row.sessionId === "string" ? row.sessionId : typeof row.id === "string" ? row.id : null;
    if (id?.trim()) return id.trim();
  }
  return null;
}

/**
 * `routing` and `live` are null on a single machine's adapter: there a call
 * is refused and events come only from the tab's own writes, since only the
 * federated adapter can pick the scout's machine.
 */
export function createWebBots(
  registry: WebBotsRegistryDeps,
  routing: WebBotRouting | null,
  live: WebBotsLive | null = null,
): { namespace: Window["ade"]["bots"]; dispose: () => void } {
  const router = routing
    ? createBotCallRouter({
        ...routing,
        localMachineKey: () => null,
        callLocal: null,
        pairMachineKey: () => routing.pairMachineKey,
        queueCloudSend: () => routing.queueCloudSend,
        newMessageId: newClientSendId,
      })
    : null;

  /* ── Events ── */

  const listeners = new Set<(event: BotEvent) => void>();
  const deliver = (event: BotEvent) => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // One listener's failure is its own.
      }
    }
  };
  let offSettings: (() => void) | null = null;
  let eventQueued = false;
  /**
   * A registry notice was delivered and no list has started since: the read
   * it asks for is still to come and will see any later change too, so the
   * same change heard from a second machine (or a burst of rows) is dropped.
   */
  let registryUnread = false;
  /** Writes of this page in flight: their per-row notices wait for the write's own one. */
  let writing = 0;
  const emitRegistry = () => {
    if (eventQueued || registryUnread) return;
    eventQueued = true;
    queueMicrotask(() => {
      eventQueued = false;
      if (registryUnread) return;
      registryUnread = true;
      deliver({ kind: "registry" });
    });
  };
  /** The newest status time delivered per scout: two machines' copies of one change count once. */
  const statusSeen = new Map<BotId, number>();
  const onMachineEvent = (event: BotEvent) => {
    if (event.kind === "registry") {
      emitRegistry();
      return;
    }
    const at = Date.parse(event.status.updatedAt);
    const last = statusSeen.get(event.botId);
    if (Number.isFinite(at) && last !== undefined && at <= last) return;
    if (Number.isFinite(at)) statusSeen.set(event.botId, at);
    if (event.status.sessionId) noteSession(event.botId, event.status.sessionId);
    deliver(event);
  };

  // One listener per connected machine while anyone listens; it follows the
  // tab's connections (a reconnect hands out a new client).
  const machineListeners = new Map<AdeSyncClient, () => void>();
  let offClients: (() => void) | null = null;
  const followClients = () => {
    if (!live) return;
    const current = new Set(live.clients().filter((client) => typeof client.onBotsEvent === "function"));
    for (const [client, off] of machineListeners) {
      if (current.has(client)) continue;
      off();
      machineListeners.delete(client);
    }
    for (const client of current) {
      if (!machineListeners.has(client)) machineListeners.set(client, client.onBotsEvent(onMachineEvent));
    }
  };
  const stopMachineEvents = () => {
    offClients?.();
    offClients = null;
    for (const off of machineListeners.values()) off();
    machineListeners.clear();
  };

  /* ── Live chat ── */

  /** The scout's chat id as its home's answers last named it. */
  const sessionByBot = new Map<BotId, string>();
  const feeds = new Map<BotId, LiveFeed>();
  const noteSession = (botId: BotId, sessionId: string) => {
    const known = sessionByBot.get(botId);
    if (known === sessionId) return;
    sessionByBot.set(botId, sessionId);
    // A new chat for the scout (a fresh start on its home): follow that one.
    const feed = feeds.get(botId);
    if (feed && feed.sessionId !== sessionId) closeFeed(feed);
  };

  const pushEvent = (feed: LiveFeed, payload: Record<string, unknown>) => {
    const key = eventKey(payload);
    if (key) {
      if (feed.seen.has(key)) return;
      feed.seen.add(key);
      feed.seenOrder.push(key);
      while (feed.seenOrder.length > LIVE_BUFFER_MAX) feed.seen.delete(feed.seenOrder.shift()!);
    }
    feed.events.push({
      id: feed.nextId++,
      timestamp: typeof payload.timestamp === "string" ? payload.timestamp : new Date().toISOString(),
      category: "runtime",
      payload,
    });
    while (feed.events.length > LIVE_BUFFER_MAX) feed.events.shift();
  };

  const stopLive = (feed: LiveFeed) => {
    try {
      feed.stop?.();
    } catch {
      // A client that went away takes its subscription with it.
    }
    feed.stop = null;
    feed.client = null;
  };
  const closeFeed = (feed: LiveFeed) => {
    stopLive(feed);
    feeds.delete(feed.botId);
  };

  const feedFor = (botId: BotId, sessionId: string): LiveFeed => {
    let feed = feeds.get(botId);
    if (!feed) {
      feed = { botId, sessionId, events: [], nextId: 1, seen: new Set(), seenOrder: [], homeCursor: 0, client: null, stop: null, refused: null };
      feeds.set(botId, feed);
      for (const other of [...feeds.values()]) {
        if (feeds.size <= LIVE_FEEDS_MAX) break;
        if (other !== feed) closeFeed(other);
      }
    } else {
      // Most recently read last, so the oldest is the first to stop.
      feeds.delete(botId);
      feeds.set(botId, feed);
    }
    return feed;
  };

  /** Starts (or moves) the live subscription onto the home's current client. */
  const ensureLive = (feed: LiveFeed, client: AdeSyncClient) => {
    if ((feed.client === client && feed.stop) || feed.refused === client) return;
    stopLive(feed);
    const onPayload = (payload: unknown) => {
      if (isRecordObject(payload)) pushEvent(feed, payload);
    };
    feed.client = client;
    feed.stop = client.subscribeChat(
      feed.sessionId,
      { chatScope: "bot", botId: feed.botId, maxBytes: LIVE_SNAPSHOT_MAX_BYTES },
      {
        snapshot: (snapshot) => {
          // A home whose DAEX can't serve this scope answers "unavailable":
          // its buffer is read through `bots.call` instead.
          if (snapshot.unavailable) {
            stopLive(feed);
            feed.refused = client;
            return;
          }
          for (const event of snapshot.events) onPayload(event);
        },
        event: onPayload,
        error: () => {
          stopLive(feed);
          feed.refused = client;
        },
      },
    );
  };

  const readFeed = (feed: LiveFeed, cursor: number, limit: number): PersonalChatStreamEventsResult => {
    const pending = feed.events.filter((event) => event.id > cursor);
    const events = pending.slice(0, limit);
    return { events, nextCursor: events.at(-1)?.id ?? Math.max(cursor, feed.nextId - 1), hasMore: pending.length > events.length };
  };

  /**
   * `chat.streamEvents` for one scout: live from a connected home, else its
   * home's buffer through `bots.call`, both in one cursor space so a home
   * that connects or drops mid-read loses and repeats nothing.
   */
  const streamEvents = async (req: BotsCallRequest, target: BotMachineTarget, call: () => Promise<unknown>): Promise<PersonalChatStreamEventsResult> => {
    const args = isRecordObject(req.args) ? req.args : {};
    const cursor = typeof args.cursor === "number" && Number.isFinite(args.cursor) ? Math.max(0, Math.floor(args.cursor)) : 0;
    const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 200;
    const sessionId = sessionByBot.get(req.botId) ?? null;
    const client = live?.clientFor(target) ?? null;
    if (sessionId && client) {
      const feed = feedFor(req.botId, sessionId);
      // The pane's cursor is from this tab's buffer; never hand back anything at or before it.
      if (feed.nextId <= cursor) feed.nextId = cursor + 1;
      ensureLive(feed, client);
      if (feed.stop) return readFeed(feed, cursor, limit);
    }
    // No live stream (an older home, a home not connected here, no chat id
    // yet): the home's own buffer, kept in this tab's cursor space.
    const feed = sessionId ? feedFor(req.botId, sessionId) : null;
    if (!feed) {
      const answer = await call() as PersonalChatStreamEventsResult;
      for (const entry of answer?.events ?? []) {
        const session = isRecordObject(entry?.payload) ? envelopeOf(entry.payload)?.sessionId ?? null : null;
        if (session) {
          noteSession(req.botId, session);
          break;
        }
      }
      return answer;
    }
    if (feed.nextId <= cursor) feed.nextId = cursor + 1;
    const answer = await router!.call({ ...req, args: { ...args, cursor: feed.homeCursor, limit } }, target) as PersonalChatStreamEventsResult;
    if (typeof answer?.nextCursor === "number") feed.homeCursor = answer.nextCursor;
    for (const entry of answer?.events ?? []) {
      if (isRecordObject(entry?.payload)) pushEvent(feed, entry.payload);
    }
    return readFeed(feed, cursor, limit);
  };

  /* ── Registry ── */

  const list = async (): Promise<AccountSettingsResult<BotRegistryParse>> => {
    // A read starts: the next notice is news again.
    registryUnread = false;
    if (!registry.signedIn()) return signedOutAnswer();
    try {
      const rows = await registry.settings.list({ scope: BOT_SETTING_SCOPE });
      if (!rows.ok) return registry.signedIn() ? rows : signedOutAnswer();
      const parsed = parseBotRows(botRegistryRowsOf(rows.value));
      for (const bot of parsed.bots) {
        if (bot.status?.sessionId) noteSession(bot.id, bot.status.sessionId);
      }
      return { ok: true, value: parsed };
    } catch (error) {
      console.warn("[ade-web] scouts registry read failed", error instanceof Error ? error.message : "");
      return unreadAnswer();
    }
  };

  const namespace: Window["ade"]["bots"] = {
    list,
    registryWrite: async (raw: BotRegistryChange): Promise<AccountSettingsResult<true>> => {
      // The desktop's checks (`botRegistryWrites.ts`); a bad write throws a plain sentence there too.
      const write = readBotRegistryChange(raw);
      if (!registry.signedIn()) return signedOutAnswer();
      let current: BotRegistryParse | null = null;
      if (botRegistryChangeNeedsRegistry(write)) {
        const read = await list();
        if (!read.ok) return read;
        current = read.value;
      }
      // In order: a delete's tombstone lands before its record.
      const rows = planBotRegistryChange(write, current);
      writing += 1;
      try {
        for (const row of rows) {
          const result = await registry.settings.set({ scope: row.scope, key: row.key, value: row.value });
          if (!result.ok) return result;
        }
      } finally {
        writing -= 1;
        // A write that stopped partway changed rows too: screens read again either way.
        emitRegistry();
      }
      return { ok: true, value: true };
    },
    // A plain chat made a scout on the machine the chat lives on (a browser has none of its own).
    adoptChat: async (request: Parameters<NonNullable<Window["ade"]["bots"]["adoptChat"]>>[0]) => {
      if (!router) throw new AdeExpectedError("This window can't reach the computer this chat is on.", "environment");
      return await router.adoptChat(request);
    },
    call: async <T = unknown>(request: BotsCallRequest, target: BotMachineTarget): Promise<T> => {
      const req = readBotsCallRequest(request);
      const machineId = typeof target?.machineId === "string" ? target.machineId.trim() : "";
      if (machineId === THIS_MACHINE_ID) {
        // A browser has no computer of its own; this id never names a scout's home here.
        throw new AdeExpectedError(
          `This browser isn't one of your computers, so it can't be this ${BRAND.BOT_NOUN}'s home. Open it from ${BRAND.BOTS_TAB_LABEL}, where its home is named.`,
          "user",
        );
      }
      if (!router) {
        throw new AdeExpectedError(`This window can't reach the computer this ${BRAND.BOT_NOUN} lives on.`, "environment");
      }
      if (req.method === "chat.streamEvents") {
        return await streamEvents(req, target, () => router.call(req, target)) as T;
      }
      const result = await router.call(req, target);
      // The scout's chat id, for its live events.
      if (req.method === "ensureSession" || req.method === "chat.getSummary" || req.method === "chat.list" || req.method === "chat.getEventHistory") {
        const sessionId = sessionIdOf(result);
        if (sessionId) noteSession(req.botId, sessionId);
      }
      return result as T;
    },
    onEvent: (cb: (event: BotEvent) => void) => {
      listeners.add(cb);
      offSettings ??= registry.settings.onChanged?.(() => {
        if (writing === 0) emitRegistry();
      }) ?? null;
      if (live && !offClients) {
        offClients = live.onClientsChanged(followClients);
        followClients();
      }
      return () => {
        listeners.delete(cb);
        if (listeners.size > 0) return;
        offSettings?.();
        offSettings = null;
        stopMachineEvents();
      };
    },
  };

  return {
    namespace,
    dispose: () => {
      listeners.clear();
      offSettings?.();
      offSettings = null;
      stopMachineEvents();
      for (const feed of [...feeds.values()]) closeFeed(feed);
      sessionByBot.clear();
      statusSeen.clear();
    },
  };
}
