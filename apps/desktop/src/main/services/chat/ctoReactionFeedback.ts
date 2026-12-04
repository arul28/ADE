import {
  CHAT_REACTION_MEANINGS,
  assistantMessageReactionKey,
  normalizeChatReactionEmoji,
  normalizeChatReactionPart,
  type AgentChatEvent,
  type ChatAssistantPartReaction,
  type ChatReactionEmoji,
} from "../../../shared/types/chat";
import { isPersonAuthoredUserMessage } from "./crossMachineHandoffSource";

/** How much of a reacted-to message the CTO is shown, so it knows which one. */
const REACTION_QUOTE_CAP = 280;

/** One reaction change of the person's on a CTO message (or one part of it) that the CTO has not been told about yet. */
export type CtoReactionFeedback = {
  targetKey: string;
  /** The new emoji, or `null` when the person removed their reaction. */
  emoji: ChatReactionEmoji | null;
  /** What emoji was on this target/part before the change (when changed or removed). */
  previousEmoji?: ChatReactionEmoji | null;
  /** The start of the message it is on, flattened to one line. */
  quote: string;
  /** Present when the person reacted to one specific part of the message. */
  partId?: string;
  /** Exact quoted text of the part, when `partId` is set. */
  partQuote?: string;
};

function feedbackIdentity(targetKey: string, partId?: string | null): string {
  return partId ? `${targetKey}\0${partId}` : targetKey;
}

function quoteForFeedback(text: string): string {
  const chars = Array.from(text.split(/\s+/).filter(Boolean).join(" "));
  return chars.length > REACTION_QUOTE_CAP ? `${chars.slice(0, REACTION_QUOTE_CAP).join("")}…` : chars.join("");
}

export type CtoReactableMessageInfo = {
  quote: string;
  text: string;
  current: ChatReactionEmoji | null;
  partReactions: Map<string, ChatAssistantPartReaction>;
  isNewestAssistantMessage: boolean;
  hasNewerPersonMessage: boolean;
};

/**
 * The CTO message a person's reaction names, read from the transcript: its
 * text (the fragments of one reply share a key), its whole-message reaction,
 * its per-part reactions, and whether it is the newest assistant reply.
 * Null when no text has that key, or ADE took the message back.
 */
export function ctoReactableMessage(
  events: readonly AgentChatEvent[],
  targetKey: string,
): CtoReactableMessageInfo | null {
  const retracted = new Set<string>();
  for (const event of events) {
    if (event.type === "transcript_retraction") {
      for (const id of event.messageIds) retracted.add(`message:${id.trim()}`);
    }
  }
  if (retracted.has(targetKey)) return null;

  let text = "";
  let current: ChatReactionEmoji | null = null;
  const partReactions = new Map<string, ChatAssistantPartReaction>();
  let lastTargetIndex = -1;
  let lastAssistantKey: string | null = null;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.type === "text") {
      const key = assistantMessageReactionKey(event);
      if (key && !retracted.has(key) && event.text.trim()) {
        lastAssistantKey = key;
      }
      if (key === targetKey) {
        text += event.text;
        lastTargetIndex = index;
      }
    } else if (event.type === "assistant_message_reaction" && event.targetKey === targetKey) {
      const normalized = event.removed ? null : normalizeChatReactionEmoji(event.emoji);
      const part = normalizeChatReactionPart(event.part);
      if (part) {
        if (normalized) {
          partReactions.set(part.id, { id: part.id, quote: part.quote, emoji: normalized });
        } else {
          partReactions.delete(part.id);
        }
      } else {
        current = normalized;
      }
    }
  }
  if (!text.trim() || lastTargetIndex < 0) return null;

  let hasNewerPersonMessage = false;
  for (let index = lastTargetIndex + 1; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.type === "user_message" && (isPersonAuthoredUserMessage(event.metadata) || Boolean(event.metadata?.ctoReactionAction))) {
      hasNewerPersonMessage = true;
      break;
    }
  }

  return {
    quote: quoteForFeedback(text),
    text,
    current,
    partReactions,
    isNewestAssistantMessage: lastAssistantKey === targetKey,
    hasNewerPersonMessage,
  };
}

