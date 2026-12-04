import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFreshKvDb } from "../../../test/freshKvDb";

// ---------------------------------------------------------------------------
// vi.hoisted mock state
// ---------------------------------------------------------------------------
const mockGit = vi.hoisted(() => ({
  runGit: vi.fn(),
  runGitOrThrow: vi.fn(),
  runGitMergeTree: vi.fn(),
}));

const mockChildProcess = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

// ---------------------------------------------------------------------------
// vi.mock — external dependencies
// ---------------------------------------------------------------------------

vi.mock("../git/git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git")>()),
  runGit: (...args: unknown[]) => mockGit.runGit(...args),
  runGitOrThrow: (...args: unknown[]) => mockGit.runGitOrThrow(...args),
  runGitMergeTree: (...args: unknown[]) => mockGit.runGitMergeTree(...args),
}));

// The worktree check runs git in a real folder; these lanes have none.
vi.mock("../git/gitWorktreeRoot", () => ({ isGitWorktreeRoot: vi.fn(async () => true) }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (...args: unknown[]) => mockChildProcess.spawn(...args),
}));

vi.mock("../ai/utils", () => ({
  extractFirstJsonObject: vi.fn(() => null),
}));

vi.mock("../shared/remoteTrackingBranch", () => ({
  fetchRemoteTrackingBranch: vi.fn(),
}));

import { githubReadFailureBackoffMs } from "./githubReadBackoff";
import { GitHubRateLimitError } from "../github/githubRateLimit";
import { recordGithubCredentialSuccess, recordGithubOperationFailure } from "../github/githubCredentialHealth";
import { fetchRemoteTrackingBranch } from "../shared/remoteTrackingBranch";
import {
  createPrService,
  GITHUB_SNAPSHOT_TTL_MS as GITHUB_SNAPSHOT_TTL_MS_FOR_TEST,
} from "./prService";
import { parseSyntheticGithubPrId, syntheticGithubPrId } from "../../../shared/types/prs";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  } as any;
}

function makeMockDb() {
  return {
    get: vi.fn(() => null),
    all: vi.fn(() => []),
    run: vi.fn(),
    getJson: vi.fn(() => null),
    setJson: vi.fn(),
    sync: { getSiteId: vi.fn(), getDbVersion: vi.fn(), exportChangesSince: vi.fn(), applyChanges: vi.fn(), discardUnpublishedChangesForTables: vi.fn() },
    flushNow: vi.fn(),
    close: vi.fn(),
  } as any;
}

const LANE_ID = "lane-42";
const REPO = { owner: "test-owner", name: "test-repo" };

function makeFakeLane(overrides?: Partial<Record<string, unknown>>) {
  return {
    id: LANE_ID,
    name: "my-feature",
    laneType: "worktree",
    baseRef: "refs/heads/main",
    branchRef: "refs/heads/my-feature",
    worktreePath: "/tmp/lane-wt",
    parentLaneId: null,
    childCount: 0,
    stackDepth: 0,
    parentStatus: null,
    isEditProtected: false,
    status: { dirty: false },
    color: null,
    icon: null,
    tags: [],
    createdAt: "2026-01-01T00:00:00Z",
    archivedAt: null,
    ...overrides,
  };
}

function makePrRow(overrides?: Partial<Record<string, unknown>>) {
  return {
    id: "pr-row-1",
    lane_id: LANE_ID,
    project_id: "proj-1",
    repo_owner: REPO.owner,
    repo_name: REPO.name,
    github_pr_number: 90,
    github_url: "https://github.com/test-owner/test-repo/pull/90",
    github_node_id: "PR_node90",
    title: "Linked PR",
    state: "open",
    base_branch: "main",
    head_branch: "my-feature",
    checks_status: "none",
    review_status: "none",
    additions: 1,
    deletions: 1,
    merge_conflicts: null,
    behind_base_by: null,
    last_synced_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    merged_at: null,
    creation_strategy: "pr_target",
    ...overrides,
  };
}

function makeGithubProjectionRow(overrides?: Partial<Record<string, unknown>>) {
  return {
    project_id: "proj-1",
    repo_owner: REPO.owner,
    repo_name: REPO.name,
    github_pr_number: 404,
    github_node_id: "PR_node404",
    github_url: "https://github.com/test-owner/test-repo/pull/404",
    title: "External PR",
    state: "open",
    is_draft: 0,
    base_branch: "main",
    head_branch: "my-feature",
    head_repo_owner: REPO.owner,
    head_repo_name: REPO.name,
    head_sha: "head-sha-404",
    base_sha: "base-sha-404",
    author: "octocat",
    labels_json: "[]",
    is_bot: 0,
    comment_count: 0,
    created_at: "2026-01-03T00:00:00Z",
    updated_at: "2026-01-04T00:00:00Z",
    synced_at: "2026-01-04T00:01:00Z",
    last_event_name: "snapshot",
    last_delivery_id: null,
    ...overrides,
  };
}

function makeGitHubPull(overrides?: Partial<Record<string, unknown>>) {
  return {
    node_id: "PR_node_1",
    number: 1,
    html_url: "https://github.com/test-owner/test-repo/pull/1",
    title: "Cached PR",
    state: "open",
    draft: false,
    base: {
      ref: "main",
      repo: {
        owner: { login: REPO.owner },
        name: REPO.name,
      },
    },
    head: { ref: "feature/cached" },
    user: { login: "octocat", type: "User" },
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    labels: [],
    comments: 0,
    ...overrides,
  };
}

function makeUnmappedBranchPull(overrides?: Partial<Record<string, unknown>>) {
  return makeGitHubPull({
    node_id: "PR_node_unmapped",
    number: 404,
    html_url: "https://github.com/test-owner/test-repo/pull/404",
    title: "Unmapped branch PR",
    base: {
      ref: "main",
      repo: {
        owner: { login: REPO.owner },
        name: REPO.name,
      },
    },
    head: {
      ref: "feature/unmapped",
      sha: "head-sha-unmapped",
      user: { login: REPO.owner },
      repo: {
        owner: { login: REPO.owner },
        name: REPO.name,
      },
    },
    ...overrides,
  });
}

function makeGithubService(overrides?: Record<string, unknown>) {
  const getTokenOrThrow = (overrides?.getTokenOrThrow as (() => string) | undefined)
    ?? vi.fn(() => "ghp_mock");
  const apiRequestOverride = overrides?.apiRequest as
    | ((args: { path: string; [key: string]: unknown }) => unknown)
    | undefined;
  const stackApiRequestOverride = overrides?.stackApiRequest as
    | ((args: { path: string; [key: string]: unknown }) => unknown)
    | undefined;
  const {
    apiRequest: _apiRequest,
    stackApiRequest: _stackApiRequest,
    ...remainingOverrides
  } = overrides ?? {};
  return {
    getRepoOrThrow: vi.fn(async () => REPO),
    apiRequest: vi.fn(async (args: { path: string; [key: string]: unknown }) => {
      if (
        args.method === "GET"
        && args.path === `/repos/${REPO.owner}/${REPO.name}/stacks`
      ) {
        if (stackApiRequestOverride) return await stackApiRequestOverride(args);
        return { data: [], linkHeader: null };
      }
      return await apiRequestOverride?.(args);
    }),
    parseNextLink: vi.fn(() => null),
    createSecretGist: vi.fn(),
    getStatus: vi.fn(),
    setToken: vi.fn(),
    clearToken: vi.fn(),
    getTokenOrThrow,
    getTokenOrThrowAsync: vi.fn(async () => getTokenOrThrow()),
    getReadTokenOrThrowAsync: vi.fn(async () => getTokenOrThrow()),
    getGitTransportTokenOrThrowAsync: vi.fn(async () => getTokenOrThrow()),
    requestRawWithCredentialFallback: vi.fn(),
    ...remainingOverrides,
  } as any;
}

function makeGithubStatus(overrides?: Record<string, unknown>) {
  return {
    tokenStored: true,
    patTokenStored: true,
    tokenDecryptionFailed: false,
    storageScope: "app",
    authSource: "pat",
    writeAuthSource: "pat",
    tokenType: "classic",
    connected: true,
    repo: REPO,
    hasOrigin: true,
    userLogin: "octocat",
    scopes: ["repo", "workflow"],
    ghCliPath: null,
    ghAuthError: null,
    checkedAt: "2026-05-10T00:00:00.000Z",
    repoAccessOk: null,
    repoAccessError: null,
    ...overrides,
  };
}

function makeLaneService(lanes?: unknown[]) {
  return {
    list: vi.fn(async () => lanes ?? [makeFakeLane()]),
    getLaneBaseAndBranch: vi.fn(),
    getCompareBase: vi.fn(() => "main"),
    updateBranchRef: vi.fn(),
    delete: vi.fn(async () => undefined),
  } as any;
}

function makeOperationService() {
  return {
    start: vi.fn(() => ({ operationId: "op-1" })),
    finish: vi.fn(),
  } as any;
}

