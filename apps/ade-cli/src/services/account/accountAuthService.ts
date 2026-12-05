import { createHash, randomBytes as nodeRandomBytes, randomUUID as nodeRandomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostname as osHostname } from "node:os";
import {
  ACCOUNT_MACHINE_KEY_HEADER,
  clearAccountDirectoryEtagCache,
  DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  DEFAULT_ADE_CLERK_ISSUER,
  DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID,
  isClerkDevelopmentIssuer,
  isClerkDevelopmentOAuthClientId,
  shouldIgnoreDevelopmentAccountDirectoryUrl,
  shouldIgnoreDevelopmentClerkConfiguration,
  warnDevelopmentClerkIgnored,
} from "../../../../desktop/src/shared/accountDirectory";
import { buildWebClientSignInUrl } from "../../../../desktop/src/shared/webClientUrl";
import {
  CREDENTIAL_STORE_LOCK_TIMEOUT_MS,
  type CredentialStoreReadFailureReason,
  type SyncCredentialStore,
} from "../credentials/credentialStore";
import {
  supportsAtomicCredentialUpdate,
  updateCredentialKeySync,
} from "../credentials/updateCredentialKey";
import { runWithAbortSignal } from "../sync/abortSignal";
import { markExpected } from "../../../../desktop/src/shared/expectedError";
import { isFetchTransportFailure } from "../../../../desktop/src/shared/fetchTransportFailure";
import { createRotationJournal } from "./accountSessionRotationJournal";
import { type DeviceLoginStartOptions, readDeviceStartRetryMs, requestDeviceCodeWithRetry } from "./deviceLoginStart";
import { BRAND } from "../../../../desktop/src/shared/brand";

export const ACCOUNT_SESSION_CREDENTIAL_KEY = "account.session.v1";
/**
 * Set when the person signs this machine out, cleared by the next sign-in.
 * Signing out drops ADE's tokens but not the browser's Clerk session, so
 * without `prompt=login` the next sign-in finishes on its own as the account
 * that just signed out. Kept in the credential store so it outlives a restart.
 */
const ACCOUNT_SIGNED_OUT_BY_USER_KEY = "account.signed-out-by-user.v1";
/** Why the account signed this computer out (`AccountSignedOutNotice`), until the next sign-in. */
const ACCOUNT_SIGNED_OUT_NOTICE_KEY = "account.signed-out-notice.v1";
/**
 * Which sign-in's grant the account server already holds for this computer,
 * so a rotated refresh token of the same grant is never uploaded again.
 * Written after an upload or by a device-flow sign-in (the server keeps that
 * one itself); removed by a browser (loopback) sign-in, which starts a grant
 * the server has not seen.
 */
const ACCOUNT_GRANT_ESCROW_KEY = "account.grant-escrow.v1";
/** A failed upload is tried again at most this often per process. */
const GRANT_ESCROW_RETRY_MS = 60 * 60_000;
/**
 * Epoch ms of the last interactive sign-in on this computer (browser or
 * device flow; never a token refresh). A removal the account recorded BEFORE
 * this time was answered by that sign-in, so it re-pairs instead of signing
 * the person out again.
 */
const ACCOUNT_SIGNED_IN_AT_KEY = "account.signed-in-at.v1";
const ACCOUNT_SERVER_SIGN_OUT_TIMEOUT_MS = 5_000;
export { ACCOUNT_SESSION_ROTATION_JOURNAL_KEY } from "./accountSessionRotationJournal";

const LOOPBACK_HOST = "127.0.0.1";
/**
 * How long a browser sign-in waits for its callback. A new account signs up in
 * that window too (an email code, a password, a second factor), so 5 minutes
 * expired during sign-ups. The PKCE verifier and state stay in this process, so
 * a longer wait does not make a late code any easier to use.
 */
const LOGIN_SESSION_TTL_MS = 15 * 60_000;
/**
 * After a browser sign-in expires, its loopback port keeps answering this long
 * with a page that says what to do, instead of a browser error for a port that
 * is gone. A sign-in that completes, is cancelled or is replaced closes at once.
 */
const EXPIRED_CALLBACK_PAGE_MS = 30 * 60_000;
const ACCESS_TOKEN_REFRESH_SKEW_MS = 2 * 60_000;
/** Between saves of a sign-in the store refused. One try can hold the process for over a second on Windows. */
const UNSAVED_ROTATION_RETRY_MS = 15_000;
const MAX_PENDING_LOGIN_SESSIONS = 5;
const DEVICE_BRIDGE_REQUEST_TIMEOUT_MS = 15_000;
/**
 * Local lifetime of a directory-minted pairing grant. Mirrors the directory's
 * own `PAIRING_GRANT_TTL_MS`; if the two ever drift, the shorter one wins and
 * the only cost is a grant the machine declines to send.
 */
const PAIRING_GRANT_TTL_MS = 10 * 60_000;
const USERINFO_REQUEST_TIMEOUT_MS = 5_000;
// The desktop and CLI brain can refresh the same rotating Clerk grant from
// separate processes. Give the winning process enough time to receive and
// durably compare-and-swap its replacement before a loser marks the old grant
// dead after invalid_grant. This path only runs after a definitive rejection.
//
// The window MUST out-wait the credential store's own lock timeout. The winner
// persists its replacement through that lock, so a wait shorter than the lock
// timeout can expire while the winner is still legitimately queued — and the
// loser would then declare a live session dead. Lock timeout plus a margin for
// the write itself is the floor.
const REFRESH_ROTATION_WAIT_MARGIN_MS = 5_000;
export const DEFAULT_REFRESH_ROTATION_WAIT_MS =
  CREDENTIAL_STORE_LOCK_TIMEOUT_MS + REFRESH_ROTATION_WAIT_MARGIN_MS;
const REFRESH_ROTATION_WAIT_MS = DEFAULT_REFRESH_ROTATION_WAIT_MS;
const REFRESH_ROTATION_POLL_MS = 50;
// Upper bound for the process-wide coalesced token exchange. It is owned by
// the service, not by any caller, so one caller's abort cannot cancel the
// refresh other callers are awaiting.
const SHARED_REFRESH_TIMEOUT_MS = 30_000;
/**
 * Headroom the shared exchange needs on top of its own rotation waits.
 *
 * The invalid_grant path can spend up to two rotation windows (the second one
 * only after an interrupted journal). If the shared timeout cut those windows
 * short, the widened wait would be decorative. Individual callers are never
 * held hostage by it — each races its own signal and `timeoutMs` at the join.
 */
const SHARED_REFRESH_ROTATION_HEADROOM_MS = 15_000;
const ACCOUNT_TOKEN_ENV_KEY = "ADE_ACCOUNT_TOKEN";
const PROVISIONED_ACCOUNT_TOKEN_PREFIX = "ade_account_v1.";
const SUCCESS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Signed in to ${BRAND.NAME}</title>
  </head>
  <body>
    <main>
      <h1>Signed in to ${BRAND.NAME}</h1>
      <p>You can close this tab — signed in to ${BRAND.NAME}.</p>
    </main>
  </body>
</html>`;
const FAILURE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${BRAND.NAME} sign-in failed</title>
  </head>
  <body>
    <main>
      <h1>${BRAND.NAME} sign-in failed</h1>
      <p>Return to ${BRAND.NAME} and try signing in again.</p>
    </main>
  </body>
</html>`;

const EXPIRED_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${BRAND.NAME} sign-in timed out</title>
  </head>
  <body>
    <main>
      <h1>This ${BRAND.NAME} sign-in timed out</h1>
      <p>Return to ${BRAND.NAME} and choose Sign in again. Your account is ready in this browser, so the next sign-in finishes at once.</p>
    </main>
  </body>
</html>`;

export type AccountOAuthConfig = {
  issuer: string;
  clientId: string;
};

export type AccountSessionRecord = {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: string;
  obtainedAt: string;
  userId: string | null;
  email: string | null;
  name: string | null;
  provider?: AccountIdentityProvider | null;
  imageUrl?: string | null;
  authSource?: Exclude<AccountAuthSource, "env-token" | null>;
  suppressEnvCredential?: true;
  oauthConfig?: AccountOAuthConfig;
  /**
   * Set when the identity provider definitively rejected this grant. The record
   * is kept in place rather than deleted: erasing it makes every process on the
   * machine silently forget an account the user never signed out of, and takes
   * the host's relay tunnel and directory row down with it. A marked record
   * renders as "signed out — sign in again" everywhere, and the next successful
   * sign-in overwrites it.
   */
  rejectedAt?: string;
  /** Companion to `rejectedAt`, for humans reading the credential file. */
  needsReauth?: true;
  /** The OAuth error code that condemned the grant, when there was one. */
  rejectedReason?: string;
};

export type AccountAnalyticsIdentity = {
  identifyAccount(userId: string | null | undefined): unknown;
  resetAccountIdentity(): unknown;
};

export type AccountAuthSource = "loopback" | "device" | "env-token" | null;

export type AccountIdentityProvider = "github" | "google" | "apple" | "email";

/**
 * Why `signedIn` is false, for surfaces that need different words for each.
 *
 * Additive and optional: every existing consumer keeps reading `signedIn`
 * alone, and the desktop wire shape is unchanged.
 * - `active` — signed in.
 * - `signed_out` — no session on this machine; offer sign-in.
 * - `expired` — a session exists but the provider rejected its grant. Offer
 *   sign-in, and say the session expired rather than pretending it never was.
 * - `unreadable` — the credential store could not be read. Nothing about the
 *   account changed; do NOT invite the user to sign in over a valid session.
 */
export type AccountSessionState = "active" | "signed_out" | "expired" | "unreadable";

export type AccountAuthStatus = {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  name: string | null;
  expiresAt: string | null;
  source?: AccountAuthSource;
  provider?: AccountIdentityProvider | null;
  imageUrl?: string | null;
  sessionState?: AccountSessionState;
  /**
   * Present only while signed out because the account removed this computer
   * (`signOut({ reason })`). Cleared by the next sign-in.
   */
  signedOutNotice?: AccountSignedOutNotice | null;
};

export type AccountSessionReadState = "available" | "missing" | "unreadable";

/** Which process mutated the stored session, for attributed audit logging. */
export type AccountSessionMutationSource = "brain" | "cli" | "desktop";

/** Every distinct mutation of the machine-shared account session record. */
export type AccountSessionMutationAction =
  | "persist"
  | "rotate"
  | "delete"
  | "mark_dead"
  | "sign_out"
  | "rotation_journal_begin"
  | "rotation_journal_clear"
  | "rotation_journal_interrupted";

/**
 * Which read path produced an "unreadable" session. Coarse and closed so it can
 * be reported as a product-analytics property.
 */
export type AccountSessionReadFailureReason =
  /** Everything the credential store itself can report (decrypt/key-material/format). */
  | CredentialStoreReadFailureReason
  /** The credential decrypted but the stored session record did not parse. */
  | "session_parse"
  /** The credential store threw while being read. */
  | "read_error";

export type AccountLoginStartResult = {
  sessionId: string;
  authorizeUrl: string;
  expiresAt: string;
};

export type AccountLoginPollResult = {
  status: "pending" | "signed_in" | "expired" | "error";
  message: string | null;
  authStatus: AccountAuthStatus;
};

export type AccountDeviceLoginStartResult = {
  sessionId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: string;
  intervalSec: number;
};

export type AccountDeviceLoginPollResult = {
  status: "pending" | "slow_down" | "signed_in" | "expired" | "error";
  message: string | null;
  intervalSec: number | null;
  authStatus: AccountAuthStatus;
};

export type AccountTokenCreateResult = {
  token: string;
  source: "refresh_token";
  guidance: string;
};

type AccountAuthLogger = {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
};

type PendingLoginSession = {
  sessionId: string;
  oauthConfig: AccountOAuthConfig;
  codeVerifier: string;
  oauthState: string;
  redirectUri: string;
  expiresAtMs: number;
  server: Server;
  expiryTimer: NodeJS.Timeout;
  phase: "pending" | "exchanging" | "signed_in" | "expired" | "error";
  message: string | null;
};

type PendingDeviceLoginSession = {
  sessionId: string;
  bridgeUrl: string;
  deviceCode: string;
  deviceSecret: string;
  expiresAtMs: number;
  intervalSec: number;
  suppressEnvCredential: boolean;
};

type TokenResponse = {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresInSec: number;
};

class AccountTokenRequestError extends Error {
  constructor(
    message: string,
    readonly oauthErrorCode: string | null,
    readonly status: number,
  ) {
    super(message);
    this.name = "AccountTokenRequestError";
  }
}

export type AccountAuthService = {
  startLogin(): Promise<AccountLoginStartResult>;
  pollLogin(sessionId: string): Promise<AccountLoginPollResult>;
  startDeviceLogin(options?: DeviceLoginStartOptions): Promise<AccountDeviceLoginStartResult>;
  pollDeviceLogin(sessionId: string): Promise<AccountDeviceLoginPollResult>;
  getStatus(): AccountAuthStatus;
  /** Last persisted-session read result, refreshed by getStatus/getAccessToken. */
  getSessionReadState(): AccountSessionReadState;
  /** Why the last read was unreadable, or null when it was not. */
  getSessionReadFailureReason(): AccountSessionReadFailureReason | null;
  /**
   * Coarse lifecycle of the persisted session, refreshed by the same reads.
   * Optional so existing test doubles and remote proxies stay valid; the same
   * value also rides on `AccountAuthStatus.sessionState`.
   */
  getSessionState?(): AccountSessionState;
  getAccessToken(options?: AccountAccessTokenOptions): Promise<string>;
  createToken(): Promise<AccountTokenCreateResult>;
  cancelLogin(sessionId: string): void;
  /**
   * Sign this computer out. With no reason it is the person's own sign-out,
   * which also tells the account server (best effort) so it ends this
   * computer's kept sign-in grants. With a reason (`removed_from_account`,
   * `removed_here`) the account already removed this computer; the reason and
   * time are kept so every surface can say why, until the next sign-in.
   */
  signOut(options?: AccountSignOutOptions): AccountAuthStatus;
  /**
   * Upload this computer's sign-in grant to the account server once, so a
   * later "Remove from account" can end it (`PUT /account/machines/:key/grant`).
   * Skipped for a device-flow sign-in (the server kept it then) and once
   * uploaded. Best effort and never throws. Optional for test doubles.
   */
  ensureGrantEscrowed?(input: AccountGrantEscrowInput): Promise<void>;
  /** Epoch ms of the last interactive sign-in here, or null. Optional for test doubles. */
  getSignedInAt?(): number | null;
  /**
   * The account id of an expired stored session (`sessionState === "expired"`),
   * or null when the session is active, signed out, or unreadable. Used only so
   * an offline computer whose Clerk grant expired can verify via a signed
   * `removal-status` call whether it was removed from that account.
   */
  getExpiredSessionUserId?(): string | null;
  /** Notification emitted after a local or externally persisted sign-in. */
  onSignedIn(listener: () => void): () => void;
  /**
   * Notification emitted after a deliberate sign-out, local or observed via the
   * shared credential file changing under this process. Optional so existing
   * test doubles and remote proxies stay valid.
   */
  onSignedOut?(listener: (event?: AccountSignOutOptions) => void): () => void;
  /**
   * Take the single-use pairing grant the directory minted when this machine
   * last completed a `/device/*` sign-in, or `null` when there is none.
   *
   * Reading it consumes it: a grant is spendable exactly once server-side, so
   * holding it locally past the attempt that spends it only creates a second
   * copy of a dead secret. Deliberately NOT an `account.call` action — it is a
   * seam between the auth service and this machine's own publisher, and nothing
   * that crosses the RPC boundary should be able to ask for it.
   */
  consumePairingGrant(): string | null;
  dispose(): void;
};

/** Why the account (not the person at this computer) signed it out. */
export type AccountSignedOutReason = "removed_from_account" | "removed_here";

export type AccountSignedOutNotice = {
  reason: AccountSignedOutReason;
  /** ISO time of the removal, when known. */
  removedAt: string | null;
};

export type AccountSignOutOptions = {
  reason?: AccountSignedOutReason;
  removedAt?: string | null;
};

export type AccountGrantEscrowInput = {
  /** The trusted account directory origin the publisher just reached. */
  baseUrl: string;
  machineKey: string;
  /** The access token the accepted heartbeat carried. */
  accessToken: string;
};

