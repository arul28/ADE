/** Small text readers the signal sources share: a payload field, a clipped line, a Work-row subtitle. */

/** A non-empty string field of a hook or event payload, trimmed; null otherwise. */
export function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `text` on one line, cut to `max` characters with an ellipsis. */
export function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** How long an agent CLI's Work-row subtitle (a reply's or a prompt's line) may be. */
export const AGENT_CLI_SUBTITLE_MAX_CHARS = 140;

/**
 * The line of a reply or a prompt an agent CLI's Work row shows: its first
 * line that reads as words, without markdown marks, clipped. Code blocks,
 * rules and table borders are skipped; a line with fewer than two letters is
 * no line. Null when nothing qualifies.
 *
 * An agent CLI's subtitle comes only from text the CLI hands DAEX this way
 * (a hook, a server event) or from what the person typed, never from its
 * screen: a TUI draws in pieces, so a line read back from it is a fragment.
 */
export function agentCliSubtitleLine(text: string | null | undefined): string | null {
  if (!text) return null;
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^[-*_=|:\s]+$/.test(trimmed)) continue;
    const line = trimmed
      .replace(/^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)]\s+)+/u, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if ((line.match(/\p{L}/gu)?.length ?? 0) < 2) continue;
    return clip(line, AGENT_CLI_SUBTITLE_MAX_CHARS);
  }
  return null;
}
