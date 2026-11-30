/**
 * The providers `@daex-dev/sdk/connect` can sign a user in to, and the shape of
 * the credential each one leaves behind. This table is the one place a new
 * provider is added: the handler, the vault and the browser client all read it.
 */

import { ConnectError } from "./errors.js";

export type ConnectProviderId = "codex" | "cursor";

export type ConnectProviderInfo = {
  id: ConnectProviderId;
  /** What a sign-in button calls the provider. */
  name: string;
  buttonLabel: string;
  /**
   * How the sign-in reaches the user:
   * - `oauth-loopback`: the browser returns to `http://127.0.0.1:<port>/…`.
   *   On a device, `signInWithCodexOnThisDevice` listens there. From a web
   *   page, the user pastes the address the browser ended on.
   * - `browser-poll`: the user opens a link; the server waits until they finish.
   */
  signIn: "oauth-loopback" | "browser-poll";
  /** What the credential spends. */
  billing: string;
  /** Where the user manages the plan or its usage. */
  manageUrl: string;
  /** How long a sign-in lasts without the user. */
  lifetime: string;
};

export const CONNECT_PROVIDERS: readonly ConnectProviderInfo[] = [
  {
    id: "codex",
    name: "ChatGPT",
    buttonLabel: "Sign in with ChatGPT",
    signIn: "oauth-loopback",
    billing: "The user's ChatGPT Plus or Pro plan",
    manageUrl: "https://chatgpt.com/settings/usage",
    lifetime: "Renews itself; ends after 30 days without use",
  },
  {
    id: "cursor",
    name: "Cursor",
    buttonLabel: "Sign in with Cursor",
    signIn: "browser-poll",
    billing: "The user's Cursor plan",
    manageUrl: "https://cursor.com/dashboard",
    lifetime: "90 days, then sign in again",
  },
];

export function isConnectProviderId(value: unknown): value is ConnectProviderId {
  return value === "codex" || value === "cursor";
}

export function connectProvider(id: ConnectProviderId): ConnectProviderInfo {
  const found = CONNECT_PROVIDERS.find((provider) => provider.id === id);
  if (!found) throw new ConnectError("invalid_request", `Unknown provider: ${String(id)}`);
  return found;
}

/** A ChatGPT sign-in made through Sign in with ChatGPT (plan usage). */
export type CodexCredential = {
  version: 1;
  provider: "codex";
  /** The client ID OpenAI issued for this user's registration (`oaiapp_…`). */
  clientId: string;
  /** The stable host ID this registration was made under (`urn:uuid:…`). */
  hostId: string;
  /** The OpenAI account (`sub` of the ID token). */
  accountId: string;
  email?: string;
  idToken: string;
  accessToken: string;
  refreshToken: string;
  scopes: string[];
  /** Epoch ms the access token expires. */
  expiresAt: number;
  /** Epoch ms of the token response this record came from. */
  savedAt: number;
  /** False when the user signed in but did not allow plan usage. */
  planUsage: boolean;
  /** Set when a refresh was refused for good: sign in again (the client ID stays). */
  signedOut?: true;
};

/** A Cursor sign-in: the user API key Cursor minted for this app. */
export type CursorCredential = {
  version: 1;
  provider: "cursor";
  apiKey: string;
  email?: string;
  /** Epoch ms the key expires. */
  expiresAt: number;
  savedAt: number;
  signedOut?: true;
};

export type ConnectCredential = CodexCredential | CursorCredential;

/** What an app may show about a sign-in. Never contains a secret. */
export type ConnectSignInStatus = {
  provider: ConnectProviderId;
  signedIn: boolean;
  email?: string;
  expiresAt?: number;
  /** Codex only: whether the user allowed plan usage. */
  planUsage?: boolean;
  /** The sign-in existed and stopped working; show "Sign in again". */
  needsSignIn?: boolean;
};

