/**
 * The spend cap's counted dollars (`/account/spend`) against a real SQLite
 * engine with every migration applied. Money and limits: what a machine
 * depends on is that a turn counts once, a correction replaces its figure,
 * the account's daily bound holds, the server dates a turn no later than its
 * own now, a renamed repository keeps its turns, and one account never sees
 * another's.
 */
import { expect, it } from "vitest";
import { ACCOUNT_SPEND_MAX_WRITES_PER_DAY, type AccountSpendTotals } from "../src/cloud/contract";
import { handleAccountSpendRequest } from "../src/spendCap/routes";
import { makeEnv, mintFreshAuthToken, request } from "./helpers";
import { sqliteD1 } from "./sqliteD1";

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0); // a Wednesday
const DAY = Date.UTC(2026, 11, 2);
const WEEK = Date.UTC(2026, 10, 30); // Monday
const WEB = "https://app.ade-app.dev";

function setup() {
  const sql = sqliteD1();
  const env = { ...makeEnv({ WEB_CLIENT_ORIGIN: WEB } as never), DB: sql.DB } as never;
  const call = async (token: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const base = request(method, path, token, body);
    const req = new Request(base, { headers: { ...Object.fromEntries(base.headers), ...headers } });
    const response = await handleAccountSpendRequest(req, env, NOW);
    return { status: response.status, body: await response.json().catch(() => null) as Record<string, unknown> };
  };
  const totals = async (token: string, repo?: string) => {
    const query = `?${repo ? `repo=${encodeURIComponent(repo)}&` : ""}day=${DAY}&week=${WEEK}`;
    const answer = await call(token, "GET", `/account/spend${query}`);
    expect(answer.status).toBe(200);
    return answer.body as unknown as AccountSpendTotals;
  };
  return { sql, call, totals };
}

const turn = (turnKey: string, costUsd: number, extra: Record<string, unknown> = {}) => ({
  turnKey,
  repoKey: "repo:github.com/acme/app",
  provider: "claude",
  costUsd,
  estimated: false,
  finishedAt: NOW - 60_000,
  ...extra,
});

it("counts each turn once, replaces a corrected cost, and sums per project, per window and per account", async () => {
  const { call, totals } = setup();
  const alice = await mintFreshAuthToken("user_alice");
  const bob = await mintFreshAuthToken("user_bob");

  const first = await call(alice, "POST", "/account/spend", {
    machineKey: "mac-1",
    turns: [
      turn("s1:t1", 1, { estimated: true }),
      turn("s1:t2", 2, { provider: "opencode" }),
      // Monday: in the week, not today.
      turn("s2:t1", 4, { finishedAt: WEEK + 3_600_000 }),
      turn("s3:t1", 3, { repoKey: "repo:github.com/acme/other" }),
    ],
  });
  expect(first.status).toBe(200);
  expect((first.body.results as Array<{ stored: string }>).map((result) => result.stored)).toEqual(["inserted", "inserted", "inserted", "inserted"]);

  // A re-send (a retry after a lost answer) changes nothing; a correction replaces, never adds.
  const again = await call(alice, "POST", "/account/spend", {
    machineKey: "mac-2",
    turns: [turn("s1:t2", 2, { provider: "opencode" }), turn("s1:t1", 1.5, { estimated: false })],
  });
  expect((again.body.results as Array<{ stored: string }>).map((result) => result.stored)).toEqual(["unchanged", "replaced"]);

  const project = await totals(alice, "repo:github.com/acme/app");
  expect(project.project?.day).toEqual({
    usd: 3.5,
    estimated: false,
    byProvider: { claude: { usd: 1.5, estimated: false }, opencode: { usd: 2, estimated: false } },
    machines: 1,
  });
  expect(project.project?.week.usd).toBe(7.5);
  expect(project.allProjects.week.usd).toBe(10.5);
  expect(project.allProjects.day.usd).toBe(6.5);

  // Another account sees none of it.
  const other = await totals(bob, "repo:github.com/acme/app");
  expect(other.project?.week.usd).toBe(0);
  expect(other.allProjects.week.usd).toBe(0);
});

