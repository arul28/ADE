import type { ProviderCompactionSettings } from "../../../shared/compactionSettings";
/**
 * Versioned, dependency-free IPC contract for the Pi SDK worker.
 *
 * Keep this file free of Pi imports. The desktop process must be able to load
 * the bridge even when the user has not installed Pi.
 */

import type { AgentChatUsageAccountKind } from "../../../shared/types/chat";
import type { CallerMcpServers } from "../../../shared/callerMcpServers";
import { PI_THINKING_LEVELS } from "../../../shared/piThinkingLevels";

export const PI_SDK_PROTOCOL_VERSION = 2 as const;
export const PI_SDK_MIN_NODE = "22.19.0" as const;

/** What a `readOnly` session runs with; see `shared/piTools.ts`. */
export { PI_READ_ONLY_TOOLS, PI_SHELL_TOOLS } from "../../../shared/piTools";

// The one list of Pi thinking levels, shared with `piThinkingLevel`.
export { PI_THINKING_LEVELS } from "../../../shared/piThinkingLevels";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type PiSdkAccount = {
  kind: AgentChatUsageAccountKind;
  upstream: string;
  accountId?: string;
};

export type PiSdkContextUsage = {
  tokens: number;
  contextWindow: number;
  percent: number;
};

export type PiSdkModelRef =
  | string
  | { provider: string; id?: string; modelId?: string };

export type PiSdkPackageLocation = {
  /** The package directory. `packageRoot` is accepted as an alias. */
  packageDir?: string;
  packageRoot?: string;
  /** Absolute package entry, normally `<packageRoot>/dist/index.js`. */
  packageEntry?: string;
};

export type PiSdkSessionTarget = {
  /** Open this JSONL session file. */
  sessionFile?: string | null;
  /** Resolve this Pi session id in the session store and open its file. */
  sessionId?: string | null;
  /** Continue the most recent session when true. */
  resume?: boolean | { sessionFile?: string | null; sessionId?: string | null };
};

export type PiSdkWorkerInit = PiSdkPackageLocation & {
  compaction?: ProviderCompactionSettings;
  /**
   * Pi's `cacheWarming` for this chat, from the machine's Pi setting
   * (Settings › Providers › Pi). Absent: the worker's old rule applies
   * (`PiSettingsOverlay.cacheWarming`).
   */
  cacheWarming?: "off" | "streaming" | "idle";
  protocolVersion: typeof PI_SDK_PROTOCOL_VERSION;
  cwd: string;
  /** Passed to Pi as PI_CODING_AGENT_DIR. */
  agentDir: string;
  /**
   * Root every native session file this worker may open must live under. This
   * is an authorization boundary, not a storage instruction: in Pi's default
   * layout it is `<agentDir>/sessions`, whose per-cwd subdirectories hold the
   * actual files.
   */
  sessionRoot?: string | null;
  /**
   * Directory Pi is told to write sessions into, when the user configured one.
   * Left unset for Pi's default layout so Pi derives its own per-cwd directory
   * — handing it `sessionRoot` would write files flat into the store root where
   * Pi's own subdirectory-only discovery can never see them again.
   */
  sessionStorageDir?: string | null;
  modelRef?: PiSdkModelRef | null;
  /**
   * The level picked in ADE. Null means none was picked, and the session runs
   * on Pi's default — including a resumed session whose file recorded another
   * level, since what the chat shows is what it must run.
   */
  thinkingLevel?: string | null;
  systemPrompt?: string | null;
  /** Environment supplied to Pi skill/resource discovery in the worker. */
  skillsEnv?: Record<string, string>;
  /** Load the installed SDK for model/auth inventory without creating a session. */
  inventoryOnly?: boolean;
  session?: PiSdkSessionTarget;
  /** Restrict built-in tools when an integration needs a read-only session. */
  tools?: string[];
  noTools?: "all" | "builtin";
  /**
   * Run the session with tools that cannot change the workspace: Pi's
   * read-only built-ins (`read`, `grep`, `find`, `ls`, see
   * `PI_READ_ONLY_TOOLS`) plus `ask_user` when asked for, and the shells
   * (`PI_SHELL_TOOLS`) when `tools` names them, which then run only commands
   * that read (`shellCommandIsReadOnly`, under PowerShell's rules too when the
   * configured shell is not a POSIX one) and refuse the rest; they run without
   * the user's `shellCommandPrefix`. `tools` may
   * narrow that set but not widen it, `approvalTools` must be empty, and
   * extensions stay off because their tools can write. Pi's `tools` allowlist
   * is the gate: an unlisted tool is never registered, so a forked transcript
   * that once declared `bash` cannot call it.
   */
  readOnly?: boolean;
  /**
   * Load the user's Pi extensions and bind them to ADE's UI bridge. Off by
   * default: extensions run arbitrary code, so ADE chat opts in explicitly and
   * the Pi CLI stays the unrestricted escape hatch.
   */
  extensions?: boolean;
  /** Expose ADE's `ask_user` tool so the model can ask a blocking question. */
  askUserTool?: boolean;
  /**
   * Built-in tools that must clear an ADE approval card before each call.
   * Empty means the `tools` allowlist is the only gate (the pre-approval
   * behaviour).
   */
  approvalTools?: string[];
  /**
   * Load Pi's MCP support (`createMcpExtension`, with `codemode` and
   * `tool_search` for the exposures that need them). Absent means no MCP: no
   * server connects and no MCP tool exists. Refused with `readOnly`.
   */
  mcp?: PiSdkMcpInit;
};

