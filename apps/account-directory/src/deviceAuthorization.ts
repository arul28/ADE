import { BRAND_IMG_SRC, LEGAL_AGREEMENT_HTML, brandDocument, escapeHtml } from "./brandPage";
import { isLoopbackHostname, trustedHttpsOrigin } from "./trustedOrigin";
import { boundedDisplayText } from "./displayText";
import { readBoundedBody, readBoundedFormData } from "./sinkUtils";

const DEVICE_CODE_TTL_SECONDS = 10 * 60;
const DEVICE_POLL_INTERVAL_SECONDS = 5;
const DEVICE_SLOW_DOWN_INCREMENT_SECONDS = 5;
export const DEVICE_RATE_LIMIT_WINDOW_MS = 60_000;
const DEVICE_CODE_RATE_LIMIT_MAX_ATTEMPTS = 10;
const APPROVAL_RATE_LIMIT_MAX_ATTEMPTS = 10;
const DEVICE_AUTHORIZATION_RETENTION_MS = 60 * 60_000;
// The same 32 characters are spelled out in `apps/web/api/device.ts` (the
// website redirect) and `apps/ios/ADE/Services/DeviceSignInApproval.swift`
// (the phone app). Change all three together.
const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_MACHINE_KEY_CHARS = 128;
const MAX_MACHINE_NAME_CHARS = 80;

export interface DeviceAuthorizationEnv {
  DB: D1Database;
  CLERK_ISSUER: string;
  CLERK_OAUTH_CLIENT_ID: string;
  /**
   * Clerk Backend API key. Optional: only `/device/approve`
   * (`deviceAppApproval.ts`) needs it, to mint
   * the one-time sign-in ticket for a user who approved from a signed-in ADE
   * app. Without it that route answers 503 and the app offers the browser
   * page, which needs no key.
   */
  CLERK_SECRET_KEY?: string;
  /**
   * Origin of the page a person opens to confirm a sign-in, when it is not
   * this worker: `https://ade-app.dev`, whose `/device` opens the ADE phone
   * app as a universal link and otherwise redirects a browser here. Optional;
   * unset, or anything but an exact https origin, the link points at this
   * worker's own `/device`. The deploy preflight refuses such a value.
   */
  DEVICE_PAGE_ORIGIN?: string;
}

export type DeviceAuthorizationRequestOptions = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  randomBytes?: (size: number) => Uint8Array;
  /**
   * Called exactly once per device authorization, at the moment the signing-in
   * machine redeems its approved code — the one interactive sign-in completion
   * this worker observes end to end.
   *
   * Returns the plaintext pairing grant to hand back with the token, or `null`
   * when none could be minted (no machine key was bound, or the access token
   * could not be verified). Injected rather than implemented here so all Clerk
   * token verification stays in `directory.ts` and this module keeps no JWKS
   * dependency of its own.
   */
  mintPairingGrant?: (args: {
    accessToken: string;
    machineKey: string;
  }) => Promise<string | null>;
  /**
   * Called at most once per device authorization, right after the one-time
   * consume was won, for a sign-in started by a machine (a machine key was
   * bound) whose token exchange returned a refresh token: the server keeps
   * that grant so a later "Remove from account" can end it
   * (`machineGrants.ts`). Injected for the same reason as `mintPairingGrant`.
   * True once the grant is stored. A failure never fails the sign-in; the
   * answer says `grant_stored: false` so the machine uploads the grant itself.
   */
  escrowGrant?: (args: {
    accessToken: string;
    refreshToken: string;
    machineKey: string;
  }) => Promise<boolean>;
};

export type DeviceAuthorizationRow = {
  device_code: string;
  user_code: string;
  device_secret_hash: string;
  /** Machine this login was started from, or null for a non-machine login. */
  machine_key: string | null;
  /**
   * Display name the client sent for the computer that started this sign-in.
   * Older clients send none, so the confirmation page treats null as "your
   * computer".
   */
  machine_name: string | null;
  status: "pending" | "approved" | "consumed" | "expired" | "error";
  code_verifier: string | null;
  oauth_state_hash: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_type: string | null;
  expires_in: number | null;
  error_message: string | null;
  poll_interval_seconds: number;
  last_polled_at: number | null;
  created_at: number;
  expires_at: number;
  approved_at: number | null;
  consumed_at: number | null;
};

