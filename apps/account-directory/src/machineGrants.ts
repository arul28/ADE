import { verifyCallerToken, type CallerTokenEnv } from "./callerToken";
import { seal, sha256Hex, tokenKey, unseal } from "./githubApp/seal";
import { logCloud, reportCloudFailure } from "./cloud/store";

/**
 * What the server keeps to end a removed computer's sign-in, and the check
 * that turns a signed-out computer away.
 *
 * A computer signs in to DAEX with a Clerk OAuth grant: a short access token
 * and a refresh token it renews directly at Clerk. Clerk ends a grant when it
 * is handed any refresh token of that grant (`revoke_token`), including the
 * grant's first one after it rotated. So the server keeps the first refresh
 * token of each grant a computer holds (`machine_grants`), sealed with
 * `MACHINE_GRANT_SEAL_KEY`, and on "Remove from account" (and on its own
 * sign-out, and when its DAEX Cloud computer is deleted) hands each one to
 * Clerk. A stored token is NEVER used to refresh: Clerk treats a rotated token
 * presented at `/oauth/token` as reuse and ends the grant, so a refresh with it
 * would sign the computer out by accident. It is only ever revoked.
 *
 * Access tokens are short-lived JWTs that name no grant, so the server also
 * refuses by machine: DAEX builds send their machine key in
 * `X-ADE-Machine-Key`, and `refuseSignedOutMachine` answers
 * `machine_signed_out` for a key that was removed: one point read, only when
 * the header is there.
 */

export const MACHINE_KEY_HEADER = "x-ade-machine-key";
export const MACHINE_SIGNED_OUT_CODE = "machine_signed_out";

const CLERK_BACKEND_API_URL = "https://api.clerk.com/v1";
const CLERK_TIMEOUT_MS = 5_000;
const MAX_MACHINE_KEY_CHARS = 128;
/** A Clerk refresh token is a few dozen characters; the cap is slack, not a shape check. */
export const MAX_REFRESH_TOKEN_CHARS = 4_096;
/**
 * Grants one machine key may keep on file. A computer holds one grant at a
 * time; a few more cover re-sign-ins whose old grant is still being revoked.
 * The cap only bounds a client that uploads in a loop.
 */
export const MAX_GRANTS_PER_MACHINE = 10;
/** One revoke call is held this long, so the cron and a request never both send it. */
const REVOKE_LEASE_MS = 2 * 60_000;
/** Waits between failed revokes; the last repeats. */
const DAY_MS = 24 * 60 * 60_000;
const REVOKE_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 12 * 60 * 60_000, 24 * 60 * 60_000];
/** After this many failed calls a grant stops being retried and is reported once. */
const MAX_REVOKE_ATTEMPTS = 12;
/** Grants the minute cron revokes per tick. */
const CRON_BATCH = 20;

export type MachineGrantEnv = CallerTokenEnv & {
  DB: D1Database;
  /** 32 random bytes, base64. Unset or malformed: nothing is kept and the grant upload answers 503. */
  MACHINE_GRANT_SEAL_KEY?: string;
  /** Clerk Backend API key, for `revoke_token`. */
  CLERK_SECRET_KEY?: string;
  /** The Clerk OAuth application's id (`oa_…`) that DAEX computers sign in with. */
  CLERK_OAUTH_APPLICATION_ID?: string;
};

type GrantRow = {
  user_id: string;
  machine_key: string;
  grant_id: string;
  sealed_refresh_token: string;
  revoke_attempts: number;
};

export type GrantRevocationSummary = {
  /** Grants Clerk confirmed ended in this call. */
  revoked: number;
  /** Grants still waiting (the cron retries them). */
  pending: number;
  /** No grant was on file for the key: an install from before grants were kept. */
  unknown: boolean;
};

function json(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...(init.headers ?? {}) },
  });
}

/** The additional data a stored token is sealed with: it opens only on its own row. */
const grantAad = (userId: string, machineKey: string, grantId: string): string =>
  `ade.machine-grant.v1:${userId}:${machineKey}:${grantId}`;

/** The machine key a DAEX build named in `X-ADE-Machine-Key`, or null. */
export function requestMachineKey(request: Request): string | null {
  const value = request.headers.get(MACHINE_KEY_HEADER)?.trim() ?? "";
  return value && value.length <= MAX_MACHINE_KEY_CHARS ? value : null;
}

/** A token issued before the account's latest removal, on a route that holds secrets: renew it and retry. */
export const ACCOUNT_TOKEN_STALE_CODE = "account_token_stale";

