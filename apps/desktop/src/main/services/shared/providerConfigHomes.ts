import { homedir } from "node:os";
import path from "node:path";
import { resolveAdeOpenCodeStoreDir } from "../../../shared/opencodeDataHome";
import { shouldIsolateEmbeddedProviderLogins } from "../../../shared/providerLoginIsolation";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

/**
 * Provider config: where it lives, and who owns each key.
 *
 * THE RULE. ADE hands its settings to every provider SDK at the highest
 * precedence tier available — above the user's own config files, and in some
 * cases above their per-project config too. So ADE must name a key only when it
 * genuinely owns it: there is ADE UI for it and ADE's value is the truth.
 * Otherwise the key stays absent and the provider's own precedence resolves it.
 *
 * Absence is the only way to say nothing. A substituted default is a real value
 * that wins, which is how ADE spent five providers silently overriding
 * configuration the user had set. Verified per provider by live probe:
 *
 *   Claude   omit -> the user's settings.json applies; "Default" is a real style
 *   Codex    omit -> config.toml service_tier applies; null forces "default"
 *   Droid    omit -> ~/.factory/settings.json applies, per key; null wedges the
 *                    RPC for 30s, so omit, never null
 *   Cursor   ADE always sends an explicit false, so ~/.cursor/sandbox.json is
 *                    never consulted; ADE hook denials are the permission guard
 *   OpenCode OPENCODE_CONFIG_CONTENT deep-merges last, so any key ADE names wins
 *
 * Each adapter states only its own non-derivable fact and points here.
 *
 * Where each provider CLI keeps its user-level config:
 *
 * Every one of these has an env override that the provider's own binary honours,
 * and the overrides do NOT share a shape — `CODEX_HOME` and `CLAUDE_CONFIG_DIR`
 * name the config directory itself, while `FACTORY_HOME_OVERRIDE` replaces the
 * HOME that `.factory` is then appended to. Hardcoding `~/.codex` or `~/.factory`
 * makes ADE read a different directory than the process it spawns, so ADE and the
 * CLI disagree about the user's configuration inside a single session.
 *
 * `homeDir` is for callers that already resolved a home of their own; everything
 * else stays on `homedir()` so this matches how ADE resolved these paths
 * before, and so tests that stub `os.homedir()` keep working.
 */

type HomeArg = { env?: NodeJS.ProcessEnv; homeDir?: string };

function baseHome(args: HomeArg): string {
  return path.resolve(args.homeDir?.trim().length ? args.homeDir : homedir());
}

function trimmed(value: string | undefined): string | null {
  const next = value?.trim();
  return next?.length ? next : null;
}

/** `CLAUDE_CONFIG_DIR` names the config directory itself. */
export function claudeConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).CLAUDE_CONFIG_DIR);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".claude");
}

/** `CODEX_HOME` names the config directory itself, not the parent. */
export function codexConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).CODEX_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".codex");
}

/**
 * `FACTORY_HOME_OVERRIDE` replaces the HOME directory; Droid appends `.factory`
 * to it (`join($R(), ".factory")` in the v0.70.0 binary, where `$R()` is
 * `process.env.FACTORY_HOME_OVERRIDE || homedir()`).
 */
export function factoryConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).FACTORY_HOME_OVERRIDE);
  return path.join(configured ? path.resolve(configured) : baseHome(args), ".factory");
}

/** `QWEN_HOME` names the config directory itself (CODEX_HOME shape). */
export function qwenConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).QWEN_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".qwen");
}

/** `PI_CODING_AGENT_DIR` names Pi's agent directory itself; it defaults to `~/.pi/agent`. */
export function piAgentDir(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).PI_CODING_AGENT_DIR);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".pi", "agent");
}

/** `XDG_CONFIG_HOME`, else `~/.config`. */
export function xdgConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).XDG_CONFIG_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".config");
}

/** OpenCode follows the XDG layout on every platform, Windows included. */
export function openCodeConfigDir(args: HomeArg = {}): string {
  return path.join(xdgConfigHome(args), "opencode");
}

