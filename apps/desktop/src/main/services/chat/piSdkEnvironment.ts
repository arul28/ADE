import fs from "node:fs";
import path from "node:path";
import { buildAdeRuntimeSocketEnv } from "../../../shared/adeCliGuidance";

/**
 * The environment keys the Pi worker classifies a turn's account from, by Pi
 * provider. It mirrors pi-ai's own provider-to-variable map
 * (`getApiKeyEnvVars` in `@earendil-works/pi-ai` 1.4 `env-api-keys.js`), so a
 * variable counts only for the provider Pi itself reads it for, limited to
 * the keys the worker already receives (see `PI_STANDARD_ENVIRONMENT_KEYS`).
 * Usage telemetry never widens what Pi can authenticate with, so a provider
 * whose key ADE does not pass through (Copilot's `COPILOT_GITHUB_TOKEN`,
 * `ANTHROPIC_OAUTH_TOKEN`, the `-cn` variants) is simply absent: its turns
 * read as an unknown account, never as a new login.
 */
export const PI_PROVIDER_ENV_KEYS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  google: ["GEMINI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  xai: ["XAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  zai: ["ZAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  moonshotai: ["MOONSHOT_API_KEY"],
  "moonshotai-cn": ["MOONSHOT_API_KEY"],
  together: ["TOGETHER_API_KEY"],
};

/** True when the provider's API key variable is set (non-blank) in `env`. */
export function piProviderHasEnvKey(providerId: string, env: NodeJS.ProcessEnv): boolean {
  return (PI_PROVIDER_ENV_KEYS[providerId] ?? []).some((key) => Boolean(env[key]?.trim()));
}

/**
 * The variables every Pi worker gets, in Windows' own spelling where Windows
 * has one (`ProgramData`, `SystemRoot`, `windir`). On Windows the source is
 * read case-insensitively (`pickEnvironment`).
 */
const PI_STANDARD_ENVIRONMENT_KEYS: readonly string[] = [
  "PATH", "Path", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData",
  "TEMP", "TMP", "TMPDIR", "SystemRoot", "ComSpec", "COMSPEC", "OS", "PATHEXT",
  // Windows install folders. Pi looks for Git Bash under ProgramFiles before
  // it takes the first `bash.exe` on PATH, which is System32's WSL launcher;
  // the commands Pi runs need them too, as they have in any other shell.
  "SystemDrive", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
  "LANG", "LC_ALL", "LC_CTYPE", "TERM", "COLORTERM",
  "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_OFFLINE",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID",
  "GOOGLE_API_KEY", "GEMINI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS",
  "MISTRAL_API_KEY", "DEEPSEEK_API_KEY", "XAI_API_KEY", "GROQ_API_KEY",
  "TOGETHER_API_KEY", "OPENROUTER_API_KEY", "CEREBRAS_API_KEY", "PERPLEXITY_API_KEY",
  "COHERE_API_KEY", "MINIMAX_API_KEY", "MOONSHOT_API_KEY", "ZAI_API_KEY",
  "OLLAMA_API_KEY", "LM_STUDIO_API_KEY", "GITHUB_TOKEN", "GH_TOKEN",
];

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** The narrow ADE CLI identity Pi needs for session-scoped activity reports. */
export type PiWorkerActivityScope = {
  cliPath: string;
  chatSessionId: string;
  runtimeSocketPath?: string;
};

function isBlockedPiEnvironmentName(name: string): boolean {
  // DAEX_* is the same variable as ADE_* (envAliases.ts). DAEX-WINDOW: keep
  // only the DAEX_ test when envAliases.ts goes.
  const upper = name.toUpperCase();
  return upper.startsWith("ADE_") || upper.startsWith("DAEX_");
}

function configEnvironmentNames(value: string): string[] {
  const names: string[] = [];
  for (let index = 0; index < value.length;) {
    const dollar = value.indexOf("$", index);
    if (dollar < 0) break;
    const next = value[dollar + 1];
    if (next === "$" || next === "!") {
      index = dollar + 2;
      continue;
    }
    if (next === "{") {
      const end = value.indexOf("}", dollar + 2);
      if (end >= 0) {
        const name = value.slice(dollar + 2, end);
        if (ENV_NAME.test(name) && !names.includes(name)) names.push(name);
        index = end + 1;
        continue;
      }
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)/u.exec(value.slice(dollar + 1));
    if (match) {
      if (!names.includes(match[1]!)) names.push(match[1]!);
      index = dollar + 1 + match[1]!.length;
      continue;
    }
    index = dollar + 1;
  }
  return names;
}

function declaredPiEnvironmentNames(agentDir: string | undefined): Set<string> {
  if (!agentDir) return new Set();
  const names = declaredPiModelEnvironmentNames(agentDir);
  for (const name of declaredPiMcpEnvironmentNames(agentDir)) names.add(name);
  return names;
}

/**
 * The `$NAME` references in the user's own Pi `mcp.json` (`env`, `headers`
 * and `oauth.clientSecret` values), so a server configured with
 * `"Authorization": "Bearer ${DOCS_TOKEN}"` resolves in an ADE chat as it does
 * in `pi`. Only the agent directory's file: a project's `.pi/mcp.json` comes
 * with the repository and must not choose which variables reach Pi.
 */
function declaredPiMcpEnvironmentNames(agentDir: string): Set<string> {
  const names = new Set<string>();
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8")) as unknown;
    const servers = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).mcpServers : null;
    if (!servers || typeof servers !== "object") return names;
    const collect = (value: unknown): void => {
      if (typeof value === "string") {
        for (const name of configEnvironmentNames(value)) {
          if (!isBlockedPiEnvironmentName(name)) names.add(name);
        }
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const child of Object.values(value)) if (typeof child === "string") collect(child);
      }
    };
    for (const server of Object.values(servers as Record<string, unknown>)) {
      if (!server || typeof server !== "object") continue;
      const entry = server as Record<string, unknown>;
      collect(entry.env);
      collect(entry.headers);
      const oauth = entry.oauth;
      if (oauth && typeof oauth === "object") collect((oauth as Record<string, unknown>).clientSecret);
    }
  } catch {
    // No readable mcp.json: nothing to add.
  }
  return names;
}