/**
 * The 401 that asks the caller to renew its token (`ACCOUNT_TOKEN_STALE_CODE`).
 * The brain, the web client and the iPhone renew theirs and retry. The desktop
 * and the CLI send the token the brain last renewed, so they pass once the
 * brain has renewed it.
 */
export function accountTokenStaleResponse(): Response {
  return json({
    error: "Your DAEX sign-in needs a refresh. Try again.",
    code: ACCOUNT_TOKEN_STALE_CODE,
  }, { status: 401 });
}

/**
 * The refusal for a request from a computer that was removed from this
 * account (`revoked_machines.sign_out = 1`), or null. Call it right after the
 * bearer is verified.
 *
 * - `X-ADE-Machine-Key` names a removed computer: `403 machine_signed_out`.
 *   Without `secrets`, no header means no read.
 * - `secrets` (routes that hold secrets or hand out credentials): the access
 *   token was issued before the account's latest removal, with or without the
 *   header: `401 account_token_stale`. A token renewed since is accepted.
 *   Deleting a DAEX Cloud computer is no removal here: idle cleanup does it
 *   too, with nobody at the account's other computers.
 *
 * One query: the named key is one primary-key read, and the cloud computers
 * deleted in the day before a removal are read only when that removal is newer
 * than the token.
 */
export async function refuseSignedOutMachine(
  request: Request,
  userId: string,
  env: Pick<MachineGrantEnv, "DB">,
  secrets?: { tokenIssuedAtMs: number | null },
): Promise<Response | null> {
  const machineKey = requestMachineKey(request);
  if (!machineKey && !secrets) return null;
  // `iat` is whole seconds: a token from the removal's own second passes.
  const staleFrom = !secrets ? null : secrets.tokenIssuedAtMs === null ? 0 : secrets.tokenIssuedAtMs + 1_000;
  // A key that went on a cloud computer's row only after its removal still counts as removed (`deleted_at`).
  const row = await env.DB.prepare(`
    select
      (select revoked_at from revoked_machines where user_id = ?1 and machine_key = ?2 and sign_out = 1) as revoked_at,
      case when ?3 is not null then exists (
        select 1 from revoked_machines r
         where r.user_id = ?1 and r.sign_out = 1 and r.revoked_at >= ?3
           and not exists (
             select 1 from cloud_computers c
              where c.user_id = ?1 and c.deleted_at between r.revoked_at - ${DAY_MS} and r.revoked_at and lower(c.machine_key) = lower(r.machine_key)
           )
      ) else 0 end as stale
  `).bind(userId, machineKey, staleFrom).first<{ revoked_at: number | null; stale: number }>();
  const path = new URL(request.url).pathname.split("/").slice(0, 3).join("/");
  if (machineKey && row?.revoked_at != null) {
    logCloud("directory.signed_out_refused", { machineKeyPrefix: machineKey.slice(0, 8), path });
    return json({
      error: "This computer was removed from your account and signed out. Sign in again to use it.",
      code: MACHINE_SIGNED_OUT_CODE,
      revokedAt: row.revoked_at,
    }, { status: 403 });
  }
  if (!row?.stale) return null;
  logCloud("directory.stale_token_refused", { path });
  return accountTokenStaleResponse();
}

/**
 * Keep a grant's refresh token for this machine key. Idempotent per token.
 * `revokeOlder`: the token is the first of a grant the server just watched
 * being made (the device sign-in), so the key's other grants are left over
 * from earlier sign-ins and are queued for revocation, unless another live
 * DAEX Cloud computer of the account carries the same key (a copy). Such a
 * sign-in is kept past the per-key cap (the device flow bounds it, and the old
 * grants leave as they are revoked); an upload is not.
 */
