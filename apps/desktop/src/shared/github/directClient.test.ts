import { describe, expect, it } from "vitest";
import { buildGithubDirectRequest, classifyGithubDirectResponse, createGithubDirectClient, diagnoseRepositoriesAccess, diagnoseRepositoryAccess } from "./directClient";

// The request builder is the fence that keeps the account's GitHub token on
// the allowed reads, and the classifier is the L12 contract the web, the
// desktop and the iPhone port all show. Both are pure.

const headers = (values: Record<string, string> = {}) => new Headers(values);
const NOW = 1_800_000_000_000;

describe("buildGithubDirectRequest", () => {
  it.each([
    ["listPulls", { op: "listPulls", params: { owner: "dorg", name: "widgets" } }, ["/repos/dorg/widgets/pulls"]],
    ["listIssues closed", { op: "listIssues", params: { owner: "dorg", name: "w.x_y-z", state: "closed" } }, ["/repos/dorg/w.x_y-z/issues"]],
    ["getPull", { op: "getPull", params: { owner: "dorg", name: "widgets", number: 7 } }, ["/repos/dorg/widgets/pulls/7"]],
    ["getIssue", { op: "getIssue", params: { owner: "dorg", name: "widgets", number: 12 } }, ["/repos/dorg/widgets/issues/12"]],
    ["listIssueComments", { op: "listIssueComments", params: { owner: "dorg", name: "widgets", number: 12 } }, ["/repos/dorg/widgets/issues/12/comments"]],
    ["listComments", { op: "listComments", params: { owner: "dorg", name: "widgets", number: 7 } }, ["/repos/dorg/widgets/issues/7/comments", "/repos/dorg/widgets/pulls/7/comments"]],
    ["listChecks", { op: "listChecks", params: { owner: "dorg", name: "widgets", sha: "ABCDEF1" } }, ["/repos/dorg/widgets/commits/abcdef1/check-runs", "/repos/dorg/widgets/commits/abcdef1/status"]],
    ["listRepositories", { op: "listRepositories" }, ["/user/repos"]],
  ])("builds %s", (_label, request, paths) => {
    const built = buildGithubDirectRequest(request);
    expect(built.ok && built.steps.map((step) => step.path)).toEqual(paths);
  });

  it.each([
    ["an unknown op", { op: "deleteRepo", params: { owner: "dorg", name: "widgets" } }],
    ["a path in the owner", { op: "listPulls", params: { owner: "../orgs", name: "widgets" } }],
    ["a slash in the name", { op: "listPulls", params: { owner: "dorg", name: "a/b" } }],
    ["a dot-dot name", { op: "listPulls", params: { owner: "dorg", name: ".." } }],
    ["an owner that starts with a dash", { op: "listPulls", params: { owner: "-dorg", name: "widgets" } }],
    ["a number that is not whole", { op: "getPull", params: { owner: "dorg", name: "widgets", number: 1.5 } }],
    ["a number as text", { op: "getPull", params: { owner: "dorg", name: "widgets", number: "7" } }],
    ["an issue number with a path", { op: "getIssue", params: { owner: "dorg", name: "widgets", number: "12/../../x" } }],
    ["no issue number", { op: "listIssueComments", params: { owner: "dorg", name: "widgets" } }],
    ["a branch name for a SHA", { op: "listChecks", params: { owner: "dorg", name: "widgets", sha: "main" } }],
    ["an unknown list state", { op: "listPulls", params: { owner: "dorg", name: "widgets", state: "merged" } }],
    ["no op", { params: {} }],
  ])("refuses %s", (_label, request) => {
    const built = buildGithubDirectRequest(request);
    expect(built.ok ? null : built.error.kind).toBe("invalid_request");
  });

  it("caps the page count at 10", () => {
    const built = buildGithubDirectRequest({ op: "listPulls", params: { owner: "dorg", name: "widgets", maxPages: 500 } });
    expect(built.ok && built.steps[0]!.maxPages).toBe(10);
  });
});

