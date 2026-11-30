/**
 * The MCP servers for one tracked agent CLI (a Work terminal ADE launches or
 * resumes): the user's own servers a chat on that account gets
 * (`mcpUserServersForLaunch.ts`), and the servers of ADE's MCP registry
 * (Settings > Integrations > MCP servers, "every agent ADE launches gets"),
 * the same set a chat gets (`mcpRegistryLaunch.ts`). A terminal's launch
 * command is a command line, can be typed into the shell as text, and is kept
 * for resume, so no server definition may put a secret there:
 *
 * - Claude reads its servers from a private ADE-owned file
 *   (`--mcp-config <path>`), so every server can go, env values included.
 * - Copilot reads them the same way (`--additional-mcp-config @<path>`).
 * - Muse takes `-c mcpServers.<name>=<json>` on the command line, so like
 *   Codex it gets only registry stdio servers that carry no secret or env.
 * - Qwen 0.28.7 takes `--mcp-config <path>` (a `{ mcpServers }` file) and puts
 *   those servers above its own settings', so the registry's servers go there;
 *   the user's own Qwen servers already load from Qwen's settings.
 * - Codex has no file form for this, so a server whose env, headers,
 *   arguments or URL look like they carry a secret is left to start as the
 *   user configured it (or, on an ADE account, not at all), and a registry
 *   server with a secret value is left out.
 *
 * The others take the registry's servers through a file of their own, below:
 * Droid's `--settings` overlay and Pi's `--extension` (private DAEX files),
 * Cursor's `--plugin-dir` plugin (a private folder, values by `${env:…}`),
 * Antigravity's, Kimi's, Grok's and Devin's project MCP file in the lane
 * (add-only, secret-free), and an OpenCode terminal's DAEX server profile.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ensurePrivateDirectory, writePrivateFile } from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import { resolveMachineAdeLayout } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { providerInstanceLaunchEnv, type LaunchProfile, type ProviderInstanceLaunchTarget, type TrackedCliUserMcp } from "../../../shared/cliLaunch";
import { mcpPlainTextSecretFindings } from "../../../shared/mcpServerImport";
import { callerMcpServersToOpenCodeConfig, type CallerMcpServers, type OpenCodeMcpServerConfig } from "../../../shared/callerMcpServers";
import { resolveMcpRegistryForLaunch } from "../chat/mcpRegistryLaunch";
import { createChatUserMcp } from "./chatUserMcp";
import { cursorMcpPluginRoot, cursorMcpPluginSessionDirName } from "./cursorMcpPluginDir";
import { captureError } from "../../../shared/sentry/capture";
import { syncAntigravityWorkspaceMcp, type AntigravityWorkspaceMcpResult } from "./antigravityWorkspaceMcp";
import { syncLaneMcpFile, type LaneMcpFileProvider, type LaneMcpFileResult } from "./laneMcpConfigFile";
import { isRecord } from "./mcpProviderConfigScan";
import { resolveClaudeUserServers, resolveCodexUserServers } from "./mcpUserServersForLaunch";
import { sharedNpxDirectLauncher } from "./npxDirectLaunch";

/**
 * The main checkout of a git worktree (its `.git` file reads
 * `gitdir: <main>/.git/worktrees/<name>`), which Claude keys a project's
 * local-scope servers by. Null for a main checkout or anything unreadable.
 */
function mainCheckoutOf(cwd: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(cwd, ".git"), "utf8");
  } catch {
    return null; // A main checkout has a `.git` folder, not a file.
  }
  const gitdir = text.match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
  if (!gitdir) return null;
  const worktrees = path.dirname(path.resolve(cwd, gitdir));
  if (path.basename(worktrees) !== "worktrees") return null;
  return path.dirname(path.dirname(worktrees));
}

/** npx's own switches, which take no value. */
const NPX_SWITCHES = new Set(["-y", "--yes", "-q", "--quiet", "--silent", "--"]);

