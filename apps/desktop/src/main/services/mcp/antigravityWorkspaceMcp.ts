/**
 * DAEX's web (streamable HTTP) MCP servers for Antigravity, through agy's own
 * workspace MCP file.
 *
 * `agy acp` 1.5.20 advertises no `mcpCapabilities`, so ACP `session/new`
 * takes stdio servers only, and the TUI has no MCP launch flag. agy reads
 * `<workspace>/.agents/mcp_config.json` (antigravity.google/docs/mcp: "applies
 * only to that workspace"; the CLI loads it with the global
 * `~/.gemini/config/mcp_config.json`), whose `{ "mcpServers": { name: { url } } }`
 * takes remote servers. Streamable HTTP only: agy's bundled MCP doc says "The
 * legacy HTTP+SSE transport (MCP spec 2024-11-05) is not supported".
 *
 * So at a chat or terminal launch, on the lane's own machine, DAEX adds the
 * registry's (and an embedder's) HTTP servers to that file in the lane folder:
 *
 * - Add only. The person's entries are never changed or dropped; a name the
 *   person already uses (here or in the global file) keeps theirs.
 * - DAEX's own entries are recorded outside the file (a private record per
 *   folder under DAEX's machine folder), with the exact value written. An
 *   entry DAEX updates or removes is one whose value is still exactly that;
 *   an entry the person edited is theirs from then on.
 * - A file that is not plain JSON (agy also reads comments and trailing
 *   commas, which a rewrite would lose) or has no object to add to is left
 *   alone, and so is a file Git tracks: the lane's commits must not change.
 * - A file DAEX creates goes in the checkout's `.git/info/exclude`, so it
 *   never shows in Git.
 * - No secret is written. agy expands no environment variable in this file
 *   (its docs name none; `${X}` works only in a plugin's config, for a
 *   variable declared there), so a server with headers (a key, a DAEX
 *   sign-in's `Authorization`) or a URL that carries credentials, a query or
 *   a fragment is left out, and the chat says so.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ensurePrivateDirectory, writePrivateFile } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { BRAND } from "../../../shared/brand";
import type { CallerMcpServers } from "../../../shared/callerMcpServers";
import { mcpPlainTextSecretFindings } from "../../../shared/mcpServerImport";
import { runGit } from "../git/git";

/** The workspace file, relative to the lane folder. */
export const ANTIGRAVITY_WORKSPACE_MCP_RELATIVE = ".agents/mcp_config.json";

/** The exclude rule for the file, anchored at the checkout's root. */
const EXCLUDE_RULE = `/${ANTIGRAVITY_WORKSPACE_MCP_RELATIVE}`;

export type AntigravityMcpEntry = Record<string, unknown>;

/** What DAEX wrote into one folder's file: the entries, exactly as written. */
export type AntigravityWorkspaceMcpOwned = {
  /** DAEX created the file, so it may delete it once nothing is left in it. */
  created: boolean;
  servers: Record<string, AntigravityMcpEntry>;
};

export type AntigravityWorkspaceMcpMerge =
  | { kind: "unchanged"; owned: AntigravityWorkspaceMcpOwned; collisions: string[] }
  | { kind: "write"; text: string; owned: AntigravityWorkspaceMcpOwned; collisions: string[] }
  | { kind: "delete"; owned: AntigravityWorkspaceMcpOwned; collisions: string[] }
  /** Not plain JSON, or no object to add to: left alone, the record kept. */
  | { kind: "unreadable"; owned: AntigravityWorkspaceMcpOwned; collisions: string[] };

const NOTHING_OWNED: AntigravityWorkspaceMcpOwned = { created: false, servers: {} };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** JSON with object keys sorted, so two values compare by content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The add-only merge of DAEX's `desired` entries into the file's `text` (null
 * when there is no file), given what DAEX wrote last time (`owned`). Pure.
 */