/** One MCP server ADE hands a Pi session, in the shape of a Pi `mcp.json` entry. */
export type PiSdkMcpServer =
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { url: string; headers?: Record<string, string> };

/**
 * ADE's MCP servers (the registry's, in `CallerMcpServers` form) as the
 * servers a Pi session registers. Empty values are left out.
 */
export function piSdkMcpServersFromCaller(servers: CallerMcpServers | null): Record<string, PiSdkMcpServer> {
  const out: Record<string, PiSdkMcpServer> = {};
  for (const [name, server] of Object.entries(servers ?? {})) {
    if (server.type === "stdio") {
      out[name] = {
        command: server.command,
        ...(server.args?.length ? { args: server.args } : {}),
        ...(server.env && Object.keys(server.env).length ? { env: server.env } : {}),
      };
    } else if (server.type === "http") {
      out[name] = {
        url: server.url,
        ...(server.headers && Object.keys(server.headers).length ? { headers: server.headers } : {}),
      };
    }
    // SSE never gets here: Pi has no SSE client, so the registry leaves it out
    // (`registryMcpSupport`) and an embedder's is refused at create (`callerMcpDeliveryProblem`).
  }
  return out;
}

export type PiSdkMcpInit = {
  /** Every MCP tool call clears the same approval card as a gated built-in first. */
  approval: boolean;
  /**
   * Load the servers in the user's Pi `mcp.json` (the agent directory's, and a
   * project's `.pi/mcp.json` only when the user trusted that folder in Pi).
   */
  userConfig: boolean;
  /**
   * Servers registered for this session (`pi.registerMcpServer`): the MCP
   * registry's, values included. They travel over this IPC only, never argv or
   * a file. A server of the same name in the user's `mcp.json` wins (Pi's rule).
   */
  servers?: Record<string, PiSdkMcpServer>;
};

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isPiSdkMcpServer(value: unknown): value is PiSdkMcpServer {
  if (!isRecord(value)) return false;
  if (nonEmptyString(value.command)) {
    return (value.args == null || (Array.isArray(value.args) && value.args.every((arg) => typeof arg === "string")))
      && (value.env == null || isStringRecord(value.env))
      && (value.cwd == null || typeof value.cwd === "string");
  }
  return nonEmptyString(value.url) && (value.headers == null || isStringRecord(value.headers));
}

function isPiSdkMcpInit(value: unknown): value is PiSdkMcpInit {
  if (!isRecord(value) || typeof value.approval !== "boolean" || typeof value.userConfig !== "boolean") return false;
  if (value.servers == null) return true;
  return isRecord(value.servers)
    && Object.entries(value.servers).every(([name, server]) => /^[A-Za-z0-9_-]+$/u.test(name) && isPiSdkMcpServer(server));
}

/**
 * Worker-IPC image reference. Prefer `path` — never put multi-megabyte
 * screenshot bytes on this object. The worker materializes `{ data, mimeType }`
 * for Pi locally. `data` remains for tests and tiny inline cases. Pi's prompt
 * API has no remote-URL image form, so `url` is rejected at the protocol gate.
 * Path images include `rootPath` so the worker re-opens through the attachment
 * sandbox.
 */
export type PiSdkImage =
  | { path: string; mimeType: string; rootPath: string }
  | { data: string; mimeType: string };

export type PiSdkPromptPayload = {
  prompt: string;
  images?: PiSdkImage[];
  /** Used only when prompt is sent while Pi is streaming. */
  streamingBehavior?: "steer" | "followUp";
};

export type PiSdkModelUpdate = {
  modelRef: PiSdkModelRef;
};

export type PiSdkThinkingUpdate = {
  /** Null resets this session to Pi's default level; Pi's own default is left alone. */
  thinkingLevel: string | null;
};

export type PiSdkCompactPayload = {
  customInstructions?: string | null;
};

/**
 * Interactive surfaces the worker can drive from inside the Pi SDK.
 *
 * Pi hands ADE three different callback-shaped APIs — `AuthInteraction` during
 * login, custom tool handlers, and an extension's UI context — that all need
 * the same thing: ask the human something and block until they answer. One
 * reverse-RPC channel serves all three so the desktop process has a single
 * place to render cards and a single place to fail them closed.
 */
export type PiSdkUiOrigin = "auth" | "tool" | "extension" | "approval";
/**
 * `manual_code` is Pi's paste-the-code-from-your-browser step. It is a text
 * field, but it is kept distinct so the card can say so — and because Pi races
 * it against its OAuth callback server and aborts it when the callback wins.
 */
export type PiSdkUiPromptKind = "text" | "secret" | "select" | "confirm" | "manual_code";

export type PiSdkUiOption = {
  value: string;
  label: string;
  description?: string | null;
};

export type PiSdkUiRequestPayload = {
  origin: PiSdkUiOrigin;
  kind: PiSdkUiPromptKind;
  /** Card heading. Falls back to a per-origin default in the desktop process. */
  title?: string | null;
  message: string;
  placeholder?: string | null;
  defaultValue?: string | null;
  options?: PiSdkUiOption[];
  /** Provider id, extension id, or tool name — shown so the user knows who is asking. */
  sourceId?: string | null;
  detail?: JsonValue;
  /**
   * Show the card as an approval: an extension dialog Pi marks as a
   * permission request (`blockedKind: "permission"`, Pi's default for
   * `confirm()`). Answered like a tool approval.
   */
  approval?: boolean;
};

export type PiSdkUiResponsePayload = {
  /** False when the user dismissed, the turn was aborted, or the card timed out. */
  ok: boolean;
  value?: string | null;
  error?: string | null;
};

