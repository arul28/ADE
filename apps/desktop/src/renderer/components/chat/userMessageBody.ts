/**
 * What a user-message row shows, decided once.
 *
 * The transcript renderer draws a user-message row from this, and find (⌘F)
 * searches the same text, so the two cannot drift: a branch added here is a
 * branch both of them take. Pure: no React, no components.
 */
import { hostContinuationReasonLabel, type AgentChatEvent } from "../../../shared/types/chat";
import {
  formatChatOutputContextForCopy,
  splitChatOutputContextSegments,
  unwrapCtoMidTaskText,
  type ChatOutputContextSegment,
} from "../../../shared/chatOutputContext";
import { parseThreadReviewBlock, type ParsedThreadReviewComment } from "../../../shared/threadComments";
import { BRAND } from "../../../shared/brand";

type UserMessageEvent = Extract<AgentChatEvent, { type: "user_message" }>;
type BoardMove = NonNullable<NonNullable<UserMessageEvent["metadata"]>["boardMove"]>;
type PrWatchWake = NonNullable<NonNullable<UserMessageEvent["metadata"]>["prWatchWake"]>;
type TerminalWatchWake = NonNullable<NonNullable<UserMessageEvent["metadata"]>["terminalWatchWake"]>;
/** A watch wake (PR or terminal): only its id and card are drawn. */
type WatchWake = { watchId: string; card: NonNullable<PrWatchWake["card"] | TerminalWatchWake["card"]> };

type UserMessageBody =
  /** A board move ADE sent on the user's behalf: one centred line, not a bubble. */
  | { kind: "board-move"; move: BoardMove; line: string }
  /** ADE woke the agent for a PR change or terminal output: a card, with the agent's text folded away. */
  | { kind: "wake-card"; wake: WatchWake }
  /** A hidden prompt (a brief, a handoff): only its short display line shows. */
  | { kind: "brief"; text: string }
  /** A send that carried thread comments: the review card, then what the user typed. */
  | { kind: "review"; comments: ParsedThreadReviewComment[]; typed: string }
  /** What the user typed, which may hold "Add to chat" quotes (`UserTypedText`). */
  | { kind: "typed"; text: string }
  /** Plain or markdown text. */
  | { kind: "text"; text: string; markdown: boolean }
  /** Leading context chips (iOS) and/or quote cards, then the rest as plain text. */
  | { kind: "chips"; chips: string[]; rest: string; segments: ChatOutputContextSegment[] | null }
  /**
   * A message another agent, an automation, a scheduled wake, or ADE itself
   * sent. Not the reader speaking, and often long and repeated, so it folds to
   * one line.
   */
  | { kind: "folded"; fold: FoldedMessage };

export type FoldedMessageSource = "agent" | "bot" | "automation" | "schedule" | "ade";

export type FoldedMessage = {
  source: FoldedMessageSource;
  /** Who sent it: the sending chat's title, the automation's name, or the kind of schedule. */
  sender: string;
  /** The first line worth reading, for the folded row. */
  preview: string;
  /** Everything the agent received, for the open row. */
  text: string;
  markdown: boolean;
  /** The chat that sent it, when it is a chat this one can open. */
  fromSessionId: string | null;
  /**
   * A DAEX scout wrote it (`sentBy.kind === "bot"`): its id and the look the
   * host saved with the row, so the row draws the scout's face and name.
   * `reply` marks its answer to an ask this chat made (`botReply`).
   */
  bot?: { botId: string; look: { animal: string; color: string } | null; reply: boolean };
};

const SCHEDULE_SENDER: Record<string, string> = {
  cron: "Scheduled task",
  loop: "Loop",
  wakeup: "Scheduled wake-up",
};

/** The first non-empty line, without markdown heading or list marks. */
function firstLine(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/, "").trim();
    if (line.length) return line;
  }
  return "";
}

const STALL_NUDGE_INSTRUCTIONS_RE = /\r?\n\r?\nFix what is not the person's call by steering the chat[\s\S]*$/i;

/** Removes internal scout-instruction footer from a stall nudge before showing it to the person. */
export function stripCtoStallNudgeInstructions(text: string): string {
  const cleaned = text.replace(STALL_NUDGE_INSTRUCTIONS_RE, "").trimEnd();
  return cleaned || text;
}

