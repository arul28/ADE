import fs from "node:fs";
import path from "node:path";
import type { AgentChatSession } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import { projectAttachmentsDir } from "../../../shared/chatAttachmentStagingFs";
import { cursorProjectSlug } from "../../../shared/cursorProjectSlug";
import { isAdeCliCommandWord } from "../../../shared/cliCommandNames";
import { pathComparisonKey } from "../shared/pathCompare";
import { shellCommandIsReadOnlyOnPlatform } from "./readOnlyShellCommand";
import type {
  CursorSdkAgentMode,
  CursorSdkApprovalPolicy,
  CursorSdkChatMode,
  CursorSdkHookDecision,
  CursorSdkHookRequest,
  CursorSdkPermissionPolicy,
} from "./cursorSdkProtocol";
import { ADE_DIR_NAMES, resolveProjectAdeDir, withCurrentAdeDirName } from "../../../shared/adeDirNames";

type CursorSessionModeInput = Pick<AgentChatSession, "cursorModeId" | "opencodePermissionMode" | "permissionMode">
  & Partial<Pick<AgentChatSession, "interactionMode" | "strictMcpConfig">>;

/** Mirrors `SettingSource` from `@cursor/sdk` (`local.settingSources`). */
export type CursorSdkSettingSource = "project" | "user" | "team" | "mdm" | "plugins" | "all";

const READ_TOOL_NAMES = new Set([
  "read",
  "read_file",
  "readfile",
  "ls",
  "list",
  "glob",
  "grep",
  "search",
  "semsearch",
  "semantic_search",
  "read_lints",
  "readlints",
]);

const WRITE_TOOL_NAMES = new Set([
  "write",
  "write_file",
  "edit",
  "delete",
  "move",
  "apply_patch",
  "update_todos",
  "create_plan",
]);

const SHELL_TOOL_NAMES = new Set(["shell", "bash", "terminal", "run_command", "command"]);
const TASK_TOOL_NAMES = new Set(["task", "subagent", "spawn_agent"]);
const NETWORK_TOOL_NAMES = new Set(["mcp", "fetch", "web", "web_search", "websearch", "webfetch", "web_fetch"]);

/** Network tools that only read the web (MCP is not one: its tools may write). */
const WEB_READ_TOOL_NAMES = new Set(["fetch", "web", "web_search", "websearch", "webfetch", "web_fetch"]);

/**
 * SDK public tool names for ADE ask/plan (read-only). Passed as `AgentOptions.tools`
 * on local create/resume only. `"task"` is omitted so subagents cannot pick up a
 * write-capable toolset of their own. `"shell"` is offered so the agent can read
 * (`git log`, `ade linear issue ADE-296`); ADE's hook still refuses any command
 * that is not read-only (`shellCommandIsReadOnly`).
 */
export const CURSOR_SDK_READONLY_TOOLS = [
  "read", "grep", "glob", "ls", "semSearch", "readLints", "webSearch", "webFetch", "shell",
] as const;

export type CursorSdkReadonlyTool = (typeof CURSOR_SDK_READONLY_TOOLS)[number];

export type CursorSdkLocalRunOptions = {
  mode: CursorSdkAgentMode;
  tools?: string[];
  disallowedTools?: string[];
  autoReview: boolean;
};

/**
 * SDK `AgentOptions.mode` for a policy. Cursor only accepts `"agent"` | `"plan"`.
 * ADE `ask` maps to SDK `plan` plus the read-only tool allowlist. Never `"auto"`.
 */
export function cursorSdkLocalAgentMode(
  policy: Pick<CursorSdkPermissionPolicy, "chatMode">,
): CursorSdkAgentMode {
  return policy.chatMode === "agent" ? "agent" : "plan";
}

/**
 * Local create/resume permission fields. ADE never requests Cursor-native
 * sandboxing in any local worker mode; ADE hook denials are the permission
 * guard, so sandboxing is not part of these options.
 */
export function buildCursorSdkLocalRunOptions(
  policy: CursorSdkPermissionPolicy,
): CursorSdkLocalRunOptions {
  return {
    mode: cursorSdkLocalAgentMode(policy),
    // `[]` is a real allowlist (no tools). Omitting the key is the SDK default
    // toolset, so empty must not collapse to "unset".
    ...(policy.tools !== undefined ? { tools: [...policy.tools] } : {}),
    ...(policy.disallowedTools !== undefined ? { disallowedTools: [...policy.disallowedTools] } : {}),
    autoReview: policy.autoReview,
  };
}

export function resolveCursorSdkChatMode(session: CursorSessionModeInput): CursorSdkChatMode {
  const explicit = typeof session.cursorModeId === "string" ? session.cursorModeId.trim().toLowerCase() : "";
  if (explicit === "ask" || explicit === "plan") return explicit;
  if (explicit === "agent" || explicit === "default") return "agent";
  // `permissionMode` is the canonical legacy field for Cursor. The OpenCode
  // field remains only as a migration fallback when an older session has no
  // canonical value at all; it must not override an explicit Cursor clear.
  const legacy = session.permissionMode !== undefined
    ? session.permissionMode
    : typeof session.opencodePermissionMode === "string"
      ? session.opencodePermissionMode
      : "edit";
  return legacy === "plan" ? "plan" : "agent";
}

