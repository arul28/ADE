/**
 * An Antigravity subagent's own transcript (`AcpDialect.storedSubagentTranscript`),
 * read from the child's conversation log on the chat's machine.
 *
 * A subagent card's id is the child's conversation id (`antigravityChildWork.ts`),
 * and agy writes the child's whole run to its own log
 * (`antigravitySessionLog.ts`): its thinking, replies, tool calls and their
 * results. agy never sends those over ACP, so the log is the only source. It
 * is a file, so it reads the same while the child runs, after it finished,
 * and with the chat's agy process closed; each read sees what agy wrote last,
 * a closing reply written after the child reported back included.
 *
 * Only a subagent's log is served (its first step is its parent's message),
 * never a top-level conversation. The read is bounded: the newest steps up to
 * a byte budget, oldest first; a log longer than that says its start is cut.
 */

import type { AgentChatEvent, AgentChatSubagentTranscriptMessage } from "../../../../../shared/types";
import type { AcpStoredSubagentTranscript } from "../acpHostTypes";
import {
  antigravityConversationFile,
  readAntigravityConversationMeta,
  readAntigravityStepsBeforeAsync,
  type AntigravityStep,
} from "./antigravitySessionLog";

/** Steps read from the end of a child's log. */
const TRANSCRIPT_STEP_LIMIT = 2_000;
/** Payload bytes held for one read; the response is byte-bounded again later. */
const TRANSCRIPT_MAX_BYTES = 4 * 1024 * 1024;
const ERROR_TEXT_LIMIT = 1_000;

function parseToolArgs(args: string): unknown {
  if (!args.trim()) return {};
  try {
    return JSON.parse(args) as unknown;
  } catch {
    return args;
  }
}

/** An error step's payload is protobuf around the message: keep the readable text. */
function errorText(raw: string): string {
  const flat = raw.replace(/[\p{Cc}�]+/gu, " ").replace(/\s+/g, " ").trim();
  return flat.length > ERROR_TEXT_LIMIT ? `${flat.slice(0, ERROR_TEXT_LIMIT - 1)}…` : flat;
}

function toolResultStatus(status: Extract<AntigravityStep, { kind: "tool" }>["status"]): "completed" | "failed" | "interrupted" | null {
  switch (status) {
    case "done": return "completed";
    case "failed": return "failed";
    case "cancelled": return "interrupted";
    // Still running, or waiting on an approval: the call shows as running.
    default: return null;
  }
}

/** One transcript row of a child's log. */
function row(
  childId: string,
  role: AgentChatSubagentTranscriptMessage["type"],
  id: string,
  event: AgentChatEvent,
  atMs: number | null = null,
  text?: string,
): AgentChatSubagentTranscriptMessage {
  return {
    type: role,
    uuid: `antigravity:${childId}:${id}`,
    sessionId: childId,
    parentToolUseId: null,
    message: event,
    ...(text ? { text } : {}),
    ...(atMs ? { timestamp: new Date(atMs).toISOString() } : {}),
  };
}

/** A child's log steps, oldest first, as transcript rows. */
function mapAntigravitySubagentSteps(
  steps: readonly AntigravityStep[],
  childId: string,
): AgentChatSubagentTranscriptMessage[] {
  const rows: AgentChatSubagentTranscriptMessage[] = [];
  const calls = new Set<string>();
  const push = (
    role: AgentChatSubagentTranscriptMessage["type"],
    id: string,
    event: AgentChatEvent,
    atMs: number | null = null,
    text?: string,
  ) => {
    rows.push(row(childId, role, id, event, atMs, text));
  };
  const toolCall = (call: { id: string; name: string; args: string }, fallbackId: string, atMs: number | null): string => {
    const itemId = call.id || fallbackId;
    if (!calls.has(itemId)) {
      calls.add(itemId);
      push("assistant", `${itemId}:call`, { type: "tool_call", tool: call.name, args: parseToolArgs(call.args), itemId }, atMs);
    }
    return itemId;
  };

  for (const step of steps) {
    switch (step.kind) {
      case "message":
      case "user": {
        // A message: the parent's task (the log's first step), a later
        // message to the child, or a user step.
        const text = (step.kind === "message" ? step.content || step.title : step.text).trim();
        if (text) push("user", `${step.idx}:${step.kind}`, { type: "user_message", text, messageId: `${childId}:${step.idx}` }, null, text);
        break;
      }
      case "reply": {
        const thinking = step.thinking.trim();
        if (thinking) {
          push("assistant", `${step.idx}:thinking`, { type: "reasoning", text: thinking, itemId: `${childId}:${step.idx}:thinking` }, step.atMs);
        }
        const text = step.text.trim();
        if (text) {
          push("assistant", `${step.idx}:text`, { type: "text", text, messageId: `${childId}:${step.idx}:text` }, step.atMs, text);
        }
        step.toolCalls.forEach((call, index) => toolCall(call, `${childId}:${step.idx}:tool:${index}`, step.atMs));
        break;
      }
      case "tool": {
        // The reply that made the call may be past the read's start, or not name an id.
        const itemId = toolCall(step.toolCall, `${childId}:${step.idx}:tool`, step.atMs);
        const status = toolResultStatus(step.status);
        if (status) {
          push("assistant", `${step.idx}:result`, {
            type: "tool_result",
            tool: step.toolCall.name,
            result: step.text,
            itemId,
            status,
          }, step.atMs);
        }
        break;
      }
      case "error": {
        const message = errorText(step.text);
        if (message) push("system", `${step.idx}:error`, { type: "error", message, itemId: `${childId}:${step.idx}:error` }, null, message);
        break;
      }
      default:
        break;
    }
  }
  return rows;
}

/**
 * Reads one child's transcript; `[]` when the id names no subagent log on
 * this machine. The steps are read in pages that give the event loop back
 * (`readAntigravityStepsBeforeAsync`), so a long log never holds the process.
 */
export async function readAntigravitySubagentTranscript(
  childId: string,
  cliDir?: string,
  signal?: AbortSignal,
): Promise<AgentChatSubagentTranscriptMessage[]> {
  const file = antigravityConversationFile(childId, cliDir);
  if (!file) return [];
  if (readAntigravityConversationMeta(file)?.isSubagent !== true) return [];
  const read = await readAntigravityStepsBeforeAsync(file, null, TRANSCRIPT_STEP_LIMIT, TRANSCRIPT_MAX_BYTES, signal);
  if (!read || signal?.aborted) return [];
  const steps = read.rows.map((entry) => entry.step).reverse();
  const rows = mapAntigravitySubagentSteps(steps, childId);
  if (read.more && rows.length) {
    const notice = "Earlier steps of this subagent are not shown.";
    rows.unshift(row(
      childId,
      "system",
      "cut",
      { type: "system_notice", noticeKind: "info", severity: "info", message: notice },
      null,
      notice,
    ));
  }
  return rows;
}

export const antigravityStoredSubagentTranscript: AcpStoredSubagentTranscript = async ({ subagentId, signal }) => {
  if (signal?.aborted) return [];
  return readAntigravitySubagentTranscript(subagentId, undefined, signal);
};
