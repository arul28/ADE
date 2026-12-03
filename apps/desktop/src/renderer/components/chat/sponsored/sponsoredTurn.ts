import type { AgentChatEventEnvelope } from "../../../../shared/types";
import { SPONSORED_PICK_CARD_VARIANT } from "../../../../shared/sponsoredPick";
import { CLOUD_SPONSORED_MESSAGE_MAX_CHARS, type CloudSponsoredDevice, type CloudSponsoredMessage } from "../../../../shared/adeCloud";
import { adeFreeModelsRefusalOf } from "../adeFreeModelsRefusal";

/** A card is asked for only under a reply this recent: an old chat opened later gets none. */
export const SPONSORED_TURN_FRESH_MS = 24 * 60 * 60_000;

export type SponsoredTurn = {
  turnId: string;
  finishedAt: number;
  /** The person's request and the agent's reply, the only text an ad request sends. */
  messages: CloudSponsoredMessage[];
};

/**
 * The running turn, for the card asked for when its message was sent
 * (`phase: "send"`): the turn's id, the one its reply's end asks under, and
 * where its newest message is. The id is the one the turn's first message
 * carries; a provider whose message carries none (Codex: its app server
 * names the turn when it starts it) gives it in the turn's first start that
 * names one (`status: started`). `turnId` is null when the turn went on with
 * no id named (that turn is asked for only at its end).
 */
export type SponsoredSentTurn = { turnId: string | null; index: number };

type UserMessageEvent = Extract<AgentChatEventEnvelope["event"], { type: "user_message" }>;

const tail = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.length > CLOUD_SPONSORED_MESSAGE_MAX_CHARS ? trimmed.slice(-CLOUD_SPONSORED_MESSAGE_MAX_CHARS) : trimmed;
};

/** The account server's id rule (`ROW_ID`): a key past it is never sent. */
const CARD_KEY = /^[A-Za-z0-9._:-]{1,160}$/;

/** A message the model got, or gets in this turn: not one still waiting in the queue, nor one that never went. */
const reachesModel = (event: UserMessageEvent): boolean =>
  event.deliveryState !== "queued" && event.deliveryState !== "failed" && event.deliveryState !== "unprocessed";

/** The turn's work the model sends back: a provider that names its turn does so before the first of these. */
const TURN_ITEMS: ReadonlySet<string> = new Set(["text", "reasoning", "tool_call", "tool_result", "command", "file_change"]);

/**
 * The turn running now (the messages after the last finished turn): its id
 * from its first message, or from the turn's start after it, and its newest
 * message with text. Null before any message of the turn, for one older than
 * a day, or while a first message with no id waits for its turn's start (the
 * turn's next event is that start, or the turn named none). One pass back to
 * the last finished turn; the slot runs it only until the turn's send ask went.
 */
export function sentTurn(events: readonly AgentChatEventEnvelope[], now = Date.now()): SponsoredSentTurn | null {
  let first: UserMessageEvent | null = null;
  let firstIndex = -1;
  let newest = -1;
  // The turn's starts, newest first, and the newest event of any other kind.
  const starts: Array<{ index: number; turnId: string | undefined }> = [];
  let newestOther = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "done") break;
    if (event.type === "status" && event.turnStatus === "started") {
      starts.push({ index, turnId: event.turnId });
      continue;
    }
    if (event.type !== "user_message") {
      if (newestOther < 0) newestOther = index;
      continue;
    }
    if (!reachesModel(event)) continue;
    first = event;
    firstIndex = index;
    if (newest < 0 && tail(event.displayText ?? event.text)) newest = index;
  }
  if (!first || newest < 0) return null;
  const sentAt = Date.parse(events[newest]!.timestamp);
  if (!Number.isFinite(sentAt) || now - sentAt > SPONSORED_TURN_FRESH_MS) return null;
  const idOf = (id: string | undefined): string | null => (id && CARD_KEY.test(id) ? id : null);
  if (first.turnId) return { turnId: idOf(first.turnId), index: newest };
  // No id on the message: the turn's first start after it that names the turn, once it comes. Codex starts the
  // turn at once with no id (the chat service's own start), and its app server names it a moment later, before any item.
  const after = [...starts].reverse().filter((start) => start.index > firstIndex);
  const named = after.find((start) => start.turnId);
  if (named) return { turnId: idOf(named.turnId), index: newest };
  if (after.length) {
    // Only unnamed starts so far: wait for the name, unless the turn's first item came with no id (the turn was
    // never named; it is asked for only at its end), so such a turn is not scanned again on every batch.
    for (let index = after[0]!.index + 1; index < events.length; index += 1) {
      const event = events[index]!.event;
      if (TURN_ITEMS.has(event.type)) return (event as { turnId?: string }).turnId ? null : { turnId: null, index: newest };
    }
    return null;
  }
  // The turn went on with no start after the message: it named none.
  if (newestOther > firstIndex) return { turnId: null, index: newest };
  return null;
}