export function json(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function html(value: string, status = 200): Response {
  return new Response(value, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; form-action 'self'; style-src 'unsafe-inline'; ${BRAND_IMG_SRC}; base-uri 'none'; frame-ancestors 'none'`,
      "content-type": "text/html; charset=utf-8",
      // Not `no-referrer`: under that policy a browser sends the text `null`
      // as the `Origin` of this page's own form POST, and the confirmation
      // check needs the real origin. `same-origin` still sends nothing to
      // another site.
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function positiveInteger(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
}

function normalizeIssuer(raw: string): string {
  const issuer = raw.trim().replace(/\/+$/, "");
  const parsed = new URL(issuer);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))) {
    throw new Error("CLERK_ISSUER must use https (http is only allowed for localhost)");
  }
  return issuer;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function defaultRandomBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size));
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

function constantTimeEqual(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let mismatch = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    mismatch |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return mismatch === 0;
}

function randomUserCode(randomBytes: (size: number) => Uint8Array): string {
  const bytes = randomBytes(8);
  const characters = Array.from(bytes, (byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]);
  return `${characters.slice(0, 4).join("")}-${characters.slice(4).join("")}`;
}

export function normalizeUserCode(value: string): string | null {
  const compact = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact.length !== 8) return null;
  for (const character of compact) {
    if (!USER_CODE_ALPHABET.includes(character)) return null;
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function encodeQuery(entries: Array<[string, string]>): string {
  return entries.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
}

function page(args: { title: string; body: string; status?: number; head?: string; foot?: string }): Response {
  // `same-origin`, like the header: the form check needs the real Origin.
  return html(brandDocument({ title: args.title, card: args.body, head: args.head, foot: args.foot, referrer: "same-origin" }), args.status ?? 200);
}

/**
 * The typed-code form, for a sign-in started from the CLI. The reader is
 * looking at a terminal, so the copy tells them where the code is.
 */
function approvalForm(userCode = ""): Response {
  return page({
    title: "Sign in to DAEX",
    body: `<p class="sub">Enter the code shown by <code>ade login</code> in your terminal.</p>
      <form method="post" action="/device">
        <label class="field-label" for="user_code">Device code</label>
        <input id="user_code" name="user_code" value="${escapeHtml(userCode)}" autocomplete="one-time-code" maxlength="9" required autofocus>
        <button class="primary" type="submit">Continue</button>
      </form>
      ${LEGAL_AGREEMENT_HTML}`,
    foot: "Did not run <code>ade login</code>? Close this page.",
  });
}

/**
 * The pre-filled confirmation page, for a sign-in the desktop app started. The
 * code already rode the link, so it is shown read-only and carried in a hidden
 * field; the only action is Continue.
 */
function confirmationPage(userCode: string, machineName: string | null): Response {
  // The name comes from the client that started the sign-in, so it is shown
  // as what that computer says it is, with a line that tells the reader to
  // stop if they did not start this. Anyone can start a sign-in and send the
  // link to someone else, so the page never claims the request came from the
  // reader's own computer.
  const name = machineName?.trim();
  const who = name
    ? `<p class="sub">A computer named <strong>${escapeHtml(name)}</strong> asked to sign in to DAEX.</p>
      <p class="sub">Continue only if you started this on that computer.</p>`
    : `<p class="sub">A computer that did not give its name asked to sign in to DAEX as you.</p>
      <p class="sub">Continue only if you just started this yourself.</p>`;
  return page({
    title: "Confirm this sign-in",
    body: `${who}
      <p class="code" aria-label="Device code">${escapeHtml(userCode)}</p>
      <form method="post" action="/device">
        <input type="hidden" name="user_code" value="${escapeHtml(userCode)}">
        <button class="primary" type="submit">Continue</button>
      </form>
      ${LEGAL_AGREEMENT_HTML}
      <p class="stop"><strong>Did not start this?</strong> Close this page. Nothing signs in until you press Continue.</p>`,
  });
}

/**
 * The answer to a confirmed POST: a page that opens the Clerk sign-in.
 *
 * Not a 302. Browsers apply the page's `form-action 'self'` to every redirect
 * that follows a form POST, and Clerk's authorize URL redirects on through
 * more hosts. A 302 there was blocked in Chromium, and Continue left the
 * person on the same page. A meta refresh starts a new navigation, which
 * `form-action` does not cover, and the link is there if it does not fire.
 */
function continueToSignIn(authorizeUrl: string): Response {
  const href = escapeHtml(authorizeUrl);
  return page({
    title: "Opening sign-in",
    head: `\n    <meta http-equiv="refresh" content="0;url=${href}">`,
    body: `<p class="sub">If nothing happens, <a href="${href}">open the sign-in page</a>.</p>`,
  });
}

function approvalMessage(title: string, message: string, status = 200): Response {
  return page({ title, status, body: `<p class="sub">${escapeHtml(message)}</p>`, foot: "You can close this page." });
}

/**
 * Every device-flow body is a handful of short fields. The cap is read as a
 * stream, so an anonymous caller cannot make the isolate buffer and parse a
 * body of any size; an over-cap body reads as an invalid one.
 */
const MAX_DEVICE_FLOW_BODY_BYTES = 8 * 1024;

export async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await readBoundedBody(request, MAX_DEVICE_FLOW_BODY_BYTES);
    if (!body.ok) return null;
    const value: unknown = JSON.parse(body.text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function changes(result: D1Result): number {
  return typeof result.meta?.changes === "number" ? result.meta.changes : 0;
}

export async function cleanupExpiredDeviceAuthorizations(
  env: DeviceAuthorizationEnv,
  now = Date.now(),
): Promise<number> {
  const expired = await env.DB.prepare(`
    update device_authorizations
       set status = 'expired', code_verifier = null, oauth_state_hash = null,
           access_token = null, refresh_token = null
     where expires_at <= ? and status in ('pending', 'approved')
  `).bind(now).run();
  const deletedAuthorizations = await env.DB.prepare(`
    delete from device_authorizations
     where expires_at <= ? and status in ('expired', 'consumed', 'error')
  `).bind(now - DEVICE_AUTHORIZATION_RETENTION_MS).run();
  const deletedRateLimits = await env.DB.prepare(`
    delete from device_approval_rate_limits where window_started_at <= ?
  `).bind(now - DEVICE_RATE_LIMIT_WINDOW_MS).run();
  return changes(expired) + changes(deletedAuthorizations) + changes(deletedRateLimits);
}

async function findByDeviceCode(env: DeviceAuthorizationEnv, deviceCode: string): Promise<DeviceAuthorizationRow | null> {
  return env.DB.prepare("select * from device_authorizations where device_code = ?")
    .bind(deviceCode)
    .first<DeviceAuthorizationRow>();
}

/**
 * Has this code run out of time? An expired row cannot be confirmed, and
 * `/device/token` refuses it even when the sign-in was approved in time.
 */
export function isDeviceAuthorizationExpired(row: DeviceAuthorizationRow, now: number): boolean {
  return row.expires_at <= now || row.status === "expired";
}

export async function findByUserCode(env: DeviceAuthorizationEnv, userCode: string): Promise<DeviceAuthorizationRow | null> {
  return env.DB.prepare("select * from device_authorizations where user_code = ?")
    .bind(userCode)
    .first<DeviceAuthorizationRow>();
}

/**
 * Counts one attempt from the request's client against `scope`'s budget of
 * `maxAttempts` a minute, and says whether it is within it. One row per
 * client and scope in `device_approval_rate_limits`; the device sign-in uses
 * `approval` and `issuance`, the public invite lookup `invite_lookup`.
 */
export async function checkDeviceRateLimit(
  request: Request,
  env: Pick<DeviceAuthorizationEnv, "DB">,
  now: number,
  scope: string,
  maxAttempts: number,
): Promise<boolean> {
  const clientIdentity = request.headers.get("cf-connecting-ip")?.trim()
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown-client";
  const clientHash = await sha256(`${scope}:${clientIdentity}`);
  const admitted = await env.DB.prepare(`
    insert into device_approval_rate_limits (client_hash, window_started_at, attempts)
    values (?, ?, 1)
    on conflict(client_hash) do update set
      window_started_at = case
        when excluded.window_started_at - window_started_at >= ? then excluded.window_started_at
        else window_started_at
      end,
      attempts = case
        when excluded.window_started_at - window_started_at >= ? then 1
        else attempts + 1
      end
    where excluded.window_started_at - window_started_at >= ?
       or attempts < ?
  `).bind(
    clientHash,
    now,
    DEVICE_RATE_LIMIT_WINDOW_MS,
    DEVICE_RATE_LIMIT_WINDOW_MS,
    DEVICE_RATE_LIMIT_WINDOW_MS,
    maxAttempts,
  ).run();
  return changes(admitted) === 1;
}

/**
 * Counts one approval attempt against this client's budget, and says whether
 * it is within it. The browser page and the app route share the budget.
 */
export function admitApprovalAttempt(
  request: Request,
  env: DeviceAuthorizationEnv,
  now: number,
): Promise<boolean> {
  return checkDeviceRateLimit(request, env, now, "approval", APPROVAL_RATE_LIMIT_MAX_ATTEMPTS);
}

async function handleDeviceCode(
  request: Request,
  env: DeviceAuthorizationEnv,
  options: Required<Pick<DeviceAuthorizationRequestOptions, "now" | "randomBytes">>,
): Promise<Response> {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  // The issuance limit runs before the body is read: a caller who is already
  // over it costs one counter write, not a body parse.
  const now = options.now();
  if (!(await checkDeviceRateLimit(request, env, now, "issuance", DEVICE_CODE_RATE_LIMIT_MAX_ATTEMPTS))) {
    return json(
      { error: "rate_limited", error_description: "Too many device authorization requests. Try again shortly." },
      { status: 429, headers: { "retry-after": String(DEVICE_RATE_LIMIT_WINDOW_MS / 1000) } },
    );
  }
  const body = await parseJsonBody(request);
  const deviceSecret = nonEmptyString(body?.device_secret);
  if (!deviceSecret || deviceSecret.length < 32 || deviceSecret.length > 512) {
    return json({ error: "invalid_request", error_description: "device_secret is required" }, { status: 400 });
  }

  // Optional, and never trusted on its own: it only says which machine key a
  // grant minted at the END of this sign-in may be spent on. Binding it here —
  // before the human authenticates — is what stops a removed machine from
  // obtaining a grant for itself out of a sign-in it did not participate in.
  const machineKey = nonEmptyString(body?.machine_key);
  if (machineKey && machineKey.length > MAX_MACHINE_KEY_CHARS) {
    return json({ error: "invalid_request", error_description: "machine_key is too long" }, { status: 400 });
  }

  const machineName = boundedDisplayText(body?.machine_name, MAX_MACHINE_NAME_CHARS);

  const expiresAt = now + DEVICE_CODE_TTL_SECONDS * 1000;
  const deviceCode = bytesToBase64Url(options.randomBytes(32));
  const deviceSecretHash = await sha256(deviceSecret);
  let userCode = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    userCode = randomUserCode(options.randomBytes);
    try {
      await env.DB.prepare(`
        insert into device_authorizations (
          device_code, user_code, device_secret_hash, status, poll_interval_seconds,
          created_at, expires_at, machine_key, machine_name
        ) values (?, ?, ?, 'pending', ?, ?, ?, ?, ?)
      `).bind(
        deviceCode,
        userCode,
        deviceSecretHash,
        DEVICE_POLL_INTERVAL_SECONDS,
        now,
        expiresAt,
        machineKey,
        machineName,
      ).run();
      break;
    } catch (error) {
      if (attempt === 4) throw error;
    }
  }

  const origin = trustedHttpsOrigin(env.DEVICE_PAGE_ORIGIN, { requireExactOrigin: true })
    ?? new URL(request.url).origin;
  const verificationUri = `${origin}/device`;
  return json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verificationUri,
    verification_uri_complete: `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
    expires_in: DEVICE_CODE_TTL_SECONDS,
    interval: DEVICE_POLL_INTERVAL_SECONDS,
  });
}