export function resolveCursorSdkPolicy(session: CursorSessionModeInput): CursorSdkPermissionPolicy {
  // Only set when an external embedder asked for it, so every chat that does
  // not use the SDK's strict mode produces the exact policy object it did
  // before this flag existed.
  const strictMcp = session.strictMcpConfig === true ? { strictMcpConfig: true } : {};
  const explicit = typeof session.cursorModeId === "string" ? session.cursorModeId.trim().toLowerCase() : "";
  const legacyFullAuto =
    !explicit.length
    && (
      session.permissionMode === "full-auto"
      || (session.permissionMode === undefined && session.opencodePermissionMode === "full-auto")
    );
  if (legacyFullAuto || explicit === "full-auto") {
    return {
      chatMode: "agent",
      approvalPolicy: "never",
      fullAuto: true,
      // Full access has no limits (owner's rule): the lane path guard and the
      // `.ade/secrets` fence apply only below it, so a Full access chat may
      // read and write outside its lane like any other provider's.
      hardGuards: false,
      ...strictMcp,
      autoReview: false,
    };
  }

  const chatMode = resolveCursorSdkChatMode(session);
  if (chatMode === "ask" || chatMode === "plan") {
    return {
      chatMode,
      approvalPolicy: "read-only",
      fullAuto: false,
      hardGuards: true,
      ...strictMcp,
      autoReview: false,
      tools: CURSOR_SDK_READONLY_TOOLS,
    };
  }

  return {
    chatMode: "agent",
    approvalPolicy: "on-request",
    fullAuto: false,
    hardGuards: true,
    ...strictMcp,
    autoReview: true,
  };
}

/**
 * The one policy every ADE one-shot Cursor prompt runs under.
 *
 * A one-shot is a tool-less text task — a title, a lane name, a status line, a
 * commit message. Ask-mode used to advertise the read-only tool allowlist, then
 * `runCursorSdkLocalPrompt` denied every call, so Composer looped until the
 * 120s timeout and naming fell through to a slug. An empty `tools` array is
 * the actual allowlist: the SDK must not see its default toolset.
 *
 * It is constant on purpose: the warm one-shot worker is shared across
 * features, and a pooled worker keeps the policy it was created with.
 */
export const CURSOR_SDK_ONESHOT_POLICY: CursorSdkPermissionPolicy = Object.freeze({
  chatMode: "ask",
  approvalPolicy: "read-only",
  fullAuto: false,
  hardGuards: true,
  autoReview: false,
  tools: [],
  // A one-shot runs no tools, so the project and plugin layers' MCP servers
  // would start only to be denied. The user layer is the one-shot worker's
  // own home (`providerTaskCursorHome`), which lists none.
  strictMcpConfig: true,
});

/**
 * Ambient Cursor setting layers an agent may load (`local.settingSources`).
 *
 * The Cursor SDK derives `includeProjectMcp` / `includePluginMcp` from these
 * sources, so a chat whose external embedder asked for `strictMcpConfig` drops
 * the `project` and `plugins` layers. `user` has to stay: ADE's own preToolUse
 * tool-gate hook is installed under the user's `~/.cursor` and is the
 * enforcement point for every Cursor denial. The residual is recorded in
 * CALLER_MCP_SUPPORT.cursor: user layer servers still load, because the `user`
 * layer cannot be dropped.
 */
const STRICT_MCP_CURSOR_SETTING_SOURCES = ["user", "team", "mdm"] as const;

export function cursorSdkSettingSources(
  policy: Pick<CursorSdkPermissionPolicy, "strictMcpConfig">,
): CursorSdkSettingSource[] {
  if (policy.strictMcpConfig !== true) return ["all"];
  return [...STRICT_MCP_CURSOR_SETTING_SOURCES];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length ? text : null;
}

function normalizeToolName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

function extractNestedRecord(record: Record<string, unknown>, keys: string[]): Record<string, unknown> | null {
  for (const key of keys) {
    const nested = asRecord(record[key]);
    if (nested) return nested;
  }
  return null;
}

export function summarizeCursorHook(raw: unknown, cwd: string): CursorSdkHookRequest {
  const record = asRecord(raw) ?? {};
  const nestedTool = extractNestedRecord(record, ["tool", "toolCall", "tool_call"]);
  const toolInput =
    record.toolInput
    ?? record.tool_input
    ?? record.input
    ?? record.args
    ?? nestedTool?.input
    ?? nestedTool?.args
    ?? null;
  const rawToolName =
    readString(record.toolName)
    ?? readString(record.tool_name)
    ?? readString(record.name)
    ?? readString(record.tool)
    ?? readString(nestedTool?.name)
    ?? readString(nestedTool?.toolName)
    ?? "unknown";
  const toolName = rawToolName.trim();
  const inputRecord = asRecord(toolInput);
  const command = readString(inputRecord?.command) ?? readString(inputRecord?.cmd);
  const pathValue =
    readString(inputRecord?.path)
    ?? readString(inputRecord?.filePath)
    ?? readString(inputRecord?.file_path)
    ?? readString(inputRecord?.targetPath)
    ?? readString(inputRecord?.target_path);
  const normalized = normalizeToolName(toolName);
  const risk =
    SHELL_TOOL_NAMES.has(normalized) ? "shell"
      : WRITE_TOOL_NAMES.has(normalized) ? "write"
      : READ_TOOL_NAMES.has(normalized) ? "read"
      : TASK_TOOL_NAMES.has(normalized) ? "task"
      : NETWORK_TOOL_NAMES.has(normalized) ? "network"
      : "unknown";
  const title = command
    ? command
    : pathValue
      ? `${toolName}: ${pathValue}`
      : toolName;
  return {
    id: "",
    toolName,
    title,
    summary: buildHookSummary(toolName, toolInput),
    cwd,
    raw,
    toolInput,
    risk,
  };
}