/**
 * The text a card asked for at a send goes with: the reply before the
 * message, then the message, as Gravity reads a conversation.
 */
export function sentMessageText(events: readonly AgentChatEventEnvelope[], sent: SponsoredSentTurn): CloudSponsoredMessage[] {
  const message = events[sent.index]?.event;
  const asked = message?.type === "user_message" ? tail(message.displayText ?? message.text) : "";
  const before: string[] = [];
  for (let index = sent.index - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "user_message") break;
    if (event.type === "text") before.push(event.text);
  }
  const reply = tail(before.reverse().join(""));
  return reply ? [{ role: "assistant", content: reply }, { role: "user", content: asked }] : [{ role: "user", content: asked }];
}

/**
 * When the running turn (`sentTurn`) began: its first message's time, from
 * the chat's events, so a timed card counts its minutes from it wherever the
 * chat was opened since (the newest message's time when it can't be read).
 */
export function turnStartedAt(events: readonly AgentChatEventEnvelope[], sent: SponsoredSentTurn): number {
  let at = Date.parse(events[sent.index]?.timestamp ?? "");
  for (let index = sent.index - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "done") break;
    if (event.type !== "user_message" || !reachesModel(event)) continue;
    const sentAt = Date.parse(events[index]!.timestamp);
    if (Number.isFinite(sentAt)) at = sentAt;
  }
  return at;
}

/**
 * The text a running turn's timed card goes with: the newest message, then
 * the reply so far. Subagent reports are not messages here.
 */
export function runningTurnMessages(events: readonly AgentChatEventEnvelope[], sent: SponsoredSentTurn): CloudSponsoredMessage[] {
  const message = events[sent.index]?.event;
  const asked = message?.type === "user_message" ? tail(message.displayText ?? message.text) : "";
  const after: string[] = [];
  for (let index = sent.index + 1; index < events.length; index += 1) {
    const event = events[index]!.event;
    if (event.type === "text") after.push(event.text);
  }
  const reply = tail(after.join(""));
  return reply ? [{ role: "user", content: asked }, { role: "assistant", content: reply }] : [{ role: "user", content: asked }];
}

/**
 * The person's last message that reached the model, alone (a day at most):
 * the text a routed card goes with after a turn that failed or was stopped,
 * where `lastFinishedTurn` has none. Empty when there is none.
 */
export function lastUserMessage(events: readonly AgentChatEventEnvelope[], now = Date.now()): CloudSponsoredMessage[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const envelope = events[index]!;
    const event = envelope.event;
    if (event.type !== "user_message" || !reachesModel(event)) continue;
    const asked = tail(event.displayText ?? event.text);
    if (!asked) continue;
    const at = Date.parse(envelope.timestamp);
    return Number.isFinite(at) && now - at <= SPONSORED_TURN_FRESH_MS ? [{ role: "user", content: asked }] : [];
  }
  return [];
}

/**
 * The chat's last turn when it finished well and nothing came after it: its
 * id, when it ended, and its request and reply. Null while a turn runs, after
 * a failed or stopped turn, or when the person already wrote again.
 *
 * `pausedRecovery` (an ADE Free Models chat): a turn the account server
 * refused because no card showed for a long time (`free_models_no_cards`)
 * still gets its card, under the person's request alone. That card request
 * is what lets the models run again; without it a paused chat could never
 * show one.
 */
export function lastFinishedTurn(
  events: readonly AgentChatEventEnvelope[],
  options?: { pausedRecovery?: boolean },
): SponsoredTurn | null {
  let doneIndex = -1;
  let refusedForCards = false;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "user_message") return null;
    if (event.type === "done") {
      if (event.status !== "completed") {
        if (!options?.pausedRecovery || !turnRefusedForCards(events, index, event.turnId)) return null;
        refusedForCards = true;
      }
      doneIndex = index;
      break;
    }
  }
  if (doneIndex < 0) return null;
  const done = events[doneIndex]!;
  const turnId = done.event.type === "done" ? done.event.turnId : "";
  if (!turnId) return null;
  const reply: string[] = [];
  let request = "";
  for (let index = doneIndex - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "user_message") {
      request = event.displayText ?? event.text;
      break;
    }
    if (event.type === "text" && (!event.turnId || event.turnId === turnId)) reply.push(event.text);
    // The agent showed a Sponsored pick in this reply: one Gravity card is enough.
    if (event.type === "ade_card" && event.variant === SPONSORED_PICK_CARD_VARIANT) return null;
  }
  const answer = tail(reply.reverse().join(""));
  const asked = tail(request);
  if (!asked || (!answer && !refusedForCards)) return null;
  const finishedAt = Date.parse(done.timestamp);
  return {
    turnId,
    finishedAt: Number.isFinite(finishedAt) ? finishedAt : 0,
    messages: answer
      ? [{ role: "user", content: asked }, { role: "assistant", content: answer }]
      : [{ role: "user", content: asked }],
  };
}

