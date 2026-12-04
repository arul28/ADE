import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { ghAuthTokenMock, gitRemoteUrlMock } = vi.hoisted(() => ({
  ghAuthTokenMock: vi.fn(),
  /** How `git remote get-url origin` exits: `{ code, stdout?, stderr? }`. Unset runs real git. */
  gitRemoteUrlMock: vi.fn(),
}));

// `gh auth token` runs as a spawned child (reaped with its helpers). The
// mock answers through an execFile-style callback, so a test decides when and
// how gh exits; the child it returns has no pid, so no real group is signalled.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const commandArgs = args[1];
      if (
        Array.isArray(commandArgs)
        && commandArgs[0] === "auth"
        && commandArgs[1] === "token"
        && ghAuthTokenMock.getMockImplementation()
      ) {
        const stream = () => Object.assign(new EventEmitter(), { destroy: () => undefined });
        const child = Object.assign(new EventEmitter(), {
          stdout: stream(),
          stderr: stream(),
          pid: undefined,
          kill: () => true,
        });
        ghAuthTokenMock(args[0], commandArgs, args[2], (error: Error | null, stdout: string, stderr: string) => {
          // After the caller has attached its listeners, as a real child would.
          queueMicrotask(() => {
            if (stdout) child.stdout.emit("data", Buffer.from(stdout, "utf8"));
            if (stderr) child.stderr.emit("data", Buffer.from(stderr, "utf8"));
            const code = error ? 1 : 0;
            child.emit("exit", code);
            child.emit("close", code);
          });
        });
        return child as unknown as ReturnType<typeof actual.spawn>;
      }
      // `mockReset` leaves an implementation that answers undefined: no answer runs real git.
      const answer = Array.isArray(commandArgs) && commandArgs.slice(-3).join(" ") === "remote get-url origin"
        ? gitRemoteUrlMock() as { code: number; stdout?: string; stderr?: string } | undefined
        : undefined;
      if (answer) {
        const stream = () => Object.assign(new EventEmitter(), { destroy: () => undefined, end: () => undefined });
        const child = Object.assign(new EventEmitter(), {
          stdout: stream(),
          stderr: stream(),
          stdin: stream(),
          pid: undefined,
          kill: () => true,
        });
        queueMicrotask(() => {
          if (answer.stdout) child.stdout.emit("data", Buffer.from(answer.stdout, "utf8"));
          if (answer.stderr) child.stderr.emit("data", Buffer.from(answer.stderr, "utf8"));
          child.emit("exit", answer.code);
          child.emit("close", answer.code);
        });
        return child as unknown as ReturnType<typeof actual.spawn>;
      }
      return actual.spawn(...args);
    },
  };
});

const originalDisableGhAuthFallback = process.env.ADE_DISABLE_GH_AUTH_FALLBACK;

afterAll(() => {
  if (originalDisableGhAuthFallback == null) {
    delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
  } else {
    process.env.ADE_DISABLE_GH_AUTH_FALLBACK = originalDisableGhAuthFallback;
  }
});

vi.mock("../../desktop/src/main/services/cto/linearClient", () => ({
  createLinearClient: vi.fn(() => ({})),
}));

vi.mock("../../desktop/src/main/services/cto/linearIssueTracker", () => ({
  createLinearIssueTracker: vi.fn(() => ({})),
}));

vi.mock("../../desktop/src/main/services/files/fileService", () => ({
  createFileService: vi.fn(() => ({ dispose: vi.fn() })),
}));

vi.mock("../../desktop/src/main/services/prs/prService", () => ({
  createPrService: vi.fn(() => ({ setAgentChatService: vi.fn() })),
}));

vi.mock("../../desktop/src/main/services/automations/automationSecretService", () => ({
  createAutomationSecretService: vi.fn(() => ({})),
}));

import { EncryptedFileCredentialStore } from "./services/credentials/credentialStore";
import { makeStoredAppUserToken } from "../../desktop/src/main/services/github/githubAppUserAuth.testFixtures";
import { resolveMachineAdeLayout } from "./services/projects/machineLayout";
import { createHeadlessGitHubService, createHeadlessLinearServices } from "./headlessLinearServices";
import { resetGitHubServiceHealthCache } from "../../desktop/src/main/services/github/githubStatusPage";
import {
  clearGithubCredentialHealth,
  githubCredentialCooldown,
  githubCredentialRepositoryAccess,
  recordGithubCredentialFailure,
} from "../../desktop/src/main/services/github/githubCredentialHealth";
import {
  configureGithubRequestAccounting,
  emitGithubRequestUsageSummary,
  resetGithubRequestAccounting,
} from "../../desktop/src/main/services/github/githubRequestAccounting";

const HEADLESS_GITHUB_ENV_KEYS = [
  "ADE_HOME",
  "ADE_GITHUB_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GH_CONFIG_DIR",
  "GH_HOST",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "ADE_DISABLE_OFF_THREAD_SPAWN",
] as const;

