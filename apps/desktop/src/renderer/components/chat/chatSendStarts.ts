import type { AgentChatEventEnvelope } from "../../../shared/types";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import { newestTurnMarkKey } from "./chatTurnState";

/**
 * A send this window made that its chat's transcript does not show started
 * yet. Between the press and the host's first turn event (a slow remote
 * machine, an ADE Cloud computer waking for the message) the transcript has
 * nothing that says a turn runs, so the pane would read idle: no "Thinking",
 * the composer back on its idle placeholder. The pane shows the turn as
 * starting while one of these is open (`chatSendStartPhase`).
 *
 * Keyed by chat id, not by the chat's pin: the pin changes in the middle of
 * the wait it covers (a cloud chat moves from its saved copy to the live
 * connection when its computer wakes). The attempt id is the send's
 * `clientSendId`, which the host writes on the user message, so only that
 * send's own failure clears it. Module level, so a switch away and back (or
 * a remount of the pane) still shows it; at most one per chat and
 * `MAX_CHAT_SEND_STARTS` in all, each for a bounded time.
 */
export type ChatSendStart = {
  sessionId: string;
  attemptId: string;
  startedAtMs: number;
  expiresAtMs: number;
  /** The transcript's newest turn mark (status/done/error) when the send went, for a host that writes no `clientSendId`. */
  baselineMarkKey: string | null;
  /**
   * The account's queue took it (an ADE Cloud computer at rest): until the
   * transcript has the message, the queue's own rows say whether it still
   * waits, so a message the queue failed or gave back shows no "Thinking".
   */
  viaQueue?: true;
  /** The transcript showed its user message (`noteChatSendMessageShown`). */
  messageShown?: true;
};

/** How long a send can wait for its turn: a queued ADE Cloud message waits for its computer to wake. */
export const CHAT_SEND_START_MAX_MS = 10 * 60_000;
/**
 * After the chat's machine took the send (not the account's queue), the
 * message it writes arrives with the answer. A send that writes none (a
 * command the host answers without a turn) shows no turn past this.
 */
export const CHAT_SEND_START_ACCEPTED_MS = 20_000;
/** Once the transcript shows the message, its turn starts within this. */
export const CHAT_SEND_START_MESSAGE_MS = 2 * 60_000;
const MAX_CHAT_SEND_STARTS = 64;

const chatSendStarts = new Map<string, ChatSendStart>();
const chatSendStartListeners = new Set<() => void>();
let chatSendStartTimer: ReturnType<typeof setTimeout> | null = null;

function publishChatSendStarts(): void {
  scheduleChatSendStartExpiry();
  for (const listener of chatSendStartListeners) listener();
}

/** One timer for the soonest expiry, only while a send waits. */
function scheduleChatSendStartExpiry(): void {
  if (chatSendStartTimer != null) clearTimeout(chatSendStartTimer);
  chatSendStartTimer = null;
  let soonest = Number.POSITIVE_INFINITY;
  for (const start of chatSendStarts.values()) soonest = Math.min(soonest, start.expiresAtMs);
  if (!Number.isFinite(soonest)) return;
  chatSendStartTimer = setTimeout(() => {
    chatSendStartTimer = null;
    const now = Date.now();
    let changed = false;
    for (const [sessionId, start] of chatSendStarts) {
      if (start.expiresAtMs <= now) {
        chatSendStarts.delete(sessionId);
        changed = true;
      }
    }
    if (changed) publishChatSendStarts();
    else scheduleChatSendStartExpiry();
  }, Math.max(0, soonest - Date.now()));
  (chatSendStartTimer as { unref?: () => void }).unref?.();
}

/** A send to `sessionId` is going out now (not a steer: a steer joins a turn that already runs). */
export function noteChatSendStarting(
  sessionId: string,
  attemptId: string,
  events: readonly AgentChatEventEnvelope[] | undefined,
  nowMs = Date.now(),
): void {
  if (!sessionId || !attemptId) return;
  chatSendStarts.delete(sessionId);
  chatSendStarts.set(sessionId, {
    sessionId,
    attemptId,
    startedAtMs: nowMs,
    expiresAtMs: nowMs + CHAT_SEND_START_MAX_MS,
    baselineMarkKey: newestTurnMarkKey(events ?? []),
  });
  while (chatSendStarts.size > MAX_CHAT_SEND_STARTS) {
    const oldest = chatSendStarts.keys().next().value;
    if (typeof oldest !== "string") break;
    chatSendStarts.delete(oldest);
  }
  publishChatSendStarts();
}

/**
 * The send's call returned. `viaQueue`: the account's queue holds it (see
 * `ChatSendStart.viaQueue`). Otherwise the chat's machine took it and its
 * turn events follow within seconds, so the wait gets the shorter limit.
 */
export function noteChatSendAccepted(
  sessionId: string,
  attemptId: string,
  options: { viaQueue?: boolean } = {},
  nowMs = Date.now(),
): void {
  const start = chatSendStarts.get(sessionId);
  if (!start || start.attemptId !== attemptId) return;
  let next: ChatSendStart;
  if (options.viaQueue) {
    next = { ...start, viaQueue: true };
  } else if (start.messageShown) {
    // The message's own limit already runs (`noteChatSendMessageShown`).
    return;
  } else {
    next = { ...start, expiresAtMs: Math.min(start.expiresAtMs, nowMs + CHAT_SEND_START_ACCEPTED_MS) };
  }
  if (next.expiresAtMs === start.expiresAtMs && next.viaQueue === start.viaQueue) return;
  chatSendStarts.set(sessionId, next);
  publishChatSendStarts();
}

/** The transcript shows the send's message (phase `starting`): its turn gets `CHAT_SEND_START_MESSAGE_MS` to start. Once. */
export function noteChatSendMessageShown(sessionId: string, attemptId: string, nowMs = Date.now()): void {
  const start = chatSendStarts.get(sessionId);
  if (!start || start.attemptId !== attemptId || start.messageShown) return;
  chatSendStarts.set(sessionId, { ...start, messageShown: true, expiresAtMs: nowMs + CHAT_SEND_START_MESSAGE_MS });
  publishChatSendStarts();
}

/** Drops the chat's open send: that attempt's (when given) failed, or the person stopped it. */
export function clearChatSendStart(sessionId: string | null | undefined, attemptId?: string | null): void {
  if (!sessionId) return;
  const start = chatSendStarts.get(sessionId);
  if (!start || (attemptId && start.attemptId !== attemptId)) return;
  chatSendStarts.delete(sessionId);
  publishChatSendStarts();
}

/** Drops every open send (a sign-out or a change of account). */
export function clearAllChatSendStarts(): void {
  if (chatSendStarts.size === 0) return;
  chatSendStarts.clear();
  publishChatSendStarts();
}

/**
 * The chat's open send, or null. Reads no clock, so it is a stable
 * `useSyncExternalStore` snapshot; the expiry timer drops a send past its
 * limit and tells the listeners.
 */
export function peekChatSendStart(sessionId: string | null | undefined): ChatSendStart | null {
  if (!sessionId) return null;
  return chatSendStarts.get(sessionId) ?? null;
}

export function subscribeChatSendStarts(listener: () => void): () => void {
  chatSendStartListeners.add(listener);
  return () => {
    chatSendStartListeners.delete(listener);
  };
}

// The open sends name chats of other machines' copies: a sign-out or a change
// of account drops them all.
registerAccountOwnedCache("chatSendStarts", clearAllChatSendStarts);