async function flushMicrotasks(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

function makeProjectConfigService() {
  return {
    get: vi.fn(() => ({ effective: { ai: {} } })),
  } as any;
}

interface BuildServiceOpts {
  githubService?: any;
  laneService?: any;
  db?: any;
  conflictService?: any;
  refreshDefaultBranchAfterMerge?: (baseBranch: string) => Promise<void>;
  projectConfigService?: any;
  onHotRefreshChanged?: () => void;
  operationService?: any;
  /**
   * What `git for-each-ref refs/remotes/` reports. Branch names mean "these are
   * pushed"; `"unavailable"` makes the probe fail. Default is an empty listing,
   * which the unpublished-branch skip reads as "cannot tell" and keeps every
   * targeted lane lookup — the behavior the rest of this file was written
   * against.
   */
  remoteTrackingRefs?: string[] | "unavailable";
  /**
   * The branch a lane's worktree reports from `git rev-parse
   * --symbolic-full-name HEAD`. Default: the branch ADE's lane record names.
   */
  checkedOutBranch?: string;
}

function buildService(opts: BuildServiceOpts = {}) {
  const db = opts.db ?? makeMockDb();
  const githubService = opts.githubService ?? makeGithubService();
  const laneService = opts.laneService ?? makeLaneService();
  const logger = makeLogger();

  mockGit.runGit.mockImplementation(async (args: unknown[], options?: { cwd?: string }) => {
    const command = Array.isArray(args) ? args[0] : null;
    if (command === "rev-parse" && args[1] === "--symbolic-full-name" && args[2] === "HEAD") {
      const lanes: Array<{ worktreePath?: string; branchRef?: string }> = await laneService.list();
      const recorded = lanes.find((lane) => lane.worktreePath === options?.cwd)?.branchRef ?? "";
      const branch = opts.checkedOutBranch ?? recorded.replace(/^refs\/heads\//, "");
      // Git prints `HEAD`, not a ref, for a detached or unborn HEAD.
      return { exitCode: 0, stdout: branch && branch !== "HEAD" ? `refs/heads/${branch}\n` : "HEAD\n", stderr: "" };
    }
    if (command === "rev-list") {
      return { exitCode: 0, stdout: "0\t1\n", stderr: "" };
    }
    if (command === "for-each-ref") {
      const refs = opts.remoteTrackingRefs ?? [];
      if (refs === "unavailable") {
        return { exitCode: 128, stdout: "", stderr: "not a git repository" };
      }
      return { exitCode: 0, stdout: refs.length ? `${refs.join("\n")}\n` : "", stderr: "" };
    }
    if (command === "fetch" || command === "push") {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (command === "ls-remote") {
      const branch = String(args[3] ?? "feature/unmapped");
      return { exitCode: 0, stdout: `head-sha-unmapped\trefs/heads/${branch}\n`, stderr: "" };
    }
    if (command === "rev-parse" && args[1] === "--verify" && String(args[2] ?? "").startsWith("refs/heads/")) {
      return { exitCode: 1, stdout: "", stderr: "" };
    }
    if (command === "rev-parse" && args[1] === "HEAD") {
      return { exitCode: 0, stdout: "head-sha-unmapped\n", stderr: "" };
    }
    // Make runGit succeed for upstream check (returns exitCode 0 → push path)
    return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
  });
  // Make push succeed
  mockGit.runGitOrThrow.mockResolvedValue(undefined);

  const service = createPrService({
    db,
    logger,
    projectId: "proj-1",
    projectRoot: "/tmp/test-project",
    laneService,
    operationService: opts.operationService ?? makeOperationService(),
    githubService,
    conflictService: opts.conflictService,
    projectConfigService: opts.projectConfigService ?? makeProjectConfigService(),
    refreshDefaultBranchAfterMerge: opts.refreshDefaultBranchAfterMerge,
    onHotRefreshChanged: opts.onHotRefreshChanged,
    openExternal: vi.fn(async () => {}),
  });

  return { service, db, githubService, laneService, logger };
}

function serviceWithPrBranchActions(service: ReturnType<typeof buildService>["service"]) {
  return service as typeof service & {
    preflightCreateLaneFromPrBranch: (args: { prUrlOrNumber: string; laneName?: string }) => Promise<any>;
    createLaneFromPrBranch: (args: { prUrlOrNumber: string; laneName?: string }) => Promise<any>;
  };
}

function preflightDisposition(preflight: any): string {
  if (typeof preflight?.status === "string") return preflight.status;
  if (typeof preflight?.state === "string") return preflight.state;
  if (typeof preflight?.ok === "boolean") return preflight.ok ? "ready" : "blocked";
  if (typeof preflight?.blocked === "boolean") return preflight.blocked ? "blocked" : "ready";
  return "";
}

function preflightConflicts(preflight: any): unknown[] {
  if (Array.isArray(preflight?.blockingConflicts)) return preflight.blockingConflicts;
  if (Array.isArray(preflight?.conflicts)) return preflight.conflicts;
  if (Array.isArray(preflight?.blockers)) return preflight.blockers;
  if (preflight?.blockingConflict) return [preflight.blockingConflict];
  return [];
}

function installPullRequestRowStore(db: ReturnType<typeof makeMockDb>, initialRows: any[] = []) {
  const rows = [...initialRows];

  // Lane-scoped and ownership lookups carry `detached_at is null`; identity lookups
  // (by row id) deliberately do not. Honouring that here keeps the store faithful to
  // the real queries — without it a detached row looks live to every lookup and the
  // detach behaviour cannot be exercised.
  const liveOnly = (text: string) => text.includes("detached_at is null");
  const matchesLiveness = (row: any, text: string) => !liveOnly(text) || !row.detached_at;

  db.get.mockImplementation((sql: string, params: unknown[] = []) => {
    const text = String(sql);
    if (!text.includes("from pull_requests")) return null;
    if (text.includes("where id = ?")) {
      return rows.find((row) => row.id === params[0] && row.project_id === params[1]) ?? null;
    }
    if (text.includes("lower(repo_owner)") && text.includes("github_pr_number")) {
      const [projectIdParam, owner, name, prNumber] = params;
      return rows.find((row) =>
        row.project_id === projectIdParam
        && String(row.repo_owner).toLowerCase() === String(owner).toLowerCase()
        && String(row.repo_name).toLowerCase() === String(name).toLowerCase()
        && Number(row.github_pr_number) === Number(prNumber)
        && matchesLiveness(row, text)
      ) ?? null;
    }
    if (text.includes("where lane_id = ?")) {
      return rows.find((row) =>
        row.lane_id === params[0] && row.project_id === params[1] && matchesLiveness(row, text)
      ) ?? null;
    }
    return null;
  });

  db.all.mockImplementation((sql: string, params: unknown[] = []) => {
    const text = String(sql);
    if (!text.includes("from pull_requests")) return [];
    if (text.includes("where lane_id = ?")) {
      return rows.filter((row) =>
        row.lane_id === params[0] && row.project_id === params[1] && matchesLiveness(row, text)
      );
    }
    if (text.includes("where project_id = ?")) {
      return rows.filter((row) => row.project_id === params[0] && matchesLiveness(row, text));
    }
    return rows;
  });

  db.run.mockImplementation((sql: string, params: unknown[] = []) => {
    const text = String(sql);
    // Matches ONLY the projection update in `applyProjectionToLinkedPrRows`
    // (its params end `… head_sha, id, project_id`). The substring used to be
    // the bare "update pull_requests", which also matched `upsertRow`'s much
    // longer UPDATE and then read two arbitrary columns as the id/project id —
    // silently finding no row instead of failing loudly.
    if (text.includes("update pull_requests") && text.includes("head_sha = coalesce(?, head_sha)")) {
      const prId = params[12];
      const projectIdParam = params[13];
      const row = rows.find((entry) => entry.id === prId && entry.project_id === projectIdParam);
      if (row) {
        row.repo_owner = params[0];
        row.repo_name = params[1];
        row.github_pr_number = params[2];
        row.github_url = params[3];
        row.github_node_id = params[4];
        row.title = params[5];
        row.state = params[6];
        row.base_branch = params[7] ?? row.base_branch;
        row.head_branch = params[8] ?? row.head_branch;
        row.last_synced_at = params[9];
        row.updated_at = params[10];
        row.head_sha = params[11] ?? row.head_sha ?? null;
      }
      return undefined;
    }
    if (text.includes("update pull_requests") && text.includes("deeplink_footer_opted_out = ?")) {
      const row = rows.find((entry) => entry.id === params[1] && entry.project_id === params[2]);
      if (row) row.deeplink_footer_opted_out = params[0];
      return undefined;
    }
    if (!text.includes("insert into pull_requests(")) return undefined;
    rows.push({
      id: params[0],
      project_id: params[1],
      lane_id: params[2],
      repo_owner: params[3],
      repo_name: params[4],
      github_pr_number: params[5],
      github_url: params[6],
      github_node_id: params[7],
      title: params[8],
      state: params[9],
      base_branch: params[10],
      head_branch: params[11],
      checks_status: params[12],
      review_status: params[13],
      additions: params[14],
      deletions: params[15],
      last_synced_at: params[16],
      created_at: params[17],
      updated_at: params[18],
      merged_at: params[19] ?? null,
      creation_strategy: params[20] ?? null,
      merge_conflicts: params[21] ?? null,
      behind_base_by: params[22] ?? null,
    });
    return undefined;
  });

  return rows;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const VISIBILITY_NOTHING_HIDDEN = {
  data: { data: { repository: { pullRequest: { reviewDecision: null, comments: { nodes: [] }, reviews: { nodes: [] } } } } },
};

describe("prService.getForLane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function buildGetForLaneService(
    laneOrLanes: ReturnType<typeof makeFakeLane> | ReturnType<typeof makeFakeLane>[],
    rows: Array<ReturnType<typeof makePrRow>>,
    projectionRows: Array<ReturnType<typeof makeGithubProjectionRow>> = [],
    stackRows: Array<Record<string, unknown>> = [],
    stackEntryRows: Array<Record<string, unknown>> = [],
  ) {
    const lanes = Array.isArray(laneOrLanes) ? laneOrLanes : [laneOrLanes];
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from lanes")) {
        const lane = lanes.find((candidate) => candidate.id === params[0]);
        if (!lane) return null;
        return {
          lane_type: lane.laneType,
          branch_ref: lane.branchRef,
          base_ref: lane.baseRef,
          archived_at: lane.archivedAt ?? null,
        };
      }
      return null;
    });
    db.all.mockImplementation((sql: string, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes("from github_pr_stack_entries")) {
        return stackEntryRows;
      }
      if (text.includes("from github_pr_stacks")) {
        return stackRows;
      }
      const prKey = (row: Record<string, unknown>) =>
        `${String(row.repo_owner).toLowerCase()}/${String(row.repo_name).toLowerCase()}#${Number(row.github_pr_number)}`;
      if (text.includes("from github_pr_projections")) {
        return projectionRows
          .filter((row) => row.project_id === params[0])
          .map((row) => ({ ...row, mapped_key: prKey(row) }));
      }
      if (text.includes("from pull_requests") && text.includes("as key")) {
        return rows
          .filter((row) => row.project_id === params[0] && (row as Record<string, unknown>).detached_at == null)
          .map((row) => ({ key: prKey(row) }));
      }
      if (text.includes("from pull_requests")) {
        if (text.includes("where lane_id = ?")) {
          return rows.filter((row) => row.lane_id === params[0] && row.project_id === params[1]);
        }
        if (text.includes("where project_id = ?")) {
          return rows.filter((row) => row.project_id === params[0]);
        }
        return rows;
      }
      return [];
    });
    return buildService({ db, laneService: makeLaneService(lanes) }).service;
  }

  it("selects and projects the persisted merge timestamp in list snapshots", () => {
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      if (!String(sql).includes("from pull_requests")) return [];
      expect(String(sql)).toContain("merged_at");
      return [makePrRow({
        state: "merged",
        merged_at: "2026-07-15T00:00:00Z",
      })];
    });
    const { service } = buildService({ db });

    expect(service.listAll()).toEqual([
      expect.objectContaining({
        state: "merged",
        mergedAt: "2026-07-15T00:00:00Z",
      }),
    ]);
  });

  it("hydrates explicit chat ownership edges onto every listed PR", () => {
    const db = makeMockDb();
    const row = makePrRow({ id: "pr-owned-by-chat", lane_id: LANE_ID });
    db.all.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from pull_request_chat_sessions")) {
        return [{ pr_id: row.id, session_id: "chat-1" }];
      }
      if (text.includes("from pull_requests")) return [row];
      return [];
    });

    const { service } = buildService({ db });

    expect(service.listAll()).toEqual([
      expect.objectContaining({
        id: row.id,
        chatSessionIds: ["chat-1"],
      }),
    ]);
  });

  it("includes native GitHub stack membership in lane and list summaries", async () => {
    const lane = makeFakeLane({ branchRef: "refs/heads/stack-ui" });
    const service = buildGetForLaneService(
      lane,
      [makePrRow({
        lane_id: lane.id,
        github_pr_number: 91,
        head_branch: "stack-ui",
      })],
      [],
      [{
        project_id: "proj-1",
        repo_owner: REPO.owner,
        repo_name: REPO.name,
        github_stack_number: 18,
        github_stack_id: "5018",
        github_node_id: "STACK_node18",
        base_branch: "main",
        is_open: 1,
        created_at: "2026-07-30T10:00:00Z",
        synced_at: "2026-07-30T10:01:00Z",
        last_error: null,
      }],
      [
        {
          project_id: "proj-1",
          repo_owner: REPO.owner,
          repo_name: REPO.name,
          github_stack_number: 18,
          github_pr_number: 90,
          position: 1,
          state: "open",
          is_draft: 0,
          merged_at: null,
          head_branch: "stack-core",
          head_sha: "sha-core",
        },
        {
          project_id: "proj-1",
          repo_owner: REPO.owner,
          repo_name: REPO.name,
          github_stack_number: 18,
          github_pr_number: 91,
          position: 2,
          state: "open",
          is_draft: 0,
          merged_at: null,
          head_branch: "stack-ui",
          head_sha: "sha-ui",
        },
      ],
    );

    const expectedStack = {
      id: "5018",
      number: 18,
      size: 2,
      position: 2,
      baseBranch: "main",
      // #91 merges together with the open #90 below it.
      openThroughHere: 2,
    };
    expect(service.getForLane(lane.id)?.stack).toEqual(expectedStack);
    expect(service.listAll()[0]?.stack).toEqual(expectedStack);
    await expect(service.listPrsByLane()).resolves.toEqual([
      expect.objectContaining({
        laneId: lane.id,
        number: 91,
        stack: expectedStack,
      }),
    ]);
  });

  it("does not surface a PR for primary when primary is on its base branch", () => {
    const lane = makeFakeLane({
      laneType: "primary",
      branchRef: "main",
      baseRef: "main",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "open",
        head_branch: "main",
      }),
    ]);

    expect(service.getForLane(lane.id)).toBeNull();
  });

  it("hands no history row to the bridge for a primary lane back on its base branch", () => {
    // The lane cannot be deleted, so the single-value bridge must not answer
    // with the newest previous-branch row either — that is what pinned an old
    // merged PR to `main` on lane links, Linear cards and proof owners.
    const lane = makeFakeLane({
      laneType: "primary",
      branchRef: "main",
      baseRef: "main",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "merged",
        head_branch: "fix/update-recovery",
      }),
    ]);

    expect(service.getForLane(lane.id)).toBeNull();

    // The same lane checked out on the PR's branch still answers with it.
    const working = buildGetForLaneService(
      makeFakeLane({ id: lane.id, laneType: "primary", branchRef: "fix/update-recovery", baseRef: "main" }),
      [makePrRow({ lane_id: lane.id, state: "merged", head_branch: "fix/update-recovery" })],
    );
    expect(working.getForLane(lane.id)?.githubPrNumber).toBe(90);
  });

  it("returns a stale PR row as lane history when the lane moved on", () => {
    const lane = makeFakeLane({
      branchRef: "refs/heads/current-feature",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "open",
        head_branch: "old-feature",
      }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: "pr-row-1",
      headBranch: "old-feature",
      state: "open",
    });
  });

  it("prefers the PR whose head matches the current lane branch", () => {
    const lane = makeFakeLane({
      branchRef: "refs/heads/current-feature",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        id: "stale-pr",
        lane_id: lane.id,
        github_pr_number: 91,
        head_branch: "old-feature",
        updated_at: "2026-01-03T00:00:00Z",
      }),
      makePrRow({
        id: "current-pr",
        lane_id: lane.id,
        github_pr_number: 92,
        head_branch: "current-feature",
        updated_at: "2026-01-02T00:00:00Z",
      }),
    ]);

    expect(service.getForLane(lane.id)?.githubPrNumber).toBe(92);
  });

  it("returns null for branch-less lanes so a stray PR row never claims an unbranched lane", () => {
    const lane = makeFakeLane({
      branchRef: null,
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        github_pr_number: 93,
        head_branch: "latest-active",
      }),
    ]);

    expect(service.getForLane(lane.id)).toBeNull();
  });

  it("surfaces a merged PR row when it still matches the current lane branch", () => {
    const lane = makeFakeLane({
      branchRef: "refs/heads/current-feature",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "merged",
        head_branch: "current-feature",
      }),
    ]);

    expect(service.getForLane(lane.id)?.state).toBe("merged");
  });

  it("returns terminal PR rows as lane history when the lane moved on", () => {
    const lane = makeFakeLane({
      branchRef: "refs/heads/current-feature",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "merged",
        head_branch: "old-feature",
      }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: "pr-row-1",
      headBranch: "old-feature",
      state: "merged",
    });
  });

  it("allows primary to show an active PR only when checked out to that PR head branch", () => {
    const lane = makeFakeLane({
      laneType: "primary",
      branchRef: "refs/heads/direct-work",
      baseRef: "refs/heads/main",
    });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        github_pr_number: 91,
        state: "draft",
        head_branch: "direct-work",
      }),
    ]);

    expect(service.getForLane(lane.id)?.githubPrNumber).toBe(91);
  });

  it("synthesizes a stable unmapped summary for a projection-only PR on the lane branch", () => {
    const lane = makeFakeLane({ branchRef: "refs/heads/external-feature" });
    const service = buildGetForLaneService(lane, [], [
      makeGithubProjectionRow({
        github_pr_number: 404,
        head_branch: "origin/external-feature",
      }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: "gh:test-owner/test-repo#404",
      unmapped: true,
      laneId: lane.id,
      projectId: "proj-1",
      repoOwner: "test-owner",
      repoName: "test-repo",
      githubPrNumber: 404,
      state: "open",
      headBranch: "origin/external-feature",
      checksStatus: "none",
      reviewStatus: "none",
    });
  });

  it("keeps a terminal mapped row over a stale non-terminal projection for the same PR", () => {
    const lane = makeFakeLane();
    const mapped = makePrRow({
      state: "merged",
      github_pr_number: 404,
      updated_at: "2026-01-05T00:00:00Z",
    });
    const service = buildGetForLaneService(lane, [mapped], [
      makeGithubProjectionRow({
        state: "open",
        github_pr_number: 404,
        updated_at: "2026-01-06T00:00:00Z",
      }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: mapped.id,
      state: "merged",
      githubPrNumber: 404,
    });
  });

  it("ranks active projection-only PRs ahead of terminal mapped PRs across the union", () => {
    const lane = makeFakeLane();
    const service = buildGetForLaneService(lane, [
      makePrRow({ state: "merged", github_pr_number: 90 }),
    ], [
      makeGithubProjectionRow({ state: "open", github_pr_number: 405 }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: "gh:test-owner/test-repo#405",
      unmapped: true,
      state: "open",
      githubPrNumber: 405,
    });
  });

  it("uses recency to rank mapped and projection-only PRs in the same state bucket", () => {
    const lane = makeFakeLane();
    const service = buildGetForLaneService(lane, [
      makePrRow({
        state: "open",
        github_pr_number: 406,
        updated_at: "2026-01-04T00:00:00Z",
      }),
    ], [
      makeGithubProjectionRow({
        state: "draft",
        is_draft: 1,
        github_pr_number: 407,
        updated_at: "2026-01-05T00:00:00Z",
      }),
    ]);

    expect(service.getForLane(lane.id)).toMatchObject({
      id: "gh:test-owner/test-repo#407",
      unmapped: true,
      state: "draft",
      githubPrNumber: 407,
    });
  });

  it("carries the canonical checks rollup onto every lane PR summary", async () => {
    // ADE-135: consumers (the lane rail) used to infer a
    // pass from `checksPassed === checksTotal`, which is producer-blind. They
    // read `checksStatus` now, so it has to survive the trip through
    // `listPrsByLane`. This fixture seeds no snapshot rows, so it pins the
    // no-checks path where the summary echoes the row's stored verdict; the
    // producer-aware COUNTING it delegates to is covered by the
    // `rollupPrChecks` suite in shared/prChecksRollup.test.ts.
    const lane = makeFakeLane({ id: "lane-bots", branchRef: "refs/heads/bots-feature" });
    const service = buildGetForLaneService(lane, [
      makePrRow({
        lane_id: lane.id,
        state: "open",
        github_pr_number: 988,
        head_branch: "bots-feature",
        checks_status: "not_run",
      }),
    ]);

    const rows = await service.listPrsByLane();
    const row = rows.find((entry) => entry.laneId === lane.id);

    expect(row, "lane PR summary must exist").toBeTruthy();
    expect(row!.checksStatus).toBe("not_run");
    expect(row!.checksPassed).toBe(0);
  });

  it("keeps listPrsByLane in parity with the branch-first per-lane resolver", async () => {
    const mappedLane = makeFakeLane({ id: "lane-mapped", branchRef: "refs/heads/mapped-feature" });
    const projectedLane = makeFakeLane({ id: "lane-projected", branchRef: "refs/heads/projected-feature" });
    const emptyLane = makeFakeLane({ id: "lane-empty", branchRef: "refs/heads/empty-feature" });
    const service = buildGetForLaneService(
      [mappedLane, projectedLane, emptyLane],
      [makePrRow({
        id: "mapped-pr",
        lane_id: mappedLane.id,
        github_pr_number: 501,
        state: "draft",
        head_branch: "mapped-feature",
      })],
      [makeGithubProjectionRow({
        github_pr_number: 502,
        state: "merged",
        head_branch: "projected-feature",
      })],
    );

    const perLane = [mappedLane, projectedLane, emptyLane]
      .map((lane) => service.getForLane(lane.id))
      .filter((pr): pr is NonNullable<typeof pr> => pr != null)
      .map((pr) => ({
        laneId: pr.laneId,
        number: pr.githubPrNumber,
        state: pr.state === "draft" ? "open" : pr.state,
        checksPassed: 0,
        checksTotal: 0,
        // ADE-135: the rollup rides along so consumers never infer a pass from
        // `checksPassed === checksTotal`. With no checks fetched it mirrors the
        // row's own status.
        checksStatus: pr.checksStatus,
        stack: pr.stack ?? null,
      }));

    await expect(service.listPrsByLane()).resolves.toEqual(perLane);
  });
});

describe("prService repository-scoped GraphQL mutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes the owning repository for every node-only review mutation", async () => {
    const row = makePrRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string; body?: unknown }) => {
        if (args.path !== "/graphql") throw new Error(`Unexpected GitHub API path: ${args.path}`);
        const query = String((args.body as { query?: unknown } | undefined)?.query ?? "");
        if (query.includes("query AdePullRequestReviewThreads")) {
          return {
            data: {
              data: {
                repository: {
                  pullRequest: {
                    reviewThreads: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [{
                        id: "thread-1",
                        isResolved: false,
                        isOutdated: false,
                        comments: { nodes: [] },
                      }],
                    },
                  },
                },
              },
            },
          };
        }
        if (query.includes("addPullRequestReviewThreadReply")) {
          return {
            data: {
              data: {
                addPullRequestReviewThreadReply: {
                  comment: { id: "comment-1", body: "reply", author: { login: "octocat" } },
                },
              },
            },
          };
        }
        if (query.includes("resolveReviewThread")) {
          return {
            data: {
              data: { resolveReviewThread: { thread: { id: "thread-1", isResolved: true } } },
            },
          };
        }
        if (query.includes("addReaction")) {
          return {
            data: { data: { addReaction: { reaction: { id: "reaction-1", content: "THUMBS_UP" } } } },
          };
        }
        throw new Error("Unexpected GraphQL operation");
      }),
    });
    const { service } = buildService({ db, githubService });
    const syntheticPrId = `gh:${REPO.owner}/${REPO.name}#${row.github_pr_number}`;

    await service.replyToReviewThread({ prId: syntheticPrId, threadId: "thread-1", body: "reply" });
    await service.resolveReviewThread({ prId: syntheticPrId, threadId: "thread-1" });
    await service.postReviewComment({ prId: row.id, threadId: "thread-1", body: "reply" });
    await service.setReviewThreadResolved({ prId: row.id, threadId: "thread-1", resolved: true });
    await service.reactToComment({ prId: row.id, commentId: "comment-1", content: "+1" });

    const mutationCalls = githubService.apiRequest.mock.calls
      .map(([args]: [{ body?: unknown }]) => args)
      .filter((args: { body?: unknown }) => /^\s*mutation\b/i.test(
        String((args.body as { query?: unknown } | undefined)?.query ?? ""),
      ));
    expect(mutationCalls).toHaveLength(5);
    for (const call of mutationCalls) {
      expect(call).toEqual(expect.objectContaining({
        capability: "write",
        repo: REPO,
      }));
    }
  });

  it("reads review threads fresh after a resolve dropped the quiet answer", async () => {
    const row = makePrRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    let threadReads = 0;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string; body?: unknown }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/${row.github_pr_number}`) {
          return {
            data: makeGitHubPull({
              number: row.github_pr_number,
              updated_at: "2026-01-02T00:00:00Z",
              head: { ref: "my-feature", sha: "head-sha" },
            }),
          };
        }
        if (args.path !== "/graphql") throw new Error(`Unexpected GitHub API path: ${args.path}`);
        const query = String((args.body as { query?: unknown } | undefined)?.query ?? "");
        if (query.includes("query AdePullRequestReviewThreads")) {
          threadReads += 1;
          return {
            data: {
              data: {
                repository: {
                  pullRequest: {
                    reviewThreads: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [{ id: "thread-1", isResolved: false, isOutdated: false, comments: { nodes: [] } }],
                    },
                  },
                },
              },
            },
          };
        }
        if (query.includes("mutation AdeResolveReviewThread")) {
          return {
            data: { data: { resolveReviewThread: { thread: { id: "thread-1", isResolved: true } } } },
          };
        }
        throw new Error("Unexpected GraphQL operation");
      }),
    });
    const { service } = buildService({ db, githubService });

    await service.getReviewThreads(row.id);
    await service.getReviewThreads(row.id);
    // The PR is quiet, so the second read reused the first answer.
    expect(threadReads).toBe(1);

    await service.resolveReviewThread({ prId: row.id, threadId: "thread-1" });
    const readsBeforeResolveRead = threadReads;
    await service.getReviewThreads(row.id);

    // Resolving may not bump the pull's updated_at, so the quiet fingerprint
    // alone would keep serving the unresolved thread from before the write.
    expect(threadReads).toBe(readsBeforeResolveRead + 1);
  });

  it("resolves REST comment database ids to GraphQL node ids before addReaction", async () => {
    const row = makePrRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/issues/comments/555") {
          return {
            data: {
              id: 555,
              node_id: "IC_kwDO123",
              issue_url: "https://api.github.com/repos/test-owner/test-repo/issues/90",
            },
          };
        }
        if (args.path !== "/graphql") throw new Error(`Unexpected GitHub API path: ${args.path}`);
        const query = String((args.body as { query?: unknown } | undefined)?.query ?? "");
        if (!query.includes("addReaction")) throw new Error("Unexpected GraphQL operation");
        expect((args.body as { variables?: { subjectId?: unknown } }).variables?.subjectId).toBe("IC_kwDO123");
        return {
          data: { data: { addReaction: { reaction: { id: "reaction-1", content: "THUMBS_UP" } } } },
        };
      }),
    });
    const { service } = buildService({ db, githubService });

    await service.reactToComment({ prId: row.id, commentId: "555", content: "+1" });
  });
});

describe("prService REST reaction hydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("replaces REST unknown rollups with write-viewer reaction groups", async () => {
    const row = makePrRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({ userLogin: "octocat" })),
      apiRequest: vi.fn(async (args: { path: string; capability?: string }) => {
        if (args.path === "/repos/test-owner/test-repo/issues/90/comments") {
          return {
            data: [{
              id: 555,
              node_id: "IC_kwDO123",
              user: { login: "other" },
              body: "hello",
              html_url: "https://github.com/test-owner/test-repo/pull/90#issuecomment-555",
              issue_url: "https://api.github.com/repos/test-owner/test-repo/issues/90",
              created_at: "2026-01-01T00:00:00Z",
              reactions: {
                "+1": 2,
                "-1": 0,
                laugh: 0,
                confused: 0,
                heart: 0,
                hooray: 0,
                rocket: 0,
                eyes: 0,
                total_count: 2,
              },
            }],
          };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/comments") {
          return { data: [] };
        }
        if (args.path === "/graphql") {
          expect(args.capability).toBe("write");
          return {
            data: {
              data: {
                nodes: [{
                  id: "IC_kwDO123",
                  reactionGroups: [{
                    content: "THUMBS_UP",
                    viewerHasReacted: true,
                    reactors: { totalCount: 2 },
                  }],
                }],
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const comments = await service.getComments(row.id);
    expect(comments[0]?.reactions).toEqual([{
      id: "group:+1",
      content: "+1",
      user: "octocat",
      count: 2,
    }]);
  });
});

describe("GitHub read failure backoff", () => {
  const START_MS = Date.parse("2026-01-01T00:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // One restore point for the whole block. A forgotten `finally` would leak a
  // stubbed Date.now into the 6,000 lines of tests that follow. Not
  // restoreAllMocks: on Vitest 0.34 that also wipes the vi.mock factories.
  afterEach(() => {
    vi.spyOn(Date, "now").mockRestore();
  });

  /**
   * Drives the service to the state every snapshot-backoff test starts from:
   * one good snapshot cached, the cache gone stale, and one failed
   * revalidation that armed the ladder.
   */
  async function withArmedSnapshotLadder(opts: BuildServiceOpts = {}) {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(START_MS);
    const githubService = opts.githubService ?? makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({ data: [makeGitHubPull({ title: "Cached PR" })] })
        .mockRejectedValue(new Error("GitHub API rate limit reached")),
    });
    const { service } = buildService({
      laneService: makeLaneService([]),
      ...opts,
      githubService,
    });

    await service.getGithubSnapshot();
    nowSpy.mockReturnValue(START_MS + GITHUB_SNAPSHOT_TTL_MS_FOR_TEST + 1);
    await service.getGithubSnapshot();
    await flushMicrotasks(30);

    return {
      service,
      githubService,
      nowSpy,
      callCount: () => githubService.apiRequest.mock.calls.length,
      /** Advance to just past the first rung of the armed ladder. */
      advancePastLadder: () => nowSpy.mockReturnValue(
        START_MS + GITHUB_SNAPSHOT_TTL_MS_FOR_TEST + 1
          + githubReadFailureBackoffMs(1, GITHUB_SNAPSHOT_TTL_MS_FOR_TEST) + 1,
      ),
    };
  }

  it("stops re-fetching a stale snapshot while GitHub keeps failing", async () => {
    const armed = await withArmedSnapshotLadder();
    const armedCallCount = armed.callCount();
    expect(armedCallCount).toBe(2);

    // Before the negative cache these reads each re-armed the fetch, because
    // nothing republished the snapshot timestamp on failure.
    for (let i = 0; i < 5; i += 1) {
      const stale = await armed.service.getGithubSnapshot();
      expect(stale.repoPullRequests[0]?.title).toBe("Cached PR");
    }
    await flushMicrotasks(30);
    expect(armed.callCount()).toBe(armedCallCount);

    armed.advancePastLadder();
    await armed.service.getGithubSnapshot();
    await flushMicrotasks(30);
    expect(armed.callCount()).toBe(armedCallCount + 1);
  });

  it("lets a user-initiated refresh through the failure backoff", async () => {
    const armed = await withArmedSnapshotLadder();
    const quietCallCount = armed.callCount();

    await armed.service.getGithubSnapshot();
    await flushMicrotasks(30);
    expect(armed.callCount()).toBe(quietCallCount);

    await expect(armed.service.getGithubSnapshot({ force: true })).rejects.toThrow();
    expect(armed.callCount()).toBeGreaterThan(quietCallCount);
  });

  // `force` means "skip the projection/TTL cache". Focus reconcile and the
  // poller's lane discovery both need that and are not a user retrying a
  // throttled API, so `force` alone must not reopen the tap.
  it("keeps an automatic forced refresh behind the failure backoff", async () => {
    const armed = await withArmedSnapshotLadder();
    const quietCallCount = armed.callCount();
    await expect(armed.service.getGithubSnapshot({ force: true, automaticRefresh: true }))
      .rejects.toThrow("GitHub API rate limit reached");
    expect(armed.callCount()).toBe(quietCallCount);
  });

  it("recovers immediately once GitHub answers again", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({ data: [makeGitHubPull({ title: "Cached PR" })] })
        .mockRejectedValueOnce(new Error("GitHub API rate limit reached"))
        .mockResolvedValue({ data: [makeGitHubPull({ title: "Recovered PR" })] }),
    });
    const armed = await withArmedSnapshotLadder({ githubService });
    await armed.service.getGithubSnapshot({ force: true });
    await flushMicrotasks(30);
    const recoveredCallCount = armed.callCount();

    // A success clears the ladder, so the next stale read revalidates rather
    // than sitting behind a cooldown that no longer describes anything.
    armed.nowSpy.mockReturnValue(START_MS + (GITHUB_SNAPSHOT_TTL_MS_FOR_TEST * 2) + 2);
    await armed.service.getGithubSnapshot();
    await flushMicrotasks(30);
    expect(armed.callCount()).toBeGreaterThan(recoveredCallCount);
  });

  // A snapshot rebuild also reads lanes and SQLite. Arming the GitHub ladder on
  // one of those would silence GitHub for minutes and show the UI a lane error
  // where a GitHub error belongs.
  it("does not arm the GitHub ladder for a local failure", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const laneService = makeLaneService([]);
    laneService.list = vi.fn(async () => {
      throw new Error("lane database is locked");
    });
    const { service } = buildService({ githubService, laneService });

    await expect(service.getGithubSnapshot({ force: true })).rejects.toThrow(
      "lane database is locked",
    );

    // Ladder never armed, so the next read still reaches GitHub rather than
    // replaying the local error.
    laneService.list = vi.fn(async () => []);
    await expect(service.getGithubSnapshot({ force: true })).resolves.toMatchObject({
      repo: REPO,
    });
  });

  it("does not replay one repo's failure against a different repo", async () => {
    let repo = { owner: "test-owner", name: "test-repo" };
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({ repo })),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({ data: [makeGitHubPull({ title: "Cached PR" })] })
        .mockRejectedValue(new Error("GitHub API rate limit reached")),
    });
    const armed = await withArmedSnapshotLadder({ githubService });
    try {
      const quietCallCount = armed.callCount();
      repo = { owner: "test-owner", name: "other-repo" };

      // Re-pointing the project invalidates the snapshot cache; the old repo's
      // rate-limit error must not become the new repo's answer.
      await armed.service.getGithubSnapshot().catch(() => undefined);
      await flushMicrotasks(30);
      expect(armed.callCount()).toBeGreaterThan(quietCallCount);
    } finally {
      armed.nowSpy.mockRestore();
    }
  });
});

describe("targeted lane branch lookups", () => {
  const START_MS = Date.parse("2026-01-01T00:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.spyOn(Date, "now").mockRestore();
  });

  it("skips targeted lookups for lane branches that were never pushed", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({
      githubService,
      remoteTrackingRefs: ["main", "feature/pushed"],
      laneService: makeLaneService([
        makeFakeLane({ id: "lane-pushed", branchRef: "refs/heads/feature/pushed" }),
        makeFakeLane({ id: "lane-local", branchRef: "refs/heads/feature/never-pushed" }),
      ]),
    });

    await service.getGithubSnapshot({ force: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/pushed` }),
    }));
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/never-pushed` }),
    }));
  });

  it("keeps every targeted lookup when the remote-tracking probe fails", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({
      githubService,
      remoteTrackingRefs: "unavailable",
      laneService: makeLaneService([
        makeFakeLane({ id: "lane-local", branchRef: "refs/heads/feature/never-pushed" }),
      ]),
    });

    await service.getGithubSnapshot({ force: true });

    // Hiding a PR badge is worse than spending one call, so an unusable probe
    // must not be read as "this branch was never pushed".
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/never-pushed` }),
    }));
  });

  // The history sweep exists to recover a merged PR sitting past the fetched
  // page window — and GitHub deletes the head branch on merge, so exactly those
  // branches have no remote-tracking ref left. Applying the skip there would
  // defeat the sweep's whole purpose.
  it("does not apply the unpublished-branch skip to the history sweep", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({
      githubService,
      remoteTrackingRefs: ["main"],
      laneService: makeLaneService([
        makeFakeLane({ id: "lane-merged", branchRef: "refs/heads/feature/merged-and-deleted" }),
      ]),
    });

    await service.getGithubSnapshot({ force: true, includeExternalClosed: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/merged-and-deleted` }),
    }));
  });

  // A failed branch lookup must arm the ladder rather than fold into the
  // snapshot as a confirmed-empty result, or the next rebuild asks again.
  it("backs a failed lane branch lookup off without starving healthy branches", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(START_MS);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: Record<string, unknown> }) => {
        if (args.query?.head === `${REPO.owner}:feature/flaky`) {
          throw new Error("temporary GitHub failure");
        }
        return { data: [] };
      }),
    });
    const { service } = buildService({
      githubService,
      laneService: makeLaneService([
        makeFakeLane({ id: "lane-flaky", branchRef: "refs/heads/feature/flaky" }),
        makeFakeLane({ id: "lane-ok", branchRef: "refs/heads/feature/ok" }),
      ]),
    });

    try {
      const callsFor = (branch: string) => githubService.apiRequest.mock.calls.filter(
        ([args]: [any]) => args?.query?.head === `${REPO.owner}:${branch}`,
      ).length;

      await service.getGithubSnapshot({ force: true });
      expect(callsFor("feature/flaky")).toBe(1);
      expect(callsFor("feature/ok")).toBe(1);

      await service.getGithubSnapshot({ force: true });
      expect(callsFor("feature/flaky")).toBe(1);
      expect(callsFor("feature/ok")).toBe(2);

      nowSpy.mockReturnValue(
        START_MS + githubReadFailureBackoffMs(1, GITHUB_SNAPSHOT_TTL_MS_FOR_TEST) + 1,
      );
      await service.getGithubSnapshot({ force: true });
      expect(callsFor("feature/flaky")).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("prService.getGithubSnapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches live GitHub data before serving cold-cache PR metadata", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({
        data: [
          makeGitHubPull({
            number: 321,
            title: "Live PR",
            html_url: "https://github.com/test-owner/test-repo/pull/321",
          }),
        ],
      })),
    });
    const db = makeMockDb();
    const cachedRow = makePrRow({
      github_pr_number: 321,
      title: "Local cached PR",
      last_synced_at: "2026-01-02T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    });
    db.all.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from pull_requests")) return [cachedRow];
      return [];
    });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([makeFakeLane()]) });

    const snapshot = await service.getGithubSnapshot();

    expect(snapshot).toMatchObject({
      repo: REPO,
      viewerLogin: "octocat",
      repoPullRequests: [
        expect.objectContaining({
          githubPrNumber: 321,
          title: "Live PR",
          linkedPrId: "pr-row-1",
          linkedLaneId: LANE_ID,
          linkedLaneName: "my-feature",
          adeKind: "single",
        }),
      ],
      externalPullRequests: [],
      syncedAt: expect.any(String),
    });
    expect(githubService.getStatus).toHaveBeenCalledTimes(1);
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      path: `/repos/${REPO.owner}/${REPO.name}/pulls`,
      query: expect.objectContaining({ state: "open" }),
    }));
  });

  it("allows read-only GitHub App snapshots without a write credential", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        authSource: "app",
        writeAuthSource: "none",
        patTokenStored: false,
        connected: true,
        repoAccessOk: true,
      })),
      getTokenOrThrow: vi.fn(() => {
        throw new Error("GitHub auth missing");
      }),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await expect(service.getGithubSnapshot({ force: true })).resolves.toMatchObject({
      repo: REPO,
      viewerLogin: "octocat",
      repoPullRequests: [],
    });
    expect(githubService.apiRequest).toHaveBeenCalled();
  });

  it("fetches all PR state totals in one GraphQL request when mobile asks for counts", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  open: { totalCount: 4 },
                  merged: { totalCount: 834 },
                  closed: { totalCount: 17 },
                },
              },
            },
          };
        }
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: [makeGitHubPull({ number: 321, title: "Live PR" })] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const snapshot = await service.getGithubSnapshot({ force: true, includeStateCounts: true });

    expect(snapshot.history?.repoPullRequestCounts).toEqual({
      open: 4,
      merged: 834,
      closed: 17,
    });
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/graphql",
    }));
  });

  it("retries a projected snapshot invalidated while exact state totals are loading", async () => {
    let resolveStaleCounts!: (value: unknown) => void;
    const staleCounts = new Promise<unknown>((resolve) => {
      resolveStaleCounts = resolve;
    });
    let resolveFreshCounts!: (value: unknown) => void;
    const freshCounts = new Promise<unknown>((resolve) => {
      resolveFreshCounts = resolve;
    });
    let countRequests = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/graphql") {
          countRequests += 1;
          return countRequests === 1 ? staleCounts : freshCounts;
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) =>
      String(sql).includes("from github_pr_projections") ? [makeGithubProjectionRow()] : []);
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const staleRequest = service.getGithubSnapshot({ includeStateCounts: true, revalidate: false });
    await flushMicrotasks();
    service.invalidateGithubSnapshot();
    const freshRequest = service.getGithubSnapshot({ includeStateCounts: true, revalidate: false });
    await flushMicrotasks();

    resolveFreshCounts({
      data: { data: { repository: {
        open: { totalCount: 2 }, merged: { totalCount: 20 }, closed: { totalCount: 3 },
      } } },
    });
    await expect(freshRequest).resolves.toMatchObject({
      history: { repoPullRequestCounts: { open: 2, merged: 20, closed: 3 } },
    });

    resolveStaleCounts({
      data: { data: { repository: {
        open: { totalCount: 1 }, merged: { totalCount: 10 }, closed: { totalCount: 1 },
      } } },
    });
    await expect(staleRequest).resolves.toMatchObject({
      history: { repoPullRequestCounts: { open: 2, merged: 20, closed: 3 } },
    });
    await expect(service.getGithubSnapshot({ includeStateCounts: true, revalidate: false })).resolves.toMatchObject({
      history: { repoPullRequestCounts: { open: 2, merged: 20, closed: 3 } },
    });
    expect(countRequests).toBe(2);
  });

  it("serves a webhook projection before live GitHub revalidation", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const projectionRow = {
      project_id: "proj-1",
      repo_owner: REPO.owner,
      repo_name: REPO.name,
      github_pr_number: 222,
      github_node_id: "PR_projection_222",
      github_url: "https://github.com/test-owner/test-repo/pull/222",
      title: "Webhook projected PR",
      state: "open",
      is_draft: 0,
      base_branch: "main",
      head_branch: "feature/webhook",
      head_repo_owner: REPO.owner,
      head_repo_name: REPO.name,
      head_sha: "webhook-head",
      base_sha: "base-sha",
      author: "octocat",
      labels_json: JSON.stringify([{ name: "webhook", color: "4f46e5", description: null }]),
      is_bot: 0,
      comment_count: 3,
      created_at: "2026-05-01T00:00:00Z",
      updated_at: "2026-05-02T00:00:00Z",
      synced_at: "2026-05-02T00:00:01Z",
      last_event_name: "pull_request",
      last_delivery_id: "delivery-projection",
    };
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from github_pr_projections")) return [projectionRow];
      return [];
    });
    db.get.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("open_count")) {
        return { open_count: 1, closed_count: 2, merged_count: 3 };
      }
      return null;
    });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const snapshot = await service.getGithubSnapshot();

    expect(snapshot.repoPullRequests).toEqual([
      expect.objectContaining({
        githubPrNumber: 222,
        title: "Webhook projected PR",
        headBranch: "feature/webhook",
        labels: [expect.objectContaining({ name: "webhook" })],
        commentCount: 3,
      }),
    ]);
    expect(snapshot.history?.repoPullRequestCounts).toEqual({
      open: 1,
      closed: 2,
      merged: 3,
    });
    await flushMicrotasks();
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      path: `/repos/${REPO.owner}/${REPO.name}/pulls`,
    }));
  });

  it("persists live GitHub snapshot rows into the compact projection catalog", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({
        data: [
          makeGitHubPull({
            number: 333,
            title: "Catalog persisted PR",
            html_url: "https://github.com/test-owner/test-repo/pull/333",
            updated_at: "2026-05-03T00:00:00Z",
          }),
        ],
      })),
    });
    const db = makeMockDb();
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(snapshot.repoPullRequests[0]?.title).toBe("Catalog persisted PR");
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_projections"),
      expect.arrayContaining([
        "proj-1",
        REPO.owner,
        REPO.name,
        333,
        "PR_node_1",
        "https://github.com/test-owner/test-repo/pull/333",
        "Catalog persisted PR",
      ]),
    );
  });

  it("keeps one row per PR when its repository was renamed since the projection was kept", async () => {
    // The remote still names the old repository; GitHub answers under the new
    // one. The PR's node id is the same under both names.
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({
        data: [makeGitHubPull({
          number: 404,
          node_id: "PR_node404",
          title: "Live under the new name",
          updated_at: "2026-05-03T00:00:00Z",
          base: { ref: "main", repo: { owner: { login: REPO.owner }, name: "renamed-repo" } },
        })],
      })),
    });
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) =>
      String(sql).includes("from github_pr_projections") ? [makeGithubProjectionRow({ title: "Kept under the old name" })] : []);
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(snapshot.repoPullRequests.map((item) => [item.id, item.repoName, item.title])).toEqual([
      ["PR_node404", "renamed-repo", "Live under the new name"],
    ]);
  });

  it("settles merged PRs once and clears stale old-name rows after a GitHub repo rename (#2719)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "daex-pr-rename-"));
    const db = await openFreshKvDb(path.join(tmpDir, "ade.db"), makeLogger() as never);
    try {
      const now = "2026-05-03T00:00:00Z";
      db.run(
        "insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at) values (?, ?, ?, 'main', ?, ?)",
        ["proj-1", tmpDir, "widgets", now, now],
      );
      const seedProjection = (repoName: string, number: number, state: string, updatedAt: string) => {
        db.run(
          `insert into github_pr_projections(
             project_id, repo_owner, repo_name, github_pr_number, github_node_id,
             github_url, title, state, is_draft, base_branch, head_branch,
             head_repo_owner, head_repo_name, head_sha, base_sha, author,
             labels_json, is_bot, comment_count, created_at, updated_at,
             synced_at, last_event_name, last_delivery_id
           ) values (?, ?, ?, ?, ?, ?, ?, ?, 0, 'main', ?, ?, ?, 'abc', 'def', 'alice', '[]', 0, 0, ?, ?, ?, 'snapshot', null)`,
          [
            "proj-1", REPO.owner, repoName, number, `PR_node_${number}`,
            `https://github.com/${REPO.owner}/${repoName}/pull/${number}`,
            `PR #${number}`, state, `feat/${number}`, REPO.owner, repoName,
            "2026-05-01T00:00:00Z", updatedAt, now,
          ],
        );
      };
      // #100 already has both an old open row and a settled canonical merged row.
      seedProjection(REPO.name, 100, "open", "2026-05-01T00:00:00Z");
      seedProjection("renamed-repo", 100, "merged", "2026-05-02T00:00:00Z");
      // #101 was open before the rename and merged on GitHub since.
      seedProjection(REPO.name, 101, "open", "2026-05-01T00:00:00Z");
      // #102 was open before the rename and is still open under the new name.
      seedProjection(REPO.name, 102, "open", "2026-05-01T00:00:00Z");

      const apiRequest = vi.fn(async (req: { path: string }) => {
        if (req.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return {
            data: [makeGitHubPull({
              number: 102,
              node_id: "PR_node_102",
              title: "Still open under new name",
              state: "open",
              updated_at: "2026-05-03T01:00:00Z",
              base: { ref: "main", repo: { owner: { login: REPO.owner }, name: "renamed-repo" } },
              head: { ref: "feat/102", sha: "abc", repo: { owner: { login: REPO.owner }, name: "renamed-repo" } },
            })],
          };
        }
        if (req.path === `/repos/${REPO.owner}/renamed-repo/pulls/101` || req.path === `/repos/${REPO.owner}/${REPO.name}/pulls/101`) {
          return {
            data: makeGitHubPull({
              number: 101,
              node_id: "PR_node_101",
              title: "Merged after rename",
              state: "closed",
              merged_at: "2026-05-02T12:00:00Z",
              updated_at: "2026-05-02T12:00:00Z",
              base: { ref: "main", repo: { owner: { login: REPO.owner }, name: "renamed-repo" } },
              head: { ref: "feat/101", sha: "abc", repo: { owner: { login: REPO.owner }, name: "renamed-repo" } },
            }),
          };
        }
        throw new Error(`Unexpected GitHub request: ${req.path}`);
      });
      const githubService = makeGithubService({
        getStatus: vi.fn(async () => makeGithubStatus()),
        apiRequest,
      });
      const { service } = buildService({ db: db as never, githubService, laneService: makeLaneService([]) });

      const first = await service.getGithubSnapshot({ force: true });
      expect(first.repo).toEqual({ owner: REPO.owner, name: "renamed-repo" });
      expect(first.repoPullRequests.map((item) => [item.githubPrNumber, item.repoName, item.state])).toEqual([
        [102, "renamed-repo", "open"],
      ]);
      expect(service.listOpenRepoPullRequests().map((item) => [item.number, item.repoName])).toEqual([
        [102, "renamed-repo"],
      ]);
      expect(service.getRepoPullRequestState(101)).toBe("merged");
      expect(service.getRepoPullRequestState(100)).toBe("merged");

      const singlePullCallsAfterFirst = apiRequest.mock.calls
        .map(([req]: [{ path: string }]) => req.path)
        .filter((reqPath) => /\/pulls\/\d+$/.test(reqPath));
      expect(singlePullCallsAfterFirst).toEqual([`/repos/${REPO.owner}/renamed-repo/pulls/101`]);

      // Second complete open sweep must not re-read #100 or #101.
      const second = await service.getGithubSnapshot({ force: true });
      expect(second.repoPullRequests.map((item) => item.githubPrNumber)).toEqual([102]);
      const singlePullCallsAfterSecond = apiRequest.mock.calls
        .map(([req]: [{ path: string }]) => req.path)
        .filter((reqPath) => /\/pulls\/\d+$/.test(reqPath));
      expect(singlePullCallsAfterSecond).toEqual([`/repos/${REPO.owner}/renamed-repo/pulls/101`]);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("caps initial closed-history fetches and reports when more history may exist", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: { page?: number } }) => {
        const page = Number(args.query?.page ?? 1);
        return {
          data: Array.from({ length: 100 }, (_value, index) => makeGitHubPull({
            number: (page - 1) * 100 + index + 1,
            title: `History PR ${(page - 1) * 100 + index + 1}`,
            state: "closed",
            merged_at: index % 2 === 0 ? "2026-05-01T00:00:00Z" : null,
          })),
        };
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const snapshot = await service.getGithubSnapshot({ force: true, includeExternalClosed: true });

    const repoCalls = githubService.apiRequest.mock.calls.filter(([args]: [{ path?: string }]) =>
      args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`,
    );
    expect(repoCalls).toHaveLength(2);
    expect(repoCalls[0]?.[0]).toEqual(expect.objectContaining({
      query: expect.objectContaining({ state: "all", page: 1 }),
    }));
    expect(repoCalls[1]?.[0]).toEqual(expect.objectContaining({
      query: expect.objectContaining({ state: "all", page: 2 }),
    }));
    expect(snapshot.repoPullRequests).toHaveLength(200);
    expect(snapshot.history).toEqual(expect.objectContaining({
      includeExternalClosed: true,
      pageLimit: 2,
      repoPullRequestsLoaded: 200,
      repoPullRequestsMayHaveMore: true,
    }));
  });

  it("does not inspect repository data when the token is missing", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        tokenStored: false,
        connected: false,
        userLogin: null,
      })),
      apiRequest: vi.fn(async () => ({ data: [makeGitHubPull({ title: "Private live PR" })] })),
    });
    const db = makeMockDb();
    db.all.mockImplementation(() => {
      throw new Error("Repository state should not be inspected without usable GitHub auth.");
    });
    const { service } = buildService({ db, githubService });

    await expect(service.getGithubSnapshot()).rejects.toThrow("GitHub auth missing");
    expect(db.all).not.toHaveBeenCalled();
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  // A GitHub 5xx used to fall through to "GitHub auth is invalid or missing
  // required access. Update it in Settings" — telling the user to replace a
  // credential that was never broken, on the surface they act from most.
  it("blames GitHub, not the credential, when GitHub returns a server error", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        connected: false,
        authFailure: {
          kind: "service_unavailable",
          message: "No server is currently available to service your request.",
          retryAt: null,
        },
      })),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const error = await service.getGithubSnapshot().then(
      () => { throw new Error("expected getGithubSnapshot to reject"); },
      (reason: unknown) => reason as Error,
    );
    expect(error.message).toContain("This isn't a problem with your GitHub connection");
    // The pre-fix string, which sent the user to replace a working credential.
    expect(error.message).not.toContain("Update it in Settings");
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  // ADE renewing its own App authorization is not a credential problem, so the
  // snapshot error must not send the user to Settings to replace anything.
  it("says ADE is renewing rather than blaming the credential mid-renewal", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        connected: false,
        authFailure: {
          kind: "renewing",
          message: "ADE is renewing this authorization — this takes a moment.",
          retryAt: null,
        },
      })),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const error = await service.getGithubSnapshot().then(
      () => { throw new Error("expected getGithubSnapshot to reject"); },
      (reason: unknown) => reason as Error,
    );
    expect(error.message).toContain("renewing its GitHub authorization");
    expect(error.message).not.toContain("Update it in Settings");
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  // Corroboration is attached to `unknown` failures too (GitHub answered with
  // something we could not classify). A confirmed incident is positive evidence
  // regardless of how the response itself was classified.
  it("reports a corroborated outage for an unknown auth failure", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        connected: false,
        authFailure: {
          kind: "unknown",
          message: "GitHub returned an unexpected response.",
          retryAt: null,
        },
        serviceHealth: {
          indicator: "major",
          affected: [{ surface: "api", name: "API Requests", status: "major_outage" }],
          incidentUrl: "https://stspg.io/live",
        },
      })),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const error = await service.getGithubSnapshot().then(
      () => { throw new Error("expected getGithubSnapshot to reject"); },
      (reason: unknown) => reason as Error,
    );
    expect(error.message).toContain("GitHub is having problems");
    expect(error.message).not.toContain("Update it in Settings");
  });

  it("names the corroborated outage when GitHub's status page confirms one", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        connected: false,
        authFailure: {
          kind: "service_unavailable",
          message: "No server is currently available to service your request.",
          retryAt: null,
        },
        serviceHealth: {
          indicator: "major",
          affected: [{ surface: "api", name: "API Requests", status: "major_outage" }],
          incidentUrl: "https://stspg.io/live",
        },
      })),
      apiRequest: vi.fn(async () => ({ data: [] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await expect(service.getGithubSnapshot()).rejects.toThrow(/GitHub is having problems/);
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  it("does not return an in-memory GitHub snapshot when token status is invalid", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn()
        .mockResolvedValueOnce(makeGithubStatus())
        .mockResolvedValueOnce(makeGithubStatus({
          connected: false,
          repoAccessError: "403: Resource not accessible by token",
        })),
      apiRequest: vi.fn(async () => ({ data: [makeGitHubPull({ title: "Private cached PR" })] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const cached = await service.getGithubSnapshot({ force: true });
    expect(cached.repoPullRequests[0]?.title).toBe("Private cached PR");
    githubService.apiRequest.mockClear();

    await expect(service.getGithubSnapshot()).rejects.toThrow("GitHub auth cannot access test-owner/test-repo");
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  it("backfills branch PR auto-links during a live snapshot", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        if (args.query?.head === `${REPO.owner}:feature/missed`) {
          return {
            data: [
              makeGitHubPull({
                number: 654,
                title: "Background linked PR",
                head: {
                  ref: "feature/missed",
                  user: { login: REPO.owner },
                  repo: { owner: { login: REPO.owner }, name: REPO.name },
                },
              }),
            ],
          };
        }
        return { data: [] };
      }),
    });
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from pull_requests")) return [makePrRow({ title: "Already cached PR" })];
      return [];
    });
    const laneService = makeLaneService([
      makeFakeLane(),
      makeFakeLane({ id: "lane-missed", branchRef: "refs/heads/feature/missed" }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    const snapshot = await service.getGithubSnapshot();

    expect(snapshot.repoPullRequests[0]?.title).toBe("Background linked PR");

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/missed` }),
    }));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining(["lane-missed", REPO.owner, REPO.name, 654, "Background linked PR", "open", "main", "feature/missed"]),
    );
  });

  it("does not auto-link same-owner fork PRs to matching local lanes", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        return {
          data: [
            makeGitHubPull({
              number: 655,
              title: "Same owner fork PR",
              head: {
                ref: "feature/missed",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: "fork-repo" },
              },
            }),
          ],
        };
      }),
    });
    const db = makeMockDb();
    const laneService = makeLaneService([
      makeFakeLane({ id: "lane-missed", branchRef: "refs/heads/feature/missed" }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(snapshot.repoPullRequests[0]).toEqual(expect.objectContaining({
      githubPrNumber: 655,
      linkedPrId: null,
      headRepoOwner: REPO.owner,
      headRepoName: "fork-repo",
    }));
    expect(db.run.mock.calls.some(([sql]: [unknown]) => String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("does not backfill a PR row when only an archived lane matches the head branch", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        return {
          data: [
            makeGitHubPull({
              number: 656,
              title: "Archived lane PR",
              head: {
                ref: "feature/archived",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: REPO.name },
              },
            }),
          ],
        };
      }),
    });
    const db = makeMockDb();
    const laneService = makeLaneService([
      makeFakeLane({
        id: "lane-archived",
        branchRef: "refs/heads/feature/archived",
        archivedAt: "2026-05-01T00:00:00.000Z",
      }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(snapshot.repoPullRequests[0]).toEqual(expect.objectContaining({
      githubPrNumber: 656,
      linkedPrId: null,
    }));
    expect(db.run.mock.calls.some(([sql]: [unknown]) => String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("returns stale cached data immediately while revalidating in the background", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00Z"));
    let resolveRevalidation!: (value: unknown) => void;
    const revalidationStarted = new Promise<unknown>((resolve) => {
      resolveRevalidation = resolve;
    });
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({ data: [makeGitHubPull({ title: "Cached PR" })] })
        .mockImplementationOnce(() => revalidationStarted),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    try {
      const first = await service.getGithubSnapshot();
      expect(first.repoPullRequests[0]?.title).toBe("Cached PR");
      expect(githubService.apiRequest).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(Date.parse("2026-01-01T00:00:00Z") + GITHUB_SNAPSHOT_TTL_MS_FOR_TEST + 1);
      const stale = await service.getGithubSnapshot();
      expect(stale.repoPullRequests[0]?.title).toBe("Cached PR");
      await flushMicrotasks(30);
      expect(githubService.apiRequest).toHaveBeenCalledTimes(2);

      resolveRevalidation({ data: [makeGitHubPull({ title: "Fresh PR", updated_at: "2026-01-01T00:05:00Z" })] });
      await flushMicrotasks();

      const fresh = await service.getGithubSnapshot();
      expect(fresh.repoPullRequests[0]?.title).toBe("Fresh PR");
      expect(githubService.apiRequest).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("returns stale cached data without starting GitHub work when revalidation is disabled", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00Z"));
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async () => ({ data: [makeGitHubPull({ title: "Cached PR" })] })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    try {
      await service.getGithubSnapshot();
      nowSpy.mockReturnValue(Date.parse("2026-01-01T00:00:00Z") + GITHUB_SNAPSHOT_TTL_MS_FOR_TEST + 1);

      const stale = await service.getGithubSnapshot({ revalidate: false });
      expect(stale.repoPullRequests[0]?.title).toBe("Cached PR");
      await flushMicrotasks(30);
      expect(githubService.apiRequest).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("keeps GitHub tab snapshots scoped to the current repo", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => ({
        data: args.path === "/search/issues" ? { items: [] } : [],
      })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const defaultSnapshot = await service.getGithubSnapshot({ force: true });
    expect(defaultSnapshot.externalPullRequests).toEqual([]);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "/search/issues" }),
    );

    githubService.apiRequest.mockClear();
    const fullHistorySnapshot = await service.getGithubSnapshot({ force: true, includeExternalClosed: true });
    expect(fullHistorySnapshot.externalPullRequests).toEqual([]);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "/search/issues" }),
    );
  });

  it("starts a full-history snapshot when an open-only in-flight snapshot cannot satisfy the request", async () => {
    let resolveOpenRepo!: (value: unknown) => void;
    const openRepoRequest = new Promise<unknown>((resolve) => {
      resolveOpenRepo = resolve;
    });
    let repoCalls = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          repoCalls += 1;
          return openRepoRequest;
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const defaultSnapshot = service.getGithubSnapshot();
    await flushMicrotasks();
    const closedHistorySnapshot = service.getGithubSnapshot({ includeExternalClosed: true });
    await flushMicrotasks();

    resolveOpenRepo({ data: [makeGitHubPull({ number: 2, title: "Repo PR" })] });
    await expect(defaultSnapshot).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Repo PR" })],
      externalPullRequests: [],
    }));
    await expect(closedHistorySnapshot).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Repo PR" })],
      externalPullRequests: [],
    }));
    expect(repoCalls).toBe(2);
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ state: "open" }),
    }));
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ state: "all" }),
    }));
  });

  it("does not serve closed-history requests from a fresh open-only repo snapshot cache", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: [makeGitHubPull({ number: 1, title: "Cached repo PR" })] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const cached = await service.getGithubSnapshot({ force: true });
    expect(cached.repoPullRequests[0]?.title).toBe("Cached repo PR");

    const apiCallsAfterCache = githubService.apiRequest.mock.calls.length;
    const closedHistory = await service.getGithubSnapshot({ includeExternalClosed: true });
    expect(closedHistory.repoPullRequests[0]?.title).toBe("Cached repo PR");
    expect(closedHistory.externalPullRequests).toEqual([]);
    expect(githubService.apiRequest).toHaveBeenCalledTimes(apiCallsAfterCache + 1);
    expect(githubService.apiRequest).toHaveBeenLastCalledWith(expect.objectContaining({
      query: expect.objectContaining({ state: "all" }),
    }));
  });

  it("does not let a superseded open-only snapshot overwrite a fresher cache", async () => {
    let resolveStaleRepo!: (value: unknown) => void;
    const staleRepoRequest = new Promise<unknown>((resolve) => {
      resolveStaleRepo = resolve;
    });
    let resolveFreshRepo!: (value: unknown) => void;
    const freshRepoRequest = new Promise<unknown>((resolve) => {
      resolveFreshRepo = resolve;
    });
    let repoCalls = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          repoCalls += 1;
          if (repoCalls === 1) return staleRepoRequest;
          return freshRepoRequest;
        }
        return { data: { items: [] } };
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const staleRequest = service.getGithubSnapshot({ force: true });
    await flushMicrotasks();
    const freshRequest = service.getGithubSnapshot({ force: true });
    await flushMicrotasks();

    resolveFreshRepo({ data: [makeGitHubPull({ number: 2, title: "Fresh open-only PR" })] });
    await expect(freshRequest).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Fresh open-only PR" })],
    }));

    resolveStaleRepo({ data: [makeGitHubPull({ number: 1, title: "Stale open-only PR" })] });
    await expect(staleRequest).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Stale open-only PR" })],
    }));

    const cachedSnapshot = await service.getGithubSnapshot();
    expect(cachedSnapshot.repoPullRequests[0]?.title).toBe("Fresh open-only PR");
    expect(repoCalls).toBe(2);
  });

  it("does not let an invalidated in-flight snapshot repopulate an empty cache", async () => {
    let resolveStaleRepo!: (value: unknown) => void;
    const staleRepoRequest = new Promise<unknown>((resolve) => {
      resolveStaleRepo = resolve;
    });
    let resolveFreshRepo!: (value: unknown) => void;
    const freshRepoRequest = new Promise<unknown>((resolve) => {
      resolveFreshRepo = resolve;
    });
    let repoCalls = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          repoCalls += 1;
          if (repoCalls === 1) return staleRepoRequest;
          return freshRepoRequest;
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const staleRequest = service.getGithubSnapshot({ force: true });
    await flushMicrotasks();
    service.invalidateGithubSnapshot();

    resolveStaleRepo({ data: [makeGitHubPull({ number: 1, title: "Invalidated PR" })] });
    await expect(staleRequest).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Invalidated PR" })],
    }));

    const freshRequest = service.getGithubSnapshot();
    await flushMicrotasks();
    resolveFreshRepo({ data: [makeGitHubPull({ number: 2, title: "Fresh after invalidation" })] });
    await expect(freshRequest).resolves.toEqual(expect.objectContaining({
      repoPullRequests: [expect.objectContaining({ title: "Fresh after invalidation" })],
    }));
    expect(repoCalls).toBe(2);
  });

  it("bootstraps repository stack state on a forced snapshot when the local store is empty", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
      stackApiRequest: vi.fn(async () => ({
        data: [{
          id: 5017,
          number: 17,
          base: { ref: "main" },
          open: false,
          created_at: "2026-07-30T09:00:00Z",
          pull_requests: [{
            number: 70,
            state: "closed",
            draft: false,
            merged_at: "2026-07-30T10:00:00Z",
            head: { ref: "stack/completed", sha: "sha-completed" },
          }],
        }],
        linkHeader: null,
      })),
    });
    const db = makeMockDb();
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      query: { per_page: 100, page: 1 },
    });
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stacks"),
      expect.arrayContaining(["proj-1", REPO.owner, REPO.name, 17, "5017", null, "main", 0]),
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stack_entries"),
      expect.arrayContaining(["proj-1", REPO.owner, REPO.name, 17, 70, 1, "closed"]),
    );
  });

  it("preserves repo snapshot cache mode during stale revalidation", async () => {
    const initialNow = Date.parse("2026-01-01T00:00:00Z");
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(initialNow);
    let repoCalls = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: { q?: string } }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          repoCalls += 1;
          return {
            data: [
              makeGitHubPull({
                number: repoCalls,
                title: repoCalls === 1 ? "Cached full history" : "Fresh full history",
              }),
            ],
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    try {
      const fullHistory = await service.getGithubSnapshot({ includeExternalClosed: true });
      expect(fullHistory.externalPullRequests).toEqual([]);

      nowSpy.mockReturnValue(Date.parse("2030-01-01T00:00:00Z"));
      const staleOpenOnly = await service.getGithubSnapshot();
      expect(staleOpenOnly.repoPullRequests[0]?.title).toBe("Cached full history");

      const staleClosedHistory = await service.getGithubSnapshot({ includeExternalClosed: true });
      expect(staleClosedHistory.repoPullRequests[0]?.title).toBe("Cached full history");
      expect(staleClosedHistory.externalPullRequests).toEqual([]);
      await flushMicrotasks();

      const cachedFullHistory = await service.getGithubSnapshot({ includeExternalClosed: true });
      expect(cachedFullHistory.repoPullRequests[0]?.title).toBe("Fresh full history");
      expect(cachedFullHistory.externalPullRequests).toEqual([]);
      expect(repoCalls).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("backfills a lane PR row from GitHub when the head branch matches an active lane", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({
          data: [
            makeGitHubPull({
              number: 134,
              title: "QA pass",
              state: "closed",
              merged_at: "2026-05-05T20:06:50Z",
              head: {
                ref: "feature/cached",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: REPO.name },
              },
            }),
          ],
        })
        .mockResolvedValueOnce({ data: { items: [] } }),
    });
    const db = makeMockDb();
    const lane = makeFakeLane({ branchRef: "refs/heads/feature/cached" });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([lane]) });

    await service.getGithubSnapshot({ force: true });

    const insertCall = db.run.mock.calls.find(([sql]: [unknown]) => String(sql).includes("insert into pull_requests("));
    expect(insertCall).toBeTruthy();
    expect(insertCall?.[1]).toEqual(expect.arrayContaining([
      LANE_ID,
      REPO.owner,
      REPO.name,
      134,
      "QA pass",
      "merged",
      "feature/cached",
    ]));
  });

  it("fetches a targeted same-repo lane branch PR when the repo snapshot window misses it", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        if (args.query?.head === `${REPO.owner}:feature/missed`) {
          return {
            data: [
              makeGitHubPull({
                number: 222,
                title: "Missed branch PR",
                state: "closed",
                merged_at: null,
                head: {
                  ref: "feature/missed",
                  user: { login: REPO.owner },
                  repo: { owner: { login: REPO.owner }, name: REPO.name },
                },
              }),
            ],
          };
        }
        return {
          data: [
            makeGitHubPull({
              number: 111,
              title: "Recent unrelated PR",
              head: {
                ref: "feature/recent",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: REPO.name },
              },
            }),
          ],
        };
      }),
    });
    const lane = makeFakeLane({ branchRef: "refs/heads/feature/missed" });
    const db = makeMockDb();
    const { service } = buildService({ db, githubService, laneService: makeLaneService([lane]) });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/missed` }),
    }));
    expect(snapshot.repoPullRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        githubPrNumber: 222,
        title: "Missed branch PR",
        state: "closed",
        headRepoOwner: REPO.owner,
        headRepoName: REPO.name,
      }),
    ]));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining([LANE_ID, REPO.owner, REPO.name, 222, "Missed branch PR", "closed", "main", "feature/missed"]),
    );
  });

  it("skips targeted same-repo lane branch lookups when a local row already covers the branch", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        if (args.query?.head) {
          throw new Error(`Unexpected targeted lookup: ${String(args.query.head)}`);
        }
        return { data: [] };
      }),
    });
    const db = makeMockDb();
    installPullRequestRowStore(db, [
      makePrRow({
        lane_id: LANE_ID,
        state: "merged",
        head_branch: "feature/cached",
      }),
    ]);
    const lane = makeFakeLane({ branchRef: "refs/heads/feature/cached" });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([lane]) });

    await service.getGithubSnapshot({ force: true });

    expect(githubService.apiRequest).toHaveBeenCalledTimes(2);
    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      query: { per_page: 100, page: 1 },
    });
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ state: "open" }),
    }));
  });

  it("keeps targeted local-row branch lookups for full-history snapshots", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        if (args.query?.head === `${REPO.owner}:feature/cached`) {
          return {
            data: [
              makeGitHubPull({
                number: 90,
                title: "Merged cached branch PR",
                state: "closed",
                merged_at: "2026-05-01T00:00:00Z",
                head: {
                  ref: "feature/cached",
                  user: { login: REPO.owner },
                  repo: { owner: { login: REPO.owner }, name: REPO.name },
                },
              }),
            ],
          };
        }
        return { data: [] };
      }),
    });
    const db = makeMockDb();
    installPullRequestRowStore(db, [
      makePrRow({
        github_pr_number: 90,
        lane_id: LANE_ID,
        state: "merged",
        head_branch: "feature/cached",
      }),
    ]);
    const lane = makeFakeLane({ branchRef: "refs/heads/feature/cached" });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([lane]) });

    const snapshot = await service.getGithubSnapshot({ force: true, includeExternalClosed: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ state: "all" }),
    }));
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/cached` }),
    }));
    expect(snapshot.repoPullRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        githubPrNumber: 90,
        title: "Merged cached branch PR",
        state: "merged",
      }),
    ]));
  });

  it("continues targeted lane branch PR lookups after one branch lookup fails", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path !== `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }
        if (args.query?.head === `${REPO.owner}:feature/flaky`) {
          throw new Error("temporary GitHub failure");
        }
        if (args.query?.head === `${REPO.owner}:feature/missed`) {
          return {
            data: [
              makeGitHubPull({
                number: 222,
                title: "Missed branch PR",
                state: "closed",
                merged_at: null,
                head: {
                  ref: "feature/missed",
                  user: { login: REPO.owner },
                  repo: { owner: { login: REPO.owner }, name: REPO.name },
                },
              }),
            ],
          };
        }
        return {
          data: [
            makeGitHubPull({
              number: 111,
              title: "Recent unrelated PR",
              head: {
                ref: "feature/recent",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: REPO.name },
              },
            }),
          ],
        };
      }),
    });
    const db = makeMockDb();
    const laneService = makeLaneService([
      makeFakeLane({ id: "lane-flaky", branchRef: "refs/heads/feature/flaky" }),
      makeFakeLane({ branchRef: "refs/heads/feature/missed" }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    const snapshot = await service.getGithubSnapshot({ force: true });

    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/flaky` }),
    }));
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ head: `${REPO.owner}:feature/missed` }),
    }));
    expect(snapshot.repoPullRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        githubPrNumber: 222,
        title: "Missed branch PR",
      }),
    ]));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining([LANE_ID, REPO.owner, REPO.name, 222, "Missed branch PR", "closed", "main", "feature/missed"]),
    );
  });

  it("updates an existing repo PR row during lane PR backfill instead of duplicating it", async () => {
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn()
        .mockResolvedValueOnce({
          data: [
            makeGitHubPull({
              number: 134,
              title: "QA pass",
              head: {
                ref: "feature/cached",
                user: { login: REPO.owner },
                repo: { owner: { login: REPO.owner }, name: REPO.name },
              },
            }),
          ],
        })
        .mockResolvedValueOnce({ data: { items: [] } }),
    });
    const db = makeMockDb();
    const existing = makePrRow({
      id: "existing-pr",
      lane_id: LANE_ID,
      github_pr_number: 134,
      head_branch: "old-feature",
      checks_status: "passing",
      checks_reason: "required checks passed",
      review_status: "requested",
      last_synced_at: "2026-01-02T00:00:00.000Z",
    });
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("github_pr_number") && params[0] === "proj-1" && params[3] === 134) {
        return existing;
      }
      return null;
    });
    const lane = makeFakeLane({ branchRef: "refs/heads/feature/cached" });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([lane]) });

    await service.getGithubSnapshot({ force: true });

    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("update pull_requests"),
      expect.arrayContaining(["existing-pr", "proj-1"]),
    );
    // The pull list only carries state and branch. Mapping its row onto an
    // already-tracked PR must keep the live verdicts; resetting them to "none"
    // is what re-announced the same review request on every poll.
    const update = db.run.mock.calls.find(
      ([sql, params]: [unknown, unknown[]]) =>
        String(sql).includes("update pull_requests") && params.includes("existing-pr"),
    );
    expect(update?.[1]).toEqual(expect.arrayContaining(["passing", "requested"]));
    expect(db.run).not.toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.anything(),
    );
  });
});

