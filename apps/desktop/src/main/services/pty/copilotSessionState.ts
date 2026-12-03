import fs from "node:fs";
import path from "node:path";

/**
 * A Copilot CLI terminal's own event log, read for what its hooks leave out.
 * Copilot CLI 1.0.117 writes each session to
 * `<COPILOT_HOME>/session-state/<session-id>/events.jsonl`, one
 * `{ type, id, timestamp, data }` row per event (`copilot help config`):
 *
 * - `assistant.message` carries the reply's text in `data.content` (empty
 *   for a step that only calls tools); `data.parentToolCallId` marks a
 *   subagent's row. `user.message` is a prompt (`data.source` "autopilot" is
 *   Copilot's own keep-going turn). Its `agentStop` hook carries no reply.
 * - `permission.requested` is written when Copilot settles on asking: at
 *   once in manual mode, after the Assisted judge (`data.
 *   assistedApprovalAssessment.recommendation` "approve" or
 *   "requireApproval") in Assisted mode, which took about 3 s live. Its
 *   `permission.completed` (same `data.requestId`) follows the decision: at
 *   once for the judge's yes (`decisionSource: "assisted_approval"` on
 *   1.0.117, none before), on the person's answer otherwise
 *   (`decisionSource: "human_response"`). Either way the request is decided,
 *   so the state below reads only whether a `completed` row exists; who
 *   decided does not change it. The `permissionRequest`
 *   hook fires before the judge runs, so it alone cannot tell an ask from a
 *   call the judge lets through. `tool.execution_start` comes before the
 *   permission rows, so a tool's start says nothing about its approval.
 *
 * Only the file's tail is read, and only at a turn's end or while an ask is held.
 */

/** Enough of the log's end for the last turn's rows; an `assistant.message` with reasoning runs to a few KB. */
const COPILOT_EVENTS_TAIL_BYTES = 256 * 1024;

/** The event log of one Copilot session, or null for an id that is not a plain id. */
export function copilotSessionEventsPath(home: string, sessionId: string): string | null {
  const id = sessionId.trim();
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  return path.join(home, "session-state", id, "events.jsonl");
}

/** The complete lines of the log's tail, oldest first; null when the file cannot be read. */
export async function readCopilotEventsTail(home: string, sessionId: string): Promise<string[] | null> {
  const filePath = copilotSessionEventsPath(home, sessionId);
  if (!filePath) return null;
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const stat = await handle.stat();
    const length = Math.min(stat.size, COPILOT_EVENTS_TAIL_BYTES);
    if (length <= 0) return [];
    const offset = stat.size - length;
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/u);
    // The first line of a cut tail is a fragment.
    if (offset > 0) lines.shift();
    return lines.filter((line) => line.trim().length > 0);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

type CopilotEventRow = { type: string; timestamp: string | null; data: Record<string, unknown> };

function parseCopilotEventRow(line: string): CopilotEventRow | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.type !== "string") return null;
    const data = record.data && typeof record.data === "object" ? record.data as Record<string, unknown> : {};
    return { type: record.type, timestamp: typeof record.timestamp === "string" ? record.timestamp : null, data };
  } catch {
    return null;
  }
}

/**
 * The text of the newest reply of the main agent since the person's last
 * prompt, from the log's lines (oldest first). Null when the prompt is newer
 * than any reply (the answer is not written yet) or nothing qualifies.
 */
export function copilotLastReplyFromEvents(lines: readonly string[]): string | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    // Cheap gate before a parse: most rows are neither.
    if (!line.includes("\"assistant.message\"") && !line.includes("\"user.message\"")) continue;
    const row = parseCopilotEventRow(line);
    if (!row || typeof row.data.parentToolCallId === "string") continue;
    if (row.type === "user.message") {
      const source = row.data.source;
      if (source == null || source === "user") return null;
      continue;
    }
    if (row.type !== "assistant.message") continue;
    const content = typeof row.data.content === "string" ? row.data.content.trim() : "";
    if (content) return content;
  }
  return null;
}

/**
 * Where Copilot's permission requests written since `sinceMs` stand:
 * `asking` while one waits on the person, `decided` when every one was
 * decided (the judge's yes, or an answer), `none` when none was written yet
 * (the Assisted judge still runs, or the call needed no ask).
 */
export function copilotPermissionStateFromEvents(lines: readonly string[], sinceMs: number): "asking" | "decided" | "none" {
  const completed = new Set<string>();
  let decided = false;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.includes("\"permission.")) continue;
    const row = parseCopilotEventRow(line);
    if (!row) continue;
    const requestId = typeof row.data.requestId === "string" ? row.data.requestId : null;
    if (row.type === "permission.completed") {
      if (requestId) completed.add(requestId);
      continue;
    }
    if (row.type !== "permission.requested") continue;
    const at = row.timestamp ? Date.parse(row.timestamp) : Number.NaN;
    // Newest first: every request from here on is older than the ask held.
    if (Number.isFinite(at) && at < sinceMs) break;
    if (!requestId || !completed.has(requestId)) return "asking";
    decided = true;
  }
  return decided ? "decided" : "none";
}