export function buildHookSummary(toolName: string, toolInput: unknown): string {
  const inputRecord = asRecord(toolInput);
  const command = readString(inputRecord?.command) ?? readString(inputRecord?.cmd);
  if (command) return command;
  const pathValue =
    readString(inputRecord?.path)
    ?? readString(inputRecord?.filePath)
    ?? readString(inputRecord?.file_path)
    ?? readString(inputRecord?.targetPath)
    ?? readString(inputRecord?.target_path);
  if (pathValue) return `${toolName} ${pathValue}`;
  return toolName;
}

function normalizedObjectKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isPathLikeKey(key: string): boolean {
  const normalized = normalizedObjectKey(key);
  return normalized === "path"
    || normalized === "paths"
    || normalized === "filepath"
    || normalized === "filepaths"
    || normalized === "file"
    || normalized === "files"
    || normalized === "filename"
    || normalized === "filenames"
    || normalized === "target"
    || normalized === "targetpath"
    || normalized === "targetpaths"
    || normalized === "targetdirectory"
    || normalized === "targetdirectories"
    || normalized === "directory"
    || normalized === "directories"
    || normalized === "dir"
    || normalized === "dirs"
    || normalized === "cwd"
    || normalized === "workingdirectory"
    || normalized === "root"
    || normalized === "roots"
    || normalized.endsWith("path")
    || normalized.endsWith("paths");
}

function isShellCommandKey(key: string): boolean {
  const normalized = normalizedObjectKey(key);
  return normalized === "command" || normalized === "cmd" || normalized === "shellcommand";
}

function shellWords(command: string): string[] {
  const words: string[] = [];
  const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`|&&|\|\||>>|<<|>&|&>|[;&|><]|\n+|([^\s;&|()<>]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(command)) !== null) {
    if (match[4] == null && (match[0] === "\n" || /^\n+$/.test(match[0]) || match[0] === "&&" || match[0] === "||" || /^(?:>>|<<|>&|&>|[;&|><])$/.test(match[0]))) {
      words.push(/^\n+$/.test(match[0]) ? "\n" : match[0]);
      continue;
    }
    const word = match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";
    const trimmed = word.trim();
    if (trimmed.length > 0) words.push(trimmed);
  }
  return words;
}

function trimShellToken(token: string): string {
  return token.trim().replace(/^[=:,]+|[,:]+$/g, "");
}

/**
 * Windows shells use `\` as the path separator and `%VAR%` / `$env:VAR` for
 * expansion, so the POSIX-only token shapes below never match a Windows command
 * line. Backslash handling stays win32-gated because `\` is a legal filename
 * character (and a shell escape) on POSIX.
 */
const WINDOWS_HOME_PREFIX = /^(?:%(?:USERPROFILE|HOME)%|\$env:(?:USERPROFILE|HOME)|\$\{?env:(?:USERPROFILE|HOME)\}?)[\\/]/iu;

function isWindowsPathLikeToken(cleaned: string): boolean {
  if (WINDOWS_HOME_PREFIX.test(cleaned)) return true;
  if (
    cleaned.startsWith("..\\")
    || cleaned.startsWith(".\\")
    || cleaned.startsWith("\\")
  ) return true;
  if (!cleaned.includes("\\")) return false;
  // `FOO=bar\baz` is an assignment, not a path argument.
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cleaned)) return false;
  return true;
}

function looksLikePathToken(token: string): boolean {
  const cleaned = trimShellToken(token);
  if (!cleaned || cleaned.startsWith("-") || cleaned.includes("://")) return false;
  if (/^[A-Za-z]:[\\/]/.test(cleaned)) return true;
  if (
    cleaned === ".."
    || cleaned.startsWith("../")
    || cleaned.startsWith("./")
    || cleaned.startsWith("/")
    || cleaned.startsWith("~/")
    || cleaned === "~"
    || cleaned.startsWith("$HOME/")
    || cleaned.startsWith("${HOME}/")
  ) return true;
  if (process.platform === "win32" && isWindowsPathLikeToken(cleaned)) return true;
  if (!cleaned.includes("/")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return false;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cleaned)) return false;
  return true;
}

function isWindowsAbsolutePath(candidate: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(candidate.trim());
}

const SHELL_OPERATOR = /^(?:&&|\|\||[;&|]|\n)$/;
const REDIRECT_OPERATOR = /^(?:>>|<<|>&|&>|[><])$/;

function stopsNotePromptScan(word: string): boolean {
  return SHELL_OPERATOR.test(word) || REDIRECT_OPERATOR.test(word);
}

/** A skill token such as `/ship` or `/ship review 1308`, not a filesystem path. */
function isAdeSlashCommandPrompt(token: string): boolean {
  const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(token);
  if (!match) return false;
  const rest = match[2] ?? "";
  if (!rest) return true;
  return !/[\\/$`]/.test(rest) && !rest.includes("..");
}