describe("prService.ingestGithubWebhook", () => {
  // Several tests fake timers to flush the coalesced `prs-updated`. A failed
  // assertion must not leave fake timers on for the tests after it.
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deduplicates GitHub webhook deliveries by delivery id", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_webhook_deliveries")) {
        return { id: "delivery-row-1", status: "processed" };
      }
      return null;
    });
    const { service } = buildService({ db });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-1",
      payload: { pull_request: makeGitHubPull() },
    });

    expect(result).toEqual(expect.objectContaining({
      processed: false,
      duplicate: true,
      reason: "processed",
    }));
    expect(db.run).not.toHaveBeenCalled();
  });

  it("prunes webhook deliveries at most once across a delivery burst", async () => {
    const db = makeMockDb();
    const { service } = buildService({ db });
    const pruneStatements = () => db.run.mock.calls.filter(
      ([sql]: unknown[]) => String(sql).includes("delete from github_webhook_deliveries"),
    ).length;

    for (let index = 0; index < 50; index += 1) {
      await service.ingestGithubWebhook({
        eventName: "ping",
        deliveryId: `burst-${index}`,
        payload: { zen: "keep it logically awesome" },
      });
    }
    expect(pruneStatements()).toBeLessThanOrEqual(2);
  });

  it("allows errored GitHub webhook deliveries to retry with the same delivery id", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_webhook_deliveries")) {
        return { id: "delivery-row-error", status: "error" };
      }
      return null;
    });
    const { service } = buildService({ db });

    const result = await service.ingestGithubWebhook({
      eventName: "ping",
      deliveryId: "delivery-retry",
      payload: {
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
      },
    });

    expect(result).toEqual(expect.objectContaining({
      processed: false,
      duplicate: false,
      repoOwner: REPO.owner,
      repoName: REPO.name,
      reason: "unsupported_event",
    }));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("update github_webhook_deliveries"),
      expect.arrayContaining(["delivery-retry", "ping", "received", "delivery-row-error", "proj-1"]),
    );
  });

  it("updates the webhook projection, linked PR row, and PR event stream", async () => {
    const db = makeMockDb();
    const rows = installPullRequestRowStore(db, [
      makePrRow({
        github_pr_number: 90,
        title: "Before webhook",
        state: "open",
        head_branch: "my-feature",
      }),
    ]);
    const { service } = buildService({
      db,
      laneService: makeLaneService([makeFakeLane({ branchRef: "refs/heads/my-feature" })]),
    });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-2",
      payload: {
        action: "synchronize",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeGitHubPull({
          number: 90,
          node_id: "PR_webhook_90",
          html_url: "https://github.com/test-owner/test-repo/pull/90",
          title: "After webhook",
          draft: true,
          updated_at: "2026-05-03T00:00:00Z",
          base: {
            ref: "main",
            sha: "base-sha",
            repo: { owner: { login: REPO.owner }, name: REPO.name },
          },
          head: {
            ref: "my-feature",
            sha: "head-sha-webhook",
            user: { login: REPO.owner },
            repo: { owner: { login: REPO.owner }, name: REPO.name },
          },
          labels: [{ name: "webhook", color: "10b981" }],
          comments: 5,
        }),
      },
    });

    expect(result).toEqual(expect.objectContaining({
      processed: true,
      duplicate: false,
      repoOwner: REPO.owner,
      repoName: REPO.name,
      githubPrNumber: 90,
      linkedPrIds: ["pr-row-1"],
      reason: null,
    }));
    expect(rows[0]).toEqual(expect.objectContaining({
      title: "After webhook",
      state: "draft",
      github_node_id: "PR_webhook_90",
      head_sha: "head-sha-webhook",
      last_synced_at: expect.any(String),
    }));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_projections"),
      expect.arrayContaining([REPO.owner, REPO.name, 90, "PR_webhook_90", "After webhook", "draft"]),
    );
    // The event waits for the burst window, then carries the new row.
    expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(0);
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    expect(events).toContainEqual(expect.objectContaining({
      type: "prs-updated",
      prs: [expect.objectContaining({ title: "After webhook", state: "draft" })],
    }));
  });

  // After a relay outage, hours of old deliveries arrive at once.
  it.each([
    { name: "keeps a merge when an older open event arrives", saved: "merged", eventAt: "2026-05-01T08:00:00Z", expected: "merged", contradicted: true },
    { name: "keeps a merge when an event with a later time says open", saved: "merged", eventAt: "2026-05-01T12:00:00Z", expected: "merged", contradicted: true },
    { name: "keeps a close when an older open event arrives", saved: "closed", eventAt: "2026-05-01T08:00:00Z", expected: "closed", contradicted: true },
    { name: "keeps a merge when an older close event arrives", saved: "merged", eventAt: "2026-05-01T08:00:00Z", eventState: "closed", expected: "merged", contradicted: true },
    { name: "applies a real reopen", saved: "closed", eventAt: "2026-05-01T12:00:00Z", expected: "open", contradicted: undefined },
  ])("$name", async ({ saved, eventAt, eventState = "open", expected, contradicted }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-05-01T18:00:00Z") });
    const db = makeMockDb();
    const rows = installPullRequestRowStore(db, [
      makePrRow({ github_pr_number: 90, state: saved, updated_at: "2026-05-01T10:00:00Z", head_branch: "my-feature" }),
    ]);
    const { service } = buildService({ db });

    const delivery = {
      eventName: "pull_request",
      deliveryId: "delivery-replayed",
      payload: {
        action: "reopened",
        repository: { full_name: `${REPO.owner}/${REPO.name}`, owner: { login: REPO.owner }, name: REPO.name },
        pull_request: makeGitHubPull({ number: 90, updated_at: eventAt, state: eventState }),
      },
    };
    const result = await service.ingestGithubWebhook(delivery);

    expect(rows[0].state).toBe(expected);
    expect(result.contradicted).toBe(contradicted);

    // A brain that restarts half-way gets its saved deliveries again: still not news.
    const readRows = db.get.getMockImplementation()!;
    db.get.mockImplementation((sql: string, params?: unknown[]) =>
      String(sql).includes("from github_webhook_deliveries") ? { id: "saved", status: "processed" } : readRows(sql, params));
    const sentAgain = await service.ingestGithubWebhook(delivery);
    expect(sentAgain.duplicate).toBe(true);
    expect(sentAgain.contradicted).toBe(contradicted);
  });

  /**
   * A CI run delivers dozens of `check_run` webhooks in a few seconds. One
   * full-list `prs-updated` for each put megabytes on the runtime event stream
   * and made a remote desktop's RPC channel close again and again.
   */
  it("folds a burst of check_run webhooks into one PR update", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow({ github_pr_number: 90, head_branch: "my-feature" })]);
    const { service } = buildService({ db, laneService: makeLaneService([]) });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      for (let index = 0; index < 20; index += 1) {
        const result = await service.ingestGithubWebhook({
          eventName: "check_run",
          deliveryId: `check-run-${index}`,
          payload: {
            action: "completed",
            repository: {
              full_name: `${REPO.owner}/${REPO.name}`,
              owner: { login: REPO.owner },
              name: REPO.name,
            },
            check_run: {
              pull_requests: [{
                number: 90,
                head: { ref: "my-feature", repo: { owner: { login: REPO.owner }, name: REPO.name } },
                base: { ref: "main", repo: { owner: { login: REPO.owner }, name: REPO.name } },
              }],
            },
          },
        });
        expect(result.linkedPrIds).toEqual(["pr-row-1"]);
      }
      expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(0);
      vi.runOnlyPendingTimers();
      expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // A burst ends in one event once it goes quiet, but a stream that never goes
  // quiet (a long CI run) must still refresh consumers every 2 s.
  it("restarts the quiet window on each delivery and still emits within 2 s of a steady stream", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow({ github_pr_number: 90, head_branch: "my-feature" })]);
    const { service } = buildService({ db, laneService: makeLaneService([]) });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const deliver = (index: number) => service.ingestGithubWebhook({
      eventName: "check_run",
      deliveryId: `steady-${index}`,
      payload: {
        action: "completed",
        repository: { full_name: `${REPO.owner}/${REPO.name}`, owner: { login: REPO.owner }, name: REPO.name },
        check_run: {
          pull_requests: [{
            number: 90,
            head: { ref: "my-feature", repo: { owner: { login: REPO.owner }, name: REPO.name } },
            base: { ref: "main", repo: { owner: { login: REPO.owner }, name: REPO.name } },
          }],
        },
      },
    });
    const updates = () => events.filter((event: any) => event.type === "prs-updated").length;

    // One delivery every 400 ms: each restarts the 500 ms quiet window.
    for (let index = 0; index < 4; index += 1) {
      await deliver(index);
      vi.advanceTimersByTime(400);
    }
    expect(updates()).toBe(0);
    await deliver(4);
    vi.advanceTimersByTime(400);
    // 2 s after the first delivery, the stream still gets one event.
    expect(updates()).toBe(1);

    // After the stream stops, the quiet window ends the burst.
    await deliver(5);
    vi.advanceTimersByTime(499);
    expect(updates()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(updates()).toBe(2);
  });

  // The coalesced event fires from a timer. The project runtime can close its
  // database inside the window, and a throw from a timer callback exits the
  // brain.
  it("logs, not throws, when the coalesced PR update fires after the database closed", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow({ github_pr_number: 90, head_branch: "my-feature" })]);
    const { service, logger } = buildService({ db, laneService: makeLaneService([]) });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await service.ingestGithubWebhook({
        eventName: "check_run",
        deliveryId: "check-run-closed-db",
        payload: {
          action: "completed",
          repository: { full_name: `${REPO.owner}/${REPO.name}`, owner: { login: REPO.owner }, name: REPO.name },
          check_run: {
            pull_requests: [{
              number: 90,
              head: { ref: "my-feature", repo: { owner: { login: REPO.owner }, name: REPO.name } },
              base: { ref: "main", repo: { owner: { login: REPO.owner }, name: REPO.name } },
            }],
          },
        },
      });
      db.all.mockImplementation(() => {
        throw new Error("database is not open");
      });
      expect(() => vi.runOnlyPendingTimers()).not.toThrow();
      expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith("prs.coalesced_update_failed", { error: "database is not open" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconciles and transactionally replaces the whole GitHub stack after a stacked webhook", async () => {
    const db = makeMockDb();
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        expect(args.path).toBe(`/repos/${REPO.owner}/${REPO.name}/stacks/18`);
        return {
          data: {
            id: 5018,
            number: 18,
            node_id: "STACK_node18",
            base: { ref: "main" },
            open: true,
            created_at: "2026-07-30T10:00:00Z",
            pull_requests: [
              {
                number: 90,
                state: "open",
                draft: false,
                merged_at: null,
                head: { ref: "stack/core", sha: "sha-core" },
              },
              {
                number: 91,
                state: "open",
                draft: true,
                merged_at: null,
                head: { ref: "stack/ui", sha: "sha-ui" },
              },
            ],
          },
        };
      }),
    });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-stacked",
      payload: {
        action: "stacked",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        stack: {
          id: 5018,
          number: 18,
          size: 2,
          position: 1,
          base: { ref: "main", sha: "sha-main" },
        },
        pull_request: makeGitHubPull({
          number: 90,
          stack: {
            id: 5018,
            number: 18,
            size: 2,
            position: 1,
            base: { ref: "main", sha: "sha-main" },
          },
        }),
      },
    });
    await flushMicrotasks();

    expect(result).toEqual(expect.objectContaining({
      processed: true,
      githubPrNumber: 90,
    }));
    expect(githubService.apiRequest).toHaveBeenCalledTimes(1);
    expect(db.run).toHaveBeenCalledWith("begin immediate");
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stacks"),
      expect.arrayContaining(["proj-1", REPO.owner, REPO.name, 18, "5018", "STACK_node18", "main"]),
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("delete from github_pr_stack_entries"),
      ["proj-1", REPO.owner, REPO.name, 18],
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("github_pr_number = ?"),
      ["proj-1", REPO.owner, REPO.name, 91, 18],
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stack_entries"),
      expect.arrayContaining(["proj-1", REPO.owner, REPO.name, 18, 91, 2, "open", 1]),
    );
    expect(db.run).toHaveBeenCalledWith("commit");
  });

  it("atomically reconciles the repository when a pull request moves between stacks", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_pr_stack_entries")) {
        return { github_stack_number: 17 };
      }
      return null;
    });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        throw new Error(`Unexpected item stack read: ${args.path}`);
      }),
      stackApiRequest: vi.fn(async () => ({
        data: [
          {
            id: 5017,
            number: 17,
            base: { ref: "main" },
            open: true,
            created_at: "2026-07-30T09:00:00Z",
            pull_requests: [{
              number: 89,
              state: "open",
              draft: false,
              merged_at: null,
              head: { ref: "stack/remaining", sha: "sha-remaining" },
            }],
          },
          {
            id: 5018,
            number: 18,
            base: { ref: "main" },
            open: true,
            created_at: "2026-07-30T10:00:00Z",
            pull_requests: [{
              number: 90,
              state: "open",
              draft: false,
              merged_at: null,
              head: { ref: "stack/moved", sha: "sha-moved" },
            }],
          },
        ],
        linkHeader: null,
      })),
    });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-restacked",
      payload: {
        action: "stacked",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeGitHubPull({
          number: 90,
          stack: {
            id: 5018,
            number: 18,
            size: 1,
            position: 1,
            base: { ref: "main", sha: "sha-main" },
          },
        }),
      },
    });

    expect(githubService.apiRequest).not.toHaveBeenCalledWith(expect.objectContaining({
      path: `/repos/${REPO.owner}/${REPO.name}/stacks/18`,
    }));
    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      query: { per_page: 100, page: 1 },
    });
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("delete from github_pr_stacks"),
      ["proj-1", REPO.owner, REPO.name],
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stacks"),
      expect.arrayContaining([17, "5017", "main", 1]),
    );
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stacks"),
      expect.arrayContaining([18, "5018", "main", 1]),
    );
  });

  it("reconciles a previously known stack when a later PR webhook omits stack metadata", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_pr_stack_entries")) {
        return { github_stack_number: 18 };
      }
      return null;
    });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => ({
        data: {
          id: 5018,
          number: 18,
          base: { ref: "main" },
          open: false,
          created_at: "2026-07-30T10:00:00Z",
          pull_requests: [
            {
              number: 90,
              state: "closed",
              draft: false,
              merged_at: "2026-07-30T12:00:00Z",
              head: { ref: "stack/core", sha: "sha-core" },
            },
          ],
        },
      })),
    });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-merged",
      payload: {
        action: "closed",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeGitHubPull({
          number: 90,
          state: "closed",
          merged_at: "2026-07-30T12:00:00Z",
        }),
      },
    });
    await flushMicrotasks();

    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks/18`,
    });
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_stacks"),
      expect.arrayContaining([18, "5018", "main", 0]),
    );
  });

  it("falls back to the repository list when a known stack has dissolved", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_pr_stack_entries")) {
        return { github_stack_number: 18 };
      }
      return null;
    });
    const apiRequest = vi.fn().mockRejectedValueOnce(new Error("Not Found"));
    const stackApiRequest = vi.fn().mockResolvedValueOnce({ data: [], linkHeader: null });
    const githubService = makeGithubService({ apiRequest, stackApiRequest });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-unstacked",
      payload: {
        action: "synchronize",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeGitHubPull({ number: 90, stack: null }),
      },
    });

    expect(result.processed).toBe(true);
    expect(githubService.apiRequest).toHaveBeenNthCalledWith(2, {
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      query: { per_page: 100, page: 1 },
    });
    expect(stackApiRequest).toHaveBeenCalledWith({
      method: "GET",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      query: { per_page: 100, page: 1 },
    });
    expect(db.run).toHaveBeenCalledWith("begin immediate");
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("delete from github_pr_stacks"),
      ["proj-1", REPO.owner, REPO.name],
    );
    expect(db.run).toHaveBeenCalledWith("commit");
  });

  it("keeps a webhook processed when both stack reconciliation reads fail", async () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      if (String(sql).includes("from github_pr_stack_entries")) {
        return { github_stack_number: 18 };
      }
      return null;
    });
    const apiRequest = vi.fn().mockRejectedValueOnce(new Error("Stack read timed out"));
    const stackApiRequest = vi.fn().mockRejectedValueOnce(new Error("Repository stack list timed out"));
    const githubService = makeGithubService({ apiRequest, stackApiRequest });
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-stack-read-failed",
      payload: {
        action: "synchronize",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeGitHubPull({ number: 90, stack: null }),
      },
    });

    expect(result.processed).toBe(true);
    expect(githubService.apiRequest).toHaveBeenCalledTimes(2);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(stackApiRequest).toHaveBeenCalledTimes(1);
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("raw_payload_json = null"),
      expect.arrayContaining(["processed"]),
    );
  });

  it("creates a GitHub stack from pull requests ordered bottom to top", async () => {
    const db = makeMockDb();
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => ({
        data: {
          id: 5019,
          number: 19,
          node_id: "STACK_node19",
          base: { ref: "main" },
          open: true,
          created_at: "2026-07-30T13:00:00Z",
          pull_requests: [
            {
              number: 964,
              state: "open",
              draft: false,
              merged_at: null,
              head: { ref: "ade/github-stacked-prs-core", sha: "sha-core" },
            },
            {
              number: 965,
              state: "open",
              draft: false,
              merged_at: null,
              head: { ref: "ade/github-stacked-prs-cli", sha: "sha-cli" },
            },
          ],
        },
      })),
    });
    const { service } = buildService({ db, githubService });

    const stack = await service.createGithubStack({
      repo: REPO,
      pullRequests: [964, 965],
    });

    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "POST",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks`,
      body: { pull_requests: [964, 965] },
    });
    expect(stack).toEqual(expect.objectContaining({
      number: 19,
      entries: [
        expect.objectContaining({ githubPrNumber: 964, position: 1 }),
        expect.objectContaining({ githubPrNumber: 965, position: 2 }),
      ],
    }));
  });

  it("rejects fractional pull request numbers before calling GitHub", async () => {
    const githubService = makeGithubService();
    const { service } = buildService({ githubService });

    await expect(service.createGithubStack({
      repo: REPO,
      pullRequests: [964, 965.5],
    })).rejects.toThrow("2 to 100 distinct pull request numbers");
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  it("removes a dissolved GitHub stack after unstack returns no content", async () => {
    const db = makeMockDb();
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => ({
        data: {},
        response: new Response(null, { status: 204 }),
      })),
    });
    const { service } = buildService({ db, githubService });

    await expect(service.unstackGithubStack({
      repo: REPO,
      stackNumber: 19,
    })).resolves.toBeNull();

    expect(githubService.apiRequest).toHaveBeenCalledWith({
      method: "POST",
      path: `/repos/${REPO.owner}/${REPO.name}/stacks/19/unstack`,
    });
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("delete from github_pr_stacks"),
      ["proj-1", REPO.owner, REPO.name, 19],
    );
  });

  it("emits a PR update when an unmapped pull request changes its projection", async () => {
    const db = makeMockDb();
    const { service } = buildService({ db, laneService: makeLaneService([]) });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const result = await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-unmapped",
      payload: {
        action: "opened",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeUnmappedBranchPull(),
      },
    });

    expect(result).toEqual(expect.objectContaining({
      processed: true,
      duplicate: false,
      githubPrNumber: 404,
      linkedPrIds: [],
    }));
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_projections"),
      expect.arrayContaining([REPO.owner, REPO.name, 404]),
    );
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    expect(events).toContainEqual(expect.objectContaining({
      type: "prs-updated",
      prs: [],
    }));
  });

  it("invalidates exact state totals and refreshes them on the projected webhook read", async () => {
    let countRequests = 0;
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/graphql") {
          countRequests += 1;
          return {
            data: {
              data: {
                repository: {
                  open: { totalCount: 1 },
                  merged: { totalCount: countRequests },
                  closed: { totalCount: 0 },
                },
              },
            },
          };
        }
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: [makeGitHubPull()] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const projectionRow = {
      project_id: "proj-1", repo_owner: REPO.owner, repo_name: REPO.name,
      github_pr_number: 404, github_node_id: "PR_projection_404",
      github_url: "https://github.com/test-owner/test-repo/pull/404",
      title: "Projected PR", state: "merged", is_draft: 0,
      base_branch: "main", head_branch: "feature/unmapped",
      head_repo_owner: REPO.owner, head_repo_name: REPO.name,
      head_sha: "head-sha", base_sha: "base-sha", author: "octocat",
      labels_json: "[]", is_bot: 0, comment_count: 0,
      created_at: "2026-05-01T00:00:00Z", updated_at: "2026-05-02T00:00:00Z",
      synced_at: "2026-05-02T00:00:01Z", last_event_name: "pull_request",
      last_delivery_id: "delivery-counts",
    };
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) =>
      String(sql).includes("from github_pr_projections") ? [projectionRow] : []);
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });

    const first = await service.getGithubSnapshot({ force: true, includeStateCounts: true });
    expect(first.history?.repoPullRequestCounts?.merged).toBe(1);

    await service.ingestGithubWebhook({
      eventName: "pull_request",
      deliveryId: "delivery-count-refresh",
      payload: {
        action: "closed",
        repository: {
          full_name: `${REPO.owner}/${REPO.name}`,
          owner: { login: REPO.owner },
          name: REPO.name,
        },
        pull_request: makeUnmappedBranchPull({ state: "closed", merged_at: "2026-05-03T00:00:00Z" }),
      },
    });

    const refreshed = await service.getGithubSnapshot({
      includeStateCounts: true,
      revalidate: false,
    });
    expect(refreshed.history?.repoPullRequestCounts?.merged).toBe(2);
    expect(countRequests).toBe(2);
  });
});

describe("prService.listWithConflicts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("batches conflict analysis against all active lanes, including non-PR peers", async () => {
    const prLane = makeFakeLane({ id: "lane-pr", name: "PR lane" });
    const peerLane = makeFakeLane({ id: "lane-peer", name: "Peer lane" });
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      if (String(sql).includes("from pull_requests")) {
        return [makePrRow({ id: "pr-1", lane_id: "lane-pr" })];
      }
      return [];
    });
    const conflictService = {
      getBatchAssessment: vi.fn(async () => ({
        lanes: [
          { laneId: "lane-pr", status: "conflict-predicted", overlappingFileCount: 1 },
          { laneId: "lane-peer", status: "clean", overlappingFileCount: 1 },
        ],
        matrix: [
          { laneAId: "lane-pr", laneBId: "lane-peer", riskLevel: "high", overlapCount: 1 },
        ],
        overlaps: [
          { laneAId: "lane-pr", laneBId: "lane-peer", files: ["src/shared.ts"] },
        ],
      })),
    };
    const laneService = makeLaneService([prLane, peerLane]);
    const { service } = buildService({ db, laneService, conflictService });

    const rows = await service.listWithConflicts({ includeConflictAnalysis: true });

    expect(laneService.list).toHaveBeenCalledWith({ includeArchived: false, includeStatus: false });
    expect(conflictService.getBatchAssessment).toHaveBeenCalledWith({ lanes: [prLane, peerLane] });
    expect(rows[0]?.conflictAnalysis).toEqual(expect.objectContaining({
      prId: "pr-1",
      laneId: "lane-pr",
      riskLevel: "high",
      overlapCount: 1,
      conflictPredicted: true,
      peerConflicts: [
        {
          peerId: "lane-peer",
          peerName: "Peer lane",
          riskLevel: "high",
          overlapFiles: ["src/shared.ts"],
        },
      ],
    }));
  });

  it("logs when batched conflict analysis falls back to null results", async () => {
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      if (String(sql).includes("from pull_requests")) {
        return [makePrRow({ id: "pr-1", lane_id: "lane-pr" })];
      }
      return [];
    });
    const conflictService = {
      getBatchAssessment: vi.fn(async () => {
        throw new Error("batch failed");
      }),
    };
    const { service, logger } = buildService({
      db,
      laneService: makeLaneService([makeFakeLane({ id: "lane-pr" })]),
      conflictService,
    });

    const rows = await service.listWithConflicts({ includeConflictAnalysis: true });

    expect(rows[0]?.conflictAnalysis).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith("prs.batch_conflict_analysis_failed", { error: "batch failed" });
  });

  it("defaults to listing PRs without conflict analysis", async () => {
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      if (String(sql).includes("from pull_requests")) {
        return [makePrRow({ id: "pr-1", lane_id: "lane-pr" })];
      }
      return [];
    });
    const conflictService = {
      getBatchAssessment: vi.fn(async () => ({ lanes: [], matrix: [], overlaps: [] })),
    };
    const { service } = buildService({
      db,
      laneService: makeLaneService([makeFakeLane({ id: "lane-pr" })]),
      conflictService,
    });

    const rows = await service.listWithConflicts();

    expect(rows[0]?.conflictAnalysis).toBeNull();
    expect(conflictService.getBatchAssessment).not.toHaveBeenCalled();
  });

  it("includes cached GitHub mergeability fields in list rows", async () => {
    const db = makeMockDb();
    db.all.mockImplementation((sql: string) => {
      if (String(sql).includes("from pull_requests")) {
        return [makePrRow({ id: "pr-1", lane_id: "lane-pr", merge_conflicts: 1, behind_base_by: 3 })];
      }
      return [];
    });
    const { service } = buildService({ db });

    const rows = await service.listWithConflicts();

    expect(rows[0]).toEqual(expect.objectContaining({
      mergeConflicts: true,
      behindBaseBy: 3,
      conflictAnalysis: null,
    }));
  });
});