function isolateHeadlessGithubAuth(prefix: string, options: { emptyGhConfig?: boolean } = {}) {
  const previousEnvironment = new Map(
    HEADLESS_GITHUB_ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  const previousFetch = globalThis.fetch;
  const temporaryDirectories = [fs.mkdtempSync(path.join(os.tmpdir(), prefix))];
  process.env.ADE_HOME = temporaryDirectories[0];
  delete process.env.ADE_GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  if (options.emptyGhConfig) {
    const ghConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}gh-`));
    temporaryDirectories.push(ghConfigDir);
    process.env.GH_CONFIG_DIR = ghConfigDir;
  }
  return {
    restore(): void {
      globalThis.fetch = previousFetch;
      for (const [key, value] of previousEnvironment) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
      for (const temporaryDirectory of temporaryDirectories) {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    },
  };
}

function storeHeadlessAppUserToken(token = "ghu_app_user_token"): void {
  new EncryptedFileCredentialStore().setSync("github.appUserToken.v1", JSON.stringify({
    accessToken: token,
    tokenType: "bearer",
    scope: null,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    refreshToken: null,
    refreshTokenExpiresAt: null,
    userLogin: "octocat",
    updatedAt: new Date().toISOString(),
  }));
}

function createDeps(overrides: Record<string, any> = {}) {
  const projectRoot = overrides.projectRoot ?? "/tmp/ade-project";
  const adeDir = overrides.adeDir ?? path.join(projectRoot, ".ade");
  return {
    projectRoot,
    adeDir,
    paths: {
      adeDir,
      logsDir: path.join(adeDir, "logs"),
      testLogsDir: path.join(adeDir, "logs", "tests"),
      transcriptsDir: path.join(adeDir, "transcripts"),
      worktreesDir: path.join(adeDir, "worktrees"),
      packsDir: path.join(adeDir, "packs"),
      dbPath: path.join(adeDir, "ade.db"),
      socketPath: path.join(adeDir, "ade.sock"),
      cacheDir: path.join(adeDir, "cache"),
      artifactsDir: path.join(adeDir, "artifacts"),
      chatSessionsDir: path.join(adeDir, "chats", "sessions"),
      chatTranscriptsDir: path.join(adeDir, "chats", "transcripts"),
      orchestratorCacheDir: path.join(adeDir, "cache", "orchestrator"),
    },
    projectId: "project-1",
    db: {} as any,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as any,
    projectConfigService: {} as any,
    laneService: {} as any,
    operationService: {} as any,
    conflictService: {} as any,
    openExternal: async () => {},
    ...overrides,
  };
}

describe("headlessLinearServices", () => {
  beforeEach(() => {
    clearGithubCredentialHealth();
    process.env.ADE_DISABLE_GH_AUTH_FALLBACK = "1";
    vi.clearAllMocks();
  });

  it("resolves smart-link previews through the headless chat action surface", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const preview = await services.agentChatService.resolveSmartLinkPreview({
      url: "https://github.com/acme/ade",
    });

    expect(preview).toMatchObject({
      url: "https://github.com/acme/ade",
      provider: "github",
      kind: "github_repo",
      label: "acme/ade",
    });
    expect(preview?.title).toBeUndefined();
    expect(preview?.iconDataUrl).toBeUndefined();
  });

  it("emits GitHub status changes from the headless shared credential service", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-status-"));
    const onStatusChanged = vi.fn();
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { onStatusChanged },
    );
    try {
      githubService.setToken("");
      await vi.waitFor(() => {
        expect(onStatusChanged).toHaveBeenCalledWith(expect.objectContaining({
          tokenStored: false,
          connected: false,
        }));
      });
      onStatusChanged.mockClear();

      githubService.clearToken();
      await vi.waitFor(() => {
        expect(onStatusChanged).toHaveBeenCalledWith(expect.objectContaining({
          tokenStored: false,
          connected: false,
        }));
      });
    } finally {
      if (previousAdeHome == null) {
        delete process.env.ADE_HOME;
      } else {
        process.env.ADE_HOME = previousAdeHome;
      }
    }
  });

  // Same two-owner parity requirement as the outage corroboration below: a
  // packaged, runtime-bound install spends its GitHub quota through THIS owner,
  // so accounting wired only into the desktop service would report nothing for
  // the topology the incident actually happened in.
  it("counts GitHub requests spent through the headless owner", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-usage-"));
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ login: "arul28" }), {
      status: 200,
      headers: { "content-type": "application/json", "x-oauth-scopes": "repo" },
    })) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const summaryLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );
    try {
      // Constructed first so the service's own brain-sink resolver is replaced
      // rather than raced: no test may open the real ~/.ade/runtime log.
      resetGithubRequestAccounting();
      configureGithubRequestAccounting(() => summaryLogger as never);

      githubService.setToken("ghp_usage_token");
      const status = await githubService.getStatus({ forceRefresh: true });
      emitGithubRequestUsageSummary("manual");

      const call = summaryLogger.info.mock.calls.at(-1);
      expect(call?.[0]).toBe("github.request_usage_summary");
      const meta = call?.[1] as { windowTotal: number; buckets: Array<Record<string, unknown>> };
      expect(meta.windowTotal).toBeGreaterThan(0);
      // The status probe's `/user` call must land under the credential it used,
      // not under `unknown` — the summary exists to attribute spend to a token.
      expect(status.authSource).toBe("pat");
      expect(meta.buckets).toContainEqual(expect.objectContaining({
        component: "user",
        tokenSource: "pat",
        outcome: "2xx",
      }));
      expect(meta.buckets).not.toContainEqual(expect.objectContaining({
        tokenSource: "unknown",
      }));
    } finally {
      resetGithubRequestAccounting();
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  // The renderer reaches GitHub through whichever service owns the project, so
  // corroboration applied only to the desktop in-process service left the whole
  // outage attribution dead in the shipping, runtime-backed (brain) build.
  it("corroborates a GitHub server error against the status page", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-outage-"));
    const statusPagePayload = {
      status: { indicator: "major", description: "Partial System Outage" },
      components: [{ id: "brv1bkgrwx7q", name: "API Requests", status: "major_outage" }],
      incidents: [{ name: "Incident with GitHub.com", shortlink: "https://stspg.io/live", resolved_at: null }],
    };
    const statusPageCalls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("githubstatus.com")) statusPageCalls.push(url);
      if (url.includes("githubstatus.com")) {
        return new Response(JSON.stringify(statusPagePayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Every api.github.com call fails the way GitHub fails during an incident.
      return new Response("No server is currently available to service your request.", { status: 503 });
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );
    try {
      githubService.setToken("ghp_outage_token");
      const status = await githubService.getStatus({ forceRefresh: true });

      expect(status.authFailure?.kind).toBe("service_unavailable");
      expect(status.serviceHealth?.affected.map((entry) => entry.surface)).toEqual(["api"]);
      expect(status.serviceHealth?.incidentUrl).toBe("https://stspg.io/live");
      expect(statusPageCalls).toHaveLength(1);
    } finally {
      // Module-level cache: leaving it warm would silently change what the
      // sibling status-lookup tests observe.
      resetGitHubServiceHealthCache();
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  it("does not let an invalidated GitHub status lookup overwrite the newer cache", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-status-race-"));
    let resolveOldResponse: ((response: Response) => void) | undefined;
    const oldResponse = new Promise<Response>((resolve) => {
      resolveOldResponse = resolve;
    });
    const responseFor = (login: string) => new Response(JSON.stringify({ login }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "repo, workflow",
      },
    });
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization === "Bearer ghp_old_token") return await oldResponse;
      return responseFor("new-user");
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    try {
      githubService.setToken("ghp_old_token");
      const staleLookup = githubService.getStatus({ forceRefresh: true });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

      githubService.setToken("ghp_new_token");
      const freshLookup = githubService.getStatus({ forceRefresh: true });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
      resolveOldResponse?.(responseFor("old-user"));

      await expect(staleLookup).resolves.toMatchObject({ userLogin: "old-user" });
      await expect(freshLookup).resolves.toMatchObject({ userLogin: "new-user" });
      await expect(githubService.getStatus()).resolves.toMatchObject({ userLogin: "new-user" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  it("times out a response body that stalls after headers arrive", async () => {
    // The header timer is cleared the moment headers land, so a body that
    // stalls mid-stream used to leave the read pending forever: the transport
    // failure was never recorded and the poller tick that awaited it never
    // completed. The desktop owner has always bounded this phase.
    vi.useFakeTimers();
    const environment = isolateHeadlessGithubAuth("ade-headless-github-body-timeout-", {
      emptyGhConfig: true,
    });
    const previousFetch = globalThis.fetch;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      // Headers arrive; the body never does, until the request is aborted.
      const signal = init?.signal;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: () => new Promise<string>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const error = new Error("The operation was aborted");
            error.name = "AbortError";
            reject(error);
          }, { once: true });
        }),
      } as unknown as Response;
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );
    try {
      githubService.setToken("ghp_body_timeout_token");
      const pending = githubService.apiRequest({ method: "GET", path: "/user" });
      const settled = pending.then(() => "resolved").catch((error: unknown) => String(error));
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(settled).resolves.toContain("response body timed out");
    } finally {
      globalThis.fetch = previousFetch;
      vi.useRealTimers();
      environment.restore?.();
    }
  });

  it("clears only changed PAT health when headless credentials change", () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-pat-health-", {
      emptyGhConfig: true,
    });
    const credentialStore = new EncryptedFileCredentialStore();
    credentialStore.setSync("github.token.v1", "ghp_old_token");
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    const environmentCandidate = {
      source: "environment" as const,
      token: "ghp_environment_token",
      capabilities: ["read", "write"] as const,
    };
    const oldPatCandidate = {
      source: "pat" as const,
      token: "ghp_old_token",
      capabilities: ["read", "write"] as const,
    };
    const newPatCandidate = {
      source: "pat" as const,
      token: "ghp_new_token",
      capabilities: ["read", "write"] as const,
    };
    const invalid = { kind: "invalid_token" as const, message: "Bad credentials", retryAt: null };

    try {
      recordGithubCredentialFailure(environmentCandidate, invalid, null);
      recordGithubCredentialFailure(oldPatCandidate, invalid, null);
      recordGithubCredentialFailure(newPatCandidate, invalid, null);

      githubService.setToken("ghp_new_token");
      expect(githubCredentialCooldown(oldPatCandidate)).toBeNull();
      expect(githubCredentialCooldown(newPatCandidate)).toBeNull();
      expect(githubCredentialCooldown(environmentCandidate)).not.toBeNull();

      recordGithubCredentialFailure(newPatCandidate, invalid, null);
      githubService.clearToken();
      expect(githubCredentialCooldown(newPatCandidate)).toBeNull();
      expect(githubCredentialCooldown(environmentCandidate)).not.toBeNull();
    } finally {
      environment.restore();
    }
  });

  // A PAT saved over an unreadable store re-seals it with a key this process
  // holds, so the "ADE can't read your saved sign-in" verdict is stale the
  // moment the write lands. Without clearing it there, every later read
  // short-circuits on the in-memory override and never re-reads the store, so
  // the status kept reporting a broken store forever after the user fixed it.
  it("stops reporting an unreadable credential store after a replacement PAT is saved", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-store-recovery-", {
      emptyGhConfig: true,
    });
    const previousFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "repo, workflow",
      },
    })) as unknown as typeof fetch;
    try {
      const { secretsDir } = resolveMachineAdeLayout();
      fs.mkdirSync(secretsDir, { recursive: true });
      // An undecryptable store returns an EMPTY view instead of throwing, which
      // is exactly why the read state has to be tracked separately.
      fs.writeFileSync(path.join(secretsDir, "credentials.json.enc"), "not-json", "utf8");
      const githubService = createHeadlessGitHubService(
        "/tmp/ade-project",
        { debug() {}, info() {}, warn() {}, error() {} } as any,
      );

      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        credentialStoreUnreadable: true,
      });

      githubService.setToken("ghp_replacement_token");
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        credentialStoreUnreadable: false,
      });
    } finally {
      globalThis.fetch = previousFetch;
      environment.restore();
    }
  });

  it("clears only App health when headless App authorization is removed", () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-app-health-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    const appCandidate = {
      source: "app" as const,
      token: "ghu_app_user_token",
      capabilities: ["read"] as const,
    };
    const environmentCandidate = {
      source: "environment" as const,
      token: "ghp_environment_token",
      capabilities: ["read", "write"] as const,
    };
    const invalid = { kind: "invalid_token" as const, message: "Bad credentials", retryAt: null };

    try {
      recordGithubCredentialFailure(appCandidate, invalid, null);
      recordGithubCredentialFailure(environmentCandidate, invalid, null);

      githubService.clearAppUserAuth();
      expect(githubCredentialCooldown(appCandidate)).toBeNull();
      expect(githubCredentialCooldown(environmentCandidate)).not.toBeNull();
    } finally {
      environment.restore();
    }
  });

  it("coalesces concurrent forced GitHub status lookups and lets ordinary callers join", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-status-coalesce-"));
    let resolveResponse: ((response: Response) => void) | undefined;
    const response = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchImpl = vi.fn(async () => await response) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );
    try {
      githubService.setToken("ghp_test_token");
      const firstForcedLookup = githubService.getStatus({ forceRefresh: true });
      const lookups = [
        firstForcedLookup,
        githubService.getStatus(),
        ...Array.from(
          { length: 14 },
          () => githubService.getStatus({ forceRefresh: true }),
        ),
      ];
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      // The callers independently resolve the repository and credential inventory
      // before joining the shared HTTP probe. Keep that probe pending long enough
      // for every already-started caller to reach the coalescing boundary.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      resolveResponse?.(new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, workflow",
        },
      }));

      const statuses = await Promise.all(lookups);
      expect(statuses).toHaveLength(16);
      expect(statuses.map((status) => status.userLogin)).toEqual(
        Array.from({ length: 16 }, () => "octocat"),
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  it("does not let a forced GitHub status lookup join an older ordinary lookup", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-status-force-order-"));
    const responseResolvers: Array<(response: Response) => void> = [];
    const fetchImpl = vi.fn(async () => await new Promise<Response>((resolve) => {
      responseResolvers.push(resolve);
    })) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    const responseFor = (login: string): Response => new Response(JSON.stringify({ login }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "repo, workflow",
      },
    });

    try {
      githubService.setToken("ghp_test_token");
      const ordinaryLookup = githubService.getStatus();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

      const forcedLookup = githubService.getStatus({ forceRefresh: true });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
      responseResolvers[1]?.(responseFor("forced-user"));
      await expect(forcedLookup).resolves.toMatchObject({ userLogin: "forced-user" });

      responseResolvers[0]?.(responseFor("ordinary-user"));
      await expect(ordinaryLookup).resolves.toMatchObject({ userLogin: "ordinary-user" });
      await expect(githubService.getStatus()).resolves.toMatchObject({ userLogin: "forced-user" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  it("creates secret gists through the headless GitHub service", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-gist-"));
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 201,
      headers: new Headers(),
      text: async () => JSON.stringify({
        id: "gist-1",
        html_url: "https://gist.github.com/octocat/gist-1",
      }),
    })) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    try {
      githubService.setToken("ghp_test_token");
      const result = await githubService.createSecretGist({
        description: "ADE transcript",
        files: {
          "README.md": { content: "# Transcript\n" },
        },
      });

      expect(result).toEqual({
        id: "gist-1",
        htmlUrl: "https://gist.github.com/octocat/gist-1",
      });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.objectContaining({ pathname: "/gists" }),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            description: "ADE transcript",
            public: false,
            files: {
              "README.md": { content: "# Transcript\n" },
            },
          }),
        }),
      );
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) {
        delete process.env.ADE_HOME;
      } else {
        process.env.ADE_HOME = previousAdeHome;
      }
    }
  });

  // The background service runs publish. `/orgs/{login}/repos` 404s for a
  // personal login, and a leftover empty repo of the same name must not take
  // a private project if it is public.
  it("publishes a personal project through /user/repos and never into a public leftover", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-publish-", { emptyGhConfig: true });
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-publish-project-"));
    execFileSync("git", ["init", "-q"], { cwd: projectRoot });
    const requests: string[] = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "x-oauth-scopes": "repo, workflow" },
    });
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      requests.push(`${method} ${url.pathname}`);
      if (url.pathname === "/user") return json(200, { login: "octocat" });
      if (method === "POST" && url.pathname === "/user/repos") {
        return json(422, {
          message: "Repository creation failed.",
          errors: [{ message: "name already exists on this account" }],
        });
      }
      if (method === "GET" && url.pathname === "/repos/octocat/proj") {
        return json(200, {
          owner: { login: "octocat" },
          name: "proj",
          full_name: "octocat/proj",
          clone_url: "https://github.com/octocat/proj.git",
          html_url: "https://github.com/octocat/proj",
          size: 0,
          private: false,
        });
      }
      return json(404, { message: "Not Found" });
    }) as unknown as typeof fetch;
    try {
      const githubService = createHeadlessGitHubService(
        projectRoot,
        { debug() {}, info() {}, warn() {}, error() {} } as any,
      );
      githubService.setToken("ghp_test_token");

      const failure = await githubService
        .publishCurrentProject({ owner: "octocat", name: "proj", isPrivate: true })
        .then(() => null, (error: unknown) => error as Error & { code?: string });

      expect(failure?.code).toBe("repo_name_taken");
      expect(requests.filter((request) => request.startsWith("POST "))).toEqual(["POST /user/repos"]);
      expect(execFileSync("git", ["remote"], { cwd: projectRoot, encoding: "utf8" }).trim()).toBe("");
    } finally {
      environment.restore();
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it("reuses identity sessions and exposes desktop-compatible session summaries", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const first = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:worker-1",
      laneId: "lane-1",
      reuseExisting: true,
      permissionMode: "plan",
      reasoningEffort: "medium",
    });
    const second = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:worker-1",
      laneId: "lane-2",
      reuseExisting: true,
    });

    expect(second.id).toBe(first.id);

    await services.agentChatService.sendMessage({
      sessionId: first.id,
      text: "Check the failing issue flow.",
    });

    const sessions = await services.agentChatService.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toEqual(expect.objectContaining({
      id: first.id,
      sessionId: first.id,
      laneId: "lane-1",
      identityKey: "agent:worker-1",
      status: "idle",
      startedAt: expect.any(String),
      endedAt: null,
      lastOutputPreview: null,
      summary: expect.stringContaining("Automatic agent execution is not available"),
      permissionMode: "plan",
      reasoningEffort: "medium",
    }));

    const transcript = await services.agentChatService.getChatTranscript({ sessionId: first.id });
    expect(transcript.entries).toEqual([
      expect.objectContaining({
        role: "user",
        text: "Check the failing issue flow.",
      }),
    ]);

    services.dispose();
  });

  it("creates a fresh session with createSession and assigns unique ids", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1", title: "My session" });
    expect(session.id).toBeTruthy();
    expect(session.laneId).toBe("lane-1");
    expect(session.title).toBe("My session");
    expect(session.status).toBe("idle");
    expect(session.provider).toBe("codex");

    const session2 = await services.agentChatService.createSession({ laneId: "lane-2" });
    expect(session2.id).not.toBe(session.id);

    services.dispose();
  });

  it("updates session title via updateSession", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    const updated = await services.agentChatService.updateSession({ sessionId: session.id, title: "Updated Title" });
    expect(updated.title).toBe("Updated Title");
    expect(updated.id).toBe(session.id);

    services.dispose();
  });

  it("getSessionSummary returns null for unknown sessions and the session for known ones", async () => {
    const services = createHeadlessLinearServices(createDeps());

    expect(await services.agentChatService.getSessionSummary("nonexistent")).toBeNull();

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    const summary = await services.agentChatService.getSessionSummary(session.id);
    expect(summary).not.toBeNull();
    expect((summary as Record<string, unknown>).id).toBe(session.id);

    services.dispose();
  });

  it("getChatTranscript respects limit and maxChars parameters", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    for (let i = 0; i < 5; i++) {
      await services.agentChatService.sendMessage({ sessionId: session.id, text: `Message ${i}` });
    }

    const transcript = await services.agentChatService.getChatTranscript({ sessionId: session.id, limit: 2 });
    expect(transcript.entries).toHaveLength(2);
    expect(transcript.totalEntries).toBe(5);
    expect(transcript.truncated).toBe(true);

    // maxChars clips text
    const longText = "x".repeat(200);
    await services.agentChatService.sendMessage({ sessionId: session.id, text: longText });
    const clipped = await services.agentChatService.getChatTranscript({ sessionId: session.id, limit: 1, maxChars: 50 });
    expect(clipped.entries[0]!.text.length).toBeLessThanOrEqual(50);

    services.dispose();
  });

  it("provides index pagination for the non-agent headless chat fallback", async () => {
    const services = createHeadlessLinearServices(createDeps());
    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    for (let index = 0; index < 5; index += 1) {
      await services.agentChatService.sendMessage({
        sessionId: session.id,
        text: `Message ${index}`,
      });
    }

    const newest = await services.agentChatService.getChatTranscriptPage({
      sessionId: session.id,
      limit: 2,
    });
    expect(newest).toMatchObject({
      cursorKind: "index",
      totalEntries: 5,
      nextCursor: 3,
    });
    expect(newest.entries.map((entry) => entry.text)).toEqual([
      "Message 3",
      "Message 4",
    ]);

    const older = await services.agentChatService.getChatTranscriptPage({
      sessionId: session.id,
      beforeOffset: newest.nextCursor!,
      limit: 2,
    });
    expect(older.entries.map((entry) => entry.text)).toEqual([
      "Message 1",
      "Message 2",
    ]);
    expect(older.nextCursor).toBe(1);
    services.dispose();
  });

  it("supports normalized chat message routing in the headless fallback", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    const sent = await services.agentChatService.messageSession({
      sessionId: session.id,
      kind: "auto",
      text: "normal follow-up",
    });
    const steer = await services.agentChatService.steer({
      sessionId: session.id,
      text: "active-turn context",
    });
    const queued = await services.agentChatService.messageSession({
      sessionId: session.id,
      kind: "queue",
      text: "queue this context",
    });

    expect(sent).toEqual(expect.objectContaining({
      sessionId: session.id,
      kind: "auto",
      routedAction: "sendMessage",
      statusBefore: "idle",
      awaitingInputBefore: false,
      delivery: "sent",
    }));
    expect(steer).toEqual({
      steerId: expect.stringMatching(/^steer-/),
      queued: false,
    });
    expect(queued).toEqual(expect.objectContaining({
      sessionId: session.id,
      kind: "queue",
      routedAction: "steer",
      delivery: "queued",
      queued: true,
      steerId: expect.stringMatching(/^steer-/),
    }));

    const transcript = await services.agentChatService.getChatTranscript({ sessionId: session.id });
    expect(transcript.entries.map((entry) => entry.text)).toEqual([
      "normal follow-up",
      "active-turn context",
      "queue this context",
    ]);

    services.dispose();
  });

  it("answers the CTO operator tool chat surface instead of throwing TypeError", async () => {
    // The CTO operator tools and the chat.* sync commands call these on
    // `runtime.agentChatService` unconditionally — the call sites only guard a
    // null service, not a missing method. A stub missing any of them turns
    // `ade actions run` / a phone tap into "x is not a function".
    const services = createHeadlessLinearServices(createDeps());
    const session = await services.agentChatService.createSession({ laneId: "lane-1" });

    expect(await services.agentChatService.getCtoAttention()).toEqual({
      status: "idle",
      awaitingInput: false,
      since: null,
    });
    expect(await services.agentChatService.listSubagents({ sessionId: session.id })).toEqual([]);

    // Headless steers are delivered immediately (queued: false), so there is
    // never a queued steer to pull back: a plain cancel is a no-op, and a
    // requireQueued cancel must fail the way the desktop service does.
    await expect(
      services.agentChatService.cancelSteer({ sessionId: session.id, steerId: "steer-missing" }),
    ).resolves.toBeUndefined();
    await expect(
      services.agentChatService.cancelSteer({
        sessionId: session.id,
        steerId: "steer-missing",
        requireQueued: true,
      }),
    ).rejects.toThrow(/no longer queued/);

    // Headless raises no approvals, so approving one must be an honest error
    // rather than a silent success the caller would misread as "approved".
    await expect(
      services.agentChatService.approveToolUse({
        sessionId: session.id,
        itemId: "tool-1",
        decision: "accept",
      }),
    ).rejects.toThrow(/No pending approval/);

    services.dispose();
  });

  it("dispose removes session and transcript data", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:worker-dispose",
      laneId: "lane-1",
    });
    await services.agentChatService.sendMessage({ sessionId: session.id, text: "hello" });

    await services.agentChatService.dispose({ sessionId: session.id });

    const summary = await services.agentChatService.getSessionSummary(session.id);
    expect(summary).toBeNull();

    const sessions = await services.agentChatService.listSessions();
    expect(sessions.find((s) => (s as Record<string, unknown>).id === session.id)).toBeUndefined();

    services.dispose();
  });

  it("resumeSession resets status to idle and clears endedAt", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    const resumed = await services.agentChatService.resumeSession({ sessionId: session.id });

    expect(resumed.status).toBe("idle");
    expect(resumed.endedAt).toBeNull();

    services.dispose();
  });

  it("interrupt updates lastActivityAt on existing session", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.createSession({ laneId: "lane-1" });
    const initialActivity = session.lastActivityAt;

    // Small delay to ensure timestamp changes
    await new Promise((resolve) => setTimeout(resolve, 5));
    await services.agentChatService.interrupt({ sessionId: session.id });

    const summary = await services.agentChatService.getSessionSummary(session.id) as Record<string, unknown>;
    expect(summary).not.toBeNull();
    // lastActivityAt should be updated (or at least not before initial)
    expect(new Date(summary.lastActivityAt as string).getTime()).toBeGreaterThanOrEqual(new Date(initialActivity).getTime());

    services.dispose();
  });

  it("ensureIdentitySession creates a new session when reuseExisting is false", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const first = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:no-reuse",
      laneId: "lane-1",
      reuseExisting: true,
    });

    const second = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:no-reuse",
      laneId: "lane-2",
      reuseExisting: false,
    });

    expect(second.id).not.toBe(first.id);

    services.dispose();
  });

  it("exposes bundled Linear OAuth credentials in headless runtime", () => {
    const previousAdeHome = process.env.ADE_HOME;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-oauth-"));
    const services = createHeadlessLinearServices(createDeps());
    try {
      expect(services.linearCredentialService.getStatus().oauthConfigured).toBe(true);
      expect(services.linearCredentialService.getOAuthClientCredentials()).toEqual({
        clientId: expect.any(String),
        clientSecret: null,
      });
    } finally {
      services.dispose();
      if (previousAdeHome == null) {
        delete process.env.ADE_HOME;
      } else {
        process.env.ADE_HOME = previousAdeHome;
      }
    }
  });

  it("reads Linear credentials from the project store and GitHub credentials from the shared machine store", () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeLinearApi = process.env.ADE_LINEAR_API;
    const previousLinearApiKey = process.env.LINEAR_API_KEY;
    const previousAdeLinearToken = process.env.ADE_LINEAR_TOKEN;
    const previousLinearToken = process.env.LINEAR_TOKEN;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-shared-credentials-"));
    delete process.env.ADE_LINEAR_API;
    delete process.env.LINEAR_API_KEY;
    delete process.env.ADE_LINEAR_TOKEN;
    delete process.env.LINEAR_TOKEN;
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-project-"));
    const adeDir = path.join(projectRoot, ".ade");
    const projectCredentialStore = new EncryptedFileCredentialStore({
      secretsDir: path.join(adeDir, "secrets"),
    });
    projectCredentialStore.setSync("linear.token.v1", "lin_project_token");
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.token.v1", "ghp_shared_token");

    const services = createHeadlessLinearServices(createDeps({ projectRoot, adeDir }));
    try {
      expect(services.linearCredentialService.getTokenOrThrow()).toBe("lin_project_token");
      const githubService = createHeadlessGitHubService(
        projectRoot,
        { debug() {}, info() {}, warn() {}, error() {} } as any,
      );
      expect(githubService.getTokenOrThrow()).toBe("ghp_shared_token");
    } finally {
      services.dispose();
      if (previousAdeHome == null) {
        delete process.env.ADE_HOME;
      } else {
        process.env.ADE_HOME = previousAdeHome;
      }
      if (previousAdeLinearApi == null) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previousAdeLinearApi;
      if (previousLinearApiKey == null) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previousLinearApiKey;
      if (previousAdeLinearToken == null) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previousAdeLinearToken;
      if (previousLinearToken == null) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previousLinearToken;
    }
  });

  it.each([
    ["app_or_token", "environment", "ghp_environment_token"],
    ["cli_only", "gh", "gho_existing_cli_login"],
  ] as const)("uses the permitted GitHub sign-in in %s mode", async (mode, source, token) => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeGitHubToken = process.env.ADE_GITHUB_TOKEN;
    const previousGitHubToken = process.env.GITHUB_TOKEN;
    const previousGhToken = process.env.GH_TOKEN;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-env-"));
    process.env.ADE_GITHUB_TOKEN = "ghp_environment_token";
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.token.v1", "ghp_stale_stored_token");
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "repo",
      },
    })) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;

    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        getAccountSetting: () => mode,
        ghAuthTokenProvider: () => ({
          token: mode === "cli_only" ? "gho_existing_cli_login" : null,
          ghCliPath: null,
          ghAuthError: null,
        }),
      },
    );
    try {
      expect(githubService.getTokenOrThrow()).toBe(token);
      expect(await githubService.readUploadTokenAsync()).toBe(token);
      expect(githubService.readUploadToken()).toBe(mode === "cli_only" ? null : "ghp_stale_stored_token");
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: source,
        connected: true,
        writeAuthSource: "none",
        patTokenStored: true,
        userLogin: "octocat",
      });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: `Bearer ${token}`,
          }),
        }),
      );
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousAdeGitHubToken == null) delete process.env.ADE_GITHUB_TOKEN;
      else process.env.ADE_GITHUB_TOKEN = previousAdeGitHubToken;
      if (previousGitHubToken == null) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousGitHubToken;
      if (previousGhToken == null) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousGhToken;
    }
  });

  it("falls back from a rejected GitHub App token to a stored PAT", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeGitHubToken = process.env.ADE_GITHUB_TOKEN;
    const previousGitHubToken = process.env.GITHUB_TOKEN;
    const previousGhToken = process.env.GH_TOKEN;
    const previousGhConfigDir = process.env.GH_CONFIG_DIR;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-app-"));
    process.env.GH_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-gh-config-"));
    delete process.env.ADE_GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.token.v1", "ghp_stored_token");
    machineCredentialStore.setSync("github.appUserToken.v1", JSON.stringify({
      accessToken: "ghu_app_user_token",
      tokenType: "bearer",
      scope: null,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      refreshToken: null,
      refreshTokenExpiresAt: null,
      userLogin: "octocat",
      updatedAt: new Date().toISOString(),
    }));
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization !== "Bearer ghp_stored_token") {
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, workflow",
        },
      });
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;

    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    try {
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: "pat",
        writeAuthSource: "pat",
        connected: true,
        patTokenStored: true,
        userLogin: "octocat",
      });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: "Bearer ghp_stored_token",
          }),
        }),
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl).toHaveBeenNthCalledWith(
        1,
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: "Bearer ghu_app_user_token" }),
        }),
      );
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousAdeGitHubToken == null) delete process.env.ADE_GITHUB_TOKEN;
      else process.env.ADE_GITHUB_TOKEN = previousAdeGitHubToken;
      if (previousGitHubToken == null) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousGitHubToken;
      if (previousGhToken == null) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousGhToken;
      if (previousGhConfigDir == null) delete process.env.GH_CONFIG_DIR;
      else process.env.GH_CONFIG_DIR = previousGhConfigDir;
    }
  });

  it("falls back when headless GraphQL returns rate-limit errors with HTTP 200", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-graphql-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const authorizations: string[] = [];
    const resetAt = Math.floor(Date.now() / 1_000) + 3600;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      if (authorization === "Bearer ghu_app_user_token") {
        return new Response(JSON.stringify({
          data: null,
          errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
        }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetAt),
            "x-ratelimit-resource": "graphql",
          },
        });
      }
      return new Response(JSON.stringify({ data: { viewer: { login: "octocat" } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );
    try {
      await expect(githubService.apiRequest({
        method: "POST",
        path: "/graphql",
        capability: "read",
        body: { query: "query { viewer { login } }" },
      })).resolves.toMatchObject({ data: { data: { viewer: { login: "octocat" } } } });
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_cli_token",
      ]);
    } finally {
      environment.restore();
    }
  });

  it("preserves an earlier headless REST rate limit after fallback permission failure", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-rest-rate-precedence-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const resetAt = Math.floor(Date.now() / 1_000) + 3_600;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      new Headers(init?.headers).get("authorization") === "Bearer ghu_app_user_token"
        ? new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
            status: 403,
            headers: {
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(resetAt),
              "x-ratelimit-resource": "core",
            },
          })
        : new Response(JSON.stringify({ message: "Resource not accessible" }), { status: 403 })
    )) as unknown as typeof fetch;
    const service = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(service.apiRequest({ method: "GET", path: "/repos/acme/ade" }))
        .rejects.toMatchObject({
          name: "GitHubRateLimitError",
          rateLimitResetAtMs: resetAt * 1_000,
        });
    } finally {
      environment.restore();
    }
  });

  it("retries a headless credential on later operations after an endpoint-level 403", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-operation-403-", {
      emptyGhConfig: true,
    });
    process.env.GITHUB_TOKEN = "ghp_environment_token";
    const authorizations: string[] = [];
    let environmentAttempts = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      if (authorization === "Bearer ghp_environment_token" && environmentAttempts++ === 0) {
        return new Response(JSON.stringify({
          message: "Resource protected by organization policy",
        }), { status: 403 });
      }
      return new Response(JSON.stringify([{ id: authorizations.length }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const service = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(service.apiRequest({ method: "GET", path: "/user/emails" }))
        .resolves.toMatchObject({ data: [{ id: 2 }] });
      await expect(service.apiRequest({ method: "GET", path: "/user/emails" }))
        .resolves.toMatchObject({ data: [{ id: 3 }] });
      expect(authorizations).toEqual([
        "Bearer ghp_environment_token",
        "Bearer gho_cli_token",
        "Bearer ghp_environment_token",
      ]);
    } finally {
      environment.restore();
    }
  });

  it("preserves an earlier headless GraphQL rate limit after fallback permission failure", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-graphql-rate-precedence-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const resetAt = Math.floor(Date.now() / 1_000) + 3_600;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      new Headers(init?.headers).get("authorization") === "Bearer ghu_app_user_token"
        ? new Response(JSON.stringify({
            data: null,
            errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
          }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(resetAt),
              "x-ratelimit-resource": "graphql",
            },
          })
        : new Response(JSON.stringify({
            data: null,
            errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
          }), { status: 200, headers: { "content-type": "application/json" } })
    )) as unknown as typeof fetch;
    const service = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(service.apiRequest({
        method: "POST",
        path: "/graphql",
        capability: "read",
        body: { query: "query { viewer { login } }" },
      })).rejects.toMatchObject({
        name: "GitHubRateLimitError",
        rateLimitResetAtMs: resetAt * 1_000,
      });
    } finally {
      environment.restore();
    }
  });

  it("retries raw repository redirects after an ambiguous App 404", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-raw-404-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      if (authorization === "Bearer ghu_app_user_token") {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://productionresultssa.blob.core.windows.net/actions-results/job.zip",
        },
      });
    }) as unknown as typeof fetch;
    const service = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      const response = await service.requestRawWithCredentialFallback({
        url: "https://api.github.com/repos/acme/ade/actions/jobs/123/logs",
        redirect: "manual",
        repo: { owner: "acme", name: "ade" },
      });

      expect(response.status).toBe(302);
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_cli_token",
      ]);
      expect(githubCredentialRepositoryAccess({
        source: "app",
        token: "ghu_app_user_token",
        capabilities: ["read"],
      }, { owner: "acme", name: "ade" })).toBeNull();
    } finally {
      environment.restore();
    }
  });

  it("reads an edited origin on the next repository lookup", async () => {
    // The origin is cached by the repository's config file as it is now, so the
    // lookups the relay poll makes every 30 s start no git, and an edit to the
    // remote (which rewrites that file) is seen at once.
    const environment = isolateHeadlessGithubAuth("ade-headless-github-origin-edit-", {
      emptyGhConfig: true,
    });
    const projectRoot = path.join(process.env.ADE_HOME!, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
    execFileSync("git", ["init", projectRoot]);
    execFileSync("git", ["-C", projectRoot, "remote", "add", "origin", "https://github.com/acme/ade.git"]);
    const service = createHeadlessGitHubService(
      projectRoot,
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );

    try {
      await expect(service.detectRepo()).resolves.toEqual({ owner: "acme", name: "ade" });
      await expect(service.detectRepo()).resolves.toEqual({ owner: "acme", name: "ade" });
      execFileSync("git", ["-C", projectRoot, "remote", "set-url", "origin", "https://github.com/acme/renamed.git"]);
      await expect(service.detectRepo()).resolves.toEqual({ owner: "acme", name: "renamed" });
    } finally {
      environment.restore();
    }
  });

  it("does not cache a generic headless repo-probe 403 as repository denial", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-generic-403-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const projectRoot = path.join(process.env.ADE_HOME!, "project");
    fs.mkdirSync(projectRoot, { recursive: true });
    execFileSync("git", ["init", projectRoot]);
    execFileSync("git", ["-C", projectRoot, "remote", "add", "origin", "https://github.com/acme/ade.git"]);
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      const url = String(input);
      if (authorization === "Bearer ghu_app_user_token" && url.endsWith("/user")) {
        return new Response(JSON.stringify({ login: "octocat" }), { status: 200 });
      }
      if (authorization === "Bearer ghu_app_user_token" && url.endsWith("/repos/acme/ade")) {
        return new Response(JSON.stringify({
          message: "Resource protected by organization SAML enforcement.",
        }), { status: 403 });
      }
      if (authorization === "Bearer gho_cli_token" && url.endsWith("/user")) {
        return new Response(JSON.stringify({ login: "fallback-user" }), {
          status: 200,
          headers: { "x-oauth-scopes": "repo, workflow" },
        });
      }
      return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
    }) as unknown as typeof fetch;
    const service = createHeadlessGitHubService(
      projectRoot,
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(service.getStatus()).resolves.toMatchObject({
        authSource: "gh",
        userLogin: "fallback-user",
      });
      await expect(service.apiRequest({
        method: "GET",
        path: "/repos/acme/ade/issues",
      })).resolves.toMatchObject({ data: [{ id: 1 }] });
      expect(authorizations.at(-1)).toBe("Bearer ghu_app_user_token");
    } finally {
      environment.restore();
    }
  });

  it("falls back for headless repository NOT_FOUND and skips the known-negative credential", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-graphql-not-found-");
    storeHeadlessAppUserToken();
    const fallbackData = { data: { repository: { name: "ade" } } };
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      if (authorizations.length === 1) {
        return new Response(JSON.stringify({
          data: { repository: null },
          errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository with the name 'ade'." }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (authorizations.length === 2) {
        return new Response(JSON.stringify({ data: { repository: { name: "ade" } } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(fallbackData), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(githubService.apiRequest({
        method: "POST",
        path: "/graphql",
        capability: "read",
        repo: { owner: "acme", name: "ade" },
        body: { query: "query { repository(owner: \"acme\", name: \"ade\") { name } }" },
      })).resolves.toMatchObject({ data: { data: { repository: { name: "ade" } } } });
      await expect(githubService.apiRequest({
        method: "POST",
        path: "/graphql",
        capability: "read",
        repo: { owner: "acme", name: "ade" },
        body: { query: "query { repository(owner: \"acme\", name: \"ade\") { name } }" },
      })).resolves.toMatchObject({ data: fallbackData });
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_cli_token",
        "Bearer gho_cli_token",
      ]);
    } finally {
      environment.restore();
    }
  });

  it("limits headless 404 fallback to repository-scoped requests", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-404-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorizations.push(new Headers(init?.headers).get("authorization") ?? "");
      if (authorizations.length === 2) {
        return new Response(JSON.stringify([{ id: 1 }]), { status: 200 });
      }
      if (authorizations.length === 3) {
        return new Response(JSON.stringify([{ number: 2 }]), { status: 200 });
      }
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );
    try {
      await expect(githubService.apiRequest({ method: "GET", path: "/repos/acme/ade/issues" }))
        .resolves.toMatchObject({ data: [{ id: 1 }] });
      await expect(githubService.apiRequest({ method: "GET", path: "/repos/acme/ade/pulls" }))
        .resolves.toMatchObject({ data: [{ number: 2 }] });
      await expect(githubService.apiRequest({ method: "GET", path: "/user/emails" }))
        .rejects.toThrow("Not Found");
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_cli_token",
        "Bearer ghu_app_user_token",
        "Bearer ghu_app_user_token",
      ]);
    } finally {
      environment.restore();
    }
  });

  it("keeps App reads connected without advertising an invalid GitHub CLI writer", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-app-only-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      return authorization === "Bearer ghu_app_user_token"
        ? new Response(JSON.stringify({ login: "octocat" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_invalid_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: "app",
        writeAuthSource: "none",
        connected: true,
        userLogin: "octocat",
      });
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_invalid_cli_token",
      ]);
      await expect(githubService.getTokenOrThrowAsync()).rejects.toThrow("GitHub write access is unavailable");
      await expect(githubService.getReadTokenOrThrowAsync()).resolves.toBe("ghu_app_user_token");
      await expect(githubService.getGitTransportTokenOrThrowAsync()).rejects.toThrow("GitHub auth missing");
    } finally {
      environment.restore();
    }
  });

  it("reports the validated identity of a different headless write credential", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-write-identity-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    new EncryptedFileCredentialStore().setSync("github.token.v1", "ghp_backup_token");
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      const login = authorization === "Bearer gho_cli_token"
        ? "bob"
        : authorization === "Bearer ghp_backup_token"
          ? "carol"
          : "alice";
      return new Response(JSON.stringify({ login }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": authorization === "Bearer ghu_app_user_token"
            ? ""
            : "repo, workflow",
        },
      });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      const status = await githubService.getStatus({ forceRefresh: true });
      expect(status).toMatchObject({
        authSource: "app",
        userLogin: "alice",
        writeAuthSource: "gh",
        writeUserLogin: "bob",
        connected: true,
      });
      await expect(githubService.verifyStoredPat(status)).resolves.toMatchObject({
        source: "pat",
        capabilities: ["read", "write"],
        userLogin: "carol",
        failure: null,
      });
    } finally {
      environment.restore();
    }
  });

  it("preserves a stored GitHub App refresh failure in headless status", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-app-refresh-", {
      emptyGhConfig: true,
    });
    new EncryptedFileCredentialStore().setSync("github.appUserToken.v1", makeStoredAppUserToken({
      accessToken: "ghu_expiring_app_token",
      expiresAt: new Date(Date.now() + 10_000).toISOString(),
      refreshToken: "ghr_refresh_token",
      refreshTokenExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      userLogin: "alice",
    }));
    // GitHub's real answer for a rejected refresh token: HTTP 200 with an error
    // body. Only a definitive code like this one may write the credential off.
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      error: "bad_refresh_token",
      error_description: "Bad credentials",
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({ token: null, ghCliPath: null, ghAuthError: null }),
      },
    );

    try {
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        tokenStored: true,
        authSource: "app",
        connected: false,
        authFailure: expect.objectContaining({ kind: "invalid_token" }),
        credentialStates: expect.arrayContaining([
          expect.objectContaining({
            source: "app",
            available: false,
            state: "cooldown",
            failure: expect.objectContaining({ kind: "invalid_token" }),
          }),
        ]),
      });
    } finally {
      environment.restore();
    }
  });

  it("reports headless fallback when App refresh fails and GitHub CLI remains usable", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-app-refresh-fallback-", {
      emptyGhConfig: true,
    });
    new EncryptedFileCredentialStore().setSync("github.appUserToken.v1", makeStoredAppUserToken({
      accessToken: "ghu_expiring_app_token",
      expiresAt: new Date(Date.now() + 10_000).toISOString(),
      refreshToken: "ghr_refresh_token",
      refreshTokenExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      userLogin: "alice",
    }));
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: "bad_refresh_token",
        error_description: "Bad credentials",
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ login: "bob" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, workflow",
        },
      })) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: "gho_cli_token",
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: "gh",
        writeAuthSource: "gh",
        writeUserLogin: "bob",
        connected: true,
        credentialFallback: {
          capability: "read",
          fromSource: "app",
          toSource: "gh",
          reason: "invalid_token",
        },
      });
    } finally {
      environment.restore();
    }
  });

  it("uses a stored PAT instead of the App token for headless Git transport", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-transport-", {
      emptyGhConfig: true,
    });
    storeHeadlessAppUserToken();
    new EncryptedFileCredentialStore().setSync("github.token.v1", "github_pat_read_only_contents");
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: null,
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(githubService.getReadTokenOrThrowAsync()).resolves.toBe("ghu_app_user_token");
      await expect(githubService.getGitTransportTokenOrThrowAsync())
        .resolves.toBe("github_pat_read_only_contents");
    } finally {
      environment.restore();
    }
  });

  it("resolves the GitHub App credential once per window instead of per request", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-app-window-", {
      emptyGhConfig: true,
    });
    // An access token past its life, so every resolution that is not cached
    // costs a refresh POST — the traffic that rate-limited GitHub for the user.
    new EncryptedFileCredentialStore().setSync(
      "github.appUserToken.v1",
      makeStoredAppUserToken(),
    );
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      if (String(input) === "https://github.com/login/oauth/access_token") {
        // The refresh must SUCCEED, or the failure writes a backoff that blocks
        // every later resolution on its own — and the assertion below would
        // hold with the cache deleted. The rotated access token is stale on
        // arrival for the same reason: a long-lived one would make the next
        // resolution skip the POST because the token is fresh, not because the
        // cache answered. With this response, only the cache can hold the count
        // down (2 with it, 3 without).
        return new Response(
          JSON.stringify({
            access_token: "ghu_fresh",
            token_type: "bearer",
            expires_in: 1,
            refresh_token: "ghr_rotated",
            refresh_token_expires_in: 15_811_200,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: { "content-type": "application/json", "x-oauth-scopes": "" },
      });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({ token: null, ghCliPath: null, ghAuthError: null }),
      },
    );

    try {
      await githubService.getStatus();
      await githubService.getAppInstallationStatus({ owner: "acme", name: "repo" });
      await githubService.getStatus();

      const refreshPosts = requestedUrls
        .filter((url) => url === "https://github.com/login/oauth/access_token");
      // Two, not three: both status reads share ONE resolution through the
      // window, and the installation check resolves the App credential on its
      // own path, which this cache does not cover. Without the cache the two
      // status reads refresh separately and this is three.
      expect(refreshPosts).toHaveLength(2);
    } finally {
      environment.restore();
    }
  });

  it("drops a cached headless writer when that credential disappears", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-github-cache-");
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.appUserToken.v1", JSON.stringify({
      accessToken: "ghu_app_user_token",
      tokenType: "bearer",
      scope: null,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      refreshToken: null,
      refreshTokenExpiresAt: null,
      userLogin: "octocat",
      updatedAt: new Date().toISOString(),
    }));
    let ghToken: string | null = "gho_cli_token";
    const authorizations: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      authorizations.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": authorizations.at(-1) === "Bearer gho_cli_token"
            ? "repo, workflow"
            : "",
        },
      });
    }) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: ghToken,
          ghCliPath: "/opt/homebrew/bin/gh",
          ghAuthError: null,
        }),
      },
    );

    try {
      await expect(githubService.getStatus()).resolves.toMatchObject({
        authSource: "app",
        writeAuthSource: "gh",
        connected: true,
      });
      ghToken = null;
      await expect(githubService.getStatus()).resolves.toMatchObject({
        authSource: "app",
        writeAuthSource: "none",
        connected: true,
      });
      expect(authorizations).toEqual([
        "Bearer ghu_app_user_token",
        "Bearer gho_cli_token",
        "Bearer ghu_app_user_token",
      ]);
    } finally {
      environment.restore();
    }
  });

  it("shares the gh lookup across projects and refreshes it after config or status invalidation", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-gh-token-cache-", {
      emptyGhConfig: true,
    });
    process.env.ADE_DISABLE_OFF_THREAD_SPAWN = "1";
    delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
    const hostsFile = path.join(process.env.GH_CONFIG_DIR!, "hosts.yml");
    fs.writeFileSync(hostsFile, "github.com:\n  user: before\n");
    const futureMtime = new Date(Date.now() + Math.random() * 10_000);
    fs.utimesSync(hostsFile, futureMtime, futureMtime);
    const tokens = ["gho_first", "gho_after_config_change", "gho_after_force_refresh"];
    ghAuthTokenMock.mockImplementation((_file, _args, _options, callback) => {
      const token = tokens[ghAuthTokenMock.mock.calls.length - 1];
      (callback as (error: null, stdout: string, stderr: string) => void)(null, `${token}\n`, "");
      return undefined;
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: { "content-type": "application/json", "x-oauth-scopes": "repo, workflow" },
    })) as unknown as typeof fetch;
    const firstProject = createHeadlessGitHubService(
      "/tmp/ade-project-one",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );
    const secondProject = createHeadlessGitHubService(
      "/tmp/ade-project-two",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );

    try {
      await expect(Promise.all([
        firstProject.getReadTokenOrThrowAsync(),
        secondProject.getReadTokenOrThrowAsync(),
      ])).resolves.toEqual(["gho_first", "gho_first"]);
      expect(ghAuthTokenMock).toHaveBeenCalledTimes(1);

      fs.writeFileSync(hostsFile, "github.com:\n  user: changed\n  note: new config revision\n");
      const changedConfigToken = await secondProject.getReadTokenOrThrowAsync();
      expect(changedConfigToken).toBe("gho_after_config_change");
      expect(ghAuthTokenMock).toHaveBeenCalledTimes(2);

      await firstProject.getStatus({ forceRefresh: true });
      await expect(secondProject.getReadTokenOrThrowAsync()).resolves.toBe("gho_after_force_refresh");
      expect(ghAuthTokenMock).toHaveBeenCalledTimes(3);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      ghAuthTokenMock.mockReset();
      environment.restore();
    }
  });

  // A git that times out on a loaded machine says nothing about the remote:
  // the status must not flip to "no repository", or the PR list blanks.
  describe("reads the project's origin when git cannot answer", () => {
    const timedOut = { code: 124, stderr: "git timed out" };
    const writeRepo = (root: string, origin: string | null): string => {
      fs.mkdirSync(path.join(root, ".git"), { recursive: true });
      fs.writeFileSync(path.join(root, ".git", "config"), [
        "[core]",
        "\tbare = false",
        ...(origin ? ["[remote \"origin\"]", `\turl = ${origin}`, "\tfetch = +refs/heads/*:refs/remotes/origin/*"] : []),
        "",
      ].join("\n"));
      return root;
    };
    /** A linked worktree: its `.git` is a file naming the main repository's `worktrees/<name>`. */
    const linkWorktree = (mainRoot: string, worktreeRoot: string): string => {
      const admin = path.join(mainRoot, ".git", "worktrees", "lane");
      fs.mkdirSync(admin, { recursive: true });
      fs.writeFileSync(path.join(admin, "commondir"), "../..\n");
      fs.writeFileSync(path.join(admin, "gitdir"), `${path.join(worktreeRoot, ".git")}\n`);
      fs.mkdirSync(worktreeRoot, { recursive: true });
      fs.writeFileSync(path.join(worktreeRoot, ".git"), `gitdir: ${admin}\n`);
      return worktreeRoot;
    };
    const widgets = { owner: "acme", name: "widgets" };

    it.each([
      {
        name: "a GitHub origin in the config, git timed out",
        setup: (root: string) => writeRepo(root, "https://github.com/acme/widgets.git"),
        git: [timedOut],
        expected: { hasOrigin: true, repo: widgets, originUnknown: false },
      },
      {
        name: "a linked worktree of that repository, git timed out",
        setup: (root: string) => linkWorktree(writeRepo(path.join(root, "main"), "https://github.com/acme/widgets.git"), path.join(root, "lane")),
        git: [timedOut],
        expected: { hasOrigin: true, repo: widgets, originUnknown: false },
      },
      {
        name: "an origin only git can resolve (insteadOf), then git timed out",
        setup: (root: string) => writeRepo(root, "https://git.example.com/acme/widgets.git"),
        git: [{ code: 0, stdout: "https://github.com/acme/widgets.git\n" }, timedOut],
        expected: { hasOrigin: true, repo: widgets, originUnknown: false },
      },
      {
        name: "an origin only git can resolve, git timed out, nothing known before",
        setup: (root: string) => writeRepo(root, "https://git.example.com/acme/widgets.git"),
        git: [timedOut],
        expected: { hasOrigin: true, repo: null, originUnknown: true },
      },
      {
        // A global `url.*.insteadOf` maps upstream to the person's fork: git's answer is the repository used.
        name: "git answers another repository than the config names: git's answer",
        setup: (root: string) => writeRepo(root, "https://github.com/upstream/widgets.git"),
        git: [{ code: 0, stdout: "https://github.com/acme/widgets.git\n" }],
        expected: { hasOrigin: true, repo: widgets, originUnknown: false },
      },
      {
        name: "no origin, and git says so",
        setup: (root: string) => writeRepo(root, null),
        git: [{ code: 2, stderr: "error: No such remote 'origin'\n" }],
        expected: { hasOrigin: false, repo: null, originUnknown: false },
      },
    ])("$name", async ({ setup, git, expected }) => {
      const environment = isolateHeadlessGithubAuth("ade-headless-origin-", { emptyGhConfig: true });
      process.env.ADE_DISABLE_OFF_THREAD_SPAWN = "1";
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-origin-repo-"));
      const answers = [...git];
      gitRemoteUrlMock.mockImplementation(() => answers.shift() ?? timedOut);
      try {
        const projectRoot = setup(root);
        const service = createHeadlessGitHubService(
          projectRoot,
          { debug() {}, info() {}, warn() {}, error() {} } as any,
          { fetchImpl: vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof fetch },
        );
        // One status read per scripted git answer (a config origin needs no git at all).
        let status = await service.getStatus({ forceRefresh: true });
        for (let read = 1; read < git.length; read += 1) status = await service.getStatus({ forceRefresh: true });
        expect({ hasOrigin: status.hasOrigin, repo: status.repo, originUnknown: Boolean(status.originUnknown) }).toEqual(expected);
      } finally {
        gitRemoteUrlMock.mockReset();
        fs.rmSync(root, { recursive: true, force: true });
        environment.restore();
      }
    });
  });

  it("reads the github.com token even when GH_HOST names another host", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-gh-token-host-", {
      emptyGhConfig: true,
    });
    process.env.ADE_DISABLE_OFF_THREAD_SPAWN = "1";
    process.env.GH_HOST = "ghe.corp.example";
    process.env.GH_ENTERPRISE_TOKEN = "gho_enterprise";
    process.env.GITHUB_ENTERPRISE_TOKEN = "gho_enterprise";
    delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
    // gh answers for GH_HOST unless --hostname names a host, so an unscoped
    // lookup would hand ADE the enterprise token and send it to github.com.
    ghAuthTokenMock.mockImplementation((_file, args, _options, callback) => {
      const askedForGithub =
        Array.isArray(args)
        && args.includes("--hostname")
        && args[args.indexOf("--hostname") + 1] === "github.com";
      (callback as (error: null, stdout: string, stderr: string) => void)(
        null,
        `${askedForGithub ? "gho_github_com" : "gho_enterprise"}\n`,
        "",
      );
      return undefined;
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: { "content-type": "application/json", "x-oauth-scopes": "repo, workflow" },
    })) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );

    try {
      await expect(githubService.getReadTokenOrThrowAsync()).resolves.toBe("gho_github_com");
      expect(ghAuthTokenMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining(["auth", "token", "--hostname", "github.com"]),
        expect.anything(),
        expect.anything(),
      );
    } finally {
      ghAuthTokenMock.mockReset();
      environment.restore();
    }
  });

  it("does not let a cleared in-flight gh lookup replace the newer credential", async () => {
    const environment = isolateHeadlessGithubAuth("ade-headless-gh-token-cache-race-", {
      emptyGhConfig: true,
    });
    process.env.ADE_DISABLE_OFF_THREAD_SPAWN = "1";
    delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
    const hostsFile = path.join(process.env.GH_CONFIG_DIR!, "hosts.yml");
    fs.writeFileSync(hostsFile, "github.com:\n  user: race\n");
    const callbacks: Array<(error: null, stdout: string, stderr: string) => void> = [];
    ghAuthTokenMock.mockImplementation((_file, _args, _options, callback) => {
      callbacks.push(callback as (error: null, stdout: string, stderr: string) => void);
      return undefined;
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: { "content-type": "application/json", "x-oauth-scopes": "repo, workflow" },
    })) as unknown as typeof fetch;
    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      { fetchImpl },
    );

    try {
      const oldLookup = githubService.getReadTokenOrThrowAsync();
      await vi.waitFor(() => expect(callbacks).toHaveLength(1));

      const forcedRefresh = githubService.getStatus({ forceRefresh: true });
      await vi.waitFor(() => expect(callbacks).toHaveLength(2));
      callbacks[1](null, "gho_new\n", "");
      await forcedRefresh;
      callbacks[0](null, "gho_old\n", "");

      await expect(oldLookup).resolves.toBe("gho_old");
      await expect(githubService.getReadTokenOrThrowAsync()).resolves.toBe("gho_new");
      expect(callbacks).toHaveLength(2);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      ghAuthTokenMock.mockReset();
      environment.restore();
    }
  });

  it("falls back from a rejected GitHub App token to GitHub CLI", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeGitHubToken = process.env.ADE_GITHUB_TOKEN;
    const previousGitHubToken = process.env.GITHUB_TOKEN;
    const previousGhToken = process.env.GH_TOKEN;
    const previousGhConfigDir = process.env.GH_CONFIG_DIR;
    const previousDisableGhAuthFallback = process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-app-"));
    process.env.GH_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-gh-config-"));
    delete process.env.ADE_GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
    fs.writeFileSync(
      path.join(process.env.GH_CONFIG_DIR, "hosts.yml"),
      "github.com:\n  oauth_token: gho_cli_token\n",
    );
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.token.v1", "ghp_stored_token");
    machineCredentialStore.setSync("github.appUserToken.v1", JSON.stringify({
      accessToken: "ghu_app_user_token",
      tokenType: "bearer",
      scope: null,
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      refreshToken: null,
      refreshTokenExpiresAt: null,
      userLogin: "octocat",
      updatedAt: new Date().toISOString(),
    }));
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization !== "Bearer gho_cli_token") {
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      return new Response(JSON.stringify({ login: "octocat" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, workflow",
        },
      });
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;

    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
    );
    try {
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: "gh",
        writeAuthSource: "gh",
        connected: true,
        patTokenStored: true,
        userLogin: "octocat",
      });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: "Bearer gho_cli_token",
          }),
        }),
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl).toHaveBeenNthCalledWith(
        1,
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: "Bearer ghu_app_user_token" }),
        }),
      );
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousAdeGitHubToken == null) delete process.env.ADE_GITHUB_TOKEN;
      else process.env.ADE_GITHUB_TOKEN = previousAdeGitHubToken;
      if (previousGitHubToken == null) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousGitHubToken;
      if (previousGhToken == null) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousGhToken;
      if (previousGhConfigDir == null) delete process.env.GH_CONFIG_DIR;
      else process.env.GH_CONFIG_DIR = previousGhConfigDir;
      if (previousDisableGhAuthFallback == null) delete process.env.ADE_DISABLE_GH_AUTH_FALLBACK;
      else process.env.ADE_DISABLE_GH_AUTH_FALLBACK = previousDisableGhAuthFallback;
    }
  });

  it("preserves failed GitHub CLI diagnostics when a stored PAT is the fallback", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeGitHubToken = process.env.ADE_GITHUB_TOKEN;
    const previousGitHubToken = process.env.GITHUB_TOKEN;
    const previousGhToken = process.env.GH_TOKEN;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-github-pat-fallback-"));
    delete process.env.ADE_GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    const machineCredentialStore = new EncryptedFileCredentialStore();
    machineCredentialStore.setSync("github.token.v1", "ghp_stored_token");
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ login: "octocat" }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-oauth-scopes": "repo, workflow",
      },
    })) as unknown as typeof fetch;

    const githubService = createHeadlessGitHubService(
      "/tmp/ade-project",
      { debug() {}, info() {}, warn() {}, error() {} } as any,
      {
        ghAuthTokenProvider: () => ({
          token: null,
          ghCliPath: "/usr/local/bin/gh",
          ghAuthError: "not logged in to github.com",
        }),
      },
    );
    try {
      expect(githubService.getTokenOrThrow()).toBe("ghp_stored_token");
      await expect(githubService.getStatus({ forceRefresh: true })).resolves.toMatchObject({
        authSource: "pat",
        connected: true,
        patTokenStored: true,
        ghCliPath: "/usr/local/bin/gh",
        ghAuthError: "not logged in to github.com",
        userLogin: "octocat",
      });
    } finally {
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousAdeGitHubToken == null) delete process.env.ADE_GITHUB_TOKEN;
      else process.env.ADE_GITHUB_TOKEN = previousAdeGitHubToken;
      if (previousGitHubToken == null) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousGitHubToken;
      if (previousGhToken == null) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousGhToken;
    }
  });

  it("does not share Linear credentials between headless projects", () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousAdeLinearApi = process.env.ADE_LINEAR_API;
    const previousLinearApiKey = process.env.LINEAR_API_KEY;
    const previousAdeLinearToken = process.env.ADE_LINEAR_TOKEN;
    const previousLinearToken = process.env.LINEAR_TOKEN;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-isolation-"));
    delete process.env.ADE_LINEAR_API;
    delete process.env.LINEAR_API_KEY;
    delete process.env.ADE_LINEAR_TOKEN;
    delete process.env.LINEAR_TOKEN;
    const projectOneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-project-one-"));
    const projectTwoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-linear-project-two-"));
    const projectOneAdeDir = path.join(projectOneRoot, ".ade");
    const projectTwoAdeDir = path.join(projectTwoRoot, ".ade");

    const projectOneCredentials = new EncryptedFileCredentialStore({
      secretsDir: path.join(projectOneAdeDir, "secrets"),
    });
    projectOneCredentials.setSync("linear.token.v1", "lin_project_one");
    const machineCredentials = new EncryptedFileCredentialStore();
    machineCredentials.setSync("linear.token.v1", "lin_machine_should_not_bleed");

    const projectOne = createHeadlessLinearServices(createDeps({
      projectRoot: projectOneRoot,
      adeDir: projectOneAdeDir,
    }));
    const projectTwo = createHeadlessLinearServices(createDeps({
      projectRoot: projectTwoRoot,
      adeDir: projectTwoAdeDir,
    }));
    try {
      expect(projectOne.linearCredentialService.getTokenOrThrow()).toBe("lin_project_one");
      expect(projectTwo.linearCredentialService.getStatus().tokenStored).toBe(false);
      expect(() => projectTwo.linearCredentialService.getTokenOrThrow()).toThrow("Linear token missing");
    } finally {
      projectOne.dispose();
      projectTwo.dispose();
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousAdeLinearApi == null) delete process.env.ADE_LINEAR_API;
      else process.env.ADE_LINEAR_API = previousAdeLinearApi;
      if (previousLinearApiKey == null) delete process.env.LINEAR_API_KEY;
      else process.env.LINEAR_API_KEY = previousLinearApiKey;
      if (previousAdeLinearToken == null) delete process.env.ADE_LINEAR_TOKEN;
      else process.env.ADE_LINEAR_TOKEN = previousAdeLinearToken;
      if (previousLinearToken == null) delete process.env.LINEAR_TOKEN;
      else process.env.LINEAR_TOKEN = previousLinearToken;
    }
  });

  it("clears headless OAuth credentials when forced refresh gets invalid_grant without rotation", async () => {
    const previousAdeHome = process.env.ADE_HOME;
    const previousFetch = globalThis.fetch;
    process.env.ADE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-forced-refresh-"));
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    })) as unknown as typeof fetch;
    globalThis.fetch = fetchImpl;
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-headless-linear-forced-project-"));
    const adeDir = path.join(projectRoot, ".ade");
    const services = createHeadlessLinearServices(createDeps({ projectRoot, adeDir }));
    try {
      services.linearCredentialService.setOAuthToken({
        accessToken: "at_rejected",
        refreshToken: "rt_dead",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });

      await services.linearCredentialService.ensureFreshToken({ force: true });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(services.linearCredentialService.getStatus().tokenStored).toBe(false);
    } finally {
      services.dispose();
      globalThis.fetch = previousFetch;
      if (previousAdeHome == null) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
    }
  });

  it("assigns CTO default title for cto identityKey", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const session = await services.agentChatService.ensureIdentitySession({
      identityKey: "cto" as any,
      laneId: "lane-1",
    });
    expect(session.title).toBe("CTO Headless Session");
    expect(session.model).toBe("gpt-5.6-sol");
    expect(session.modelId).toBe("openai/gpt-5.6-sol");

    services.dispose();
  });

  it("resolves explicit model IDs to their native runtime model refs in headless sessions", async () => {
    const services = createHeadlessLinearServices(createDeps());

    const codex = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:codex-model",
      laneId: "lane-1",
      modelId: "openai/gpt-5.5-codex",
    });
    const claude = await services.agentChatService.ensureIdentitySession({
      identityKey: "agent:claude-model",
      laneId: "lane-1",
      modelId: "anthropic/claude-opus-4-8",
    });

    expect(codex.model).toBe("gpt-5.5");
    expect(codex.modelId).toBe("openai/gpt-5.5");
    expect(claude.model).toBe("claude-opus-5");
    expect(claude.modelId).toBe("anthropic/claude-opus-5");

    services.dispose();
  });
});