it("keeps a renamed repository's turns under one project", async () => {
  const { sql, call, totals } = setup();
  const alice = await mintFreshAuthToken("user_alice");
  sql.exec("insert into account_project_aliases values ('user_alice', 'repo:github.com/acme/app', 'ap_1', 0)");
  sql.exec("insert into account_project_aliases values ('user_alice', 'repo:github.com/acme/app-renamed', 'ap_1', 0)");
  await call(alice, "POST", "/account/spend", {
    turns: [turn("a:1", 1), turn("a:2", 2, { repoKey: "repo:github.com/acme/app-renamed" }), turn("a:3", 5, { repoKey: "repo:github.com/acme/unrelated" })],
  });
  expect((await totals(alice, "repo:github.com/acme/app-renamed")).project?.week.usd).toBe(3);
  expect((await totals(alice, "repo:github.com/acme/app")).project?.week.usd).toBe(3);
});

it("holds the account's daily bound, and a re-send or a refused write takes no slot", async () => {
  const { sql, call } = setup();
  const alice = await mintFreshAuthToken("user_alice");
  const today = new Date(NOW).toISOString().slice(0, 10);
  sql.exec("insert into account_spend_days values ('user_alice', ?, ?)", today, ACCOUNT_SPEND_MAX_WRITES_PER_DAY - 2);
  await call(alice, "POST", "/account/spend", { turns: [turn("b:1", 1)] });

  const full = await call(alice, "POST", "/account/spend", { turns: [turn("b:1", 1), turn("b:2", 1), turn("b:3", 1)] });
  expect(full.body.results).toEqual([
    { turnKey: "b:1", ok: true, stored: "unchanged" },
    { turnKey: "b:2", ok: true, stored: "inserted" },
    { turnKey: "b:3", ok: false, code: "daily_limit" },
  ]);
  expect(sql.rows("select count from account_spend_days where user_id = 'user_alice'")).toEqual([{ count: ACCOUNT_SPEND_MAX_WRITES_PER_DAY }]);
  // A full day still answers a re-send, and refuses a correction.
  const after = await call(alice, "POST", "/account/spend", { turns: [turn("b:2", 1), turn("b:2b", 1), turn("b:1", 9)] });
  expect((after.body.results as Array<{ ok: boolean; stored?: string; code?: string }>).map((result) => result.stored ?? result.code))
    .toEqual(["unchanged", "daily_limit", "daily_limit"]);
  expect(sql.rows("select cost_usd from account_spend_turns where turn_key = 'b:1'")).toEqual([{ cost_usd: 1 }]);
});

it("dates a turn by its finish clamped to the server's now, refuses old or unreadable turns, and checks who asks", async () => {
  const { sql, call } = setup();
  const alice = await mintFreshAuthToken("user_alice");

  const answer = await call(alice, "POST", "/account/spend", {
    turns: [
      turn("c:future", 1, { finishedAt: NOW + 86_400_000 }),
      turn("c:old", 1, { finishedAt: NOW - 9 * 86_400_000 }),
      turn("c:bad", -1),
      turn("c:repo", 1, { repoKey: "/Users/me/app" }),
    ],
  });
  expect((answer.body.results as Array<{ ok: boolean; code?: string }>).map((result) => (result.ok ? "ok" : result.code)))
    .toEqual(["ok", "too_old", "invalid", "invalid"]);
  expect(sql.rows("select finished_at from account_spend_turns where turn_key = 'c:future'")).toEqual([{ finished_at: NOW }]);

  expect((await call(undefined, "GET", `/account/spend?day=${DAY}&week=${WEEK}`)).status).toBe(401);
  expect((await call(undefined, "POST", "/account/spend", { turns: [] })).status).toBe(401);
  // The web client reads; only a machine reports. Another origin does neither.
  expect((await call(alice, "GET", `/account/spend?day=${DAY}&week=${WEEK}`, undefined, { origin: WEB })).status).toBe(200);
  expect((await call(alice, "POST", "/account/spend", { turns: [turn("c:web", 1)] }, { origin: WEB })).status).toBe(403);
  expect((await call(alice, "GET", `/account/spend?day=${DAY}&week=${WEEK}`, undefined, { origin: "https://evil.test" })).status).toBe(403);
  // A week start older than the window is not a week.
  expect((await call(alice, "GET", `/account/spend?day=${DAY}&week=${NOW - 30 * 86_400_000}`)).status).toBe(400);
});