describe("prService.getStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the previous checks rollup when the check-runs fetch fails", async () => {
    // ADE-135: `bestEffort` turns a 403/rate-limit on /check-runs into `[]`,
    // which is byte-identical to "this commit has no checks". Recomputing from
    // that flipped a green PR to `not_run` and persisted it — and the row
    // replicates to iOS, so a transient GitHub blip became a durable lie.
    const row = makePrRow({
      id: "pr-fetchfail",
      github_pr_number: 91,
      checks_status: "passing",
      checks_reason: null,
    });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    let checkRunCalls = 0;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/91") {
          return {
            data: makeGitHubPull({
              number: 91,
              html_url: row.github_url,
              title: row.title,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          checkRunCalls += 1;
          throw new Error("403 rate limit exceeded");
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/91/reviews") return { data: [] };
        if (args.path.includes("/compare/")) return { data: { behind_by: 0 } };
        if (args.path.includes("/rules/branches/")) return { data: [] };
        if (args.path.includes("/protection")) return { data: {} };
        if (args.method === "POST" && args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "WRITE",
                  pullRequest: {
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "CLEAN",
                    reviewDecision: null,
                    headRefOid: "head-sha",
                    baseRef: { branchProtectionRule: null },
                    latestOpinionatedReviews: { nodes: [] },
                  },
                },
              },
            },
          };
        }
        return { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-fetchfail");

    expect(checkRunCalls, "check-runs must actually have been attempted").toBe(1);
    expect(status.checksStatus).toBe("passing");
    expect(status.checksStatus).not.toBe("not_run");
  });

  it("returns promptly without polling when GitHub mergeability is unknown", async () => {
    // getStatus must stay cheap so the renderer can re-poll: it does NOT block on
    // the long mergeability wait. When mergeability is still unknown it flags
    // `mergeabilityComputing` and returns after a single fetch.
    const row = makePrRow({ id: "pr-status", github_pr_number: 90 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    let pullFetches = 0;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          pullFetches += 1;
          return {
            data: makeGitHubPull({
              number: 90,
              html_url: row.github_url,
              title: row.title,
              mergeable: null,
              mergeable_state: "unknown",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
          return { data: [] };
        }
        if (args.path === "/repos/test-owner/test-repo/compare/base-sha...head-sha") {
          return { data: { behind_by: 2 } };
        }
        // Authoritative merge box still computing.
        if (args.method === "POST" && args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "WRITE",
                  pullRequest: {
                    mergeable: "UNKNOWN",
                    mergeStateStatus: "UNKNOWN",
                    reviewDecision: null,
                    headRefOid: "head-sha",
                    baseRef: { branchProtectionRule: null },
                    latestOpinionatedReviews: { nodes: [] },
                  },
                },
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-status");

    expect(pullFetches).toBe(1);
    expect(status).toEqual(expect.objectContaining({
      behindBaseBy: 2,
      mergeStateStatus: "unknown",
      mergeabilityComputing: true,
      isMergeable: false,
    }));
  });

  it("maps the authoritative GraphQL merge box into status", async () => {
    const row = makePrRow({ id: "pr-mergebox", github_pr_number: 95 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/95") {
          return {
            data: makeGitHubPull({
              number: 95,
              html_url: row.github_url,
              title: row.title,
              // REST mergeable disagrees; GraphQL merge box should win.
              mergeable: false,
              mergeable_state: "blocked",
              head: { ref: "my-feature", sha: "head-95" },
              base: { ref: "main", sha: "base-95" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-95/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-95/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/95/reviews") {
          return { data: [] };
        }
        if (args.path === "/repos/test-owner/test-repo/compare/base-95...head-95") {
          return { data: { behind_by: 0 } };
        }
        if (args.method === "POST" && args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "ADMIN",
                  pullRequest: {
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "UNSTABLE",
                    reviewDecision: "APPROVED",
                    headRefOid: "head-95",
                    baseRef: { branchProtectionRule: { requiredApprovingReviewCount: 1 } },
                    latestOpinionatedReviews: {
                      nodes: [{ state: "APPROVED" }, { state: "COMMENTED" }],
                    },
                  },
                },
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-mergebox");

    expect(status).toEqual(expect.objectContaining({
      mergeStateStatus: "unstable",
      reviewDecision: "approved",
      approvalsCount: 1,
      requiredApprovals: 1,
      canBypass: true,
      headSha: "head-95",
      mergeabilityComputing: false,
      // `unstable` is mergeable even though REST said blocked/false.
      isMergeable: true,
    }));
  });

  it("retries merge-state GraphQL without stack fields when the schema is unavailable", async () => {
    const row = makePrRow({ id: "pr-mergebox-fallback", github_pr_number: 97 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const graphqlQueries: string[] = [];
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string; body?: unknown }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/97") {
          return {
            data: makeGitHubPull({
              number: 97,
              html_url: row.github_url,
              title: row.title,
              mergeable: false,
              mergeable_state: "blocked",
              head: { ref: "my-feature", sha: "head-97" },
              base: { ref: "main", sha: "base-97" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-97/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-97/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/97/reviews") {
          return { data: [] };
        }
        if (args.path === "/repos/test-owner/test-repo/compare/base-97...head-97") {
          return { data: { behind_by: 0 } };
        }
        if (args.method === "POST" && args.path === "/graphql") {
          const query = String((args.body as { query?: unknown } | undefined)?.query ?? "");
          if (query.includes("AdePullRequestVisibility")) return VISIBILITY_NOTHING_HIDDEN;
          graphqlQueries.push(query);
          if (query.includes("stack { baseRefName }")) {
            throw new Error("Field 'stack' doesn't exist on type 'PullRequest'");
          }
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "WRITE",
                  pullRequest: {
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "CLEAN",
                    reviewDecision: null,
                    headRefOid: "head-97",
                    baseRefName: "main",
                    baseRef: { branchProtectionRule: null },
                    latestOpinionatedReviews: { nodes: [] },
                  },
                },
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-mergebox-fallback");

    expect(graphqlQueries).toHaveLength(2);
    expect(graphqlQueries[0]).toContain("stack { baseRefName }");
    expect(graphqlQueries[1]).not.toContain("stack { baseRefName }");
    expect(status).toEqual(expect.objectContaining({
      mergeStateStatus: "clean",
      isMergeable: true,
      headSha: "head-97",
    }));
  });

  it("uses the ultimate stack base for required approvals", async () => {
    const row = makePrRow({ id: "pr-stacked-mergebox", github_pr_number: 96 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    let graphqlCalls = 0;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string; body?: unknown }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/96") {
          return {
            data: makeGitHubPull({
              number: 96,
              html_url: row.github_url,
              title: row.title,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "stack/ui", sha: "head-96" },
              base: { ref: "stack/core", sha: "base-96" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-96/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-96/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/96/reviews") {
          return { data: [] };
        }
        if (args.path === "/repos/test-owner/test-repo/compare/base-96...head-96") {
          return { data: { behind_by: 0 } };
        }
        if (args.method === "POST" && args.path === "/graphql") {
          if (String((args.body as { query?: unknown } | undefined)?.query ?? "").includes("AdePullRequestVisibility")) {
            return VISIBILITY_NOTHING_HIDDEN;
          }
          graphqlCalls += 1;
          if (graphqlCalls === 1) {
            return {
              data: {
                data: {
                  repository: {
                    viewerPermission: "WRITE",
                    pullRequest: {
                      mergeable: "MERGEABLE",
                      mergeStateStatus: "CLEAN",
                      reviewDecision: null,
                      headRefOid: "head-96",
                      baseRefName: "stack/core",
                      baseRef: { branchProtectionRule: { requiredApprovingReviewCount: 0 } },
                      stack: { baseRefName: "main" },
                      latestOpinionatedReviews: { nodes: [] },
                    },
                  },
                },
              },
            };
          }
          expect(args.body).toEqual(expect.objectContaining({
            variables: expect.objectContaining({
              qualifiedName: "refs/heads/main",
            }),
          }));
          return {
            data: {
              data: {
                repository: {
                  ref: {
                    branchProtectionRule: { requiredApprovingReviewCount: 2 },
                  },
                },
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-stacked-mergebox");

    expect(graphqlCalls).toBe(2);
    expect(status.requiredApprovals).toBe(2);
  });

  it("keeps behindBaseBy unknown when GitHub compare fails", async () => {
    const row = makePrRow({ id: "pr-status-compare-failed", github_pr_number: 91 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/91") {
          return {
            data: makeGitHubPull({
              number: 91,
              html_url: row.github_url,
              title: row.title,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/91/reviews") {
          return { data: [] };
        }
        if (args.path === "/repos/test-owner/test-repo/compare/base-sha...head-sha") {
          throw new Error("compare unavailable");
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const status = await service.getStatus("pr-status-compare-failed");

    expect(status.behindBaseBy).toBeNull();
    const updateCall = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("update pull_requests")
      && String(sql).includes("behind_base_by")
    );
    const updateParams = updateCall?.[1] as unknown[] | undefined;
    expect(updateParams?.slice(-4, -2)).toEqual([1, null]);
  });
});

describe("prService.getStatus superseded cancelled checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * T3's fixture: a head can carry check runs from a workflow run that a newer
   * run of the same workflow superseded. The older run's CANCELLED check runs
   * stay in the check-runs payload beside the replacement run's passes, so a
   * read that trusts every row reports a false failure. GitHub re-runs CI on
   * an unchanged head for ready_for_review, a label, or a force-push back to
   * an earlier SHA.
   */
  const SUPERSEDED_CHECK_RUNS = [
    {
      id: 1001,
      name: "check",
      status: "completed",
      conclusion: "cancelled",
      app: { slug: "github-actions" },
      check_suite: { id: 900 },
      started_at: "2026-01-02T00:00:00Z",
      completed_at: "2026-01-02T00:04:00Z",
    },
    {
      id: 1002,
      name: "web browser tests (runner ${{ matrix.slice }} of 6)",
      status: "completed",
      conclusion: "cancelled",
      app: { slug: "github-actions" },
      check_suite: { id: 900 },
      started_at: "2026-01-02T00:00:00Z",
      completed_at: "2026-01-02T00:04:00Z",
    },
    {
      id: 1003,
      name: "check",
      status: "completed",
      conclusion: "success",
      app: { slug: "github-actions" },
      check_suite: { id: 901 },
      started_at: "2026-01-02T00:05:00Z",
      completed_at: "2026-01-02T00:06:00Z",
    },
    {
      id: 1004,
      name: "web browser tests (runner 1 of 6)",
      status: "completed",
      conclusion: "success",
      app: { slug: "github-actions" },
      check_suite: { id: 901 },
      started_at: "2026-01-02T00:05:00Z",
      completed_at: "2026-01-02T00:06:00Z",
    },
  ];

  const SUPERSEDED_WORKFLOW_RUNS = [
    { workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 900 },
    { workflow_id: 1, event: "pull_request", run_number: 42, check_suite_id: 901 },
  ];

  function buildSupersededChecksService(opts: {
    checkRuns?: any[];
    workflowRuns?: any[] | "throws";
    requiredContexts?: string[];
  } = {}) {
    const row = makePrRow({ id: "pr-superseded", github_pr_number: 90 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return {
            data: makeGitHubPull({
              number: 90,
              html_url: row.github_url,
              title: row.title,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          return { data: { check_runs: opts.checkRuns ?? SUPERSEDED_CHECK_RUNS } };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          if (opts.workflowRuns === "throws") throw new Error("GitHub API request failed (HTTP 502)");
          return { data: { workflow_runs: opts.workflowRuns ?? SUPERSEDED_WORKFLOW_RUNS } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") return { data: [] };
        if (args.path.includes("/compare/")) return { data: { behind_by: 0 } };
        if (args.path === "/repos/test-owner/test-repo/rules/branches/main") {
          return {
            data: (opts.requiredContexts ?? []).map((context) => ({
              type: "required_status_checks",
              parameters: { required_status_checks: [{ context }] },
            })),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/branches/main/protection") return { data: {} };
        if (args.method === "POST" && args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "WRITE",
                  pullRequest: {
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "CLEAN",
                    reviewDecision: null,
                    headRefOid: "head-sha",
                    baseRef: { branchProtectionRule: null },
                    latestOpinionatedReviews: { nodes: [] },
                  },
                },
              },
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    return buildService({ db, githubService });
  }

  const GH_ACTIONS = { slug: "github-actions" };
  const cancelledCheck = (id: number, name: string, suiteId: number) => ({
    id,
    name,
    status: "completed",
    conclusion: "cancelled",
    app: GH_ACTIONS,
    check_suite: { id: suiteId },
    started_at: "2026-01-02T00:00:00Z",
    completed_at: "2026-01-02T00:04:00Z",
  });
  const passedCheck = (id: number, name: string, suiteId: number) => ({
    id,
    name,
    status: "completed",
    conclusion: "success",
    app: GH_ACTIONS,
    check_suite: { id: suiteId },
    started_at: "2026-01-02T00:05:00Z",
    completed_at: "2026-01-02T00:06:00Z",
  });

  const cases: Array<{
    name: string;
    checkRuns: any[];
    workflowRuns: any[] | "throws";
    requiredContexts?: string[];
    expectedStatus: "passing" | "failing";
    /** Does a cancelled row survive into the Checks list? */
    cancelledRowRemains: boolean;
  }> = [
    {
      name: "does not fail a head whose cancelled check a newer run of the same workflow replaced",
      checkRuns: SUPERSEDED_CHECK_RUNS,
      workflowRuns: SUPERSEDED_WORKFLOW_RUNS,
      expectedStatus: "passing",
      cancelledRowRemains: false,
    },
    {
      // A re-run inside one workflow run keeps `run_number`, so the lineage
      // rule cannot see it; the newest row per name must decide for both the
      // rollup and the Checks list.
      name: "does not fail a head whose same-name check was re-run in the same workflow run",
      checkRuns: [
        cancelledCheck(2401, "build", 950),
        passedCheck(2402, "build", 950),
        passedCheck(2403, "test", 950),
      ],
      workflowRuns: [{ workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 950 }],
      expectedStatus: "passing",
      cancelledRowRemains: false,
    },
    {
      name: "keeps a cancelled check that belongs to the newest run of its lineage",
      checkRuns: [cancelledCheck(2001, "check", 910), passedCheck(2002, "build", 910)],
      workflowRuns: [{ workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 910 }],
      expectedStatus: "failing",
      cancelledRowRemains: true,
    },
    {
      name: "keeps a cancelled check whose newer run is a different workflow",
      checkRuns: [cancelledCheck(2101, "check", 920), passedCheck(2102, "other-job", 921)],
      workflowRuns: [
        { workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 920 },
        { workflow_id: 2, event: "pull_request", run_number: 42, check_suite_id: 921 },
      ],
      expectedStatus: "failing",
      cancelledRowRemains: true,
    },
    {
      name: "keeps a cancelled check whose newer run is a different event",
      checkRuns: [cancelledCheck(2201, "check", 930), passedCheck(2202, "other-job", 931)],
      workflowRuns: [
        { workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 930 },
        { workflow_id: 1, event: "push", run_number: 42, check_suite_id: 931 },
      ],
      expectedStatus: "failing",
      cancelledRowRemains: true,
    },
    {
      name: "keeps a required cancelled check the newer run does not re-report",
      checkRuns: [cancelledCheck(2301, "required-job", 940), passedCheck(2302, "other-job", 941)],
      workflowRuns: [
        { workflow_id: 1, event: "pull_request", run_number: 41, check_suite_id: 940 },
        { workflow_id: 1, event: "pull_request", run_number: 42, check_suite_id: 941 },
      ],
      requiredContexts: ["required-job"],
      expectedStatus: "failing",
      // The Checks list resolves the same branch protection the rollup does,
      // so it keeps the row too instead of showing an all-green tab.
      cancelledRowRemains: true,
    },
    {
      name: "keeps the first rollup when the workflow runs read fails",
      checkRuns: SUPERSEDED_CHECK_RUNS,
      workflowRuns: "throws",
      expectedStatus: "failing",
      // Without the runs read there is no lineage to judge the matrix row by.
      cancelledRowRemains: true,
    },
  ];

  it.each(cases)("$name", async ({ checkRuns, workflowRuns, requiredContexts, expectedStatus, cancelledRowRemains }) => {
    const { service } = buildSupersededChecksService({ checkRuns, workflowRuns, requiredContexts });

    const status = await service.getStatus("pr-superseded");
    expect(status.checksStatus).toBe(expectedStatus);

    // The Checks tab / activity / prWatch read the same payload through
    // getChecks; the superseded rows must not come back there either.
    const checks = await service.getChecks("pr-superseded");
    expect(checks.some((check) => check.conclusion === "cancelled")).toBe(cancelledRowRemains);
  });
});

describe("prService.refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeRefreshDb(rows: ReturnType<typeof makePrRow>[]) {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return rows.find((row) => row.id === params[0]) ?? null;
      }
      if (text.includes("from pull_requests") && text.includes("where lane_id = ?")) {
        return rows.find((row) =>
          row.lane_id === params[0]
          && row.project_id === params[1]
          && row.head_branch === params[2]
        ) ?? null;
      }
      return null;
    });
    db.all.mockImplementation((sql: string, params: unknown[]) => {
      if (String(sql).includes("from pull_requests") && String(sql).includes("where project_id = ?")) {
        return rows.filter((row) => row.project_id === params[0]);
      }
      return [];
    });
    return db;
  }

  function makeRefreshGithubService(failingPrNumbers = new Set<number>()) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        const path = args.path;
        const prMatch = path.match(/\/pulls\/(\d+)$/);
        if (prMatch) {
          const prNumber = Number(prMatch[1]);
          if (failingPrNumbers.has(prNumber)) {
            throw new Error(`refresh failed for #${prNumber}`);
          }
          return {
            data: makeGitHubPull({
              number: prNumber,
              title: `Fresh #${prNumber}`,
              head: { ref: `feature/pr-${prNumber}`, sha: `sha-${prNumber}` },
              additions: 10,
              deletions: 2,
            }),
          };
        }
        if (/\/commits\/sha-\d+\/status$/.test(path)) {
          return { data: { state: "success", statuses: [] } };
        }
        if (/\/commits\/sha-\d+\/check-runs$/.test(path)) {
          return { data: { check_runs: [] } };
        }
        if (/\/pulls\/\d+\/reviews$/.test(path)) {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API path: ${path}`);
      }),
    });
  }

  it("emits and syncs the existing projection only after a material change", async () => {
    const row = makePrRow({
      id: "pr-material",
      github_pr_number: 90,
      created_at: "2026-06-01T00:00:00Z",
    });
    const db = makeRefreshDb([row]);
    let merged = false;
    const githubCreatedAt = "2025-01-02T03:04:05Z";
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return {
            data: makeGitHubPull({
              number: 90,
              node_id: row.github_node_id,
              html_url: row.github_url,
              title: row.title,
              state: merged ? "closed" : "open",
              merged_at: merged ? "2026-07-15T00:00:00Z" : null,
              head: { ref: row.head_branch, sha: "head-sha-material" },
              base: { ref: row.base_branch },
              additions: row.additions,
              deletions: row.deletions,
              created_at: githubCreatedAt,
              updated_at: row.updated_at,
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha-material/status") {
          return { data: { state: "", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha-material/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });
    const events: unknown[] = [];
    service.setEventEmitter((event) => events.push(event));

    await service.refresh({ prId: row.id });

    expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(0);
    expect(db.run).not.toHaveBeenCalledWith(
      expect.stringContaining("update github_pr_projections"),
      expect.anything(),
    );
    const initialUpsert = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("update pull_requests") && String(sql).includes("created_at = ?")
    );
    // Positional, so it moves whenever upsertRow gains a column. The four
    // ADE-135 checks_reason/checks_missing_required params sit between
    // checks_status and review_status, pushing created_at from 15 to 19.
    expect(initialUpsert?.[1]?.[19]).toBe(githubCreatedAt);

    db.run.mockClear();
    merged = true;
    await service.refresh({ prId: row.id });

    expect(events.filter((event: any) => event.type === "prs-updated")).toHaveLength(1);
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("update github_pr_projections"),
      [
        "merged",
        0,
        row.title,
        row.updated_at,
        expect.any(String),
        "proj-1",
        REPO.owner,
        REPO.name,
        90,
      ],
    );
    expect(db.run).not.toHaveBeenCalledWith(
      expect.stringContaining("insert into github_pr_projections"),
      expect.anything(),
    );
  });

  it("logs and caches pending mergeability when retries are exhausted", async () => {
    vi.useFakeTimers();
    try {
      const row = makePrRow({ id: "pr-stale", github_pr_number: 90, merge_conflicts: 0 });
      const db = makeMockDb();
      installPullRequestRowStore(db, [row]);
      const githubService = makeGithubService({
        apiRequest: vi.fn(async (args: { path: string }) => {
          if (args.path === "/repos/test-owner/test-repo/pulls/90") {
            return {
              data: makeGitHubPull({
                number: 90,
                html_url: row.github_url,
                title: row.title,
                mergeable: null,
                mergeable_state: "unknown",
                head: { ref: "my-feature", sha: "head-sha" },
              }),
            };
          }
          if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
            return { data: { state: "success", statuses: [] } };
          }
          if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
            return { data: { check_runs: [] } };
          }
          if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
            return { data: [] };
          }
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }),
      });
      const { service, logger } = buildService({ db, githubService });

      const refreshPromise = service.refresh({ prId: "pr-stale" });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(3_500);
      await refreshPromise;

      expect(logger.warn).toHaveBeenCalledWith("prs.mergeability_poll_exhausted", {
        repo: "test-owner/test-repo",
        prNumber: 90,
        attempts: 4,
        mergeableState: "unknown",
      });
      const updateCall = db.run.mock.calls.find(([sql]: [unknown]) =>
        String(sql).includes("update pull_requests")
        && String(sql).includes("merge_conflicts")
        && String(sql).includes("behind_base_by")
      );
      const updateParams = updateCall?.[1] as unknown[] | undefined;
      expect(updateParams?.slice(-6)).toEqual([1, null, 0, null, "pr-stale", "proj-1"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for mergeability on terminal PR refreshes", async () => {
    const row = makePrRow({ id: "pr-merged", github_pr_number: 90, merge_conflicts: 0 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    let pullFetches = 0;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          pullFetches += 1;
          return {
            data: makeGitHubPull({
              number: 90,
              html_url: row.github_url,
              title: row.title,
              state: "closed",
              merged_at: "2026-01-03T00:00:00Z",
              mergeable: null,
              mergeable_state: "unknown",
              head: { ref: "my-feature", sha: "head-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          return { data: { check_runs: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service, logger } = buildService({ db, githubService });

    const refreshed = await service.refresh({ prId: "pr-merged" });

    expect(pullFetches).toBe(1);
    expect(githubService.apiRequest).toHaveBeenCalledTimes(1);
    expect(refreshed[0]).toEqual(expect.objectContaining({ id: "pr-merged", state: "merged" }));
    expect(logger.warn).not.toHaveBeenCalledWith("prs.mergeability_poll_exhausted", expect.anything());
  });

  it("keeps successful explicit PR refreshes when a sibling fails", async () => {
    const okRow = makePrRow({ id: "pr-ok", github_pr_number: 90 });
    const failingRow = makePrRow({ id: "pr-bad", github_pr_number: 91 });
    const { service, logger } = buildService({
      db: makeRefreshDb([okRow, failingRow]),
      githubService: makeRefreshGithubService(new Set([91])),
    });

    const refreshed = await service.refresh({ prIds: ["pr-ok", "pr-bad"] });

    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]).toEqual(expect.objectContaining({
      id: "pr-ok",
      githubPrNumber: 90,
      title: "Fresh #90",
    }));
    expect(logger.warn).toHaveBeenCalledWith("prs.refresh_failed", {
      prId: "pr-bad",
      error: "refresh failed for #91",
    });
  });

  it("rejects explicit multi-PR refreshes when every PR fails", async () => {
    const firstRow = makePrRow({ id: "pr-bad-1", github_pr_number: 91 });
    const secondRow = makePrRow({ id: "pr-bad-2", github_pr_number: 92 });
    const { service, logger } = buildService({
      db: makeRefreshDb([firstRow, secondRow]),
      githubService: makeRefreshGithubService(new Set([91, 92])),
    });

    await expect(service.refresh({ prIds: ["pr-bad-1", "pr-bad-2"] })).rejects.toThrow("refresh failed for #91");
    expect(logger.warn).toHaveBeenCalledWith("prs.refresh_failed", {
      prId: "pr-bad-1",
      error: "refresh failed for #91",
    });
    expect(logger.warn).toHaveBeenCalledWith("prs.refresh_failed", {
      prId: "pr-bad-2",
      error: "refresh failed for #92",
    });
  });

  function makeOutageGithubService(message: string) {
    return makeGithubService({
      apiRequest: vi.fn(async () => {
        throw new Error(message);
      }),
    });
  }

  it("reports a background sweep that failed because GitHub is unusable", async () => {
    // The poller derives its exponential backoff from whether a tick threw.
    // The sweep used to run through a best-effort helper that swallowed every
    // per-row failure, so an outage in which GitHub refused all of them still
    // read as a clean tick and the poller kept its normal cadence for the hour.
    const firstRow = makePrRow({ id: "pr-bad-1", github_pr_number: 91 });
    const secondRow = makePrRow({ id: "pr-bad-2", github_pr_number: 92 });
    const { service } = buildService({
      db: makeRefreshDb([firstRow, secondRow]),
      githubService: makeOutageGithubService("No server is currently available to service your request."),
    });

    await expect(service.refresh()).rejects.toThrow(/No server is currently available/);
  });

  it("reports a background sweep that failed because GitHub never answered", async () => {
    // A very common outage shape is requests that HANG rather than answer.
    // Those reject with a bare transport error carrying no classified
    // authFailure and matching none of GitHub's 5xx bodies — while each one has
    // already been counted against the quota.
    const row = makePrRow({ id: "pr-timeout", github_pr_number: 91 });
    const { service } = buildService({
      db: makeRefreshDb([row]),
      githubService: makeOutageGithubService(
        "GitHub API request timed out. Check network access on this machine.",
      ),
    });

    await expect(service.refresh()).rejects.toThrow(/timed out/);
  });

  it("does not report a sweep whose only stale row is individually unreachable", async () => {
    // Candidates are the rows whose `last_synced_at` is stale, and a row that
    // permanently 404s never refreshes it — so it becomes the ONLY candidate on
    // every later sweep. Treating "every row failed" as "GitHub is down" would
    // pin a perfectly healthy poller at max backoff forever.
    const goneRow = makePrRow({ id: "pr-gone", github_pr_number: 91 });
    const { service, logger } = buildService({
      db: makeRefreshDb([goneRow]),
      githubService: makeRefreshGithubService(new Set([91])),
    });

    await expect(service.refresh()).resolves.toEqual(expect.any(Array));
    expect(logger.warn).toHaveBeenCalledWith(
      "prs.background_refresh_rows_failed",
      expect.objectContaining({ error: "refresh failed for #91" }),
    );
  });

  it("keeps a background sweep successful when GitHub answered for any row", async () => {
    // Per-row tolerance is still right: one deleted or inaccessible PR must not
    // stop the sweep or put the poller on a backoff.
    const okRow = makePrRow({ id: "pr-ok", github_pr_number: 90 });
    const badRow = makePrRow({ id: "pr-bad", github_pr_number: 91 });
    const { service, logger } = buildService({
      db: makeRefreshDb([okRow, badRow]),
      githubService: makeRefreshGithubService(new Set([91])),
    });

    await expect(service.refresh()).resolves.toEqual(expect.any(Array));
    expect(logger.warn).toHaveBeenCalledWith("prs.refresh_failed", {
      prId: "pr-bad",
      error: "refresh failed for #91",
    });
  });

  function countPullReads(githubService: ReturnType<typeof makeGithubService>, prNumber: number): number {
    return (githubService.apiRequest as any).mock.calls
      .filter(([args]: [{ path: string }]) => args.path.endsWith(`/pulls/${prNumber}`))
      .length;
  }

  it("stops re-reading a row whose background read keeps failing", async () => {
    const goneRow = makePrRow({ id: "pr-gone", github_pr_number: 91, state: "open" });
    const okRow = makePrRow({ id: "pr-ok", github_pr_number: 90, state: "open" });
    const githubService = makeRefreshGithubService(new Set([91]));
    const { service } = buildService({ db: makeRefreshDb([goneRow, okRow]), githubService });

    await service.refresh({ background: true });
    await service.refresh({ background: true });

    // The permanently failing row is inside its cooldown on the second sweep.
    expect(countPullReads(githubService, 91)).toBe(1);
    // The healthy stale sibling is still read every sweep.
    expect(countPullReads(githubService, 90)).toBe(2);
  });

  it("clears a row's backoff after a requested read succeeds", async () => {
    const row = makePrRow({ id: "pr-flaky", github_pr_number: 91, state: "open" });
    const failing = new Set([91]);
    const githubService = makeRefreshGithubService(failing);
    const { service } = buildService({ db: makeRefreshDb([row]), githubService });

    await service.refresh({ background: true });
    expect(countPullReads(githubService, 91)).toBe(1);

    failing.clear();
    await service.refresh({ prId: "pr-flaky" });
    await service.refresh({ background: true });

    expect(countPullReads(githubService, 91)).toBe(3);
  });

  it("does not arm the per-row ladder for a rate-limited failure", async () => {
    const row = makePrRow({ id: "pr-limited", github_pr_number: 91, state: "open" });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => {
        const error = new Error("rate limited") as Error & { rateLimitResetAtMs?: number };
        error.rateLimitResetAtMs = Date.now() + 60_000;
        throw error;
      }),
    });
    const { service } = buildService({ db: makeRefreshDb([row]), githubService });

    await service.refresh({ background: true });
    await service.refresh({ background: true });

    // Rate limits stay on the global pause machinery, not the per-row ladder.
    expect(countPullReads(githubService, 91)).toBe(2);
  });

  it("still rethrows a GitHub-wide failure from a background sweep", async () => {
    const row = makePrRow({ id: "pr-outage", github_pr_number: 91, state: "open" });
    const { service } = buildService({
      db: makeRefreshDb([row]),
      githubService: makeOutageGithubService("No server is currently available to service your request."),
    });

    await expect(service.refresh({ background: true })).rejects.toThrow(/No server is currently available/);
  });

  it("still rejects explicit single-PR refresh failures", async () => {
    const failingRow = makePrRow({ id: "pr-bad", github_pr_number: 91 });
    const { service, logger } = buildService({
      db: makeRefreshDb([failingRow]),
      githubService: makeRefreshGithubService(new Set([91])),
    });

    await expect(service.refresh({ prId: "pr-bad" })).rejects.toThrow("refresh failed for #91");
    expect(logger.warn).toHaveBeenCalledWith("prs.refresh_failed", {
      prId: "pr-bad",
      error: "refresh failed for #91",
    });
  });
});

describe("prService.linkToLane", () => {
  it("stores GitHub creation time while preserving link-time update semantics", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
    try {
      const db = makeMockDb();
      installPullRequestRowStore(db);
      const githubCreatedAt = "2024-03-04T05:06:07Z";
      const pull = makeGitHubPull({
        number: 90,
        node_id: "PR_linked_90",
        html_url: "https://github.com/test-owner/test-repo/pull/90",
        title: "Adopted PR",
        body: "",
        created_at: githubCreatedAt,
        updated_at: "2026-07-15T00:00:00Z",
        base: {
          ref: "main",
          repo: { owner: { login: REPO.owner }, name: REPO.name },
        },
        head: { ref: "my-feature" },
      });
      const githubService = makeGithubService({
        apiRequest: vi.fn(async (args: { method: string; path: string }) => {
          if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/90") {
            return { data: { ...pull } };
          }
          if (args.method === "PATCH" && args.path === "/repos/test-owner/test-repo/pulls/90") {
            return { data: { ...pull } };
          }
          if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
            return { data: [] };
          }
          throw new Error(`Unexpected GitHub API request: ${args.method} ${args.path}`);
        }),
      });
      const pullRequestGet = db.get.getMockImplementation();
      db.get.mockImplementation((sql: string, params: unknown[] = []) => {
        if (String(sql).includes("from terminal_sessions")) return { id: params[0] };
        return pullRequestGet?.(sql, params) ?? null;
      });
      const { service } = buildService({ db, githubService });

      await service.linkToLane({ laneId: LANE_ID, prUrlOrNumber: "90", sessionId: "chat-90" });

      const insertCall = db.run.mock.calls.find(([sql]: [unknown]) =>
        String(sql).includes("insert into pull_requests(")
      );
      expect(insertCall?.[1]?.[17]).toBe(githubCreatedAt);
      expect(insertCall?.[1]?.[18]).toBe("2026-07-16T12:00:00.000Z");
      const chatLinkInsert = db.run.mock.calls.find(([sql]: [unknown]) =>
        String(sql).includes("insert into pull_request_chat_sessions")
      );
      expect(chatLinkInsert?.[1]).toEqual(expect.arrayContaining(["chat-90"]));
    } finally {
      vi.useRealTimers();
    }
  });

  // "Link a PR by number or URL" exists so a chat can reference a pull request
  // it did not open — including one another lane owns. The row keeps its owning
  // lane (rebase/settle and `selectLanePrs` key on that), so the ONLY thing
  // that makes such a PR visible to this chat is the chat-session edge. A guard
  // that required the row's lane to equal the requesting lane made the whole
  // feature a silent no-op: success returned, no edge written.
  it("links another lane's PR to the requesting chat without stealing the row's lane", async () => {
    const db = makeMockDb();
    const rows = installPullRequestRowStore(db, [
      makePrRow({
        id: "pr-cross-lane",
        lane_id: "lane-owner",
        github_pr_number: 90,
        head_branch: "colleague-branch",
      }),
    ]);
    const pull = makeGitHubPull({
      number: 90,
      node_id: "PR_cross_90",
      html_url: "https://github.com/test-owner/test-repo/pull/90",
      title: "A colleague's PR",
      body: "",
      base: {
        ref: "main",
        repo: { owner: { login: REPO.owner }, name: REPO.name },
      },
      head: { ref: "colleague-branch" },
    });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: { ...pull } };
        }
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API request: ${args.method} ${args.path}`);
      }),
    });
    const pullRequestGet = db.get.getMockImplementation();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from terminal_sessions")) return { id: params[0] };
      return pullRequestGet?.(sql, params) ?? null;
    });
    const { service } = buildService({ db, githubService });

    await service.linkToLane({ laneId: LANE_ID, prUrlOrNumber: "90", sessionId: "chat-cross" });

    const chatLinkInsert = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_request_chat_sessions")
    );
    expect(chatLinkInsert).toBeTruthy();
    // The EDGE carries the PR's own lane (GitHub stack members may be linked
    // from a chat on another lane)…
    expect(chatLinkInsert?.[1]?.[3]).toBe("lane-owner");
    expect(chatLinkInsert?.[1]?.[4]).toBe("chat-cross");
    // …while the row stays with the lane that opened the PR.
    expect(rows.find((row) => row.id === "pr-cross-lane")?.lane_id).toBe("lane-owner");
  });
});

describe("prService.getChecks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeChecksGithubService(fail: { status?: boolean; checkRuns?: boolean }) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          if (fail.status) throw new Error("GitHub API request failed (HTTP 503)");
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          if (fail.checkRuns) throw new Error("GitHub API request failed (HTTP 502)");
          return { data: { check_runs: [] } };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
  }

  function buildChecksService(fail: { status?: boolean; checkRuns?: boolean }) {
    const row = makePrRow({ id: "pr-checks", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => (
      String(sql).includes("from pull_requests") && String(sql).includes("where id = ?")
        ? (params[0] === row.id ? row : null)
        : null
    ));
    db.all.mockImplementation(() => []);
    return buildService({ db, githubService: makeChecksGithubService(fail) });
  }

  it("rejects when neither checks source could be read", async () => {
    // A failed fetch used to collapse to `[]`, which is byte-identical to "this
    // commit has no checks yet". The PR detail pane reads exactly that
    // distinction to decide whether CI has settled, so a swallowed failure held
    // its 5-second poll open for the whole 2026-08-17 GitHub outage and burned
    // the account's entire hourly quota. A total failure must be visible.
    const { service } = buildChecksService({ status: true, checkRuns: true });
    await expect(service.getChecks("pr-checks")).rejects.toThrow(/HTTP 50\d/);
  });

  it("returns what it could read when only one source failed", async () => {
    // Partial degradation still answers: one working source is more than
    // nothing, and blanking the Checks tab because half of GitHub is unhappy
    // would remove capability the user still has.
    const { service } = buildChecksService({ checkRuns: true });
    await expect(service.getChecks("pr-checks")).resolves.toEqual([]);
  });

  it("reports an authoritatively empty commit as empty, not as a failure", async () => {
    const { service } = buildChecksService({});
    await expect(service.getChecks("pr-checks")).resolves.toEqual([]);
  });
});

describe("prService.getDetailBundle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retains successful sidecars and snapshots when one detail read fails", async () => {
    const row = makePrRow({ id: "pr-detail-bundle", github_pr_number: 90 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return {
            data: makeGitHubPull({
              number: 90,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
          return { data: { state: "success", statuses: [] } };
        }
        if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
          return {
            data: {
              check_runs: [{
                id: 7,
                name: "CI",
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                app: { slug: "github-actions" },
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") {
          throw new Error("reviews temporarily unavailable");
        }
        if (args.path.includes("/compare/")) return { data: { behind_by: 0 } };
        if (args.method === "POST" && args.path === "/graphql") {
          return {
            data: {
              data: {
                repository: {
                  viewerPermission: "WRITE",
                  pullRequest: {
                    mergeable: "MERGEABLE",
                    mergeStateStatus: "CLEAN",
                    reviewDecision: null,
                    headRefOid: "head-sha",
                    baseRef: { branchProtectionRule: null },
                    latestOpinionatedReviews: { nodes: [] },
                  },
                },
              },
            },
          };
        }
        return { data: [] };
      }),
    });
    const { service } = buildService({ db, githubService });

    const bundle = await service.getDetailBundle(row.id);

    expect(bundle.status).toEqual(expect.objectContaining({ prId: row.id, checksStatus: "passing" }));
    expect(bundle.checks).toEqual([expect.objectContaining({ name: "CI", conclusion: "success" })]);
    expect(bundle.reviews).toEqual([]);
    expect(bundle.comments).toEqual([]);
    const snapshotWrite = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_request_snapshots(")
    );
    expect(snapshotWrite?.[1]?.[3]).toContain('"name":"CI"');
    expect(snapshotWrite?.[1]?.[4]).toBeNull();
  });
});

describe("prService.getActionRuns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("bounds action run history and only hydrates jobs for the newest runs", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const workflowRuns = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      name: `run-${index + 1}`,
      status: "completed",
      conclusion: "success",
      html_url: `https://github.com/test-owner/test-repo/actions/runs/${index + 1}`,
      created_at: `2026-01-01T00:${String(index).padStart(2, "0")}:00Z`,
      updated_at: `2026-01-01T00:${String(index).padStart(2, "0")}:30Z`,
    })).reverse();
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return { data: { workflow_runs: workflowRuns } };
        }
        const jobMatch = args.path.match(/\/actions\/runs\/(\d+)\/jobs$/);
        if (jobMatch) {
          const runId = Number(jobMatch[1]);
          return {
            data: {
              jobs: [{
                id: runId * 100,
                name: `job-${runId}`,
                status: "completed",
                conclusion: "success",
                steps: [],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const runs = await service.getActionRuns("pr-actions");

    expect(runs).toHaveLength(12);
    expect(runs[0]?.jobs).toHaveLength(1);
    expect(runs[5]?.jobs).toHaveLength(1);
    expect(runs[6]?.jobs).toHaveLength(0);
    const calls: Array<{ path: string; query?: Record<string, unknown> }> =
      (githubService.apiRequest as ReturnType<typeof vi.fn>).mock.calls.map((call: unknown[]) =>
        call[0] as { path: string; query?: Record<string, unknown> }
      );
    expect(calls.find((call) => call.path === "/repos/test-owner/test-repo/actions/runs")?.query).toEqual({
      head_sha: "head-sha",
      per_page: 12,
    });
    expect(calls.filter((call) => /\/actions\/runs\/\d+\/jobs$/.test(call.path)).map((call) => call.path)).toEqual([
      "/repos/test-owner/test-repo/actions/runs/20/jobs",
      "/repos/test-owner/test-repo/actions/runs/19/jobs",
      "/repos/test-owner/test-repo/actions/runs/18/jobs",
      "/repos/test-owner/test-repo/actions/runs/17/jobs",
      "/repos/test-owner/test-repo/actions/runs/16/jobs",
      "/repos/test-owner/test-repo/actions/runs/15/jobs",
    ]);
  });
});

describe("prService.getCheckLog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses to download a job log that does not belong to the requested PR", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7,
                name: "CI",
                status: "completed",
                conclusion: "failure",
                head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z",
                updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111,
                name: "build",
                status: "completed",
                conclusion: "failure",
                steps: [],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { service, logger } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 999 });

      expect(excerpt).toMatchObject({ jobId: 999, lines: [], htmlUrl: null });
      // A degraded read must not ship empty *defined* values for facts the
      // caller already holds: the renderer merges with `??` / a length check,
      // so `jobName: ""` and `steps: []` would replace the graph node's real
      // name and step list with nothing.
      expect("jobName" in excerpt).toBe(false);
      expect("steps" in excerpt).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith("prs.check_log_job_outside_pr", {
        prId: "pr-actions",
        jobId: 999,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("downloads the API redirect through credential fallback without authenticating the blob request", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { location: "https://pipelines.actions.githubusercontent.com/log.txt" },
    });
    const discardRedirectBody = vi.spyOn(redirectResponse, "arrayBuffer");
    const requestRawWithCredentialFallback = vi.fn(async () => redirectResponse);
    const githubService = makeGithubService({
      requestRawWithCredentialFallback,
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7,
                name: "CI",
                status: "completed",
                conclusion: "failure",
                head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z",
                updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111,
                name: "build",
                status: "completed",
                conclusion: "failure",
                steps: [{ number: 1, name: "test", status: "completed", conclusion: "failure" }],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("test failed\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { service } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 111 });

      expect(excerpt).toMatchObject({ jobId: 111, jobName: "build" });
      expect(requestRawWithCredentialFallback).toHaveBeenCalledWith({
        url: "https://api.github.com/repos/test-owner/test-repo/actions/jobs/111/logs",
        method: "GET",
        headers: { accept: "application/vnd.github+json" },
        redirect: "manual",
        signal: expect.any(AbortSignal),
        capability: "read",
        repo: REPO,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [blobUrl, blobInit] = fetchMock.mock.calls[0] ?? [];
      expect(String(blobUrl)).toBe("https://pipelines.actions.githubusercontent.com/log.txt");
      expect(blobInit).toEqual({
        method: "GET",
        signal: expect.any(AbortSignal),
      });
      expect(discardRedirectBody).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /**
   * The reported defect, at its source. A job that passed has no failing step,
   * and the parser — given no name and no `##[error]` — used to fall back to the
   * *last* log section, which on a green job is the `Post Run …` cleanup group.
   * So the drawer paid for a redirect plus a multi-megabyte blob download and
   * then showed `git version 2.43.0` under the words "failing step".
   *
   * Most jobs pass, so this is the common case: it must now cost zero log
   * requests, and answer from the step data the run already carried.
   */
  it("does not download a log for a job that passed, and answers with its steps", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const requestRawWithCredentialFallback = vi.fn();
    const githubService = makeGithubService({
      requestRawWithCredentialFallback,
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7,
                name: "CI",
                status: "completed",
                conclusion: "success",
                head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z",
                updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111,
                name: "build",
                status: "completed",
                conclusion: "success",
                started_at: "2026-07-27T11:55:00.000Z",
                completed_at: "2026-07-27T11:59:00.000Z",
                steps: [
                  {
                    number: 1, name: "Set up job", status: "completed", conclusion: "success",
                    started_at: "2026-07-27T11:55:00.000Z", completed_at: "2026-07-27T11:55:10.000Z",
                  },
                  {
                    number: 2, name: "Post Run actions/checkout@v4", status: "completed", conclusion: "success",
                    started_at: "2026-07-27T11:58:00.000Z", completed_at: "2026-07-27T11:59:00.000Z",
                  },
                ],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { service } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 111 });

      // Not one byte of log traffic: neither the API redirect nor the blob.
      expect(requestRawWithCredentialFallback).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();

      expect(excerpt).toMatchObject({
        jobId: 111,
        jobName: "build",
        jobState: "passed",
        jobConclusion: "success",
        // "we deliberately did not ask", never "we asked and got nothing".
        logStatus: "not-fetched",
        logUnavailableReason: null,
        failingStepName: null,
        failingStepNumber: null,
        stepTotal: 2,
        headline: null,
        lines: [],
      });
      expect(excerpt.steps?.map((step) => step.name))
        .toEqual(["Set up job", "Post Run actions/checkout@v4"]);
      expect(excerpt.htmlUrl)
        .toBe("https://github.com/test-owner/test-repo/actions/runs/7/job/111");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("downloads a passed job's log only when the caller explicitly asks", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { location: "https://pipelines.actions.githubusercontent.com/log.txt" },
    });
    const requestRawWithCredentialFallback = vi.fn(async () => redirectResponse);
    const githubService = makeGithubService({
      requestRawWithCredentialFallback,
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7, name: "CI", status: "completed", conclusion: "success", head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z", updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111, name: "build", status: "completed", conclusion: "success",
                steps: [{ number: 1, name: "Run npm test", status: "completed", conclusion: "success" }],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const fetchMock = vi.fn(async () => new Response(
      [
        "2026-07-27T11:01:00.0000000Z ##[group]Run npm test",
        "2026-07-27T11:01:40.0000000Z  Tests  413 passed (413)",
        "2026-07-27T11:01:41.0000000Z ##[endgroup]",
        "2026-07-27T11:02:00.0000000Z ##[group]Post Run actions/checkout@v4",
        "2026-07-27T11:02:00.0000002Z git version 2.43.0",
        "",
      ].join("\n"),
      { status: 200 },
    ));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { service } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 111, includeLog: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(excerpt.logStatus).toBe("excerpt");
      // No failing step exists, so this is honestly labelled a whole-log tail
      // rather than presented as the cleanup group's output.
      expect(excerpt.logScope).toBe("whole-log");
      expect(excerpt.lines.join("\n")).toContain("Tests  413 passed (413)");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not call a passed job's error-marked section its failing step", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { location: "https://pipelines.actions.githubusercontent.com/log.txt" },
    });
    const githubService = makeGithubService({
      requestRawWithCredentialFallback: vi.fn(async () => redirectResponse),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7, name: "CI", status: "completed", conclusion: "success", head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z", updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111, name: "build", status: "completed", conclusion: "success",
                steps: [{ number: 1, name: "Run npm test", status: "completed", conclusion: "success" }],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    // A green job whose log still carries an `##[error]` line — a retried step,
    // a tolerated lint warning. The parser's reverse error scan isolates that
    // section, but GitHub marked no failing step, so labelling it
    // "failing-step" would have the drawer name a failing step for a job that
    // passed. That is exactly the ambiguity `logScope` exists to remove.
    const fetchMock = vi.fn(async () => new Response(
      [
        "2026-07-27T11:01:00.0000000Z ##[group]Run npm test",
        "2026-07-27T11:01:20.0000000Z ##[error]flaky attempt 1 failed, retrying",
        "2026-07-27T11:01:40.0000000Z  Tests  413 passed (413)",
        "2026-07-27T11:01:41.0000000Z ##[endgroup]",
        "",
      ].join("\n"),
      { status: 200 },
    ));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { service } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 111, includeLog: true });

      expect(excerpt.logStatus).toBe("excerpt");
      expect(excerpt.jobState).toBe("passed");
      expect(excerpt.failingStepName).toBeNull();
      expect(excerpt.logScope).toBe("named-step");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("distinguishes a log it could not read from a log it did not ask for", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const githubService = makeGithubService({
      requestRawWithCredentialFallback: vi.fn(async () => { throw new Error("GitHub is down"); }),
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return { data: makeGitHubPull({ number: 90, head: { ref: "my-feature", sha: "head-sha" } }) };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs") {
          return {
            data: {
              workflow_runs: [{
                id: 7, name: "CI", status: "completed", conclusion: "failure", head_sha: "head-sha",
                html_url: "https://github.com/test-owner/test-repo/actions/runs/7",
                created_at: "2026-07-27T11:55:00.000Z", updated_at: "2026-07-27T11:59:00.000Z",
              }],
            },
          };
        }
        if (args.path === "/repos/test-owner/test-repo/actions/runs/7/jobs") {
          return {
            data: {
              jobs: [{
                id: 111, name: "build", status: "completed", conclusion: "failure",
                steps: [{ number: 1, name: "Run npm test", status: "completed", conclusion: "failure" }],
              }],
            },
          };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    vi.stubGlobal("fetch", vi.fn());
    try {
      const { service } = buildService({ db, githubService });

      const excerpt = await service.getCheckLog({ prId: "pr-actions", jobId: 111 });

      expect(excerpt.logStatus).toBe("unavailable");
      expect(excerpt.logUnavailableReason).toContain("couldn't download");
      // The job facts survive the log failure, so the drawer still has content.
      expect(excerpt.jobName).toBe("build");
      expect(excerpt.failingStepName).toBe("Run npm test");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("prService.rerunChecks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the Actions job endpoint for jobs and the Checks endpoint for check runs", async () => {
    const row = makePrRow({ id: "pr-actions", github_pr_number: 90 });
    const db = makeMockDb();
    db.get.mockImplementation((sql: string, params: unknown[]) => {
      const text = String(sql);
      if (text.includes("from pull_requests") && text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => ({ data: {} })),
    });
    const { service } = buildService({ db, githubService });

    await service.rerunChecks({ prId: "pr-actions", actionJobIds: [77] });
    await service.rerunChecks({ prId: "pr-actions", checkRunIds: [88] });

    const rerunCalls = githubService.apiRequest.mock.calls
      .map(([request]: [{ method?: string; path?: string; body?: unknown }]) => request)
      .filter((request: { method?: string; path?: string }) =>
        request.method === "POST" && (request.path?.includes("/rerun") || request.path?.includes("/rerequest"))
      );
    expect(rerunCalls).toEqual([
      {
        method: "POST",
        path: "/repos/test-owner/test-repo/actions/jobs/77/rerun",
        body: {},
      },
      {
        method: "POST",
        path: "/repos/test-owner/test-repo/check-runs/88/rerequest",
        body: {},
      },
    ]);
    expect(rerunCalls.some((request: { path?: string }) => request.path?.includes("check-runs/77"))).toBe(false);
    expect(rerunCalls.some((request: { path?: string }) => request.path?.includes("actions/jobs/88"))).toBe(false);
  });
});

describe("prService coordinate-based detail (unmapped PRs)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches detail / files / commits / action runs purely from GitHub without a DB row", async () => {
    // No row exists for these coordinates — db.get always returns null so any
    // accidental requireRow() call would throw "PR not found".
    const db = makeMockDb();
    db.get.mockImplementation(() => null);
    db.all.mockImplementation(() => []);

    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/up-owner/up-repo/pulls/77") {
          return {
            data: makeGitHubPull({
              number: 77,
              body: "Unmapped body",
              head: { ref: "fork-feature", sha: "head-sha" },
            }),
          };
        }
        if (args.path === "/repos/up-owner/up-repo/pulls/77/files") {
          return { data: [{ filename: "a.ts", status: "modified", additions: 1, deletions: 0 }] };
        }
        if (args.path === "/repos/up-owner/up-repo/pulls/77/commits") {
          // No top-level `author` (email not linked to a GitHub account) → the
          // commit avatar must fall back to a Gravatar identicon from the email.
          return { data: [{ sha: "abcdef1", commit: { message: "fix", author: { email: "Dev@Example.com", date: "2026-01-01T00:00:00Z" } } }] };
        }
        if (args.path === "/repos/up-owner/up-repo/actions/runs") {
          return { data: { workflow_runs: [] } };
        }
        if (/\/commits\/.+\/check-runs/.test(args.path)) {
          return { data: { check_runs: [] } };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });
    const coords = { repoOwner: "up-owner", repoName: "up-repo", githubPrNumber: 77 };

    const detail = await service.getDetailByGithub(coords);
    expect(detail.body).toBe("Unmapped body");
    // Synthetic stable id derived from coordinates.
    expect(detail.prId).toBe("gh:up-owner/up-repo#77");

    const files = await service.getFilesByGithub(coords);
    expect(files).toEqual([
      { filename: "a.ts", status: "modified", additions: 1, deletions: 0, patch: null, previousFilename: null },
    ]);

    const commits = await service.getCommitsByGithub(coords);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.shortSha).toBe("abcdef1");
    // Gravatar identicon fallback, keyed on the lowercased+trimmed email.
    const gravatarHash = createHash("md5").update("dev@example.com").digest("hex");
    expect(commits[0]?.author.avatarUrl).toBe(`https://www.gravatar.com/avatar/${gravatarHash}?d=identicon&s=80`);

    const runs = await service.getActionRunsByGithub(coords);
    expect(runs).toEqual([]);

    // requireRow would have thrown; reaching here proves the row was never required.
  });

  it("pages PR files at 30 so GitHub keeps every patch", async () => {
    const db = makeMockDb();
    db.get.mockImplementation(() => null);
    db.all.mockImplementation(() => []);
    const fileCalls: Array<{ path: string; query?: Record<string, unknown> }> = [];
    // A full page at 30 continues; GitHub withholds the patch for files at the
    // tail of a large page, so a 100-item page would return these as 0/0.
    const firstPage = Array.from({ length: 30 }, (_, index) => ({
      filename: `file-${index}.ts`,
      status: "modified",
      additions: 0,
      deletions: 0,
      patch: null,
    }));
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string; query?: Record<string, unknown> }) => {
        if (args.path === "/repos/up-owner/up-repo/pulls/77/files") {
          fileCalls.push(args);
          if (args.query?.page === 2) {
            return {
              data: [{
                filename: "last.ts",
                status: "modified",
                additions: 42,
                deletions: 28,
                patch: "@@ -1 +1 @@",
              }],
            };
          }
          return { data: firstPage };
        }
        throw new Error(`Unexpected GitHub API path: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const files = await service.getFilesByGithub({
      repoOwner: "up-owner",
      repoName: "up-repo",
      githubPrNumber: 77,
    });

    expect(fileCalls.map((call) => call.query)).toEqual([
      expect.objectContaining({ per_page: 30, page: 1 }),
      expect.objectContaining({ per_page: 30, page: 2 }),
    ]);
    expect(files).toHaveLength(31);
    expect(files.at(-1)).toMatchObject({
      filename: "last.ts",
      additions: 42,
      deletions: 28,
      patch: "@@ -1 +1 @@",
    });
  });

  it("sends one GitHub read per PR for a burst of detail reads, and answers a refusal with the last answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const db = makeMockDb();
      db.get.mockImplementation(() => null);
      db.all.mockImplementation(() => []);
      let refusing: (path: string) => boolean = () => false;
      let pullHead = "head-sha";
      const calls = new Map<string, number>();
      // Records each answer and refusal against one credential, as the GitHub service does.
      const credential = { source: "pat" as const, token: "burst-read-token", capabilities: ["read" as const], userLogin: "octo" };
      const githubService = makeGithubService({
        apiRequest: vi.fn(async (args: { path: string }) => {
          calls.set(args.path, (calls.get(args.path) ?? 0) + 1);
          if (refusing(args.path)) {
            const message = "API rate limit exceeded for user ID 7.";
            recordGithubOperationFailure(credential, { kind: "rate_limited", message, retryAt: null }, null);
            throw new GitHubRateLimitError(message, null);
          }
          recordGithubCredentialSuccess(credential, new Headers());
          if (args.path === "/repos/up-owner/up-repo/pulls/77") {
            return { data: makeGitHubPull({ number: 77, head: { ref: "f", sha: pullHead }, base: { ref: "main", sha: "base-sha" } }) };
          }
          if (args.path === "/repos/up-owner/up-repo/pulls/77/files") return { data: [{ filename: "a.ts", status: "modified" }] };
          if (args.path === "/repos/up-owner/up-repo/pulls/77/commits") return { data: [{ sha: "c1", commit: { message: "m" } }] };
          if (args.path === "/repos/up-owner/up-repo/actions/runs") return { data: { workflow_runs: [] } };
          if (/\/commits\/.+\/check-runs/.test(args.path)) return { data: { check_runs: [] } };
          throw new Error(`Unexpected GitHub API path: ${args.path}`);
        }),
      });
      const { service } = buildService({ db, githubService });
      const coords = { repoOwner: "up-owner", repoName: "up-repo", githubPrNumber: 77 };
      const open = () => Promise.all([
        service.getFilesByGithub(coords),
        service.getCommitsByGithub(coords),
        service.getActionRunsByGithub(coords),
      ]);

      // A pane that reopened twenty times while the first reads were answering.
      await Promise.all(Array.from({ length: 20 }, open));
      expect(calls.get("/repos/up-owner/up-repo/pulls/77/files")).toBe(1);
      expect(calls.get("/repos/up-owner/up-repo/pulls/77/commits")).toBe(1);
      expect(calls.get("/repos/up-owner/up-repo/actions/runs")).toBe(1);

      // An explicit Refresh of the unmapped PR asks GitHub again at once.
      await expect(service.refresh({ prId: "gh:up-owner/up-repo#77" })).resolves.toEqual([]);
      await open();
      expect(calls.get("/repos/up-owner/up-repo/pulls/77/files")).toBe(2);

      // Later, GitHub refuses for a spent quota: the PR keeps its last answer.
      vi.setSystemTime(Date.now() + 10 * 60_000);
      refusing = () => true;
      const [files, commits] = await open();
      expect(files.map((file) => file.filename)).toEqual(["a.ts"]);
      expect(commits.map((commit) => commit.sha)).toEqual(["c1"]);

      // The PR moves to a new head while its files read is still refused: the
      // old head's files are never handed out as the new head's.
      vi.setSystemTime(Date.now() + 10 * 60_000);
      pullHead = "head-2";
      refusing = (path) => path !== "/repos/up-owner/up-repo/pulls/77";
      await expect(service.getFilesByGithub(coords)).rejects.toThrow(/rate limit/);
      refusing = () => true;

      // ...and a Refresh GitHub refuses says so instead of looking current.
      await service.refresh({ prId: "gh:up-owner/up-repo#77" });
      await expect(service.getFilesByGithub(coords)).rejects.toThrow(/rate limit/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a complete unmapped header and marks failed sidecars as unavailable", async () => {
    const db = makeMockDb();
    db.get.mockImplementation(() => null);
    db.all.mockImplementation(() => []);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === "/repos/up-owner/up-repo/pulls/77") {
          return {
            data: makeGitHubPull({
              number: 77,
              title: "Unmapped header",
              body: "Unmapped body",
              html_url: "https://github.com/up-owner/up-repo/pull/77",
              base: { ref: "main" },
              head: { ref: "fork-feature", sha: "head-sha" },
            }),
          };
        }
        throw new Error(`Unavailable test sidecar: ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const result = await service.getMobileGithubDetail({
      repoOwner: "up-owner",
      repoName: "up-repo",
      githubPrNumber: 77,
    });

    expect(result.item).toEqual(expect.objectContaining({
      title: "Unmapped header",
      githubPrNumber: 77,
      githubUrl: "https://github.com/up-owner/up-repo/pull/77",
      baseBranch: "main",
      headBranch: "fork-feature",
    }));
    expect(result.snapshot.detail?.body).toBe("Unmapped body");
    expect(result.unavailableParts).toEqual(expect.arrayContaining([
      "action_runs",
      "comments",
      "commits",
      "files",
      "review_threads",
      "timeline",
    ]));
  });
});

describe("prService.createLaneFromPrBranch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const prUrl = "https://github.com/test-owner/test-repo/pull/404";
  const primaryLane = makeFakeLane({
    id: "lane-primary",
    name: "main",
    laneType: "primary",
    branchRef: "refs/heads/main",
    baseRef: "refs/heads/main",
    worktreePath: "/tmp/test-project",
    parentLaneId: null,
  });

  function makeBranchPrGithubService(overrides?: Record<string, unknown>) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/404`) {
          return {
            data: makeUnmappedBranchPull(),
            response: { status: 200, headers: new Headers() },
          };
        }
        return { data: [], response: { status: 200, headers: new Headers() } };
      }),
      ...overrides,
    });
  }

  it("preflights an unmapped PR branch without creating a lane or PR row", async () => {
    const githubService = makeBranchPrGithubService();
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      prUrlOrNumber: prUrl,
    });

    expect(result).toEqual(expect.objectContaining({
      preflight: expect.objectContaining({
        githubPrNumber: 404,
        headBranch: "feature/unmapped",
        baseBranch: "main",
      }),
      lane: null,
    }));
    expect(preflightDisposition(result.preflight)).toBe("ready");
    expect(preflightConflicts(result.preflight)).toEqual([]);
    expect(laneService.importBranch).not.toHaveBeenCalled();
    expect(db.run).not.toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.anything(),
    );
  });

  it("preflights fork PR branches by fetching the GitHub PR head ref", async () => {
    const githubService = makeBranchPrGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/404`) {
          return {
            data: makeUnmappedBranchPull({
              head: {
                ref: "feature/unmapped",
                sha: "head-sha-unmapped",
                user: { login: "fork-owner" },
                repo: {
                  owner: { login: "fork-owner" },
                  name: "fork-repo",
                },
              },
            }),
            response: { status: 200, headers: new Headers() },
          };
        }
        return { data: [], response: { status: 200, headers: new Headers() } };
      }),
    });
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });
    mockGit.runGit.mockImplementation(async (args: unknown[]) => {
      const command = Array.isArray(args) ? args[0] : null;
      if (command === "fetch" && Array.isArray(args) && args[2] === "+refs/pull/404/head:refs/remotes/ade-pr-404/feature/unmapped") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify" && args[2] === "refs/remotes/ade-pr-404/feature/unmapped") {
        return { exitCode: 0, stdout: "head-sha-unmapped\n", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify" && args[2] === "refs/heads/feature/unmapped") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (command === "worktree") return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
    });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      prUrlOrNumber: prUrl,
    });

    expect(preflightDisposition(result.preflight)).toBe("ready");
    expect(preflightConflicts(result.preflight)).toEqual([]);
    expect(result.preflight).toEqual(expect.objectContaining({
      headRepoOwner: "fork-owner",
      headRepoName: "fork-repo",
      importBranchRef: "ade-pr-404/feature/unmapped",
      remoteBranch: "refs/pull/404/head (fork-owner/fork-repo:feature/unmapped)",
    }));
    expect(result.lane ?? null).toBeNull();
    expect(laneService.importBranch).not.toHaveBeenCalled();
    expect(mockGit.runGit.mock.calls).toContainEqual([
      ["fetch", "origin", "+refs/pull/404/head:refs/remotes/ade-pr-404/feature/unmapped"],
      expect.objectContaining({ cwd: "/tmp/test-project", timeoutMs: 60_000 }),
    ]);
    expect(mockGit.runGit.mock.calls.some(([args]) => Array.isArray(args) && args[0] === "ls-remote")).toBe(false);
  });

  it("blocks PR branches when GitHub omits the head repository", async () => {
    const githubService = makeBranchPrGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/404`) {
          return {
            data: makeUnmappedBranchPull({
              head: {
                ref: "feature/unmapped",
                sha: "head-sha-unmapped",
                user: { login: REPO.owner },
                repo: null,
              },
            }),
            response: { status: 200, headers: new Headers() },
          };
        }
        return { data: [], response: { status: 200, headers: new Headers() } };
      }),
    });
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      prUrlOrNumber: prUrl,
    });

    expect(preflightDisposition(result.preflight)).toBe("blocked");
    expect(preflightConflicts(result.preflight)).toEqual([
      expect.objectContaining({ code: "fork_unavailable" }),
    ]);
    expect(JSON.stringify(preflightConflicts(result.preflight))).toMatch(/fork|head repository/i);
    expect(result.lane ?? null).toBeNull();
    expect(laneService.importBranch).not.toHaveBeenCalled();
    expect(mockGit.runGit.mock.calls.some(([args]) => Array.isArray(args) && args[0] === "fetch")).toBe(false);
  });

  it("creates a lane from a fork PR head ref and maps the PR", async () => {
    const importedLane = makeFakeLane({
      id: "lane-fork-imported",
      name: "Fork branch PR",
      branchRef: "refs/heads/feature/unmapped",
      baseRef: "refs/heads/main",
      worktreePath: "/tmp/test-project/.ade/worktrees/fork-branch",
      parentLaneId: null,
    });
    let branchImported = false;
    const laneService = {
      ...makeLaneService(),
      list: vi.fn(async () => branchImported ? [primaryLane, importedLane] : [primaryLane]),
      importBranch: vi.fn(async () => {
        branchImported = true;
        return importedLane;
      }),
    } as any;
    const githubService = makeBranchPrGithubService({
      apiRequest: vi.fn(async (args: { path: string }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/404`) {
          return {
            data: makeUnmappedBranchPull({
              title: "Fork branch PR",
              head: {
                ref: "feature/unmapped",
                sha: "head-sha-unmapped",
                user: { login: "fork-owner" },
                repo: {
                  owner: { login: "fork-owner" },
                  name: "fork-repo",
                },
              },
            }),
            response: { status: 200, headers: new Headers() },
          };
        }
        return { data: [], response: { status: 200, headers: new Headers() } };
      }),
    });
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });
    mockGit.runGit.mockImplementation(async (args: unknown[]) => {
      const command = Array.isArray(args) ? args[0] : null;
      if (command === "fetch" && Array.isArray(args) && args[2] === "+refs/pull/404/head:refs/remotes/ade-pr-404/feature/unmapped") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify" && args[2] === "refs/remotes/ade-pr-404/feature/unmapped") {
        return { exitCode: 0, stdout: "head-sha-unmapped\n", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify" && args[2] === "refs/heads/feature/unmapped") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "HEAD") {
        return { exitCode: 0, stdout: "head-sha-unmapped\n", stderr: "" };
      }
      if (command === "worktree") return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
    });

    const result = await serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Fork branch PR",
    });

    expect(laneService.importBranch).toHaveBeenCalledWith(expect.objectContaining({
      branchRef: "ade-pr-404/feature/unmapped",
      name: "Fork branch PR",
      baseBranch: "main",
    }), {});
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining(["lane-fork-imported", REPO.owner, REPO.name, 404, "Fork branch PR", "open", "main", "feature/unmapped"]),
    );
    expect(result.preflight).toEqual(expect.objectContaining({
      importBranchRef: "ade-pr-404/feature/unmapped",
      headRepoOwner: "fork-owner",
      headRepoName: "fork-repo",
    }));
    expect(result.lane.id).toBe("lane-fork-imported");
  });

  it("creates a lane from the PR branch, maps the PR to that lane, and returns lane/pr summaries", async () => {
    const importedLane = makeFakeLane({
      id: "lane-imported",
      name: "Unmapped branch PR",
      branchRef: "refs/heads/feature/unmapped",
      baseRef: "refs/heads/main",
      worktreePath: "/tmp/test-project/.ade/worktrees/feature-unmapped",
      parentLaneId: null,
    });
    let branchImported = false;
    const laneService = {
      ...makeLaneService(),
      list: vi.fn(async () => branchImported ? [primaryLane, importedLane] : [primaryLane]),
      importBranch: vi.fn(async () => {
        branchImported = true;
        return importedLane;
      }),
    } as any;
    const githubService = makeBranchPrGithubService();
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });

    const result = await serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Unmapped branch PR",
    });

    expect(laneService.importBranch).toHaveBeenCalledWith(expect.objectContaining({
      name: "Unmapped branch PR",
      baseBranch: "main",
    }), {});
    expect(laneService.importBranch.mock.calls[0]?.[0]?.branchRef).toMatch(/feature\/unmapped$/);
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining(["lane-imported", REPO.owner, REPO.name, 404, "Unmapped branch PR", "open", "main", "feature/unmapped"]),
    );
    expect(result).toEqual(expect.objectContaining({
      preflight: expect.objectContaining({
        githubPrNumber: 404,
        headBranch: "feature/unmapped",
        baseBranch: "main",
      }),
      lane: expect.objectContaining({
        id: "lane-imported",
        branchRef: "refs/heads/feature/unmapped",
      }),
      pr: expect.objectContaining({
        laneId: "lane-imported",
        githubPrNumber: 404,
        headBranch: "feature/unmapped",
        baseBranch: "main",
      }),
    }));
    expect(preflightDisposition(result.preflight)).toBe("ready");
  });

  it("blocks create when the remote branch moves after preflight", async () => {
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
    } as any;
    const githubService = makeBranchPrGithubService();
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });
    let lsRemoteCalls = 0;
    mockGit.runGit.mockImplementation(async (args: unknown[]) => {
      const command = Array.isArray(args) ? args[0] : null;
      if (command === "ls-remote") {
        lsRemoteCalls += 1;
        const sha = lsRemoteCalls === 1 ? "head-sha-unmapped" : "moved-sha";
        return { exitCode: 0, stdout: `${sha}\trefs/heads/feature/unmapped\n`, stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (command === "worktree") return { exitCode: 0, stdout: "", stderr: "" };
      if (command === "fetch" || command === "push") return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
    });

    await expect(serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Unmapped branch PR",
    })).rejects.toThrow(/does not match the current PR head/i);

    expect(lsRemoteCalls).toBe(2);
    expect(laneService.importBranch).not.toHaveBeenCalled();
  });

  it("blocks before importing when a stale local branch would shadow the PR head", async () => {
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
      delete: vi.fn(async () => undefined),
    } as any;
    const githubService = makeBranchPrGithubService();
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });
    mockGit.runGit.mockImplementation(async (args: unknown[]) => {
      const command = Array.isArray(args) ? args[0] : null;
      if (command === "ls-remote") {
        return { exitCode: 0, stdout: "head-sha-unmapped\trefs/heads/feature/unmapped\n", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify") {
        return { exitCode: 0, stdout: "stale-sha\n", stderr: "" };
      }
      if (command === "worktree") return { exitCode: 0, stdout: "", stderr: "" };
      if (command === "fetch" || command === "push") return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
    });

    await expect(serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Unmapped branch PR",
    })).rejects.toThrow(/Local branch 'feature\/unmapped' is at stale-sha, but PR #404 is at head-sha-unmapped/i);

    expect(laneService.importBranch).not.toHaveBeenCalled();
    expect(laneService.delete).not.toHaveBeenCalled();
  });

  it("cleans up the imported lane when the imported checkout is not at the PR head", async () => {
    const importedLane = makeFakeLane({
      id: "lane-imported",
      name: "Unmapped branch PR",
      branchRef: "refs/heads/feature/unmapped",
      baseRef: "refs/heads/main",
      worktreePath: "/tmp/test-project/.ade/worktrees/feature-unmapped",
      parentLaneId: null,
    });
    let branchImported = false;
    const laneService = {
      ...makeLaneService(),
      list: vi.fn(async () => branchImported ? [primaryLane, importedLane] : [primaryLane]),
      importBranch: vi.fn(async () => {
        branchImported = true;
        return importedLane;
      }),
      delete: vi.fn(async () => undefined),
    } as any;
    const githubService = makeBranchPrGithubService();
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });
    mockGit.runGit.mockImplementation(async (args: unknown[]) => {
      const command = Array.isArray(args) ? args[0] : null;
      if (command === "ls-remote") {
        return { exitCode: 0, stdout: "head-sha-unmapped\trefs/heads/feature/unmapped\n", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "--verify") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (command === "rev-parse" && Array.isArray(args) && args[1] === "HEAD") {
        return { exitCode: 0, stdout: "stale-sha\n", stderr: "" };
      }
      if (command === "worktree") return { exitCode: 0, stdout: "", stderr: "" };
      if (command === "fetch" || command === "push") return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "origin/my-feature", stderr: "" };
    });

    await expect(serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Unmapped branch PR",
    })).rejects.toThrow(/is at stale-sha, but PR #404 is at head-sha-unmapped/i);

    expect(laneService.importBranch).toHaveBeenCalled();
    expect(laneService.delete).toHaveBeenCalledWith({
      laneId: "lane-imported",
      deleteBranch: false,
      deleteRemoteBranch: false,
      force: true,
    });
    expect(db.run).not.toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.anything(),
    );
  });

  it("cleans up the imported lane when PR linking fails", async () => {
    const importedLane = makeFakeLane({
      id: "lane-imported",
      name: "Unmapped branch PR",
      branchRef: "refs/heads/feature/unmapped",
      baseRef: "refs/heads/main",
      worktreePath: "/tmp/test-project/.ade/worktrees/feature-unmapped",
      parentLaneId: null,
    });
    const existingLane = makeFakeLane({
      id: "lane-raced",
      name: "Raced lane",
      branchRef: "refs/heads/feature/raced",
    });
    let branchImported = false;
    const laneService = {
      ...makeLaneService(),
      list: vi.fn(async () => branchImported ? [primaryLane, importedLane, existingLane] : [primaryLane]),
      importBranch: vi.fn(async () => {
        branchImported = true;
        rows.push(makePrRow({
          id: "pr-raced",
          lane_id: "lane-raced",
          github_pr_number: 404,
          head_branch: "feature/unmapped",
        }));
        return importedLane;
      }),
      delete: vi.fn(async () => undefined),
    } as any;
    const githubService = makeBranchPrGithubService();
    const db = makeMockDb();
    const rows = installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });

    await expect(serviceWithPrBranchActions(service).createLaneFromPrBranch({
      prUrlOrNumber: prUrl,
      laneName: "Unmapped branch PR",
    })).rejects.toThrow(/already mapped to lane/i);

    expect(laneService.importBranch).toHaveBeenCalled();
    expect(laneService.delete).toHaveBeenCalledWith({
      laneId: "lane-imported",
      deleteBranch: false,
      deleteRemoteBranch: false,
      force: true,
    });
  });

  it("blocks when the GitHub PR is already mapped to an ADE lane", async () => {
    const existingPr = makePrRow({
      id: "pr-existing",
      lane_id: "lane-existing",
      github_pr_number: 404,
      head_branch: "feature/unmapped",
    });
    const existingLane = makeFakeLane({
      id: "lane-existing",
      name: "Existing lane",
      branchRef: "refs/heads/feature/other",
    });
    const laneService = {
      ...makeLaneService([primaryLane, existingLane]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db, [existingPr]);
    const { service } = buildService({
      db,
      githubService: makeBranchPrGithubService(),
      laneService,
    });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      prUrlOrNumber: prUrl,
    });

    expect(preflightDisposition(result.preflight)).toBe("blocked");
    expect(JSON.stringify(preflightConflicts(result.preflight))).toMatch(/already|mapped|linked|existing/i);
    expect(result.lane ?? null).toBeNull();
    expect(laneService.importBranch).not.toHaveBeenCalled();
  });

  const OLD_REPO_NAME = { owner: REPO.owner, name: "old-name" };
  const currentRepoName = (renames: Record<string, typeof REPO>) =>
    vi.fn(async (owner: string, name: string) => {
      const current = renames[`${owner}/${name}`] ?? { owner, name };
      return { ...current, fullName: `${current.owner}/${current.name}` };
    });

  it.each([
    {
      label: "a different repo",
      origin: REPO,
      request: { owner: "other-owner", name: "other-repo" },
      getRepository: currentRepoName({}),
      blocked: true,
    },
    {
      label: "names GitHub cannot resolve",
      origin: REPO,
      request: { owner: "other-owner", name: "other-repo" },
      getRepository: vi.fn(async () => { throw new Error("GitHub API 404"); }),
      blocked: true,
    },
    {
      label: "an origin that still names the repo before its rename",
      origin: OLD_REPO_NAME,
      request: REPO,
      getRepository: currentRepoName({ [`${OLD_REPO_NAME.owner}/${OLD_REPO_NAME.name}`]: REPO }),
      blocked: false,
    },
  ])("checks the PR's repo against the project origin: $label", async ({ origin, request, getRepository, blocked }) => {
    const githubService = makeBranchPrGithubService({
      getRepoOrThrow: vi.fn(async () => origin),
      getRepository,
    });
    const laneService = {
      ...makeLaneService([primaryLane]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({ db, githubService, laneService });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      repoOwner: request.owner,
      repoName: request.name,
      githubPrNumber: 404,
    });

    expect(laneService.importBranch).not.toHaveBeenCalled();
    if (blocked) {
      expect(preflightDisposition(result.preflight)).toBe("blocked");
      expect(result.preflight.blockingConflict?.code).toBe("project_repo_mismatch");
      expect(githubService.apiRequest).not.toHaveBeenCalled();
    } else {
      expect(preflightDisposition(result.preflight)).toBe("ready");
      expect(result.preflight.headBranch).toBe("feature/unmapped");
      expect(result.preflight.repoName).toBe(REPO.name);
    }
  });

  it("blocks when another ADE lane already owns the PR head branch", async () => {
    const branchOwner = makeFakeLane({
      id: "lane-branch-owner",
      name: "Branch owner",
      branchRef: "refs/heads/feature/unmapped",
    });
    const laneService = {
      ...makeLaneService([primaryLane, branchOwner]),
      importBranch: vi.fn(),
    } as any;
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const { service } = buildService({
      db,
      githubService: makeBranchPrGithubService(),
      laneService,
    });

    const result = await serviceWithPrBranchActions(service).preflightCreateLaneFromPrBranch({
      prUrlOrNumber: prUrl,
    });

    expect(preflightDisposition(result.preflight)).toBe("blocked");
    expect(JSON.stringify(preflightConflicts(result.preflight))).toMatch(/branch owner|feature\/unmapped|owned|already/i);
    expect(result.lane ?? null).toBeNull();
    expect(laneService.importBranch).not.toHaveBeenCalled();
  });
});

