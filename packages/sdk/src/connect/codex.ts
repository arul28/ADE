/**
 * ChatGPT plan usage through OpenAI's Sign in with ChatGPT ("token sharing").
 *
 * Protocol: https://developers.openai.com/siwc/token-sharing-open-source
 * - Authorization Code + PKCE (S256), public client, no secret. The first sign-in
 *   registers with `client_id=dynamic_agent_client`; the callback returns the
 *   issued client ID (`oaiapp_…`), which every later call uses.
 * - The redirect is a loopback URL on `127.0.0.1` (never `localhost`). The port
 *   may change between sign-ins; scheme, host and path may not.
 * - Access tokens last 1 hour; refresh tokens last 30 days and rotate on every
 *   refresh, so exactly one holder may refresh a sign-in (the vault serializes it).
 * - Inference is `POST /v1/responses` only, with `store: false` and `stream: true`;
 *   a stream that ends without `response.completed` failed.
 *
 * Every function here takes and returns plain values, so a server can keep a
 * pending sign-in between "start" and "complete" in any store it likes.
 */

import { ConnectError } from "./errors.js";
import {
  requestMessages,
  type CodexCredential,
  type ConnectEvent,
  type ConnectModel,
  type ConnectRequest,
} from "./providers.js";
import { base64UrlEncode, decodeJwtPayload, randomToken, sha256 } from "./webCrypto.js";

const AUTH_ISSUER = "https://auth.openai.com";
const AUTHORIZE_URL = `${AUTH_ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${AUTH_ISSUER}/api/accounts/oauth/token`;
const OPENID_CONFIGURATION_URL = `${AUTH_ISSUER}/.well-known/openid-configuration`;
const API_BASE = "https://api.openai.com/v1";
const RESOURCE = API_BASE;
const REGISTRATION_CLIENT_ID = "dynamic_agent_client";
const PLAN_USAGE_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_USAGE_SCOPE}`;
const USAGE_URL = "https://chatgpt.com/settings/usage";

export const CODEX_DEFAULT_REDIRECT_URI = "http://127.0.0.1:1455/auth/callback";
/** A pending sign-in older than this is refused. */
export const CODEX_SIGN_IN_TTL_MS = 10 * 60 * 1000;

type FetchLike = typeof fetch;

export type CodexCallOptions = { fetch?: FetchLike; signal?: AbortSignal };

/** Everything needed to finish a sign-in. Secret: keep it server-side or on the device. */
export type CodexPendingSignIn = {
  provider: "codex";
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
  hostId: string;
  /** Set on a returning sign-in: the client ID issued at registration. */
  clientId?: string;
  createdAt: number;
};

export type StartCodexSignInOptions = {
  /** Shown to the user on OpenAI's consent screen. */
  appName: string;
  /**
   * A stable ID for the host that will hold this sign-in (`newCodexHostId()`).
   * Keep one per server (or per device) and reuse it for every user.
   */
  hostId: string;
  /** `http://127.0.0.1:<port>/auth/callback`. Defaults to port 1455. */
  redirectUri?: string;
  /** A returning user: reuse their issued client ID (from a signed-out credential). */
  reauth?: { clientId: string; idTokenHint?: string; loginHint?: string };
  now?: number;
};

/** A new stable host ID, `urn:uuid:<uuid>`. Generate once per host and store it. */
export function newCodexHostId(): string {
  return `urn:uuid:${globalThis.crypto.randomUUID()}`;
}

function assertLoopbackRedirect(redirectUri: string): void {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new ConnectError("invalid_request", "redirectUri is not a URL.", { provider: "codex" });
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/auth/callback" || !url.port) {
    throw new ConnectError(
      "invalid_request",
      "redirectUri must be http://127.0.0.1:<port>/auth/callback.",
      { provider: "codex" },
    );
  }
}

