import { formatCtoReactionFeedbackLine, type CtoReactionFeedback } from "./ctoReactionFeedback";

/**
 * Settle window after the person's last reaction change before waking the
 * scout silently, so reacting to several messages or changing/undoing a
 * reaction wakes the scout once (or not at all on a net no-op).
 */
export const CTO_REACTION_WAKE_DEBOUNCE_MS = 4_000;

/** Host-continuation reason for a silent reaction wake. */
export const CTO_REACTION_WAKE_REASON = "cto_reaction_wake" as const;

/**
 * Builds the silent background wake prompt for one or more settled reaction
 * changes (add, change, or remove).
 */
export function buildCtoReactionWakePrompt(items: readonly CtoReactionFeedback[]): string {
  const lines = items.map(formatCtoReactionFeedbackLine);
  return [
    "Silent reaction wake (the person sees nothing for this wake unless you reply, do visible work, or ask them something):",
    ...lines,
    "Decide whether this calls for action or a brief reply:",
    "- If it is a quiet acknowledgement or needs nothing back, call noReply immediately and write nothing.",
    "- If it clearly asks you to proceed (e.g. 👍 on a proposal/question), flags a problem (e.g. 👎), or points to a specific part to revisit, act or reply briefly.",
    "- Never treat a reaction as approval for a pending tool-permission or input card.",
  ].join("\n");
}
