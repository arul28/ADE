/**
 * Every type `@daex-dev/sdk/connect` shares between the server entry point and
 * `connect/browser`. Types only: the browser bundle imports this with
 * `import type`, which leaves no runtime import behind.
 */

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
  /** The sign-in existed and stopped working (or cannot be read); show "Sign in again". */
  needsSignIn?: boolean;
};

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
   * `text`, `input`, `include`, `store`, …), merged over what this module
   * builds, so they win. Only `stream` stays true (replies are read as a
   * stream). OpenAI refuses what plan usage does not support.
   */
  codex?: Record<string, unknown>;
  cursor?: {
    /** Model parameters (`{ id: "fast", value: "true" }`, `context`, …); they win over the defaults. */
    params?: Array<{ id: string; value: string }>;
    /**
     * Any `Agent.create` options (`systemPrompt`, `tools`, `disallowedTools`,
     * `mcpServers`, `mode`, `local`, …), merged over this module's, so they win.
     */
    agent?: Record<string, unknown>;
    /** Any `agent.send` options (`mode`, `mcpServers`, `local`, …). */
    send?: Record<string, unknown>;
  };
  signal?: AbortSignal;
};

/**
 * What `createConnectHandler` takes from a browser by default. The rest of
 * `ConnectRequest` stays server-side: raw `codex` fields could replace the
 * app's instructions and tools, and Cursor `agent` / `send` options can start
 * MCP servers (processes) on the server. `prepareRequest` can still add them.
 */
export type ConnectBrowserRequest = Omit<ConnectRequest, "codex" | "cursor" | "signal"> & {
  cursor?: Pick<NonNullable<ConnectRequest["cursor"]>, "params">;
  signal?: AbortSignal;
};

export type ConnectDoneEvent = {
  type: "done";
  text: string;
  model?: string;
  /** Token usage as the provider reported it. */
  usage?: unknown;
  /** The provider's final response object (Codex `response`, Cursor run result). */
  response?: unknown;
};

export type ConnectEvent =
  | { type: "text"; delta: string }
  | { type: "raw"; provider: ConnectProviderId; event: unknown }
  | ConnectDoneEvent;

export type ConnectModel = {
  id: string;
  name: string;
  /** The provider's own catalog row: effort levels, parameters, variants. */
  raw?: unknown;
};
