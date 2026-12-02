/**
 * Whether a saved OAuth login can still work, from its own fields. One rule
 * for every place that asks: the sign-in status reads a login file with it
 * (`authDetector.ts`, `piSignInRefusals.ts`), the sign-in sync decides with it
 * whether a copy from the account is worth writing on this computer
 * (`providerLoginApplyPass.ts`), and Settings says with it that a copy in the
 * account has expired.
 *
 * - `empty`: no access token and no refresh token, so nothing to sign in with.
 * - `expired`: no refresh token, and the access token's expiry has passed.
 *   Nothing can renew it. A sign-in the DAEX account copied to this machine is
 *   written without its refresh token (`accessOnlyFile`), so a copy whose
 *   origin stopped renewing it ends up here.
 * - `usable`: anything else. A refresh token renews an expired access token,
 *   and an expiry that is missing or unreadable is not a known past time.
 *
 * `expiresAt` is what the vendor wrote: epoch seconds (Kimi), epoch ms (Pi),
 * or an ISO date (Grok).
 */
export type SavedLoginUsability = "usable" | "expired" | "empty";

/** Below this, a number is epoch seconds: 1e11 s is the year 5138, 1e11 ms is 1973. */
const EPOCH_SECONDS_LIMIT = 1e11;

function expiryMs(value: unknown): number | null {
  const fromNumber = (input: number): number | null =>
    Number.isFinite(input) && input > 0 ? (input < EPOCH_SECONDS_LIMIT ? input * 1000 : input) : null;
  if (typeof value === "number") return fromNumber(value);
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return fromNumber(Number(trimmed));
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

function presentSecret(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * The rule on what a login has, for a caller that knows it without holding
 * the tokens: a copy of a sign-in in the account (its recorded expiry, and
 * whether the computer that gets it can renew it).
 */
export function loginUsability(
  login: { hasToken: boolean; renews: boolean; expiresAt: unknown },
  nowMs: number = Date.now(),
): SavedLoginUsability {
  if (!login.hasToken && !login.renews) return "empty";
  if (login.renews) return "usable";
  const expires = expiryMs(login.expiresAt);
  return expires != null && expires <= nowMs ? "expired" : "usable";
}

export function savedLoginUsability(
  login: { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown },
  nowMs: number = Date.now(),
): SavedLoginUsability {
  return loginUsability({
    hasToken: presentSecret(login.accessToken),
    renews: presentSecret(login.refreshToken),
    expiresAt: login.expiresAt,
  }, nowMs);
}