/**
 * Is this confirmation a same-origin submission of our own form?
 *
 * `Origin` alone answered this, and it refused real people. A browser sends
 * the text `null` as the `Origin` of a form POST from a page whose referrer
 * policy is `no-referrer`, which this page used to have. Some browsers also
 * omit `Origin` on a same-origin form POST. Either way the person saw
 * "Confirmation required" on the page they were already on, and the sign-in
 * could never complete.
 *
 * When `Origin` is absent or `null`, `Sec-Fetch-Site` answers the same
 * question. The browser attaches it and a page cannot set it, which is why
 * this worker already trusts it in `diagnostics.ts`. A sandboxed frame or
 * another site also sends `Origin: null`, but its `Sec-Fetch-Site` is never
 * `same-origin`.
 *
 * A request with neither signal is still refused, and an `Origin` that is
 * present and wrong still fails.
 */
function isSameOriginConfirmation(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin")?.trim();
  if (origin && origin !== "null") return origin === url.origin;
  return request.headers.get("sec-fetch-site")?.trim().toLowerCase() === "same-origin";
}

async function handleDeviceApproval(
  request: Request,
  env: DeviceAuthorizationEnv,
  options: Required<Pick<DeviceAuthorizationRequestOptions, "now" | "randomBytes">>,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const userCode = normalizeUserCode(url.searchParams.get("user_code") ?? "");
    if (!userCode) return approvalForm();
    // A read-only preview. It names the computer only while the code can
    // still be confirmed: a dead code shows no client-chosen name.
    const row = await findByUserCode(env, userCode);
    const live = row?.status === "pending" && row.expires_at > options.now();
    return confirmationPage(userCode, live ? row.machine_name : null);
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!isSameOriginConfirmation(request, url)) {
    return approvalMessage("Confirmation required", "Open the DAEX sign-in page and confirm this device code.", 403);
  }

  let rawUserCode: string | null = null;
  try {
    // The same 8 KB streamed cap as the JSON device routes: request.formData()
    // would buffer and parse an anonymous body of any size before this check.
    const form = await readBoundedFormData(request, MAX_DEVICE_FLOW_BODY_BYTES);
    if (form) {
      const value = form.get("user_code");
      rawUserCode = typeof value === "string" ? value : null;
    }
  } catch {
    // Invalid form submissions fall through to the blank confirmation form.
  }
  const userCode = rawUserCode ? normalizeUserCode(rawUserCode) : null;
  if (!userCode) return approvalForm("");

  const now = options.now();
  if (!(await admitApprovalAttempt(request, env, now))) {
    return approvalMessage("Try again shortly", "Too many device-code attempts were made from this browser.", 429);
  }
  const row = await findByUserCode(env, userCode);
  if (!row) return approvalMessage("Code not found", "Check the code shown by DAEX and try again.", 404);
  if (isDeviceAuthorizationExpired(row, now)) {
    await env.DB.prepare(`
      update device_authorizations
         set status = 'expired', code_verifier = null, oauth_state_hash = null,
             access_token = null, refresh_token = null
       where device_code = ? and status in ('pending', 'approved')
    `)
      .bind(row.device_code)
      .run();
    return approvalMessage("Code expired", "Return to DAEX and start sign-in again.", 410);
  }
  if (row.status !== "pending") {
    return approvalMessage("Code already used", "Return to DAEX to continue.", 409);
  }
  if (row.code_verifier || row.oauth_state_hash) {
    return approvalMessage("Sign-in already started", "Finish the Clerk sign-in already open in this browser.", 409);
  }

  const oauth = clerkOAuthConfig(env);
  if (!oauth) return approvalMessage("Sign-in unavailable", "DAEX account login is not configured.", 503);
  const authorizeUrl = await claimForClerkSignIn(env, oauth, row.device_code, url.origin, options);
  if (!authorizeUrl) return approvalMessage("Code unavailable", "Return to DAEX and start sign-in again.", 409);
  return continueToSignIn(authorizeUrl);
}