/** A flag whose value is a credential by its name (`--token`, `--api-key`, `--cookie`, …). */
const CREDENTIAL_FLAG = /^--?[\w-]*(token|key|secret|pass|cookie|session|auth|bearer|cred|sig)[\w-]*(=|$)/i;

/**
 * True unless a Codex overlay entry is known to carry nothing secret onto the
 * command line. Conservative on purpose: a server it refuses starts as the
 * user configured it (or, on an ADE account, not at all), never with its
 * secret in the terminal.
 */
function codexEntryCarriesSecret(entry: Record<string, unknown>): boolean {
  // The only env a re-pointed server may carry is the PATH ADE built.
  const isPathKey = (key: string) => (process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH");
  if (isRecord(entry.env) && Object.keys(entry.env).some((key) => !isPathKey(key))) return true;
  if (isRecord(entry.http_headers) && Object.keys(entry.http_headers).length) return true;
  const args = Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [];
  if (args.some((arg) => CREDENTIAL_FLAG.test(arg))) return true;
  // A flag's value can be anything (`-p hunter2`), so only standalone flags
  // (`--headless`) and bare words that follow no flag (`mcp`) may ride.
  // npx's own switches take no value.
  // Including grouped short switches (`-yq`).
  const takesNoValue = (flag: string) => NPX_SWITCHES.has(flag) || /^-[yq]+$/.test(flag);
  if (args.some((arg, index) => {
    // `-phunter2` is a short flag with its value attached.
    if (/^-[^-]./.test(arg) && !takesNoValue(arg)) return true;
    if (arg.startsWith("-")) return arg.includes("=");
    const previous = index > 0 ? args[index - 1]! : "";
    return previous.startsWith("-") && !takesNoValue(previous);
  })) return true;
  const url = typeof entry.url === "string" ? entry.url : undefined;
  if (url) {
    try {
      const parsed = new URL(url);
      // A fragment can carry a token too (`#access_token=…`), and the whole
      // URL lands on Codex's command line.
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return true;
    } catch {
      return true;
    }
  }
  return mcpPlainTextSecretFindings({ args, url }).some((finding) => finding.kind === "value");
}

/** How long a written config is kept. Claude reads it once, at startup. */
const CLAUDE_MCP_CONFIG_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Write a Claude MCP config into ADE's own private folder and answer its
 * path. Named by its content, so a resume that resolves the same servers
 * reuses the same file. Claude reads it only when it starts and every
 * resume writes it again, so copies older than a day are removed: a value
 * the user rotated does not stay on disk.
 */
function writeClaudeMcpConfigFile(servers: Record<string, unknown>, prefix: "claude" | "copilot" | "qwen" = "claude"): string {
  const contents = `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
  const dir = path.join(resolveMachineAdeLayout().adeDir, "mcp-launch");
  const file = path.join(dir, `${prefix}-${createHash("sha256").update(contents).digest("hex").slice(0, 24)}.json`);
  ensurePrivateDirectory(dir);
  writePrivateFile(file, contents);
  const cutoff = Date.now() - CLAUDE_MCP_CONFIG_KEEP_MS;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    // Pruning is best-effort; the config this launch needs is written.
    captureError(error, { fingerprint: ["mcp", "tracked_cli_config_prune"], tags: { provider: prefix } });
  }
  for (const name of names) {
    if (!/^(claude|copilot|qwen)-[0-9a-f]+\.json$/.test(name)) continue;
    const other = path.join(dir, name);
    if (other === file) continue;
    try {
      if (fs.statSync(other).mtimeMs < cutoff) fs.rmSync(other, { force: true });
    } catch (error) {
      captureError(error, { fingerprint: ["mcp", "tracked_cli_config_prune"], tags: { provider: prefix } });
    }
  }
  return file;
}

/**
 * Reads one MCP secret value from the account vault, for registry servers
 * whose env or header values live there. Set once by the process that holds
 * the vault (the brain); with none set, a registry server that needs a value
 * is left out of a terminal launch rather than started without it.
 */
let registrySecretReader: ((vaultKey: string) => string | null) | null = null;

export function setTrackedCliRegistrySecretReader(reader: ((vaultKey: string) => string | null) | null): void {
  registrySecretReader = reader;
}

/** The tracked CLIs ADE hands MCP servers to. */
type TrackedCliMcpProvider = "claude" | "codex" | "copilot" | "qwen" | "muse";
const TRACKED_CLI_MCP_PROVIDERS: ReadonlySet<string> = new Set<TrackedCliMcpProvider>(["claude", "codex", "copilot", "qwen", "muse"]);

/** Whether a tracked CLI of this provider can be handed MCP servers at launch. */
export function trackedCliTakesMcpServers(provider: string): provider is TrackedCliMcpProvider {
  return TRACKED_CLI_MCP_PROVIDERS.has(provider);
}

/**
 * The registry servers a terminal launch of this provider gets: on for this
 * project and computer, not already started by the provider's own config
 * (`chatUserMcp.registryServers`), with every value they name in hand. A
 * terminal has no line to say a server started without its key, so such a
 * server (or one whose sign-in ran out) is left out, and so is one with a
 * per-tool filter the CLI's config cannot carry.
 */
function trackedCliRegistryServers(args: {
  provider: TrackedCliMcpProvider | "droid" | "pi" | "antigravity" | "cursor" | "opencode" | LaneMcpFileProvider;
  cwd: string;
  projectRoot: string;
  env: NodeJS.ProcessEnv;
}): CallerMcpServers {
  const registry = resolveMcpRegistryForLaunch({
    adeHome: resolveMachineAdeLayout().adeDir,
    projectRoot: args.projectRoot,
    provider: args.provider,
    readSecret: (vaultKey) => registrySecretReader?.(vaultKey) ?? null,
  });
  if (!registry.servers) return {};
  const incomplete = new Set([
    ...registry.missing.map((entry) => entry.split(":")[0]!.trim()),
    ...registry.signInExpired,
  ]);
  const complete: CallerMcpServers = {};
  for (const [name, server] of Object.entries(registry.servers)) {
    if (incomplete.has(name)) continue;
    // Qwen's file carries both filters (`includeTools`, `excludeTools`), and
    // so do Droid's, Antigravity's, Kimi's (`enabledTools`, `disabledTools`)
    // and Devin's (`disabledTools` only); Copilot's and Cursor's take the
    // allow list (`tools`, `enabledTools`).
    const takesBothFilters = args.provider === "qwen" || args.provider === "droid" || args.provider === "antigravity" || args.provider === "kimi";
    const takesAllowList = takesBothFilters || args.provider === "copilot" || args.provider === "cursor";
    const takesDenyList = takesBothFilters || args.provider === "devin";
    if ((server.disallowedTools?.length && !takesDenyList) || (server.allowedTools?.length && !takesAllowList)) continue;
    complete[name] = server;
  }
  if (!Object.keys(complete).length) return {};
  return createChatUserMcp({ projectRoot: args.projectRoot })
    .registryServers({ provider: args.provider, cwd: args.cwd, env: args.env }, complete) ?? {};
}

/** A registry server as Claude's `--mcp-config` file names it. */
function claudeFileServer(server: CallerMcpServers[string]): Record<string, unknown> {
  return server.type === "stdio"
    ? { type: "stdio", command: server.command, args: server.args ?? [], ...(server.env ? { env: server.env } : {}) }
    : { type: server.type, url: server.url, ...(server.headers ? { headers: server.headers } : {}) };
}

/** A registry server as Copilot's `--additional-mcp-config` file names it. */
function copilotFileServer(server: CallerMcpServers[string]): Record<string, unknown> {
  const tools = server.allowedTools?.length ? server.allowedTools : ["*"];
  return server.type === "stdio"
    ? { type: "local", command: server.command, args: server.args ?? [], ...(server.env ? { env: server.env } : {}), tools }
    : { type: server.type, url: server.url, ...(server.headers ? { headers: server.headers } : {}), tools };
}

/**
 * A registry server as Qwen's `--mcp-config` file names it (Qwen 0.28.7
 * `parseMcpConfig`): `command` for stdio, `httpUrl` for streamable HTTP, `url`
 * for SSE, with its tool filters. Qwen puts these servers above the ones in
 * its own settings.
 */
function qwenFileServer(server: CallerMcpServers[string]): Record<string, unknown> {
  const filters = {
    ...(server.allowedTools?.length ? { includeTools: [...server.allowedTools] } : {}),
    ...(server.disallowedTools?.length ? { excludeTools: [...server.disallowedTools] } : {}),
  };
  if (server.type === "stdio") {
    return { command: server.command, args: server.args ?? [], ...(server.env ? { env: server.env } : {}), ...filters };
  }
  return {
    ...(server.type === "sse" ? { url: server.url } : { httpUrl: server.url }),
    ...(server.headers ? { headers: server.headers } : {}),
    ...filters,
  };
}

/** A registry server as a Codex `mcp_servers.<name>` overlay, before the secret check. */
function codexOverlayServer(server: CallerMcpServers[string]): Record<string, unknown> {
  return server.type === "stdio"
    ? { command: server.command, args: server.args ?? [], ...(server.env ? { env: server.env } : {}) }
    : { url: server.url, ...(server.headers ? { http_headers: server.headers } : {}) };
}

export async function resolveTrackedCliUserMcp(args: {
  provider: string;
  cwd: string | null | undefined;
  projectRoot?: string | null;
  instance?: ProviderInstanceLaunchTarget | null;
  /** A harness preset's env, which can name its own config home. */
  presetEnv?: Record<string, string> | null;
}): Promise<TrackedCliUserMcp | null> {
  const cwd = args.cwd?.trim();
  const provider = args.provider;
  if (!cwd || !trackedCliTakesMcpServers(provider)) return null;
  const launcher = sharedNpxDirectLauncher();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...providerInstanceLaunchEnv(provider, args.instance),
    ...(args.presetEnv ?? {}),
  };
  const projectRoot = args.projectRoot ?? mainCheckoutOf(cwd);
  const registryFor = (): CallerMcpServers => {
    try {
      return trackedCliRegistryServers({ provider, cwd, projectRoot: projectRoot ?? cwd, env });
    } catch (error) {
      captureError(error, {
        fingerprint: ["mcp", "tracked_cli_registry_servers", args.provider],
        tags: { provider: args.provider },
      });
      return {};
    }
  };
  try {
    if (args.provider === "copilot") {
      const registry = registryFor();
      const servers = Object.fromEntries(Object.entries(registry).map(([name, server]) => [name, copilotFileServer(server)]));
      return Object.keys(servers).length ? { copilotConfigPath: writeClaudeMcpConfigFile(servers, "copilot") } : null;
    }
    // Qwen keeps the servers its own settings name; DAEX's file adds the registry's.
    if (args.provider === "qwen") {
      const servers = Object.fromEntries(Object.entries(registryFor()).map(([name, server]) => [name, qwenFileServer(server)]));
      return Object.keys(servers).length ? { qwenConfigPath: writeClaudeMcpConfigFile(servers, "qwen") } : null;
    }
    // Muse takes servers only as `-c mcpServers.<name>=<json>` on the command
    // line, and a secret only as a `${VAR}` reference, so (as with Codex) only a
    // registry stdio server whose definition carries no value and needs no env
    // goes; Muse keeps the servers its own config names.
    if (args.provider === "muse") {
      const servers = Object.entries(registryFor()).flatMap(([name, server]) => {
        if (server.type !== "stdio" || Object.keys(server.env ?? {}).length) return [];
        const serverArgs = [...(server.args ?? [])];
        return codexEntryCarriesSecret({ command: server.command, args: serverArgs })
          ? []
          : [{ name, command: server.command, args: serverArgs }];
      });
      return servers.length ? { muse: servers } : null;
    }
    if (args.provider === "codex") {
      const overlay = await resolveCodexUserServers(launcher, { env, cwd, skipNames: new Set(["computer_use"]) });
      const registry = Object.fromEntries(Object.entries(registryFor())
        .filter(([name]) => name !== "computer_use")
        .map(([name, server]) => [name, codexOverlayServer(server)]));
      const merged = { ...overlay, ...registry };
      const safe = Object.fromEntries(Object.entries(merged).filter(([, entry]) => !codexEntryCarriesSecret(entry)));
      return Object.keys(safe).length ? { codex: safe } : null;
    }
    const userServers = await resolveClaudeUserServers(launcher, {
      env,
      cwd,
      projectRoots: projectRoot ? [projectRoot] : [],
      settingSources: ["user", "local"],
    });
    const registry = Object.fromEntries(Object.entries(registryFor()).map(([name, server]) => [name, claudeFileServer(server)]));
    const servers = { ...userServers, ...registry };
    return Object.keys(servers).length ? { claudeConfigPath: writeClaudeMcpConfigFile(servers) } : null;
  } catch (error) {
    // The CLI still starts with the servers its own config gives it.
    captureError(error, {
      fingerprint: ["mcp", "tracked_cli_user_servers", args.provider],
      tags: { provider: args.provider },
    });
    return null;
  }
}

/**
 * An Antigravity terminal's web MCP servers: the registry's HTTP servers added
 * to the lane's own `.agents/mcp_config.json`, which agy reads at start (agy
 * has no MCP launch flag). Add-only, no secret written, and kept out of Git
 * (`antigravityWorkspaceMcp.ts`). Stdio registry servers stay with agy's own
 * config: the TUI has no per-launch way to take them.
 */
export async function syncAntigravityTerminalMcp(args: { cwd: string; projectRoot?: string | null }): Promise<AntigravityWorkspaceMcpResult | null> {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: "antigravity",
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    return await syncAntigravityWorkspaceMcp({ folder: cwd, servers: registry });
  } catch (error) {
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", "antigravity"], tags: { provider: "antigravity" } });
    return null;
  }
}

/**
 * A Kimi, Grok or Devin terminal's MCP servers: the registry's servers that
 * need no secret, added to the CLI's own project MCP file in the lane before
 * it starts (`laneMcpConfigFile.ts`; add-only, kept out of Git). None of the
 * three TUIs has an MCP launch flag.
 */
export async function syncLaneTerminalMcp(args: {
  provider: LaneMcpFileProvider;
  cwd: string;
  projectRoot?: string | null;
}): Promise<LaneMcpFileResult | null> {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: args.provider,
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    return await syncLaneMcpFile({ provider: args.provider, folder: cwd, servers: registry });
  } catch (error) {
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", args.provider], tags: { provider: args.provider } });
    return null;
  }
}

/**
 * The registry's servers for an OpenCode terminal, in OpenCode's config
 * shape, or null when there are none. The terminal attaches to a DAEX server
 * whose profile is keyed by exactly this set (`openCodeProfileFor`), so the
 * shared server, and every session on it, keeps its own tools. Values live in
 * that server's private config file, as a DAEX OpenCode chat's do.
 */
export function openCodeTerminalMcpServers(args: { cwd: string; projectRoot?: string | null }): Record<string, OpenCodeMcpServerConfig> | null {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: "opencode",
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    return Object.keys(registry).length ? callerMcpServersToOpenCodeConfig(registry) : null;
  } catch (error) {
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", "opencode"], tags: { provider: "opencode" } });
    return null;
  }
}

/** How long a Cursor terminal's plugin folder is kept; Cursor reads it at startup. */
const CURSOR_PLUGIN_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * A registry server as a Cursor plugin's `.mcp.json` names it, with every
 * value that could be a secret moved out of the file: env and header values
 * always, an argument that looks like one, and a URL that carries credentials,
 * a query or a fragment. Each becomes `${env:<name>}`, which cursor-agent
 * 2026.11.22 expands from its own environment when it loads the plugin
 * (`cursor-plugins` `mcp-parser`), and its value goes in `env` for the
 * terminal's launch env.
 */
function cursorPluginServer(
  server: CallerMcpServers[string],
  nextVariable: () => string,
  env: Record<string, string>,
): Record<string, unknown> {
  const hidden = (value: string): string => {
    const name = nextVariable();
    env[name] = value;
    return `\${env:${name}}`;
  };
  const tools = server.allowedTools?.length ? { enabledTools: [...server.allowedTools] } : {};
  if (server.type === "stdio") {
    const args = server.args ?? [];
    const secretArg = (index: number): boolean =>
      mcpPlainTextSecretFindings({ args: [args[index]!] }).some((finding) => finding.kind === "value")
      || (index > 0 && CREDENTIAL_FLAG.test(args[index - 1]!) && !args[index - 1]!.includes("=") && !args[index]!.startsWith("-"));
    return {
      command: server.command,
      ...(args.length ? { args: args.map((arg, index) => (secretArg(index) ? hidden(arg) : arg)) } : {}),
      ...(server.env && Object.keys(server.env).length
        ? { env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, isPathEnvKey(key) ? value : hidden(value)])) }
        : {}),
      ...tools,
    };
  }
  let urlHoldsSecret = mcpPlainTextSecretFindings({ url: server.url }).some((finding) => finding.kind === "value");
  try {
    const parsed = new URL(server.url);
    urlHoldsSecret ||= Boolean(parsed.username || parsed.password || parsed.search || parsed.hash);
  } catch {
    urlHoldsSecret = true;
  }
  return {
    url: urlHoldsSecret ? hidden(server.url) : server.url,
    ...(server.headers && Object.keys(server.headers).length
      ? { headers: Object.fromEntries(Object.entries(server.headers).map(([key, value]) => [key, hidden(value)])) }
      : {}),
    ...tools,
  };
}

function isPathEnvKey(key: string): boolean {
  return process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH";
}

/**
 * A Cursor terminal's MCP servers: a private per-terminal plugin folder
 * (`cursor-agent --plugin-dir <dir>`), outside the lane, holding the
 * registry's servers in `.mcp.json`. cursor-agent 2026.11.22 registers a
 * `--plugin-dir` folder as a local plugin (named by the folder, `daex`) when
 * the signed-in profile has `enableUserLocalPlugins` (its default), reads the
 * plugin's `.mcp.json`, and starts those servers without the approval its
 * project `.cursor/mcp.json` needs. No secret is in the file: each value is a
 * `${env:…}` reference, and the values come back in `env` for the terminal's
 * launch env (Cursor expands them from its own environment). Null when the
 * registry has nothing for Cursor here.
 */
export function writeCursorMcpPlugin(args: {
  sessionId: string;
  cwd: string;
  projectRoot?: string | null;
}): { pluginDir: string; env: Record<string, string>; serverCount: number } | null {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: "cursor",
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    if (!Object.keys(registry).length) return null;
    const env: Record<string, string> = {};
    let counter = 0;
    const nextVariable = () => `DAEX_MCP_VALUE_${++counter}`;
    const servers = Object.fromEntries(Object.entries(registry).map(([name, server]) => [name, cursorPluginServer(server, nextVariable, env)]));
    const root = cursorMcpPluginRoot();
    const safeId = cursorMcpPluginSessionDirName(args.sessionId);
    const sessionDir = path.join(root, safeId);
    // Cursor names a `--plugin-dir` plugin by its folder.
    const pluginDir = path.join(sessionDir, "daex");
    ensurePrivateDirectory(root);
    ensurePrivateDirectory(sessionDir);
    ensurePrivateDirectory(pluginDir);
    ensurePrivateDirectory(path.join(pluginDir, ".cursor-plugin"));
    writePrivateFile(
      path.join(pluginDir, ".cursor-plugin", "plugin.json"),
      `${JSON.stringify({ name: "daex", description: "DAEX's MCP servers for this terminal" }, null, 2)}\n`,
    );
    writePrivateFile(path.join(pluginDir, ".mcp.json"), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
    const cutoff = Date.now() - CURSOR_PLUGIN_KEEP_MS;
    try {
      for (const name of fs.readdirSync(root)) {
        if (name === safeId) continue;
        const other = path.join(root, name);
        if (fs.statSync(other).mtimeMs < cutoff) fs.rmSync(other, { recursive: true, force: true });
      }
    } catch (error) {
      captureError(error, { fingerprint: ["mcp", "tracked_cli_config_prune"], tags: { provider: "cursor" } });
    }
    return { pluginDir, env, serverCount: Object.keys(servers).length };
  } catch (error) {
    // The CLI still starts with the servers its own config gives it.
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", "cursor"], tags: { provider: "cursor" } });
    return null;
  }
}

/** A registry server as Droid's `mcp.mcpServers` names it (droid 1.23 runtime settings). */
function droidSettingsServer(server: CallerMcpServers[string]): Record<string, unknown> {
  const filters = {
    ...(server.allowedTools?.length ? { enabledTools: server.allowedTools } : {}),
    ...(server.disallowedTools?.length ? { disabledTools: server.disallowedTools } : {}),
  };
  return server.type === "stdio"
    ? { type: "stdio", command: server.command, args: server.args ?? [], ...(server.env ? { env: server.env } : {}), ...filters }
    : { type: server.type, url: server.url, ...(server.headers ? { headers: server.headers } : {}), ...filters };
}

/** How long a written CLI settings file is kept; the CLI reads it once, at startup. */
const CLI_SETTINGS_FILE_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Write a launch file into DAEX's own private folder (owner-only) and answer
 * its path. Named by its content, so a resume that resolves the same servers
 * reuses the file; copies older than a day are removed, so a value the person
 * rotated does not stay on disk.
 */
function writePrivateLaunchFile(prefix: "droid" | "pi", extension: "json" | "mjs", contents: string): string {
  const dir = path.join(resolveMachineAdeLayout().adeDir, "mcp-launch");
  const file = path.join(dir, `${prefix}-${createHash("sha256").update(contents).digest("hex").slice(0, 24)}.${extension}`);
  ensurePrivateDirectory(dir);
  writePrivateFile(file, contents);
  const cutoff = Date.now() - CLI_SETTINGS_FILE_KEEP_MS;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    captureError(error, { fingerprint: ["mcp", "tracked_cli_config_prune"], tags: { provider: prefix } });
  }
  const own = new RegExp(`^${prefix}-[0-9a-f]+\.${extension}$`);
  for (const name of names) {
    if (!own.test(name)) continue;
    const other = path.join(dir, name);
    if (other === file) continue;
    try {
      if (fs.statSync(other).mtimeMs < cutoff) fs.rmSync(other, { force: true });
    } catch (error) {
      captureError(error, { fingerprint: ["mcp", "tracked_cli_config_prune"], tags: { provider: prefix } });
    }
  }
  return file;
}

/**
 * A Droid terminal's `--settings` overlay with the MCP registry's servers
 * added (`mcp.mcpServers`, which droid 1.23's runtime settings take), written
 * to a private DAEX file. `settings` is what the launch line would have
 * written itself (`droidLaunchLineSettings`); the line then copies this file
 * instead, so no server's env or headers reach the command line. Null when
 * the registry has nothing for Droid here (the line stays as it is). The
 * person's own Droid servers keep loading from Droid's own `mcp.json`.
 */
export function writeDroidLaunchSettingsWithMcp(args: {
  settings: Record<string, unknown>;
  cwd: string;
  projectRoot?: string | null;
}): string | null {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: "droid",
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    const servers = Object.fromEntries(Object.entries(registry).map(([name, server]) => [name, droidSettingsServer(server)]));
    if (!Object.keys(servers).length) return null;
    const existing = args.settings.mcp && typeof args.settings.mcp === "object" && !Array.isArray(args.settings.mcp)
      ? args.settings.mcp as Record<string, unknown>
      : {};
    const existingServers = existing.mcpServers && typeof existing.mcpServers === "object"
      ? existing.mcpServers as Record<string, unknown>
      : {};
    const merged = {
      ...args.settings,
      mcp: { ...existing, mcpServers: { ...servers, ...existingServers } },
    };
    return writePrivateLaunchFile("droid", "json", `${JSON.stringify(merged, null, 2)}\n`);
  } catch (error) {
    // The CLI still starts with the servers its own config gives it.
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", "droid"], tags: { provider: "droid" } });
    return null;
  }
}

/**
 * A Pi terminal's MCP servers: an extension file (`pi --extension <path>`)
 * that registers the MCP registry's servers in Pi's own MCP support
 * (`pi.registerMcpServer`, Pi 1.7), the way DAEX's Pi chats get them. Pi has
 * no MCP launch flag. Written to a private DAEX file, so no server's env or
 * headers reach the command line. Null when the registry has nothing for Pi.
 * Values go in as Pi keeps literals (`$` doubled, a leading `!` escaped), so
 * Pi never reads a registry value as a variable or a command.
 */
export function writePiMcpExtension(args: { cwd: string; projectRoot?: string | null }): string | null {
  const cwd = args.cwd.trim();
  if (!cwd) return null;
  try {
    const registry = trackedCliRegistryServers({
      provider: "pi",
      cwd,
      projectRoot: args.projectRoot ?? mainCheckoutOf(cwd) ?? cwd,
      env: process.env,
    });
    const literal = (value: string): string => {
      const escaped = value.replace(/\$/gu, "$$$$");
      return escaped.startsWith("!") ? `$${escaped}` : escaped;
    };
    const literals = (values: Record<string, string> | undefined) =>
      values && Object.keys(values).length
        ? Object.fromEntries(Object.entries(values).map(([key, value]) => [key, literal(value)]))
        : undefined;
    const servers: Record<string, Record<string, unknown>> = {};
    for (const [name, server] of Object.entries(registry)) {
      if (server.type === "stdio") {
        const env = literals(server.env);
        servers[name] = { command: server.command, ...(server.args?.length ? { args: server.args } : {}), ...(env ? { env } : {}) };
      } else if (server.type === "http") {
        const headers = literals(server.headers);
        servers[name] = { url: server.url, ...(headers ? { headers } : {}) };
      }
      // Pi has no SSE client; such a server is left to Pi's own config.
    }
    if (!Object.keys(servers).length) return null;
    const source = [
      "// Written by DAEX: the MCP registry's servers for this Pi terminal.",
      `const servers = ${JSON.stringify(servers)};`,
      "export default function daexMcpServers(pi) {",
      "  if (typeof pi?.registerMcpServer !== \"function\") return;",
      "  for (const [name, config] of Object.entries(servers)) {",
      "    try { pi.registerMcpServer(name, config); } catch { /* Pi's own server of that name wins */ }",
      "  }",
      "}",
      "",
    ].join("\n");
    return writePrivateLaunchFile("pi", "mjs", source);
  } catch (error) {
    captureError(error, { fingerprint: ["mcp", "tracked_cli_user_servers", "pi"], tags: { provider: "pi" } });
    return null;
  }
}
