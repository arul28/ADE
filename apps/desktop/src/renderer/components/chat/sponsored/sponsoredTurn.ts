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
  /** The card keys of the person's messages in this turn (`messageCardKey`), oldest first; empty when none has an id. */
  messageKeys: string[];
};

/** A person's message as the card asked for when it was sent (`phase: "send"`): its key and where it is. */
export type SponsoredSentMessage = { key: string; index: number };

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

/**
 * A person's message's card key, the same when it is sent and at its reply's
 * end, on every screen: the turn's own id for the message that starts the
 * turn (the key an older app asks under, the finished turn's), else the
 * message's own id (`send:`, a message sent during the turn). Null with no id.
 */
export function messageCardKey(event: UserMessageEvent, startsTurn: boolean): string | null {
  const own = event.steerId ?? event.clientSendId ?? event.messageId;
  const key = startsTurn && event.turnId && !event.steerId ? event.turnId : own ? `send:${own}` : null;
  return key && CARD_KEY.test(key) ? key : null;
}

/** The person's messages after the last finished turn up to `endIndex`, oldest first, with their index. */
function messagesInTurn(events: readonly AgentChatEventEnvelope[], endIndex: number): Array<{ index: number; event: UserMessageEvent }> {
  const found: Array<{ index: number; event: UserMessageEvent }> = [];
  for (let index = endIndex - 1; index >= 0; index -= 1) {
    const event = events[index]!.event;
    if (event.type === "done") break;
    if (event.type === "user_message" && reachesModel(event)) found.unshift({ index, event });
  }
  return found;
}

function keysOf(found: ReadonlyArray<{ event: UserMessageEvent }>): string[] {
  const keys: string[] = [];
  found.forEach(({ event }, position) => {
    const key = messageCardKey(event, position === 0);
    if (key && !keys.includes(key)) keys.push(key);
  });
  return keys;
}

/**
 * The newest person's message of the turn running now, for the card asked for
 * when it was sent: its key and its place. Null with no running turn's
 * message, one with no id or no text, or one older than a day.
 */
export function sentMessage(events: readonly AgentChatEventEnvelope[], now = Date.now()): SponsoredSentMessage | null {
  const found = messagesInTurn(events, events.length);
  const newest = found[found.length - 1];
  if (!newest) return null;
  const key = messageCardKey(newest.event, found.length === 1);
  const sentAt = Date.parse(events[newest.index]!.timestamp);
  if (!key || !Number.isFinite(sentAt) || now - sentAt > SPONSORED_TURN_FRESH_MS) return null;
  if (!tail(newest.event.displayText ?? newest.event.text)) return null;
  return { key, index: newest.index };
}

/**
 * The text a card asked for at a send goes with: the reply before the
 * message, then the message, as Gravity reads a conversation.
 */
export function sentMessageText(events: readonly AgentChatEventEnvelope[], sent: SponsoredSentMessage): CloudSponsoredMessage[] {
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
    messageKeys: keysOf(messagesInTurn(events, doneIndex)),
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
