/**
 * `POST /webhooks/clerk` — Clerk's `user.created` and `user.deleted` webhooks,
 * turned into one `ade_signed_up` / `ade_account_deleted` PostHog event per
 * account.
 *
 * Sign-up happens on Clerk's own pages, so no ADE app sees it; this is the one
 * place that sees every sign-up exactly once. The event goes out under the same
 * distinct id every ADE client identifies with (`ade_user_` + a hash of the
 * Clerk user id, `identifyAccount` in productAnalyticsService.ts and
 * ProductAnalytics.swift), so it lands on the person those clients build.
 *
 * Clerk delivers through Svix: the request is signed with
 * `CLERK_WEBHOOK_SIGNING_SECRET`. The event uuid is derived from the Clerk
 * user id (`signupEventUuid`, `accountDeletedEventUuid`), so a retried
 * delivery and `scripts/analytics/reconcile-signups.mjs`, which backfills
 * sign-ups the webhook missed, all produce the same uuid for one account and
 * PostHog keeps one copy. `email.created` goes to `newDeviceEmail.ts` (Clerk's
 * "new device" email, which ADE sends itself). Every other Clerk event type is
 * acknowledged and ignored.
 *
 * Test and internal accounts carry `ade_internal: true` in their Clerk
 * private or public metadata; the sign-up then carries `is_internal: true`
 * (event property and person property) so dashboards can leave them out.
 *
 * `signup_surface`, `signup_source` and `signup_entry` come from the client's suggestion in
 * Clerk's `unsafe_metadata` and pass only as values of closed lists
 * (`signupOrigin`); everything else is `unknown`.
 *
 * `CLERK_WEBHOOK_SIGNING_SECRET` must be set, and `POSTHOG_PROJECT_TOKEN` for
 * sign-ups. Without them the route answers 503 and Clerk keeps retrying for a
 * while; a `user.deleted` still deletes the account's ADE Cloud data with no token.
 */

import type { RelayAccountPurgeEnv } from "./activityRelay";
import { alertSignupBurst, recordSignupIp, signupClientIp } from "./cloud/abuseSignals";
import { eraseAccountData, recordAccountErasure } from "./accountErasure";
import type { GithubAppEnv } from "./githubApp/grants";
import { reportCloudFailure } from "./cloud/store";
import { hasInternalFlag } from "./cloud/email";
import { accountDistinctId, uuidFromSeed } from "./sinkUtils";
import { verifyWebhookSignature } from "./webhookSignature";
import { handleClerkEmailCreated } from "./newDeviceEmail";
import { scheduleWelcomeEmail } from "./welcomeEmail";

/** `RelayAccountPurgeEnv`: a `user.deleted` also removes the account's vault and settings on the push relay. */
export type SignupAnalyticsEnv = RelayAccountPurgeEnv & Partial<Omit<GithubAppEnv, "DB">> & {
  CLERK_WEBHOOK_SIGNING_SECRET?: string;
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_HOST?: string;
  /** For `user.deleted`: the account's ADE Cloud computers, plan and saved chats go with it, its lane shares close, and its project list goes. */
  DB?: D1Database;
  CLOUD_CHATS?: R2Bucket;
  AGENT37_API_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  /** The plan prices: a deleted account's plan subscriptions are known by them (`cancelAccountSubscription`). */
  STRIPE_PLAN_PRICE_ID?: string;
  STRIPE_PRO_PRICE_ID?: string;
  STRIPE_MAX_PRICE_ID?: string;
  /** Keys the hashed sign-up address (`cloud/abuseSignals.ts`). */
  CLOUD_CHAT_MASTER_KEY?: string;
  /** The owner's sign-up burst alert (`cloud/abuseSignals.ts` `alertSignupBurst`). */
  RESEND_API_KEY?: string;
  CLOUD_ALERT_EMAIL?: string;
  BILLING_RETURN_ORIGIN?: string;
};

const ROUTE = "/webhooks/clerk";
/** Room for `email.created`, which carries a whole rendered email. */
const MAX_BODY_BYTES = 512 * 1024;
const SIGNUP_METHODS = new Set(["google", "github", "apple", "microsoft", "gitlab", "discord", "linear"]);
/**
 * Where the sign-up happened, as the client suggests it in Clerk's
 * `unsafe_metadata.daex_signup_surface` (desktop and CLI sign-ups run on the
 * web client's `/sign-in` page with `?surface=`, the web client's own page says
 * `web_client`, the iPhone app `ios`). The person can write that metadata, so
 * only these values pass; anything else is `unknown`.
 */
export const SIGNUP_SURFACES = new Set(["desktop", "ios", "web_client", "site", "cli", "unknown"]);
/**
 * The first-touch source the web client carries from the marketing site
 * (`unsafe_metadata.daex_signup_source`, a slug the site derives from the
 * visitor's first referrer or utm_source). Same rule: these slugs or `unknown`.
 */
export const SIGNUP_SOURCES = new Set([
  "google", "bing", "chatgpt", "perplexity", "claude", "producthunt", "github", "x", "reddit", "hn",
  "youtube", "linkedin", "direct", "other", "unknown",
]);
/**
 * The marketing-site button that opened the web app the sign-up happened in
 * (`unsafe_metadata.daex_signup_entry`, from `?daex_entry=` on the site's link):
 * `site_cloud_cta` is the home page's "Get a free cloud computer" button.
 */