function isAdeCommandBoundary(words: string[], index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[cursor] ?? "")) cursor -= 1;
  if (cursor < 0) return true;
  return SHELL_OPERATOR.test(words[cursor] ?? "");
}

/**
 * Note text and scheduled-work `--prompt` values are messages. A slash command
 * there is not a file the shell will read or write.
 */
function adeSlashCommandPromptIndexes(words: string[]): Set<number> {
  const ignored = new Set<number>();
  for (let index = 0; index < words.length - 2; index += 1) {
    const command = words[index]?.toLowerCase() ?? "";
    if (!isAdeCommandBoundary(words, index)) continue;
    if (!isAdeCliCommandWord(command)) continue;
    if (words[index + 1] !== "chat") continue;
    const sub = words[index + 2];
    if (sub === "note") {
      for (let cursor = index + 3; cursor < words.length; cursor += 1) {
        const word = words[cursor] ?? "";
        if (stopsNotePromptScan(word)) break;
        if (word === "--") {
          const message = words[cursor + 1];
          if (message && !stopsNotePromptScan(message) && isAdeSlashCommandPrompt(trimShellToken(message))) ignored.add(cursor + 1);
          break;
        }
        if (word.startsWith("-")) {
          if (!word.includes("=") && word === "--text") {
            const message = words[cursor + 1];
            if (message && !stopsNotePromptScan(message) && isAdeSlashCommandPrompt(trimShellToken(message))) {
              ignored.add(cursor + 1);
              cursor += 1;
            }
            continue;
          }
          if (!word.includes("=") && word === "--session") {
            const next = words[cursor + 1];
            if (next && !stopsNotePromptScan(next)) cursor += 1;
            continue;
          }
          continue;
        }
        if (isAdeSlashCommandPrompt(trimShellToken(word))) ignored.add(cursor);
        break;
      }
    }
    if (sub === "scheduled-work") {
      for (let cursor = index + 3; cursor < words.length; cursor += 1) {
        const word = words[cursor] ?? "";
        const inline = /^--prompt=(.+)$/.exec(word)?.[1];
        if (inline && isAdeSlashCommandPrompt(trimShellToken(inline))) ignored.add(cursor);
        if (word === "--prompt") {
          const message = words[cursor + 1];
          if (message && isAdeSlashCommandPrompt(trimShellToken(message))) ignored.add(cursor + 1);
        }
      }
    }
  }
  return ignored;
}

/** cmd.exe's own switches (`/c`, `/K`, `/s`, `/q`, `/d`, `/a`, `/u`, `/v:on`, `/e:off`, `/t:0a`…). */
const CMD_SWITCH = /^\/(?:[acdkqrsu]|[efv]:(?:on|off)|t:[0-9a-f]{1,2})$/iu;
/** The switches after which cmd's arguments are the command it runs. */
const CMD_RUN_SWITCH = /^\/[ckr]$/iu;

const POSIX_SHELL_WORD = /^(?:ba|z|da|k)?sh(?:\.exe)?$/iu;
/** sh/bash/zsh options that take the next word as their value. */
const POSIX_SHELL_VALUE_OPTION = /^(?:[-+][oO]|--rcfile|--init-file)$/u;
const POWERSHELL_WORD = /^(?:powershell|pwsh)(?:\.exe)?$/iu;
/** PowerShell parameters (full names; a unique prefix also works) that take the next word. */
const POWERSHELL_VALUE_PARAMS = [
  "executionpolicy", "windowstyle", "outputformat", "inputformat", "configurationname",
  "configurationfile", "version", "psconsolefile", "workingdirectory", "settingsfile", "custompipename",
];
const POWERSHELL_VALUE_ALIASES = new Set(["ep", "ex", "w", "o", "of", "if", "wd", "v"]);

/** Wrappers that run the command after them, and their options that take the next word. */
const COMMAND_WRAPPER_VALUE_OPTIONS = new Map<string, readonly string[]>([
  ["env", ["-u", "--unset", "-C", "--chdir"]],
  ["nice", ["-n", "--adjustment"]],
  ["nohup", []],
  ["time", ["-o", "--output", "-f", "--format"]],
  ["command", []],
  ["exec", ["-a"]],
]);

/** Stands for an `-EncodedCommand` the guard could not decode; `pathGuardReason` refuses it. */
const UNREADABLE_ENCODED_COMMAND = "\u0000ade-unreadable-encoded-command";

type ShellCommandStructure = {
  /** Words that are a shell's own switches, not paths (cmd's `/c`). */
  switches: Set<number>;
  /** Words that are a command line of their own, checked word by word. */
  commandTexts: Set<number>;
  /** Decoded `-EncodedCommand` scripts, checked the same way. */
  decodedTexts: string[];
};

