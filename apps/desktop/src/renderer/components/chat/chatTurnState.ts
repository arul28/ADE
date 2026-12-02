import { sessionTurnLive } from "../../../shared/sessionStatusPresentation";
import { userMessageOpensOwnTurn } from "../../../shared/chatTranscript";
import type {
  AgentChatEvent,
  AgentChatEventEnvelope,
  AgentChatSessionSummary,
  TerminalSessionSummary,
} from "../../../shared/types";

function chatEventEndsTurn(event: AgentChatEventEnvelope["event"]): boolean {
  return event.type === "done" || (event.type === "status" && event.turnStatus !== "started");
}

/** The user message at `index` when it opened a turn of its own (`userMessageOpensOwnTurn`), else null. */
export function parentUserMessageAt(
  events: readonly AgentChatEventEnvelope[],
  index: number,
): Extract<AgentChatEvent, { type: "user_message" }> | null {
  const event = events[index]?.event;
  return event?.type === "user_message" && userMessageOpensOwnTurn(events, index) ? event : null;
}

export function findUserMessageForTurn(
  events: AgentChatEventEnvelope[],
  turnId: string,
): Extract<AgentChatEvent, { type: "user_message" }> | null {
  let turnAnchor = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if ("turnId" in event && event.turnId === turnId) {
      turnAnchor = index;
      break;
    }
  }
  if (turnAnchor < 0) return null;

  for (let index = turnAnchor; index >= 0; index -= 1) {
    const event = events[index]!.event;
    const parent = parentUserMessageAt(events, index);
    if (
      parent
      && typeof parent.text === "string"
      && parent.text.trim().length > 0
      && (!parent.turnId || parent.turnId === turnId)
    ) {
      return parent;
    }
    if (
      index < turnAnchor
      && chatEventEndsTurn(event)
      && (!("turnId" in event) || event.turnId !== turnId)
    ) {
      break;
    }
  }
  return null;
}

/** Terminal transcript evidence outranks an eventually-consistent summary. */
export function transcriptLatestTurnIsTerminal(events: AgentChatEventEnvelope[]): boolean {
  let terminalIndex = -1;
  let terminalTurnId: string | null = null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (!chatEventEndsTurn(event)) continue;
    terminalIndex = index;
    terminalTurnId = "turnId" in event && typeof event.turnId === "string" ? event.turnId : null;
    break;
  }
  if (terminalIndex < 0) return false;

  for (let index = terminalIndex + 1; index < events.length; index += 1) {
    const event = events[index]!.event;
    if (event.type === "status" && event.turnStatus === "started") return false;
    if (event.type === "user_message") return false;
    const eventTurnId = "turnId" in event && typeof event.turnId === "string" ? event.turnId : null;
    if (eventTurnId && eventTurnId !== terminalTurnId) return false;
  }
  return true;
}

/**
 * The brain says the chat is idle, in a summary at least as new as the
 * transcript's last event: the transcript's open turn ended with no end event
 * (its brain restarted, or its ADE Cloud computer slept mid-turn). The Work
 * row reads the same summary. A turn that starts after the summary was read
 * has a newer event (or patched the summary active), so it still shows.
 */
export function summarySaysTurnEnded(
  events: AgentChatEventEnvelope[],
  summary: AgentChatSessionSummary | null | undefined,
): boolean {
  if (!summary || summary.status === "active" || summary.currentTurnStartedAt || summary.awaitingInput === true) return false;
  const last = events[events.length - 1];
  if (!last) return false;
  const summaryAt = Date.parse(summary.lastActivityAt);
  const lastAt = Date.parse(last.timestamp);
  return Number.isFinite(summaryAt) && Number.isFinite(lastAt) && lastAt <= summaryAt;
}

/**
 * The chat's Work row, read from its own machine, says no turn runs, and it
 * is at least as new as the transcript's last event. The pane then shows what
 * the row shows: after a wake or a reconnect nothing else re-reads the
 * summary, and a turn that ended with no end event would read as running for
 * as long as the pane stays open. A saved copy (its computer asleep) is left
 * to the sleep rule; a send or a turn started elsewhere adds a newer event, so
 * it still shows until the row catches up.
 */