export type ClerkOAuthConfig = { issuer: string; clientId: string };

/** This worker's Clerk OAuth application, or `null` when it is not configured. */
export function clerkOAuthConfig(env: DeviceAuthorizationEnv): ClerkOAuthConfig | null {
  const clientId = env.CLERK_OAUTH_CLIENT_ID.trim();
  if (!clientId) return null;
  try {
    return { issuer: normalizeIssuer(env.CLERK_ISSUER), clientId };
  } catch {
    return null;
  }
}

/**
 * Claim a pending device authorization for one Clerk sign-in and return its
 * authorize URL, or `null` when the code cannot be claimed any more. The claim
 * is atomic, so a code confirmed twice (two tabs, or the browser page and the
 * app) starts exactly one sign-in.
 */
export async function claimForClerkSignIn(
  env: DeviceAuthorizationEnv,
  oauth: ClerkOAuthConfig,
  deviceCode: string,
  origin: string,
  options: Required<Pick<DeviceAuthorizationRequestOptions, "now" | "randomBytes">>,
): Promise<string | null> {
  const codeVerifier = bytesToBase64Url(options.randomBytes(32));
  const codeChallenge = await sha256(codeVerifier);
  const oauthState = bytesToBase64Url(options.randomBytes(32));
  const oauthStateHash = await sha256(oauthState);
  const updated = await env.DB.prepare(`
    update device_authorizations
       set code_verifier = ?, oauth_state_hash = ?
     where device_code = ? and status = 'pending' and expires_at > ?
       and code_verifier is null and oauth_state_hash is null
  `).bind(codeVerifier, oauthStateHash, deviceCode, options.now()).run();
  if (changes(updated) < 1) return null;

  return `${oauth.issuer}/oauth/authorize?${encodeQuery([
    ["response_type", "code"],
    ["client_id", oauth.clientId],
    ["redirect_uri", `${origin}/device/callback`],
    ["code_challenge", codeChallenge],
    ["code_challenge_method", "S256"],
    ["state", oauthState],
    ["scope", "openid profile email offline_access"],
  ])}`;
}