/** Build the URL to open in the user's browser, and the state to finish with. */
export async function startCodexSignIn(options: StartCodexSignInOptions): Promise<{ url: string; pending: CodexPendingSignIn }> {
  const appName = options.appName?.trim();
  if (!appName) throw new ConnectError("invalid_request", "appName is required.", { provider: "codex" });
  if (!options.hostId?.trim()) throw new ConnectError("invalid_request", "hostId is required.", { provider: "codex" });
  const redirectUri = options.redirectUri ?? CODEX_DEFAULT_REDIRECT_URI;
  assertLoopbackRedirect(redirectUri);

  const verifier = randomToken(48);
  const challenge = base64UrlEncode(await sha256(verifier));
  const state = randomToken(24);
  const nonce = randomToken(24);
  const reauth = options.reauth?.clientId ? options.reauth : undefined;

  const params = new URLSearchParams();
  params.set("client_id", reauth ? reauth.clientId : REGISTRATION_CLIENT_ID);
  if (!reauth) params.set("agent_name_hint", appName);
  params.set("ext_agent_host_id", options.hostId);
  if (reauth?.idTokenHint) params.set("id_token_hint", reauth.idTokenHint);
  if (reauth?.loginHint) params.set("login_hint", reauth.loginHint);
  params.set("response_type", "code");
  params.set("redirect_uri", redirectUri);
  params.set("scope", SCOPES);
  params.set("resource", RESOURCE);
  params.set("state", state);
  params.set("nonce", nonce);
  params.set("code_challenge_method", "S256");
  params.set("code_challenge", challenge);

  return {
    url: `${AUTHORIZE_URL}?${params.toString()}`,
    pending: {
      provider: "codex",
      state,
      nonce,
      verifier,
      redirectUri,
      hostId: options.hostId,
      ...(reauth ? { clientId: reauth.clientId } : {}),
      createdAt: options.now ?? Date.now(),
    },
  };
}

/** Accepts the full address the browser ended on, its query string, or parsed params. */
function callbackParams(callback: string | URL | URLSearchParams): URLSearchParams {
  if (callback instanceof URLSearchParams) return callback;
  if (callback instanceof URL) return callback.searchParams;
  const text = callback.trim();
  if (!text) throw new ConnectError("invalid_request", "The sign-in address is empty.", { provider: "codex" });
  const query = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  return new URLSearchParams(query.split("#")[0]);
}

type TokenResponse = {
  access_token?: unknown;
  refresh_token?: unknown;
  id_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
};

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value = (await response.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The OAuth `error` code of a token-endpoint failure, in either body shape. */
function oauthErrorCode(body: Record<string, unknown> | null): string | undefined {
  if (!body) return undefined;
  if (typeof body.error === "string") return body.error;
  const nested = body.error;
  if (typeof nested === "object" && nested !== null) {
    const code = (nested as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  return typeof body.code === "string" ? body.code : undefined;
}

const TERMINAL_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

async function postToken(form: URLSearchParams, options: CodexCallOptions): Promise<TokenResponse> {
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
      signal: options.signal,
    });
  } catch (cause) {
    throw new ConnectError("provider_unavailable", "Could not reach OpenAI's sign-in service.", {
      provider: "codex",
      retryable: true,
      cause,
    });
  }
  if (response.ok) {
    const body = await readJson(response);
    if (!body) throw new ConnectError("provider_error", "OpenAI returned an unreadable token response.", { provider: "codex" });
    return body as TokenResponse;
  }
  const body = await readJson(response);
  const code = oauthErrorCode(body);
  if (code && TERMINAL_REFRESH_ERRORS.has(code)) {
    throw new ConnectError("sign_in_required", "The ChatGPT sign-in is no longer valid. Sign in again.", {
      provider: "codex",
      httpStatus: response.status,
      providerCode: code,
    });
  }
  if (response.status >= 500 || response.status === 429) {
    throw new ConnectError("provider_unavailable", "OpenAI's sign-in service is unavailable. Try again shortly.", {
      provider: "codex",
      retryable: true,
      httpStatus: response.status,
      ...(code ? { providerCode: code } : {}),
    });
  }
  throw new ConnectError("provider_error", `OpenAI refused the token request${code ? ` (${code})` : ""}.`, {
    provider: "codex",
    httpStatus: response.status,
    ...(code ? { providerCode: code } : {}),
  });
}

function scopesOf(value: unknown): string[] {
  return typeof value === "string" ? value.split(/\s+/).filter(Boolean) : [];
}

function expiresAtFrom(value: unknown, now: number): number {
  const seconds = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 3600;
  return now + seconds * 1000;
}

/**
 * Check the ID token's claims. It came straight from the token endpoint over
 * TLS, which OpenID Connect Core (3.1.3.7, item 6) accepts in place of a
 * signature check; issuer, audience and nonce are still checked here.
 */
function idTokenClaims(idToken: string, clientId: string, nonce: string | null): { sub: string; email?: string } {
  const claims = decodeJwtPayload(idToken);
  const fail = (why: string): never => {
    throw new ConnectError("sign_in_failed", `OpenAI's sign-in could not be verified (${why}).`, { provider: "codex" });
  };
  if (!claims) return fail("no ID token");
  const issuer = typeof claims.iss === "string" ? claims.iss.replace(/\/$/, "") : "";
  if (issuer !== AUTH_ISSUER) return fail("issuer");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(clientId)) return fail("audience");
  if (nonce !== null && claims.nonce !== nonce) return fail("nonce");
  if (typeof claims.sub !== "string" || !claims.sub) return fail("subject");
  return { sub: claims.sub, ...(typeof claims.email === "string" && claims.email ? { email: claims.email } : {}) };
}