describe("prService.requestReviewers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requests user reviewers and team reviewers in one GitHub request", async () => {
    const apiRequest = vi.fn(async (args: { method?: string; path: string }) => {
      if (args.method === "POST" && args.path.endsWith("/requested_reviewers")) {
        return { data: {}, response: { status: 201, headers: new Headers() } };
      }
      if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/90`) {
        return {
          data: makeGitHubPull({
            number: 90,
            html_url: "https://github.com/test-owner/test-repo/pull/90",
            title: "Linked PR",
            base: { ref: "main" },
            head: { ref: "my-feature" },
          }),
          response: { status: 200, headers: new Headers() },
        };
      }
      return { data: [], response: { status: 200, headers: new Headers() } };
    });
    const githubService = makeGithubService({ apiRequest });
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const { service } = buildService({ db, githubService });

    await service.requestReviewers({
      prId: "pr-row-1",
      reviewers: ["@alice", "alice"],
      teamReviewers: ["team:platform", "acme/qa"],
    });

    const reviewerPosts = apiRequest.mock.calls
      .map(([call]) => call)
      .filter((call) =>
        call.method === "POST"
        && call.path === `/repos/${REPO.owner}/${REPO.name}/pulls/90/requested_reviewers`
      );

    expect(reviewerPosts).toHaveLength(1);
    expect(reviewerPosts[0]).toEqual(expect.objectContaining({
      body: {
        reviewers: ["alice"],
        team_reviewers: ["platform", "qa"],
      },
    }));
  });
});

describe("prService.delete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deletes cached PR children before deleting the PR row", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const { service } = buildService({ db });

    await service.delete({ prId: "pr-row-1", closeOnGitHub: false, archiveLane: false });

    const runSql: string[] = db.run.mock.calls.map((call: unknown[]) => String(call[0]));
    const snapshotDeleteIndex = runSql.findIndex((sql: string) => sql.includes("delete from pull_request_snapshots"));
    const prDeleteIndex = runSql.findIndex((sql: string) => sql.includes("delete from pull_requests"));

    expect(snapshotDeleteIndex).toBeGreaterThanOrEqual(0);
    expect(prDeleteIndex).toBeGreaterThanOrEqual(0);
    expect(snapshotDeleteIndex).toBeLessThan(prDeleteIndex);
  });
});

describe("prService.land", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("continues post-merge cleanup when the default-branch refresh rejects", async () => {
    vi.mocked(fetchRemoteTrackingBranch).mockResolvedValue(false);
    const row = makePrRow({ id: "pr-refresh-rejects" });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const refreshDefaultBranchAfterMerge = vi.fn(async () => { throw new Error("refresh failed"); });
    const archive = vi.fn(async () => {});
    const laneService = { ...makeLaneService([]), archive } as any;
    const { service } = buildService({ db, laneService, refreshDefaultBranchAfterMerge });

    await expect(service.runPostMergeCleanup({ prId: row.id, archiveLane: true })).resolves.toMatchObject({
      laneArchived: true,
    });

    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("main");
    expect(archive).toHaveBeenCalledWith({ laneId: row.lane_id });
  });

  it("uses the live GitHub base when refreshing after a mapped PR lands", async () => {
    vi.mocked(fetchRemoteTrackingBranch).mockResolvedValue(false);
    const row = makePrRow({ id: "pr-retargeted-base", base_branch: "stack-parent" });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const refreshDefaultBranchAfterMerge = vi.fn(async () => {});
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (request: { method: string; path: string }) => {
        if (request.method === "GET" && request.path.endsWith("/pulls/90")) {
          return { data: makeGitHubPull({ number: 90, base: { ref: "main" }, mergeable: true, mergeable_state: "clean" }) };
        }
        if (request.method === "PUT" && request.path.endsWith("/pulls/90/merge")) {
          return { data: { sha: "merge-sha" } };
        }
        return { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService, refreshDefaultBranchAfterMerge });

    await expect(service.land({ prId: row.id, method: "squash" })).resolves.toMatchObject({ success: true });

    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("main");
  });

  /**
   * A stacked PR (#91, position 2 over open #90 in Stack #19) merges through
   * the async merge API. `replies` scripts the PUT, then each poll in order.
   */
  const buildStackLand = (
    replies: Array<{ status?: number; body: unknown }>,
    opts: {
      headSha?: string;
      compare?: unknown;
      baseBranches?: Record<number, string>;
      layered?: boolean;
      restackedContentChanged?: boolean;
      mergedOnRefusal?: boolean;
      lowerLayerMoved?: boolean;
      refreshDefaultBranchAfterMerge?: (baseBranch: string) => Promise<void>;
    } = {},
  ) => {
    const row = makePrRow({ id: "pr-stacked", github_pr_number: 91 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const getPullRequestRow = db.get.getMockImplementation();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from github_pr_stack_entries")) return { github_stack_number: 19 };
      return getPullRequestRow?.(sql, params) ?? null;
    });
    let bottomLayerMerged = false;
    let refusedLayerMergedElsewhere: number | null = null;
    const stackPayload = {
      id: 1019, number: 19, node_id: "PRS_19", base: { ref: "main" }, open: true, created_at: "2026-10-01T00:00:00Z",
      pull_requests: [
        { number: 89, state: "closed", draft: false, merged_at: "2026-09-30T00:00:00Z", head: { ref: "s-0", sha: "s0" } },
        { number: 90, state: "open", draft: false, merged_at: null, head: { ref: "s-1", sha: opts.lowerLayerMoved ? "s1-pushed" : "s1" } },
        { number: 91, state: "open", draft: false, merged_at: null, head: { ref: "s-2", sha: "s2" } },
        { number: 92, state: "open", draft: false, merged_at: null, head: { ref: "s-3", sha: "s3" } },
      ],
    };
    const queue = [...replies];
    const asyncCalls: Array<{ method: string; path: string; body?: any }> = [];
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string; body?: unknown }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/stacks/19`) {
          if (opts.layered && bottomLayerMerged) {
            stackPayload.pull_requests[1] = {
              ...stackPayload.pull_requests[1]!,
              state: "closed",
              merged_at: "2026-10-08T00:00:00Z",
            };
            stackPayload.pull_requests[2] = {
              ...stackPayload.pull_requests[2]!,
              head: { ref: "s-2", sha: "restacked-s2" },
            };
          }
          return { data: stackPayload };
        }
        if (args.path.includes("/merge-async")) {
          asyncCalls.push(args as any);
          const reply = queue.length > 1 ? queue.shift()! : queue[0]!;
          if (reply.status && reply.status >= 400) {
            const pullNumber = Number(args.path.match(/\/pulls\/(\d+)\//)?.[1]);
            if (opts.mergedOnRefusal) refusedLayerMergedElsewhere = pullNumber;
            throw Object.assign(new Error((reply.body as any)?.details?.message ?? "failed"), {
              status: reply.status,
              responseBody: reply.body,
            });
          }
          if (opts.layered && args.method === "PUT" && args.path.endsWith("/pulls/90/merge-async")) {
            bottomLayerMerged = true;
          }
          return { data: reply.body };
        }
        if (args.method === "GET" && /\/pulls\/\d+$/.test(args.path)) {
          const pullNumber = Number(args.path.split("/").pop());
          return {
            data: {
              state: "open",
              merged_at: pullNumber === refusedLayerMergedElsewhere ? "2026-10-01T00:00:00Z" : null,
              base: { ref: opts.baseBranches?.[pullNumber] ?? "main" },
              ...(opts.layered && bottomLayerMerged && pullNumber === 91
                ? { head: { sha: "restacked-s2" } }
                : opts.headSha ? { head: { sha: opts.headSha } } : {}),
            },
          };
        }
        if (args.method === "GET" && args.path.includes("/compare/")) {
          if (opts.layered && args.path.endsWith("/compare/s1-pushed...s2")) {
            return { data: { status: "diverged", total_commits: 1, commits: [{ commit: { message: "second layer" } }], files: [{ filename: "second.ts", status: "modified", sha: "content-a" }] } };
          }
          if (opts.layered && args.path.endsWith("/compare/s1...s2")) {
            return { data: { status: "ahead", total_commits: 1, commits: [{ commit: { message: "second layer" } }], files: [{ filename: "second.ts", status: "modified", sha: "content-a" }] } };
          }
          if (opts.layered && args.path.endsWith("/compare/main...restacked-s2")) {
            return { data: { total_commits: 1, commits: [{ commit: { message: "second layer" } }], files: [{ filename: "second.ts", status: "modified", sha: opts.restackedContentChanged ? "content-b" : "content-a" }] } };
          }
          if (opts.compare) return { data: opts.compare };
        }
        return { data: {} };
      }),
    });
    const operationService = makeOperationService();
    const { service } = buildService({
      db,
      githubService,
      operationService,
      refreshDefaultBranchAfterMerge: opts.refreshDefaultBranchAfterMerge,
    });
    return { service, asyncCalls, operationService };
  };

  const pending = (uuid = "u-1") => ({ status: "pending", details: { message: "Merge request is in progress.", uuid } });
  const merged = { status: "merged", details: { message: "Pull request was merged.", sha: "merge-sha" } };

  /** Run `land`, stepping the 2 s poll timer until it answers. */
  const landWithTimers = async <T,>(run: () => Promise<T>, maxMs = 60_000): Promise<T> => {
    let settled = false;
    const promise = run().finally(() => { settled = true; });
    for (let elapsed = 0; !settled && elapsed <= maxMs; elapsed += 2_000) {
      await vi.advanceTimersByTimeAsync(2_000);
    }
    return await promise;
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      name: "accepted, then merged",
      replies: [{ status: 202, body: pending() }, { body: pending() }, { body: merged }],
      expected: { success: true, mergeStatus: "merged", mergeCommitSha: "merge-sha", error: null },
      puts: 1,
    },
    {
      name: "already running (409) follows the running merge",
      replies: [{ status: 409, body: { status: "pending", details: { message: "A merge request already exists for this pull request.", uuid: "u-running" } } }, { body: merged }],
      expected: { success: true, mergeStatus: "merged", mergeCommitSha: "merge-sha", error: null },
      puts: 1,
    },
    {
      // Its own options, and no result commit yet: still this merge.
      name: "already running (409) with matching options follows it",
      replies: [{
        status: 409,
        body: { status: "pending", details: { message: "A merge request already exists for this pull request.", uuid: "u-running", sha: null, merge_method: "rebase", expected_head_sha: "s2" } },
      }, { body: merged }],
      expected: { success: true, mergeStatus: "merged", mergeCommitSha: "merge-sha", error: null },
      puts: 1,
    },
    {
      name: "a rule fails during the merge",
      replies: [{ status: 202, body: pending() }, { body: { status: "failed", details: { message: "Required status check \"ci\" is expected." } } }],
      expected: {
        success: false,
        mergeCommitSha: null,
        error: "Required status check \"ci\" is expected. To override, merge again with \"Bypass branch rules\" (needs bypass permission).",
      },
      puts: 1,
    },
    {
      name: "the head moved since the card opened",
      replies: [{ status: 400, body: { status: "failed", details: { message: "Pull request head branch was modified." } } }],
      expected: { success: false, mergeCommitSha: null },
      puts: 1,
    },
    {
      name: "GitHub queued the stack",
      replies: [{ status: 202, body: pending() }, { body: { status: "enqueued", details: { message: "Enqueued.", uuid: "u-1" } } }],
      expected: { success: false, mergeStatus: "enqueued", error: "GitHub added Stack #19 to the merge queue." },
      puts: 1,
    },
  ])("merges a stacked PR with the async merge API: $name", async ({ replies, expected, puts }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand(replies);

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "rebase", expectedHeadSha: "s2" }));

    expect(result).toEqual(expect.objectContaining({ ...expected, stackPrNumbers: [90, 91] }));
    const putCalls = asyncCalls.filter((call) => call.method === "PUT");
    expect(putCalls).toHaveLength(puts);
    expect(putCalls[0]).toEqual(expect.objectContaining({
      path: `/repos/${REPO.owner}/${REPO.name}/pulls/91/merge-async`,
      body: expect.objectContaining({ merge_method: "rebase", merge_action: "default", sha: "s2" }),
    }));
    // A 409 polls the merge GitHub already runs, not a new one.
    if (replies[0]!.status === 409) {
      expect(asyncCalls.some((call) => call.method === "GET" && call.path.endsWith("/merge-async/u-running"))).toBe(true);
    }
  });

  it("bypass-merges each covered layer bottom-up with its guarded head SHA", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([{ body: merged }, { body: merged }], { layered: true });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));

    expect(result).toMatchObject({ success: true, mergeStatus: "merged", stackPrNumbers: [90, 91] });
    expect(asyncCalls.filter((call) => call.method === "PUT")).toEqual([
      expect.objectContaining({
        path: `/repos/${REPO.owner}/${REPO.name}/pulls/90/merge-async`,
        body: expect.objectContaining({ merge_method: "squash", merge_action: "default", bypass_rules: true, sha: "s1" }),
      }),
      expect.objectContaining({
        path: `/repos/${REPO.owner}/${REPO.name}/pulls/91/merge-async`,
        body: expect.objectContaining({ merge_method: "squash", merge_action: "default", bypass_rules: true, sha: "restacked-s2" }),
      }),
    ]);
  });

  it.each([
    { name: "a lower layer inside the confirmed head merges", lowerLayerMoved: false, puts: 2, success: true },
    { name: "a lower layer pushed to after the confirm stops the run", lowerLayerMoved: true, puts: 0, success: false },
  ])("binds a layered bypass to the confirmed top head: $name", async ({ lowerLayerMoved, puts, success }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([{ body: merged }, { body: merged }], { layered: true, lowerLayerMoved, headSha: "s2" });

    const result = await landWithTimers(() => service.land({
      prId: "pr-stacked",
      method: "squash",
      bypassRules: true,
      expectedHeadSha: "s2",
    }));

    expect(result.success).toBe(success);
    expect(asyncCalls.filter((call) => call.method === "PUT")).toHaveLength(puts);
    if (!success) expect(result.error).toMatch(/#90 has commits that #91/);
  });

  it.each([
    { name: "another merge method", options: { merge_method: "squash", expected_head_sha: "s2" } },
    { name: "another head", options: { merge_method: "rebase", expected_head_sha: "other-head" } },
  ])("does not adopt a running merge of $name", async ({ options }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { service, asyncCalls } = buildStackLand([
      {
        status: 409,
        body: { status: "pending", details: { message: "A merge request already exists.", uuid: "u-different", ...options } },
      },
    ]);

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "rebase", expectedHeadSha: "s2" }));

    expect(result.error).toMatch(/another merge of #91 with different options is already running on GitHub/i);
    expect(asyncCalls.some((call) => call.method === "GET" && call.path.endsWith("/merge-async/u-different"))).toBe(false);
  });

  it("leaves a layered operation open when a layer stays pending through the background wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const refreshDefaultBranchAfterMerge = vi.fn(async () => {});
    const { service, asyncCalls, operationService } = buildStackLand([
      { body: merged },
      { status: 202, body: pending("u-layer-pending") },
    ], { layered: true, refreshDefaultBranchAfterMerge });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));
    // Past the 15-minute background wait.
    await vi.advanceTimersByTimeAsync(16 * 60_000);

    expect(result).toMatchObject({ success: false, mergeStatus: "pending", stackPrNumbers: [90, 91] });
    expect(asyncCalls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([
      `/repos/${REPO.owner}/${REPO.name}/pulls/90/merge-async`,
      `/repos/${REPO.owner}/${REPO.name}/pulls/91/merge-async`,
    ]);
    expect(operationService.finish).not.toHaveBeenCalled();
    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("main");
  });

  it("stops before the higher layer when its restacked changes differ", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([{ body: merged }], { layered: true, restackedContentChanged: true });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));

    expect(result).toMatchObject({ success: false, stackPrNumbers: [90, 91] });
    expect(result.error).toMatch(/Merged #90\. #91 did not merge:.*changes moved/);
    expect(asyncCalls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([
      `/repos/${REPO.owner}/${REPO.name}/pulls/90/merge-async`,
    ]);
  });

  it("counts a layer merged elsewhere after GitHub refuses its merge start", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([
      { body: merged },
      { status: 422, body: { details: { message: "Pull request cannot be merged" } } },
    ], { layered: true, mergedOnRefusal: true });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));

    expect(result).toMatchObject({ success: true, mergeStatus: "merged", stackPrNumbers: [90, 91] });
    expect(asyncCalls.filter((call) => call.method === "PUT")).toHaveLength(2);
  });

  it("does not retry a moved head on the bottom layer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([
      { status: 400, body: { details: { message: "Pull request head branch was modified." } } },
    ], { layered: true });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));
    await vi.advanceTimersByTimeAsync(40_000);

    expect(result).toMatchObject({ success: false, stackPrNumbers: [90, 91] });
    expect(result.error).toMatch(/#90 did not merge: its head changed/);
    expect(asyncCalls.filter((call) => call.method === "PUT")).toHaveLength(1);
    expect(asyncCalls.find((call) => call.method === "PUT")?.path).toMatch(/\/pulls\/90\/merge-async$/);
  });

  it("does not retry a branch-rules refusal on a layer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, asyncCalls } = buildStackLand([
      { body: merged },
      { status: 403, body: { details: { message: "Required status check is expected." } } },
    ], { layered: true });

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash", bypassRules: true }));
    await vi.advanceTimersByTimeAsync(40_000);

    expect(result).toMatchObject({ success: false, stackPrNumbers: [90, 91] });
    expect(result.error).toMatch(/Merged #90\. #91 did not merge: Required status check is expected\./);
    expect(asyncCalls.filter((call) => call.method === "PUT")).toHaveLength(2);
    expect(asyncCalls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([
      `/repos/${REPO.owner}/${REPO.name}/pulls/90/merge-async`,
      `/repos/${REPO.owner}/${REPO.name}/pulls/91/merge-async`,
    ]);
  });

  it("answers 'still merging' after the wait, then finishes the merge in the background", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // Pending for about 2 minutes of polls, then merged.
    const replies = [{ status: 202, body: pending() }, ...Array.from({ length: 60 }, () => ({ body: pending() })), { body: merged }];
    const { service, operationService } = buildStackLand(replies);

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash" }));

    expect(result).toEqual(expect.objectContaining({ success: false, mergeStatus: "pending" }));
    expect(result.error).toMatch(/still merging/);
    expect(operationService.finish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(operationService.finish).toHaveBeenCalledWith(expect.objectContaining({
      status: "succeeded",
      metadataPatch: expect.objectContaining({ mergeStatus: "merged", mergeCommitSha: "merge-sha", stackPrNumbers: [90, 91] }),
    }));
  });

  it("leaves the stack merge open when the background poll runs out still pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // The PUT is accepted, but every poll stays pending past the 15-minute
    // background wait, and the fresh PR read still shows it unmerged.
    const { service, operationService, asyncCalls } = buildStackLand([{ status: 202, body: pending() }]);

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash" }));

    expect(result).toEqual(expect.objectContaining({ success: false, mergeStatus: "pending" }));
    expect(result.error).toMatch(/still merging/);
    expect(operationService.finish).not.toHaveBeenCalled();

    // The background poll keeps running after the foreground answered.
    const foregroundPolls = asyncCalls.filter((call) => call.method === "GET").length;
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(asyncCalls.filter((call) => call.method === "GET").length).toBeGreaterThan(foregroundPolls);

    // GitHub can still finish the merge after ADE stops polling, so the
    // operation must stay open rather than record a failure the merge never had.
    expect(operationService.finish).not.toHaveBeenCalled();
  });

  it("routes each live stack base through the brain's default-branch gate after the stack lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const refreshDefaultBranchAfterMerge = vi.fn(async () => {});
    const { service } = buildStackLand(
      [{ status: 202, body: pending() }, { body: merged }],
      {
        baseBranches: { 90: "main", 91: "stack-parent" },
        refreshDefaultBranchAfterMerge,
      },
    );

    const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "squash" }));

    expect(result).toMatchObject({ success: true, mergeStatus: "merged" });
    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledTimes(2);
    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("main");
    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("stack-parent");
  });

  it("refuses auto-merge for a stacked PR", async () => {
    const { service } = buildStackLand([{ body: merged }]);
    await expect(service.setAutoMerge({ prId: "pr-stacked", enabled: true, method: "squash" }))
      .rejects.toThrow(/does not support auto-merge for stacked PRs/);
  });

  it("does not send a merge request for draft PRs", async () => {
    const row = makePrRow({ id: "pr-draft", github_pr_number: 92, state: "draft" });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/92") {
          return {
            data: makeGitHubPull({
              number: 92,
              draft: true,
              state: "open",
              mergeable: true,
              mergeable_state: "clean",
            }),
          };
        }
        throw new Error(`Unexpected GitHub API call: ${args.method} ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const result = await service.land({ prId: "pr-draft", method: "squash" });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/draft/i);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(expect.objectContaining({ method: "PUT" }));
  });

  describe("when the PR head moved past the SHA the user saw", () => {
    const compare = {
      status: "ahead",
      ahead_by: 2,
      commits: [
        { sha: "new-1", commit: { message: "first new\n\nbody", committer: { date: "2026-10-05T18:20:00Z" } }, author: { login: "alice" } },
        { sha: "new-2", commit: { message: "second new", committer: { date: "2026-10-05T18:20:30Z" } }, author: { login: "bob" } },
      ],
    };

    /**
     * A single PR (#97). `heads` scripts what each fresh read of the PR says
     * its head is; `putError` makes GitHub refuse the merge call.
     */
    const buildSingleLand = (heads: string[], putError?: string) => {
      const row = makePrRow({ id: "pr-moved", github_pr_number: 97 });
      const db = makeMockDb();
      installPullRequestRowStore(db, [row]);
      const queue = [...heads];
      const githubService = makeGithubService({
        apiRequest: vi.fn(async (args: { method: string; path: string }) => {
          if (args.method === "GET" && args.path.endsWith("/pulls/97")) {
            const sha = queue.length > 1 ? queue.shift()! : queue[0]!;
            return { data: makeGitHubPull({ number: 97, mergeable: true, mergeable_state: "clean", head: { ref: "feature", sha } }) };
          }
          if (args.method === "GET" && args.path.includes("/compare/old-head...new-2")) return { data: compare };
          if (args.method === "PUT" && args.path.endsWith("/pulls/97/merge")) {
            if (putError) throw Object.assign(new Error(putError), { status: 409 });
            return { data: { sha: "merge-sha" } };
          }
          return { data: {} };
        }),
      });
      const operationService = makeOperationService();
      const { service } = buildService({ db, githubService, operationService });
      return { service, githubService, operationService };
    };

    const putCalls = (githubService: { apiRequest: ReturnType<typeof vi.fn> }) =>
      githubService.apiRequest.mock.calls.filter(([args]: any[]) => args.method === "PUT");

    it.each([
      { name: "before the merge call", heads: ["new-2"], putError: undefined, puts: 0 },
      {
        name: "between the check and the merge call",
        heads: ["old-head", "new-2"],
        putError: "Head branch was modified. Review and try the merge again.",
        puts: 1,
      },
    ])("single PR, moved $name: nothing merges and the result lists what landed", async ({ heads, putError, puts }) => {
      const { service, githubService, operationService } = buildSingleLand(heads, putError);

      const result = await service.land({ prId: "pr-moved", method: "squash", bypassRules: true, expectedHeadSha: "old-head" });

      expect(result).toMatchObject({ success: false, mergeCommitSha: null });
      expect(result.headChanged).toEqual({
        expectedHeadSha: "old-head",
        currentHeadSha: "new-2",
        history: "appended",
        totalNewCommits: 2,
        newCommits: [
          { sha: "new-1", title: "first new", author: "alice", committedAt: "2026-10-05T18:20:00Z" },
          { sha: "new-2", title: "second new", author: "bob", committedAt: "2026-10-05T18:20:30Z" },
        ],
      });
      expect(putCalls(githubService)).toHaveLength(puts);
      expect(operationService.finish).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
      expect(operationService.finish).not.toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded" }));
    });

    it("merges when the SHA the user saw is still the head", async () => {
      const { service, githubService } = buildSingleLand(["old-head"]);

      const result = await service.land({ prId: "pr-moved", method: "squash", expectedHeadSha: "old-head" });

      expect(result).toMatchObject({ success: true, mergeCommitSha: "merge-sha" });
      expect(result.headChanged).toBeUndefined();
      expect(putCalls(githubService)).toHaveLength(1);
      expect(putCalls(githubService)[0]![0]).toEqual(expect.objectContaining({ body: expect.objectContaining({ sha: "old-head" }) }));
    });

    it("a stacked PR whose head moved starts no stack merge and reports a force-push", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { service, asyncCalls } = buildStackLand([{ status: 202, body: pending() }], {
        headSha: "s2-rebased",
        compare: { status: "diverged", ahead_by: 1, commits: [{ sha: "s2-rebased", commit: { message: "rebased" } }] },
      });

      const result = await landWithTimers(() => service.land({ prId: "pr-stacked", method: "rebase", expectedHeadSha: "s2" }));

      expect(result).toMatchObject({ success: false, stackPrNumbers: [90, 91] });
      expect(result.headChanged).toMatchObject({ expectedHeadSha: "s2", currentHeadSha: "s2-rebased", history: "rewritten", totalNewCommits: 1 });
      expect(asyncCalls.filter((call) => call.method === "PUT")).toHaveLength(0);
    });
  });

  it("short-circuits dirty mergeability before calling GitHub merge", async () => {
    const row = makePrRow({ id: "pr-conflict", github_pr_number: 93 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/93") {
          return {
            data: makeGitHubPull({
              number: 93,
              draft: false,
              state: "open",
              mergeable: false,
              mergeable_state: "dirty",
            }),
          };
        }
        throw new Error(`Unexpected GitHub API call: ${args.method} ${args.path}`);
      }),
    });
    const { service } = buildService({ db, githubService });

    const result = await service.land({ prId: "pr-conflict", method: "merge" });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/merge conflicts/i);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(expect.objectContaining({ method: "PUT" }));
  });

  it("attributes a successful merge to the active write credential", async () => {
    const row = makePrRow({ id: "pr-write-identity", github_pr_number: 95 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({
        authSource: "app",
        userLogin: "alice",
        writeAuthSource: "gh",
        writeUserLogin: "bob",
      })),
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path.endsWith("/pulls/95")) {
          return { data: makeGitHubPull({ number: 95, mergeable: true, mergeable_state: "clean" }) };
        }
        if (args.method === "PUT" && args.path.endsWith("/pulls/95/merge")) {
          return { data: { sha: "merge-sha" } };
        }
        return { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService });

    await expect(service.land({ prId: row.id, method: "squash" })).resolves.toMatchObject({
      success: true,
      mergeCommitSha: "merge-sha",
    });

    const outcomeWrite = db.run.mock.calls.find(([sql]: unknown[]) =>
      String(sql).includes("merged_by_login = coalesce"));
    expect(outcomeWrite?.[1]).toEqual(expect.arrayContaining(["bob"]));
  });

  it("preserves merge attribution from a legacy writable GitHub status", async () => {
    const row = makePrRow({ id: "pr-legacy-write-identity", github_pr_number: 96 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => {
        const status = makeGithubStatus({ authSource: "gh", userLogin: "octocat" });
        return { ...status, writeAuthSource: undefined };
      }),
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path.endsWith("/pulls/96")) {
          return { data: makeGitHubPull({ number: 96, mergeable: true, mergeable_state: "clean" }) };
        }
        if (args.method === "PUT" && args.path.endsWith("/pulls/96/merge")) {
          return { data: { sha: "legacy-merge-sha" } };
        }
        return { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService });

    await expect(service.land({ prId: row.id, method: "squash" })).resolves.toMatchObject({
      success: true,
      mergeCommitSha: "legacy-merge-sha",
    });

    const outcomeWrite = db.run.mock.calls.find(([sql]: unknown[]) =>
      String(sql).includes("merged_by_login = coalesce"));
    expect(outcomeWrite?.[1]).toEqual(expect.arrayContaining(["octocat"]));
  });

  // Helper: a minimal stand-in for a child_process.ChildProcess that the runGh
  // promise consumes (stdout/stderr `.on`, top-level `.on`, `.kill`).
  function makeFakeGhChild() {
    const stream = { on: vi.fn() };
    const handlers: Record<string, (arg: unknown) => void> = {};
    return {
      stdout: stream,
      stderr: stream,
      kill: vi.fn(),
      on(event: string, cb: (arg: unknown) => void) {
        handlers[event] = cb;
        // Resolve runGh immediately with a successful admin merge exit.
        if (event === "close") cb(0);
        return this;
      },
    };
  }

  // The admin-merge bypass shells out to `gh pr merge --admin`. For PAT-only /
  // packaged users (no `gh auth login`), the spawned gh must inherit the
  // resolved ADE token via GH_TOKEN/GITHUB_TOKEN, otherwise the merge fails.
  function buildAdminMergeScenario(githubServiceOverrides?: Record<string, unknown>) {
    const row = makePrRow({ id: "pr-admin", github_pr_number: 94 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path === "/repos/test-owner/test-repo/pulls/94") {
          return {
            data: makeGitHubPull({
              number: 94,
              draft: false,
              state: "open",
              mergeable: true,
              mergeable_state: "clean",
            }),
          };
        }
        if (args.method === "PUT") {
          // Branch-protection rejection that triggers the admin bypass.
          throw new Error("405 At least 1 approving review is required by reviewers with write access. (branch protection)");
        }
        throw new Error(`Unexpected GitHub API call: ${args.method} ${args.path}`);
      }),
      ...githubServiceOverrides,
    });
    const laneService = makeLaneService();
    laneService.getLaneBaseAndBranch.mockReturnValue({ worktreePath: "/tmp/lane-wt" });
    const { service } = buildService({ db, githubService, laneService });
    return { service };
  }

  it("injects the resolved PAT into the gh admin-merge child env", async () => {
    mockChildProcess.spawn.mockImplementation(() => makeFakeGhChild());
    const { service } = buildAdminMergeScenario({ getTokenOrThrow: vi.fn(() => "ghp_test") });

    const result = await service.land({ prId: "pr-admin", method: "squash", bypassRules: true });

    expect(result.success).toBe(true);
    expect(mockChildProcess.spawn).toHaveBeenCalledWith(
      "gh",
      expect.arrayContaining(["pr", "merge", "--admin"]),
      expect.objectContaining({
        env: expect.objectContaining({ GH_TOKEN: "ghp_test", GITHUB_TOKEN: "ghp_test" }),
      }),
    );
  });

  it("falls back to process.env when no token is resolvable (no crash)", async () => {
    mockChildProcess.spawn.mockImplementation(() => makeFakeGhChild());
    const { service } = buildAdminMergeScenario({
      getTokenOrThrow: vi.fn(() => {
        throw new Error("no token");
      }),
    });

    const result = await service.land({ prId: "pr-admin", method: "squash", bypassRules: true });

    expect(result.success).toBe(true);
    const spawnEnv = mockChildProcess.spawn.mock.calls[0]?.[2]?.env;
    expect(spawnEnv).toBe(process.env);
  });
});

describe("prService.createFromLane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defaults omitted PR titles to source lane and target lane names", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("stop after payload capture")),
    });
    const laneService = makeLaneService([
      makeFakeLane(),
      makeFakeLane({
        id: "lane-primary",
        name: "Primary",
        laneType: "primary",
        baseRef: "refs/heads/main",
        branchRef: "refs/heads/main",
        parentLaneId: null,
      }),
    ]);

    const { service } = buildService({ githubService: ghService, laneService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        body: "description",
        draft: false,
        allowDirtyWorktree: true,
      } as any),
    ).rejects.toThrow('Failed to create pull request for "my-feature" → "main": stop after payload capture');

    expect(ghService.apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({
          title: "my-feature -> Primary",
        }),
      }),
    );
  });

  it("wraps githubService.apiRequest errors with branch context", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("Validation Failed: A pull request already exists")),
    });

    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "description",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow(
      'Failed to create pull request for "my-feature" \u2192 "main": Validation Failed: A pull request already exists',
    );
  });

  it("opens the PR for the branch the worktree is on when the lane record is stale", async () => {
    // `git switch -c` inside the worktree; ADE's record still names my-feature.
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("stop after the request")),
    });
    const laneService = makeLaneService();
    const { service } = buildService({ githubService: ghService, laneService, checkedOutBranch: "my-feature-v2" });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow('"my-feature-v2" \u2192 "main"');

    const createRequest = ghService.apiRequest.mock.calls.find(([request]: any[]) => request?.method === "POST")?.[0];
    expect(createRequest?.body).toMatchObject({ head: "my-feature-v2", base: "main" });
    expect(laneService.updateBranchRef).toHaveBeenCalledWith(LANE_ID, "my-feature-v2");
    // Its upstream still names my-feature, so the new branch is pushed by name.
    expect(mockGit.runGit).toHaveBeenCalledWith(["push", "-u", "origin", "my-feature-v2"], expect.anything());
    expect(mockGit.runGit).not.toHaveBeenCalledWith(
      expect.arrayContaining(["my-feature"]),
      expect.anything(),
    );
  });

  it("preserves non-Error throwables in the wrapped message", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue("string error"),
    });

    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow(
      'Failed to create pull request for "my-feature" \u2192 "main": string error',
    );
  });

  it("extracts PR number from successful creation response", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockResolvedValue({
        data: {
          number: 99,
          html_url: "https://github.com/test-owner/test-repo/pull/99",
          node_id: "PR_node1",
          title: "My PR",
          state: "open",
          draft: false,
          merged_at: null,
          head: { ref: "my-feature" },
          base: { ref: "main" },
          additions: 10,
          deletions: 2,
        },
        response: { status: 201 },
      }),
    });

    const db = makeMockDb();
    // refreshOne calls getRow → fetchPr → apiRequest(GET) → so we need
    // db.get to return the inserted row, and apiRequest for the refresh GET
    // We'll make db.get return a valid row on the second call (after upsertRow
    // inserts via db.run). On the first call (inside upsertRow's getRowForLane),
    // return null so it does an INSERT.
    let getCallCount = 0;
    db.get.mockImplementation(() => {
      getCallCount++;
      if (getCallCount === 1) {
        // getRowForLane inside upsertRow — no existing row
        return null;
      }
      // requireRow inside refreshOne — return the row
      return {
        id: "fake-uuid",
        lane_id: LANE_ID,
        project_id: "proj-1",
        repo_owner: "test-owner",
        repo_name: "test-repo",
        github_pr_number: 99,
        github_url: "https://github.com/test-owner/test-repo/pull/99",
        github_node_id: "PR_node1",
        title: "My PR",
        state: "open",
        base_branch: "main",
        head_branch: "my-feature",
        checks_status: "none",
        review_status: "none",
        additions: 10,
        deletions: 2,
        last_synced_at: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      };
    });

    // After the initial POST for creation, refreshOne calls fetchPr (GET)
    // and then several more GET calls for checks, reviews, comments, files, etc.
    // We need apiRequest to handle both the initial POST and subsequent GETs.
    let apiCallCount = 0;
    ghService.apiRequest.mockImplementation(async (args: any) => {
      apiCallCount++;
      if (apiCallCount === 1) {
        // The POST to create the PR
        return {
          data: {
            number: 99,
            html_url: "https://github.com/test-owner/test-repo/pull/99",
            node_id: "PR_node1",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            head: { ref: "my-feature" },
            base: { ref: "main" },
            additions: 10,
            deletions: 2,
          },
          response: { status: 201, headers: new Headers() },
        };
      }
      // All subsequent GETs (fetchPr, checks, reviews, comments, files, actions)
      return {
        data: args.path.endsWith("/pulls/99")
          ? {
              number: 99,
              html_url: "https://github.com/test-owner/test-repo/pull/99",
              title: "My PR",
              state: "open",
              draft: false,
              merged_at: null,
              head: { ref: "my-feature", sha: "abc123" },
              base: { ref: "main" },
              additions: 10,
              deletions: 2,
            }
          : [],
        response: {
          status: 200,
          headers: new Headers(),
        },
      };
    });

    const { service } = buildService({ githubService: ghService, db });

    const result = await service.createFromLane({
      laneId: LANE_ID,
      title: "My PR",
      body: "description",
      draft: false,
      allowDirtyWorktree: true,
    });

    expect(result.githubPrNumber).toBe(99);
    expect(result.headBranch).toBe("my-feature");
    expect(result.baseBranch).toBe("main");
  });

  it("creates secret chat transcript gists and patches PR body when enabled", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const createSecretGist = vi.fn(async () => ({
      id: "gist-1",
      htmlUrl: "https://gist.github.com/octocat/gist-1",
    }));
    const apiRequest = vi.fn(async (args: any) => {
      if (args.method === "POST" && args.path.endsWith("/pulls")) {
        return {
          data: {
            number: 99,
            html_url: "https://github.com/test-owner/test-repo/pull/99",
            node_id: "PR_node1",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            body: args.body.body,
            head: { ref: "my-feature" },
            base: { ref: "main" },
            additions: 10,
            deletions: 2,
          },
          response: { status: 201, headers: new Headers() },
        };
      }
      if (args.method === "PATCH" && args.path.endsWith("/pulls/99")) {
        return { data: {}, response: { status: 200, headers: new Headers() } };
      }
      if (args.method === "GET" && args.path.endsWith("/pulls/99")) {
        return {
          data: {
            number: 99,
            html_url: "https://github.com/test-owner/test-repo/pull/99",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            head: { ref: "my-feature", sha: "abc123" },
            base: { ref: "main", sha: "base123" },
            additions: 10,
            deletions: 2,
          },
          response: { status: 200, headers: new Headers() },
        };
      }
      if (args.path.endsWith("/commits/abc123/status")) {
        return { data: { state: "success", statuses: [] }, response: { status: 200, headers: new Headers() } };
      }
      if (args.path.endsWith("/commits/abc123/check-runs")) {
        return { data: { check_runs: [] }, response: { status: 200, headers: new Headers() } };
      }
      if (args.path.endsWith("/pulls/99/reviews")) {
        return { data: [], response: { status: 200, headers: new Headers() } };
      }
      if (args.path.includes("/compare/")) {
        return { data: { behind_by: 0 }, response: { status: 200, headers: new Headers() } };
      }
      return { data: [], response: { status: 200, headers: new Headers() } };
    });
    const ghService = makeGithubService({ apiRequest, createSecretGist });
    const { service } = buildService({
      db,
      githubService: ghService,
      projectConfigService: {
        get: vi.fn(() => ({ effective: { github: { prTranscriptGists: { enabled: true } } } })),
      },
    });
    service.setAgentChatService({
      listSessions: vi.fn(async () => [{
        sessionId: "chat-1",
        laneId: LANE_ID,
        provider: "codex",
        model: "gpt-5-codex",
        title: "Ship transcript links",
        startedAt: "2026-06-01T10:00:00.000Z",
        lastActivityAt: "2026-06-01T11:00:00.000Z",
      }]),
      readTranscript: vi.fn(async () => [
        { role: "user", text: "Please implement transcript gists.", timestamp: "2026-06-01T10:00:00.000Z" },
        { role: "assistant", text: "Done.", timestamp: "2026-06-01T10:01:00.000Z" },
      ]),
    } as any);

    await service.createFromLane({
      laneId: LANE_ID,
      title: "My PR",
      body: "description",
      draft: false,
      allowDirtyWorktree: true,
    });

    expect(createSecretGist).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining("test-owner/test-repo#99"),
      files: {
        "README.md": {
          content: expect.stringContaining("# Ship transcript links"),
        },
      },
    }));
    const patchedBodies = apiRequest.mock.calls
      .map(([call]) => call)
      .filter((call) => call.method === "PATCH" && call.path.endsWith("/pulls/99"))
      .map((call) => call.body.body);
    expect(patchedBodies).toEqual(expect.arrayContaining([
      expect.stringContaining("https://gist.github.com/octocat/gist-1"),
    ]));
    expect(patchedBodies.at(-1)).toContain("DAEX chat transcripts");
  });

  it("does not recreate transcript gists when the PR body already has transcript links", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const createSecretGist = vi.fn(async () => ({
      id: "gist-1",
      htmlUrl: "https://gist.github.com/octocat/gist-1",
    }));
    const apiRequest = vi.fn(async (args: any) => {
      if (args.method === "POST" && args.path.endsWith("/pulls")) {
        return {
          data: {
            number: 99,
            html_url: "https://github.com/test-owner/test-repo/pull/99",
            node_id: "PR_node1",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            body: args.body.body,
            head: { ref: "my-feature" },
            base: { ref: "main" },
            additions: 10,
            deletions: 2,
          },
          response: { status: 201, headers: new Headers() },
        };
      }
      if (args.method === "GET" && args.path.endsWith("/pulls/99")) {
        return {
          data: {
            number: 99,
            html_url: "https://github.com/test-owner/test-repo/pull/99",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            head: { ref: "my-feature", sha: "abc123" },
            base: { ref: "main", sha: "base123" },
            additions: 10,
            deletions: 2,
          },
          response: { status: 200, headers: new Headers() },
        };
      }
      if (args.path.endsWith("/commits/abc123/status")) {
        return { data: { state: "success", statuses: [] }, response: { status: 200, headers: new Headers() } };
      }
      if (args.path.endsWith("/commits/abc123/check-runs")) {
        return { data: { check_runs: [] }, response: { status: 200, headers: new Headers() } };
      }
      if (args.path.endsWith("/pulls/99/reviews")) {
        return { data: [], response: { status: 200, headers: new Headers() } };
      }
      if (args.path.includes("/compare/")) {
        return { data: { behind_by: 0 }, response: { status: 200, headers: new Headers() } };
      }
      return { data: [], response: { status: 200, headers: new Headers() } };
    });
    const ghService = makeGithubService({ apiRequest, createSecretGist });
    const { service } = buildService({
      db,
      githubService: ghService,
      projectConfigService: {
        get: vi.fn(() => ({ effective: { github: { prTranscriptGists: { enabled: true } } } })),
      },
    });
    service.setAgentChatService({
      listSessions: vi.fn(async () => [{
        sessionId: "chat-1",
        laneId: LANE_ID,
        provider: "codex",
        model: "gpt-5-codex",
        title: "Ship transcript links",
        startedAt: "2026-06-01T10:00:00.000Z",
        lastActivityAt: "2026-06-01T11:00:00.000Z",
      }]),
      readTranscript: vi.fn(async () => [
        { role: "user", text: "Please implement transcript gists.", timestamp: "2026-06-01T10:00:00.000Z" },
      ]),
    } as any);

    await service.createFromLane({
      laneId: LANE_ID,
      title: "My PR",
      body: [
        "description",
        "",
        "<!-- ade:transcript-gists v=1 count=1 -->",
        "## DAEX chat transcripts",
        "",
        "- [Existing](https://gist.github.com/octocat/existing)",
        "<!-- /ade:transcript-gists -->",
      ].join("\n"),
      draft: false,
      allowDirtyWorktree: true,
    });

    expect(createSecretGist).not.toHaveBeenCalled();
    const patchedBodies = apiRequest.mock.calls
      .map(([call]) => call)
      .filter((call) => call.method === "PATCH" && call.path.endsWith("/pulls/99"))
      .map((call) => call.body.body);
    expect(patchedBodies.some((body) => body.includes("https://gist.github.com/octocat/gist-1"))).toBe(false);
  });

  it("adds a closing Linear reference (Fixes) by default when creating a PR from a linked lane", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("stop after payload capture")),
    });
    const laneService = makeLaneService([
      makeFakeLane({
        linearIssue: {
          id: "issue-1",
          identifier: "ADE-123",
          title: "Connect Linear PR linking",
          description: null,
          url: "https://linear.app/ade/issue/ADE-123/connect-linear-pr-linking",
          projectId: "project-1",
          projectSlug: "ade",
          teamId: "team-1",
          teamKey: "ADE",
          stateId: "state-1",
          stateName: "In Progress",
          stateType: "started",
          priority: 0,
          priorityLabel: "none",
          labels: [],
          assigneeId: null,
          assigneeName: null,
          createdAt: "2026-05-08T00:00:00.000Z",
          updatedAt: "2026-05-08T00:00:00.000Z",
        },
      }),
    ]);

    const { service } = buildService({ githubService: ghService, laneService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "description",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow('Failed to create pull request for "my-feature" → "main": stop after payload capture');

    expect(ghService.apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({
          title: "My PR",
          // Body starts with the Linear ref + description, then the auto-appended
          // "Open in ADE" deeplink footer block (idempotent marker).
          body: expect.stringMatching(/^Fixes ADE-123\n\ndescription/),
        }),
      }),
    );
    expect(ghService.apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          body: expect.stringContaining("<!-- ade:link v=1"),
        }),
      }),
    );
  });

  it("omits the Open in DAEX footer when github.prDeeplinkFooter is false and honors per-PR includeAdeLink overrides", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("stop after payload capture")),
    });
    const laneService = makeLaneService([
      {
        id: LANE_ID,
        name: "Feature",
        laneType: "worktree",
        worktreePath: "/tmp/lane-wt",
        branchRef: "refs/heads/my-feature",
        baseRef: "refs/heads/main",
        linearIssue: {
          id: "lin-1",
          identifier: "ADE-123",
          title: "Test",
          url: "https://linear.app/test/issue/ADE-123",
        },
      },
    ]);
    const projectConfigService = {
      get: vi.fn(() => ({ effective: { github: { prDeeplinkFooter: false } } })),
    } as any;

    const { service } = buildService({ githubService: ghService, laneService, projectConfigService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "Work PR",
        body: "description",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow("stop after payload capture");

    const disabledCall = vi.mocked(ghService.apiRequest).mock.calls.at(-1)?.[0] as { body: { body: string } };
    expect(disabledCall.body.body).toMatch(/^Fixes ADE-123\n\ndescription/);
    expect(disabledCall.body.body).not.toContain("<!-- ade:link");

    // Per-PR override can force it on even when the setting is off.
    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "Work PR with link",
        body: "description",
        draft: false,
        allowDirtyWorktree: true,
        includeAdeLink: true,
      }),
    ).rejects.toThrow("stop after payload capture");

    const forcedOnCall = vi.mocked(ghService.apiRequest).mock.calls.at(-1)?.[0] as { body: { body: string } };
    expect(forcedOnCall.body.body).toContain("<!-- ade:link v=1");
  });

  it("keeps a per-PR footer opt-out after creation when a chat later rewrites the body", async () => {
    const db = makeMockDb();
    const rows = installPullRequestRowStore(db);
    const prNumber = 99;
    const prUrl = `https://github.com/${REPO.owner}/${REPO.name}/pull/${prNumber}`;
    const pullBody = "Description the agent rewrote.";
    const patchBodies: string[] = [];
    const apiRequest = vi.fn(async (args: { method: string; path: string; body?: { body?: string } }) => {
      if (args.method === "POST" && args.path.endsWith("/pulls")) {
        return {
          data: {
            number: prNumber,
            html_url: prUrl,
            node_id: "PR_node99",
            title: "My PR",
            state: "open",
            draft: false,
            merged_at: null,
            body: args.body?.body ?? "",
            head: { ref: "my-feature" },
            base: { ref: "main" },
            additions: 1,
            deletions: 0,
          },
          response: { status: 201, headers: new Headers() },
        };
      }
      if (args.method === "PATCH" && args.path.endsWith(`/pulls/${prNumber}`)) {
        patchBodies.push(String(args.body?.body ?? ""));
        return { data: {}, response: { status: 200, headers: new Headers() } };
      }
      if (args.method === "GET" && args.path.endsWith(`/pulls/${prNumber}`)) {
        return {
          data: {
            number: prNumber,
            html_url: prUrl,
            state: "open",
            body: pullBody,
            head: { ref: "my-feature", repo: { owner: { login: REPO.owner }, name: REPO.name } },
            base: { ref: "main", repo: { owner: { login: REPO.owner }, name: REPO.name } },
          },
          response: { status: 200, headers: new Headers() },
        };
      }
      return { data: [], response: { status: 200, headers: new Headers() } };
    });
    const pullRequestGet = db.get.getMockImplementation();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes("select id") && text.includes("from terminal_sessions")) return { id: params[0] };
      if (text.includes("select lane_id, tool_type from terminal_sessions")) {
        return { lane_id: LANE_ID, tool_type: "claude-chat" };
      }
      return pullRequestGet?.(sql, params) ?? null;
    });
    const { service } = buildService({ db, githubService: makeGithubService({ apiRequest }) });

    await service.createFromLane({
      laneId: LANE_ID,
      title: "My PR",
      body: "description",
      draft: false,
      allowDirtyWorktree: true,
      includeAdeLink: false,
    });

    const row = rows.find((entry) => Number(entry.github_pr_number) === prNumber);
    expect(row?.deeplink_footer_opted_out).toBe(1);
    expect(patchBodies.some((body) => body.includes("<!-- ade:link"))).toBe(false);

    // The chat's `gh pr edit --body` triggers shell body repair with the body
    // above; the per-PR opt-out must keep the footer out.
    const repaired = await service.repairShellPrBody({
      sessionId: "chat-1",
      repoOwner: null,
      repoName: null,
      prNumber,
      listOwnedProof: () => [],
      linkProofToPr: () => {},
    });

    expect(repaired).toEqual({ status: "unchanged" });
    expect(patchBodies.some((body) => body.includes("<!-- ade:link"))).toBe(false);
  });

  it("blocks PR creation when the remote branch has newer commits", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("should not create")),
    });
    mockGit.runGit
      .mockResolvedValueOnce({ exitCode: 0, stdout: "my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "refs/remotes/origin/my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "1\t0\n", stderr: "" });

    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow('The remote branch "my-feature" has 1 newer commit');

    expect(ghService.apiRequest).not.toHaveBeenCalled();
    expect(mockGit.runGit).toHaveBeenNthCalledWith(
      3,
      ["fetch", "--prune", "origin", "+refs/heads/my-feature:refs/remotes/origin/my-feature"],
      expect.objectContaining({ cwd: "/tmp/lane-wt" }),
    );
    expect(mockGit.runGit).not.toHaveBeenCalledWith(["push"], expect.anything());
    expect(mockGit.runGitOrThrow).not.toHaveBeenCalledWith(["push", "--force-with-lease"], expect.anything());
  });

  it("blocks PR creation when remote status cannot be parsed", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("should not create")),
    });
    mockGit.runGit
      .mockResolvedValueOnce({ exitCode: 0, stdout: "my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "refs/remotes/origin/my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "not-a-count\n", stderr: "" });

    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow("Could not read the remote status");

    expect(ghService.apiRequest).not.toHaveBeenCalled();
    expect(mockGit.runGit).not.toHaveBeenCalledWith(["push"], expect.anything());
  });

  it("does not force-push when a create-PR push is rejected", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("should not create")),
    });
    mockGit.runGit
      .mockResolvedValueOnce({ exitCode: 0, stdout: "my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "refs/remotes/origin/my-feature\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "0\t1\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "! [rejected] my-feature -> my-feature (non-fast-forward)" });

    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow("DAEX did not force-push");

    expect(ghService.apiRequest).not.toHaveBeenCalled();
    expect(mockGit.runGitOrThrow).not.toHaveBeenCalledWith(["push", "--force-with-lease"], expect.anything());
  });

  it("throws when GitHub returns an invalid PR number", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockResolvedValue({
        data: { number: null },
        response: { status: 201 },
      }),
    });

    const db = makeMockDb();

    const { service } = buildService({ githubService: ghService, db });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow("GitHub returned an invalid PR number");
  });

  it("throws when lane is not found", async () => {
    const laneService = makeLaneService([]); // empty list
    const { service } = buildService({ laneService });

    await expect(
      service.createFromLane({
        laneId: "nonexistent",
        title: "PR",
        body: "",
        draft: false,
      }),
    ).rejects.toThrow("Lane not found: nonexistent");
  });

  it.each([
    { worktree: "on no branch", checkedOutBranch: undefined },
    { worktree: "detached", checkedOutBranch: "HEAD" },
  ])("throws before pushing or GitHub work when the lane has no branch and its worktree is $worktree", async ({ checkedOutBranch }) => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("should not create")),
      getRepoOrThrow: vi.fn(async () => REPO),
    });
    const laneService = makeLaneService([
      makeFakeLane({
        branchRef: "",
      }),
    ]);
    const { service } = buildService({ githubService: ghService, laneService, checkedOutBranch });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow('Lane "my-feature" has no branch checked out');

    expect(mockGit.runGit.mock.calls.some(([args]) => Array.isArray(args) && args[0] === "push")).toBe(false);
    expect(laneService.updateBranchRef).not.toHaveBeenCalled();
    expect(ghService.getRepoOrThrow).not.toHaveBeenCalled();
    expect(ghService.apiRequest).not.toHaveBeenCalled();
  });

  it("throws before git or GitHub work when the target branch is empty", async () => {
    const ghService = makeGithubService({
      apiRequest: vi.fn().mockRejectedValue(new Error("should not create")),
      getRepoOrThrow: vi.fn(async () => REPO),
    });
    const { service } = buildService({ githubService: ghService });

    await expect(
      service.createFromLane({
        laneId: LANE_ID,
        title: "My PR",
        body: "",
        draft: false,
        baseBranch: "   ",
        allowDirtyWorktree: true,
      }),
    ).rejects.toThrow("Choose a target branch before creating the PR");

    expect(mockGit.runGit).not.toHaveBeenCalled();
    expect(ghService.getRepoOrThrow).not.toHaveBeenCalled();
    expect(ghService.apiRequest).not.toHaveBeenCalled();
  });
});

