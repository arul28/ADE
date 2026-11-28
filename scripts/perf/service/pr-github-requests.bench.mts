// cd apps/ade-cli && npx tsx ../../scripts/perf/service/pr-github-requests.bench.mts [--json] [--scenario a,b,c,d,e] [--latency-ms 150]
// What the PR service sends to GitHub when the PRs page reads one PR's detail,
// counted the way the brain counts it (`githubRequestAccounting`), against a
// fake GitHub that answers ETags like GitHub does. It drives the real
// `createPrService` + `createGithubService` (credential inventory, ETag cache,
// cooldowns, the 6-slot gate); only `fetch` is replaced. Nothing goes to the
// network: any request that is not to the fake api.github.com, and any socket,
// throws. ADE_HOME points at a temp folder, so no log lands in ~/.ade.
//
// Scenarios:
//   a  one PR detail open, cold (the six reads the detail pane sends)
//   b  the same PR's reads fired 190 times in 10 s, as the 2026-11-28 loop did
//   c  15 open PRs read once each, again inside the freshness windows (1 s
//      later) and again outside them (6 s later)
//   d  GitHub refuses with a rate limit; three credentials of one user; one open,
//      then 20 opens in one second
//   e  a brain restart (every cache dropped), then (a)
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { flag } from "./bench-kit.mts";

// ── Isolation ────────────────────────────────────────────────────────────────

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-pr-gh-bench-"));
process.env.ADE_HOME = home;
for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "ADE_GITHUB_TOKEN", "GH_CONFIG_DIR", "ADE_GITHUB_RELAY_API_BASE_URL", "ADE_GITHUB_RELAY_ACCESS_TOKEN", "ADE_DISABLE_GH_AUTH_FALLBACK"]) {
  delete process.env[key];
}
// Three credentials of one GitHub user, as on the machine that burned its quota:
// an environment token, the `gh` CLI's token and a stored personal token.
process.env.GITHUB_TOKEN = "fake-env-token";

const refuseSocket = (what: string) => () => {
  throw new Error(`pr-github-requests bench: refused a real ${what} (the bench never touches the network)`);
};
net.Socket.prototype.connect = refuseSocket("socket") as never;
(tls as { connect: unknown }).connect = refuseSocket("TLS connection");

// The desktop's GitHub service imports `electron` (safeStorage). Under plain
// Node that package's launcher may download Electron, so it is never loaded:
// this stub stands in, with no encryption available.
const ELECTRON_STUB = `data:text/javascript,${encodeURIComponent(
  [
    "export const safeStorage = { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'basic_text', encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => String(b) };",
    ...["app", "shell", "BrowserWindow", "nativeImage", "ipcMain", "net", "session", "powerMonitor", "dialog", "clipboard", "screen", "Notification", "systemPreferences", "nativeTheme", "webContents", "Menu", "Tray", "protocol", "utilityProcess", "MessageChannelMain", "desktopCapturer", "globalShortcut", "powerSaveBlocker", "crashReporter", "contextBridge", "ipcRenderer", "BaseWindow", "WebContentsView", "autoUpdater"]
      .map((name) => `export const ${name} = undefined;`),
    "export default {};",
  ].join("\n"),
)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") return { url: ELECTRON_STUB, shortCircuit: true, format: "module" };
    return next(specifier, context);
  },
});

// ── The fake GitHub ──────────────────────────────────────────────────────────

const OWNER = "bench-owner";
const NAME = "bench-repo";
const OPEN_PR_NUMBERS = Array.from({ length: 15 }, (_, index) => 2600 + index);
const PR_UPDATED_AT = "2026-11-28T12:00:00Z";

// GitHub's own answer time. With it, overlapping reads queue behind the
// process-wide 6-slot gate the way they do against the real API.
const LATENCY_MS = Number(flag("--latency-ms") ?? 150);
const fakeState = { rateLimited: false };
const unknownPaths = new Map<string, number>();
const sentByCredential = new Map<string, number>();

function pull(number: number) {
  return {
    id: number, node_id: `PR_${number}`, number, state: "open", draft: false, merged: false, merged_at: null,
    title: `Bench PR ${number}`, body: "A bench PR.", html_url: `https://github.com/${OWNER}/${NAME}/pull/${number}`,
    user: { login: "octocat", type: "User", avatar_url: "" }, labels: [], assignees: [], requested_reviewers: [], requested_teams: [],
    created_at: "2026-11-20T00:00:00Z", updated_at: PR_UPDATED_AT, comments: 2, review_comments: 1, commits: 3,
    additions: 40, deletions: 10, changed_files: 4, mergeable: true, mergeable_state: "clean", rebaseable: true,
    head: { ref: `feature/${number}`, sha: `head${number}`, repo: { name: NAME, owner: { login: OWNER } }, user: { login: OWNER } },
    base: { ref: "main", sha: `base${number}`, repo: { name: NAME, owner: { login: OWNER }, default_branch: "main" } },
  };
}