/**
 * Adds a reaction to the not-yet-told list, in place. A newer reaction on the
 * same message (or same part) replaces the older one and moves to the end.
 */
export function addCtoReactionFeedback(list: CtoReactionFeedback[], item: CtoReactionFeedback): void {
  const id = feedbackIdentity(item.targetKey, item.partId);
  const index = list.findIndex((entry) => feedbackIdentity(entry.targetKey, entry.partId) === id);
  if (index >= 0) list.splice(index, 1);
  list.push(item);
}

/** Removes a pending reaction when the person undoes it or an action already handled it. */
export function removeCtoReactionFeedback(
  list: CtoReactionFeedback[],
  targetKey: string,
  partId?: string | null,
): boolean {
  const id = feedbackIdentity(targetKey, partId);
  const index = list.findIndex((entry) => feedbackIdentity(entry.targetKey, entry.partId) === id);
  if (index < 0) return false;
  list.splice(index, 1);
  return true;
}

/**
 * The reactions the CTO has not been told about, rebuilt from the transcript
 * when the brain has no list in memory (after a restart): every reaction
 * logged after the CTO's last finished turn, the newest on each message/part.
 */
export function ctoReactionFeedbackSinceLastTurn(events: readonly AgentChatEvent[]): CtoReactionFeedback[] {
  let lastDone = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]!.type === "done") {
      lastDone = index;
      break;
    }
  }
  const list: CtoReactionFeedback[] = [];
  for (let index = lastDone + 1; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.type !== "assistant_message_reaction") continue;
    const part = normalizeChatReactionPart(event.part);
    const normalized = event.removed ? null : normalizeChatReactionEmoji(event.emoji);
    if (!normalized) {
      removeCtoReactionFeedback(list, event.targetKey, part?.id);
      continue;
    }
    const message = ctoReactableMessage(events, event.targetKey);
    if (message) {
      addCtoReactionFeedback(list, {
        targetKey: event.targetKey,
        emoji: normalized,
        quote: message.quote,
        ...(part ? { partId: part.id, partQuote: part.quote } : {}),
      });
    }
  }
  return list;
}

/**
 * Records a reaction add, change, or removal in the not-yet-told list, keeping
 * only the net change from what the scout last knew:
 * - Adding 👍 then removing 👍 before the scout hears cancels out (removed from list).
 * - Changing 👍 → 🔥 before the scout hears keeps the original baseline (null or prior seen emoji).
 * - Changing a reaction back to its baseline cancels out.
 */
export function recordCtoReactionChange(
  list: CtoReactionFeedback[],
  change: {
    targetKey: string;
    emoji: ChatReactionEmoji | null;
    previousEmoji: ChatReactionEmoji | null;
    quote: string;
    partId?: string;
    partQuote?: string;
  },
): void {
  const id = feedbackIdentity(change.targetKey, change.partId);
  const index = list.findIndex((entry) => feedbackIdentity(entry.targetKey, entry.partId) === id);
  const baseline = index >= 0
    ? (list[index]!.previousEmoji ?? null)
    : change.previousEmoji;
  if (index >= 0) list.splice(index, 1);
  // Net no-op relative to what the scout last knew: nothing to report.
  if (change.emoji === baseline) return;
  list.push({
    targetKey: change.targetKey,
    emoji: change.emoji,
    ...(baseline ? { previousEmoji: baseline } : {}),
    quote: change.quote,
    ...(change.partId && change.partQuote ? { partId: change.partId, partQuote: change.partQuote } : {}),
  });
}