/** The turn ending at `doneIndex` failed with the account server's no-cards refusal. */
function turnRefusedForCards(events: readonly AgentChatEventEnvelope[], doneIndex: number, turnId: string | undefined): boolean {
  for (let index = doneIndex - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "user_message") return false;
    if (event.type !== "error" || (turnId && event.turnId && event.turnId !== turnId)) continue;
    const code = typeof event.errorInfo === "object" ? event.errorInfo?.code : undefined;
    if (adeFreeModelsRefusalOf(code, event.message, event.detail) === "no_cards") return true;
  }
  return false;
}

const MAX_SPONSORED_TAIL_TEXT_EVENTS = 500;
const MAX_SPONSORED_TAIL_USER_MESSAGES = 20;
const MAX_SPONSORED_TAIL_STARTS = 4;
const MAX_SPONSORED_TAIL_ERRORS = 10;

function keepTrailingText(
  events: readonly AgentChatEventEnvelope[],
  fromInclusive: number,
  toExclusive: number,
  keep: Set<number>,
): void {
  const charsByTurn = new Map<string, number>();
  const seenNonWsByTurn = new Map<string, boolean>();
  let kept = 0;
  for (let index = toExclusive - 1; index >= fromInclusive; index -= 1) {
    const event = events[index]!.event;
    if (event.type !== "text") continue;
    const key = event.turnId ?? "";
    const chars = charsByTurn.get(key) ?? 0;
    if (chars >= CLOUD_SPONSORED_MESSAGE_MAX_CHARS || kept >= MAX_SPONSORED_TAIL_TEXT_EVENTS) continue;
    keep.add(index);
    kept += 1;
    const hasNonWs = seenNonWsByTurn.get(key) ?? false;
    if (hasNonWs) {
      charsByTurn.set(key, chars + event.text.length);
    } else {
      const trimmedEnd = event.text.trimEnd();
      if (trimmedEnd.length > 0) {
        seenNonWsByTurn.set(key, true);
        charsByTurn.set(key, trimmedEnd.length);
      }
    }
  }
}

/**
 * Compact a live event tail for `SponsoredReplySlot` while the message list is
 * detached in older history. Preserves the current turn's message/start info,
 * the last finished turn, and bounded trailing text even across turns with
 * hundreds of tool calls or streamed chunks, so timed and end-of-reply ad
 * requests never lose their turn context.
 */