export const SIGNUP_ENTRIES = new Set(["site_cloud_cta", "unknown"]);

export function isSignupAnalyticsRequest(url: URL): boolean {
  return url.pathname === ROUTE;
}

/**
 * The `ade_signed_up` uuid for one account. The webhook, its retries and the
 * reconcile backfill (`scripts/analytics/reconcile-signups.mjs`, which copies
 * this) all derive the same one, so PostHog keeps one sign-up per account.
 * PostHog deduplicates on uuid, distinct id, event and the event's day, so
 * the timestamp must also stay Clerk's `created_at` everywhere.
 */
export function signupEventUuid(userId: string): Promise<string> {
  return uuidFromSeed(`ade-signed-up-v1:${userId}`);
}

/** The `ade_account_deleted` uuid for one account, same idea as `signupEventUuid`. */
export function accountDeletedEventUuid(userId: string): Promise<string> {
  return uuidFromSeed(`ade-account-deleted-v1:${userId}`);
}

type ClerkUserData = {
  id?: unknown;
  created_at?: unknown;
  deleted?: unknown;
  external_accounts?: Array<{ provider?: unknown }>;
  password_enabled?: unknown;
  private_metadata?: unknown;
  public_metadata?: unknown;
  unsafe_metadata?: unknown;
};

type ClerkUserEvent = {
  type?: unknown;
  /** When Clerk created the event (ms); the same on every retry. */
  timestamp?: unknown;
  data?: ClerkUserData;
};

/** `google`, `github`, … for an OAuth sign-up; `email` otherwise. Never the address. */
export function signupMethod(data: ClerkUserData | undefined): string {
  const provider = data?.external_accounts?.[0]?.provider;
  if (typeof provider === "string") {
    const name = provider.replace(/^oauth_/, "").toLowerCase();
    return SIGNUP_METHODS.has(name) ? name : "other_oauth";
  }
  return "email";
}

/**
 * `signup_surface`, `signup_source` and `signup_entry` from the sign-up's `unsafe_metadata`.
 * The client only suggests them: a value outside the closed lists, free text
 * included, never reaches PostHog and reads as `unknown`.
 */
export function signupOrigin(data: ClerkUserData | undefined): { surface: string; source: string; entry: string } {
  const metadata = typeof data?.unsafe_metadata === "object" && data.unsafe_metadata !== null
    ? data.unsafe_metadata as Record<string, unknown>
    : {};
  const pick = (value: unknown, allowed: ReadonlySet<string>): string =>
    typeof value === "string" && allowed.has(value) ? value : "unknown";
  return {
    surface: pick(metadata.daex_signup_surface, SIGNUP_SURFACES),
    source: pick(metadata.daex_signup_source, SIGNUP_SOURCES),
    entry: pick(metadata.daex_signup_entry, SIGNUP_ENTRIES),
  };
}

