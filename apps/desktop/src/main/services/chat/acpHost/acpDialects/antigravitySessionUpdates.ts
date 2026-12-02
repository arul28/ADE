/**
 * Antigravity's tool-call quirks, corrected before ADE reads an update.
 * Each one was seen on the wire (agy 1.5.6, Windows x64, 2026-11-12; the
 * path and command ones again on 1.5.19, 2026-11-28):
 *
 * - An edit's finished update names its file as a URL path, `/C:/Users/…`,
 *   where the permission request had `C:\Users\…`. A leading slash before a
 *   drive letter is dropped, so the row links to the real file.
 * - `write_file`'s finished diff gave one newline more than the file got
 *   (`alpha\n\n` for a file holding `alpha\n`; fixed in 1.5.9 by its release
 *   notes). Its `Content` argument is what was written, so a new file's text
 *   still comes from there.
 * - An edit's diff is only the replaced snippet (`oldText` "alpha", `newText`
 *   "beta"), so a hunk would always sit at line 1. When the edit has finished
 *   and the new snippet occurs exactly once in the file, the diff becomes the
 *   whole file before and after, so the hunk lands on its real lines. Any
 *   doubt (several matches, a large or unreadable file) keeps the snippet.
 * - `run_command` output starts with a header ("Created At: …", "Completed
 *   At: …", "Command exited with code N."; a command that went to the
 *   background has no time lines), then "Command output:" and the output, or
 *   "No output from the command.". The row shows the output; the exit code
 *   is in `rawOutput.exit_code` and goes on the row.
 * - `run_command`'s input names the command `CommandLine` (1.5.19), copied to
 *   `command` so the row opens while the command runs.
 * - File reads (800 lines at most) and MCP output (cut at about 10 KB) come
 *   in the finished update since 1.5.19, with no header; they are left as is.
 * - `read_file` names its file `AbsolutePath` and its range `StartLine` /
 *   `EndLine` (agy's tool schema, 1.5.19), so the row showed only `read_file`.
 *   It becomes `Read` with `file_path` (and `offset` / `limit`), as Grok's does.
 */

import fs from "node:fs";

import type { AcpSessionUpdate, AcpToolCallContent } from "../acpProtocolTypes";

/** A file this size or smaller is read to place an edit's hunk. */
const EDIT_LOCATE_MAX_BYTES = 512 * 1024;

const WINDOWS_URL_PATH = /^\/([A-Za-z]:[\\/])/;
const COMMAND_HEADER = /^(?:Created At: [^\n]*\nCompleted At: [^\n]*\n)?Command exited with code -?\d+\.\n\n/;
const COMMAND_OUTPUT = "Command output:\n";
const NO_OUTPUT = "No output from the command.";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function commandOutput(text: string): string {
  const header = COMMAND_HEADER.exec(text);
  if (!header) return text;
  const rest = text.slice(header[0].length);
  if (rest.startsWith(COMMAND_OUTPUT)) return rest.slice(COMMAND_OUTPUT.length);
  return rest.trim() === NO_OUTPUT ? "" : rest;
}

/**
 * The whole file before and after a finished snippet edit, when the new
 * snippet occurs once in the file as it is now. `null` when it cannot be sure.
 */
function placedEdit(path: string, oldText: string, newText: string): { oldText: string; newText: string } | null {
  if (!newText.length || oldText === newText) return null;
  let after: string;
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > EDIT_LOCATE_MAX_BYTES) return null;
    after = fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const at = after.indexOf(newText);
  if (at < 0 || after.indexOf(newText, at + 1) >= 0) return null;
  return { oldText: `${after.slice(0, at)}${oldText}${after.slice(at + newText.length)}`, newText: after };
}