function decodePowerShellEncodedCommand(value: string): string | null {
  const text = value.trim();
  if (!text || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.length % 2 === 0 ? bytes.toString("utf16le") : null;
}

/**
 * The real command word of every simple command: past leading `NAME=value`
 * assignments and past `env`/`nice`/`nohup`/`time`/`command`/`exec` with
 * their options. `env -S "…"` is itself a command line.
 */
function commandWordIndexes(words: string[], structure: ShellCommandStructure): number[] {
  const indexes: number[] = [];
  for (let start = 0; start < words.length; start += 1) {
    if (start > 0 && !SHELL_OPERATOR.test(words[start - 1] ?? "")) continue;
    let index = start;
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index] ?? "")) index += 1;
    for (let valueOptions = COMMAND_WRAPPER_VALUE_OPTIONS.get(words[index] ?? ""); valueOptions; valueOptions = COMMAND_WRAPPER_VALUE_OPTIONS.get(words[index] ?? "")) {
      const wrapper = words[index];
      index += 1;
      while (index < words.length && !stopsNotePromptScan(words[index] ?? "")) {
        const option = words[index] ?? "";
        if (wrapper === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(option)) {
          index += 1;
        } else if (!option.startsWith("-")) {
          break;
        } else if (option === "--") {
          index += 1;
          break;
        } else if (wrapper === "env" && (option === "-S" || option === "--split-string")) {
          if (index + 1 < words.length) structure.commandTexts.add(index + 1);
          index += 2;
        } else {
          index += valueOptions.includes(option) ? 2 : 1;
        }
      }
    }
    if (index < words.length && !stopsNotePromptScan(words[index] ?? "")) indexes.push(index);
  }
  return indexes;
}

/**
 * Words a shell runs as a command line of its own, so their paths are checked
 * word by word rather than as one opaque word:
 * - `cmd /c …` (Windows): cmd's switches are not paths (read as one, `/c` is
 *   `C:\c`); only the switch run right after `cmd`/`cmd.exe` counts, and `/c`,
 *   `/k` or `/r` ends it. A quoted command (`cmd /c "type C:\x"`) is split.
 * - `bash -c "…"` (also sh, zsh, dash, ksh): the operand of `-c`, alone or in
 *   a cluster such as `-lc`, past options that take a value (`-o pipefail`).
 * - `powershell`/`pwsh` `-Command …`: everything after it; `-EncodedCommand`
 *   is decoded (base64 UTF-16LE), and refused when it cannot be.
 * Only a bare shell name counts; a shell named by path is a path and checked as one.
 */
function shellCommandStructure(words: string[]): ShellCommandStructure {
  const structure: ShellCommandStructure = { switches: new Set(), commandTexts: new Set(), decodedTexts: [] };
  const restAreCommandTexts = (from: number, onlyWithSpaces: boolean) => {
    for (let cursor = from; cursor < words.length && !stopsNotePromptScan(words[cursor] ?? ""); cursor += 1) {
      if (!onlyWithSpaces || /\s/u.test(words[cursor] ?? "")) structure.commandTexts.add(cursor);
    }
  };
  for (const index of commandWordIndexes(words, structure)) {
    const command = words[index] ?? "";
    if (process.platform === "win32" && /^cmd(?:\.exe)?$/iu.test(command)) {
      let cursor = index + 1;
      while (cursor < words.length && CMD_SWITCH.test(words[cursor] ?? "")) {
        structure.switches.add(cursor);
        cursor += 1;
        if (CMD_RUN_SWITCH.test(words[cursor - 1] ?? "")) {
          restAreCommandTexts(cursor, true);
          break;
        }
      }
    } else if (POSIX_SHELL_WORD.test(command)) {
      for (let cursor = index + 1; cursor < words.length; cursor += 1) {
        const option = words[cursor] ?? "";
        if (stopsNotePromptScan(option) || !/^[-+]./u.test(option) || option === "--") break;
        if (POSIX_SHELL_VALUE_OPTION.test(option)) {
          cursor += 1;
        } else if (/^-[A-Za-z]*c[A-Za-z]*$/u.test(option)) {
          if (cursor + 1 < words.length && !stopsNotePromptScan(words[cursor + 1] ?? "")) structure.commandTexts.add(cursor + 1);
          break;
        }
      }
    } else if (POWERSHELL_WORD.test(command)) {
      for (let cursor = index + 1; cursor < words.length; cursor += 1) {
        const word = words[cursor] ?? "";
        if (stopsNotePromptScan(word)) break;
        const param = /^[-/]([A-Za-z]+)$/u.exec(word)?.[1]?.toLowerCase();
        // A bare word is the command in Windows PowerShell and the script in
        // pwsh; checking it as command text covers both.
        if (!param) {
          restAreCommandTexts(cursor, false);
          break;
        }
        if (param === "c" || (param.length >= 3 && "command".startsWith(param))) {
          restAreCommandTexts(cursor + 1, false);
          break;
        }
        if (param === "e" || param === "ec" || (param.length >= 2 && "encodedcommand".startsWith(param))) {
          const encoded = words[cursor + 1];
          if (encoded != null && !stopsNotePromptScan(encoded)) {
            structure.decodedTexts.push(decodePowerShellEncodedCommand(encoded) ?? UNREADABLE_ENCODED_COMMAND);
          }
          break;
        }
        if (param === "f" || (param.length >= 2 && "file".startsWith(param))) break;
        if (POWERSHELL_VALUE_ALIASES.has(param) || (param.length >= 2 && POWERSHELL_VALUE_PARAMS.some((name) => name.startsWith(param)))) {
          cursor += 1;
        }
      }
    }
  }
  return structure;
}

