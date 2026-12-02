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
 *
 * The sync itself is the one Kimi's, Grok's and Devin's files use
 * (`laneMcpConfigFile.ts`, `syncLaneMcpFile({ provider: "antigravity" })`).
 * This file holds what is Antigravity's own: the entry mapping, the JSON
 * merge (Kimi and Devin share it), the global file's names and the notice.
 */

import fs from "node:fs";
import path from "node:path";

import { BRAND } from "../../../shared/brand";
import type { CallerMcpServers } from "../../../shared/callerMcpServers";
import { mcpPlainTextSecretFindings } from "../../../shared/mcpServerImport";

/** The workspace file, relative to the lane folder. */
export const ANTIGRAVITY_WORKSPACE_MCP_RELATIVE = ".agents/mcp_config.json";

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

/** The server names in agy's global `~/.gemini/config/mcp_config.json`: the person's, so DAEX adds none of them. */
export function antigravityGlobalServerNames(homeDir: string): Set<string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8").replace(/^﻿/, "")) as unknown;
    return new Set(isPlainObject(parsed) && isPlainObject(parsed.mcpServers) ? Object.keys(parsed.mcpServers) : []);
  } catch {
    return new Set();
  }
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
  /** The file is not plain JSON, Git tracks it, or it links out of the lane, so DAEX left it alone. */
  leftAlone: "unreadable" | "tracked" | "outside" | null;
};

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
  } else if (result.leftAlone === "outside") {
    lines.push(`${ANTIGRAVITY_WORKSPACE_MCP_RELATIVE} links outside this lane, so ${BRAND.NAME} adds no web MCP servers to it (they would change your settings for every project).`);
  }
  return lines.length ? lines.join(" ") : null;
}