export function rowSaysTurnEnded(
  events: readonly AgentChatEventEnvelope[] | undefined,
  row: Pick<TerminalSessionSummary, "cloudSavedCopy" | "currentTurnStartedAt" | "chatIdleSinceAt" | "endedAt" | "lastActivityAt"> | null | undefined,
): boolean {
  if (!row || row.cloudSavedCopy === true || sessionTurnLive(row)) return false;
  const last = events?.[events.length - 1];
  if (!last) return false;
  const rowAt = Math.max(
    ...[row.chatIdleSinceAt, row.lastActivityAt, row.endedAt].map((at) => (at ? Date.parse(at) : Number.NaN)).filter(Number.isFinite),
  );
  const lastAt = Date.parse(last.timestamp);
  return Number.isFinite(rowAt) && Number.isFinite(lastAt) && lastAt <= rowAt;
}

export function resolveTurnActive(
  events: AgentChatEventEnvelope[],
  derivedTurnActive: boolean,
  summary: AgentChatSessionSummary | null | undefined,
): boolean {
  if (derivedTurnActive) return !summarySaysTurnEnded(events, summary);
  return events.length > 0
    && summary?.status === "active"
    && summary.awaitingInput !== true
    && !transcriptLatestTurnIsTerminal(events);
}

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

function turnMarkKey(envelope: AgentChatEventEnvelope): string | null {
  const event = envelope.event;
  if (event.type !== "status" && event.type !== "done" && event.type !== "error") return null;
  const turnId = "turnId" in event && typeof event.turnId === "string" ? event.turnId : "";
  const status = event.type === "status" ? event.turnStatus : event.type === "done" ? event.status : "";
  return `${envelope.timestamp}|${event.type}|${turnId}|${status}`;
}

function newestTurnMarkKey(events: readonly AgentChatEventEnvelope[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const key = turnMarkKey(events[index]!);
    if (key) return key;
  }
  return null;
}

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
  const next: ChatSendStart = options.viaQueue
    ? { ...start, viaQueue: true }
    : start.messageShown
      ? start
      : { ...start, expiresAtMs: Math.min(start.expiresAtMs, nowMs + CHAT_SEND_START_ACCEPTED_MS) };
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

export type ChatSendStartPhase = "awaiting" | "starting" | "running" | "ended";

/**
 * Where an open send stands in the transcript. `awaiting`: the transcript
 * does not have its user message yet (found by `clientSendId`); `starting`:
 * it has, with no turn mark (status, done or error) after it; then `running`
 * or `ended` by the newest mark after it. A host that writes no
 * `clientSendId` is read from the newest mark after the one the transcript
 * held when the send went. Walks back from the end and stops at the message
 * (or that mark), so it reads only the tail.
 */
export function chatSendStartPhase(
  events: readonly AgentChatEventEnvelope[] | undefined,
  start: Pick<ChatSendStart, "attemptId" | "baselineMarkKey">,
): ChatSendStartPhase {
  const list = events ?? [];
  let newestMark: AgentChatEventEnvelope["event"] | null = null;
  let messageFound = false;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const envelope = list[index]!;
    const event = envelope.event;
    if (event.type === "user_message" && event.clientSendId === start.attemptId) {
      messageFound = true;
      break;
    }
    const key = turnMarkKey(envelope);
    if (!key) continue;
    if (start.baselineMarkKey && key === start.baselineMarkKey) break;
    newestMark ??= event;
  }
  if (newestMark) return newestMark.type === "status" && newestMark.turnStatus === "started" ? "running" : "ended";
  return messageFound ? "starting" : "awaiting";
}

/**
 * Whether an open send shows its chat as starting: its message is in the
 * transcript with no turn mark yet, or it is still on its way to the chat's
 * machine. A send the account's queue holds is on its way only while the
 * queue still lists it (`queueHoldsIt`).
 */
export function chatSendStartShowsStarting(
  start: Pick<ChatSendStart, "viaQueue">,
  phase: ChatSendStartPhase | null,
  queueHoldsIt: boolean,
): boolean {
  if (phase === "starting") return true;
  if (phase !== "awaiting") return false;
  return start.viaQueue ? queueHoldsIt : true;
}