/**
 * Finish a sign-in from the browser's callback. Refuses a mismatched state, a
 * denied consent, a stale pending sign-in and a client ID that changed.
 */
export async function completeCodexSignIn(
  pending: CodexPendingSignIn,
  callback: string | URL | URLSearchParams,
  options: CodexCallOptions & { now?: number } = {},
): Promise<CodexCredential> {
  const now = options.now ?? Date.now();
  if (now - pending.createdAt > CODEX_SIGN_IN_TTL_MS) {
    throw new ConnectError("sign_in_failed", "This sign-in took too long. Start again.", { provider: "codex" });
  }
  const params = callbackParams(callback);
  if (params.get("state") !== pending.state) {
    throw new ConnectError("sign_in_failed", "The sign-in address does not belong to this sign-in.", { provider: "codex" });
  }
  const error = params.get("error");
  if (error) {
    throw new ConnectError(
      error === "access_denied" ? "sign_in_cancelled" : "sign_in_failed",
      error === "access_denied" ? "The sign-in was cancelled." : `OpenAI ended the sign-in (${error}).`,
      { provider: "codex", providerCode: error },
    );
  }
  const code = params.get("code");
  if (!code) throw new ConnectError("sign_in_failed", "The sign-in address has no code.", { provider: "codex" });

  const returnedClientId = params.get("client_id") ?? undefined;
  let clientId: string;
  if (pending.clientId) {
    if (returnedClientId && returnedClientId !== pending.clientId) {
      throw new ConnectError("sign_in_failed", "OpenAI returned a different app registration.", { provider: "codex" });
    }
    clientId = pending.clientId;
  } else {
    if (!returnedClientId || returnedClientId === REGISTRATION_CLIENT_ID) {
      throw new ConnectError("sign_in_failed", "OpenAI did not finish registering this app.", { provider: "codex" });
    }
    clientId = returnedClientId;
  }

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: pending.verifier,
    redirect_uri: pending.redirectUri,
    resource: RESOURCE,
  });
  let tokens: TokenResponse;
  try {
    tokens = await postToken(form, options);
  } catch (error) {
    if (error instanceof ConnectError && error.code === "sign_in_required") {
      throw new ConnectError("sign_in_failed", "The sign-in code was refused. Start again.", {
        provider: "codex",
        ...(error.providerCode ? { providerCode: error.providerCode } : {}),
      });
    }
    throw error;
  }
  const savedAt = Date.now();
  if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string" || typeof tokens.id_token !== "string") {
    throw new ConnectError("sign_in_failed", "OpenAI's token response is missing tokens.", { provider: "codex" });
  }
  const claims = idTokenClaims(tokens.id_token, clientId, pending.nonce);
  const scopes = scopesOf(tokens.scope);
  return {
    version: 1,
    provider: "codex",
    clientId,
    hostId: pending.hostId,
    accountId: claims.sub,
    ...(claims.email ? { email: claims.email } : {}),
    idToken: tokens.id_token,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    scopes,
    expiresAt: expiresAtFrom(tokens.expires_in, savedAt),
    savedAt,
    planUsage: scopes.includes(PLAN_USAGE_SCOPE),
  };
}

/**
 * Exchange the refresh token for a new token set. The old refresh token stops
 * working, so save the result before using it, and never refresh one sign-in
 * from two places (`createConnectVault` serializes this for you).
 */
export async function refreshCodexCredential(credential: CodexCredential, options: CodexCallOptions = {}): Promise<CodexCredential> {
  if (credential.signedOut || !credential.refreshToken) {
    throw new ConnectError("sign_in_required", "The ChatGPT sign-in ended. Sign in again.", { provider: "codex" });
  }
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: credential.clientId,
    refresh_token: credential.refreshToken,
    resource: RESOURCE,
  });
  const tokens = await postToken(form, options);
  const savedAt = Date.now();
  if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string") {
    throw new ConnectError("provider_error", "OpenAI's refresh response is missing tokens.", { provider: "codex" });
  }
  const idToken = typeof tokens.id_token === "string" ? tokens.id_token : credential.idToken;
  const scopes = tokens.scope === undefined ? credential.scopes : scopesOf(tokens.scope);
  return {
    ...credential,
    idToken,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    scopes,
    expiresAt: expiresAtFrom(tokens.expires_in, savedAt),
    savedAt,
    planUsage: scopes.includes(PLAN_USAGE_SCOPE),
  };
}

