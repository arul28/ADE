/**
 * DAEX's MCP registry servers for a Kimi, Grok or Devin terminal, through the
 * CLI's own project MCP file in the lane folder. None of the three TUIs has an
 * MCP launch flag, and Grok's `GROK_CONFIG` overlay drops `[mcp_servers]`:
 *
 * - Kimi 2.8.1 reads `<cwd>/.kimi-code/mcp.json` last, above the project
 *   root's `.mcp.json` and `$KIMI_CODE_HOME/mcp.json` (`resolveMcpJsonPaths`),
 *   and fails its whole MCP load on one invalid entry, so each entry is built
 *   to its schema (`transport` stdio, http or sse).
 * - Grok 1.0.92 reads `[mcp_servers.<name>]` from `<cwd>/.grok/config.toml`
 *   above the repo root's and `~/.grok/config.toml` (docs 07-mcp-servers).
 * - Devin 3000.15.14 reads `.devin/mcp_config.local.json`, its personal file
 *   that it keeps out of Git itself (docs reference/configuration).
 *
 * - Antigravity reads `.agents/mcp_config.json` (`antigravityWorkspaceMcp.ts`
 *   holds its entry mapping, its merge and its chat notice); only its web
 *   servers go there, and a name in agy's global file is the person's.
 *
 * One sync (`syncLaneMcpFile`) serves all four, from `LANE_MCP_SPECS`: add
 * only, the person's entries never changed, DAEX's own recorded outside the
 * file with the exact value written, a committed or unreadable file left
 * alone, a file DAEX creates kept out of Git.
 *
 * No secret is written, and no `${VAR}` either. Grok expands `${VAR}` in these
 * fields, but the file is read by every Grok in the lane (a DAEX chat there,
 * the person's own run), which does not have the terminal's env: an entry
 * that needs a value would fail there, or replace a chat's working copy of the
 * server. Kimi and Devin expand nothing in `env` and `headers`. So a server
 * with headers, a key in its URL, env beyond `PATH` or a secret in its
 * arguments is left out, and the terminal keeps the CLI's own config for it.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ensurePrivateDirectory, writePrivateFile } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import type { CallerMcpServers } from "../../../shared/callerMcpServers";
import { mcpPlainTextSecretFindings } from "../../../shared/mcpServerImport";
import { isPathInside, pathKey } from "../shared/pathCompare";
import { maskTomlForLineScan, readTomlKeyPath, tomlBracketDepthChange } from "../shared/tomlLineScan";
import {
  ANTIGRAVITY_WORKSPACE_MCP_RELATIVE,
  antigravityGlobalServerNames,
  antigravityWorkspaceEntry,
  mergeAntigravityWorkspaceMcp,
  type AntigravityMcpEntry,
  type AntigravityWorkspaceMcpMerge,
  type AntigravityWorkspaceMcpOwned,
} from "./antigravityWorkspaceMcp";
import { excludeLaneFileFromGit, laneFileExcludeRule, laneFileTrackedByGit, removeLaneFileExcludeRule } from "./laneFileGit";
import { isPathEnvKey } from "./pathEnvKey";

export type LaneMcpFileProvider = "kimi" | "grok" | "devin";
/** Every CLI whose project MCP file in the lane folder DAEX syncs. */
export type LaneMcpSyncProvider = LaneMcpFileProvider | "antigravity";

/** Each CLI's project MCP file, relative to the lane folder (forward slashes). */
export const LANE_MCP_FILES: Readonly<Record<LaneMcpFileProvider, string>> = {
  kimi: ".kimi-code/mcp.json",
  grok: ".grok/config.toml",
  devin: ".devin/mcp_config.local.json",
};

type Entry = AntigravityMcpEntry;
type Owned = AntigravityWorkspaceMcpOwned;
type Merge = AntigravityWorkspaceMcpMerge;

const NOTHING_OWNED: Owned = { created: false, servers: {} };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/**
 * One registry server as `provider`'s file names it, or why it stays out:
 * "secret" (it needs a value the file must not hold) or "sse" (the CLI has no
 * client for it). The PATH DAEX builds for a re-pointed `npx` server rides
 * along: it is not a secret.
 */