describe("prService.updateComment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("PATCHes the issue comment by id and maps the response", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({ userLogin: "ade[bot]" })),
      apiRequest: vi.fn(async (request: { method?: string }) => {
        // The ownership pre-check GETs the comment to confirm it belongs to the
        // target PR; the PATCH then performs the edit.
        if (request.method === "GET") {
          return {
            data: {
              id: 555,
              issue_url: "https://api.github.com/repos/test-owner/test-repo/issues/90",
              user: { login: "ade[bot]" },
            },
          };
        }
        return {
          data: {
            id: 555,
            user: { login: "ade[bot]", avatar_url: "https://avatars/ade" },
            body: "Edited body",
            html_url: "https://github.com/test-owner/test-repo/pull/90#issuecomment-555",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-02T00:00:00Z",
          },
        };
      }),
    });
    const { service } = buildService({ db, githubService });

    const result = await service.updateComment({ prId: "pr-row-1", commentId: "555", body: "Edited body" });

    expect(githubService.apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PATCH",
        path: "/repos/test-owner/test-repo/issues/comments/555",
        body: { body: "Edited body" },
      }),
    );
    expect(result.id).toBe("555");
    expect(result.body).toBe("Edited body");
    expect(result.source).toBe("issue");
    expect(result.url).toBe("https://github.com/test-owner/test-repo/pull/90#issuecomment-555");
  });

  it("rejects a comment that belongs to a different PR without PATCHing", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async () => ({
        data: {
          id: 555,
          issue_url: "https://api.github.com/repos/test-owner/test-repo/issues/91",
        },
      })),
    });
    const { service } = buildService({ db, githubService });

    await expect(
      service.updateComment({ prId: "pr-row-1", commentId: "555", body: "Edited body" }),
    ).rejects.toThrow("Comment does not belong to the target PR.");
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("rejects a comment authored by another GitHub account", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus({ userLogin: "octocat" })),
      apiRequest: vi.fn(async (request: { method?: string }) => ({
        data: request.method === "GET"
          ? {
              id: 555,
              issue_url: "https://api.github.com/repos/test-owner/test-repo/issues/90",
              user: { login: "someone-else" },
            }
          : { id: 555 },
      })),
    });
    const { service } = buildService({ db, githubService });

    await expect(
      service.updateComment({ prId: "pr-row-1", commentId: "555", body: "Edited body" }),
    ).rejects.toThrow("only edit comments authored");
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("rejects an invalid comment id without calling GitHub", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [makePrRow()]);
    const githubService = makeGithubService({ apiRequest: vi.fn() });
    const { service } = buildService({ db, githubService });

    await expect(
      service.updateComment({ prId: "pr-row-1", commentId: "not-a-number", body: "x" }),
    ).rejects.toThrow("Invalid comment id.");
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });

  it("throws when the PR row is unknown without calling GitHub", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    const githubService = makeGithubService({ apiRequest: vi.fn() });
    const { service } = buildService({ db, githubService });

    await expect(
      service.updateComment({ prId: "missing", commentId: "1", body: "x" }),
    ).rejects.toThrow();
    expect(githubService.apiRequest).not.toHaveBeenCalled();
  });
});

