/**
 * Signed-out detection for a tracked agent CLI in a DAEX terminal: the same
 * rule for every CLI, the way chats have one sign-in card for every provider.
 *
 * 1. Before the CLI starts, `readCliLaunchSignIn` reads the saved sign-in on
 *    the lane's machine with the launch's own environment (its account's
 *    config home, the Claude pass and Copilot token the spawn adds). Disk and
 *    environment only: no CLI starts, it takes milliseconds. "signed-out"
 *    holds the launch behind the sign-in card; "unknown" never does (a key
 *    helper, a keyring, a provider whose login the disk cannot show).
 * 2. When the disk said yes and the CLI still shows its signed-out screen
 *    (`SIGNED_OUT_SCREENS`) or refuses the first message on its sign-in
 *    (`SIGN_IN_REFUSALS`), the terminal takes the same card.
 *
 * The strings are each CLI's own words, from its pinned build: the binary's
 * strings (Claude 2.x, Codex 0.172, Cursor 2026.11.22, Droid 1.23.0, Muse
 * 1.4.x, Grok 1.0.x, Devin 3000.15, Antigravity 1.5.x) or captured screens
 * (Kimi 2.8.1, Qwen 0.28.7, Copilot 1.0.117, Pi 1.7.0). Matched lowercase, as
 * substrings of the screen text with ANSI stripped.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TerminalResumeProvider } from "../../../shared/types";
import { COPILOT_TOKEN_ENV_KEYS, factoryConfigHome, ghHostsFiles, qwenConfigHome } from "../shared/providerConfigHomes";
import { captureError } from "../../../shared/sentry/capture";
import { withCopilotCarriedEnv } from "../providerLogins/providerLoginCopilotEnv";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import { loadQwenUserSettings } from "../ai/qwenUserSettings";

export type CliLaunchSignInState = "signed-in" | "signed-out" | "unknown";

function envSet(env: NodeJS.ProcessEnv, ...keys: string[]): boolean {
  return keys.some((key) => Boolean(env[key]?.trim()));
}

async function nonEmptyFile(target: string): Promise<boolean> {
  try {
    const info = await fs.promises.stat(target);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Whether `provider`'s CLI has a sign-in it can start on, read from disk and
 * `env` only. `env` is the launch's: its config-home overrides decide which
 * files count. Never throws; a read that fails is "unknown".
 *
 * Cursor keeps its login in the OS secret store or a DPAPI-sealed file, which
 * no disk read can open, so its one check is the CLI's own `status` (one spawn,
 * `readCursorCliSignIn`). Not gated before launch (always "unknown"): OpenCode
 * (it opens on its free models signed out, so there is nothing to hold), and
 * Pi (any provider key, a local model or a models.json makes it usable). Their
 * signed-out screens still bring the card.
 */