export function compactSponsoredTailEvents(
  events: readonly AgentChatEventEnvelope[],
): AgentChatEventEnvelope[] {
  if (!events.length) return [];
  let lastDone = -1;
  let prevDone = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]!.event.type === "done") {
      if (lastDone < 0) lastDone = index;
      else {
        prevDone = index;
        break;
      }
    }
  }

  const keep = new Set<number>();
  if (prevDone >= 0) keep.add(prevDone);
  if (lastDone >= 0) keep.add(lastDone);

  const activeStart = lastDone + 1;
  let firstReachingUser = -1;
  let newestTextUser = -1;
  const activeUserIndexes: number[] = [];
  const activeStartIndexes: number[] = [];
  const activeErrorIndexes: number[] = [];
  for (let index = activeStart; index < events.length; index += 1) {
    const event = events[index]!.event;
    if (event.type === "user_message") {
      activeUserIndexes.push(index);
      if (reachesModel(event)) {
        if (firstReachingUser < 0) firstReachingUser = index;
        if (tail(event.displayText ?? event.text)) newestTextUser = index;
      }
    } else if (event.type === "status" && event.turnStatus === "started") {
      activeStartIndexes.push(index);
    } else if (event.type === "ade_card" && event.variant === SPONSORED_PICK_CARD_VARIANT) {
      keep.add(index);
    } else if (event.type === "error") {
      const code = typeof event.errorInfo === "object" ? event.errorInfo?.code : undefined;
      if (adeFreeModelsRefusalOf(code, event.message, event.detail) === "no_cards") keep.add(index);
      else activeErrorIndexes.push(index);
    }
  }

  if (firstReachingUser >= 0) keep.add(firstReachingUser);
  if (newestTextUser >= 0) keep.add(newestTextUser);
  for (let index = Math.max(0, activeUserIndexes.length - MAX_SPONSORED_TAIL_USER_MESSAGES); index < activeUserIndexes.length; index += 1) {
    keep.add(activeUserIndexes[index]!);
  }
  if (activeStartIndexes.length) {
    const afterFirst = firstReachingUser >= 0
      ? activeStartIndexes.filter((idx) => idx > firstReachingUser)
      : activeStartIndexes;
    const firstStartAfterUser = afterFirst[0];
    if (firstStartAfterUser !== undefined) {
      keep.add(firstStartAfterUser);
      const firstNamed = afterFirst.find((idx) => {
        const ev = events[idx]!.event;
        return ev.type === "status" && Boolean(ev.turnId);
      });
      if (firstNamed !== undefined) keep.add(firstNamed);
      for (let index = firstStartAfterUser + 1; index < events.length; index += 1) {
        if (TURN_ITEMS.has(events[index]!.event.type)) {
          keep.add(index);
          break;
        }
      }
    }
    for (let index = Math.max(0, activeStartIndexes.length - MAX_SPONSORED_TAIL_STARTS); index < activeStartIndexes.length; index += 1) {
      keep.add(activeStartIndexes[index]!);
    }
  }
  if (firstReachingUser >= 0) {
    for (let index = firstReachingUser + 1; index < events.length; index += 1) {
      const event = events[index]!.event;
      if (event.type !== "user_message" && !(event.type === "status" && event.turnStatus === "started")) {
        keep.add(index);
        break;
      }
    }
  }
  for (let index = Math.max(0, activeErrorIndexes.length - MAX_SPONSORED_TAIL_ERRORS); index < activeErrorIndexes.length; index += 1) {
    keep.add(activeErrorIndexes[index]!);
  }
  if (newestTextUser >= 0) {
    keepTrailingText(events, newestTextUser + 1, events.length, keep);
    let prevUser = -1;
    for (let index = newestTextUser - 1; index >= activeStart; index -= 1) {
      if (events[index]!.event.type === "user_message") {
        prevUser = index;
        break;
      }
    }
    if (prevUser >= 0) {
      keep.add(prevUser);
      keepTrailingText(events, prevUser + 1, newestTextUser, keep);
    } else {
      keepTrailingText(events, activeStart, newestTextUser, keep);
    }
  } else {
    keepTrailingText(events, activeStart, events.length, keep);
  }

  if (lastDone >= 0) {
    let prevTurnUser = -1;
    let errorsKept = 0;
    for (let index = lastDone - 1; index >= 0; index -= 1) {
      const event = events[index]!.event;
      if (event.type === "user_message") {
        prevTurnUser = index;
        keep.add(index);
        break;
      }
      if (event.type === "ade_card" && event.variant === SPONSORED_PICK_CARD_VARIANT) {
        keep.add(index);
      } else if (event.type === "error") {
        const code = typeof event.errorInfo === "object" ? event.errorInfo?.code : undefined;
        if (adeFreeModelsRefusalOf(code, event.message, event.detail) === "no_cards") {
          keep.add(index);
        } else if (errorsKept < MAX_SPONSORED_TAIL_ERRORS) {
          keep.add(index);
          errorsKept += 1;
        }
      }
    }
    keepTrailingText(events, prevTurnUser + 1, lastDone, keep);
  }

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "user_message" && reachesModel(event) && tail(event.displayText ?? event.text)) {
      keep.add(index);
      break;
    }
  }

  if (keep.size === events.length) return [...events];
  const compacted: AgentChatEventEnvelope[] = [];
  for (let index = 0; index < events.length; index += 1) {
    if (keep.has(index)) compacted.push(events[index]!);
  }
  return compacted;
}

/** Each OS by its user-agent mark, with where its version sits (`_` turns into `.`). */
const OS_MARKS: ReadonlyArray<{ os: CloudSponsoredDevice["os"]; mark: RegExp; version?: RegExp }> = [
  { os: "ios", mark: /iPhone|iPad|iPod/, version: /OS ([\d_]+) like Mac OS X/ },
  { os: "android", mark: /Android/, version: /Android ([\d.]+)/ },
  { os: "chromeos", mark: /CrOS/ },
  { os: "macos", mark: /Mac OS X|Macintosh/, version: /Mac OS X ([\d_]+)/ },
  { os: "windows", mark: /Windows/, version: /Windows NT ([\d.]+)/ },
  { os: "linux", mark: /Linux/ },
];

/** What Gravity needs to know about the screen this card would show on. */
export function sponsoredDevice(): CloudSponsoredDevice {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const found = OS_MARKS.find((entry) => entry.mark.test(ua));
  const os = found?.os ?? "other";
  const version = found?.version?.exec(ua)?.[1]?.replace(/_/g, ".");
  let type: CloudSponsoredDevice["type"] = "desktop";
  if (/iPad|Tablet/.test(ua) || (os === "android" && !/Mobile/.test(ua))) type = "tablet";
  else if (/Mobi|iPhone|iPod/.test(ua)) type = "mobile";
  return { type, os, ...(version ? { osVersion: version } : {}), ...(ua ? { ua: ua.slice(0, 512) } : {}) };
}
