import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CLOUD_PR_WAKE_COOLDOWN_MS, CLOUD_PR_WAKE_MAX_AGE_MS, CLOUD_PR_WAKE_MAX_PER_COMPUTER } from "../src/cloud/contract";
import type { EventWakeOutcome, RestingComputerWake } from "../src/cloud/eventWakes";
import { routePrWakeSubscription, runCloudPrWakes, type PrWakeEnv } from "../src/cloud/prWakes";
import { grantAad, seal, tokenKey } from "../src/githubApp/seal";
import { sqliteD1 } from "./sqliteD1";

/**
 * Pull request wakes: a resting computer's open pull requests are read at
 * GitHub by the minute cron, and the computer is woken only when one changed
 * in a way it acts on. What a caller depends on: an unchanged pull request
 * (a 304) never wakes and never spends a wake; a new head, a newer update, a
 * close or merge, finished checks (check runs on every page, and commit
 * statuses) or a check failing that hadn't wake it at once, one wake per
 * computer per cooldown, and a lost claim keeps the change; a rerun on the
 * same head wakes it when it ends; checks that finished while the computer
 * went to rest still wake it; an awake computer costs no GitHub read; Linux
 * and Mac computers wake through the same call; a pull request the sign-in
 * can't read wakes the computer once and its next send says the server
 * doesn't watch it. Runs the migrations' real SQL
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

type Run = { id: number; name?: string; status: string; conclusion: string | null };
type CommitStatus = { context: string; state: "pending" | "success" | "failure" | "error" };
type FakePr = {
  state: "open" | "closed"; merged: boolean; sha: string; updatedAt: string; comments: number; reviewComments: number; runs: Run[];
  commitStatuses?: CommitStatus[]; totalCount?: number; status?: number; headers?: Record<string, string>;
};

let db: ReturnType<typeof sqliteD1>;
let env: PrWakeEnv;
let prs: Map<string, FakePr>;
let calls: Array<{ path: string; ifNoneMatch: string | null; auth: string | null }>;
let woken: Array<{ instanceId: string; provider: string | null; now: number }>;
let wakeAnswer: EventWakeOutcome;
/** Runs at each GitHub read, before the answer: what another tick or the computer does meanwhile. */
let onRead: ((path: string) => void) | null;

/** A GitHub that answers 304 for the ETag of what it would send, so only a real change costs a 200. */
const github = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  calls.push({ path: `${url.pathname}${url.search}`, ifNoneMatch: headers.get("if-none-match"), auth: headers.get("authorization") });
  onRead?.(url.pathname);
  const pull = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url.pathname);
  const commit = /^\/repos\/([^/]+)\/([^/]+)\/commits\/([0-9a-f]+)\/(check-runs|status)$/.exec(url.pathname);
  const pr = prs.get(pull ? `${pull[1]}/${pull[2]}#${pull[3]}` : commit ? [...prs.entries()].find(([key, value]) => key.startsWith(`${commit[1]}/${commit[2]}#`) && value.sha === commit[3])?.[0] ?? "" : "");
  if (!pr) return new Response("{}", { status: 404 });
  if (pr.status) return new Response("{}", { status: pr.status, headers: pr.headers });
  const page = Number(url.searchParams.get("page") ?? 1);
  const statuses = pr.commitStatuses ?? [];
  const body = pull
    ? { state: pr.state, merged: pr.merged, merged_at: pr.merged ? UPDATED : null, updated_at: pr.updatedAt, head: { sha: pr.sha }, comments: pr.comments, review_comments: pr.reviewComments, draft: false, mergeable_state: "clean" }
    : commit![4] === "status"
      ? { state: statuses.some((status) => status.state !== "success") ? "pending" : "success", total_count: statuses.length, statuses: statuses.slice((page - 1) * 100, page * 100) }
      : { total_count: pr.totalCount ?? pr.runs.length, check_runs: pr.runs.slice((page - 1) * 100, page * 100) };
  const etag = `"${createHash("sha1").update(JSON.stringify(body)).digest("hex")}"`;
  if (headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  return new Response(JSON.stringify(body), { status: 200, headers: { etag } });
}) as unknown as typeof fetch;

const wake: RestingComputerWake = async (row, now) => {
  const provider = db.rows("select provider from cloud_computers where instance_id = ?", row.instance_id)[0]?.provider as string | null;
  woken.push({ instanceId: row.instance_id, provider, now });
  return wakeAnswer;
};

