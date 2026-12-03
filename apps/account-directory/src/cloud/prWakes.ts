import {
  CLOUD_PR_WAKE_COOLDOWN_MS,
  CLOUD_PR_WAKE_MAX_AGE_MS,
  CLOUD_PR_WAKE_MAX_PER_COMPUTER,
  type CloudPrWakesResult,
} from "./contract";
import { githubAppRuntime, loadGrant, serveToken, type GithubAppEnv, type GithubAppRuntime } from "../githubApp/grants";
import type { EventWakeComputer, EventWakeOutcome } from "./eventWakes";
import { UNREADABLE_REQUEST_MESSAGE, fail, json, readJson } from "./http";
import { logCloud, ownedComputer, reportCloudFailure, type CloudEnv, type ComputerRow } from "./store";

/**
 * Pull request wakes: a resting cloud computer (Linux or Mac) names the open
 * pull requests it waits on (`PUT /cloud/instances/:id/pr-wakes`), and the
 * minute cron reads each one at GitHub with the account's GitHub App sign-in
 * (`github_app_grants`), so the computer itself sleeps instead of waking every
 * few minutes to poll.
 *
 * Each read sends GitHub's last ETag, so an unchanged pull request answers 304
 * (no rate limit used, no wake). Two reads a pull request: the pull request
 * itself, and the check runs of its head (GitHub doesn't move the pull
 * request's `updated_at` when checks finish). The computer is woken, through
 * the same checks as an event wake (`eventWakeComputer`), only for a change
 * it acts on: a new head, a newer `updated_at` (comments, reviews, edits), a
 * close or a merge, all checks done, or a new failed check. One wake per
 * computer per `CLOUD_PR_WAKE_COOLDOWN_MS`.
 *
 * Bounds: `CLOUD_PR_WAKE_MAX_PER_COMPUTER` rows per computer, `PER_TICK` reads
 * a tick (oldest due first), `TICK_BUDGET_MS` of GitHub time a tick, and a
 * row the computer hasn't sent again in `CLOUD_PR_WAKE_MAX_AGE_MS` is dropped.
 * The token is never logged, and neither are repository names.
 */

export type PrWakeEnv = CloudEnv & Partial<Pick<GithubAppEnv, "GITHUB_APP_CLIENT_ID" | "GITHUB_APP_CLIENT_SECRET" | "GITHUB_APP_TOKEN_KEY" | "GITHUB_API_BASE_URL" | "GITHUB_WEB_BASE_URL">>;

/** Pull requests read in one tick, across every account. */
const PER_TICK = 25;
/** A tick starts no new read after this long. Rows left over are read on the next tick. */
const TICK_BUDGET_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** How often an unchanged pull request is read. */
const CHECK_EVERY_MS = 60_000;
/** A closed or merged pull request is read again once a day (it can be reopened). */
const CLOSED_CHECK_EVERY_MS = 24 * 60 * 60_000;
/** After GitHub refused the sign-in (401) or the repository (403), or the account has no usable sign-in. */
const REFUSED_BACKOFF_MS = 60 * 60_000;
/** After a network failure or a 5xx. */
const FAILED_BACKOFF_MS = 2 * 60_000;
const RATE_LIMIT_MIN_MS = 60_000;
const RATE_LIMIT_MAX_MS = 60 * 60_000;
/** An idle cleanup's claim this fresh holds the computer (`CLAIM_STALE_MS` in idleCleanup.ts). */
const IDLE_CLAIM_HOLD_MS = 20 * 60_000;
/** Check run conclusions that count as a failure. */
const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MAX_PR_NUMBER = 1_000_000_000;

type PrWatch = {
  repoOwner: string;
  repoName: string;
  prNumber: number;
  headSha: string | null;
  updatedAt: string | null;
  checksPending: boolean | null;
};