export type AccountAccessTokenOptions = {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type AccountActionDomainService = {
  startLogin(): Promise<AccountLoginStartResult>;
  pollLogin(args: { sessionId?: string }): Promise<AccountLoginPollResult>;
  startDeviceLogin(args?: DeviceLoginStartOptions): Promise<AccountDeviceLoginStartResult>;
  pollDeviceLogin(args: { sessionId?: string }): Promise<AccountDeviceLoginPollResult>;
  status(): AccountAuthStatus;
  cancelLogin(args: { sessionId?: string }): void;
  signOut(): AccountAuthStatus;
  getToken(): Promise<string>;
  createToken(): Promise<AccountTokenCreateResult>;
};

/**
 * The signed-in account's access token, or `null` when there is no session to
 * ask. Unlike `getSignedInAccountAccessToken`, a refresh that fails while
 * signed in THROWS: a caller that retries on its own (the machine publisher)
 * must be able to tell a network blip from a session it cannot use.
 */
export async function requireSignedInAccountAccessToken(
  service: Pick<AccountAuthService, "getStatus" | "getAccessToken">,
  options?: AccountAccessTokenOptions,
): Promise<string | null> {
  const status = service.getStatus();
  if (!status.signedIn && status.source !== "env-token") return null;
  const accessToken = (await service.getAccessToken(options)).trim();
  return accessToken && service.getStatus().userId ? accessToken : null;
}

export async function getSignedInAccountAccessToken(
  service: Pick<AccountAuthService, "getStatus" | "getAccessToken">,
  options?: AccountAccessTokenOptions,
): Promise<string | null> {
  try {
    return await requireSignedInAccountAccessToken(service, options);
  } catch {
    // Relay account credentials are additive. An unavailable refresh must not
    // block the independent GitHub, Linear, or ade_proj_ authorization path.
    return null;
  }
}

export const ACCOUNT_ACTION_NAMES = [
  "startLogin",
  "pollLogin",
  "startDeviceLogin",
  "pollDeviceLogin",
  "status",
  "cancelLogin",
  "signOut",
  "getToken",
  "createToken",
] as const;

type AccountActionName = (typeof ACCOUNT_ACTION_NAMES)[number];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readPositiveNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function readAuthSource(value: unknown): AccountSessionRecord["authSource"] {
  return value === "device" ? "device" : value === "loopback" ? "loopback" : undefined;
}

function readIdentityProvider(value: unknown): AccountIdentityProvider | null {
  const normalized = readNonEmptyString(value)?.toLowerCase().replace(/^oauth_/, "");
  if (
    normalized === "github"
    || normalized === "google"
    || normalized === "apple"
    || normalized === "email"
  ) {
    return normalized;
  }
  return null;
}

/**
 * The last few decoded payloads, by token. Every status read decodes the
 * session's access token two or three times (expiry, issuer, claims), and the
 * account stores read the status on each cache read, so the brain decoded the
 * same token hundreds of times a minute at idle. A token's text fixes its
 * payload, so the answer for one text never changes. Callers only read the
 * payload; none of them edits it.
 */
const DECODED_JWT_CACHE_LIMIT = 4;
const decodedJwtPayloads = new Map<string, Record<string, unknown> | null>();

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  if (decodedJwtPayloads.has(token)) return decodedJwtPayloads.get(token) ?? null;
  const payload = decodeJwtPayloadUncached(token);
  decodedJwtPayloads.set(token, payload);
  while (decodedJwtPayloads.size > DECODED_JWT_CACHE_LIMIT) {
    const oldest = decodedJwtPayloads.keys().next().value;
    if (oldest === undefined) break;
    decodedJwtPayloads.delete(oldest);
  }
  return payload;
}

function decodeJwtPayloadUncached(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[1]) return null;
    return asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function accessTokenExpiresAt(token: string): string | null {
  const payload = decodeJwtPayload(token);
  const exp = payload?.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= 0) return null;
  const expiresAt = new Date(Math.trunc(exp * 1000));
  return Number.isFinite(expiresAt.getTime()) ? expiresAt.toISOString() : null;
}

function accessTokenIssuer(token: string): string | null {
  return readNonEmptyString(decodeJwtPayload(token)?.iss);
}

function isDevelopmentOAuthConfig(
  config: AccountOAuthConfig | null | undefined,
): boolean {
  return isClerkDevelopmentIssuer(config?.issuer)
    || isClerkDevelopmentOAuthClientId(config?.clientId);
}

/**
 * The last answer of {@link isDevelopmentAccountMaterial}. Every session read
 * in a packaged build asks it, several times a second in the brain (the relay
 * lease check alone reads the session three times a second), and each answer
 * decodes the token and parses two URLs. It depends only on these three
 * strings, so the same strings give the same answer.
 */
let lastDevelopmentMaterialCheck: {
  accessToken: string | null;
  issuer: string | null;
  clientId: string | null;
  development: boolean;
} | null = null;

function isDevelopmentAccountMaterial(
  accessToken: string | null | undefined,
  oauthConfig: AccountOAuthConfig | null | undefined,
): boolean {
  const token = accessToken || null;
  const issuer = oauthConfig?.issuer ?? null;
  const clientId = oauthConfig?.clientId ?? null;
  const last = lastDevelopmentMaterialCheck;
  if (last && last.accessToken === token && last.issuer === issuer && last.clientId === clientId) {
    return last.development;
  }
  const development = isDevelopmentOAuthConfig(oauthConfig)
    || isClerkDevelopmentIssuer(token ? accessTokenIssuer(token) : null);
  lastDevelopmentMaterialCheck = { accessToken: token, issuer, clientId, development };
  return development;
}

function shouldRejectDevelopmentAccountMaterial(args: {
  env: NodeJS.ProcessEnv;
  accessToken?: string | null;
  oauthConfig?: AccountOAuthConfig | null;
}): boolean {
  return shouldIgnoreDevelopmentClerkConfiguration(args.env)
    && isDevelopmentAccountMaterial(args.accessToken, args.oauthConfig);
}

function classifyEnvCredential(token: string): "access_token" | "refresh_token" {
  const payload = decodeJwtPayload(token);
  if (!payload) return "refresh_token";
  const tokenUse = readNonEmptyString(payload.token_use ?? payload.typ ?? payload.type)?.toLowerCase();
  return tokenUse?.includes("refresh") ? "refresh_token" : "access_token";
}

type EnvCredential =
  | { kind: "access_token"; token: string }
  | { kind: "refresh_token"; token: string; oauthConfig: AccountOAuthConfig | null }
  | { kind: "invalid" };

function provisionedAccountToken(args: {
  refreshToken: string;
  oauthConfig: AccountOAuthConfig;
}): string {
  const payload = Buffer.from(JSON.stringify({
    version: 1,
    refreshToken: args.refreshToken,
    issuer: args.oauthConfig.issuer,
    clientId: args.oauthConfig.clientId,
  }), "utf8").toString("base64url");
  return `${PROVISIONED_ACCOUNT_TOKEN_PREFIX}${payload}`;
}

function inspectEnvCredential(credential: string): EnvCredential {
  if (credential.startsWith(PROVISIONED_ACCOUNT_TOKEN_PREFIX)) {
    try {
      const encoded = credential.slice(PROVISIONED_ACCOUNT_TOKEN_PREFIX.length);
      const payload = asRecord(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
      const refreshToken = readNonEmptyString(payload.refreshToken);
      const issuer = readNonEmptyString(payload.issuer);
      const clientId = readNonEmptyString(payload.clientId);
      if (payload.version !== 1 || !refreshToken || !issuer || !clientId) return { kind: "invalid" };
      return {
        kind: "refresh_token",
        token: refreshToken,
        oauthConfig: { issuer, clientId },
      };
    } catch {
      return { kind: "invalid" };
    }
  }
  return classifyEnvCredential(credential) === "access_token"
    ? { kind: "access_token", token: credential }
    : { kind: "refresh_token", token: credential, oauthConfig: null };
}

export function shouldRejectDevelopmentEnvCredential(
  env: NodeJS.ProcessEnv,
  credential: string,
): boolean {
  const inspected = inspectEnvCredential(credential);
  return shouldRejectDevelopmentAccountMaterial({
    env,
    accessToken: inspected.kind === "invalid" ? null : inspected.token,
    oauthConfig: inspected.kind === "refresh_token" ? inspected.oauthConfig : null,
  });
}

function isLoopbackIssuerHost(hostname: string): boolean {
  // `new URL("http://[::1]/").hostname` returns "[::1]" (brackets included), so
  // accept both bracketed and bare IPv6 loopback forms.
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  );
}

function normalizeOAuthConfig(config: AccountOAuthConfig): AccountOAuthConfig {
  const issuer = config.issuer.trim().replace(/\/+$/, "");
  const clientId = config.clientId.trim();
  if (!issuer || !clientId) {
    throw new Error(
      `${BRAND.NAME} account login is not configured. Set CLERK_ISSUER and CLERK_OAUTH_CLIENT_ID in ${BRAND.NAME} project secrets or the daemon environment.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(issuer);
  } catch {
    throw new Error("CLERK_ISSUER must be a valid HTTP(S) URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("CLERK_ISSUER must be a valid HTTP(S) URL.");
  }
  // Plaintext http exposes the authorization code / bearer tokens on the wire,
  // so only permit it against a loopback/local-dev issuer; everything else must
  // use https.
  if (parsed.protocol === "http:" && !isLoopbackIssuerHost(parsed.hostname)) {
    throw new Error("CLERK_ISSUER must use https (http is only allowed for localhost).");
  }
  return { issuer, clientId };
}

function normalizeRuntimeOAuthConfig(
  config: AccountOAuthConfig,
  env: NodeJS.ProcessEnv,
): AccountOAuthConfig {
  if (
    shouldIgnoreDevelopmentClerkConfiguration(env)
    && isDevelopmentOAuthConfig(config)
  ) {
    warnDevelopmentClerkIgnored();
    return normalizeOAuthConfig({
      issuer: DEFAULT_ADE_CLERK_ISSUER,
      clientId: DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID,
    });
  }
  return normalizeOAuthConfig(config);
}

function normalizeOptionalOAuthConfig(args: {
  present: boolean;
  issuer: unknown;
  clientId: unknown;
}): AccountOAuthConfig | null {
  if (!args.present) return null;
  const issuer = readNonEmptyString(args.issuer);
  const clientId = readNonEmptyString(args.clientId);
  if (!issuer || !clientId) {
    throw new Error(`${BRAND.NAME} account OAuth context was incomplete.`);
  }
  return normalizeOAuthConfig({ issuer, clientId });
}

function normalizeDeviceBridgeUrl(rawUrl: string): string {
  const normalized = rawUrl.trim().replace(/\/+$/, "");
  if (!normalized) {
    throw new Error(
      `${BRAND.NAME} account device login is not configured. Set ADE_ACCOUNT_DIRECTORY_URL in ${BRAND.NAME} project secrets or the daemon environment.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("ADE_ACCOUNT_DIRECTORY_URL must be a valid HTTP(S) URL.");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackIssuerHost(parsed.hostname))) {
    throw new Error("ADE_ACCOUNT_DIRECTORY_URL must use https (http is only allowed for localhost).");
  }
  return normalized;
}

export function derivePkceChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