function collectShellCommandPaths(command: string, out: string[]): void {
  const words = shellWords(command);
  const ignored = adeSlashCommandPromptIndexes(words);
  const structure = shellCommandStructure(words);
  for (const decoded of structure.decodedTexts) {
    if (decoded === UNREADABLE_ENCODED_COMMAND) out.push(decoded);
    else collectShellCommandPaths(decoded, out);
  }
  for (let index = 0; index < words.length; index += 1) {
    if (ignored.has(index) || structure.switches.has(index)) continue;
    const word = words[index] ?? "";
    if (structure.commandTexts.has(index)) collectShellCommandPaths(word, out);
    const token = trimShellToken(word);
    const flagValue = /^--?[A-Za-z0-9][A-Za-z0-9_-]*=(.+)$/.exec(token)?.[1];
    if (flagValue && looksLikePathToken(flagValue)) {
      out.push(flagValue);
      continue;
    }
    const assignmentValue = /^[A-Za-z_][A-Za-z0-9_]*=(.+)$/.exec(token)?.[1];
    if (assignmentValue && looksLikePathToken(assignmentValue)) {
      out.push(assignmentValue);
      continue;
    }
    if (looksLikePathToken(token)) out.push(token);
  }
}

function collectPotentialPaths(value: unknown, out: string[] = [], pathContext = false): string[] {
  if (typeof value === "string") {
    const text = value.trim();
    if (pathContext && text.length > 0) out.push(text);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectPotentialPaths(item, out, pathContext);
    return out;
  }
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const keyIsPathLike = isPathLikeKey(key);
    if (typeof raw === "string" && raw.trim().length > 0 && keyIsPathLike) {
      out.push(raw.trim());
    } else if (typeof raw === "string" && isShellCommandKey(key)) {
      collectShellCommandPaths(raw, out);
    } else {
      collectPotentialPaths(raw, out, pathContext || keyIsPathLike);
    }
  }
  return out;
}

