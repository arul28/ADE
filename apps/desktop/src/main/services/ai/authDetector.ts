// ---------------------------------------------------------------------------
// Auth Detector — discovers available authentication methods
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { spawnAsync } from "../shared/utils";
import {
  augmentProcessPathWithShellAndKnownCliDirs,
  invalidateExecutableLookupCache,
  refreshWindowsPersistedPathDirs,
  setPathEnvValue,
} from "./cliExecutableResolver";
import { getLocalProviderDefaultEndpoint, type LocalProviderFamily } from "../../../shared/modelRegistry";
import { providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import type { AiLocalProviderConfigs } from "../../../shared/types";
import { inspectLocalProvider, clearLocalProviderInspectionCache } from "./localModelDiscovery";
import { resolveDroidExecutable } from "./droidExecutable";
import { resolveClaudeCodeExecutable } from "./claudeCodeExecutable";
import { resolveCodexExecutable } from "./codexExecutable";
import { resolveAcpExecutable, resolveCopilotSdkRuntime } from "./acpExecutables";
import { pinnedToolForProvider, pinnedToolPresence, resolvePinnedCursorAgentCli } from "./pinnedProviderTools";
import { pinnedToolInstallGeneration } from "../../../../../ade-cli/src/services/tools/onDemand";
import type { PinnedToolState } from "../../../../../ade-cli/src/services/tools/pinnedTool";
import { loadQwenUserSettings } from "./qwenUserSettings";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import { COPILOT_TOKEN_ENV_KEYS, copilotConfigHome, devinCredentialFiles, factoryConfigHome, ghHostsFiles, grokConfigHome } from "../shared/providerConfigHomes";
import { withCopilotCarriedEnv } from "../providerLogins/providerLoginCopilotEnv";
import { kimiCodeLoginInKeyring, resolveKimiCodeLogin } from "../shared/kimiCodeLogin";
import type { AgentCliLoginProvider, AgentCliSavedLogin } from "../../../shared/types/agentCliLogin";
import {
  reportProviderRuntimeAuthFailure,
  reportProviderRuntimeFailure,
  reportProviderRuntimeReady,
} from "./providerRuntimeHealth";
import { getCursorAccount, listCursorApiModels } from "./cursorCloudApi";
import { expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { isOfflineFetchError } from "../../../shared/sentry/expectedFailure";
import { forwardLogToSentry } from "../../../shared/sentry/logBridge";
import { resolveMuseExecutable } from "./museExecutable";
import { savedLoginUsability } from "./providerCredentialSources";
import { BRAND } from "../../../shared/brand";

type CliName =
  | "claude"
  | "codex"
  | "cursor"
  | "droid"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity";

/**
 * ACP CLIs whose auth state is read from disk, not from a spawn: see
 * `inspectAcpCliCredentials`.
 */
const ACP_CLI_NAMES = ["qwen", "kimi", "grok", "devin", "antigravity"] as const;
type AcpCliName = (typeof ACP_CLI_NAMES)[number];

function isAcpCliName(cli: CliName): cli is AcpCliName {
  return (ACP_CLI_NAMES as readonly string[]).includes(cli);
}

type ApiKeySource = "config" | "env" | "store";

export type ApiKeyVerificationResult = {
  provider: string;
  ok: boolean;
  message: string;
  endpoint?: string;
  statusCode?: number | null;
  verifiedAt: string;
};

export type CliAuthStatus = {
  cli: CliName;
  /** ADE's own pinned copy is on this machine (never a CLI the user installed). */
  installed: boolean;
  /** That copy's path; null when not installed. */
  path: string | null;
  /** Why it is not installed: the tools cache's state. "ready" when installed. */
  pinnedState?: PinnedToolState;
  /** The sentence for that state, when not installed. */
  pinnedBlocker?: string | null;
  /**
   * Not installed, but ADE downloads it on this machine's first use (or is
   * downloading it now). A signed-in provider in this state keeps its models:
   * its first turn downloads it, as a status read never does.
   */
  pinnedDownloadPending?: boolean;
  authenticated: boolean;
  verified: boolean;
  /** Optional Cursor CLI diagnostic only — not used for Cursor SDK auth. */
  paidPlan?: boolean;
};

export type DetectedAuth =
  | {
      type: "cli-subscription";
      cli: "claude" | "codex" | "cursor" | "droid" | "muse" | "copilot" | AcpCliName;
      path: string;
      authenticated: boolean;
      verified: boolean;
      login?: string;
      /** Cursor: false when CLI reports hobby/free tier (chat may still open with a notice). */
      paidPlan?: boolean;
    }
  | { type: "api-key"; provider: string; key: string; source: ApiKeySource }
  | { type: "openrouter"; key: string; source: ApiKeySource }
  | {
      type: "local";
      provider: "ollama" | "lmstudio";
      endpoint: string;
      endpointSource?: "auto" | "config";
      preferredModelId?: string | null;
    };

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const CLI_AUTH_PROBES: Record<CliName, string[][]> = {
  claude: [
    ["auth", "status", "--json"],
    ["auth", "status"],
    ["whoami"],
  ],
  codex: [
    ["login", "status"],
  ],
  cursor: [
    ["status", "--json"],
    ["status"],
  ],
  // Documented flags only. `droid --help` on v0.186.0 lists exec/daemon/search/
  // update/mcp/plugin/computer/help and nothing else, so anything that is not a
  // real subcommand — `version`, `whoami`, `account status` — is taken as a
  // *prompt* and boots the full interactive TUI, burning the spawn timeout.
  droid: [["--version"], ["-v"]],
  // The ACP CLIs have no cheap, non-interactive auth subcommand: `qwen`,
  // `kimi`, and `grok` all boot their TUI for anything that is not a
  // recognised flag, and `copilot`'s only status surface is inside the
  // session. Their credentials are read off disk instead — see
  // `inspectAcpCliCredentials` — and the protocol-level `authenticate`
  // handshake belongs to the ACP host, not to this presence probe.
  qwen: [],
  kimi: [],
  grok: [],
  // The SDK uses the installed CLI's login state; no extra probe subprocess.
  copilot: [],
  // `devin auth status` is a real, non-interactive subcommand; the
  // protocol-level handshake is still authoritative.
  devin: [["auth", "status"], ["--version"]],
  // Antigravity's server has no CLI surface at all: its sign-in is read off
  // disk (and the macOS keychain's item list) by `inspectAntigravityCredentials`.
  antigravity: [],
};

/**
 * Where each ACP CLI keeps the artifact that proves a completed login.
 *
 * These are heuristics, and they are reported as such: `verified` stays false,
 * because ADE has not asked the provider whether the credential still works.
 * Only the ACP host's `authenticate` round-trip can say that.
 */
async function inspectAcpCliCredentials(
  cli: AcpCliName,
): Promise<{ authenticated: boolean; verified: false }> {
  const home = homedir();
  const env = process.env;
  const dir = (override: string | undefined, fallback: string): string => {
    const configured = override?.trim();
    return configured?.length ? path.resolve(configured) : path.join(home, fallback);
  };

  if (cli === "grok") {
    // A stored session token outranks XAI_API_KEY inside Grok itself, but
    // either one means the CLI can start. GROK_HOME is vendor-supported and
    // must be the same path used by the ACP host and diagnostics.
    if (env.XAI_API_KEY?.trim()) return { authenticated: true, verified: false };
    return { authenticated: await grokAuthFileUsable(path.join(grokConfigHome({ env, homeDir: home }), "auth.json")), verified: false };
  }

  if (cli === "qwen") {
    // On an ADE Cloud computer OPENAI_API_KEY is the Codex key, not a Qwen
    // key: alone it must not mark Qwen ready. Qwen's ADE Cloud key goes in
    // Qwen's own settings.json, which the settings read below finds.
    const openAiCounts = !isAdeCloudComputer(env);
    if ((openAiCounts && env.OPENAI_API_KEY?.trim()) || env.QWEN_API_KEY?.trim() || env.DASHSCOPE_API_KEY?.trim()) {
      return { authenticated: true, verified: false };
    }
    const root = dir(env.QWEN_HOME, ".qwen");
    const [oauth, dotenvFile, settings] = await Promise.all([
      fileExists(path.join(root, "oauth_creds.json")),
      fileExists(path.join(root, ".env")),
      loadQwenUserSettings({ env }),
    ]);
    return { authenticated: oauth || dotenvFile || settings.authenticated, verified: false };
  }

  if (cli === "kimi") {
    // The login itself: the token file in the slot Kimi reads for this
    // environment (`resolveKimiCodeLogin`), the same read the sign-in check
    // (`readAgentCliSavedLogin`) and the chat's account read make. `config.toml`
    // outlives a logout, so its presence is not a sign-in, and neither is a
    // token file nothing can renew past its expiry.
    const login = resolveKimiCodeLogin({ env, homeDir: home });
    return { authenticated: login ? await kimiTokenFileUsable(login.credentialPath) : false, verified: false };
  }

  if (cli === "devin") {
    // Devin reads WINDSURF_API_KEY first, then the login `devin auth login`
    // leaves in `credentials.toml` under the XDG data dir — the same list
    // the ACP account reader checks. A Windsurf key saved on the Devin
    // provider page counts too: the ACP spawn exports it to the CLI.
    if (env.WINDSURF_API_KEY?.trim()) return { authenticated: true, verified: false };
    for (const file of devinCredentialFiles({ env, homeDir: home })) {
      if (await fileExists(file)) {
        return { authenticated: true, verified: false };
      }
    }
    try {
      const { getApiCredentialKey } = await import("./apiKeyStore");
      if (getApiCredentialKey("devin-cli")?.trim()) {
        return { authenticated: true, verified: false };
      }
    } catch {
      // The store is Electron-main scoped; probes elsewhere keep disk auth.
    }
    return { authenticated: false, verified: false };
  }

  if (cli === "antigravity") {
    const { inspectAntigravityCredentials } = await import("./antigravityAuth");
    const state = await inspectAntigravityCredentials(env);
    return { authenticated: state.authenticated, verified: false };
  }

  return { authenticated: false, verified: false };
}

/**
 * The disk heuristic for a Copilot sign-in, used only when the SDK's live
 * `getAuthStatus` cannot answer. It covers the runtime's own fallbacks: a
 * token in the environment, a `copilot login` recorded in `config.json`, and a
 * `gh auth login`. Keychain-only logins are invisible here; the SDK sees them.
 */
async function inspectCopilotCliCredentials(): Promise<{ authenticated: boolean; verified: false }> {
  // On a cloud computer the account's Copilot token is not in process.env; the launch helper gives it to Copilot.
  const env = withCopilotCarriedEnv(process.env);
  if (COPILOT_TOKEN_ENV_KEYS.some((key) => env[key]?.trim())) {
    return { authenticated: true, verified: false };
  }
  if (await copilotLoginRecorded(env)) return { authenticated: true, verified: false };
  // No `copilot login` on record; gh is the remaining fallback.
  for (const hostsFile of ghHostsFiles({ env })) {
    if (await fileExists(hostsFile)) return { authenticated: true, verified: false };
  }
  return { authenticated: false, verified: false };
}

/**
 * The users a `copilot login` recorded in Copilot's `config.json` (the token
 * itself is in the keychain or that file). Copilot 1.0.x writes the file with
 * `//` comment lines on top and `loggedInUsers`; older builds wrote plain
 * JSON with `logged_in_users`. Both are read. Only `login` names are returned
 * (one per recorded user, "" when an entry has none).
 */
export function parseCopilotLoggedInUsers(raw: string): string[] {
  return parseCopilotSavedLogins(raw).map(({ login }) => login);
}

export type CopilotSavedLogin = { host: string; login: string };

/** The same users with their GitHub host, the one Copilot uses now (`lastLoggedInUser`) first. */
function parseCopilotSavedLogins(raw: string): CopilotSavedLogin[] {
  try {
    const json = raw.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("//")).join("\n");
    const parsed = JSON.parse(json) as { logged_in_users?: unknown; loggedInUsers?: unknown; lastLoggedInUser?: unknown; last_logged_in_user?: unknown };
    const users = Array.isArray(parsed.loggedInUsers) ? parsed.loggedInUsers : parsed.logged_in_users;
    if (!Array.isArray(users)) return [];
    const loginOf = (user: unknown): CopilotSavedLogin => {
      const { host, login } = (user ?? {}) as { host?: unknown; login?: unknown };
      return {
        host: typeof host === "string" && host.trim() ? host.trim() : "https://github.com",
        // One entry per recorded user; "" when an entry names no login.
        login: typeof login === "string" ? login.trim() : "",
      };
    };
    const current = loginOf(parsed.lastLoggedInUser ?? parsed.last_logged_in_user);
    const isCurrent = (user: CopilotSavedLogin) => Number(user.login === current.login && user.host === current.host);
    return users.map(loginOf).sort((a, b) => isCurrent(b) - isCurrent(a));
  } catch {
    return [];
  }
}

async function copilotLoginRecorded(env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const raw = await readFile(path.join(copilotConfigHome({ env }), "config.json"), "utf8");
    return parseCopilotLoggedInUsers(raw).length > 0;
  } catch {
    return false;
  }
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await readFile(target);
    return true;
  } catch {
    return false;
  }
}

