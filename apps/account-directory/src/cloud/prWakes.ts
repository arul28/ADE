import {
  CLOUD_PR_WAKE_COOLDOWN_MS,
  CLOUD_PR_WAKE_MAX_AGE_MS,
  CLOUD_PR_WAKE_MAX_PER_COMPUTER,
  type CloudPrWakesResult,
} from "./contract";
import { githubAppRuntime, loadGrant, serveToken, type GithubAppEnv, type GithubAppRuntime } from "../githubApp/grants";
import { RETRIED_WAKE_OUTCOMES, type EventWakeOutcome, type RestingComputerWake } from "./eventWakes";
import { UNREADABLE_REQUEST_MESSAGE, fail, json, readJson } from "./http";
import { logCloud, ownedComputer, reportCloudFailure, type CloudEnv } from "./store";

/**
 * Pull request wakes: a resting cloud computer (Linux or Mac) names the open
 * pull requests it waits on (`PUT /cloud/instances/:id/pr-wakes`), and the
 * minute cron reads each one at GitHub with the account's GitHub App sign-in
 * (`github_app_grants`), so the computer itself sleeps instead of waking every
 * few minutes to poll.
 *
 * Each read sends GitHub's last ETag, so an unchanged pull request answers 304
 * (no rate limit used, no wake). Three reads a pull request: the pull request
 * itself, and its head's check runs and commit statuses (each up to
 * `MAX_CHECK_PAGES` pages), read together as one set of checks (GitHub doesn't move
 * the pull request's `updated_at` when checks finish). The computer is woken, through
 * the same checks as an event wake (`eventWakeComputer`), only for a change
 * it acts on: a new head, a newer `updated_at` (comments, reviews, edits), a
 * close or a merge, all checks done, or a check failed that hadn't (by name,
 * so one check recovering while another fails still counts). One wake per
 * computer per `CLOUD_PR_WAKE_COOLDOWN_MS` (`cloud_pr_wake_state`).
 *
 * A pull request the sign-in can't read (gone, moved, refused, or no usable
 * sign-in) is marked `unreadable` and read again hourly, and the computer is
 * woken once when that starts: it reads the pull request with its own `gh`,
 * and its next send answers `serverWatched: false`, so it keeps its own timed
 * wake for it.
 *
 * GitHub's rate limit stops the account until GitHub's time
 * (`cloud_pr_wake_limits`), a pull request or head sent during it included.
 *
 * Bounds: `CLOUD_PR_WAKE_MAX_PER_COMPUTER` rows per computer, `PER_TICK` reads
 * a tick (each account's oldest due first, then each one's next, so one
 * account's many rows can't crowd out another's), `TICK_BUDGET_MS` of GitHub
 * time a tick, and a
 * row the computer hasn't sent again in `CLOUD_PR_WAKE_MAX_AGE_MS` is dropped.
 * The token is never logged, and neither are repository names.
 */

export type PrWakeEnv = CloudEnv & Partial<Pick<GithubAppEnv, "GITHUB_APP_CLIENT_ID" | "GITHUB_APP_CLIENT_SECRET" | "GITHUB_APP_TOKEN_KEY" | "GITHUB_API_BASE_URL" | "GITHUB_WEB_BASE_URL">>;

/** Pull requests read in one tick, across every account. */
const PER_TICK = 100;
/** A tick starts no new read after this long. Rows left over are read on the next tick. */
const TICK_BUDGET_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** How often an unchanged pull request is read. */
const CHECK_EVERY_MS = 60_000;
/** A closed or merged pull request is read again once a day (it can be reopened). */
const CLOSED_CHECK_EVERY_MS = 24 * 60 * 60_000;
/** After the sign-in couldn't read it, or the account has no usable sign-in, or this server has no GitHub App. */
const REFUSED_BACKOFF_MS = 60 * 60_000;
/** After a network failure or a 5xx. */
const FAILED_BACKOFF_MS = 2 * 60_000;
const RATE_LIMIT_MIN_MS = 60_000;
/** A ceiling on GitHub's own time, far above its hourly reset, so an odd header can't hold an account for days. */
const RATE_LIMIT_MAX_MS = 2 * 60 * 60_000;
/** Pages of 100 check runs, and of 100 commit statuses, read for one head: past 500, it is never read as all done. */
const MAX_CHECK_PAGES = 5;
/** Failed checks kept by name, and the longest name kept. */
const MAX_FAILED_IDS = 50;
const MAX_FAILED_ID_LENGTH = 200;
/** An idle cleanup's claim this fresh holds the computer (`CLAIM_STALE_MS` in idleCleanup.ts). */
const IDLE_CLAIM_HOLD_MS = 20 * 60_000;
/** Check run conclusions that count as a failure. */
const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
/** Commit status states that count as a failure. */
const FAILED_STATUS_STATES: ReadonlySet<string> = new Set(["failure", "error"]);
/**
 * Wake outcomes that keep the change, tried again after the cooldown: the
 * event wake's own, an idle cleanup's delete claim (it may release), and a
 * claim an overlapping tick took first (that tick's computer may not wake).
 * `refused:out_of_hours` is not: an account with no credits would loop.
 */