export type PrWakeRow = {
  instance_id: string;
  user_id: string;
  repo_owner: string;
  repo_name: string;
  pr_number: number;
  head_sha: string | null;
  pr_updated_at: string | null;
  pr_state: string;
  check_digest: string | null;
  checks_done: number | null;
  checks_failed: number | null;
  checks_pending: number | null;
  etag: string | null;
  checks_etag: string | null;
  comments_count: number | null;
  reviews_count: number | null;
  last_checked_at: number | null;
  next_check_at: number;
  last_woken_at: number;
  updated_at: number;
};

const keyOf = (owner: string, name: string, number: number): string => `${owner}/${name}#${number}`;

/** The watches as stored (owner and repository lowercased, one per pull request), or a sentence saying why not. */
export function prWatchesOf(raw: unknown): PrWatch[] | string {
  if (!Array.isArray(raw)) return "watches must be a list.";
  if (raw.length > CLOUD_PR_WAKE_MAX_PER_COMPUTER) return `A computer can wait on at most ${CLOUD_PR_WAKE_MAX_PER_COMPUTER} pull requests.`;
  const watches = new Map<string, PrWatch>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "Each watch must be an object.";
    const item = entry as Record<string, unknown>;
    const owner = typeof item.repoOwner === "string" ? item.repoOwner.trim() : "";
    const name = typeof item.repoName === "string" ? item.repoName.trim() : "";
    if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(name) || name === "." || name === "..") return "That repository can't be watched.";
    const prNumber = item.prNumber;
    if (typeof prNumber !== "number" || !Number.isInteger(prNumber) || prNumber < 1 || prNumber > MAX_PR_NUMBER) return "prNumber must be a positive whole number.";
    const rawHeadSha = item.headSha == null ? null : typeof item.headSha === "string" ? item.headSha.trim().toLowerCase() : undefined;
    const headSha = rawHeadSha === "" ? null : rawHeadSha;
    if (headSha === undefined || (headSha !== null && !SHA_PATTERN.test(headSha))) return "headSha must be a commit id.";
    const rawUpdatedAt = item.updatedAt == null ? null : typeof item.updatedAt === "string" ? item.updatedAt.trim() : undefined;
    const updatedAt = rawUpdatedAt === "" ? null : rawUpdatedAt;
    if (updatedAt === undefined || (updatedAt !== null && (updatedAt.length > 40 || !Number.isFinite(Date.parse(updatedAt))))) return "updatedAt must be a time.";
    const checksPending = item.checksPending == null ? null : typeof item.checksPending === "boolean" ? item.checksPending : undefined;
    if (checksPending === undefined) return "checksPending must be true or false.";
    const watch: PrWatch = { repoOwner: owner.toLowerCase(), repoName: name.toLowerCase(), prNumber, headSha, updatedAt, checksPending };
    watches.set(keyOf(watch.repoOwner, watch.repoName, prNumber), watch);
  }
  return [...watches.values()];
}

/**
 * Whether the account has a GitHub App sign-in the cron can use: the App is
 * set up on this server, and the grant is active with a live access token or
 * a refresh token that still works. A read only, so this never renews.
 */
export async function prWatchesServed(env: PrWakeEnv, userId: string, now: number): Promise<boolean> {
  const runtime = await githubAppRuntime(env as unknown as GithubAppEnv).catch(() => null);
  if (!runtime) return false;
  const grant = await loadGrant(env.DB, userId);
  if (!grant || grant.state !== "active") return false;
  if (grant.access_expires_at > now) return true;
  return grant.refresh_token_sealed != null && (grant.refresh_expires_at == null || grant.refresh_expires_at > now);
}

/**
 * `PUT /cloud/instances/:id/pr-wakes {watches}`: the computer's whole list,
 * replaced. A pull request the computer sends again with the same head and
 * update time keeps the server's baseline (its ETags and check results), so
 * the next read is still a 304; one with a new head or time starts over from
 * what the computer sent. An empty list removes every row.
 */