export async function storeMachineGrant(
  env: MachineGrantEnv,
  args: { userId: string; machineKey: string; refreshToken: string; nowMs: number; revokeOlder: boolean; queueIfSignedOut?: boolean },
): Promise<"stored" | "unavailable" | "too_many"> {
  const key = await tokenKey(env.MACHINE_GRANT_SEAL_KEY);
  if (!key) return "unavailable";
  const grantId = await sha256Hex(args.refreshToken);
  const sealed = await seal(key, args.refreshToken, grantAad(args.userId, args.machineKey, grantId));
  const result = await env.DB.prepare(`
    insert into machine_grants (user_id, machine_key, grant_id, sealed_refresh_token, oauth_client_id, created_at, revoke_requested_at, revoke_next_at)
    -- An upload that lands after Remove (?9 = 1) goes straight into the revoke
    -- queue, in this same statement, so Remove can never miss it.
    select ?1, ?2, ?3, ?4, ?5, ?6,
      case when ?9 = 1 and exists (select 1 from revoked_machines where user_id = ?1 and machine_key = ?2 and sign_out = 1) then ?6 end,
      case when ?9 = 1 and exists (select 1 from revoked_machines where user_id = ?1 and machine_key = ?2 and sign_out = 1) then ?6 end
     where exists (select 1 from machine_grants where user_id = ?1 and machine_key = ?2 and grant_id = ?3)
        or ?8 = 1
        or (select count(*) from machine_grants where user_id = ?1 and machine_key = ?2) < ?7
    on conflict (user_id, machine_key, grant_id) do nothing
  `).bind(args.userId, args.machineKey, grantId, sealed, env.CLERK_OAUTH_CLIENT_ID, args.nowMs, MAX_GRANTS_PER_MACHINE, args.revokeOlder ? 1 : 0, args.queueIfSignedOut ? 1 : 0).run();
  if ((result.meta?.changes ?? 0) === 0) {
    const kept = await env.DB.prepare("select 1 as n from machine_grants where user_id = ? and machine_key = ? and grant_id = ?")
      .bind(args.userId, args.machineKey, grantId).first<{ n: number }>();
    if (!kept) return "too_many";
  }
  if (args.revokeOlder) {
    // Queued, not sent here: the cron sends it within a minute, so the sign-in
    // that made the new grant never waits on Clerk.
    await env.DB.prepare(`
      update machine_grants
         set revoke_requested_at = coalesce(revoke_requested_at, ?1), revoke_next_at = coalesce(revoke_next_at, ?1)
       where user_id = ?2 and machine_key = ?3 and grant_id <> ?4
         and (select count(*) from cloud_computers c
               where c.user_id = ?2 and c.machine_key = ?3 and c.deleted_at is null) < 2
    `).bind(args.nowMs, args.userId, args.machineKey, grantId).run();
  }
  return "stored";
}

/**
 * `/device/token`'s hook, after the one-time consume was won: keep the new
 * grant for the machine that signed in. The account comes from the access
 * token minted with it. Never fails the sign-in.
 */
export async function escrowDeviceGrant(
  env: MachineGrantEnv,
  args: { accessToken: string; refreshToken: string; machineKey: string; nowMs: number },
): Promise<boolean> {
  let userId: string;
  try {
    userId = await verifyCallerToken(args.accessToken, env);
  } catch {
    return false;
  }
  const outcome = await storeMachineGrant(env, { userId, machineKey: args.machineKey, refreshToken: args.refreshToken, nowMs: args.nowMs, revokeOlder: true });
  if (outcome !== "stored") logCloud("directory.grant_not_kept", { outcome, machineKeyPrefix: args.machineKey.slice(0, 8) });
  return outcome === "stored";
}

/** Hand one refresh token to Clerk's revoke endpoint. True once Clerk says the grant is gone. */
async function revokeAtClerk(env: MachineGrantEnv, refreshToken: string): Promise<{ ok: true } | { ok: false; status: number }> {
  const secretKey = env.CLERK_SECRET_KEY?.trim();
  const applicationId = env.CLERK_OAUTH_APPLICATION_ID?.trim();
  if (!secretKey || !applicationId) return { ok: false, status: 0 };
  let status = 0;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(`${CLERK_BACKEND_API_URL}/oauth_applications/${encodeURIComponent(applicationId)}/revoke_token`, {
        method: "POST",
        headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
        body: JSON.stringify({ token: refreshToken }),
        signal: AbortSignal.timeout(CLERK_TIMEOUT_MS),
      });
      status = response.status;
      await response.body?.cancel().catch(() => {});
      if (response.ok) return { ok: true };
      // A refused request heals on no retry; a 5xx or a 429 may.
      if (status < 500 && status !== 429) break;
    } catch {
      status = 0;
    }
  }
  return { ok: false, status };
}

/**
 * Revoke one claimed grant. A grant Clerk confirmed is deleted; a failure
 * waits its backoff, and after the last attempt stops (reported once).
 */
