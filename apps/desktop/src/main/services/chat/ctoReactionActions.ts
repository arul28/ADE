import type { ChatReactionEmoji } from "../../../shared/types/chat";

/**
 * Short settle window before an actionable reaction (👍 approval / 👎 stop)
 * starts or interrupts a scout turn, so changing or undoing a reaction right
 * away never fires two turns.
 */
export const CTO_REACTION_ACTION_DEBOUNCE_MS = 1_200;

export type CtoReactionActionDecision = "approve" | "stop_and_ask" | "cancel" | "none";

/**
 * Strip code blocks, inline code, and URLs so query strings (`?foo=1`) or
 * TypeScript optional syntax (`foo?: string`) never look like a question.
 */
function stripNonProseForQuestionCheck(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/gi, " ");
}

/**
 * True when the scout's message (or the reacted-to part of it) asks the person
 * a question that a 👍 can reasonably answer as "yes, go ahead".
 *
 * Statements with no question ("Done.", "I opened PR #12.") return false so 👍
 * on a regular status update stays quiet acknowledgment.
 */
export function assistantTextInvitesApproval(text: string): boolean {
  const prose = stripNonProseForQuestionCheck(text).trim();
  if (!prose) return false;
  // Inspect the tail of a long reply (last two non-empty paragraphs or ~480 chars)
  // so an incidental earlier rhetorical question doesn't falsely trigger on a statement ending.
  const paragraphs = prose.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const tail = paragraphs.slice(-2).join("\n\n").slice(-480);
  // Look for a real question mark terminating a clause/sentence (followed by end, quote, paren, or whitespace).
  return /\S\?(?:["'”’)\]]|\s|$)/.test(tail);
}

/**
 * Decides what (if any) autonomous scout action a person's reaction triggers.
 *
 * - `👍` on the scout's newest reply (with no newer person message after it and
 *   no turn running) counts as "yes" and starts work ONLY when the message (or
 *   the reacted-to part) asks a question.
 * - `👎` on the scout's newest reply or while the scout is actively working
 *   interrupts / asks briefly what went wrong.
 * - Removing a reaction or picking any other emoji cancels any pending debounced
 *   action and stays quiet feedback.
 */
export function decideCtoReactionAction(input: {
  emoji: ChatReactionEmoji | null;
  isNewestAssistantMessage: boolean;
  hasNewerPersonMessage: boolean;
  turnActive: boolean;
  /** True while any tool-permission request or structured-input card is awaiting approval. */
  hasPendingInput?: boolean;
  messageText: string;
  partQuote?: string | null;
}): CtoReactionActionDecision {
  if (!input.emoji) return "cancel";
  if (input.emoji === "👍") {
    // A 👍 can ONLY answer the scout's own latest unanswered question — never
    // approve a tool-permission request or structured-input card.
    if (
      input.isNewestAssistantMessage
      && !input.hasNewerPersonMessage
      && !input.turnActive
      && !input.hasPendingInput
    ) {
      const basis = input.partQuote?.trim() ? input.partQuote : input.messageText;
      if (assistantTextInvitesApproval(basis)) return "approve";
    }
    return "cancel";
  }
  if (input.emoji === "👎") {
    if (input.turnActive || (input.isNewestAssistantMessage && !input.hasNewerPersonMessage)) {
      return "stop_and_ask";
    }
    return "cancel";
  }
  return "cancel";
}

export function buildCtoReactionActionPrompt(
  action: "approve" | "stop_and_ask",
  target: { quote: string; partQuote?: string | null },
): string {
  const partQuote = target.partQuote?.trim();
  if (action === "approve") {
    return partQuote
      ? `The person reacted with 👍 to this part of your last message: "${partQuote}". Treat that as "yes, go ahead" and proceed now.`
      : `The person reacted with 👍 to your last question ("${target.quote}"). Treat that as "yes, go ahead" and proceed now.`;
  }
  return partQuote
    ? `The person reacted with 👎 to this part of your message: "${partQuote}". Stop what you were doing for it, acknowledge briefly, and ask in one short sentence what went wrong or what they want changed.`
    : `The person reacted with 👎 to your message ("${target.quote}"). Stop what you were doing for it, acknowledge briefly, and ask in one short sentence what went wrong or what they want changed.`;
}