describe("prService auto-map by branch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const AUTO_BRANCH = "my-feature";

  // Same-repo open PR whose head branch matches makeFakeLane()'s branch.
  function makeAutoMapPull(overrides?: Partial<Record<string, unknown>>) {
    return makeGitHubPull({
      number: 777,
      title: "Auto-map candidate",
      html_url: "https://github.com/test-owner/test-repo/pull/777",
      head: {
        ref: AUTO_BRANCH,
        user: { login: REPO.owner },
        repo: { owner: { login: REPO.owner }, name: REPO.name },
      },
      ...overrides,
    });
  }

  // GitHub mock that serves the branch lookup (list) and the per-PR fetch +
  // body PATCH that linkToLane performs. `ignoreInserts` controls whether a row
  // already exists for the PR.
  function makeAutoMapGithub(pulls: any[]) {
    return makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        const method = args.method ?? "GET";
        if (method === "GET" && /\/pulls\/\d+$/.test(args.path)) {
          const num = Number(args.path.split("/").pop());
          return { data: pulls.find((p) => Number(p.number) === num) ?? makeAutoMapPull() };
        }
        if (method === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: pulls };
        }
        if (method === "PATCH") {
          return { data: {} };
        }
        return { data: {} };
      }),
    });
  }

  function autoMapService(service: ReturnType<typeof buildService>["service"]) {
    return service as typeof service & {
      tryAutoMapLaneByBranch: (laneId: string) => Promise<void>;
      setEventEmitter: (emit: (event: unknown) => void) => void;
    };
  }

  it("links on an exact single same-repo branch match, edges the lane's chat, and emits an auto-link event", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    // A PR an agent opened with `gh pr create` from its chat names no chat. The
    // edge to the chat open in the lane is what lets the merge settle it.
    const pullRequestAll = db.all.getMockImplementation();
    db.all.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from terminal_sessions")) return [{ id: "chat-lane" }];
      return pullRequestAll?.(sql, params) ?? [];
    });
    const pullRequestGet = db.get.getMockImplementation();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from terminal_sessions")) return { id: params[0] };
      return pullRequestGet?.(sql, params) ?? null;
    });
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });
    const events: any[] = [];
    autoMapService(service).setEventEmitter((e) => events.push(e));

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into pull_requests("),
      expect.arrayContaining([LANE_ID, REPO.owner, REPO.name, 777]),
    );
    const chatEdge = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_request_chat_sessions"));
    expect(chatEdge?.[1]?.[3]).toBe(LANE_ID);
    expect(chatEdge?.[1]?.[4]).toBe("chat-lane");
    expect(events).toEqual([
      expect.objectContaining({
        type: "pr-auto-linked",
        prNumber: 777,
        laneId: LANE_ID,
        laneName: "my-feature",
      }),
    ]);
    // The toast's Undo path keys off prId; it must be the real linked row id,
    // never an empty string (otherwise Undo silently no-ops).
    expect(typeof events[0].prId).toBe("string");
    expect(events[0].prId.length).toBeGreaterThan(0);
  });

  it("syncLanePr maps an open PR on the lane branch without the repo-wide sweep", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    const readStoreRow = db.get.getMockImplementation()!;
    db.get.mockImplementation((sql: string, params: unknown[] = []) =>
      String(sql).includes("from lanes")
        ? { lane_type: "worktree", branch_ref: `refs/heads/${AUTO_BRANCH}`, base_ref: "main", archived_at: null }
        : readStoreRow(sql, params));
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });

    const synced = await service.syncLanePr(LANE_ID);

    expect(synced).toEqual(expect.objectContaining({ laneId: LANE_ID, githubPrNumber: 777 }));
    // Every PR list it asked GitHub for was scoped to the lane's branch; the
    // closed-history sweep that took about a minute never ran.
    const listCalls = (githubService.apiRequest as any).mock.calls
      .map(([args]: [{ method?: string; path: string; query?: Record<string, unknown> }]) => args)
      .filter((args: { method?: string; path: string }) =>
        (args.method ?? "GET") === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`);
    expect(listCalls.length).toBeGreaterThan(0);
    expect(listCalls.every((args: { query?: Record<string, unknown> }) =>
      args.query?.head === `${REPO.owner}:${AUTO_BRANCH}`)).toBe(true);
  });

  it("skips a fork PR (different head repo)", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    const forkPull = makeAutoMapPull({
      head: {
        ref: AUTO_BRANCH,
        user: { login: "fork-owner" },
        repo: { owner: { login: "fork-owner" }, name: "fork-repo" },
      },
    });
    const githubService = makeAutoMapGithub([forkPull]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("skips when two lanes match the head branch", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([
      makeFakeLane(),
      makeFakeLane({ id: "lane-dup", name: "dup", branchRef: "refs/heads/my-feature" }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("skips the primary lane", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([
      makeFakeLane({ id: "lane-primary", laneType: "primary" }),
    ]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch("lane-primary");

    expect(db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("skips a lane already mapped to a PR", async () => {
    const db = makeMockDb();
    // Existing row on the same lane + branch => lane is already mapped.
    installPullRequestRowStore(db, [
      makePrRow({ id: "pr-existing", github_pr_number: 12, head_branch: AUTO_BRANCH }),
    ]);
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("skips a PR already mapped to any lane", async () => {
    const db = makeMockDb();
    // Existing row for PR #777 on a *different* lane => PR already mapped.
    installPullRequestRowStore(db, [
      makePrRow({ id: "pr-777", lane_id: "other-lane", github_pr_number: 777, head_branch: "other" }),
    ]);
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("))).toBe(false);
  });

  it("skips a suppressed (previously-unmapped) pair", async () => {
    const db = makeMockDb();
    const rows: any[] = [];
    // Custom store: pull_requests empty; pr_auto_link_ignores has (777, LANE_ID).
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes("from pull_requests")) {
        if (text.includes("lower(repo_owner)") && text.includes("github_pr_number")) {
          const [, owner, name, prNumber] = params;
          return rows.find((r) =>
            String(r.repo_owner).toLowerCase() === String(owner).toLowerCase()
            && String(r.repo_name).toLowerCase() === String(name).toLowerCase()
            && Number(r.github_pr_number) === Number(prNumber)) ?? null;
        }
        return null;
      }
      return null;
    });
    db.all.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from pr_auto_link_ignores")) {
        return [{
          project_id: "proj-1",
          repo_owner: REPO.owner,
          repo_name: REPO.name,
          github_pr_number: 777,
          lane_id: LANE_ID,
          head_branch: AUTO_BRANCH,
          created_at: "2026-01-01T00:00:00Z",
        }];
      }
      if (text.includes("from pull_requests")) return rows;
      return [];
    });
    db.run.mockImplementation((sql: string) => {
      if (String(sql).includes("insert into pull_requests(")) rows.push({});
      return undefined;
    });
    const githubService = makeAutoMapGithub([makeAutoMapPull()]);
    const laneService = makeLaneService([makeFakeLane()]);
    const { service } = buildService({ db, githubService, laneService });

    await autoMapService(service).tryAutoMapLaneByBranch(LANE_ID);

    expect(rows.length).toBe(0);
  });

  it("records suppression on local unmap so auto-map will not re-bind", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, [
      makePrRow({ id: "pr-row-1", github_pr_number: 777, head_branch: AUTO_BRANCH }),
    ]);
    const { service } = buildService({ db });

    await service.delete({ prId: "pr-row-1", closeOnGitHub: false, archiveLane: false });

    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert or replace into pr_auto_link_ignores("),
      expect.arrayContaining([REPO.owner, REPO.name, 777, LANE_ID, AUTO_BRANCH]),
    );
  });

  // A lane's worktree can move to a follow-up branch without the lane record
  // changing (that is what branch drift reports). A PR opened from that branch
  // is still the lane's work, and this is the only path that recovers a PR
  // merged between two polls — the open-PR snapshot never sees it.
  it("links a merged PR on a lane history branch and edges the chat open at its creation", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db, []);
    // terminal_sessions is the chat lookup for both the created_at attribution
    // and the link write; keep the pull_requests store for everything else.
    const pullRequestAll = db.all.getMockImplementation();
    db.all.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from terminal_sessions")) return [{ id: "chat-history" }];
      return pullRequestAll?.(sql, params) ?? [];
    });
    const pullRequestGet = db.get.getMockImplementation();
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      if (String(sql).includes("from terminal_sessions")) return { id: params[0] };
      return pullRequestGet?.(sql, params) ?? null;
    });

    const historyBranch = "feature/follow-up";
    const mergedPull = makeGitHubPull({
      number: 888,
      node_id: "PR_merged_888",
      html_url: "https://github.com/test-owner/test-repo/pull/888",
      title: "Merged follow-up",
      state: "closed",
      merged_at: "2026-01-03T00:00:00Z",
      created_at: "2026-01-02T00:00:00Z",
      updated_at: "2026-01-03T00:00:00Z",
      base: { ref: "main", repo: { owner: { login: REPO.owner }, name: REPO.name } },
      head: {
        ref: historyBranch,
        user: { login: REPO.owner },
        repo: { owner: { login: REPO.owner }, name: REPO.name },
      },
    });
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        const method = args.method ?? "GET";
        if (method === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          return { data: [mergedPull] };
        }
        if (method === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/888`) {
          return { data: { ...mergedPull } };
        }
        if (method === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/888/reviews`) {
          return { data: [] };
        }
        throw new Error(`Unexpected GitHub API request: ${method} ${args.path}`);
      }),
    });
    const laneService = makeLaneService([makeFakeLane()]);
    laneService.listBranchHistory = vi.fn(() => [{ laneId: LANE_ID, branchRef: historyBranch }]);
    const { service } = buildService({ db, githubService, laneService });
    const events: any[] = [];
    autoMapService(service).setEventEmitter((e) => events.push(e));

    const linked = await (service as typeof service & {
      autoLinkLaneBranchHistory: (args: { laneId: string; branchRefs: string[] }) => Promise<number>;
    }).autoLinkLaneBranchHistory({ laneId: LANE_ID, branchRefs: [historyBranch] });

    expect(linked).toBe(1);
    const prInsert = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_requests("));
    expect(prInsert?.[1]).toEqual(expect.arrayContaining([LANE_ID, REPO.owner, REPO.name, 888]));
    const chatEdge = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("insert into pull_request_chat_sessions"));
    expect(chatEdge?.[1]?.[3]).toBe(LANE_ID);
    expect(chatEdge?.[1]?.[4]).toBe("chat-history");
    // A merged backfill is history being filled in, not news: no Undo toast.
    expect(events.filter((event) => event.type === "pr-auto-linked")).toEqual([]);
  });
});

describe("prService hot refresh", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not re-arm an existing hot-refresh window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const onHotRefreshChanged = vi.fn();
    const { service } = buildService({ onHotRefreshChanged });

    service.markHotRefresh(["pr-1"]);
    expect(service.getHotRefreshDelayMs()).toBe(15_000);

    vi.setSystemTime(new Date("2026-01-01T00:00:59.000Z"));
    service.markHotRefresh(["pr-1"]);
    vi.setSystemTime(new Date("2026-01-01T00:01:01.000Z"));

    expect(service.getHotRefreshDelayMs()).toBe(30_000);

    vi.setSystemTime(new Date("2026-01-01T00:03:01.000Z"));
    expect(service.getHotRefreshPrIds()).toEqual([]);
    expect(onHotRefreshChanged).toHaveBeenCalledTimes(2);
  });
});

describe("prService.reconcileOnFocus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Builds a service whose GitHub snapshot succeeds and records the `state`
  // query value of every `/pulls` request, so tests can distinguish the open
  // sweep (state:"open") from the slower closed sweep (state:"all").
  function buildReconcileService() {
    const pullStates: string[] = [];
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { path: string; query?: { state?: string } }) => {
        if (args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`) {
          pullStates.push(String(args.query?.state ?? ""));
          return { data: [] };
        }
        return { data: [] };
      }),
    });
    // Empty db + no lanes → phases 1/3 fetch but phase 2 (merged-heal) is a
    // no-op, keeping the test focused on throttle/single-flight/cadence.
    const db = makeMockDb();
    const { service } = buildService({ db, githubService, laneService: makeLaneService([]) });
    return { service, githubService, pullStates };
  }

  it("runs the open sweep + closed sweep on a forced reconcile", async () => {
    const { service, pullStates } = buildReconcileService();

    const result = await service.reconcileOnFocus({ force: true });

    expect(pullStates).toContain("open");
    expect(pullStates).toContain("all");
    expect(result.closedSwept).toBe(true);
  });

  it("skips (returns zeros) when called again within the min-interval without force", async () => {
    const { service, pullStates } = buildReconcileService();

    await service.reconcileOnFocus({ force: true });
    pullStates.length = 0;

    // Immediately (well within RECONCILE_MIN_INTERVAL_MS) — should short-circuit.
    const result = await service.reconcileOnFocus();

    expect(result).toEqual({ open: 0, healed: 0, closedSwept: false });
    expect(pullStates).toEqual([]);
  });

  it("bypasses the min-interval throttle when force is set", async () => {
    const { service, pullStates } = buildReconcileService();

    await service.reconcileOnFocus({ force: true });
    pullStates.length = 0;

    const result = await service.reconcileOnFocus({ force: true });

    // Forced reconcile fetches again despite the recent run.
    expect(pullStates).toContain("open");
    expect(result.closedSwept).toBe(true);
  });

  it("single-flights concurrent reconciles (second call returns zeros)", async () => {
    const { service } = buildReconcileService();

    const [first, second] = await Promise.all([
      service.reconcileOnFocus({ force: true }),
      service.reconcileOnFocus({ force: true }),
    ]);

    // Exactly one of the two ran; the other was single-flighted to zeros.
    const ranClosedSweep = [first, second].filter((r) => r.closedSwept === true);
    const returnedZeros = [first, second].filter(
      (r) => r.open === 0 && r.healed === 0 && r.closedSwept === false,
    );
    expect(ranClosedSweep).toHaveLength(1);
    expect(returnedZeros).toHaveLength(1);
  });

  it("honors the closed-sweep cadence: open sweep runs but closed sweep is skipped within the interval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const { service, pullStates } = buildReconcileService();

    // First (unforced) reconcile: lastClosedSweepAtMs starts at 0, so the closed
    // sweep runs on the very first focus after open.
    const first = await service.reconcileOnFocus();
    expect(first.closedSwept).toBe(true);
    pullStates.length = 0;

    // Advance 2 minutes: past the 90s min-interval, but well inside the 30-min
    // closed-sweep interval.
    vi.setSystemTime(new Date("2026-01-01T00:02:00.000Z"));
    const second = await service.reconcileOnFocus();

    expect(pullStates).toContain("open"); // open sweep still runs
    expect(pullStates).not.toContain("all"); // closed sweep is throttled
    expect(second.closedSwept).toBe(false);
  });

  it("emits pr-reconcile running/idle events around a reconcile", async () => {
    const { service } = buildReconcileService();
    const events: Array<{ type: string; state?: string }> = [];
    service.setEventEmitter((event) => {
      events.push(event as { type: string; state?: string });
    });

    await service.reconcileOnFocus({ force: true });

    const reconcileEvents = events.filter((e) => e.type === "pr-reconcile");
    expect(reconcileEvents.map((e) => e.state)).toEqual(["running", "idle"]);
  });
});