export function laneMcpEntry(
  provider: LaneMcpFileProvider,
  server: CallerMcpServers[string],
): { entry: Entry } | { skip: "secret" | "sse" } {
  const filters = {
    ...(provider === "kimi" && server.allowedTools?.length ? { enabledTools: [...server.allowedTools] } : {}),
    ...(provider !== "grok" && server.disallowedTools?.length ? { disabledTools: [...server.disallowedTools] } : {}),
  };
  if (server.type === "stdio") {
    const env = Object.entries(server.env ?? {});
    if (env.some(([key]) => !isPathEnvKey(key))) return { skip: "secret" };
    const args = [...(server.args ?? [])];
    if (mcpPlainTextSecretFindings({ args }).some((finding) => finding.kind === "value")) return { skip: "secret" };
    return {
      entry: {
        ...(provider === "kimi" ? { transport: "stdio" } : {}),
        command: server.command,
        ...(args.length ? { args } : {}),
        ...(env.length ? { env: Object.fromEntries(env) } : {}),
        ...filters,
      },
    };
  }
  // Antigravity's check for a web server: no headers, nothing secret in the URL.
  const web = antigravityWorkspaceEntry({ ...server, type: "http" });
  if (!web || "skip" in web) return { skip: "secret" };
  return {
    entry: {
      ...(provider === "grok" ? {} : { transport: server.type === "sse" ? "sse" : "http" }),
      url: server.url,
      ...filters,
    },
  };
}

// ---------------------------------------------------------------------------
// Grok's TOML file: DAEX's entries are whole tables it appends
// ---------------------------------------------------------------------------

function tomlString(value: string): string {
  // A JSON string is a valid TOML basic string.
  return JSON.stringify(value);
}

function tomlValue(value: unknown): string {
  if (typeof value === "string") return tomlString(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  if (isPlainObject(value)) {
    return `{ ${Object.entries(value).map(([key, inner]) => `${tomlString(key)} = ${tomlValue(inner)}`).join(", ")} }`;
  }
  return JSON.stringify(value) ?? "\"\"";
}

/** One server as a `[mcp_servers."<name>"]` table, newline-terminated. */
export function grokMcpTable(name: string, entry: Entry): string {
  const lines = [`[mcp_servers.${tomlString(name)}]`];
  for (const [key, value] of Object.entries(entry)) lines.push(`${key} = ${tomlValue(value)}`);
  return `${lines.join("\n")}\n`;
}

/**
 * The server names a Grok config already defines (headers and dotted keys),
 * or null when DAEX must not append to it: a string that never closes, an
 * `mcp_servers` written as an inline table or a value, or `[[mcp_servers]]`.
 */
function grokConfigServerNames(text: string): Set<string> | null {
  const masked = maskTomlForLineScan(text);
  if (masked === null) return null;
  const names = new Set<string>();
  let table: string[] = [];
  let arrayDepth = 0;
  for (const raw of masked.split("\n")) {
    const line = raw.replace(/\r$/u, "");
    if (arrayDepth > 0) {
      arrayDepth = Math.max(0, arrayDepth + tomlBracketDepthChange(line));
      continue;
    }
    const header = /^\s*(\[\[?)(.*)$/u.exec(line);
    if (header) {
      const key = readTomlKeyPath(header[2]!);
      const close = header[1] === "[[" ? /^\s*\]\]\s*$/u : /^\s*\]\s*$/u;
      if (!key || !close.test(key.rest)) return null;
      table = key.path;
      if (table[0] === "mcp_servers") {
        if (header[1] === "[[" && table.length === 1) return null;
        if (table.length >= 2) names.add(table[1]!);
      }
      continue;
    }
    const key = readTomlKeyPath(line);
    if (!key || !/^\s*=/u.test(key.rest)) continue;
    const full = [...table, ...key.path];
    if (full[0] === "mcp_servers") {
      // `mcp_servers = …` cannot take a table appended after it.
      if (full.length === 1) return null;
      names.add(full[1]!);
    }
    arrayDepth = Math.max(0, tomlBracketDepthChange(key.rest.replace(/^\s*=/u, "")));
  }
  return names;
}

/**
 * Where DAEX's recorded `table` sits in `content` as the WHOLE table: from its
 * header at a line start to the next table header (or the end), with nothing
 * but blank lines after the recorded text. Null when it is not there as a
 * whole: a key or comment the person added inside it makes the table theirs.
 */