async function handleDeviceCallback(
  request: Request,
  env: DeviceAuthorizationEnv,
  options: Required<Pick<DeviceAuthorizationRequestOptions, "fetchImpl" | "now">>,
): Promise<Response> {
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
  const url = new URL(request.url);
  const state = nonEmptyString(url.searchParams.get("state"));
  if (!state) return approvalMessage("Sign-in failed", "The authorization state was missing.", 400);
  const stateHash = await sha256(state);
  const row = await env.DB.prepare("select * from device_authorizations where oauth_state_hash = ?")
    .bind(stateHash)
    .first<DeviceAuthorizationRow>();
  const now = options.now();
  if (!row || !row.code_verifier || row.status !== "pending") {
    return approvalMessage("Sign-in failed", "This device authorization is not valid.", 400);
  }
  if (row.expires_at <= now) {
    await env.DB.prepare(`
      update device_authorizations
         set status = 'expired', code_verifier = null, oauth_state_hash = null,
             access_token = null, refresh_token = null
       where device_code = ?
    `)
      .bind(row.device_code)
      .run();
    return approvalMessage("Code expired", "Return to DAEX and start sign-in again.", 410);
  }

  // Browser retries can race while Clerk is consuming the one-time code. Clear
  // the indexed state as an atomic claim so only one callback may exchange it.
  const claimed = await env.DB.prepare(`
    update device_authorizations
       set oauth_state_hash = null
     where device_code = ? and status = 'pending' and oauth_state_hash = ?
       and code_verifier is not null and expires_at > ?
  `).bind(row.device_code, stateHash, now).run();
  if (changes(claimed) < 1) {
    return approvalMessage("Sign-in already processing", "Finish the DAEX sign-in already open in this browser.", 409);
  }

  const oauthError = nonEmptyString(url.searchParams.get("error"));
  const code = nonEmptyString(url.searchParams.get("code"));
  if (oauthError || !code) {
    await env.DB.prepare("update device_authorizations set status = 'error', error_message = ? where device_code = ? and status = 'pending'")
      .bind("DAEX account sign-in was not completed.", row.device_code)
      .run();
    return approvalMessage("Sign-in cancelled", "Return to DAEX and try again.", 400);
  }

  const oauth = clerkOAuthConfig(env);
  if (!oauth) {
    await env.DB.prepare("update device_authorizations set status = 'error', error_message = ? where device_code = ? and status = 'pending'")
      .bind("DAEX account login is not configured.", row.device_code)
      .run();
    return approvalMessage("Sign-in unavailable", "DAEX account login is not configured.", 503);
  }
  const { issuer, clientId } = oauth;
  const redirectUri = `${url.origin}/device/callback`;
  let tokenResponse: Response;
  try {
    tokenResponse = await options.fetchImpl(`${issuer}/oauth/token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: row.code_verifier,
        client_id: clientId,
        redirect_uri: redirectUri,
      }).toString(),
    });
  } catch {
    await env.DB.prepare("update device_authorizations set status = 'error', error_message = ? where device_code = ? and status = 'pending'")
      .bind("OAuth token exchange failed.", row.device_code)
      .run();
    return approvalMessage("Sign-in failed", "Return to DAEX and try again.", 502);
  }
  const rawTokenBody: unknown = await tokenResponse.json().catch(() => ({}));
  const tokenBody = isRecord(rawTokenBody) ? rawTokenBody : {};
  if (!tokenResponse.ok) {
    const message = nonEmptyString(tokenBody.error_description) ?? nonEmptyString(tokenBody.error) ?? "OAuth token exchange failed.";
    await env.DB.prepare("update device_authorizations set status = 'error', error_message = ? where device_code = ? and status = 'pending'")
      .bind(message, row.device_code)
      .run();
    return approvalMessage("Sign-in failed", "Return to DAEX and try again.", 502);
  }
  const accessToken = nonEmptyString(tokenBody.access_token);
  const expiresIn = positiveInteger(tokenBody.expires_in);
  if (!accessToken || !expiresIn) {
    await env.DB.prepare("update device_authorizations set status = 'error', error_message = ? where device_code = ? and status = 'pending'")
      .bind("OAuth token response was missing required fields.", row.device_code)
      .run();
    return approvalMessage("Sign-in failed", "Return to DAEX and try again.", 502);
  }

  const approved = await env.DB.prepare(`
    update device_authorizations
       set status = 'approved', access_token = ?, refresh_token = ?, token_type = ?,
           expires_in = ?, approved_at = ?, code_verifier = null, oauth_state_hash = null
     where device_code = ? and status = 'pending' and expires_at > ?
  `).bind(
    accessToken,
    nonEmptyString(tokenBody.refresh_token),
    nonEmptyString(tokenBody.token_type) ?? "Bearer",
    expiresIn,
    now,
    row.device_code,
    now,
  ).run();
  if (changes(approved) < 1) return approvalMessage("Code unavailable", "Return to DAEX and start sign-in again.", 409);
  return approvalMessage("You're signed in", "Go back to DAEX.");
}

async function handleDeviceToken(
  request: Request,
  env: DeviceAuthorizationEnv,
  options: Required<Pick<DeviceAuthorizationRequestOptions, "now">>
    & Pick<DeviceAuthorizationRequestOptions, "mintPairingGrant" | "escrowGrant">,
): Promise<Response> {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const body = await parseJsonBody(request);
  const deviceCode = nonEmptyString(body?.device_code);
  const deviceSecret = nonEmptyString(body?.device_secret);
  if (!deviceCode || !deviceSecret) {
    return json({ error: "invalid_request", error_description: "device_code and device_secret are required" }, { status: 400 });
  }
  const row = await findByDeviceCode(env, deviceCode);
  if (!row) return json({ error: "invalid_grant" }, { status: 401 });
  const suppliedSecretHash = await sha256(deviceSecret);
  if (!constantTimeEqual(suppliedSecretHash, row.device_secret_hash)) {
    return json({ error: "invalid_grant" }, { status: 401 });
  }

  const now = options.now();
  if (isDeviceAuthorizationExpired(row, now)) {
    await env.DB.prepare(`
      update device_authorizations
         set status = 'expired', code_verifier = null, oauth_state_hash = null,
             access_token = null, refresh_token = null
       where device_code = ? and status in ('pending', 'approved')
    `).bind(deviceCode).run();
    return json({ error: "expired" }, { status: 400 });
  }
  if (row.status === "consumed") return json({ error: "invalid_grant" }, { status: 401 });
  if (row.status === "error") {
    return json({ error: "access_denied", error_description: row.error_message ?? "DAEX account sign-in failed." }, { status: 400 });
  }

  const intervalMs = row.poll_interval_seconds * 1000;
  if (row.last_polled_at != null && now - row.last_polled_at < intervalMs) {
    const nextInterval = row.poll_interval_seconds + DEVICE_SLOW_DOWN_INCREMENT_SECONDS;
    await env.DB.prepare("update device_authorizations set last_polled_at = ?, poll_interval_seconds = ? where device_code = ?")
      .bind(now, nextInterval, deviceCode)
      .run();
    return json({ error: "slow_down", interval: nextInterval }, { status: 400 });
  }
  await env.DB.prepare("update device_authorizations set last_polled_at = ? where device_code = ?")
    .bind(now, deviceCode)
    .run();

  if (row.status === "pending") {
    return json({ error: "authorization_pending", interval: row.poll_interval_seconds }, { status: 400 });
  }
  if (!row.access_token || !row.expires_in) {
    return json({ error: "server_error" }, { status: 500 });
  }

  const oauth = clerkOAuthConfig(env);
  if (!oauth) return json({ error: "server_error" }, { status: 500 });

  const approvedToken = {
    access_token: row.access_token,
    refresh_token: row.refresh_token,
    token_type: row.token_type ?? "Bearer",
    expires_in: row.approved_at == null
      ? row.expires_in
      : Math.max(1, Math.ceil((row.approved_at + row.expires_in * 1000 - now) / 1000)),
    oauth_issuer: oauth.issuer,
    oauth_client_id: oauth.clientId,
  };

  const consumed = await env.DB.prepare(`
    update device_authorizations
       set status = 'consumed', consumed_at = ?, access_token = null, refresh_token = null
     where device_code = ? and device_secret_hash = ? and status = 'approved'
  `).bind(now, deviceCode, suppliedSecretHash).run();
  if (changes(consumed) < 1) return json({ error: "invalid_grant" }, { status: 401 });

  // Mint the pairing grant only after the one-time consume has been won, so a
  // racing second redemption of the same device code cannot mint a second
  // grant. A machine that never declared a machine key gets none, and a mint
  // failure degrades to a normal sign-in rather than failing it: the grant is
  // the SECOND proof path for re-pairing, never a precondition for logging in.
  const pairingGrant = row.machine_key && options.mintPairingGrant
    ? await options.mintPairingGrant({
      accessToken: approvedToken.access_token,
      machineKey: row.machine_key,
    }).catch(() => null)
    : null;
  // Kept on the same terms: only once the consume is won, so a racing second
  // redemption stores nothing, and never at the cost of the sign-in.
  const grantStored = row.machine_key && approvedToken.refresh_token && options.escrowGrant
    ? await options.escrowGrant({
      accessToken: approvedToken.access_token,
      refreshToken: approvedToken.refresh_token,
      machineKey: row.machine_key,
    }).catch(() => false)
    : false;
  return json({
    ...approvedToken,
    ...(pairingGrant ? { pairing_grant: pairingGrant } : {}),
    // The machine uploads the grant itself (`PUT .../grant`) unless this is true.
    grant_stored: grantStored === true,
  });
}

/** The request options with their production defaults filled in. */
export function resolveDeviceRequestOptions(options: DeviceAuthorizationRequestOptions) {
  return {
    // Wrapped, never stored bare: the callback calls this as
    // `options.fetchImpl(...)`, and the Workers runtime refuses a `fetch`
    // whose `this` is not the global scope ("Illegal invocation"). Stored bare,
    // every token exchange threw, and every "Confirm it's you" ended as
    // "Sign-in failed" with "OAuth token exchange failed." in the row.
    fetchImpl: options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)),
    now: options.now ?? Date.now,
    randomBytes: options.randomBytes ?? defaultRandomBytes,
    mintPairingGrant: options.mintPairingGrant,
    escrowGrant: options.escrowGrant,
  };
}

export async function handleDeviceAuthorizationRequest(
  request: Request,
  env: DeviceAuthorizationEnv,
  options: DeviceAuthorizationRequestOptions = {},
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  const resolved = resolveDeviceRequestOptions(options);
  if (pathname === "/device/code") return handleDeviceCode(request, env, resolved);
  if (pathname === "/device") return handleDeviceApproval(request, env, resolved);
  if (pathname === "/device/callback") return handleDeviceCallback(request, env, resolved);
  if (pathname === "/device/token") return handleDeviceToken(request, env, resolved);
  return null;
}

export const deviceAuthorizationInternals = {
  APPROVAL_RATE_LIMIT_MAX_ATTEMPTS,
  DEVICE_CODE_TTL_SECONDS,
  DEVICE_POLL_INTERVAL_SECONDS,
  normalizeUserCode,
};