function declaredPiModelEnvironmentNames(agentDir: string): Set<string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(agentDir, "models.json"), "utf8")) as unknown;
    const names = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value === "string") {
        for (const name of configEnvironmentNames(value)) {
          if (!isBlockedPiEnvironmentName(name)) names.add(name);
        }
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) collect(item);
        return;
      }
      if (value && typeof value === "object") {
        for (const child of Object.values(value)) collect(child);
      }
    };
    const walk = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "apiKey" || key === "headers") collect(child);
        else walk(child);
      }
    };
    walk(parsed);
    return names;
  } catch {
    return new Set();
  }
}

/**
 * The `allowed` variables of `source`. Windows names are case-insensitive but
 * a copied environment's keys are not: the real `ProgramData` missed an
 * allow-list that said `PROGRAMDATA`, and a Git Bash parent passes
 * `PROGRAMFILES` and `WINDIR`. So on win32 each allowed name takes the
 * source's variable of any case, under the source's spelling when the list
 * has it (`Path`, `PATH`) and under the list's first spelling otherwise.
 */
function pickEnvironment(source: NodeJS.ProcessEnv, allowed: Set<string>, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  if (platform !== "win32") {
    for (const key of allowed) {
      if (typeof source[key] === "string") result[key] = source[key];
    }
    return result;
  }
  const sourceKeysByName = new Map<string, string[]>();
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string") continue;
    const folded = key.toUpperCase();
    const keys = sourceKeysByName.get(folded);
    if (keys) keys.push(key);
    else sourceKeysByName.set(folded, [key]);
  }
  const spellingsByName = new Map<string, string[]>();
  for (const name of allowed) {
    const folded = name.toUpperCase();
    const spellings = spellingsByName.get(folded);
    if (spellings) spellings.push(name);
    else spellingsByName.set(folded, [name]);
  }
  for (const [folded, spellings] of spellingsByName) {
    const keys = sourceKeysByName.get(folded);
    if (!keys) continue;
    const listed = spellings.filter((spelling) => keys.includes(spelling));
    if (listed.length) {
      for (const key of listed) result[key] = source[key];
    } else {
      result[spellings[0]!] = source[keys[0]!];
    }
  }
  return result;
}

/**
 * Pass Pi only the environment it needs. Custom providers may declare
 * `$ENV_NAME` references in models.json; those names are approved by the
 * user's Pi config and are copied without exposing unrelated ADE variables.
 */
export function buildPiWorkerEnvironment(
  source: NodeJS.ProcessEnv,
  agentDir?: string | null,
  activityScope?: PiWorkerActivityScope | null,
): NodeJS.ProcessEnv {
  const allowed = new Set<string>(PI_STANDARD_ENVIRONMENT_KEYS);
  for (const name of declaredPiEnvironmentNames(agentDir ?? source.PI_CODING_AGENT_DIR)) {
    if (!isBlockedPiEnvironmentName(name)) allowed.add(name);
  }
  const result = pickEnvironment(source, allowed, process.platform);
  const cliPath = activityScope?.cliPath.trim();
  const chatSessionId = activityScope?.chatSessionId.trim();
  if (cliPath && chatSessionId) {
    result.ADE_CLI_PATH = cliPath;
    result.ADE_CHAT_SESSION_ID = chatSessionId;
    result.ADE_DEFAULT_ROLE = "agent";
    const runtimeSocketPath = activityScope?.runtimeSocketPath?.trim();
    if (runtimeSocketPath) {
      Object.assign(result, buildAdeRuntimeSocketEnv(runtimeSocketPath));
    }
  }
  return result;
}