/** The body as text, or null past `MAX_BODY_BYTES`; stops reading once it is over. */
async function readBoundedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export async function handleSignupAnalyticsRequest(
  request: Request,
  env: SignupAnalyticsEnv,
): Promise<Response> {
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
  const secret = env.CLERK_WEBHOOK_SIGNING_SECRET?.trim();
  const token = env.POSTHOG_PROJECT_TOKEN?.trim();
  const analyticsToken = token && /^phc_[A-Za-z0-9_-]{8,}$/.test(token) ? token : null;
  // Without analytics a deleted account must still lose its ADE Cloud data.
  if (!secret || (!analyticsToken && !env.DB)) return json(503, { error: "not_configured" });

  const id = request.headers.get("svix-id") ?? "";
  const timestamp = request.headers.get("svix-timestamp") ?? "";
  const signatureHeader = request.headers.get("svix-signature") ?? "";
  if (!id || !timestamp || !signatureHeader) return json(400, { error: "missing_signature" });
  const body = await readBoundedBody(request);
  if (body === null) return json(413, { error: "too_large" });
  const verified = await verifyWebhookSignature({
    secret,
    id,
    timestamp,
    body,
    signatureHeader,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (verified === "secret_unreadable") reportCloudFailure("signup_webhook_secret_unreadable", {}, "signup");
  // Clerk delivers a refused event again for about a day, then drops it; with ADE sending the new-device email
  // (`newDeviceEmail.ts`), a signing secret out of step would lose that notice, so a refusal is reported.
  if (verified === "invalid") reportCloudFailure("clerk_webhook_bad_signature", {}, "signup");
  if (verified !== "valid") return json(401, { error: "bad_signature" });

  let payload: ClerkUserEvent;
  try {
    payload = JSON.parse(body) as ClerkUserEvent;
  } catch {
    return json(400, { error: "bad_json" });
  }
  // Clerk's "new device" email, which ADE sends itself (`newDeviceEmail.ts`); every other email is ignored there.
  if (payload.type === "email.created") {
    const eventAt = typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp) ? payload.timestamp : Date.now();
    return handleClerkEmailCreated(env, (payload.data ?? {}) as Parameters<typeof handleClerkEmailCreated>[1], eventAt);
  }
  if (payload.type !== "user.created" && payload.type !== "user.deleted") return json(200, { ignored: true });
  const userId = typeof payload.data?.id === "string" ? payload.data.id.trim() : "";
  if (!userId || userId.length > 512) return json(400, { error: "bad_user" });

  if (payload.type === "user.deleted" && env.DB) {
    // Before the capture, so a failure here asks Clerk to deliver again. The
    // record first: the minute cron runs the deletion again until no token
    // from before it works (`accountErasure.ts`), even if every delivery fails.
    const erasureEnv = { ...env, DB: env.DB };
    try {
      await recordAccountErasure(env.DB, userId, Date.now());
    } catch (error) {
      reportCloudFailure("account.erasure_record_failed", { userId, message: error instanceof Error ? error.message : "unknown" });
      return json(502, { error: "erasure_record_failed" });
    }
    const failure = await eraseAccountData(erasureEnv, userId);
    if (failure) return json(502, { error: failure.error });
  }
  // The sign-up's address, hashed, for the daily report's burst alarm (`cloud/abuseSignals.ts`). Never fails the webhook.
  if (payload.type === "user.created" && env.DB) {
    const createdAtMs = typeof payload.data?.created_at === "number" ? payload.data.created_at : Date.now();
    // The day-2 getting-started email (`welcomeEmail.ts`). Nothing else makes
    // its row, so a failed write asks Clerk to deliver again; every step of a
    // `user.created` is safe to repeat (the row and the address keep the first).
    try {
      await scheduleWelcomeEmail(env.DB, { userId, signedUpAtMs: createdAtMs, internal: hasInternalFlag(payload.data) });
    } catch (error) {
      reportCloudFailure("welcome_email.schedule_failed", { message: error instanceof Error ? error.message : "unknown" }, "signup");
      return json(502, { error: "welcome_email_schedule_failed" });
    }
    const ipHash = await recordSignupIp({ DB: env.DB, CLOUD_CHAT_MASTER_KEY: env.CLOUD_CHAT_MASTER_KEY }, userId, signupClientIp(payload), createdAtMs);
    // The owner hears of a burst from one address at once (alert only, nobody is held).
    if (ipHash) await alertSignupBurst({ ...env, DB: env.DB }, userId, ipHash, Date.now());
  }
  if (!analyticsToken) return payload.type === "user.deleted" ? json(200, { deleted: true }) : json(503, { error: "not_configured" });

  const distinctId = await accountDistinctId(userId);
  let capture: Record<string, unknown>;
  if (payload.type === "user.created") {
    const createdAtMs = typeof payload.data?.created_at === "number" ? payload.data.created_at : null;
    const signedUpAt = createdAtMs ? new Date(createdAtMs).toISOString() : null;
    const isInternal = hasInternalFlag(payload.data);
    const origin = signupOrigin(payload.data);
    capture = {
      api_key: analyticsToken,
      distinct_id: distinctId,
      event: "ade_signed_up",
      uuid: await signupEventUuid(userId),
      ...(signedUpAt ? { timestamp: signedUpAt } : {}),
      properties: {
        signup_method: signupMethod(payload.data),
        signup_surface: origin.surface,
        signup_source: origin.source,
        signup_entry: origin.entry,
        client: "account",
        interactive: true,
        is_internal: isInternal,
        $set: { is_internal: isInternal },
        $set_once: {
          clerk_user_id: userId,
          signed_up_at: signedUpAt,
          signup_surface: origin.surface,
          signup_source: origin.source,
          signup_entry: origin.entry,
        },
        $geoip_disable: true,
      },
    };
  } else {
    // Clerk's deleted payload is `{ id, object, deleted: true }`: no metadata
    // and no created_at. The event's own timestamp is the same on a retry, so
    // the retry lands on the same day and PostHog still keeps one.
    const eventMs = typeof payload.timestamp === "number" ? payload.timestamp : null;
    capture = {
      api_key: analyticsToken,
      distinct_id: distinctId,
      event: "ade_account_deleted",
      uuid: await accountDeletedEventUuid(userId),
      ...(eventMs ? { timestamp: new Date(eventMs).toISOString() } : {}),
      properties: {
        client: "account",
        interactive: true,
        $geoip_disable: true,
      },
    };
  }
  const host = (env.POSTHOG_HOST?.trim() || "https://us.i.posthog.com").replace(/\/+$/, "");
  const response = await fetch(`${host}/i/v0/e/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(capture),
  });
  // A failed capture asks Clerk to deliver again; the uuid keeps it one event.
  if (!response.ok) return json(502, { error: "capture_failed" });
  // Over its quota PostHog answers 200 and drops the event; Clerk retries for
  // about three days, which usually outlasts it.
  const result = (await response.json().catch(() => null)) as { quota_limited?: unknown } | null;
  if (Array.isArray(result?.quota_limited) && result.quota_limited.length > 0) {
    return json(503, { error: "capture_quota_limited" });
  }
  return json(200, { captured: true });
}