export type PiSdkUiNoticePayload = {
  origin: PiSdkUiOrigin;
  level: "info" | "warn" | "error" | "progress";
  message: string;
  sourceId?: string | null;
  /**
   * Structured extras the desktop process renders specially — notably
   * `{ url }` for an OAuth URL and `{ userCode, verificationUri }` for a
   * device-code grant.
   */
  detail?: JsonValue;
};

export type PiSdkLoginPayload = {
  providerId: string;
  /** Provider-specific login method id (`oauth`, `api`, …). Omit for Pi's default. */
  method?: string | null;
};

/**
 * Copy one native Pi session's history into a new session file in the same
 * cwd, with Pi's own branching (`SessionManager.createBranchedSession`, what
 * Pi's `/fork` and `/clone` use). The source is read, never written, so it may
 * belong to a live session that is mid-turn in another worker.
 */
export type PiSdkForkPayload = {
  /** Absolute path of the source session file. */
  sessionFile?: string | null;
  /** Source Pi session id; checked against the file's header, or used to find it. */
  sessionId?: string | null;
  /**
   * Cut the copy at this entry (it becomes the new session's leaf). Omitted:
   * the last entry of the source's active branch at which no turn is in
   * flight, so a fork taken mid-turn leaves out the unfinished turn.
   */
  entryId?: string | null;
};

export type PiSdkForkResult = {
  sessionFile: string;
  sessionId: string;
  parentSessionFile: string;
  parentSessionId: string;
  /** The entry the copy ends at. */
  entryId: string;
  /** `requested` when the caller named `entryId`, else `last_settled`. */
  cut: "requested" | "last_settled";
  /** Entries copied (root to `entryId`, the header not counted). */
  entryCount: number;
  /** Entries of the source branch after the cut, such as an unfinished turn. */
  omittedEntryCount: number;
};

/**
 * One person's prompt on the live session's active branch (root to leaf), the
 * points `rewind` can go back to. Steering messages are user entries too.
 */
export type PiSdkRewindPoint = {
  entryId: string;
  /** When Pi recorded the entry, in ms; null when its timestamp does not parse. */
  at: number | null;
  /** The prompt's text as Pi recorded it (what DAEX sent). */
  text: string;
};

/**
 * Move the live session back to just before the user entry `entryId`, in
 * place, with Pi's own tree navigation (`AgentSession.navigateTree`, what
 * `/tree` does). Between turns only.
 */
export type PiSdkRewindPayload = {
  entryId: string;
};

export type PiSdkRewindResult = {
  /** False when a Pi extension cancelled the navigation; nothing moved. */
  rewound: boolean;
  /** The entry the conversation now ends at (null: before the first entry). */
  leafId: string | null;
};

export type PiSdkExtensionInfo = {
  id: string;
  name?: string | null;
  version?: string | null;
};

export type PiSdkWorkerRequest =
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "init"; requestId: string; payload: PiSdkWorkerInit }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "login"; requestId: string; payload: PiSdkLoginPayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "login_cancel"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "ui_response"; requestId: string; payload: PiSdkUiResponsePayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "send"; requestId: string; payload: PiSdkPromptPayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "steer"; requestId: string; payload: { prompt: string; images?: PiSdkImage[] } }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "follow_up"; requestId: string; payload: { prompt: string; images?: PiSdkImage[] } }
  /**
   * `clearQueue`: also drop the steers Pi still holds (`clearQueue()`). Pi
   * 1.7's `abort()` keeps them, and they would join the next prompt.
   */
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "abort"; requestId: string; payload?: { clearQueue?: boolean } }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "dispose"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "set_model"; requestId: string; payload: PiSdkModelUpdate }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "set_thinking"; requestId: string; payload: PiSdkThinkingUpdate }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "compact"; requestId: string; payload?: PiSdkCompactPayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "context_usage"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "models"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "auth"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "fork"; requestId: string; payload: PiSdkForkPayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "rewind_points"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "rewind"; requestId: string; payload: PiSdkRewindPayload };

export type PiSdkReady = {
  protocolVersion: typeof PI_SDK_PROTOCOL_VERSION;
  packageRoot: string;
  packageEntry: string;
  version: string | null;
  sessionFile: string | null;
  sessionId: string | null;
  currentModel: JsonValue | null;
  thinkingLevel: string | null;
  availableModels: JsonValue[];
  /** Non-secret billing provenance for the currently selected provider. */
  account?: PiSdkAccount;
  /** Extensions actually loaded into this session; empty when opted out. */
  extensions?: PiSdkExtensionInfo[];
  /** Why extensions could not be loaded, when the caller asked for them. */
  extensionsError?: string | null;
  /** Why Pi could not use the user's `models.json` (`ModelRuntime.getError()`), when it could not. */
  modelsError?: string | null;
  /** Tools withheld because this Pi build cannot supply a gateable definition. */
  ungateableTools?: string[];
  /** The tools Pi declares to the model (`getActiveToolNames()`); absent without a session. */
  activeTools?: string[];
};

export type PiSdkLifecycleName =
  | "worker_started"
  | "package_loaded"
  | "initializing"
  | "ready"
  | "prompt_started"
  | "prompt_finished"
  | "prompt_failed"
  | "aborted"
  /** A disposing worker is waiting for Pi to save credentials (an OAuth refresh in flight). */
  | "settling_credentials"
  | "disposed";

/**
 * Longest a disposing worker waits for Pi to save credentials already being
 * written. An OAuth refresh may have spent the old single-use refresh token,
 * so a worker killed before Pi saves the new one loses the sign-in.
 */
