/**
 * The message queue of an existing ADE Cloud chat, in the window.
 *
 * A send to a chat whose cloud computer is asleep goes to the account's queue
 * (`window.ade.cloud.sendChatMessage`). The send returns at once: the server
 * keeps the message and wakes the computer, which sends it when it is up.
 * Until then the chat shows the message as queued, with "Waking your ADE
 * Cloud computer…". The live chat replaces it by its send id once the
 * computer has sent it.
 *
 * A message the server could not send (`failed`: the send failed, or the
 * new computer for the chat never came up) stays in `failed` with the
 * server's sentence (`error`) until the person puts the text back or
 * dismisses it. The server cannot take back a failed message, so that
 * choice is kept in this browser (`dismissAdeCloudFailedMessage`).
 *
 * Reads ride existing triggers (a send, the chat opening, the window getting
 * focus), and while a message in an open chat waits for its computer, a few
 * more with a growing gap for at most 5 minutes (`QUEUE_REREAD_MS`): the
 * server moves it on (sent, or waiting for a sign-in) with no event this
 * window hears. The account's computer list is read with them until it shows
 * the computer on (or done trying), so the chat header, the Lanes rows and
 * Settings follow the wake too.
 *
 * A message that waits for a new computer (it carries a `launchId`: the
 * chat's computer was deleted) is read the same way while its chat is on
 * screen in a visible window, up to the launch's own limit. No event tells a
 * window that the launch ended (ADE Web hears only its own connection), and
 * the read follows the chat to the new computer's key. When the message
 * leaves the queue delivered, the account's computers and saved chats are
 * read again: the chat's lane now lists on the new computer, so the pane
 * moves there with the same chat selected. Nothing else polls.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { CLOUD_CHAT_MESSAGE_MAX_CHARS, CLOUD_LAUNCH_JOIN_TTL_MS, type CloudChatQueuedMessage, type CloudWakeOutcome } from "../../../../account-directory/src/cloud/contract";
import { newClientSendId, queuedMessageOpen } from "../../shared/adeCloud/chatQueue";
import type { CloudChatSendAnswer } from "../../shared/adeCloudMachine";
import type { CloudTierId } from "../../shared/cloudTiers";
import type { AgentChatSendArgs } from "../../shared/types/chat";
import type { OpenProjectBinding } from "../../shared/types/core";
import { noteQueuedChatPicksSent, pickedChatProvider, queuedSendSettings, savedChatLocation, savedChatLocationForSession, type SavedChatQueueTarget } from "./cloudSavedChats";
import { BRAND } from "../../shared/brand";
import { cloudMachineWakeSettled, refreshCloudMachines } from "../components/remoteTargets/useCloudMachines";
import { useDocumentVisible } from "../lib/useDocumentVisible";

export type AdeCloudChatQueueState = {
  /** Messages the chat shows as its own rows: queued, sending, or waiting for a sign-in. Oldest first. */
  messages: CloudChatQueuedMessage[];
  /**
   * Messages the server could not send (`state: "failed"`), with its sentence
   * in `error`, until the person puts the text back or dismisses them. Oldest first.
   */
  failed: CloudChatQueuedMessage[];
  /** What the last send did to the computer; null before any send from this window. */
  wake: CloudWakeOutcome | null;
  /** The last read of the queue failed: the rows may be out of date. */
  readFailed: boolean;
};

const EMPTY: AdeCloudChatQueueState = { messages: [], failed: [], wake: null, readFailed: false };

/** The gaps between the queue's reads while a message waits for its computer; the last repeats. */
const QUEUE_REREAD_MS = [5_000, 10_000, 20_000, 30_000];
/** Those reads stop this long after the wait began (the next focus or send reads again). */
const QUEUE_REREAD_LIMIT_MS = 5 * 60_000;
/** A message waiting for a new computer is read until its launch could still join. */
const LAUNCH_REREAD_LIMIT_MS = CLOUD_LAUNCH_JOIN_TTL_MS;

/** Failed messages the person put back or dismissed, by id. Per browser; the server prunes failed rows after 7 days. */
const DISMISSED_STORAGE_KEY = "ade.cloudQueue.dismissedFailed.v1";
const MAX_DISMISSED = 500;
let dismissedCache: Set<string> | null = null;

