import type { createRemoteJWKSet as CreateRemoteJWKSetFn, JWTPayload } from "jose";
import type { AccountAttestationConfig } from "./sharedAccountAuthService";

type JoseModule = typeof import("jose");

let joseModulePromise: Promise<JoseModule> | null = null;
function loadJose(): Promise<JoseModule> {
  if (!joseModulePromise) {
    joseModulePromise = import("jose").catch((error) => {
      joseModulePromise = null;
      throw error;
    });
  }
  return joseModulePromise;
}

const remoteJwksByUrl = new Map<string, ReturnType<typeof CreateRemoteJWKSetFn>>();
const VERIFIED_ACCOUNT_ATTESTATION = Symbol("verified-account-attestation");

export type AccountAttestationErrorCode =
  | "account_mismatch"
  | "token_expired"
  | "invalid_token"
  | "verification_unavailable"
  | "configuration_error";

export class AccountAttestationError extends Error {
  readonly code: AccountAttestationErrorCode;

  constructor(code: AccountAttestationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AccountAttestationError";
    this.code = code;
  }
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

function classifyJoseVerificationError(error: unknown): AccountAttestationErrorCode {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (code === "ERR_JWT_EXPIRED") return "token_expired";
  if (
    code === "ERR_JWKS_TIMEOUT"
    || code === "ERR_JWKS_FETCH_FAILED"
    || code === "ENOTFOUND"
    || code === "ECONNRESET"
    || code === "ECONNREFUSED"
    || code === "ETIMEDOUT"
    || code === "ERR_JWKS_INVALID"
    || (
      code === "ERR_JOSE_GENERIC"
      && /jwks|fetch|http|response|status|json|parse|content-type|200 ok/i.test(message)
    )
    || (error instanceof TypeError && /fetch|network|socket/i.test(message))
  ) {
    return "verification_unavailable";
  }
  return "invalid_token";
}

export type VerifiedAccountAttestation = {
  readonly userId: string;
  /** JWT expiry used only to bound the live Relay socket authorization. */
  readonly expiresAtMs: number;
  readonly [VERIFIED_ACCOUNT_ATTESTATION]: true;
};

function getRemoteJwks(
  rawUrl: string,
  createRemoteJWKSet: typeof CreateRemoteJWKSetFn,
): ReturnType<typeof CreateRemoteJWKSetFn> {
  const url = new URL(rawUrl);
  const cacheKey = url.toString();
  const cached = remoteJwksByUrl.get(cacheKey);
  if (cached) return cached;
  const jwks = createRemoteJWKSet(url);
  remoteJwksByUrl.set(cacheKey, jwks);
  return jwks;
}

function audienceIncludes(audience: JWTPayload["aud"], expected: string): boolean {
  return typeof audience === "string"
    ? audience === expected
    : Array.isArray(audience) && audience.includes(expected);
}

function isAllowedCallerToken(payload: JWTPayload, oauthClientId: string): boolean {
  // Clerk native session tokens have no audience. Their azp can be absent,
  // empty, or origin-based, so azp alone must not reject that token shape.
  if (payload.aud === undefined) return true;

  // Daemon OAuth access tokens must be bound to ADE's configured client,
  // either directly through aud or through Clerk's authorized-party claim.
  return audienceIncludes(payload.aud, oauthClientId) || payload.azp === oauthClientId;
}

export async function verifyClerkAccountAttestation(args: {
  token: string;
  expectedUserId: string;
  config: AccountAttestationConfig;
}): Promise<VerifiedAccountAttestation> {
  const token = args.token.trim();
  const expectedUserId = args.expectedUserId.trim();
  const issuer = args.config.issuer.trim();
  const jwksUrl = args.config.jwksUrl.trim();
  const oauthClientId = args.config.oauthClientId.trim();
  if (!token || !expectedUserId) {
    throw new AccountAttestationError("invalid_token", "Account attestation is missing required identity data");
  }
  if (!issuer || !jwksUrl || !oauthClientId) {
    throw new AccountAttestationError("configuration_error", "Clerk account attestation is not configured");
  }

  let payload: JWTPayload;
  try {
    const { createRemoteJWKSet, jwtVerify } = await loadJose();
    ({ payload } = await jwtVerify(token, getRemoteJwks(jwksUrl, createRemoteJWKSet), {
      issuer,
      algorithms: ["RS256"],
      clockTolerance: 5,
      requiredClaims: ["sub", "exp"],
    }));
  } catch (error) {
    const code = classifyJoseVerificationError(error);
    throw new AccountAttestationError(code, "Account attestation verification failed", { cause: error });
  }
  const subject = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!subject) throw new AccountAttestationError("invalid_token", "Account attestation subject is required");
  if (subject !== expectedUserId) {
    throw new AccountAttestationError(
      "account_mismatch",
      "Account attestation subject does not match this machine owner",
    );
  }
  if (!isAllowedCallerToken(payload, oauthClientId)) {
    throw new AccountAttestationError("invalid_token", "Account attestation audience is not allowed");
  }
  return Object.freeze({
    userId: subject,
    expiresAtMs: payload.exp! * 1_000,
    [VERIFIED_ACCOUNT_ATTESTATION]: true as const,
  });
}

export function isVerifiedAccountAttestation(value: unknown): value is VerifiedAccountAttestation {
  return Boolean(
    value
    && typeof value === "object"
    && (value as Partial<VerifiedAccountAttestation>)[VERIFIED_ACCOUNT_ATTESTATION] === true,
  );
}
