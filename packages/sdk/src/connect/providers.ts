/**
 * The providers `@daex-dev/sdk/connect` can sign a user in to, and the checks
 * on the credential each one leaves behind. A new provider starts here: the
 * provider ID list, routes and messages all derive from `CONNECT_PROVIDERS`.
 */

import { ConnectError } from "./errors.js";
import type {
  ConnectCredential,
  ConnectMessage,
  ConnectProviderId,
  ConnectProviderInfo,
  ConnectRequest,
  ConnectSignInStatus,
  CursorCredential,
} from "./types.js";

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

export const CONNECT_PROVIDER_IDS: readonly ConnectProviderId[] = CONNECT_PROVIDERS.map((provider) => provider.id);

export function isConnectProviderId(value: unknown): value is ConnectProviderId {
  return typeof value === "string" && (CONNECT_PROVIDER_IDS as readonly string[]).includes(value);
}

export function connectProvider(id: ConnectProviderId): ConnectProviderInfo {
  const found = CONNECT_PROVIDERS.find((provider) => provider.id === id);
  if (!found) throw new ConnectError("invalid_request", `Unknown provider: ${String(id)}`);
  return found;
}

/** The error for a request that names no known provider. */
export function unknownProviderError(): ConnectError {
  return new ConnectError("invalid_request", `provider must be one of: ${CONNECT_PROVIDER_IDS.join(", ")}.`);
}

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

/** A Cursor key works until it expires; there is no renewal. */
export function isCursorUsable(credential: CursorCredential, now = Date.now()): boolean {
  return !credential.signedOut && credential.apiKey.length > 0 && credential.expiresAt > now;
}

export function signInStatus(credential: ConnectCredential | null, provider: ConnectProviderId, now = Date.now()): ConnectSignInStatus {
  if (!credential) return { provider, signedIn: false };
  const email = credential.email ? { email: credential.email } : {};
  if (credential.provider === "codex") {
    if (credential.signedOut) return { provider, signedIn: false, needsSignIn: true, ...email };
    return { provider, signedIn: true, planUsage: credential.planUsage, ...email };
  }
  if (!isCursorUsable(credential, now)) return { provider, signedIn: false, needsSignIn: true, ...email };
  return { provider, signedIn: true, expiresAt: credential.expiresAt, ...email };
}

/** The conversation a request describes; refuses bad roles or content. */
export function requestMessages(request: ConnectRequest): ConnectMessage[] {
  const messages: unknown[] = Array.isArray(request.messages) ? [...request.messages] : [];
  if (typeof request.prompt === "string" && request.prompt.length > 0) {
    messages.push({ role: "user", content: request.prompt });
  }
  if (messages.length === 0) {
    throw new ConnectError("invalid_request", "Pass `prompt` or at least one message.");
  }
  for (const message of messages) {
    const record = (typeof message === "object" && message !== null ? message : {}) as Record<string, unknown>;
    if ((record.role !== "user" && record.role !== "assistant") || typeof record.content !== "string") {
      throw new ConnectError("invalid_request", "Each message needs role \"user\" or \"assistant\" and string content.");
    }
  }
  return messages as ConnectMessage[];
}
