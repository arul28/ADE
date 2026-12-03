/**
 * Every structured line this Worker emits, in one place.
 *
 * They share a service name and a correlation id on purpose: support joins them
 * to the request the client already logged, and to each other. Nothing here
 * ever carries a full machine key, a token, or a pairing grant.
 */

import * as Sentry from "@sentry/cloudflare";

const SERVICE = "ade-account-directory";

export function logActivityRelayFailure(args: {
  correlationId: string;
  operation: "purge" | "remove" | "remove_cloud" | "forget" | "restore" | "block";
  machineKey: string;
  reason: string;
  attempts: number;
}): void {
  console.error(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "activity_relay_failed",
    correlationId: args.correlationId,
    operation: args.operation,
    // The machine key is a capability-shaped secret; log only a tail marker.
    machine: args.machineKey.slice(-6),
    attempts: args.attempts,
    reason: args.reason.slice(0, 300),
  }));
}

/** Register refusals that describe the client's state, not a Worker fault. */
const CLIENT_STATE_REGISTER_REFUSALS: ReadonlySet<string> = new Set([
  "machine_revoked",
  "pairing_authentication_required",
]);

/**
 * One line per refused machine-membership change.
 *
 * Every refusal on this worker is a user who cannot get their computer back
 * onto their account, and the request that produced it is long gone by the time
 * they ask for help. Support has no other window into that: the client reports
 * only the code, and the D1 tables record what the state IS, never why a call
 * was turned away. So each refusal path emits exactly one line, and the fields
 * are chosen to be joinable — `correlationId` ties it to the request the client
 * logged, `userId` to the account, the prefixes to the specific install.
 *
 * PREFIXES ONLY. A machine key is a capability-shaped secret and a pairing
 * grant is a live credential; eight characters identify a row for a human
 * reading logs and are useless to anyone who reads them. Nothing here ever
 * carries a full key, a token, or a grant in any form.
 *
 * Workers observability keeps only a sample of requests, so the line alone
 * can be gone. Each refused register or remove is also a Sentry warning (a
 * kept duplicate, a removed machine and a re-pair with no fresh sign-in are
 * only the line, see below), one issue per event and code, with the
 * correlation id and the prefixes but no account id (the client's own log
 * holds the same correlation id). The Worker's Sentry budget (`admitEvent`)
 * bounds a burst.
 */
export function logDirectoryRefusal(args: {
  event: "directory.register_refused" | "directory.remove_refused" | "directory.forget_refused" | "directory.supersede_refused";
  userId: string;
  machineKey: string;
  deviceId: string | null;
  code: string;
  correlationId: string;
  /** Optional finer classification for support; the wire `code` stays the contract. */
  reason?: string;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    event: args.event,
    userId: args.userId,
    machineKeyPrefix: args.machineKey.slice(0, 8),
    deviceIdPrefix: args.deviceId ? args.deviceId.slice(0, 8) : null,
    code: args.code,
    correlationId: args.correlationId,
    ...(args.reason ? { reason: args.reason.slice(0, 300) } : {}),
  }));
  // A kept duplicate is not a refusal: the machine registered, and the line
  // above answers "why is my Mac listed twice". Registration rides the
  // heartbeat, so a warning per call made one issue per minute per machine.
  // The line stays; Sentry gets only the refusals a user is actually stuck
  // behind.
  if (args.event === "directory.supersede_refused") return;
  // A removed machine that keeps registering on its heartbeat, and a re-pair
  // that has no fresh sign-in yet, are the client's own state: the client
  // shows "sign in again" and the line above keeps the reason for support.
  if (args.event === "directory.register_refused" && CLIENT_STATE_REGISTER_REFUSALS.has(args.code)) return;
  Sentry.captureMessage(`${args.event}: ${args.code}`, {
    level: "warning",
    fingerprint: [args.event, args.code],
    tags: { area: "directory", "refusal.code": args.code, correlation_id: args.correlationId.slice(0, 64) },
    extra: {
      machinePrefix: args.machineKey.slice(0, 8),
      devicePrefix: args.deviceId ? args.deviceId.slice(0, 8) : null,
      ...(args.reason ? { reason: args.reason.slice(0, 200) } : {}),
    },
  });
}

/**
 * One line per diagnostics upload, stored or refused.
 *
 * The route stores bytes it never parses, so this line is the only record that
 * an upload happened at all — and the only way to tell "the user's report never
 * arrived" from "it arrived and was refused for being too large".
 *
 * `auto` and `failureCode` are what make the automatic senders legible: without
 * them a spike in this line is indistinguishable from a spike in users pressing
 * a button, and "which failure is generating all this traffic" — the question
 * asked the day the fleet budget is first exhausted — has no answer at all.
 * They are absent on the paths that reject before the body is parsed.
 */
