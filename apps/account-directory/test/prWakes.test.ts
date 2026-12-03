import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CLOUD_PR_WAKE_COOLDOWN_MS, CLOUD_PR_WAKE_MAX_AGE_MS, CLOUD_PR_WAKE_MAX_PER_COMPUTER } from "../src/cloud/contract";
import type { EventWakeOutcome } from "../src/cloud/eventWakes";
import { routePrWakeSubscription, runCloudPrWakes, type PrWakeEnv } from "../src/cloud/prWakes";
import type { ComputerRow } from "../src/cloud/store";
import { grantAad, seal, tokenKey } from "../src/githubApp/seal";
import { sqliteD1 } from "./sqliteD1";

/**
 * Pull request wakes: a resting computer's open pull requests are read at
 * GitHub by the minute cron, and the computer is woken only when one changed
 * in a way it acts on. What a caller depends on: an unchanged pull request
 * (a 304) never wakes and never spends a wake; a new head, a newer update, a
 * close or merge, finished checks or a new failed check wake it at once, one
 * wake per computer per cooldown; checks that finished while the computer
 * went to rest still wake it; an awake computer costs no GitHub read; Linux
 * and Mac computers wake through the same call. Runs the migrations' real SQL
 * on SQLite with a fake GitHub.
 */

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const MINUTE = 60_000;
const OWNER = "user_owner";
const OTHER = "user_other";
const LINUX = "abcde12345";
const MAC = `mac${"0123456789abcdef".repeat(2)}`;
const GH_API = "https://github-api.test";
const GH_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
/** Each pull request its own head, so a check-runs read names one pull request. */
const headOf = (prNumber: number): string => (prNumber === 7 ? SHA_A : String(prNumber % 10).repeat(40));
const UPDATED = "2026-12-02T11:00:00Z";

type Run = { id: number; status: string; conclusion: string | null };
type FakePr = { state: "open" | "closed"; merged: boolean; sha: string; updatedAt: string; comments: number; reviewComments: number; runs: Run[]; status?: number; headers?: Record<string, string> };

let db: ReturnType<typeof sqliteD1>;
let env: PrWakeEnv;
let prs: Map<string, FakePr>;
let calls: Array<{ path: string; ifNoneMatch: string | null; auth: string | null }>;
let woken: Array<{ instanceId: string; provider: string | null; now: number }>;
let wakeAnswer: EventWakeOutcome;

/** A GitHub that answers 304 for the ETag of what it would send, so only a real change costs a 200. */
const github = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  calls.push({ path: `${url.pathname}${url.search}`, ifNoneMatch: headers.get("if-none-match"), auth: headers.get("authorization") });
  const pull = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url.pathname);
  const checks = /^\/repos\/([^/]+)\/([^/]+)\/commits\/([0-9a-f]+)\/check-runs$/.exec(url.pathname);
  const pr = prs.get(pull ? `${pull[1]}/${pull[2]}#${pull[3]}` : checks ? [...prs.entries()].find(([key, value]) => key.startsWith(`${checks[1]}/${checks[2]}#`) && value.sha === checks[3])?.[0] ?? "" : "");
  if (!pr) return new Response("{}", { status: 404 });
  if (pr.status) return new Response("{}", { status: pr.status, headers: pr.headers });
  const body = pull
    ? { state: pr.state, merged: pr.merged, merged_at: pr.merged ? UPDATED : null, updated_at: pr.updatedAt, head: { sha: pr.sha }, comments: pr.comments, review_comments: pr.reviewComments, draft: false, mergeable_state: "clean" }
    : { total_count: pr.runs.length, check_runs: pr.runs };
  const etag = `"${createHash("sha1").update(JSON.stringify(body)).digest("hex")}"`;
  if (headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  return new Response(JSON.stringify(body), { status: 200, headers: { etag } });
}) as unknown as typeof fetch;

const wake = async (computer: ComputerRow, now: number): Promise<EventWakeOutcome> => {
  woken.push({ instanceId: computer.instance_id, provider: computer.provider ?? null, now });
  return wakeAnswer;
};

const tick = (now: number) => runCloudPrWakes(env, wake, { now, fetchImpl: github });