function encodeAuthorizeQuery(entries: Array<[string, string]>): string {
  return entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

function buildAuthorizeUrl(args: {
  config: AccountOAuthConfig;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  /** Show Clerk's sign-in form even when the browser holds a Clerk session. */
  forceLogin?: boolean;
}): string {
  const query = encodeAuthorizeQuery([
    ["response_type", "code"],
    ["client_id", args.config.clientId],
    ["redirect_uri", args.redirectUri],
    ["code_challenge", args.codeChallenge],
    ["code_challenge_method", "S256"],
    ["state", args.state],
    ["scope", "openid profile email offline_access"],
    ...(args.forceLogin ? ([["prompt", "login"]] as Array<[string, string]>) : []),
  ]);
  return `${args.config.issuer}/oauth/authorize?${query}`;
}

/**
 * The page the browser opens. For ADE's production Clerk app that is ADE
 * Web's own sign-in card (`/sign-in`), which signs the person in and then goes
 * on to `authorizeUrl`; ADE Web accepts only that app's client id, so any other
 * configuration (development Clerk, a custom issuer) opens Clerk's page as
 * before.
 */
function signInPageUrl(config: AccountOAuthConfig, authorizeUrl: string): string {
  const production = config.issuer.replace(/\/+$/, "") === DEFAULT_ADE_CLERK_ISSUER
    && config.clientId === DEFAULT_ADE_CLERK_OAUTH_CLIENT_ID;
  return production ? buildWebClientSignInUrl(authorizeUrl) : authorizeUrl;
}

function isMatchingState(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length
    && timingSafeEqual(actualBytes, expectedBytes);
}

function closeServer(server: Server): void {
  try {
    server.close();
  } catch {
    // The listener may already be closed by a completed callback.
  }
}

function respondHtml(response: ServerResponse, statusCode: number, html: string): void {
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    connection: "close",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  response.end(html);
}

function decodeAccountClaims(accessToken: string): {
  userId: string | null;
  email: string | null;
  name: string | null;
  provider: AccountIdentityProvider | null;
  imageUrl: string | null;
} {
  try {
    const claims = decodeJwtPayload(accessToken);
    if (!claims) {
      return { userId: null, email: null, name: null, provider: null, imageUrl: null };
    }
    const givenName = readNonEmptyString(claims.given_name ?? claims.first_name);
    const familyName = readNonEmptyString(claims.family_name ?? claims.last_name);
    const derivedName = [givenName, familyName].filter(Boolean).join(" ") || null;
    return {
      userId: readNonEmptyString(claims.sub),
      email: readNonEmptyString(claims.email ?? claims.primary_email ?? claims.email_address),
      name: readNonEmptyString(claims.name) ?? derivedName,
      provider: readIdentityProvider(
        claims.provider ?? claims.identity_provider ?? claims.idp,
      ),
      imageUrl: readNonEmptyString(claims.picture ?? claims.image_url ?? claims.avatar_url),
    };
  } catch {
    return { userId: null, email: null, name: null, provider: null, imageUrl: null };
  }
}

/**
 * The last stored session string `parseStoredSession` read, and its result.
 * Every account status read parses the stored session, and the brain reads
 * status many times a minute while the credential stays the same.
 */
let lastParsedSession: { raw: string; record: AccountSessionRecord | null } | null = null;

/** The stored session record for `raw`; the same string parses once. */
function parseStoredSession(raw: string | null | undefined): AccountSessionRecord | null {
  if (!raw?.trim()) return null;
  if (lastParsedSession?.raw !== raw) {
    lastParsedSession = { raw, record: parseStoredSessionUncached(raw) };
  }
  const record = lastParsedSession.record;
  // A copy, so a caller that edits its record cannot change the next read's.
  return record ? { ...record } : null;
}

function parseStoredSessionUncached(raw: string): AccountSessionRecord | null {
  try {
    const parsed = asRecord(JSON.parse(raw));
    const accessToken = readNonEmptyString(parsed.accessToken);
    const expiresAt = readNonEmptyString(parsed.expiresAt);
    const obtainedAt = readNonEmptyString(parsed.obtainedAt);
    if (!accessToken || !expiresAt || !obtainedAt) return null;
    const claims = decodeAccountClaims(accessToken);
    const storedUserId = readNonEmptyString(parsed.userId);
    if (storedUserId && claims.userId && storedUserId !== claims.userId) return null;
    // `needsReauth` alone is enough to condemn the record: a marker written by a
    // future/older peer without a parsable timestamp must still be honored.
    const rejectedAt = readNonEmptyString(parsed.rejectedAt)
      ?? (parsed.needsReauth === true ? obtainedAt : null);
    const rejectedReason = readNonEmptyString(parsed.rejectedReason);
    const storedOAuthConfig = asRecord(parsed.oauthConfig);
    const oauthConfig = normalizeOptionalOAuthConfig({
      present: Object.prototype.hasOwnProperty.call(parsed, "oauthConfig"),
      issuer: storedOAuthConfig.issuer,
      clientId: storedOAuthConfig.clientId,
    });
    return {
      accessToken,
      refreshToken: readNonEmptyString(parsed.refreshToken),
      tokenType: readNonEmptyString(parsed.tokenType) ?? "Bearer",
      expiresAt,
      obtainedAt,
      userId: storedUserId ?? claims.userId,
      email: readNonEmptyString(parsed.email),
      name: readNonEmptyString(parsed.name),
      provider: readIdentityProvider(parsed.provider),
      imageUrl: readNonEmptyString(parsed.imageUrl),
      authSource: readAuthSource(parsed.authSource),
      ...(parsed.suppressEnvCredential === true ? { suppressEnvCredential: true } : {}),
      ...(oauthConfig ? { oauthConfig } : {}),
      ...(rejectedAt ? { rejectedAt, needsReauth: true as const } : {}),
      ...(rejectedAt && rejectedReason ? { rejectedReason } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Stable, non-reversible identifier for a refresh-token generation.
 *
 * Used by the rotation journal and by every audit log line, so an operator can
 * follow one grant across processes without any token material reaching a log
 * file or a journal entry.
 */
export function accountTokenGeneration(token: string | null | undefined): string | null {
  const normalized = token?.trim();
  if (!normalized) return null;
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 12);
}

/**
 * Which process this is, for attributed audit logging.
 *
 * The brain is `ade serve`; the desktop is Electron proper (its own child
 * processes run with ELECTRON_RUN_AS_NODE=1 and are the brain or a CLI);
 * everything else is an `ade` invocation.
 */
export function deriveAccountSessionMutationSource(
  env: NodeJS.ProcessEnv,
  argv: readonly string[] = process.argv,
): AccountSessionMutationSource | null {
  const explicit = readNonEmptyString(env.ADE_ACCOUNT_SESSION_SOURCE)?.toLowerCase();
  if (explicit === "brain" || explicit === "cli" || explicit === "desktop") return explicit;
  if (argv.slice(1).includes("serve")) return "brain";
  if (process.versions.electron && env.ELECTRON_RUN_AS_NODE !== "1") return "desktop";
  return "cli";
}

async function postTokenForm(args: {
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  tokenUrl: string;
  body: Record<string, string>;
  signal?: AbortSignal;
}): Promise<TokenResponse> {
  const response = await args.fetchImpl(args.tokenUrl, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(args.body).toString(),
    signal: args.signal,
  });
  const payload = asRecord(await response.json().catch(() => ({})));
  if (!response.ok) {
    const oauthErrorCode = readNonEmptyString(payload.error);
    const message = readNonEmptyString(payload.error_description)
      ?? oauthErrorCode
      ?? `${BRAND.NAME} account token request failed (${response.status}).`;
    throw new AccountTokenRequestError(message, oauthErrorCode, response.status);
  }
  const accessToken = readNonEmptyString(payload.access_token);
  const expiresInSec = readPositiveNumber(payload.expires_in);
  if (!accessToken || expiresInSec == null) {
    throw new Error(`${BRAND.NAME} account token response was missing required fields.`);
  }
  return {
    accessToken,
    refreshToken: readNonEmptyString(payload.refresh_token),
    tokenType: readNonEmptyString(payload.token_type) ?? "Bearer",
    expiresInSec,
  };
}

function toStatus(record: AccountSessionRecord | null): AccountAuthStatus {
  const signedIn = Boolean(record?.accessToken && record.userId);
  const expiresAt = record
    ? accessTokenExpiresAt(record.accessToken) ?? record.expiresAt
    : null;
  return {
    // A usable account session always has a stable verified subject. Never
    // expose a half-session as signed in: account-owned trust is keyed by this
    // identity throughout the directory, relay, and pairing flows.
    signedIn,
    userId: signedIn ? record?.userId ?? null : null,
    email: signedIn ? record?.email ?? null : null,
    name: signedIn ? record?.name ?? null : null,
    expiresAt: signedIn ? expiresAt : null,
    source: signedIn && record ? record.authSource ?? "loopback" : null,
    ...(signedIn && record?.provider ? { provider: record.provider } : {}),
    ...(signedIn && record?.imageUrl ? { imageUrl: record.imageUrl } : {}),
  };
}

/**
 * Whether this machine is still THIS user's, even though the session cannot be
 * used right now.
 *
 * `signedIn` answers "can I call the API"; this answers "is this still their
 * machine". The two are only the same for a deliberate sign-out. An expired
 * grant or an unreadable credential store is an accident, and reading it as a
 * sign-out is what took every remote route to a paired machine down with a
 * token problem. Reachability that a paired device already has must survive it;
 * anything that needs a live token must still gate on `signedIn`.
 */
export function accountSessionRetainsMachineOwnership(
  status: Pick<AccountAuthStatus, "signedIn" | "userId" | "sessionState">,
): boolean {
  if (status.signedIn) return Boolean(status.userId?.trim());
  return status.sessionState === "expired" || status.sessionState === "unreadable";
}

/**
 * How long an unchanged sign-in state skips the analytics identity sync. Each
 * sync is synchronous file work in `~/.ade/secrets` (a lock file and a state
 * read, or an existence check), and `account.status` runs it on every read: on
 * Windows one such call can wait seconds behind an antivirus scan. Re-running
 * it once a minute still retries an attempt that found the state file locked.
 */
const ANALYTICS_IDENTITY_RECHECK_MS = 60_000;
const lastAnalyticsIdentitySync = new WeakMap<AccountAnalyticsIdentity, { key: string; at: number }>();

export function syncAccountAnalyticsIdentity(
  status: AccountAuthStatus,
  analytics?: AccountAnalyticsIdentity,
): AccountAuthStatus {
  if (!analytics) return status;
  const key = status.signedIn ? `user:${status.userId ?? ""}` : "signed-out";
  const last = lastAnalyticsIdentitySync.get(analytics);
  const now = Date.now();
  if (last && last.key === key && now - last.at < ANALYTICS_IDENTITY_RECHECK_MS) return status;
  lastAnalyticsIdentitySync.set(analytics, { key, at: now });
  if (status.signedIn) {
    analytics.identifyAccount(status.userId);
  } else {
    analytics.resetAccountIdentity();
  }
  return status;
}

export function createAccountActionDomainService(
  service: AccountAuthService,
  analytics?: AccountAnalyticsIdentity,
): AccountActionDomainService {
  return {
    startLogin: () => service.startLogin(),
    pollLogin: async (args) => {
      const result = await service.pollLogin(readNonEmptyString(args?.sessionId) ?? "");
      syncAccountAnalyticsIdentity(result.authStatus, analytics);
      return result;
    },
    startDeviceLogin: (args) => service.startDeviceLogin({
      ignoreEnvCredential: args?.ignoreEnvCredential === true,
      retryUnreachableForMs: readDeviceStartRetryMs(args?.retryUnreachableForMs),
    }),
    pollDeviceLogin: async (args) => {
      const result = await service.pollDeviceLogin(readNonEmptyString(args?.sessionId) ?? "");
      syncAccountAnalyticsIdentity(result.authStatus, analytics);
      return result;
    },
    status: () => syncAccountAnalyticsIdentity(service.getStatus(), analytics),
    cancelLogin: (args) => service.cancelLogin(readNonEmptyString(args?.sessionId) ?? ""),
    signOut: () => {
      const status = service.signOut();
      analytics?.resetAccountIdentity();
      return status;
    },
    getToken: () => service.getAccessToken(),
    createToken: () => service.createToken(),
  };
}

export async function callAccountAction(args: {
  service: AccountAuthService;
  analytics?: AccountAnalyticsIdentity;
  action: string;
  actionArgs?: Record<string, unknown>;
}): Promise<{
  domain: "account";
  action: string;
  result: unknown;
  statusHints: Record<string, never>;
}> {
  const action = args.action as AccountActionName;
  const domain = createAccountActionDomainService(args.service, args.analytics);
  if (!ACCOUNT_ACTION_NAMES.includes(action)) {
    throw new Error(`Action 'account.${args.action}' is not callable.`);
  }
  const actionArgs = args.actionArgs ?? {};
  let result: unknown;
  if (action === "pollLogin") {
    result = await domain.pollLogin({ sessionId: readNonEmptyString(actionArgs.sessionId) ?? undefined });
  } else if (action === "pollDeviceLogin") {
    result = await domain.pollDeviceLogin({ sessionId: readNonEmptyString(actionArgs.sessionId) ?? undefined });
  } else if (action === "startLogin") {
    result = await domain.startLogin();
  } else if (action === "startDeviceLogin") {
    result = await domain.startDeviceLogin({
      ignoreEnvCredential: actionArgs.ignoreEnvCredential === true,
      retryUnreachableForMs: readDeviceStartRetryMs(actionArgs.retryUnreachableForMs),
    });
  } else if (action === "status") {
    result = domain.status();
  } else if (action === "cancelLogin") {
    domain.cancelLogin({ sessionId: readNonEmptyString(actionArgs.sessionId) ?? undefined });
    result = domain.status();
  } else if (action === "signOut") {
    result = domain.signOut();
  } else if (action === "getToken") {
    result = await domain.getToken();
  } else {
    result = await domain.createToken();
  }
  return { domain: "account", action: args.action, result, statusHints: {} };
}

/**
 * Fetches a fresh access token from the one process allowed to exchange the
 * refresh credential. Implemented by every non-brain process; see the
 * `refreshBroker` option below for why.
 */
export type AccountRefreshBroker = {
  /**
   * Resolves to a current access token, resolves to null when no broker is
   * reachable right now, or rejects for a reachable broker failure.
   *
   * A rejection must mean "ask again later", never "the session is gone". The
   * broker sees only transport failures; it cannot observe the issuer, so it is
   * never entitled to condemn a session.
   */
  getAccessToken(options: { forceRefresh: boolean; signal?: AbortSignal }): Promise<string | null>;
};

/**
 * The brain could not be asked for a token. Transient by definition, and
 * deliberately distinct from an expired or rejected session: the stored record
 * is untouched, so the next attempt can succeed with no user action.
 *
 * This is the same class of event as an unreachable issuer, and gets the same
 * treatment — an offline machine stays signed in with a stale token for as long
 * as it takes.
 */
export class AccountRefreshUnavailableError extends Error {
  readonly transient = true as const;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AccountRefreshUnavailableError";
  }
}

/**
 * Whether a thrown token read is worth retrying soon, with no user action: the
 * network or the issuer failed, or another process holds the refresh. A
 * definitive `invalid_grant` marks the session `expired` before it throws, so
 * a caller that re-reads the status sees that first; the `invalid_grant` that
 * reaches here with the session still usable is the inconclusive one. Anything
 * else (an unusable `ADE_ACCOUNT_TOKEN`, a session with no refresh token) will
 * fail the same way next time.
 */
export function isTransientAccountTokenError(error: unknown): boolean {
  if (error instanceof AccountRefreshUnavailableError) return true;
  if (error instanceof AccountTokenRequestError) {
    return error.status >= 500 || error.status === 429 || error.oauthErrorCode === "invalid_grant";
  }
  // fetch() reports a network failure as a TypeError ("fetch failed"), and an
  // aborted or timed-out request by name.
  return error instanceof TypeError
    || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
}

export function createAccountAuthService(args: {
  credentialStore: SyncCredentialStore;
  getOAuthConfig: () => AccountOAuthConfig | Promise<AccountOAuthConfig>;
  getDeviceBridgeUrl?: () => string | Promise<string>;
  /**
   * Delegates the refresh exchange to the machine brain instead of running it
   * here. Set on every process that is **not** the brain.
   *
   * The refresh token is single-use and rotating. Three processes on one
   * machine — desktop, brain, and CLI — each holding it and each refreshing is
   * what produced every sign-out this machine has ever had: the loser of the
   * race receives `invalid_grant` and marks a live session dead. The rotation
   * journal below narrows that window but cannot close it, because two
   * processes can still both be legitimately entitled to exchange.
   *
   * A broker removes the race by construction rather than by timing: exactly
   * one process ever POSTs the credential. A broker that reports no brain at
   * this instant returns null, which safely selects the local path because no
   * competing brain is available; a broker that was reachable but failed still
   * raises `AccountRefreshUnavailableError` and leaves the stored session
   * untouched.
   *
   * Read at call time, not at construction. `getSharedAccountAuthService`
   * caches one service per secrets directory, so the first caller to ask for it
   * fixes its options for the whole process — and on desktop that first caller
   * can run before the runtime pool exists. A getter lets the desktop install
   * the broker when it is genuinely ready without racing its own startup.
   */
  getRefreshBroker?: () => AccountRefreshBroker | null;
  /**
   * This machine's sync machine key — the same identity the account directory
   * files it under. Sent when a device login starts so the grant minted at the
   * end of that sign-in can be bound to this machine and no other. Optional:
   * without it the login still works and the grant path is simply unavailable.
   */
  getMachineKey?: () => string | null;
  /**
   * This computer's display name, with its channel (for example "MacBook Pro ·
   * Alpha"). Sent when a device login starts so the browser page can say which
   * computer asked. When it is missing or fails, the host name is sent instead.
   */
  getMachineName?: () => Promise<string | null> | string | null;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  deviceBridgeRequestTimeoutMs?: number;
  userinfoRequestTimeoutMs?: number;
  refreshRotationWaitMs?: number;
  refreshRotationPollMs?: number;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  randomBytes?: (size: number) => Buffer;
  randomUUID?: () => string;
  logger?: AccountAuthLogger;
  /** Overrides the derived brain/cli/desktop attribution on audit log lines. */
  sessionMutationSource?: AccountSessionMutationSource | null;
  /** Overrides `process.pid` on audit log lines and journal entries. */
  pid?: number;
  /**
   * Whether a journaled pid is still running. Tests inject this so a fixture
   * pid cannot be mistaken for a live peer on the host.
   */
  pidAlive?: (pid: number) => boolean;
}): AccountAuthService {
  const fetchImpl = args.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = args.now ?? Date.now;
  const randomBytes = args.randomBytes ?? nodeRandomBytes;
  const randomUUID = args.randomUUID ?? nodeRandomUUID;
  const logger = args.logger ?? { info: () => {}, warn: () => {} };
  const env = args.env ?? process.env;
  const requestedDeviceBridgeTimeoutMs = args.deviceBridgeRequestTimeoutMs;
  const deviceBridgeRequestTimeoutMs = typeof requestedDeviceBridgeTimeoutMs === "number"
    && Number.isFinite(requestedDeviceBridgeTimeoutMs)
    && requestedDeviceBridgeTimeoutMs > 0
    ? Math.trunc(requestedDeviceBridgeTimeoutMs)
    : DEVICE_BRIDGE_REQUEST_TIMEOUT_MS;
  const requestedUserinfoTimeoutMs = args.userinfoRequestTimeoutMs;
  const userinfoRequestTimeoutMs = typeof requestedUserinfoTimeoutMs === "number"
    && Number.isFinite(requestedUserinfoTimeoutMs)
    && requestedUserinfoTimeoutMs > 0
    ? Math.trunc(requestedUserinfoTimeoutMs)
    : USERINFO_REQUEST_TIMEOUT_MS;
  const refreshRotationWaitMs = typeof args.refreshRotationWaitMs === "number"
    && Number.isFinite(args.refreshRotationWaitMs)
    && args.refreshRotationWaitMs >= 0
    ? Math.trunc(args.refreshRotationWaitMs)
    : REFRESH_ROTATION_WAIT_MS;
  const refreshRotationPollMs = typeof args.refreshRotationPollMs === "number"
    && Number.isFinite(args.refreshRotationPollMs)
    && args.refreshRotationPollMs > 0
    ? Math.trunc(args.refreshRotationPollMs)
    : REFRESH_ROTATION_POLL_MS;
  const sharedRefreshTimeoutMs = Math.max(
    SHARED_REFRESH_TIMEOUT_MS,
    refreshRotationWaitMs * 2 + SHARED_REFRESH_ROTATION_HEADROOM_MS,
  );
  const resolveRefreshBroker = (): AccountRefreshBroker | null => args.getRefreshBroker?.() ?? null;
  const pendingSessions = new Map<string, PendingLoginSession>();
  /**
   * Expired browser sign-ins whose port still shows the expired page
   * (`EXPIRED_CALLBACK_PAGE_MS`), with the timer that closes them. Closing one
   * early clears its timer too: the timer holds the `Server` and the sign-in's
   * closure, and an expired session leaves the map people poll.
   */
  const expiredCallbackServers = new Map<Server, ReturnType<typeof setTimeout>>();
  const closeExpiredCallbackServers = (): void => {
    for (const [server, timer] of expiredCallbackServers) {
      clearTimeout(timer);
      closeServer(server);
    }
    expiredCallbackServers.clear();
  };
  const pendingDeviceSessions = new Map<string, PendingDeviceLoginSession>();
  const devicePollsInFlight = new Map<string, Promise<AccountDeviceLoginPollResult>>();
  let refreshInFlight: Promise<AccountSessionRecord | null> | null = null;
  let envRefreshInFlight: Promise<string> | null = null;
  let envSession: AccountSessionRecord | null = null;
  let envSessionCredential: string | null = null;
  let envRefreshToken: string | null = null;
  let envCredentialEpoch = 0;
  let authEpoch = 0;
  /**
   * Single-use pairing grant from the last completed device sign-in, held only
   * until this machine's publisher spends it (or it expires). The local expiry
   * mirrors the directory's, so a grant the server would already refuse is
   * never put on the wire.
   */
  let pairingGrant: { value: string; expiresAtMs: number } | null = null;
  let sessionReadState: AccountSessionReadState = "missing";
  let sessionReadFailureReason: AccountSessionReadFailureReason | null = null;
  const setSessionReadState = (
    state: AccountSessionReadState,
    reason: AccountSessionReadFailureReason | null = null,
  ): void => {
    sessionReadState = state;
    sessionReadFailureReason = state === "unreadable" ? reason : null;
  };
  let lastObservedSignedIn: boolean | null = null;
  let lastObservedUserId: string | null = null;
  let locallyRejectedSessionRaw: string | null = null;
  /**
   * A refreshed sign-in the store refused to save (on Windows, another program
   * can hold the file), with the stored bytes it replaces. Those hold a spent
   * refresh token, so this record stands in for them until a save works.
   */
  let unsavedRotation: {
    record: AccountSessionRecord;
    replacesRaw: string;
    nextSaveAtMs: number;
  } | null = null;
  /**
   * Why the locally-rejected raw record is rejected. A grant the provider
   * condemned reads as `expired` (offer sign-in, say why); development material
   * a packaged build refuses reads as plain `signed_out`, exactly as before.
   */
  let locallyRejectedSessionState: Extract<AccountSessionState, "expired" | "signed_out"> = "signed_out";
  /** Whether the last read observed a persisted record marked needs-re-auth. */
  let storedSessionRejected = false;
  const signedInListeners = new Set<() => void>();
  const signedOutListeners = new Set<(event?: AccountSignOutOptions) => void>();
  const mutationPid = typeof args.pid === "number" && Number.isSafeInteger(args.pid)
    ? args.pid
    : process.pid;
  const mutationSource = args.sessionMutationSource === undefined
    ? deriveAccountSessionMutationSource(env)
    : args.sessionMutationSource;

  /**
   * One attributed line per mutation of the machine-shared session record.
   *
   * The 2026-08-05 "randomly signed out" incident had an empty account.* log:
   * the deletion that erased the session for every process on the machine left
   * no trace at all. Every write, rotation, rejection and sign-out now names
   * itself, its reason, its process, and the token generation it acted on.
   */
  const logSessionMutation = (entry: {
    action: AccountSessionMutationAction;
    reason: string;
    level?: "info" | "warn";
    oauthErrorCode?: string | null;
    tokenGeneration?: string | null;
    outcome?: string;
  }): void => {
    const meta: Record<string, unknown> = {
      action: entry.action,
      reason: entry.reason,
      pid: mutationPid,
      source: mutationSource,
      tokenGeneration: entry.tokenGeneration ?? null,
    };
    if (entry.oauthErrorCode) meta.oauthErrorCode = entry.oauthErrorCode;
    if (entry.outcome) meta.outcome = entry.outcome;
    if (entry.level === "warn") logger.warn("account.session_mutation", meta);
    else logger.info("account.session_mutation", meta);
  };

  /**
   * Reports a credential write that threw, and swallows it.
   *
   * Every caller below is already handling something else — a rejected grant, a
   * development credential, a completed refresh — and the store failing is not
   * a reason to lose that outcome or to replace the error the caller is about
   * to raise. Each of them has a documented degraded path for "not written".
   */
  const warnSessionWriteFailed = (reason: string, error: unknown): void => {
    logger.warn("account.session_write_failed", {
      reason,
      pid: mutationPid,
      source: mutationSource,
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const readRawEnvCredential = (): string | null => readNonEmptyString(env[ACCOUNT_TOKEN_ENV_KEY]);

  const resolveOAuthConfig = async (): Promise<AccountOAuthConfig> =>
    normalizeRuntimeOAuthConfig(await args.getOAuthConfig(), env);

  const resetEnvSessionIfCredentialChanged = (
    credential: string,
    inspected: EnvCredential,
  ): void => {
    if (envSessionCredential === credential) return;
    envCredentialEpoch += 1;
    envSessionCredential = credential;
    envSession = null;
    envRefreshInFlight = null;
    envRefreshToken = inspected.kind === "refresh_token" ? inspected.token : null;
  };

  const rejectDevelopmentEnvCredential = (inspected: EnvCredential): boolean => {
    const oauthConfig = inspected.kind === "refresh_token" ? inspected.oauthConfig : null;
    if (!shouldRejectDevelopmentAccountMaterial({
      env,
      accessToken: inspected.kind === "invalid" ? null : inspected.token,
      oauthConfig,
    })) {
      return false;
    }
    if (envSession || envRefreshInFlight) envCredentialEpoch += 1;
    envSession = null;
    envRefreshInFlight = null;
    envRefreshToken = null;
    warnDevelopmentClerkIgnored();
    return true;
  };

  const readAcceptedEnvCredential = (): {
    credential: string;
    inspected: EnvCredential;
  } | null => {
    const credential = readRawEnvCredential();
    if (!credential) return null;
    const inspected = inspectEnvCredential(credential);
    resetEnvSessionIfCredentialChanged(credential, inspected);
    return rejectDevelopmentEnvCredential(inspected)
      ? null
      : { credential, inspected };
  };

  const envCredentialStatus = (inspected: EnvCredential): AccountAuthStatus => {
    if (envSession) return { ...currentStatus(envSession), source: "env-token" };
    const isAccessToken = inspected.kind === "access_token";
    const accessToken = inspected.kind === "access_token" ? inspected.token : null;
    const expiresAt = accessToken ? accessTokenExpiresAt(accessToken) : null;
    const claims = expiresAt && accessToken
      ? decodeAccountClaims(accessToken)
      : { userId: null, email: null, name: null, provider: null, imageUrl: null };
    const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
    return withSessionState({
      signedIn: isAccessToken
        && Boolean(claims.userId)
        && Number.isFinite(expiresAtMs)
        && expiresAtMs > now(),
      userId: claims.userId,
      email: claims.email,
      name: claims.name,
      expiresAt,
      source: "env-token",
      ...(claims.provider ? { provider: claims.provider } : {}),
      ...(claims.imageUrl ? { imageUrl: claims.imageUrl } : {}),
    });
  };

  const rotationJournal = createRotationJournal({
    credentialStore: args.credentialStore,
    now,
    pid: mutationPid,
    source: mutationSource,
    log: logSessionMutation,
    ...(args.pidAlive ? { pidAlive: args.pidAlive } : {}),
  });

  /** Why the account signed this computer out, or null. Never throws. */
  const readSignedOutNotice = (): AccountSignedOutNotice | null => {
    try {
      const raw = args.credentialStore.getSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const reason = parsed.reason === "removed_from_account" || parsed.reason === "removed_here"
        ? parsed.reason
        : null;
      if (!reason) return null;
      const removedAt = typeof parsed.removedAt === "string" && Number.isFinite(Date.parse(parsed.removedAt))
        ? parsed.removedAt
        : null;
      return { reason, removedAt };
    } catch {
      return null;
    }
  };

  /** Record (or, with null, forget) which sign-in's grant the server already holds. Never throws. */
  const writeGrantEscrowMarker = (
    marker: { userId: string | null; via: "device" | "upload"; machineKey?: string } | null,
  ): void => {
    try {
      if (marker) args.credentialStore.setSync(ACCOUNT_GRANT_ESCROW_KEY, JSON.stringify(marker));
      else args.credentialStore.deleteSync(ACCOUNT_GRANT_ESCROW_KEY);
    } catch (error) {
      logger.warn("account.grant_escrow_marker_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const writeSignedInAt = (): void => {
    try {
      args.credentialStore.setSync(ACCOUNT_SIGNED_IN_AT_KEY, String(now()));
    } catch (error) {
      logger.warn("account.signed_in_at_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const readSignedInAt = (): number | null => {
    try {
      const value = Number(args.credentialStore.getSync(ACCOUNT_SIGNED_IN_AT_KEY));
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  };

  const readGrantEscrowMarker = (): { userId: string | null; via: string; machineKey: string | null } | null => {
    try {
      const raw = args.credentialStore.getSync(ACCOUNT_GRANT_ESCROW_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return {
        userId: typeof parsed.userId === "string" ? parsed.userId : null,
        via: typeof parsed.via === "string" ? parsed.via : "",
        machineKey: typeof parsed.machineKey === "string" ? parsed.machineKey : null,
      };
    } catch {
      return null;
    }
  };

  const persistSession = (
    record: AccountSessionRecord | null,
    reason: string,
    action?: AccountSessionMutationAction,
  ): void => {
    locallyRejectedSessionRaw = null;
    locallyRejectedSessionState = "signed_out";
    storedSessionRejected = false;
    if (record) {
      args.credentialStore.setSync(ACCOUNT_SESSION_CREDENTIAL_KEY, JSON.stringify(record));
      try {
        args.credentialStore.deleteSync(ACCOUNT_SIGNED_OUT_BY_USER_KEY);
        // Signed in again: why the account signed this computer out no longer applies.
        if (args.credentialStore.getSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY) != null) {
          args.credentialStore.deleteSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY);
        }
      } catch (error) {
        // Best effort: a marker left behind costs one extra sign-in form.
        logger.warn("account.signed_out_marker_failed", { op: "clear", error: error instanceof Error ? error.message : String(error) });
      }
      // A successful sign-in is the definitive end of any prior rotation: the
      // journal describes a refresh token that no longer exists.
      rotationJournal.clear("session_replaced");
    } else {
      args.credentialStore.deleteSync(ACCOUNT_SESSION_CREDENTIAL_KEY);
      rotationJournal.clear("session_removed");
    }
    lastObservedSignedIn = record != null;
    lastObservedUserId = record?.userId?.trim() || null;
    logSessionMutation({
      action: action ?? (record ? "persist" : "delete"),
      reason,
      level: record ? "info" : "warn",
      tokenGeneration: accountTokenGeneration(record?.refreshToken),
    });
  };

  const invalidateStoredSessionIfCurrent = (raw: string): void => {
    let erased = false;
    // Atomic compare-and-delete: remove only the development session we
    // observed, so a production credential a peer wrote after our read is
    // never clobbered.
    //
    // Without atomic compare-and-delete we do NOT get-then-delete — that races a
    // peer-written production replacement. The development session is simply
    // rejected on every read instead of being erased.
    if (supportsAtomicCredentialUpdate(args.credentialStore)) {
      try {
        updateCredentialKeySync(
          args.credentialStore,
          ACCOUNT_SESSION_CREDENTIAL_KEY,
          (current) => {
            if (current !== raw) return undefined;
            erased = true;
            return null;
          },
        );
      } catch (error) {
        // A write that threw is a write that did not happen. The local
        // rejection below still stops this process serving the session.
        erased = false;
        warnSessionWriteFailed("development_material_rejected", error);
      }
    }
    authEpoch += 1;
    lastObservedSignedIn = false;
    lastObservedUserId = null;
    setSessionReadState("missing");
    logSessionMutation({
      action: "delete",
      reason: "development_material_rejected",
      level: "warn",
      // The real outcome of the write, not merely whether the store claimed to
      // support one: the mutator declines when a peer replaced the record.
      outcome: erased ? "erased" : "rejected_locally",
    });
    warnDevelopmentClerkIgnored();
  };

  type AccountSessionSnapshot = {
    raw: string | null;
    session: AccountSessionRecord | null;
  };

  const readSessionSnapshot = (): AccountSessionSnapshot => {
    try {
      // A peer process may replace the credential between the read and the
      // atomic delete. Retry once so we never clear or surface that newer
      // session merely because an older development session was observed.
      const readStoredSession = (): AccountSessionSnapshot => {
        const stored = args.credentialStore.getSync(ACCOUNT_SESSION_CREDENTIAL_KEY);
        const locallyRejected = locallyRejectedSessionRaw != null && stored === locallyRejectedSessionRaw;
        const unsaved = stored != null && unsavedRotation?.replacesRaw === stored ? unsavedRotation.record : null;
        const parsed = locallyRejected ? null : unsaved ?? parseStoredSession(stored);
        // A record the provider condemned stays on disk so no process silently
        // forgets the account, but it is never a usable session: everything
        // downstream sees "no session", with `expired` as the reason why.
        const markedDead = parsed?.rejectedAt != null;
        storedSessionRejected = markedDead
          || (locallyRejected && locallyRejectedSessionState === "expired");
        const session = markedDead ? null : parsed;
        if (locallyRejected || markedDead) {
          setSessionReadState("missing");
        } else if (stored == null) {
          const storeUnreadable = args.credentialStore.getLastReadState?.() === "unreadable";
          setSessionReadState(
            storeUnreadable ? "unreadable" : "missing",
            storeUnreadable
              ? args.credentialStore.getLastReadFailureReason?.() ?? null
              : null,
          );
        } else {
          setSessionReadState(session ? "available" : "unreadable", "session_parse");
        }
        return { raw: stored, session };
      };

      const observed = readStoredSession();
      if (!observed.session || !observed.raw) return observed;
      if (!shouldRejectDevelopmentAccountMaterial({
        env,
        accessToken: observed.session.accessToken,
        oauthConfig: observed.session.oauthConfig,
      })) {
        return observed;
      }

      invalidateStoredSessionIfCurrent(observed.raw);
      const retry = readStoredSession();
      if (!retry.session || !retry.raw) return { raw: retry.raw, session: null };
      if (shouldRejectDevelopmentAccountMaterial({
        env,
        accessToken: retry.session.accessToken,
        oauthConfig: retry.session.oauthConfig,
      })) {
        setSessionReadState("missing");
        return { raw: retry.raw, session: null };
      }
      return retry;
    } catch (error) {
      setSessionReadState("unreadable", "read_error");
      logger.warn("account.session_read_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return { raw: null, session: null };
    }
  };

  const readSession = (): AccountSessionRecord | null => readSessionSnapshot().session;

  /**
   * Attach the reason `signedIn: false` is false. Additive only — `signedIn`
   * keeps its exact previous meaning for every existing consumer.
   */
  const withSessionState = (status: AccountAuthStatus): AccountAuthStatus => ({
    ...status,
    sessionState: status.signedIn
      ? "active"
      : sessionReadState === "unreadable"
        ? "unreadable"
        : storedSessionRejected
          ? "expired"
          : "signed_out",
  });

  const currentStatus = (record: AccountSessionRecord | null): AccountAuthStatus =>
    withSessionState(toStatus(record));

  /**
   * Mark the exact rejected record needs-re-auth IN PLACE. Never delete it.
   *
   * Deleting was the 2026-08-05 incident: one process losing a rotating grant
   * erased the shared credential, so the desktop, the brain and the CLI all
   * went from "signed in" to "no account" at once, and the host dropped its
   * relay tunnel and directory row with it. The record survives instead — every
   * process renders a deliberate "signed out — sign in again", `getStatus()`
   * reports `expired`, and the next successful sign-in overwrites the marker.
   */
  const markStoredSessionRejectedIfExact = (
    raw: string,
    session: AccountSessionRecord,
    oauthErrorCode: string | null,
  ): boolean => {
    unsavedRotation = null;
    locallyRejectedSessionRaw = raw;
    locallyRejectedSessionState = "expired";
    storedSessionRejected = true;
    const rejected: AccountSessionRecord = {
      ...session,
      rejectedAt: new Date(now()).toISOString(),
      needsReauth: true,
      ...(oauthErrorCode ? { rejectedReason: oauthErrorCode } : {}),
    };
    let marked = false;
    // Compare-and-swap on the exact bytes we were rejected for: a replacement
    // a peer persisted after our read must never be condemned.
    //
    // Without compare-and-swap the marker cannot be written safely, but this
    // process must still stop serving the dead grant. It is rejected on every
    // local read instead — which is also what a failed write leaves behind.
    if (supportsAtomicCredentialUpdate(args.credentialStore)) {
      try {
        updateCredentialKeySync(
          args.credentialStore,
          ACCOUNT_SESSION_CREDENTIAL_KEY,
          (current) => {
            if (current !== raw) return undefined;
            marked = true;
            return JSON.stringify(rejected);
          },
        );
      } catch (error) {
        marked = false;
        warnSessionWriteFailed("refresh_grant_rejected", error);
      }
    }
    authEpoch += 1;
    lastObservedSignedIn = false;
    lastObservedUserId = null;
    setSessionReadState("missing");
    rotationJournal.clear("grant_rejected", storedTokenGeneration(raw));
    logSessionMutation({
      action: "mark_dead",
      reason: "refresh_grant_rejected",
      level: "warn",
      oauthErrorCode,
      tokenGeneration: accountTokenGeneration(session.refreshToken),
      outcome: marked ? "marked_needs_reauth" : "rejected_locally",
    });
    return marked;
  };

  const waitForRefreshRotation = async (
    rejected: { raw: string; session: AccountSessionRecord },
    signal?: AbortSignal,
  ): Promise<
    | { kind: "rotated"; snapshot: { raw: string; session: AccountSessionRecord } }
    | { kind: "superseded" }
    | { kind: "unchanged" }
  > => {
    let waitedMs = 0;
    while (true) {
      signal?.throwIfAborted();
      const latest = readSessionSnapshot();
      if (latest.raw !== rejected.raw) {
        if (
          latest.raw
          && latest.session?.refreshToken
          && latest.session.refreshToken !== rejected.session.refreshToken
          && latest.session.userId === rejected.session.userId
        ) {
          return {
            kind: "rotated",
            snapshot: { raw: latest.raw, session: latest.session },
          };
        }
        return { kind: "superseded" };
      }
      if (waitedMs >= refreshRotationWaitMs) return { kind: "unchanged" };
      const delayMs = Math.min(refreshRotationPollMs, refreshRotationWaitMs - waitedMs);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, delayMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(
            signal?.reason instanceof Error
              ? signal.reason
              : new DOMException("The account token request was aborted.", "AbortError"),
          );
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      waitedMs += delayMs;
    }
  };

  const notifySignedIn = (): void => {
    for (const listener of signedInListeners) {
      try {
        listener();
      } catch {
        // Account persistence has already succeeded. Observers are best-effort.
      }
    }
  };

  /**
   * Emitted when the account LEAVES this machine deliberately — this process
   * signing out, or another process (`ade logout`, the desktop app) clearing
   * the shared credential under the brain.
   *
   * Deliberately NOT emitted for an expired or rejected token. Observers use
   * this to destroy account-held state, and the vault's rule is that a
   * credential leaves on a sign-out, not on a token that needs refreshing —
   * wiping a user's synced API keys because a refresh grant lapsed would be
   * data loss dressed up as hygiene.
   */
  const notifySignedOut = (event?: AccountSignOutOptions): void => {
    for (const listener of signedOutListeners) {
      try {
        listener(event);
      } catch {
        // Sign-out has already happened. Observers are best-effort.
      }
    }
  };

  /**
   * Why a rotated session did not reach the store.
   *
   * The two failures need opposite handling and must never be collapsed into
   * one boolean. `superseded_by_peer` means the store now holds something
   * NEWER, so the caller starts over and picks it up. `write_failed` means the
   * store holds something OLDER and always will, so starting over is an
   * infinite loop — the caller serves the credential it just obtained instead.
   */
  type PersistRefreshedOutcome = "persisted" | "superseded_by_peer" | "write_failed";

  const persistRefreshedSessionIfCurrent = (
    refreshed: AccountSessionRecord,
    expectedRaw: string,
    reason: string,
    /** Generation this exchange journaled, so only our own entry is cleared. */
    journaledTokenGeneration?: string | null,
  ): PersistRefreshedOutcome => {
    if (!supportsAtomicCredentialUpdate(args.credentialStore)) {
      if (args.credentialStore.getSync(ACCOUNT_SESSION_CREDENTIAL_KEY) !== expectedRaw) {
        // A peer persisted first, but our exchange is still over — the
        // generation we journaled is spent either way. Scoped, so a peer's
        // newer entry survives. Without this the entry outlives the rotation
        // and makes the next refresh wait on a rotation nobody is running.
        // Truthiness, not `!== undefined`: an explicit null would clear the
        // journal UNSCOPED and could delete a peer's newer entry.
        if (journaledTokenGeneration) {
          rotationJournal.clear("rotation_superseded", journaledTokenGeneration);
        }
        return "superseded_by_peer";
      }
      try {
        // persistSession clears the journal on the way through.
        persistSession(refreshed, reason);
      } catch (error) {
        // Same reasoning as the atomic branch below: the exchange already spent
        // the grant, so a failed write must NOT raise and must NOT clear the
        // journal.
        warnSessionWriteFailed(reason, error);
        return "write_failed";
      }
      return "persisted";
    }

    let persisted = false;
    let writeFailed = false;
    try {
      updateCredentialKeySync(
        args.credentialStore,
        ACCOUNT_SESSION_CREDENTIAL_KEY,
        (current) => {
          if (current !== expectedRaw) return undefined;
          persisted = true;
          return JSON.stringify(refreshed);
        },
      );
    } catch (error) {
      // The exchange itself succeeded. Raising here would turn a SUCCESSFUL
      // refresh into a failed one and sign the user out of a live session.
      persisted = false;
      writeFailed = true;
      warnSessionWriteFailed(reason, error);
    }
    if (persisted) {
      lastObservedSignedIn = true;
      lastObservedUserId = refreshed.userId?.trim() || null;
      locallyRejectedSessionRaw = null;
      locallyRejectedSessionState = "signed_out";
      storedSessionRejected = false;
    }
    const outcome: PersistRefreshedOutcome = persisted
      ? "persisted"
      : writeFailed
        ? "write_failed"
        : "superseded_by_peer";
    // The replacement is durable, or the store already holds something newer:
    // either way our journaled generation has nothing left to protect, and a
    // peer's newer entry is untouched.
    //
    // NOT on `write_failed`. There the exchange spent the grant and the store
    // still holds the OLD session bytes, so the next refresh POSTs a token
    // Clerk has already consumed. The surviving entry is the ONLY thing that
    // makes the `invalid_grant` that follows non-definitive; clearing it here
    // signed the machine out of a session that was never revoked.
    if (journaledTokenGeneration && outcome !== "write_failed") {
      rotationJournal.clear(
        persisted ? "rotation_persisted" : "rotation_superseded",
        journaledTokenGeneration,
      );
    }
    logSessionMutation({
      action: "rotate",
      reason,
      tokenGeneration: accountTokenGeneration(refreshed.refreshToken),
      outcome,
    });
    return outcome;
  };

  const finishPendingSession = (
    session: PendingLoginSession,
    phase: PendingLoginSession["phase"],
    message: string | null,
  ): void => {
    session.phase = phase;
    session.message = message;
    clearTimeout(session.expiryTimer);
    // An expired session is in the map with a wait; ending it early drops both.
    expiredCallbackServers.delete(session.server);
    closeServer(session.server);
  };

  /**
   * One sign-in wins. When one completes, every other sign-in that is still
   * open on this machine ends (`ade login` runs a browser and a device sign-in
   * at once, and the desktop app can have its own open), so none of them can
   * complete a moment later and replace the session, possibly with another
   * account. A browser sign-in that was open reads as done to whoever polls
   * it, because the machine is signed in; a device sign-in is forgotten.
   */
  const endOtherSignIns = (completed: PendingLoginSession | string): void => {
    // The machine is signed in now, so "timed out, sign in again" is wrong.
    closeExpiredCallbackServers();
    for (const pending of pendingSessions.values()) {
      if (pending === completed) continue;
      if (pending.phase === "pending" || pending.phase === "exchanging") {
        finishPendingSession(pending, "signed_in", null);
      }
    }
    for (const deviceSessionId of pendingDeviceSessions.keys()) {
      if (deviceSessionId !== completed) pendingDeviceSessions.delete(deviceSessionId);
    }
  };

  const expirePendingSession = (session: PendingLoginSession): void => {
    if (session.phase !== "pending" && session.phase !== "exchanging") return;
    session.phase = "expired";
    session.message = `${BRAND.NAME} account sign-in timed out. Choose Sign in again.`;
    clearTimeout(session.expiryTimer);
    // The browser may still come back to this port (a sign-up that took
    // longer): answer it with the expired page for a while, then close. The
    // port must not keep the process alive for that.
    const { server } = session;
    server.unref();
    session.expiryTimer = setTimeout(() => {
      expiredCallbackServers.delete(server);
      closeServer(server);
    }, EXPIRED_CALLBACK_PAGE_MS);
    session.expiryTimer.unref?.();
    expiredCallbackServers.set(server, session.expiryTimer);
  };

  const pruneFinishedSessions = (): void => {
    for (const [sessionId, session] of pendingSessions) {
      if (session.phase === "pending" || session.phase === "exchanging") {
        if (session.expiresAtMs <= now()) expirePendingSession(session);
        continue;
      }
      pendingSessions.delete(sessionId);
    }
  };

  const fetchUserinfoProfile = async (
    token: TokenResponse,
    oauthConfig: AccountOAuthConfig | null,
    signal?: AbortSignal,
  ): Promise<ReturnType<typeof decodeAccountClaims> | null> => {
    if (!oauthConfig) return null;
    if (shouldRejectDevelopmentAccountMaterial({
      env,
      accessToken: token.accessToken,
      oauthConfig,
    })) {
      warnDevelopmentClerkIgnored();
      return null;
    }
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timer = setTimeout(() => {
      controller.abort(new DOMException("The account userinfo request timed out.", "TimeoutError"));
    }, userinfoRequestTimeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(`${oauthConfig.issuer}/oauth/userinfo`, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token.accessToken}`,
        },
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const profile = asRecord(await response.json().catch(() => ({})));
      const givenName = readNonEmptyString(profile.given_name ?? profile.first_name);
      const familyName = readNonEmptyString(profile.family_name ?? profile.last_name);
      const derivedName = [givenName, familyName].filter(Boolean).join(" ") || null;
      return {
        userId: readNonEmptyString(profile.sub),
        email: readNonEmptyString(
          profile.email ?? profile.primary_email ?? profile.email_address,
        ),
        name: readNonEmptyString(profile.name) ?? derivedName,
        provider: readIdentityProvider(
          profile.provider ?? profile.identity_provider ?? profile.idp,
        ),
        imageUrl: readNonEmptyString(
          profile.picture ?? profile.image_url ?? profile.avatar_url,
        ),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  };

  const buildSessionRecord = async (
    token: TokenResponse,
    previous?: AccountSessionRecord | null,
    authSource: AccountSessionRecord["authSource"] = previous?.authSource ?? "loopback",
    oauthConfig: AccountOAuthConfig | null = previous?.oauthConfig ?? null,
    options: {
      fetchUserinfo?: boolean;
      obtainedAtMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<AccountSessionRecord> => {
    if (shouldRejectDevelopmentAccountMaterial({
      env,
      accessToken: token.accessToken,
      oauthConfig,
    })) {
      warnDevelopmentClerkIgnored();
      throw new Error(
        `${BRAND.NAME} rejected development Clerk session material in this packaged build. Sign in again to use ${BRAND.NAME} production.`,
      );
    }
    const obtainedAtMs = options.obtainedAtMs ?? now();
    const claims = decodeAccountClaims(token.accessToken);
    const claimedExpiresAt = accessTokenExpiresAt(token.accessToken);
    if (
      previous?.userId
      && claims.userId
      && previous.userId !== claims.userId
    ) {
      throw new Error(`${BRAND.NAME} account refresh returned a different account identity. Sign in again.`);
    }
    const userinfo = options.fetchUserinfo === false
      ? null
      : await fetchUserinfoProfile(token, oauthConfig, options.signal);
    if (
      userinfo?.userId
      && (
        (previous?.userId && previous.userId !== userinfo.userId)
        || (claims.userId && claims.userId !== userinfo.userId)
      )
    ) {
      throw new Error(`${BRAND.NAME} account userinfo returned a different account identity. Sign in again.`);
    }
    const userId = previous?.userId ?? claims.userId ?? userinfo?.userId ?? null;
    if (!userId) {
      throw new Error(`${BRAND.NAME} account sign-in did not return a stable user identity. Sign in again.`);
    }
    return {
      accessToken: token.accessToken,
      refreshToken: token.refreshToken ?? previous?.refreshToken ?? null,
      tokenType: token.tokenType,
      // The access-token claim is authoritative when it is present. OAuth
      // expires_in can describe a broader session lifetime than the JWT that
      // is actually sent to the directory.
      expiresAt: claimedExpiresAt
        ?? new Date(obtainedAtMs + Math.trunc(token.expiresInSec * 1000)).toISOString(),
      obtainedAt: new Date(obtainedAtMs).toISOString(),
      userId,
      email: claims.email ?? userinfo?.email ?? previous?.email ?? null,
      name: claims.name ?? userinfo?.name ?? previous?.name ?? null,
      provider: claims.provider ?? userinfo?.provider ?? previous?.provider ?? null,
      imageUrl: userinfo?.imageUrl ?? claims.imageUrl ?? previous?.imageUrl ?? null,
      authSource,
      ...(previous?.suppressEnvCredential ? { suppressEnvCredential: true } : {}),
      ...(oauthConfig ? { oauthConfig } : {}),
    };
  };

  const exchangeAuthorizationCode = async (
    session: PendingLoginSession,
    code: string,
  ): Promise<AccountSessionRecord> => {
    const config = session.oauthConfig;
    const token = await postTokenForm({
      fetchImpl,
      tokenUrl: `${config.issuer}/oauth/token`,
      body: {
        grant_type: "authorization_code",
        code,
        code_verifier: session.codeVerifier,
        client_id: config.clientId,
        redirect_uri: session.redirectUri,
      },
    });
    return await buildSessionRecord(token, null, "loopback", config);
  };

  const handleLoopbackRequest = async (
    session: PendingLoginSession,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const requestUrl = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`);
    if (request.method !== "GET" || requestUrl.pathname !== "/callback") {
      respondHtml(response, 404, FAILURE_HTML);
      return;
    }
    if (session.expiresAtMs <= now()) expirePendingSession(session);
    if (session.phase === "expired") {
      respondHtml(response, 410, EXPIRED_HTML);
      return;
    }
    if (!isMatchingState(requestUrl.searchParams.get("state"), session.oauthState)) {
      respondHtml(response, 400, FAILURE_HTML);
      return;
    }
    if (session.phase !== "pending") {
      respondHtml(response, 409, session.phase === "signed_in" ? SUCCESS_HTML : FAILURE_HTML);
      return;
    }
    const oauthError = requestUrl.searchParams.get("error");
    const code = readNonEmptyString(requestUrl.searchParams.get("code"));
    if (oauthError || !code) {
      finishPendingSession(session, "error", `${BRAND.NAME} account sign-in was not completed.`);
      respondHtml(response, 400, FAILURE_HTML);
      return;
    }

    session.phase = "exchanging";
    const epochAtExchange = authEpoch;
    try {
      const record = await exchangeAuthorizationCode(session, code);
      if (
        authEpoch !== epochAtExchange
        || pendingSessions.get(session.sessionId) !== session
        || session.phase !== "exchanging"
        || session.expiresAtMs <= now()
      ) {
        // `signed_in` here means another sign-in completed during the
        // exchange and closed this one as done. That answer stands, and the
        // tab says so: the machine is signed in, so "failed, try again" would
        // send the person to a sign-in nobody needs. (The cast widens the
        // type: the compiler still believes "exchanging".)
        const closedAsDone = (session.phase as PendingLoginSession["phase"]) === "signed_in";
        if (!closedAsDone) {
          finishPendingSession(session, "error", `${BRAND.NAME} account sign-in was cancelled.`);
        }
        respondHtml(response, 409, closedAsDone ? SUCCESS_HTML : FAILURE_HTML);
        return;
      }
      persistSession(record, "loopback_login_completed");
      // A browser sign-in starts a grant the account server has not seen.
      writeGrantEscrowMarker(null);
      writeSignedInAt();
      authEpoch += 1;
      endOtherSignIns(session);
      notifySignedIn();
      finishPendingSession(session, "signed_in", null);
      logger.info("account.login_completed");
      respondHtml(response, 200, SUCCESS_HTML);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      finishPendingSession(session, "error", message);
      logger.warn("account.login_exchange_failed", { error: message });
      respondHtml(response, 502, FAILURE_HTML);
    }
  };

  const startLogin = async (): Promise<AccountLoginStartResult> => {
    if (readAcceptedEnvCredential()) {
      throw new Error("ADE_ACCOUNT_TOKEN is already providing account authentication; no interactive sign-in is required.");
    }
    pruneFinishedSessions();
    // A new attempt replaces the expired pages: their tabs now have a sign-in to go back to.
    closeExpiredCallbackServers();
    while (pendingSessions.size >= MAX_PENDING_LOGIN_SESSIONS) {
      const oldestId = pendingSessions.keys().next().value as string | undefined;
      if (!oldestId) break;
      const oldest = pendingSessions.get(oldestId);
      if (oldest) {
        finishPendingSession(oldest, "error", `${BRAND.NAME} account sign-in was replaced by a newer attempt.`);
      }
      pendingSessions.delete(oldestId);
    }

    const config = await resolveOAuthConfig();
    const codeVerifier = randomBytes(32).toString("base64url");
    const oauthState = randomBytes(32).toString("base64url");
    const sessionId = randomUUID();
    const expiresAtMs = now() + LOGIN_SESSION_TTL_MS;
    let session: PendingLoginSession | null = null;
    const server = createServer((request, response) => {
      if (!session) {
        respondHtml(response, 503, FAILURE_HTML);
        return;
      }
      void handleLoopbackRequest(session, request, response);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(0, LOOPBACK_HOST);
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      closeServer(server);
      throw new Error(`${BRAND.NAME} account loopback listener did not provide a TCP port.`);
    }
    const redirectUri = `http://${LOOPBACK_HOST}:${address.port}/callback`;
    const expiryTimer = setTimeout(() => {
      if (session) expirePendingSession(session);
    }, LOGIN_SESSION_TTL_MS);
    expiryTimer.unref?.();
    session = {
      sessionId,
      oauthConfig: config,
      codeVerifier,
      oauthState,
      redirectUri,
      expiresAtMs,
      server,
      expiryTimer,
      phase: "pending",
      message: null,
    };
    pendingSessions.set(sessionId, session);

    return {
      sessionId,
      authorizeUrl: signInPageUrl(config, buildAuthorizeUrl({
        config,
        redirectUri,
        codeChallenge: derivePkceChallenge(codeVerifier),
        state: oauthState,
        forceLogin: readSignedOutByUser(),
      })),
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  };

  const pollLogin = async (sessionId: string): Promise<AccountLoginPollResult> => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return {
        status: "error",
        message: `${BRAND.NAME} account sign-in session id is required.`,
        authStatus: currentStatus(readSession()),
      };
    }
    const session = pendingSessions.get(normalizedSessionId);
    if (!session) {
      return {
        status: "error",
        message: `${BRAND.NAME} account sign-in session was not found.`,
        authStatus: currentStatus(readSession()),
      };
    }
    if (session.expiresAtMs <= now()) expirePendingSession(session);
    if (session.phase === "pending" || session.phase === "exchanging") {
      return { status: "pending", message: null, authStatus: currentStatus(readSession()) };
    }
    pendingSessions.delete(normalizedSessionId);
    if (session.phase === "signed_in") {
      return { status: "signed_in", message: null, authStatus: currentStatus(readSession()) };
    }
    return {
      status: session.phase,
      message: session.message,
      authStatus: currentStatus(readSession()),
    };
  };

  const resolveDeviceBridgeUrl = async (): Promise<string> => {
    const rawUrl = args.getDeviceBridgeUrl
      ? await args.getDeviceBridgeUrl()
      : env.ADE_ACCOUNT_DIRECTORY_URL ?? "";
    if (shouldIgnoreDevelopmentAccountDirectoryUrl(rawUrl, env)) {
      warnDevelopmentClerkIgnored();
      return normalizeDeviceBridgeUrl(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL);
    }
    return normalizeDeviceBridgeUrl(rawUrl);
  };

  const requestDeviceBridge = (
    url: string,
    init: RequestInit,
  ): Promise<Response> => fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(deviceBridgeRequestTimeoutMs),
  });

  const startDeviceLogin = async (
    options: DeviceLoginStartOptions = {},
  ): Promise<AccountDeviceLoginStartResult> => {
    if (readAcceptedEnvCredential() && !options.ignoreEnvCredential) {
      throw new Error("ADE_ACCOUNT_TOKEN is already providing account authentication; no interactive sign-in is required.");
    }
    for (const [sessionId, session] of pendingDeviceSessions) {
      if (session.expiresAtMs <= now()) pendingDeviceSessions.delete(sessionId);
    }
    while (pendingDeviceSessions.size >= MAX_PENDING_LOGIN_SESSIONS) {
      const oldestId = pendingDeviceSessions.keys().next().value as string | undefined;
      if (!oldestId) break;
      pendingDeviceSessions.delete(oldestId);
    }
    const deviceSecret = randomBytes(32).toString("base64url");
    const bridgeUrl = await resolveDeviceBridgeUrl();
    let machineKey: string | null = null;
    try {
      machineKey = args.getMachineKey?.()?.trim() || null;
    } catch {
      // An unreadable machine identity costs the grant, never the sign-in.
      machineKey = null;
    }
    let machineName: string | null = null;
    try {
      machineName = (await args.getMachineName?.())?.trim() || null;
    } catch {
      // The name only labels the browser page; it never blocks a sign-in.
      machineName = null;
    }
    // The page names the computer that asked, so a name always goes: the host
    // name when the display name cannot be read.
    if (!machineName) {
      try {
        machineName = osHostname().trim() || null;
      } catch {
        machineName = null;
      }
    }
    const requestBody = JSON.stringify({
      device_secret: deviceSecret,
      ...(machineKey ? { machine_key: machineKey } : {}),
      ...(machineName ? { machine_name: machineName } : {}),
    });
    const { response, payload } = await requestDeviceCodeWithRetry({
      request: requestDeviceBridge,
      url: `${bridgeUrl}/device/code`,
      body: requestBody,
      retryUnreachableForMs: options.retryUnreachableForMs,
      logger,
    });
    if (!response.ok) {
      throw new Error(
        readNonEmptyString(payload.error_description)
          ?? readNonEmptyString(payload.error)
          ?? `${BRAND.NAME} account device login failed to start (${response.status}).`,
      );
    }
    const deviceCode = readNonEmptyString(payload.device_code);
    const userCode = readNonEmptyString(payload.user_code);
    const verificationUri = readNonEmptyString(payload.verification_uri);
    const expiresInSec = readPositiveNumber(payload.expires_in);
    const intervalSec = readPositiveNumber(payload.interval) ?? 5;
    if (!deviceCode || !userCode || !verificationUri || expiresInSec == null) {
      throw new Error(`${BRAND.NAME} account device login response was missing required fields.`);
    }
    const sessionId = randomUUID();
    const expiresAtMs = now() + Math.trunc(expiresInSec * 1000);
    pendingDeviceSessions.set(sessionId, {
      sessionId,
      bridgeUrl,
      deviceCode,
      deviceSecret,
      expiresAtMs,
      intervalSec,
      suppressEnvCredential: options.ignoreEnvCredential === true,
    });
    return {
      sessionId,
      userCode,
      verificationUri,
      verificationUriComplete: readNonEmptyString(payload.verification_uri_complete),
      expiresAt: new Date(expiresAtMs).toISOString(),
      intervalSec,
    };
  };

  const pollDeviceLoginOnce = async (
    normalizedSessionId: string,
    session: PendingDeviceLoginSession,
  ): Promise<AccountDeviceLoginPollResult> => {
    const epochAtPoll = authEpoch;
    let response: Response;
    try {
      response = await requestDeviceBridge(`${session.bridgeUrl}/device/token`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          device_code: session.deviceCode,
          device_secret: session.deviceSecret,
        }),
      });
    } catch {
      if (pendingDeviceSessions.get(normalizedSessionId) !== session) {
        return {
          status: "error",
          message: `${BRAND.NAME} account device sign-in was cancelled.`,
          intervalSec: null,
          authStatus: currentStatus(readSession()),
        };
      }
      if (session.expiresAtMs <= now()) {
        pendingDeviceSessions.delete(normalizedSessionId);
        return {
          status: "expired",
          message: `${BRAND.NAME} account device sign-in expired.`,
          intervalSec: null,
          authStatus: currentStatus(readSession()),
        };
      }
      return {
        status: "pending",
        message: null,
        intervalSec: session.intervalSec,
        authStatus: currentStatus(readSession()),
      };
    }
    let payload: Record<string, unknown>;
    try {
      payload = asRecord(await response.json());
    } catch {
      if (pendingDeviceSessions.get(normalizedSessionId) !== session) {
        return {
          status: "error",
          message: `${BRAND.NAME} account device sign-in was cancelled.`,
          intervalSec: null,
          authStatus: currentStatus(readSession()),
        };
      }
      return {
        status: "pending",
        message: null,
        intervalSec: session.intervalSec,
        authStatus: currentStatus(readSession()),
      };
    }
    if (
      authEpoch !== epochAtPoll
      || pendingDeviceSessions.get(normalizedSessionId) !== session
    ) {
      return {
        status: "error",
        message: `${BRAND.NAME} account device sign-in was cancelled.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    if (!response.ok) {
      const errorCode = readNonEmptyString(payload.error);
      const retryableResponse = response.status === 429 || response.status >= 500;
      const intervalSec = readPositiveNumber(payload.interval)
        ?? (response.status === 429 ? session.intervalSec + 5 : session.intervalSec);
      if (errorCode === "authorization_pending" || errorCode === "slow_down" || retryableResponse) {
        session.intervalSec = intervalSec;
        return {
          status: errorCode === "slow_down" || response.status === 429 ? "slow_down" : "pending",
          message: null,
          intervalSec,
          authStatus: currentStatus(readSession()),
        };
      }
      pendingDeviceSessions.delete(normalizedSessionId);
      if (errorCode === "expired" || errorCode === "expired_token") {
        return {
          status: "expired",
          message: `${BRAND.NAME} account device sign-in expired.`,
          intervalSec: null,
          authStatus: currentStatus(readSession()),
        };
      }
      return {
        status: "error",
        message: readNonEmptyString(payload.error_description)
          ?? (errorCode === "invalid_grant"
            ? `${BRAND.NAME} account device sign-in could not be redeemed.`
            : errorCode ?? `${BRAND.NAME} account device token request failed (${response.status}).`),
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }

    const accessToken = readNonEmptyString(payload.access_token);
    const expiresInSec = readPositiveNumber(payload.expires_in);
    if (!accessToken || expiresInSec == null) {
      pendingDeviceSessions.delete(normalizedSessionId);
      return {
        status: "error",
        message: `${BRAND.NAME} account device token response was missing required fields.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    let oauthConfig: AccountOAuthConfig | null;
    try {
      oauthConfig = normalizeOptionalOAuthConfig({
        present: Object.prototype.hasOwnProperty.call(payload, "oauth_issuer")
          || Object.prototype.hasOwnProperty.call(payload, "oauth_client_id"),
        issuer: payload.oauth_issuer,
        clientId: payload.oauth_client_id,
      });
    } catch {
      pendingDeviceSessions.delete(normalizedSessionId);
      return {
        status: "error",
        message: `${BRAND.NAME} account device token response included invalid OAuth context.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    // Checked twice: after the directory answered, and again after the profile
    // lookup below. Both are awaits, and a sign-in the person cancelled during
    // either one must not be saved.
    const cancelled = (): AccountDeviceLoginPollResult | null => {
      if (
        authEpoch === epochAtPoll
        && pendingDeviceSessions.get(normalizedSessionId) === session
        && session.expiresAtMs > now()
      ) {
        return null;
      }
      pendingDeviceSessions.delete(normalizedSessionId);
      return {
        status: "error",
        message: `${BRAND.NAME} account device sign-in was cancelled.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    };
    const cancelledBeforeProfile = cancelled();
    if (cancelledBeforeProfile) return cancelledBeforeProfile;
    let baseRecord: AccountSessionRecord;
    try {
      baseRecord = await buildSessionRecord({
        accessToken,
        refreshToken: readNonEmptyString(payload.refresh_token),
        tokenType: readNonEmptyString(payload.token_type) ?? "Bearer",
        expiresInSec,
      }, null, "device", oauthConfig);
    } catch (error) {
      pendingDeviceSessions.delete(normalizedSessionId);
      return {
        status: "error",
        message: error instanceof Error ? error.message : `${BRAND.NAME} account device token could not be accepted.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    const cancelledBeforeSave = cancelled();
    if (cancelledBeforeSave) return cancelledBeforeSave;
    // The directory's proof that a human just signed in on THIS machine, for
    // the case where the access token carries no authentication-time claim the
    // directory could check instead. Kept in memory only: it is a bearer secret
    // with a minutes-long life whose one consumer — this machine's publisher —
    // runs in this same process, so writing it to disk would widen its blast
    // radius without extending its usefulness.
    const grant = readNonEmptyString(payload.pairing_grant);
    pairingGrant = grant ? { value: grant, expiresAtMs: now() + PAIRING_GRANT_TTL_MS } : null;
    const record: AccountSessionRecord = session.suppressEnvCredential
      ? { ...baseRecord, suppressEnvCredential: true }
      : baseRecord;
    persistSession(record, "device_login_completed");
    // The account server kept this sign-in's grant itself at /device/token
    // only when it says so; otherwise (a failed store, an older server) the
    // marker goes and the publisher uploads this grant.
    writeGrantEscrowMarker(payload.grant_stored === true ? { userId: record.userId, via: "device" } : null);
    writeSignedInAt();
    authEpoch += 1;
    endOtherSignIns(normalizedSessionId);
    notifySignedIn();
    pendingDeviceSessions.delete(normalizedSessionId);
    logger.info("account.device_login_completed");
    return {
      status: "signed_in",
      message: null,
      intervalSec: null,
      authStatus: currentStatus(record),
    };
  };

  const pollDeviceLogin = async (sessionId: string): Promise<AccountDeviceLoginPollResult> => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return {
        status: "error",
        message: `${BRAND.NAME} account device sign-in session id is required.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    const inFlight = devicePollsInFlight.get(normalizedSessionId);
    if (inFlight) return inFlight;

    const session = pendingDeviceSessions.get(normalizedSessionId);
    if (!session) {
      return {
        status: "error",
        message: `${BRAND.NAME} account device sign-in session was not found.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }
    if (session.expiresAtMs <= now()) {
      pendingDeviceSessions.delete(normalizedSessionId);
      return {
        status: "expired",
        message: `${BRAND.NAME} account device sign-in expired.`,
        intervalSec: null,
        authStatus: currentStatus(readSession()),
      };
    }

    const poll = pollDeviceLoginOnce(normalizedSessionId, session);
    devicePollsInFlight.set(normalizedSessionId, poll);
    try {
      return await poll;
    } finally {
      if (devicePollsInFlight.get(normalizedSessionId) === poll) {
        devicePollsInFlight.delete(normalizedSessionId);
      }
    }
  };

  const getStatus = (): AccountAuthStatus => {
    const record = readSession();
    if (record?.suppressEnvCredential) return currentStatus(record);
    const envCredential = readAcceptedEnvCredential();
    if (envCredential) return envCredentialStatus(envCredential.inspected);
    const status = currentStatus(record);
    if (status.signedIn) return status;
    const notice = readSignedOutNotice();
    return notice ? { ...status, signedOutNotice: notice } : status;
  };

  /**
   * What the journal names: the token in the store. A refresh of an unsaved
   * pair keeps the entry for it, so nobody takes the store's spent token for a
   * dead sign-in.
   */
  const storedTokenGeneration = (raw: string): string | null =>
    accountTokenGeneration(parseStoredSession(raw)?.refreshToken);

  /** Tries the save again, never during a refresh: that one writes a newer pair over the same bytes. */
  const saveUnsavedRotation = (): void => {
    const unsaved = unsavedRotation;
    if (!unsaved || refreshInFlight || now() < unsaved.nextSaveAtMs) return;
    const outcome = persistRefreshedSessionIfCurrent(
      unsaved.record,
      unsaved.replacesRaw,
      "refresh_token_rotated",
      storedTokenGeneration(unsaved.replacesRaw),
    );
    if (outcome === "write_failed") unsaved.nextSaveAtMs = now() + UNSAVED_ROTATION_RETRY_MS;
    else unsavedRotation = null;
  };

  const getAccessTokenWithSignal = async (
    options: Pick<AccountAccessTokenOptions, "forceRefresh">,
    signal?: AbortSignal,
  ): Promise<string> => {
    signal?.throwIfAborted();
    saveUnsavedRotation();
    const sessionSnapshot = readSessionSnapshot();
    const record = sessionSnapshot.session;
    const acceptedEnvCredential = readAcceptedEnvCredential();
    if (acceptedEnvCredential && !record?.suppressEnvCredential) {
      const { credential: envCredential, inspected } = acceptedEnvCredential;
      if (inspected.kind === "invalid") {
        throw new Error(
          "ADE_ACCOUNT_TOKEN is not a valid provisioned account token. Recreate it with `daex account token create`.",
        );
      }
      const directExpiresAt = inspected.kind === "access_token"
        ? accessTokenExpiresAt(inspected.token)
        : null;
      if (inspected.kind === "access_token") {
        if (!directExpiresAt) {
          throw new Error(
            "ADE_ACCOUNT_TOKEN access token does not contain a usable expiration claim. Replace it with a current access token or a durable refresh token.",
          );
        }
        const expiresAtMs = Date.parse(directExpiresAt);
        if (expiresAtMs > now()) {
          if (!decodeAccountClaims(inspected.token).userId) {
            throw new Error(
              "ADE_ACCOUNT_TOKEN access token does not contain a stable account identity.",
            );
          }
          return inspected.token;
        }
        throw new Error(
          `ADE_ACCOUNT_TOKEN access token expired at ${directExpiresAt}. Replace it with a current access token or a durable refresh token.`,
        );
      }
      if (envSession && options.forceRefresh !== true) {
        const expiresAtMs = Date.parse(envSession.expiresAt);
        if (Number.isFinite(expiresAtMs) && expiresAtMs > now() + ACCESS_TOKEN_REFRESH_SKEW_MS) {
          return envSession.accessToken;
        }
      }
      if (!envRefreshInFlight) {
        const credentialAtRefresh = envCredential;
        const epochAtRefresh = envCredentialEpoch;
        const refreshTokenAtRefresh = envRefreshToken ?? inspected.token;
        // Same caller-isolation rule as the session refresh below: the shared
        // env-token exchange runs under service-owned cancellation.
        const envSharedRefresh = new AbortController();
        const envSharedTimer = setTimeout(
          () => envSharedRefresh.abort(new AccountRefreshUnavailableError("The shared ADE_ACCOUNT_TOKEN refresh timed out.")),
          sharedRefreshTimeoutMs,
        );
        envSharedTimer.unref?.();
        const envSharedSignal = envSharedRefresh.signal;
        let refreshPromise: Promise<string> | null = null;
        refreshPromise = (async (): Promise<string> => {
          let config: AccountOAuthConfig;
          if (inspected.oauthConfig) {
            config = normalizeOAuthConfig(inspected.oauthConfig);
          } else {
            try {
              config = await resolveOAuthConfig();
            } catch {
              throw new Error(
                "Legacy ADE_ACCOUNT_TOKEN refresh tokens require local CLERK_ISSUER and CLERK_OAUTH_CLIENT_ID. Recreate the token with `daex account token create` to make it self-contained.",
              );
            }
          }
          let token: TokenResponse;
          try {
            token = await postTokenForm({
              fetchImpl,
              tokenUrl: `${config.issuer}/oauth/token`,
              signal: envSharedSignal,
              body: {
                grant_type: "refresh_token",
                refresh_token: refreshTokenAtRefresh,
                client_id: config.clientId,
              },
            });
          } catch (error) {
            envSharedSignal.throwIfAborted();
            // An env token has no rotation journal, so an invalid_grant here
            // cannot be the inconclusive peer-rotation case the classifier
            // retries: the provisioned token really is dead. Everything else
            // that is transient stays retryable so the publisher can use its
            // fast backoff instead of asking the user for a new token.
            if (
              isTransientAccountTokenError(error)
              && !(error instanceof AccountTokenRequestError && error.oauthErrorCode === "invalid_grant")
            ) {
              throw new AccountRefreshUnavailableError(
                `${BRAND.NAME} could not reach the account service to refresh ADE_ACCOUNT_TOKEN.`,
                { cause: error },
              );
            }
            throw new Error(
              "ADE_ACCOUNT_TOKEN refresh failed. Replace it with a newly provisioned token from `daex account token create`.",
            );
          }
          if (
            envCredentialEpoch !== epochAtRefresh
            || envSessionCredential !== credentialAtRefresh
            || readRawEnvCredential() !== credentialAtRefresh
            || envRefreshInFlight !== refreshPromise
          ) {
            // The credential changed while this process was refreshing. The
            // replacement is already newer than the request we started, so
            // consume it normally instead of force-rotating it again.
            return getAccessTokenWithSignal({}, signal);
          }
          envRefreshToken = token.refreshToken ?? refreshTokenAtRefresh;
          const refreshed = await buildSessionRecord(
            token,
            envSession,
            "loopback",
            config,
            { signal: envSharedSignal },
          );
          envSession = refreshed;
          return refreshed.accessToken;
        })().finally(() => {
          clearTimeout(envSharedTimer);
          // Single-flight must be released by the SHARED exchange settling,
          // never by an individual caller aborting out of the join below —
          // otherwise a second caller starts a competing OAuth exchange with
          // the same rotating refresh token.
          if (envRefreshInFlight === refreshPromise) envRefreshInFlight = null;
        });
        envRefreshInFlight = refreshPromise;
      }
      const refreshPromise = envRefreshInFlight;
      // Race the caller's own signal; the shared exchange keeps running for
      // every other caller when this one aborts.
      return await runWithAbortSignal(
        () => refreshPromise,
        signal ?? undefined,
        "The account token request was aborted.",
      );
    }

    if (!record?.accessToken || !record.userId) {
      // A session the provider condemned is still on disk. Say it expired
      // rather than pretending the machine was never signed in — the words
      // decide whether the user looks for a bug or just signs in again.
      throw new Error(
        storedSessionRejected
          ? `${BRAND.NAME} account session expired. Run \`daex login\` again.`
          : `${BRAND.NAME} is not signed in. Run \`daex login\` to sign in.`,
      );
    }
    const claimedExpiresAt = accessTokenExpiresAt(record.accessToken);
    const expiresAtMs = Date.parse(claimedExpiresAt ?? record.expiresAt);
    if (
      options.forceRefresh !== true
      && Number.isFinite(expiresAtMs)
      && expiresAtMs > now() + ACCESS_TOKEN_REFRESH_SKEW_MS
    ) {
      return record.accessToken;
    }
    // Delegate before the local-exchange path below, and before the
    // missing-refresh-token check: a brokered process is not entitled to look
    // at the refresh token at all, and a stored record without one is still
    // perfectly serviceable through the brain.
    const refreshBroker = resolveRefreshBroker();
    if (refreshBroker) {
      let brokered: string | null;
      try {
        brokered = await refreshBroker.getAccessToken({
          forceRefresh: options.forceRefresh === true,
          signal,
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof AccountRefreshUnavailableError) throw error;
        // Never fall through to a local exchange after a reachable brain
        // failed. That is exactly when a second refresher does the most damage.
        throw new AccountRefreshUnavailableError(
          `${BRAND.NAME} could not reach this machine's brain to refresh the account token.`,
          { cause: error },
        );
      }
      if (brokered !== null) {
        const token = brokered.trim();
        if (!token) {
          throw new AccountRefreshUnavailableError(
            `The ${BRAND.NAME} brain returned an empty account token.`,
          );
        }
        return token;
      }
      // No brain was listening at this instant. The local exchange below is
      // safe because no other process was available to consume the grant.
    }

    if (!record.refreshToken) {
      throw new Error(`${BRAND.NAME} account session expired. Run \`daex login\` again.`);
    }

    const epochAtJoin = authEpoch;
    if (!refreshInFlight) {
      // The coalesced exchange is shared by every caller; a single caller's
      // abort must not cancel it for the rest. It runs under service-owned
      // cancellation, and each caller races its own signal at the join below.
      const sharedRefresh = new AbortController();
      const sharedRefreshTimer = setTimeout(
        () => sharedRefresh.abort(new AccountRefreshUnavailableError("The shared account token refresh timed out.")),
        sharedRefreshTimeoutMs,
      );
      sharedRefreshTimer.unref?.();
      const sharedSignal = sharedRefresh.signal;
      refreshInFlight = (async () => {
        if (!sessionSnapshot.raw) return null;
        let refreshSnapshot = {
          raw: sessionSnapshot.raw,
          session: record,
        };
        let token: TokenResponse | null = null;
        let config: AccountOAuthConfig | null = null;
        const accessTokenStillFresh = (session: AccountSessionRecord): boolean => {
          const expiresAtMs = Date.parse(
            accessTokenExpiresAt(session.accessToken) ?? session.expiresAt,
          );
          return Number.isFinite(expiresAtMs) && expiresAtMs > now() + ACCESS_TOKEN_REFRESH_SKEW_MS;
        };
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const refreshRecord = refreshSnapshot.session;
          config = refreshRecord.oauthConfig
            ? normalizeOAuthConfig(refreshRecord.oauthConfig)
            : await resolveOAuthConfig();
          const tokenGeneration = storedTokenGeneration(refreshSnapshot.raw) ?? "";
          // Compare-and-swap the journal before talking to Clerk. A live peer
          // already exchanging this grant must be waited out: Clerk refresh
          // tokens are single-use, and a second POST is what produced the
          // daily `invalid_grant` / mark_dead sign-outs. A dead peer's journal
          // is taken over and treated as an interrupted rotation, so the
          // `invalid_grant` that follows is not definitive.
          const begin = rotationJournal.tryBegin({
            oldRefreshTokenHash: tokenGeneration,
            userId: refreshRecord.userId,
          });
          if (begin.kind === "peer_in_flight") {
            const rotation = await waitForRefreshRotation(refreshSnapshot, sharedSignal);
            if (rotation.kind === "rotated") return rotation.snapshot.session;
            if (rotation.kind !== "unchanged") return null;
            throw new AccountRefreshUnavailableError(
              `${BRAND.NAME} is refreshing your account sign-in in another process. Retry in a moment.`,
            );
          }
          const interruptedRotation = begin.takeover;
          try {
            token = await postTokenForm({
              fetchImpl,
              tokenUrl: `${config.issuer}/oauth/token`,
              signal: sharedSignal,
              body: {
                grant_type: "refresh_token",
                refresh_token: refreshRecord.refreshToken!,
                client_id: config.clientId,
              },
            });
            break;
          } catch (error) {
            // Clerk never answered (offline, a dropped connection). undici
            // throws that as a bare `TypeError: fetch failed`, which the RPC
            // layer reads as a brain fault and sends on as "Internal error in
            // account.call": name it, as the env-token exchange above does.
            if (isFetchTransportFailure(error)) {
              throw markExpected(
                new AccountRefreshUnavailableError(
                  `${BRAND.NAME} could not reach the account service to refresh your sign-in. Try again in a moment.`,
                  { cause: error },
                ),
                "network",
              );
            }
            if (
              !(error instanceof AccountTokenRequestError)
              || error.oauthErrorCode !== "invalid_grant"
            ) {
              throw error;
            }
            // The desktop and brain share this credential. A peer that won a
            // rotating refresh exchange may not have persisted its replacement
            // by the time Clerk rejects our old token, so poll before declaring
            // the grant dead. The window out-waits the credential store's lock
            // timeout, so a winner still queued for the lock cannot lose.
            let rotation = await waitForRefreshRotation(refreshSnapshot, sharedSignal);
            if (rotation.kind === "rotated" && attempt === 0) {
              // A peer already persisted a usable pair. Serving it avoids a
              // second Clerk POST that would burn their new rotating grant.
              if (accessTokenStillFresh(rotation.snapshot.session)) {
                return rotation.snapshot.session;
              }
              refreshSnapshot = rotation.snapshot;
              continue;
            }
            if (rotation.kind !== "unchanged") return null;
            if (interruptedRotation) {
              // An interrupted journal makes this rejection ambiguous: the
              // stored token may already have been spent by the process that
              // died. Spend one more rotation-wait cycle, then give up for this
              // attempt WITHOUT condemning the session. Clearing the journal
              // makes the next refresh definitive, so an actually-dead grant
              // still reaches the needs-re-auth state one attempt later.
              rotation = await waitForRefreshRotation(refreshSnapshot, sharedSignal);
              if (rotation.kind === "rotated" && attempt === 0) {
                if (accessTokenStillFresh(rotation.snapshot.session)) {
                  return rotation.snapshot.session;
                }
                refreshSnapshot = rotation.snapshot;
                continue;
              }
              if (rotation.kind !== "unchanged") return null;
              rotationJournal.clear("interrupted_rotation_inconclusive", tokenGeneration);
              logSessionMutation({
                action: "rotation_journal_interrupted",
                reason: "invalid_grant_not_definitive",
                level: "warn",
                oauthErrorCode: error.oauthErrorCode,
                tokenGeneration,
                outcome: "session_preserved",
              });
              throw error;
            }
            const marked = markStoredSessionRejectedIfExact(
              refreshSnapshot.raw,
              refreshSnapshot.session,
              error.oauthErrorCode,
            );
            if (!marked && readSessionSnapshot().raw !== refreshSnapshot.raw) {
              return null;
            }
            throw error;
          }
        }
        if (!token || !config) {
          throw new Error(`${BRAND.NAME} account session expired. Run \`daex login\` again.`);
        }
        if (authEpoch !== epochAtJoin) return null;
        const obtainedAtMs = now();
        const refreshed = await buildSessionRecord(
          token,
          refreshSnapshot.session,
          undefined,
          config,
          { fetchUserinfo: false, obtainedAtMs, signal: sharedSignal },
        );
        if (authEpoch !== epochAtJoin) return null;
        const rotationOutcome = persistRefreshedSessionIfCurrent(
          refreshed,
          refreshSnapshot.raw,
          "refresh_token_rotated",
          storedTokenGeneration(refreshSnapshot.raw),
        );
        // `persistRefreshedSessionIfCurrent` owns the journal from here: it
        // clears the entry on `persisted` and on `superseded_by_peer`, and
        // deliberately KEEPS it on `write_failed` — the replacement never became
        // durable, so the entry must survive to say the stored grant may already
        // have been spent. No other path clears it either: a POST that threw may
        // still have spent the grant at Clerk, which is the crash window the
        // journal exists for. The journal self-heals — the next cycle reads it
        // as `already_ours`, so the `invalid_grant` that follows is not
        // definitive and the two-rotation wait reaches needs_reauth one attempt
        // later. A request that never left costs one extra non-definitive retry.
        if (rotationOutcome === "write_failed") {
          // The store still holds the OLD record, so starting over would
          // refresh again against a grant this exchange already spent. Serve
          // the new pair from memory until a save works.
          unsavedRotation = {
            record: refreshed,
            replacesRaw: refreshSnapshot.raw,
            nextSaveAtMs: now() + UNSAVED_ROTATION_RETRY_MS,
          };
          return refreshed;
        }
        if (rotationOutcome !== "persisted") return null;

        // The rotated access/refresh pair is durable before optional profile
        // enrichment. Identity is carried from the previously verified subject,
        // so avoidable userinfo latency cannot expose a stale refresh token to a
        // second process.
        let enriched: AccountSessionRecord;
        try {
          enriched = await buildSessionRecord(
            token,
            refreshSnapshot.session,
            undefined,
            config,
            { obtainedAtMs, signal: sharedSignal },
          );
        } catch (error) {
          if (sharedSignal.aborted) throw error;
          // The rotated credential and verified prior subject are already
          // durable. Optional profile enrichment must not make that successful
          // refresh unusable.
          return readSession() ?? refreshed;
        }
        if (authEpoch !== epochAtJoin) return null;
        const refreshedRaw = JSON.stringify(refreshed);
        // Only a peer's newer record is worth re-reading for. The rotated
        // pair is already durable, so a failed enrichment write costs nothing
        // but the profile fields, which this record carries anyway.
        return persistRefreshedSessionIfCurrent(
          enriched,
          refreshedRaw,
          "refresh_profile_enriched",
        ) === "superseded_by_peer"
          ? readSession()
          : enriched;
      })().finally(() => {
        clearTimeout(sharedRefreshTimer);
        refreshInFlight = null;
      });
    }

    // Join the shared exchange but race the caller's own signal: an aborting
    // caller leaves; the refresh keeps running for everyone else.
    const joinedRefresh = refreshInFlight;
    const refreshed = await runWithAbortSignal(
      () => joinedRefresh,
      signal,
      "The account token request was aborted.",
    );
    if (authEpoch !== epochAtJoin || !refreshed) {
      // A peer process may have won the refresh CAS. Its replacement token
      // satisfies this forced refresh; forcing another exchange here would
      // immediately consume the newly rotated refresh token and recreate the
      // cross-process race this path is designed to avoid.
      return getAccessTokenWithSignal({}, signal);
    }
    return refreshed.accessToken;
  };

  const getAccessToken = async (
    options: AccountAccessTokenOptions = {},
  ): Promise<string> => {
    const requestedTimeoutMs = options.timeoutMs;
    const timeoutMs = typeof requestedTimeoutMs === "number"
      && Number.isFinite(requestedTimeoutMs)
      && requestedTimeoutMs > 0
      ? Math.trunc(requestedTimeoutMs)
      : null;
    // With no signal and no timeout nothing can abort the request, so the
    // controller, its listeners and the race would only cost time. The relay
    // lease check asks for a token this way every few seconds.
    if (!options.signal && timeoutMs == null) {
      return await getAccessTokenWithSignal(options.forceRefresh ? { forceRefresh: true } : {});
    }
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(options.signal?.reason);
    options.signal?.throwIfAborted();
    options.signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timeout = timeoutMs == null
      ? null
      : setTimeout(() => {
          controller.abort(new DOMException("The account token request timed out.", "TimeoutError"));
        }, timeoutMs);
    timeout?.unref?.();
    let rejectOnAbort: (() => void) | null = null;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectOnAbort = () => reject(
        controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new DOMException("The account token request was aborted.", "AbortError"),
      );
      controller.signal.addEventListener("abort", rejectOnAbort, { once: true });
    });
    try {
      return await Promise.race([
        getAccessTokenWithSignal(
          { ...(options.forceRefresh ? { forceRefresh: true } : {}) },
          controller.signal,
        ),
        aborted,
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
      if (rejectOnAbort) {
        controller.signal.removeEventListener("abort", rejectOnAbort);
      }
      options.signal?.removeEventListener("abort", abortFromCaller);
    }
  };

  const createToken = async (): Promise<AccountTokenCreateResult> => {
    const record = readSession();
    if (readAcceptedEnvCredential() && !record?.suppressEnvCredential) {
      throw new Error(
        `${BRAND.NAME} is using ADE_ACCOUNT_TOKEN. Unset it and sign in interactively before creating a new durable account token.`,
      );
    }
    if (!record?.refreshToken) {
      throw new Error(`The current ${BRAND.NAME} account session has no refresh token. Run \`daex login\` again, then retry.`);
    }
    const oauthConfig = record.oauthConfig
      ? normalizeOAuthConfig(record.oauthConfig)
      : await resolveOAuthConfig();
    return {
      token: provisionedAccountToken({ refreshToken: record.refreshToken, oauthConfig }),
      source: "refresh_token",
      guidance: "Set this self-contained secret as ADE_ACCOUNT_TOKEN in the agent or CI environment. Store it in a secret manager; do not commit or log it.",
    };
  };

  // Cancel a single pending login (e.g. `ade login --max-wait` timed out) without
  // signing the machine out. This closes the loopback listener so a browser tab
  // that completes AFTER the CLI gave up can no longer exchange the code and
  // silently persist a session. Unlike signOut it MUST NOT bump authEpoch or wipe
  // the persisted account. Idempotent: a no-op if the session is unknown or done.
  //
  // Serves BOTH sign-in flows — it checks the loopback `pendingSessions` map and
  // then the `pendingDeviceSessions` map — so there is no separate device-flow
  // canceller. The desktop's `cancelDeviceLogin` bridge method routes here, to
  // this same `"cancelLogin"` brain action; grepping the brain for
  // `cancelDeviceLogin` finds nothing by design.
  const cancelLogin = (sessionId: string): void => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) return;
    const session = pendingSessions.get(normalizedSessionId);
    if (session) {
      finishPendingSession(session, "error", `${BRAND.NAME} account sign-in was cancelled.`);
      pendingSessions.delete(normalizedSessionId);
      logger.info("account.login_cancelled");
      return;
    }
    if (pendingDeviceSessions.delete(normalizedSessionId)) {
      logger.info("account.device_login_cancelled");
    }
  };

  const consumePairingGrant = (): string | null => {
    const held = pairingGrant;
    pairingGrant = null;
    return held && held.expiresAtMs > now() ? held.value : null;
  };

  const readSignedOutByUser = (): boolean => {
    try {
      return args.credentialStore.getSync(ACCOUNT_SIGNED_OUT_BY_USER_KEY) != null;
    } catch (error) {
      logger.warn("account.signed_out_marker_failed", { op: "read", error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };

  /**
   * The person's own sign-out tells the account server, so it ends the
   * sign-in grants it kept for this computer (the row stays and shows
   * offline). The bearer is read before the session is cleared; an expired
   * one is not refreshed for this, since the sign-out must not wait. Best
   * effort: an offline computer just signs out locally.
   */
  const notifyServerOfSignOut = (record: AccountSessionRecord | null): void => {
    const accessToken = record?.accessToken?.trim();
    if (!record || !accessToken || record.rejectedAt) return;
    const expiresAtMs = Date.parse(accessTokenExpiresAt(accessToken) ?? record.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now()) return;
    let machineKey: string | null = null;
    try {
      machineKey = args.getMachineKey?.()?.trim() || null;
    } catch {
      machineKey = null;
    }
    if (!machineKey) return;
    void (async () => {
      const baseUrl = await resolveDeviceBridgeUrl();
      const response = await fetchImpl(
        `${baseUrl}/account/machines/${encodeURIComponent(machineKey)}/sign-out`,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${accessToken}`,
            [ACCOUNT_MACHINE_KEY_HEADER]: machineKey,
          },
          redirect: "error",
          signal: AbortSignal.timeout(ACCOUNT_SERVER_SIGN_OUT_TIMEOUT_MS),
        },
      );
      await response.body?.cancel().catch(() => {});
      logger.info("account.server_sign_out", { status: response.status });
    })().catch((error: unknown) => {
      logger.warn("account.server_sign_out_failed", { errorKind: error instanceof Error ? error.name : "unknown" });
    });
  };

  let grantEscrowInFlight: Promise<void> | null = null;
  let grantEscrowFailedAtMs: number | null = null;
  /**
   * Upload the refresh token this computer holds now, once per grant, so the
   * account server can end this computer's sign-in on "Remove from account".
   * The server only ever revokes with it; it never refreshes with it.
   */
  const ensureGrantEscrowed = (input: AccountGrantEscrowInput): Promise<void> => {
    if (grantEscrowInFlight) return grantEscrowInFlight;
    if (grantEscrowFailedAtMs != null && now() - grantEscrowFailedAtMs < GRANT_ESCROW_RETRY_MS) {
      return Promise.resolve();
    }
    const record = readSession();
    const refreshToken = record?.refreshToken?.trim();
    const machineKey = input.machineKey.trim();
    if (!record || !refreshToken || record.rejectedAt || !machineKey) return Promise.resolve();
    // An env-provided credential belongs to an agent or CI run, not to this
    // computer's sign-in.
    if (readAcceptedEnvCredential() && !record.suppressEnvCredential) return Promise.resolve();
    const marker = readGrantEscrowMarker();
    if (
      marker
      && marker.userId === record.userId
      && (marker.via === "device" || marker.machineKey === machineKey)
    ) {
      return Promise.resolve();
    }
    const run = (async () => {
      const response = await fetchImpl(
        `${input.baseUrl.replace(/\/+$/, "")}/account/machines/${encodeURIComponent(machineKey)}/grant`,
        {
          method: "PUT",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${input.accessToken}`,
            "content-type": "application/json",
            [ACCOUNT_MACHINE_KEY_HEADER]: machineKey,
          },
          body: JSON.stringify({ refreshToken }),
          redirect: "error",
          signal: AbortSignal.timeout(ACCOUNT_SERVER_SIGN_OUT_TIMEOUT_MS),
        },
      );
      await response.body?.cancel().catch(() => {});
      // 204: kept. 400 and 429 will answer the same next time, so stop asking.
      if (response.status === 204 || response.status === 400 || response.status === 429) {
        // Mark it only while the same sign-in holds this token: after a sign-out
        // and a new sign-in (or a refresh) the next beat uploads the current one.
        if (readSession()?.refreshToken?.trim() !== refreshToken) {
          logger.info("account.grant_escrow_stale", { status: response.status });
          return;
        }
        writeGrantEscrowMarker({ userId: record.userId, via: "upload", machineKey });
        grantEscrowFailedAtMs = null;
        logger.info("account.grant_escrowed", { status: response.status });
        return;
      }
      // 404 (not listed yet), 403, 503 (not set up on the server), 5xx: later.
      grantEscrowFailedAtMs = now();
      logger.info("account.grant_escrow_deferred", { status: response.status });
    })().catch((error: unknown) => {
      grantEscrowFailedAtMs = now();
      logger.warn("account.grant_escrow_failed", { errorKind: error instanceof Error ? error.name : "unknown" });
    }).finally(() => {
      grantEscrowInFlight = null;
    });
    grantEscrowInFlight = run;
    return run;
  };

  const signOut = (options: AccountSignOutOptions = {}): AccountAuthStatus => {
    const reason = options.reason ?? null;
    // Read before anything is cleared: the server call needs this bearer.
    if (!reason) notifyServerOfSignOut(readSession());
    authEpoch += 1;
    try {
      args.credentialStore.setSync(ACCOUNT_SIGNED_OUT_BY_USER_KEY, "1");
    } catch (error) {
      // Best effort: without it the next sign-in may reuse the browser session.
      logger.warn("account.signed_out_marker_failed", { op: "set", error: error instanceof Error ? error.message : String(error) });
    }
    try {
      if (reason) {
        const notice: AccountSignedOutNotice = { reason, removedAt: options.removedAt ?? null };
        args.credentialStore.setSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY, JSON.stringify(notice));
      } else if (args.credentialStore.getSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY) != null) {
        args.credentialStore.deleteSync(ACCOUNT_SIGNED_OUT_NOTICE_KEY);
      }
      // The grant this computer held ends with the session; the next sign-in
      // decides afresh whether the server needs one.
      args.credentialStore.deleteSync(ACCOUNT_GRANT_ESCROW_KEY);
    } catch (error) {
      logger.warn("account.signed_out_notice_failed", { error: error instanceof Error ? error.message : String(error) });
    }
    // A grant belongs to the session that earned it. Signing out ends that
    // session, so anything still holding one is holding a stale claim about a
    // user who is no longer here.
    pairingGrant = null;
    clearAccountDirectoryEtagCache();
    persistSession(null, "user_signed_out", "sign_out");
    for (const session of pendingSessions.values()) {
      finishPendingSession(session, "error", `${BRAND.NAME} account sign-in was cancelled.`);
    }
    pendingSessions.clear();
    pendingDeviceSessions.clear();
    logger.info("account.signed_out", reason ? { reason } : {});
    // Ahead of the credential watcher, and it records the transition so the
    // watcher's own debounce does not fire a second, duplicate notification.
    lastObservedSignedIn = false;
    lastObservedUserId = null;
    lastObservedSessionState = "signed_out";
    notifySignedOut(reason ? { reason, removedAt: options.removedAt ?? null } : undefined);
    return getStatus();
  };

  const getExpiredSessionUserId = (): string | null => {
    try {
      const stored = args.credentialStore.getSync(ACCOUNT_SESSION_CREDENTIAL_KEY);
      if (!stored) return null;
      const parsed = parseStoredSession(stored);
      if (!parsed?.userId?.trim()) return null;
      const locallyRejected = locallyRejectedSessionRaw != null
        && stored === locallyRejectedSessionRaw
        && locallyRejectedSessionState === "expired";
      if (parsed.rejectedAt != null || locallyRejected) {
        return parsed.userId.trim();
      }
      return null;
    } catch {
      return null;
    }
  };

  let credentialChangeTimer: ReturnType<typeof setTimeout> | null = null;
  const initialObservedStatus = getStatus();
  lastObservedSignedIn = initialObservedStatus.signedIn;
  lastObservedUserId = initialObservedStatus.signedIn
    ? initialObservedStatus.userId?.trim() || null
    : null;
  let lastObservedSessionState: AccountSessionState = initialObservedStatus.sessionState ?? "signed_out";
  const unsubscribeCredentialChanges = args.credentialStore.onDidChange?.(() => {
    if (credentialChangeTimer) clearTimeout(credentialChangeTimer);
    credentialChangeTimer = setTimeout(() => {
      credentialChangeTimer = null;
      const status = getStatus();
      const signedIn = status.signedIn;
      const sessionState: AccountSessionState = status.sessionState ?? "signed_out";
      const userId = signedIn ? status.userId?.trim() || null : null;
      const accountChanged = signedIn
        && lastObservedSignedIn === true
        && userId !== lastObservedUserId;
      if (signedIn && (lastObservedSignedIn === false || accountChanged)) notifySignedIn();
      // The other half: someone ran `ade logout` (or signed out in the desktop
      // app, or signed out an expired session) and this brain only learns about
      // it from the file changing.
      const becameSignedOut = !signedIn
        && sessionState === "signed_out"
        && (lastObservedSignedIn === true || lastObservedSessionState === "expired");
      if (becameSignedOut) {
        const notice = status.signedOutNotice;
        notifySignedOut(notice ? { reason: notice.reason, removedAt: notice.removedAt } : undefined);
      }
      // Keep the last authoritative state across transient unreadable reads so
      // an `expired -> unreadable -> signed_out` transition still runs cleanup.
      if (sessionState !== "unreadable") {
        lastObservedSignedIn = signedIn;
        lastObservedUserId = userId;
        lastObservedSessionState = sessionState;
      }
    }, 25);
    credentialChangeTimer.unref?.();
  }) ?? (() => {});

  const dispose = (): void => {
    for (const session of pendingSessions.values()) {
      clearTimeout(session.expiryTimer);
      closeServer(session.server);
    }
    pendingSessions.clear();
    closeExpiredCallbackServers();
    pendingDeviceSessions.clear();
    if (credentialChangeTimer) clearTimeout(credentialChangeTimer);
    credentialChangeTimer = null;
    unsubscribeCredentialChanges();
    signedInListeners.clear();
    signedOutListeners.clear();
  };

  return {
    startLogin,
    pollLogin,
    startDeviceLogin,
    pollDeviceLogin,
    getStatus,
    getSessionReadState: () => sessionReadState,
    getSessionReadFailureReason: () => sessionReadFailureReason,
    getSessionState: () => getStatus().sessionState ?? "signed_out",
    getAccessToken,
    createToken,
    cancelLogin,
    signOut,
    ensureGrantEscrowed,
    getSignedInAt: readSignedInAt,
    getExpiredSessionUserId,
    onSignedIn: (listener: () => void) => {
      signedInListeners.add(listener);
      return () => signedInListeners.delete(listener);
    },
    onSignedOut: (listener: (event?: AccountSignOutOptions) => void) => {
      signedOutListeners.add(listener);
      return () => signedOutListeners.delete(listener);
    },
    consumePairingGrant,
    dispose,
  };
}