function findWholeGrokTable(content: string, table: string): number | null {
  const masked = maskTomlForLineScan(content);
  if (masked === null) return null;
  for (let at = content.indexOf(table); at >= 0; at = content.indexOf(table, at + 1)) {
    if (at > 0 && content[at - 1] !== "\n") continue;
    const after = at + table.length;
    const nextHeader = /^[ \t]*\[/mu.exec(masked.slice(after));
    const end = nextHeader ? after + nextHeader.index : content.length;
    if (!content.slice(after, end).trim()) return at;
  }
  return null;
}

/**
 * The add-only merge for Grok's `config.toml`: DAEX's tables are appended
 * whole, and one is taken out again only while the whole table is still
 * exactly what DAEX wrote (`owned.servers[name].table`). Pure.
 */
export function mergeGrokConfigMcp(text: string | null, owned: Owned, desired: Readonly<Record<string, Entry>>): Merge {
  const wanted = Object.entries(desired);
  if (text == null) {
    if (!wanted.length) return { kind: "unchanged", owned: NOTHING_OWNED, collisions: [] };
    const servers = Object.fromEntries(wanted.map(([name, entry]) => [name, { table: grokMcpTable(name, entry) }]));
    return {
      kind: "write",
      text: Object.values(servers).map((server) => server.table).join("\n"),
      owned: { created: true, servers },
      collisions: [],
    };
  }
  let content = text;
  for (const server of Object.values(owned.servers)) {
    const table = typeof server.table === "string" ? server.table : null;
    if (!table) continue;
    for (const variant of [table, table.replace(/\n/gu, "\r\n")]) {
      const at = findWholeGrokTable(content, variant);
      if (at === null) continue;
      // The blank line DAEX put before its table goes with it.
      const before = content.slice(0, at).replace(/(\r?\n)\r?\n$/u, "$1");
      content = `${before}${content.slice(at + variant.length)}`;
      break;
    }
  }
  const existing = grokConfigServerNames(content);
  if (existing === null) return { kind: "unreadable", owned, collisions: [] };
  const collisions: string[] = [];
  const servers: Record<string, Entry> = {};
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  let next = content;
  for (const [name, entry] of wanted) {
    if (existing.has(name)) {
      collisions.push(name);
      continue;
    }
    const table = grokMcpTable(name, entry);
    servers[name] = { table };
    const separator = !next.trim() ? "" : next.endsWith("\n") ? eol : `${eol}${eol}`;
    next = `${!next.trim() ? "" : next}${separator}${table.replace(/\n/gu, eol)}`;
  }
  const nextOwned: Owned = { created: owned.created, servers };
  if (owned.created && !next.trim()) return { kind: "delete", owned: NOTHING_OWNED, collisions };
  if (next === text) return { kind: "unchanged", owned: nextOwned, collisions };
  return { kind: "write", text: next, owned: nextOwned, collisions };
}

// ---------------------------------------------------------------------------
// The sync
// ---------------------------------------------------------------------------

/** How one CLI's project MCP file is named, filled and merged. */
type LaneMcpSpec = {
  /** The file, relative to the lane folder (forward slashes). */
  relative: string;
  /** One registry server as the file names it, why it stays out, or null when it is not for this file. */
  mapEntry: (server: CallerMcpServers[string]) => { entry: Entry } | { skip: "secret" | "sse" } | null;
  /** The add-only merge of DAEX's entries into the file's text (null: no file). Pure. */
  merge: (text: string | null, owned: Owned, desired: Readonly<Record<string, Entry>>) => Merge;
  /** Names the person already uses outside the file (a global config), so DAEX adds none of them. */
  extraCollisions?: (homeDir: string) => Set<string>;
};

const LANE_MCP_SPECS:Readonly<Record<LaneMcpSyncProvider, LaneMcpSpec>> = {
  kimi: {
    relative: LANE_MCP_FILES.kimi,
    mapEntry: (server) => laneMcpEntry("kimi", server),
    merge: mergeAntigravityWorkspaceMcp,
  },
  grok: {
    relative: LANE_MCP_FILES.grok,
    mapEntry: (server) => laneMcpEntry("grok", server),
    merge: mergeGrokConfigMcp,
  },
  devin: {
    relative: LANE_MCP_FILES.devin,
    mapEntry: (server) => laneMcpEntry("devin", server),
    merge: mergeAntigravityWorkspaceMcp,
  },
  // Web servers only: agy's stdio servers ride ACP `session/new`.
  antigravity: {
    relative: ANTIGRAVITY_WORKSPACE_MCP_RELATIVE,
    mapEntry: antigravityWorkspaceEntry,
    merge: mergeAntigravityWorkspaceMcp,
    extraCollisions: antigravityGlobalServerNames,
  },
};

const LANE_MCP_SYNC_PROVIDERS = Object.keys(LANE_MCP_SPECS) as LaneMcpSyncProvider[];

/** The folder of `provider`'s ownership records: `mcp-launch/<provider>-workspace/`. */
function ownedRecordDir(provider: LaneMcpSyncProvider): string {
  return path.join(resolveMachineAdeLayout().adeDir, "mcp-launch", `${provider}-workspace`);
}

function ownedRecordFile(provider: LaneMcpSyncProvider, folder: string): string {
  // The record's name is part of what is on disk: keep this hash input as it is.
  const key = path.resolve(folder);
  const normalized = process.platform === "win32" ? key.toLowerCase() : key;
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 24);
  return path.join(ownedRecordDir(provider), `${hash}.json`);
}