function nearestExistingPath(filePath: string): string | null {
  let current = path.resolve(filePath);
  for (let depth = 0; depth < 128; depth += 1) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

function realPathWithNearestExistingAncestor(filePath: string): string {
  const resolved = path.resolve(filePath);
  const existing = nearestExistingPath(resolved);
  if (!existing) return resolved;
  let realExisting: string;
  try {
    realExisting = fs.realpathSync.native(existing);
  } catch {
    realExisting = path.resolve(existing);
  }
  const remainder = path.relative(existing, resolved);
  return remainder ? path.resolve(realExisting, remainder) : realExisting;
}

function isWithinPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveCandidatePath(candidate: string, cwd: string, userHomeDir?: string | null): string {
  // Windows equivalents of `$HOME/…`. Without this the guard resolves
  // `%USERPROFILE%\.ssh\id_rsa` literally under the lane root and lets it pass.
  if (process.platform === "win32" && userHomeDir?.trim()) {
    const windowsHome = WINDOWS_HOME_PREFIX.exec(candidate);
    if (windowsHome) {
      return path.resolve(userHomeDir, candidate.slice(windowsHome[0].length));
    }
  }
  if (candidate === "~" && userHomeDir?.trim()) return path.resolve(userHomeDir);
  if (candidate.startsWith("~/") && userHomeDir?.trim()) {
    return path.resolve(userHomeDir, candidate.slice(2));
  }
  if (candidate.startsWith("$HOME/") && userHomeDir?.trim()) {
    return path.resolve(userHomeDir, candidate.slice("$HOME/".length));
  }
  if (candidate.startsWith("${HOME}/") && userHomeDir?.trim()) {
    return path.resolve(userHomeDir, candidate.slice("${HOME}/".length));
  }
  return path.resolve(path.isAbsolute(candidate) ? candidate : cwd, path.isAbsolute(candidate) ? "" : candidate);
}

export function cursorProjectSlugForPath(projectPath: string): string {
  return cursorProjectSlug(path.resolve(projectPath));
}

function cursorSupportReadRoots(laneRoot: string, userHomeDir?: string | null): string[] {
  const home = userHomeDir?.trim();
  if (!home) return [];
  const projectRoot = path.join(home, ".cursor", "projects", cursorProjectSlugForPath(laneRoot));
  // `assets` is Cursor's own copy of inlined chat images for this workspace.
  // The model is told to Read those files; they live outside the lane worktree.
  return [
    path.join(projectRoot, "terminals"),
    path.join(projectRoot, "agent-transcripts"),
    path.join(projectRoot, "assets"),
  ];
}

function cursorSupportProjectRoot(laneRoot: string, userHomeDir: string): string {
  return path.join(userHomeDir, ".cursor", "projects", cursorProjectSlugForPath(laneRoot));
}

function isAllowedCursorSupportRead(args: {
  candidatePath: string;
  laneRoot: string;
  userHomeDir?: string | null;
  risk: CursorSdkHookRequest["risk"];
}): boolean {
  if (args.risk !== "read") return false;
  const home = args.userHomeDir?.trim();
  if (!home) return false;
  const projectsRootReal = realPathWithNearestExistingAncestor(path.join(home, ".cursor", "projects"));
  const projectRootReal = realPathWithNearestExistingAncestor(cursorSupportProjectRoot(args.laneRoot, home));
  if (!isWithinPath(projectsRootReal, projectRootReal)) return false;
  const candidateReal = realPathWithNearestExistingAncestor(args.candidatePath);
  for (const supportRoot of cursorSupportReadRoots(args.laneRoot, home)) {
    const rootReal = realPathWithNearestExistingAncestor(supportRoot);
    if (isWithinPath(rootReal, candidateReal)) return true;
  }
  return false;
}

function isAllowedProjectAttachmentRead(args: {
  candidatePath: string;
  projectRoot?: string | null;
  risk: CursorSdkHookRequest["risk"];
}): boolean {
  if (args.risk !== "read") return false;
  // Worker init always passes the ADE project root. Fail closed rather than
  // guessing from the lane path — a worktree chat must not inherit the
  // project's attachments grant from layout inference.
  const explicit = args.projectRoot?.trim();
  if (!explicit) return false;
  const resolvedProject = path.resolve(explicit);
  const projectReal = realPathWithNearestExistingAncestor(resolvedProject);
  const adeReal = realPathWithNearestExistingAncestor(resolveProjectAdeDir(resolvedProject));
  const attachmentsReal = realPathWithNearestExistingAncestor(
    projectAttachmentsDir(resolvedProject),
  );
  const secretsReal = realPathWithNearestExistingAncestor(
    path.join(resolveProjectAdeDir(resolvedProject), "secrets"),
  );
  // Same shape as the Cursor projects symlink guard, plus a basename check
  // after realpath so a junction/symlink from `attachments` onto `.ade` or
  // `.ade/secrets` cannot inherit this grant.
  if (!isWithinPath(projectReal, adeReal) || !isWithinPath(adeReal, attachmentsReal)) {
    return false;
  }
  if (pathComparisonKey(path.basename(attachmentsReal)) !== pathComparisonKey("attachments")) {
    return false;
  }
  const candidateReal = realPathWithNearestExistingAncestor(args.candidatePath);
  if (isWithinPath(secretsReal, candidateReal)) return false;
  return isWithinPath(attachmentsReal, candidateReal);
}

/**
 * Reads of the ADE-owned Cursor skill shim.
 *
 * ADE hands Cursor the shim as an extra workspace root so Cursor's own skill
 * discovery finds `<root>/.agents/skills/<name>/SKILL.md`. Cursor loads those
 * bodies itself, but the skill listing puts the paths in front of the model,
 * and a model that reaches for one would otherwise hit the lane path guard and
 * see a denial for a file ADE deliberately gave it. Read-only, and only for the
 * exact roots this session was launched with.
 */
function isAllowedAgentSkillRead(args: {
  candidatePath: string;
  agentSkillDirs?: readonly string[] | null;
  risk: CursorSdkHookRequest["risk"];
}): boolean {
  if (args.risk !== "read") return false;
  const roots = args.agentSkillDirs ?? [];
  if (!roots.length) return false;
  const candidateReal = realPathWithNearestExistingAncestor(args.candidatePath);
  for (const root of roots) {
    const trimmed = typeof root === "string" ? root.trim() : "";
    if (!trimmed) continue;
    if (isWithinPath(realPathWithNearestExistingAncestor(trimmed), candidateReal)) return true;
  }
  return false;
}

function pathGuardReason(args: {
  laneRoot: string;
  cwd: string;
  value: unknown;
  risk: CursorSdkHookRequest["risk"];
  userHomeDir?: string | null;
  projectRoot?: string | null;
  agentSkillDirs?: readonly string[] | null;
}): string | null {
  const laneRoot = path.resolve(args.laneRoot);
  const laneRootReal = realPathWithNearestExistingAncestor(laneRoot);
  const cwd = path.resolve(args.cwd || laneRoot);
  // Both data folder names: a lane may hold either, and `.ade` may link to `.daex`.
  const secretsRootsReal = ADE_DIR_NAMES.map((name) => realPathWithNearestExistingAncestor(path.join(laneRoot, name, "secrets")));
  const candidates = collectPotentialPaths(args.value);
  // If the tool input is itself a non-empty string path (e.g. a Bash command's
  // `cd /etc`-style argument), include it as a candidate so the lane/protected
  // path checks below still apply.
  if (
    candidates.length === 0
    && typeof args.value === "string"
    && args.value.trim().length > 0
  ) {
    collectShellCommandPaths(args.value, candidates);
  }
  for (const candidate of candidates) {
    if (candidate === UNREADABLE_ENCODED_COMMAND) {
      return `${BRAND.NAME} could not read this encoded PowerShell command, so it cannot check the paths in it.`;
    }
    if (process.platform !== "win32" && isWindowsAbsolutePath(candidate)) {
      return `Path is outside the active lane: ${candidate}`;
    }
    const resolved = resolveCandidatePath(candidate, cwd, args.userHomeDir);
    const realResolved = realPathWithNearestExistingAncestor(resolved);
    const relative = path.relative(laneRoot, resolved);
    const realRelative = path.relative(laneRootReal, realResolved);
    if (
      relative.startsWith("..")
      || path.isAbsolute(relative)
      || realRelative.startsWith("..")
      || path.isAbsolute(realRelative)
    ) {
      if (isAllowedCursorSupportRead({
        candidatePath: resolved,
        laneRoot,
        userHomeDir: args.userHomeDir,
        risk: args.risk,
      }) || isAllowedProjectAttachmentRead({
        candidatePath: resolved,
        projectRoot: args.projectRoot,
        risk: args.risk,
      }) || isAllowedAgentSkillRead({
        candidatePath: resolved,
        agentSkillDirs: args.agentSkillDirs,
        risk: args.risk,
      })) {
        continue;
      }
      return `Path is outside the active lane: ${candidate}`;
    }
    const normalizedRel = relative.split(path.sep).join("/");
    const isSecretReal = secretsRootsReal.some((secretsRootReal) => {
      const realSecretsRelative = path.relative(secretsRootReal, realResolved);
      return realSecretsRelative === "" || (!realSecretsRelative.startsWith("..") && !path.isAbsolute(realSecretsRelative));
    });
    const relUnderDataFolder = withCurrentAdeDirName(normalizedRel).toLowerCase();
    if (
      relUnderDataFolder === ".daex/secrets"
      || relUnderDataFolder.startsWith(".daex/secrets/")
      || isSecretReal
    ) {
      return `Path is protected by ${BRAND.NAME}: ${candidate}`;
    }
  }
  return null;
}

export function evaluateCursorSdkHook(args: {
  request: CursorSdkHookRequest;
  policy: CursorSdkPermissionPolicy;
  laneRoot: string;
  projectRoot?: string | null;
  sessionAllowedTools?: Set<string>;
  userHomeDir?: string | null;
  /** ADE-owned Cursor workspace roots carrying the bundled skills, if any. */
  agentSkillDirs?: readonly string[] | null;
}): "allow" | "deny" | "ask" {
  const guardReason = args.policy.hardGuards
    ? pathGuardReason({
      laneRoot: args.laneRoot,
      cwd: args.request.cwd,
      value: args.request.toolInput ?? args.request.raw,
      risk: args.request.risk,
      userHomeDir: args.userHomeDir,
      projectRoot: args.projectRoot,
      agentSkillDirs: args.agentSkillDirs,
    })
    : null;
  if (guardReason) {
    args.request.reason = guardReason;
    return "deny";
  }

  const normalized = normalizeToolName(args.request.toolName);
  if (args.policy.approvalPolicy === "never") return "allow";
  if (args.policy.approvalPolicy === "read-only") {
    if (cursorReadOnlyRequestAllowed(args.request)) return "allow";
    args.request.reason = args.request.risk === "shell"
      ? "This chat is read-only (plan/ask): only commands that read can run. Present the plan before making changes."
      : "This chat is read-only (plan/ask). Present the plan before making changes.";
    return "deny";
  }
  if (args.request.risk === "read") return "allow";
  if (args.sessionAllowedTools?.has(normalized)) return "allow";
  return "ask";
}

/**
 * Whether a read-only (plan/ask) chat may run this call: a read, a web read, or
 * a shell command that only reads. Everything else is refused.
 */
function cursorReadOnlyRequestAllowed(request: CursorSdkHookRequest): boolean {
  if (request.risk === "read") return true;
  if (request.risk === "network") return WEB_READ_TOOL_NAMES.has(normalizeToolName(request.toolName));
  if (request.risk !== "shell") return false;
  const input = asRecord(request.toolInput);
  const command = readString(input?.command) ?? readString(input?.cmd);
  return shellCommandIsReadOnlyOnPlatform(command);
}

export function denyCursorHook(reason: string): CursorSdkHookDecision {
  return {
    permission: "deny",
    user_message: reason,
    agent_message: reason,
  };
}

export function allowCursorHook(): CursorSdkHookDecision {
  return { permission: "allow" };
}

export function approvalPolicyLabel(policy: CursorSdkApprovalPolicy): string {
  if (policy === "never") return "Full auto";
  if (policy === "read-only") return "Read-only";
  return "On request";
}

/**
 * How long a Cursor SDK worker gets to exit after it is asked to, before it is
 * killed: after dispose in the pool, and after SIGTERM (or the first taskkill)
 * in the orphan sweep.
 *
 * Named rather than left to `terminateChildProcessTree`'s default, because the
 * pool's replacement wait is derived from it: two independent numbers would
 * drift, and the drift is only observable as a failed turn an hour into a
 * session.
 */
export const CURSOR_SDK_KILL_ESCALATION_MS = 1_500;