/** Sign out at OpenAI (revokes the refresh token). Best effort; never throws for an already-dead token. */
export async function revokeCodexCredential(credential: CodexCredential, options: CodexCallOptions = {}): Promise<void> {
  if (!credential.refreshToken) return;
  const doFetch = options.fetch ?? fetch;
  let endpoint: string | undefined;
  try {
    const discovery = await doFetch(OPENID_CONFIGURATION_URL, { signal: options.signal });
    const body = discovery.ok ? await readJson(discovery) : null;
    endpoint = typeof body?.revocation_endpoint === "string" ? body.revocation_endpoint : undefined;
  } catch {
    endpoint = undefined;
  }
  if (!endpoint) return;
  try {
    await doFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: credential.refreshToken,
        token_type_hint: "refresh_token",
        client_id: credential.clientId,
      }).toString(),
      signal: options.signal,
    });
  } catch {
    // The local copy is dropped either way; the token dies in 30 days unused.
  }
}

const ERROR_MAP: Record<string, { code: ConstructorParameters<typeof ConnectError>[0]; message: string; retryable?: boolean }> = {
  subscription_sharing_user_not_eligible: {
    code: "plan_not_eligible",
    message: "This ChatGPT plan can't be used in other apps. ChatGPT Plus or Pro is needed.",
  },
  subscription_sharing_usage_limit_exceeded: {
    code: "usage_limit",
    message: "The ChatGPT plan's usage limit for this app is used up.",
  },
  subscription_sharing_usage_unavailable: {
    code: "provider_unavailable",
    message: "ChatGPT plan usage is unavailable right now. Try again shortly.",
    retryable: true,
  },
  subscription_sharing_user_unavailable: {
    code: "provider_unavailable",
    message: "ChatGPT plan usage is unavailable right now. Try again shortly.",
    retryable: true,
  },
  subscription_sharing_unsupported_capability: {
    code: "unsupported_request",
    message: "ChatGPT plan usage does not support part of this request.",
  },
  subscription_sharing_route_not_supported: {
    code: "unsupported_request",
    message: "ChatGPT plan usage does not support this endpoint.",
  },
  subscription_sharing_invalid_user: {
    code: "sign_in_required",
    message: "OpenAI did not accept this ChatGPT sign-in.",
  },
};

function errorFromBody(status: number, body: Record<string, unknown> | null, requestId?: string): ConnectError {
  const nested = typeof body?.error === "object" && body.error !== null ? (body.error as Record<string, unknown>) : null;
  const providerCode = typeof nested?.code === "string" ? nested.code : undefined;
  const param = typeof nested?.param === "string" ? nested.param : undefined;
  const base = { provider: "codex", httpStatus: status, ...(providerCode ? { providerCode } : {}), ...(requestId ? { requestId } : {}) };
  const mapped = providerCode ? ERROR_MAP[providerCode] : undefined;
  if (mapped) {
    return new ConnectError(mapped.code, param ? `${mapped.message} (${param})` : mapped.message, {
      ...base,
      retryable: mapped.retryable ?? false,
      ...(mapped.code === "usage_limit" || mapped.code === "plan_not_eligible" ? { manageUrl: USAGE_URL } : {}),
    });
  }
  const detail = typeof body?.detail === "string" ? body.detail : typeof nested?.message === "string" ? nested.message : "";
  if (status === 401) return new ConnectError("sign_in_required", "OpenAI did not accept this ChatGPT sign-in.", base);
  if (status === 503 || status === 502 || status === 504 || status === 429) {
    return new ConnectError("provider_unavailable", "ChatGPT is unavailable right now. Try again shortly.", { ...base, retryable: true });
  }
  return new ConnectError("provider_error", detail ? `ChatGPT refused the request: ${detail}` : `ChatGPT refused the request (HTTP ${status}).`, base);
}

function authHeaders(credential: CodexCredential): Record<string, string> {
  if (credential.signedOut || !credential.accessToken) {
    throw new ConnectError("sign_in_required", "The ChatGPT sign-in ended. Sign in again.", { provider: "codex" });
  }
  if (!credential.planUsage) {
    throw new ConnectError("plan_usage_disabled", "The user signed in without allowing ChatGPT plan usage. Sign in again and allow it.", {
      provider: "codex",
      manageUrl: USAGE_URL,
    });
  }
  return { Authorization: `Bearer ${credential.accessToken}` };
}