/** Formats one reaction item as a concise bullet for the scout. */
export function formatCtoReactionFeedbackLine(item: CtoReactionFeedback): string {
  const target = item.partQuote
    ? `on the part "${item.partQuote}" of your message "${item.quote}"`
    : `on: "${item.quote}"`;
  if (!item.emoji) {
    const prev = item.previousEmoji ? `${item.previousEmoji} ` : "";
    return `- Removed ${prev}reaction ${target}`;
  }
  const meaning = CHAT_REACTION_MEANINGS[item.emoji];
  if (item.previousEmoji && item.previousEmoji !== item.emoji) {
    return `- Changed reaction ${item.previousEmoji} → ${item.emoji} (${meaning}) ${target}`;
  }
  return `- ${item.emoji} (${meaning}) ${target}`;
}

/**
 * The turn-context lines that tell the CTO how the person reacted to its
 * messages since its last turn.
 */
export function ctoReactionFeedbackSection(list: readonly CtoReactionFeedback[]): string {
  if (!list.length) return "";
  return [
    "Reactions since your last turn. The person reacted to your messages; take each as feedback, not as a new message:",
    ...list.map(formatCtoReactionFeedbackLine),
    "Most need nothing back. After a 👎, change what that message got wrong, and ask in a line if you cannot tell what it was.",
  ].join("\n");
}

/**
 * The CTO chat's not-yet-told reactions: `pending` waits for a turn, and
 * `staged` is what the turn context being sent holds, so a send clears only
 * what it told.
 */
export type CtoReactionFeedbackQueue = {
  pending: CtoReactionFeedback[];
  staged: readonly CtoReactionFeedback[] | null;
};

/** Stages every pending reaction for the next send; returns its context lines. */
export function stageCtoReactionFeedback(queue: CtoReactionFeedbackQueue): string {
  const staged = queue.pending.slice();
  queue.staged = staged.length ? staged : null;
  return ctoReactionFeedbackSection(staged);
}

/**
 * Settles a send: when it delivered the reactions section, the staged
 * reactions leave the list. A reaction that came in after the context was
 * built waits for the next send. Returns the reactions it took off the list.
 */
export function settleCtoReactionFeedback(queue: CtoReactionFeedbackQueue, delivered: boolean): CtoReactionFeedback[] {
  const staged = delivered ? queue.staged : null;
  queue.staged = null;
  if (!staged) return [];
  const told = new Set(staged);
  queue.pending = queue.pending.filter((item) => !told.has(item));
  return staged.slice();
}

/**
 * Puts back the reactions a send took off the list when the provider then
 * refused the send. A newer reaction on the same message/part stays instead.
 */
export function restoreCtoReactionFeedback(queue: CtoReactionFeedbackQueue, told: readonly CtoReactionFeedback[]): void {
  const newer = new Set(queue.pending.map((item) => feedbackIdentity(item.targetKey, item.partId)));
  queue.pending = [...told.filter((item) => !newer.has(feedbackIdentity(item.targetKey, item.partId))), ...queue.pending];
}

/** The pending list as the chat state saved it; entries that do not parse are dropped. */
export function parseCtoReactionFeedback(value: readonly unknown[]): CtoReactionFeedback[] {
  const list: CtoReactionFeedback[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { targetKey, emoji, previousEmoji, quote, partId, partQuote } = entry as Record<string, unknown>;
    const isRemoval = emoji === null;
    const normalized = isRemoval ? null : normalizeChatReactionEmoji(emoji);
    const normalizedPrev = previousEmoji == null ? null : normalizeChatReactionEmoji(previousEmoji);
    if (typeof targetKey === "string" && targetKey && (isRemoval || normalized) && typeof quote === "string") {
      list.push({
        targetKey,
        emoji: normalized,
        ...(normalizedPrev ? { previousEmoji: normalizedPrev } : {}),
        quote,
        ...(typeof partId === "string" && partId && typeof partQuote === "string" && partQuote
          ? { partId, partQuote }
          : {}),
      });
    }
  }
  return list;
}