/** Every ownership record of `provider` with the folder it names. */
function listOwnedRecords(provider: LaneMcpSyncProvider): Array<{ file: string; folder: string; created: boolean }> {
  const dir = ownedRecordDir(provider);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = path.join(dir, name);
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (!isPlainObject(raw) || typeof raw.folder !== "string") return [];
      return [{ file, folder: path.resolve(raw.folder), created: raw.created === true }];
    } catch {
      return [];
    }
  });
}

/**
 * A lane was deleted: drop what DAEX kept for the MCP files it wrote into the
 * lane's folder or any folder under it (a terminal started in a subfolder):
 * Kimi, Grok, Devin, Antigravity. The ownership records under
 * `mcp-launch/<provider>-workspace/` go, and the `.git/info/exclude` rule for
 * a file DAEX created goes too, unless another folder still holds a file DAEX
 * created under the same rule: the exclude list is shared by every worktree
 * of the repository, so one rule covers them all. `folder` is the lane's
 * worktree, already gone, so a subfolder's rule is read from its path under
 * it. `repoFolder` is any checkout of the repository that still exists (the
 * main checkout). Runs on the machine that held the lane. Never throws.
 */
export async function forgetLaneMcpFiles(folder: string, repoFolder: string): Promise<void> {
  const target = path.resolve(folder);
  for (const provider of LANE_MCP_SYNC_PROVIDERS) {
    const relative = LANE_MCP_SPECS[provider].relative;
    try {
      const records = listOwnedRecords(provider);
      const rules = new Set<string>();
      for (const record of records) {
        if (!isPathInside(record.folder, target)) continue;
        fs.rmSync(record.file, { force: true });
        if (!record.created) continue;
        const sub = path.relative(target, record.folder).split(path.sep).filter(Boolean).join("/");
        rules.add(`/${sub ? `${sub}/` : ""}${relative}`);
      }
      if (!rules.size) continue;
      // Another folder's file DAEX created keeps its rule.
      for (const other of records) {
        if (!rules.size) break;
        if (!other.created || isPathInside(other.folder, target) || !fs.existsSync(other.folder)) continue;
        rules.delete(await laneFileExcludeRule(other.folder, relative));
      }
      for (const rule of rules) await removeLaneFileExcludeRule(repoFolder, rule);
    } catch {
      // A leftover record or rule is harmless; the delete goes on.
    }
  }
}

function readOwned(provider: LaneMcpSyncProvider, folder: string): Owned {
  try {
    const raw = JSON.parse(fs.readFileSync(ownedRecordFile(provider, folder), "utf8")) as unknown;
    if (!isPlainObject(raw) || !isPlainObject(raw.servers)) return NOTHING_OWNED;
    const servers: Record<string, Entry> = {};
    for (const [name, entry] of Object.entries(raw.servers)) {
      if (isPlainObject(entry)) servers[name] = entry;
    }
    return { created: raw.created === true, servers };
  } catch {
    return NOTHING_OWNED;
  }
}