/** The models this user's plan can use, in OpenAI's order. */
export async function listCodexModels(credential: CodexCredential, options: CodexCallOptions = {}): Promise<ConnectModel[]> {
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${API_BASE}/models`, { headers: { ...authHeaders(credential), Accept: "application/json" }, signal: options.signal });
  } catch (cause) {
    if (cause instanceof ConnectError) throw cause;
    throw new ConnectError("provider_unavailable", "Could not reach ChatGPT.", { provider: "codex", retryable: true, cause });
  }
  const body = await readJson(response);
  if (!response.ok) throw errorFromBody(response.status, body, response.headers.get("x-request-id") ?? undefined);
  const rows = Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : [];
  const models: ConnectModel[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const record = row as Record<string, unknown>;
    if (record.visibility !== undefined && record.visibility !== "list") continue;
    const id = typeof record.slug === "string" ? record.slug : typeof record.id === "string" ? record.id : null;
    if (!id) continue;
    models.push({ id, name: typeof record.display_name === "string" ? record.display_name : id, raw: record });
  }
  return models;
}

/** Server-sent events as parsed JSON objects. */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data && data !== "[DONE]") {
          try {
            const parsed = JSON.parse(data) as unknown;
            if (typeof parsed === "object" && parsed !== null) yield parsed as Record<string, unknown>;
          } catch {
            // Not JSON: not an event this client reads.
          }
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Stream a reply on the user's ChatGPT plan. `model` must be set (see
 * `listCodexModels`); `createConnectAI` picks one when the caller does not.
 */
export async function* streamCodexResponse(
  credential: CodexCredential,
  request: ConnectRequest & { model: string },
  options: CodexCallOptions = {},
): AsyncGenerator<ConnectEvent> {
  const doFetch = options.fetch ?? fetch;
  // `codex.input` replaces the conversation, so messages are optional then.
  const custom = request.codex ?? {};
  const input = custom.input === undefined
    ? requestMessages(request).map((message) => ({ role: message.role, content: message.content }))
    : undefined;
  const body: Record<string, unknown> = { model: request.model, store: false };
  if (input) body.input = input;
  if (request.instructions) body.instructions = request.instructions;
  if (request.effort) body.reasoning = { effort: request.effort };
  if (request.responseFormat) {
    const format = request.responseFormat;
    body.text = {
      format: format.type === "json_schema"
        ? {
            type: "json_schema",
            name: format.name,
            schema: format.schema,
            ...(format.strict === undefined ? {} : { strict: format.strict }),
            ...(format.description ? { description: format.description } : {}),
          }
        : { type: format.type },
    };
  }
  // The developer's own fields win; only streaming is fixed (the reply is read as SSE).
  Object.assign(body, custom, { stream: true });

  let response: Response;
  try {
    response = await doFetch(`${API_BASE}/responses`, {
      method: "POST",
      headers: { ...authHeaders(credential), "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal: request.signal ?? options.signal,
    });
  } catch (cause) {
    if (cause instanceof ConnectError) throw cause;
    if ((request.signal ?? options.signal)?.aborted) throw cause;
    throw new ConnectError("provider_unavailable", "Could not reach ChatGPT.", { provider: "codex", retryable: true, cause });
  }
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok || !response.body) {
    throw errorFromBody(response.status, await readJson(response), requestId);
  }

  let text = "";
  for await (const event of readSse(response.body)) {
    const type = event.type;
    if (request.rawEvents) yield { type: "raw", provider: "codex", event };
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
      text += event.delta;
      yield { type: "text", delta: event.delta };
    } else if (type === "response.completed") {
      const done = event.response as Record<string, unknown> | undefined;
      const model = typeof done?.model === "string" ? done.model : request.model;
      yield { type: "done", text, model, ...(done?.usage === undefined ? {} : { usage: done.usage }), ...(done ? { response: done } : {}) };
      return;
    } else if (type === "response.failed" || type === "error") {
      const failed = (event.response as Record<string, unknown> | undefined) ?? event;
      const errorBody = { error: (failed.error as Record<string, unknown> | undefined) ?? failed };
      throw errorFromBody(400, errorBody, requestId);
    } else if (type === "response.incomplete") {
      const details = (event.response as Record<string, unknown> | undefined)?.incomplete_details as Record<string, unknown> | undefined;
      const reason = typeof details?.reason === "string" ? details.reason : "unknown";
      throw new ConnectError("provider_error", `ChatGPT stopped before finishing (${reason}).`, {
        provider: "codex",
        providerCode: reason,
        ...(requestId ? { requestId } : {}),
      });
    }
  }
  throw new ConnectError("provider_error", "ChatGPT's reply ended before it finished.", {
    provider: "codex",
    retryable: true,
    ...(requestId ? { requestId } : {}),
  });
}