const PR_RETRIED_WAKE_OUTCOMES: ReadonlySet<string> = new Set([...RETRIED_WAKE_OUTCOMES, "refused:computer_deleting", "cooldown"]);

/** A GitHub name, `_` included (Enterprise Managed Users: `octo_corp`). */
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;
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
  failed_checks: string | null;
  etag: string | null;
  checks_etag: string | null;
  status_etag: string | null;
  comments_count: number | null;
  reviews_count: number | null;
  last_checked_at: number | null;
  next_check_at: number;
  unreadable: number;
  updated_at: number;
};

/** `obsolete`: the computer sent a new list since this tick read the row; `cooldown`: an overlapping tick took the wake. */
type WakeOutcome = EventWakeOutcome | "gone" | "obsolete" | "cooldown";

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

/** The GitHub App on this server, or null when it isn't set up (or its settings can't be read, reported). */
async function appRuntime(env: PrWakeEnv): Promise<GithubAppRuntime | null> {
  try {
    return await githubAppRuntime(env as unknown as GithubAppEnv);
  } catch (error) {
    reportCloudFailure("cloud.pr_wakes_github_app_config_failed", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

/**
 * Whether the account has a GitHub App sign-in the cron can use: the App is
 * set up on this server, and the grant is active with a live access token or
 * a refresh token that still works. A read only, so this never renews.
 */
export async function prWatchesServed(env: PrWakeEnv, userId: string, now: number): Promise<boolean> {
  if (!await appRuntime(env)) return false;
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
 * what the computer sent. One sent again with the same head whose checks the
 * server read as done or no longer running, but that the computer says run
 * now (a rerun), reads its checks again from scratch, so the rerun's end wakes
 * it. A pull request the sign-in couldn't read stays so
 * (`unreadable`), and the answer is `serverWatched: false` while any does, so
 * the computer keeps its own timed wake. An empty list removes every row.
 * The rows and the answer are as the one batch left them: a send that races
 * the computer's delete writes nothing and answers 404.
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
  // Every write holds only while the computer does: a send racing its delete never brings its rows back.
  const liveSql = "exists (select 1 from cloud_computers where instance_id = ? and user_id = ? and deleted_at is null)";
  const upserts = watches.map((watch) => {
    const kept = existing.get(keyOf(watch.repoOwner, watch.repoName, watch.prNumber));
    const same = kept != null && (watch.headSha ?? kept.head_sha) === kept.head_sha && (watch.updatedAt ?? kept.pr_updated_at) === kept.pr_updated_at;
    // A rerun on the same head: GitHub's ETags, digest and done mark would hide its end
    // (including a commit-status rerun that finishes with the same context and state).
    const rerun = same && watch.checksPending === true && kept.check_digest != null && (kept.checks_done === 1 || kept.checks_pending !== 1);
    const row = same
      ? rerun
        ? { ...kept, check_digest: null, checks_done: 0, checks_pending: 1, checks_etag: null, status_etag: null }
        : { ...kept, checks_pending: kept.check_digest == null ? toFlag(watch.checksPending) : kept.checks_pending }
      : {
          head_sha: watch.headSha,
          pr_updated_at: watch.updatedAt,
          pr_state: "open",
          check_digest: null,
          checks_done: null,
          checks_failed: null,
          checks_pending: toFlag(watch.checksPending),
          failed_checks: null,
          etag: null,
          checks_etag: null,
          status_etag: null,
          comments_count: null,
          reviews_count: null,
          last_checked_at: null,
          next_check_at: 0,
          // A new head doesn't make a repository the sign-in can't read readable.
          unreadable: kept?.unreadable ?? 0,
        };
    // `unreadable` as it is at the write, not as read above: a tick that marked it meanwhile keeps its mark.
    return env.DB.prepare(`
      insert into cloud_pr_wakes (instance_id, user_id, repo_owner, repo_name, pr_number, head_sha, pr_updated_at, pr_state, check_digest,
        checks_done, checks_failed, checks_pending, failed_checks, etag, checks_etag, status_etag, comments_count, reviews_count, last_checked_at,
        next_check_at, unreadable, updated_at)
      select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      where ${liveSql}
      on conflict (instance_id, repo_owner, repo_name, pr_number) do update set user_id = excluded.user_id, head_sha = excluded.head_sha,
        pr_updated_at = excluded.pr_updated_at, pr_state = excluded.pr_state, check_digest = excluded.check_digest, checks_done = excluded.checks_done,
        checks_failed = excluded.checks_failed, checks_pending = excluded.checks_pending, failed_checks = excluded.failed_checks, etag = excluded.etag,
        checks_etag = excluded.checks_etag, status_etag = excluded.status_etag, comments_count = excluded.comments_count,
        reviews_count = excluded.reviews_count, last_checked_at = excluded.last_checked_at, next_check_at = excluded.next_check_at,
        unreadable = case when cloud_pr_wakes.unreadable = 1 then 1 else excluded.unreadable end, updated_at = excluded.updated_at
    `).bind(
      instanceId, userId, watch.repoOwner, watch.repoName, watch.prNumber, row.head_sha, row.pr_updated_at, row.pr_state, row.check_digest,
      row.checks_done, row.checks_failed, row.checks_pending, row.failed_checks, row.etag, row.checks_etag, row.status_etag, row.comments_count,
      row.reviews_count, row.last_checked_at, row.next_check_at, row.unreadable, now, instanceId, userId,
    );
  });
  const keys = JSON.stringify(watches.map((watch) => keyOf(watch.repoOwner, watch.repoName, watch.prNumber)));
  const results = await env.DB.batch([
    // The rows the list no longer names (every row, for an empty list); keys are `owner/name#number`, and names hold no `/` or `#`.
    env.DB.prepare("delete from cloud_pr_wakes where instance_id = ? and (repo_owner || '/' || repo_name || '#' || pr_number) not in (select value from json_each(?))")
      .bind(instanceId, keys),
    ...upserts,
    // What this batch left: whether the computer is still there, and whether any of its rows can't be read.
    env.DB.prepare(`select ${liveSql} as live, exists (select 1 from cloud_pr_wakes where instance_id = ? and unreadable = 1) as has_unreadable`)
      .bind(instanceId, userId, instanceId),
  ]);
  const committed = (results.at(-1) as D1Result<{ live: number; has_unreadable: number }> | undefined)?.results?.[0];
  if (!committed?.live) return fail("not_found", "DAEX Cloud has no such computer.", 404);
  const anyUnreadable = committed.has_unreadable === 1;
  const serverWatched = await prWatchesServed(env, userId, now) && !anyUnreadable;
  logCloud("cloud.pr_wakes_set", { instanceId, watches: watches.length, serverWatched, ...(anyUnreadable ? { unreadable: true } : {}) });
  return json({ watches: watches.length, serverWatched } satisfies CloudPrWakesResult);
}

const toFlag = (value: boolean | null): number | null => (value == null ? null : value ? 1 : 0);

type GithubRead = { status: number; etag: string | null; body: Record<string, unknown> | null; retryAt: number | null };
type CheckRun = Record<string, unknown>;
type CommitStatus = { context: string; state: string };
/**
 * One of the head's two sources of checks: `unchanged` (every page a 304),
 * `read` (what GitHub has now, with its ETags; `truncated` when some of it
 * wasn't read), `none` (this sign-in can't read it, or GitHub has no such
 * commit), or `failed` (a 5xx or another answer: try again next tick).
 */
type Source<T> =
  | { kind: "unchanged" }
  | { kind: "read"; items: T[]; truncated: boolean; etags: string[] }
  | { kind: "none" }
  | { kind: "failed" };
type Checks = { digest: string; done: boolean; failed: number; failedIds: string[] };
type WakeState = { wake: RestingComputerWake; wokenHere: Map<string, WakeOutcome>; now: number; clock: () => number };
/** A GitHub read for one row: GitHub's rate limit stops the account (throws `StopAccount`). */
type Get = (url: string, etag: string | null) => Promise<GithubRead>;

/** Whether this tick reads no more for one account: GitHub said to wait, or the tick's time ran out. */
class StopAccount extends Error {}

/**
 * From the minute cron. With no due row of a resting computer, one indexed
 * read. Each account's rows are read one after another with one token; the
 * accounts run side by side.
 */
export async function runCloudPrWakes(
  env: PrWakeEnv,
  wake: RestingComputerWake,
  options: { now?: number; fetchImpl?: typeof fetch; clock?: () => number } = {},
): Promise<{ checked: number; woken: number }> {
  const now = options.now ?? Date.now();
  const clock = options.clock ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  // Only resting computers out of their cooldown: an awake one polls GitHub itself, and one waking or starting is about to.
  // Each account's oldest due row first, then each one's next.
  const due = (await env.DB.prepare(`
    select * from (
      select p.*, row_number() over (partition by p.user_id order by p.next_check_at, p.instance_id, p.pr_number) as account_rank
      from cloud_pr_wakes p
      join cloud_computers c on c.instance_id = p.instance_id and c.user_id = p.user_id and c.deleted_at is null
      left join cloud_pr_wake_state s on s.instance_id = p.instance_id
      where p.next_check_at <= ? and c.status in ('sleeping', 'stopped')
        and (c.idle_claimed_at is null or c.idle_claimed_at < ?)
        and (s.last_woken_at is null or s.last_woken_at <= ?)
        and not exists (select 1 from cloud_pr_wake_limits l where l.user_id = p.user_id and l.retry_after > ?)
    )
    order by account_rank, next_check_at, instance_id, pr_number
    limit ?
  `).bind(now, now - IDLE_CLAIM_HOLD_MS, now - CLOUD_PR_WAKE_COOLDOWN_MS, now, PER_TICK).all<PrWakeRow>()).results ?? [];
  if (!due.length) return { checked: 0, woken: 0 };
  // Rate limits that passed (written only on a tick with rows to read, so an idle minute stays one read).
  await env.DB.prepare("delete from cloud_pr_wake_limits where retry_after <= ?").bind(now).run();

  const stale = due.filter((row) => row.updated_at < now - CLOUD_PR_WAKE_MAX_AGE_MS);
  for (const row of stale) await deleteRow(env, row);
  const live = due.filter((row) => row.updated_at >= now - CLOUD_PR_WAKE_MAX_AGE_MS);
  if (!live.length) return { checked: 0, woken: 0 };

  const runtime = await appRuntime(env);
  if (!runtime) {
    // No GitHub App on this server: the computers keep their own timed wakes (`serverWatched: false`).
    await backOffRows(env, live, now + REFUSED_BACKOFF_MS);
    return { checked: 0, woken: 0 };
  }
  // The tick starts no new row after this; a row already being read finishes.
  const deadline = clock() + TICK_BUDGET_MS;
  const byUser = new Map<string, PrWakeRow[]>();
  for (const row of live) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
  let checked = 0;
  let woken = 0;
  await Promise.all([...byUser].map(async ([userId, rows]) => {
    const state: WakeState = { wake, wokenHere: new Map(), now, clock };
    const token = await tokenFor(env, runtime, userId, rows, now);
    if (token === "unreadable") {
      for (const row of rows) if (await markUnreadable(env, row, state, "no_sign_in") === "woken") woken += 1;
      return;
    }
    if (!token) return;
    for (const [index, row] of rows.entries()) {
      try {
        if (clock() > deadline) throw new StopAccount();
        const outcome = await checkRow(env, runtime, token, row, state, fetchImpl);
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

/**
 * The account's GitHub token; `unreadable` when the account has no sign-in or
 * one that needs the person again (its rows can't be read until then); null
 * with its rows put off when GitHub or the server is busy.
 */
async function tokenFor(env: PrWakeEnv, runtime: GithubAppRuntime, userId: string, rows: PrWakeRow[], now: number): Promise<string | "unreadable" | null> {
  try {
    const outcome = await serveToken(runtime, userId, { rejectedSha256: null }, now);
    if (outcome.kind === "token") return outcome.token.accessToken;
    logCloud("cloud.pr_wake_no_token", { userId, outcome: outcome.kind });
    if (outcome.kind === "not_connected" || outcome.kind === "needs_reauth") return "unreadable";
    await backOffRows(env, rows, now + Math.max(RATE_LIMIT_MIN_MS, outcome.retryAfterSec * 1000));
  } catch (error) {
    reportCloudFailure("cloud.pr_wake_token_failed", { userId, error: error instanceof Error ? error.name : "unknown" });
    await backOffRows(env, rows, now + FAILED_BACKOFF_MS);
  }
  return null;
}

/** Puts off the rows this tick read; a row the computer sent again meanwhile (a newer `updated_at`) keeps its own time. */
async function backOffRows(env: PrWakeEnv, rows: Pick<PrWakeRow, "instance_id" | "repo_owner" | "repo_name" | "pr_number" | "updated_at">[], until: number): Promise<void> {
  if (!rows.length) return;
  await env.DB.batch(rows.map((row) => env.DB.prepare(`
    update cloud_pr_wakes set next_check_at = max(next_check_at, ?)
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?
  `).bind(until, row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at)));
}

async function deleteRow(env: PrWakeEnv, row: PrWakeRow): Promise<void> {
  await env.DB.prepare("delete from cloud_pr_wakes where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?")
    .bind(row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at).run();
}

/**
 * GitHub's rate limit for the account: every row of it waits until `retryAt`,
 * this tick reads no more of it, and the account's own limit
 * (`cloud_pr_wake_limits`) holds a row the computer sends during the wait too.
 */
async function stopAccountForRateLimit(env: PrWakeEnv, row: PrWakeRow, retryAt: number, now: number): Promise<never> {
  await env.DB.batch([
    env.DB.prepare("update cloud_pr_wakes set next_check_at = max(next_check_at, ?) where user_id = ?").bind(retryAt, row.user_id),
    env.DB.prepare(`
      insert into cloud_pr_wake_limits (user_id, retry_after) values (?, ?)
      on conflict (user_id) do update set retry_after = max(cloud_pr_wake_limits.retry_after, excluded.retry_after)
    `).bind(row.user_id, retryAt),
  ]);
  logCloud("cloud.pr_wake_rate_limited", { userId: row.user_id, waitMs: retryAt - now });
  throw new StopAccount();
}

/**
 * A pull request the account's sign-in can't read. Read again hourly; the
 * first time, the computer is woken (one wake per cooldown) to read it with
 * its own `gh`, and its next send answers `serverWatched: false`. A wake that
 * can pass leaves the row readable, so the next try after the cooldown wakes
 * it again.
 */
async function markUnreadable(env: PrWakeEnv, row: PrWakeRow, state: WakeState, cause: string | number): Promise<WakeOutcome | null> {
  const { now } = state;
  if (row.unreadable === 1) {
    await backOffRows(env, [row], now + REFUSED_BACKOFF_MS);
    return null;
  }
  const outcome = await wakeOnce(env, row, state);
  logCloud("cloud.pr_wake_unreadable", { userId: row.user_id, instanceId: row.instance_id, cause, outcome });
  // The computer sent a new list meanwhile: that list stands as sent.
  if (outcome === "obsolete") return outcome;
  if (PR_RETRIED_WAKE_OUTCOMES.has(outcome)) {
    await backOffRows(env, [row], now + CLOUD_PR_WAKE_COOLDOWN_MS);
    return outcome;
  }
  // Only the row this tick read: a list the computer sent meanwhile stays as sent.
  await env.DB.prepare(`
    update cloud_pr_wakes set unreadable = 1, last_checked_at = ?, next_check_at = max(next_check_at, ?)
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?
  `).bind(now, now + REFUSED_BACKOFF_MS, row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at).run();
  return outcome;
}

async function readGithub(fetchImpl: typeof fetch, url: string, token: string, etag: string | null, clock: () => number): Promise<GithubRead> {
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
  // A relative wait counts from the answer, not from the tick's start.
  return { status: response.status, etag: response.headers.get("etag"), body, retryAt: rateLimitedUntil(response, clock()) };
}

/**
 * When GitHub's rate limit lets this account read again, or null when the
 * answer is no rate limit. Never sooner than GitHub asked (`retry-after`, or
 * `x-ratelimit-reset`), at least `RATE_LIMIT_MIN_MS`, at most `RATE_LIMIT_MAX_MS`.
 */
function rateLimitedUntil(response: Response, answeredAt: number): number | null {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const retryAfter = response.headers.get("retry-after");
  const limited = response.status === 429 || (response.status === 403 && (remaining === "0" || retryAfter != null));
  if (!limited) return null;
  let at = answeredAt + 5 * 60_000;
  const seconds = retryAfter != null ? Number(retryAfter) : Number.NaN;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(seconds) && seconds >= 0) at = answeredAt + seconds * 1000;
  else if (Number.isFinite(reset) && reset > 0) at = reset * 1000;
  return Math.min(answeredAt + RATE_LIMIT_MAX_MS, Math.max(answeredAt + RATE_LIMIT_MIN_MS, at));
}

/** An answer that says this sign-in can't read the pull request: gone, moved (a redirect, not followed), or refused. */
const isUnreadable = (status: number): boolean =>
  status === 401 || status === 403 || status === 404 || status === 410 || (status >= 300 && status < 400 && status !== 304);

const splitEtags = (stored: string | null): string[] => (stored ? stored.split("\n").filter(Boolean) : []);
const pageUrl = (base: string, page: number): string => (page === 1 ? base : `${base}&page=${page}`);

/**
 * One source of the head's checks, every page (up to `MAX_CHECK_PAGES` of
 * 100). With the ETags of the last read (one per page), every page a 304 is
 * `unchanged`; any change reads them all again, so the answer is always the
 * whole set. A later page that fails is `failed`, so the last whole read stays
 * the baseline; one that comes back empty while GitHub counts more is read as
 * `truncated`.
 */
async function readPages<T>(get: Get, base: string, etags: string[], itemsOf: (body: Record<string, unknown> | null) => T[]): Promise<Source<T>> {
  const first = await get(base, etags[0] ?? null);
  if (first.status === 304) {
    // Page 1 unchanged (it carries the count); a later page can still change on its own.
    for (let page = 2; page <= etags.length; page += 1) {
      if ((await get(pageUrl(base, page), etags[page - 1]!)).status !== 304) return readPages(get, base, [], itemsOf);
    }
    return { kind: "unchanged" };
  }
  if (first.status !== 200 || !first.body) return isUnreadable(first.status) || first.status === 422 ? { kind: "none" } : { kind: "failed" };
  const items = itemsOf(first.body);
  const total = typeof first.body.total_count === "number" ? first.body.total_count : items.length;
  const pageEtags = [first.etag ?? ""];
  let complete = true;
  for (let page = 2; total > items.length && page <= MAX_CHECK_PAGES; page += 1) {
    const next = await get(pageUrl(base, page), null);
    if (next.status !== 200) return { kind: "failed" };
    const more = itemsOf(next.body);
    if (!more.length) {
      // Empty while GitHub counts more: what was read is not the whole set.
      complete = false;
      break;
    }
    items.push(...more);
    pageEtags.push(next.etag ?? "");
  }
  // Pages read only in part keep no ETags, so the next read is whole again.
  return { kind: "read", items, truncated: total > items.length, etags: complete && pageEtags.every(Boolean) ? pageEtags : [] };
}

/** The head's check runs. */
const readCheckRuns = (get: Get, base: string, etags: string[]): Promise<Source<CheckRun>> =>
  readPages(get, base, etags, (body) => (Array.isArray(body?.check_runs) ? body.check_runs as CheckRun[] : []));

/** The head's commit statuses (the latest per context): CI that reports statuses, not check runs. */
const readCommitStatuses = (get: Get, base: string, etags: string[]): Promise<Source<CommitStatus>> =>
  readPages(get, base, etags, (body) => (Array.isArray(body?.statuses) ? body.statuses as Array<Record<string, unknown>> : [])
    .map((status) => ({ context: String(status.context ?? ""), state: String(status.state ?? "") })));

const failedId = (id: string): string => id.slice(0, MAX_FAILED_ID_LENGTH);

/**
 * A digest of the head's check runs (`run:id:status:conclusion`) and commit
 * statuses (`status:context:state`), sorted, with whether all are done and
 * which failed (`run:<name>`, `status:<context>`, sorted, the first
 * `MAX_FAILED_IDS`). A set read only in part is never all done.
 */
async function checksOf(runs: CheckRun[], statuses: CommitStatus[], truncated: boolean): Promise<Checks> {
  const lines = [
    ...runs.map((run) => `run:${String(run.id)}:${String(run.status)}:${String(run.conclusion ?? "")}`),
    ...statuses.map((status) => `status:${status.context}:${status.state}`),
  ].sort();
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\n")));
  const digest = [...new Uint8Array(bytes)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const failed = [
    ...runs.filter((run) => FAILED_CONCLUSIONS.has(String(run.conclusion ?? ""))).map((run) => failedId(`run:${typeof run.name === "string" && run.name ? run.name : String(run.id)}`)),
    ...statuses.filter((status) => FAILED_STATUS_STATES.has(status.state)).map((status) => failedId(`status:${status.context}`)),
  ];
  return {
    digest,
    done: !truncated && runs.length + statuses.length > 0 && runs.every((run) => run.status === "completed") && statuses.every((status) => status.state !== "pending"),
    failed: failed.length,
    failedIds: [...new Set(failed)].sort().slice(0, MAX_FAILED_IDS),
  };
}

function failedIdsOf(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** What a 200 for the pull request changes in the row, and the change the computer acts on, if any. */
function prChangeReason(row: PrWakeRow, body: Record<string, unknown>): { reason: string | null; fields: Partial<PrWakeRow> } {
  const head = body.head && typeof body.head === "object" ? (body.head as Record<string, unknown>).sha : null;
  const headSha = typeof head === "string" ? head.toLowerCase() : row.head_sha;
  const updatedAt = typeof body.updated_at === "string" ? body.updated_at : row.pr_updated_at;
  const state = body.merged_at != null || body.merged === true ? "merged" : body.state === "closed" ? "closed" : "open";
  const comments = typeof body.comments === "number" ? body.comments : null;
  const reviewComments = typeof body.review_comments === "number" ? body.review_comments : null;
  const newHead = row.head_sha != null && headSha !== row.head_sha;
  let reason: string | null = null;
  if (row.pr_state === "open" && state !== "open") reason = state;
  else if (newHead) reason = "head";
  else if (row.pr_updated_at != null && updatedAt != null && Date.parse(updatedAt) > Date.parse(row.pr_updated_at)) reason = "updated";
  else if ((row.comments_count != null && comments != null && comments > row.comments_count)
    || (row.reviews_count != null && reviewComments != null && reviewComments > row.reviews_count)) reason = "comments";
  const fields: Partial<PrWakeRow> = { head_sha: headSha, pr_updated_at: updatedAt, pr_state: state, comments_count: comments, reviews_count: reviewComments };
  // A new head: its checks start over, read as a baseline next time. A first head (none sent) keeps what the computer said of its checks.
  if (newHead) {
    Object.assign(fields, { check_digest: null, checks_done: null, checks_failed: null, failed_checks: null, checks_etag: null, status_etag: null, checks_pending: null });
  }
  return { reason, fields };
}

/** The change in the head's checks the computer acts on, if any, against the row's baseline. */
function checksChangeReason(next: Pick<PrWakeRow, "check_digest" | "checks_done" | "checks_failed" | "checks_pending" | "failed_checks">, checks: Checks): string | null {
  if (next.check_digest == null) {
    // The first read: a baseline, unless the computer said checks still ran when it went to rest and they are done or failed now.
    if (next.checks_pending !== 1) return null;
    return checks.done ? "checks_done" : checks.failed > 0 ? "check_failed" : null;
  }
  if (checks.digest === next.check_digest) return null;
  if (checks.done && next.checks_done !== 1) return "checks_done";
  // A check failed that hadn't: by name, so one recovering while another fails still counts.
  const before = new Set(failedIdsOf(next.failed_checks));
  if (checks.failed > (next.checks_failed ?? 0) || checks.failedIds.some((id) => !before.has(id))) return "check_failed";
  return null;
}

/**
 * The head's checks now, or null when they can't be told this tick (or
 * nothing changed): check runs and commit statuses, each with its ETags. When
 * one changed and the other answered 304, the other is read again whole, so
 * the set is always complete.
 */
async function readChecks(get: Get, repo: string, row: PrWakeRow): Promise<{ checks: Checks; checksEtag: string | null; statusEtag: string | null } | null> {
  const commit = `${repo}/commits/${encodeURIComponent(row.head_sha!)}`;
  const runsUrl = `${commit}/check-runs?per_page=100`;
  const statusUrl = `${commit}/status?per_page=100`;
  let runs = await readCheckRuns(get, runsUrl, splitEtags(row.checks_etag));
  let statuses = await readCommitStatuses(get, statusUrl, splitEtags(row.status_etag));
  // No check runs to read (no access, a commit GitHub no longer has), or GitHub failed: the pull request alone counts this time.
  if (runs.kind === "none" || runs.kind === "failed" || statuses.kind === "failed") return null;
  if (runs.kind === "unchanged" && (statuses.kind === "unchanged" || statuses.kind === "none")) return null;
  if (runs.kind === "unchanged") runs = await readCheckRuns(get, runsUrl, []);
  if (statuses.kind === "unchanged") statuses = await readCommitStatuses(get, statusUrl, []);
  if (runs.kind !== "read" || statuses.kind === "failed" || statuses.kind === "unchanged") return null;
  // Statuses this sign-in can't read count as none.
  const statusItems = statuses.kind === "read" ? statuses : { items: [], truncated: false, etags: [] };
  return {
    checks: await checksOf(runs.items, statusItems.items, runs.truncated || statusItems.truncated),
    checksEtag: runs.etags.length ? runs.etags.join("\n") : null,
    statusEtag: statusItems.etags.length ? statusItems.etags.join("\n") : null,
  };
}

/**
 * Reads one pull request and its head's checks, and wakes the computer when
 * one changed in a way it acts on. Returns what happened to the computer, or
 * null when it wasn't woken.
 */
async function checkRow(
  env: PrWakeEnv,
  runtime: GithubAppRuntime,
  token: string,
  row: PrWakeRow,
  state: WakeState,
  fetchImpl: typeof fetch,
): Promise<WakeOutcome | null> {
  const { now } = state;
  // The account's budget, not this row's: a rate limit puts its other rows off too.
  const get: Get = async (url, etag) => {
    const read = await readGithub(fetchImpl, url, token, etag, state.clock);
    if (read.retryAt != null) await stopAccountForRateLimit(env, row, read.retryAt, now);
    return read;
  };
  const repo = `${runtime.config.apiBase}/repos/${encodeURIComponent(row.repo_owner)}/${encodeURIComponent(row.repo_name)}`;
  const pr = await get(`${repo}/pulls/${row.pr_number}`, row.etag);
  if (isUnreadable(pr.status)) return markUnreadable(env, row, state, pr.status);
  if (pr.status !== 304 && (pr.status !== 200 || !pr.body)) {
    await backOffRows(env, [row], now + FAILED_BACKOFF_MS);
    return null;
  }

  const next: PrWakeRow = { ...row, unreadable: 0 };
  let reason: string | null = null;
  if (pr.status === 200 && pr.body) {
    const change = prChangeReason(row, pr.body);
    reason = change.reason;
    Object.assign(next, change.fields, { etag: pr.etag });
  }

  // The head's checks, when nothing else woke it already. GitHub doesn't move `updated_at` for them.
  if (reason == null && next.pr_state === "open" && next.head_sha) {
    const read = await readChecks(get, repo, next);
    if (read) {
      reason = checksChangeReason(next, read.checks);
      Object.assign(next, {
        check_digest: read.checks.digest,
        checks_done: read.checks.done ? 1 : 0,
        checks_failed: read.checks.failed,
        failed_checks: JSON.stringify(read.checks.failedIds),
        checks_etag: read.checksEtag,
        status_etag: read.statusEtag,
        checks_pending: null,
      });
    }
  }

  let outcome: WakeOutcome | null = null;
  if (reason != null) {
    outcome = await wakeOnce(env, row, state);
    logCloud("cloud.pr_wake", { userId: row.user_id, instanceId: row.instance_id, reason, outcome });
    // The computer sent a new list since this read: that list is the baseline now, not what this tick saw.
    if (outcome === "obsolete") return outcome;
    // Not woken for a reason that can pass: the baseline stays, so the change wakes it after the cooldown.
    if (PR_RETRIED_WAKE_OUTCOMES.has(outcome)) {
      await backOffRows(env, [row], now + CLOUD_PR_WAKE_COOLDOWN_MS);
      return outcome;
    }
  }
  const nextCheckAt = now + (next.pr_state === "open" ? CHECK_EVERY_MS : CLOSED_CHECK_EVERY_MS);
  // Only the row this tick read: a list the computer sent meanwhile stays as sent.
  await env.DB.prepare(`
    update cloud_pr_wakes set head_sha = ?, pr_updated_at = ?, pr_state = ?, etag = ?, comments_count = ?, reviews_count = ?, check_digest = ?,
      checks_done = ?, checks_failed = ?, failed_checks = ?, checks_etag = ?, status_etag = ?, checks_pending = ?, unreadable = 0,
      last_checked_at = ?, next_check_at = ?
    where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?
  `).bind(
    next.head_sha, next.pr_updated_at, next.pr_state, next.etag, next.comments_count, next.reviews_count, next.check_digest,
    next.checks_done, next.checks_failed, next.failed_checks, next.checks_etag, next.status_etag, next.checks_pending, now, nextCheckAt,
    row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at,
  ).run();
  return outcome;
}

/**
 * One wake per computer per cooldown, even when two ticks or two of its pull
 * requests race: the upsert's own `where` takes the slot
 * (`cloud_pr_wake_state`, as `cloud_event_wake_state`), and only while the
 * row this tick read is still the computer's latest send. A computer another
 * of its pull requests woke this tick reads that change itself once awake.
 * A slot an overlapping tick took first is `cooldown`, tried again (that
 * tick's wake may not go through); a row the computer sent again meanwhile
 * is `obsolete`.
 */
async function wakeOnce(env: PrWakeEnv, row: PrWakeRow, state: WakeState): Promise<WakeOutcome> {
  const { wake, wokenHere, now } = state;
  // The claim's own time, not the tick's start: a long tick never shortens the cooldown.
  const claimAt = state.clock();
  // Its first wake this tick answers for the rest: a failure keeps their baselines too.
  const earlier = wokenHere.get(row.instance_id);
  if (earlier) return PR_RETRIED_WAKE_OUTCOMES.has(earlier) ? earlier : "awake";
  const generation = [row.instance_id, row.repo_owner, row.repo_name, row.pr_number, row.updated_at];
  const claimed = await env.DB.prepare(`
    insert into cloud_pr_wake_state (instance_id, user_id, last_woken_at)
    select ?, ?, ?
    where exists (
      select 1 from cloud_pr_wakes w
      where w.instance_id = ? and w.repo_owner = ? and w.repo_name = ? and w.pr_number = ? and w.updated_at = ?
    )
    on conflict (instance_id) do update set last_woken_at = excluded.last_woken_at
    where cloud_pr_wake_state.last_woken_at <= ?
  `).bind(row.instance_id, row.user_id, claimAt, ...generation, claimAt - CLOUD_PR_WAKE_COOLDOWN_MS).run();
  if ((claimed.meta?.changes ?? 0) === 0) {
    const current = await env.DB.prepare(`
      select 1 as present from cloud_pr_wakes
      where instance_id = ? and repo_owner = ? and repo_name = ? and pr_number = ? and updated_at = ?
    `).bind(...generation).first<{ present: number }>();
    if (!current) return "obsolete";
    wokenHere.set(row.instance_id, "cooldown");
    return "cooldown";
  }
  const outcome = await wake(row, now);
  wokenHere.set(row.instance_id, outcome);
  return outcome;
}