describe("prService detached PR rows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * A PR outlives its lane: deleting the lane detaches the row rather than deleting
   * it, so merged history keeps its ADE identity. These tests pin the three ways that
   * previously went wrong.
   */
  function detachedRow(overrides?: Record<string, unknown>) {
    return makePrRow({
      id: "pr-detached",
      github_pr_number: 90,
      detached_at: "2026-07-30T00:00:00Z",
      detached_lane_name: "auto-naming",
      detached_lane_color: "#4ADE80",
      detached_provenance: JSON.stringify({ chats: 3, artifacts: 2, checkpoints: 5 }),
      ...overrides,
    });
  }

  function githubServiceForPr90(row: { github_url: string; title: string }) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.path === "/repos/test-owner/test-repo/pulls/90") {
          return {
            data: makeGitHubPull({
              number: 90,
              html_url: row.github_url,
              title: row.title,
              state: "closed",
              merged: true,
              merged_at: "2026-07-29T00:00:00Z",
              head: { ref: "my-feature", sha: "head-sha" },
              base: { ref: "main", sha: "base-sha" },
            }),
          };
        }
        if (args.path.includes("/status")) return { data: { state: "success", statuses: [] } };
        if (args.path.includes("/check-runs")) return { data: { check_runs: [] } };
        if (args.path.includes("/reviews")) return { data: [] };
        if (args.path.includes("/compare/")) return { data: { behind_by: 0 } };
        return { data: {} };
      }),
    });
  }

  it("updates a detached row instead of re-inserting its primary key", async () => {
    // The lane-branch lookup is live-only, so it cannot see a detached row. Resolving
    // by identity first is what keeps this an UPDATE — otherwise every merged PR whose
    // lane was deleted would hit a duplicate-primary-key insert on open.
    const row = detachedRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const { service } = buildService({ db, githubService: githubServiceForPr90(row) });

    await service.getStatus("pr-detached");

    const sqlRun: string[] = db.run.mock.calls.map(([sql]: [unknown]) => String(sql));
    expect(sqlRun.some((sql: string) => sql.includes("update pull_requests"))).toBe(true);
    expect(sqlRun.some((sql: string) => sql.includes("insert into pull_requests"))).toBe(false);
  });

  it("preserves detached pull request history after lane deletion", async () => {
    // A background refresh must never resurrect history. The lane is gone, so nothing
    // can reclaim the row.
    const row = detachedRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const { service } = buildService({
      db,
      githubService: githubServiceForPr90(row),
      laneService: makeLaneService([]),
    });

    await service.getStatus("pr-detached");

    const clearedDetach = db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("set detached_at = null"),
    );
    expect(clearedDetach).toBe(false);
  });

  it("keeps a detached row detached when its lane moved to another branch", async () => {
    // switchBranch/rename detach while the lane lives on. Lane existence alone is not
    // enough to reclaim — the lane must still track this PR's head branch, or a poll
    // would reattach a PR to a lane that has moved on.
    const row = detachedRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes("from lanes")) return { branch_ref: "refs/heads/some-other-branch" };
      if (!text.includes("from pull_requests")) return null;
      if (text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const { service } = buildService({ db, githubService: githubServiceForPr90(row) });

    await service.getStatus("pr-detached");

    const clearedDetach = db.run.mock.calls.some(([sql]: [unknown]) =>
      String(sql).includes("set detached_at = null"),
    );
    expect(clearedDetach).toBe(false);
  });

  it("reclaims a detached row when a lane on the same branch takes it back", async () => {
    const row = detachedRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    db.get.mockImplementation((sql: string, params: unknown[] = []) => {
      const text = String(sql);
      if (text.includes("from lanes")) return { branch_ref: "refs/heads/my-feature" };
      if (!text.includes("from pull_requests")) return null;
      if (text.includes("where id = ?")) {
        return params[0] === row.id ? row : null;
      }
      return null;
    });
    const { service } = buildService({ db, githubService: githubServiceForPr90(row) });

    await service.getStatus("pr-detached");

    const clearCall = db.run.mock.calls.find(([sql]: [unknown]) =>
      String(sql).includes("set detached_at = null"),
    );
    expect(clearCall).toBeTruthy();
    // The dead lane's provenance goes with the marker — it describes a lane this PR
    // no longer belongs to.
    expect(String(clearCall?.[0])).toContain("detached_lane_name = null");
    expect(String(clearCall?.[0])).toContain("detached_provenance = null");
  });

  it("exposes frozen lane provenance on the summary of a detached row", async () => {
    const row = detachedRow();
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const { service } = buildService({ db });

    const detached = service.listAll().find((entry: { id: string }) => entry.id === "pr-detached");

    expect(detached?.detached).toMatchObject({
      laneName: "auto-naming",
      laneColor: "#4ADE80",
      chats: 3,
      artifacts: 2,
    });
    expect(detached?.laneId).toBe(LANE_ID);
  });
});

describe("computeStatus merge-box GraphQL brake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /**
   * A rate-limit rejection as the GitHub service actually throws it: the kind is
   * on the error as data (`GitHubRateLimitError` / `GithubCredentialAttemptError`
   * both carry it), never inferred from the message.
   */
  function rateLimitError(resetAtMs: number | null): Error {
    const error = new Error("API rate limit exceeded (rate limit exceeded; resets at ...)");
    Object.assign(error, {
      authFailure: { kind: "rate_limited", message: error.message, retryAt: null },
      rateLimitResetAtMs: resetAtMs,
    });
    return error;
  }

  function mergeBoxOkPayload() {
    return {
      data: {
        data: {
          repository: {
            viewerPermission: "WRITE",
            pullRequest: {
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: null,
              headRefOid: "head-sha",
              baseRefName: "main",
              baseRef: { branchProtectionRule: null },
              latestOpinionatedReviews: { nodes: [] },
            },
          },
        },
      },
    };
  }

  /**
   * REST for a status compute: the pull, combined status, check-runs, reviews
   * and compare. All five go through `githubService.apiRequest`, which is where
   * If-None-Match / ETag lives — they are deliberately not stubbed away.
   */
  function restStatusResponse(args: { path: string }): unknown | null {
    if (args.path === "/repos/test-owner/test-repo/pulls/90") {
      return {
        data: makeGitHubPull({
          number: 90,
          mergeable: true,
          mergeable_state: "clean",
          head: { ref: "my-feature", sha: "head-sha" },
          base: { ref: "main", sha: "base-sha" },
        }),
      };
    }
    if (args.path === "/repos/test-owner/test-repo/commits/head-sha/status") {
      return { data: { state: "success", statuses: [] } };
    }
    if (args.path === "/repos/test-owner/test-repo/commits/head-sha/check-runs") {
      return { data: { check_runs: [] } };
    }
    if (args.path === "/repos/test-owner/test-repo/pulls/90/reviews") return { data: [] };
    if (args.path.includes("/compare/")) return { data: { behind_by: 0 } };
    if (args.path.includes("/rules/branches/")) return { data: [] };
    if (args.path.includes("/protection")) return { data: {} };
    return null;
  }

  /** The merge box's own requests; the review-visibility read has its own count. */
  function graphqlCalls(githubService: any): Array<{ query: string }> {
    return allGraphqlCalls(githubService).filter((call) => !call.query.includes("AdePullRequestVisibility"));
  }

  function allGraphqlCalls(githubService: any): Array<{ query: string }> {
    return githubService.apiRequest.mock.calls
      .filter(([args]: [{ method?: string; path: string }]) =>
        args.method === "POST" && args.path === "/graphql")
      .map(([args]: [{ body?: { query?: string } }]) => ({ query: String(args.body?.query ?? "") }));
  }

  it("makes no GraphQL attempt at all until the reset GitHub named, and warns once", async () => {
    // The 2026-08-21 runaway: `getStatus` sits on the detail pane's 2.5s
    // mergeability re-poll, so a rate-limited GraphQL read was retried ~47x/min
    // for a single PR across two hours. The brake has to make the *request
    // count* zero — GitHub asks integrations to stop while limited — not merely
    // stretch the cadence.
    const row = makePrRow({ id: "pr-brake", github_pr_number: 90 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const resetAtMs = Date.now() + 42 * 60_000;
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.method === "POST" && args.path === "/graphql") throw rateLimitError(resetAtMs);
        return restStatusResponse(args) ?? { data: {} };
      }),
    });
    const { service, logger } = buildService({ db, githubService });

    for (let i = 0; i < 25; i += 1) {
      await service.getStatus("pr-brake");
    }

    // One attempt total: the first arms the cooldown, the other 24 never reach
    // GitHub. Without the brake this is 25 attempts (50 with the old fallback).
    // The merge box and the visibility read share the brake, so the first
    // poll's concurrent reads are the only ones that ever reach GitHub.
    expect(allGraphqlCalls(githubService).length).toBeLessThanOrEqual(2);
    const warnEvents: string[] = logger.warn.mock.calls.map(([event]: [string]) => event);
    expect(warnEvents.filter((event) => event === "prs.computeStatus.graphql_rate_limited"))
      .toHaveLength(1);
    expect(warnEvents.filter((event) => event === "prs.computeStatus.graphql_rate_limit_cooldown"))
      .toHaveLength(1);
    // The runaway's two log lines are gone entirely, not merely thinned.
    expect(warnEvents).not.toContain("prs.computeStatus.stack_graphql_fallback");
    expect(warnEvents).not.toContain("prs.computeStatus.graphql_failed");
  });

  it("never spends the stack fallback on a rate limit", async () => {
    // The fallback re-asks the same endpoint without one field. That can only
    // fix schema drift, so on a rate limit it doubled the spend for nothing.
    const row = makePrRow({ id: "pr-brake-fallback", github_pr_number: 90 });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method?: string; path: string }) => {
        if (args.method === "POST" && args.path === "/graphql") throw rateLimitError(null);
        return restStatusResponse(args) ?? { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService });

    await service.getStatus("pr-brake-fallback");

    expect(graphqlCalls(githubService)).toHaveLength(1);
  });

  it("stops re-discovering a missing stack field once GitHub has rejected it", async () => {
    // `stack` is a GitHub-stacks schema field: a repo either has it or never
    // will. Rediscovering that on every 2.5s tick is a permanent 2x on the
    // merge-box read for every repo that does not use stacks. Time moves past
    // the raw-pull memo and the quiet reuse between reads, so the brake — not
    // either of those caches — is what keeps the field off the wire.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    try {
      let pullReads = 0;
      const row = makePrRow({ id: "pr-brake-schema", github_pr_number: 90 });
      const db = makeMockDb();
      installPullRequestRowStore(db, [row]);
      const githubService = makeGithubService({
        apiRequest: vi.fn(async (args: { method?: string; path: string; body?: { query?: string } }) => {
          if (args.method === "POST" && args.path === "/graphql") {
            if (String(args.body?.query ?? "").includes("stack {")) {
              throw new Error("Field 'stack' doesn't exist on type 'PullRequest'");
            }
            return mergeBoxOkPayload();
          }
          if (args.method === "GET" && args.path === `/repos/${REPO.owner}/${REPO.name}/pulls/90`) {
            pullReads += 1;
            return {
              data: makeGitHubPull({
                number: 90,
                mergeable: true,
                mergeable_state: "clean",
                updated_at: new Date(Date.now() + pullReads * 1_000).toISOString(),
                head: { ref: "my-feature", sha: "head-sha" },
                base: { ref: "main", sha: "base-sha" },
              }),
            };
          }
          return restStatusResponse(args) ?? { data: {} };
        }),
      });
      const { service, logger } = buildService({ db, githubService });

      const first = await service.getStatus("pr-brake-schema");
      const calls = [...graphqlCalls(githubService)];
      for (let i = 0; i < 9; i += 1) {
        vi.setSystemTime(new Date(Date.now() + 6_000));
        await service.getStatus("pr-brake-schema");
      }

      // First compute pays the discovery (stack, then no-stack); the next nine
      // ask once each, and the merge box keeps working throughout.
      expect(calls).toHaveLength(2);
      expect(calls[0]?.query).toContain("stack {");
      expect(calls[1]?.query).not.toContain("stack {");
      expect(graphqlCalls(githubService)).toHaveLength(2 + 9);
      expect(graphqlCalls(githubService).slice(2).every((call) => !call.query.includes("stack {")))
        .toBe(true);
      expect(first.mergeStateStatus).toBe("clean");
      expect(
        logger.warn.mock.calls.filter(([event]: [string]) => event === "prs.computeStatus.stack_graphql_fallback"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("reconcile sweep delta pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function pullsCalls(githubService: any): Array<Record<string, unknown>> {
    return githubService.apiRequest.mock.calls
      .filter(([args]: [{ path?: string }]) => args.path === `/repos/${REPO.owner}/${REPO.name}/pulls`)
      .map(([args]: [{ query?: Record<string, unknown> }]) => args.query ?? {});
  }

  /**
   * Two full pages plus an empty third, every row already older than any delta
   * boundary a second sweep could derive. A full walk therefore costs three
   * requests and a delta walk costs one.
   */
  function makeSweptPulls(page: number, count: number, updatedAt: string) {
    return Array.from({ length: count }, (_value, index) => makeGitHubPull({
      number: (page - 1) * 100 + index + 1,
      title: `Swept PR ${(page - 1) * 100 + index + 1}`,
      head: { ref: `feature/swept-${(page - 1) * 100 + index + 1}` },
      updated_at: updatedAt,
    }));
  }

  function makePagedGithubService(updatedAt: string) {
    return makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: { page?: number } }) => {
        const page = Number(args.query?.page ?? 1);
        if (page > 2) return { data: [] };
        return { data: makeSweptPulls(page, 100, updatedAt) };
      }),
    });
  }

  /**
   * Two pages ending in a SHORT one, so the walk completes inside either page
   * budget — the open sweep's 10 and the closed sweep's 2. Tests that need a
   * cursor to exist afterwards have to use this rather than
   * `makePagedGithubService`, whose second full page exhausts the closed
   * budget and therefore (correctly) records no cursor at all.
   */
  function makeCompletingGithubService(updatedAt: string) {
    return makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: { page?: number } }) => {
        const page = Number(args.query?.page ?? 1);
        if (page > 2) return { data: [] };
        return { data: makeSweptPulls(page, page === 1 ? 100 : 40, updatedAt) };
      }),
    });
  }

  it("walks every page on the first sweep, then stops at the boundary on the next", async () => {
    const githubService = makePagedGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const firstSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const secondSweep = pullsCalls(githubService).slice(firstSweep.length);

    // No cursor yet, so the safety-net full walk: two full pages then the empty
    // third that ends it.
    expect(firstSweep.map((query) => query.page)).toEqual([1, 2, 3]);
    // Cursor in hand, page 1 already contains rows older than the boundary, so
    // pages 2 and 3 are never asked for.
    expect(secondSweep.map((query) => query.page)).toEqual([1]);
  });

  it("sends sort=updated with an explicit direction=desc on every sweep page", async () => {
    // GitHub documents the default direction as `desc` only for `sort=created`.
    // Passing `sort=updated` flips the documented default to `asc`, which would
    // walk oldest-first and fire the early exit on the first row of page 1.
    const githubService = makePagedGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });

    expect(pullsCalls(githubService).length).toBeGreaterThan(0);
    for (const query of pullsCalls(githubService)) {
      expect(query).toEqual(expect.objectContaining({ sort: "updated", direction: "desc" }));
    }
  });

  it("keeps walking while every listed PR is newer than the boundary", async () => {
    // The delta is an early exit, not a page cap: a repo where everything moved
    // since the last sweep still gets the whole list.
    const githubService = makePagedGithubService(new Date(Date.now() + 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const firstSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({ force: true, automaticRefresh: true });

    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1, 2, 3]);
  });

  it("does not truncate a user-driven read", async () => {
    // Only the automatic reconcile sweeps take the delta. A user paging history
    // is asking deliberately, and its "may have more" affordance describes the
    // page window it actually walked.
    const githubService = makePagedGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const firstSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({ force: true });

    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1, 2, 3]);
  });

  it("keeps the open and closed sweep cursors apart", async () => {
    // The open sweep never lists a closed PR, so letting it advance the closed
    // cursor would hide every PR that closed between closed sweeps. The open
    // walk here completes, so it really does record a cursor — the closed sweep
    // that follows must still walk both its pages.
    const githubService = makeCompletingGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const openSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });

    const closedSweep = pullsCalls(githubService).slice(openSweep.length);
    expect(closedSweep.every((query) => query.state === "all")).toBe(true);
    expect(closedSweep.map((query) => query.page)).toEqual([1, 2]);
  });

  /**
   * A repo whose entire history fits on one page. Every row is old enough to
   * sit behind any delta boundary, so this is the case where "contains an old
   * item" and "was truncated" come apart.
   */
  function makeSinglePageGithubService(count: number) {
    return makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: { page?: number } }) => {
        if (Number(args.query?.page ?? 1) > 1) return { data: [] };
        return {
          data: Array.from({ length: count }, (_value, index) => makeGitHubPull({
            number: index + 1,
            title: `Small repo PR ${index + 1}`,
            head: { ref: `feature/small-${index + 1}` },
            state: "closed",
            updated_at: new Date(Date.now() - 60 * 60_000).toISOString(),
          })),
        };
      }),
    });
  }

  it("does not call a completed short-page walk a delta truncation", async () => {
    // A short page means GitHub has nothing left, so the walk finished — the
    // age of its rows says nothing about truncation. Testing the closed sweep
    // because that is the variant whose `repoPullRequestsMayHaveMore` is a user
    // affordance, and a "load more" that loads nothing is the lie this guards.
    const githubService = makeSinglePageGithubService(12);
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    const first = await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });
    const firstSweep = pullsCalls(githubService);
    const second = await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });

    // Both sweeps walk the single page and stop on its shortness, not on the
    // boundary — the second has a cursor and every row predates it.
    expect(firstSweep.map((query) => query.page)).toEqual([1]);
    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1]);
    expect(first.history?.repoPullRequestsMayHaveMore).toBe(false);
    expect(second.history?.repoPullRequestsMayHaveMore).toBe(false);
  });

  it("still reports more history when a full page is cut short by the boundary", async () => {
    // The other side of the same test: a full page carrying an old row really
    // was truncated, and the affordance has to say so. The first sweep has to
    // COMPLETE for a cursor to exist at all, hence the short second page.
    const githubService = makeCompletingGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });
    const firstSweep = pullsCalls(githubService);
    const second = await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });

    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1]);
    expect(second.history?.repoPullRequestsMayHaveMore).toBe(true);
  });

  it("treats a page that exactly fills the budget as complete when the next is empty", async () => {
    // `pageSize` rows followed by an empty page: the walk is complete on page 2
    // and never reaches the boundary test, so nothing reports truncation.
    const githubService = makeSinglePageGithubService(100);
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });
    const firstSweep = pullsCalls(githubService);
    const second = await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });

    expect(firstSweep.map((query) => query.page)).toEqual([1, 2]);
    // The delta does stop this one on page 1 — that page is full and carries a
    // row behind the boundary, which is a real truncation of a two-page walk.
    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1]);
    expect(second.history?.repoPullRequestsMayHaveMore).toBe(true);
  });

  it("records no cursor when the page budget cut the walk short", async () => {
    // The cursor claims "everything updated since this instant has been
    // fetched". A walk that stopped with full pages still waiting never
    // established that, and recording it anyway is self-sealing: the next sweep
    // would take it as a boundary, stop on page 1 as soon as the repo went
    // quiet, and never revisit the rows this walk missed. The closed sweep is
    // the reachable case — its budget is two pages, so any repo with more than
    // 200 PRs in `state:all` exhausts it on the very first sweep.
    const githubService = makePagedGithubService(new Date(Date.now() - 60 * 60_000).toISOString());
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });
    const firstSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({
      force: true,
      automaticRefresh: true,
      includeExternalClosed: true,
    });

    // Both pages full, budget spent: incomplete.
    expect(firstSweep.map((query) => query.page)).toEqual([1, 2]);
    // No cursor was recorded, so this one runs full again rather than stopping
    // on page 1 against a boundary the first walk never earned.
    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1, 2]);
  });

  it("records a cursor for a full open sweep whose own larger budget cut it short", async () => {
    // The open sweep's budget is a fixed ten pages, so no open walk ever
    // reaches past it and a full one has already fetched everything an open
    // sweep can see. Holding the cursor back meant every automatic sweep
    // re-walked all ten pages on a repo with more than a thousand open PRs.
    // The closed sweep keeps the old rule (the test above) because its budget
    // grows when the user pages further into history.
    const updatedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const githubService = makeGithubService({
      getStatus: vi.fn(async () => makeGithubStatus()),
      apiRequest: vi.fn(async (args: { query?: { page?: number } }) => ({
        data: makeSweptPulls(Number(args.query?.page ?? 1), 100, updatedAt),
      })),
    });
    const { service } = buildService({ githubService, laneService: makeLaneService([]) });

    await service.getGithubSnapshot({ force: true, automaticRefresh: true });
    const firstSweep = pullsCalls(githubService);
    await service.getGithubSnapshot({ force: true, automaticRefresh: true });

    // Every page was full, so the budget ended the walk; the cursor still
    // records that this much was fetched.
    expect(firstSweep.map((query) => query.page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // Cursor in hand, the next sweep takes the delta walk and page 1 is enough.
    expect(pullsCalls(githubService).slice(firstSweep.length).map((query) => query.page))
      .toEqual([1]);
  });
});

/**
 * The destructive paths a PR with no local row can now reach.
 *
 * Removing the lane-mapping gate meant `land` and `cleanupBranch` started
 * accepting a synthetic `gh:owner/repo#n` id. That id can name ANY repository
 * and any head, while the local half of a cleanup still runs `git` inside this
 * project and against its `origin` — keyed only on a branch NAME. These pin the
 * two guards that stand between that and deleting the wrong branch, plus the
 * opt-in that was silently dropped for exactly these PRs.
 */
describe("prService destructive paths on a PR with no local row", () => {
  const SYNTHETIC = `gh:${REPO.owner}/${REPO.name}#404`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function githubWithPull(pull: Record<string, unknown>, extra?: Record<string, unknown>) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path.endsWith("/pulls/404")) return { data: pull };
        if (args.method === "DELETE") return { data: {} };
        if (args.method === "PUT") return { data: { merged: true, sha: "merge-sha" } };
        return { data: {} };
      }),
      ...extra,
    });
  }

  it("refuses to clean up a fork PR's branch out of this repository", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const githubService = githubWithPull(makeGitHubPull({
      number: 404,
      state: "closed",
      merged_at: "2026-01-02T00:00:00Z",
      // Same branch NAME as something that may well exist here; different repo.
      head: { ref: "main-ish", repo: { owner: { login: "a-stranger" }, name: REPO.name } },
    }));
    const { service } = buildService({ db, githubService });

    await expect(service.cleanupBranch({ prId: SYNTHETIC, deleteRemoteBranch: true }))
      .rejects.toThrow(/fork/i);

    const gitCommands = mockGit.runGit.mock.calls.map((call) => (call[0] as unknown[])[0]);
    expect(gitCommands).not.toContain("branch");
    expect(gitCommands).not.toContain("push");
  });

  it("refuses to clean up a branch belonging to a different repository", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const githubService = githubWithPull(makeGitHubPull({ number: 404, state: "closed" }));
    const { service } = buildService({ db, githubService });

    await expect(service.cleanupBranch({
      prId: "gh:someone-else/other-repo#404",
      deleteRemoteBranch: true,
    })).rejects.toThrow(/this project's repository/i);

    const gitCommands = mockGit.runGit.mock.calls.map((call) => (call[0] as unknown[])[0]);
    expect(gitCommands).not.toContain("branch");
    expect(gitCommands).not.toContain("push");
    // It must not even read GitHub for a PR it is going to refuse.
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("honours deleteRemoteBranch when merging a PR it holds no row for", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const pull = makeGitHubPull({
      number: 404,
      mergeable: true,
      mergeable_state: "clean",
      head: { ref: "feature/unmapped", repo: { owner: { login: REPO.owner }, name: REPO.name } },
    });
    const githubService = githubWithPull(pull);
    const refreshDefaultBranchAfterMerge = vi.fn(async () => {});
    const { service } = buildService({ db, githubService, refreshDefaultBranchAfterMerge });

    const result = await service.land({
      prId: SYNTHETIC,
      method: "squash",
      deleteRemoteBranch: true,
    });

    expect(result.success).toBe(true);
    expect(result.branchDeleted).toBe(true);
    expect(githubService.apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: `/repos/${REPO.owner}/${REPO.name}/git/refs/heads/feature/unmapped`,
    }));
    expect(refreshDefaultBranchAfterMerge).toHaveBeenCalledWith("main");
  });

  it("keeps the branch, and says so, when the merge did not ask for a delete", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const githubService = githubWithPull(makeGitHubPull({
      number: 404,
      mergeable: true,
      mergeable_state: "clean",
      head: { ref: "feature/unmapped", repo: { owner: { login: REPO.owner }, name: REPO.name } },
    }));
    const { service } = buildService({ db, githubService });

    const result = await service.land({ prId: SYNTHETIC, method: "squash" });

    expect(result.success).toBe(true);
    expect(result.branchDeleted).toBe(false);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("does not delete a fork PR's branch even when the merge asked for it", async () => {
    const db = makeMockDb();
    installPullRequestRowStore(db);
    const githubService = githubWithPull(makeGitHubPull({
      number: 404,
      mergeable: true,
      mergeable_state: "clean",
      head: { ref: "patch-1", repo: { owner: { login: "a-stranger" }, name: REPO.name } },
    }));
    const { service } = buildService({ db, githubService });

    const result = await service.land({
      prId: SYNTHETIC,
      method: "squash",
      deleteRemoteBranch: true,
    });

    expect(result.success).toBe(true);
    expect(result.branchDeleted).toBe(false);
    expect(githubService.apiRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

/**
 * A synthetic id is how the GitHub tab keys EVERY row it renders, mapped or
 * not. Resolution therefore has to look the coordinates up locally instead of
 * assuming "gh:" means "ADE holds no row" — otherwise a land issued from that
 * tab silently skips the bookkeeping the same PR gets by row id.
 */
describe("prService resolves a synthetic id that names a PR it does hold a row for", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("takes the row-backed path when the coordinates match a local row", async () => {
    const row = makePrRow({
      id: "pr-mapped-404",
      github_pr_number: 404,
      head_branch: "feature/mapped",
      state: "open",
    });
    const db = makeMockDb();
    installPullRequestRowStore(db, [row]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path.endsWith("/pulls/404")) {
          return {
            data: makeGitHubPull({
              number: 404,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "feature/mapped", repo: { owner: { login: REPO.owner }, name: REPO.name } },
            }),
          };
        }
        if (args.method === "PUT") return { data: { merged: true, sha: "merge-sha" } };
        return { data: {} };
      }),
    });
    const { service } = buildService({ db, githubService });

    const result = await service.land({
      prId: syntheticGithubPrId({
        repoOwner: REPO.owner,
        repoName: REPO.name,
        githubPrNumber: 404,
      }),
      method: "squash",
    });

    expect(result.success).toBe(true);
    // recordMergeOutcome — only reachable with a row, and keyed on the ROW id
    // rather than the synthetic id the caller passed.
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining("set merge_method = coalesce(merge_method, ?)"),
      expect.arrayContaining([row.id]),
    );
    // runPostMergeCleanup — only reachable with a row; its first step fetches the base.
    expect(fetchRemoteTrackingBranch).toHaveBeenCalled();
  });

  it("treats a detached row as no row, so the admin merge still has a cwd", async () => {
    // A detached row's lane is gone. Handing its stale `lane_id` to
    // `getLaneBaseAndBranch` fails the whole admin merge with "the lane
    // worktree is unavailable" — strictly worse than having no row at all,
    // which correctly falls back to `projectRoot`.
    const detached = makePrRow({
      id: "pr-detached-404",
      github_pr_number: 404,
      head_branch: "feature/detached",
      state: "open",
      detached_at: "2026-08-01T00:00:00Z",
    });
    const db = makeMockDb();
    installPullRequestRowStore(db, [detached]);
    const githubService = makeGithubService({
      apiRequest: vi.fn(async (args: { method: string; path: string }) => {
        if (args.method === "GET" && args.path.endsWith("/pulls/404")) {
          return {
            data: makeGitHubPull({
              number: 404,
              mergeable: true,
              mergeable_state: "clean",
              head: { ref: "feature/detached", repo: { owner: { login: REPO.owner }, name: REPO.name } },
            }),
          };
        }
        if (args.method === "PUT") return { data: { merged: true, sha: "merge-sha" } };
        return { data: {} };
      }),
    });
    const laneService = {
      ...makeLaneService(),
      getLaneBaseAndBranch: vi.fn(() => { throw new Error("lane not found"); }),
    } as any;
    const { service } = buildService({ db, githubService, laneService });

    const result = await service.land({
      prId: syntheticGithubPrId({
        repoOwner: REPO.owner,
        repoName: REPO.name,
        githubPrNumber: 404,
      }),
      method: "squash",
    });

    expect(result.success).toBe(true);
    // The detached row must never be treated as the local half.
    expect(laneService.getLaneBaseAndBranch).not.toHaveBeenCalled();
    expect(fetchRemoteTrackingBranch).not.toHaveBeenCalled();
  });
});

/**
 * `parseSyntheticGithubPrId` is the whole authorization boundary for a `gh:` id:
 * every PR mutation resolves the repository it will call through it.
 */
describe("parseSyntheticGithubPrId", () => {
  it("round-trips a normal id", () => {
    expect(parseSyntheticGithubPrId("gh:test-owner/test-repo#404")).toEqual({
      repoOwner: "test-owner",
      repoName: "test-repo",
      githubPrNumber: 404,
    });
  });

  it("accepts a repository name that merely contains dots", () => {
    expect(parseSyntheticGithubPrId("gh:owner/my.repo.js#7")?.repoName).toBe("my.repo.js");
    expect(parseSyntheticGithubPrId("gh:owner/...#7")?.repoName).toBe("...");
  });

  it.each([".", ".."])(
    "rejects %s as a repository name, which new URL() would resolve away",
    (repoName) => {
      // `/repos/owner/./pulls/1` and `/repos/owner/../pulls/1` normalise to a
      // path that never names the repo the id claimed. GitHub allows neither
      // name, so nothing legitimate is lost.
      expect(parseSyntheticGithubPrId(`gh:owner/${repoName}#1`)).toBeNull();
    },
  );

  it.each([
    "gh:owner/repo#0",
    "gh:owner/re/po#1",
    "gh:owner/../../user/repos#999#1",
    "gh:-owner/repo#1",
    "pr-row-1",
  ])("rejects %s", (prId) => {
    expect(parseSyntheticGithubPrId(prId)).toBeNull();
  });
});

describe("draft and auto-merge mutations", () => {
  const syntheticId = `gh:${REPO.owner}/${REPO.name}#77`;

  function graphqlService(handle: (query: string, variables: Record<string, unknown>) => unknown) {
    return makeGithubService({
      apiRequest: vi.fn(async (args: { path: string; body?: unknown }) => {
        if (args.path !== "/graphql") return { data: [] };
        const body = (args.body ?? {}) as { query?: string; variables?: Record<string, unknown> };
        const query = String(body.query ?? "");
        if (query.includes("pullRequest(number:$number){ id }")) {
          return { data: { data: { repository: { pullRequest: { id: "PR_node_77" } } } } };
        }
        return { data: handle(query, body.variables ?? {}) };
      }),
    });
  }

  function mutationCalls(githubService: ReturnType<typeof makeGithubService>) {
    return githubService.apiRequest.mock.calls
      .map(([args]: [{ body?: { query?: string; variables?: Record<string, unknown> }; capability?: string; repo?: unknown }]) => args)
      .filter((args: { body?: { query?: string } }) => /^\s*mutation\b/i.test(String(args.body?.query ?? "")));
  }

  it("arms auto-merge on the PR node with the chosen method, as a write on the owning repo", async () => {
    const githubService = graphqlService(() => ({ data: { enablePullRequestAutoMerge: { clientMutationId: null } } }));
    const { service } = buildService({ githubService });
    await service.setAutoMerge({ prId: syntheticId, enabled: true, method: "rebase" });
    const [call] = mutationCalls(githubService);
    expect(call?.body?.query).toContain("enablePullRequestAutoMerge");
    expect(call?.body?.variables).toEqual({ id: "PR_node_77", method: "REBASE" });
    expect(call).toEqual(expect.objectContaining({ capability: "write", repo: REPO }));
  });

  it("disarms auto-merge without a method", async () => {
    const githubService = graphqlService(() => ({ data: { disablePullRequestAutoMerge: { clientMutationId: null } } }));
    const { service } = buildService({ githubService });
    await service.setAutoMerge({ prId: syntheticId, enabled: false });
    const [call] = mutationCalls(githubService);
    expect(call?.body?.query).toContain("disablePullRequestAutoMerge");
    expect(call?.body?.variables).toEqual({ id: "PR_node_77" });
  });

  it("says where the repo setting is when GitHub refuses auto-merge", async () => {
    const githubService = graphqlService(() => ({ errors: [{ message: "Pull request Auto merge is not allowed for this repository" }] }));
    const { service } = buildService({ githubService });
    await expect(service.setAutoMerge({ prId: syntheticId, enabled: true })).rejects.toThrow(
      `Auto-merge is off for ${REPO.owner}/${REPO.name}. Turn on "Allow auto-merge" in the repository settings, then try again.`,
    );
  });

  it("converts to draft and marks ready with the two GitHub mutations", async () => {
    const githubService = graphqlService(() => ({ data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } }, markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }));
    const { service } = buildService({ githubService });
    await service.setDraft({ prId: syntheticId, draft: true });
    await service.setDraft({ prId: syntheticId, draft: false });
    const queries = mutationCalls(githubService).map((call: { body?: { query?: string } }) => call.body?.query ?? "");
    expect(queries[0]).toContain("convertPullRequestToDraft");
    expect(queries[1]).toContain("markPullRequestReadyForReview");
  });
});

describe("prService.listSnapshots", () => {
  function snapshotCalls(db: ReturnType<typeof makeMockDb>) {
    return db.all.mock.calls
      .map((call: unknown[]) => ({ sql: String(call[0]), params: call[1] as unknown[] }))
      .filter((call: { sql: string }) => call.sql.includes("from pull_request_snapshots"));
  }

  it("narrows to the requested prIds in SQL instead of decoding every snapshot", () => {
    const db = makeMockDb();
    db.all.mockImplementation(((sql: string) => String(sql).includes("from pull_request_snapshots")
      ? [{ pr_id: "pr-1", detail_json: null, status_json: null, checks_json: "[]", reviews_json: null, comments_json: null, files_json: null, commits_json: null, updated_at: "t" }]
      : []) as never);
    const { service } = buildService({ db });

    const snapshots = service.listSnapshots({ prIds: ["pr-1", "pr-2", "pr-1"] });

    expect(snapshots.map((snapshot) => snapshot.prId)).toEqual(["pr-1"]);
    const [call] = snapshotCalls(db);
    expect(call.sql).toContain("where s.pr_id in (?, ?)");
    expect(call.params).toEqual(["proj-1", "pr-1", "pr-2"]);
  });

  it("returns nothing for an empty prIds list without querying, and everything with no filter", () => {
    const db = makeMockDb();
    const { service } = buildService({ db });

    expect(service.listSnapshots({ prIds: [] })).toEqual([]);
    expect(snapshotCalls(db)).toHaveLength(0);

    service.listSnapshots();
    const [call] = snapshotCalls(db);
    expect(call.sql).not.toContain("where s.pr_id");
    expect(call.params).toEqual(["proj-1"]);
  });
});

describe("unlinkChatSession tombstones", () => {
  it("rolls back the edge delete when the dismissal write fails", () => {
    const db = makeMockDb();
    db.get.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("from pull_requests")) return { id: "pr-1", lane_id: LANE_ID };
      if (text.includes("from terminal_sessions")) return { id: "chat-1", lane_id: LANE_ID };
      if (text.includes("from pull_request_chat_session_dismissals")) return null;
      return null;
    });
    db.run.mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes("insert into pull_request_chat_session_dismissals")) {
        throw new Error("UNIQUE constraint failed");
      }
    });
    const { service, logger } = buildService({ db });
    expect(service.unlinkChatSession({ prId: "pr-1", sessionId: "chat-1" })).toEqual({ ok: false });
    expect(db.run).toHaveBeenCalledWith("begin immediate");
    expect(db.run).toHaveBeenCalledWith("rollback");
    expect(db.run).not.toHaveBeenCalledWith("commit");
    expect(logger.warn).toHaveBeenCalledWith(
      "prs.chat_session_unlink_failed",
      expect.objectContaining({ prId: "pr-1", sessionId: "chat-1" }),
    );
  });
});