export function mergeAntigravityWorkspaceMcp(
  text: string | null,
  owned: AntigravityWorkspaceMcpOwned,
  desired: Readonly<Record<string, AntigravityMcpEntry>>,
): AntigravityWorkspaceMcpMerge {
  const wanted = Object.entries(desired);
  if (text == null) {
    if (!wanted.length) return { kind: "unchanged", owned: NOTHING_OWNED, collisions: [] };
    const servers = Object.fromEntries(wanted);
    return {
      kind: "write",
      text: `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
      owned: { created: true, servers },
      collisions: [],
    };
  }
  const bom = text.startsWith("﻿") ? "﻿" : "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(bom.length));
  } catch {
    return { kind: "unreadable", owned, collisions: [] };
  }
  if (!isPlainObject(parsed)) return { kind: "unreadable", owned, collisions: [] };
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    return { kind: "unreadable", owned, collisions: [] };
  }
  const before = isPlainObject(parsed.mcpServers) ? parsed.mcpServers : {};
  const servers: Record<string, unknown> = { ...before };
  // DAEX's entries are the ones still exactly as DAEX wrote them; any other
  // value under that name is the person's now, and DAEX forgets it.
  for (const [name, entry] of Object.entries(owned.servers)) {
    if (Object.prototype.hasOwnProperty.call(servers, name) && canonical(servers[name]) === canonical(entry)) {
      delete servers[name];
    }
  }
  const nextServers: Record<string, AntigravityMcpEntry> = {};
  const collisions: string[] = [];
  for (const [name, entry] of wanted) {
    if (Object.prototype.hasOwnProperty.call(servers, name)) {
      collisions.push(name);
      continue;
    }
    servers[name] = entry;
    nextServers[name] = entry;
  }
  const nextOwned: AntigravityWorkspaceMcpOwned = { created: owned.created, servers: nextServers };
  const otherKeys = Object.keys(parsed).filter((key) => key !== "mcpServers");
  if (owned.created && !Object.keys(servers).length && !otherKeys.length) {
    return { kind: "delete", owned: NOTHING_OWNED, collisions };
  }
  const next = { ...parsed, mcpServers: servers };
  if (canonical(next) === canonical(parsed)) return { kind: "unchanged", owned: nextOwned, collisions };
  return { kind: "write", text: `${bom}${JSON.stringify(next, null, 2)}\n`, owned: nextOwned, collisions };
}

/** Why a server is not written into the workspace file. */
export type AntigravityWorkspaceSkip = "secret" | "sse";

/**
 * One DAEX server as agy's workspace file names it, or why it cannot go. A
 * stdio server is not for this file (it rides ACP `session/new`): null.
 */
export function antigravityWorkspaceEntry(
  server: CallerMcpServers[string],
): { entry: AntigravityMcpEntry } | { skip: AntigravityWorkspaceSkip } | null {
  if (server.type === "stdio") return null;
  if (server.type === "sse") return { skip: "sse" };
  if (Object.keys(server.headers ?? {}).length || server.headerNames?.length) return { skip: "secret" };
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return { skip: "secret" };
  }
  if (url.username || url.password || url.search || url.hash) return { skip: "secret" };
  if (mcpPlainTextSecretFindings({ url: server.url }).some((finding) => finding.kind === "value")) return { skip: "secret" };
  return {
    entry: {
      url: server.url,
      ...(server.allowedTools?.length ? { enabledTools: [...server.allowedTools] } : {}),
      ...(server.disallowedTools?.length ? { disabledTools: [...server.disallowedTools] } : {}),
    },
  };
}

function ownedRecordFile(folder: string): string {
  const key = path.resolve(folder);
  const normalized = process.platform === "win32" ? key.toLowerCase() : key;
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 24);
  return path.join(resolveMachineAdeLayout().adeDir, "mcp-launch", "antigravity-workspace", `${hash}.json`);
}

function readOwned(folder: string): AntigravityWorkspaceMcpOwned {
  try {
    const raw = JSON.parse(fs.readFileSync(ownedRecordFile(folder), "utf8")) as unknown;
    if (!isPlainObject(raw) || !isPlainObject(raw.servers)) return NOTHING_OWNED;
    const servers: Record<string, AntigravityMcpEntry> = {};
    for (const [name, entry] of Object.entries(raw.servers)) {
      if (isPlainObject(entry)) servers[name] = entry;
    }
    return { created: raw.created === true, servers };
  } catch {
    return NOTHING_OWNED;
  }
}

function writeOwned(folder: string, owned: AntigravityWorkspaceMcpOwned): void {
  const file = ownedRecordFile(folder);
  if (!owned.created && !Object.keys(owned.servers).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  ensurePrivateDirectory(path.dirname(file));
  writePrivateFile(file, `${JSON.stringify({ folder: path.resolve(folder), ...owned }, null, 2)}\n`);
}

/**
 * The names DAEX itself wrote into this folder's workspace file and that are
 * still as DAEX wrote them. The MCP scan leaves these out of "the provider's
 * own servers", or the next launch would take DAEX's entry for the person's.
 */
export function daexOwnedAntigravityWorkspaceMcpNames(folder: string): Set<string> {
  const owned = readOwned(folder);
  const names = new Set<string>();
  if (!Object.keys(owned.servers).length) return names;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folder, ANTIGRAVITY_WORKSPACE_MCP_RELATIVE), "utf8").replace(/^﻿/, "")) as unknown;
    const servers = isPlainObject(parsed) && isPlainObject(parsed.mcpServers) ? parsed.mcpServers : {};
    for (const [name, entry] of Object.entries(owned.servers)) {
      if (Object.prototype.hasOwnProperty.call(servers, name) && canonical(servers[name]) === canonical(entry)) names.add(name);
    }
  } catch {
    // No file, or one DAEX cannot read: nothing of DAEX's is in it.
  }
  return names;
}

/** The server names in agy's global `~/.gemini/config/mcp_config.json`: the person's, so DAEX adds none of them. */
function globalServerNames(homeDir: string): Set<string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8").replace(/^﻿/, "")) as unknown;
    return new Set(isPlainObject(parsed) && isPlainObject(parsed.mcpServers) ? Object.keys(parsed.mcpServers) : []);
  } catch {
    return new Set();
  }
}

async function gitTracksFile(folder: string): Promise<boolean> {
  const result = await runGit(["ls-files", "--", ANTIGRAVITY_WORKSPACE_MCP_RELATIVE], { cwd: folder, timeoutMs: 10_000 });
  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

/** Adds the file to the checkout's local exclude list (a linked worktree shares its repo's). */
async function excludeFromGit(folder: string): Promise<void> {
  const result = await runGit(["rev-parse", "--git-path", "info/exclude"], { cwd: folder, timeoutMs: 10_000 });
  const relative = result.exitCode === 0 ? result.stdout.trim() : "";
  if (!relative) return;
  const excludePath = path.resolve(folder, relative);
  const raw = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (raw.split(/\r?\n/).some((line) => line.trim() === EXCLUDE_RULE)) return;
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const separator = raw.length > 0 && !raw.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(excludePath, `${raw}${separator}${EXCLUDE_RULE}\n`, "utf8");
}

export type AntigravityWorkspaceMcpResult = {
  /** Names now in the file as DAEX's. */
  written: string[];
  /** Left out: they carry a secret, which DAEX never writes into the lane folder. */
  secret: string[];
  /** Left out: legacy SSE, which agy has no client for. */
  sse: string[];
  /** Left out: the person's own server has the name. */
  collisions: string[];
  /** The file is not plain JSON, or Git tracks it, so DAEX left it alone. */
  leftAlone: "unreadable" | "tracked" | null;
};

const queues = new Map<string, Promise<unknown>>();

/**
 * Brings DAEX's entries in `<folder>/.agents/mcp_config.json` to `servers`'
 * HTTP servers (stdio ones go by ACP `session/new`). Runs on the machine that
 * holds the folder, just before agy starts there. Launches in one folder run
 * one at a time; a file changed between the read and the write is left alone.
 */
export function syncAntigravityWorkspaceMcp(args: {
  folder: string;
  servers: CallerMcpServers | null;
  homeDir?: string;
}): Promise<AntigravityWorkspaceMcpResult> {
  const folder = path.resolve(args.folder);
  const key = process.platform === "win32" ? folder.toLowerCase() : folder;
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => syncNow(folder, args.servers, args.homeDir ?? os.homedir()));
  queues.set(key, run);
  void run.finally(() => {
    if (queues.get(key) === run) queues.delete(key);
  }).catch(() => undefined);
  return run;
}

async function syncNow(folder: string, servers: CallerMcpServers | null, homeDir: string): Promise<AntigravityWorkspaceMcpResult> {
  const result: AntigravityWorkspaceMcpResult = { written: [], secret: [], sse: [], collisions: [], leftAlone: null };
  const globalNames = globalServerNames(homeDir);
  const desired: Record<string, AntigravityMcpEntry> = {};
  for (const [name, server] of Object.entries(servers ?? {})) {
    const mapped = antigravityWorkspaceEntry(server);
    if (!mapped) continue;
    if ("skip" in mapped) {
      result[mapped.skip].push(name);
      continue;
    }
    if (globalNames.has(name)) {
      result.collisions.push(name);
      continue;
    }
    desired[name] = mapped.entry;
  }
  const owned = readOwned(folder);
  // Nothing to add and nothing of DAEX's to take out: no file read, no git.
  if (!Object.keys(desired).length && !Object.keys(owned.servers).length && !owned.created) return result;

  const file = path.join(folder, ANTIGRAVITY_WORKSPACE_MCP_RELATIVE);
  const readText = (): string | null => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const text = readText();
  if (text != null && await gitTracksFile(folder)) {
    result.leftAlone = "tracked";
    return result;
  }
  const merge = mergeAntigravityWorkspaceMcp(text, owned, desired);
  result.collisions.push(...merge.collisions);
  if (merge.kind === "unreadable") {
    result.leftAlone = "unreadable";
    return result;
  }
  // The person may have saved the file while DAEX read it: leave it then.
  if (merge.kind !== "unchanged" && readText() !== text) {
    result.leftAlone = "unreadable";
    return result;
  }
  if (merge.kind === "write") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.daex-${process.pid}-${Date.now()}.tmp`;
    fs.writeFileSync(temp, merge.text, "utf8");
    fs.renameSync(temp, file);
    if (merge.owned.created && text == null) await excludeFromGit(folder);
  } else if (merge.kind === "delete") {
    fs.rmSync(file, { force: true });
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // `.agents/` holds other things (skills, rules): it stays.
    }
  }
  writeOwned(folder, merge.owned);
  result.written = Object.keys(merge.owned.servers);
  return result;
}

/** The chat line for servers the workspace file could not carry; null when none. */
export function antigravityWorkspaceMcpNotice(result: AntigravityWorkspaceMcpResult): string | null {
  const lines: string[] = [];
  if (result.secret.length) {
    lines.push(`Antigravity takes web MCP servers only from a file in the lane folder, and ${BRAND.NAME} never writes a key there, so these servers were left out: ${result.secret.join(", ")}.`);
  }
  if (result.leftAlone === "unreadable") {
    lines.push(`${BRAND.NAME} left ${ANTIGRAVITY_WORKSPACE_MCP_RELATIVE} as it is (it is not plain JSON, or it changed while ${BRAND.NAME} read it), so Antigravity gets no web MCP servers from ${BRAND.NAME} here.`);
  } else if (result.leftAlone === "tracked") {
    lines.push(`${ANTIGRAVITY_WORKSPACE_MCP_RELATIVE} is committed in this repository, so ${BRAND.NAME} adds no web MCP servers to it.`);
  }
  return lines.length ? lines.join(" ") : null;
}