function str(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Validate a credential that crossed a boundary (storage, an upload). */
export function parseConnectCredential(value: unknown): ConnectCredential {
  const fail = (): never => {
    throw new ConnectError("invalid_credential", "The credential is malformed.");
  };
  if (typeof value !== "object" || value === null) return fail();
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return fail();
  const signedOut = record.signedOut === true;
  if (record.provider === "codex") {
    if (!str(record.clientId) || !str(record.hostId) || !str(record.accountId)) return fail();
    if (!signedOut && (!str(record.accessToken) || !str(record.refreshToken))) return fail();
    if (typeof record.expiresAt !== "number" || typeof record.savedAt !== "number") return fail();
    if (!Array.isArray(record.scopes) || !record.scopes.every((scope) => typeof scope === "string")) return fail();
    return {
      version: 1,
      provider: "codex",
      clientId: record.clientId as string,
      hostId: record.hostId as string,
      accountId: record.accountId as string,
      ...(str(record.email) ? { email: record.email } : {}),
      idToken: typeof record.idToken === "string" ? record.idToken : "",
      accessToken: typeof record.accessToken === "string" ? record.accessToken : "",
      refreshToken: typeof record.refreshToken === "string" ? record.refreshToken : "",
      scopes: record.scopes as string[],
      expiresAt: record.expiresAt,
      savedAt: record.savedAt,
      planUsage: record.planUsage === true,
      ...(signedOut ? { signedOut: true as const } : {}),
    };
  }
  if (record.provider === "cursor") {
    if (!signedOut && !str(record.apiKey)) return fail();
    if (typeof record.expiresAt !== "number" || typeof record.savedAt !== "number") return fail();
    return {
      version: 1,
      provider: "cursor",
      apiKey: typeof record.apiKey === "string" ? record.apiKey : "",
      ...(str(record.email) ? { email: record.email } : {}),
      expiresAt: record.expiresAt,
      savedAt: record.savedAt,
      ...(signedOut ? { signedOut: true as const } : {}),
    };
  }
  return fail();
}

export function signInStatus(credential: ConnectCredential | null, provider: ConnectProviderId, now = Date.now()): ConnectSignInStatus {
  if (!credential) return { provider, signedIn: false };
  const email = credential.email ? { email: credential.email } : {};
  if (credential.provider === "codex") {
    if (credential.signedOut) return { provider, signedIn: false, needsSignIn: true, ...email };
    return { provider, signedIn: true, planUsage: credential.planUsage, ...email };
  }
  if (credential.signedOut || credential.expiresAt <= now) {
    return { provider, signedIn: false, needsSignIn: true, ...email };
  }
  return { provider, signedIn: true, expiresAt: credential.expiresAt, ...email };
}

/** One message of a conversation sent to `respond`. */
export type ConnectMessage = { role: "user" | "assistant"; content: string };

/** Ask for structured output. Codex enforces it natively; Cursor gets it as an instruction. */
export type ConnectResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | { type: "json_schema"; name: string; schema: Record<string, unknown>; strict?: boolean; description?: string };

export type ConnectRequest = {
  provider: ConnectProviderId;
  /** A model ID from `models()`. Omitted: ChatGPT's first listed model, Cursor's "Auto". */
  model?: string;
  /** System guidance for the model. */
  instructions?: string;
  /** The conversation so far, oldest first; the last message is the user's. */
  messages?: ConnectMessage[];
  /** Shorthand for a single user message. */
  prompt?: string;
  /**
   * Reasoning effort, passed as given ("low", "medium", "high", "xhigh", …).
   * Codex: `reasoning.effort`. Cursor: the model's effort parameter, when it has one.
   */
  effort?: string;
  responseFormat?: ConnectResponseFormat;
  /** Also yield every provider event untouched as `{ type: "raw" }`. */
  rawEvents?: boolean;
  /**
   * Codex: any OpenAI Responses API fields (`tools`, `tool_choice`, `reasoning`,
   * `text`, `input`, `include`, `parallel_tool_calls`, …), merged over what this
   * module builds, so they win. Only `stream` stays true (replies are read as a
   * stream). OpenAI refuses what plan usage does not support.
   */
  codex?: Record<string, unknown>;
  cursor?: {
    /** Model parameters (`{ id: "fast", value: "true" }`, `context`, …); they win over the defaults. */
    params?: Array<{ id: string; value: string }>;
    /**
     * Any `Agent.create` options (`systemPrompt`, `tools`, `disallowedTools`,
     * `mcpServers`, `mode`, `local`, …), merged over this module's, so they win.
     * Server code only: `createConnectHandler` never takes this from a browser
     * unless its `prepareRequest` passes it on.
     */
    agent?: Record<string, unknown>;
    /** Any `agent.send` options. */
    send?: Record<string, unknown>;
  };
  signal?: AbortSignal;
};

export type ConnectEvent =
  | { type: "text"; delta: string }
  | { type: "raw"; provider: ConnectProviderId; event: unknown }
  | {
      type: "done";
      text: string;
      model?: string;
      /** Token usage as the provider reported it. */
      usage?: unknown;
      /** The provider's final response object (Codex `response`, Cursor run result). */
      response?: unknown;
    };

export type ConnectModel = {
  id: string;
  name: string;
  /** The provider's own catalog row: effort levels, parameters, variants. */
  raw?: unknown;
};

export function requestMessages(request: ConnectRequest): ConnectMessage[] {
  const messages = request.messages ? [...request.messages] : [];
  if (typeof request.prompt === "string" && request.prompt.length > 0) {
    messages.push({ role: "user", content: request.prompt });
  }
  if (messages.length === 0) {
    throw new ConnectError("invalid_request", "Pass `prompt` or at least one message.");
  }
  for (const message of messages) {
    if ((message.role !== "user" && message.role !== "assistant") || typeof message.content !== "string") {
      throw new ConnectError("invalid_request", "Each message needs role \"user\" or \"assistant\" and string content.");
    }
  }
  return messages;
}