describe("classifyGithubDirectResponse", () => {
  it.each([
    ["200", 200, {}, null, null],
    ["304", 304, {}, null, null],
    ["401", 401, {}, null, "sign_in_expired"],
    ["403 with no requests left", 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800003600" }, { message: "API rate limit exceeded" }, "rate_limited"],
    ["403 with retry-after", 403, { "retry-after": "30" }, { message: "You have exceeded a secondary rate limit." }, "rate_limited"],
    ["429", 429, {}, null, "rate_limited"],
    ["403 with SSO", 403, { "x-github-sso": "required; url=https://github.com/orgs/o/sso" }, { message: "Resource protected by organization SAML enforcement." }, "repo_not_reachable"],
    ["403 not accessible by integration", 403, {}, { message: "Resource not accessible by integration" }, "rights_not_accepted"],
    ["403 other", 403, {}, { message: "Must have admin rights" }, "forbidden"],
    ["404", 404, {}, { message: "Not Found" }, "not_found"],
    ["422", 422, {}, null, "invalid_request"],
    ["502", 502, {}, null, "github_unavailable"],
  ])("%s", (_label, status, headerValues, body, kind) => {
    const error = classifyGithubDirectResponse({ status, headers: headers(headerValues), body, now: NOW });
    expect(error?.kind ?? null).toBe(kind);
  });

  it("dates a rate limit by the reset header, and a secondary limit by retry-after", () => {
    const primary = classifyGithubDirectResponse({ status: 403, headers: headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800003600" }), body: null, now: NOW });
    const secondary = classifyGithubDirectResponse({ status: 403, headers: headers({ "retry-after": "30" }), body: null, now: NOW });
    expect([primary?.retryAt, primary?.secondary, secondary?.retryAt, secondary?.secondary]).toEqual([1_800_003_600_000, false, NOW + 30_000, true]);
  });
});

describe("diagnoseRepositoryAccess", () => {
  const repo = { owner: "dorg", name: "widgets" };
  // The body of `GET /user/installations`.
  const install = (permissions: Record<string, string>) => ({
    installations: [{ id: 5, account: { login: "dorg", type: "Organization" }, permissions: { metadata: "read", ...permissions } }],
  });
  const none = { installations: [] };
  const full = { contents: "write", pull_requests: "write", issues: "write" };
  it.each([
    ["no installation, repository hidden", none, { status: 404, private: null, sso: false }, "app_not_installed"],
    ["no installation, public repository", none, { status: 200, private: false, sso: false }, "read_only"],
    ["installed, repository hidden", install(full), { status: 404, private: null, sso: false }, "repo_not_reachable"],
    ["installed with old rights, repository hidden", install({ contents: "read" }), { status: 404, private: null, sso: false }, "repo_not_reachable"],
    ["installed with old rights, repository reachable", install({ contents: "read" }), { status: 200, private: true, sso: false }, "rights_not_accepted"],
    ["installed, repository reachable", install(full), { status: 200, private: true, sso: false }, "ok"],
  ])("%s", (_label, installations, repoAnswer, state) => {
    expect(diagnoseRepositoryAccess({ repo, installations, repoAnswer }).state).toBe(state);
  });
});

describe("createGithubDirectClient across an ADE account switch", () => {
  // One account's private GitHub data must never answer a read after the
  // person switched to another account, and the new account's token must
  // never be used for the old account's read.
  it.each([
    ["GitHub answers after the switch", 200],
    ["the 401 retry would use the new account's token", 401],
  ])("drops the read when %s", async (_label, firstStatus) => {
    let account = "user-a";
    const tokensUsed: string[] = [];
    const client = createGithubDirectClient({
      credential: {
        getToken: async () => ({ ok: true, token: `tok-${account}` }),
        onRejected: async () => `tok-${account}`,
        scopeKey: () => account,
      },
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        tokensUsed.push(String(new Headers(init?.headers).get("authorization")));
        account = "user-b";
        return new Response(JSON.stringify(firstStatus === 200 ? [{ number: 1, title: "private" }] : { message: "Bad credentials" }), {
          status: firstStatus,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
      now: () => NOW,
    });
    const result = await client.request({ op: "listPulls", params: { owner: "dorg", name: "widgets" } });
    expect(result.ok).toBe(false);
    expect(tokensUsed.every((value) => !value.includes("tok-user-b"))).toBe(true);
  });
});

describe("diagnoseRepositoriesAccess and diagnoseRepositories", () => {
  const full = { metadata: "read", contents: "write", pull_requests: "write", issues: "write" };

  it("classifies all 5 GitHub-detectable causes, leaves clean repos out, and marks truncated selected lists incomplete", () => {
    const installations = {
      installations: [
        { id: 10, account: { login: "clean-org", type: "Organization" }, repository_selection: "all", permissions: full, suspended_at: null },
        { id: 11, account: { login: "sel-org", type: "Organization" }, repository_selection: "selected", permissions: full, suspended_at: null },
        { id: 12, account: { login: "ro-user", type: "User" }, repository_selection: "all", permissions: { metadata: "read", contents: "read", pull_requests: "read" }, suspended_at: null },
        { id: 13, account: { login: "pending-org", type: "Organization" }, repository_selection: "all", permissions: { metadata: "read", contents: "read" }, suspended_at: null },
        { id: 14, account: { login: "paused-org", type: "Organization" }, repository_selection: "all", permissions: full, suspended_at: "2026-12-01T00:00:00Z" },
      ],
    };
    const selected = new Map<number, { fullNames: Set<string>; truncated: boolean }>([
      [11, { fullNames: new Set(["sel-org/included-repo"]), truncated: false }],
    ]);

    const result = diagnoseRepositoriesAccess({
      repos: [
        { owner: "clean-org", name: "good" },
        { owner: "sel-org", name: "included-repo" },
        { owner: "missing-org", name: "no-app" },
        { owner: "sel-org", name: "excluded-public-or-private" },
        { owner: "ro-user", name: "read-only-repo" },
        { owner: "pending-org", name: "needs-approval" },
        { owner: "paused-org", name: "suspended-repo" },
      ],
      installations,
      selectedReposByInstallation: selected,
    });

    expect(result.checkedCount).toBe(7);
    expect(result.incomplete).toBe(false);
    expect(result.issues.map((issue) => [issue.fullName, issue.cause])).toEqual([
      ["missing-org/no-app", "app_not_installed"],
      ["sel-org/excluded-public-or-private", "repo_not_selected"],
      ["ro-user/read-only-repo", "missing_permissions"],
      ["pending-org/needs-approval", "org_approval_pending"],
      ["paused-org/suspended-repo", "installation_suspended"],
    ]);
    expect(result.issues[0]?.fixUrl).toContain("github.com/apps/");
    expect(result.issues[1]?.fixUrl).toBe("https://github.com/organizations/sel-org/settings/installations/11");
    expect(result.issues[2]?.fixUrl).toBe("https://github.com/settings/installations/12");

    // Truncated selected-repo list never falsely reports excluded when the repo might be on a later page.
    const truncated = diagnoseRepositoriesAccess({
      repos: [{ owner: "sel-org", name: "maybe-on-page-6" }],
      installations,
      selectedReposByInstallation: new Map([[11, { fullNames: new Set(), truncated: true }]]),
    });
    expect(truncated.issues).toEqual([]);
    expect(truncated.incomplete).toBe(true);

    // Truncated /user/installations list marks incomplete instead of falsely reporting app_not_installed.
    const truncatedInst = diagnoseRepositoriesAccess({
      repos: [{ owner: "later-org", name: "repo" }],
      installations,
      selectedReposByInstallation: new Map(),
      installationsTruncated: true,
    });
    expect(truncatedInst.issues).toEqual([]);
    expect(truncatedInst.incomplete).toBe(true);

    // Passing >500 unique repos sets reposTruncated so incomplete is surfaced honestly.
    const overCap = buildGithubDirectRequest({
      op: "diagnoseRepositories",
      params: { repos: Array.from({ length: 505 }, (_, i) => ({ owner: "org", name: `repo-${i}` })) },
    });
    expect(overCap.ok).toBe(true);
    if (overCap.ok) {
      expect(overCap.repos).toHaveLength(500);
      expect(overCap.reposTruncated).toBe(true);
    }
  });

  it("diagnoseRepositories fetches /user/installations once, checks selected installations once, caches within TTL, and surfaces rate-limit failures", async () => {
    const requestedUrls: string[] = [];
    let rateLimited = false;
    const client = createGithubDirectClient({
      credential: {
        getToken: async () => ({ ok: true, token: "ghu_test" }),
        onRejected: async () => null,
        scopeKey: () => "user-1",
      },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (rateLimited) {
          return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
            status: 403,
            headers: { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(NOW / 1000) + 600) },
          });
        }
        if (url.includes("/user/installations/21/repositories")) {
          return new Response(JSON.stringify({ repositories: [{ full_name: "sel-org/in-list" }] }), {
            status: 200,
            headers: { "content-type": "application/json", etag: "\"etag-repos\"" },
          });
        }
        return new Response(JSON.stringify({
          installations: [
            { id: 21, account: { login: "sel-org", type: "Organization" }, repository_selection: "selected", permissions: full },
          ],
        }), {
          status: 200,
          headers: { "content-type": "application/json", etag: "\"etag-inst\"" },
        });
      }) as typeof fetch,
      now: () => NOW,
    });

    const repos = [
      { owner: "sel-org", name: "in-list" },
      { owner: "sel-org", name: "excluded" },
    ];
    const first = await client.request({ op: "diagnoseRepositories", params: { repos } });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.data.issues.map((i) => [i.fullName, i.cause])).toEqual([["sel-org/excluded", "repo_not_selected"]]);
    }
    expect(requestedUrls).toHaveLength(2);

    // Second call within TTL hits memory cache with zero network requests.
    const second = await client.request({ op: "diagnoseRepositories", params: { repos } });
    expect(second.ok).toBe(true);
    expect(requestedUrls).toHaveLength(2);

    // Forced call during a rate limit returns ok:false (never an empty "all fine" list).
    rateLimited = true;
    const failed = await client.request({ op: "diagnoseRepositories", params: { repos } }, { force: true });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.kind).toBe("rate_limited");
  });
});
