/**
 * Folder trust for the provider CLIs DAEX runs in a lane.
 *
 * THE RULE: when a person makes a lane, DAEX trusts that folder for every CLI,
 * so no "trust this folder?" prompt ever appears in a DAEX terminal. Two call
 * sites, both in the brain that owns the lane (a DAEX Cloud lane computer
 * included), so nothing here crosses a machine and nothing takes a pin:
 *
 * - `ensureCliFolderTrustForNewLane`, from lane creation, for every provider
 *   and every config home DAEX launches with (the person's own, each account
 *   home, each preset, key and route home).
 * - `ensureCliFolderTrust`, at the PTY spawn of a tracked agent CLI, with that
 *   launch's own environment (covers old lanes, new homes, cloud restores).
 *
 * Per provider (13; `AgentChatProvider`):
 *
 * - Flags that write nothing (`CLI_FOLDER_TRUST_ARGS`, added at the spawn by
 *   `cliFolderTrustLaunchArgs`): Cursor `--trust`, Muse `--trust-workspace`,
 *   Devin `--respect-workspace-trust=false`, Pi `--approve`, Grok `--trust`
 *   (Grok saves the grant itself, under its own lock). Pi's and Grok's flags
 *   are left off when the person saved a "don't trust" for the folder.
 * - Writes, because no flag exists: Claude (`.claude.json`
 *   `projects["<lane>"].hasTrustDialogAccepted`, per lane: its walk stops at
 *   the git root, and a lane worktree is its own), Codex (`config.toml`
 *   `[projects.'<project root>']`: a linked worktree resolves to its main
 *   repo), Copilot (`config.json` `trustedFolders`, project root: subfolders
 *   are trusted), Droid (`settings.json` `trustedFolders`, per lane: its trust
 *   root is the lane's repo root), Kimi (one file per lane under
 *   `workspace-trust/`), Qwen (`trustedFolders.json`, project root, only when
 *   the person turned Qwen's folder trust on; it is off by default).
 * - Nothing: OpenCode has no folder trust. Antigravity keeps its decision in
 *   its own state store, and `--settings` `trustedWorkspaces` is not a
 *   verified list of paths, so DAEX answers its dialog on screen instead
 *   (`LAUNCH_DIALOG_ANSWERS` in `ptyService.ts`), as it does for any CLI
 *   whose dialog opens despite the flag or the entry.
 *
 * THE WRITE RULES (approved 2026-11, decision D8): add only; never change a
 * decision the person made (an explicit "don't trust", or any entry already
 * there); re-read just before writing and give up if the file changed under
 * us; write a temp file and rename it over the original; keep comments and
 * formatting (text edits for JSONC and TOML); never write a file that does not
 * parse. Lane creation never creates a vendor file that is not there yet (the
 * CLI may never run on this machine); the spawn does, because the CLI is about
 * to run.
 *
 * One write here is not trust: on Windows the Grok spawn also adds
 * `program_status = "on"` to `[ui.notifications]` in Grok's `config.toml`
 * (`ensureGrokProgramStatus`, approved 2026-11), under the same rules.
 *
 * Copilot and Grok keep a lock file beside their config. Grok's `--trust`
 * writes under Grok's own lock. Copilot's `config.json.trusted-folders.lock`
 * is an OS file lock Node cannot take, so the Copilot write relies on the
 * re-read-and-compare before the rename, like every other writer here.
 */
import { randomBytes, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLI_FOLDER_TRUST_ARGS, type CliProvider } from "../../../shared/cliLaunch";
import { parseJsonc } from "../../../shared/theme/jsonc";
import { isInsideTempFolder, isPathInside, pathKey } from "../shared/pathCompare";
import {
  claudeConfigHome,
  codexConfigHome,
  copilotConfigHome,
  factoryConfigHome,
  grokConfigHome,
  kimiCodeConfigHome,
  piAgentDir,
  qwenConfigHome,
} from "../shared/providerConfigHomes";
import { providerConfigHomeDirs } from "../externalSessions/adeConfigHomes";

type TrustLogger = {
  info?: (event: string, data?: Record<string, unknown>) => void;
  warn?: (event: string, data?: Record<string, unknown>) => void;
};

/** What one writer did with one vendor file. */
export type VendorTrustWrite =
  | "written"
  | "already"
  | "distrusted"
  | "missing"
  | "unparseable"
  | "contended"
  | "failed";

type WriteOptions = {
  /** Create the file when it is not there (the spawn); lane creation does not. */
  createIfMissing: boolean;
  platform?: NodeJS.Platform;
};

type Transform = (text: string | null) =>
  | { next: string }
  | { result: Exclude<VendorTrustWrite, "written" | "contended" | "failed"> };

