import type { LaneCreator, LaneCreatorKind } from "./types/lanes";

const LANE_CREATOR_KINDS: ReadonlySet<LaneCreatorKind> = new Set(["person", "agent", "automation", "cli"]);
const LABEL_MAX_CHARS = 120;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

/**
 * A lane's creator from untrusted input (a caller's args, a stored row, a
 * peer's lane list): a known kind, and only the fields that kind uses, each
 * short. Anything else is null, which reads as unknown.
 */
export function normalizeLaneCreator(value: unknown): LaneCreator | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const kind = typeof record.kind === "string" ? record.kind.trim() as LaneCreatorKind : null;
  if (!kind || !LANE_CREATOR_KINDS.has(kind)) return null;
  const label = cleanText(record.label, LABEL_MAX_CHARS);
  if (kind === "agent") {
    return {
      kind,
      label,
      chatSessionId: cleanText(record.chatSessionId, 200),
      provider: cleanText(record.provider, 64),
    };
  }
  return kind === "automation" ? { kind, label } : { kind };
}

/** The creator stored in a lane row's `created_by_json`, or null for none or a bad value. */
export function parseLaneCreatorJson(raw: string | null | undefined): LaneCreator | null {
  if (!raw) return null;
  try {
    return normalizeLaneCreator(JSON.parse(raw));
  } catch {
    return null;
  }
}