export const PI_SDK_CREDENTIAL_SETTLE_MS = 15_000;

export type PiSdkWorkerResponse =
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "response"; requestId: string; ok: true; result?: JsonValue }
  | {
      protocolVersion: typeof PI_SDK_PROTOCOL_VERSION;
      type: "response";
      requestId: string;
      ok: false;
      error: string;
      errorCode?: string;
      detail?: JsonValue;
    }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "ready"; ready: PiSdkReady }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "ui_request"; requestId: string; payload: PiSdkUiRequestPayload }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "ui_notice"; payload: PiSdkUiNoticePayload }
  /** The worker settled this request itself (extension timeout, abort, teardown). */
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "ui_cancel"; requestId: string }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "sdk_event"; event: JsonValue; requestId?: string }
  | {
      protocolVersion: typeof PI_SDK_PROTOCOL_VERSION;
      type: "lifecycle";
      event: PiSdkLifecycleName;
      requestId?: string;
      detail?: JsonValue;
    }
  | {
      protocolVersion: typeof PI_SDK_PROTOCOL_VERSION;
      type: "error";
      operation: string;
      error: string;
      requestId?: string;
      detail?: JsonValue;
    }
  | { protocolVersion: typeof PI_SDK_PROTOCOL_VERSION; type: "log"; level: "debug" | "info" | "warn" | "error"; message: string; detail?: JsonValue };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Keyed by type, so a new `AgentChatUsageAccountKind` must be added here. */
const PI_SDK_ACCOUNT_KINDS: Record<AgentChatUsageAccountKind, true> = {
  subscription: true,
  api_key: true,
  local: true,
  unknown: true,
};

export function isPiSdkAccount(value: unknown): value is PiSdkAccount {
  if (!isRecord(value) || typeof value.kind !== "string" || !Object.hasOwn(PI_SDK_ACCOUNT_KINDS, value.kind)) return false;
  if (!nonEmptyString(value.upstream)) return false;
  return value.accountId === undefined || nonEmptyString(value.accountId);
}

/**
 * A provider inside Pi whose saved sign-in its own server refused. Rides on a
 * failed request's `detail` as `signInRefused`, so the host can show that
 * provider's sign-in card instead of Pi's raw words.
 */
export type PiSdkSignInRefusal = { providerId: string; providerName: string };

// pi-ai (1.4 and 1.7): `OAuth refresh failed for <provider id>: <the provider's own error>`.
const PI_OAUTH_REFRESH_FAILURE = /\bOAuth refresh failed for ([A-Za-z0-9._-]+):\s*([^\n]*)/;
// What a token endpoint answers when the saved sign-in is dead (RFC 6749 §5.2,
// Kimi's "token refresh unauthorized", a revoked or reused refresh token).
const PI_OAUTH_REFUSED_WORDS = /\b(?:invalid_grant|invalid_token|invalid_client|unauthorized_client|access_denied|expired_token|token_expired|refresh_token_reused|unauthori[sz]ed|revoked)\b/i;
// The status a refusal comes with, in each provider's wording: xAI `(HTTP 400)`,
// Anthropic `status=400`, Kimi `(status 401)`, OpenAI `failed (400)`. A
// timeout, a 429, a 5xx or no network carries neither, so it stays Pi's error.
const PI_OAUTH_REFUSED_STATUS = /(?:\bHTTP|\bstatus)\s*[=:]?\s*40[013]\b|\(40[013]\)/i;

/**
 * The provider whose OAuth refresh its server refused, read from Pi's error
 * text, or null. A refresh that failed on the way (timeout, 5xx, 429, no
 * network) is not a refusal: signing in again would not fix it.
 */
export function piOAuthRefreshRefusal(text: string | null | undefined): { providerId: string } | null {
  const match = PI_OAUTH_REFRESH_FAILURE.exec(text ?? "");
  if (!match) return null;
  const cause = match[2] ?? "";
  return PI_OAUTH_REFUSED_WORDS.test(cause) || PI_OAUTH_REFUSED_STATUS.test(cause) ? { providerId: match[1]! } : null;
}

/** The refusal a failed worker request carried in its `detail`, or null. */
export function piSdkSignInRefusalFromDetail(detail: unknown): PiSdkSignInRefusal | null {
  const value = isRecord(detail) ? detail.signInRefused : null;
  if (!isRecord(value) || !nonEmptyString(value.providerId)) return null;
  return {
    providerId: value.providerId,
    providerName: nonEmptyString(value.providerName) ? value.providerName : value.providerId,
  };
}

function isPiSdkContextUsage(value: unknown): value is PiSdkContextUsage {
  return isRecord(value)
    && isFiniteNumber(value.tokens)
    && isFiniteNumber(value.contextWindow)
    && isFiniteNumber(value.percent);
}

/**
 * Pi's `getContextUsage()` answer as a sample, or null for "no sample": Pi
 * answers `{ tokens: null }` right after a compaction and `undefined` for a
 * model with no known window, and neither is an error.
 */
export function normalizePiSdkContextUsage(value: unknown): PiSdkContextUsage | null {
  return isPiSdkContextUsage(value)
    ? { tokens: value.tokens, contextWindow: value.contextWindow, percent: value.percent }
    : null;
}

function isModelRef(value: unknown): value is PiSdkModelRef {
  if (nonEmptyString(value)) return true;
  if (!isRecord(value) || !nonEmptyString(value.provider)) return false;
  return nonEmptyString(value.id) || nonEmptyString(value.modelId);
}

function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth >= 12) return false;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => isJsonValue(item, depth + 1));
}