export async function routePrWakeSubscription(request: Request, env: PrWakeEnv, userId: string, instanceId: string, now: number): Promise<Response> {
  if (request.method !== "PUT") return fail("not_found", "DAEX Cloud has no such route.", 404);
  const computer = await ownedComputer(env, userId, instanceId);
  if (!computer) return fail("not_found", "DAEX Cloud has no such computer.", 404);
  const body = await readJson(request);
  if (!body) return fail("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
  const watches = prWatchesOf(body.watches);
  if (typeof watches === "string") return fail("bad_request", watches, 400);

  const existing = new Map(((await env.DB.prepare("select * from cloud_pr_wakes where instance_id = ?").bind(instanceId).all<PrWakeRow>()).results ?? [])
    .map((row) => [keyOf(row.repo_owner, row.repo_name, row.pr_number), row]));
  // Cooldown is the computer's, so a new list never resets it.
  const lastWokenAt = Math.max(0, ...[...existing.values()].map((row) => row.last_woken_at ?? 0));
  const statements = watches.map((watch) => {
    const kept = existing.get(keyOf(watch.repoOwner, watch.repoName, watch.prNumber));
    const same = kept != null && (watch.headSha ?? kept.head_sha) === kept.head_sha && (watch.updatedAt ?? kept.pr_updated_at) === kept.pr_updated_at;
    const row = same
      ? { ...kept, checks_pending: kept.check_digest == null ? toFlag(watch.checksPending) : kept.checks_pending }
      : {
          head_sha: watch.headSha,
          pr_updated_at: watch.updatedAt,
          pr_state: "open",
          check_digest: null,
          checks_done: null,
          checks_failed: null,
          checks_pending: toFlag(watch.checksPending),
          etag: null,
          checks_etag: null,
          comments_count: null,
          reviews_count: null,
          last_checked_at: null,
          next_check_at: 0,
        };
    return env.DB.prepare(`
      insert into cloud_pr_wakes (instance_id, user_id, repo_owner, repo_name, pr_number, head_sha, pr_updated_at, pr_state, check_digest,
        checks_done, checks_failed, checks_pending, etag, checks_etag, comments_count, reviews_count, last_checked_at, next_check_at, last_woken_at, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      instanceId, userId, watch.repoOwner, watch.repoName, watch.prNumber, row.head_sha, row.pr_updated_at, row.pr_state, row.check_digest,
      row.checks_done, row.checks_failed, row.checks_pending, row.etag, row.checks_etag, row.comments_count, row.reviews_count, row.last_checked_at,
      row.next_check_at, lastWokenAt, now,
    );
  });
  await env.DB.batch([env.DB.prepare("delete from cloud_pr_wakes where instance_id = ?").bind(instanceId), ...statements]);
  const serverWatched = await prWatchesServed(env, userId, now);
  logCloud("cloud.pr_wakes_set", { instanceId, watches: watches.length, serverWatched });
  return json({ watches: watches.length, serverWatched } satisfies CloudPrWakesResult);
}

const toFlag = (value: boolean | null): number | null => (value == null ? null : value ? 1 : 0);

type Due = PrWakeRow;
type GithubRead = { status: number; etag: string | null; body: Record<string, unknown> | null; retryAt: number | null };
type Baseline = Pick<PrWakeRow, "head_sha" | "pr_updated_at" | "pr_state" | "etag" | "comments_count" | "reviews_count" | "check_digest" | "checks_done" | "checks_failed" | "checks_etag" | "checks_pending">;

/** Whether this tick reads no more for one account: GitHub said to wait, or the tick's time ran out. */
class StopAccount extends Error {}

/**
 * From the minute cron. With no due row of a resting computer, one indexed
 * read. Each account's rows are read one after another with one token; the
 * accounts run side by side.
 */
export async function runCloudPrWakes(
  env: PrWakeEnv,
  wake: EventWakeComputer,
  options: { now?: number; fetchImpl?: typeof fetch; clock?: () => number } = {},
): Promise<{ checked: number; woken: number }> {
  const now = options.now ?? Date.now();
  const clock = options.clock ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  // Only resting computers: an awake one polls GitHub itself, and one waking or starting is about to.
  const due = (await env.DB.prepare(`
    select p.* from cloud_pr_wakes p
    join cloud_computers c on c.instance_id = p.instance_id and c.user_id = p.user_id and c.deleted_at is null
    where p.next_check_at <= ? and c.status in ('sleeping', 'stopped')
      and (c.idle_claimed_at is null or c.idle_claimed_at < ?)
      and not exists (select 1 from cloud_pr_wakes q where q.instance_id = p.instance_id and q.last_woken_at > ?)
    order by p.next_check_at, p.instance_id
    limit ?
  `).bind(now, now - IDLE_CLAIM_HOLD_MS, now - CLOUD_PR_WAKE_COOLDOWN_MS, PER_TICK).all<Due>()).results ?? [];
  if (!due.length) return { checked: 0, woken: 0 };

  const stale = due.filter((row) => row.updated_at < now - CLOUD_PR_WAKE_MAX_AGE_MS);
  for (const row of stale) await deleteRow(env, row);
  const live = due.filter((row) => row.updated_at >= now - CLOUD_PR_WAKE_MAX_AGE_MS);
  if (!live.length) return { checked: 0, woken: 0 };

  const runtime = await githubAppRuntime(env as unknown as GithubAppEnv).catch(() => null);
  if (!runtime) {
    // No GitHub App on this server: the computers keep their own timed wakes (`serverWatched: false`).
    await backOffRows(env, live, now + REFUSED_BACKOFF_MS);
    return { checked: 0, woken: 0 };
  }
  const deadline = clock() + TICK_BUDGET_MS;
  const byUser = new Map<string, Due[]>();
  for (const row of live) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
  let checked = 0;
  let woken = 0;
  await Promise.all([...byUser].map(async ([userId, rows]) => {
    const token = await tokenFor(env, runtime, userId, rows, now);
    if (!token) return;
    const wokenHere = new Map<string, EventWakeOutcome>();
    for (const [index, row] of rows.entries()) {
      try {
        if (clock() > deadline) throw new StopAccount();
        const outcome = await checkRow(env, runtime, token, row, wake, wokenHere, now, fetchImpl);
        checked += 1;
        if (outcome === "woken") woken += 1;
      } catch (error) {
        if (error instanceof StopAccount) break;
        // GitHub not answering in time, or the network, is routine; anything else is ours to look at.
        const name = error instanceof Error ? error.name : "unknown";
        if (name === "TimeoutError" || name === "AbortError" || name === "TypeError") logCloud("cloud.pr_wake_read_failed", { instanceId: row.instance_id, error: name });
        else reportCloudFailure("cloud.pr_wake_check_failed", { instanceId: row.instance_id, error: name });
        await backOffRows(env, rows.slice(index, index + 1), now + FAILED_BACKOFF_MS);
      }
    }
  }));
  return { checked, woken };
}

/** The account's GitHub token, or null with its rows put off (no sign-in, one that needs a new sign-in, or GitHub busy). */
async function tokenFor(env: PrWakeEnv, runtime: GithubAppRuntime, userId: string, rows: Due[], now: number): Promise<string | null> {
  try {
    const outcome = await serveToken(runtime, userId, { rejectedSha256: null }, now);
    if (outcome.kind === "token") return outcome.token.accessToken;
    const wait = outcome.kind === "renewing" || outcome.kind === "unavailable"
      ? Math.max(RATE_LIMIT_MIN_MS, outcome.retryAfterSec * 1000)
      : REFUSED_BACKOFF_MS;
    logCloud("cloud.pr_wake_no_token", { userId, outcome: outcome.kind });
    await backOffRows(env, rows, now + wait);
  } catch (error) {
    reportCloudFailure("cloud.pr_wake_token_failed", { userId, error: error instanceof Error ? error.name : "unknown" });
    await backOffRows(env, rows, now + FAILED_BACKOFF_MS);
  }
  return null;
}

async function backOffRows(env: PrWakeEnv, rows: Pick<PrWakeRow, "instance_id" | "repo_owner" | "repo_name" | "pr_number">[], until: number): Promise<void> {
  if (!rows.length) return;
  await env.DB.batch(rows.map((row) => env.DB.prepare(`
    update cloud_pr_wakes set next_check_at = max(next_check_at, ?)
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ?
  `).bind(until, row.instance_id, row.repo_owner, row.repo_name, row.pr_number)));
}

async function deleteRow(env: PrWakeEnv, row: PrWakeRow): Promise<void> {
  await env.DB.prepare("delete from cloud_pr_wakes where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?")
    .bind(row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at).run();
}

async function readGithub(fetchImpl: typeof fetch, url: string, token: string, etag: string | null, now: number): Promise<GithubRead> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "daex-account-directory",
      "x-github-api-version": "2022-11-28",
      ...(etag ? { "if-none-match": etag } : {}),
    },
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = response.status === 200 ? await response.json().catch(() => null) as Record<string, unknown> | null : null;
  if (response.status !== 200) await response.body?.cancel().catch(() => {});
  return { status: response.status, etag: response.headers.get("etag"), body, retryAt: rateLimitedUntil(response, now) };
}

/** When GitHub's rate limit lets this account read again, or null when the answer is no rate limit. */
function rateLimitedUntil(response: Response, now: number): number | null {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const retryAfter = response.headers.get("retry-after");
  const limited = response.status === 429 || (response.status === 403 && (remaining === "0" || retryAfter != null));
  if (!limited) return null;
  let at = now + 5 * 60_000;
  const seconds = retryAfter != null ? Number(retryAfter) : Number.NaN;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(seconds) && seconds >= 0) at = now + seconds * 1000;
  else if (Number.isFinite(reset) && reset > 0) at = reset * 1000;
  return Math.min(now + RATE_LIMIT_MAX_MS, Math.max(now + RATE_LIMIT_MIN_MS, at));
}

/** A digest of the check runs (`id:status:conclusion`, sorted), with whether all are done and how many failed. */
async function checksOf(body: Record<string, unknown>): Promise<{ digest: string; done: boolean; failed: number }> {
  const runs = Array.isArray(body.check_runs) ? body.check_runs as Array<Record<string, unknown>> : [];
  const lines = runs.map((run) => `${String(run.id)}:${String(run.status)}:${String(run.conclusion ?? "")}`).sort();
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\n")));
  const digest = [...new Uint8Array(bytes)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    digest,
    done: runs.length > 0 && runs.every((run) => run.status === "completed"),
    failed: runs.filter((run) => FAILED_CONCLUSIONS.has(String(run.conclusion ?? ""))).length,
  };
}

/**
 * Reads one pull request and its head's checks, and wakes the computer when
 * one changed in a way it acts on. Returns what happened to the computer:
 * `woken`, another `EventWakeOutcome`, or null when nothing changed.
 */
async function checkRow(
  env: PrWakeEnv,
  runtime: GithubAppRuntime,
  token: string,
  row: Due,
  wake: EventWakeComputer,
  wokenHere: Map<string, EventWakeOutcome>,
  now: number,
  fetchImpl: typeof fetch,
): Promise<EventWakeOutcome | null> {
  const repo = `${runtime.config.apiBase}/repos/${encodeURIComponent(row.repo_owner)}/${encodeURIComponent(row.repo_name)}`;
  const pr = await readGithub(fetchImpl, `${repo}/pulls/${row.pr_number}`, token, row.etag, now);
  if (pr.retryAt != null) {
    // The account's budget, not this row's: its other rows wait too.
    await env.DB.prepare("update cloud_pr_wakes set next_check_at = max(next_check_at, ?) where user_id = ?").bind(pr.retryAt, row.user_id).run();
    logCloud("cloud.pr_wake_rate_limited", { userId: row.user_id, waitMs: pr.retryAt - now });
    throw new StopAccount();
  }
  if (pr.status === 404 || pr.status === 410) {
    // Gone, or this sign-in can't see it: nothing to watch.
    await deleteRow(env, row);
    logCloud("cloud.pr_wake_dropped", { instanceId: row.instance_id, status: pr.status });
    return null;
  }
  if (pr.status === 401 || pr.status === 403) {
    await backOffRows(env, [row], now + REFUSED_BACKOFF_MS);
    logCloud("cloud.pr_wake_refused", { instanceId: row.instance_id, status: pr.status });
    return null;
  }
  if (pr.status !== 304 && (pr.status !== 200 || !pr.body)) {
    await backOffRows(env, [row], now + FAILED_BACKOFF_MS);
    return null;
  }

  const next: Baseline = {
    head_sha: row.head_sha,
    pr_updated_at: row.pr_updated_at,
    pr_state: row.pr_state,
    etag: row.etag,
    comments_count: row.comments_count,
    reviews_count: row.reviews_count,
    check_digest: row.check_digest,
    checks_done: row.checks_done,
    checks_failed: row.checks_failed,
    checks_etag: row.checks_etag,
    checks_pending: row.checks_pending,
  };
  let reason: string | null = null;
  if (pr.status === 200 && pr.body) {
    const body = pr.body;
    const head = body.head && typeof body.head === "object" ? (body.head as Record<string, unknown>).sha : null;
    const headSha = typeof head === "string" ? head.toLowerCase() : row.head_sha;
    const updatedAt = typeof body.updated_at === "string" ? body.updated_at : row.pr_updated_at;
    const state = body.merged_at != null || body.merged === true ? "merged" : body.state === "closed" ? "closed" : "open";
    const comments = typeof body.comments === "number" ? body.comments : null;
    const reviewComments = typeof body.review_comments === "number" ? body.review_comments : null;
    if (row.pr_state === "open" && state !== "open") reason = state;
    else if (row.head_sha != null && headSha !== row.head_sha) reason = "head";
    else if (row.pr_updated_at != null && updatedAt != null && Date.parse(updatedAt) > Date.parse(row.pr_updated_at)) reason = "updated";
    else if ((row.comments_count != null && comments != null && comments > row.comments_count)
      || (row.reviews_count != null && reviewComments != null && reviewComments > row.reviews_count)) reason = "comments";
    Object.assign(next, { head_sha: headSha, pr_updated_at: updatedAt, pr_state: state, etag: pr.etag, comments_count: comments, reviews_count: reviewComments });
    if (headSha !== row.head_sha) {
      // A new head: its checks start over, read as a baseline next time.
      Object.assign(next, { check_digest: null, checks_done: null, checks_failed: null, checks_etag: null, checks_pending: null });
    }
  }

  // The head's checks, when nothing else woke it already. GitHub doesn't move `updated_at` for them.
  if (reason == null && next.pr_state === "open" && next.head_sha) {
    const checks = await readGithub(fetchImpl, `${repo}/commits/${encodeURIComponent(next.head_sha)}/check-runs?per_page=100`, token, next.checks_etag, now);
    if (checks.retryAt != null) {
      await env.DB.prepare("update cloud_pr_wakes set next_check_at = max(next_check_at, ?) where user_id = ?").bind(checks.retryAt, row.user_id).run();
      throw new StopAccount();
    }
    if (checks.status === 200 && checks.body) {
      const { digest, done, failed } = await checksOf(checks.body);
      if (next.check_digest == null) {
        // The first read: a baseline, unless the computer said checks still ran when it went to rest and they are done or failed now.
        if (next.checks_pending === 1 && (done || failed > 0)) reason = done ? "checks_done" : "check_failed";
      } else if (digest !== next.check_digest) {
        if (done && next.checks_done !== 1) reason = "checks_done";
        else if (failed > (next.checks_failed ?? 0)) reason = "check_failed";
      }
      Object.assign(next, { check_digest: digest, checks_done: done ? 1 : 0, checks_failed: failed, checks_etag: checks.etag, checks_pending: null });
    }
    // Any other answer (no access to checks, a commit GitHub no longer has): the pull request alone counts this time.
  }

  let outcome: EventWakeOutcome | null = null;
  if (reason != null) {
    outcome = await wakeOnce(env, row, wake, wokenHere, now);
    logCloud("cloud.pr_wake", { userId: row.user_id, instanceId: row.instance_id, reason, outcome });
    // Not woken for a reason that can pass: the baseline stays, so the change wakes it after the cooldown.
    if (RETRIED.has(outcome)) {
      await backOffRows(env, [row], now + CLOUD_PR_WAKE_COOLDOWN_MS);
      return outcome;
    }
  }
  const nextCheckAt = now + (next.pr_state === "open" ? CHECK_EVERY_MS : CLOSED_CHECK_EVERY_MS);
  // Only the row this tick read: a list the computer sent meanwhile stays as sent.
  await env.DB.prepare(`
    update cloud_pr_wakes set head_sha = ?, pr_updated_at = ?, pr_state = ?, etag = ?, comments_count = ?, reviews_count = ?, check_digest = ?,
      checks_done = ?, checks_failed = ?, checks_etag = ?, checks_pending = ?, last_checked_at = ?, next_check_at = ?
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?
  `).bind(
    next.head_sha, next.pr_updated_at, next.pr_state, next.etag, next.comments_count, next.reviews_count, next.check_digest,
    next.checks_done, next.checks_failed, next.checks_etag, next.checks_pending, now, nextCheckAt,
    row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at,
  ).run();
  return outcome;
}

/**
 * One wake per computer per cooldown, even when two ticks or two of its pull
 * requests race: the claim's own `where` takes the slot. A computer another
 * of its pull requests woke this tick, or one woken in the cooldown, reads
 * that change itself once awake.
 */
async function wakeOnce(env: PrWakeEnv, row: Due, wake: EventWakeComputer, wokenHere: Map<string, EventWakeOutcome>, now: number): Promise<EventWakeOutcome> {
  // Its first wake this tick answers for the rest: a failure keeps their baselines too.
  const earlier = wokenHere.get(row.instance_id);
  if (earlier) return RETRIED.has(earlier) ? earlier : "awake";
  const claimed = await env.DB.prepare(`
    update cloud_pr_wakes set last_woken_at = ?
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ?
      and not exists (select 1 from cloud_pr_wakes q where q.instance_id = ? and q.last_woken_at > ?)
  `).bind(now, row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.instance_id, now - CLOUD_PR_WAKE_COOLDOWN_MS).run();
  if ((claimed.meta?.changes ?? 0) === 0) return "awake";
  const outcome = await wakeClaimed(env, row, wake, now);
  wokenHere.set(row.instance_id, outcome);
  return outcome;
}

async function wakeClaimed(env: PrWakeEnv, row: Due, wake: EventWakeComputer, now: number): Promise<EventWakeOutcome> {
  const computer = await ownedComputer(env, row.user_id, row.instance_id);
  if (!computer) return "refused:computer_gone";
  if (!isResting(computer)) return "awake";
  try {
    return await wake(computer, now);
  } catch (error) {
    reportCloudFailure("cloud.pr_wake_failed", { instanceId: row.instance_id, error: error instanceof Error ? error.name : "unknown" });
    return "failed";
  }
}

/** Wake outcomes that can pass: the change is kept and tried again after the cooldown. */
const RETRIED: ReadonlySet<EventWakeOutcome> = new Set(["failed", "refused:too_many_awake"]);

const isResting = (computer: Pick<ComputerRow, "status">): boolean => computer.status === "sleeping" || computer.status === "stopped";