function dismissedIds(): Set<string> {
  if (dismissedCache) return dismissedCache;
  dismissedCache = new Set();
  try {
    const stored = JSON.parse(window.localStorage.getItem(DISMISSED_STORAGE_KEY) ?? "[]") as unknown;
    if (Array.isArray(stored)) for (const id of stored) if (typeof id === "string") dismissedCache.add(id);
  } catch {
    // No storage (a private window, blocked site data): the choice lasts for this page only.
  }
  return dismissedCache;
}

function rememberDismissed(messageId: string): void {
  const ids = dismissedIds();
  ids.add(messageId);
  while (ids.size > MAX_DISMISSED) ids.delete(ids.values().next().value as string);
  try {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // As above: kept in memory only.
  }
}

const states = new Map<string, AdeCloudChatQueueState>();
const listeners = new Set<() => void>();
/** Send ids the live chat already shows: their queued rows go away for good. */
const delivered = new Set<string>();
/**
 * Chat id → the machine key the queue took a message for it under. A live
 * chat whose computer just went to sleep has no saved copy in the list yet,
 * and its pane still shows the queued row by this address.
 */
const queuedAddresses = new Map<string, string>();

const keyOf = (machineKey: string, chatId: string) => `${machineKey.toLowerCase()}\0${chatId}`;

/**
 * Names the cloud computer a chat with no pin is queued under (a scout's
 * resting DAEX Cloud home), so its pane reads and shows the messages the
 * account's queue holds for it, also ones sent before this window opened.
 */
export function rememberAdeCloudChatAddress(chatId: string, machineKey: string): void {
  if (chatId && machineKey) queuedAddresses.set(chatId, machineKey);
}

function publish(key: string, next: AdeCloudChatQueueState): void {
  states.set(key, next);
  for (const listener of listeners) listener();
}

/**
 * How long a message the server delivered keeps its row while the live chat
 * does not show it yet: a window whose link to the woken computer is still
 * coming back would otherwise drop the person's bubble until it reconnects.
 */
const DELIVERED_ROW_HOLD_MS = 10 * 60_000;

function openRows(messages: CloudChatQueuedMessage[], now = Date.now()): CloudChatQueuedMessage[] {
  return messages
    .filter((message) => !delivered.has(message.messageId) && (
      queuedMessageOpen(message)
      || (message.state === "delivered" && now - message.updatedAt < DELIVERED_ROW_HOLD_MS)
    ))
    .sort((a, b) => a.seq - b.seq);
}

function failedRows(messages: CloudChatQueuedMessage[]): CloudChatQueuedMessage[] {
  const dismissed = dismissedIds();
  return messages
    .filter((message) => message.state === "failed" && !delivered.has(message.messageId) && !dismissed.has(message.messageId))
    .sort((a, b) => a.seq - b.seq);
}

/** Reads the chat's open messages from the account. An older server (null) leaves the rows as they are. */
export async function refreshAdeCloudChatQueue(machineKey: string, chatId: string): Promise<void> {
  const read = window.ade?.adeCloud?.chatMessages;
  if (!read) return;
  const key = keyOf(machineKey, chatId);
  const current = states.get(key) ?? EMPTY;
  try {
    const messages = await read({ machineKey, chatId });
    if (!messages) return;
    publish(key, { ...(states.get(key) ?? current), messages: openRows(messages), failed: failedRows(messages), readFailed: false });
  } catch (error) {
    console.warn("[cloud] the chat queue read failed", error instanceof Error ? error.message : String(error));
    publish(key, { ...(states.get(key) ?? current), readFailed: true });
  }
}

/**
 * The live chat shows the message with this send id: drop its queued row.
 * The chat pane calls it when a user message with that `clientSendId`
 * arrives in the live stream.
 */
export function markAdeCloudQueuedMessageDelivered(clientSendId: string): void {
  if (!clientSendId || delivered.has(clientSendId)) return;
  delivered.add(clientSendId);
  if (delivered.size > 500) delivered.delete(delivered.values().next().value as string);
  for (const [key, state] of states) {
    if (state.messages.some((message) => message.messageId === clientSendId)) {
      publish(key, { ...state, messages: state.messages.filter((message) => message.messageId !== clientSendId) });
    }
  }
}

/** True when the account's queue holds the message with this send id as an open row (a send went to the queue, not to a computer). */
export function adeCloudQueueHoldsMessage(messageId: string): boolean {
  if (!messageId) return false;
  for (const state of states.values()) {
    if (state.messages.some((message) => message.messageId === messageId)) return true;
  }
  return false;
}

/**
 * A send the queue took (`state: "sent"`): the row shows it at once, then
 * reads the server's copy once.
 */