const UI_ORIGINS: PiSdkUiOrigin[] = ["auth", "tool", "extension", "approval"];
const UI_PROMPT_KINDS: PiSdkUiPromptKind[] = ["text", "secret", "select", "confirm", "manual_code"];

function validateUiRequestPayload(payload: unknown): string | null {
  if (!isRecord(payload)) return "Pi SDK ui_request payload must be an object.";
  if (!UI_ORIGINS.includes(payload.origin as PiSdkUiOrigin)) return "Pi SDK ui_request origin is invalid.";
  if (!UI_PROMPT_KINDS.includes(payload.kind as PiSdkUiPromptKind)) return "Pi SDK ui_request kind is invalid.";
  if (typeof payload.message !== "string") return "Pi SDK ui_request message must be a string.";
  for (const key of ["title", "placeholder", "defaultValue", "sourceId"] as const) {
    if (payload[key] != null && typeof payload[key] !== "string") return `Pi SDK ui_request ${key} must be a string or null.`;
  }
  if (payload.options !== undefined) {
    if (!Array.isArray(payload.options)) return "Pi SDK ui_request options must be an array.";
    for (const option of payload.options) {
      if (!isRecord(option) || typeof option.value !== "string" || typeof option.label !== "string") {
        return "Pi SDK ui_request options must contain value and label strings.";
      }
      if (option.description != null && typeof option.description !== "string") {
        return "Pi SDK ui_request option description must be a string or null.";
      }
    }
  }
  if (payload.detail !== undefined && !isJsonValue(payload.detail)) return "Pi SDK ui_request detail must be JSON-safe.";
  if (payload.approval !== undefined && typeof payload.approval !== "boolean") return "Pi SDK ui_request approval must be a boolean.";
  return null;
}

/** Shared by the `ready` event and by every result that returns ready data. */
function validateReadyShape(ready: Record<string, unknown>, label: string): string | null {
  if (ready.protocolVersion !== PI_SDK_PROTOCOL_VERSION) return `Pi SDK ${label} has an invalid protocol version.`;
  if (!nonEmptyString(ready.packageRoot) || !nonEmptyString(ready.packageEntry)) return `Pi SDK ${label} is missing package paths.`;
  if (!("version" in ready) || (ready.version !== null && typeof ready.version !== "string")) return `Pi SDK ${label} version must be a string or null.`;
  if (!("sessionFile" in ready) || (ready.sessionFile !== null && typeof ready.sessionFile !== "string")) return `Pi SDK ${label} sessionFile must be a string or null.`;
  if (!("sessionId" in ready) || (ready.sessionId !== null && typeof ready.sessionId !== "string")) return `Pi SDK ${label} sessionId must be a string or null.`;
  if (!("currentModel" in ready) || (ready.currentModel !== null && !isJsonValue(ready.currentModel))) return `Pi SDK ${label} currentModel must be JSON-safe.`;
  if (!("thinkingLevel" in ready) || (ready.thinkingLevel !== null && typeof ready.thinkingLevel !== "string")) return `Pi SDK ${label} thinkingLevel must be a string or null.`;
  if (!Array.isArray(ready.availableModels) || !ready.availableModels.every((model) => isJsonValue(model))) return `Pi SDK ${label} availableModels must be JSON-safe.`;
  if (ready.account !== undefined && !isPiSdkAccount(ready.account)) return `Pi SDK ${label} account is invalid.`;
  if (ready.extensions !== undefined && !isExtensionInfoList(ready.extensions)) return `Pi SDK ${label} extensions must be a list of {id}.`;
  if (ready.extensionsError !== undefined && ready.extensionsError !== null && typeof ready.extensionsError !== "string") {
    return `Pi SDK ${label} extensionsError must be a string or null.`;
  }
  if (ready.modelsError !== undefined && ready.modelsError !== null && typeof ready.modelsError !== "string") {
    return `Pi SDK ${label} modelsError must be a string or null.`;
  }
  if (ready.ungateableTools !== undefined
    && (!Array.isArray(ready.ungateableTools) || !ready.ungateableTools.every((tool) => nonEmptyString(tool)))) {
    return `Pi SDK ${label} ungateableTools must be an array of non-empty strings.`;
  }
  if (ready.activeTools !== undefined
    && (!Array.isArray(ready.activeTools) || !ready.activeTools.every((tool) => nonEmptyString(tool)))) {
    return `Pi SDK ${label} activeTools must be an array of non-empty strings.`;
  }
  return null;
}

function isExtensionInfoList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item)
    && nonEmptyString(item.id)
    && (item.name == null || typeof item.name === "string")
    && (item.version == null || typeof item.version === "string"));
}

function isPackageLocation(value: Record<string, unknown>): boolean {
  const paths = [value.packageDir, value.packageRoot, value.packageEntry].filter((item) => item !== undefined && item !== null);
  return paths.length > 0 && paths.every((item) => typeof item === "string" && item.trim().length > 0);
}

function isSessionTarget(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.sessionFile != null && typeof value.sessionFile !== "string") return false;
  if (value.sessionId != null && typeof value.sessionId !== "string") return false;
  return value.resume == null || typeof value.resume === "boolean" || (isRecord(value.resume)
    && (value.resume.sessionFile == null || typeof value.resume.sessionFile === "string")
    && (value.resume.sessionId == null || typeof value.resume.sessionId === "string"));
}