const tick = (now: number, clock: () => number = () => now, fetchImpl: typeof fetch = github) => runCloudPrWakes(env, wake, { now, fetchImpl, clock });

/** Runs `meanwhile` just before the next batch commits: what a tick or the computer's delete does between a send's read and its write. */
function beforeNextBatch(meanwhile: () => void): void {
  const batch = db.DB.batch.bind(db.DB);
  env = { ...env, DB: { ...db.DB, batch: async (statements: D1PreparedStatement[]) => { meanwhile(); env = { ...env, DB: db.DB }; return batch(statements); } } as D1Database };
}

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
const rows = () => db.rows("select instance_id, repo_owner, repo_name, pr_number, head_sha, pr_state, checks_done, checks_failed, unreadable from cloud_pr_wakes order by instance_id, pr_number");

beforeEach(() => {
  db = sqliteD1();
  env = { DB: db.DB, GITHUB_APP_CLIENT_ID: "Iv23test", GITHUB_APP_CLIENT_SECRET: "secret", GITHUB_APP_TOKEN_KEY: GH_TOKEN_KEY, GITHUB_API_BASE_URL: GH_API } as PrWakeEnv;
  prs = new Map([["acme/web#7", openPr()]]);
  calls = [];
  woken = [];
  wakeAnswer = "woken";
  onRead = null;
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

  it("a send keeps a pull request a tick marked unreadable after its read, and a new one starts readable", async () => {
    await connectGithub(OWNER);
    await put(LINUX, { watches: [watch()] });
    beforeNextBatch(() => db.exec("update cloud_pr_wakes set unreadable = 1"));
    const response = await put(LINUX, { watches: [watch(), watch({ prNumber: 9 })] });
    expect(await response.json()).toEqual({ watches: 2, serverWatched: false });
    expect(rows().map((row) => [row.pr_number, row.unreadable])).toEqual([[7, 1], [9, 0]]);
  });

  it("a send racing its computer's delete writes nothing and answers not there", async () => {
    await connectGithub(OWNER);
    beforeNextBatch(() => db.exec("update cloud_computers set deleted_at = ? where instance_id = ?", NOW, LINUX));
    expect((await put(LINUX, { watches: [watch()] })).status).toBe(404);
    expect(rows()).toEqual([]);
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
      [`/repos/acme/web/commits/${SHA_A}/status?per_page=100`, "Bearer token-user_owner"],
    ]);
    calls = [];
    // Not due again within the minute.
    await tick(NOW + 30_000);
    expect(calls).toEqual([]);
    await tick(NOW + MINUTE);
    expect(calls.map((call) => call.ifNoneMatch != null)).toEqual([true, true, true]);
    expect(woken).toEqual([]);
  });

  it.each<[string, (pr: FakePr) => void]>([
    ["a newer update (a comment, a review)", (pr) => { pr.updatedAt = "2026-12-02T12:30:00Z"; pr.comments = 1; }],
    ["a new head", (pr) => { pr.sha = SHA_B; }],
    ["a close", (pr) => { pr.state = "closed"; }],
    ["a merge", (pr) => { pr.state = "closed"; pr.merged = true; }],
    ["all checks done", (pr) => { pr.runs = pr.runs.map((run) => ({ ...run, status: "completed", conclusion: "success" })); }],
    ["a new failed check", (pr) => { pr.runs = [{ id: 1, status: "completed", conclusion: "failure" }, { id: 2, status: "queued", conclusion: null }]; }],
    ["a failed commit status", (pr) => { pr.commitStatuses = [{ context: "ci/legacy", state: "error" }]; }],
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
    // #7: pending at rest (its head not yet known), done before the first read. #8: the computer said nothing. #9: pending, and a check moves on.
    await put(LINUX, { watches: [watch({ checksPending: true, headSha: null })] });
    await put(MAC, { watches: [watch({ prNumber: 8 }), watch({ prNumber: 9, checksPending: true })] });
    await tick(NOW);
    expect(woken.map((wake) => wake.instanceId)).toEqual([LINUX]);

    woken = [];
    prs.get("acme/web#9")!.runs = [{ id: 1, status: "completed", conclusion: "success" }, { id: 2, status: "in_progress", conclusion: null }];
    await tick(NOW + MINUTE);
    expect(woken).toEqual([]);
    // More checks than one read returns: the first 100 done is not all done.
    done(prs.get("acme/web#9")!);
    prs.get("acme/web#9")!.totalCount = 150;
    await tick(NOW + 2 * MINUTE);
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

  it.each<[EventWakeOutcome, boolean]>([
    ["failed", true],
    ["refused:too_many_awake", true],
    ["refused:computer_deleting", true],
    ["refused:out_of_hours", false],
  ])("a wake answered %s keeps the change and tries again after the cooldown: %s", async (answer, retried) => {
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:30:00Z";
    wakeAnswer = answer;
    await tick(NOW + MINUTE);
    wakeAnswer = "woken";
    await tick(NOW + 2 * MINUTE);
    expect(woken).toHaveLength(1);
    await tick(NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toHaveLength(retried ? 2 : 1);
  });

  it("a wake slot an overlapping tick took first keeps the change; a list the computer sent meanwhile stands as sent", async () => {
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:30:00Z";
    // Another tick claims the computer's wake while this one reads (and its wake doesn't go through).
    onRead = () => db.exec("insert or replace into cloud_pr_wake_state (instance_id, user_id, last_woken_at) values (?, ?, ?)", LINUX, OWNER, NOW + MINUTE);
    await tick(NOW + MINUTE);
    onRead = null;
    expect(woken).toEqual([]);
    await tick(NOW + 2 * MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toHaveLength(1);

    // The computer sends its list again while a tick reads: no wake, and the tick writes nothing over it.
    db.exec("update cloud_computers set status = 'sleeping'");
    woken = [];
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:40:00Z";
    const later = NOW + 10 * MINUTE;
    onRead = () => db.exec("update cloud_pr_wakes set updated_at = ?, next_check_at = 0", later);
    await tick(later);
    onRead = null;
    expect(woken).toEqual([]);
    expect(db.rows("select pr_updated_at, updated_at, next_check_at from cloud_pr_wakes")).toEqual([{ pr_updated_at: "2026-12-02T12:30:00Z", updated_at: later, next_check_at: 0 }]);
    // Nor does a read GitHub failed put off the list sent meanwhile.
    prs.get("acme/web#7")!.status = 502;
    onRead = () => db.exec("update cloud_pr_wakes set updated_at = ?, next_check_at = 0", later + 1);
    await tick(later + MINUTE);
    expect(db.rows("select next_check_at from cloud_pr_wakes")).toEqual([{ next_check_at: 0 }]);
  });

  it.each<[string, Record<string, string>, (answeredAt: number) => number]>([
    ["a Retry-After, counted from the answer", { "retry-after": "600" }, (at) => at + 10 * MINUTE],
    ["a reset past an hour, never cut short", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String((NOW + 65 * MINUTE) / 1000) }, () => NOW + 65 * MINUTE],
  ])("a rate limit holds every pull request of the account until GitHub's time, and wakes nothing: %s", async (_label, headers, until) => {
    prs.set("acme/web#8", openPr({ sha: headOf(8) }));
    await put(LINUX, { watches: [watch()] });
    await put(MAC, { watches: [watch({ prNumber: 8 })] });
    for (const pr of prs.values()) Object.assign(pr, { status: headers["retry-after"] ? 429 : 403, headers });
    // GitHub answers 20 s into the tick.
    await tick(NOW, () => NOW + 20_000);
    expect(woken).toEqual([]);
    expect(db.rows("select next_check_at from cloud_pr_wakes").map((row) => row.next_check_at)).toEqual([until(NOW + 20_000), until(NOW + 20_000)]);
  });

  it("a pull request or head sent during an account's rate limit waits for GitHub's time too", async () => {
    await put(LINUX, { watches: [watch()] });
    Object.assign(prs.get("acme/web#7")!, { status: 429, headers: { "retry-after": "600" } });
    await tick(NOW);
    Object.assign(prs.get("acme/web#7")!, { status: undefined, headers: undefined });
    prs.set("acme/web#9", openPr({ sha: headOf(9) }));
    calls = [];
    // Sent again with a new head and a new pull request: due at once, but the account still waits.
    await put(LINUX, { watches: [watch({ headSha: SHA_B }), watch({ prNumber: 9 })] });
    await tick(NOW + 2 * MINUTE);
    expect(calls).toEqual([]);
    await tick(NOW + 10 * MINUTE);
    expect(calls.length).toBeGreaterThan(0);
    // The limit that passed is dropped.
    expect(db.rows("select * from cloud_pr_wake_limits")).toEqual([]);
  });

  it("commit statuses count with check runs: a pending status is not done, its success is", async () => {
    // CI that reports only commit statuses.
    prs.set("acme/web#7", openPr({ runs: [], commitStatuses: [{ context: "ci/build", state: "success" }, { context: "ci/test", state: "pending" }] }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    prs.get("acme/web#7")!.commitStatuses = [{ context: "ci/build", state: "success" }, { context: "ci/test", state: "success" }];
    await tick(NOW + MINUTE);
    expect(woken).toHaveLength(1);

    // Check runs done but a status still pending: not done. The status changing alone is read whole.
    db.exec("update cloud_computers set status = 'sleeping'");
    woken = [];
    prs.set("acme/web#8", openPr({ sha: headOf(8), runs: [{ id: 1, status: "completed", conclusion: "success" }], commitStatuses: [{ context: "ci/test", state: "pending" }] }));
    await put(MAC, { watches: [watch({ prNumber: 8 })] });
    const t = NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1;
    await tick(t);
    expect(woken).toEqual([]);
    prs.get("acme/web#8")!.commitStatuses = [{ context: "ci/test", state: "success" }];
    await tick(t + MINUTE);
    expect(woken.map((wake) => wake.instanceId)).toEqual([MAC]);
  });

  it("check runs past the first page are read: a pending or failed run on page 2 counts", async () => {
    const many = (last: Run): Run[] => [...Array.from({ length: 149 }, (_, n) => ({ id: n + 1, name: `job ${n + 1}`, status: "completed", conclusion: "success" })), last];
    prs.set("acme/web#7", openPr({ runs: many({ id: 150, name: "job 150", status: "in_progress", conclusion: null }) }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    expect(calls.map((call) => call.path)).toContain(`/repos/acme/web/commits/${SHA_A}/check-runs?per_page=100&page=2`);
    // Only page 2 changes: still read, and a failure there wakes.
    prs.get("acme/web#7")!.runs = many({ id: 150, name: "job 150", status: "completed", conclusion: "failure" });
    await tick(NOW + MINUTE);
    expect(woken).toHaveLength(1);
  });

  it("commit statuses past the first page are read: a pending status on page 2 is not done, its success is", async () => {
    const many = (last: CommitStatus["state"]): CommitStatus[] => [...Array.from({ length: 149 }, (_, n) => ({ context: `ci/${n}`, state: "success" as const })), { context: "ci/last", state: last }];
    prs.set("acme/web#7", openPr({ runs: [], commitStatuses: many("pending") }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    expect(calls.map((call) => call.path)).toContain(`/repos/acme/web/commits/${SHA_A}/status?per_page=100&page=2`);
    expect(woken).toEqual([]);
    prs.get("acme/web#7")!.commitStatuses = many("success");
    await tick(NOW + MINUTE);
    expect(woken).toHaveLength(1);
  });

  it("a later page GitHub fails to answer keeps the last whole read as the baseline", async () => {
    const done = (first: number): Run[] => Array.from({ length: 150 }, (_, n) => ({ id: n === 0 ? first : n + 1, status: "completed", conclusion: "success" }));
    prs.set("acme/web#7", openPr({ runs: done(1) }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    const baseline = () => db.rows("select check_digest, checks_done, checks_etag from cloud_pr_wakes")[0];
    const before = baseline();
    expect(before?.checks_done).toBe(1);
    // A rerun of one check ends on page 1 while page 2 answers 503: nothing is written.
    prs.get("acme/web#7")!.runs = done(1000);
    const page2Fails = (async (input: RequestInfo | URL, init?: RequestInit) =>
      (String(input).includes("page=2") ? new Response("{}", { status: 503 }) : github(input, init))) as typeof fetch;
    await tick(NOW + MINUTE, () => NOW + MINUTE, page2Fails);
    expect(baseline()).toEqual(before);
    // Read whole next time: still all done, so no wake.
    await tick(NOW + 2 * MINUTE);
    expect(woken).toEqual([]);
  });

  it("the wake's cooldown counts from its claim, not from the tick's start", async () => {
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:30:00Z";
    // The claim comes 25 s into the tick.
    await tick(NOW + MINUTE, () => NOW + MINUTE + 25_000);
    expect(woken).toHaveLength(1);
    expect(db.rows("select last_woken_at from cloud_pr_wake_state")).toEqual([{ last_woken_at: NOW + MINUTE + 25_000 }]);
    db.exec("update cloud_computers set status = 'sleeping'");
    prs.get("acme/web#7")!.updatedAt = "2026-12-02T12:40:00Z";
    await tick(NOW + MINUTE + CLOUD_PR_WAKE_COOLDOWN_MS + 1);
    expect(woken).toHaveLength(1);
    await tick(NOW + MINUTE + 25_000 + CLOUD_PR_WAKE_COOLDOWN_MS);
    expect(woken).toHaveLength(2);
  });

  it("a check failing while another recovers wakes, though the count of failures is the same", async () => {
    prs.set("acme/web#7", openPr({ runs: [
      { id: 1, name: "lint", status: "completed", conclusion: "failure" },
      { id: 2, name: "test", status: "in_progress", conclusion: null },
      { id: 3, name: "e2e", status: "queued", conclusion: null },
    ] }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    expect(woken).toEqual([]);
    prs.get("acme/web#7")!.runs = [
      { id: 4, name: "lint", status: "completed", conclusion: "success" },
      { id: 2, name: "test", status: "completed", conclusion: "failure" },
      { id: 3, name: "e2e", status: "queued", conclusion: null },
    ];
    await tick(NOW + MINUTE);
    expect(woken).toHaveLength(1);
  });

  it("a rerun of the checks on the same head wakes the computer when it ends, even with the same commit-status digest", async () => {
    const finished = (id: number, conclusion: string): Run[] => [{ id, name: "test", status: "completed", conclusion }];
    prs.set("acme/web#7", openPr({ runs: finished(1, "failure") }));
    await put(LINUX, { watches: [watch()] });
    await tick(NOW);
    // Woken, the computer reruns the failed check and rests, saying checks run again; the rerun ends before the next read.
    await put(LINUX, { watches: [watch({ checksPending: true })] });
    prs.get("acme/web#7")!.runs = finished(2, "success");
    await tick(NOW + MINUTE);
    expect(woken).toHaveLength(1);
    // Commit-status CI whose rerun ends with the exact same context+state (identical digest) still wakes.
    prs.set("acme/web#8", openPr({ sha: headOf(8), runs: [], commitStatuses: [{ context: "ci/build", state: "success" }] }));
    await put(LINUX, { watches: [watch({ prNumber: 8 })] });
    await tick(NOW + 3 * MINUTE);
    expect(woken).toHaveLength(1);
    await put(LINUX, { watches: [watch({ prNumber: 8, checksPending: true })] });
    await tick(NOW + 5 * MINUTE);
    expect(woken).toHaveLength(2);
  });

  it.each<[string, () => void]>([
    ["gone (404)", () => Object.assign(prs.get("acme/web#7")!, { status: 404 })],
    ["refused (403)", () => Object.assign(prs.get("acme/web#7")!, { status: 403 })],
    ["moved (a redirect)", () => Object.assign(prs.get("acme/web#7")!, { status: 301, headers: { location: `${GH_API}/repositories/1/pulls/7` } })],
    ["no usable sign-in", () => db.exec("update github_app_grants set state = 'needs_reauth'")],
  ])("a pull request the sign-in can't read, %s, wakes the computer once, and its next send keeps its own wake", async (_label, arrange) => {
    await put(LINUX, { watches: [watch()] });
    arrange();
    await tick(NOW);
    expect(woken.map((wake) => wake.instanceId)).toEqual([LINUX]);
    expect(db.rows("select unreadable, next_check_at from cloud_pr_wakes")).toEqual([{ unreadable: 1, next_check_at: NOW + 60 * MINUTE }]);
    // Asleep again: read hourly, never woken again for it.
    db.exec("update cloud_computers set status = 'sleeping'");
    await tick(NOW + 60 * MINUTE);
    expect(woken).toHaveLength(1);
    // The computer sends its list at rest: still unreadable, so the server doesn't watch it.
    expect(await (await put(LINUX, { watches: [watch()] })).json()).toEqual({ watches: 1, serverWatched: false });
    expect(rows()[0]!.unreadable).toBe(1);
  });

  it("a watch the computer hasn't sent in a month is dropped, with no GitHub read", async () => {
    await put(LINUX, { watches: [watch()] });
    db.exec("update cloud_pr_wakes set updated_at = ?", NOW - CLOUD_PR_WAKE_MAX_AGE_MS - 1);
    await tick(NOW);
    expect(calls).toEqual([]);
    expect(rows()).toEqual([]);
  });
});