function foldedMessage(event: UserMessageEvent): FoldedMessage | null {
  const metadata = event.metadata;
  if (!metadata) return null;
  const text = event.text;
  const shown = event.displayText?.trim() || "";
  // The preview is the display line, unless it only repeats the sender; then
  // the prompt itself.
  const make = (
    source: FoldedMessageSource,
    sender: string,
    fromSessionId: string | null,
    line = shown,
  ): FoldedMessage => ({
    source,
    sender,
    preview: firstLine((line !== sender && line) || text),
    text,
    markdown: userTextLooksLikeMarkdown(text),
    fromSessionId,
  });
  // A scout's answer to this chat's ask, or a scout asking (on a scout's own
  // page): drawn as that scout, never as the reader.
  const botReply = metadata.botReply;
  const sentBy = metadata.sentBy;
  if (botReply && typeof botReply.botId === "string") {
    const name = typeof botReply.name === "string" && botReply.name.trim() ? botReply.name.trim() : botReply.botId;
    return { ...make("bot", name, null), bot: { botId: botReply.botId, look: botReply.look ?? null, reply: true } };
  }
  if (sentBy?.kind === "bot" && typeof sentBy.botId === "string") {
    const name = typeof sentBy.name === "string" && sentBy.name.trim() ? sentBy.name.trim() : sentBy.botId;
    return { ...make("bot", name, null), bot: { botId: sentBy.botId, look: null, reply: false } };
  }
  const relay = metadata.agentRelay;
  if (relay && typeof relay.fromSessionId === "string") {
    const title = typeof relay.fromTitle === "string" ? relay.fromTitle.trim() : "";
    return make("agent", title || "Another agent", relay.fromSessionId);
  }
  const automation = metadata.automationRun;
  if (automation && typeof automation.name === "string") {
    // A bound chat's display line is "Rule · what set it off"; the rule is
    // already the sender, so the preview keeps only what set it off.
    const name = automation.name.trim() || "Automation";
    const trigger = shown.startsWith(`${name} · `) ? shown.slice(name.length + 3) : shown;
    return make("automation", name, null, trigger);
  }
  const wake = metadata.scheduledWake;
  if (wake && typeof wake.kind === "string") {
    // The "Woke on schedule" divider above already names the reason, so the
    // row previews the prompt itself.
    return make("schedule", SCHEDULE_SENDER[wake.kind] ?? "Scheduled wake-up", null);
  }
  // ADE wrote it (a recovery resume, a status check, a wake): never the
  // reader's bubble. The row says why; the words the agent read open below.
  const continuation = metadata.hostContinuation;
  if (continuation && typeof continuation.reason === "string") {
    // The host's line when it sent one, else this build's (`HOST_CONTINUATION_REASON_LABEL`).
    const reason = continuation.label?.trim() || hostContinuationReasonLabel(continuation.reason);
    const displayBody = continuation.reason === "cto_stall_nudge"
      ? stripCtoStallNudgeInstructions(text)
      : text;
    const fold = make("ade", BRAND.NAME, null);
    return {
      ...fold,
      text: displayBody,
      markdown: userTextLooksLikeMarkdown(displayBody),
      ...(reason ? { preview: reason } : {}),
    };
  }
  return null;
}

const MARKDOWN_HEADING_LINE = /^#{1,6}\s+\S/m;
const MARKDOWN_FENCE_LINE = /^\s*(```|~~~)/m;
const MARKDOWN_LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\S/gm;

/**
 * True when a user message is a markdown DOCUMENT (a handoff brief, a pasted
 * spec), not a chat line that happens to contain an asterisk. Such a message
 * renders as formatted markdown; everything else keeps its exact text.
 */
export function userTextLooksLikeMarkdown(text: string): boolean {
  if (text.length < 80) return false;
  if (MARKDOWN_HEADING_LINE.test(text) || MARKDOWN_FENCE_LINE.test(text)) return true;
  return (text.match(MARKDOWN_LIST_LINE)?.length ?? 0) >= 3;
}

/** The send carried a pasted-text prompt file: `text` holds it, `displayText` is what was typed. */
export function userMessageHasPastedPrompt(event: UserMessageEvent): boolean {
  return event.attachments?.some(
    (attachment) => attachment.type === "file" && attachment.intent === "user_prompt",
  ) === true;
}

/**
 * Mirror the cyan chip pill the composer renders when an iOS-inspect packet is
 * staged. Sent user messages keep the same backtick-wrapped label tokens at the
 * front of `event.text`, so they are re-promoted to the same chip treatment.
 * Without this they render as inline-code-styled text and reviewers can't tell
 * the message actually carried packet context. Only when the closing backtick
 * is followed by a token boundary; adjacent text (`ctx`message) stays code.
 */
function parseLeadingIosContextChips(text: string): { chips: string[]; rest: string } {
  const chips: string[] = [];
  let i = 0;
  while (i < text.length && text[i] === "`") {
    const close = text.indexOf("`", i + 1);
    if (close === -1) break;
    const inner = text.slice(i + 1, close);
    if (!inner.length || inner.includes("`") || inner.includes("\n")) break;
    const next = text[close + 1];
    const atValidBoundary =
      next === undefined
      || next === " "
      || next === "\t"
      || next === "\n"
      || next === ","
      || next === "."
      || next === ":"
      || next === ";";
    if (!atValidBoundary) break;
    chips.push(inner);
    i = close + 1;
    if (next === " ") {
      i += 1;
      continue;
    }
    break;
  }
  return { chips, rest: text.slice(i) };
}

