import { authenticate, type CallerTokenEnv } from "../callerToken";
import {
  ACCOUNT_SPEND_MAX_AGE_MS,
  ACCOUNT_SPEND_MAX_TURN_USD,
  ACCOUNT_SPEND_MAX_TURNS_PER_REPORT,
  ACCOUNT_SPEND_MAX_WRITES_PER_DAY,
  ACCOUNT_SPEND_RETENTION_MS,
  ACCOUNT_SPEND_TURN_KEY_MAX,
  CLOUD_PATHS,
  type AccountSpendSums,
  type AccountSpendTotals,
  type AccountSpendTurnResult,
} from "../cloud/contract";
import { UNREADABLE_REQUEST_MESSAGE, fail, json, readJson, tooManyRequests } from "../cloud/http";
import { logCloud, takeRequest } from "../cloud/store";
import { trustedHttpsOrigin } from "../trustedOrigin";

/**
 * The spend cap's counted dollars (ADE-233). The cap's rules live in the
 * account settings store (push relay); this route keeps what pay-per-use
 * turns cost, so every computer, the web and the phone read one total.
 *
 * - `POST /account/spend {turns, machineKey?}`: a machine's finished
 *   pay-per-use turns. Stored by `(account, turnKey)`: a re-send changes
 *   nothing, a correction replaces the cost (never adds). A turn's
 *   `finished_at` is the first report's time, clamped to the server's now, so
 *   a machine with a wrong clock can't move a turn into the future, and a
 *   correction never moves it to another day. A turn older than
 *   `ACCOUNT_SPEND_MAX_AGE_MS` is refused (`too_old`).
 * - Every row added or changed counts against the account's UTC day
 *   (`ACCOUNT_SPEND_MAX_WRITES_PER_DAY`), claimed with one conditional upsert
 *   before the writes; a write that changed nothing gives its claim back.
 * - `GET /account/spend?repo=&day=&week=`: the sums since the caller's day
 *   and week start, for the project (every address the account knows for the
 *   repository) and for the whole account.
 *
 * Every route takes the account bearer and reads only the caller's rows. The
 * web client's exact origin may read; only machines (no Origin) report.
 */

export type AccountSpendEnv = CallerTokenEnv & {
  DB: D1Database;
  WEB_CLIENT_ORIGIN?: string;
};

const PATH = CLOUD_PATHS.accountSpend;
const ALLOWED_REQUEST_HEADERS = new Set(["authorization", "content-type", "x-ade-correlation-id", "x-ade-pricing", "x-ade-client"]);
const REPO_KEY = /^repo:[^\s/]+(?:\/[^\s/]+)+$/;
const REPO_KEY_MAX = 300;
const PROVIDER = /^[a-z][a-z0-9-]{0,31}$/;
const MACHINE_KEY = /^[A-Za-z0-9._:-]{1,160}$/;
/** D1 binds at most 100 values per statement. */
const READ_CHUNK = 90;
/** How far behind the server's now a day start or a week start may be (a zone's day is at most 25 hours). */
const DAY_START_MAX_AGE_MS = 27 * 60 * 60_000;