function isPiSdkImage(image: unknown): boolean {
  if (!isRecord(image)) return false;
  if (typeof image.url === "string" && image.url.trim()) return false;
  const data = typeof image.data === "string" ? image.data.trim() : "";
  const filePath = typeof image.path === "string" ? image.path.trim() : "";
  const mimeType = typeof image.mimeType === "string" ? image.mimeType.trim() : "";
  const rootPath = typeof image.rootPath === "string" ? image.rootPath.trim() : "";
  if (data) return !filePath && mimeType.length > 0;
  if (filePath) return mimeType.length > 0 && rootPath.length > 0;
  return false;
}

/** Returns a human-readable validation failure without throwing. */
export function validatePiSdkWorkerRequest(raw: unknown): string | null {
  if (!isRecord(raw)) return "Pi SDK worker message must be an object.";
  if (raw.protocolVersion !== PI_SDK_PROTOCOL_VERSION) return `Unsupported Pi SDK protocol version: ${String(raw.protocolVersion)}.`;
  if (!nonEmptyString(raw.requestId)) return "Pi SDK worker message is missing requestId.";
  if (!nonEmptyString(raw.type)) return "Pi SDK worker message is missing type.";

  const type = raw.type;
  const payload = raw.payload;
  if (type === "init") {
    if (!isRecord(payload)) return "Pi SDK init payload must be an object.";
    if (!isPackageLocation(payload)) return "Pi SDK init requires packageRoot/packageDir or packageEntry.";
    if (!nonEmptyString(payload.cwd)) return "Pi SDK init requires an absolute cwd.";
    if (!nonEmptyString(payload.agentDir)) return "Pi SDK init requires an absolute agentDir.";
    if (payload.sessionRoot != null && typeof payload.sessionRoot !== "string") return "Pi SDK sessionRoot must be a string or null.";
    if (payload.sessionStorageDir != null && typeof payload.sessionStorageDir !== "string") return "Pi SDK sessionStorageDir must be a string or null.";
    if (payload.modelRef != null && !isModelRef(payload.modelRef)) return "Pi SDK modelRef must be a model string or {provider,id}.";
    if (payload.thinkingLevel != null && !nonEmptyString(payload.thinkingLevel)) return "Pi SDK thinkingLevel cannot be empty.";
    if (payload.tools != null && (!Array.isArray(payload.tools)
      || payload.tools.some((tool) => !nonEmptyString(tool)))) {
      return "Pi SDK tools must be an array of non-empty strings.";
    }
    if (payload.noTools != null && payload.noTools !== "all" && payload.noTools !== "builtin") {
      return "Pi SDK noTools must be all or builtin.";
    }
    if (payload.skillsEnv != null && (!isRecord(payload.skillsEnv)
      || Object.entries(payload.skillsEnv).some(([key, value]) => !nonEmptyString(key) || typeof value !== "string"))) {
      return "Pi SDK skillsEnv must be a string-to-string object.";
    }
    if (payload.inventoryOnly != null && typeof payload.inventoryOnly !== "boolean") {
      return "Pi SDK inventoryOnly must be a boolean.";
    }
    if (payload.extensions != null && typeof payload.extensions !== "boolean") {
      return "Pi SDK extensions must be a boolean.";
    }
    if (payload.askUserTool != null && typeof payload.askUserTool !== "boolean") {
      return "Pi SDK askUserTool must be a boolean.";
    }
    if (payload.readOnly != null && typeof payload.readOnly !== "boolean") {
      return "Pi SDK readOnly must be a boolean.";
    }
    if (payload.approvalTools != null && (!Array.isArray(payload.approvalTools)
      || payload.approvalTools.some((tool) => !nonEmptyString(tool)))) {
      return "Pi SDK approvalTools must be an array of non-empty strings.";
    }
    if (payload.session != null && !isSessionTarget(payload.session)) return "Pi SDK session target is invalid.";
    if (payload.mcp != null && !isPiSdkMcpInit(payload.mcp)) {
      return "Pi SDK mcp must be {approval, userConfig, servers?} with valid server names and stdio or HTTP servers.";
    }
    return null;
  }
  if (["send", "steer", "follow_up"].includes(type)) {
    if (!isRecord(payload) || !nonEmptyString(payload.prompt)) return `Pi SDK ${type} requires a non-empty prompt.`;
    if (payload.images != null && (!Array.isArray(payload.images)
      || payload.images.some((image) => !isPiSdkImage(image)))) {
      return "Pi SDK send images must each contain a path or data with mimeType.";
    }
    if (type === "send" && payload.streamingBehavior != null
      && payload.streamingBehavior !== "steer" && payload.streamingBehavior !== "followUp") {
      return "Pi SDK send streamingBehavior must be steer or followUp.";
    }
  } else if (type === "set_model") {
    if (!isRecord(payload) || !isModelRef(payload.modelRef)) return "Pi SDK set_model requires a valid modelRef.";
  } else if (type === "set_thinking") {
    if (!isRecord(payload) || !("thinkingLevel" in payload)
      || (payload.thinkingLevel !== null && !nonEmptyString(payload.thinkingLevel))) {
      return "Pi SDK set_thinking requires a thinkingLevel, or null for Pi's default.";
    }
  } else if (type === "login") {
    if (!isRecord(payload) || !nonEmptyString(payload.providerId)) return "Pi SDK login requires a providerId.";
    if (payload.method != null && !nonEmptyString(payload.method)) return "Pi SDK login method cannot be empty.";
  } else if (type === "ui_response") {
    if (!isRecord(payload) || typeof payload.ok !== "boolean") return "Pi SDK ui_response requires ok.";
    if (payload.value != null && typeof payload.value !== "string") return "Pi SDK ui_response value must be a string or null.";
    if (payload.error != null && typeof payload.error !== "string") return "Pi SDK ui_response error must be a string or null.";
  } else if (type === "fork") {
    if (!isRecord(payload)) return "Pi SDK fork payload must be an object.";
    for (const key of ["sessionFile", "sessionId", "entryId"] as const) {
      if (payload[key] != null && !nonEmptyString(payload[key])) return `Pi SDK fork ${key} must be a non-empty string or null.`;
    }
    if (payload.sessionFile == null && payload.sessionId == null) return "Pi SDK fork requires a sessionFile or sessionId.";
  } else if (type === "rewind") {
    if (!isRecord(payload) || !nonEmptyString(payload.entryId)) return "Pi SDK rewind requires an entryId.";
  } else if (type === "compact" && payload != null && (!isRecord(payload)
    || (payload.customInstructions != null && typeof payload.customInstructions !== "string"))) {
    return "Pi SDK compact payload is invalid.";
  } else if (type === "abort" && payload != null && (!isRecord(payload)
    || (payload.clearQueue != null && typeof payload.clearQueue !== "boolean"))) {
    return "Pi SDK abort payload is invalid.";
  } else if (!["init", "abort", "dispose", "models", "auth", "compact", "context_usage", "login", "login_cancel", "ui_response", "rewind_points"].includes(type)) {
    return `Unsupported Pi SDK worker request: ${String(type)}.`;
  }
  return null;
}

