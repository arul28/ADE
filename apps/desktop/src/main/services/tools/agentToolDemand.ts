import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { readToolUsage, toolUsageRootFor } from "../../../../../ade-cli/src/services/tools/usage";
import { ENV_KEY_MAP } from "../ai/authDetector";
import { resolveExecutableFromKnownLocations } from "../ai/cliExecutableResolver";
import { resolveMuseConfigDir } from "../ai/museAuth";
import { withCopilotCarriedEnv } from "../providerLogins/providerLoginCopilotEnv";
import {
  claudeConfigHome,
  codexConfigHome,
  COPILOT_TOKEN_ENV_KEYS,
  copilotConfigHome,
  devinCredentialFiles,
  factoryConfigHome,
  ghHostsFiles,
  grokConfigHome,
  kimiCodeConfigHome,
  openCodeDataDirs,
  qwenConfigHome,
} from "../shared/providerConfigHomes";

/**
 * Which pinned agent tools this machine downloads on its own, at desktop launch
 * and `ade serve`, and again when a sign-in appears later
 * (`agentToolSignInFetch.ts`).
 *
 * A tool is fetched when it ran here recently (`usage.ts`, so an ADE update
 * keeps it current) or the machine shows signs of using its provider: the
 * provider's own CLI, its login files, or its tokens (`ADE_TOOLS_PREFETCH`
 * narrows this, below). Being in the cache is not a sign. Everything else
 * waits until it runs: a chat, a one-shot task or a terminal
 * (`pinnedToolDownload`), or the person's Download in Settings or the model
 * picker. A status read never downloads by itself: at most it asks for this
 * check again (`agentToolSignInFetch.ts`), so a sign-in made after launch is
 * seen. A machine that only uses Claude no longer downloads Codex, OpenCode,
 * Copilot and Muse.
 *
 * Cheap on purpose: file and env checks and a PATH walk, never a spawn, so it
 * can run at startup. The user's own CLI on the PATH only counts as a sign of
 * use (ADE never runs it). A tool this file has no rule for is never fetched
 * at launch: it downloads the first time something needs it.
 */

type DemandArgs = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
};

export type AgentToolDemand = { fetch: string[]; skip: string[] };

function hasEnv(env: NodeJS.ProcessEnv, keys: readonly string[]): boolean {
  return keys.some((key) => Boolean(env[key]?.trim()));
}