export async function readCliLaunchSignIn(
  provider: TerminalResumeProvider,
  env: NodeJS.ProcessEnv,
  options: { projectRoot?: string | null } = {},
): Promise<CliLaunchSignInState> {
  try {
    switch (provider) {
      case "claude": {
        const status = await import("../ai/providerConnectionStatus");
        if (envSet(env, ...status.CLAUDE_AUTH_ENV_KEYS)) return "signed-in";
        // A routed Claude Code (ADE's proxy, a gateway) brings its own sign-in.
        if (envSet(env, "ANTHROPIC_BASE_URL")) return "unknown";
        // A key only a helper command can make: whether it works is not on disk.
        if (await status.claudeApiKeyHelperConfigured(env, options.projectRoot ?? null)) return "unknown";
        const sources = await import("../ai/providerCredentialSources");
        const configHome = env.CLAUDE_CONFIG_DIR?.trim() || undefined;
        const creds = await sources.readClaudeCredentials({ allowKeychain: false, skipMissCache: true, ...(configHome ? { configHome } : {}) });
        if (creds) return "signed-in";
        if (process.platform === "darwin") {
          // The item's attributes only: no Keychain prompt.
          const keychain = await sources.probeClaudeKeychainLogin(configHome);
          if (keychain === "present") return "signed-in";
          if (keychain === "unreadable") return "unknown";
        }
        return "signed-out";
      }
      case "codex": {
        // Codex can be set up to read a key from the environment instead.
        if (envSet(env, "OPENAI_API_KEY", "CODEX_API_KEY")) return "unknown";
        const status = await import("../ai/providerConnectionStatus");
        return (await status.savedSignInPresent("codex", env)) ? "signed-in" : "signed-out";
      }
      case "droid": {
        if (envSet(env, "FACTORY_API_KEY")) return "signed-in";
        const { peekDroidSavedLoginVerdict, readAgentCliSavedLogin } = await import("../ai/authDetector");
        if (!(await readAgentCliSavedLogin("droid", env)).signedIn) return "signed-out";
        // The login is encrypted: a dead one (a copy from another computer)
        // still has its files. What `droid doctor` already said about this
        // machine's own login holds it back; another Factory home is unknown.
        if (factoryConfigHome({ env }) === factoryConfigHome() && peekDroidSavedLoginVerdict()?.state === "signed-out") {
          return "signed-out";
        }
        return "signed-in";
      }
      case "grok": {
        if (envSet(env, "XAI_API_KEY")) return "signed-in";
        const { readAgentCliSavedLogin } = await import("../ai/authDetector");
        return (await readAgentCliSavedLogin("grok", env)).signedIn ? "signed-in" : "signed-out";
      }
      case "kimi": {
        const { readAgentCliSavedLogin } = await import("../ai/authDetector");
        const saved = await readAgentCliSavedLogin("kimi", env);
        if (saved.signedIn) return "signed-in";
        // A login in the OS keyring, or a key Kimi may read: not on disk.
        if (saved.inKeyring || envSet(env, "KIMI_API_KEY", "MOONSHOT_API_KEY")) return "unknown";
        return "signed-out";
      }
      case "devin": {
        if (envSet(env, "WINDSURF_API_KEY")) return "signed-in";
        const { readAgentCliSavedLogin } = await import("../ai/authDetector");
        if ((await readAgentCliSavedLogin("devin", env)).signedIn) return "signed-in";
        try {
          const { getApiCredentialKey } = await import("../ai/apiKeyStore");
          if (getApiCredentialKey("devin-cli")?.trim()) return "signed-in";
        } catch {
          // The key store is main-process only; the files above decide.
        }
        return "signed-out";
      }
      case "muse": {
        const { inspectMuseCredentials } = await import("../ai/museAuth");
        if (inspectMuseCredentials({ env }).source != null) return "signed-in";
        // Muse can keep its sign-in in the macOS Keychain only.
        return process.platform === "darwin" ? "unknown" : "signed-out";
      }
      case "copilot": {
        // The spawn adds the account's Copilot token on a cloud computer.
        const carried = withCopilotCarriedEnv(env);
        if (envSet(carried, ...COPILOT_TOKEN_ENV_KEYS)) return "signed-in";
        const { readAgentCliSavedLogin } = await import("../ai/authDetector");
        if ((await readAgentCliSavedLogin("copilot", env)).signedIn) return "signed-in";
        for (const hostsFile of ghHostsFiles({ env })) {
          if (await nonEmptyFile(hostsFile)) return "signed-in";
        }
        return "signed-out";
      }
      case "qwen": {
        // On a DAEX Cloud computer OPENAI_API_KEY is the Codex key, not Qwen's.
        if (
          (!isAdeCloudComputer(env) && envSet(env, "OPENAI_API_KEY"))
          || envSet(env, "QWEN_API_KEY", "DASHSCOPE_API_KEY")
        ) return "signed-in";
        const root = qwenConfigHome({ env });
        const [oauth, dotenvFile, settings] = await Promise.all([
          nonEmptyFile(path.join(root, "oauth_creds.json")),
          nonEmptyFile(path.join(root, ".env")),
          loadQwenUserSettings({ env }),
        ]);
        return oauth || dotenvFile || settings.authenticated ? "signed-in" : "signed-out";
      }
      case "antigravity": {
        const { inspectAntigravityCredentials } = await import("../ai/antigravityAuth");
        return (await inspectAntigravityCredentials(env)).authenticated ? "signed-in" : "signed-out";
      }
      case "cursor":
        return await readCursorCliSignIn(env);
      case "opencode":
      case "pi":
        return "unknown";
    }
  } catch (error) {
    // A read that failed never holds a launch; it is reported so the gate's
    // blind spots show.
    captureError(error, {
      fingerprint: ["pty", "cli_sign_in_gate_read", provider],
      tags: { area: "cli_sign_in_gate", provider },
      handled: true,
      level: "warning",
    });
    return "unknown";
  }
  return "unknown";
}

/**
 * The sign-in `cursor-agent status --format json` reports (2026.11.22
 * `status.ts`): `authenticated` with both tokens, `unauthenticated` with none.
 * A lone access token ("partially-authenticated"), an error or anything else
 * is "unknown", so only a plain "not logged in" holds a launch.
 */
export function parseCursorStatusOutput(stdout: string): CliLaunchSignInState {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return "unknown";
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as { status?: unknown };
    if (parsed.status === "authenticated") return "signed-in";
    if (parsed.status === "unauthenticated") return "signed-out";
  } catch {
    // Not the JSON `status` prints.
  }
  return "unknown";
}

/** A sign-in seen recently, so a burst of Cursor launches spawns `status` once. */
const CURSOR_SIGNED_IN_CACHE_MS = 10 * 60_000;
const cursorSignedInAt = new Map<string, number>();
const cursorStatusInFlight = new Map<string, Promise<CliLaunchSignInState>>();

/**
 * Cursor's own answer to "signed in?": one `cursor-agent status --format json`
 * of DAEX's pinned copy, with the launch's env (8 s at most; a timeout is
 * "unknown"). When tokens are stored it also asks Cursor's server for the
 * account, and a failure there still reads as signed in. A sign-in is kept
 * for ten minutes per config home; a signed-out answer is never kept, so a
 * sign-in made outside DAEX is seen at the next launch. A key in the env
 * (`CURSOR_API_KEY`) needs no check.
 */
