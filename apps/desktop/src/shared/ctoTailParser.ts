import type { AgentChatEventEnvelope } from "./types";

/**
 * Parses `formatConversationTranscript` text (`User: …` / `Assistant: …`,
 * carried in `CtoAccountCopy.tail`) into clean synthetic chat envelopes.
 *
 * Used in two places:
 * 1. Brain (`botTranscriptTransfer.ts`): offline-old-home fallback when
 *    neither a live peer nor an account saved chat can be reached during a move.
 * 2. Renderer (`botAgentChatApi.ts`): resting DAEX Cloud scout before its new
 *    cloud computer has booted and uploaded its first saved chat part, so a
 *    scout moved to DAEX Cloud never shows a blank first-run welcome.
 */
export function parseCtoCopyTailEnvelopes(
  tail: string,
  options: {
    sessionId: string;
    savedAt?: string | null;
    fromName?: string | null;
    sourceSessionId?: string;
    handoffId?: string;
    includeNotice?: boolean;
  },
): AgentChatEventEnvelope[] {
  const trimmed = tail.trim();
  if (!trimmed) return [];
  const entries: Array<{ role: "user" | "assistant"; text: string }> = [];
  let current: { role: "user" | "assistant"; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const text = current.lines.join("\n").trim();
    if (text) entries.push({ role: current.role, text });
    current = null;
  };
  for (const rawLine of trimmed.split(/\r?\n/)) {
    if (/^Earlier, on [^:\n]+:\s*$/.test(rawLine.trim())) continue;
    const userMatch = /^User:\s?(.*)$/.exec(rawLine);
    if (userMatch) {
      flush();
      current = { role: "user", lines: [userMatch[1] ?? ""] };
      continue;
    }
    const assistantMatch = /^Assistant:\s?(.*)$/.exec(rawLine);
    if (assistantMatch) {
      flush();
      current = { role: "assistant", lines: [assistantMatch[1] ?? ""] };
      continue;
    }
    if (current) current.lines.push(rawLine);
  }
  flush();
  if (!entries.length) return [];

  const parsedSavedAt = options.savedAt ? Date.parse(options.savedAt) : Number.NaN;
  const baseMs = Number.isFinite(parsedSavedAt) ? parsedSavedAt : Date.now();
  const startMs = Math.max(0, baseMs - (entries.length + 1) * 1_000);
  const rawSourceSessionId = options.sourceSessionId || options.sessionId;
  // Give synthetic tail events their own stable identity scoped to this tail
  // snapshot so they never collide with real session sequence numbers or skip
  // newer messages from a subsequent tail snapshot of the same session.
  const sourceSessionId = `${rawSourceSessionId}:tail:${options.savedAt?.trim() || "snapshot"}`;
  const envelopes: AgentChatEventEnvelope[] = [];
  let seq = 0;
  const push = (event: AgentChatEventEnvelope["event"], offsetIndex: number) => {
    seq += 1;
    envelopes.push({
      sessionId: options.sessionId,
      timestamp: new Date(startMs + offsetIndex * 1_000).toISOString(),
      sequence: seq,
      event,
      provenance: {
        providerOrigin: "cto_copy_tail",
        sourceSessionId,
        sourceSequence: seq,
        ...(options.handoffId ? { crossMachineHandoffId: options.handoffId } : {}),
      },
    } as AgentChatEventEnvelope);
  };

  if (options.includeNotice !== false) {
    const where = options.fromName?.trim() || "its previous computer";
    push({
      type: "system_notice",
      noticeKind: "info",
      message: `Showing the recent conversation brought from ${where}.`,
    }, 0);
  }

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.role === "user") {
      push({ type: "user_message", text: entry.text }, index + 1);
    } else {
      push({ type: "text", text: entry.text }, index + 1);
      push({ type: "done", turnId: `tail-${index + 1}`, status: "completed" }, index + 1);
    }
  }
  return envelopes;
}