/** A saved login file is a few kilobytes; anything far larger is not one to parse. */
const LOGIN_FILE_MAX_BYTES = 1024 * 1024;

async function readJsonRecord(target: string): Promise<Record<string, unknown> | null> {
  try {
    const info = await stat(target);
    if (!info.isFile() || info.size === 0 || info.size > LOGIN_FILE_MAX_BYTES) return null;
    const parsed: unknown = JSON.parse(await readFile(target, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * Whether Kimi's OAuth token file (`access_token`, `refresh_token`,
 * `expires_at` in epoch seconds) can still sign in. A copy the DAEX account
 * wrote has no refresh token, so past its expiry it is not a login.
 */
async function kimiTokenFileUsable(file: string): Promise<boolean> {
  const data = await readJsonRecord(file);
  if (!data) return false;
  return savedLoginUsability({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at,
  }) === "usable";
}

/**
 * Whether Grok's `auth.json` holds a login it can still use: one entry per
 * auth server, each a session `key` with an ISO `expires_at` and, on some
 * versions, a refresh field. Expired with nothing to renew it is not a login.
 */
async function grokAuthFileUsable(file: string): Promise<boolean> {
  const data = await readJsonRecord(file);
  if (!data) return false;
  return Object.values(data).some((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entry = value as Record<string, unknown>;
    const refreshToken = Object.entries(entry).find(([name, field]) => /refresh/i.test(name) && typeof field === "string")?.[1];
    return savedLoginUsability({ accessToken: entry.key, refreshToken, expiresAt: entry.expires_at }) === "usable";
  });
}

const AUTH_INDICATORS = [
  /logged in/i,
  /authenticated/i,
  /signed in/i,
  /active session/i,
  /account:/i,
  /token valid/i,
];

/** Strong unauth signals — explicit negations that always indicate "not logged in". */
const STRONG_UNAUTH_INDICATORS = [
  /not logged in/i,
  /not authenticated/i,
  // Droid's real refusal, verbatim from v0.186.0: "Error during droid
  // execution: Authentication failed. Please log in using /login or set a valid
  // FACTORY_API_KEY environment variable." None of the other patterns match it.
  /authentication failed/i,
  /login required/i,
  /sign in required/i,
  /unauthorized/i,
  /forbidden/i,
  /invalid token/i,
  /expired/i,
];

/**
 * Weak unauth signals — patterns that can appear in help/usage text even when
 * the user IS authenticated (e.g. "run `claude auth login` to switch accounts").
 * These should not override a positive auth indicator.
 */
const WEAK_UNAUTH_INDICATORS = [
  /run .*login/i,
];

const UNSUPPORTED_INDICATORS = [
  /unknown command/i,
  /unrecognized/i,
  /invalid option/i,
  /no such option/i,
  /unexpected argument/i,
];

function hasPattern(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/** The spawn ADE's copy of a CLI needs: its entry, plus a script for a JS CLI on a pinned Node. */
type PinnedCliCommand = { command: string; leadingArgs: string[] };

/**
 * Where ADE's own copy of a provider CLI is, through the resolver that
 * provider's runtime uses, or null when this machine has none. Never a PATH,
 * `which` or login-shell search: a CLI the user installed is not ADE's.
 */
function pinnedCliCommand(cli: CliName): PinnedCliCommand | null {
  const env = process.env;
  const resolved: { path: string; source: string; args?: string[] } | null = (() => {
    switch (cli) {
      case "claude": return resolveClaudeCodeExecutable({ env });
      case "codex": return resolveCodexExecutable({ env });
      case "droid": return resolveDroidExecutable({ env });
      // Copilot chats run on ADE's SDK runtime; that is the install that matters.
      case "copilot": return resolveCopilotSdkRuntime({ env });
      case "cursor": {
        // Diagnostic only: Cursor chat runs on the bundled @cursor/sdk.
        const pinned = resolvePinnedCursorAgentCli();
        return pinned ? { path: pinned.command, source: "tools-cache", args: pinned.leadingArgs } : null;
      }
      default: return resolveAcpExecutable(cli, { env });
    }
  })();
  if (!resolved || resolved.source === "fallback-command" || !resolved.path) return null;
  return { command: resolved.path, leadingArgs: resolved.args ?? [] };
}

/** The probe environment: the machine's, with the CLI's self-update switched off. */
function probeEnv(cli: CliName): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...providerSelfUpdateEnv(cli),
    ...(cli === "cursor" ? resolvePinnedCursorAgentCli()?.env : {}),
  };
}

async function refreshProcessPathFromShell(): Promise<void> {
  const nextPath = augmentProcessPathWithShellAndKnownCliDirs({
    env: process.env,
    includeInteractiveShell: true,
    timeoutMs: 2_000,
  });
  if (nextPath) {
    // Collapse any case-variant `Path` duplicates (Windows) so callers that
    // read via getPathEnvValue see the updated value.
    setPathEnvValue(process.env, nextPath);
  }
}

/** JSON fields that indicate a positive login state across CLI versions. */
const JSON_AUTH_FIELDS = ["loggedIn", "logged_in", "authenticated", "signedIn", "signed_in", "active"] as const;

type ParsedJsonAuthStatus = {
  authenticated: boolean;
  verified: true;
  json: Record<string, unknown>;
} | null;

/**
 * Exported for `providerStatusProbe.ts`, which runs the same
 * `claude auth status --json` as a last resort and must read the answer the
 * same way. A second parser would let the status RPC and the auth detector
 * disagree about one CLI's login state.
 */
export function parseJsonAuthStatus(stdout: string): ParsedJsonAuthStatus {
  try {
    const json = JSON.parse(stdout.trim() || "");
    if (typeof json !== "object" || json === null) return null;

    // Check well-known boolean fields
    for (const field of JSON_AUTH_FIELDS) {
      if (field in json) {
        return { authenticated: Boolean(json[field]), verified: true, json: json as Record<string, unknown> };
      }
    }

    // If the JSON has an email/account field and no explicit false auth flag,
    // the user is likely authenticated.
    if (
      (typeof json.email === "string" && json.email.trim().length > 0)
      || (typeof json.account === "string" && json.account.trim().length > 0)
    ) {
      return { authenticated: true, verified: true, json: json as Record<string, unknown> };
    }
  } catch {
    // Not JSON — fall through to regex matching.
  }
  return null;
}

async function inspectCliAuthentication(
  cli: CliName,
  pinned: PinnedCliCommand,
): Promise<Pick<CliAuthStatus, "authenticated" | "verified">> {
  const probes = CLI_AUTH_PROBES[cli] ?? [];
  let sawUnsupported = false;
  const env = probeEnv(cli);

  for (const args of probes) {
    try {
      const result = await spawnAsync(pinned.command, [...pinned.leadingArgs, ...args], { timeout: 8_000, env });
      // A missing binary answers no probe; the remaining ones would only
      // spawn more `cmd.exe` "not recognized" exits on Windows.
      if (result.notFound) break;
      const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
      const normalized = output.toLowerCase();

      // Try JSON parsing first (e.g. `claude auth status --json` returns {"loggedIn": true, ...})
      const jsonResult = parseJsonAuthStatus(result.stdout ?? "");
      if (jsonResult) return jsonResult;

      // Check both AUTH and UNAUTH indicators, then resolve conflicts.
      // Help text from an authenticated CLI session can mention "run … login"
      // (a weak unauth signal) even when the user IS logged in, so only strong
      // unauth patterns override a positive auth indicator.
      const matchesAuth = hasPattern(normalized, AUTH_INDICATORS);
      const matchesStrongUnauth = hasPattern(normalized, STRONG_UNAUTH_INDICATORS);
      const matchesWeakUnauth = hasPattern(normalized, WEAK_UNAUTH_INDICATORS);

      if (matchesStrongUnauth) {
        // Strong negative signal ("not logged in", "unauthorized", etc.) always wins.
        return { authenticated: false, verified: true };
      }

      if (matchesAuth) {
        // Positive signal with no strong negation — authenticated.
        // Weak unauth patterns (e.g. help text "run … login") are ignored.
        return { authenticated: true, verified: true };
      }

      if (matchesWeakUnauth) {
        // Only weak unauth with no positive signal — likely unauthenticated.
        return { authenticated: false, verified: true };
      }

      // Exit 0 with no recognizable output → treat as authenticated
      if (result.status === 0 && normalized.length === 0) {
        return { authenticated: true, verified: true };
      }

      // Exit 0 with unrecognized output → likely authenticated
      if (result.status === 0 && normalized.length > 0) {
        return { authenticated: true, verified: true };
      }

      if (hasPattern(normalized, UNSUPPORTED_INDICATORS)) {
        sawUnsupported = true;
      }
    } catch {
      // Continue probing fallback commands.
    }
  }

  // Backward-compatible behavior: if auth probing is unsupported for this CLI,
  // treat it as available but mark the status as unverified.
  if (sawUnsupported) {
    return { authenticated: true, verified: false };
  }

  return { authenticated: false, verified: false };
}

function inferCursorPaidPlanFromJson(json: Record<string, unknown>): boolean {
  const plan = String(json.plan ?? json.subscription ?? json.tier ?? json.accountType ?? "").toLowerCase();
  const sub = String(json.subscriptionType ?? json.billing ?? "").toLowerCase();
  const combined = `${plan} ${sub}`;
  if (
    /\bfree\b|\bhobby\b|\btrial\b|no[_-]?subscription|personal[_-]?free/.test(combined)
    && !/pro|plus|ultra|business|team/.test(combined)
  ) {
    return false;
  }
  if (/pro|plus|ultra|business|team|enterprise|paid/.test(combined)) {
    return true;
  }
  return true;
}

async function inspectCursorCliAuthentication(pinned: PinnedCliCommand): Promise<{
  authenticated: boolean;
  verified: boolean;
  paidPlan: boolean;
}> {
  const probes = CLI_AUTH_PROBES.cursor ?? [];
  let sawUnsupported = false;
  const env = probeEnv("cursor");

  for (const args of probes) {
    try {
      const result = await spawnAsync(pinned.command, [...pinned.leadingArgs, ...args], { timeout: 8_000, env });
      if (result.notFound) break;
      const stdout = result.stdout ?? "";
      const normalized = `${stdout}\n${result.stderr ?? ""}`.trim().toLowerCase();

      // Try structured JSON auth first
      const jsonAuth = parseJsonAuthStatus(stdout);
      if (jsonAuth) {
        const paidPlan = inferCursorPaidPlanFromJson(jsonAuth.json);
        return {
          authenticated: jsonAuth.authenticated,
          verified: true,
          paidPlan,
        };
      }

      if (hasPattern(normalized, STRONG_UNAUTH_INDICATORS)) {
        return { authenticated: false, verified: true, paidPlan: false };
      }
      if (hasPattern(normalized, AUTH_INDICATORS)) {
        return { authenticated: true, verified: true, paidPlan: true };
      }
      if (hasPattern(normalized, WEAK_UNAUTH_INDICATORS)) {
        return { authenticated: false, verified: true, paidPlan: false };
      }

      if (result.status === 0 && normalized.length === 0) {
        return { authenticated: true, verified: true, paidPlan: true };
      }

      if (hasPattern(normalized, UNSUPPORTED_INDICATORS)) {
        sawUnsupported = true;
      }
    } catch {
      // continue
    }
  }

  if (sawUnsupported) {
    return { authenticated: true, verified: false, paidPlan: true };
  }

  return { authenticated: false, verified: false, paidPlan: false };
}

/**
 * Best-effort check for a Factory credential ADE can see without launching droid,
 * and which kind: an API key ADE can read, or the CLI's encrypted sign-in.
 *
 * `droid` login keeps its credential encrypted in one of DROID_SIGN_IN_FILES
 * under `<factory home>`: `auth.v2.keyring` (key in the OS keyring, the
 * default off macOS when keytar loads), `auth.v2.loginkeychain`, or
 * `auth.v2.file` next to its key in `auth.v2.key` (seen on a signed-in Mac,
 * 2026-10-20, CLI v0.70.0 and v0.244.0: `droid` rewrote auth.v2.file on
 * sign-in, and an SDK session ran on it with no API key). The pinned v1.0.0
 * calls any of the three a login. ADE cannot decrypt them, so a
 * present file means "a sign-in ADE can see", not a verified one; the only
 * authoritative check is a real `droid exec` round trip (see
 * inspectDroidCliPresence). `~/.factory/settings.json` holds UI preferences
 * only on the versions seen so far; the token read there stays in case Factory
 * ever writes one. `null` means "no credential ADE can see", never "signed
 * out"; callers must not turn it, or a `sign_in`, into `verified: true`.
 */
const DROID_SIGN_IN_FILES = ["auth.v2.keyring", "auth.v2.loginkeychain", "auth.v2.file"] as const;

/** Droid's own "has a login" test: any one of its sign-in stores under `home`. */
async function droidSignInPresent(home: string): Promise<boolean> {
  const present = await Promise.all(DROID_SIGN_IN_FILES.map((name) => nonEmptyFile(path.join(home, name))));
  return present.some(Boolean);
}

async function droidCredentialSeen(): Promise<"key" | "sign_in" | null> {
  if (process.env.FACTORY_API_KEY?.trim()) {
    return "key";
  }

  const settingsPath = path.join(factoryConfigHome(), "settings.json");
  try {
    const raw = await readFile(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const tokenLike =
      typeof parsed.accessToken === "string" && parsed.accessToken.trim().length > 0
        ? parsed.accessToken
        : typeof parsed.token === "string" && parsed.token.trim().length > 0
          ? parsed.token
          : null;
    if (tokenLike) return "key";
  } catch {
    // No readable settings token; the sign-in file below is the usual case.
  }

  return (await droidSignInPresent(factoryConfigHome())) ? "sign_in" : null;
}

async function inspectDroidCliPresence(pinned: PinnedCliCommand, options?: { deep?: boolean }): Promise<{
  installed: boolean;
  authenticated: boolean;
  verified: boolean;
}> {
  if (!options?.deep) {
    const seen = await droidCredentialSeen();
    // An encrypted sign-in ADE cannot read is "available", not verified.
    return { installed: true, authenticated: seen !== null, verified: seen === "key" };
  }

  const probes = CLI_AUTH_PROBES.droid ?? [];
  let sawVersionOk = false;
  for (const args of probes) {
    try {
      const result = await spawnAsync(pinned.command, [...pinned.leadingArgs, ...args], { timeout: 8_000, env: probeEnv("droid") });
      if (result.status === 0) {
        sawVersionOk = true;
        break;
      }
    } catch {
      // try next probe
    }
  }
  if (!sawVersionOk) {
    return { installed: false, authenticated: false, verified: false };
  }

  const seen = await droidCredentialSeen();
  if (seen) {
    return { installed: true, authenticated: true, verified: seen === "key" };
  }

  // Nothing further to ask. Droid v0.186.0 exposes no cheap auth probe, and the
  // three this used to run were all wrong:
  //
  //   `droid exec --list-tools` exits 0 with no account at all — it prints the
  //   local tool policy and never contacts Factory — so it reported a signed-out
  //   machine as authenticated *and verified*. Measured: exit 0 and a full tool
  //   listing here, while `droid exec "say hi"` returns "Authentication failed."
  //
  //   `whoami` and `account status` are not subcommands (see CLI_AUTH_PROBES),
  //   so each booted the interactive TUI and ran until the spawn timeout — a
  //   forced refresh spawned a 150MB agent twice to learn nothing.
  //
  // The only authoritative signal is a real `droid exec` round trip, which costs
  // a model call on a signed-in machine and cannot be a detection probe. So stop
  // at "installed, auth unknown": `verified: false` keeps this out of the
  // explicitly-signed-out state, and buildProviderConnections renders it as
  // "installed but no credentials were detected", which is exactly true. This
  // now agrees with the shallow path — before, forcing a refresh made the answer
  // worse, which is the opposite of what a refresh button should do.
  return { installed: true, authenticated: false, verified: false };
}

export const ENV_KEY_MAP: Record<string, string> = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  GOOGLE_API_KEY: "google",
  MISTRAL_API_KEY: "mistral",
  DEEPSEEK_API_KEY: "deepseek",
  XAI_API_KEY: "xai",
  GROQ_API_KEY: "groq",
  TOGETHER_API_KEY: "together",
  CURSOR_API_KEY: "cursor",
  MOONSHOT_API_KEY: "moonshotai",
};

const LOCAL_ENDPOINT_CHECK_TIMEOUT_MS = 500;
const LOCAL_ENDPOINT_CACHE_TTL_MS = 10_000;
const API_KEY_VERIFY_TIMEOUT_MS = 8_000;

let cachedLocalProviders:
  | {
      key: string;
      checkedAtMs: number;
      entries: Array<{
        provider: LocalProviderFamily;
        endpoint: string;
        endpointSource: "auto" | "config";
        preferredModelId?: string | null;
      }>;
    }
  | null = null;

function normalizeApiKeys(keys: Record<string, string> | undefined): Record<string, string> {
  if (!keys) return {};
  const normalized: Record<string, string> = {};

  for (const [provider, key] of Object.entries(keys)) {
    const normalizedProvider = provider.trim().toLowerCase();
    const normalizedKey = String(key ?? "").trim();
    if (!normalizedProvider || !normalizedKey) continue;
    normalized[normalizedProvider] = normalizedKey;
  }

  return normalized;
}

function normalizeProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

function previewResponseBody(body: string, maxChars = 180): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

async function readStoredApiKeys(): Promise<Record<string, string>> {
  try {
    const { getAllApiKeys } = await import("./apiKeyStore");
    return normalizeApiKeys(getAllApiKeys());
  } catch {
    return {};
  }
}

type NormalizedLocalProviderConfig = {
  enabled: boolean;
  endpoint?: string;
  autoDetect: boolean;
  preferredModelId?: string | null;
};

function normalizeLocalProviderConfig(
  config?: AiLocalProviderConfigs,
): Record<LocalProviderFamily, NormalizedLocalProviderConfig> {
  return {
    ollama: {
      enabled: config?.ollama?.enabled ?? true,
      ...(typeof config?.ollama?.endpoint === "string" && config.ollama.endpoint.trim().length
        ? { endpoint: config.ollama.endpoint.trim() }
        : {}),
      autoDetect: config?.ollama?.autoDetect ?? true,
      preferredModelId: config?.ollama?.preferredModelId ?? null,
    },
    lmstudio: {
      enabled: config?.lmstudio?.enabled ?? true,
      ...(typeof config?.lmstudio?.endpoint === "string" && config.lmstudio.endpoint.trim().length
        ? { endpoint: config.lmstudio.endpoint.trim() }
        : {}),
      autoDetect: config?.lmstudio?.autoDetect ?? true,
      preferredModelId: config?.lmstudio?.preferredModelId ?? null,
    },
  };
}

function localProvidersCacheKey(config?: AiLocalProviderConfigs): string {
  const normalized = normalizeLocalProviderConfig(config);
  return (["ollama", "lmstudio"] as const)
    .map((provider) => {
      const entry = normalized[provider];
      return [
        provider,
        entry.enabled ? "1" : "0",
        entry.autoDetect ? "1" : "0",
        entry.endpoint ?? "",
        entry.preferredModelId ?? "",
      ].join(":");
    })
    .join("|");
}

async function detectLocalProviders(
  config?: AiLocalProviderConfigs,
): Promise<Array<{
  provider: LocalProviderFamily;
  endpoint: string;
  endpointSource: "auto" | "config";
  preferredModelId?: string | null;
}>> {
  const now = Date.now();
  const cacheKey = localProvidersCacheKey(config);
  if (
    cachedLocalProviders
    && cachedLocalProviders.key === cacheKey
    && now - cachedLocalProviders.checkedAtMs < LOCAL_ENDPOINT_CACHE_TTL_MS
  ) {
    return cachedLocalProviders.entries;
  }

  const normalized = normalizeLocalProviderConfig(config);
  const detectProvider = async (provider: LocalProviderFamily): Promise<Array<{
    provider: LocalProviderFamily;
    endpoint: string;
    endpointSource: "auto" | "config";
    preferredModelId?: string | null;
  }>> => {
    const providerConfig = normalized[provider];
    if (!providerConfig.enabled) return [];

    const configuredEndpoint = providerConfig.endpoint;
    if (configuredEndpoint) {
      const inspection = await inspectLocalProvider(provider, configuredEndpoint, LOCAL_ENDPOINT_CHECK_TIMEOUT_MS);
      if (inspection.health === "ready") {
        return [{
          provider,
          endpoint: configuredEndpoint,
          endpointSource: "config",
          preferredModelId: providerConfig.preferredModelId ?? null,
        }];
      }
      if (!providerConfig.autoDetect) {
        return [];
      }
    }

    if (!providerConfig.autoDetect) return [];
    const autoEndpoint = getLocalProviderDefaultEndpoint(provider);
    if (configuredEndpoint && autoEndpoint.replace(/\/+$/, "") === configuredEndpoint.replace(/\/+$/, "")) {
      return [];
    }
    const autoInspection = await inspectLocalProvider(provider, autoEndpoint, LOCAL_ENDPOINT_CHECK_TIMEOUT_MS);
    if (autoInspection.health === "ready") {
      return [{
        provider,
        endpoint: autoEndpoint,
        endpointSource: "auto",
        preferredModelId: providerConfig.preferredModelId ?? null,
      }];
    }
    return [];
  };

  const entries = (await Promise.all((["ollama", "lmstudio"] as const).map(detectProvider))).flat();

  cachedLocalProviders = { key: cacheKey, checkedAtMs: now, entries };
  return entries;
}

function buildApiVerificationRequest(provider: string, key: string): {
  url: string;
  init: RequestInit;
} | null {
  switch (normalizeProvider(provider)) {
    case "anthropic":
      return {
        url: "https://api.anthropic.com/v1/models",
        init: {
          method: "GET",
          headers: {
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
          },
        },
      };
    case "openai":
      return {
        ...buildOpenAiVerificationRequest(key, "gpt-5-nano"),
      };
    case "google":
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
        init: { method: "GET" },
      };
    case "mistral":
      return {
        url: "https://api.mistral.ai/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "deepseek":
      return {
        url: "https://api.deepseek.com/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "xai":
      return {
        url: "https://api.x.ai/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "groq":
      return {
        url: "https://api.groq.com/openai/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "together":
      return {
        url: "https://api.together.xyz/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "openrouter":
      return {
        url: "https://openrouter.ai/api/v1/auth/key",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    case "moonshotai":
      return {
        url: "https://api.moonshot.ai/v1/models",
        init: {
          method: "GET",
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      };
    default:
      return null;
  }
}

function buildOpenAiVerificationRequest(key: string, model: string): {
  url: string;
  init: RequestInit;
} {
  return {
    url: "https://api.openai.com/v1/responses",
    init: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        input: "ping",
        max_output_tokens: 1,
      }),
    },
  };
}

function buildOpenAiModelListRequest(key: string): {
  url: string;
  init: RequestInit;
} {
  return {
    url: "https://api.openai.com/v1/models",
    init: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
      },
    },
  };
}

function isOpenAiModelAvailabilityFailure(status: number, body: string): boolean {
  if (![400, 403, 404].includes(status)) return false;
  // Phrase-based matching. Bare substrings like "model" or "access" caused
  // false positives on unrelated errors (e.g. "cannot connect to model server"
  // or "invalid access token format"). These patterns require the word
  // "model" to appear near a model-availability phrase, within a short
  // window bounded by sentence/quote terminators.
  const patterns: RegExp[] = [
    // "The model <id> does not exist", "model <id> not found", etc.
    /\bmodel\b[^.\n"]{0,80}\b(does not exist|not found|not available|unavailable)\b/i,
    // "(you) do/does not have access to model <id>"
    /\b(do|does) not have access to\b[^.\n"]{0,40}\bmodel\b/i,
    // "not allowed to access model <id>"
    /\bnot allowed to access\b[^.\n"]{0,40}\bmodel\b/i,
    // "permission denied ... model"
    /\bpermission denied\b[^.\n"]{0,40}\bmodel\b/i,
    // "unsupported model"
    /\bunsupported\b[^.\n"]{0,40}\bmodel\b/i,
  ];
  return patterns.some((pattern) => pattern.test(body));
}

async function verifyCursorApiKey(
  key: string,
  verifiedAt: string,
): Promise<ApiKeyVerificationResult> {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  try {
    // The two GETs `Cursor.me` and `Cursor.models.list` make, without loading
    // the SDK into this process for a key check.
    const user = await Promise.race([
      (async () => {
        const account = await getCursorAccount(key);
        const models = await listCursorApiModels(key);
        if (!Array.isArray(models) || models.length === 0) {
          throw new Error("Cursor model verification returned no available models.");
        }
        return account;
      })(),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(
          // Cursor's API not answering is the network or Cursor, not a broken key or runtime.
          () => reject(markExpected(new Error("Verification timed out."), "network")),
          API_KEY_VERIFY_TIMEOUT_MS,
        );
      }),
    ]);
    reportProviderRuntimeReady("cursor");
    return {
      provider: "cursor",
      ok: true,
      message: user.userEmail
        ? `Connection verified for ${user.userEmail}.`
        : "Connection verified successfully.",
      endpoint: "Cursor.me + Cursor.models.list",
      statusCode: null,
      verifiedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const authFailed = /auth|unauthorized|forbidden|invalid|api key/i.test(message);
    if (authFailed) {
      reportProviderRuntimeAuthFailure("cursor", "Cursor rejected the configured API key. Check the key from the Cursor dashboard API page.");
    } else if (expectedErrorKind(error) === "network" || isOfflineFetchError(error)) {
      // The check never got an answer, so it says nothing about the runtime:
      // its health stays as it was, and the person sees the message below.
      forwardLogToSentry("warn", "provider.cursor.verify_unreachable", { message });
    } else {
      reportProviderRuntimeFailure("cursor", message);
    }
    return {
      provider: "cursor",
      ok: false,
      message: authFailed ? "Authentication failed. Check API key." : `Verification request failed: ${message}`,
      endpoint: "Cursor.me + Cursor.models.list",
      statusCode: null,
      verifiedAt,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

export async function verifyProviderApiKey(
  provider: string,
  key: string,
): Promise<ApiKeyVerificationResult> {
  const normalizedProvider = normalizeProvider(provider);
  const verifiedAt = new Date().toISOString();
  const keyText = String(key ?? "").trim();
  if (!normalizedProvider) {
    return {
      provider: normalizedProvider,
      ok: false,
      message: "Provider is required.",
      statusCode: null,
      verifiedAt,
    };
  }
  if (!keyText) {
    return {
      provider: normalizedProvider,
      ok: false,
      message: "No API key configured.",
      statusCode: null,
      verifiedAt,
    };
  }

  if (normalizedProvider === "cursor") {
    return verifyCursorApiKey(keyText, verifiedAt);
  }

  const request = buildApiVerificationRequest(normalizedProvider, keyText);
  if (!request) {
    return {
      provider: normalizedProvider,
      ok: false,
      message: "Provider does not support API key verification.",
      statusCode: null,
      verifiedAt,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_KEY_VERIFY_TIMEOUT_MS);
  const requests = normalizedProvider === "openai"
    ? [
        request,
        buildOpenAiVerificationRequest(keyText, "gpt-5-mini"),
      ]
    : [request];

  try {
    let lastFailure: ApiKeyVerificationResult | null = null;

    for (const candidate of requests) {
      const response = await fetch(candidate.url, {
        ...candidate.init,
        signal: controller.signal,
      });
      const body = await response.text().catch(() => "");
      const preview = previewResponseBody(body);

      if (response.ok) {
        return {
          provider: normalizedProvider,
          ok: true,
          message: "Connection verified successfully.",
          endpoint: candidate.url,
          statusCode: response.status,
          verifiedAt,
        };
      }

      if (response.status === 401 || response.status === 403) {
        if (
          normalizedProvider === "openai"
          && isOpenAiModelAvailabilityFailure(response.status, body)
        ) {
          lastFailure = {
            provider: normalizedProvider,
            ok: false,
            message: preview
              ? `Verification failed (${response.status}): ${preview}`
              : `Verification failed (${response.status}).`,
            endpoint: candidate.url,
            statusCode: response.status,
            verifiedAt,
          };
          continue;
        }

        return {
          provider: normalizedProvider,
          ok: false,
          message: "Authentication failed. Check API key.",
          endpoint: candidate.url,
          statusCode: response.status,
          verifiedAt,
        };
      }

      if (response.status === 429) {
        return {
          provider: normalizedProvider,
          ok: true,
          message: "Authentication succeeded but provider is rate limiting requests.",
          endpoint: candidate.url,
          statusCode: response.status,
          verifiedAt,
        };
      }

      lastFailure = {
        provider: normalizedProvider,
        ok: false,
        message: preview ? `Verification failed (${response.status}): ${preview}` : `Verification failed (${response.status}).`,
        endpoint: candidate.url,
        statusCode: response.status,
        verifiedAt,
      };

      const shouldTryNextCandidate = normalizedProvider === "openai"
        && isOpenAiModelAvailabilityFailure(response.status, body);
      if (!shouldTryNextCandidate) {
        return lastFailure;
      }
    }

    if (normalizedProvider === "openai") {
      const listRequest = buildOpenAiModelListRequest(keyText);
      const listResponse = await fetch(listRequest.url, {
        ...listRequest.init,
        signal: controller.signal,
      });
      const listBody = await listResponse.text().catch(() => "");
      const listPreview = previewResponseBody(listBody);
      if (listResponse.ok) {
        return {
          provider: normalizedProvider,
          ok: false,
          message: `API key is valid, but ${BRAND.NAME} could not verify GPT-5 access with a cheap test model. Check model availability for this account.`,
          endpoint: listRequest.url,
          statusCode: listResponse.status,
          verifiedAt,
        };
      }
      if (listResponse.status === 401 || listResponse.status === 403) {
        return {
          provider: normalizedProvider,
          ok: false,
          message: "Authentication failed. Check API key.",
          endpoint: listRequest.url,
          statusCode: listResponse.status,
          verifiedAt,
        };
      }
      if (listResponse.status === 429) {
        return {
          provider: normalizedProvider,
          ok: true,
          message: "Authentication succeeded but provider is rate limiting requests.",
          endpoint: listRequest.url,
          statusCode: listResponse.status,
          verifiedAt,
        };
      }
      // Always refresh lastFailure on a model-list failure so earlier
      // per-candidate errors don't linger as stale state. Fall back to a
      // generic message when the response body is empty.
      lastFailure = {
        provider: normalizedProvider,
        ok: false,
        message: listPreview
          ? `Verification failed (${listResponse.status}): ${listPreview}`
          : `Verification failed (${listResponse.status}).`,
        endpoint: listRequest.url,
        statusCode: listResponse.status,
        verifiedAt,
      };
    }

    return lastFailure ?? {
      provider: normalizedProvider,
      ok: false,
      message: "Verification failed.",
      endpoint: request.url,
      statusCode: null,
      verifiedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      provider: normalizedProvider,
      ok: false,
      message: `Verification request failed: ${message}`,
      endpoint: request.url,
      statusCode: null,
      verifiedAt,
    };
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// CLI auth cache — avoid re-probing every time a dialog opens
// ---------------------------------------------------------------------------
const CLI_AUTH_CACHE_TTL_MS = 60_000; // 1 minute
let cachedCliAuth: {
  checkedAtMs: number;
  statuses: CliAuthStatus[];
  skipAuthProbe: boolean;
  /** A pinned tool that lands changes `installed`, so the cache is stale then. */
  toolInstallGeneration: number;
} | null = null;

/** Drop the CLI sign-in cache, so the next status read sees a sign-in that just landed. */
export function invalidateCliAuthStatusCache(): void {
  cachedCliAuth = null;
}

/** Synchronous read from cache — returns empty array if not yet populated. */
export function getCachedCliAuthStatuses(): CliAuthStatus[] {
  return cachedCliAuth?.statuses ?? [];
}

/**
 * Each provider CLI's presence and sign-in.
 *
 * `skipAuthProbe` is what every status read passes: saved logins are read off
 * disk and no CLI starts, forced or not. `force` only drops the cache and
 * reads again. The spawning checks (`claude auth status` and friends) run only
 * without `skipAuthProbe`, or through `checkCliSignInLive` for one provider.
 */
export async function detectCliAuthStatuses(options?: { force?: boolean; skipAuthProbe?: boolean }): Promise<CliAuthStatus[]> {
  const now = Date.now();
  const skipAuthProbe = options?.skipAuthProbe === true;
  if (
    !options?.force
    && cachedCliAuth
    && now - cachedCliAuth.checkedAtMs < CLI_AUTH_CACHE_TTL_MS
    && cachedCliAuth.toolInstallGeneration === pinnedToolInstallGeneration()
    && (!cachedCliAuth.skipAuthProbe || skipAuthProbe)
  ) {
    return cachedCliAuth.statuses;
  }

  if (options?.force) {
    cachedCliAuth = null;
    cachedLocalProviders = null;
    invalidateExecutableLookupCache();
  }
  const toolInstallGeneration = pinnedToolInstallGeneration();
  // Windows: pick up tools whose installer only touched the persisted PATH
  // since ADE started, for the provider CLIs' own children (git, shells).
  // Cached for 30 s, so a non-forced pass usually costs nothing. Provider CLIs
  // themselves are never looked up on the PATH: ADE runs its own copies.
  await refreshWindowsPersistedPathDirs({ force: options?.force === true });
  // The login-shell PATH read starts a shell and blocks until it answers, so
  // a status read never pays for it; only a check that spawns the CLIs does.
  if ((options?.force && !skipAuthProbe) || process.platform === "win32") {
    await refreshProcessPathFromShell();
  }

  const cliChecks: CliName[] = ["claude", "codex", "cursor", "droid", "copilot", ...ACP_CLI_NAMES];

  // Probe all CLIs in parallel
  const statuses = await Promise.all(
    cliChecks.map(async (cli): Promise<CliAuthStatus> => {
      const pinned = pinnedCliCommand(cli);
      const tool = pinnedToolForProvider(cli);
      const presence = tool
        ? pinnedToolPresence(tool.tool, tool.label, pinned?.command ?? null)
        : { installed: pinned !== null, path: pinned?.command ?? null, state: "ready" as const, blocker: null, fetchAllowed: false };
      const installed = pinned !== null;
      const path = presence.path;
      const pinnedDownloadPending = !installed && Boolean(tool) && (
        presence.state === "downloading" || (presence.state === "missing" && presence.fetchAllowed)
      );
      const base = {
        cli,
        installed,
        path,
        pinnedState: presence.state,
        pinnedBlocker: presence.blocker,
        ...(pinnedDownloadPending ? { pinnedDownloadPending } : {}),
      };
      // Disk-only sign-ins are read whether or not ADE's copy is here yet, so
      // a signed-in provider reads "downloading", not "not signed in". Copilot
      // chats run on ADE's runtime, so a sign-in counts with no CLI at all.
      if (cli === "copilot") {
        const auth = await inspectCopilotCliCredentials();
        return { ...base, authenticated: auth.authenticated, verified: auth.verified };
      }
      if (isAcpCliName(cli)) {
        // Disk-only, so there is nothing for `skipAuthProbe` to skip.
        const auth = await inspectAcpCliCredentials(cli);
        return { ...base, authenticated: auth.authenticated, verified: auth.verified };
      }
      // Droid's sign-in is on disk too: signed in before ADE's copy lands, it
      // reads "downloading", and its Sign in would only open a normal session.
      if (!pinned && cli === "droid") {
        const seen = await droidCredentialSeen();
        return { ...base, authenticated: seen !== null, verified: seen === "key" };
      }
      // Claude and Codex before ADE's copy is here: their saved login on disk
      // (never a probe, which would need the copy). Signed in, the provider
      // keeps its models and its first turn downloads the copy.
      if (!pinned && pinnedDownloadPending && (cli === "claude" || cli === "codex")) {
        const { savedSignInPresent } = await import("./providerConnectionStatus");
        return { ...base, authenticated: await savedSignInPresent(cli), verified: false };
      }
      // Every other probe runs ADE's copy, so it waits for that copy.
      if (!pinned) {
        return { ...base, authenticated: false, verified: false };
      }
      if (skipAuthProbe && cli !== "droid") {
        return {
          ...base,
          authenticated: true,
          verified: false,
          ...(cli === "cursor" ? { paidPlan: true } : {}),
        };
      }
      if (cli === "cursor") {
        const auth = await inspectCursorCliAuthentication(pinned);
        return {
          ...base,
          authenticated: auth.authenticated,
          verified: auth.verified,
          paidPlan: auth.paidPlan,
        };
      }
      if (cli === "droid") {
        // Reached only when ADE's copy is here, so the shallow presence check
        // below is asking about credentials, not existence.
        const auth = await inspectDroidCliPresence(pinned, { deep: options?.force === true && !skipAuthProbe });
        return {
          ...base,
          installed: auth.installed,
          authenticated: auth.authenticated,
          verified: auth.verified,
        };
      }
      const auth = await inspectCliAuthentication(cli, pinned);
      return {
        ...base,
        authenticated: auth.authenticated,
        verified: auth.verified,
      };
    }),
  );

  cachedCliAuth = { checkedAtMs: now, statuses, skipAuthProbe, toolInstallGeneration };
  return statuses;
}

export async function detectAllAuth(
  configApiKeys?: Record<string, string>,
  options?: { force?: boolean; localProviders?: AiLocalProviderConfigs; skipCliAuthProbe?: boolean },
): Promise<DetectedAuth[]> {
  const results: DetectedAuth[] = [];

  // 1. CLI subscriptions (connected and authenticated)
  const cliStatuses = await detectCliAuthStatuses({
    force: options?.force,
    skipAuthProbe: options?.skipCliAuthProbe,
  });
  for (const cli of cliStatuses) {
    // Not here yet but downloaded on first use: a signed-in provider still
    // lists its models, so a chat can start and its turn fetches the copy.
    if (!cli.installed && !(cli.pinnedDownloadPending && cli.authenticated)) continue;
    if (!cli.authenticated && cli.verified) continue;
    results.push({
      type: "cli-subscription",
      cli: cli.cli,
      path: cli.path ?? "",
      authenticated: cli.authenticated,
      verified: cli.verified,
      ...(cli.cli === "cursor" && typeof cli.paidPlan === "boolean" ? { paidPlan: cli.paidPlan } : {}),
    });
  }

  const factoryKey = process.env.FACTORY_API_KEY?.trim();
  if (factoryKey) {
    const hasDroidCli = results.some((r) => r.type === "cli-subscription" && r.cli === "droid");
    if (!hasDroidCli) {
      const resolved = resolveDroidExecutable({ env: process.env, auth: results });
      if (resolved.source !== "fallback-command") {
        results.push({
          type: "cli-subscription",
          cli: "droid",
          path: resolved.path,
          authenticated: true,
          verified: true,
        });
      }
    }
  }

  // Muse is not a PATH CLI: ADE runs only its pinned build from the tools
  // cache, so it is reported from there, signed in when META_API_KEY, a key
  // saved in ADE, or Muse's auth.json is present. Never from a `muse` on PATH.
  const musePath = resolveMuseExecutable().path;
  if (musePath) {
    // Lazy, like every other key-store read in this file.
    const { inspectMuseCredentials } = await import("./museAuth");
    const museCredentials = inspectMuseCredentials();
    results.push({
      type: "cli-subscription",
      cli: "muse",
      path: musePath,
      authenticated: museCredentials.source != null,
      verified: false,
    });
  }

  // 2. API keys from config + secure local store.
  // Cursor.auth.login() mints a user API key into this store; that stored key
  // is the connection signal. Do not treat ~/.cursor/sdk/auth.json as enough
  // on its own.
  const mergedApiKeys = new Map<string, { key: string; source: Exclude<ApiKeySource, "env"> }>();
  const normalizedConfig = normalizeApiKeys(configApiKeys);
  const normalizedStore = await readStoredApiKeys();

  for (const [provider, key] of Object.entries(normalizedStore)) {
    mergedApiKeys.set(provider, { key, source: "store" });
  }

  for (const [provider, key] of Object.entries(normalizedConfig)) {
    mergedApiKeys.set(provider, { key, source: "config" });
  }

  for (const [provider, entry] of mergedApiKeys.entries()) {
    if (provider === "openrouter") {
      results.push({ type: "openrouter", key: entry.key, source: entry.source });
    } else {
      results.push({
        type: "api-key",
        provider,
        key: entry.key,
        source: entry.source,
      });
    }
  }

  // 3. API keys from environment variables
  for (const [envVar, provider] of Object.entries(ENV_KEY_MAP)) {
    const value = process.env[envVar];
    if (!value || value.trim().length === 0) continue;
    if (mergedApiKeys.has(provider)) continue;
    results.push({ type: "api-key", provider, key: value.trim(), source: "env" });
  }

  const openrouterKey = process.env.OPENROUTER_API_KEY;
  if (openrouterKey && openrouterKey.trim().length > 0 && !mergedApiKeys.has("openrouter")) {
    results.push({ type: "openrouter", key: openrouterKey.trim(), source: "env" });
  }

  // 4. Local providers
  const localProviders = await detectLocalProviders(options?.localProviders);
  for (const localProvider of localProviders) {
    results.push({ type: "local", ...localProvider });
  }

  return results;
}

export function resetLocalProviderDetectionCache(): void {
  cachedLocalProviders = null;
  clearLocalProviderInspectionCache();
}

/**
 * The logins a `copilot login` recorded on this machine, read from Copilot's
 * `config.json` only (no token, no SDK start). Empty when there is none.
 */
export async function readCopilotRecordedLogins(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  try {
    const raw = await readFile(path.join(copilotConfigHome({ env }), "config.json"), "utf8");
    return parseCopilotLoggedInUsers(raw);
  } catch {
    return [];
  }
}

/** Copilot's own saved logins (`copilot login`), the one it uses first. No token is read. */
export async function readCopilotSavedLogins(env: NodeJS.ProcessEnv = process.env): Promise<CopilotSavedLogin[]> {
  const raw = await readFile(path.join(copilotConfigHome({ env }), "config.json"), "utf8").catch(() => "");
  return parseCopilotSavedLogins(raw).filter(({ login }) => login);
}

/**
 * Whether the saved sign-in a status read sees for Copilot, Droid or an ACP
 * agent is on disk now. The same files the status read checks, read again; no
 * process starts. Other providers answer false: their lists do not key on it.
 */
export async function savedCliSignInPresent(provider: string): Promise<boolean> {
  if (provider === "copilot") return (await inspectCopilotCliCredentials()).authenticated;
  if (provider === "droid") return (await droidCredentialSeen()) !== null;
  if ((ACP_CLI_NAMES as readonly string[]).includes(provider)) {
    return (await inspectAcpCliCredentials(provider as AcpCliName)).authenticated;
  }
  return false;
}

export type CliSignInLiveCheck = {
  state: "signed-in" | "signed-out" | "unknown";
  reason: string | null;
};

/**
 * Droid's own sign-in check, `droid doctor --checks auth --json` (1.0.0 and
 * 1.23.0): it loads the saved login, tries Factory's token refresh and asks
 * Factory who it is. No model call, and it writes no credential (measured on
 * a dead login, 2026-11-28: about 0.5 s, `auth.v2.file` untouched). It needs
 * the network, so the one-provider check and a sign-in run it, and a status
 * read only in the background, once per saved login (`droidSavedLoginVerdict`).
 * `env` is the one the CLI runs with (its `FACTORY_HOME_OVERRIDE`
 * names the login checked). Null when it gave no answer this can read.
 */
async function droidDoctorSignIn(pinned: PinnedCliCommand, env: NodeJS.ProcessEnv = probeEnv("droid")): Promise<CliSignInLiveCheck | null> {
  const result = await spawnAsync(
    pinned.command,
    [...pinned.leadingArgs, "doctor", "--checks", "auth", "--json"],
    { timeout: 15_000, maxOutputBytes: 200_000, env },
  );
  let report: unknown;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  const rawResults = (report as { results?: unknown } | null)?.results;
  const checks = (Array.isArray(rawResults) ? rawResults : [])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
  const verify = checks.find((entry) => entry.id === "auth.verify");
  if (!verify) return null;
  const detailOf = (entry: Record<string, unknown>) => (typeof entry.detail === "string" ? entry.detail.trim() : "");
  if (verify.status === "pass") return { state: "signed-in", reason: null };
  // A step before it failed (the credential store did not open, the refresh
  // never reached Factory): that is the machine, not the login.
  const brokenStep = checks.find((entry) => entry !== verify && entry.category === "auth" && entry.status === "fail");
  if (brokenStep) {
    return { state: "unknown", reason: detailOf(brokenStep) || "Droid could not finish its sign-in check." };
  }
  // `fail` is a FACTORY_API_KEY Factory turned down; its own words say so.
  if (verify.status === "fail") return { state: "signed-out", reason: detailOf(verify) || null };
  if (/\bnot logged in\b|\bno usable credentials\b/i.test(detailOf(verify))) {
    return { state: "signed-out", reason: "Droid's saved sign-in no longer works. Sign in to Droid again." };
  }
  return { state: "unknown", reason: detailOf(verify) || "Droid could not check its sign-in." };
}

/**
 * Whether the saved Droid login a sign-in found still works, asked of the
 * sign-in's own copy with its env (`droid doctor`, about 0.5 s). Droid has no
 * login command: signed in, it opens a session, so a dead login on disk must
 * be known before the sign-in calls the machine signed in.
 */
export async function checkDroidSavedLogin(
  cli: { command: string; leadingArgs: string[] },
  env: NodeJS.ProcessEnv,
): Promise<CliSignInLiveCheck["state"]> {
  const doctor = await droidDoctorSignIn(cli, env).catch(() => null);
  return doctor?.state ?? "unknown";
}

/** Every file of Droid's saved login under the Factory home `env` names: its stores and the file store's key. */
export function droidSavedLoginFiles(env: NodeJS.ProcessEnv): string[] {
  const home = factoryConfigHome({ env });
  return [...DROID_SIGN_IN_FILES, "auth.v2.key"].map((name) => path.join(home, name));
}

/** The saved login's files as they are now: a new or renewed login is a new stamp. */
function droidSavedLoginStamp(env: NodeJS.ProcessEnv = process.env): string {
  return droidSavedLoginFiles(env).map((file) => {
    try {
      const info = statSync(file);
      return `${info.mtimeMs}:${info.size}`;
    } catch {
      return "none";
    }
  }).join("|");
}

/** What `droid doctor` last said about this machine's saved login, for the login files of `stamp`, and when. */
let droidSavedLoginAnswer: {
  stamp: string;
  state: CliSignInLiveCheck["state"];
  reason: string | null;
  at: number;
} | null = null;
/** The stamp whose check is running now. */
let droidSavedLoginChecking: string | null = null;
/**
 * How long a check that could not tell (offline, Factory down, a slow spawn)
 * stands before the next status read asks again. A signed-in or signed-out
 * answer stands until the login files change.
 */
const DROID_UNKNOWN_ANSWER_TTL_MS = 5 * 60_000;

/**
 * Keeps a check's answer for the login on disk; false when the answer is not
 * that login's (a sign-in landed while the check ran), so nothing may act on it.
 */
function noteDroidSavedLoginAnswer(stampBefore: string, answer: CliSignInLiveCheck): boolean {
  // A live login can be renewed by the check itself, which rewrites its file:
  // the answer holds for the files as the check left them too.
  const stampAfter = droidSavedLoginStamp();
  if (stampAfter !== stampBefore && answer.state === "signed-out") {
    // A sign-in landed while the check ran: its answer is not this login's.
    droidSavedLoginAnswer = null;
    return false;
  }
  droidSavedLoginAnswer = { stamp: stampAfter, state: answer.state, reason: answer.reason, at: Date.now() };
  return true;
}

/**
 * What `droid doctor` said about the saved login in this machine's default
 * Factory home as it is on disk now, or null when it has not answered for it
 * (or its "unknown" is older than `DROID_UNKNOWN_ANSWER_TTL_MS`). Starts nothing.
 */
export function peekDroidSavedLoginVerdict(): CliSignInLiveCheck | null {
  if (!droidSavedLoginAnswer || droidSavedLoginAnswer.stamp !== droidSavedLoginStamp()) return null;
  if (droidSavedLoginAnswer.state === "unknown" && Date.now() - droidSavedLoginAnswer.at >= DROID_UNKNOWN_ANSWER_TTL_MS) {
    return null;
  }
  return { state: droidSavedLoginAnswer.state, reason: droidSavedLoginAnswer.reason };
}

/**
 * Whether Droid's saved sign-in on disk still works, as Droid itself says
 * (`droid doctor`). Droid keeps its login encrypted, so the files alone only
 * say one is there; one copied from another computer through the DAEX account
 * can be long dead. `null` means not known yet: the first call for a login
 * starts the check in the background (about 0.5 s, no model call), once per
 * login (again after 5 minutes when it could not tell), one at a time, and
 * the answer lands as Droid's runtime health, which moves the
 * status cache on. Only a status read that saw an unproven sign-in calls this.
 */
export function droidSavedLoginVerdict(): CliSignInLiveCheck | null {
  const known = peekDroidSavedLoginVerdict();
  if (known) return known;
  const stamp = droidSavedLoginStamp();
  if (droidSavedLoginChecking === stamp) return null;
  const pinned = pinnedCliCommand("droid");
  if (!pinned) return null;
  droidSavedLoginChecking = stamp;
  void droidDoctorSignIn(pinned)
    .catch(() => null)
    .then((doctor) => {
      if (droidSavedLoginChecking === stamp) droidSavedLoginChecking = null;
      const answer: CliSignInLiveCheck = doctor ?? { state: "unknown", reason: "Droid could not check its sign-in." };
      // An old login's "signed out" must not mark the new one signed out.
      if (!noteDroidSavedLoginAnswer(stamp, answer)) return;
      if (answer.state === "signed-in") reportProviderRuntimeReady("droid");
      if (answer.state === "signed-out") {
        reportProviderRuntimeAuthFailure("droid", answer.reason ?? "Droid's saved sign-in no longer works. Sign in to Droid again.");
      }
    });
  return null;
}

const LIVE_CHECK_LABEL: Record<"claude" | "codex" | "droid", string> = {
  claude: "Claude Code",
  codex: "Codex",
  droid: "Droid",
};

/**
 * Asks ADE's own copy of one CLI whether it is signed in, the way a forced
 * status read used to for every CLI at once. Only the one-provider sign-in
 * check calls this. Each spawn keeps its own 8 s limit; the caller adds the
 * overall one.
 */
export async function checkCliSignInLive(cli: "claude" | "codex" | "droid"): Promise<CliSignInLiveCheck> {
  const label = LIVE_CHECK_LABEL[cli];
  const pinned = pinnedCliCommand(cli);
  if (!pinned) {
    return { state: "unknown", reason: `${BRAND.NAME}'s copy of ${label} is not on this computer yet, so it could not check.` };
  }
  if (cli === "droid") {
    const stamp = droidSavedLoginStamp();
    const doctor = await droidDoctorSignIn(pinned);
    if (doctor) {
      // The status read's background check keys on the same login.
      if (noteDroidSavedLoginAnswer(stamp, doctor)) return doctor;
      return { state: "unknown", reason: `Droid signed in again while ${BRAND.NAME} checked. Check again.` };
    }
    // A copy whose doctor gave no answer this can read: the check is that it
    // runs and its saved sign-in is there.
    const presence = await inspectDroidCliPresence(pinned, { deep: true });
    if (!presence.installed) return { state: "unknown", reason: `${BRAND.NAME}'s copy of ${label} did not start.` };
    const seen = await droidCredentialSeen();
    if (seen === "key") return { state: "signed-in", reason: null };
    if (seen === "sign_in") {
      return { state: "unknown", reason: "Droid's saved sign-in is on this computer, but Droid could not check it." };
    }
    return { state: "signed-out", reason: null };
  }
  const auth = await inspectCliAuthentication(cli, pinned);
  if (auth.verified) return { state: auth.authenticated ? "signed-in" : "signed-out", reason: null };
  return {
    state: "unknown",
    reason: auth.authenticated
      ? `${label} does not report its sign-in in a form ${BRAND.NAME} can read.`
      : `${label} did not answer the sign-in check.`,
  };
}

// ---------------------------------------------------------------------------
// One agent CLI's saved sign-in, for a sign-in ADE just ran
// ---------------------------------------------------------------------------

async function fileFingerprint(target: string): Promise<string> {
  try {
    const info = await stat(target);
    return `${target}:${info.mtimeMs}:${info.size}`;
  } catch {
    return `${target}:none`;
  }
}

async function nonEmptyFile(target: string): Promise<boolean> {
  try {
    const info = await stat(target);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * The login `provider`'s own sign-in command saves on this machine: the same
 * files detection reads, without what a sign-in cannot have made (an API key
 * in the environment or saved in ADE, `gh auth login` for Copilot). `env` is
 * the one the CLI ran with, so its config-home overrides are honoured. Reads
 * presence and shape only; nothing returned carries a credential.
 */
export async function readAgentCliSavedLogin(
  provider: AgentCliLoginProvider,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AgentCliSavedLogin> {
  const fingerprintOf = async (files: string[]) => (await Promise.all(files.map(fileFingerprint))).join("|");
  switch (provider) {
    case "grok": {
      const file = path.join(grokConfigHome({ env }), "auth.json");
      return { signedIn: await grokAuthFileUsable(file), fingerprint: await fingerprintOf([file]) };
    }
    case "devin": {
      const files = devinCredentialFiles({ env });
      const present = await Promise.all(files.map(nonEmptyFile));
      return { signedIn: present.some(Boolean), fingerprint: await fingerprintOf(files) };
    }
    case "muse": {
      // On macOS `auth.json` can be a reference to the Keychain entry; Muse
      // writes it on every sign-in either way, so it is the fresh-login mark.
      const { museAuthFilePath, readMuseAuthFileProviders } = await import("./museAuth");
      const file = museAuthFilePath(env);
      const raw = await readFile(file, "utf8").catch(() => null);
      const providers = readMuseAuthFileProviders(raw);
      return { signedIn: Boolean(providers && providers.length > 0), fingerprint: await fingerprintOf([file]) };
    }
    case "copilot": {
      const file = path.join(copilotConfigHome({ env }), "config.json");
      const users = parseCopilotLoggedInUsers(await readFile(file, "utf8").catch(() => ""));
      // The one Copilot uses is first.
      const account = users[0];
      return { signedIn: users.length > 0, fingerprint: await fingerprintOf([file]), ...(account ? { account } : {}) };
    }
    case "droid": {
      // Encrypted, in whichever store this machine uses (see droidCredentialSeen).
      return { signedIn: await droidSignInPresent(factoryConfigHome({ env })), fingerprint: await fingerprintOf(droidSavedLoginFiles(env)) };
    }
    case "kimi": {
      // The token file Kimi reads for this environment, not `config.toml`:
      // config can outlive a login, the token file is the login.
      // Read again on every call: a login can move the slot `config.toml` names.
      const login = resolveKimiCodeLogin({ env });
      if (!login) {
        return { signedIn: false, fingerprint: "none", ...(kimiCodeLoginInKeyring({ env }) ? { inKeyring: true } : {}) };
      }
      return { signedIn: await kimiTokenFileUsable(login.credentialPath), fingerprint: await fingerprintOf([login.credentialPath]) };
    }
  }
}