function exists(file: string): boolean {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function onPath(command: string, env: NodeJS.ProcessEnv): boolean {
  try {
    return resolveExecutableFromKnownLocations(command, env) != null;
  } catch {
    return false;
  }
}

/** Copilot's own signs: its CLI, its tokens or its config. */
function copilotOwnSignals(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): boolean {
  return onPath("copilot", env)
    || hasEnv(withCopilotCarriedEnv(env, platform), COPILOT_TOKEN_ENV_KEYS)
    || exists(path.join(copilotConfigHome({ env, homeDir: home }), "config.json"));
}

/**
 * A GitHub CLI sign-in. Copilot follows that account, but alone it is a weak
 * sign: most developers have one with no Copilot plan.
 */
function ghCliSignedIn(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): boolean {
  return ghHostsFiles({ env, homeDir: home, platform }).some(exists);
}

/** Pinned tools that are not agents: their use or download says nothing about a sign-in. */
export const NON_AGENT_TOOLS: ReadonlySet<string> = new Set(["opencode", "node", "ffmpeg"]);

/**
 * Signs that this machine uses the provider behind a pinned tool, or null for
 * a tool with no rule here. Copilot's rule (both its runtime and its terminal
 * CLI, one account) is in `selectDemandedAgentTools`.
 */
function providerSignals(tool: string, env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): boolean | null {
  const homeArgs = { env, homeDir: home };
  switch (tool) {
    case "claude-code":
      return onPath("claude", env)
        || hasEnv(env, ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"])
        || exists(path.join(claudeConfigHome(homeArgs), ".credentials.json"))
        || exists(path.join(home, ".claude.json"));
    case "codex":
      return onPath("codex", env) || exists(path.join(codexConfigHome(homeArgs), "auth.json"));
    case "opencode":
      // OpenCode is also the engine for API-key, OpenRouter and local models.
      // Keys saved only in ADE's own store are not read here: saving one starts
      // the download (`storeApiKey`), a machine that runs OpenCode stays
      // current through its record of use, and otherwise the first turn
      // after a pin bump downloads the new copy.
      return onPath("opencode", env)
        || hasEnv(env, [...Object.keys(ENV_KEY_MAP), "OPENROUTER_API_KEY"])
        || openCodeDataDirs({ ...homeArgs, platform }).some((dir) => exists(path.join(dir, "auth.json")))
        || onPath("ollama", env)
        || onPath("lms", env)
        || exists(path.join(home, ".ollama"))
        || exists(path.join(home, ".lmstudio"));
    case "muse":
      return onPath("muse", env) || exists(path.join(resolveMuseConfigDir({ ...env, HOME: home }), "auth.json"));
    case "droid":
      // Factory keeps no credential file ADE can read (authDetector.ts), so a
      // Factory home of any kind is the sign.
      return onPath("droid", env) || hasEnv(env, ["FACTORY_API_KEY"]) || exists(factoryConfigHome(homeArgs));
    case "grok":
      return onPath("grok", env) || hasEnv(env, ["XAI_API_KEY"]) || exists(path.join(grokConfigHome(homeArgs), "auth.json"));
    case "qwen": {
      const qwenHome = qwenConfigHome(homeArgs);
      return onPath("qwen", env)
        || hasEnv(env, ["QWEN_API_KEY", "DASHSCOPE_API_KEY", "BAILIAN_CODING_PLAN_API_KEY", "BAILIAN_TOKEN_PLAN_API_KEY", "QWENCLOUD_API_KEY", "QWENCLOUD_TOKEN_PLAN_API_KEY"])
        || ["oauth_creds.json", ".env", "settings.json"].some((file) => exists(path.join(qwenHome, file)));
    }
    case "kimi": {
      const kimiHome = kimiCodeConfigHome(homeArgs);
      return onPath("kimi", env) || exists(path.join(kimiHome, "config.toml")) || exists(path.join(kimiHome, "credentials"));
    }
    case "devin":
      return onPath("devin", env) || hasEnv(env, ["WINDSURF_API_KEY"]) || devinCredentialFiles({ ...homeArgs, platform }).some(exists);
    case "antigravity": {
      // The agy CLI keeps its state in ~/.gemini/antigravity-cli; the old
      // standalone ACP server used antigravity-acp. A bare GEMINI_API_KEY is
      // not a sign: plenty of tools read it.
      const geminiHome = env.GEMINI_HOME?.trim() ? path.resolve(env.GEMINI_HOME.trim()) : path.join(home, ".gemini");
      return onPath("agy", env)
        || exists(path.join(geminiHome, "antigravity-acp"))
        || exists(path.join(geminiHome, "antigravity-cli"));
    }
    case "cursor-cli": {
      // cli-config.json lives under CURSOR_CONFIG_DIR (default ~/.cursor); the
      // login is auth.json in Cursor's per-platform config dir.
      const configDir = env.CURSOR_CONFIG_DIR?.trim() ? path.resolve(env.CURSOR_CONFIG_DIR.trim()) : path.join(home, ".cursor");
      return onPath("cursor-agent", env)
        || hasEnv(env, ["CURSOR_API_KEY"])
        || exists(path.join(configDir, "cli-config.json"))
        || exists(cursorAuthFile(env, home, platform));
    }
    // Node is only ADE's runtime for Pi's terminal CLI, so it follows Pi.
    case "pi":
    case "node": {
      const agentDir = env.PI_CODING_AGENT_DIR?.trim() ? path.resolve(env.PI_CODING_AGENT_DIR.trim()) : path.join(home, ".pi", "agent");
      return onPath("pi", env) || exists(path.join(agentDir, "auth.json"));
    }
    default:
      return null;
  }
}

/** Where Cursor's CLI keeps its login (`getAuthFilePath` in the shipped CLI). */
function cursorAuthFile(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return path.join(env.APPDATA?.trim() || path.join(home, "AppData", "Roaming"), "Cursor", "auth.json");
  if (platform === "darwin") return path.join(home, ".cursor", "auth.json");
  return path.join(env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config"), "cursor", "auth.json");
}

/** A tool that ran this recently is kept current at launch; older use waits for the next one. */
const RECENT_TOOL_USE_MS = 30 * 24 * 60 * 60_000;

/**
 * What counts as a sign of use, from the machine's own environment
 * (`ADE_TOOLS_PREFETCH`, set by a machine image):
 *   - `signals` (default): a recent use, or the provider's CLI, login files or tokens.
 *   - `used`: a recent use only. For a machine whose sign-ins are copied onto
 *     it for every provider at once (an ADE Cloud computer), where a login
 *     file says nothing about which agent the lane runs.
 *   - `off`: nothing at launch; everything downloads on its first use.
 */
type PrefetchPolicy = "signals" | "used" | "off";

export function prefetchPolicy(env: NodeJS.ProcessEnv): PrefetchPolicy {
  const raw = env.ADE_TOOLS_PREFETCH?.trim().toLowerCase();
  return raw === "used" || raw === "off" ? raw : "signals";
}

export function selectDemandedAgentTools(pinned: readonly string[], args: DemandArgs = {}): AgentToolDemand {
  const env = args.env ?? process.env;
  const home = args.homeDir ?? (env.HOME?.trim() || env.USERPROFILE?.trim() || homedir());
  const platform = args.platform ?? process.platform;
  const policy = prefetchPolicy(env);
  const toolsRoot = toolUsageRootFor({ env, platform });
  // Installed is not used: a copy on disk alone never counts, or one wrong
  // download would keep itself current forever.
  const usage = policy === "off" ? {} : readToolUsage(toolsRoot);
  const now = Date.now();
  const wanted = new Set<string>();
  // Some agent is set up here: used lately, or a sign of it beyond a GitHub
  // CLI sign-in (`ghCliSignedIn`).
  let agentSetUp = false;
  for (const tool of policy === "off" ? [] : pinned) {
    const usedAt = usage[tool];
    const recentlyUsed = usedAt !== undefined && now - usedAt < RECENT_TOOL_USE_MS;
    const copilot = tool === "copilot" || tool === "copilot-cli";
    // Copilot's own signs set it up; a GitHub CLI sign-in alone only fetches it.
    const copilotOwn = copilot && policy === "signals" && copilotOwnSignals(env, home, platform);
    const signals = policy === "signals" && (copilot
      ? copilotOwn || ghCliSignedIn(env, home, platform)
      : providerSignals(tool, env, home, platform) ?? false);
    if (!recentlyUsed && !signals) continue;
    wanted.add(tool);
    if (NON_AGENT_TOOLS.has(tool) || agentSetUp) continue;
    agentSetUp = recentlyUsed || !copilot || copilotOwn;
  }
  // A computer with no agent set up gets OpenCode anyway: its free models
  // need no account and no key, so they are the only chat such a person can
  // start. Only under `signals`: an ADE Cloud computer (`used`) has every
  // sign-in copied onto it.
  if (policy === "signals" && pinned.includes("opencode") && !agentSetUp) {
    wanted.add("opencode");
  }
  return {
    fetch: pinned.filter((tool) => wanted.has(tool)),
    skip: pinned.filter((tool) => !wanted.has(tool)),
  };
}
