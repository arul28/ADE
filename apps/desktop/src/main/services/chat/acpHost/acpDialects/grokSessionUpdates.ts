/**
 * Grok's tool-call quirks, corrected before ADE reads an update. Each one was
 * seen on the wire, the same on 1.0.46 and 1.0.92 (Windows x64, 2026-11-28):
 *
 * - The opening `tool_call` has no `kind`; Grok names it only in
 *   `_meta["x.ai/tool"].kind` (`execute`, `read`, `write`). ADE fixes a row's
 *   type when it opens, so without it every command and file read opened as a
 *   generic tool row named `run_terminal_command` or `read_file`. The kind is
 *   copied from `_meta`.
 * - A command's `rawOutput.output` is the output as a byte array (`[98,49,…]`)
 *   beside the readable `output_for_prompt` (`exit: 0\nb1982e7\n`). The row
 *   gets the text: `output_for_prompt` without its `exit: N` line, else the
 *   bytes read as UTF-8. The exit code stays in `rawOutput.exit_code`.
 * - Every running update repeats the whole output so far, and the first one
 *   carries the command's description as its text. ADE appends each update's
 *   text, so the description and each snapshot piled up in the row. Only the
 *   finished update's output is kept.
 * - `read_file` names its file `target_file`; it is copied to `file_path` and
 *   the tool is named `Read`, so the row shows the file like other providers'.
 */

import type { AcpSessionUpdate, AcpToolCallContent, AcpWireToolKind } from "../acpProtocolTypes";

type ToolUpdate = Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>;

const EXIT_LINE = /^exit: -?\d+\n/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Grok's own tool record from `_meta["x.ai/tool"]`. */
function grokTool(update: ToolUpdate): { name: string | null; kind: string | null } {
  const tool = record(record(update._meta)?.["x.ai/tool"]);
  return {
    name: typeof tool?.name === "string" ? tool.name : null,
    kind: typeof tool?.kind === "string" ? tool.kind : null,
  };
}

/** A command's output as text: Grok's prompt text without its exit line, else the bytes as UTF-8. */
export function grokCommandOutputText(rawOutput: Record<string, unknown>): string | null {
  if (typeof rawOutput.output_for_prompt === "string") return rawOutput.output_for_prompt.replace(EXIT_LINE, "");
  const bytes = rawOutput.output;
  if (typeof bytes === "string") return bytes;
  if (Array.isArray(bytes) && bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return Buffer.from(bytes as number[]).toString("utf8");
  }
  return null;
}

function textContent(text: string): AcpToolCallContent {
  return { type: "content", content: { type: "text", text } };
}

export function normalizeGrokSessionUpdate(raw: AcpSessionUpdate): AcpSessionUpdate {
  if (raw.sessionUpdate !== "tool_call" && raw.sessionUpdate !== "tool_call_update") return raw;
  let update: ToolUpdate = raw;
  const tool = grokTool(update);
  if (!update.kind && tool.kind) update = { ...update, kind: tool.kind as AcpWireToolKind };

  const input = record(update.rawInput);
  if (tool.name === "read_file" || (input && typeof input.target_file === "string")) {
    const target = typeof input?.target_file === "string" ? input.target_file : null;
    update = {
      ...update,
      ...(tool.name === "read_file" ? { name: "Read" } : {}),
      ...(input && target && typeof input.file_path !== "string" ? { rawInput: { ...input, file_path: target } } : {}),
    };
  }

  // Output updates name neither the kind nor the tool; Grok's `Bash` result does.
  const output = record(update.rawOutput);
  if (output && output.type === "Bash") {
    const text = grokCommandOutputText(output);
    const finished = update.status === "completed" || update.status === "failed";
    return {
      ...update,
      rawOutput: text === null ? output : { ...output, output: text },
      // A running update repeats all output so far; only the finished one is kept.
      content: finished && text !== null ? (text.length ? [textContent(text)] : []) : [],
    };
  }
  if (update.kind !== "execute") return update;
  // The update that names the command carries its description as text, not output.
  const description = typeof input?.description === "string" ? input.description : null;
  if (description && update.content?.length) {
    const content = update.content.filter((item) =>
      !(item.type === "content" && item.content.type === "text" && item.content.text === description));
    if (content.length !== update.content.length) return { ...update, content };
  }
  return update;
}
