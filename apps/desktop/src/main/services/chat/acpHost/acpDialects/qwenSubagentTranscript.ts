/**
 * A Qwen subagent's own transcript (`AcpDialect.subagentTranscript`), read
 * from Qwen 0.29.1's bundle (`acpAgent`, `readAgentTrace`,
 * `buildSessionAgentsStatus`, `attachJsonlTranscriptWriter`); not yet checked
 * against a live subagent.
 *
 * 1. `qwen/status/session/agent_trace { sessionId }` answers `{ v, sessionId,
 *    nodes: [{ agentId, agentType, description, parentAgentId, rootAgentId,
 *    toolUseId?, status?, createdAt, … }], rootAgentIds, warnings }`. DAEX's
 *    row is the `agent` tool call (`createQwenSubagentTracker`), so the node
 *    whose `toolUseId` is the row's id names Qwen's agent id.
 * 2. `qwen/status/session/agents { sessionId }` answers `{ v, sessionId, now,
 *    tasks: [{ kind: "agent", id, toolUseId?, outputFile, … }] }`. A finished
 *    or backgrounded agent carries `outputFile`, the JSONL Qwen writes beside
 *    the agent's `.meta.json` (`<project>/subagents/<session>/agent-<id>.jsonl`).
 *    One still running inside the turn is not listed; its file sits in the
 *    same folder as any listed agent's.
 * 3. Each JSONL line is `{ uuid, timestamp, type: user | assistant |
 *    tool_result | system, message: { role, parts } }`; parts are Gemini
 *    style: `{ text, thought? }`, `{ functionCall: { id, name, args } }`,
 *    `{ functionResponse: { id, name, response } }`.
 */

import { open, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentChatEvent, AgentChatSubagentTranscriptMessage } from "../../../../../shared/types";
import type { AcpSubagentTranscript } from "../acpHostTypes";
import { asRecord, toOptionalString } from "../../../shared/utils";

const QWEN_AGENT_TRACE_METHOD = "qwen/status/session/agent_trace";
const QWEN_AGENTS_STATUS_METHOD = "qwen/status/session/agents";
/** The tail DAEX reads of a long transcript; the response is byte-bounded again later. */
const QWEN_TRANSCRIPT_MAX_BYTES = 4 * 1024 * 1024;

const records = (value: unknown): Record<string, unknown>[] =>
  (Array.isArray(value) ? value.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null) : []);

/** Qwen's `sanitizeFilenameComponent`. */
const qwenFileComponent = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, "_");

/** The JSONL path Qwen names, or the one beside a listed agent's; only an `agent-*.jsonl` file. */
function qwenTranscriptPath(tasks: Record<string, unknown>[], agentId: string, rowId: string): string | null {
  const agents = tasks.filter((task) => task.kind === "agent");
  const own = agents.find((task) => task.id === agentId || task.toolUseId === rowId);
  const named = toOptionalString(own?.outputFile);
  const sibling = agents.map((task) => toOptionalString(task.outputFile)).find(Boolean);
  const candidate = named ?? (sibling ? path.join(path.dirname(sibling), `agent-${qwenFileComponent(agentId)}.jsonl`) : null);
  if (!candidate || !path.isAbsolute(candidate)) return null;
  const base = path.basename(candidate);
  return base.startsWith("agent-") && base.endsWith(".jsonl") ? candidate : null;
}

async function readTail(filePath: string): Promise<string | null> {
  try {
    const { size } = await stat(filePath);
    const start = Math.max(0, size - QWEN_TRANSCRIPT_MAX_BYTES);
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      const text = buffer.toString("utf8");
      // A cut-off first line is not a record.
      return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

function toolResultText(response: unknown): string {
  const record = asRecord(response);
  const value = record?.output ?? record?.result ?? record?.error ?? response;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** One JSONL record as transcript rows (one per part DAEX can show). */
export function mapQwenSubagentRecord(
  raw: Record<string, unknown>,
  sessionId: string,
  index: number,
): AgentChatSubagentTranscriptMessage[] {
  const type = toOptionalString(raw.type);
  const id = toOptionalString(raw.uuid) ?? `qwen-subagent-${index}`;
  const timestamp = toOptionalString(raw.timestamp);
  const row = (role: AgentChatSubagentTranscriptMessage["type"], event: AgentChatEvent, partIndex: number, text?: string): AgentChatSubagentTranscriptMessage => ({
    type: role,
    uuid: `${id}:${partIndex}`,
    sessionId,
    parentToolUseId: null,
    message: event,
    ...(text ? { text } : {}),
    ...(timestamp ? { timestamp } : {}),
  });
  if (type === "system") {
    // The task the parent gave the agent; Qwen's own telemetry lines stay out.
    const prompt = toOptionalString(asRecord(raw.systemPayload)?.displayText)?.trim();
    return raw.subtype === "agent_launch_prompt" && prompt
      ? [row("user", { type: "user_message", text: prompt, messageId: `${id}:0` }, 0, prompt)]
      : [];
  }
  const parts = records(asRecord(raw.message)?.parts);
  return parts.flatMap((part, partIndex): AgentChatSubagentTranscriptMessage[] => {
    const text = typeof part.text === "string" ? part.text.trim() : "";
    const call = asRecord(part.functionCall);
    const response = asRecord(part.functionResponse);
    const itemId = `${id}:${partIndex}`;
    if (call) {
      const toolId = toOptionalString(call.id) ?? itemId;
      return [row("assistant", { type: "tool_call", tool: toOptionalString(call.name) ?? "tool", args: call.args ?? {}, itemId: toolId }, partIndex)];
    }
    if (response) {
      const toolId = toOptionalString(response.id) ?? itemId;
      const failed = asRecord(raw.toolCallResult)?.status === "error" || Boolean(asRecord(response.response)?.error);
      return [row("assistant", {
        type: "tool_result",
        tool: toOptionalString(response.name) ?? "",
        result: toolResultText(response.response),
        itemId: toolId,
        status: failed ? "failed" : "completed",
      }, partIndex)];
    }
    if (!text) return [];
    if (type === "user") return [row("user", { type: "user_message", text, messageId: itemId }, partIndex, text)];
    if (part.thought === true) return [row("assistant", { type: "reasoning", text, itemId }, partIndex)];
    return [row("assistant", { type: "text", text, messageId: itemId }, partIndex, text)];
  });
}

export const qwenSubagentTranscript: AcpSubagentTranscript = async ({ sessionId, subagentId, request, signal }) => {
  const trace = asRecord(await request(QWEN_AGENT_TRACE_METHOD, { sessionId }));
  const node = records(trace?.nodes).find((entry) => entry.toolUseId === subagentId || entry.agentId === subagentId);
  const agentId = toOptionalString(node?.agentId);
  if (!agentId || signal?.aborted) return [];
  const status = asRecord(await request(QWEN_AGENTS_STATUS_METHOD, { sessionId }));
  const filePath = qwenTranscriptPath(records(status?.tasks), agentId, subagentId);
  if (!filePath || signal?.aborted) return [];
  const text = await readTail(filePath);
  if (!text) return [];
  const rows: AgentChatSubagentTranscriptMessage[] = [];
  text.split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const record = asRecord(JSON.parse(line));
      if (record) rows.push(...mapQwenSubagentRecord(record, sessionId, index));
    } catch {
      // A line Qwen was still writing.
    }
  });
  return rows;
};