/**
 * Muse's config folder on every platform: `$XDG_CONFIG_HOME/muse`, else
 * `$HOME/.config/muse`, else `%USERPROFILE%\.config\muse` (no `%APPDATA%` branch).
 */
export function museConfigDir(args: HomeArg = {}): string {
  const env = args.env ?? process.env;
  const xdg = trimmed(env.XDG_CONFIG_HOME);
  if (xdg) return path.join(xdg, "muse");
  const home = args.homeDir?.trim() || trimmed(env.HOME) || trimmed(env.USERPROFILE) || homedir();
  return path.join(home, ".config", "muse");
}

/** Devin's user config folder: `%APPDATA%\devin` on Windows, `<XDG config>/devin` elsewhere. */
export function devinConfigDir(args: HomeArg & { platform?: NodeJS.Platform } = {}): string {
  const env = args.env ?? process.env;
  return (args.platform ?? process.platform) === "win32"
    ? path.join(trimmed(env.APPDATA) ?? path.join(baseHome(args), "AppData", "Roaming"), "devin")
    : path.join(xdgConfigHome(args), "devin");
}

/** The machine-wide CLAUDE.md an administrator can set, which Claude Code reads first. */
export function claudeManagedInstructionsFile(args: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): string {
  const platform = args.platform ?? process.platform;
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/CLAUDE.md";
  if (platform === "win32") return path.join(trimmed((args.env ?? process.env).ProgramFiles) ?? "C:\\Program Files", "ClaudeCode", "CLAUDE.md");
  return "/etc/claude-code/CLAUDE.md";
}

/** The Copilot CLI's token variables, in the order it reads them; each beats `copilot login`. */
export const COPILOT_TOKEN_ENV_KEYS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/**
 * gh's `hosts.yml`, where `gh auth login` keeps the account the Copilot
 * runtime falls back to: `GH_CONFIG_DIR`, else the XDG config dir, else
 * `~/.config/gh`, plus `%APPDATA%\GitHub CLI` on Windows.
 */
export function ghHostsFiles(args: HomeArg & { platform?: NodeJS.Platform } = {}): string[] {
  const env = args.env ?? process.env;
  const home = baseHome(args);
  const configured = trimmed(env.GH_CONFIG_DIR);
  if (configured) return [path.join(path.resolve(configured), "hosts.yml")];
  const files: string[] = [];
  const xdg = trimmed(env.XDG_CONFIG_HOME);
  if (xdg) files.push(path.join(path.resolve(xdg), "gh", "hosts.yml"));
  files.push(path.join(home, ".config", "gh", "hosts.yml"));
  if ((args.platform ?? process.platform) === "win32") {
    files.push(path.join(trimmed(env.APPDATA) ?? path.join(home, "AppData", "Roaming"), "GitHub CLI", "hosts.yml"));
  }
  return files;
}

/** `COPILOT_HOME` names the config directory itself (the `--config-dir` flag is deprecated). */
export function copilotConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).COPILOT_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".copilot");
}

/**
 * `KIMI_CODE_HOME` names the config directory itself; it holds `config.toml`,
 * `credentials/`, and the `region` marker. `kimiCodeLogin.ts` finds the login.
 */
export function kimiCodeConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).KIMI_CODE_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".kimi-code");
}

/** `GROK_HOME` names the config directory itself; it defaults to `~/.grok`. */
export function grokConfigHome(args: HomeArg = {}): string {
  const configured = trimmed((args.env ?? process.env).GROK_HOME);
  return configured ? path.resolve(configured) : path.join(baseHome(args), ".grok");
}

/** Grok's per-session `updates.jsonl` files, under its config home. */
export function grokSessionsDir(args: HomeArg = {}): string {
  return path.join(grokConfigHome(args), "sessions");
}