function statOrNull(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function sameStat(a: fs.Stats | null, b: fs.Stats | null): boolean {
  if (!a || !b) return a === b;
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

/**
 * Read, transform, and replace a vendor file by rename. The file is re-read
 * on every attempt and the rename only happens when it did not change while
 * the new text was built, so a CLI's own concurrent rewrite is never lost.
 */
function rewriteVendorFile(file: string, transform: Transform, options: WriteOptions): VendorTrustWrite {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let before: fs.Stats | null;
    let text: string | null;
    try {
      before = statOrNull(file);
      text = before ? readOrNull(file) : null;
    } catch {
      return "failed";
    }
    if (text === null && !options.createIfMissing) return "missing";
    const outcome = transform(text);
    if ("result" in outcome) return outcome.result;
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.daex-trust.${process.pid}.${randomBytes(4).toString("hex")}`);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, outcome.next, { encoding: "utf8", mode: before ? before.mode & 0o777 : 0o600 });
      if (!sameStat(before, statOrNull(file))) {
        fs.rmSync(temp, { force: true });
        continue;
      }
      fs.renameSync(temp, file);
      return "written";
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
      return "failed";
    }
  }
  return "contended";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsoncOrNull(text: string): unknown {
  try {
    return parseJsonc(text);
  } catch {
    return undefined;
  }
}

/** Index just past the first `{` outside comments and strings, or -1. */
function topLevelObjectOpen(text: string): number {
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) return -1;
      index = end + 2;
    } else if (char === "{") {
      return index + 1;
    } else if (/\s/u.test(char)) {
      index += 1;
    } else {
      return -1;
    }
  }
  return -1;
}

/** The whitespace a JSON container uses before its first member, for matching indentation. */
function leadingWhitespace(text: string, from: number): string {
  const match = /^\s*/u.exec(text.slice(from));
  return match?.[0] ?? "";
}

/** Whether the next non-space character after `from` closes the container. */
function closesImmediately(text: string, from: number): boolean {
  return /^\s*[\]}]/u.test(text.slice(from));
}

/**
 * Insert `member` (an already-serialized `"key": value` or array item) as the
 * first member of the container that opens just before `open`, matching the
 * container's own indentation.
 */
function insertFirstMember(text: string, open: number, member: string, fallbackIndent: string): string {
  if (closesImmediately(text, open)) {
    const closeAt = open + leadingWhitespace(text, open).length;
    const outerIndent = /(?:^|\n)([ \t]*)[^\n]*$/u.exec(text.slice(0, open))?.[1] ?? "";
    return `${text.slice(0, open)}\n${outerIndent}${fallbackIndent}${member}\n${outerIndent}${text.slice(closeAt)}`;
  }
  const ws = leadingWhitespace(text, open);
  const sep = ws.includes("\n") ? ws : " ";
  return `${text.slice(0, open)}${sep}${member},${text.slice(open)}`;
}

// ---------------------------------------------------------------------------
// Claude

/** Claude's own key for a folder: on Windows it is spelled with forward slashes. */
export function claudeProjectKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = platform === "win32" ? path.win32.resolve(folder) : path.posix.resolve(folder);
  return platform === "win32" ? resolved.replaceAll("\\", "/") : resolved;
}

/** Claude Code's empty project entry, so an added one reads like one it wrote. */
const CLAUDE_EMPTY_PROJECT = {
  allowedTools: [],
  mcpContextUris: [],
  mcpServers: {},
  enabledMcpjsonServers: [],
  disabledMcpjsonServers: [],
  hasTrustDialogAccepted: false,
  hasClaudeMdExternalIncludesApproved: false,
  hasClaudeMdExternalIncludesWarningShown: false,
};

/**
 * Mark `folder` trusted in one Claude `.claude.json`. Claude has no saved
 * "don't trust" (declining exits, and `false` is its empty entry's default),
 * so an entry that is not yet trusted gets `true` and keeps every other key.
 */
export function addClaudeFolderTrust(file: string, folder: string, options: WriteOptions): VendorTrustWrite {
  const key = claudeProjectKey(folder, options.platform);
  return rewriteVendorFile(file, (text) => {
    let parsed: unknown = {};
    if (text !== null && text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        return { result: "unparseable" };
      }
    }
    if (!isRecord(parsed)) return { result: "unparseable" };
    const projects = parsed.projects ?? {};
    if (!isRecord(projects)) return { result: "unparseable" };
    const existing = projects[key];
    if (existing !== undefined && !isRecord(existing)) return { result: "unparseable" };
    if (existing?.hasTrustDialogAccepted === true) return { result: "already" };
    const next = {
      ...parsed,
      projects: { ...projects, [key]: { ...(existing ?? CLAUDE_EMPTY_PROJECT), hasTrustDialogAccepted: true } },
    };
    return { next: `${JSON.stringify(next, null, 2)}\n` };
  }, options);
}

/**
 * Every `.claude.json` DAEX launches Claude with: the person's own
 * (`~/.claude.json`), `$CLAUDE_CONFIG_DIR`'s, and one per DAEX Claude home.
 */
function claudeConfigFiles(env: NodeJS.ProcessEnv): string[] {
  const files = [path.join(os.homedir(), ".claude.json")];
  if (env.CLAUDE_CONFIG_DIR?.trim()) files.push(path.join(claudeConfigHome({ env }), ".claude.json"));
  for (const home of providerConfigHomeDirs("claude", claudeConfigHome({ env: {} }), { env })) {
    if (pathKey(home.dir) === pathKey(claudeConfigHome({ env: {} }))) continue;
    files.push(path.join(home.dir, ".claude.json"));
  }
  return uniqueFiles(files);
}

/** The `.claude.json` one launch uses. */
function claudeConfigFileForLaunch(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR?.trim()
    ? path.join(claudeConfigHome({ env }), ".claude.json")
    : path.join(os.homedir(), ".claude.json");
}

// ---------------------------------------------------------------------------
// Codex

const TOML_HEADER = /^\s*\[\s*projects\s*\.\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\]\s*(?:#.*)?$/u;

function tomlBasicString(value: string): string {
  return `"${value.replace(/[\\"]/gu, (char) => `\\${char}`).replace(/[\u0000-\u001f\u007f]/gu, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

function tomlBasicUnescape(value: string): string {
  return value.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/gu, (_, code: string) => {
    if (code.length > 1) return String.fromCodePoint(Number.parseInt(code.slice(1), 16));
    return ({ b: "\b", t: "\t", n: "\n", f: "\f", r: "\r" } as Record<string, string>)[code] ?? code;
  });
}

/** Codex's spelling of a project key: Windows paths are lower case. */
export function codexProjectKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? path.win32.resolve(folder).toLowerCase() : path.posix.resolve(folder);
}

/**
 * Add `[projects.'<root>'] trust_level = "trusted"` to one Codex
 * `config.toml`. Any entry for the root already there (trusted or
 * `untrusted`) is the person's and is left alone. Appended as text, so every
 * other byte of the file stays.
 */
export function addCodexFolderTrust(file: string, projectRoot: string, options: WriteOptions): VendorTrustWrite {
  const platform = options.platform ?? process.platform;
  const key = codexProjectKey(projectRoot, platform);
  return rewriteVendorFile(file, (text) => {
    const content = text ?? "";
    // An unclosed multi-line string would swallow anything appended.
    if ((content.match(/"""/gu)?.length ?? 0) % 2 || (content.match(/'''/gu)?.length ?? 0) % 2) {
      return { result: "unparseable" };
    }
    for (const line of content.split(/\r?\n/u)) {
      const match = TOML_HEADER.exec(line);
      if (!match) continue;
      const named = match[2] ?? tomlBasicUnescape(match[1]!);
      if (pathKey(named, platform) === pathKey(key, platform)) {
        const block = content.slice(content.indexOf(line) + line.length).split(/\r?\n\s*\[/u)[0] ?? "";
        return { result: /trust_level\s*=\s*["']untrusted["']/u.test(block) ? "distrusted" : "already" };
      }
    }
    const quotedKey = key.includes("'") || /[\r\n]/u.test(key) ? tomlBasicString(key) : `'${key}'`;
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const separator = !content ? "" : content.endsWith("\n") ? eol : `${eol}${eol}`;
    return { next: `${content}${separator}[projects.${quotedKey}]${eol}trust_level = "trusted"${eol}` };
  }, options);
}

function codexConfigFiles(env: NodeJS.ProcessEnv): string[] {
  return uniqueFiles(providerConfigHomeDirs("codex", codexConfigHome({ env }), { env })
    .map((home) => path.join(home.dir, "config.toml")));
}

// ---------------------------------------------------------------------------
// Copilot

/**
 * Add the project root to one Copilot `config.json` `trustedFolders`
 * ("subfolders of a trusted folder are trusted"). The file is JSONC with a
 * `//` header, so it is edited as text.
 */
export function addCopilotFolderTrust(file: string, projectRoot: string, options: WriteOptions): VendorTrustWrite {
  const platform = options.platform ?? process.platform;
  const folder = platform === "win32" ? path.win32.resolve(projectRoot) : path.posix.resolve(projectRoot);
  return rewriteVendorFile(file, (text) => {
    const content = text ?? "{}\n";
    const parsed = parseJsoncOrNull(content);
    if (!isRecord(parsed)) return { result: "unparseable" };
    const folders = parsed.trustedFolders;
    if (folders !== undefined && !Array.isArray(folders)) return { result: "unparseable" };
    if ((folders ?? []).some((entry) => typeof entry === "string" && isPathInside(folder, entry, platform))) {
      return { result: "already" };
    }
    const item = JSON.stringify(folder);
    let next: string;
    const arrayMatch = /"trustedFolders"\s*:\s*\[/u.exec(content);
    if (folders !== undefined && arrayMatch) {
      next = insertFirstMember(content, arrayMatch.index + arrayMatch[0].length, item, "  ");
    } else {
      const open = topLevelObjectOpen(content);
      if (open < 0) return { result: "unparseable" };
      next = insertFirstMember(content, open, `"trustedFolders": [${item}]`, "  ");
    }
    return verifiedEdit(next, (value) => Array.isArray(value.trustedFolders) && value.trustedFolders.includes(folder));
  }, options);
}

/** Accept a text edit only when the result parses and holds the new entry. */
function verifiedEdit(next: string, holds: (value: Record<string, unknown>) => boolean): ReturnType<Transform> {
  const reparsed = parseJsoncOrNull(next);
  return isRecord(reparsed) && holds(reparsed) ? { next } : { result: "unparseable" };
}

// ---------------------------------------------------------------------------
// Droid

/**
 * Add the lane to one Droid `settings.json` `trustedFolders`
 * (`{ "<root>": { "trustedAt": "<iso>" } }`, the shape Droid 1.23.0's
 * `trustRoot` saves; its file keeps settings flat, as `logoAnimation`). An
 * entry already there for the lane is left alone; Droid saves no "don't
 * trust" (declining exits).
 */
export function addDroidFolderTrust(
  file: string,
  laneRoot: string,
  options: WriteOptions & { now?: () => Date },
): VendorTrustWrite {
  const platform = options.platform ?? process.platform;
  const folder = platform === "win32" ? path.win32.resolve(laneRoot) : path.posix.resolve(laneRoot);
  return rewriteVendorFile(file, (text) => {
    const content = text ?? "{}\n";
    const parsed = parseJsoncOrNull(content);
    if (!isRecord(parsed)) return { result: "unparseable" };
    const folders = parsed.trustedFolders;
    if (folders !== undefined && !isRecord(folders)) return { result: "unparseable" };
    // Exact match only: whether Droid's trust check covers subfolders of an
    // entry is not verified, and a lane entry beside its parent is harmless.
    if (Object.keys(folders ?? {}).some((entry) => pathKey(entry, platform) === pathKey(folder, platform))) {
      return { result: "already" };
    }
    const member = `${JSON.stringify(folder)}: ${JSON.stringify({ trustedAt: (options.now?.() ?? new Date()).toISOString() })}`;
    let next: string;
    const objectMatch = /"trustedFolders"\s*:\s*\{/u.exec(content);
    if (folders !== undefined && objectMatch) {
      next = insertFirstMember(content, objectMatch.index + objectMatch[0].length, member, "  ");
    } else {
      const open = topLevelObjectOpen(content);
      if (open < 0) return { result: "unparseable" };
      next = insertFirstMember(content, open, `"trustedFolders": {${member}}`, "  ");
    }
    return verifiedEdit(next, (value) => isRecord(value.trustedFolders) && folder in value.trustedFolders);
  }, options);
}

// ---------------------------------------------------------------------------
// Kimi

/**
 * Kimi Code 2.8.1's trust record name for a folder (`trustKey` in its
 * `trustRecord.ts`): `wd_<slug>_<sha256[:12]>` of the canonical root, which on
 * Windows is the resolved path with forward slashes, lower case.
 */
export function kimiWorkspaceTrustKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  const windows = platform === "win32" || /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/u.test(folder);
  const resolved = windows ? path.win32.resolve(folder).replaceAll("\\", "/") : path.posix.resolve(folder);
  const slashed = resolved.replaceAll("\\", "/").replace(/\/+$/u, "");
  const canonical = windows ? slashed.toLowerCase() : slashed;
  const last = canonical.split("/").pop() ?? canonical;
  const slug = last.toLowerCase().replaceAll(/[^a-z0-9._-]+/gu, "-").replaceAll(/^-+|-+$/gu, "").slice(0, 40)
    .replaceAll(/^-+|-+$/gu, "");
  const safeSlug = slug === "" || slug === "." || slug === ".." ? "workspace" : slug;
  return `wd_${safeSlug}_${createHash("sha256").update(canonical).digest("hex").slice(0, 12)}`;
}

/**
 * Write Kimi's per-folder trust record (`<home>/workspace-trust/<key>`), the
 * same `{ root, trustedAt }` file its "Trust this folder" choice saves. One
 * file per folder, so there is no shared file to race on. Kimi saves no
 * "don't trust" (untrusting deletes the record).
 */
export function addKimiFolderTrust(
  kimiHome: string,
  folder: string,
  options: WriteOptions & { now?: () => number },
): VendorTrustWrite {
  const platform = options.platform ?? process.platform;
  if (!options.createIfMissing && !statOrNull(kimiHome)?.isDirectory()) return "missing";
  const file = path.join(kimiHome, "workspace-trust", kimiWorkspaceTrustKey(folder, platform));
  if (statOrNull(file)) return "already";
  const root = platform === "win32" ? path.win32.resolve(folder).replaceAll("\\", "/") : path.posix.resolve(folder);
  const record = `${JSON.stringify({ root, trustedAt: options.now?.() ?? Date.now() })}`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Kimi's store skips `<key>.tmp.<n>.<hex>` names while it lists records.
    const temp = `${file}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    fs.writeFileSync(temp, record, { encoding: "utf8", mode: 0o600 });
    if (statOrNull(file)) {
      fs.rmSync(temp, { force: true });
      return "already";
    }
    fs.renameSync(temp, file);
    return "written";
  } catch {
    return "failed";
  }
}

// ---------------------------------------------------------------------------
// Qwen

function qwenFolderTrustEnabled(qwenHome: string): boolean {
  const text = (() => {
    try {
      return readOrNull(path.join(qwenHome, "settings.json"));
    } catch {
      return null;
    }
  })();
  if (!text) return false;
  const parsed = parseJsoncOrNull(text);
  if (!isRecord(parsed)) return false;
  const security = isRecord(parsed.security) ? parsed.security : null;
  const folderTrust = security && isRecord(security.folderTrust) ? security.folderTrust : null;
  return folderTrust?.enabled === true;
}

/**
 * Add `"<project root>": "TRUST_FOLDER"` to Qwen's `trustedFolders.json`
 * (JSONC). Qwen applies the deepest rule that covers a folder, so any rule
 * already covering the lane or the project (a `DO_NOT_TRUST` included) is the
 * person's decision and nothing is added.
 */
export function addQwenFolderTrust(
  file: string,
  args: { projectRoot: string; laneRoot: string },
  options: WriteOptions,
): VendorTrustWrite {
  const platform = options.platform ?? process.platform;
  const resolve = platform === "win32" ? path.win32.resolve : path.posix.resolve;
  const folder = resolve(args.projectRoot);
  const lane = resolve(args.laneRoot);
  return rewriteVendorFile(file, (text) => {
    const content = text ?? "{}\n";
    const parsed = parseJsoncOrNull(content);
    if (!isRecord(parsed)) return { result: "unparseable" };
    for (const [rulePath, level] of Object.entries(parsed)) {
      const ruleRoot = level === "TRUST_PARENT" ? path.dirname(rulePath) : rulePath;
      if (!isPathInside(lane, ruleRoot, platform) && !isPathInside(folder, ruleRoot, platform)) continue;
      return { result: level === "DO_NOT_TRUST" ? "distrusted" : "already" };
    }
    const open = topLevelObjectOpen(content);
    if (open < 0) return { result: "unparseable" };
    const next = insertFirstMember(content, open, `${JSON.stringify(folder)}: "TRUST_FOLDER"`, "  ");
    return verifiedEdit(next, (value) => value[folder] === "TRUST_FOLDER");
  }, options);
}

function qwenTrustedFoldersFile(env: NodeJS.ProcessEnv): string {
  return env.QWEN_CODE_TRUSTED_FOLDERS_PATH?.trim() || path.join(qwenConfigHome({ env }), "trustedFolders.json");
}

// ---------------------------------------------------------------------------
// Grok program status (its turn state over OSC 7501, on Windows)

/**
 * The text with comments and multi-line string bodies blanked to spaces
 * (newlines kept, so offsets and lines match the original), or null when a
 * string never closes. Single-line strings stay: quoted keys are read from them.
 */
export function maskTomlForLineScan(text: string): string | null {
  const blank = (part: string) => part.replace(/[^\n]/gu, " ");
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "#") {
      const end = text.indexOf("\n", index);
      const stop = end < 0 ? text.length : end;
      out += blank(text.slice(index, stop));
      index = stop;
    } else if (text.startsWith("\"\"\"", index) || text.startsWith("'''", index)) {
      const quote = text.slice(index, index + 3);
      let end = index + 3;
      while (end < text.length && !text.startsWith(quote, end)) end += quote === "\"\"\"" && text[end] === "\\" ? 2 : 1;
      if (end >= text.length) return null;
      out += `${quote}${blank(text.slice(index + 3, end))}${quote}`;
      index = end + 3;
    } else if (char === "\"" || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char && text[end] !== "\n") end += char === "\"" && text[end] === "\\" ? 2 : 1;
      if (text[end] !== char) return null;
      out += text.slice(index, end + 1);
      index = end + 1;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

/** A dotted TOML key at the start of `text` (bare, "basic" or 'literal' parts), and what follows it. */
export function readTomlKeyPath(text: string): { path: string[]; rest: string } | null {
  const parts: string[] = [];
  let rest = text.replace(/^\s+/u, "");
  for (;;) {
    const part = /^(?:([A-Za-z0-9_-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')/u.exec(rest);
    if (!part) return null;
    parts.push(part[1] ?? part[3] ?? tomlBasicUnescape(part[2]!));
    rest = rest.slice(part[0].length);
    const dot = /^\s*\.\s*/u.exec(rest);
    if (!dot) return { path: parts, rest };
    rest = rest.slice(dot[0].length);
  }
}

/** `[` minus `]` outside strings on one masked line, to skip the lines of a multi-line array. */
export function tomlBracketDepthChange(line: string): number {
  let depth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === "\"" || char === "'") {
      let end = index + 1;
      while (end < line.length && line[end] !== char) end += char === "\"" && line[end] === "\\" ? 2 : 1;
      index = end;
    } else if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
  }
  return depth;
}

const GROK_NOTIFICATIONS = ["ui", "notifications"];
const GROK_PROGRAM_STATUS = [...GROK_NOTIFICATIONS, "program_status"];

function startsWithPath(full: string[], prefix: string[]): boolean {
  return prefix.length <= full.length && prefix.every((part, index) => full[index] === part);
}

/**
 * Add `program_status = "on"` to `[ui.notifications]` in one Grok
 * `config.toml`, so Grok reports its turn (working, waiting, done) over
 * OSC 7501 in any terminal. Grok 1.0.92 turns it on by itself only after a
 * terminal answers its support query, and it never sends that query on
 * Windows (docs/user-guide 05-configuration "Program status"); its
 * `GROK_CONFIG` overlay drops `ui`, so the file is the only switch.
 *
 * Add only, as the trust writers: any `program_status` the person set (a
 * string, the `[ui.notifications.program_status]` table, a dotted key) is
 * kept. The line goes first in an existing `[ui.notifications]` table, beside
 * the person's own dotted `notifications.*` keys when the table is spelled
 * that way, and otherwise in a new `[ui.notifications]` table at the end.
 *
 * Limits of this line scan (it is not a TOML parser): a `ui` or
 * `ui.notifications` written as an inline table cannot be extended, so the
 * file is left alone; an unclosed string or a second `[ui.notifications]`
 * header leaves it alone too.
 */
export function addGrokProgramStatus(file: string, options: WriteOptions): VendorTrustWrite {
  return rewriteVendorFile(file, (text) => {
    const content = text ?? "";
    const masked = maskTomlForLineScan(content);
    if (masked === null) return { result: "unparseable" };
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    let table: string[] = [];
    let arrayDepth = 0;
    let headerEnd = -1;
    let dotted: { start: number; indent: string; table: string[] } | null = null;
    let offset = 0;
    for (const raw of masked.split("\n")) {
      const lineStart = offset;
      offset += raw.length + 1;
      const line = raw.replace(/\r$/u, "");
      if (arrayDepth > 0) {
        arrayDepth = Math.max(0, arrayDepth + tomlBracketDepthChange(line));
        continue;
      }
      const header = /^\s*(\[\[?)(.*)$/u.exec(line);
      if (header) {
        const key = readTomlKeyPath(header[2]!);
        const close = header[1] === "[[" ? /^\s*\]\]\s*$/u : /^\s*\]\s*$/u;
        if (!key || !close.test(key.rest)) return { result: "unparseable" };
        table = key.path;
        if (startsWithPath(table, GROK_PROGRAM_STATUS)) return { result: "already" };
        if (table.join("\0") === GROK_NOTIFICATIONS.join("\0")) {
          // A second header, or `[[ui.notifications]]`: not a file to add to.
          if (headerEnd >= 0 || header[1] === "[[") return { result: "unparseable" };
          headerEnd = offset;
        }
        continue;
      }
      const key = readTomlKeyPath(line);
      if (!key || !/^\s*=/u.test(key.rest)) continue;
      const full = [...table, ...key.path];
      if (startsWithPath(full, GROK_PROGRAM_STATUS)) return { result: "already" };
      // `ui = { … }` or `notifications = { … }`: an inline table cannot be extended.
      if (startsWithPath(GROK_NOTIFICATIONS, full)) {
        return { result: /\bprogram_status\b/u.test(line) ? "already" : "unparseable" };
      }
      if (!dotted && table.length < GROK_NOTIFICATIONS.length && startsWithPath(full, GROK_NOTIFICATIONS)) {
        dotted = { start: lineStart, indent: /^\s*/u.exec(line)![0], table };
      }
      arrayDepth = Math.max(0, tomlBracketDepthChange(key.rest.replace(/^\s*=/u, "")));
    }
    const entry = "program_status = \"on\"";
    if (headerEnd >= 0) {
      // The header was the last line, with no newline after it.
      if (headerEnd > content.length) return { next: `${content}${eol}${entry}${eol}` };
      return { next: `${content.slice(0, headerEnd)}${entry}${eol}${content.slice(headerEnd)}` };
    }
    if (dotted) {
      const prefix = GROK_NOTIFICATIONS.slice(dotted.table.length).join(".");
      return { next: `${content.slice(0, dotted.start)}${dotted.indent}${prefix}.${entry}${eol}${content.slice(dotted.start)}` };
    }
    const separator = !content ? "" : content.endsWith("\n") ? eol : `${eol}${eol}`;
    return { next: `${content}${separator}[ui.notifications]${eol}${entry}${eol}` };
  }, options);
}

/**
 * Turn on Grok's program status for one Windows launch, in the `config.toml`
 * of the Grok home that launch reads (`GROK_HOME`, else `~/.grok`, so a DAEX
 * route or preset home gets its own line). Only into a home Grok already made:
 * a missing folder means Grok never ran there, and its first launch keeps the
 * screen guess. macOS and Linux need nothing: DAEX's PTY answers the query.
 */
export function ensureGrokProgramStatus(
  env: NodeJS.ProcessEnv,
  logger?: TrustLogger,
  platform: NodeJS.Platform = process.platform,
): VendorTrustWrite | "skipped" {
  if (platform !== "win32") return "skipped";
  const home = grokConfigHome({ env });
  if (!statOrNull(home)?.isDirectory()) return "missing";
  const file = path.join(home, "config.toml");
  const cacheKey = confirmedKey("grok-program-status", file, home);
  if (cacheKey && confirmed.has(cacheKey)) return "already";
  let result: VendorTrustWrite;
  try {
    result = addGrokProgramStatus(file, { createIfMissing: true });
  } catch {
    result = "failed";
  }
  if (result === "written") logger?.info?.("cli_program_status.written", { provider: "grok", file });
  else if (result === "unparseable" || result === "failed" || result === "contended") {
    logger?.warn?.("cli_program_status.skipped", { provider: "grok", file, reason: result });
  }
  if (result === "written" || result === "already") {
    const after = confirmedKey("grok-program-status", file, home);
    if (after) confirmed.add(after);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Saved "don't trust" decisions that a per-run flag must not override

/** Pi's closest saved decision for `folder` (`<agent dir>/trust.json`), or null. */
function piSavedDecision(agentDir: string, folder: string): boolean | null {
  let parsed: unknown;
  try {
    const text = readOrNull(path.join(agentDir, "trust.json"));
    if (!text) return null;
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  let best: { depth: number; value: boolean } | null = null;
  for (const [rulePath, value] of Object.entries(parsed)) {
    if (typeof value !== "boolean" || !isPathInside(folder, rulePath)) continue;
    const depth = pathKey(rulePath).length;
    if (!best || depth > best.depth) best = { depth, value };
  }
  return best?.value ?? null;
}

/** Whether Grok's `trusted_folders.toml` says `trusted = false` for `folder` or a folder above it. */
function grokSavedDistrust(grokHome: string, folder: string): boolean {
  let text: string | null;
  try {
    text = readOrNull(path.join(grokHome, "trusted_folders.toml"));
  } catch {
    return false;
  }
  if (!text) return false;
  let current: string | null = null;
  for (const line of text.split(/\r?\n/u)) {
    const header = /^\s*\[\s*folders\s*\.\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\]/u.exec(line);
    if (header) {
      current = header[2] ?? tomlBasicUnescape(header[1]!);
      continue;
    }
    if (/^\s*\[/u.test(line)) current = null;
    if (current && /^\s*trusted\s*=\s*false\b/u.test(line) && isPathInside(folder, current)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Entry points

function uniqueFiles(files: string[]): string[] {
  const seen = new Set<string>();
  return files.filter((file) => {
    const key = pathKey(path.resolve(file));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Spawn-time results already confirmed, keyed by the file's size and mtime, so a relaunch reads nothing twice. */
const confirmed = new Set<string>();

function confirmedKey(provider: string, file: string, folder: string): string | null {
  const stat = statOrNull(file);
  return stat ? `${provider}|${pathKey(file)}|${pathKey(folder)}|${stat.mtimeMs}|${stat.size}` : null;
}

function runWrite(
  provider: CliProvider,
  file: string,
  folder: string,
  logger: TrustLogger | undefined,
  write: () => VendorTrustWrite,
): VendorTrustWrite | "temp" {
  // Only a real folder is trusted. A folder the OS may clear (a test project,
  // a scratch lane) never goes into a config home that outlives it; a home in
  // the temp folder too is fine.
  if (!statOrNull(folder)?.isDirectory()) return "missing";
  if (isInsideTempFolder(folder) && !isInsideTempFolder(file)) return "temp";
  const cacheKey = confirmedKey(provider, file, folder);
  if (cacheKey && confirmed.has(cacheKey)) return "already";
  let result: VendorTrustWrite;
  try {
    result = write();
  } catch {
    result = "failed";
  }
  if (result === "written") logger?.info?.("cli_folder_trust.written", { provider, file });
  else if (result === "unparseable" || result === "failed" || result === "contended") {
    logger?.warn?.("cli_folder_trust.skipped", { provider, file, reason: result });
  }
  if (result === "written" || result === "already" || result === "distrusted") {
    const after = confirmedKey(provider, file, folder);
    if (after) confirmed.add(after);
  }
  return result;
}

export type CliFolderTrustArgs = {
  provider: CliProvider;
  /** The lane's worktree (the primary lane: the project root). */
  laneRoot: string;
  projectRoot: string;
  /** The folder the CLI starts in, when it is not the lane root. */
  cwd?: string | null;
  /** The launch's own environment, so the config home is the one the CLI reads. */
  env: NodeJS.ProcessEnv;
  logger?: TrustLogger;
};

/**
 * Trust the lane for one launch: write the vendor's trust entry when it needs
 * one, and return the per-run flags to add to its command (empty for a
 * provider that needs none). Cheap: file reads, at most one write per file,
 * no processes.
 */
export function ensureCliFolderTrust(args: CliFolderTrustArgs): { launchArgs: string[] } {
  const { provider, laneRoot, projectRoot, env, logger } = args;
  const options: WriteOptions = { createIfMissing: true };
  const folders = uniqueFiles([laneRoot, ...(args.cwd?.trim() ? [args.cwd] : [])]);
  switch (provider) {
    case "claude": {
      const file = claudeConfigFileForLaunch(env);
      for (const folder of folders) runWrite(provider, file, folder, logger, () => addClaudeFolderTrust(file, folder, options));
      break;
    }
    case "codex": {
      const file = path.join(codexConfigHome({ env }), "config.toml");
      runWrite(provider, file, projectRoot, logger, () => addCodexFolderTrust(file, projectRoot, options));
      break;
    }
    case "copilot": {
      const file = path.join(copilotConfigHome({ env }), "config.json");
      runWrite(provider, file, projectRoot, logger, () => addCopilotFolderTrust(file, projectRoot, options));
      break;
    }
    case "droid": {
      const file = path.join(factoryConfigHome({ env }), "settings.json");
      runWrite(provider, file, laneRoot, logger, () => addDroidFolderTrust(file, laneRoot, options));
      break;
    }
    case "kimi": {
      const home = kimiCodeConfigHome({ env });
      for (const folder of folders) runWrite(provider, home, folder, logger, () => addKimiFolderTrust(home, folder, options));
      break;
    }
    case "qwen": {
      if (!qwenFolderTrustEnabled(qwenConfigHome({ env }))) break;
      const file = qwenTrustedFoldersFile(env);
      runWrite(provider, file, laneRoot, logger, () => addQwenFolderTrust(file, { projectRoot, laneRoot }, options));
      break;
    }
    case "grok":
      // Not trust, but the same add-only write at the same spawn: Grok's turn
      // state over OSC 7501 on Windows (`ensureGrokProgramStatus`).
      ensureGrokProgramStatus(env, logger);
      break;
    default:
      break;
  }
  return { launchArgs: cliFolderTrustLaunchArgs(provider, { folder: args.cwd?.trim() || laneRoot, env }) };
}

/**
 * The per-run trust flags for a launch in `folder`. Pi's `--approve` and
 * Grok's `--trust` are left off when the person saved "don't trust" for the
 * folder or one above it: a flag must not undo their decision.
 */
export function cliFolderTrustLaunchArgs(
  provider: CliProvider,
  args: { folder: string; env: NodeJS.ProcessEnv },
): string[] {
  const flags = CLI_FOLDER_TRUST_ARGS[provider];
  if (!flags?.length) return [];
  if (provider === "pi" && piSavedDecision(piAgentDir({ env: args.env }), args.folder) === false) return [];
  if (provider === "grok" && grokSavedDistrust(grokConfigHome({ env: args.env }), args.folder)) return [];
  return [...flags];
}

/**
 * Trust a new lane for every CLI, on the lane's machine, in every config home
 * DAEX launches with. Only files that already exist are written: a CLI that
 * never ran here gets its entry at its first spawn instead. Never throws.
 */
export function ensureCliFolderTrustForNewLane(args: {
  laneRoot: string;
  projectRoot: string;
  env?: NodeJS.ProcessEnv;
  logger?: TrustLogger;
}): void {
  const env = args.env ?? process.env;
  const { laneRoot, projectRoot, logger } = args;
  const options: WriteOptions = { createIfMissing: false };
  const guarded = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      logger?.warn?.("cli_folder_trust.lane_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };
  guarded(() => {
    for (const file of claudeConfigFiles(env)) {
      runWrite("claude", file, laneRoot, logger, () => addClaudeFolderTrust(file, laneRoot, options));
    }
  });
  guarded(() => {
    for (const file of codexConfigFiles(env)) {
      runWrite("codex", file, projectRoot, logger, () => addCodexFolderTrust(file, projectRoot, options));
    }
  });
  guarded(() => {
    const file = path.join(copilotConfigHome({ env }), "config.json");
    runWrite("copilot", file, projectRoot, logger, () => addCopilotFolderTrust(file, projectRoot, options));
  });
  guarded(() => {
    const file = path.join(factoryConfigHome({ env }), "settings.json");
    runWrite("droid", file, laneRoot, logger, () => addDroidFolderTrust(file, laneRoot, options));
  });
  guarded(() => {
    const home = kimiCodeConfigHome({ env });
    runWrite("kimi", home, laneRoot, logger, () => addKimiFolderTrust(home, laneRoot, options));
  });
  guarded(() => {
    if (!qwenFolderTrustEnabled(qwenConfigHome({ env }))) return;
    const file = qwenTrustedFoldersFile(env);
    runWrite("qwen", file, laneRoot, logger, () => addQwenFolderTrust(file, { projectRoot, laneRoot }, options));
  });
}