function seedComputer(instanceId: string, kind: "linux" | "mac", status = "sleeping", userId = OWNER): void {
  db.exec(`
    insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, status, status_changed_at, created_at, provider, os)
    values (?, ?, ?, 2, 4, 4, 1000, ?, ?, ?, ?, ?)
  `, instanceId, userId, kind === "mac" ? "mac" : "default", status, NOW, NOW, kind === "mac" ? "nomac" : null, kind === "mac" ? "mac" : null);
}

async function connectGithub(userId: string, state: "active" | "needs_reauth" = "active"): Promise<void> {
  const key = await tokenKey(GH_TOKEN_KEY);
  db.exec(`
    insert into github_app_grants (user_id, github_user_id, github_login, access_token_sealed, access_token_sha256, access_expires_at, origin, state, generation, created_at, updated_at)
    values (?, 77, 'octo', ?, ?, ?, 'web_flow', ?, 1, ?, ?)
  `, userId, await seal(key!, `token-${userId}`, grantAad(userId, "access")), "0".repeat(64), NOW + 8 * 60 * MINUTE, state, NOW, NOW);
}

function put(instanceId: string, body: unknown, userId = OWNER, method = "PUT"): Promise<Response> {
  return routePrWakeSubscription(new Request(`https://directory.test/cloud/instances/${instanceId}/pr-wakes`, {
    method,
    headers: { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body),
  }), env, userId, instanceId, NOW);
}

const openPr = (extra: Partial<FakePr> = {}): FakePr => ({ state: "open", merged: false, sha: SHA_A, updatedAt: UPDATED, comments: 0, reviewComments: 0, runs: [{ id: 1, status: "in_progress", conclusion: null }, { id: 2, status: "queued", conclusion: null }], ...extra });
const watch = (extra: Record<string, unknown> = {}) => ({ repoOwner: "Acme", repoName: "web", prNumber: 7, headSha: headOf(typeof extra.prNumber === "number" ? extra.prNumber : 7), updatedAt: UPDATED, ...extra });
const rows = () => db.rows("select instance_id, repo_owner, repo_name, pr_number, head_sha, pr_state, checks_done, checks_failed, last_woken_at from cloud_pr_wakes order by instance_id, pr_number");

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db.DB, GITHUB_APP_CLIENT_ID: "Iv23test", GITHUB_APP_CLIENT_SECRET: "secret", GITHUB_APP_TOKEN_KEY: GH_TOKEN_KEY, GITHUB_API_BASE_URL: GH_API } as PrWakeEnv;
  prs = new Map([["acme/web#7", openPr()]]);
  calls = [];
  woken = [];
  wakeAnswer = "woken";
  seedComputer(LINUX, "linux");
  seedComputer(MAC, "mac", "stopped");
});

describe("PUT /cloud/instances/:id/pr-wakes", () => {
  it.each<[string, unknown]>([
    ["no list", { watches: "acme/web#7" }],
    ["more than a computer may have", { watches: Array.from({ length: CLOUD_PR_WAKE_MAX_PER_COMPUTER + 1 }, (_, n) => watch({ prNumber: n + 1 })) }],
    ["an owner that isn't a GitHub name", { watches: [watch({ repoOwner: "acme/evil" })] }],
    ["a repository that walks up", { watches: [watch({ repoName: ".." })] }],
    ["a pull request number of 0", { watches: [watch({ prNumber: 0 })] }],
    ["a fractional pull request number", { watches: [watch({ prNumber: 1.5 })] }],
    ["a pull request number as text", { watches: [watch({ prNumber: "7" })] }],
    ["a head that isn't a commit id", { watches: [watch({ headSha: "main" })] }],
    ["an update time that isn't a time", { watches: [watch({ updatedAt: "soon" })] }],
    ["checksPending that isn't true or false", { watches: [watch({ checksPending: "yes" })] }],
  ])("refuses %s, and stores nothing", async (_label, body) => {
    expect((await put(LINUX, body)).status).toBe(400);
    expect(rows()).toEqual([]);
  });

  it("answers another account's computer, or another method, as not there", async () => {
    await connectGithub(OTHER);
    expect((await put(LINUX, { watches: [watch()] }, OTHER)).status).toBe(404);
    expect((await put(LINUX, null, OWNER, "GET")).status).toBe(404);
    expect(rows()).toEqual([]);
  });

  it.each<[string, () => Promise<void> | void, boolean]>([
    ["a live GitHub App sign-in", () => connectGithub(OWNER), true],
    ["no GitHub sign-in", () => {}, false],
    ["a sign-in that needs the person again", () => connectGithub(OWNER, "needs_reauth"), false],
    ["no GitHub App on this server", async () => {
      await connectGithub(OWNER);
      delete env.GITHUB_APP_CLIENT_SECRET;
    }, false],
  ])("stores the list, one row per pull request, and says whether the server watches it: %s", async (_label, arrange, served) => {
    await arrange();
    const response = await put(MAC, { watches: [watch(), watch({ repoOwner: "acme", repoName: "WEB" }), watch({ prNumber: 9, headSha: null, updatedAt: null })] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ watches: 2, serverWatched: served });
    expect(rows().map((row) => `${row.instance_id} ${row.repo_owner}/${row.repo_name}#${row.pr_number}`)).toEqual([`${MAC} acme/web#7`, `${MAC} acme/web#9`]);
    // An empty list removes them.
    expect(await (await put(MAC, { watches: [] })).json()).toEqual({ watches: 0, serverWatched: served });
    expect(rows()).toEqual([]);
  });

  it("a pull request sent again unchanged keeps the server's ETag; a new head starts over", async () => {
    await connectGithub(OWNER);
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    const etag = () => db.rows("select etag from cloud_pr_wakes")[0]?.etag;
    const stored = etag();
    expect(stored).toBeTruthy();
    await put(LINUX, { watches: [watch()] });
    expect(etag()).toBe(stored);
    await put(LINUX, { watches: [watch({ headSha: SHA_B })] });
    expect(etag()).toBeNull();
  });
});

