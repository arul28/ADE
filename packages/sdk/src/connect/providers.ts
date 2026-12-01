/**
 * The providers `@daex-dev/sdk/connect` can sign a user in to, and the check on
 * a request's conversation. A new provider starts here: the provider ID list,
 * routes and messages all derive from `CONNECT_PROVIDERS`. Credential checks
 * are in `credentials.ts`.
 */

import { ConnectError } from "./errors.js";
import type { ConnectMessage, ConnectProviderId, ConnectProviderInfo, ConnectRequest } from "./types.js";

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