export function noteAdeCloudQueuedSend(
  address: { machineKey: string; chatId: string },
  answer: Extract<CloudChatSendAnswer, { state: "sent" }>,
  message: { text: string; provider?: string | null; modelId?: string | null },
): void {
  const key = keyOf(address.machineKey, address.chatId);
  const current = states.get(key) ?? EMPTY;
  queuedAddresses.set(address.chatId, address.machineKey);
  const now = Date.now();
  const optimistic: CloudChatQueuedMessage = {
    messageId: answer.messageId,
    machineKey: address.machineKey,
    chatId: address.chatId,
    seq: (current.messages.at(-1)?.seq ?? 0) + 1,
    state: "queued",
    text: message.text,
    attachments: [],
    provider: message.provider ?? null,
    modelId: message.modelId ?? null,
    signIn: null,
    error: null,
    launchId: answer.wake.launchId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  const others = current.messages.filter((entry) => entry.messageId !== answer.messageId);
  publish(key, {
    messages: [...others, optimistic],
    failed: current.failed.filter((entry) => entry.messageId !== answer.messageId),
    wake: { state: answer.wake.state, launchId: answer.wake.launchId ?? null },
    readFailed: false,
  });
  void refreshAdeCloudChatQueue(address.machineKey, address.chatId);
}

/** Takes a queued message back. Throws the server's sentence when the computer already has it. */
export async function cancelAdeCloudQueuedMessage(machineKey: string, chatId: string, messageId: string): Promise<void> {
  const cancel = window.ade?.adeCloud?.cancelChatMessage;
  if (!cancel) throw new Error(`This version of ${BRAND.NAME} can't take a queued message back.`);
  const answer = await cancel({ machineKey, chatId, messageId });
  if (!answer.ok) throw new Error(answer.message);
  const key = keyOf(machineKey, chatId);
  const current = states.get(key) ?? EMPTY;
  publish(key, { ...current, messages: current.messages.filter((message) => message.messageId !== messageId) });
}

/**
 * The person put a failed message's text back in the composer, or dismissed
 * it: its row goes away in this browser for good.
 */
export function dismissAdeCloudFailedMessage(machineKey: string, chatId: string, messageId: string): void {
  rememberDismissed(messageId);
  const key = keyOf(machineKey, chatId);
  const current = states.get(key);
  if (current) publish(key, { ...current, failed: current.failed.filter((message) => message.messageId !== messageId) });
}

/** Whether the person put back or dismissed this failed message in this browser (a CLI copy's send box filters by it). */
export function adeCloudFailedMessageDismissed(messageId: string): boolean {
  return dismissedIds().has(messageId);
}

/**
 * The size a person picked for the new computer that replaces a deleted one,
 * by the deleted computer's machine key (its chats share that one new
 * computer), until a send carries it. No pick: ADE's size (Small, or bigger
 * if the project needed it before).
 */
const pickedNewComputerSizes = new Map<string, CloudTierId>();

/** Picks (or, with null, unpicks) the size of the computer that replaces this deleted one. */
export function pickNewComputerSize(machineKey: string, sizeId: CloudTierId | null): void {
  const key = machineKey.toLowerCase();
  if (sizeId) pickedNewComputerSizes.set(key, sizeId);
  else pickedNewComputerSizes.delete(key);
  for (const listener of listeners) listener();
}

/** The size picked for the computer that replaces this deleted one, or null. */
export function peekNewComputerSize(machineKey: string): CloudTierId | null {
  return pickedNewComputerSizes.get(machineKey.toLowerCase()) ?? null;
}

/** `peekNewComputerSize`, re-rendering on a pick. */
export function useNewComputerSize(machineKey: string | null | undefined): CloudTierId | null {
  return useSyncExternalStore(subscribe, () => (machineKey ? peekNewComputerSize(machineKey) : null), () => null);
}

/** What `withSavedChatReads` does with a send to a chat whose cloud computer is asleep. */
export type SavedChatQueueSend = (location: SavedChatQueueTarget, args: AgentChatSendArgs) => Promise<"sent" | "unsupported">;

/**
 * Sends through the account's queue. `unsupported` (an older server or
 * computer, files or thread comments with the message, a message longer than
 * the queue takes, no queue in this ADE): the caller wakes the computer and
 * sends, as before.
 * A refusal throws the server's sentence.
 */
export const sendThroughAdeCloudQueue: SavedChatQueueSend = async (location, args) => {
  const send = window.ade?.cloud?.sendChatMessage;
  if (!send) return "unsupported";
  // Files go with a direct send: the queue takes text only from here.
  if ((args.attachments?.length ?? 0) > 0 || (args.contextAttachments?.length ?? 0) > 0) return "unsupported";
  // So do thread comments: the host adds them to the message, and a queued
  // message is sent there without them (they would stay pending, unsent).
  if (args.includeThreadComments) return "unsupported";
  const text = args.text;
  if (!text.trim()) return "unsupported";
  // Longer than the queue takes: the direct send carries it.
  if (text.length > CLOUD_CHAT_MESSAGE_MAX_CHARS) return "unsupported";
  const messageId = args.clientSendId && /^[A-Za-z0-9_-]{1,64}$/.test(args.clientSendId) ? args.clientSendId : newClientSendId();
  // The settings the composer shows (`shownChatPicks`: picks since the last
  // send, and those earlier sends carried that the computer hasn't saved
  // yet): the computer applies them before the message, the agent's controls
  // among them, required when they change the chat's access level
  // (`queuedSendSettings`). The new ones stay for a direct send until the
  // queue took this one. A model goes only when the person picked one: the
  // computer applies a sent model as a pick, and a gone computer's launch
  // falls back to the saved model. "Compact first" is this message's own choice.
  const pickedAtMs = Date.now();
  const { modelId: pickedModel, settings, carried } = queuedSendSettings(location, null, args.compactFirst);
  // A picked model names the agent it runs on: the message shows as that agent's, and a gone computer's
  // launch starts the chat on it, not on the saved one.
  const provider = pickedChatProvider(location.row, { modelId: pickedModel });
  const answer = await send({
    machineKey: location.machineKey,
    chatId: location.chatId,
    messageId,
    text,
    provider,
    ...(pickedModel ? { modelId: pickedModel } : {}),
    ...(settings ? { settings } : {}),
  });
  if (answer.state === "unsupported") return "unsupported";
  if (answer.state === "refused") throw new Error(answer.message);
  noteQueuedChatPicksSent(location.chatId, carried, pickedAtMs);
  noteAdeCloudQueuedSend({ machineKey: location.machineKey, chatId: location.chatId }, answer, { text, provider, modelId: pickedModel ?? location.row.model ?? null });
  return "sent";
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The queue of one chat, for its pane. The address is the chat's saved copy
 * (its computer's machine key); a chat with no saved copy has no queue.
 * Reads the queue when the chat opens, when the window gets focus, and when
 * ADE Cloud's status changes (a launch that carries a message ended).
 */
export function useAdeCloudChatQueue(args: {
  pin: OpenProjectBinding | null | undefined;
  sessionId: string | null | undefined;
  /** The chat is on screen (its pane is visible): only then a new computer's wait is read again. */
  onScreen: boolean;
}): AdeCloudChatQueueState & {
  address: { machineKey: string; chatId: string } | null;
  /** The computer is waking for a queued message. */
  waking: boolean;
  refresh: () => void;
  cancel: (messageId: string) => Promise<void>;
  /** Drops a failed row (after the person put its text back, or dismissed it). */
  dismiss: (messageId: string) => void;
} {
  const { pin, sessionId, onScreen } = args;
  const location = sessionId ? savedChatLocation(pin, sessionId, () => false) ?? savedChatLocationForSession(sessionId) : null;
  const machineKey = location?.machineKey ?? (sessionId ? queuedAddresses.get(sessionId) : undefined) ?? null;
  const chatId = location?.chatId ?? (machineKey ? sessionId ?? null : null);
  const key = machineKey && chatId ? keyOf(machineKey, chatId) : null;
  const state = useSyncExternalStore(subscribe, () => (key ? states.get(key) ?? EMPTY : EMPTY), () => EMPTY);
  const refresh = useCallback(() => {
    if (machineKey && chatId) void refreshAdeCloudChatQueue(machineKey, chatId);
  }, [chatId, machineKey]);
  useEffect(() => {
    if (!machineKey || !chatId) return;
    refresh();
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    const off = window.ade?.cloud?.onStatusChanged?.(refresh) ?? null;
    return () => {
      window.removeEventListener("focus", onFocus);
      off?.();
    };
  }, [chatId, machineKey, refresh]);
  const cancel = useCallback(async (messageId: string) => {
    if (!machineKey || !chatId) return;
    await cancelAdeCloudQueuedMessage(machineKey, chatId, messageId);
  }, [chatId, machineKey]);
  const dismiss = useCallback((messageId: string) => {
    if (machineKey && chatId) dismissAdeCloudFailedMessage(machineKey, chatId, messageId);
  }, [chatId, machineKey]);
  // A new computer (`launching`) or a move (`moving`) holds them: nothing wakes.
  const waking = state.messages.some((message) => message.state === "queued") && state.wake?.state !== "launching" && state.wake?.state !== "moving";
  // While it wakes, the queue reads again with a growing gap, so the row moves on (sent, or a
  // sign-in it waits for) soon after the server does. Ends when nothing waits, the chat closes, or after the limit.
  // The computer list is read with them: the send's own read came before the wake moved the computer, and
  // nothing settles in that list for its re-reads to follow. The first gap always reads it (the list may be
  // older than the wake); after that, not once it shows the computer on or done trying.
  // Keyed on the address and `waking` only (the newest `refresh` through a ref): a re-render never restarts the gaps or the limit.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!waking || !machineKey || !chatId) return;
    const started = Date.now();
    let step = 0;
    let timer: number | null = null;
    const next = () => {
      const delay = QUEUE_REREAD_MS[Math.min(step, QUEUE_REREAD_MS.length - 1)]!;
      const first = step === 0;
      step += 1;
      if (Date.now() - started + delay > QUEUE_REREAD_LIMIT_MS) return;
      timer = window.setTimeout(() => {
        refreshRef.current();
        if (first || !cloudMachineWakeSettled(machineKey)) refreshCloudMachines();
        next();
      }, delay);
    };
    next();
    return () => {
      if (timer != null) window.clearTimeout(timer);
    };
  }, [chatId, machineKey, waking]);
  useLaunchFollow({ machineKey, chatId, state, onScreen, refreshRef });
  return { ...state, address: machineKey && chatId ? { machineKey, chatId } : null, waking, refresh, cancel, dismiss };
}

/**
 * The reads of a message that waits for a new computer, for one chat on
 * screen. One timer at a time, with the wake's growing gaps; it stops when
 * the message leaves the queue (delivered, failed or cancelled), at the
 * launch's limit, or when the chat leaves the screen or the window hides.
 * Keyed on ids and numbers only, so a re-render never restarts it. A
 * delivered message reads the account's lists again, once.
 */
function useLaunchFollow({ machineKey, chatId, state, onScreen, refreshRef }: {
  machineKey: string | null;
  chatId: string | null;
  state: AdeCloudChatQueueState;
  onScreen: boolean;
  refreshRef: { readonly current: () => void };
}): void {
  const visible = useDocumentVisible();
  // Open rows only: a row the server delivered can stay on screen a while
  // (held until the chat shows it); its launch is done, so the follow ends.
  const launching = state.messages.find((message) => message.launchId && queuedMessageOpen(message)) ?? null;
  const launchId = launching?.launchId ?? null;
  const since = launching?.createdAt ?? null;
  const following = Boolean(launchId) && onScreen && visible && Boolean(machineKey && chatId);
  useEffect(() => {
    if (!following || since == null) return;
    let step = 0;
    let timer: number | null = null;
    const next = () => {
      const delay = QUEUE_REREAD_MS[Math.min(step, QUEUE_REREAD_MS.length - 1)]!;
      step += 1;
      if (Date.now() + delay - since > LAUNCH_REREAD_LIMIT_MS) return;
      timer = window.setTimeout(() => {
        refreshRef.current();
        next();
      }, delay);
    };
    next();
    return () => {
      if (timer != null) window.clearTimeout(timer);
    };
  }, [chatId, following, launchId, machineKey, refreshRef, since]);
  // The launch this chat's queue last held a message for, by address: when that message
  // leaves the queue and did not fail, the chat lives on the new computer now.
  const address = machineKey && chatId ? keyOf(machineKey, chatId) : null;
  const heldRef = useRef<{ address: string | null; launchId: string | null }>({ address, launchId });
  const failedRef = useRef(state.failed);
  failedRef.current = state.failed;
  useEffect(() => {
    const held = heldRef.current;
    heldRef.current = { address, launchId };
    if (held.address !== address || !held.launchId || held.launchId === launchId) return;
    const ended = held.launchId;
    if (failedRef.current.some((message) => message.launchId === ended)) return;
    refreshCloudMachines();
    // Lazy: the lanes module reaches this one through the saved chats' sync.
    void import("./crossMachineLanes").then(({ requestCloudSavedChatsRead }) => requestCloudSavedChatsRead());
  }, [address, launchId]);
}
