/**
 * Checks on a stored or uploaded credential: shape, usability and the status
 * an app may show. Never returns a secret in a status.
 */

import { ConnectError } from "./errors.js";
import type { ConnectCredential, ConnectProviderId, ConnectSignInStatus, CursorCredential } from "./types.js";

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