/** Narrow a validated IPC message without importing any Pi types. */
export function parsePiSdkWorkerRequest(raw: unknown): PiSdkWorkerRequest | null {
  return validatePiSdkWorkerRequest(raw) === null ? raw as PiSdkWorkerRequest : null;
}

/** Returns a human-readable validation failure for an untrusted worker response. */
export function validatePiSdkWorkerResponse(raw: unknown): string | null {
  if (!isRecord(raw)) return "Pi SDK worker response must be an object.";
  if (raw.protocolVersion !== PI_SDK_PROTOCOL_VERSION) return `Unsupported Pi SDK protocol version: ${String(raw.protocolVersion)}.`;
  if (!nonEmptyString(raw.type)) return "Pi SDK worker response is missing type.";

  if (raw.type === "response") {
    if (!nonEmptyString(raw.requestId)) return "Pi SDK response is missing requestId.";
    if (typeof raw.ok !== "boolean") return "Pi SDK response is missing ok.";
    if (raw.ok) {
      if (raw.result !== undefined && !isJsonValue(raw.result)) return "Pi SDK response result must be JSON-safe.";
    } else {
      if (!nonEmptyString(raw.error)) return "Pi SDK error response is missing error.";
      if (raw.errorCode !== undefined && !nonEmptyString(raw.errorCode)) return "Pi SDK errorCode must be a non-empty string.";
      if (raw.detail !== undefined && !isJsonValue(raw.detail)) return "Pi SDK response detail must be JSON-safe.";
    }
    return null;
  }

  if (raw.type === "ready") {
    if (!isRecord(raw.ready)) return "Pi SDK ready response is missing ready data.";
    return validateReadyShape(raw.ready, "ready");
  }

  if (raw.type === "ui_request") {
    if (!nonEmptyString(raw.requestId)) return "Pi SDK ui_request is missing requestId.";
    return validateUiRequestPayload(raw.payload);
  }

  if (raw.type === "ui_cancel") {
    return nonEmptyString(raw.requestId) ? null : "Pi SDK ui_cancel is missing requestId.";
  }

  if (raw.type === "ui_notice") {
    const payload = raw.payload;
    if (!isRecord(payload)) return "Pi SDK ui_notice payload must be an object.";
    if (!UI_ORIGINS.includes(payload.origin as PiSdkUiOrigin)) return "Pi SDK ui_notice origin is invalid.";
    if (!["info", "warn", "error", "progress"].includes(payload.level as string)) return "Pi SDK ui_notice level is invalid.";
    if (typeof payload.message !== "string") return "Pi SDK ui_notice message must be a string.";
    if (payload.sourceId != null && typeof payload.sourceId !== "string") return "Pi SDK ui_notice sourceId must be a string or null.";
    if (payload.detail !== undefined && !isJsonValue(payload.detail)) return "Pi SDK ui_notice detail must be JSON-safe.";
    return null;
  }

  if (raw.type === "sdk_event") {
    return isJsonValue(raw.event) ? null : "Pi SDK event must be JSON-safe.";
  }

  if (raw.type === "lifecycle") {
    const lifecycleNames: PiSdkLifecycleName[] = [
      "worker_started",
      "package_loaded",
      "initializing",
      "ready",
      "prompt_started",
      "prompt_finished",
      "prompt_failed",
      "aborted",
      "settling_credentials",
      "disposed",
    ];
    if (!lifecycleNames.includes(raw.event as PiSdkLifecycleName)) return "Pi SDK lifecycle event is invalid.";
    if (raw.requestId !== undefined && !nonEmptyString(raw.requestId)) return "Pi SDK lifecycle requestId must be a non-empty string.";
    if (raw.detail !== undefined && !isJsonValue(raw.detail)) return "Pi SDK lifecycle detail must be JSON-safe.";
    return null;
  }

  if (raw.type === "error") {
    if (!nonEmptyString(raw.operation) || !nonEmptyString(raw.error)) return "Pi SDK error event is missing operation or error.";
    if (raw.requestId !== undefined && !nonEmptyString(raw.requestId)) return "Pi SDK error requestId must be a non-empty string.";
    if (raw.detail !== undefined && !isJsonValue(raw.detail)) return "Pi SDK error detail must be JSON-safe.";
    return null;
  }

  if (raw.type === "log") {
    if (raw.level !== "debug" && raw.level !== "info" && raw.level !== "warn" && raw.level !== "error") return "Pi SDK log level is invalid.";
    if (typeof raw.message !== "string") return "Pi SDK log message must be a string.";
    if (raw.detail !== undefined && !isJsonValue(raw.detail)) return "Pi SDK log detail must be JSON-safe.";
    return null;
  }

  return `Unsupported Pi SDK worker response: ${String(raw.type)}.`;
}

