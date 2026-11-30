/**
 * Errors thrown by `@daex-dev/sdk/connect`. Every one carries a stable code an
 * app can switch on, and never a token: messages are safe to log and show.
 */

export const CONNECT_ERROR_CODES = [
  "not_signed_in",
  "sign_in_required",
  "sign_in_failed",
  "sign_in_cancelled",
  "plan_not_eligible",
  "plan_usage_disabled",
  "usage_limit",
  "provider_unavailable",
  "unsupported_request",
  "provider_error",
  "provider_sdk_missing",
  "invalid_credential",
  "invalid_request",
  "cancelled",
] as const;

/**
 * - `not_signed_in`: the user never connected this provider.
 * - `sign_in_required`: the saved sign-in stopped working (revoked, expired,
 *   refresh refused). Ask the user to sign in again.
 * - `sign_in_failed` / `sign_in_cancelled`: a sign-in attempt did not finish.
 * - `plan_not_eligible`: the user's plan cannot be used here (e.g. ChatGPT Free).
 * - `plan_usage_disabled`: the user signed in but did not allow plan usage.
 * - `usage_limit`: the user's plan limit is used up; `manageUrl` says where to look.
 * - `provider_unavailable`: the provider is down or busy; retry later.
 * - `unsupported_request`: the provider refused something in the request.
 * - `provider_error`: any other provider failure.
 * - `provider_sdk_missing`: an optional provider package is not installed.
 * - `invalid_credential`: a stored or imported credential is malformed.
 * - `invalid_request`: the caller passed something this module cannot use.
 * - `cancelled`: the caller's signal stopped the request.
 */
export type ConnectErrorCode = (typeof CONNECT_ERROR_CODES)[number];

export type ConnectErrorDetails = {
  provider?: string;
  /** True when the same call may succeed later without user action. */
  retryable?: boolean;
  /** Where the user manages the plan or usage this error is about. */
  manageUrl?: string;
  httpStatus?: number;
  /** The provider's own error code, verbatim. */
  providerCode?: string;
  requestId?: string;
  cause?: unknown;
};

export class ConnectError extends Error {
  readonly code: ConnectErrorCode;
  readonly provider?: string;
  readonly retryable: boolean;
  readonly manageUrl?: string;
  readonly httpStatus?: number;
  readonly providerCode?: string;
  readonly requestId?: string;

  constructor(code: ConnectErrorCode, message: string, details: ConnectErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "ConnectError";
    this.code = code;
    this.provider = details.provider;
    this.retryable = details.retryable ?? false;
    this.manageUrl = details.manageUrl;
    this.httpStatus = details.httpStatus;
    this.providerCode = details.providerCode;
    this.requestId = details.requestId;
  }

  /** A plain, token-free object for an HTTP response body. */
  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      ...(this.provider ? { provider: this.provider } : {}),
      retryable: this.retryable,
      ...(this.manageUrl ? { manageUrl: this.manageUrl } : {}),
      ...(this.providerCode ? { providerCode: this.providerCode } : {}),
      ...(this.requestId ? { requestId: this.requestId } : {}),
    };
  }
}

/** The error every module throws when the caller's signal stopped a request. */
export function cancelledError(provider: string): ConnectError {
  return new ConnectError("cancelled", "The request was cancelled.", { provider });
}

export function isConnectError(value: unknown): value is ConnectError {
  return value instanceof ConnectError;
}