export function resolveUserMessageBody(event: UserMessageEvent): UserMessageBody {
  const boardMove = event.metadata?.boardMove;
  if (boardMove) return { kind: "board-move", move: boardMove, line: event.displayText?.trim() || event.text };
  const wake = event.metadata?.prWatchWake ?? event.metadata?.terminalWatchWake;
  if (wake?.card) return { kind: "wake-card", wake: { watchId: wake.watchId, card: wake.card } };
  // A hidden prompt keeps its brief: its display line is the whole point.
  const fold = event.metadata?.hideFullPrompt === true ? null : foldedMessage(event);
  if (fold) return { kind: "folded", fold };
  const displayText = event.displayText?.trim() ? unwrapCtoMidTaskText(event.displayText.trim()) : "";
  const unwrappedText = unwrapCtoMidTaskText(event.text);
  if (event.metadata?.hideFullPrompt === true) return { kind: "brief", text: displayText };
  const pastedPrompt = userMessageHasPastedPrompt(event);
  const review = parseThreadReviewBlock(unwrappedText) ?? (displayText ? parseThreadReviewBlock(displayText) : null);
  if (review) {
    const displayWithoutReview = displayText ? (parseThreadReviewBlock(displayText)?.rest.trim() ?? displayText) : "";
    return {
      kind: "review",
      comments: review.comments,
      typed: pastedPrompt ? displayWithoutReview : displayWithoutReview || review.rest.trim(),
    };
  }
  // `text` is what the provider received (mention blocks expanded, or the
  // scout mid-task instruction wrapper); `displayText` is what the user typed.
  // Show only what they typed, while still parsing quotes (`<ade-chat-context>`)
  // and leading iOS context chips inside it.
  if (pastedPrompt) return { kind: "typed", text: displayText };
  const visibleText = displayText && displayText !== event.text.trim() ? displayText : unwrappedText;
  const parsed = parseLeadingIosContextChips(visibleText);
  const segments = splitChatOutputContextSegments(parsed.rest);
  const hasOutputContext = segments.some((segment) => segment.kind === "context");
  if (!parsed.chips.length && !hasOutputContext) {
    return { kind: "text", text: visibleText, markdown: userTextLooksLikeMarkdown(visibleText) };
  }
  return { kind: "chips", chips: parsed.chips, rest: parsed.rest, segments: hasOutputContext ? segments : null };
}

/**
 * Plain text the user bubble's Copy button puts on the clipboard: never leaks
 * hidden prompts, raw `<ade-chat-context>` / `<ade-review>` tags, or the scout
 * mid-task wrapper.
 */
export function userMessageCopyText(event: UserMessageEvent): string {
  const hasPastedPrompt = userMessageHasPastedPrompt(event);
  const displayText = event.displayText?.trim() ? unwrapCtoMidTaskText(event.displayText.trim()) : "";
  if (event.metadata?.hideFullPrompt === true || hasPastedPrompt) {
    return formatChatOutputContextForCopy(displayText);
  }
  const raw = displayText || unwrapCtoMidTaskText(event.text);
  const review = parseThreadReviewBlock(raw) ?? parseThreadReviewBlock(unwrapCtoMidTaskText(event.text));
  if (review) {
    const displayTyped = displayText ? (parseThreadReviewBlock(displayText)?.rest.trim() ?? displayText) : review.rest.trim();
    const typed = formatChatOutputContextForCopy(displayTyped);
    if (typed) return typed;
    return review.comments
      .map((comment) => (comment.quote ? `> ${comment.quote}\n${comment.note}` : comment.note))
      .join("\n\n");
  }
  return formatChatOutputContextForCopy(raw);
}

/** Text of quote segments as the row draws them: quotes, then the typed runs. */
function segmentsText(segments: readonly ChatOutputContextSegment[]): string {
  return segments.map((segment) => (segment.kind === "context" ? segment.quote : segment.text)).join("\n");
}

/** The row's searchable text and whether it is drawn as markdown; null when it shows none. */
export function userMessageBodySearchText(body: UserMessageBody): { text: string; markdown: boolean } | null {
  switch (body.kind) {
    case "board-move":
      return body.line ? { text: body.line, markdown: false } : null;
    case "wake-card":
      // The card is ADE's chrome; the agent's text is folded away.
      return null;
    case "brief":
      return { text: body.text, markdown: false };
    case "review":
    case "typed": {
      const text = body.kind === "review" ? body.typed : body.text;
      const segments = splitChatOutputContextSegments(text);
      return segments.some((segment) => segment.kind === "context")
        ? { text: segmentsText(segments), markdown: false }
        : { text, markdown: userTextLooksLikeMarkdown(text) };
    }
    case "text":
      return { text: body.text, markdown: body.markdown };
    case "chips":
      return { text: [...body.chips, body.segments ? segmentsText(body.segments) : body.rest].join("\n"), markdown: false };
    case "folded":
      // What the folded row shows; the full text is behind a click.
      return { text: `${body.fold.sender}\n${body.fold.preview}`, markdown: false };
  }
}