async function readCursorCliSignIn(env: NodeJS.ProcessEnv): Promise<CliLaunchSignInState> {
  if (envSet(env, "CURSOR_API_KEY")) return "signed-in";
  const { resolvePinnedCursorAgentCli } = await import("../ai/pinnedProviderTools");
  const cli = resolvePinnedCursorAgentCli();
  if (!cli) return "unknown";
  const key = [cli.command, env.CURSOR_CONFIG_DIR, env.HOME, env.USERPROFILE, env.APPDATA, env.XDG_CONFIG_HOME]
    .map((part) => part?.trim() ?? "")
    .join("\0");
  const seenAt = cursorSignedInAt.get(key);
  if (seenAt != null && Date.now() - seenAt < CURSOR_SIGNED_IN_CACHE_MS) return "signed-in";
  const running = cursorStatusInFlight.get(key);
  if (running) return await running;
  const check = new Promise<CliLaunchSignInState>((resolve) => {
    execFile(
      cli.command,
      [...cli.leadingArgs, "status", "--format", "json"],
      { env: { ...env, ...cli.env }, timeout: 8_000, windowsHide: true, maxBuffer: 256 * 1024 },
      // A timeout or a failed spawn leaves no JSON: "unknown".
      (_error, stdout) => resolve(parseCursorStatusOutput(String(stdout ?? ""))),
    );
  }).then((state) => {
    if (state === "signed-in") cursorSignedInAt.set(key, Date.now());
    else cursorSignedInAt.delete(key);
    return state;
  }).finally(() => cursorStatusInFlight.delete(key));
  cursorStatusInFlight.set(key, check);
  return await check;
}

/**
 * What each CLI draws when it opens signed out, or a line it prints when its
 * saved sign-in no longer works. Read only while the CLI starts: until its
 * prompt is up, the person typed, or the first message went in.
 *
 * Claude: onboarding "Select login method:" (claude strings). Codex 0.172:
 * the onboarding's "Sign in with Device Code" and "Use an OpenAI API key".
 * Cursor 2026.11.22: "Press any key to log in...". Droid 1.23.0: "Please
 * login with your Factory account to continue." (a saved login that no
 * longer works) and "Please log in using /login or set a valid
 * FACTORY_API_KEY". Pi 1.7.0: "No models
 * available. Use /login …". Muse: "Not logged in … run /login to get
 * started". Qwen 0.28.7: the "Connect a Provider" dialog. Kimi 2.8.1: the
 * welcome box "Model: not set, run /login". Grok: the welcome screen's "Sign
 * in with grok.com". Copilot 1.0.117: "not logged in" / "please log in" on
 * its composer. Devin 3000.15: "How would you like to log in?" with "Log in
 * with browser". Antigravity 1.5.x: "Select login method:". OpenCode opens on
 * its free models, so it has none.
 */
export const SIGNED_OUT_SCREENS: Partial<Record<TerminalResumeProvider, readonly string[]>> = {
  claude: ["select login method:"],
  codex: ["sign in with device code", "use an openai api key"],
  cursor: ["press any key to log in"],
  // Its dead-login screen ("… Press Enter to try again"), and the "Not
  // authenticated. / Authentication failed." lines.
  droid: ["please login with your factory account", "please log in using /login"],
  pi: ["no models available"],
  muse: ["run /login to get started", "not logged in: run /login"],
  qwen: ["connect a provider"],
  kimi: ["model: not set"],
  grok: ["sign in with grok.com"],
  copilot: ["not logged in", "please log in"],
  devin: ["how would you like to log in?", "please log in to use devin"],
  antigravity: ["select login method:"],
};

/** The signed-out screen `text` shows for `provider`, or null. */
export function signedOutScreenIn(provider: TerminalResumeProvider, text: string): string | null {
  const screens = SIGNED_OUT_SCREENS[provider];
  if (!screens) return null;
  const normalized = text.toLowerCase();
  return screens.find((screen) => normalized.includes(screen)) ?? null;
}

/**
 * A first message the CLI took and then refused on its sign-in, in its own
 * words (binary strings of the same builds). Kimi's is its signed-out `-m`
 * launch: `Failed to start a session: Model "…" is not configured`.
 */
export const SIGN_IN_REFUSALS: Partial<Record<TerminalResumeProvider, RegExp>> = {
  claude: /(?:api error: 401|invalid api key|not logged in|session has expired|session expired)[^\n]*please run \/login[^\n]*/i,
  codex: /your (?:access token|authentication session) could not be refreshed[^\n]*/i,
  cursor: /not logged in\. run \/login first\.|your stored authentication is invalid\. please log in again\./i,
  droid: /authentication failed\. [^\n]*/i,
  muse: /not logged in: run \/login[^\n]*/i,
  devin: /please log in to use devin[^\n]*/i,
  kimi: /failed to start a session: model [^\n]* is not configured[^\n]*/i,
};