function writeOwned(provider: LaneMcpSyncProvider, folder: string, owned: Owned): void {
  const file = ownedRecordFile(provider, folder);
  if (!owned.created && !Object.keys(owned.servers).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  ensurePrivateDirectory(path.dirname(file));
  writePrivateFile(file, `${JSON.stringify({ folder: path.resolve(folder), ...owned }, null, 2)}\n`);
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
 * The names DAEX itself wrote into `provider`'s file in this folder that are
 * still as DAEX wrote them. The MCP scan leaves these out of "the provider's
 * own servers", or the next launch would take DAEX's entry for the person's.
 */
export function daexOwnedLaneMcpNames(provider: LaneMcpSyncProvider, folder: string): Set<string> {
  const owned = readOwned(provider, folder);
  const names = new Set<string>();
  if (!Object.keys(owned.servers).length) return names;
  let text: string;
  try {
    text = fs.readFileSync(path.join(folder, LANE_MCP_SPECS[provider].relative), "utf8");
  } catch {
    return names; // No file: nothing of DAEX's is in it.
  }
  if (provider === "grok") {
    // The same whole-table test the merge uses to take a table out again.
    for (const [name, server] of Object.entries(owned.servers)) {
      const table = typeof server.table === "string" ? server.table : null;
      if (!table) continue;
      if ([table, table.replace(/\n/gu, "\r\n")].some((variant) => findWholeGrokTable(text, variant) !== null)) names.add(name);
    }
    return names;
  }
  try {
    const parsed = JSON.parse(text.replace(/^﻿/u, "")) as unknown;
    const servers = isPlainObject(parsed) && isPlainObject(parsed.mcpServers) ? parsed.mcpServers : {};
    for (const [name, entry] of Object.entries(owned.servers)) {
      if (Object.prototype.hasOwnProperty.call(servers, name) && canonical(servers[name]) === canonical(entry)) names.add(name);
    }
  } catch {
    // A file DAEX cannot read holds nothing of DAEX's it can vouch for.
  }
  return names;
}

export type LaneMcpFileResult = {
  file: string;
  /** Names now in the file as DAEX's. */
  written: string[];
  /** Left out: they need a value DAEX never writes into the lane folder. */
  secret: string[];
  /** Left out: legacy SSE, which the CLI has no client for. */
  sse: string[];
  /** Left out: the person's own server in that file has the name. */
  collisions: string[];
  /**
   * DAEX left the file alone: unreadable to it or changed while read, tracked
   * by Git, or (`outside`) it or its folder links out of the lane, such as a
   * `.grok` that points at the person's own `~/.grok`.
   */
  leftAlone: "unreadable" | "tracked" | "outside" | null;
};

/**
 * The file and its folder are the lane's own: neither is a link that leads
 * out of `folder`. A write through a linked folder would change the person's
 * shared settings for every project, and a rename over a linked file would
 * replace their link. A folder not made yet is the lane's.
 */
function fileStaysInLane(folder: string, file: string): boolean {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  let laneReal: string;
  let dirReal: string;
  try {
    laneReal = fs.realpathSync.native(folder);
  } catch {
    return false;
  }
  try {
    dirReal = fs.realpathSync.native(path.dirname(file));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  const relative = path.relative(laneReal, dirReal);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Brings DAEX's entries in `provider`'s project MCP file in `folder` to
 * `servers`. Runs on the machine that holds the folder, just before the CLI
 * (or an Antigravity chat) starts there. Launches in one folder run one at a
 * time; a file changed between the read and the write is left alone.
 * `homeDir` is where a provider's global config is read (Antigravity's).
 */
export function syncLaneMcpFile(args: {
  provider: LaneMcpSyncProvider;
  folder: string;
  servers: CallerMcpServers | null;
  homeDir?: string;
}): Promise<LaneMcpFileResult> {
  const folder = path.resolve(args.folder);
  const key = `${args.provider}\0${pathKey(folder)}`;
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => syncNow(args.provider, folder, args.servers, args.homeDir ?? os.homedir()));
  queues.set(key, run);
  void run.finally(() => {
    if (queues.get(key) === run) queues.delete(key);
  }).catch(() => undefined);
  return run;
}

async function syncNow(
  provider: LaneMcpSyncProvider,
  folder: string,
  servers: CallerMcpServers | null,
  homeDir: string,
): Promise<LaneMcpFileResult> {
  const spec = LANE_MCP_SPECS[provider];
  const relative = spec.relative;
  const file = path.join(folder, relative);
  const result: LaneMcpFileResult = { file, written: [], secret: [], sse: [], collisions: [], leftAlone: null };
  const taken = spec.extraCollisions?.(homeDir) ?? null;
  const desired: Record<string, Entry> = {};
  for (const [name, server] of Object.entries(servers ?? {})) {
    const mapped = spec.mapEntry(server);
    if (!mapped) continue;
    if ("skip" in mapped) {
      result[mapped.skip].push(name);
      continue;
    }
    if (taken?.has(name)) {
      result.collisions.push(name);
      continue;
    }
    desired[name] = mapped.entry;
  }
  const owned = readOwned(provider, folder);
  // Nothing to add and nothing of DAEX's to take out: no file read, no git.
  if (!Object.keys(desired).length && !Object.keys(owned.servers).length && !owned.created) return result;
  if (!fileStaysInLane(folder, file)) {
    result.leftAlone = "outside";
    return result;
  }

  const readText = (): string | null => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const text = readText();
  if (text != null && await laneFileTrackedByGit(folder, relative)) {
    result.leftAlone = "tracked";
    return result;
  }
  const merge = spec.merge(text, owned, desired);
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
    if (merge.owned.created && text == null) await excludeLaneFileFromGit(folder, relative);
  } else if (merge.kind === "delete") {
    fs.rmSync(file, { force: true });
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // The folder holds other things (skills, rules, settings): it stays.
    }
  }
  writeOwned(provider, folder, merge.owned);
  result.written = Object.keys(merge.owned.servers);
  return result;
}