export function logDiagnosticsUpload(args: {
  outcome: "stored" | "rejected";
  status: number;
  reason?: string;
  identity: string;
  authenticated: boolean;
  bytes: number;
  /** Omitted where the route refused before it could know. */
  auto?: boolean;
  failureCode?: string;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "diagnostics_upload",
    outcome: args.outcome,
    status: args.status,
    ...(args.reason ? { reason: args.reason } : {}),
    // The identity is already a hash for anonymous callers; a signed-in one is
    // truncated for the same reason every other log line here truncates.
    identity: args.identity.slice(0, 24),
    authenticated: args.authenticated,
    bytes: args.bytes,
    // Emitted whenever it is known, false included: "how many of today's
    // uploads were automatic" is a ratio, and a field that only appears on one
    // side of it cannot be counted.
    ...(args.auto === undefined ? {} : { auto: args.auto }),
    ...(args.failureCode ? { failureCode: args.failureCode } : {}),
  }));
}

/**
 * One line per usage-research request, stored or refused.
 *
 * Deliberately the smallest line in this file: outcome, status, a reason on the
 * refusal paths, and the report's byte count. No install id, no identity hash, no day,
 * and never a byte of the report — the table already holds the data, and a log
 * line that could be joined back to a row would make the logs a second copy of
 * it with a longer retention than the one the owner chose.
 */
export function logUsageResearchUpload(args: {
  outcome: "inserted" | "replaced" | "unchanged" | "rejected";
  status: number;
  reason?: string;
  bytes: number;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "usage_research_upload",
    outcome: args.outcome,
    status: args.status,
    ...(args.reason ? { reason: args.reason } : {}),
    bytes: args.bytes,
  }));
}

/**
 * One line per `/router/registry` request. `reason` is set on every refusal
 * (the caller-token classification on a 401, never the token); a 200 and a 304
 * carry none. No user id: the route serves the same bytes to every account, so
 * who asked tells support nothing the status does not.
 */
export function logModelRegistryRequest(args: {
  method: string;
  status: number;
  reason?: string;
  durationMs: number;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "model_registry_request",
    method: args.method,
    status: args.status,
    ...(args.reason ? { reason: args.reason } : {}),
    durationMs: Math.max(0, Math.round(args.durationMs)),
  }));
}

/** One `POST /jev/systemone` call: counts, status and timing only, never the question or answer. */
export function logJevBonusRequest(args: {
  status: number;
  reason?: string;
  upstreamStatus?: number;
  inputTokens?: number;
  outputTokens?: number;
  durationMs: number;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "jev_bonus_request",
    status: args.status,
    ...(args.reason ? { reason: args.reason } : {}),
    ...(args.upstreamStatus != null ? { upstreamStatus: args.upstreamStatus } : {}),
    ...(args.inputTokens != null ? { inputTokens: args.inputTokens } : {}),
    ...(args.outputTokens != null ? { outputTokens: args.outputTokens } : {}),
    durationMs: Math.max(0, Math.round(args.durationMs)),
  }));
}

/**
 * One line per `GET /music/developer-token`. Never the token: status, a fixed
 * reason, and how long signing took.
 */
export function logMusicDeveloperTokenRequest(args: {
  status: number;
  reason?: string;
  durationMs: number;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "music_developer_token_request",
    status: args.status,
    ...(args.reason ? { reason: args.reason } : {}),
    durationMs: Math.max(0, Math.round(args.durationMs)),
  }));
}

/**
 * One line per model registry refresh the cron actually ran (a tick that finds
 * the snapshot fresh logs nothing). A source error is how a site redesign that
 * broke the parser gets noticed: the snapshot keeps serving the previous data,
 * so nothing else fails.
 */
export function logModelRegistryRefresh(args: {
  stored: boolean;
  reason?: string;
  bytes: number;
  models: number;
  agents: number;
  media: number;
  artificialAnalysisError?: string;
  modelsDevError?: string;
  mediaError?: string;
  durationMs: number;
}): void {
  const failed = !args.stored || args.artificialAnalysisError || args.modelsDevError || args.mediaError;
  (failed ? console.error : console.log)(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "model_registry_refresh",
    stored: args.stored,
    ...(args.reason ? { reason: args.reason.slice(0, 300) } : {}),
    bytes: args.bytes,
    models: args.models,
    agents: args.agents,
    media: args.media,
    ...(args.artificialAnalysisError ? { artificialAnalysisError: args.artificialAnalysisError } : {}),
    ...(args.modelsDevError ? { modelsDevError: args.modelsDevError } : {}),
    ...(args.mediaError ? { mediaError: args.mediaError } : {}),
    durationMs: Math.max(0, Math.round(args.durationMs)),
  }));
}

/**
 * One line per cron cleanup that threw. Each cleanup is guarded on its own, so
 * one failing table does not take the others' sweep down with it, and this
 * line is how a sweep that keeps failing gets noticed.
 */
export function logScheduledCleanupFailure(args: { task: string; error: unknown }): void {
  const reason = args.error instanceof Error ? args.error.message : String(args.error);
  console.error(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "scheduled_cleanup_failed",
    task: args.task,
    reason: reason.slice(0, 300),
  }));
}