async function revokeClaimedGrant(env: MachineGrantEnv, row: GrantRow, nowMs: number): Promise<boolean> {
  const key = await tokenKey(env.MACHINE_GRANT_SEAL_KEY);
  let outcome: { ok: true } | { ok: false; status: number };
  if (!key) {
    // The seal key is unset or malformed: nothing can be opened yet; retry.
    outcome = { ok: false, status: 0 };
  } else {
    let refreshToken: string | null = null;
    try {
      refreshToken = await unseal(key, row.sealed_refresh_token, grantAad(row.user_id, row.machine_key, row.grant_id));
    } catch {
      refreshToken = null;
    }
    outcome = refreshToken ? await revokeAtClerk(env, refreshToken) : { ok: false, status: -1 };
  }
  const where = "where user_id = ? and machine_key = ? and grant_id = ?";
  const binds = [row.user_id, row.machine_key, row.grant_id];
  if (outcome.ok) {
    await env.DB.prepare(`delete from machine_grants ${where}`).bind(...binds).run();
    return true;
  }
  const attempts = row.revoke_attempts + 1;
  // A token this Worker can't open (the seal key changed) can never be sent: stop at once.
  const giveUp = attempts >= MAX_REVOKE_ATTEMPTS || outcome.status === -1;
  const nextAt = giveUp ? null : nowMs + REVOKE_BACKOFF_MS[Math.min(attempts - 1, REVOKE_BACKOFF_MS.length - 1)]!;
  await env.DB.prepare(`update machine_grants set revoke_attempts = ?, revoke_next_at = ? ${where}`)
    .bind(attempts, nextAt, ...binds).run();
  reportCloudFailure(giveUp ? "directory.grant_revoke_abandoned" : "directory.grant_revoke_failed", {
    userId: row.user_id,
    machineKeyPrefix: row.machine_key.slice(0, 8),
    code: outcome.status === -1 ? "unreadable" : outcome.status === 0 ? "unreachable_or_unconfigured" : `http_${outcome.status}`,
    attempts,
  }, "directory");
  return false;
}

/**
 * Take one grant for a revoke call: true when this caller holds it. One
 * statement, so the cron and a request never both send the same token.
 */
async function claimGrant(env: MachineGrantEnv, row: GrantRow, nowMs: number): Promise<boolean> {
  const claimed = await env.DB.prepare(`
    update machine_grants set revoke_next_at = ?
     where user_id = ? and machine_key = ? and grant_id = ? and revoke_next_at is not null and revoke_next_at <= ?
  `).bind(nowMs + REVOKE_LEASE_MS, row.user_id, row.machine_key, row.grant_id, nowMs).run();
  return (claimed.meta?.changes ?? 0) === 1;
}

/**
 * End every grant on file for this machine key at Clerk, now. Each grant is
 * first queued, so a failure here is retried by the minute cron rather than
 * dropped. Returns what happened, for the removal's answer.
 */
export async function revokeMachineGrants(
  env: MachineGrantEnv,
  args: { userId: string; machineKey: string; nowMs: number },
): Promise<GrantRevocationSummary> {
  await env.DB.prepare(`
    update machine_grants
       set revoke_requested_at = coalesce(revoke_requested_at, ?1),
           revoke_next_at = case when revoke_next_at is null or revoke_next_at > ?1 then ?1 else revoke_next_at end
     where user_id = ?2 and machine_key = ?3
  `).bind(args.nowMs, args.userId, args.machineKey).run();
  const rows = (await env.DB.prepare(`
    select user_id, machine_key, grant_id, sealed_refresh_token, revoke_attempts
      from machine_grants where user_id = ? and machine_key = ?
  `).bind(args.userId, args.machineKey).all<GrantRow>()).results ?? [];
  let revoked = 0;
  for (const row of rows) {
    if (!(await claimGrant(env, row, args.nowMs))) continue;
    if (await revokeClaimedGrant(env, row, args.nowMs)) revoked += 1;
  }
  return { revoked, pending: rows.length - revoked, unknown: rows.length === 0 };
}

/**
 * The minute cron: grants whose revoke is due (a failed call's retry, a
 * re-sign-in's leftover grant, a deleted DAEX Cloud computer's). One indexed
 * read when none is due.
 */
export async function runMachineGrantRevokes(env: MachineGrantEnv, nowMs: number): Promise<void> {
  const rows = (await env.DB.prepare(`
    select user_id, machine_key, grant_id, sealed_refresh_token, revoke_attempts
      from machine_grants
     where revoke_next_at is not null and revoke_next_at <= ?
     order by revoke_next_at
     limit ?
  `).bind(nowMs, CRON_BATCH).all<GrantRow>()).results ?? [];
  for (const row of rows) {
    if (!(await claimGrant(env, row, nowMs))) continue;
    await revokeClaimedGrant(env, row, nowMs);
  }
}