export function isAccountSpendRequest(url: URL): boolean {
  return url.pathname.replace(/\/+$/, "") === PATH;
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

type ParsedTurn = {
  turnKey: string;
  repoKey: string;
  provider: string;
  costUsd: number;
  estimated: boolean;
  finishedAt: number;
};

function parseTurn(value: unknown, now: number): ParsedTurn | "invalid" | "too_old" {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid";
  const raw = value as Record<string, unknown>;
  const turnKey = typeof raw.turnKey === "string" ? raw.turnKey.trim() : "";
  if (!turnKey || turnKey.length > ACCOUNT_SPEND_TURN_KEY_MAX || /[\p{Cc}\p{Cf}\s]/u.test(turnKey)) return "invalid";
  const repoKey = typeof raw.repoKey === "string" ? raw.repoKey.trim() : "";
  if (!repoKey || repoKey.length > REPO_KEY_MAX || !REPO_KEY.test(repoKey)) return "invalid";
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  if (!PROVIDER.test(provider)) return "invalid";
  const costUsd = typeof raw.costUsd === "number" ? raw.costUsd : Number.NaN;
  if (!Number.isFinite(costUsd) || costUsd < 0 || costUsd > ACCOUNT_SPEND_MAX_TURN_USD) return "invalid";
  if (raw.estimated !== undefined && typeof raw.estimated !== "boolean") return "invalid";
  const finishedRaw = typeof raw.finishedAt === "number" ? raw.finishedAt : Number.NaN;
  if (!Number.isFinite(finishedRaw) || finishedRaw <= 0) return "invalid";
  // Dated by the turn's finish, never later than the server's now.
  const finishedAt = Math.min(Math.floor(finishedRaw), now);
  if (finishedAt < now - ACCOUNT_SPEND_MAX_AGE_MS) return "too_old";
  return { turnKey, repoKey, provider, costUsd: Math.round(costUsd * 1_000_000) / 1_000_000, estimated: raw.estimated === true, finishedAt };
}

type StoredTurn = { turn_key: string; repo_key: string; provider: string; cost_usd: number; estimated: number };

function sameTurn(row: StoredTurn, turn: ParsedTurn): boolean {
  return row.repo_key === turn.repoKey
    && row.provider === turn.provider
    && Math.abs(row.cost_usd - turn.costUsd) < 1e-9
    && Boolean(row.estimated) === turn.estimated;
}

/**
 * Claims up to `wanted` of today's writes, in one conditional statement each
 * try: the full number when it fits, else what is left. Answers how many it
 * got (0 when the day is full).
 */
async function claimWrites(db: D1Database, userId: string, day: string, wanted: number): Promise<number> {
  if (wanted <= 0) return 0;
  const claim = async (count: number): Promise<boolean> => {
    const result = await db.prepare(`
      insert into account_spend_days (user_id, day, count) values (?, ?, ?)
      on conflict (user_id, day) do update set count = account_spend_days.count + excluded.count
        where account_spend_days.count + excluded.count <= ?
    `).bind(userId, day, count, ACCOUNT_SPEND_MAX_WRITES_PER_DAY).run();
    return (result.meta?.changes ?? 0) === 1;
  };
  if (wanted <= ACCOUNT_SPEND_MAX_WRITES_PER_DAY && await claim(wanted)) return wanted;
  const row = await db.prepare("select count from account_spend_days where user_id = ? and day = ?").bind(userId, day).first<{ count: number }>();
  const left = Math.min(wanted, ACCOUNT_SPEND_MAX_WRITES_PER_DAY - (row?.count ?? 0));
  if (left <= 0) return 0;
  return await claim(left) ? left : 0;
}

async function handleReport(request: Request, env: AccountSpendEnv, userId: string, now: number): Promise<Response> {
  if (!await takeRequest(env, userId, "spend", now)) return tooManyRequests();
  const body = await readJson(request);
  if (!body || !Array.isArray(body.turns)) return fail("bad_request", UNREADABLE_REQUEST_MESSAGE, 400);
  if (body.turns.length > ACCOUNT_SPEND_MAX_TURNS_PER_REPORT) {
    return fail("bad_request", `Send at most ${ACCOUNT_SPEND_MAX_TURNS_PER_REPORT} turns at a time.`, 413);
  }
  const machineKey = typeof body.machineKey === "string" && MACHINE_KEY.test(body.machineKey) ? body.machineKey : null;

  const results = new Map<number, AccountSpendTurnResult>();
  const parsed: Array<{ index: number; turn: ParsedTurn }> = [];
  const seen = new Set<string>();
  body.turns.forEach((value: unknown, index: number) => {
    const turn = parseTurn(value, now);
    const turnKey = value && typeof value === "object" && typeof (value as { turnKey?: unknown }).turnKey === "string"
      ? String((value as { turnKey: string }).turnKey).slice(0, ACCOUNT_SPEND_TURN_KEY_MAX)
      : "";
    if (turn === "invalid" || turn === "too_old") {
      results.set(index, { turnKey, ok: false, code: turn });
      return;
    }
    // A key twice in one report: the last one is the turn's figure.
    if (seen.has(turn.turnKey)) {
      const earlier = parsed.findIndex((entry) => entry.turn.turnKey === turn.turnKey);
      const dropped = parsed.splice(earlier, 1)[0]!;
      results.set(dropped.index, { turnKey: turn.turnKey, ok: true, stored: "unchanged" });
    }
    seen.add(turn.turnKey);
    parsed.push({ index, turn });
  });

  // What the account already holds for these turns.
  const stored = new Map<string, StoredTurn>();
  for (let start = 0; start < parsed.length; start += READ_CHUNK) {
    const keys = parsed.slice(start, start + READ_CHUNK).map((entry) => entry.turn.turnKey);
    const rows = await env.DB.prepare(`
      select turn_key, repo_key, provider, cost_usd, estimated from account_spend_turns
      where user_id = ? and turn_key in (${keys.map(() => "?").join(", ")})
    `).bind(userId, ...keys).all<StoredTurn>();
    for (const row of rows.results ?? []) stored.set(row.turn_key, row);
  }

  const changes: Array<{ index: number; turn: ParsedTurn; replaced: boolean }> = [];
  for (const entry of parsed) {
    const row = stored.get(entry.turn.turnKey);
    if (row && sameTurn(row, entry.turn)) {
      results.set(entry.index, { turnKey: entry.turn.turnKey, ok: true, stored: "unchanged" });
    } else {
      changes.push({ ...entry, replaced: Boolean(row) });
    }
  }

  const day = utcDay(now);
  const granted = await claimWrites(env.DB, userId, day, changes.length);
  const writing = changes.slice(0, granted);
  for (const entry of changes.slice(granted)) {
    results.set(entry.index, { turnKey: entry.turn.turnKey, ok: false, code: "daily_limit" });
  }
  if (changes.length > granted) logCloud("account_spend.daily_limit", { refused: changes.length - granted });

  if (writing.length) {
    // One statement per turn: insert, or replace the figure only when it
    // differs (a lost race with an identical write changes nothing). The first
    // report's finish time and machine stay.
    const outcomes = await env.DB.batch(writing.map(({ turn }) => env.DB.prepare(`
      insert into account_spend_turns (user_id, turn_key, repo_key, provider, cost_usd, estimated, finished_at, machine_key, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict (user_id, turn_key) do update set
        repo_key = excluded.repo_key,
        provider = excluded.provider,
        cost_usd = excluded.cost_usd,
        estimated = excluded.estimated,
        machine_key = coalesce(account_spend_turns.machine_key, excluded.machine_key),
        updated_at = excluded.updated_at
      where account_spend_turns.cost_usd <> excluded.cost_usd
        or account_spend_turns.estimated <> excluded.estimated
        or account_spend_turns.repo_key <> excluded.repo_key
        or account_spend_turns.provider <> excluded.provider
    `).bind(userId, turn.turnKey, turn.repoKey, turn.provider, turn.costUsd, turn.estimated ? 1 : 0, turn.finishedAt, machineKey, now)));
    let unused = 0;
    writing.forEach((entry, position) => {
      const changed = (outcomes[position]?.meta?.changes ?? 0) > 0;
      if (!changed) unused += 1;
      results.set(entry.index, {
        turnKey: entry.turn.turnKey,
        ok: true,
        stored: !changed ? "unchanged" : entry.replaced ? "replaced" : "inserted",
      });
    });
    if (unused > 0) {
      // A lost refund only makes the day's count too high.
      await env.DB.prepare("update account_spend_days set count = max(0, count - ?) where user_id = ? and day = ?")
        .bind(unused, userId, day).run().catch((error: unknown) => {
          logCloud("spend_cap.refund_failed", { unused, error: error instanceof Error ? error.message : String(error) });
        });
    }
  }

  return json({ results: body.turns.map((_: unknown, index: number) => results.get(index)!) });
}

function emptySums(): AccountSpendSums {
  return { usd: 0, estimated: false, byProvider: {}, machines: 0 };
}

function addTo(sums: AccountSpendSums, provider: string, usd: number, estimated: boolean): void {
  if (usd <= 0 && !estimated) return;
  sums.usd += usd;
  sums.estimated ||= estimated;
  // Own keys only: the provider pattern allows "constructor", which must not reach Object.prototype.
  const held = Object.hasOwn(sums.byProvider, provider) ? sums.byProvider[provider] : { usd: 0, estimated: false };
  held.usd += usd;
  held.estimated ||= estimated;
  sums.byProvider[provider] = held;
}

function rounded(sums: AccountSpendSums): AccountSpendSums {
  const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
  return {
    usd: round(sums.usd),
    estimated: sums.estimated,
    byProvider: Object.fromEntries(Object.entries(sums.byProvider).map(([provider, entry]) => [provider, { usd: round(entry.usd), estimated: entry.estimated }])),
    machines: sums.machines,
  };
}

/** Every address of the repository `repoKey` names on this account, the key itself included. */
async function repositoryKeys(db: D1Database, userId: string, repoKey: string): Promise<string[]> {
  const rows = await db.prepare(`
    select repo_key from account_project_aliases
    where user_id = ? and project_id = (select project_id from account_project_aliases where user_id = ? and repo_key = ?)
    union
    select repo_key from account_projects
    where user_id = ? and merged_into is null and id = (select project_id from account_project_aliases where user_id = ? and repo_key = ?)
  `).bind(userId, userId, repoKey, userId, userId, repoKey).all<{ repo_key: string | null }>();
  const keys = new Set<string>([repoKey]);
  for (const row of rows.results ?? []) if (row.repo_key) keys.add(row.repo_key);
  return [...keys].slice(0, 40);
}

async function handleTotals(url: URL, env: AccountSpendEnv, userId: string, now: number): Promise<Response> {
  if (!await takeRequest(env, userId, "spend", now)) return tooManyRequests();
  const repoRaw = url.searchParams.get("repo")?.trim() ?? "";
  if (repoRaw && (repoRaw.length > REPO_KEY_MAX || !REPO_KEY.test(repoRaw))) return fail("bad_request", "That project address could not be read.", 400);
  const dayStart = Number(url.searchParams.get("day"));
  const weekStart = Number(url.searchParams.get("week"));
  const valid = Number.isFinite(dayStart) && Number.isFinite(weekStart)
    && weekStart <= dayStart && dayStart <= now + 60_000
    && dayStart >= now - DAY_START_MAX_AGE_MS
    && weekStart >= now - ACCOUNT_SPEND_MAX_AGE_MS;
  if (!valid) return fail("bad_request", "That day or week start could not be read.", 400);

  const repoKeys = repoRaw ? await repositoryKeys(env.DB, userId, repoRaw) : [];
  const inProject = repoKeys.length ? `repo_key in (${repoKeys.map(() => "?").join(", ")})` : "0";
  const rows = await env.DB.prepare(`
    select provider, machine_key, ${inProject} as in_project,
      sum(case when finished_at >= ? then cost_usd else 0 end) as day_usd,
      max(case when finished_at >= ? then estimated else 0 end) as day_estimated,
      sum(case when finished_at >= ? then 1 else 0 end) as day_turns,
      sum(cost_usd) as week_usd,
      max(estimated) as week_estimated
    from account_spend_turns
    where user_id = ? and finished_at >= ?
    group by provider, machine_key, in_project
  `).bind(...repoKeys, dayStart, dayStart, dayStart, userId, weekStart).all<{
    provider: string;
    machine_key: string | null;
    in_project: number;
    day_usd: number;
    day_estimated: number;
    day_turns: number;
    week_usd: number;
    week_estimated: number;
  }>();

  const all = { day: emptySums(), week: emptySums() };
  const project = { day: emptySums(), week: emptySums() };
  const machines = { allDay: new Set<string>(), allWeek: new Set<string>(), projectDay: new Set<string>(), projectWeek: new Set<string>() };
  for (const row of rows.results ?? []) {
    const machine = row.machine_key ?? "?";
    addTo(all.week, row.provider, row.week_usd ?? 0, Boolean(row.week_estimated));
    machines.allWeek.add(machine);
    if (row.day_turns > 0) {
      addTo(all.day, row.provider, row.day_usd ?? 0, Boolean(row.day_estimated));
      machines.allDay.add(machine);
    }
    if (row.in_project) {
      addTo(project.week, row.provider, row.week_usd ?? 0, Boolean(row.week_estimated));
      machines.projectWeek.add(machine);
      if (row.day_turns > 0) {
        addTo(project.day, row.provider, row.day_usd ?? 0, Boolean(row.day_estimated));
        machines.projectDay.add(machine);
      }
    }
  }
  all.day.machines = machines.allDay.size;
  all.week.machines = machines.allWeek.size;
  project.day.machines = machines.projectDay.size;
  project.week.machines = machines.projectWeek.size;
  const answer: AccountSpendTotals = {
    asOf: now,
    dayStart,
    weekStart,
    project: repoRaw ? { day: rounded(project.day), week: rounded(project.week) } : null,
    allProjects: { day: rounded(all.day), week: rounded(all.week) },
  };
  return json(answer);
}

export async function handleAccountSpendRequest(request: Request, env: AccountSpendEnv, now = Date.now()): Promise<Response> {
  const requestOrigin = request.headers.get("origin");
  const allowedOrigin = trustedHttpsOrigin(env.WEB_CLIENT_ORIGIN, { requireExactOrigin: true });
  const corsOrigin = requestOrigin && allowedOrigin && requestOrigin === allowedOrigin ? allowedOrigin : null;
  if (request.method === "OPTIONS") {
    if (!corsOrigin) return fail("origin_not_allowed", "This origin can't call DAEX's spend totals.", 403);
    const method = (request.headers.get("access-control-request-method") ?? "").toUpperCase();
    if (method !== "GET") return fail("bad_request", "That method isn't allowed here.", 405);
    const requested = (request.headers.get("access-control-request-headers") ?? "").split(",").map((header) => header.trim().toLowerCase()).filter(Boolean);
    if (requested.some((header) => !ALLOWED_REQUEST_HEADERS.has(header))) return fail("origin_not_allowed", "Those headers aren't allowed.", 403);
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-headers": [...ALLOWED_REQUEST_HEADERS].join(", "),
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-max-age": "600",
        vary: "Origin",
      },
    });
  }
  if (requestOrigin && !corsOrigin) return fail("origin_not_allowed", "This origin can't call DAEX's spend totals.", 403);
  // Only a machine reports turns: a browser never runs one.
  if (request.method === "POST" && requestOrigin) return fail("origin_not_allowed", "Only a computer reports its turns.", 403);
  if (request.method !== "GET" && request.method !== "POST") return fail("not_found", "That route was not found on your DAEX account.", 404);
  const caller = await authenticate(request, env);
  const response = !caller.ok
    ? caller.reason === "authentication unavailable"
      ? fail("unavailable", "DAEX can't check your sign-in right now. Try again soon.", 503)
      : fail("unauthorized", "Sign in to DAEX to see what your agents spent.", 401)
    : request.method === "GET"
      ? await handleTotals(new URL(request.url), env, caller.userId, now)
      : await handleReport(request, env, caller.userId, now);
  if (!corsOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", corsOrigin);
  headers.set("vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** The minute cron: turn rows past their retention and day counts past a week, 500 rows a tick. */
export async function cleanupAccountSpend(env: { DB: D1Database }, now = Date.now()): Promise<void> {
  await env.DB.prepare(`
    delete from account_spend_turns where rowid in (
      select rowid from account_spend_turns where finished_at < ? limit 500)
  `).bind(now - ACCOUNT_SPEND_RETENTION_MS).run();
  await env.DB.prepare("delete from account_spend_days where day < ?").bind(utcDay(now - 7 * 24 * 60 * 60_000)).run();
}