describe("the pull request wake cron", () => {
  beforeEach(async () => {
    await connectGithub(OWNER);
  });

  it("an unchanged pull request is read with its ETags, costs 304s, and never wakes", async () => {
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    expect(woken).toEqual([]);
    expect(calls.map((call) => [call.path, call.auth])).toEqual([
      ["/repos/acme/web/pulls/7", "Bearer token-user_owner"],
      [`/repos/acme/web/commits/${SHA_A}/check-runs?per_page=100`, "Bearer token-user_owner"],
    ]);
    calls = [];
    // Not due again within the minute.
    await tick(NOW + 30_000);
    expect(calls).toEqual([]);
    await tick(NOW + MINUTE);
    expect(calls.map((call) => call.ifNoneMatch != null)).toEqual([true, true]);
    expect(woken).toEqual([]);
  });

  it.each<[string, (pr: FakePr) => void]>([
    ["a newer update (a comment, a review)", (pr) => { pr.updatedAt = "2026-12-02T12:30:00Z"; pr.comments = 1; }],
    ["a new head", (pr) => { pr.sha = SHA_B; }],
    ["a close", (pr) => { pr.state = "closed"; }],
    ["a merge", (pr) => { pr.state = "closed"; pr.merged = true; }],
    ["all checks done", (pr) => { pr.runs = pr.runs.map((run) => ({ ...run, status: "completed", conclusion: "success" })); }],
    ["a new failed check", (pr) => { pr.runs = [{ id: 1, status: "completed", conclusion: "failure" }, { id: 2, status: "queued", conclusion: null }]; }],
  ])("%s wakes the computer once, Linux and Mac alike", async (_label, change) => {
    prs.set("acme/web#8", openPr({ sha: headOf(8) }));
    await put(LINUX, { watches: [watch()] });
    await put(MAC, { watches: [watch({ prNumber: 8 })] });
    await tick(NOW);
    expect(woken).toEqual([]);

    change(prs.get("acme/web#7")!);
    change(prs.get("acme/web#8")!);
    await tick(NOW + MINUTE);
    expect(woken.map((wake) => [wake.instanceId, wake.provider]).sort()).toEqual([[LINUX, null], [MAC, "nomac"]].sort());

    // The change is the new baseline: back at rest, the same state wakes nothing.
    db.exec("update cloud_computers set status = 'sleeping'");
    woken = [];
    await tick(NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    await tick(NOW + 2 * MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toEqual([]);
  });

  it("checks that went on running do not wake; checks that finish while the computer went to rest do, on the first read", async () => {
    const done = (pr: FakePr) => { pr.runs = pr.runs.map((run) => ({ ...run, status: "completed", conclusion: "success" })); };
    prs.set("acme/web#8", openPr({ sha: headOf(8) }));
    prs.set("acme/web#9", openPr({ sha: headOf(9) }));
    done(prs.get("acme/web#7")!);
    done(prs.get("acme/web#8")!);
    // #7: pending at rest, done before the first read. #8: the computer said nothing. #9: pending, and a check moves on.
    await put(LINUX, { watches: [watch({ checksPending: true })] });
    await put(MAC, { watches: [watch({ prNumber: 8 }), watch({ prNumber: 9, checksPending: true })] });
    await tick(NOW);
    expect(woken.map((wake) => wake.instanceId)).toEqual([LINUX]);

    woken = [];
    prs.get("acme/web#9")!.runs = [{ id: 1, status: "completed", conclusion: "success" }, { id: 2, status: "in_progress", conclusion: null }];
    await tick(NOW + MINUTE);
    expect(woken).toEqual([]);
  });

  it("one wake per computer per cooldown, however many of its pull requests change or ticks overlap", async () => {
    prs.set("acme/web#8", openPr({ sha: headOf(8) }));
    await put(LINUX, { watches: [watch(), watch({ prNumber: 8 })] });
    await tick(NOW);
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:30:00Z";
    prs.get("acme/web#8")!.updatedAt = "2026-12-02T12:30:00Z";
    // Two ticks that overlap read the same change: the claim lets one wake.
    await Promise.all([tick(NOW + MINUTE), tick(NOW + MINUTE)]);
    expect(woken).toHaveLength(1);

    // Asleep again and due a minute later, still inside the cooldown, with another change: not read until it passes.
    db.exec("update cloud_computers set status = 'sleeping'");
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:40:00Z";
    calls = [];
    expect(2 * MINUTE).toBeLessThan(MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS);
    await tick(NOW + 2 * MINUTE);
    expect([calls, woken.length]).toEqual([[], 1]);
    await tick(NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toHaveLength(2);
  });

  it.each(["running", "waking", "starting"])("a computer that is %s costs no GitHub read", async (status) => {
    await put(LINUX, { watches: [watch()] });
    db.exec("update cloud_computers set status = ? where instance_id = ?", status, LINUX);
    expect(await tick(NOW)).toEqual({ checked: 0, woken: 0 });
    expect(calls).toEqual([]);
  });

  it("a wake that failed keeps the change, and tries again after the cooldown", async () => {
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:30:00Z";
    wakeAnswer = "failed";
    await tick(NOW + MINUTE);
    wakeAnswer = "woken";
    await tick(NOW + 2 * MINUTE);
    expect(woken).toHaveLength(1);
    await tick(NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toHaveLength(2);
  });

  it.each<[string, Partial<FakePr>, (now: number) => void]>([
    ["a pull request GitHub no longer has is dropped", { status: 404 }, () => {
      expect(rows()).toEqual([]);
    }],
    ["a refused sign-in waits an hour", { status: 401 }, (now) => {
      expect(db.rows("select next_check_at from cloud_pr_wakes")[0]!.next_check_at).toBe(now + 60 * MINUTE);
    }],
    ["a rate limit holds every pull request of the account until GitHub's time", { status: 429, headers: { "retry-after": "600" } }, (now) => {
      expect(db.rows("select next_check_at from cloud_pr_wakes").map((row) => row.next_check_at)).toEqual([now + 10 * MINUTE, now + 10 * MINUTE]);
    }],
  ])("%s, and wakes nothing", async (_label, answer, expectRows) => {
    prs.set("acme/web#8", openPr({ sha: headOf(8) }));
    await put(LINUX, { watches: [watch()] });
    await put(MAC, { watches: [watch({ prNumber: 8 })] });
    Object.assign(prs.get("acme/web#7")!, answer);
    Object.assign(prs.get("acme/web#8")!, answer);
    await tick(NOW);
    expect(woken).toEqual([]);
    expectRows(NOW);
  });

  it("an account with no usable sign-in, or a watch a month old, costs no GitHub read", async () => {
    db.exec("delete from github_app_grants");
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    expect(calls).toEqual([]);
    expect(rows()).toHaveLength(1);

    await connectGithub(OWNER);
    db.exec("update cloud_pr_wakes set updated_at = ?, next_check_at = 0", NOW - CLOUD_PR_WAKE_MAX_AGE_MS - 1);
    await tick(NOW);
    expect(calls).toEqual([]);
    expect(rows()).toEqual([]);
  });
});
