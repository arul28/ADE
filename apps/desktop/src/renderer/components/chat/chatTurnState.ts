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
  if (summary?.silentTurn === true) return false;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "done") break;
    if (event.type === "status") {
      if (event.silentTurn === true) return false;
      break;
    }
  }
  return events.length > 0
    && summary?.status === "active"
    && summary.awaitingInput !== true
    && !transcriptLatestTurnIsTerminal(events);
}

function turnMarkKey(envelope: AgentChatEventEnvelope): string | null {
  const event = envelope.event;
  if (event.type !== "status" && event.type !== "done" && event.type !== "error") return null;
  const turnId = "turnId" in event && typeof event.turnId === "string" ? event.turnId : "";
  const status = event.type === "status" ? event.turnStatus : event.type === "done" ? event.status : "";
  return `${envelope.timestamp}|${event.type}|${turnId}|${status}`;
}

/** The newest turn mark (status, done or error) in a transcript, as a key `chatSendStartPhase` matches. */
export function newestTurnMarkKey(events: readonly AgentChatEventEnvelope[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const key = turnMarkKey(events[index]!);
    if (key) return key;
  }
  return null;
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
  start: { attemptId: string; baselineMarkKey: string | null },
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
  start: { viaQueue?: true },
  phase: ChatSendStartPhase | null,
  queueHoldsIt: boolean,
): boolean {
  if (phase === "starting") return true;
  if (phase !== "awaiting") return false;
  return start.viaQueue ? queueHoldsIt : true;
}

/** A message the account's queue holds for a chat, as the send-start rules read it. */
export type ChatSendQueuedMessage = { messageId: string; state: string };

/**
 * Whether the composer shows its chat's turn as starting while no turn runs:
 * the account's queue holds messages for it while its computer wakes, the
 * turn this window's send started is held back by the resting rule, or this
 * window's open send is still on its way (`chatSendStartShowsStarting`). A
 * queued message that waits for a sign-in needs the person, so it never
 * reads as starting.
 */
export function composerSendStarting(args: {
  turnActive: boolean;
  hasSession: boolean;
  computerGone: boolean;
  queuedOpen: readonly ChatSendQueuedMessage[];
  awakeSendTurnHeldAsResting: boolean;
  start: { attemptId: string; viaQueue?: true } | null;
  phase: ChatSendStartPhase | null;
}): boolean {
  if (args.turnActive || !args.hasSession || args.computerGone) return false;
  const waitsForSignIn = (message: ChatSendQueuedMessage) => message.state === "waiting_for_sign_in";
  if (args.queuedOpen.length > 0 && !args.queuedOpen.some(waitsForSignIn)) return true;
  if (args.awakeSendTurnHeldAsResting) return true;
  const start = args.start;
  if (!start) return false;
  return chatSendStartShowsStarting(
    start,
    args.phase,
    args.queuedOpen.some((message) => message.messageId === start.attemptId && !waitsForSignIn(message)),
  );
}