function answerRest(pathname: string, search: URLSearchParams): { status: number; body: unknown } | null {
  const prefix = `/repos/${OWNER}/${NAME}`;
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  let match: RegExpExecArray | null;
  if (rest === "") return { status: 200, body: { name: NAME, owner: { login: OWNER }, default_branch: "main", private: false, permissions: { admin: false, push: true, pull: true } } };
  if ((match = /^\/pulls\/(\d+)$/.exec(rest))) return { status: 200, body: pull(Number(match[1])) };
  if ((match = /^\/pulls\/(\d+)\/files$/.exec(rest))) {
    return { status: 200, body: Array.from({ length: 4 }, (_, i) => ({ filename: `src/file${i}.ts`, status: "modified", additions: 10, deletions: 2, patch: "@@ -1 +1 @@\n-a\n+b" })) };
  }
  if ((match = /^\/pulls\/(\d+)\/commits$/.exec(rest))) {
    const n = Number(match[1]);
    return { status: 200, body: Array.from({ length: 3 }, (_, i) => ({ sha: `c${n}${i}`, commit: { message: `commit ${i}`, author: { name: "Octo", email: "octo@example.com", date: "2026-11-21T00:00:00Z" } }, author: { login: "octocat", avatar_url: "" } })) };
  }
  if (/^\/pulls\/(\d+)\/reviews$/.test(rest)) return { status: 200, body: [{ id: 1, user: { login: "reviewer" }, state: "COMMENTED", submitted_at: "2026-11-22T00:00:00Z", body: "" }] };
  if (/^\/pulls\/(\d+)\/comments$/.test(rest)) return { status: 200, body: [] };
  if (/^\/pulls\/(\d+)\/requested_reviewers$/.test(rest)) return { status: 200, body: { users: [], teams: [] } };
  if (/^\/issues\/(\d+)\/comments$/.test(rest)) return { status: 200, body: [{ id: 11, user: { login: "octocat" }, body: "hi", created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z", html_url: "" }] };
  if (/^\/issues\/(\d+)\/(timeline|events)$/.test(rest)) return { status: 200, body: [] };
  if (/^\/issues\/(\d+)$/.test(rest)) return { status: 200, body: { number: 1, labels: [], assignees: [] } };
  if (/^\/commits\/[^/]+\/check-runs$/.test(rest)) return { status: 200, body: { total_count: 2, check_runs: [{ id: 1, name: "ci", status: "completed", conclusion: "success", started_at: "2026-11-22T00:00:00Z", completed_at: "2026-11-22T00:05:00Z", app: { slug: "github-actions" } }, { id: 2, name: "lint", status: "completed", conclusion: "success", app: { slug: "github-actions" } }] } };
  if (/^\/commits\/[^/]+\/status$/.test(rest)) return { status: 200, body: { state: "success", statuses: [] } };
  if (/^\/compare\//.test(rest)) return { status: 200, body: { status: "ahead", ahead_by: 3, behind_by: 0, total_commits: 3 } };
  if (rest === "/actions/runs") {
    const sha = search.get("head_sha") ?? "";
    return { status: 200, body: { total_count: 2, workflow_runs: [1, 2].map((i) => ({ id: Number(`${i}${sha.replace(/\D/g, "") || 0}`), name: `workflow ${i}`, status: "completed", conclusion: "success", run_attempt: 1, head_sha: sha, html_url: "", created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:05:00Z", path: `.github/workflows/w${i}.yml`, event: "pull_request" })) } };
  }
  if (/^\/actions\/runs\/\d+(\/attempts\/\d+)?\/jobs$/.test(rest)) return { status: 200, body: { total_count: 1, jobs: [{ id: 5, name: "build", status: "completed", conclusion: "success", started_at: "2026-11-22T00:00:00Z", completed_at: "2026-11-22T00:04:00Z", steps: [] }] } };
  if (/^\/branches\/[^/]+\/protection/.test(rest)) return { status: 404, body: { message: "Branch not protected" } };
  if (/^\/rules\/branches\//.test(rest)) return { status: 200, body: [] };
  return null;
}

function answerGraphql(query: string): unknown {
  const pullRequest = {
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", reviewDecision: null, headRefOid: "head", autoMergeRequest: null,
    isDraft: false, state: "OPEN", viewerCanUpdate: true,
    latestOpinionatedReviews: { nodes: [] }, reviews: { nodes: [] }, commits: { nodes: [] },
    timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  };
  void query;
  return { data: { repository: { pullRequest, viewerPermission: "WRITE", autoMergeAllowed: false } } };
}

const etagOf = (text: string) => `"${createHash("sha1").update(text).digest("hex").slice(0, 16)}"`;
let resetAtSec = Math.floor(Date.now() / 1000) + 3600;

async function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== "api.github.com") {
    throw new Error(`pr-github-requests bench: refused a real request to ${url.href}`);
  }
  const headers = new Headers(init.headers as HeadersInit | undefined);
  if (LATENCY_MS > 0) await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
  const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  sentByCredential.set(token, (sentByCredential.get(token) ?? 0) + 1);
  const rateHeaders = { "x-ratelimit-limit": "5000", "x-ratelimit-resource": url.pathname === "/graphql" ? "graphql" : "core", "x-ratelimit-reset": String(resetAtSec) };
  if (fakeState.rateLimited) {
    return new Response(JSON.stringify({ message: "API rate limit exceeded for user ID 1." }), {
      status: 403,
      headers: { "content-type": "application/json", ...rateHeaders, "x-ratelimit-remaining": "0" },
    });
  }
  let answer: { status: number; body: unknown } | null;
  if (url.pathname === "/graphql") {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    answer = { status: 200, body: answerGraphql(String(body.query ?? "")) };
  } else if (url.pathname === "/user") {
    answer = { status: 200, body: { login: "octocat", id: 1 } };
  } else {
    answer = answerRest(url.pathname, url.searchParams);
  }
  if (!answer) {
    unknownPaths.set(url.pathname.replace(/\d{3,}/g, "N"), (unknownPaths.get(url.pathname.replace(/\d{3,}/g, "N")) ?? 0) + 1);
    answer = { status: 404, body: { message: "Not Found" } };
  }
  const text = JSON.stringify(answer.body);
  const etag = etagOf(text);
  const common = { ...rateHeaders, "x-ratelimit-remaining": "4000", etag };
  if (answer.status === 200 && (init.method ?? "GET") === "GET" && headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: common });
  }
  return new Response(text, { status: answer.status, headers: { "content-type": "application/json", ...common } });
}
globalThis.fetch = fakeFetch as typeof fetch;

// ── The real services ────────────────────────────────────────────────────────

const { createGithubService } = await import("../../../apps/desktop/src/main/services/github/githubService");
const { createPrService } = await import("../../../apps/desktop/src/main/services/prs/prService");
const accounting = await import("../../../apps/desktop/src/main/services/github/githubRequestAccounting");
const { clearGithubCredentialHealth } = await import("../../../apps/desktop/src/main/services/github/githubCredentialHealth");

class MemoryStore {
  values = new Map<string, string>([["github.token.v1", "fake-pat-token"]]);
  async get(key: string) { return this.getSync(key); }
  async set(key: string, value: string) { this.setSync(key, value); }
  async delete(key: string) { this.deleteSync(key); }
  getSync(key: string) { return this.values.get(key) ?? null; }
  setSync(key: string, value: string) { this.values.set(key, value); }
  deleteSync(key: string) { this.values.delete(key); }
  updateKeySync(key: string, mutate: (current: string | null) => string | null | undefined) {
    const next = mutate(this.values.get(key) ?? null);
    if (next === undefined) return;
    if (next === null) this.values.delete(key); else this.values.set(key, next);
  }
  credentialStoreIdentity() { return "pr-github-requests-bench"; }
}

const quiet = { debug() {}, info() {}, warn() {}, error() {}, flushSync() {} } as never;
const projectRoot = path.join(home, "project");
fs.mkdirSync(projectRoot, { recursive: true });

/** A brain: a fresh PR service over a fresh GitHub service (fresh ETag and read caches). */
function startBrain() {
  const githubService = createGithubService({
    logger: quiet,
    projectRoot,
    appDataDir: path.join(home, "appdata"),
    credentialStore: new MemoryStore() as never,
    ghAuthTokenProvider: () => ({ token: "fake-gh-token", ghCliPath: "gh", ghAuthError: null }),
  });
  const db = {
    get: () => null, all: () => [], run: () => {}, getJson: () => null, setJson: () => {},
    sync: { getSiteId: () => "bench", getDbVersion: () => 0, exportChangesSince: () => [], applyChanges: () => {}, discardUnpublishedChangesForTables: () => {} },
    flushNow: () => {}, close: () => {},
  };
  const prService = createPrService({
    db: db as never,
    logger: quiet,
    projectId: "bench-project",
    projectRoot,
    laneService: { list: async () => [], getLaneBaseAndBranch: () => null, getCompareBase: () => "main", updateBranchRef: () => {}, delete: async () => {} } as never,
    operationService: { start: () => ({ operationId: "op" }), finish: () => {} } as never,
    githubService: githubService as never,
    projectConfigService: { get: () => ({ effective: { ai: {} } }) } as never,
    openExternal: async () => {},
  });
  return prService;
}

type PrService = ReturnType<typeof startBrain>;
const coords = (number: number) => ({ repoOwner: OWNER, repoName: NAME, githubPrNumber: number });

/** What one detail-pane load asks the brain for (PrDetailPane.tsx loadDetail + refreshReviewThreads). */
function openDetail(service: PrService, number: number): Promise<unknown> {
  const c = coords(number);
  return Promise.allSettled([
    service.getDetailByGithub(c),
    service.getFilesByGithub(c),
    service.getCommitsByGithub(c),
    service.getActionRunsByGithub(c),
    service.getStatusByGithub(c),
    service.getReviewThreadsByGithub(c),
  ]);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Count = { total: number; counted: number; notModified: number; refused: number; byBucket: Record<string, number>; ms: number };

/** Runs `work` and returns what GitHub saw during it, via the brain's own accounting. */
async function measure(work: () => Promise<unknown>): Promise<Count> {
  let summary: { buckets?: Array<{ component: string; tokenSource: string; outcome: string; count: number }> } = {};
  const capture = { ...(quiet as object), info: (_event: string, meta: typeof summary) => { summary = meta; } } as never;
  accounting.configureGithubRequestAccounting(() => capture);
  accounting.emitGithubRequestUsageSummary("manual"); // drop what came before
  summary = {};
  const started = performance.now();
  await work();
  const ms = performance.now() - started;
  accounting.emitGithubRequestUsageSummary("manual");
  const count: Count = { total: 0, counted: 0, notModified: 0, refused: 0, byBucket: {}, ms: Math.round(ms) };
  for (const bucket of summary.buckets ?? []) {
    count.total += bucket.count;
    if (bucket.outcome === "304") count.notModified += bucket.count;
    else if (bucket.outcome === "4xx_rate_limit") count.refused += bucket.count;
    else count.counted += bucket.count;
    const key = `${bucket.component}/${bucket.tokenSource}/${bucket.outcome}`;
    count.byBucket[key] = (count.byBucket[key] ?? 0) + bucket.count;
  }
  return count;
}

const results: Record<string, Count> = {};
const notes: string[] = [];
const openMs: number[] = [];
const wanted = new Set((flag("--scenario") ?? "a,b,c,d,e").split(","));
const PR = OPEN_PR_NUMBERS[0]!;

if (wanted.has("a")) {
  clearGithubCredentialHealth();
  const brain = startBrain();
  results["a: one PR detail open, cold"] = await measure(() => openDetail(brain, PR));
}

if (wanted.has("b")) {
  clearGithubCredentialHealth();
  const brain = startBrain();
  results["b: same PR, 190 opens in 10 s"] = await measure(async () => {
    const loads: Promise<unknown>[] = [];
    for (let i = 0; i < 190; i += 1) {
      const sent = performance.now();
      loads.push(openDetail(brain, PR).then(() => openMs.push(performance.now() - sent)));
      await sleep(10_000 / 190);
    }
    await Promise.all(loads);
  });
  const sorted = [...openMs].sort((x, y) => x - y);
  notes.push(`b: per-open answer time p50 ${Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0)} ms, max ${Math.round(sorted.at(-1) ?? 0)} ms; ${sorted.filter((ms) => ms >= 30_000).length} of 190 would miss the desktop's 30 s deadline`);
}

if (wanted.has("c")) {
  clearGithubCredentialHealth();
  const brain = startBrain();
  const all = () => Promise.all(OPEN_PR_NUMBERS.map((n) => openDetail(brain, n)));
  results["c1: 15 PRs, once each, cold"] = await measure(all);
  await sleep(1_000);
  results["c2: 15 PRs again, 1 s later"] = await measure(all);
  await sleep(6_000);
  results["c3: 15 PRs again, 7 s later"] = await measure(all);
}

if (wanted.has("d")) {
  clearGithubCredentialHealth();
  const brain = startBrain();
  fakeState.rateLimited = true;
  sentByCredential.clear();
  results["d1: rate limited, one open"] = await measure(() => openDetail(brain, PR + 1));
  // A fresh brain again, so the burst starts before any refusal has armed a cooldown.
  clearGithubCredentialHealth();
  const burstBrain = startBrain();
  results["d2: rate limited, 20 opens in 1 s (fresh)"] = await measure(async () => {
    const loads: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i += 1) {
      loads.push(openDetail(burstBrain, PR + 2 + (i % 3)));
      await sleep(50);
    }
    await Promise.all(loads);
  });
  fakeState.rateLimited = false;
}

if (wanted.has("e")) {
  clearGithubCredentialHealth();
  const warm = startBrain();
  await measure(() => openDetail(warm, PR));
  await sleep(6_000);
  results["e0: same brain, open again 6 s later (warm)"] = await measure(() => openDetail(warm, PR));
  clearGithubCredentialHealth(); // a new process starts with no credential health either
  const restarted = startBrain();
  results["e1: after a brain restart, one open"] = await measure(() => openDetail(restarted, PR));
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ latencyMs: LATENCY_MS, results, notes, unknownPaths: Object.fromEntries(unknownPaths) }, null, 2));
} else {
  console.log(`fake GitHub latency ${LATENCY_MS} ms; 6 requests in flight per process (githubRequestGate.ts)`);
  for (const note of notes) console.log(note);
  for (const [name, r] of Object.entries(results)) {
    console.log(`${name.padEnd(46)} total ${String(r.total).padStart(5)}  counted ${String(r.counted).padStart(5)}  304 ${String(r.notModified).padStart(5)}  refused ${String(r.refused).padStart(4)}  ${r.ms} ms`);
    const buckets = Object.entries(r.byBucket).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}=${v}`).join("  ");
    console.log(`  ${buckets}`);
  }
  if (unknownPaths.size) console.log("fake GitHub 404ed:", JSON.stringify(Object.fromEntries(unknownPaths)));
}
fs.rmSync(home, { recursive: true, force: true });
process.exit(0);