/**
 * Where OpenCode keeps its data (`auth.json`, `opencode.db`), in lookup order.
 * ADE's owned store comes first: every ADE-managed server writes there, so the
 * quota poller and the per-turn account reader must see it or a successful
 * login reads back as "unknown". The user's store follows — a legacy session
 * re-opened on its original home still finds its credential there — then the
 * macOS and Windows app-data folders as fallbacks older builds used. One list,
 * so no two OpenCode readers disagree about which file holds the account.
 */
export function openCodeDataDirs(args: HomeArg & { platform?: NodeJS.Platform } = {}): string[] {
  const env = args.env ?? process.env;
  const home = baseHome(args);
  const platform = args.platform ?? process.platform;
  const dirs: string[] = [];
  // A caller-supplied home must also relocate the ADE entry, or a test or a
  // remote-profile resolver would read this machine's owned store.
  const adeEnv: NodeJS.ProcessEnv = trimmed(env.ADE_HOME)
    ? env
    : { ...env, ADE_HOME: resolveDefaultAdeHome(null, home) };
  dirs.push(resolveAdeOpenCodeStoreDir(adeEnv));
  if (shouldIsolateEmbeddedProviderLogins(env.ADE_RUNTIME_PROFILE, env)) return dirs;
  const xdgData = trimmed(env.XDG_DATA_HOME);
  if (xdgData) dirs.push(path.join(path.resolve(xdgData), "opencode"));
  dirs.push(path.join(home, ".local", "share", "opencode"));
  if (platform === "darwin") dirs.push(path.join(home, "Library", "Application Support", "opencode"));
  if (platform === "win32") dirs.push(path.join(trimmed(env.APPDATA) ?? path.join(home, "AppData", "Roaming"), "opencode"));
  // When XDG_DATA_HOME (or an app-data fallback) is the owned base, the same
  // directory would otherwise be read twice under two cache keys.
  const seen = new Set<string>();
  return dirs.filter((dir) => {
    const key = path.resolve(dir);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Devin's stored login: `credentials.toml` under the XDG data dir. `devin
 * auth status` reports it as `$XDG_DATA_HOME/devin/credentials.toml`
 * (`~/.local/share/devin` by default); Windows honours `%LOCALAPPDATA%`.
 * XDG selects THE data directory — it is not a search path — so when the
 * override is set only that location counts; returning the default alongside
 * it would let a stale, logged-out credential mark the provider active.
 * The auth detector and the per-turn account reader share this list so they
 * never disagree about where the login lives.
 */
export function devinCredentialFiles(args: HomeArg & { platform?: NodeJS.Platform } = {}): string[] {
  const env = args.env ?? process.env;
  const home = baseHome(args);
  const platform = args.platform ?? process.platform;
  const xdgData = trimmed(env.XDG_DATA_HOME);
  if (platform === "win32") {
    // Devin's own docs (docs.devin.ai/cli/enterprise/windsurf-auth) and its
    // `auth status` name `%APPDATA%`; the `%LOCALAPPDATA%` path ADE read
    // before stays as a fallback.
    return [
      path.join(trimmed(env.APPDATA) ?? path.join(home, "AppData", "Roaming"), "devin", "credentials.toml"),
      path.join(trimmed(env.LOCALAPPDATA) ?? path.join(home, "AppData", "Local"), "devin", "credentials.toml"),
    ];
  }
  const dataHome = xdgData ? path.resolve(xdgData) : path.join(home, ".local", "share");
  return [path.join(dataHome, "devin", "credentials.toml")];
}

/**
 * Qwen's per-request usage files. `QWEN_RUNTIME_DIR` moves Qwen's runtime
 * state (usage included) away from the config home, and the Qwen binary
 * honours it, so ADE must too.
 */
export function qwenUsageDir(args: HomeArg = {}): string {
  const runtimeDir = trimmed((args.env ?? process.env).QWEN_RUNTIME_DIR);
  return path.join(runtimeDir ? path.resolve(runtimeDir) : qwenConfigHome(args), "usage");
}

/** Copilot CLI's per-request usage database, next to its `session-state/`. */
export function copilotSessionStorePath(args: HomeArg = {}): string {
  return path.join(copilotConfigHome(args), "session-store.db");
}