/** Validate the success payload for the request that produced it. */
export function validatePiSdkWorkerResult(
  type: PiSdkWorkerRequest["type"],
  result: unknown,
): string | null {
  if (type === "init" || type === "set_model" || type === "set_thinking") {
    if (!isRecord(result)) return `Pi SDK ${type} result must contain ready session data.`;
    return validateReadyShape(result, `${type} result`);
  }
  if (type === "login") {
    if (!isRecord(result)) return "Pi SDK login result must be an object.";
    if (typeof result.ok !== "boolean") return "Pi SDK login result must report ok.";
    if (result.providerId !== undefined && !nonEmptyString(result.providerId)) return "Pi SDK login result providerId must be a non-empty string.";
    return null;
  }
  if (type === "models") {
    return Array.isArray(result) && result.every((model) => isJsonValue(model))
      ? null
      : "Pi SDK models result must be a JSON-safe array.";
  }
  if (type === "auth") {
    return Array.isArray(result) && result.every((provider) => isJsonValue(provider))
      ? null
      : "Pi SDK auth result must be a JSON-safe array.";
  }
  if (type === "fork") {
    if (!isRecord(result)) return "Pi SDK fork result must be an object.";
    for (const key of ["sessionFile", "sessionId", "parentSessionFile", "parentSessionId", "entryId"] as const) {
      if (!nonEmptyString(result[key])) return `Pi SDK fork result ${key} must be a non-empty string.`;
    }
    if (result.cut !== "requested" && result.cut !== "last_settled") return "Pi SDK fork result cut is invalid.";
    if (!isFiniteNumber(result.entryCount) || !isFiniteNumber(result.omittedEntryCount)) {
      return "Pi SDK fork result must count its entries.";
    }
    return null;
  }
  if (type === "rewind_points") {
    const valid = Array.isArray(result) && result.every((entry) => isRecord(entry)
      && nonEmptyString(entry.entryId)
      && (entry.at === null || isFiniteNumber(entry.at))
      && typeof entry.text === "string");
    return valid ? null : "Pi SDK rewind_points result must list entryId, at and text.";
  }
  if (type === "rewind") {
    return isRecord(result) && typeof result.rewound === "boolean" && (result.leafId === null || nonEmptyString(result.leafId))
      ? null
      : "Pi SDK rewind result must report rewound and leafId.";
  }
  if (type === "context_usage") {
    // null is "no sample": Pi has no reading right after a compaction, or for
    // a model with no known window.
    return result === null || isPiSdkContextUsage(result)
      ? null
      : "Pi SDK context_usage result must be null or contain numeric tokens, contextWindow, and percent.";
  }
  if (result !== undefined && !isJsonValue(result)) return `Pi SDK ${type} result must be JSON-safe.`;
  return null;
}

/** Narrow a validated child-process response without importing any Pi types. */
export function parsePiSdkWorkerResponse(raw: unknown): PiSdkWorkerResponse | null {
  return validatePiSdkWorkerResponse(raw) === null ? raw as PiSdkWorkerResponse : null;
}

/** Convert SDK values to a bounded JSON-safe value before crossing IPC. */
export function toPiSdkJson(value: unknown, depth = 0, seen = new WeakSet<object>()): JsonValue {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "function" || typeof value === "symbol") return null;
  if (depth >= 8) return "[truncated]";
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack ? { stack: value.stack } : {}),
    };
  }
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => toPiSdkJson(item, depth + 1, seen));
  const output: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) output[key] = toPiSdkJson(item, depth + 1, seen);
  }
  return output;
}

/**
 * The thinking levels Pi offers for one model, by Pi's own rule
 * (`getSupportedThinkingLevels` in @earendil-works/pi-ai): a model without
 * `reasoning` has only "off"; a reasoning model has "off" through "high" unless
 * its `thinkingLevelMap` marks a level null, plus "xhigh" and "max" only where
 * the map names them.
 */
export function piSupportedThinkingLevels(model: unknown): string[] {
  if (!isRecord(model) || !model.reasoning) return ["off"];
  const map = isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap : {};
  return PI_THINKING_LEVELS.filter((level) => {
    const mapped = map[level];
    if (mapped === null) return false;
    return level === "xhigh" || level === "max" ? mapped !== undefined : true;
  });
}

export function normalizePiSdkModelRef(ref: PiSdkModelRef): { provider: string; id: string } {
  if (typeof ref === "string") {
    const trimmed = ref.trim();
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || slash === trimmed.length - 1) {
      throw new Error(`Invalid Pi model "${trimmed}". Use provider/model-id.`);
    }
    return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
  }
  const provider = typeof ref.provider === "string" ? ref.provider.trim() : "";
  const idValue = typeof ref.id === "string" && ref.id.trim() ? ref.id : ref.modelId;
  const id = typeof idValue === "string" ? idValue.trim() : "";
  if (!provider || !id) throw new Error("Invalid Pi model. Both provider and model id are required.");
  return { provider, id };
}