export function logDirectoryLifecycle(args: {
  correlationId: string;
  /** The matched account route's kind, or null for anything else. */
  route: string | null;
  method: string;
  status: number;
  durationMs: number;
}): void {
  const outcome = args.status < 400
    ? "ok"
    : args.status < 500
      ? "client_error"
      : "server_error";
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    kind: "request_completed",
    correlationId: args.correlationId,
    route: args.route ?? "other",
    method: args.method,
    status: args.status,
    outcome,
    durationMs: Math.max(0, Math.round(args.durationMs)),
  }));
}

/**
 * One line per lane share change or refusal (src/laneShares). The grant id is
 * the address in an invite link, so only its first eight hex characters go
 * out. Never an email address, a name, a machine key or a token.
 */
export function logLaneShare(args: {
  event:
    | "lane_share.invited"
    | "lane_share.refreshed"
    | "lane_share.accepted"
    | "lane_share.revoked"
    | "lane_share.left"
    | "lane_share.declined"
    | "lane_share.edited"
    | "lane_share.moved"
    | "lane_share.ticket_minted"
    | "lane_share.ticket_redeemed"
    | "lane_share.refused";
  userId: string;
  grantId?: string;
  code?: string;
  emailSent?: boolean;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    event: args.event,
    userId: args.userId,
    ...(args.grantId ? { grant: args.grantId.slice(0, 11) } : {}),
    ...(args.code ? { code: args.code } : {}),
    ...(args.emailSent === undefined ? {} : { emailSent: args.emailSent }),
  }));
}

/**
 * One line per change to the account's project list, or a refusal
 * (src/accountProjects). Never a folder path, a repository name or a token:
 * the project id is random and names nothing.
 */
export function logAccountProject(args: {
  event:
    | "account_project.added"
    | "account_project.revived"
    | "account_project.removed"
    | "account_project.refused";
  userId: string;
  projectId?: string;
  code?: string;
}): void {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    svc: SERVICE,
    event: args.event,
    userId: args.userId,
    ...(args.projectId ? { project: args.projectId } : {}),
    ...(args.code ? { code: args.code } : {}),
  }));
}

/**
 * One line per GitHub App sign-in event (src/githubApp). Events and numbers
 * only: never a token, a code, a state, a verifier, or the client secret.
 * `oauthError` is GitHub's short error code (`bad_verification_code`), never
 * its description.
 */
export function logGithubApp(args: {
  event:
    | "github_app.sign_in_started"
    | "github_app.sign_in_completed"
    | "github_app.sign_in_failed"
    | "github_app.sign_in_refused"
    | "github_app.token_served"
    | "github_app.refreshed"
    | "github_app.refresh_failed"
    | "github_app.refresh_unpersisted"
    | "github_app.refresh_unpersisted_dropped"
    | "github_app.refresh_replaced"
    | "github_app.needs_reauth"
    | "github_app.rejected_checked"
    | "github_app.adopted"
    | "github_app.retired"
    | "github_app.disconnected"
    | "github_app.keepalive"
    | "github_app.abandoned_confirms_dropped"
    | "github_app.account_age_save_failed";
  userId: string;
  [field: string]: string | number | boolean | undefined;
}): void {
  const { event, userId, ...fields } = args;
  const line: Record<string, unknown> = { ts: new Date().toISOString(), svc: SERVICE, event, userId };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    line[key] = typeof value === "string" ? value.slice(0, 64) : value;
  }
  const failed = event === "github_app.refresh_failed"
    || event === "github_app.refresh_unpersisted"
    || event === "github_app.refresh_unpersisted_dropped"
    || event === "github_app.account_age_save_failed";
  (failed ? console.error : console.log)(JSON.stringify(line));
  // Worker logs keep one request in ten, so a failed sign-in can leave no
  // record of GitHub's reason. Sentry keeps every one. Kind and GitHub's
  // short code only, never a token, code, state or verifier.
  if (event === "github_app.sign_in_failed") {
    const kind = typeof fields.kind === "string" ? fields.kind.slice(0, 64) : "unknown";
    const oauthError = typeof fields.oauthError === "string" ? fields.oauthError.slice(0, 64) : null;
    Sentry.captureMessage(`${event}: ${kind}`, {
      level: "warning",
      fingerprint: [event, kind, oauthError ?? "none"],
      tags: {
        area: "github_app",
        "github_app.kind": kind,
        ...(oauthError ? { "github_app.oauth_error": oauthError } : {}),
        ...(typeof fields.client === "string" ? { "github_app.client": fields.client.slice(0, 16) } : {}),
      },
      extra: {
        ...(typeof fields.attempts === "number" ? { attempts: fields.attempts } : {}),
        ...(typeof fields.status === "number" ? { status: fields.status } : {}),
      },
    });
  }
}
