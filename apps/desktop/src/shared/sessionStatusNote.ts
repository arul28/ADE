/**
 * The status line the Work list shows. Six words is the guideline agents are
 * given, not an enforced cap: amputating word seven silently deletes the
 * decisive half of a note, so the only hard bound is the display budget of 72
 * characters.
 */
export const STATUS_NOTE_GUIDELINE_WORDS = 6;
export const MAX_STATUS_NOTE_CHARACTERS = 72;

/**
 * A summarizer that gave up instead of answering: "Incomplete context
 * provided", "Insufficient context for status", "Reviewing recent output; no
 * clear update" (live pass 15). It names no work, so a Work row keeps its
 * previous line rather than show it.
 */
const STATUS_LINE_NON_ANSWERS: readonly RegExp[] = [
  /^(?:incomplete|insufficient|limited|no|not enough|missing)\s+(?:context|information|info|details)(?:\s+(?:provided|available|given|to|for)\b|\s*$)/i,
  /\b(?:insufficient|incomplete|not enough)\s+(?:context|information|info)\b(?!\s*(?:error|errors|check|warning|handling|message))/i,
  /\bno\s+(?:clear|new|meaningful|discernible|visible)\s+(?:update|progress|status|activity)\b/i,
  /\b(?:unable|cannot|can't|could not|couldn't)\s+(?:to\s+)?(?:determine|infer|summari[sz]e|assess)\b/i,
  /^reviewing\s+(?:the\s+)?(?:recent|latest|prior)\s+(?:output|messages|activity|conversation)\b/i,
  /^(?:unknown|unclear|n\/?a|none|no status|status unknown|no updates?|nothing to report)$/i,
];

export function isStatusLineNonAnswer(value: string): boolean {
  const text = value.trim().replace(/[.!…]+$/u, "");
  if (!text) return false;
  return STATUS_LINE_NON_ANSWERS.some((pattern) => pattern.test(text));
}

export function normalizeSessionStatusNote(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;

  const summary = raw.split(/\s+/).join(" ");
  const characters = Array.from(summary);
  if (characters.length > MAX_STATUS_NOTE_CHARACTERS) {
    return `${characters.slice(0, MAX_STATUS_NOTE_CHARACTERS - 1).join("")}…`;
  }
  return summary;
}