function fixContent(item: AcpToolCallContent, writtenContent: string | null, finished: boolean): AcpToolCallContent {
  if (item.type === "diff") {
    const path = item.path.replace(WINDOWS_URL_PATH, "$1");
    const created = item.oldText === null || item.oldText === undefined || item.oldText === "";
    if (created) {
      const newText = writtenContent ?? item.newText;
      return path === item.path && newText === item.newText ? item : { ...item, path, newText };
    }
    const placed = finished ? placedEdit(path, item.oldText ?? "", item.newText) : null;
    if (placed) return { ...item, path, ...placed };
    return path === item.path ? item : { ...item, path };
  }
  if (item.type === "content" && item.content.type === "text") {
    const text = commandOutput(item.content.text);
    return text === item.content.text ? item : { ...item, content: { ...item.content, text } };
  }
  return item;
}

/**
 * agy names a command's text `CommandLine` (and its folder `Cwd`); ADE's
 * reader looks for `command`, and with none opens the row only once the call
 * finishes, so a running command (one sent to the background above all)
 * first showed up already finished. Both are copied to the names it reads.
 */
function withCommandInput(update: Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>): typeof update {
  if (update.kind !== "execute") return update;
  const input = record(update.rawInput);
  const line = typeof input?.CommandLine === "string" ? input.CommandLine.trim() : "";
  if (!input || !line || typeof input.command === "string") return update;
  const cwd = typeof input.Cwd === "string" && input.Cwd.trim() ? { cwd: input.Cwd.trim() } : {};
  return { ...update, rawInput: { ...input, command: line, ...cwd } };
}

/** agy's names for a read's file (`AbsolutePath` in its tool schema) and the usual ones. */
const READ_PATH_KEYS = ["AbsolutePath", "FilePath", "Path", "TargetFile", "path"] as const;

function positiveLine(value: unknown): number | null {
  const line = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(line) && line >= 1 ? line : null;
}

/**
 * agy's `read_file` names its file `AbsolutePath` and its range `StartLine` /
 * `EndLine` (1-based, both included), so the row showed only `read_file`. The
 * tool is named `Read` and the file copied to `file_path` (a range to
 * `offset` / `limit`), so the row shows the file like other providers' reads.
 */
function withReadInput(update: Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>): typeof update {
  // An update that only carries more input has no name; it is still the read's
  // when its input names the file the way `read_file` does.
  const input = record(update.rawInput);
  const named = update.name === "read_file";
  if (!named && !(update.kind === "read" && !update.name && typeof input?.AbsolutePath === "string")) return update;
  const renamed = named ? { ...update, name: "Read" } : update;
  if (!input || typeof input.file_path === "string") return renamed;
  const pathKey = READ_PATH_KEYS.find((key) => typeof input[key] === "string" && (input[key] as string).trim());
  if (!pathKey) return renamed;
  const filePath = (input[pathKey] as string).trim().replace(WINDOWS_URL_PATH, "$1");
  const start = positiveLine(input.StartLine);
  const end = positiveLine(input.EndLine);
  const range = start !== null
    ? { offset: start, ...(end !== null && end >= start ? { limit: end - start + 1 } : {}) }
    : {};
  return { ...renamed, rawInput: { ...input, file_path: filePath, ...range } };
}

export function normalizeAntigravitySessionUpdate(raw: AcpSessionUpdate): AcpSessionUpdate {
  if (raw.sessionUpdate !== "tool_call" && raw.sessionUpdate !== "tool_call_update") return raw;
  const update = withReadInput(withCommandInput(raw));
  if (!update.content?.length) return update;
  const input = record(update.rawInput);
  const writtenContent = update.name === "write_file" && typeof input?.Content === "string" ? input.Content : null;
  const isCommand = update.kind === "execute";
  const finished = update.status === "completed";
  let changed = false;
  const content = update.content.map((item) => {
    // Command output is only rewritten on a command, never on other tools' text.
    if (item.type === "content" && !isCommand) return item;
    const next = fixContent(item, writtenContent, finished);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? { ...update, content } : update;
}
