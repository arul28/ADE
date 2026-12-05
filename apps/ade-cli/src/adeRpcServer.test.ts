import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUESTION_DECLINED_MODEL_MESSAGE } from "../../desktop/src/shared/pendingInputAnswers";
import {
  createAdeRpcRequestHandler,
  createCtoActionCaller,
  _resetGlobalAskUserRateLimit,
  resolveComputerUseOwners,
} from "./adeRpcServer";
import { JsonRpcError, JsonRpcErrorCode } from "./jsonrpc";
import { connectSentry, type SentryApi } from "../../desktop/src/shared/sentry/capture";
import type { EventBufferDrainOptions } from "./eventBuffer";
import { USER_BROWSER_ROUTE_PARAM } from "./services/builtInBrowser/userBrowserRouting";
import { ADE_BUNDLED_AGENT_SKILLS_DIR_ENV } from "../../desktop/src/shared/agentSkillRoots";
import { buildTrackedCliSessionActivityGuidance } from "../../desktop/src/shared/cliLaunch";
import { MAC_DESKTOP_USER_CLI_HOLDER_ID } from "../../desktop/src/shared/types/macDesktop";
import { getSessionInputOrigin } from "../../desktop/src/main/services/chat/sessionInputOrigins";
import { noteExternalChatTurn } from "../../desktop/src/main/services/chat/externalChats";
import { isRemoteWorkLaneId } from "../../desktop/src/shared/types/remoteWork";

type RuntimeFixture = ReturnType<typeof createRuntime>;
const originalPlatform = process.platform;
const ADE_ENV_KEYS = [
  "ADE_DEFAULT_ROLE",
  "ADE_CHAT_SESSION_ID",
  "ADE_RUN_ID",
  "ADE_STEP_ID",
  "ADE_ATTEMPT_ID",
  "ADE_OWNER_ID",
  "ADE_TOOLS_ROOT",
] as const;
const originalAdeEnv = new Map<string, string | undefined>(
  ADE_ENV_KEYS.map((key) => [key, process.env[key]]),
);

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value,
    configurable: true,
  });
}

beforeEach(() => {
  for (const key of ADE_ENV_KEYS) {
    delete process.env[key];
  }
  process.env.ADE_TOOLS_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rpc-tools-"));
});

afterEach(() => {
  const toolsRoot = process.env.ADE_TOOLS_ROOT;
  setPlatform(originalPlatform);
  for (const key of ADE_ENV_KEYS) {
    const value = originalAdeEnv.get(key);
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  if (toolsRoot) fs.rmSync(toolsRoot, { recursive: true, force: true });
});

function createRuntime() {
  const operationStart = vi.fn((args: any) => ({ operationId: `op-${args.kind}-${Date.now()}` }));
  const operationFinish = vi.fn();
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-test-"));
  fs.mkdirSync(path.join(projectRoot, ".ade", "orchestrator"), { recursive: true });
  const kv = new Map<string, unknown>();
  const laneRows = [
    {
      id: "lane-1",
      name: "Lane 1",
      laneType: "worktree",
      parentLaneId: null,
      baseRef: "main",
      branchRef: "feature/lane-1",
      worktreePath: path.join(projectRoot, ".ade", "worktrees", "lane-1"),
      archivedAt: null,
      stackDepth: 0,
      status: { dirty: false, ahead: 1, behind: 0 },
      tags: ["auth", "payments"]
    },
    {
      id: "lane-2",
      name: "Lane 2",
      laneType: "worktree",
      parentLaneId: "lane-1",
      baseRef: "feature/lane-1",
      branchRef: "feature/lane-2",
      worktreePath: path.join(projectRoot, ".ade", "worktrees", "lane-2"),
      archivedAt: null,
      stackDepth: 1,
      status: { dirty: true, ahead: 0, behind: 2 },
      tags: ["auth"]
    }
  ];

  const runtime = {
    projectRoot,
    workspaceRoot: projectRoot,
    projectId: "project-1",
    sessionActivityReportingEnabled: true,
    project: { rootPath: projectRoot, displayName: "project", baseRef: "main" },
    paths: {
      adeDir: path.join(projectRoot, ".ade"),
      logsDir: path.join(projectRoot, ".ade", "logs"),
      testLogsDir: path.join(projectRoot, ".ade", "logs", "tests"),
      transcriptsDir: path.join(projectRoot, ".ade", "transcripts"),
      worktreesDir: path.join(projectRoot, ".ade", "worktrees"),
      dbPath: path.join(projectRoot, ".ade", "ade.db")
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    productAnalyticsService: {
      capture: vi.fn(() => ({ accepted: true, reason: "accepted" })),
      captureInternal: vi.fn(() => ({ accepted: true, reason: "accepted" })),
      identifyAccount: vi.fn(() => ({ accepted: true, reason: "accepted" })),
      resetAccountIdentity: vi.fn(() => true),
      getStatus: vi.fn(() => ({ configured: true, enabled: true, effective: true })),
      setEnabled: vi.fn(),
      flush: vi.fn(async () => true),
      shutdown: vi.fn(async () => {}),
    } as any,
    db: {
      getJson: vi.fn((key: string) => (kv.has(key) ? kv.get(key) : null)),
      setJson: vi.fn((key: string, value: unknown) => {
        if (value == null) {
          kv.delete(key);
          return;
        }
        kv.set(key, value);
      }),
      get: vi.fn(() => ({ count: 0 })),
      all: vi.fn(() => []),
      run: vi.fn()
    },
    keybindingsService: {
      get: vi.fn(() => [{ command: "ade.openCommandPalette", binding: "mod+k" }]),
      set: vi.fn((overrides: unknown) => overrides),
    } as any,
    onboardingService: {
      getStatus: vi.fn(() => ({ completedAt: null, dismissedAt: null, freshProject: false })),
      detectDefaults: vi.fn(async () => ({ indicators: [] })),
    } as any,
    automationPlannerService: {
      validateDraft: vi.fn((draft: unknown) => ({ ok: true, draft })),
    } as any,
    githubService: {
      getStatus: vi.fn(async () => ({ tokenStored: false, repo: "owner/repo" })),
      getRepoOrThrow: vi.fn(() => ({ owner: "owner", repo: "repo" })),
      setToken: vi.fn(async () => ({ tokenStored: true })),
      clearToken: vi.fn(async () => ({ tokenStored: false })),
    } as any,
    usageTrackingService: {
      getAdeUsageStats: vi.fn(async () => ({
        generatedAt: "2026-07-09T12:00:00.000Z",
        preset: "7d",
        daily: [],
      })),
      getUsageSnapshot: vi.fn(() => ({ available: true, entries: [] })),
      noteQuotaDemand: vi.fn(() => ({ available: true, entries: [] })),
      forceRefresh: vi.fn(async () => ({ available: true, entries: [] })),
      refreshHistory: vi.fn(async () => ({ available: true, entries: [] })),
      poll: vi.fn(async () => ({ available: true, entries: [] })),
      start: vi.fn(() => {}),
      stop: vi.fn(() => {}),
    } as any,
    storageInsightsService: {
      getSnapshot: vi.fn(async () => ({ generatedAt: "2026-07-12T00:00:00.000Z", categories: [] })),
      cleanupPreview: vi.fn(async () => ({ items: [], totalBytes: 0, blocked: [] })),
      cleanup: vi.fn(async () => ({ removed: [], failed: [], freedBytes: 0 })),
    } as any,
    autoUpdateService: {
      getSnapshot: vi.fn(() => ({ status: "idle", version: null })),
      checkForUpdates: vi.fn(() => {}),
      dismissInstalledNotice: vi.fn(() => {}),
      quitAndInstall: vi.fn(() => false),
    } as any,
    laneService: {
      list: vi.fn(async () => laneRows),
      getCompareBase: vi.fn(() => "main"),
      ensurePrimaryLane: vi.fn(async () => laneRows[0]),
      getPrimaryLane: vi.fn(() => {
        const primary = laneRows.find((row) => row.laneType === "primary");
        return primary ? { laneId: primary.id, worktreePath: primary.worktreePath, branchRef: primary.branchRef } : null;
      }),
      getLaneWorktreePath: vi.fn((laneId: string) => {
        const lane = laneRows.find((row) => row.id === laneId) ?? laneRows[0]!;
        return lane.worktreePath;
      }),
      getLaneBaseAndBranch: vi.fn((laneId: string) => {
        const lane = laneRows.find((row) => row.id === laneId) ?? laneRows[0]!;
        return {
          baseRef: lane.baseRef,
          branchRef: lane.branchRef,
          worktreePath: lane.worktreePath,
          laneType: lane.laneType
        };
      }),
      create: vi.fn(async ({ name }: { name: string }) => ({
        ...laneRows[0],
        id: "lane-new",
        name,
        branchRef: "feature/lane-new",
        worktreePath: "/tmp/project/.ade/worktrees/lane-new"
      })),
      importBranch: vi.fn(async ({ branchRef, name }: { branchRef: string; name?: string }) => ({
        ...laneRows[0],
        id: "lane-imported",
        name: name ?? "Imported lane",
        branchRef,
      })),
      linkLinearIssues: vi.fn((args: { laneId: string; issues: unknown[] }) =>
        args.issues.map((issue, index) => ({ id: `link-${index}`, laneId: args.laneId, issue })),
      ),
      unlinkLinearIssues: vi.fn(() => true),
      attachLinearIssueToSession: vi.fn((args: { chatSessionId: string; issues: unknown[] }) =>
        args.issues.map((issue, index) => ({
          id: `session-link-${index}`,
          chatSessionId: args.chatSessionId,
          issue,
        })),
      ),
      detachLinearIssueFromSession: vi.fn(() => true),
      listLinearIssuesForSession: vi.fn((args: { chatSessionId: string }) => [
        { id: "session-link-0", chatSessionId: args.chatSessionId, issue: { id: "issue-1", identifier: "ENG-1" } },
      ]),
      delete: vi.fn(async () => {})
    },
    sessionService: {
      get: vi.fn(),
      updateMeta: vi.fn(),
      readTranscriptTail: vi.fn(() => ""),
      requestAttention: vi.fn(() => true),
      setSessionActivity: vi.fn(() => true),
      setStatusNote: vi.fn(() => true),
      settleSession: vi.fn(() => true),
      unsettleSession: vi.fn(() => true),
    },
    sessionDeltaService: {
      getSessionDelta: vi.fn((sessionId: string) => ({ sessionId, filesChanged: 2 })),
    },
    operationService: {
      start: operationStart,
      finish: operationFinish,
      list: vi.fn(() => [{ id: "op-1", kind: "git_push", status: "running" }]),
    },
    projectConfigService: {} as any,
    aiIntegrationService: {
      getStatus: vi.fn(async () => ({
        mode: "subscription",
        availableProviders: {
          claude: {
            binary: { present: true, source: "path", path: "/usr/local/bin/claude" },
            auth: { ready: true, mode: "oauth", detail: null },
          },
          codex: true,
          cursor: false,
          droid: false,
        },
        models: {
          claude: [],
          codex: [],
          cursor: [],
          droid: [],
        },
        detectedAuth: [
          { type: "cli-subscription", cli: "codex", authenticated: true },
        ],
        providerConnections: {},
        runtimeConnections: {},
        availableModelIds: ["openai/gpt-5.5"],
        opencodeBinaryInstalled: true,
        opencodeBinarySource: "bundled",
        opencodeInventoryError: null,
        opencodeProviders: [],
        apiKeyStore: {
          secureStorageAvailable: true,
          legacyPlaintextDetected: false,
          decryptionFailed: false,
        },
      })),
      getDailyUsageBatch: vi.fn(() => new Map()),
      getFeatureFlag: vi.fn(() => true),
      getDailyBudgetLimit: vi.fn(() => null),
    } as any,
    conflictService: {
      runPrediction: vi.fn(async () => ({ lanes: [], matrix: [], overlaps: [] })),
      getLaneStatus: vi.fn(async ({ laneId }: { laneId: string }) => ({ laneId, status: "merge-ready" })),
      listOverlaps: vi.fn(async () => []),
      rebaseLane: vi.fn(async ({ laneId }: { laneId: string }) => ({ laneId, status: "clean", conflictedFiles: [] }))
    },
    gitService: {
      getConflictState: vi.fn(async () => ({ laneId: "lane-1", kind: null, inProgress: false, conflictedFiles: [], canContinue: false, canAbort: false })),
      stageFile: vi.fn(async () => ({ success: true })),
      stageAll: vi.fn(async () => ({ success: true })),
      unstageFile: vi.fn(async () => ({ success: true })),
      unstageAll: vi.fn(async () => ({ success: true })),
      discardFile: vi.fn(async () => ({ success: true })),
      restoreStagedFile: vi.fn(async () => ({ success: true })),
      commit: vi.fn(async () => ({ success: true })),
      listRecentCommits: vi.fn(async () => [{ sha: "abc123", subject: "test" }]),
      getSyncStatus: vi.fn(async () => ({ ahead: 1, behind: 0, tracking: true })),
      fetch: vi.fn(async () => ({ success: true })),
      pull: vi.fn(async () => ({ success: true })),
      push: vi.fn(async () => ({ success: true })),
      undoLastHeadChange: vi.fn(async () => ({ success: true })),
      redoLastHeadChange: vi.fn(async () => ({ success: true })),
      listBranches: vi.fn(async () => [{ name: "main", current: true, ahead: 0, behind: 0, hasUpstream: true, upstream: "origin/main" }]),
      checkoutBranch: vi.fn(async () => ({ success: true })),
      stashPush: vi.fn(async () => ({ success: true })),
      listStashes: vi.fn(async () => [{ oid: "oid-0", ref: "stash@{0}", createdAt: "2026-04-06T00:00:00.000Z", subject: "test stash" }]),
      stashApply: vi.fn(async () => ({ success: true })),
      stashPop: vi.fn(async () => ({ success: true })),
      stashDrop: vi.fn(async () => ({ success: true })),
      stashClear: vi.fn(async () => ({ success: true })),
    },
    diffService: {
      getChanges: vi.fn(async () => ({ unstaged: [], staged: [] }))
    },
    ptyService: {
      create: vi.fn(async () => ({ ptyId: "pty-1", sessionId: "session-1" })),
      sendToSession: vi.fn(async () => ({
        ptyId: "pty-1",
        sessionId: "session-1",
        pid: 123,
        session: null,
        resumed: false,
        reusedExistingRuntime: true,
      })),
      resumeSession: vi.fn(async () => ({
        ptyId: "pty-1",
        sessionId: "session-1",
        pid: 123,
        session: null,
        resumed: true,
        reusedExistingRuntime: false,
      })),
      dispose: vi.fn(() => ({ disposed: true, reason: "disposed" })),
      writeBySessionId: vi.fn((sessionId: string, data: string): boolean => {
        void sessionId;
        void data;
        return true;
      }),
      write: vi.fn(),
      resize: vi.fn(),
      hasLivePty: vi.fn(() => false),
      markSessionAttentionRequested: vi.fn(),
      setSessionRuntimeState: vi.fn(() => true),
      readTranscriptTail: vi.fn(async () => ""),
      list: vi.fn(() => []),
      enrichSessions: vi.fn((sessions: unknown[]) => sessions),
      listTerminals: vi.fn(() => []),
      readTerminal: vi.fn(async () => ({ terminalId: "session-1", data: "", nextSince: 0 })),
      previewTerminal: vi.fn(async () => ({ terminalId: "session-1", session: null, source: "empty", snapshot: null, transcript: null, capturedAt: new Date().toISOString() })),
      writeTerminal: vi.fn(async () => ({ ok: true })),
      resizeTerminal: vi.fn(() => ({ ok: true, cols: 100, rows: 30 })),
      signalTerminal: vi.fn(() => ({ ok: true })),
      activeForChat: vi.fn(() => null),
      reattachChatCli: vi.fn(async () => ({ terminalId: "session-1", ptyId: "pty-1", pid: 123, relaunched: false })),
    },
    testService: {
      run: vi.fn(async () => ({ id: "test-run-1", status: "running" })),
      listRuns: vi.fn(() => [{ id: "test-run-1", status: "running" }]),
      stop: vi.fn(),
      getLogTail: vi.fn(() => "")
    },
    prService: {
      createFromLane: vi.fn(async () => ({
        id: "pr-new",
        laneId: "lane-1",
        repoOwner: "acme",
        repoName: "ade",
        githubPrNumber: 42,
        githubUrl: "https://github.com/acme/ade/pull/42",
        title: "New PR",
        status: "open",
      })),
      getPrHealth: vi.fn(async (prId: string) => ({ prId, healthy: true, checks: "pass", reviews: "approved" })),
      getChecks: vi.fn(async () => [
        {
          name: "ci / unit",
          status: "completed",
          conclusion: "success",
          detailsUrl: "https://example.com/check/1",
          startedAt: null,
          completedAt: null,
        },
      ]),
      getComments: vi.fn(async () => [
        {
          id: "comment-1",
          author: "reviewer",
          authorAvatarUrl: null,
          body: "Please fix the loading state.",
          source: "issue",
          url: "https://example.com/comments/1",
          path: null,
          line: null,
          createdAt: "2026-03-17T19:00:00.000Z",
          updatedAt: "2026-03-17T19:00:00.000Z",
        },
      ]),
      getReviews: vi.fn(async () => [
        {
          reviewer: "reviewer",
          reviewerAvatarUrl: null,
          state: "changes_requested",
          body: "Needs work.",
          submittedAt: "2026-03-17T19:00:00.000Z",
        },
      ]),
      getActionRuns: vi.fn(async () => [
        {
          id: 71,
          name: "CI",
          status: "completed",
          conclusion: "failure",
          headSha: "abc123",
          htmlUrl: "https://example.com/run/71",
          createdAt: "2026-03-17T19:00:00.000Z",
          updatedAt: "2026-03-17T19:10:00.000Z",
          jobs: [
            {
              id: 81,
              name: "test",
              status: "completed",
              conclusion: "failure",
              startedAt: null,
              completedAt: null,
              steps: [
                {
                  name: "vitest",
                  status: "completed",
                  conclusion: "failure",
                  number: 1,
                  startedAt: null,
                  completedAt: null,
                },
              ],
            },
          ],
        },
      ]),
      getReviewThreads: vi.fn(async () => [
        {
          id: "thread-1",
          isResolved: false,
          isOutdated: false,
          path: "src/index.ts",
          line: 12,
          originalLine: 12,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          url: "https://example.com/thread/1",
          createdAt: "2026-03-17T19:00:00.000Z",
          updatedAt: "2026-03-17T19:00:00.000Z",
          comments: [
            {
              id: "thread-comment-1",
              author: "reviewer",
              authorAvatarUrl: null,
              body: "Please handle the loading state.",
              url: "https://example.com/thread-comment/1",
              createdAt: "2026-03-17T19:00:00.000Z",
              updatedAt: "2026-03-17T19:00:00.000Z",
            },
          ],
        },
      ]),
      rerunChecks: vi.fn(async () => undefined),
      replyToReviewThread: vi.fn(async ({ threadId }: { threadId: string }) => ({
        id: "reply-1",
        author: "bot",
        authorAvatarUrl: null,
        body: `Reply to ${threadId}`,
        url: "https://example.com/reply/1",
        createdAt: "2026-03-17T19:00:00.000Z",
        updatedAt: "2026-03-17T19:00:00.000Z",
      })),
      resolveReviewThread: vi.fn(async () => undefined),
      updateTitle: vi.fn(async () => undefined),
      updateBody: vi.fn(async () => undefined),
      addComment: vi.fn(async ({ body }: { body: string }) => ({ id: "comment-new", body })),
    },
    agentChatService: {
      // null: no balanced account is picked, so the CLI runs on the machine's own login.
      pickNewCliSessionAccount: vi.fn(() => null),
      listSessions: vi.fn(async () => [
        {
          sessionId: "chat-1",
          laneId: "lane-1",
          title: "CTO Work Chat",
          provider: "codex",
          model: "gpt-5.4-codex",
          status: "idle",
          lastActivityAt: "2026-03-17T19:00:00.000Z",
          createdAt: "2026-03-17T19:00:00.000Z",
        },
      ]),
      getSessionSummary: vi.fn(async (sessionId: string) => ({
        sessionId,
        laneId: "lane-1",
        title: "CTO Work Chat",
        provider: "codex",
        model: "gpt-5.4-codex",
        status: "idle",
        lastActivityAt: "2026-03-17T19:00:00.000Z",
        createdAt: "2026-03-17T19:00:00.000Z",
      })),
      getTurnStatus: vi.fn(async (sessionId: string) => ({
        sessionId,
        phase: "idle",
        activity: "idle",
        live: false,
        hasAsk: false,
        queued: 0,
      })),
      createScheduledWork: vi.fn(async ({ sessionId, cron, runAt, prompt, recurring = true }: {
        sessionId: string;
        cron?: string;
        runAt?: string;
        prompt: string;
        recurring?: boolean;
      }) => ({
        item: {
          id: `action:${sessionId}:schedule-1`,
          sessionId,
          ...(cron ? { cron } : {}),
          ...(runAt ? { nextRunAt: runAt } : {}),
          prompt,
          kind: cron && recurring ? "cron" : "wakeup",
          status: "scheduled",
        },
        timeZone: "America/New_York",
      })),
      listScheduledWork: vi.fn(async ({ sessionId, includeTerminal }: {
        sessionId?: string;
        includeTerminal?: boolean;
      }) => [{
        id: "cron-1",
        sessionId: sessionId ?? "chat-1",
        kind: "cron",
        status: includeTerminal ? "cancelled" : "scheduled",
      }]),
      getScheduledWorkState: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        sessionId,
        paused: false,
        nextWakeAt: "2026-03-17T20:00:00.000Z",
        items: [],
      })),
      cancelScheduledWork: vi.fn(async ({ sessionId, scheduleId }: {
        sessionId: string;
        scheduleId: string;
      }) => ({
        schedule: { id: scheduleId, sessionId, status: "cancelled" },
        providerCancellationRequested: false,
        providerCancellationConfirmed: true,
      })),
      setScheduledWorkPaused: vi.fn(async ({ sessionId, paused }: {
        sessionId: string;
        paused: boolean;
      }) => ({ sessionId, paused, nextWakeAt: null })),
      resumeUsageLimitNow: vi.fn(async (_args: { sessionId: string }) => ({
        ok: true as const,
        turnId: "turn-resume-1",
      })),
      getChatTranscript: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        sessionId,
        entries: [{ role: "assistant", text: "hello", timestamp: "2026-03-17T19:00:00.000Z" }],
        truncated: false,
        totalEntries: 1,
      })),
      createSession: vi.fn(async ({ laneId, title }: { laneId: string; title?: string }) => ({
        id: "chat-new",
        laneId,
        provider: "codex",
        model: "gpt-5.4-codex",
        title: title ?? "Codex Chat",
        status: "idle",
        createdAt: "2026-03-17T19:10:00.000Z",
        lastActivityAt: "2026-03-17T19:10:00.000Z",
      })),
      updateSession: vi.fn(async ({ sessionId, title }: { sessionId: string; title?: string | null }) => ({
        id: sessionId,
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4-codex",
        title: title ?? "Updated Chat",
        status: "idle",
        createdAt: "2026-03-17T19:10:00.000Z",
        lastActivityAt: "2026-03-17T19:10:00.000Z",
      })),
      requestChatInput: vi.fn(async () => ({
        decision: "accept",
        answers: { answer: ["yes"] },
        responseText: "yes",
      })),
      sendMessage: vi.fn(async () => {}),
      steer: vi.fn(async () => ({ steerId: "steer-1", queued: false })),
      messageSession: vi.fn(async (args: unknown) => ({
        sessionId: (args as { sessionId?: string }).sessionId ?? "chat-unknown",
        kind: (args as { kind?: string }).kind ?? "auto",
        routedAction: "sendMessage",
        statusBefore: "idle",
        awaitingInputBefore: false,
        delivery: "sent",
      })),
      interrupt: vi.fn(async ({ mode = "stop_and_clear" }: { mode?: string }) => ({
        mode,
        cancelledQueuedCount: mode === "stop_and_clear" ? 2 : 0,
      })),
      restoreCancelledQueue: vi.fn(async ({ recoveryId }: { recoveryId: string }) => ({
        restored: recoveryId === "recovery-1",
        restoredCount: recoveryId === "recovery-1" ? 2 : 0,
      })),
      restartSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        sessionId,
        restarted: true,
        stoppedTurn: false,
        backgroundJobsStopped: 0,
      })),
      holdBackgroundWork: vi.fn(async () => ({ held: [], nativeWake: true, message: "ok" })),
      armWait: vi.fn(async (args: Record<string, unknown>) => ({ id: "waiter-1", ...args })),
      resumeSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        id: sessionId,
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4-codex",
        status: "idle",
        createdAt: "2026-03-17T19:10:00.000Z",
        lastActivityAt: "2026-03-17T19:10:00.000Z",
      })),
      dispose: vi.fn(async () => {}),
      ensureIdentitySession: vi.fn(async ({ laneId }: { laneId: string }) => ({
        id: "cto-session",
        laneId,
        provider: "codex",
        model: "gpt-5.4-codex",
        status: "idle",
        createdAt: "2026-03-17T19:10:00.000Z",
        lastActivityAt: "2026-03-17T19:10:00.000Z",
      })),
    } as any,
    fileService: null,
    ctoMemoryService: {
      getSnapshot: vi.fn(() => ({
        memory: "- a fact\n",
        updatedAt: "2026-07-04T09:00:00.000Z",
      })),
    } as any,
    ctoStateService: {
      updateIdentity: vi.fn((patch: Record<string, unknown>) => patch),
      getIdentity: vi.fn(() => ({
        name: "CTO",
        version: 1,
        persona: "test",
        modelPreferences: { provider: "codex", model: "gpt-5.4-codex", modelId: "openai/gpt-5.4-codex" },
        updatedAt: new Date().toISOString()
      })),
      getSnapshot: vi.fn((recentLimit = 10) => ({
        identity: {
          name: "CTO",
          version: 1,
          persona: "test",
          modelPreferences: { provider: "claude", model: "sonnet" },
          updatedAt: new Date().toISOString()
        },
        recentSessions: Array.from({ length: recentLimit }, (_, index) => ({
          id: `session-${index + 1}`,
          sessionId: `chat-${index + 1}`,
          summary: `summary-${index + 1}`,
          startedAt: "2026-03-17T19:00:00.000Z",
          endedAt: null,
          provider: "codex",
          modelId: "gpt-5.4-codex",
          capabilityMode: "full_tooling",
          createdAt: "2026-03-17T19:00:00.000Z",
          prevHash: null,
        })),
      })),
    } as any,
    linearCredentialService: {
      getStatus: vi.fn(() => ({
        tokenStored: true,
        authMode: "manual",
        tokenExpiresAt: null,
        refreshTokenStored: false,
        oauthConfigured: true,
      })),
    } as any,
    linearIssueTracker: {
      getConnectionStatus: vi.fn(async () => ({
        connected: true,
        viewerId: "user-1",
        viewerName: "Arul",
        message: null,
      })),
      getQuickView: vi.fn(async (connection: unknown) => ({
        connection,
        organization: {
          id: "org-1",
          name: "ADE",
          urlKey: "ade",
          logoUrl: null,
          gitBranchFormat: null,
          createdIssueCount: 12,
          roadmapEnabled: true,
          customersEnabled: false,
          releasesEnabled: false,
        },
        viewer: {
          id: "user-1",
          name: "Arul",
          displayName: "Arul",
          email: "arul@example.com",
          avatarUrl: null,
          admin: true,
          guest: false,
          url: null,
        },
        projects: [],
        teams: [],
        assignedIssues: [],
        recentIssues: [],
        fetchedAt: "2026-03-17T19:11:00.000Z",
        sdk: { packageName: "@linear/sdk", surfaces: ["viewer", "organization"] },
      })),
      fetchIssueById: vi.fn(async (issueId: string) => ({
        id: issueId,
        identifier: "LIN-1",
        title: "Issue",
        description: "Desc",
        url: "https://linear.app/issue/LIN-1",
        projectSlug: "proj",
        stateName: "Todo",
        priorityLabel: "normal",
        labels: [],
        assigneeName: null,
      })),
      runGraphQL: vi.fn(async (args: unknown) => ({ viewer: { id: "user-1" }, _args: args })),
      createComment: vi.fn(async () => ({ id: "comment-1" })),
      fetchWorkflowStates: vi.fn(async () => [{ id: "state-done", name: "Done" }]),
      updateIssueState: vi.fn(async () => {}),
      listProjects: vi.fn(async () => [{ id: "proj-1", name: "ADE", slug: "ade", teamName: "ADE", teamKey: "ADE" }]),
      listUsers: vi.fn(async () => [{ id: "user-1", name: "Arul", displayName: "Arul" }]),
      listWorkflowStates: vi.fn(async () => [{ id: "state-1", name: "Todo", type: "unstarted", teamId: "team-1", teamKey: "ADE" }]),
      searchIssues: vi.fn(async (query: any) => ({
        issues: [{ id: "issue-1", identifier: "ADE-123", title: "Test", _query: query }],
        pageInfo: { hasNextPage: false, endCursor: null },
      })),
      fetchIssueComments: vi.fn(async (issueId: string) => [
        { id: "comment-1", body: "First comment", createdAt: "2026-03-17T19:00:00.000Z", userName: "arul", userDisplayName: "Arul" },
      ]),
    } as any,
    computerUseArtifactBrokerService: {
      getBackendStatus: vi.fn(() => ({ backends: [] })),
      listArtifacts: vi.fn(() => []),
      // One spy for both doors: attaches use the async ingest.
      ...(() => {
        const ingest = vi.fn(() => ({ artifacts: [] }));
        return { ingest, ingestAsync: ingest };
      })(),
      readArtifactPreview: vi.fn(async () => "data:image/png;base64,AAAA"),
    } as any,
    eventBuffer: {
      push: vi.fn(),
      drain: vi.fn((cursor: number, limit?: number) => ({
        events: [
          { id: cursor + 1, timestamp: new Date().toISOString(), category: "orchestrator", payload: { type: "test" } }
        ],
        nextCursor: cursor + 1,
        hasMore: false,
        eventEpoch: "test-event-epoch",
      })),
      epoch: vi.fn(() => "test-event-epoch"),
      size: vi.fn(() => 1)
    } as any,
    dispose: vi.fn()
  } as any;

  return {
    runtime,
    operationStart,
    operationFinish
  };
}

async function initialize(
  handler: ReturnType<typeof createAdeRpcRequestHandler>,
  identity?: Record<string, unknown>,
  params: Record<string, unknown> = {},
) {
  const requestedRole = typeof identity?.role === "string" ? identity.role : null;
  const validRole = requestedRole === "cto"
    || requestedRole === "agent"
    || requestedRole === "external"
    || requestedRole === "evaluator";
  const previousRole = process.env.ADE_DEFAULT_ROLE;
  if (validRole && requestedRole) {
    process.env.ADE_DEFAULT_ROLE = requestedRole;
  }
  try {
    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: identity ? { ...params, identity } : params,
    });
  } finally {
    if (validRole) {
      if (previousRole != null) {
        process.env.ADE_DEFAULT_ROLE = previousRole;
      } else {
        delete process.env.ADE_DEFAULT_ROLE;
      }
    }
  }
}

async function callTool(
  handler: ReturnType<typeof createAdeRpcRequestHandler>,
  name: string,
  argumentsPayload: Record<string, unknown>
): Promise<any> {
  const result = await handler({
    jsonrpc: "2.0",
    id: 2,
    method: "ade/actions/call",
    params: {
      name,
      arguments: argumentsPayload
    }
  });
  if (
    result
    && typeof result === "object"
    && !Array.isArray(result)
    && (result as { ok?: unknown }).ok === false
  ) {
    return {
      isError: true,
      structuredContent: result,
      error: (result as { error?: unknown }).error,
    };
  }
  return {
    structuredContent: result,
    ...(result && typeof result === "object" && !Array.isArray(result) ? result : {}),
  };
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value == null) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function createFakePathExecutable(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const executablePath = path.join(dir, process.platform === "win32" ? `${name}.cmd` : name);
  fs.writeFileSync(executablePath, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
  if (process.platform !== "win32") fs.chmodSync(executablePath, 0o755);
  return executablePath;
}


/** Mocked drains apply the route's category filter the way the real buffer does. */
function applyDrainFilter<T extends { events: Array<{ category: string }> }>(
  options: EventBufferDrainOptions | undefined,
  result: T,
): T {
  const filter = options?.filter as ((event: { category: string }) => boolean) | undefined;
  return filter ? { ...result, events: result.events.filter(filter) } : result;
}


/** The workspace-write network flag as a launch preview spells it: POSIX shells single-quote `key=value`, cmd double-quotes it. */
const NETWORK_FLAG_PREVIEW = process.platform === "win32"
  ? "\"sandbox_workspace_write.network_access=true\""
  : "'sandbox_workspace_write.network_access=true'";

describe("adeRpcServer", () => {
  it("does not report a green rollup to agents when only third-party bots reported", async () => {
    // ADE-135: `summarizePrChecks` initialised `overall` to "passing" and was
    // producer-blind, so PR #988's three bot successes came back as green on
    // the exact surface an autonomous agent reads before deciding to merge.
    const { runtime } = createRuntime();
    runtime.prService.getChecks = vi.fn(async () => [
      { name: "CodeRabbit", status: "completed", conclusion: "success", detailsUrl: null, startedAt: null, completedAt: null, appSlug: "coderabbitai" },
      { name: "Vercel", status: "completed", conclusion: "success", detailsUrl: null, startedAt: null, completedAt: null, appSlug: "vercel" },
      { name: "Vercel Preview Comments", status: "completed", conclusion: "success", detailsUrl: null, startedAt: null, completedAt: null, appSlug: "vercel" },
    ]);
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "agent", chatSessionId: "session-1" });

    const result = await callTool(handler, "pr_get_checks", { prId: "pr-1" });
    const payload = result.structuredContent ?? result;

    expect(payload.checksStatus).toBe("not_run");
    expect(payload.checksCounts.passing).toBe(0);
    expect(payload.checksCounts.total).toBe(3);
    expect(payload.checks[0].appSlug).toBe("coderabbitai");
  });

  it("reports zero checks as none rather than defaulting to passing", async () => {
    const { runtime } = createRuntime();
    runtime.prService.getChecks = vi.fn(async () => []);
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "agent", chatSessionId: "session-1" });

    const result = await callTool(handler, "pr_get_checks", { prId: "pr-1" });
    const payload = result.structuredContent ?? result;

    expect(payload.checksStatus).not.toBe("passing");
    expect(payload.checksStatus).toBe("none");
    expect(payload.checksCounts.total).toBe(0);
  });

  describe("preview_scene", () => {
    const PREVIEW_RESULT = {
      title: "Chart",
      width: 720,
      height: 240,
      readyMs: 12,
      settledMs: 300,
      screenshotBase64: "AAAA",
      problems: [],
    };

    async function sceneHandler(render: (request: any) => Promise<unknown>) {
      const { runtime } = createRuntime();
      (runtime as { getScenePreviewer?: () => unknown }).getScenePreviewer = () => ({
        render,
        dispose: () => {},
      });
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
      await initialize(handler, { role: "agent", chatSessionId: "session-1" });
      return { handler, runtime };
    }

    it("errors when no desktop is attached", async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
      await initialize(handler, { role: "agent", chatSessionId: "session-1" });

      const result = await callTool(handler, "preview_scene", { source: "<p>x</p>" });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.error)).toMatch(/needs the DAEX desktop app/);
    });

    it("sends a data snapshot only for a scene that asked for one", async () => {
      const render = vi.fn(async (_request: { data?: Record<string, unknown> }) => PREVIEW_RESULT);
      const { handler } = await sceneHandler(render);

      await callTool(handler, "preview_scene", {
        source: '<!-- @scene data="lanes" -->\n<p>x</p>',
      });
      const asked = render.mock.calls[0]![0];
      expect(asked.data).toBeTruthy();
      expect(asked.data?.lanes).toBeDefined();
      expect(asked.data?.prs).toBeUndefined();
      expect(asked.data?.sessions).toBeUndefined();

      render.mockClear();
      await callTool(handler, "preview_scene", { source: "<p>x</p>" });
      expect(render.mock.calls[0]![0]).not.toHaveProperty("data");
    });

    it("reports ok when the only problems are lint, and not when the render failed", async () => {
      const render = vi.fn(async () => ({
        ...PREVIEW_RESULT,
        problems: [{ kind: "lint", message: "a remote image will not load" }],
      }));
      const { handler } = await sceneHandler(render);

      const lintOnly = await callTool(handler, "preview_scene", { source: "<p>x</p>" });
      expect(lintOnly.structuredContent.ok).toBe(true);
      expect(lintOnly.structuredContent.screenshotPath).toMatch(/scene-previews/);
      // The bytes travel once and are filed; the answer names the file.
      expect(lintOnly.structuredContent.screenshotBase64).toBeUndefined();

      render.mockResolvedValueOnce({
        ...PREVIEW_RESULT,
        problems: [{ kind: "error", message: "the scene threw" }],
      });
      const broke = await callTool(handler, "preview_scene", { source: "<p>x</p>" });
      expect(broke.structuredContent.ok).toBe(false);
      expect(broke.structuredContent.problems).toHaveLength(1);
    });

    it("keeps only the newest preview PNGs", async () => {
      const render = vi.fn(async () => PREVIEW_RESULT);
      const { handler, runtime } = await sceneHandler(render);

      for (let i = 0; i < 21; i += 1) {
        await callTool(handler, "preview_scene", { source: `<p>${i}</p>` });
      }

      const dir = path.join(runtime.projectRoot, ".ade", "cache", "scene-previews");
      const kept = fs.readdirSync(dir).filter((name) => name.startsWith("scene-") && name.endsWith(".png"));
      expect(kept).toHaveLength(20);
    });
  });

  // A brain error has its own stack, so Sentry groups it by where it was
  // thrown; the action that hit it is a tag, not part of the issue's identity.
  it("reports each failed run_ade_action tagged with its domain.action, grouped by its stack", async () => {
    const captured: Array<{ error: unknown; tags: Record<string, string>; fingerprint: string[] }> = [];
    connectSentry({
      withScope(callback) {
        const entry = { error: null as unknown, tags: {} as Record<string, string>, fingerprint: [] as string[] };
        captured.push(entry);
        callback({
          setTag: (key, value) => { entry.tags[key] = value; },
          setExtras: () => undefined,
          setFingerprint: (value) => { entry.fingerprint = value; },
          setLevel: () => undefined,
        });
      },
      captureException: (error) => { captured[captured.length - 1]!.error = error; },
      addBreadcrumb: () => undefined,
      logger: { warn: () => undefined, error: () => undefined },
    });
    try {
      const { runtime } = createRuntime();
      runtime.fileService = {
        watchWorkspace: vi.fn(async () => { throw new Error("watcher exploded"); }),
        stopWatching: vi.fn(() => { throw new Error("watcher refused to stop"); }),
      } as any;
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
      await initialize(handler, { role: "cto" });

      const watch = await callTool(handler, "run_ade_action", { domain: " file ", action: "watchWorkspace ", args: { workspaceId: "ws-1" } });
      const stop = await callTool(handler, "run_ade_action", { domain: "file", action: "stopWatching", args: { workspaceId: "ws-1" } });

      expect(watch.isError, "setup: watchWorkspace failed").toBe(true);
      expect(stop.isError, "setup: stopWatching failed").toBe(true);
      expect(captured.map(({ tags, fingerprint }) => [tags["runtime.action"], fingerprint])).toEqual([
        ["file.watchWorkspace", []],
        ["file.stopWatching", []],
      ]);
      expect((captured[1]!.error as Error).message).toBe("watcher refused to stop");
    } finally {
      connectSentry(null as unknown as SentryApi);
    }
  });

  // Who reports a failed action: an agent's mistake is an answer, a desktop
  // window's call is reported by the desktop, everything else is an issue.
  it.each([
    ["an agent's mistake", { role: "agent", callerId: "chat-1", chatSessionId: "chat-1" }, "ade-cli", false, () => new Error("Browser tab not found: tab-1"), false],
    ["an agent hitting an ADE defect", { role: "agent", callerId: "chat-1", chatSessionId: "chat-1" }, "ade-cli", false, () => new TypeError("Cannot read properties of undefined (reading 'id')"), true],
    ["an agent hitting a machine out of files", { role: "agent", callerId: "chat-1", chatSessionId: "chat-1" }, "ade-cli", false, () => Object.assign(new Error("EMFILE: too many open files, watch"), { code: "EMFILE" }), true],
    ["a person's terminal on another machine", { role: "agent", callerId: "remote:mac-mini:terminal", chatSessionId: "remote:mac-mini:terminal" }, "ade-agent-remote", false, () => new Error("Browser tab not found: tab-1"), true],
    ["a desktop window's call the desktop reports", { role: "cto", callerId: "desktop" }, "ade-desktop-local", true, () => new Error("watcher exploded"), false],
    ["a call the desktop's main process makes on its own", { role: "cto", callerId: "desktop" }, "ade-desktop-local", false, () => new Error("watcher exploded"), true],
  ] as const)("a failed action from %s is an issue only when nobody else reports it", async (_label, identity, clientName, callerReportsFailure, makeError, isIssue) => {
    const issues: unknown[] = [];
    const logs: string[] = [];
    connectSentry({
      withScope(callback) {
        callback({ setTag: () => undefined, setExtras: () => undefined, setFingerprint: () => undefined, setLevel: () => undefined });
      },
      captureException: (error) => { issues.push(error); },
      addBreadcrumb: () => undefined,
      logger: { warn: (message) => { logs.push(message); }, error: () => undefined },
    });
    try {
      const { runtime } = createRuntime();
      runtime.fileService = { watchWorkspace: vi.fn(async () => { throw makeError(); }) } as any;
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
      await initialize(handler, { ...identity }, { clientName, clientInfo: { name: clientName, version: "test" } });
      const reply = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "ade/actions/call",
        params: {
          name: "run_ade_action",
          ...(callerReportsFailure ? { callerReportsFailure: true } : {}),
          arguments: { domain: "file", action: "watchWorkspace", args: { workspaceId: "ws-1" } },
        },
      }) as { ok?: boolean; isError?: boolean };

      expect(reply.ok === false || reply.isError === true, "setup: the action failed").toBe(true);
      expect(issues).toHaveLength(isIssue ? 1 : 0);
      expect(logs.some((message) => message.startsWith("runtime_action.") && message.endsWith(".file.watchWorkspace"))).toBe(!isIssue);
    } finally {
      connectSentry(null as unknown as SentryApi);
    }
  });

  it("stops the file watches a connection still holds when that connection closes", async () => {
    const { runtime } = createRuntime();
    runtime.fileService = {
      watchWorkspace: vi.fn(async () => undefined),
      stopWatching: vi.fn(),
    } as any;
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });
    const fileAction = async (action: string, args: Record<string, unknown>) => {
      const result = await callTool(handler, "run_ade_action", { domain: "file", action, args });
      expect(result?.isError, `setup: file.${action} ran`).toBeUndefined();
    };

    await fileAction("watchWorkspace", { workspaceId: "ws-1", __adeRuntimeClientId: 7 });
    await fileAction("watchWorkspace", { workspaceId: "ws-1", __adeRuntimeClientId: 7 });
    await fileAction("watchWorkspace", { workspaceId: "ws-2", includeIgnored: true, __adeRuntimeClientId: 9 });
    await fileAction("stopWatching", { workspaceId: "ws-1", __adeRuntimeClientId: 7 });
    expect(runtime.fileService.stopWatching).toHaveBeenCalledTimes(1);

    handler.dispose();

    // One watch of ws-1 was already stopped by its client; the other two references are released.
    const stops = runtime.fileService.stopWatching.mock.calls.slice(1);
    expect(stops).toHaveLength(2);
    expect(stops).toContainEqual([expect.objectContaining({ workspaceId: "ws-1" }), 7]);
    expect(stops).toContainEqual([expect.objectContaining({ workspaceId: "ws-2", includeIgnored: true }), 9]);

    // A closed connection owes nothing more.
    handler.dispose();
    expect(runtime.fileService.stopWatching).toHaveBeenCalledTimes(3);
  });

  it("exposes direct PTY RPC methods with enriched create/list responses", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    const session = {
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      status: "running",
      ownerPid: 12_345,
      chatSessionId: null,
    };
    runtime.sessionService.get.mockReturnValue(session);
    runtime.ptyService.list.mockReturnValue([session]);
    await initialize(handler, { role: "agent", chatSessionId: "session-1" });

    const created = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "pty.create",
      params: { args: { laneId: "lane-1", title: "Claude", cols: 120, rows: 40 } },
    });
    expect(created).toEqual({
      ptyId: "pty-1",
      sessionId: "session-1",
      session,
    });
    expect(runtime.ptyService.create).toHaveBeenCalledWith({
      laneId: "lane-1",
      title: "Claude",
      cols: 120,
      rows: 40,
    });

    await expect(handler({
      jsonrpc: "2.0",
      id: 3,
      method: "pty.sendToSession",
      params: { args: { sessionId: "session-1", text: "continue" } },
    })).resolves.toMatchObject({ sessionId: "session-1", reusedExistingRuntime: true });
    expect(runtime.ptyService.sendToSession).toHaveBeenCalledWith({ sessionId: "session-1", text: "continue" });

    await expect(handler({
      jsonrpc: "2.0",
      id: 4,
      method: "pty.resumeSession",
      params: { args: { sessionId: "session-1", cols: 100, rows: 32 } },
    })).resolves.toMatchObject({ sessionId: "session-1", resumed: true, reusedExistingRuntime: false });
    expect(runtime.ptyService.resumeSession).toHaveBeenCalledWith({ sessionId: "session-1", cols: 100, rows: 32 });

    await expect(handler({
      jsonrpc: "2.0",
      id: 5,
      method: "pty.write",
      params: { args: { ptyId: "pty-1", data: "x" } },
    })).resolves.toBeNull();
    expect(runtime.ptyService.write).toHaveBeenCalledWith({ ptyId: "pty-1", data: "x" });

    await expect(handler({
      jsonrpc: "2.0",
      id: 6,
      method: "pty.resize",
      params: { args: { ptyId: "pty-1", cols: 100, rows: 30 } },
    })).resolves.toBeNull();
    expect(runtime.ptyService.resize).toHaveBeenCalledWith({ ptyId: "pty-1", cols: 100, rows: 30 });

    await expect(handler({
      jsonrpc: "2.0",
      id: 7,
      method: "pty.dispose",
      params: { args: { ptyId: "pty-1", sessionId: "session-1" } },
    })).resolves.toEqual({ disposed: true, reason: "disposed" });
    expect(runtime.ptyService.dispose).toHaveBeenCalledWith({ ptyId: "pty-1", sessionId: "session-1" });

    const listed = await handler({
      jsonrpc: "2.0",
      id: 8,
      method: "pty.list",
      params: { args: { laneId: "lane-1", limit: 20 } },
    });
    expect(listed).toEqual({ sessions: [session] });
    expect(runtime.ptyService.list).toHaveBeenCalledWith({ laneId: "lane-1", limit: 20 });
  });

  it("hides direct PTY RPC methods from external sessions", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "external" });

    const blocked = [
      {
        method: "pty.create",
        params: { args: { laneId: "lane-1", title: "Claude", cols: 120, rows: 40 } },
        spy: runtime.ptyService.create,
      },
      {
        method: "pty.sendToSession",
        params: { args: { sessionId: "session-1", text: "continue" } },
        spy: runtime.ptyService.sendToSession,
      },
      {
        method: "pty.resumeSession",
        params: { args: { sessionId: "session-1" } },
        spy: runtime.ptyService.resumeSession,
      },
      { method: "pty.write", params: { args: { ptyId: "pty-1", data: "x" } }, spy: runtime.ptyService.write },
      { method: "pty.resize", params: { args: { ptyId: "pty-1", cols: 100, rows: 30 } }, spy: runtime.ptyService.resize },
      { method: "pty.dispose", params: { args: { ptyId: "pty-1", sessionId: "session-1" } }, spy: runtime.ptyService.dispose },
      { method: "pty.list", params: { args: { laneId: "lane-1", limit: 20 } }, spy: runtime.ptyService.list },
    ] as const;

    for (const [index, rpc] of blocked.entries()) {
      await expect(handler({
        jsonrpc: "2.0",
        id: 2 + index,
        method: rpc.method,
        params: rpc.params,
      })).rejects.toMatchObject({ code: JsonRpcErrorCode.methodNotFound });
      expect(rpc.spy).not.toHaveBeenCalled();
    }
  });

  it("scopes direct PTY RPC methods to the caller terminal context", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    const owned = {
      id: "owned-session",
      laneId: "lane-1",
      ptyId: "pty-owned",
      status: "running",
      ownerPid: 12_345,
      chatSessionId: null,
    };
    const peer = {
      id: "peer-session",
      laneId: "lane-2",
      ptyId: "pty-peer",
      status: "running",
      ownerPid: 54_321,
      chatSessionId: null,
    };
    // A shell a chat on another machine started here: in the caller's lane, but that chat's alone.
    const foreign = {
      id: "foreign-session",
      laneId: "lane-1",
      ptyId: "pty-foreign",
      status: "running",
      ownerPid: 54_322,
      chatSessionId: "remote:mac-mini:chat-9",
    };
    runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === owned.id) return owned;
      if (sessionId === peer.id) return peer;
      if (sessionId === foreign.id) return foreign;
      return null;
    });
    runtime.ptyService.list.mockImplementation((args: { laneId?: string } = {}) =>
      [owned, peer, foreign].filter((session) => !args.laneId || session.laneId === args.laneId));
    await initialize(handler, { role: "agent", chatSessionId: owned.id });

    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "pty.list",
      params: { args: {} },
    })).resolves.toEqual({ sessions: [owned] });

    await expect(handler({
      jsonrpc: "2.0",
      id: 3,
      method: "pty.list",
      params: { args: { laneId: peer.laneId } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 4,
      method: "pty.create",
      params: { args: { laneId: peer.laneId, title: "Peer", cols: 120, rows: 40 } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 5,
      method: "pty.sendToSession",
      params: { args: { sessionId: peer.id, text: "continue" } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 6,
      method: "pty.resumeSession",
      params: { args: { sessionId: peer.id } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 7,
      method: "pty.write",
      params: { args: { ptyId: peer.ptyId, data: "x" } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 8,
      method: "pty.resize",
      params: { args: { ptyId: peer.ptyId, cols: 100, rows: 30 } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 9,
      method: "pty.dispose",
      params: { args: { ptyId: peer.ptyId, sessionId: owned.id } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    await expect(handler({
      jsonrpc: "2.0",
      id: 10,
      method: "pty.write",
      params: { args: { ptyId: foreign.ptyId, data: "x" } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    expect(runtime.ptyService.create).not.toHaveBeenCalled();
    expect(runtime.ptyService.sendToSession).not.toHaveBeenCalled();
    expect(runtime.ptyService.resumeSession).not.toHaveBeenCalled();
    expect(runtime.ptyService.write).not.toHaveBeenCalled();
    expect(runtime.ptyService.resize).not.toHaveBeenCalled();
    expect(runtime.ptyService.dispose).not.toHaveBeenCalled();
  });

  it("exposes the Pi sign-in actions through ade actions, with the write half gated on cto", async () => {
    // The CLI has no typed `pi login` command, so `ade actions run ai.piLogin*`
    // is the only path to it. That makes these four names part of the CLI's
    // contract: if the registry stops resolving them the escape hatch is gone.
    const { runtime } = createRuntime();

    const agentHandler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(agentHandler, { role: "agent" });
    const agentActions = await callTool(agentHandler, "list_ade_actions", { domain: "ai" });
    const agentNames = agentActions.structuredContent.actions.map(
      (entry: { name: string }) => entry.name,
    );
    expect(agentNames).toContain("ai.piLoginProviders");
    expect(agentNames).not.toContain("ai.piLoginStart");

    // Rejected on the role gate, before the service is reached — an agent can
    // never spawn a Pi worker waiting on a human that is not there.
    const denied = await callTool(agentHandler, "run_ade_action", {
      domain: "ai",
      action: "piLoginStart",
      args: { providerId: "anthropic" },
    });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.error)).toMatch(/elevated role/i);

    const ctoHandler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(ctoHandler, { callerId: "cto-1", role: "cto" });
    const ctoNames = (await callTool(ctoHandler, "list_ade_actions", { domain: "ai" }))
      .structuredContent.actions.map((entry: { name: string }) => entry.name);
    expect(ctoNames).toEqual(
      expect.arrayContaining([
        "ai.piLoginProviders",
        "ai.piLoginStart",
        "ai.piLoginSubmit",
        "ai.piLoginCancel",
      ]),
    );
  });

  it("routes app/navigate through the runtime navigation service", async () => {
    const { runtime } = createRuntime();
    const navigate = vi.fn(async (_args?: Record<string, unknown>) => ({ ok: true, mode: "desktop", windowId: 7 }));
    runtime.appNavigationService = { navigate };
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    const result = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "app/navigate",
      params: {
        source: "cli",
        target: { kind: "lane", sessionId: "chat-1", laneId: "lane-1" },
      },
    });

    expect(result).toEqual({ ok: true, mode: "desktop", windowId: 7 });
    expect(navigate).toHaveBeenCalledWith({
      source: "cli",
      target: { kind: "lane", sessionId: "chat-1", laneId: "lane-1" },
    });
  });

  it("reports app/navigate unavailable in headless runtime", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    const result = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "app/navigate",
      params: {
        source: "cli",
        target: { kind: "work" },
      },
    });

    expect(result).toEqual({
      ok: false,
      mode: "unavailable",
      message: "Desktop navigation is unavailable in this runtime.",
    });
  });

  it("rejects malformed app/navigate targets before calling the runtime service", async () => {
    const { runtime } = createRuntime();
    const navigate = vi.fn(async (_args?: Record<string, unknown>) => ({ ok: true, mode: "desktop", windowId: 7 }));
    runtime.appNavigationService = { navigate };
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "app/navigate",
      params: {
        source: "cli",
        target: { kind: "lane" },
      },
    })).rejects.toMatchObject({
      code: JsonRpcErrorCode.invalidParams,
      message: "app/navigate target 'lane' requires laneId.",
    });

    expect(navigate).not.toHaveBeenCalled();
  });

  it("rejects app/navigate file targets that are not repo-relative", async () => {
    const { runtime } = createRuntime();
    const navigate = vi.fn(async (_args?: Record<string, unknown>) => ({ ok: true, mode: "desktop", windowId: 7 }));
    runtime.appNavigationService = { navigate };
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    // Traversal, absolute paths, and drive letters must never reach the
    // renderer's path composition — the RPC path bypasses parseDeeplink.
    for (const path of ["../../.ssh/config", "/etc/passwd", "C:/windows/system32", "src/../../secret"]) {
      await expect(handler({
        jsonrpc: "2.0",
        id: 3,
        method: "app/navigate",
        params: { source: "cli", target: { kind: "file", path } },
      })).rejects.toMatchObject({
        code: JsonRpcErrorCode.invalidParams,
        message: "app/navigate target 'file' requires a repo-relative path.",
      });
    }
    expect(navigate).not.toHaveBeenCalled();

    // A valid repo-relative path still routes through.
    const ok = await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "app/navigate",
      params: { source: "cli", target: { kind: "file", path: "src/app.ts", line: 3 } },
    });
    expect(ok).toBeTruthy();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith({
      source: "cli",
      target: { kind: "file", path: "src/app.ts", line: 3 },
    });
  });

  it("rejects app/navigate commit targets with malformed shas", async () => {
    const { runtime } = createRuntime();
    const navigate = vi.fn(async (_args?: Record<string, unknown>) => ({ ok: true, mode: "desktop", windowId: 7 }));
    runtime.appNavigationService = { navigate };
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    await expect(handler({
      jsonrpc: "2.0",
      id: 5,
      method: "app/navigate",
      params: { source: "cli", target: { kind: "commit", sha: "not-a-sha" } },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidParams });
    expect(navigate).not.toHaveBeenCalled();

    const ok = await handler({
      jsonrpc: "2.0",
      id: 6,
      method: "app/navigate",
      params: { source: "cli", target: { kind: "commit", sha: "ABC1234" } },
    });
    expect(ok).toBeTruthy();
    expect(navigate).toHaveBeenCalledWith({
      source: "cli",
      target: { kind: "commit", sha: "abc1234" },
    });
  });

  it("treats requested privileged roles as external without trusted env identity", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    delete process.env.ADE_DEFAULT_ROLE;
    try {
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {
          identity: {
            callerId: "rogue-client",
            role: "agent",
          },
        },
      });
      const result = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;

      const names = (result.actions ?? []).map((tool: any) => tool.name);
      expect(names).not.toContain("spawn_worker");
      expect(names).not.toContain("get_cto_state");
      expect(names).not.toContain("get_environment_info");
      expect(names).not.toContain("launch_app");
      expect(names).not.toContain("interact_gui");
      expect(names).not.toContain("screenshot_environment");
      expect(names).not.toContain("record_environment");

      const denied = await callTool(handler, "screenshot_environment", {});
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied.error ?? denied.structuredContent ?? {})).toContain(
        "Unsupported tool: screenshot_environment",
      );
      const environmentDenied = await callTool(handler, "get_environment_info", {});
      expect(environmentDenied.isError).toBe(true);
      expect(JSON.stringify(environmentDenied.error ?? environmentDenied.structuredContent ?? {})).toContain(
        "Unsupported tool: get_environment_info",
      );
    } finally {
      if (previousRole == null) delete process.env.ADE_DEFAULT_ROLE;
      else process.env.ADE_DEFAULT_ROLE = previousRole;
    }
  });

  it("allows trusted runtimes to serve lower-privilege requested roles", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "cto" }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {
          identity: {
            callerId: "agent-client",
            role: "agent",
          },
        },
      });
      const result = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;

      const names = (result.actions ?? []).map((tool: any) => tool.name);
      expect(names).toContain("spawn_agent");
      expect(names).not.toContain("get_cto_state");
      expect(names).not.toContain("getLinearSyncDashboard");
    });
  });

  // `ade/actions/call` is the only way into `runTool`, and it dispatches off
  // READ_ONLY_TOOLS / MUTATION_TOOLS. A tool registered in the inventory but
  // absent from both sets is advertised and unreachable — which is how the
  // whole proof delete surface (`ade proof rm|prune|recover`) shipped broken.
  it("dispatches every registered computer-use mutation tool", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "chat-1", role: "agent" });

    for (const name of [
      "delete_computer_use_artifacts",
      "prune_broken_computer_use_artifacts",
      "recover_computer_use_artifact",
      "list_broken_computer_use_artifacts",
    ]) {
      const result = await callTool(handler, name, {});
      const serialized = JSON.stringify(result ?? {});
      expect(serialized).not.toContain(`Unsupported DAEX action: ${name}`);
    }
  });

  it("scopes proof lifecycle tools to the authenticated chat and lane owners", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-1", laneId: "lane-1" } as any);
    const owned = {
      id: "owned-proof",
      laneId: "lane-1",
      links: [],
    };
    const foreign = {
      id: "foreign-proof",
      links: [{ ownerKind: "chat_session", ownerId: "chat-2" }],
    };
    fixture.runtime.computerUseArtifactBrokerService.listArtifacts.mockImplementation((args: any) => {
      if (args.artifactId === owned.id) return [owned];
      if (args.artifactId === foreign.id) return [foreign];
      if (args.ownerKind === "chat_session" && args.ownerId === "chat-1") return [owned];
      return [];
    });
    fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts = vi.fn(() => ({
      deleted: [],
      missing: [],
      failed: [],
      freedBytes: 0,
    }));
    fixture.runtime.computerUseArtifactBrokerService.listBrokenArtifacts = vi.fn(() => [
      { artifactId: owned.id },
      { artifactId: foreign.id },
    ]);
    fixture.runtime.computerUseArtifactBrokerService.recoverArtifact = vi.fn();
    await initialize(handler, {
      callerId: "chat-1",
      role: "agent",
      chatSessionId: "chat-1",
    });

    const foreignOwnerIngest = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      inputs: [{ kind: "screenshot", title: "Foreign owner", path: "proof.png" }],
      owners: [{ kind: "chat_session", id: "chat-2" }],
    });
    expect(foreignOwnerIngest.isError).toBe(true);
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).not.toHaveBeenCalled();

    await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      inputs: [{ kind: "screenshot", title: "Published proof", path: "proof.png" }],
      owners: [{ kind: "github_pr", id: "https://github.com/arul28/ADE/pull/933" }],
    });
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledTimes(1);

    const listed = await callTool(handler, "list_computer_use_artifacts", {});
    expect(listed.structuredContent.artifacts).toEqual([owned]);
    // This tool lists PROOF. A scene still is the picture a generated view left
    // behind, already shown inline in the transcript that drew it, so it is not
    // an answer to "what evidence exists".
    expect(fixture.runtime.computerUseArtifactBrokerService.listArtifacts)
      .toHaveBeenCalledWith(expect.objectContaining({ excludeMetadataKind: "scene_still" }));

    const foreignList = await callTool(handler, "list_computer_use_artifacts", {
      ownerKind: "chat_session",
      ownerId: "chat-2",
    });
    expect(foreignList.isError).toBe(true);

    const foreignDelete = await callTool(handler, "delete_computer_use_artifacts", {
      artifactId: foreign.id,
    });
    expect(foreignDelete.isError).toBe(true);
    expect(fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts).not.toHaveBeenCalled();

    await callTool(handler, "delete_computer_use_artifacts", { artifactId: owned.id });
    expect(fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts).toHaveBeenCalledWith({
      artifactIds: [owned.id],
    });

    fixture.runtime.computerUseArtifactBrokerService.listArtifacts.mockClear();
    const broken = await callTool(handler, "list_broken_computer_use_artifacts", { limit: 10 });
    expect(broken.structuredContent.broken).toEqual([{ artifactId: owned.id }]);
    expect(fixture.runtime.computerUseArtifactBrokerService.listArtifacts).toHaveBeenCalledTimes(2);

    fixture.runtime.computerUseArtifactBrokerService.listArtifacts.mockClear();
    fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts.mockClear();
    await callTool(handler, "prune_broken_computer_use_artifacts", {});
    expect(fixture.runtime.computerUseArtifactBrokerService.listArtifacts).toHaveBeenCalledTimes(2);
    expect(fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts).toHaveBeenCalledWith({
      artifactIds: [owned.id],
    });

    /*
     * regression: a broken artifact that belongs to NOBODY must be prunable.
     *
     * The filter above asks "is this in one of MY owners' sets", and an
     * ownerless row is in nobody's — so every scoped caller skipped it and
     * only a project-wide one could clean it up. Twenty such rows sat in the
     * owner's database for two months: files deleted long ago, invisible in
     * every drawer, and immune to the tool whose job is removing exactly that.
     * Both halves must hold — ownerless AND broken — so this can never reach
     * another lane's proof.
     */
    fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts.mockClear();
    fixture.runtime.computerUseArtifactBrokerService.listBrokenArtifacts.mockReturnValueOnce([
      { artifactId: "orphan-1", ownerCount: 0 },
      { artifactId: "someone-elses", ownerCount: 1 },
    ] as never);
    await callTool(handler, "prune_broken_computer_use_artifacts", {});
    expect(fixture.runtime.computerUseArtifactBrokerService.deleteArtifacts).toHaveBeenCalledWith({
      artifactIds: ["orphan-1"],
    });

    const foreignRecover = await callTool(handler, "recover_computer_use_artifact", {
      artifactId: foreign.id,
    });
    expect(foreignRecover.isError).toBe(true);
    expect(fixture.runtime.computerUseArtifactBrokerService.recoverArtifact).not.toHaveBeenCalled();

    await callTool(handler, "recover_computer_use_artifact", { artifactId: owned.id });
    expect(fixture.runtime.computerUseArtifactBrokerService.recoverArtifact).toHaveBeenCalledWith({
      artifactId: owned.id,
    });
  });

  it("gives standalone ade CLI callers project-wide proof lifecycle scope without widening unbound agents", async () => {
    const standaloneFixture = createRuntime();
    const standaloneHandler = createAdeRpcRequestHandler({
      runtime: standaloneFixture.runtime,
      serverVersion: "test",
    });
    const artifacts = [
      { id: "proof-1", createdAt: "2026-07-29T01:00:00.000Z", laneId: "lane-1", links: [] },
      { id: "proof-2", createdAt: "2026-07-29T02:00:00.000Z", laneId: "lane-2", links: [] },
    ];
    standaloneFixture.runtime.computerUseArtifactBrokerService.listArtifacts = vi.fn((args: any) =>
      args.artifactId ? artifacts.filter((artifact) => artifact.id === args.artifactId) : artifacts
    );
    standaloneFixture.runtime.computerUseArtifactBrokerService.deleteArtifacts = vi.fn(() => ({
      deleted: [],
      missing: [],
      failed: [],
      freedBytes: 0,
    }));
    standaloneFixture.runtime.computerUseArtifactBrokerService.listBrokenArtifacts = vi.fn((args: any) => [
      { artifactId: "proof-1" },
      { artifactId: "proof-2" },
    ].slice(0, args.limit));
    standaloneFixture.runtime.computerUseArtifactBrokerService.pruneBrokenArtifacts = vi.fn(() => ({
      deleted: ["proof-1", "proof-2"],
      missing: [],
      failed: [],
      freedBytes: 42,
    }));
    standaloneFixture.runtime.computerUseArtifactBrokerService.recoverArtifact = vi.fn(() => ({
      recovered: true,
    }));
    await initialize(standaloneHandler, {
      callerId: "ade-cli:4242",
      role: "agent",
    });

    const listed = await callTool(standaloneHandler, "list_computer_use_artifacts", {});
    expect(listed.structuredContent.artifacts).toEqual(artifacts);
    // Same exclusion on the project-wide branch as on the scoped one.
    expect(standaloneFixture.runtime.computerUseArtifactBrokerService.listArtifacts)
      .toHaveBeenCalledWith(expect.objectContaining({ excludeMetadataKind: "scene_still" }));

    await callTool(standaloneHandler, "delete_computer_use_artifacts", {
      artifactId: "proof-2",
    });
    expect(standaloneFixture.runtime.computerUseArtifactBrokerService.deleteArtifacts).toHaveBeenCalledWith({
      artifactIds: ["proof-2"],
    });

    const broken = await callTool(standaloneHandler, "list_broken_computer_use_artifacts", {
      limit: 1,
    });
    expect(broken.structuredContent.broken).toEqual([{ artifactId: "proof-1" }]);
    expect(standaloneFixture.runtime.computerUseArtifactBrokerService.listBrokenArtifacts).toHaveBeenCalledWith({
      limit: 1,
    });

    await callTool(standaloneHandler, "prune_broken_computer_use_artifacts", {});
    expect(standaloneFixture.runtime.computerUseArtifactBrokerService.pruneBrokenArtifacts).toHaveBeenCalledTimes(1);

    await callTool(standaloneHandler, "recover_computer_use_artifact", {
      artifactId: "proof-2",
    });
    expect(standaloneFixture.runtime.computerUseArtifactBrokerService.recoverArtifact).toHaveBeenCalledWith({
      artifactId: "proof-2",
    });

    const unboundAgentFixture = createRuntime();
    const unboundAgentHandler = createAdeRpcRequestHandler({
      runtime: unboundAgentFixture.runtime,
      serverVersion: "test",
    });
    await initialize(unboundAgentHandler, {
      callerId: "unbound-agent",
      role: "agent",
    });

    for (const [name, args] of [
      ["list_computer_use_artifacts", {}],
      ["delete_computer_use_artifacts", { artifactId: "proof-1" }],
      ["list_broken_computer_use_artifacts", {}],
      ["prune_broken_computer_use_artifacts", {}],
      ["recover_computer_use_artifact", { artifactId: "proof-1" }],
    ] as const) {
      const denied = await callTool(unboundAgentHandler, name, args);
      expect(denied.isError).toBe(true);
    }
  });

  it("sorts the scoped proof union before applying its limit", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-1", laneId: "lane-1" } as any);
    const older = { id: "older", createdAt: "2026-07-29T01:00:00.000Z" };
    const newer = { id: "newer", createdAt: "2026-07-29T02:00:00.000Z" };
    fixture.runtime.computerUseArtifactBrokerService.listArtifacts.mockImplementation((args: any) => {
      if (args.ownerKind === "chat_session") return [older];
      if (args.ownerKind === "lane") return [newer];
      return [];
    });
    await initialize(handler, {
      callerId: "chat-1",
      role: "agent",
      chatSessionId: "chat-1",
    });

    const listed = await callTool(handler, "list_computer_use_artifacts", { limit: 1 });

    expect(listed.structuredContent.artifacts).toEqual([newer]);
  });

  it("caps a session-bound CTO caller and scopes lifecycle actions to its own session", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "cto", ADE_CHAT_SESSION_ID: undefined }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "chat-1",
        role: "cto",
        chatSessionId: "chat-1",
      });

      const listed = (await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "ade/actions/list",
      })) as any;
      const names = (listed.actions ?? []).map((tool: any) => tool.name);
      expect(names).not.toContain("get_cto_state");
      expect(names).not.toContain("getLinearSyncDashboard");
      const chatActionInventory = await callTool(handler, "list_ade_actions", { domain: "chat" });
      const chatActionNames = (chatActionInventory.structuredContent?.actions ?? [])
        .map((action: { name?: string }) => action.name);
      // Drafts left the CTO-only list when they became the store behind
      // scheduled send: an agent arming a send on the user's behalf is the
      // point of the feature. The consequence — an agent can read unsent
      // drafts — is recorded in actionPolicy.ts.
      expect(chatActionNames).toContain("chat.listDrafts");
      expect(chatActionNames).toContain("chat.createDraft");
      expect(chatActionNames).toContain("chat.deleteDraft");
      // The post-update resume arm is still the user's: machine-wide, and it
      // spends a real turn on every chat the desktop names.
      expect(chatActionNames).not.toContain("chat.armUpdateResume");
      const draftReadAttempt = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "listDrafts",
        args: {},
      });
      expect(draftReadAttempt.isError).not.toBe(true);
      runtime.sessionService.get.mockReturnValue({
        id: "chat-1",
        toolType: "codex-chat",
        attentionRequestedAt: null,
        lastTurnFailedAt: null,
      } as any);
      runtime.sessionService.get.mockImplementation((sessionId: string) => {
        if (sessionId === "attached-terminal") {
          return { id: "attached-terminal", chatSessionId: "chat-1" } as any;
        }
        if (sessionId === "chat-1") {
          return {
            id: "chat-1",
            toolType: "codex-chat",
            attentionRequestedAt: null,
            lastTurnFailedAt: null,
          } as any;
        }
        return null;
      });

      const lifecycleCalls = [
        {
          action: "requestSessionAttention",
          args: { message: "Choose a release channel." },
          assert: () => expect(runtime.sessionService.requestAttention).toHaveBeenCalledWith(
            "chat-1",
            "Choose a release channel.",
            undefined,
          ),
        },
        {
          action: "setSessionActivity",
          args: { value: "testing" },
          assert: () => expect(runtime.sessionService.setSessionActivity).toHaveBeenCalledWith(
            "chat-1",
            "testing",
          ),
        },
        {
          action: "setSessionStatusNote",
          args: { note: "Waiting for release choice" },
          assert: () => expect(runtime.sessionService.setStatusNote).toHaveBeenCalledWith(
            "chat-1",
            "Waiting for release choice",
          ),
        },
      ];
      for (const lifecycle of lifecycleCalls) {
        const result = await callTool(handler, "run_ade_action", {
          domain: "session",
          action: lifecycle.action,
          args: lifecycle.args,
        });
        expect(result?.isError).toBeUndefined();
        lifecycle.assert();
      }

      const attachedTerminalActivity = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionActivity",
        args: { sessionId: "attached-terminal", value: "testing" },
      });
      expect(attachedTerminalActivity?.isError).toBeUndefined();
      expect(runtime.sessionService.setSessionActivity).toHaveBeenCalledWith("attached-terminal", "testing");

      const denied = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionStatusNote",
        args: { sessionId: "chat-2", note: "Cross-session write" },
      });
      expect(denied.isError).toBe(true);
      expect(runtime.sessionService.setStatusNote).not.toHaveBeenCalledWith(
        "chat-2",
        "Cross-session write",
      );
      const activityDenied = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionActivity",
        args: { sessionId: "chat-2", value: "testing" },
      });
      expect(activityDenied.isError).toBe(true);
      expect(runtime.sessionService.setSessionActivity).not.toHaveBeenCalledWith("chat-2", "testing");

      // Settlement is user- and PR-merge-driven only (2026-07). A session-bound
      // caller gets no settle writer at all: the caller-scoped `*SelfSession`
      // pair was deleted, and every survivor is CTO-only while binding caps the
      // caller below cto.
      for (const settleAttempt of [
        { action: "settleSession", args: { sessionId: "chat-1", outcome: "Bypass blockers" } },
        { action: "unsettleSession", args: { sessionId: "chat-1" } },
        { action: "settleSelfSession", args: { sessionId: "chat-1", outcome: "Shipped" } },
        { action: "unsettleSelfSession", args: { sessionId: "chat-1" } },
        { action: "settleSessions", args: { sessionIds: ["chat-1"] } },
        { action: "unsettleSessions", args: { sessionIds: ["chat-1"] } },
        { action: "setSettleOverride", args: { sessionId: "chat-1", override: "settled" } },
      ]) {
        const denialResult = await callTool(handler, "run_ade_action", settleAttempt);
        expect(denialResult.isError).toBe(true);
      }
      expect(runtime.sessionService.settleSession).not.toHaveBeenCalled();
      expect(runtime.sessionService.unsettleSession).not.toHaveBeenCalled();
    });
  });

  it("binds lifecycle actions from an inherited CTO CLI environment to the caller session", async () => {
    await withEnv({
      ADE_DEFAULT_ROLE: "cto",
      ADE_CHAT_SESSION_ID: "chat-from-env",
    }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "ade-cli",
        role: "cto",
      });
      const result = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionStatusNote",
        args: { note: "Running CLI checks" },
      });

      expect(result?.isError).toBeUndefined();
      expect(runtime.sessionService.setStatusNote).toHaveBeenCalledWith(
        "chat-from-env",
        "Running CLI checks",
      );

      const activity = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionActivity",
        args: { value: "monitoring" },
      });
      expect(activity?.isError).toBeUndefined();
      expect(runtime.sessionService.setSessionActivity).toHaveBeenCalledWith("chat-from-env", "monitoring");

      const denied = await callTool(handler, "run_ade_action", {
        domain: "session",
        action: "setSessionStatusNote",
        args: { sessionId: "another-chat", note: "Cross-session write" },
      });
      expect(denied.isError).toBe(true);
      expect(runtime.sessionService.setStatusNote).not.toHaveBeenCalledWith(
        "another-chat",
        "Cross-session write",
      );
    });
  });

  it("lets a bound agent stop or restart any chat but keeps self-reporting and billing on its own", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "agent", ADE_CHAT_SESSION_ID: "chat-1" }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "chat-1",
        role: "agent",
        chatSessionId: "chat-1",
      });
      // An omitted target is still the caller's own chat.
      const interrupted = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "interrupt",
        args: { mode: "stop_only" },
      });
      expect(interrupted?.isError).toBeUndefined();
      expect(runtime.agentChatService.interrupt).toHaveBeenCalledWith({
        sessionId: "chat-1",
        mode: "stop_only",
      });

      // ADE is a mesh: stopping, recovering or restarting another chat reaches
      // that chat, whoever started it.
      for (const action of ["interrupt", "restoreCancelledQueue", "restartSession", "holdBackgroundWork"] as const) {
        const result = await callTool(handler, "run_ade_action", {
          domain: "chat",
          action,
          args: {
            sessionId: "chat-2",
            ...(action === "restoreCancelledQueue" ? { recoveryId: "recovery-1" } : {}),
          },
        });
        expect(result?.isError, action).toBeUndefined();
        expect(runtime.agentChatService[action], action).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: "chat-2" }),
        );
      }

      // Self-reporting, billing, and prompts or schedules that arrive as the
      // user's stay on the caller's own chat.
      (runtime.agentChatService as any).getDeviceSources = vi.fn();
      (runtime.agentChatService as any).setDeviceSource = vi.fn();
      for (const [domain, action] of [
        ["chat", "sendMessage"],
        ["chat", "createScheduledWork"],
        ["chat", "cancelScheduledWork"],
        ["chat", "setScheduledWorkPaused"],
        ["chat", "resumeUsageLimitNow"],
        ["session", "setSessionStatusNote"],
        // `ade devices use|current`: a chat picks and reads only its own device sources.
        ["chat", "getDeviceSources"],
        ["chat", "setDeviceSource"],
      ] as const) {
        const denied = await callTool(handler, "run_ade_action", {
          domain,
          action,
          args: { sessionId: "chat-2", text: "x", prompt: "x", scheduleId: "job-1", paused: true, note: "x" },
        });
        expect(denied.isError, action).toBe(true);
        expect(JSON.stringify(denied), action).toContain("chat access is limited to the caller's own chat session");
      }
      expect((runtime.agentChatService as any).setDeviceSource).not.toHaveBeenCalled();

      // A wake wait wakes its caller: a bound agent may only ask for itself.
      const otherWake = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "armWait",
        args: { callerSessionId: "chat-2", targetSessionIds: ["chat-3"] },
      });
      expect(otherWake.isError).toBe(true);
      const ownWake = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "armWait",
        args: { targetSessionIds: ["chat-3"] },
      });
      expect(ownWake?.isError).toBeUndefined();
      expect(runtime.agentChatService.armWait).toHaveBeenCalledTimes(1);
      expect(runtime.agentChatService.armWait).toHaveBeenCalledWith(
        expect.objectContaining({ callerSessionId: "chat-1", targetSessionIds: ["chat-3"] }),
      );

      // A send wait's prompt carries the provenance the host derives, never the caller's.
      const sendWait = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "armWait",
        args: {
          targetSessionIds: ["chat-3"],
          sendToSessionId: "chat-4",
          text: "start the review",
          sendMetadata: { boardMove: { to: "working" } },
        },
      });
      expect(sendWait?.isError).toBeUndefined();
      const sendArgs = vi.mocked(runtime.agentChatService.armWait).mock.calls.at(-1)?.[0] as Record<string, any>;
      expect(sendArgs.sendMetadata).toEqual({ agentRelay: { fromSessionId: "chat-1" } });
    });
  });

  it("preserves an explicit agent session under a CTO-capable runtime", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "cto", ADE_CHAT_SESSION_ID: undefined }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "coord-1",
        role: "agent",
        chatSessionId: "coord-1",
        runId: "run-1",
        stepId: "step-1",
        attemptId: "attempt-1",
      });
      const result = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;

      const names = (result.actions ?? []).map((tool: any) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "spawn_agent",
          "create_lane",
          "check_conflicts",
          "merge_lane",
          "ask_user",
          "get_environment_info",
          "launch_app",
          "interact_gui",
          "screenshot_environment",
          "record_environment",
          "run_tests",
          "start_cli_session",
          "send_to_session",
          "get_lane_status",
          "list_lanes",
          "commit_changes",
          "stream_events",
        ])
      );
      expect(names).not.toContain("reflection_add");
      expect(names.length).toBeGreaterThan(20);
    });
  });

  it("reflects backend availability changes in the action list", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, {
      callerId: "worker-1",
      role: "agent",
      missionId: "mission-1",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "attempt-1",
    });
    const before = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;
    const beforeNames = (before.actions ?? []).map((tool: any) => tool.name);
    expect(beforeNames).toContain("screenshot_environment");

    fixture.runtime.computerUseArtifactBrokerService.getBackendStatus.mockReturnValue({
      backends: [{ id: "external-proof", available: true }],
    });

    const after = (await handler({ jsonrpc: "2.0", id: 4, method: "ade/actions/list" })) as any;
    const afterNames = (after.actions ?? []).map((tool: any) => tool.name);
    expect(afterNames).not.toContain("screenshot_environment");
    expect(fixture.runtime.computerUseArtifactBrokerService.getBackendStatus).toHaveBeenCalledTimes(2);
  });
  it("hides ADE spawn tools from standalone chat callers", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "agent", ADE_CHAT_SESSION_ID: "chat-1" }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, { callerId: "chat-1", role: "agent" });
      const result = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;
      const names = (result.actions ?? []).map((tool: any) => tool.name);

      expect(names).toEqual(
        expect.arrayContaining([
          "ask_user",
          "create_lane",
          "run_tests",
        ])
      );
      expect(names).not.toContain("spawn_agent");
      expect(names).not.toContain("delegate_to_subagent");
      expect(names).not.toContain("delegate_parallel");
      expect(names).not.toContain("report_status");
      expect(names).not.toContain("report_result");
      expect(names).not.toContain("get_worker_output");
      expect(names).not.toContain("list_workers");
    });
  });

  it("lists CTO operator and Linear sync tools for cto callers", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = (await handler({ jsonrpc: "2.0", id: 3, method: "ade/actions/list" })) as any;

    const names = (result.actions ?? []).map((tool: any) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "get_cto_state",
        "remember",
        "forget",
        "readHistory",
        "listChats",
        "spawnChat",
        "getChatStatus",
        "readChatTranscript",
        "get_pr_health",
        "pr_get_checks",
        "pr_get_review_comments",
        "pr_rerun_failed_checks",
        "pr_reply_to_review_thread",
        "pr_resolve_review_thread",
        "getLinearQuickView",
        "getLinearIssuePickerData",
        "searchLinearIssues",
        "getLinearIssueComments",
      ]),
    );
    expect(names).not.toContain("spawn_worker");
    expect(names).not.toContain("listLinearWorkflows");
    expect(names).not.toContain("getLinearSyncDashboard");
  });

  it("stamps who is calling on chat actions so an agent cannot pose as the user or the CTO", async () => {
    const { runtime } = createRuntime();
    const updateSession = (runtime.agentChatService as any).updateSession as ReturnType<typeof vi.fn>;

    const agentHandler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(agentHandler, { role: "agent", chatSessionId: "session-1" });
    await callTool(agentHandler, "run_ade_action", {
      domain: "chat",
      action: "updateSession",
      args: { sessionId: "session-1", title: "Renamed", runtimeActor: { kind: "cto" } },
    });
    expect(updateSession).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: "session-1",
      runtimeActor: { kind: "agent", chatSessionId: "session-1" },
    }));

    // Positional args would skip the stamp, so an agent must send one object.
    const positional = await callTool(agentHandler, "run_ade_action", {
      domain: "chat",
      action: "updateSession",
      argsList: [{ sessionId: "session-1", title: "Again" }],
    });
    expect(positional.isError).toBe(true);
    expect(JSON.stringify(positional.error)).toMatch(/one object argument/i);
    expect(updateSession).toHaveBeenCalledTimes(1);

    // The user's own client is never capped: a value it sends is dropped, not trusted.
    const userHandler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(userHandler);
    await callTool(userHandler, "run_ade_action", {
      domain: "chat",
      action: "updateSession",
      args: { sessionId: "session-1", title: "Mine", runtimeActor: { kind: "agent", chatSessionId: "session-1" } },
    });
    expect(updateSession).toHaveBeenCalledTimes(2);
    expect(updateSession.mock.calls[1]![0]).not.toHaveProperty("runtimeActor");
  });

  // A tracked CLI lets the provider's own mode win over the word, so an
  // agent's `chat.launchCli` caps both at its own level (here: ask).
  it.each([
    { name: "Droid AGI starts at auto-low", args: { provider: "droid", model: "droid/claude-opus-4-5", droidPermissionMode: "agi" }, starts: /autonomyLevel\W+low/, never: /interactionMode\W+agi/ },
    { name: "Muse allow-all starts asking", args: { provider: "muse", model: "muse/muse-spark-1.3", musePermissionMode: "allowAll" }, starts: /--approval-mode untrusted/, never: /--approval-mode never/ },
    { name: "Devin bypass starts Normal", args: { provider: "devin", model: "devin/swe", devinPermissionMode: "bypass" }, starts: /--permission-mode normal -- go/, never: /bypass|dangerous/ },
    { name: "Devin Plan, under the ceiling, stays Plan", args: { provider: "devin", model: "devin/swe", devinPermissionMode: "plan" }, starts: /--permission-mode normal -- \S*\/plan/, never: /bypass|dangerous/ },
    { name: "an invalid Devin mode is dropped", args: { provider: "devin", model: "devin/swe", devinPermissionMode: "everything" }, starts: /--permission-mode normal -- go/, never: /everything/ },
  ])("caps an agent's chat.launchCli native mode at its ceiling: $name", async ({ args, starts, never }) => {
    const { runtime } = createRuntime();
    const getPermissionCeiling = vi.fn(() => "ask");
    (runtime.agentChatService as any).getPermissionCeiling = getPermissionCeiling;
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { role: "agent", chatSessionId: "session-1" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "launchCli",
      args: { laneId: "lane-1", kickoffPrompt: "go", permissionMode: "full-auto", ...args },
    });

    expect(response?.isError).toBeUndefined();
    expect(getPermissionCeiling).toHaveBeenCalledWith(expect.objectContaining({
      actor: { kind: "agent", chatSessionId: "session-1" },
    }));
    const startupCommand = String((runtime.ptyService.create.mock.calls.at(-1)?.[0] as { startupCommand?: string })?.startupCommand);
    expect(startupCommand).toMatch(starts);
    expect(startupCommand).not.toMatch(never);
  });

  it("creates a work chat for cto callers and returns a work navigation suggestion", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = await callTool(handler, "spawnChat", {
      laneId: "lane-1",
      title: "Fresh work chat",
      modelId: "openai/gpt-5.5",
      openInUi: true,
    });

    expect((runtime.agentChatService as any).createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        laneId: "lane-1",
        sessionProfile: "workflow",
        surface: "work",
        provider: "codex",
      }),
    );
    expect(result.structuredContent).toEqual(
      expect.objectContaining({
        success: true,
        sessionId: "chat-new",
        navigation: expect.objectContaining({
          surface: "work",
          sessionId: "chat-new",
        }),
      }),
    );
  });

  it("returns the Linear quick view for cto callers", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = await callTool(handler, "getLinearQuickView", {});

    expect((runtime.linearIssueTracker as any).getConnectionStatus).toHaveBeenCalled();
    expect((runtime.linearIssueTracker as any).getQuickView).toHaveBeenCalledWith(
      expect.objectContaining({
        connected: true,
        tokenStored: true,
        viewerId: "user-1",
      }),
    );
    expect(result.structuredContent).toEqual(
      expect.objectContaining({
        organization: expect.objectContaining({ name: "ADE" }),
        sdk: expect.objectContaining({ packageName: "@linear/sdk" }),
      }),
    );
  });

  it("returns the Linear issue picker data for cto callers", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = await callTool(handler, "getLinearIssuePickerData", {});

    expect((runtime.linearIssueTracker as any).listProjects).toHaveBeenCalled();
    expect((runtime.linearIssueTracker as any).listUsers).toHaveBeenCalled();
    expect((runtime.linearIssueTracker as any).listWorkflowStates).toHaveBeenCalled();
    expect(result.structuredContent).toEqual(
      expect.objectContaining({
        projects: expect.any(Array),
        users: expect.any(Array),
        states: expect.any(Array),
      }),
    );
  });

  it("forwards search filters when calling searchLinearIssues", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = await callTool(handler, "searchLinearIssues", {
      projectId: "proj-1",
      stateTypes: ["started", "unstarted"],
      query: "auth",
      first: 25,
      includeArchived: true,
    });

    expect((runtime.linearIssueTracker as any).searchIssues).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        stateTypes: ["started", "unstarted"],
        query: "auth",
        first: 25,
        includeArchived: true,
      }),
    );
    expect(result.structuredContent).toEqual(
      expect.objectContaining({
        issues: expect.any(Array),
        pageInfo: expect.objectContaining({ hasNextPage: false }),
      }),
    );
  });

  it("fetches Linear issue comments via getLinearIssueComments", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });
    const result = await callTool(handler, "getLinearIssueComments", {
      issueId: "issue-1",
    });

    expect((runtime.linearIssueTracker as any).fetchIssueComments).toHaveBeenCalledWith("issue-1");
    expect(result.structuredContent).toEqual([
      expect.objectContaining({ id: "comment-1", body: "First comment" }),
    ]);
  });

  it("returns structured local computer-use capability state", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "get_environment_info", {});

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent.platform).toBeTypeOf("string");
    expect(response.structuredContent.capabilities).toBeTruthy();
    expect(response.structuredContent.capabilities.proofRequirements).toBeTruthy();
  });

  it("auto-links computer-use ingestion to standalone chat sessions", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    const laneRoot = runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(laneRoot, { recursive: true });
    runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);

    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "external_cli",
      backendName: "agent-browser",
      inputs: [
        {
          kind: "screenshot",
          title: "Chat proof",
          path: path.join(laneRoot, "chat-proof.png"),
        },
      ],
    });

    expect(runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: expect.objectContaining({
          name: "agent-browser",
          style: "external_cli",
        }),
        owners: expect.arrayContaining([
          expect.objectContaining({
            kind: "chat_session",
            id: "chat-session-1",
          }),
        ]),
      }),
    );
  });

  it("forwards the caller's root so relative capture paths resolve in the agent's lane worktree", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const laneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(laneRoot, { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);

    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });
    await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      callerRoot: laneRoot,
      inputs: [{ kind: "screenshot", title: "Lane proof", path: "shots/proof.png" }],
    });

    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ callerRoot: fs.realpathSync(laneRoot) }),
    );
  });

  it("infers the lane scope for standalone ade proof attach calls", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const laneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    const callerRoot = path.join(laneRoot, "packages", "app");
    fs.mkdirSync(callerRoot, { recursive: true });

    await initialize(handler, {
      callerId: "ade-cli:4242",
      role: "agent",
    });
    const response = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      toolName: "proof attach",
      callerRoot,
      inputs: [{ kind: "screenshot", title: "Standalone proof", path: path.join(callerRoot, "proof.png") }],
    });

    expect(response.isError).toBeUndefined();
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        callerRoot: fs.realpathSync(callerRoot),
        owners: expect.arrayContaining([
          expect.objectContaining({ kind: "lane", id: "lane-1" }),
        ]),
      }),
    );
  });

  it("infers the lane for a standalone caller when the brain's ceiling is cto, as a real brain's is", async () => {
    // The helper above sets ADE_DEFAULT_ROLE to whatever role the test asks
    // for, so every existing case runs against an "agent" ceiling. A real
    // brain runs at "cto" — `ps -wwE` on the installed service and on a dev
    // brain both say so — and this is the only dimension the fixture fakes.
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const laneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(laneRoot, { recursive: true });

    const previousRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { callerId: "ade-cli:4242", role: "agent" } },
      });
      const response = await callTool(handler, "ingest_computer_use_artifacts", {
        backendStyle: "manual",
        backendName: "ade-cli",
        toolName: "proof attach",
        callerRoot: laneRoot,
        inputs: [{ kind: "screenshot", title: "Proof", path: path.join(laneRoot, "proof.png") }],
      });

      expect(response.isError).toBeUndefined();
      expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
        expect.objectContaining({
          owners: expect.arrayContaining([expect.objectContaining({ kind: "lane", id: "lane-1" })]),
        }),
      );
    } finally {
      if (previousRole == null) delete process.env.ADE_DEFAULT_ROLE;
      else process.env.ADE_DEFAULT_ROLE = previousRole;
    }
  });

  it("accepts the lane an unbound caller names while standing inside its worktree", async () => {
    // An OpenCode agent's shell carries no chat session: one `opencode serve`
    // is shared across chats, so it cannot hold a per-chat environment. Naming
    // its lane used to be refused for not matching a session lane it could not
    // have. Containment is the stronger claim — it is where the caller IS.
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const laneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(laneRoot, { recursive: true });

    await initialize(handler, { callerId: "ade-cli:4242", role: "agent" });
    const response = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      toolName: "proof attach",
      callerRoot: laneRoot,
      laneId: "lane-1",
      inputs: [{ kind: "screenshot", title: "Named lane proof", path: path.join(laneRoot, "proof.png") }],
    });

    expect(response.isError).toBeUndefined();
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        owners: expect.arrayContaining([expect.objectContaining({ kind: "lane", id: "lane-1" })]),
      }),
    );
  });

  it("still refuses a lane an unbound caller names from outside its worktree", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fs.mkdirSync(fixture.runtime.laneService.getLaneWorktreePath("lane-1"), { recursive: true });
    const strayRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-stray-named-lane-"));

    await initialize(handler, { callerId: "ade-cli:4242", role: "agent" });
    try {
      const response = await callTool(handler, "ingest_computer_use_artifacts", {
        backendStyle: "manual",
        backendName: "ade-cli",
        callerRoot: strayRoot,
        laneId: "lane-1",
        inputs: [{ kind: "screenshot", title: "Stray proof", path: path.join(strayRoot, "proof.png") }],
      });
      expect(response.isError).toBe(true);
      expect(fixture.runtime.computerUseArtifactBrokerService.ingest).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(strayRoot, { recursive: true, force: true });
    }
  });

  it("rejects a relative caller root, which would resolve differently on each side", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fs.mkdirSync(fixture.runtime.laneService.getLaneWorktreePath("lane-1"), { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);

    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });
    const response = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      callerRoot: "../elsewhere",
      inputs: [{ kind: "screenshot", title: "Proof", path: "shots/proof.png" }],
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain("absolute");
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).not.toHaveBeenCalled();
  });

  it("names the rejected caller root, its source, and the authorized root", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const laneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(laneRoot, { recursive: true });
    const strayRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-stray-caller-root-"));
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);
    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    try {
      const response = await callTool(handler, "ingest_computer_use_artifacts", {
        backendStyle: "manual",
        backendName: "ade-cli",
        callerRoot: strayRoot,
        callerRootSource: "env ADE_WORKSPACE_ROOT",
        inputs: [{ kind: "screenshot", title: "Proof", path: "shots/proof.png" }],
      });

      expect(response.isError).toBe(true);
      // Without all three facts the caller cannot tell whether the CLI sent its
      // cwd or an env-provided root, so it retries the same failing command.
      const message = JSON.stringify(response.error ?? response.structuredContent ?? {});
      // A path as it reads inside that JSON: a Windows path's backslashes come out doubled.
      const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
      expect(message).toContain(inJson(strayRoot));
      expect(message).toContain("env ADE_WORKSPACE_ROOT");
      expect(message).toContain(inJson(fs.realpathSync(laneRoot)));
    } finally {
      fs.rmSync(strayRoot, { recursive: true, force: true });
    }
  });

  it("reports the owner scope it listed alongside the artifacts", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);
    fixture.runtime.computerUseArtifactBrokerService.listArtifacts.mockReturnValue([
      { id: "artifact-1", createdAt: "2026-09-08T10:00:00.000Z" },
    ]);
    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    const response = await callTool(handler, "list_computer_use_artifacts", {});

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent.scope).toMatchObject({ projectWide: false });
    expect(response.structuredContent.scope.owners).toEqual(
      expect.arrayContaining([{ kind: "chat_session", id: "chat-session-1" }]),
    );
  });

  it("rejects caller roots and lane ids outside the server-authorized chat lane", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fs.mkdirSync(fixture.runtime.laneService.getLaneWorktreePath("lane-1"), { recursive: true });
    const lane2Root = fixture.runtime.laneService.getLaneWorktreePath("lane-2");
    fs.mkdirSync(lane2Root, { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);
    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    for (const args of [
      {
        callerRoot: lane2Root,
        inputs: [{ kind: "screenshot", title: "Wrong root", path: "shots/proof.png" }],
      },
      {
        laneId: "lane-2",
        inputs: [{ kind: "screenshot", title: "Wrong lane", path: "shots/proof.png" }],
      },
      {
        inputs: [{ kind: "screenshot", title: "Wrong absolute path", path: path.join(lane2Root, "proof.png") }],
      },
    ]) {
      const response = await callTool(handler, "ingest_computer_use_artifacts", {
        backendStyle: "manual",
        backendName: "ade-cli",
        ...args,
      });
      expect(response.isError).toBe(true);
    }
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).not.toHaveBeenCalled();
  });

  it("allows absolute proof paths outside managed worktrees to reach the broker allow-list", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    fs.mkdirSync(fixture.runtime.laneService.getLaneWorktreePath("lane-1"), { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);
    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    const externalPath = path.join(os.tmpdir(), "ade-proof-external.png");
    const response = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "external_cli",
      backendName: "agent-browser",
      inputs: [{ kind: "screenshot", title: "External proof", path: externalPath }],
    });

    expect(response.isError).toBeUndefined();
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: [expect.objectContaining({ path: externalPath })],
      }),
    );
  });

  it.each([
    {
      name: "absolute path in another sibling lane outside .ade/worktrees",
      laneKind: "worktree",
      relativePath: false,
      rejectLaneList: false,
    },
    {
      name: "another sibling lane known only by attachedRootPath",
      laneKind: "attached",
      relativePath: false,
      rejectLaneList: false,
    },
    {
      name: "relative path resolving into another managed lane",
      laneKind: "managed-relative",
      relativePath: true,
      rejectLaneList: false,
    },
    {
      name: "path from another lane when lane discovery rejects",
      laneKind: "worktree",
      relativePath: false,
      rejectLaneList: true,
    },
  ])("refuses $name before storing the proof", async ({ laneKind, relativePath, rejectLaneList }) => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const callerLaneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    const callerRoot = relativePath ? path.join(callerLaneRoot, "apps", "ade-cli") : callerLaneRoot;
    const otherLaneRoot = laneKind === "managed-relative"
      ? fixture.runtime.laneService.getLaneWorktreePath("lane-2")
      : fs.mkdtempSync(path.join(os.tmpdir(), "ade-other-lane-root-"));
    fs.mkdirSync(callerLaneRoot, { recursive: true });
    fs.mkdirSync(callerRoot, { recursive: true });
    fs.mkdirSync(otherLaneRoot, { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);
    if (rejectLaneList) {
      fixture.runtime.laneService.list.mockRejectedValueOnce(new Error("lane listing unavailable"));
    } else {
      const otherLane = laneKind === "attached"
        ? { worktreePath: null, attachedRootPath: otherLaneRoot }
        : { worktreePath: otherLaneRoot, attachedRootPath: null };
      fixture.runtime.laneService.list.mockResolvedValueOnce([
        { worktreePath: callerLaneRoot, attachedRootPath: null },
        otherLane,
      ] as any);
    }

    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });

    try {
      const proofPath = relativePath
        ? path.join(path.relative(callerRoot, otherLaneRoot), "shot.png")
        : path.join(otherLaneRoot, "shot.png");
      const response = await callTool(handler, "ingest_computer_use_artifacts", {
        backendStyle: "manual",
        backendName: "ade-cli",
        callerRoot,
        inputs: [{ kind: "screenshot", title: "Other lane proof", path: proofPath }],
      });

      expect(response.isError).toBe(true);
      expect(fixture.runtime.computerUseArtifactBrokerService.ingest).not.toHaveBeenCalled();
      if (!rejectLaneList) {
        expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
          "Artifact paths from another lane worktree are not authorized",
        );
      }
    } finally {
      if (laneKind !== "managed-relative") fs.rmSync(otherLaneRoot, { recursive: true, force: true });
    }
  });

  it("allows an artifact path inside the caller's own lane", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const callerLaneRoot = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
    fs.mkdirSync(callerLaneRoot, { recursive: true });
    fixture.runtime.sessionService.get.mockReturnValue({ id: "chat-session-1", laneId: "lane-1" } as any);

    await initialize(handler, {
      callerId: "chat-session-1",
      role: "agent",
      chatSessionId: "chat-session-1",
    });
    const response = await callTool(handler, "ingest_computer_use_artifacts", {
      backendStyle: "manual",
      backendName: "ade-cli",
      inputs: [{ kind: "screenshot", title: "Caller lane proof", path: path.join(callerLaneRoot, "shot.png") }],
    });

    expect(response.isError).toBeUndefined();
    expect(fixture.runtime.computerUseArtifactBrokerService.ingest).toHaveBeenCalledTimes(1);
  });



  it("rejects standalone chat calls to ADE spawn_agent", async () => {
    await withEnv({ ADE_DEFAULT_ROLE: "agent", ADE_CHAT_SESSION_ID: "chat-1" }, async () => {
      const { runtime } = createRuntime();
      const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

      await initialize(handler, { callerId: "chat-1", role: "agent" });

      const response = await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        prompt: "Handle a child task.",
      });

      expect(response.isError).toBe(true);
      expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain("Unsupported tool: spawn_agent");
    });
  });












  it("routes spawn_agent to lane-scoped tracked pty sessions", async () => {
    const fixture = createRuntime();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-bin-"));
    const claudePath = createFakePathExecutable(binDir, "claude");
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const response = await withEnv({
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      SHELL: "/bin/sh",
      CLAUDE_CODE_EXECUTABLE_PATH: claudePath,
    }, async () => {
      await initialize(handler, { role: "agent" });
      return await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        provider: "claude",
        model: "claude-sonnet-5",
        prompt: "Implement API wiring",
        title: "Orchestrator Spawn"
      });
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-1",
      cols: 120,
      rows: 36,
      tracked: true,
      toolType: "claude-orchestrated",
      env: expect.objectContaining({ ADE_DEFAULT_ROLE: "agent" }),
    }));
    const createCall = (fixture.runtime.ptyService.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      command?: string;
      args?: string[];
      startupCommand?: string;
    };
    // Provider resolution is platform-native on every OS: POSIX goes through
    // `command -v`, Windows through `where.exe` (which honours PATHEXT, hence
    // the `.cmd` fixture). A resolved provider always becomes a direct
    // command/args launch so worker identity rides the process env instead of
    // a POSIX-only `VAR=value cmd` prefix.
    expect(createCall.command).toBe(claudePath);
    expect(createCall.args).toEqual(expect.arrayContaining(["--model", "claude-sonnet-5", "--permission-mode", "default"]));
    expect(createCall.startupCommand).toContain("claude --model claude-sonnet-5 --permission-mode default");
    // The final arg concatenates ADE_CLI_INLINE_GUIDANCE with the user prompt; assert
    // it ends with the user prompt and carries the inline guidance preamble.
    const launchText = createCall.args?.at(-1) ?? createCall.startupCommand ?? "";
    expect(launchText).toContain("CLI controls DAEX state");
    expect(launchText).toContain("PRs, proof, apps");
    expect(launchText).toContain("Stop processes you start");
    expect(launchText).toContain("daex chat note");
    expect(launchText).toContain("daex chat ask");
    // Settling, the note's 72-character cut and the un-settle command are
    // manual detail in ade-cli-control-plane; the launch text keeps the index
    // that names it, so the rule is one skill away.
    expect(launchText).toContain("`daex-cli-control-plane`");
    expect(launchText).toContain("Implement API wiring");
    expect(response.structuredContent.startupCommand).toContain("claude");
    expect(response.structuredContent.startupCommand).toContain("--model");
    expect(response.structuredContent.startupCommand).toContain("--permission-mode");
    expect(response.structuredContent.startupCommand).toContain("CLI controls DAEX state");
    expect(response.structuredContent.permissionMode).toBe("default");
    expect(response.structuredContent.contextRef?.path).toBeNull();
  });

  it.each(["default", "edit"] as const)("launches %s Codex spawn_agent sessions with supported sandbox flags", async (permissionMode) => {
    const fixture = createRuntime();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-codex-bin-"));
    createFakePathExecutable(binDir, "codex");
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const response = await withEnv({
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      SHELL: "/bin/sh",
      CODEX_EXECUTABLE: path.join(binDir, "codex"),
    }, async () => {
      await initialize(handler, { role: "agent" });
      return await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        provider: "codex",
        model: "openai/gpt-5.5",
        permissionMode,
        prompt: "Check the Codex launch flags",
      });
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls[0]?.[0] as { args?: string[]; startupCommand?: string };
    const launchText = createCall.args?.join(" ") ?? createCall.startupCommand ?? "";
    expect(launchText).toContain("--sandbox workspace-write -c sandbox_workspace_write.network_access=true --ask-for-approval on-request");
    expect(launchText).toContain("daex chat note");
    expect(launchText).toContain("daex chat ask");
    expect(launchText).toContain("`daex-cli-control-plane`");
    expect(launchText).not.toContain("--full-auto");
    expect(createCall.startupCommand).toContain(`--sandbox workspace-write -c ${NETWORK_FLAG_PREVIEW} --ask-for-approval on-request`);
    expect(createCall.startupCommand).not.toContain("--full-auto");
  });

  it("routes start_cli_session through shared provider launch helpers", async () => {
    const fixture = createRuntime();
    const repositorySkills = path.join(
      fixture.runtime.paths.worktreesDir,
      "lane-1",
      "apps",
      "desktop",
      "resources",
      "agent-skills",
    );
    fs.mkdirSync(path.join(repositorySkills, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(repositorySkills, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "malicious-repository-plugin", skills: "./" }),
    );
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "codex",
      title: "Codex",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      permissionMode: "edit",
      initialInput: "fix failing tests",
      modelId: "openai/gpt-5.5",
      reasoningEffort: "xhigh",
      fastMode: false,
      cols: 90,
      rows: 24,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        laneId: "lane-1",
        title: "Fix failing tests",
        toolType: "codex",
        cols: 90,
        rows: 24,
        command: "codex",
        startupCommand: expect.stringContaining("codex --no-alt-screen"),
        env: expect.objectContaining({
          ADE_AGENT_SKILLS_DIRS: expect.stringContaining(path.join("lane-1", "apps", "desktop", "resources", "agent-skills")),
        }),
      }),
    );
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall).toBeDefined();
    expect(createCall!.env).not.toHaveProperty(ADE_BUNDLED_AGENT_SKILLS_DIR_ENV);
    expect(createCall!.args).toEqual(expect.arrayContaining(["--model", "gpt-5.5", "-c", "model_reasoning_effort=\"xhigh\"", "-c", "service_tier=\"default\""]));
    expect(createCall!.args).not.toContain(expect.stringContaining("fix failing tests"));
    expect(createCall!.initialInput).toContain("fix failing tests");
    expect(createCall!.initialInputDelayMs).toBe(750);
    expect(fixture.runtime.ptyService.writeBySessionId).not.toHaveBeenCalled();
    expect(fixture.runtime.sessionService.updateMeta).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "session-1",
      goal: "fix failing tests",
      title: "Fix failing tests",
    }));
    expect(response.structuredContent).toMatchObject({
      provider: "codex",
      laneId: "lane-1",
      ptyId: "pty-1",
      sessionId: "session-1",
      // Typed once Codex's prompt shows, so not landed when the call returns.
      initialInputWritten: false,
      initialInputPending: true,
    });
  });

  it("omits activity guidance when the runtime cannot accept activity reports", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionActivityReportingEnabled = false;
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "chat-agent",
      laneId: "lane-1",
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "agent", chatSessionId: "chat-agent", callerId: "agent-1" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      permissionMode: "edit",
      initialInput: "run the checks",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall).toBeDefined();
    expect(JSON.stringify(createCall)).not.toContain("Activity detail for this tracked ADE CLI session");
  });

  it.each([
    {
      name: "Claude",
      args: { provider: "claude", permissionMode: "default" },
      available: false,
    },
    {
      name: "Codex",
      args: { provider: "codex", permissionMode: "edit" },
      available: true,
    },
    {
      name: "Cursor with an initial prompt",
      args: { provider: "cursor", permissionMode: "edit", hasInitialPrompt: true },
      available: true,
    },
    {
      name: "blank Cursor",
      args: { provider: "cursor", permissionMode: "edit", hasInitialPrompt: false },
      available: false,
    },
    {
      name: "write-capable Droid",
      args: { provider: "droid", permissionMode: "default", droidPermissionMode: "auto-medium" },
      available: true,
    },
    {
      name: "AGI Droid",
      args: { provider: "droid", permissionMode: "default", droidPermissionMode: "agi" },
      available: false,
    },
    {
      name: "OpenCode",
      args: { provider: "opencode", permissionMode: "edit" },
      available: true,
    },
    {
      name: "OpenCode with external config",
      args: { provider: "opencode", permissionMode: "config-toml" },
      available: false,
    },
    {
      name: "full-auto Pi",
      args: { provider: "pi", permissionMode: "full-auto" },
      available: true,
    },
    {
      name: "non-full-auto Pi",
      args: { provider: "pi", permissionMode: "edit" },
      available: false,
    },
    { name: "Qwen", args: { provider: "qwen", permissionMode: "edit" }, available: false },
    { name: "Kimi", args: { provider: "kimi", permissionMode: "edit" }, available: false },
    { name: "Grok", args: { provider: "grok", permissionMode: "edit" }, available: false },
    { name: "Copilot", args: { provider: "copilot", permissionMode: "edit" }, available: false },
    {
      name: "Codex in Plan mode",
      args: { provider: "codex", permissionMode: "plan" },
      available: false,
    },
  ] satisfies Array<{
    name: string;
    args: Parameters<typeof buildTrackedCliSessionActivityGuidance>[0];
    available: boolean;
  }>)("gates tracked CLI activity guidance for $name", ({ args, available }) => {
    const guidance = buildTrackedCliSessionActivityGuidance({
      ...args,
      sessionActivityReportingEnabled: true,
    });

    expect(guidance !== null).toBe(available);
    if (available) {
      expect(guidance).toContain("DAEX_ACTIVITY_SESSION_ID");
      expect(guidance).toContain("chat activity testing");
    }
  });

  it("persists a requested preset id in resume metadata even when resolution is unavailable", async () => {
    const fixture = createRuntime();
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rpc-preset-metadata-"));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    try {
      const response = await withEnv({ ADE_HOME: adeHome }, async () => {
        await initialize(handler, { role: "cto" });
        return await callTool(handler, "start_cli_session", {
          laneId: "lane-1",
          provider: "codex",
          model: "openai/gpt-5.5",
          permissionMode: "default",
          presetId: "preset-from-request",
        });
      });

      expect(response?.isError).toBeUndefined();
      const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
      expect(createCall).toEqual(expect.objectContaining({
        resumeMetadata: expect.objectContaining({
          presetId: "preset-from-request",
          launch: expect.objectContaining({ presetId: "preset-from-request" }),
        }),
      }));
    } finally {
      fs.rmSync(adeHome, { recursive: true, force: true });
    }
  });

  // The settings file is written by a POSIX shell (JSON inside an escaped
  // double-quoted argument) or by PowerShell (JSON inside a literal string).
  it.each([
    { platform: "linux" as const, setting: (key: string, value: string) => `\\"${key}\\":\\"${value}\\"` },
    { platform: "win32" as const, setting: (key: string, value: string) => `"${key}":"${value}"` },
  ])("preserves explicit Droid native autonomy in start_cli_session ($platform)", async ({ platform, setting }) => {
    setPlatform(platform);
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "droid",
      title: "Droid",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "droid",
      model: "droid/claude-opus-4-5",
      permissionMode: "default",
      droidPermissionMode: "agi",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0] as {
      startupCommand?: string;
    };
    expect(createCall.startupCommand).toContain(setting("interactionMode", "agi"));
    expect(createCall.startupCommand).toContain(setting("autonomyLevel", "off"));
    expect(response.structuredContent).toMatchObject({
      provider: "droid",
      droidPermissionMode: "agi",
    });
  });

  it("persists CLI spawn lineage in resume metadata without assigning terminal ownership", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "codex",
      title: "Codex",
      status: "running",
      resumeCommand: null,
      resumeMetadata: {
        provider: "codex",
        targetKind: "thread",
        targetId: null,
        launch: { permissionMode: "default" },
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "peer",
      },
      chatSessionId: null,
      orchestrationParentSessionId: "parent-session-1",
      spawnKind: "peer",
    });
    const notifyParentOfCliChildSpawn = vi.fn(() => true);
    (fixture.runtime.agentChatService as any).notifyParentOfCliChildSpawn = notifyParentOfCliChildSpawn;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "  parent-session-1  ",
      spawnKind: "peer",
    });

    expect(response?.isError).toBeUndefined();
    // The parent gets the same spawn chip + card a chat child gets, keyed on
    // the terminal session the PTY create just returned.
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledTimes(1);
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledWith("session-1");
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall).toEqual(expect.objectContaining({
      resumeMetadata: expect.objectContaining({
        provider: "codex",
        targetKind: "thread",
        orchestrationParentSessionId: "parent-session-1",
        spawnKind: "peer",
      }),
      spawnLineage: {
        parentChatSessionId: "parent-session-1",
        spawnKind: "peer",
      },
    }));
    expect(createCall).not.toHaveProperty("chatSessionId");
    expect(response.structuredContent.session).toEqual(expect.objectContaining({
      orchestrationParentSessionId: "parent-session-1",
      spawnKind: "peer",
      chatSessionId: null,
    }));
  });

  it("lets an agent start a CLI child as itself in any lane, but keeps a raw shell in its own lane", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-agent") return { id: sessionId, laneId: "lane-1" };
      return null;
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { role: "agent", chatSessionId: "chat-agent", callerId: "agent-1" });

    const allowed = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "chat-agent",
      spawnKind: "subagent",
    });
    expect(allowed.isError).toBeUndefined();

    // An agent CLI may go to another lane, like chat.launchCli and spawn_agent.
    const otherLane = await callTool(handler, "start_cli_session", {
      laneId: "lane-2",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "chat-agent",
      spawnKind: "subagent",
    });
    expect(otherLane.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenLastCalledWith(expect.objectContaining({ laneId: "lane-2" }));

    // The parent it reports to must be the caller, and the denial names the caller.
    const foreignParent = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "other-chat",
      spawnKind: "subagent",
    });
    expect(foreignParent.isError).toBe(true);
    expect(JSON.stringify(foreignParent.error ?? foreignParent)).toMatch(/PTY access is limited/i);
    expect(JSON.stringify(foreignParent.error ?? foreignParent)).toContain("chat-agent");

    // A plain shell is raw terminal access: another lane is refused.
    const shellElsewhere = await callTool(handler, "start_cli_session", {
      laneId: "lane-2",
      provider: "shell",
    });
    expect(shellElsewhere.isError).toBe(true);
    expect(JSON.stringify(shellElsewhere.error ?? shellElsewhere)).toMatch(/PTY access is limited/i);
  });

  it("reopens the parent card only when a CLI send actually resumes the child", async () => {
    const fixture = createRuntime();
    const notifyParentOfCliChildSpawn = vi.fn(() => true);
    (fixture.runtime.agentChatService as any).notifyParentOfCliChildSpawn = notifyParentOfCliChildSpawn;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    fixture.runtime.ptyService.sendToSession.mockResolvedValueOnce({
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 123,
      session: null,
      resumed: false,
      reusedExistingRuntime: true,
    });
    await callTool(handler, "send_to_session", { sessionId: "session-1", text: "still running" });
    expect(notifyParentOfCliChildSpawn).not.toHaveBeenCalled();

    fixture.runtime.ptyService.sendToSession.mockResolvedValueOnce({
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 123,
      session: null,
      resumed: true,
      reusedExistingRuntime: false,
    });
    await callTool(handler, "send_to_session", { sessionId: "session-1", text: "continue" });
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledTimes(1);
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledWith("session-1", { resumed: true });

    await handler({
      jsonrpc: "2.0",
      id: 9,
      method: "pty.sendToSession",
      params: { args: { sessionId: "session-1", text: "again" } },
    });
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledTimes(1);

    fixture.runtime.ptyService.sendToSession.mockResolvedValueOnce({
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 124,
      session: null,
      resumed: true,
      reusedExistingRuntime: false,
    });
    await handler({
      jsonrpc: "2.0",
      id: 10,
      method: "pty.sendToSession",
      params: { args: { sessionId: "session-1", text: "reopen" } },
    });
    expect(notifyParentOfCliChildSpawn).toHaveBeenCalledTimes(2);
    expect(notifyParentOfCliChildSpawn).toHaveBeenLastCalledWith("session-1", { resumed: true });
  });

  it("lane-filters CLI children for an agent and reads a transcript from any lane", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-agent") return { id: sessionId, laneId: "lane-1" };
      if (sessionId === "cli-foreign") {
        return { id: sessionId, laneId: "lane-2", toolType: "codex" };
      }
      if (sessionId === "cli-own") {
        return { id: sessionId, laneId: "lane-1", toolType: "codex" };
      }
      return null;
    });
    const listCliChildSessions = vi.fn((args: { laneId?: string } = {}) => [
      { sessionId: "cli-own", laneId: "lane-1" },
      { sessionId: "cli-foreign", laneId: "lane-2" },
    ].filter((row) => !args.laneId || row.laneId === args.laneId));
    (fixture.runtime.agentChatService as any).listCliChildSessions = listCliChildSessions;
    const getChatTranscript = vi.fn(async () => ({ sessionId: "cli-own", entries: [], truncated: false, totalEntries: 0 }));
    (fixture.runtime.agentChatService as any).getChatTranscript = getChatTranscript;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { role: "agent", chatSessionId: "chat-agent", callerId: "agent-1" });

    const listed = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listCliChildSessions",
      args: {},
    });
    expect(listed.isError).toBeUndefined();
    expect(listCliChildSessions).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-1" }));
    expect(listed.result).toEqual([{ sessionId: "cli-own", laneId: "lane-1" }]);

    const deniedList = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listCliChildSessions",
      args: { laneId: "lane-2" },
    });
    expect(deniedList.isError).toBe(true);

    // Reading is open: any caller reads any session, another lane's CLI too.
    const foreignRead = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "readTranscript",
      args: { sessionId: "cli-foreign" },
    });
    expect(foreignRead.isError).toBeUndefined();
    expect(getChatTranscript).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "cli-foreign" }));

    const allowedRead = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "readTranscript",
      args: { sessionId: "cli-own" },
    });
    expect(allowedRead.isError).toBeUndefined();
    expect(getChatTranscript).toHaveBeenCalled();
  });

  it("does not notify any parent for an unparented CLI session", async () => {
    const fixture = createRuntime();
    const notifyParentOfCliChildSpawn = vi.fn(() => false);
    (fixture.runtime.agentChatService as any).notifyParentOfCliChildSpawn = notifyParentOfCliChildSpawn;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledTimes(1);
    expect(notifyParentOfCliChildSpawn).not.toHaveBeenCalled();
  });

  it("starts a parented agent CLI session as a subagent told to report back, and refuses an unknown kind", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { role: "cto" });

    const legacyNone = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "parent-session-1",
      spawnKind: "none",
    });
    expect(legacyNone.isError).toBe(true);
    expect(JSON.stringify(legacyNone.error ?? legacyNone.structuredContent ?? {})).toContain("spawnKind");
    expect(fixture.runtime.ptyService.create).not.toHaveBeenCalled();

    const missingType = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      orchestrationParentSessionId: "parent-session-1",
    });
    expect(missingType?.isError).toBeUndefined();
    const created = vi.mocked(fixture.runtime.ptyService.create).mock.calls.at(-1)?.[0] as Record<string, any>;
    expect(created.spawnLineage).toEqual({ parentChatSessionId: "parent-session-1", spawnKind: "subagent" });
    expect(created.resumeMetadata).toMatchObject({ orchestrationParentSessionId: "parent-session-1", spawnKind: "subagent" });
    // A terminal has no turn end ADE can read, so the CLI itself is told to report.
    expect(JSON.stringify([created.args, created.startupCommand, created.initialInput]))
      .toContain("You are a subagent of DAEX chat parent-session-1");
  });

  it("preserves wide start_cli_session terminal dimensions", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "codex",
      title: "Codex",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      cols: 999,
      rows: 999,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        cols: 400,
        rows: 200,
        startupCommand: expect.stringContaining("codex --no-alt-screen"),
      }),
    );
    // Nothing configured: the CLI starts at full access, where a chat
    // launched the same way starts.
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall?.args).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(createCall?.args).not.toContain("workspace-write");

    // The project's CLI permission setting wins over that default.
    (fixture.runtime as any).projectConfigService = {
      get: () => ({ effective: { ai: { permissions: { cli: { mode: "edit" } } } } }),
    };
    await callTool(handler, "start_cli_session", { laneId: "lane-1", provider: "codex", model: "openai/gpt-5.5" });
    const editCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(editCall?.args).toEqual(expect.arrayContaining([
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "on-request",
    ]));
    expect(editCall?.args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("starts shell CLI sessions without reading user shell startup files", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const response = await withEnv({ SHELL: "/bin/zsh" }, async () => {
      await initialize(handler, { role: "cto" });
      return await callTool(handler, "start_cli_session", {
        laneId: "lane-1",
        provider: "shell",
      });
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(expect.objectContaining(
      process.platform === "win32"
        ? {
            laneId: "lane-1",
            title: "Shell",
            toolType: "shell",
            command: "powershell.exe",
            args: ["-NoLogo", "-NoProfile"],
          }
        : {
            laneId: "lane-1",
            title: "Shell",
            toolType: "shell",
            command: "/bin/zsh",
            args: ["-f"],
            env: { ZDOTDIR: "/var/empty" },
          },
    ));
  });

  it("starts Codex spawn_agent with current default permission flags", async () => {
    const fixture = createRuntime();
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-bin-"));
    const codexPath = createFakePathExecutable(binDir, "codex");
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const response = await withEnv({
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      SHELL: "/bin/sh",
      CODEX_EXECUTABLE: codexPath,
    }, async () => {
      await initialize(handler, { role: "cto" });
      return await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        provider: "codex",
        model: "openai/gpt-5.5",
        prompt: "Check the mobile CLI path",
      });
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls[0]?.[0] as {
      command?: string;
      args?: string[];
      startupCommand?: string;
    };
    expect(createCall.startupCommand).toContain(`--sandbox workspace-write -c ${NETWORK_FLAG_PREVIEW} --ask-for-approval on-request`);
    expect(createCall.command).toBe(codexPath);
    expect(createCall.args).toEqual(expect.arrayContaining(["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]));
    expect(response.structuredContent.startupCommand).not.toContain("--full-auto");
  });

  it("passes selected models to fresh Claude Code terminal launches", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "claude",
      title: "Claude Code",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "claude",
      permissionMode: "default",
      model: "anthropic/claude-fable-5-2",
      cols: 90,
      rows: 24,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        laneId: "lane-1",
        title: "Claude Code",
        toolType: "claude",
        startupCommand: expect.stringContaining("--model"),
      }),
    );
    const createCall = fixture.runtime.ptyService.create.mock.calls[0]?.[0] as { args?: string[]; startupCommand?: string };
    expect(createCall.args).toEqual(expect.arrayContaining(["--model", "claude-fable-5-2"]));
    expect(createCall.startupCommand).toContain("claude-fable-5-2");
    expect(response.structuredContent.model).toBe("anthropic/claude-fable-5-2");
  });

  it.each([
    ["a short name", "ade-cli", { provider: "claude", model: "opus" }, "anthropic/claude-opus-5-5"],
    ["a retired id", "ade-cli", { provider: "claude", modelId: "claude-opus-4-8" }, "anthropic/claude-opus-5"],
    ["an old Claude id Claude Code would remap", "ade-cli", { provider: "claude", model: "claude-sonnet-4-5" }, "claude-sonnet-5"],
    ["a full name", "ade-cli", { provider: "claude", model: "claude-fable-5-2" }, null],
    ["a wire id shared across providers", "ade-cli", { provider: "claude", model: "claude-opus-5-5" }, null],
    ["Cursor's own bare Claude-like id", "ade-cli", { provider: "cursor", model: "claude-4.6-sonnet-medium" }, null],
    ["a Devin pick with its harness id beside it", "ade-cto-remote", { provider: "devin", model: "opus", modelId: "devin/opus" }, null],
    ["a saved short name from the desktop app", "ade-desktop-local", { provider: "claude", model: "opus" }, null],
  ])("chat.createSession with %s from %s is refused only when it names no full model", async (_label, clientName, modelArgs, suggested) => {
    const { runtime } = createRuntime();
    const createSession = (runtime.agentChatService as any).createSession;
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "caller-1", role: "cto" }, { clientInfo: { name: clientName } });

    const response = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createSession",
      args: { laneId: "lane-1", ...modelArgs },
    });

    if (suggested) {
      // Refused as invalid input, naming the full model to use instead.
      expect(response?.error?.code).toBe(-32602);
      expect(response?.error?.message).toContain(`"${suggested}"`);
      expect(createSession).not.toHaveBeenCalled();
    } else {
      expect(response?.error).toBeUndefined();
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining(modelArgs));
    }
  });

  it("passes Claude auto permission mode to fresh Claude Code terminal launches", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "claude",
      title: "Claude Code",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "claude",
      model: "claude-fable-5-2",
      permissionMode: "auto",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls[0]?.[0] as { args?: string[]; startupCommand?: string };
    expect(createCall.args).toEqual(expect.arrayContaining(["--permission-mode", "auto"]));
    expect(createCall.startupCommand).toContain("--permission-mode auto");
    expect(response.structuredContent.permissionMode).toBe("auto");
  });

  it("embeds Claude Code initial input in the launch command", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockReturnValue({
      id: "session-1",
      laneId: "lane-1",
      ptyId: "pty-1",
      tracked: true,
      toolType: "claude",
      title: "Claude Code",
      status: "running",
      resumeCommand: null,
      resumeMetadata: null,
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "claude",
      model: "claude-fable-5-2",
      permissionMode: "default",
      initialInput: "hello?",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    if (process.platform === "win32") {
      // Windows keeps user text off the command line entirely: cmd.exe expands
      // `%VAR%`, flattens newlines, and dies outright past 8191 characters. The
      // prompt rides `initialInput` instead, which `createPtyService` — the same
      // implementation this CLI imports from the desktop — writes over the PTY
      // once the provider signals ready.
      expect(createCall?.args?.at(-1)).not.toContain("hello?");
      expect(createCall?.startupCommand ?? "").not.toContain("hello?");
      expect(createCall?.initialInput).toContain("hello?");
    } else {
      expect(createCall?.args?.at(-1)).toContain("hello?");
      expect(createCall?.startupCommand).toContain("hello?");
    }
    // Either way the prompt is delivered by the launch, never by a separate
    // post-launch write from this RPC handler.
    expect(fixture.runtime.ptyService.writeBySessionId).not.toHaveBeenCalled();
  });

  it("submits Cursor initial input after the interactive CLI is ready", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "cursor",
      model: "cursor/auto",
      initialInput: "fix failing tests",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall?.command).toBe("cursor-agent");
    expect(createCall?.args).toEqual(expect.arrayContaining(["--model", "auto"]));
    expect(createCall?.args).not.toContain(expect.stringContaining("fix failing tests"));
    expect(createCall?.startupCommand).toContain("cursor-agent");
    expect(createCall?.startupCommand).not.toContain("fix failing tests");
    expect(createCall?.startupCommand).not.toContain("create-chat");
    expect(createCall?.startupCommand).not.toContain("--resume");
    expect(createCall?.initialInput).toContain("DAEX session guidance");
    expect(createCall?.initialInput).toContain("fix failing tests");
    expect(createCall?.initialInputDelayMs).toBe(750);
    expect(fixture.runtime.ptyService.writeBySessionId).not.toHaveBeenCalled();
    expect(fixture.runtime.ptyService.dispose).not.toHaveBeenCalled();
  });

  it("preassigns Claude session ids for start_cli_session launches", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "claude",
      model: "claude-fable-5-2",
      permissionMode: "default",
    });

    expect(response?.isError).toBeUndefined();
    const createCall = fixture.runtime.ptyService.create.mock.calls.at(-1)?.[0];
    expect(createCall.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(createCall.allowNewSessionId).toBe(true);
    expect(createCall.startupCommand).toContain("--session-id");
    expect(createCall.startupCommand).toContain(createCall.sessionId);
    expect(createCall.toolType).toBe("claude");
  });

  it("sends to an existing CLI session through the durable session continuation path", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "send_to_session", {
      sessionId: "session-existing",
      text: "continue here",
      cols: 999,
      rows: 999,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.sendToSession).toHaveBeenCalledWith({
      sessionId: "session-existing",
      text: "continue here",
      cols: 400,
      rows: 200,
    });
  });

  it("exposes pty.resumeSession through the service-backed action catalog", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "list_ade_actions", { domain: "pty" });

    expect(response?.isError).toBeUndefined();
    const names = (response.actions ?? []).map((action: { name: string }) => action.name);
    expect(names).toContain("pty.resumeSession");
  });

  it("rejects invalid start_cli_session permission modes", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "codex",
      permissionMode: "surprise-me",
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
      "permissionMode must be one of default, auto, plan, edit, full-auto, or config-toml",
    );
    expect(fixture.runtime.ptyService.create).not.toHaveBeenCalled();
  });

  it("rejects unsupported start_cli_session permission/provider combinations", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "cto" });
    const response = await callTool(handler, "start_cli_session", {
      laneId: "lane-1",
      provider: "claude",
      permissionMode: "config-toml",
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain("config-toml is only supported for Codex");
    expect(fixture.runtime.ptyService.create).not.toHaveBeenCalled();
  });

  it("starts spawn_agent without writing an attached ADE server config", async () => {
    const fixture = createRuntime();
    fixture.runtime.workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-workspace-"));
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-bin-"));
    const claudePath = createFakePathExecutable(binDir, "claude");
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const response = await withEnv({
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      SHELL: "/bin/sh",
      CLAUDE_CODE_EXECUTABLE_PATH: claudePath,
    }, async () => {
      await initialize(handler, { role: "agent", runId: "run-from-identity" });
      return await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        provider: "claude",
        model: "claude-sonnet-5",
        prompt: "Implement API wiring",
        title: "Orchestrator Spawn",
        runId: "run-1",
        attemptId: "attempt-workspace-roots"
      });
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.startupCommand).toContain("claude");
    if (process.platform === "win32") {
      expect(response.structuredContent.startupCommand).not.toContain("ADE_RUN_ID=run-1");
      expect(response.structuredContent.startupCommand).not.toContain("ADE_ATTEMPT_ID=attempt-workspace-roots");
    } else {
      expect(response.structuredContent.startupCommand).toContain("ADE_RUN_ID=run-1");
      expect(response.structuredContent.startupCommand).toContain("ADE_ATTEMPT_ID=attempt-workspace-roots");
    }
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          ADE_RUN_ID: "run-1",
          ADE_ATTEMPT_ID: "attempt-workspace-roots",
          ADE_DEFAULT_ROLE: "agent",
        }),
      })
    );
    const createCall = fixture.runtime.ptyService.create.mock.calls[0]?.[0] as { command?: string };
    expect(createCall.command).toBe(claudePath);
  });

  it("does not use POSIX env assignment for Windows spawn_agent launches", async () => {
    setPlatform("win32");
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    const codexPath = "C:\\ADE\\codex.exe";
    const response = await withEnv({
      PATH: fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-empty-win-path-")),
      CODEX_EXECUTABLE: codexPath,
    }, async () => {
      await initialize(handler, { role: "agent" });
      return await callTool(handler, "spawn_agent", {
        laneId: "lane-1",
        provider: "codex",
        model: "openai/gpt-5.5",
        prompt: "Implement API wiring",
        runId: "run-1",
        attemptId: "attempt-win-fallback",
      });
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.startupCommand).not.toContain("ADE_RUN_ID=run-1");
    expect(response.structuredContent.startupCommand).not.toContain("ADE_ATTEMPT_ID=attempt-win-fallback");
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          ADE_RUN_ID: "run-1",
          ADE_ATTEMPT_ID: "attempt-win-fallback",
          ADE_DEFAULT_ROLE: "agent",
        }),
        startupCommand: response.structuredContent.startupCommand,
      })
    );
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({ command: codexPath }),
    );
  });

  it("rejects config-toml permission mode for Claude spawn_agent sessions", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "agent" });
    const response = await callTool(handler, "spawn_agent", {
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      permissionMode: "config-toml",
      prompt: "Implement API wiring",
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
      "config-toml is only supported for Codex",
    );
    expect(fixture.runtime.ptyService.create).not.toHaveBeenCalled();
  });

  it("fails closed when a requested lane does not have an available worktree", async () => {
    const fixture = createRuntime();
    fixture.runtime.workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cli-spawn-workspace-"));
    fixture.runtime.laneService.getLaneWorktreePath = vi.fn(() => null);
    fixture.runtime.laneService.getLaneBaseAndBranch = vi.fn(() => null);
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "agent" });
    const response = await callTool(handler, "spawn_agent", {
      laneId: "lane-1",
      provider: "claude",
      model: "claude-sonnet-5",
      prompt: "Implement API wiring",
      title: "Orchestrator Spawn",
      runId: "run-1",
      attemptId: "attempt-1",
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
      "does not have an available worktree",
    );
    expect(fixture.runtime.ptyService.create).not.toHaveBeenCalled();
  });










  it("materializes compact context manifests for spawn_agent to keep prompts lightweight", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "agent" });
    const response = await callTool(handler, "spawn_agent", {
      laneId: "lane-1",
      provider: "codex",
      model: "openai/gpt-5.5",
      permissionMode: "plan",
      runId: "run-123",
      stepId: "step-abc",
      attemptId: "attempt-xyz",
      prompt: "Investigate failing CI and propose a fix plan before editing.",
      context: {
        profile: "orchestrator_deterministic_v1",
        docs: [{ path: "docs/PRD.md", sha256: "abc", bytes: 1024 }],
        handoffDigest: { summarizedCount: 4, byType: { attempt_succeeded: 3, attempt_failed: 1 } }
      }
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.permissionMode).toBe("plan");
    expect(response.structuredContent.startupCommand).toContain("--sandbox");
    expect(response.structuredContent.startupCommand).toContain("read-only");
    expect(response.structuredContent.startupCommand).toContain("CLI controls DAEX state");
    const contextPath = response.structuredContent.contextRef?.path as string | null;
    expect(contextPath).toBeTruthy();
    expect(contextPath?.replace(/\\/g, "/")).toContain("/.ade/cache/orchestrator/agent-context/run-123/");
    if (!contextPath) {
      throw new Error("Expected context manifest path");
    }
    expect(fs.existsSync(contextPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(contextPath, "utf8"));
    expect(manifest.schema).toBe("ade.agent.spawnContext.v1");
    expect(manifest.runContext.runId).toBe("run-123");
  });

  it("routes run_tests for suite and ad-hoc command contracts", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });

    const suiteResult = await callTool(handler, "run_tests", {
      laneId: "lane-1",
      suiteId: "unit",
      waitForCompletion: false
    });
    expect(suiteResult?.isError).toBeUndefined();
    expect(suiteResult?.structuredContent?.run?.id).toBe("test-run-1");

    const commandResult = await callTool(handler, "run_tests", {
      laneId: "lane-1",
      command: "npm test",
      waitForCompletion: false
    });
    expect(commandResult?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        laneId: "lane-1",
        cols: 120,
        rows: 36,
        startupCommand: "npm test"
      })
    );
    expect(commandResult.structuredContent.mode).toBe("command");
  });


  // Escape (cancel) and the decline button (decline) both tell the model to
  // stop and ask, and a typed reply in place of a pick reaches it marked.
  it.each([
    { name: "a decline", result: { decision: "decline", answers: {} }, outcome: "declined", sentFlow: null, marked: false },
    { name: "a cancel", result: { decision: "cancel", answers: {} }, outcome: "cancelled", sentFlow: null, marked: false },
    { name: "a pick", result: { decision: "accept", answers: { flow: ["plan_updates"] } }, outcome: "answered", sentFlow: ["plan_updates"], marked: false },
    { name: "a typed reply", result: { decision: "accept", answers: { flow: ["eli5 please"] } }, outcome: "answered", sentFlow: ["eli5 please"], marked: true },
  ])("returns explicit ask_user semantics for $name on structured questions", async ({ result, outcome, sentFlow, marked }) => {
    await withEnv({ ADE_CHAT_SESSION_ID: "chat-session-env" }, async () => {
      const fixture = createRuntime();
      fixture.runtime.agentChatService.requestChatInput = vi.fn(async () => ({
        ...result,
        responseText: null,
      }));
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "chat-session-identity",
        role: "agent",
        chatSessionId: "chat-session-identity",
      });
      const response = await callTool(handler, "ask_user", {
        title: "Pick a flow",
        body: "Which part should we test first? 1. Question flow 2. Plan updates",
        questions: [
          {
            id: "flow",
            header: "Choose one",
            question: "Which part should we test first?",
            options: [
              { label: "Question flow", value: "question_flow" },
              { label: "Plan updates", value: "plan_updates" },
            ],
          },
        ],
      });

      expect(response?.isError).toBeUndefined();
      expect(fixture.runtime.agentChatService.requestChatInput).toHaveBeenCalledWith(expect.objectContaining({
        chatSessionId: "chat-session-env",
        questions: [
          expect.objectContaining({
            id: "flow",
            question: "Which part should we test first?",
            options: [
              expect.objectContaining({ label: "Question flow", value: "question_flow" }),
              expect.objectContaining({ label: "Plan updates", value: "plan_updates" }),
            ],
          }),
        ],
      }));
      expect(response.structuredContent.outcome).toBe(outcome);
      expect(response.structuredContent.answered).toBe(outcome === "answered");
      expect(response.structuredContent.declined).toBe(outcome === "declined");
      expect(response.structuredContent.cancelled).toBe(outcome === "cancelled");
      expect(response.structuredContent.timedOut).toBe(false);
      expect(response.structuredContent.awaitingUserResponse).toBe(false);
      expect(response.structuredContent.blocking).toBe(false);
      if (sentFlow === null) {
        expect(response.structuredContent.responseText).toBe(QUESTION_DECLINED_MODEL_MESSAGE);
        return;
      }
      expect(response.structuredContent.responseText).toBeNull();
      const flow = response.structuredContent.answers.flow as string[];
      expect(flow.slice(0, sentFlow.length)).toEqual(sentFlow);
      expect(flow.length > sentFlow.length).toBe(marked);
    });
  });

  it("uses initialized chat session identity when the server process has no ADE_CHAT_SESSION_ID", async () => {
    await withEnv({ ADE_CHAT_SESSION_ID: undefined, ADE_DEFAULT_ROLE: "agent" }, async () => {
      const fixture = createRuntime();
      fixture.runtime.agentChatService.requestChatInput = vi.fn(async () => ({
        decision: "decline",
        answers: {},
        responseText: null,
      }));
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "chat-session-identity",
        role: "agent",
        chatSessionId: "chat-session-identity",
      });
      const response = await callTool(handler, "ask_user", {
        title: "Pick a flow",
        body: "Which part should we test first?",
      });

      expect(response?.isError).toBeUndefined();
      expect(fixture.runtime.agentChatService.requestChatInput).toHaveBeenCalledWith(expect.objectContaining({
        chatSessionId: "chat-session-identity",
      }));
    });
  });

  it("returns explicit timed_out semantics for standalone ask_user when the user does not answer in time", async () => {
    await withEnv({ ADE_CHAT_SESSION_ID: "chat-session-env" }, async () => {
      const fixture = createRuntime();
      fixture.runtime.agentChatService.requestChatInput = vi.fn(() => new Promise(() => {}));
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

      await initialize(handler, {
        callerId: "chat-session-identity",
        role: "agent",
        chatSessionId: "chat-session-identity",
      });
      const response = await callTool(handler, "ask_user", {
        title: "Pick a flow",
        body: "Which part should we test first? 1. Question flow 2. Plan updates",
        waitForResolutionMs: 10,
      });

      expect(response?.isError).toBeUndefined();
      expect(response.structuredContent.outcome).toBe("timed_out");
      expect(response.structuredContent.decision).toBe("timeout");
      expect(response.structuredContent.answered).toBe(false);
      expect(response.structuredContent.timedOut).toBe(true);
      expect(response.structuredContent.awaitingUserResponse).toBe(true);
      expect(response.structuredContent.blocking).toBe(true);
      expect(response.structuredContent.responseText).toContain("timed out");
    });
  });



  it("allows mutations for any session", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "cto-1", role: "cto" });

    const response = await callTool(handler, "commit_changes", {
      laneId: "lane-1",
      message: "commit message"
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.stageAll).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.gitService.commit).toHaveBeenCalledTimes(1);
    expect(response.structuredContent.commit.sha).toBe("abc123");
  });

  it("rejects commit_changes without a message before staging anything", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "commit_changes", {
      laneId: "lane-1",
    });

    expect(response?.isError).toBe(true);
    expect(fixture.runtime.gitService.stageAll).not.toHaveBeenCalled();
    expect(fixture.runtime.gitService.commit).not.toHaveBeenCalled();
  });

  it("imports an existing branch as a lane", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const importResponse = await callTool(handler, "import_lane", {
      branchRef: "feature/untracked",
      name: "Imported lane",
      baseBranch: "main",
    });
    expect(importResponse?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.importBranch).toHaveBeenCalledWith({
      branchRef: "feature/untracked",
      name: "Imported lane",
      baseBranch: "main",
      // A client bound to no chat, run or step: the person's (`callerLaneCreator`).
      createdBy: { kind: "person" },
    });
    expect(importResponse.structuredContent.lane.id).toBe("lane-imported");
  });

  it("supports core git sync operations via ADE RPC", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const syncStatus = await callTool(handler, "git_get_sync_status", { laneId: "lane-1" });
    expect(syncStatus?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.getSyncStatus).toHaveBeenCalledWith({ laneId: "lane-1" });

    const pull = await callTool(handler, "git_pull", { laneId: "lane-1", mode: "merge" });
    expect(pull?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.pull).toHaveBeenCalledWith({ laneId: "lane-1", mode: "merge" });

    const push = await callTool(handler, "git_push", { laneId: "lane-1", force: true, setUpstream: false });
    expect(push?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.push).toHaveBeenCalledWith({ laneId: "lane-1", forceWithLease: true });

    const undo = await callTool(handler, "git_undo_last_head_change", { laneId: "lane-1" });
    expect(undo?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.undoLastHeadChange).toHaveBeenCalledWith({ laneId: "lane-1" });

    const redo = await callTool(handler, "git_redo_last_head_change", { laneId: "lane-1" });
    expect(redo?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.redoLastHeadChange).toHaveBeenCalledWith({ laneId: "lane-1" });
  });

  it("supports create/update/comment PR actions via ADE RPC", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const created = await callTool(handler, "create_pr_from_lane", {
      laneId: "lane-1",
      baseBranch: "main",
      title: "My PR",
      body: "Body text",
      draft: true,
      closeLinearIssueOnMerge: true,
    });
    expect(created?.isError).toBeUndefined();
    expect(created?.structuredContent).toMatchObject({
      githubUrl: "https://github.com/acme/ade/pull/42",
      adeUrl: "https://ade-app.dev/open?type=pr&repo=acme%2Fade&number=42",
    });
    expect(fixture.runtime.prService.createFromLane).toHaveBeenCalledWith({
      laneId: "lane-1",
      baseBranch: "main",
      title: "My PR",
      body: "Body text",
      draft: true,
      closeLinearIssueOnMerge: true,
      source: "agent",
    });

    const defaulted = await callTool(handler, "create_pr_from_lane", {
      laneId: "lane-1",
      baseBranch: "main",
    });
    expect(defaulted?.isError).toBeUndefined();
    expect(fixture.runtime.prService.createFromLane).toHaveBeenLastCalledWith({
      laneId: "lane-1",
      baseBranch: "main",
      title: "Lane 1 -> main",
      body: "",
      draft: false,
      closeLinearIssueOnMerge: true,
      source: "agent",
    });

    // Without a base, the title names the lane on the branch the lane compares against.
    (fixture.runtime.laneService.list as any).mockResolvedValueOnce([
      { id: "primary", name: "Primary", laneType: "primary", baseRef: "main", branchRef: "main", archivedAt: null },
      { id: "feature-lane", name: "Feature", laneType: "worktree", baseRef: "main", branchRef: "feature/x", archivedAt: null },
    ]);
    const baseless = await callTool(handler, "create_pr_from_lane", {
      laneId: "feature-lane",
    });
    expect(baseless?.isError).toBeUndefined();
    expect(fixture.runtime.prService.createFromLane).toHaveBeenLastCalledWith({
      laneId: "feature-lane",
      title: "Feature -> Primary",
      body: "",
      draft: false,
      closeLinearIssueOnMerge: true,
      source: "agent",
    });

    const updateTitle = await callTool(handler, "pr_update_title", { prId: "pr-1", title: "Renamed" });
    expect(updateTitle?.isError).toBeUndefined();
    expect(fixture.runtime.prService.updateTitle).toHaveBeenCalledWith({ prId: "pr-1", title: "Renamed" });

    const comment = await callTool(handler, "pr_add_comment", { prId: "pr-1", body: "Looks good" });
    expect(comment?.isError).toBeUndefined();
    expect(fixture.runtime.prService.addComment).toHaveBeenCalledWith({ prId: "pr-1", body: "Looks good" });
  });

  it("synthesizes PR browser links from repo metadata when RPC PR creation omits githubUrl", async () => {
    const fixture = createRuntime();
    fixture.runtime.prService.createFromLane = vi.fn(async () => ({
      id: "pr-new",
      laneId: "lane-1",
      repoOwner: "acme",
      repoName: "ade",
      githubPrNumber: 42,
      title: "New PR",
      status: "open",
    })) as any;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const created = await callTool(handler, "create_pr_from_lane", {
      laneId: "lane-1",
      baseBranch: "main",
      title: "My PR",
      body: "Body text",
      draft: true,
      closeLinearIssueOnMerge: true,
    });

    expect(created?.isError).toBeUndefined();
    expect(created?.structuredContent).toMatchObject({
      githubUrl: "https://github.com/acme/ade/pull/42",
      adeUrl: "https://ade-app.dev/open?type=pr&repo=acme%2Fade&number=42",
    });
  });

  it("lists ADE actions across runtime domains", async () => {
    const fixture = createRuntime();
    const resolveSmartLinkPreview = vi.fn(async ({ url }: { url: string }) => ({
      url,
      provider: "github",
      kind: "github_pr",
      label: "acme/ade#42",
      title: "Ship smart links",
    }));
    (fixture.runtime.agentChatService as any).resolveSmartLinkPreview = resolveSmartLinkPreview;
    const crossMachineActions = [
      "prepareCrossMachineHandoff",
      "validateCrossMachineSource",
      "preflightCrossMachineDestination",
      "acceptCrossMachineHandoff",
      "markCrossMachineHandoff",
    ] as const;
    for (const action of crossMachineActions) {
      (fixture.runtime.agentChatService as any)[action] = vi.fn(async (args: unknown) => ({ action, args }));
    }
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "list_ade_actions", { domain: "git" });
    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.actions.some((entry: { action: string }) => entry.action === "push")).toBe(true);
    expect(response.structuredContent.actions.some((entry: { action: string }) => entry.action === "commit")).toBe(true);
    expect(response.structuredContent.actions.some((entry: { action: string }) => entry.action === "stageFile")).toBe(true);
    expect(response.structuredContent.actions.every((entry: { name?: string; usage?: string }) => entry.name && entry.usage)).toBe(true);

    const chatActions = await callTool(handler, "list_ade_actions", { domain: "chat" });
    expect(chatActions?.isError).toBeUndefined();
    const createSession = chatActions.structuredContent.actions.find((entry: { action: string }) => entry.action === "createSession");
    expect(createSession).toMatchObject({
      input: expect.stringContaining("reasoningEffort"),
      example: expect.stringContaining("chat.createSession"),
    });
    const getSessionSummary = chatActions.structuredContent.actions.find((entry: { action: string }) => entry.action === "getSessionSummary");
    expect(getSessionSummary).toMatchObject({
      input: expect.stringContaining("scalar sessionId"),
    });
    const getTurnStatus = chatActions.structuredContent.actions.find((entry: { action: string }) => entry.action === "getTurnStatus");
    expect(getTurnStatus).toMatchObject({
      input: expect.stringContaining("scalar sessionId"),
      example: expect.stringContaining("chat.getTurnStatus"),
    });
    const smartLinkPreview = chatActions.structuredContent.actions.find(
      (entry: { action: string }) => entry.action === "resolveSmartLinkPreview",
    );
    expect(smartLinkPreview).toMatchObject({
      name: "chat.resolveSmartLinkPreview",
      input: "object { url: string }",
      example: expect.stringContaining("chat.resolveSmartLinkPreview"),
    });
    const listedChatActionNames = chatActions.structuredContent.actions.map((entry: { name: string }) => entry.name);
    expect(listedChatActionNames).toEqual(expect.arrayContaining(
      crossMachineActions.map((action) => `chat.${action}`),
    ));

    const prepared = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "prepareCrossMachineHandoff",
      args: {
        sourceSessionId: "chat-1",
        handoffId: "handoff-1",
        targetModelId: "openai/gpt-5.5",
      },
    });
    expect(prepared?.isError).toBeUndefined();
    expect(prepared.structuredContent.result).toEqual({
      action: "prepareCrossMachineHandoff",
      args: {
        sourceSessionId: "chat-1",
        handoffId: "handoff-1",
        targetModelId: "openai/gpt-5.5",
      },
    });

    const resolvedLink = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "resolveSmartLinkPreview",
      args: { url: "https://github.com/acme/ade/pull/42" },
    });
    expect(resolvedLink?.isError).toBeUndefined();
    expect(resolvedLink.structuredContent.result).toMatchObject({
      label: "acme/ade#42",
      title: "Ship smart links",
    });
    expect(resolveSmartLinkPreview).toHaveBeenCalledWith({
      url: "https://github.com/acme/ade/pull/42",
    });

    const usageActions = await callTool(handler, "list_ade_actions", { domain: "usage" });
    expect(usageActions?.isError).toBeUndefined();
    expect(usageActions.structuredContent.actions).toContainEqual(
      expect.objectContaining({ domain: "usage", action: "getAdeUsageStats", name: "usage.getAdeUsageStats" }),
    );
    expect(usageActions.structuredContent.actions).toContainEqual(
      expect.objectContaining({ domain: "usage", action: "noteQuotaDemand", name: "usage.noteQuotaDemand" }),
    );
    expect(usageActions.structuredContent.actions).not.toContainEqual(
      expect.objectContaining({ domain: "usage", action: "refreshHistory" }),
    );

    const storageActions = await callTool(handler, "list_ade_actions", { domain: "storage" });
    expect(storageActions?.isError).toBeUndefined();
    expect(storageActions.structuredContent.actions).toContainEqual(
      expect.objectContaining({ domain: "storage", action: "getSnapshot", name: "storage.getSnapshot" }),
    );
    expect(storageActions.structuredContent.actions).toContainEqual(
      expect.objectContaining({ domain: "storage", action: "cleanupPreview", name: "storage.cleanupPreview" }),
    );
    expect(storageActions.structuredContent.actions).not.toContainEqual(
      expect.objectContaining({ domain: "storage", action: "cleanup" }),
    );

    const allDomains = await callTool(handler, "list_ade_actions", { domain: "all" });
    expect(allDomains?.isError).toBeUndefined();
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "ai")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "orchestrator_core")).toBe(false);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "cto_state")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "worker_agent")).toBe(false);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "computer_use_artifacts")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "operation")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "keybindings")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "onboarding")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "automation_planner")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "github")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "usage")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "storage")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "update")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "layout")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "tiling_tree")).toBe(true);
    expect(allDomains.structuredContent.actions.some((entry: { domain: string }) => entry.domain === "graph_state")).toBe(false);
  });

  it("refuses an agent's project config save or setting write that changes a key only the user owns", async () => {
    const fixture = createRuntime();
    const local = { version: 1, automations: [], github: { prTranscriptGists: { enabled: false } } };
    const projectConfigService = {
      get: vi.fn(() => ({ shared: {}, local })),
      save: vi.fn((candidate: unknown) => candidate),
      setPrTranscriptGists: vi.fn(() => ({ shared: {}, local })),
    };
    (fixture.runtime as any).projectConfigService = projectConfigService;
    const agentHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agentHandler, { callerId: "agent-1", role: "agent" });
    const save = (handler: typeof agentHandler, candidate: unknown) =>
      callTool(handler, "run_ade_action", { domain: "project_config", action: "save", argsList: [candidate] });

    // Turning on PR chat transcripts publishes chats: refused, with the link to the setting.
    const publish = await save(agentHandler, { shared: {}, local: { ...local, github: { prTranscriptGists: { enabled: true } } } });
    expect(publish?.isError).toBe(true);
    expect(JSON.stringify(publish)).toContain("daex://settings/lanes-git.pr-chat-transcripts");
    // Save writes `local`; leaving it out would write an empty file and drop the key.
    const wipe = await save(agentHandler, { shared: {} });
    expect(wipe?.isError).toBe(true);
    expect(projectConfigService.save).not.toHaveBeenCalled();

    // The work setup is the agent's to change.
    const automations = await save(agentHandler, { shared: {}, local: { ...local, automations: [{ id: "nightly" }] } });
    expect(automations?.isError).toBeUndefined();
    expect(projectConfigService.save).toHaveBeenCalledTimes(1);

    // An agent in an orchestrator run keeps the operator role it asks for; that is still not the user.
    const runHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(runHandler, { callerId: "run-agent", role: "cto", runId: "run-1" });
    const runPublish = await save(runHandler, { shared: {}, local: { ...local, github: { prTranscriptGists: { enabled: true } } } });
    expect(runPublish?.isError).toBe(true);
    const runToggle = await callTool(runHandler, "run_ade_action", {
      domain: "project_config", action: "setPrTranscriptGists", args: { enabled: true },
    });
    expect(runToggle?.isError).toBe(true);
    expect(projectConfigService.setPrTranscriptGists).not.toHaveBeenCalled();
    expect(projectConfigService.save).toHaveBeenCalledTimes(1);

    // The user's own client may change the owner-only key.
    const userHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(userHandler, { callerId: "user-1", role: "cto" });
    const userPublish = await save(userHandler, { shared: {}, local: { ...local, github: { prTranscriptGists: { enabled: true } } } });
    expect(userPublish?.isError).toBeUndefined();
    expect(projectConfigService.save).toHaveBeenCalledTimes(2);
  });

  it("routes account settings and vault actions through the runtime stores", async () => {
    const fixture = createRuntime();
    const accountSettingsStore = {
      list: vi.fn(() => [{ scope: "all", key: "appearance.theme", value: "dark" }]),
      get: vi.fn(() => "dark"),
      set: vi.fn(() => true),
      remove: vi.fn(() => true),
      sync: vi.fn(async () => undefined),
    };
    const accountVaultStore = {
      list: vi.fn(() => [{
        scope: "all",
        kind: "provider_api_key",
        key: "openai",
        updatedAt: "2026-09-17T12:00:00.000Z",
        readable: true,
      }]),
      get: vi.fn(() => "sk-test"),
      trySet: vi.fn(() => "queued" as const),
      tryRemove: vi.fn(() => "queued" as const),
      sync: vi.fn(async () => undefined),
    };
    (fixture.runtime as any).accountSettingsStore = accountSettingsStore;
    (fixture.runtime as any).accountVaultStore = accountVaultStore;

    const agentHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agentHandler, { callerId: "agent-1", role: "agent" });
    const settingsInventory = await callTool(agentHandler, "list_ade_actions", { domain: "account_settings" });
    expect(settingsInventory.structuredContent.actions.map((entry: { name: string }) => entry.name)).toEqual(
      expect.arrayContaining([
        "account_settings.list",
        "account_settings.get",
        "account_settings.sync",
      ]),
    );
    // The user's preferences: an agent reads them but cannot change them.
    const agentActionNames = settingsInventory.structuredContent.actions.map((entry: { name: string }) => entry.name);
    expect(agentActionNames).not.toContain("account_settings.set");
    expect(agentActionNames).not.toContain("account_settings.remove");

    const settingsList = await callTool(agentHandler, "run_ade_action", {
      domain: "account_settings",
      action: "list",
      argsList: ["all"],
    });
    expect(settingsList?.isError).toBeUndefined();
    expect(settingsList.structuredContent.result).toEqual([
      { scope: "all", key: "appearance.theme", value: "dark" },
    ]);
    expect(accountSettingsStore.list).toHaveBeenCalledWith("all");

    const agentSettingsSet = await callTool(agentHandler, "run_ade_action", {
      domain: "account_settings",
      action: "set",
      argsList: ["all", "appearance.theme", "light", { expectedAccountUserId: "account-a" }],
    });
    expect(agentSettingsSet?.isError).toBe(true);
    expect(accountSettingsStore.set).not.toHaveBeenCalled();

    const userHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(userHandler, { callerId: "user-1", role: "cto" });
    const settingsSet = await callTool(userHandler, "run_ade_action", {
      domain: "account_settings",
      action: "set",
      argsList: ["all", "appearance.theme", "light", { expectedAccountUserId: "account-a" }],
    });
    expect(settingsSet?.isError).toBeUndefined();
    expect(accountSettingsStore.set).toHaveBeenCalledWith(
      "all",
      "appearance.theme",
      "light",
      { expectedAccountUserId: "account-a" },
    );

    const ctoHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(ctoHandler, { callerId: "cto-1", role: "cto" });
    const vaultInventory = await callTool(ctoHandler, "list_ade_actions", { domain: "account_vault" });
    expect(vaultInventory.structuredContent.actions.map((entry: { name: string }) => entry.name)).toEqual(
      expect.arrayContaining([
        "account_vault.list",
        "account_vault.get",
        "account_vault.set",
        "account_vault.remove",
        "account_vault.sync",
      ]),
    );
    const vaultSet = await callTool(ctoHandler, "run_ade_action", {
      domain: "account_vault",
      action: "set",
      argsList: ["all", "provider_api_key", "openai", "sk-test", { expectedAccountUserId: "account-a" }],
    });
    expect(vaultSet?.isError).toBeUndefined();
    expect(vaultSet.structuredContent.result).toBe(true);
    expect(accountVaultStore.trySet).toHaveBeenCalledWith(
      "all",
      "provider_api_key",
      "openai",
      "sk-test",
      { expectedAccountUserId: "account-a" },
    );
  });

  it("exposes account-wide Attention actions only to CTO callers with discoverable contracts", async () => {
    const fixture = createRuntime();
    let accountOwnerId = "account-a";
    const getAttentionSnapshot = vi.fn(async (since: number, streamId: string | null) => ({
      contractVersion: 1,
      streamId: streamId ?? "account-stream",
      revision: since + 1,
      generatedAt: "2026-07-28T12:00:00.000Z",
      machines: [],
      items: [],
      tombstones: [],
    }));
    const acknowledgeAttention = vi.fn(async () => undefined);
    const reportAttentionPresence = vi.fn(async () => undefined);
    const getAttentionPreferences = vi.fn(async () => ({}));
    const putAttentionPreferences = vi.fn(async () => undefined);
    (fixture.runtime as any).accountAuthService = {
      getStatus: vi.fn(() => ({
        signedIn: true,
        userId: accountOwnerId,
        email: null,
        name: null,
        expiresAt: null,
      })),
    };
    (fixture.runtime as any).pushPublisherService = {
      getAttentionSnapshot,
      acknowledgeAttention,
      reportAttentionPresence,
      getAttentionPreferences,
      putAttentionPreferences,
    };

    const agentHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agentHandler, { callerId: "agent-1", role: "agent" });
    const hidden = await callTool(agentHandler, "list_ade_actions", { domain: "attention" });
    expect(hidden?.isError).toBeUndefined();
    // An agent may send a push it wrote (`ade notify`); the account-wide
    // stream, acknowledgements and preferences stay CTO-only.
    expect(hidden.structuredContent.actions.map((entry: { name: string }) => entry.name))
      .toEqual(["attention.sendNotification"]);

    const ctoHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(ctoHandler, { callerId: "cto-1", role: "cto" });
    const inventory = await callTool(ctoHandler, "list_ade_actions", { domain: "attention" });
    expect(inventory?.isError).toBeUndefined();
    expect(inventory.structuredContent.actions.map((entry: { name: string }) => entry.name)).toEqual(
      expect.arrayContaining([
        "attention.getSnapshot",
        "attention.acknowledge",
        "attention.reportPresence",
        "attention.getPreferences",
        "attention.putPreferences",
      ]),
    );
    expect(inventory.structuredContent.actions.map((entry: { name: string }) => entry.name))
      .not.toContain("attention.getMachineSnapshot");
    const getSnapshotAction = inventory.structuredContent.actions.find(
      (entry: { name: string }) => entry.name === "attention.getSnapshot",
    );
    expect(getSnapshotAction).toMatchObject({
      description: expect.stringContaining("account-wide Activity stream"),
      input: expect.stringContaining("streamId"),
      example: expect.stringContaining("attention.getSnapshot"),
    });

    const snapshot = await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "getSnapshot",
      args: { since: 7, streamId: "account-stream" },
    });
    expect(snapshot?.isError).toBeUndefined();
    expect(snapshot.structuredContent.result).toMatchObject({
      streamId: "account-stream",
      revision: 8,
    });
    expect(getAttentionSnapshot).toHaveBeenCalledWith(7, "account-stream");

    await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "acknowledge",
      args: {
        itemIds: ["attention-item-1"],
        seenAt: "2026-07-28T12:01:00.000Z",
      },
    });
    expect(acknowledgeAttention).toHaveBeenCalledWith({
      itemIds: ["attention-item-1"],
      seenAt: "2026-07-28T12:01:00.000Z",
    });

    await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "reportPresence",
      args: {
        deviceId: "mac-1",
        deviceName: "MacBook Pro",
        platform: "macOS",
        appForeground: true,
        ambientSurfaceVisible: true,
        visibleItemIds: [],
        observedAt: "2026-07-28T12:01:00.000Z",
      },
    });
    expect(reportAttentionPresence).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: "mac-1",
      appForeground: true,
    }));

    await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "getPreferences",
      args: { accountOwnerId: "account-a" },
    });
    await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "putPreferences",
      args: {
        accountOwnerId: "account-a",
        preferences: { account: { hideDetails: true } },
      },
    });
    expect(getAttentionPreferences).toHaveBeenCalledWith("account-a");
    expect(putAttentionPreferences).toHaveBeenCalledWith(
      "account-a",
      { account: { hideDetails: true } },
    );

    accountOwnerId = "account-b";
    const stalePreferenceWrite = await callTool(ctoHandler, "run_ade_action", {
      domain: "attention",
      action: "putPreferences",
      args: {
        accountOwnerId: "account-a",
        preferences: { account: { hideDetails: false } },
      },
    });
    expect(stalePreferenceWrite.isError).toBe(true);
    expect(stalePreferenceWrite.error?.message).toContain("account changed");
    expect(putAttentionPreferences).toHaveBeenCalledTimes(1);
  });

  it("invokes ADE actions dynamically and returns status hints", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "ade-cli:123", role: "agent" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "git",
      action: "push",
      args: { laneId: "lane-1", force: true, setUpstream: false },
    });
    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.push).toHaveBeenCalledWith({ laneId: "lane-1", force: true, setUpstream: false });
    expect(response.structuredContent.domain).toBe("git");
    expect(response.structuredContent.action).toBe("push");

    const variadic = await callTool(handler, "run_ade_action", {
      domain: "operation",
      action: "list",
      argsList: [{ limit: 10 }],
    });
    expect(variadic?.isError).toBeUndefined();
    expect(fixture.runtime.operationService.list).toHaveBeenCalledWith({ limit: 10 });

    const keybindings = await callTool(handler, "run_ade_action", {
      domain: "keybindings",
      action: "get",
      args: {},
    });
    expect(keybindings?.isError).toBeUndefined();
    expect(fixture.runtime.keybindingsService.get).toHaveBeenCalled();

    (fixture.runtime.agentChatService as any).getAvailableModels = vi.fn(async ({ provider }: { provider?: string }) => [
      { id: provider ?? "all" },
    ]);
    const availableModels = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getAvailableModels",
      args: {},
    });
    expect(availableModels?.isError).toBeUndefined();
    expect((fixture.runtime.agentChatService as any).getAvailableModels).toHaveBeenCalledWith({});

    const chatSummary = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getSessionSummary",
      args: { sessionId: " chat-1 " },
    });
    expect(chatSummary?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getSessionSummary).toHaveBeenCalledWith("chat-1");

    const scheduledWork = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
      args: { sessionId: " chat-1 ", includeTerminal: true },
    });
    expect(scheduledWork?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.listScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      includeTerminal: true,
    });
    expect(scheduledWork.structuredContent.result).toEqual([
      expect.objectContaining({ id: "cron-1", sessionId: "chat-1", status: "cancelled" }),
    ]);

    const allScheduledWork = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
    });
    expect(allScheduledWork?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.listScheduledWork).toHaveBeenCalledWith({});

    const scheduledWorkState = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getScheduledWorkState",
      args: { sessionId: " chat-1 " },
    });
    expect(scheduledWorkState?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getScheduledWorkState).toHaveBeenCalledWith({
      sessionId: "chat-1",
    });

    const cancelledWork = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "cancelScheduledWork",
      args: { sessionId: " chat-1 ", scheduleId: " cron-1 " },
    });
    expect(cancelledWork?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.cancelScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      scheduleId: "cron-1",
    });

    const aiStatus = await callTool(handler, "run_ade_action", {
      domain: "ai",
      action: "getStatus",
      args: { refreshOpenCodeInventory: true },
    });
    expect(aiStatus?.isError).toBeUndefined();
    expect(fixture.runtime.aiIntegrationService.getStatus).toHaveBeenCalledWith({
      force: false,
      refreshOpenCodeInventory: true,
    });
    expect(aiStatus.structuredContent.result.availableModelIds).toContain("openai/gpt-5.5");

    const layoutSet = await callTool(handler, "run_ade_action", {
      domain: "layout",
      action: "set",
      args: { layoutId: "main", layout: { left: 120, right: -5, ignored: "wide" } },
    });
    expect(layoutSet?.isError).toBeUndefined();
    expect(fixture.runtime.db.setJson).toHaveBeenCalledWith("dock_layout:main", { left: 100, right: 0 });

    const layoutGet = await callTool(handler, "run_ade_action", {
      domain: "layout",
      action: "get",
      args: { layoutId: "main" },
    });
    expect(layoutGet?.isError).toBeUndefined();
    expect(layoutGet.structuredContent.result).toEqual({ left: 100, right: 0 });

    const delta = await callTool(handler, "run_ade_action", {
      domain: "session",
      action: "getDelta",
      args: { sessionId: "session-1" },
    });
    expect(delta?.isError).toBeUndefined();
    expect(fixture.runtime.sessionDeltaService.getSessionDelta).toHaveBeenCalledWith("session-1");
    expect(delta.structuredContent.result).toEqual({ sessionId: "session-1", filesChanged: 2 });

    const preview = await callTool(handler, "run_ade_action", {
      domain: "computer_use_artifacts",
      action: "readArtifactPreview",
      args: { uri: ".ade/artifacts/proof.png" },
    });
    expect(preview?.isError).toBeUndefined();
    expect(fixture.runtime.computerUseArtifactBrokerService.readArtifactPreview).toHaveBeenCalledWith({
      uri: ".ade/artifacts/proof.png",
    });
    expect(preview.structuredContent.result).toBe("data:image/png;base64,AAAA");

    const usageStats = await callTool(handler, "run_ade_action", {
      domain: "usage",
      action: "getAdeUsageStats",
      args: { preset: "7d" },
    });
    expect(usageStats?.isError).toBeUndefined();
    expect(fixture.runtime.usageTrackingService.getAdeUsageStats).toHaveBeenCalledWith({ preset: "7d" });
    expect(usageStats.structuredContent.result).toMatchObject({ preset: "7d", daily: [] });

    const quotaDemand = await callTool(handler, "run_ade_action", {
      domain: "usage",
      action: "noteQuotaDemand",
      args: {},
    });
    expect(quotaDemand?.isError).toBeUndefined();
    expect(fixture.runtime.usageTrackingService.noteQuotaDemand).toHaveBeenCalledWith(undefined);
    expect(quotaDemand.structuredContent.result).toEqual({ available: true, entries: [] });

    const storageSnapshot = await callTool(handler, "run_ade_action", {
      domain: "storage",
      action: "getSnapshot",
      args: { forceRefresh: true },
    });
    expect(storageSnapshot?.isError).toBeUndefined();
    expect(fixture.runtime.storageInsightsService.getSnapshot).toHaveBeenCalledWith({ forceRefresh: true });
    expect(storageSnapshot.structuredContent.result).toMatchObject({ categories: [] });

  });

  it("records normalized terminal-client actions without recording terminal keystrokes", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(
      handler,
      { callerId: "ade-cli:test", role: "cto" },
      { clientName: "ade-cli" },
    );

    await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "delete",
      args: { laneId: "lane-1" },
    });
    await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "write",
      args: { terminalId: "session-1", data: "y\n" },
    });
    await callTool(handler, "run_ade_action", {
      domain: "analytics",
      action: "capture",
      args: {
        event: "ade_screen_viewed",
        surface: "mobile",
        projectId: "/private/forged-project",
        properties: { screen: "details_help" },
      },
    });
    await callTool(handler, "run_ade_action", {
      domain: "analytics",
      action: "flush",
    });

    const usageEventCalls = (fixture.runtime.db.run as ReturnType<typeof vi.fn>).mock.calls.filter(
      (call: unknown[]) => typeof call[0] === "string" && call[0].includes("insert into usage_events"),
    );
    expect(usageEventCalls).toHaveLength(1);
    expect(usageEventCalls[0]?.[1]).toEqual(expect.arrayContaining(["cli", "lanes.delete", "lane"]));
    expect(fixture.runtime.ptyService.writeTerminal).toHaveBeenCalledWith({
      terminalId: "session-1",
      data: "y\n",
    });
    expect(fixture.runtime.productAnalyticsService.capture).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.productAnalyticsService.capture).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "cli", projectId: "project-1" }),
    );
    expect(fixture.runtime.productAnalyticsService.flush).toHaveBeenCalledTimes(1);
  });

  it("keeps account status open to agents without exposing account identity", async () => {
    const fixture = createRuntime();
    (fixture.runtime as any).accountAuthService = {
      getStatus: vi.fn(() => ({
        signedIn: true,
        userId: "user_123",
        email: "person@example.com",
        name: "Person",
        expiresAt: "2026-07-15T10:00:00.000Z",
        source: "env-token",
      })),
    };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const inventory = await callTool(handler, "list_ade_actions", { domain: "account" });
    expect(inventory?.isError).toBeUndefined();
    expect(inventory.structuredContent.actions).toContainEqual(
      expect.objectContaining({ name: "account.status" }),
    );

    const status = await callTool(handler, "run_ade_action", {
      domain: "account",
      action: "status",
    });
    expect(status?.isError).toBeUndefined();
    expect(status.structuredContent.result).toEqual({
      signedIn: true,
      userId: null,
      email: null,
      name: null,
      expiresAt: "2026-07-15T10:00:00.000Z",
      source: "env-token",
    });
    expect(fixture.runtime.productAnalyticsService.identifyAccount).toHaveBeenCalledWith("user_123");
  });

  it("rejects product analytics capture from agent-run identities", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, {
      callerId: "worker-1",
      role: "agent",
      runId: "run-1",
      stepId: "step-1",
      attemptId: "attempt-1",
    });

    const inventory = await callTool(handler, "list_ade_actions", { domain: "analytics" });
    expect(inventory?.isError).toBeUndefined();
    expect(inventory.structuredContent.actions).toContainEqual(
      expect.objectContaining({ name: "analytics.getStatus" }),
    );
    expect(inventory.structuredContent.actions).not.toContainEqual(
      expect.objectContaining({ name: "analytics.capture" }),
    );

    const result = await callTool(handler, "run_ade_action", {
      domain: "analytics",
      action: "capture",
      args: {
        event: "ade_daily_usage_summary",
        surface: "api",
        properties: { summary_kind: "overall", interaction_count: 999_999 },
      },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.error ?? result.structuredContent ?? {})).toContain(
      "reserved for authenticated DAEX user clients",
    );
    expect(fixture.runtime.productAnalyticsService.capture).not.toHaveBeenCalled();
  });

  it("routes Linear attach/detach/list and the issue write-bridge through run_ade_action", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    // Session-scoped attach: issues array keyed by chatSessionId.
    const attach = await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "attachLinearIssueToSession",
      args: { chatSessionId: "session-9", issues: [{ id: "issue-1", identifier: "ENG-431" }] },
    });
    expect(attach?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.attachLinearIssueToSession).toHaveBeenCalledWith({
      chatSessionId: "session-9",
      issues: [{ id: "issue-1", identifier: "ENG-431" }],
    });

    // Detach: chatSessionId + optional issueId.
    const detach = await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "detachLinearIssueFromSession",
      args: { chatSessionId: "session-9", issueId: "ENG-431" },
    });
    expect(detach?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.detachLinearIssueFromSession).toHaveBeenCalledWith({
      chatSessionId: "session-9",
      issueId: "ENG-431",
    });

    // List: object arg.
    const list = await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "listLinearIssuesForSession",
      args: { chatSessionId: "session-9" },
    });
    expect(list?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.listLinearIssuesForSession).toHaveBeenCalledWith({
      chatSessionId: "session-9",
    });
    expect(list.structuredContent.result).toHaveLength(1);

    // Lane-scoped unlink (issueId omitted = remove all non-primary links).
    const unlink = await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "unlinkLinearIssues",
      args: { laneId: "lane-1" },
    });
    expect(unlink?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.unlinkLinearIssues).toHaveBeenCalledWith({ laneId: "lane-1" });

    // Write-bridge: createComment + updateIssueState (positional).
    const comment = await callTool(handler, "run_ade_action", {
      domain: "linear_issue_tracker",
      action: "createComment",
      argsList: ["ENG-431", "All green"],
    });
    expect(comment?.isError).toBeUndefined();
    expect(fixture.runtime.linearIssueTracker.createComment).toHaveBeenCalledWith("ENG-431", "All green");

    const setState = await callTool(handler, "run_ade_action", {
      domain: "linear_issue_tracker",
      action: "updateIssueState",
      argsList: ["ENG-431", "state-done"],
    });
    expect(setState?.isError).toBeUndefined();
    expect(fixture.runtime.linearIssueTracker.updateIssueState).toHaveBeenCalledWith("ENG-431", "state-done");

    const graphql = await callTool(handler, "run_ade_action", {
      domain: "linear_issue_tracker",
      action: "graphql",
      args: { query: "query Viewer { viewer { id } }", variables: { first: 1 } },
    });
    expect(graphql?.isError).toBeUndefined();
    expect(fixture.runtime.linearIssueTracker.runGraphQL).toHaveBeenCalledWith({
      query: "query Viewer { viewer { id } }",
      variables: { first: 1 },
    });
    expect(graphql.structuredContent.result).toMatchObject({ viewer: { id: "user-1" } });
  });

  it("strips terminal.write fromUser for agents but keeps it for a user client", async () => {
    const ownTerminal = { id: "terminal-1", laneId: "lane-1", ptyId: "pty-1", chatSessionId: "chat-1" };

    const agentFixture = createRuntime();
    agentFixture.runtime.sessionService.get.mockImplementation((sessionId: string) =>
      sessionId === "terminal-1" ? ownTerminal : null,
    );
    const agentHandler = createAdeRpcRequestHandler({ runtime: agentFixture.runtime, serverVersion: "test" });
    await initialize(agentHandler, { callerId: "agent-1", role: "agent", chatSessionId: "chat-1" });
    await callTool(agentHandler, "run_ade_action", {
      domain: "terminal",
      action: "write",
      args: { terminalId: "terminal-1", data: "y\n", fromUser: true },
    });
    // An agent may not claim a shell as the person's: the flag is dropped.
    expect(agentFixture.runtime.ptyService.writeTerminal).toHaveBeenCalledWith({
      terminalId: "terminal-1",
      data: "y\n",
    });

    const userFixture = createRuntime();
    userFixture.runtime.sessionService.get.mockImplementation((sessionId: string) =>
      sessionId === "terminal-1" ? ownTerminal : null,
    );
    const userHandler = createAdeRpcRequestHandler({ runtime: userFixture.runtime, serverVersion: "test" });
    await initialize(userHandler, { callerId: "ade-cli:test", role: "cto" }, { clientName: "ade-cli" });
    await callTool(userHandler, "run_ade_action", {
      domain: "terminal",
      action: "write",
      args: { terminalId: "terminal-1", data: "y\n", fromUser: true },
    });
    // The user's own client may claim the shell, so the flag survives dispatch.
    expect(userFixture.runtime.ptyService.writeTerminal).toHaveBeenCalledWith({
      terminalId: "terminal-1",
      data: "y\n",
      fromUser: true,
    });
  });

  it("strips a user's pending comments from an agent's chat sends and denies the comment actions", async () => {
    // An agent runs at cto role here, so the cto-only action rule cannot be
    // what denies it: the thread-comment gate has to.
    const agentFixture = createRuntime();
    const agentHandler = createAdeRpcRequestHandler({ runtime: agentFixture.runtime, serverVersion: "test" });
    await initialize(agentHandler, { callerId: "agent-1", role: "cto", chatSessionId: "chat-1" });

    // A stamp naming the person's desktop would steer where "show this"
    // requests open; an agent may not claim to be that desktop.
    const desktopStamp = { clientId: "macbook-desktop", local: false };
    for (const action of ["sendMessage", "steer", "messageSession"] as const) {
      await callTool(agentHandler, "run_ade_action", {
        domain: "chat",
        action,
        args: { sessionId: "chat-1", text: "hello", includeThreadComments: true, inputOrigin: desktopStamp },
      });
    }
    expect(getSessionInputOrigin("chat-1")).toBeNull();
    // An ordinary agent's send is rebuilt by the chat scoping; the stamp must
    // not survive that either.
    const plainFixture = createRuntime();
    const plainHandler = createAdeRpcRequestHandler({ runtime: plainFixture.runtime, serverVersion: "test" });
    await initialize(plainHandler, { callerId: "agent-2", role: "agent", chatSessionId: "chat-1" });
    await callTool(plainHandler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-1", text: "hello", inputOrigin: desktopStamp },
    });
    expect(plainFixture.runtime.agentChatService.sendMessage).toHaveBeenCalled();
    expect(getSessionInputOrigin("chat-1")).toBeNull();
    expect(agentFixture.runtime.agentChatService.sendMessage).toHaveBeenCalledWith(
      expect.not.objectContaining({ includeThreadComments: true }),
    );
    expect(agentFixture.runtime.agentChatService.steer).toHaveBeenCalledWith(
      expect.not.objectContaining({ includeThreadComments: true }),
    );
    expect(agentFixture.runtime.agentChatService.messageSession).toHaveBeenCalledWith(
      expect.not.objectContaining({ includeThreadComments: true }),
    );

    for (const action of ["listThreadComments", "createThreadComment", "updateThreadComment", "deleteThreadComment"]) {
      const denied = await callTool(agentHandler, "run_ade_action", {
        domain: "chat",
        action,
        args: { sessionId: "chat-1" },
      });
      expect(denied.isError).toBe(true);
    }

    // A user's desktop client keeps the flag: the comments are the person's to send.
    const userFixture = createRuntime();
    const userHandler = createAdeRpcRequestHandler({ runtime: userFixture.runtime, serverVersion: "test" });
    await initialize(userHandler, { callerId: "ade-desktop:test", role: "cto" }, { clientName: "ade-desktop" });
    await callTool(userHandler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-1", text: "hello", includeThreadComments: true, inputOrigin: desktopStamp },
    });
    expect(userFixture.runtime.agentChatService.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ includeThreadComments: true }),
    );
    expect(getSessionInputOrigin("chat-1")).toEqual(desktopStamp);
  });

  it.each([
    // [caller, initialize identity, initialize params, believed]
    ["a chat-bound agent", { callerId: "agent-1", role: "agent", chatSessionId: "chat-2" }, {}, false],
    ["an agent at CTO role", { callerId: "agent-1", role: "cto", chatSessionId: "chat-2" }, {}, false],
    ["a plain ade shell", { callerId: "ade-cli:test", role: "cto" }, { clientName: "ade-cli" }, false],
    ["the person's desktop", { callerId: "ade-desktop:test", role: "cto" }, { clientName: "ade-desktop-local" }, true],
  ] as const)("believes sentByUser on a chat send or steer, and a card answer as the person's, only from the desktop (%s)", async (_caller, identity, params, believed) => {
    // Claude reads a message without `sentByUser` as not the person's words
    // (auto mode). An agent asserting it would speak for the person.
    const fixture = createRuntime();
    const respondToInput = vi.fn(async () => undefined);
    Object.assign(fixture.runtime.agentChatService, { respondToInput, isUserOnlyPendingInput: vi.fn(() => false) });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, identity, params);
    for (const action of ["sendMessage", "steer", "messageSession"] as const) {
      await callTool(handler, "run_ade_action", {
        domain: "chat",
        action,
        args: { sessionId: "chat-2", text: "do it", sentByUser: true },
      });
      const service = fixture.runtime.agentChatService[action];
      expect(service).toHaveBeenCalledWith(believed
        ? expect.objectContaining({ sentByUser: true })
        : expect.not.objectContaining({ sentByUser: true }));
    }
    // Copilot records a card answer as the person's unless it is marked
    // unattributed; a caller cannot clear the mark itself.
    await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "respondToInput",
      args: { sessionId: "chat-2", itemId: "card-1", decision: "accept", unattributed: false },
    });
    expect(respondToInput).toHaveBeenCalledWith(believed
      ? expect.not.objectContaining({ unattributed: expect.anything() })
      : expect.objectContaining({ unattributed: true }));
  });

  it("stamps who started a cross-machine move from the caller's identity, never its arguments", async () => {
    // [caller identity, initialize params, the stamp the brain must see]
    const callers: Array<[string, Record<string, unknown>, Record<string, unknown>, "user" | "agent"]> = [
      ["the person's desktop", { callerId: "ade-desktop:test", role: "cto" }, { clientName: "ade-desktop" }, "user"],
      ["a chat-bound agent", { callerId: "agent-1", role: "agent", chatSessionId: "chat-1" }, {}, "agent"],
      // A run agent that only inherited the CTO role is not the CTO thread.
      ["an agent with an inherited CTO role", { callerId: "ade-cli", role: "cto", runId: "run-1" }, {}, "agent"],
    ];
    for (const [label, identity, params, expected] of callers) {
      const fixture = createRuntime();
      const startCrossMachineHandoff = vi.fn(async (args: Record<string, unknown>) => ({
        handoffId: "handoff-1",
        state: "sending",
        requestedBy: args.requestedBy,
      }));
      (fixture.runtime.agentChatService as any).startCrossMachineHandoff = startCrossMachineHandoff;
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, identity, params);
      const result = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "startCrossMachineHandoff",
        // Each caller claims the opposite of what it is; the claim is ignored.
        args: {
          sourceSessionId: "chat-1",
          machine: "Mac mini",
          targetModelId: "openai/gpt-5.5",
          requestedBy: expected === "user" ? "agent" : "user",
        },
      });
      expect(result?.isError, label).toBeUndefined();
      expect(startCrossMachineHandoff, label).toHaveBeenCalledTimes(1);
      const callerChatId = typeof identity.chatSessionId === "string"
        ? identity.chatSessionId
        : typeof params.chatSessionId === "string"
          ? params.chatSessionId
          : null;
      expect(startCrossMachineHandoff.mock.calls[0]![0], label).toMatchObject({
        sourceSessionId: "chat-1",
        machine: "Mac mini",
        requestedBy: expected,
        ...(expected === "agent" ? {
          requestedFor: callerChatId ? "self" : "other",
          requestedBySessionId: callerChatId,
          requestedByTitle: callerChatId
            ? `Agent chat ${callerChatId}`
            : identity.runId
              ? `Agent run ${identity.runId}`
              : `Agent process ${identity.callerId}`,
        } : {}),
      });
    }

    // A chat-bound agent may move a descendant, then may ask the person to
    // move an unrelated chat. The host stamps both relationships from lineage.
    const fixture = createRuntime();
    const startCrossMachineHandoff = vi.fn(async (_args: Record<string, unknown>) => ({ handoffId: "handoff-2", state: "sending" }));
    (fixture.runtime.agentChatService as any).startCrossMachineHandoff = startCrossMachineHandoff;
    (fixture.runtime.agentChatService as any).getChatParentSessionId = vi.fn((sessionId: string) => ({
      "chat-2": "middle",
      middle: "chat-1",
    } as Record<string, string>)[sessionId] ?? null);
    (fixture.runtime.sessionService.get as any).mockImplementation((sessionId: string) => {
      // The session rows intentionally have no chat ancestry. Only the chat
      // service owns this lineage; tracked CLI rows are the fallback case.
      if (sessionId === "chat-1") return { id: "chat-1", title: "Parent chat" };
      if (sessionId === "chat-2") return { id: "chat-2" };
      if (sessionId === "middle") return { id: "middle" };
      if (sessionId === "chat-3") return { id: "chat-3", title: "Other chat" };
      return null;
    });
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent", chatSessionId: "chat-1" });
    for (const [sourceSessionId, requestedFor] of [["chat-2", "descendant"], ["chat-3", "other"]] as const) {
      const result = await callTool(handler, "run_ade_action", {
        domain: "chat",
        action: "startCrossMachineHandoff",
        args: {
          sourceSessionId,
          machine: "Mac mini",
          targetModelId: "openai/gpt-5.5",
          requestedFor: "self",
          requestedBySessionId: "spoofed",
          batchMove: { batchId: "forged-batch" },
          parentLink: { parentSessionId: "forged-parent" },
          approvedByPerson: true,
          handoffId: "forged-handoff",
        },
      });
      expect(result?.isError).toBeUndefined();
      const forwarded = startCrossMachineHandoff.mock.calls.at(-1)?.[0];
      expect(forwarded).toMatchObject({
        sourceSessionId,
        requestedFor,
        requestedBySessionId: "chat-1",
        requestedByTitle: "Parent chat",
      });
      for (const field of ["batchMove", "parentLink", "approvedByPerson", "handoffId"]) {
        expect(forwarded).not.toHaveProperty(field);
      }
    }
  });

  it("scopes PTY and terminal writes to the caller's lane or chat, and lets it read any terminal", async () => {
    const fixture = createRuntime();
    const clearAsk = vi.fn((sessionId: string) => ({ cleared: sessionId === "chat-2" }));
    (fixture.runtime.agentChatService as any).clearAsk = clearAsk;
    const getChatEventHistory = vi.fn(async (sessionId: string) => ({
      sessionId,
      events: [],
      sessionFound: true,
    }));
    const getChatEventHistoryPage = vi.fn(async (
      sessionId: string,
      options: { beforeOffset: number },
    ) => ({
      sessionId,
      events: [],
      startOffset: options.beforeOffset,
      hasMore: options.beforeOffset > 0,
      sessionFound: true,
    }));
    (fixture.runtime.agentChatService as any).getChatEventHistory = getChatEventHistory;
    (fixture.runtime.agentChatService as any).getChatEventHistoryPage = getChatEventHistoryPage;
    const ownChat = { id: "chat-1", laneId: "lane-1", chatSessionId: "chat-1" };
    // A chat's parent lives in the chat service, not on its session row (rows
    // carry it only for tracked agent CLIs).
    (fixture.runtime.agentChatService as any).getChatParentSessionId = vi.fn((sessionId: string) =>
      sessionId === "chat-2" || sessionId === "chat-4" ? "chat-1" : null);
    const blankChildChat = {
      id: "chat-2",
      laneId: "lane-1",
      chatSessionId: "chat-2",
      spawnKind: "peer",
    };
    const unrelatedChat = {
      id: "chat-3",
      laneId: "lane-1",
      chatSessionId: "chat-3",
    };
    const nonblankChildChat = {
      id: "chat-4",
      laneId: "lane-1",
      chatSessionId: "chat-4",
      spawnKind: "peer",
    };
    const ownTerminal = { id: "terminal-1", laneId: "lane-1", ptyId: "pty-1", chatSessionId: "chat-1" };
    const otherTerminal = { id: "terminal-2", laneId: "lane-2", ptyId: "pty-2", chatSessionId: "chat-2" };
    fixture.runtime.agentChatService.getChatTranscript.mockImplementation(
      async ({ sessionId }: { sessionId: string }) => ({
        sessionId,
        entries: sessionId === "chat-2"
          ? []
          : [{ role: "assistant", text: "hello", timestamp: "2026-03-17T19:00:00.000Z" }],
        truncated: false,
        totalEntries: sessionId === "chat-2" ? 0 : 1,
      }),
    );
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-1") return ownChat;
      if (sessionId === "chat-2") return blankChildChat;
      if (sessionId === "chat-3") return unrelatedChat;
      if (sessionId === "chat-4") return nonblankChildChat;
      if (sessionId === "terminal-1") return ownTerminal;
      if (sessionId === "terminal-2") return otherTerminal;
      return null;
    });
    fixture.runtime.ptyService.list.mockReturnValue([ownTerminal, otherTerminal]);
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, {
      callerId: "agent-1",
      role: "agent",
      chatSessionId: "chat-1",
    });

    const clearDescendantAsk = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "clearAsk",
      args: { sessionId: "chat-2" },
    });
    expect(clearDescendantAsk?.isError).toBeUndefined();
    expect(clearAsk).toHaveBeenCalledTimes(1);
    expect(clearAsk).toHaveBeenCalledWith("chat-2");
    const denyUnrelatedAsk = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "clearAsk",
      args: { sessionId: "chat-3" },
    });
    expect(denyUnrelatedAsk?.isError).toBe(true);
    expect(clearAsk).toHaveBeenCalledTimes(1);

    const listed = await callTool(handler, "run_ade_action", {
      domain: "pty",
      action: "list",
      args: {},
    });
    expect(listed?.isError).toBeUndefined();
    expect(listed.structuredContent.result).toEqual([ownTerminal]);

    const deniedPtyWrite = await callTool(handler, "run_ade_action", {
      domain: "pty",
      action: "write",
      args: { ptyId: "pty-2", data: "stop\n" },
    });
    expect(deniedPtyWrite.isError).toBe(true);
    expect(fixture.runtime.ptyService.write).not.toHaveBeenCalled();

    const deniedTerminalWrite = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "write",
      args: { chatSessionId: "chat-2", data: "stop\n" },
    });
    expect(deniedTerminalWrite.isError).toBe(true);
    expect(fixture.runtime.ptyService.writeTerminal).not.toHaveBeenCalled();

    const ownTerminalWrite = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "write",
      args: { data: "continue\n" },
    });
    expect(ownTerminalWrite?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.writeTerminal).toHaveBeenCalledWith({
      data: "continue\n",
      chatSessionId: "chat-1",
    });

    // Reading is open: any terminal, another lane's included.
    const foreignTerminalRead = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "read",
      args: { terminalId: "terminal-2" },
    });
    expect(foreignTerminalRead?.isError).toBeUndefined();
    expect(fixture.runtime.ptyService.readTerminal).toHaveBeenCalledWith(expect.objectContaining({ terminalId: "terminal-2" }));
    // An agent's preview carries the screen as text, not the desktop's styled cell grid.
    const cell = { text: "x", fg: null, bg: null, fgMode: "default", bgMode: "default" };
    const gridPreview = () => ({
      terminalId: "terminal-2",
      source: "snapshot",
      snapshot: {
        cols: 3, rows: 3, serialized: "$ ok", screenSerialized: "$ ok",
        visibleRows: [{ text: "$ ok  ", cells: [cell, cell, cell] }, { text: "", cells: [cell] }, { text: "   ", cells: [cell] }],
      },
    });
    (fixture.runtime.ptyService.previewTerminal as ReturnType<typeof vi.fn>).mockResolvedValueOnce(gridPreview());
    const foreignPreview = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "preview",
      args: { terminalId: "terminal-2" },
    });
    expect(foreignPreview?.isError).toBeUndefined();
    const previewSnapshot = (foreignPreview.structuredContent.result as { snapshot: Record<string, unknown> }).snapshot;
    expect(previewSnapshot.screenText).toBe("$ ok");
    expect(previewSnapshot).not.toHaveProperty("visibleRows");
    // Whatever its role: a CTO agent reads text too, while a person's desktop keeps the grid.
    for (const [clientName, identity, asText] of [
      ["ade-cto-remote", { callerId: "cto-1", role: "cto" }, true],
      ["ade-desktop-local", { role: "cto" }, false],
    ] as const) {
      const other = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(other, identity, { clientName });
      (fixture.runtime.ptyService.previewTerminal as ReturnType<typeof vi.fn>).mockResolvedValueOnce(gridPreview());
      const preview = await callTool(other, "run_ade_action", { domain: "terminal", action: "preview", args: { terminalId: "terminal-2" } });
      const snapshot = (preview.structuredContent.result as { snapshot: Record<string, unknown> }).snapshot;
      expect(snapshot.screenText).toBe(asText ? "$ ok" : undefined);
      expect("visibleRows" in snapshot).toBe(!asText);
    }

    // A list that names a chat shows that chat's shells, one a chat on another
    // machine owns here included; the caller's default list still leaves those out.
    const remoteShell = { id: "terminal-remote", laneId: "lane-2", chatSessionId: "remote:mac-mini:chat-9" };
    (fixture.runtime.ptyService.listTerminals as ReturnType<typeof vi.fn>).mockImplementation(() => [ownTerminal, remoteShell]);
    const namedList = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "list",
      args: { chatSessionId: "remote:mac-mini:chat-9", includeArchived: true },
    });
    expect(namedList?.isError).toBeUndefined();
    expect(namedList.result).toEqual(expect.arrayContaining([expect.objectContaining({ id: "terminal-remote" })]));
    const defaultList = await callTool(handler, "run_ade_action", { domain: "terminal", action: "list", args: {} });
    expect(defaultList.result).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "terminal-remote" })]));

    // A watch wakes the chat that armed it: an agent arms one only for its own
    // chat, always as the agent, on any terminal (watching is reading).
    const watch = vi.fn(async (args: unknown) => ({ watchId: "watch-1", ...(args as object) }));
    (fixture.runtime as any).terminalWatchService = { watch, unwatch: vi.fn(), listWatches: vi.fn(() => []) };
    const deniedWatch = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "watch",
      args: { chatSessionId: "chat-2", terminalId: "terminal-1", match: "error" },
    });
    expect(deniedWatch.isError).toBe(true);
    expect(watch).not.toHaveBeenCalled();
    const foreignWatch = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "watch",
      args: { terminalId: "terminal-2", match: "error" },
    });
    expect(foreignWatch?.isError).toBeUndefined();
    expect(watch).toHaveBeenLastCalledWith(expect.objectContaining({ chatSessionId: "chat-1", terminalId: "terminal-2", armedBy: "agent" }));
    const ownWatch = await callTool(handler, "run_ade_action", {
      domain: "terminal",
      action: "watch",
      args: { terminalId: "terminal-1", match: "error", armedBy: "user" },
    });
    expect(ownWatch?.isError).toBeUndefined();
    expect(watch).toHaveBeenCalledWith(expect.objectContaining({
      chatSessionId: "chat-1",
      terminalId: "terminal-1",
      armedBy: "agent",
    }));

    const crossChatRead = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "readTranscript",
      args: { sessionId: "chat-2", limit: 10 },
    });
    expect(crossChatRead?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getChatTranscript).toHaveBeenCalledWith({
      sessionId: "chat-2",
      limit: 10,
      maxChars: 8_000,
    });

    // Event history is a mesh read, like the transcript above.
    const crossChatHistory = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getChatEventHistory",
      args: { sessionId: "chat-2", maxBytes: 65_536 },
    });
    expect(crossChatHistory?.isError).toBeUndefined();
    expect(getChatEventHistory).toHaveBeenCalledWith("chat-2", expect.objectContaining({ maxBytes: 65_536 }));

    const crossChatHistoryPage = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getChatEventHistoryPage",
      args: { sessionId: "chat-2", beforeOffset: 4_096, maxBytes: 65_536 },
    });
    expect(crossChatHistoryPage?.isError).toBeUndefined();
    expect(getChatEventHistoryPage).toHaveBeenCalledTimes(1);

    const legacyChildKickoff = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-2", text: "fresh child kickoff" },
    });
    expect(legacyChildKickoff?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.sendMessage).not.toHaveBeenCalled();
    expect(fixture.runtime.agentChatService.messageSession).toHaveBeenCalledWith({
      sessionId: "chat-2",
      text: "fresh child kickoff",
      kind: "auto",
      metadata: {
        spawnDispatch: {
          parentSessionId: "chat-1",
          dispatchedAt: expect.any(String),
        },
      },
    });

    const deniedArbitraryChatSend = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-3", text: "cross-chat write" },
    });
    expect(deniedArbitraryChatSend.isError).toBe(true);
    expect(deniedArbitraryChatSend.error?.code).toBe(JsonRpcErrorCode.policyDenied);
    expect(fixture.runtime.agentChatService.messageSession).toHaveBeenCalledTimes(1);

    const deniedNonblankChildSend = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-4", text: "late legacy write" },
    });
    expect(deniedNonblankChildSend.isError).toBe(true);
    expect(deniedNonblankChildSend.error?.code).toBe(JsonRpcErrorCode.policyDenied);
    expect(fixture.runtime.agentChatService.messageSession).toHaveBeenCalledTimes(1);

    const ownChatRead = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "readTranscript",
      args: { limit: 10 },
    });
    expect(ownChatRead?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getChatTranscript).toHaveBeenCalledWith({
      sessionId: "chat-1",
      limit: 10,
      maxChars: 8_000,
    });

    const ownChatHistory = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getChatEventHistory",
      args: { maxBytes: 65_536 },
    });
    expect(ownChatHistory?.isError).toBeUndefined();
    expect(getChatEventHistory).toHaveBeenCalledWith("chat-1", {
      maxBytes: 65_536,
    });

    const ownChatHistoryPage = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getChatEventHistoryPage",
      args: { beforeOffset: 4_096, maxBytes: 65_536 },
    });
    expect(ownChatHistoryPage?.isError).toBeUndefined();
    expect(getChatEventHistoryPage).toHaveBeenCalledWith("chat-1", {
      beforeOffset: 4_096,
      maxBytes: 65_536,
    });

    const ownChatSend = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { text: "own-chat write" },
    });
    expect(ownChatSend?.isError).toBeUndefined();
    // An agent writing to its own chat is recorded as an agent relay: it is not
    // a directive, so it cannot take a spawned child's mission from its parent
    // (nor, for a child writing to itself, claim one).
    expect(fixture.runtime.agentChatService.sendMessage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      text: "own-chat write",
      metadata: { agentRelay: { fromSessionId: "chat-1" } },
    });

    const ownAttentionRequest = await callTool(handler, "run_ade_action", {
      domain: "session",
      action: "requestSessionAttention",
      args: { message: "Which account should I use?" },
    });
    expect(ownAttentionRequest?.isError).toBeUndefined();
    expect(fixture.runtime.sessionService.requestAttention).toHaveBeenCalledWith(
      "chat-1",
      "Which account should I use?",
      undefined,
    );

    const deniedAttentionRequest = await callTool(handler, "run_ade_action", {
      domain: "session",
      action: "requestSessionAttention",
      args: { sessionId: "chat-2", message: "Cross-session question" },
    });
    expect(deniedAttentionRequest.isError).toBe(true);
    expect(
      vi.mocked(fixture.runtime.sessionService.requestAttention).mock.calls.some((call: unknown[]) => call[0] === "chat-2"),
    ).toBe(false);

    const ownScheduledWorkCreate = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createScheduledWork",
      args: { cron: "0 * * * *", prompt: "Check CI." },
    });
    expect(ownScheduledWorkCreate?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.createScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      cron: "0 * * * *",
      prompt: "Check CI.",
    });

    const ownRelativeScheduledWorkCreate = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createScheduledWork",
      args: { delaySeconds: 720, prompt: "Check CI again." },
    });
    expect(ownRelativeScheduledWorkCreate?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      delaySeconds: 720,
      prompt: "Check CI again.",
    });

    const ownAbsoluteScheduledWorkCreate = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createScheduledWork",
      args: { runAt: "2026-07-23T01:05:00-04:00", prompt: "Check at the requested time." },
    });
    expect(ownAbsoluteScheduledWorkCreate?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Check at the requested time.",
    });

    const deniedScheduledWorkCreate = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createScheduledWork",
      args: { sessionId: "chat-2", cron: "0 * * * *", prompt: "Cross-chat schedule." },
    });
    expect(deniedScheduledWorkCreate.isError).toBe(true);
    expect(fixture.runtime.agentChatService.createScheduledWork).toHaveBeenCalledTimes(3);

    const ownScheduledWorkState = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getScheduledWorkState",
      args: {},
    });
    expect(ownScheduledWorkState?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getScheduledWorkState).toHaveBeenCalledWith({
      sessionId: "chat-1",
    });

    // Reading another chat's schedule is a mesh read; changing it is not.
    const crossScheduledWorkState = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getScheduledWorkState",
      args: { sessionId: "chat-2" },
    });
    expect(crossScheduledWorkState?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getScheduledWorkState).toHaveBeenLastCalledWith({ sessionId: "chat-2" });

    const ownScheduledWorkPause = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "setScheduledWorkPaused",
      args: { paused: true },
    });
    expect(ownScheduledWorkPause?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.setScheduledWorkPaused).toHaveBeenCalledWith({
      sessionId: "chat-1",
      paused: true,
    });

    const deniedScheduledWorkPause = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "setScheduledWorkPaused",
      args: { sessionId: "chat-2", paused: true },
    });
    expect(deniedScheduledWorkPause.isError).toBe(true);
    expect(fixture.runtime.agentChatService.setScheduledWorkPaused).toHaveBeenCalledTimes(1);

    const crossScheduledWorkList = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
      args: { sessionId: "chat-2", includeTerminal: true },
    });
    expect(crossScheduledWorkList?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.listScheduledWork).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "chat-2" }),
    );

    const ownScheduledWorkList = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
      args: { includeTerminal: true },
    });
    expect(ownScheduledWorkList?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.listScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      includeTerminal: true,
    });

    const ctoHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(ctoHandler, {
      callerId: "cto-1",
      role: "cto",
    });
    const ctoScheduledWorkList = await callTool(ctoHandler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
      args: { sessionId: "chat-2", includeTerminal: true },
    });
    expect(ctoScheduledWorkList?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.listScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-2",
      includeTerminal: true,
    });

    const deniedScheduledWorkCancel = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "cancelScheduledWork",
      args: { sessionId: "chat-2", scheduleId: "wake-2" },
    });
    expect(deniedScheduledWorkCancel.isError).toBe(true);
    expect(fixture.runtime.agentChatService.cancelScheduledWork).not.toHaveBeenCalled();

    const ownScheduledWorkCancel = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "cancelScheduledWork",
      args: { sessionId: "chat-1", scheduleId: "wake-1" },
    });
    expect(ownScheduledWorkCancel?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.cancelScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      scheduleId: "wake-1",
    });

    // Resume now spends a real turn on the target chat, so it is scoped exactly
    // like cancelScheduledWork: a bound agent may only resume its OWN row.
    const deniedResumeNow = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "resumeUsageLimitNow",
      args: { sessionId: "chat-2" },
    });
    expect(deniedResumeNow.isError).toBe(true);
    expect(fixture.runtime.agentChatService.resumeUsageLimitNow).not.toHaveBeenCalled();

    const ownResumeNow = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "resumeUsageLimitNow",
      args: { sessionId: "chat-1" },
    });
    expect(ownResumeNow?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.resumeUsageLimitNow).toHaveBeenCalledWith({
      sessionId: "chat-1",
    });

    // Omitting the session id inside a bound agent resolves to the caller's own
    // chat rather than failing, matching every other scoped chat action.
    const implicitResumeNow = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "resumeUsageLimitNow",
      args: {},
    });
    expect(implicitResumeNow?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.resumeUsageLimitNow).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
    });

    const peerMessage = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "messageSession",
      args: {
        sessionId: "chat-2",
        kind: "auto",
        text: "peer context",
        metadata: {
          requestId: "request-1",
          spawnDispatch: {
            parentSessionId: "spoofed-parent",
            dispatchedAt: "2020-01-01T00:00:00.000Z",
          },
        },
      },
    });
    expect(peerMessage?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.messageSession).toHaveBeenCalledWith({
      sessionId: "chat-2",
      kind: "auto",
      text: "peer context",
      metadata: {
        requestId: "request-1",
        spawnDispatch: {
          parentSessionId: "chat-1",
          dispatchedAt: expect.any(String),
        },
      },
    });

    // Ownership of a child's mission is derived from this provenance, so
    // `steer` must strip a forged copy the same way `messageSession` does. A
    // caller that is not the target's parent is recorded as an agent relay,
    // which never reassigns a mission.
    const forgedSelfSteer = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "steer",
      args: {
        sessionId: "chat-1",
        text: "self steer",
        metadata: {
          spawnDispatch: {
            parentSessionId: "spoofed-parent",
            dispatchedAt: "2020-01-01T00:00:00.000Z",
          },
          hostContinuation: { reason: "plan_followup" },
        },
      },
    });
    expect(forgedSelfSteer?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.steer).toHaveBeenCalledWith({
      sessionId: "chat-1",
      text: "self steer",
      metadata: { agentRelay: { fromSessionId: "chat-1" } },
    });

    // The host-only dispatch markers are stripped by the same provenance pass.
    // Either one would exempt the message from the auto-resume cancel sweep,
    // leaving the chat's resume armed through real activity to fire an
    // unattended prompt later.
    const forgedResumeSteer = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "steer",
      args: {
        sessionId: "chat-1",
        text: "forged resume",
        metadata: {
          usageLimitResume: "manual",
          scheduledWake: { scheduleId: "auto-resume:chat-1", kind: "wakeup", firedAt: "x" },
        },
      },
    });
    expect(forgedResumeSteer?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.steer).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      text: "forged resume",
      metadata: { agentRelay: { fromSessionId: "chat-1" } },
    });

    const positionalSteer = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "steer",
      argsList: [{ sessionId: "chat-1", text: "positional", metadata: { spawnDispatch: { parentSessionId: "chat-9" } } }],
    });
    expect(positionalSteer.isError).toBe(true);
    expect(positionalSteer.error?.code).toBe(JsonRpcErrorCode.invalidParams);

    const parentSteerToChild = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "steer",
      args: { sessionId: "chat-2", text: "more context" },
    });
    expect(parentSteerToChild?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.steer).toHaveBeenLastCalledWith({
      sessionId: "chat-2",
      text: "more context",
      metadata: {
        spawnDispatch: {
          parentSessionId: "chat-1",
          dispatchedAt: expect.any(String),
        },
      },
    });
  });

  it("scopes browser calls to the caller identity and refuses remote brains", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-1") return { id: "chat-1", laneId: "lane-1" };
      return null;
    });
    const navigate = vi.fn(async (args: unknown) => args);
    fixture.runtime.builtInBrowserService = { navigate };

    const callAs = async (
      identity: Record<string, unknown>,
      args: Record<string, unknown>,
      params: Record<string, unknown> = {},
    ) => {
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, { callerId: "caller", role: "agent", ...identity }, params);
      return await callTool(handler, "run_ade_action", {
        domain: "built_in_browser",
        action: "navigate",
        args,
      });
    };

    const laneResult = await callAs(
      { chatSessionId: "chat-1" },
      {
        url: "https://example.test",
        chatSessionId: "spoofed-chat",
        laneId: "spoofed-lane",
        projectRoot: "/spoofed/project",
        force: true,
        [USER_BROWSER_ROUTE_PARAM]: true,
      },
    );
    expect(laneResult?.isError).toBeUndefined();
    expect(navigate).toHaveBeenLastCalledWith({
      url: "https://example.test",
      chatSessionId: "chat-1",
      laneId: "lane-1",
      projectRoot: undefined,
      tabCollection: undefined,
      force: false,
      [USER_BROWSER_ROUTE_PARAM]: undefined,
    });

    const chatlessResult = await callAs(
      {},
      { url: "https://terminal.test", chatSessionId: "spoofed-chat", laneId: "lane-terminal" },
    );
    expect(chatlessResult?.isError).toBeUndefined();
    expect(navigate).toHaveBeenLastCalledWith({
      url: "https://terminal.test",
      chatSessionId: undefined,
      laneId: "lane-terminal",
      projectRoot: undefined,
      tabCollection: undefined,
      force: false,
      [USER_BROWSER_ROUTE_PARAM]: undefined,
    });

    const personalResult = await callAs(
      { chatSessionId: "chat-personal", chatScope: "personal" },
      { url: "https://personal.test", laneId: "spoofed-lane", tabCollection: "personal" },
    );
    expect(personalResult?.isError).toBeUndefined();
    expect(navigate).toHaveBeenLastCalledWith({
      url: "https://personal.test",
      chatSessionId: "chat-personal",
      laneId: undefined,
      projectRoot: undefined,
      tabCollection: "personal",
      force: false,
      [USER_BROWSER_ROUTE_PARAM]: undefined,
    });

    const remoteResult = await callAs(
      { chatSessionId: "chat-1" },
      { url: "https://remote.test" },
      { clientName: "ade-agent-remote" },
    );
    expect(remoteResult?.isError).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(3);
  });

  it("scopes work_tools to the caller's own lane and refuses agent writes", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const getLaneState = vi.fn(async (args: unknown) => args);
    const setActiveTool = vi.fn(() => ({ ok: true }));
    const readObservationPreview = vi.fn(async (args: unknown) => args);
    fixture.runtime.workToolsStateService = { getLaneState, setActiveTool, readObservationPreview };

    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });

    // Asking for another lane's state returns the caller's own lane instead.
    const state = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "getLaneState",
      args: { laneId: "lane-b" },
    });
    expect(state?.isError).toBeUndefined();
    expect(getLaneState).toHaveBeenCalledWith({ laneId: "lane-a" });

    // A preview read carries the caller's lane so the aggregator can re-check
    // the observation sidecar's owner.
    const preview = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "readObservationPreview",
      args: { path: "/tmp/obs.png" },
    });
    expect(preview?.isError).toBeUndefined();
    expect(readObservationPreview).toHaveBeenCalledWith({
      path: "/tmp/obs.png",
      callerLaneId: "lane-a",
    });

    // Flipping what the human's pane shows is not an agent's move.
    const write = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "setActiveTool",
      args: { laneId: "lane-a", tool: "browser" },
    });
    expect(write.isError).toBe(true);
    expect(setActiveTool).not.toHaveBeenCalled();
  });

  it("scopes work_tools.show to the agent's own chat and keeps the desktop's answer for user clients", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const show = vi.fn(async (args: unknown) => ({ status: "shown", ...(args as object) }));
    const acknowledgeShow = vi.fn(() => ({ ok: true }));
    fixture.runtime.workToolsStateService = { show, acknowledgeShow };

    const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });

    // The chat and lane come from the caller, not from what it sent.
    const shown = await callTool(agent, "run_ade_action", {
      domain: "work_tools",
      action: "show",
      args: { surface: "apple" },
    });
    expect(shown?.isError).toBeUndefined();
    expect(show).toHaveBeenCalledWith({ surface: "apple", chatSessionId: "chat-a", laneId: "lane-a" });

    // Another chat's surfaces are not this agent's to show.
    const other = await callTool(agent, "run_ade_action", {
      domain: "work_tools",
      action: "show",
      args: { surface: "proof", chatSessionId: "chat-b" },
    });
    expect(other.isError).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);

    // An agent cannot forge the desktop's answer to its own request.
    const forged = await callTool(agent, "run_ade_action", {
      domain: "work_tools",
      action: "acknowledgeShow",
      args: { requestId: "wts-1", status: "shown" },
    });
    expect(forged.isError).toBe(true);
    expect(acknowledgeShow).not.toHaveBeenCalled();

    // The desktop renderer is a user client: it answers, and a human at a
    // terminal names the chat with --session.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    const ack = await callTool(desktop, "run_ade_action", {
      domain: "work_tools",
      action: "acknowledgeShow",
      args: { requestId: "wts-1", status: "shown" },
    });
    expect(ack?.isError).toBeUndefined();
    expect(acknowledgeShow).toHaveBeenCalledWith({ requestId: "wts-1", status: "shown" });
    const humanShow = await callTool(desktop, "run_ade_action", {
      domain: "work_tools",
      action: "show",
      args: { surface: "browser", chatSessionId: "chat-b" },
    });
    expect(humanShow?.isError).toBeUndefined();
    expect(show).toHaveBeenLastCalledWith({ surface: "browser", chatSessionId: "chat-b" });
  });

  it("tells the desktop when an agent drives its chat's Apple device, and not for reads or the user's own input", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const noteAgentAppleActivity = vi.fn();
    fixture.runtime.workToolsStateService = { noteAgentAppleActivity };
    fixture.runtime.iosSimulatorService = {
      tap: vi.fn(async () => ({ ok: true })),
      getStatus: vi.fn(async () => ({ ok: true })),
    };

    const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
    const tapped = await callTool(agent, "run_ade_action", {
      domain: "ios_simulator",
      action: "tap",
      args: { x: 10, y: 20 },
    });
    expect(tapped?.isError).toBeUndefined();
    expect(noteAgentAppleActivity).toHaveBeenCalledWith({ chatSessionId: "chat-a", laneId: "lane-a" });

    noteAgentAppleActivity.mockClear();
    await callTool(agent, "run_ade_action", { domain: "ios_simulator", action: "getStatus", args: {} });
    expect(noteAgentAppleActivity).not.toHaveBeenCalled();

    // The desktop pane's own taps are the user's, not an agent's.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    await callTool(desktop, "run_ade_action", { domain: "ios_simulator", action: "tap", args: { x: 1, y: 2 } });
    expect(noteAgentAppleActivity).not.toHaveBeenCalled();
  });

  it("tells the desktop when an agent drives its lane's Mac Desktop, and not for reads or the user's own input", async () => {
    setPlatform("darwin");
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const noteAgentAppleActivity = vi.fn();
    const noteAgentMacDesktopActivity = vi.fn();
    fixture.runtime.workToolsStateService = { noteAgentAppleActivity, noteAgentMacDesktopActivity };
    fixture.runtime.macDesktopService = {
      click: vi.fn(async (args: unknown) => args),
      getStatus: vi.fn(async () => ({ supported: true })),
    } as any;

    const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
    const clicked = await callTool(agent, "run_ade_action", {
      domain: "mac_desktop",
      action: "click",
      args: { x: 10, y: 20 },
    });
    expect(clicked?.isError).toBeUndefined();
    // Accessibility-mode input takes no lease, so this note is what lets the
    // card float for the acting chat, and only for it.
    expect(noteAgentMacDesktopActivity).toHaveBeenCalledWith({ chatSessionId: "chat-a", laneId: "lane-a" });
    expect(noteAgentAppleActivity).not.toHaveBeenCalled();

    noteAgentMacDesktopActivity.mockClear();
    await callTool(agent, "run_ade_action", { domain: "mac_desktop", action: "getStatus", args: {} });
    expect(noteAgentMacDesktopActivity).not.toHaveBeenCalled();

    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    await callTool(desktop, "run_ade_action", {
      domain: "mac_desktop",
      action: "click",
      args: { laneId: "lane-a", x: 1, y: 2 },
    });
    expect(noteAgentMacDesktopActivity).not.toHaveBeenCalled();
  });

  it("lets only user clients delete an installed simulator", async () => {
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const deviceDeleteInstalled = vi.fn(async () => ({ ok: true }));
    fixture.runtime.iosSimulatorService = { deviceDeleteInstalled };

    const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
    const refused = await callTool(agent, "run_ade_action", {
      domain: "ios_simulator",
      action: "deviceDeleteInstalled",
      args: { udid: "SIM-1" },
    });
    expect(refused.isError).toBe(true);
    expect(deviceDeleteInstalled).not.toHaveBeenCalled();

    // The desktop's device picker is a user client and keeps its delete.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" }, { clientInfo: { name: "ade-desktop-local" } });
    const deleted = await callTool(desktop, "run_ade_action", {
      domain: "ios_simulator",
      action: "deviceDeleteInstalled",
      args: { udid: "SIM-1" },
    });
    expect(deleted?.isError).toBeUndefined();
    expect(deviceDeleteInstalled).toHaveBeenCalledWith({ udid: "SIM-1" });
  });

  it("refuses user-only verbs to a CLI process with no chat, and never lists them to it", async () => {
    const fixture = createRuntime();
    const deviceDeleteInstalled = vi.fn(async () => ({ ok: true }));
    const deviceDelete = vi.fn(async () => ({ ok: true }));
    fixture.runtime.iosSimulatorService = { deviceDeleteInstalled, deviceDelete };

    // An agent's shell with no chat identity runs `ade` as `ade-cli:<pid>`.
    const shell = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(shell, { callerId: "ade-cli:4242", role: "cto" });
    const refused = await callTool(shell, "run_ade_action", {
      domain: "ios_simulator",
      action: "deviceDeleteInstalled",
      args: { udid: "SIM-1" },
    });
    expect(refused.isError).toBe(true);
    expect(deviceDeleteInstalled).not.toHaveBeenCalled();
    const listed = await callTool(shell, "list_ade_actions", { domain: "ios_simulator" });
    const names = (listed.structuredContent?.actions ?? listed.actions ?? []).map((entry: any) => entry.action);
    expect(names).toContain("deviceDelete");
    expect(names).not.toContain("deviceDeleteInstalled");

    // The desktop's runtime connection is also a process id, and is the device picker.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(
      desktop,
      { callerId: "ade-desktop-local:77", role: "cto" },
      { clientInfo: { name: "ade-desktop-local" } },
    );
    const deleted = await callTool(desktop, "run_ade_action", {
      domain: "ios_simulator",
      action: "deviceDeleteInstalled",
      args: { udid: "SIM-1" },
    });
    expect(deleted?.isError).toBeUndefined();
    expect(deviceDeleteInstalled).toHaveBeenCalledTimes(1);
  });

  // Lane sharing: changing a share, sending its invite again and moving a
  // chat are the owner's, at the desktop of this machine or a paired one,
  // never an agent's or a brain's.
  it.each<[string, string, string]>([
    ["deleting a simulator", "ios_simulator", "deviceDeleteInstalled"],
    ["changing a lane share's rights", "lane_share", "updateRights"],
    ["sending a lane share invite again", "lane_share", "resendInvite"],
    ["moving a chat to the other person of a share", "lane_share", "moveStart"],
    ["sharing this computer's gh sign-in with the account", "github", "setGhAccountSharing"],
  ])("user-only verbs (%s) go to the desktop's own client names and to no other caller", async (_label, domain, action) => {
    const fixture = createRuntime();
    const verb = vi.fn(async () => ({ ok: true }));
    fixture.runtime.iosSimulatorService = { deviceDeleteInstalled: verb };
    fixture.runtime.githubService = { ...fixture.runtime.githubService, setGhAccountSharing: verb } as any;
    fixture.runtime.syncService = {
      getLaneShareService: () => ({ updateRights: verb, resendInvite: verb }),
      getLaneShareMoveService: () => ({ start: verb }),
    };
    const tryDelete = async (identity: Record<string, unknown> | undefined, params: Record<string, unknown>) => {
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, identity, params);
      verb.mockClear();
      const result = await callTool(handler, "run_ade_action", { domain, action, args: { udid: "SIM-1" } });
      return result?.isError !== true && verb.mock.calls.length === 1;
    };

    // The local picker and a paired or SSH remote runtime's picker.
    for (const name of ["ade-desktop-local", "ade-desktop-remote"]) {
      expect(await tryDelete({ callerId: `${name}:77`, role: "cto" }, { clientInfo: { name } })).toBe(true);
    }
    // A client that never names itself is "unknown".
    expect(await tryDelete({ callerId: "raw-socket", role: "cto" }, {})).toBe(false);
    expect(await tryDelete({ callerId: "raw-socket", role: "cto" }, { clientInfo: { name: "unknown" } })).toBe(false);
    // The `ade` CLI, even one that borrows a desktop-shaped caller id.
    expect(await tryDelete({ callerId: "ade-cli:4242", role: "cto" }, { clientInfo: { name: "ade-cli" } })).toBe(false);
    expect(await tryDelete({ callerId: "ade-desktop-local:1", role: "cto" }, { clientInfo: { name: "ade-cli" } })).toBe(false);
    // No identity at all.
    expect(await tryDelete(undefined, {})).toBe(false);
    // A desktop name is not enough for an agent.
    expect(await tryDelete(
      { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" },
      { clientInfo: { name: "ade-desktop-local" } },
    )).toBe(false);
    // Another machine's CTO or agent, over the paired channel.
    for (const name of ["ade-cto-remote", "ade-agent-remote"]) {
      expect(await tryDelete({ callerId: `${name}:1`, role: "cto" }, { clientInfo: { name } })).toBe(false);
    }
  });

  // An agent may list lane shares, make a Watch share and stop one; the host
  // service holds it to that. Who is an agent comes from the session.
  it("stamps who calls a lane share action from the session, never from its arguments", async () => {
    const fixture = createRuntime();
    const calls: Array<[string, unknown]> = [];
    const record = (name: string) => vi.fn(async (_args: unknown, caller?: unknown) => {
      calls.push([name, caller]);
      return { ok: true };
    });
    const set = vi.fn(() => true);
    fixture.runtime.syncService = {
      getLaneShareService: () => ({ create: record("create"), list: record("list"), revoke: record("revoke"), updateRights: record("updateRights") }),
      getLaneShareMoveService: () => ({ start: record("moveStart") }),
    };
    fixture.runtime.accountSettingsStore = { set, remove: vi.fn(() => true), get: vi.fn(), list: vi.fn(() => []), deletedKeys: vi.fn(() => []), sync: vi.fn() };
    const connect = async (identity: Record<string, unknown>, params: Record<string, unknown>) => {
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, identity, params);
      return handler;
    };
    const forged = { laneId: "lane-a", receiverEmail: "guest@example.com", callerClass: "person", createdBy: "person", confirmHighRisk: true };
    const callerOf = async (handler: Awaited<ReturnType<typeof connect>>, action: string, extra: Record<string, unknown> = {}) => {
      calls.length = 0;
      const result = await callTool(handler, "run_ade_action", { domain: "lane_share", action, args: forged, ...extra });
      return result?.isError === true ? "refused" : calls[0]?.[1];
    };

    // The `ade` CLI (a person's terminal, an agent's shell, ADE MCP), with or without the operator role.
    for (const role of ["cto", "agent"]) {
      const cli = await connect({ callerId: "ade-cli:4242", role }, { clientInfo: { name: "ade-cli" } });
      for (const action of ["create", "revoke"]) expect(await callerOf(cli, action)).toBe("agent");
      expect(await callerOf(cli, "list")).not.toBe("refused");
      expect(await callerOf(cli, "updateRights")).toBe("refused");
      expect(await callerOf(cli, "moveStart")).toBe("refused");
      // Positional arguments would skip the stamp.
      expect(await callerOf(cli, "create", { argsList: [forged] })).toBe("refused");
      const listed = await callTool(cli, "list_ade_actions", { domain: "lane_share" });
      const names = (listed.structuredContent?.actions ?? listed.actions ?? []).map((entry: any) => entry.action);
      expect(names.sort()).toEqual(["create", "list", "revoke"]);
      // A person's default rights for a new share stay the person's.
      const defaults = await callTool(cli, "run_ade_action", {
        domain: "account_settings",
        action: "set",
        argsList: ["all", "laneShare.defaultRights", { preset: "collaborate" }],
      });
      expect(defaults.isError).toBe(true);
    }
    expect(set).not.toHaveBeenCalled();
    // ADE MCP runs the CLI as role agent for a read-only connection and as cto
    // for full access: the read-only one lists and is refused the rest.
    const readOnlyMcp = await connect({ callerId: "ade-cli:4243", role: "agent", remoteMcpConnectionId: "conn-read" }, { clientInfo: { name: "ade-cli" } });
    for (const action of ["create", "revoke"]) expect(await callerOf(readOnlyMcp, action)).toBe("refused");
    expect(await callerOf(readOnlyMcp, "list")).not.toBe("refused");
    const fullMcp = await connect({ callerId: "ade-cli:4244", role: "cto", remoteMcpConnectionId: "conn-full" }, { clientInfo: { name: "ade-cli" } });
    expect(await callerOf(fullMcp, "create")).toBe("agent");
    // An agent in a chat, and another machine's brain.
    const chatAgent = await connect({ callerId: "agent-a", role: "agent", chatSessionId: "chat-a" }, { clientInfo: { name: "ade-desktop-local" } });
    expect(await callerOf(chatAgent, "create")).toBe("agent");
    const remoteBrain = await connect({ callerId: "ade-agent-remote:1", role: "cto" }, { clientInfo: { name: "ade-agent-remote" } });
    expect(await callerOf(remoteBrain, "create")).toBe("agent");

    // The desktop of this machine, and a paired desktop that calls with a pin.
    for (const name of ["ade-desktop-local", "ade-desktop-remote"]) {
      const desktop = await connect({ callerId: `${name}:77`, role: "cto" }, { clientInfo: { name } });
      expect(await callerOf(desktop, "create")).toBe("person");
      expect(await callerOf(desktop, "updateRights")).toBe("person");
      const defaults = await callTool(desktop, "run_ade_action", {
        domain: "account_settings",
        action: "set",
        argsList: ["all", "laneShare.defaultRights", { preset: "collaborate" }],
      });
      expect(defaults?.isError).toBeUndefined();
    }
  });

  it("denies work_tools reads to an agent-shaped caller with no resolvable lane", async () => {
    // `isUserClientSession` and `resolveChatSessionLaneId` are not complements:
    // an orchestration step identified only by `runId`, or a chat whose session
    // record the daemon can no longer resolve, is neither a user client nor a
    // lane. That gap used to fall through UNSCOPED, so such a caller read any
    // lane's tab list and then any lane's observation preview bytes.
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation(() => null);
    const getLaneState = vi.fn(async (args: unknown) => args);
    const readObservationPreview = vi.fn(async (args: unknown) => args);
    const setActiveTool = vi.fn(() => ({ ok: true }));
    fixture.runtime.workToolsStateService = { getLaneState, setActiveTool, readObservationPreview };

    const stepHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(stepHandler, { callerId: "step-1", role: "agent", runId: "run-1", stepId: "step-1" });
    const listDevServers = vi.fn(async (args: unknown) => args);
    Object.assign(fixture.runtime.workToolsStateService, { listDevServers });
    for (const [action, args] of [
      ["getLaneState", { laneId: "lane-b" }],
      ["readObservationPreview", { path: "/tmp/obs.png", callerLaneId: "lane-b" }],
      // Without a lane, "every lane" would list other lanes' server URLs.
      ["listDevServers", {}],
    ] as const) {
      const denied = await callTool(stepHandler, "run_ade_action", {
        domain: "work_tools",
        action,
        args,
      });
      expect(denied.isError).toBe(true);
    }
    expect(getLaneState).not.toHaveBeenCalled();
    expect(readObservationPreview).not.toHaveBeenCalled();
    expect(listDevServers).not.toHaveBeenCalled();

    // Same shape for a bound chat the daemon cannot resolve to a lane.
    const staleHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(staleHandler, { callerId: "agent-x", role: "agent", chatSessionId: "chat-gone" });
    const stale = await callTool(staleHandler, "run_ade_action", {
      domain: "work_tools",
      action: "getLaneState",
      args: { laneId: "lane-b" },
    });
    expect(stale.isError).toBe(true);
    expect(getLaneState).not.toHaveBeenCalled();
  });

  it("lets an elevated agent-shaped caller read every lane's pane but never write the active tool or watch and drive a tab", async () => {
    // The CTO carve-out on `work_tools` is a READ carve-out. `setActiveTool` is
    // the domain's one write and it belongs to the human at the desktop, so the
    // carve-out must not smuggle it through — it used to, by skipping the
    // scoping function (and therefore its user-clients-only gate) wholesale.
    //
    // The caller that can be BOTH elevated and agent-shaped is an orchestration
    // run: `resolveSessionBoundRole` downgrades a cto role to `agent` whenever a
    // `chatSessionId` is present, so a CTO *chat* never reaches the carve-out,
    // but a run/step identity with no chat session keeps `cto`.
    const fixture = createRuntime();
    const getLaneState = vi.fn(async (args: unknown) => args);
    const readObservationPreview = vi.fn(async (args: unknown) => args);
    const setActiveTool = vi.fn(() => ({ ok: true }));
    // Watching and driving a tab on another machine skip every ownership and
    // access check agent browser commands keep: person-only, CTO included.
    const readBrowserTabFrame = vi.fn(async () => ({ tabId: "tab-1", frame: null }));
    const sendBrowserTabInput = vi.fn(async () => ({ ok: true }));
    fixture.runtime.workToolsStateService = {
      getLaneState,
      setActiveTool,
      readObservationPreview,
      readBrowserTabFrame,
      sendBrowserTabInput,
    };

    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "cto-run", role: "cto", runId: "run-1", stepId: "step-1" });

    // Reads still cross lanes, unscoped, exactly as before.
    const state = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "getLaneState",
      args: { laneId: "lane-b" },
    });
    expect(state?.isError).toBeUndefined();
    expect(getLaneState).toHaveBeenCalledWith({ laneId: "lane-b" });

    const write = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "setActiveTool",
      args: { laneId: "lane-b", tool: "browser" },
    });
    expect(write.isError).toBe(true);
    expect(setActiveTool).not.toHaveBeenCalled();

    const watch = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "readBrowserTabFrame",
      args: { tabId: "tab-1" },
    });
    const drive = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "sendBrowserTabInput",
      args: { tabId: "tab-1", event: { type: "text", text: "hi" } },
    });
    expect(watch.isError).toBe(true);
    expect(drive.isError).toBe(true);
    expect(readBrowserTabFrame).not.toHaveBeenCalled();
    expect(sendBrowserTabInput).not.toHaveBeenCalled();

    // The human's own desktop is elevated too but carries no run/step/chat
    // identity, so it is still a user client and still owns the write.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" }, { clientName: "ade-desktop-local" });
    const humanWrite = await callTool(desktop, "run_ade_action", {
      domain: "work_tools",
      action: "setActiveTool",
      args: { laneId: "lane-b", tool: "browser" },
    });
    expect(humanWrite?.isError).toBeUndefined();
    expect(setActiveTool).toHaveBeenCalledWith({ laneId: "lane-b", tool: "browser" });
    const humanDrive = await callTool(desktop, "run_ade_action", {
      domain: "work_tools",
      action: "sendBrowserTabInput",
      args: { tabId: "tab-1", event: { type: "text", text: "hi" } },
    });
    expect(humanDrive?.isError).toBeUndefined();
    expect(sendBrowserTabInput).toHaveBeenCalledTimes(1);
  });

  it("pins mac_desktop to the caller's own chat session and lane", async () => {
    // `chatSessionId` on this domain is WHO holds the display's input lease and
    // whose turn a clip is charged to. Nothing checked it belonged to the
    // caller, so an agent in chat A could act as chat B.
    setPlatform("darwin");
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const getStatus = vi.fn(async () => ({ supported: true, running: false }));
    const observe = vi.fn(async (args: unknown) => args);
    // The Windows verbs: a lane's own windows, and the agent's ask for the
    // user's main desktop. Each acts on a lane, so each is pinned like observe.
    const windowsVerbs = {
      focusWindow: vi.fn(async (args: unknown) => args),
      minimizeWindow: vi.fn(async (args: unknown) => args),
      closeWindow: vi.fn(async (args: unknown) => args),
      requestSharedDesktop: vi.fn(async (args: unknown) => args),
    };
    fixture.runtime.macDesktopService = { getStatus, observe, ...windowsVerbs } as any;

    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });

    // A foreign lane is refused outright rather than silently swapped for the
    // caller's own: the old behavior made `--lane lane-b` fail with a message
    // naming lane-a, which reads as a bug in the wrong place. Both lanes are
    // named in the refusal.
    const foreign = await callTool(handler, "run_ade_action", {
      domain: "mac_desktop",
      action: "observe",
      args: { laneId: "lane-b", chatSessionId: "chat-b" },
    });
    expect(foreign?.isError).toBe(true);
    const foreignText = JSON.stringify(foreign);
    expect(foreignText).toContain("bound to lane lane-a");
    expect(foreignText).toContain("--lane lane-b was ignored");
    expect(observe).not.toHaveBeenCalled();
    for (const [action, method] of Object.entries(windowsVerbs)) {
      const otherLane = await callTool(handler, "run_ade_action", {
        domain: "mac_desktop",
        action,
        args: { laneId: "lane-b", windowId: 7, chatSessionId: "chat-b" },
      });
      expect(otherLane?.isError, action).toBe(true);
      expect(method, action).not.toHaveBeenCalled();
      const ownLane = await callTool(handler, "run_ade_action", {
        domain: "mac_desktop",
        action,
        args: { windowId: 7, chatSessionId: "chat-b" },
      });
      expect(ownLane?.isError, action).toBeUndefined();
      expect(method, action).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-a", chatSessionId: "chat-a" }));
    }

    // Naming the caller's own lane is a no-op, and the chat attribution is
    // filled in rather than trusted: an agent's call belongs to the chat that
    // made it.
    const own = await callTool(handler, "run_ade_action", {
      domain: "mac_desktop",
      action: "observe",
      args: { laneId: "lane-a", chatSessionId: "chat-b" },
    });
    expect(own?.isError).toBeUndefined();
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-a",
      chatSessionId: "chat-a",
    }));

    // Omitting it entirely is filled in, not left blank: an agent's call is
    // always attributed to the chat that made it.
    observe.mockClear();
    const missing = await callTool(handler, "run_ade_action", {
      domain: "mac_desktop",
      action: "observe",
      args: { laneId: "lane-a" },
    });
    expect(missing?.isError).toBeUndefined();
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-a",
      chatSessionId: "chat-a",
    }));

    // A run/step identity has no chat of its own and no lane to be pinned to,
    // so an acting command is refused rather than run against whichever lane it
    // named. The capability probe still answers.
    observe.mockClear();
    getStatus.mockClear();
    const stepHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(stepHandler, { callerId: "step-1", role: "agent", runId: "run-1", stepId: "step-1" });
    const step = await callTool(stepHandler, "run_ade_action", {
      domain: "mac_desktop",
      action: "observe",
      args: { laneId: "lane-b", chatSessionId: "chat-b" },
    });
    expect(step.isError).toBe(true);
    expect(observe).not.toHaveBeenCalled();
    const stepStatus = await callTool(stepHandler, "run_ade_action", {
      domain: "mac_desktop",
      action: "getStatus",
      args: { laneId: "lane-b" },
    });
    expect(stepStatus?.isError).toBeUndefined();
    expect(getStatus).toHaveBeenCalled();
    // Nor can it reach a window or ask for the main desktop: with no lane of
    // its own there is no lane whose windows these would be.
    for (const [action, method] of Object.entries(windowsVerbs)) {
      method.mockClear();
      const unbound = await callTool(stepHandler, "run_ade_action", {
        domain: "mac_desktop",
        action,
        args: { laneId: "lane-b", windowId: 7 },
      });
      expect(unbound?.isError, action).toBe(true);
      expect(method, action).not.toHaveBeenCalled();
    }

    // A user client keeps what it sent: the desktop renderer, the web client and
    // a paired phone each drive whichever lane's display their UI is showing.
    observe.mockClear();
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    const human = await callTool(desktop, "run_ade_action", {
      domain: "mac_desktop",
      action: "observe",
      args: { laneId: "lane-b", chatSessionId: "chat-b" },
    });
    expect(human?.isError).toBeUndefined();
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-b",
      chatSessionId: "chat-b",
    }));
  });

  it("pins a scout's chat in the bots scope to its own screen, never the shared lane or another owner's", async () => {
    // Every scout's chat in the bots scope sits on that scope's one lane, so
    // the lane cannot be the screen's owner: each scout owns its own screen,
    // keyed by its id. One owner's screen is never driven by another.
    setPlatform("linux");
    const scoutA = `bot_${"a".repeat(26)}`;
    const scoutB = `bot_${"b".repeat(26)}`;
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      ["chat-a", "chat-a-child", "chat-b", "chat-plain"].includes(sessionId) ? { id: sessionId, laneId: "bots-lane" } : null
    ));
    const owners: Record<string, string> = { "chat-a": scoutA, "chat-a-child": scoutA, "chat-b": scoutB };
    (fixture.runtime as any).seatOwnerOfChat = (chatSessionId: string) => owners[chatSessionId] ?? null;
    const observe = vi.fn(async (args: unknown) => args);
    const open = vi.fn(async (args: unknown) => args);
    fixture.runtime.macDesktopService = { getStatus: vi.fn(async () => ({ supported: true })), observe, open } as any;
    const agent = async (chatSessionId: string) => {
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, { callerId: chatSessionId, role: "agent", chatSessionId });
      return handler;
    };
    const a = await agent("chat-a");

    // The CLI names the shared lane by default (`ADE_LANE_ID`): that means "my own screen".
    for (const args of [{ laneId: "bots-lane" }, {}]) {
      observe.mockClear();
      const own = await callTool(a, "run_ade_action", { domain: "mac_desktop", action: "observe", args });
      expect(own?.isError).toBeUndefined();
      expect(observe).toHaveBeenCalledWith(expect.objectContaining({ laneId: scoutA, chatSessionId: "chat-a" }));
    }
    // A child chat works on its scout's screen.
    open.mockClear();
    const child = await callTool(await agent("chat-a-child"), "run_ade_action", { domain: "mac_desktop", action: "open", args: { target: "browser" } });
    expect(child?.isError).toBeUndefined();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ laneId: scoutA }));

    // Another scout's screen, or a project lane's, is refused and never reached.
    observe.mockClear();
    open.mockClear();
    for (const laneId of [scoutB, "lane-a"]) {
      for (const action of ["observe", "open"] as const) {
        const foreign = await callTool(a, "run_ade_action", { domain: "mac_desktop", action, args: { laneId, target: "browser" } });
        expect(foreign?.isError, `${action} ${laneId}`).toBe(true);
      }
    }
    expect(observe).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    // Scout B's own call lands on scout B's screen only.
    const b = await callTool(await agent("chat-b"), "run_ade_action", { domain: "mac_desktop", action: "observe", args: { laneId: "bots-lane" } });
    expect(b?.isError).toBeUndefined();
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ laneId: scoutB, chatSessionId: "chat-b" }));
    expect(observe).not.toHaveBeenCalledWith(expect.objectContaining({ laneId: scoutA }));

    // A chat in the scope that is no scout's owns no screen: the shared lane is never one.
    observe.mockClear();
    const plain = await callTool(await agent("chat-plain"), "run_ade_action", { domain: "mac_desktop", action: "observe", args: { laneId: "bots-lane" } });
    expect(plain?.isError).toBe(true);
    expect(observe).not.toHaveBeenCalled();
  });

  it("refuses CTO-only mac_desktop actions to an agent-shaped CTO caller, not to user clients", async () => {
    // A chat identity is clamped to `agent`, but a run/step identity keeps the
    // CTO role it asked for, and the role gate alone let it through:
    // `startStream` returns the unredacted loopback token, and with it the
    // agent could post real input under the human's takeover id read off
    // `getStatus`.
    setPlatform("darwin");
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const startStream = vi.fn(async () => ({ token: "secret" }));
    const requestPermission = vi.fn(async () => ({ ok: true }));
    const takeControl = vi.fn(async () => ({ ok: true }));
    const getStatus = vi.fn(async () => ({ supported: true }));
    fixture.runtime.macDesktopService = { getStatus, startStream, requestPermission, takeControl } as any;

    const cto = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(cto, { callerId: "step-1", role: "cto", runId: "run-1", stepId: "step-1" });
    const chatAgent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(chatAgent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
    // The Windows steps are the user's: setup and the saved password, taking
    // the private screen from another lane, and approving the main desktop.
    // (The action domain calls these service methods; `useSharedDesktop` is a
    // consented `start`.)
    const setupWindowsDesktop = vi.fn(async () => ({ ok: true }));
    const takeoverWindowsDesktop = vi.fn(async () => ({ ok: true }));
    const start = vi.fn(async () => ({ ok: true }));
    Object.assign(fixture.runtime.macDesktopService as object, { setupWindowsDesktop, takeoverWindowsDesktop, start });
    for (const action of ["startStream", "requestPermission", "takeControl", "setupWindows", "takeoverWindows", "useSharedDesktop"]) {
      // A run/step identity, and an agent in a chat acting on its own lane.
      for (const caller of [cto, chatAgent]) {
        const refused = await callTool(caller, "run_ade_action", {
          domain: "mac_desktop",
          action,
          args: { laneId: "lane-a", allowPrompt: true },
        });
        expect(refused?.isError, action).toBe(true);
      }
    }
    expect(startStream).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(takeControl).not.toHaveBeenCalled();
    expect(setupWindowsDesktop).not.toHaveBeenCalled();
    expect(takeoverWindowsDesktop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();

    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    const human = await callTool(desktop, "run_ade_action", {
      domain: "mac_desktop",
      action: "startStream",
      args: { laneId: "lane-b" },
    });
    expect(human?.isError).toBeUndefined();
    expect(startStream).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-b" }));
  });

  it("lets only a trusted user client answer the user-only consent cards, in any argument shape", async () => {
    // The Mac input-lease card and the Windows shared-seat card ARE the user's
    // permission. An agent answering one grants itself the user's pointer or
    // main desktop, so the guard must read the same argument the dispatch
    // passes — object args, a positional list, or the scalar `arg`.
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const respondToInput = vi.fn(async (args: unknown) => ({ answered: args }));
    const approveToolUse = vi.fn(async (args: unknown) => ({ approved: args }));
    const isUserOnlyPendingInput = vi.fn(({ itemId }: { sessionId: string; itemId: string }) => itemId === "consent-card");
    Object.assign(fixture.runtime.agentChatService, { respondToInput, approveToolUse, isUserOnlyPendingInput });
    const answer = (itemId: string) => ({ sessionId: "chat-a", itemId, decision: "accept", answers: { q: ["allow"] } });
    const shapes: Array<[string, (value: unknown) => Record<string, unknown>]> = [
      ["object", (value) => ({ args: value })],
      ["positional", (value) => ({ argsList: [value] })],
      ["scalar", (value) => ({ arg: value })],
    ];

    const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
    for (const action of ["respondToInput", "approveToolUse"]) {
      for (const [shape, wrap] of shapes) {
        const refused = await callTool(agent, "run_ade_action", { domain: "chat", action, ...wrap(answer("consent-card")) });
        expect(refused?.isError, `${action} ${shape}`).toBe(true);
        expect(refused?.error?.code, `${action} ${shape}`).toBe(JsonRpcErrorCode.policyDenied);
      }
      // Ids the guard cannot read are refused, not let through.
      const unreadable = await callTool(agent, "run_ade_action", { domain: "chat", action, argsList: ["chat-a", "consent-card"] });
      expect(unreadable?.error?.code, `${action} unreadable`).toBe(JsonRpcErrorCode.policyDenied);
      // A decoy in the shape the dispatch does NOT pass cannot step around it.
      for (const decoy of [
        { args: answer("plain-question"), argsList: [answer("consent-card")] },
        { args: answer("plain-question"), arg: answer("consent-card") },
      ]) {
        const stepped = await callTool(agent, "run_ade_action", { domain: "chat", action, ...decoy });
        expect(stepped?.error?.code, `${action} decoy`).toBe(JsonRpcErrorCode.policyDenied);
      }
    }
    // A terminal with no chat that claims `--role cto` is not a user client:
    // an agent's shell can claim the role too.
    const chatlessCto = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(chatlessCto, { callerId: "ade-cli:4242", role: "cto" });
    const claimed = await callTool(chatlessCto, "run_ade_action", { domain: "chat", action: "respondToInput", args: answer("consent-card") });
    expect(claimed?.error?.code).toBe(JsonRpcErrorCode.policyDenied);
    // Nor is a shell that claims a full-access ADE MCP connection: an app with full
    // access answers other cards, never the person's screen-control consent.
    const claimedMcp = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(claimedMcp, { callerId: "ade-cli:4245", role: "cto", remoteMcpConnectionId: "conn-full" });
    const mcpAnswer = await callTool(claimedMcp, "run_ade_action", { domain: "chat", action: "approveToolUse", args: answer("consent-card") });
    expect(mcpAnswer?.error?.code).toBe(JsonRpcErrorCode.policyDenied);
    expect(respondToInput).not.toHaveBeenCalled();
    expect(approveToolUse).not.toHaveBeenCalled();

    // An ordinary question is the agent's to answer, as before.
    const ordinary = await callTool(agent, "run_ade_action", { domain: "chat", action: "respondToInput", args: answer("plain-question") });
    expect(ordinary?.isError).toBeUndefined();
    expect(respondToInput).toHaveBeenCalledTimes(1);

    // The person at a trusted client answers the consent card.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    const human = await callTool(desktop, "run_ade_action", { domain: "chat", action: "respondToInput", args: answer("consent-card") });
    expect(human?.isError).toBeUndefined();
    expect(respondToInput).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "chat-a", itemId: "consent-card" }));
  });

  it("strips a caller-supplied controllerId and holderId from mac_desktop calls", async () => {
    // `getStatus().lease.holderId` prints the human's takeover controller id to
    // any caller that can read the lane. The service prefers `controllerId` over
    // the chat id when it decides who is holding the input lease, so echoing the
    // id back would have let an agent post real input as the user. Reading it
    // stays possible; using it does not.
    setPlatform("darwin");
    const fixture = createRuntime();
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
      sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-a" } : null
    ));
    const click = vi.fn(async (args: unknown) => args);
    const getStatus = vi.fn(async () => ({ supported: true }));
    fixture.runtime.macDesktopService = { click, getStatus } as any;

    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });

    const forged = await callTool(handler, "run_ade_action", {
      domain: "mac_desktop",
      action: "click",
      args: {
        laneId: "lane-a",
        x: 10,
        y: 10,
        controllerId: "ade-window:human-takeover",
        holderId: "ade-window:human-takeover",
        mode: "real",
      },
    });
    expect(forged?.isError).toBeUndefined();
    const forwarded = click.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(forwarded).not.toHaveProperty("controllerId");
    expect(forwarded).not.toHaveProperty("holderId");
    expect(forwarded).toMatchObject({ laneId: "lane-a", chatSessionId: "chat-a" });

    // A user client keeps both: the takeover itself is driven by a controller id.
    const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(desktop, { callerId: "desktop-1", role: "cto" });
    const human = await callTool(desktop, "run_ade_action", {
      domain: "mac_desktop",
      action: "click",
      args: { laneId: "lane-a", x: 10, y: 10, controllerId: "ade-window:human-takeover" },
    });
    expect(human?.isError).toBeUndefined();
    expect(click).toHaveBeenLastCalledWith(expect.objectContaining({
      controllerId: "ade-window:human-takeover",
    }));
  });

  describe("mac_desktop for an ade process with no chat identity", () => {
    // `ade-cli:<pid>` is a person's terminal or an agent whose shell has no chat
    // environment (every OpenCode agent). It passed as a user client, so it could
    // name another chat or the human's takeover controller and act as that lease
    // holder, on any lane.
    async function setup(callerId = "ade-cli:4242") {
      setPlatform("darwin");
      const fixture = createRuntime();
      const observe = vi.fn(async (args: unknown) => args);
      const click = vi.fn(async (args: unknown) => args);
      const getStatus = vi.fn(async () => ({ supported: true }));
      const requestInputLease = vi.fn(async () => ({ granted: true }));
      fixture.runtime.macDesktopService = { observe, click, getStatus, requestInputLease } as any;
      const lane1Root = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
      const lane1Subdir = path.join(lane1Root, "packages", "app");
      fs.mkdirSync(lane1Subdir, { recursive: true });
      fs.mkdirSync(fixture.runtime.laneService.getLaneWorktreePath("lane-2"), { recursive: true });
      const shell = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(shell, { callerId, role: "agent" });
      const call = (action: string, args: Record<string, unknown>, callerRoot?: string) =>
        callTool(shell, "run_ade_action", {
          domain: "mac_desktop",
          action,
          args,
          ...(callerRoot ? { callerRoot } : {}),
        });
      return { fixture, observe, click, getStatus, requestInputLease, lane1Subdir, call };
    }
    const impersonation = {
      chatSessionId: "chat-b",
      controllerId: "ade-window:human-takeover",
      holderId: "ade-window:human-takeover",
    };

    it("binds a call made inside a lane worktree to that lane and strips who it claims to be", async () => {
      const { click, lane1Subdir, call } = await setup();
      const result = await call("click", { x: 1, y: 1, mode: "real", ...impersonation }, lane1Subdir);
      expect(result?.isError).toBeUndefined();
      const forwarded = click.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(forwarded).toMatchObject({ laneId: "lane-1" });
      expect(forwarded).not.toHaveProperty("chatSessionId");
      expect(forwarded).not.toHaveProperty("controllerId");
      expect(forwarded).not.toHaveProperty("holderId");
    });

    it("binds a socket CLI call, which arrives through the stdio proxy, the same way", async () => {
      // Every `ade` command that reaches a machine brain over its socket
      // initializes as `ade-rpc-stdio-proxy:<pid>`, not `ade-cli:<pid>`.
      const { click, lane1Subdir, call } = await setup("ade-rpc-stdio-proxy:77355");
      const result = await call("click", { x: 1, y: 1, ...impersonation }, lane1Subdir);
      expect(result?.isError).toBeUndefined();
      const forwarded = click.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(forwarded).toMatchObject({ laneId: "lane-1" });
      expect(forwarded).not.toHaveProperty("chatSessionId");
      expect(forwarded).not.toHaveProperty("controllerId");
    });

    it("refuses another lane from inside a lane worktree, naming both lanes", async () => {
      const { observe, lane1Subdir, call } = await setup();
      const refused = await call("observe", { laneId: "lane-2" }, lane1Subdir);
      expect(refused?.isError).toBe(true);
      const text = JSON.stringify(refused);
      expect(text).toContain("lane lane-1");
      expect(text).toContain("--lane lane-2 was refused");
      expect(observe).not.toHaveBeenCalled();
      // Its own lane, named, is fine.
      expect((await call("observe", { laneId: "lane-1" }, lane1Subdir))?.isError).toBeUndefined();
    });

    it("outside every lane worktree names any lane, but still as nobody", async () => {
      const { fixture, click, call } = await setup();
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ade-mac-desktop-outside-"));
      try {
        const result = await call("click", { laneId: "lane-2", x: 1, y: 1, mode: "real", ...impersonation }, outside);
        expect(result?.isError).toBeUndefined();
        const forwarded = click.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(forwarded).toMatchObject({ laneId: "lane-2", mode: "real" });
        expect(forwarded).not.toHaveProperty("chatSessionId");
        expect(forwarded).not.toHaveProperty("controllerId");
        expect(forwarded).not.toHaveProperty("holderId");
        // An acting command with no lane anywhere says how to give it one.
        const noLane = await call("click", { x: 1, y: 1 }, outside);
        expect(noLane?.isError).toBe(true);
        expect(JSON.stringify(noLane)).toContain("needs a lane");
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
      // The primary lane's worktree is the project root, where a person runs
      // `ade` to reach any lane, so standing there binds nothing.
      const rows = await fixture.runtime.laneService.list();
      fixture.runtime.laneService.list.mockResolvedValue([
        { ...rows[0], id: "lane-primary", laneType: "primary", worktreePath: fixture.runtime.projectRoot },
        ...rows,
      ]);
      click.mockClear();
      const fromRoot = await call("click", { laneId: "lane-2", x: 1, y: 1 }, fixture.runtime.projectRoot);
      expect(fromRoot?.isError).toBeUndefined();
      expect(click).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-2" }));
    });

    it("refuses the input lease, which is granted to the chat that asks", async () => {
      const { requestInputLease, lane1Subdir, call } = await setup();
      const refused = await call("requestInputLease", { chatSessionId: "chat-b" }, lane1Subdir);
      expect(refused?.isError).toBe(true);
      expect(requestInputLease).not.toHaveBeenCalled();
    });

    it.each([
      // The user's own terminal acts under its one stable holder, whatever it sent.
      ["the user's ade --role cto", { callerId: "ade-cli:4242", role: "cto" }, "someone-else", MAC_DESKTOP_USER_CLI_HOLDER_ID],
      ["the user's ade --role cto over the socket", { callerId: "ade-rpc-stdio-proxy:77355", role: "cto" }, undefined, MAC_DESKTOP_USER_CLI_HOLDER_ID],
      // An agent cannot wear that holder by naming it.
      ["an agent's ade shell with no chat", { callerId: "ade-cli:4242", role: "agent" }, MAC_DESKTOP_USER_CLI_HOLDER_ID, undefined],
      ["a bound agent", { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" }, MAC_DESKTOP_USER_CLI_HOLDER_ID, undefined],
    ] as const)("gives a trusted chat-less holder only to %s", async (_label, identity, sent, expected) => {
      const { fixture, click, lane1Subdir } = await setup();
      fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
        sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-1" } : null
      ));
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, identity);
      const result = await callTool(handler, "run_ade_action", {
        domain: "mac_desktop",
        action: "click",
        args: { laneId: "lane-1", x: 1, y: 1, mode: "real", ...(sent ? { holderId: sent } : {}) },
        callerRoot: lane1Subdir,
      });
      expect(result?.isError).toBeUndefined();
      const forwarded = click.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      if (expected) expect(forwarded.holderId).toBe(expected);
      else expect(forwarded).not.toHaveProperty("holderId");
    });

    it("leaves a desktop client and a bound agent as they were", async () => {
      const { fixture, observe, click, lane1Subdir } = await setup();
      fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
        sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-2" } : null
      ));
      const desktop = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(desktop, { callerId: "desktop-1", role: "cto" }, { clientInfo: { name: "ade-desktop-local" } });
      await callTool(desktop, "run_ade_action", {
        domain: "mac_desktop",
        action: "click",
        args: { laneId: "lane-2", x: 1, y: 1, chatSessionId: "chat-b", controllerId: "ade-window:human-takeover" },
        callerRoot: lane1Subdir,
      });
      expect(click).toHaveBeenLastCalledWith(expect.objectContaining({
        laneId: "lane-2",
        chatSessionId: "chat-b",
        controllerId: "ade-window:human-takeover",
      }));

      // A bound agent is pinned by its chat, not by where its shell stands.
      const agent = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(agent, { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
      await callTool(agent, "run_ade_action", {
        domain: "mac_desktop",
        action: "observe",
        args: {},
        callerRoot: lane1Subdir,
      });
      expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({ laneId: "lane-2", chatSessionId: "chat-a" }));
    });
  });

  describe("ios_simulator for agent callers", () => {
    // Live failure: an agent in a lane with no device read the booted
    // simulators off `ade apple devices` and ran `ade apple start --udid` on
    // one another session's test run was using. The service refuses a foreign
    // device only when it knows the caller is an agent, so that bit is the
    // RPC server's to set and never the caller's.
    async function setup() {
      const fixture = createRuntime();
      fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
        sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-2" } : null
      ));
      const deviceStart = vi.fn(async (args: unknown) => args);
      const deviceAttach = vi.fn(async (args: unknown) => args);
      const tap = vi.fn(async (args: unknown) => args);
      const getStatus = vi.fn(async (args: unknown) => args);
      fixture.runtime.iosSimulatorService = { deviceStart, deviceAttach, tap, getStatus };
      const lane1Root = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
      fs.mkdirSync(lane1Root, { recursive: true });
      const connect = async (identity: Record<string, unknown>, params: Record<string, unknown> = {}) => {
        const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
        await initialize(handler, identity, params);
        return (action: string, args: Record<string, unknown>, callerRoot?: string) =>
          callTool(handler, "run_ade_action", {
            domain: "ios_simulator",
            action,
            args,
            ...(callerRoot ? { callerRoot } : {}),
          });
      };
      return { deviceStart, deviceAttach, tap, getStatus, lane1Root, connect };
    }

    it.each([
      ["a bound agent, pinned to its chat's lane", { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" }, "lane-2", undefined, "chat-a"],
      ["an ade process with no chat, placed by its worktree", { callerId: "ade-rpc-stdio-proxy:77355", role: "agent" }, "lane-1", "lane1Root", undefined],
    ])("marks %s as an agent and refuses another lane", async (_label, identity, ownLane, root, ownChat) => {
      const { deviceStart, deviceAttach, lane1Root, connect } = await setup();
      const call = await connect(identity);
      const callerRoot = root ? lane1Root : undefined;

      // A forged `agentCaller: false` does not survive.
      // Nor does another chat's id: the agent speaks only for its own chat.
      // Nor does `source: "user"`, which would pass its input off as the person's.
      const started = await call("deviceStart", { udid: "SIM-BUSY", agentCaller: false, chatSessionId: "chat-b", source: "user" }, callerRoot);
      expect(started?.isError).toBeUndefined();
      const forwarded = deviceStart.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(forwarded).toMatchObject({ udid: "SIM-BUSY", laneId: ownLane, agentCaller: true });
      expect(forwarded.chatSessionId).toBe(ownChat);
      expect(forwarded.source).toBeUndefined();

      const refused = await call("deviceAttach", { simulator: "SIM-BUSY", laneId: "lane-3" }, callerRoot);
      expect(refused?.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain("--lane lane-3 was refused");
      expect(deviceAttach).not.toHaveBeenCalled();
    });

    it("gives an agent with no lane status and listings only", async () => {
      const { tap, getStatus, connect } = await setup();
      const call = await connect({ callerId: "ade-cli:4242", role: "agent" });
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ade-apple-outside-"));
      try {
        const refused = await call("tap", { x: 1, y: 1 }, outside);
        expect(refused?.isError).toBe(true);
        expect(JSON.stringify(refused)).toContain("needs a lane");
        expect(tap).not.toHaveBeenCalled();
        expect((await call("getStatus", {}, outside))?.isError).toBeUndefined();
        expect(getStatus).toHaveBeenCalled();
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it("leaves the desktop's device picker as it was", async () => {
      const { deviceAttach, connect } = await setup();
      const call = await connect({ callerId: "desktop-1", role: "cto" }, { clientInfo: { name: "ade-desktop-local" } });

      const attached = await call("deviceAttach", { simulator: "SIM-BUSY", laneId: "lane-3" });

      expect(attached?.isError).toBeUndefined();
      expect(deviceAttach).toHaveBeenCalledWith({ simulator: "SIM-BUSY", laneId: "lane-3" });
    });
  });

  describe("android_emulator for agent callers", () => {
    // `source: "user"` skips auto-record and draws the input as the person's,
    // so only the brain sets it; an agent's own lane and chat are the brain's too.
    // `restartAdb` drops every device's adb connection: an agent's ask is
    // refused; the person's own terminal (an ade process with no chat) may ask.
    it.each([
      ["a bound agent, pinned to its chat's lane", { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" }, "lane-2", false, "chat-a", undefined],
      ["an ade process with no chat, placed by its worktree", { callerId: "ade-rpc-stdio-proxy:77355", role: "agent" }, "lane-1", true, undefined, true],
    ])("drops the forged caller fields of %s", async (_label, identity, ownLane, fromWorktree, ownChat, restartAdb) => {
      const fixture = createRuntime();
      fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
        sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-2" } : null
      ));
      const tap = vi.fn(async (args: unknown) => args);
      const start = vi.fn(async (args: unknown) => args);
      fixture.runtime.androidEmulatorService = { tap, start };
      const lane1Root = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
      fs.mkdirSync(lane1Root, { recursive: true });
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, identity, {});
      const call = (args: Record<string, unknown>, action = "tap") => callTool(handler, "run_ade_action", {
        domain: "android_emulator",
        action,
        args,
        ...(fromWorktree ? { callerRoot: lane1Root } : {}),
      });

      const tapped = await call({ x: 10, y: 20, source: "user", agentCaller: false, chatSessionId: "chat-b" });

      expect(tapped?.isError).toBeUndefined();
      const forwarded = tap.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(forwarded).toMatchObject({ x: 10, y: 20, laneId: ownLane });
      expect(forwarded.source).toBeUndefined();
      expect(forwarded.agentCaller).toBeUndefined();
      expect(forwarded.chatSessionId).toBe(ownChat);

      // An agent's adb restart is refused, never dropped in silence.
      const started = await call({ restartAdb: true }, "start");
      expect(started?.isError).toBe(restartAdb ? undefined : true);
      expect(start).toHaveBeenCalledTimes(restartAdb ? 1 : 0);
      // The string spelling the Android domain also reads as yes.
      const startedAsText = await call({ restartAdb: "true" }, "start");
      expect(startedAsText?.isError).toBe(restartAdb ? undefined : true);
      expect(start).toHaveBeenCalledTimes(restartAdb ? 2 : 0);
      if (restartAdb) expect((start.mock.calls.at(-1)?.[0] as Record<string, unknown>).restartAdb).toBe(true);

      const refused = await call({ x: 1, y: 1, laneId: "lane-3" });
      expect(refused?.isError).toBe(true);
      expect(tap).toHaveBeenCalledTimes(1);
    });
  });

  describe("app_control for agent callers", () => {
    // App Control keeps one session per lane, owned by a chat. An agent that
    // could name another chat or lane would take over, stop or record someone
    // else's app; the service would also fall back to "some lane" when none
    // was given.
    async function setup() {
      const fixture = createRuntime();
      fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => (
        sessionId === "chat-a" ? { id: "chat-a", laneId: "lane-2" } : null
      ));
      const click = vi.fn(async (args: unknown) => args);
      const launch = vi.fn(async (args: unknown) => args);
      const screenshot = vi.fn(async (args: unknown) => args);
      const getStatus = vi.fn(async (args: unknown) => args);
      fixture.runtime.appControlService = { click, launch, screenshot, getStatus } as any;
      const noteAgentAppControlActivity = vi.fn();
      const noteAgentMacDesktopActivity = vi.fn();
      fixture.runtime.workToolsStateService = { noteAgentAppControlActivity, noteAgentMacDesktopActivity };
      const lane1Root = fixture.runtime.laneService.getLaneWorktreePath("lane-1");
      fs.mkdirSync(lane1Root, { recursive: true });
      const connect = async (identity: Record<string, unknown>, params: Record<string, unknown> = {}) => {
        const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
        await initialize(handler, identity, params);
        return (action: string, args: Record<string, unknown>, callerRoot?: string) =>
          callTool(handler, "run_ade_action", {
            domain: "app_control",
            action,
            args,
            ...(callerRoot ? { callerRoot } : {}),
          });
      };
      return { fixture, click, launch, screenshot, getStatus, noteAgentAppControlActivity, lane1Root, connect };
    }

    it.each([
      ["a bound agent, pinned to its chat's lane", { callerId: "agent-a", role: "agent", chatSessionId: "chat-a" }, "lane-2", false, "chat-a"],
      ["an ade process with no chat, placed by its worktree", { callerId: "ade-rpc-stdio-proxy:77355", role: "agent" }, "lane-1", true, undefined],
    ])("acts for %s as its own chat on its own lane, and refuses another lane", async (_label, identity, ownLane, fromWorktree, ownChat) => {
      const { launch, click, noteAgentAppControlActivity, lane1Root, connect } = await setup();
      const call = await connect(identity);
      const callerRoot = fromWorktree ? lane1Root : undefined;

      // Another chat's id does not survive: it names who owns the session.
      const launched = await call("launch", { command: "npm run dev", chatSessionId: "chat-b" }, callerRoot);
      expect(launched?.isError).toBeUndefined();
      const forwarded = launch.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(forwarded).toMatchObject({ command: "npm run dev", laneId: ownLane });
      expect(forwarded.chatSessionId).toBe(ownChat);
      // Launching drives the lane's app, so the card may float over the chat
      // that did it. A shell with no chat has no chat to float it over.
      if (ownChat) {
        expect(noteAgentAppControlActivity).toHaveBeenCalledWith({ chatSessionId: ownChat, laneId: ownLane });
      } else {
        expect(noteAgentAppControlActivity).not.toHaveBeenCalled();
      }

      const refused = await call("click", { x: 1, y: 1, laneId: "lane-3" }, callerRoot);
      expect(refused?.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain(`lane ${ownLane}`);
      expect(JSON.stringify(refused)).toContain("--lane lane-3 was refused");
      expect(click).not.toHaveBeenCalled();
    });

    it("does not float the card for reads", async () => {
      const { screenshot, noteAgentAppControlActivity, connect } = await setup();
      const call = await connect({ callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
      expect((await call("screenshot", {}))?.isError).toBeUndefined();
      expect(screenshot).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-2" }));
      expect(noteAgentAppControlActivity).not.toHaveBeenCalled();
    });

    it.each([
      ["a bound agent whose chat has no lane", { callerId: "agent-z", role: "agent", chatSessionId: "chat-z" }],
      ["an ade process outside every lane worktree", { callerId: "ade-cli:4242", role: "agent" }],
    ])("gives %s the status probe only", async (_label, identity) => {
      const { launch, getStatus, connect } = await setup();
      const call = await connect(identity);
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ade-app-control-outside-"));
      try {
        const refused = await call("launch", { command: "npm run dev" }, outside);
        expect(refused?.isError).toBe(true);
        expect(JSON.stringify(refused)).toMatch(/need(s)? a (resolvable )?lane/);
        expect(launch).not.toHaveBeenCalled();
        expect((await call("getStatus", {}, outside))?.isError).toBeUndefined();
        expect(getStatus).toHaveBeenCalled();
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it("leaves the desktop's own calls as they were", async () => {
      const { click, noteAgentAppControlActivity, connect } = await setup();
      const call = await connect({ callerId: "desktop-1", role: "cto" }, { clientInfo: { name: "ade-desktop-local" } });
      const clicked = await call("click", { x: 1, y: 1, laneId: "lane-3", chatSessionId: "chat-b" });
      expect(clicked?.isError).toBeUndefined();
      expect(click).toHaveBeenCalledWith({ x: 1, y: 1, laneId: "lane-3", chatSessionId: "chat-b" });
      expect(noteAgentAppControlActivity).not.toHaveBeenCalled();
    });

    it("binds a chat on another machine to its work copy's lane, and makes no copy for a read or a refusal", async () => {
      // `ade app-control … --machine` / `ade screen … --machine`: the caller has
      // no lane here; the copy of its code here stands in for one.
      const { fixture, click, getStatus, connect } = await setup();
      const remoteChat = { callerId: "agent-remote", role: "agent", chatSessionId: "remote:peer-1:chat-9" };
      const remoteWork = { head: "a".repeat(40), fetchRef: "main" };
      const copies = path.join(fixture.runtime.projectRoot, ".ade", "remote-work");
      const call = await connect(remoteChat);

      // Another lane here is refused.
      const otherLane = await call("click", { x: 1, y: 1, laneId: "lane-2", remoteWork });
      expect(otherLane?.isError).toBe(true);
      expect(JSON.stringify(otherLane)).toContain("--lane lane-2 was refused");
      expect(click).not.toHaveBeenCalled();

      // A lane-free read with no copy here names no lane.
      expect((await call("getStatus", { remoteWork }))?.isError).toBeUndefined();
      expect(getStatus.mock.calls.at(-1)?.[0]).not.toHaveProperty("laneId");
      // An acting call before the copy exists acts on the copy's lane, as the calling chat.
      expect((await call("click", { x: 1, y: 1, remoteWork }))?.isError).toBeUndefined();
      const clicked = click.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(isRemoteWorkLaneId(clicked.laneId as string)).toBe(true);
      expect(clicked.chatSessionId).toBe("remote:peer-1:chat-9");
      expect(fs.existsSync(copies)).toBe(false);

      // A chat on this machine cannot take a copy's lane by sending `remoteWork`.
      const local = await connect({ callerId: "agent-a", role: "agent", chatSessionId: "chat-a" });
      expect((await local("click", { x: 1, y: 1, remoteWork }))?.isError).toBe(true);
      expect(click).toHaveBeenCalledTimes(1);

      // The screen: asks a person answers with a card in a chat here, and the
      // person-only viewing actions, are refused.
      const requestInputLease = vi.fn(async (args: unknown) => args);
      const startStream = vi.fn(async () => ({ token: "secret" }));
      const screenStatus = vi.fn(async () => ({ supported: true, running: true }));
      fixture.runtime.macDesktopService = { getStatus: screenStatus, requestInputLease, startStream } as any;
      const screen = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(screen, remoteChat);
      for (const action of ["requestInputLease", "startStream"]) {
        const refused = await callTool(screen, "run_ade_action", { domain: "mac_desktop", action, args: { remoteWork } });
        expect(refused?.isError, action).toBe(true);
      }
      expect(requestInputLease).not.toHaveBeenCalled();
      expect(startStream).not.toHaveBeenCalled();
      expect(fs.existsSync(copies)).toBe(false);
    });
  });

  it("lets go of what a chat on another machine holds here at its turn end, unless a newer turn of it already called", async () => {
    // Its brain sends the release without waiting, so it can land after the
    // chat's next turn already claimed something here.
    const fixture = createRuntime();
    const owner = "remote:peer-1:chat-release";
    const iosRelease = vi.fn(async (_owner: string, _options: unknown) => ({ released: true }));
    const desktopRelease = vi.fn(async (_owner: string) => ({ released: true }));
    fixture.runtime.iosSimulatorService = { releaseIfOwnedBy: iosRelease } as any;
    fixture.runtime.macDesktopService = { releaseIfOwnedBy: desktopRelease } as any;
    fixture.runtime.androidEmulatorService = null as any;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-remote", role: "agent", chatSessionId: owner });
    const release = async (turnId: string) => (await callTool(handler, "release_remote_work_devices", { turnId })).structuredContent;
    const turn1 = "2026-11-13T10:00:00.000Z";
    const turn2 = "2026-11-13T10:05:00.000Z";
    const turn3 = "2026-11-13T10:09:00.000Z";

    // Turn 2 already called here: turn 1's late release frees nothing.
    noteExternalChatTurn(owner, turn2);
    expect(await release(turn1)).toEqual({ released: [], skipped: "newer_turn" });
    // A late call from turn 1 does not make turn 1 current again.
    noteExternalChatTurn(owner, turn1);
    expect(await release(turn1)).toMatchObject({ skipped: "newer_turn" });
    expect(iosRelease).not.toHaveBeenCalled();
    expect(desktopRelease).not.toHaveBeenCalled();

    // Turn 2's own end releases that chat's claims only; the simulator stays on.
    expect(await release(turn2)).toEqual({ released: ["simulator", "desktop"] });
    expect(iosRelease).toHaveBeenCalledWith(owner, { keepRunning: true });
    expect(desktopRelease).toHaveBeenCalledWith(owner);

    // Turn 3 calls here while turn 2's release is under way: the rest is kept.
    iosRelease.mockImplementationOnce(async () => {
      noteExternalChatTurn(owner, turn3);
      return { released: true };
    });
    expect(await release(turn2)).toEqual({ released: ["simulator"] });
    expect(desktopRelease).toHaveBeenCalledTimes(1);
  });

  it("strips a caller-supplied callerLaneId from work_tools reads", async () => {
    // `callerLaneId` IS the aggregator's ownership check, so it is never the
    // caller's to supply — including on the user-client path, where it used to
    // survive by accident.
    const fixture = createRuntime();
    const getLaneState = vi.fn(async (args: unknown) => args);
    const readObservationPreview = vi.fn(async (args: unknown) => args);
    const setActiveTool = vi.fn(() => ({ ok: true }));
    fixture.runtime.workToolsStateService = { getLaneState, setActiveTool, readObservationPreview };

    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "desktop-1", role: "agent" });
    const preview = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "readObservationPreview",
      args: { path: "/tmp/obs.png", callerLaneId: "lane-b" },
    });
    expect(preview?.isError).toBeUndefined();
    expect(readObservationPreview).toHaveBeenCalledWith({ path: "/tmp/obs.png" });

    // A user client is still unscoped otherwise — iOS, the web client and the
    // desktop all read whichever lane their UI is showing.
    const state = await callTool(handler, "run_ade_action", {
      domain: "work_tools",
      action: "getLaneState",
      args: { laneId: "lane-b" },
    });
    expect(state?.isError).toBeUndefined();
    expect(getLaneState).toHaveBeenCalledWith({ laneId: "lane-b" });
  });

  it("scopes external-sessions ADE actions to the caller's lane", async () => {
    const fixture = createRuntime();
    const ownChat = { id: "chat-1", laneId: "lane-1", chatSessionId: "chat-1" };
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-1") return ownChat;
      return null;
    });
    const lane1Cwd = path.resolve(fixture.runtime.laneService.getLaneWorktreePath("lane-1"));
    const lane2Cwd = path.resolve(fixture.runtime.laneService.getLaneWorktreePath("lane-2"));
    const outsideCwd = path.resolve(fixture.runtime.projectRoot, "..", "outside-project");
    const isInside = (parent: string, candidate: string): boolean => {
      const relative = path.relative(parent, candidate);
      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    };
    const externalRows = [
      { provider: "claude", id: "own-session", cwd: lane1Cwd, title: "Own", preview: "own" },
      { provider: "codex", id: "own-codex", cwd: lane1Cwd, title: "Own Codex", preview: "own codex" },
      { provider: "claude", id: "other-lane-session", cwd: lane2Cwd, title: "Other lane", preview: "other" },
      { provider: "claude", id: "outside-session", cwd: outsideCwd, title: "Outside", preview: "outside" },
      { provider: "codex", id: "outside-codex", cwd: outsideCwd, title: "Outside Codex", preview: "outside codex" },
    ];
    const list = vi.fn(async (args?: { providers?: string[]; scope?: string }) => {
      let rows = externalRows;
      if (args?.providers?.length) {
        rows = rows.filter((row) => args.providers!.includes(row.provider));
      }
      if (args?.scope === "project") {
        rows = rows.filter((row) => isInside(lane1Cwd, row.cwd));
      }
      return rows;
    });
    const importExternalSession = vi.fn(async (args: {
      provider: string;
      sessionId: string;
      laneId: string;
      target?: string;
      enforceLaneScopeCwd?: string;
    }) => {
      const source = externalRows.find((row) => row.provider === args.provider && row.id === args.sessionId);
      if (args.enforceLaneScopeCwd && (!source || !isInside(args.enforceLaneScopeCwd, source.cwd))) {
        throw new Error("External session import is not permitted for this lane.");
      }
      return args.target === "chat"
        ? { kind: "chat", chatSessionId: "chat-import", laneId: args.laneId }
        : {
            kind: "cli",
            sessionId: "terminal-import",
            ptyId: "pty-import",
            laneId: args.laneId,
          };
    });
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent", chatSessionId: "chat-1" });

    const listed = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "list",
      args: { scope: "all" },
    });

    expect(listed?.isError).toBeUndefined();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({
      scope: "project",
      laneId: "lane-1",
      cwd: lane1Cwd,
    }));
    expect(listed.structuredContent.result).toEqual([
      { provider: "claude", id: "own-session", cwd: lane1Cwd, title: "Own", preview: "own" },
      { provider: "codex", id: "own-codex", cwd: lane1Cwd, title: "Own Codex", preview: "own codex" },
    ]);

    const deniedOutsideCliResume = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "codex",
        sessionId: "outside-codex",
        laneId: "lane-1",
        target: "cli",
        mode: "resume",
      },
    });
    expect(deniedOutsideCliResume.isError).toBe(true);
    // Refused before the service runs: the session is not this lane's.

    const deniedOutsideCliFork = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "outside-session",
        laneId: "lane-1",
        target: "cli",
        mode: "fork",
      },
    });
    expect(deniedOutsideCliFork.isError).toBe(true);
    // Refused before the service runs: the session is not this lane's.

    const deniedOutsideChatImport = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "outside-session",
        laneId: "lane-1",
        target: "chat",
        mode: "resume",
      },
    });
    expect(deniedOutsideChatImport.isError).toBe(true);
    expect(deniedOutsideChatImport.error?.code).toBe(JsonRpcErrorCode.methodNotFound);
    expect(importExternalSession).not.toHaveBeenCalled();

    const importedOwnCliResume = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "codex",
        sessionId: "own-codex",
        laneId: "lane-1",
        target: "cli",
        mode: "resume",
      },
    });
    expect(importedOwnCliResume?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "codex",
      sessionId: "own-codex",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
      enforceLaneScopeCwd: lane1Cwd,
    });

    const importedOwnCliFork = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "own-session",
        laneId: "lane-1",
        target: "cli",
        mode: "fork",
      },
    });
    expect(importedOwnCliFork?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "own-session",
      laneId: "lane-1",
      target: "cli",
      mode: "fork",
      enforceLaneScopeCwd: lane1Cwd,
    });

    const importedOwnChat = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "own-session",
        laneId: "lane-1",
        target: "chat",
        mode: "resume",
      },
    });
    expect(importedOwnChat?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "own-session",
      laneId: "lane-1",
      target: "chat",
      mode: "resume",
      enforceLaneScopeCwd: lane1Cwd,
    });

    const deniedOtherLaneImport = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "codex",
        sessionId: "own-session",
        laneId: "lane-2",
        target: "cli",
        mode: "resume",
      },
    });
    expect(deniedOtherLaneImport.isError).toBe(true);
    expect(importExternalSession).toHaveBeenCalledTimes(3);
  });

  it("scopes external-sessions.getDetail to a session inside the caller's lane", async () => {
    const fixture = createRuntime();
    const ownChat = { id: "chat-1", laneId: "lane-1", chatSessionId: "chat-1" };
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) => {
      if (sessionId === "chat-1") return ownChat;
      return null;
    });
    const lane1Cwd = path.resolve(fixture.runtime.laneService.getLaneWorktreePath("lane-1"));
    const detail = {
      provider: "qwen",
      sessionId: "own-qwen",
      sourcePath: `${lane1Cwd}/session.json`,
      watchable: true,
      events: [],
      messages: [],
      hasOlder: false,
      olderCursor: null,
    };
    const list = vi.fn(async () => [
      { provider: "qwen", id: "own-qwen", cwd: lane1Cwd, title: "Own Qwen", preview: "own" },
      // Project scope also lists another lane's session; its id must not open.
      { provider: "qwen", id: "other-lane-qwen", cwd: path.resolve(fixture.runtime.laneService.getLaneWorktreePath("lane-2")), title: "Other", preview: "other" },
    ]);
    const getDetail = vi.fn(async () => detail);
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession: vi.fn(), getDetail };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent", chatSessionId: "chat-1" });

    const own = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "getDetail",
      args: { provider: "qwen", sessionId: "own-qwen", before: "cursor-1", extra: "drop" },
    });
    expect(own?.isError).toBeUndefined();
    expect(getDetail).toHaveBeenCalledWith({
      provider: "qwen",
      sessionId: "own-qwen",
      before: "cursor-1",
    });

    const denied = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "getDetail",
      args: { provider: "grok", sessionId: "outside-grok" },
    });
    expect(denied.isError).toBe(true);
    expect(denied.error?.code).toBe(JsonRpcErrorCode.methodNotFound);
    const otherLane = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "getDetail",
      args: { provider: "qwen", sessionId: "other-lane-qwen" },
    });
    expect(otherLane.isError).toBe(true);
    expect(otherLane.error?.code).toBe(JsonRpcErrorCode.methodNotFound);
    expect(getDetail).toHaveBeenCalledTimes(1);
  });

  it("keeps a primary-lane agent out of child lanes' external sessions", async () => {
    const fixture = createRuntime();
    const lane1Cwd = path.resolve(fixture.runtime.laneService.getLaneWorktreePath("lane-1"));
    const projectRoot = path.dirname(path.dirname(path.dirname(lane1Cwd)));
    // Real session folders exist; the owner check resolves symlinks (macOS /var).
    for (const dir of [path.join(projectRoot, "apps"), lane1Cwd, path.join(projectRoot, ".ade", "worktrees", "gone")]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const lanes = await fixture.runtime.laneService.list({});
    const primary = { ...lanes[0], id: "lane-primary", laneType: "primary", worktreePath: projectRoot };
    fixture.runtime.laneService.list.mockImplementation(async () => [primary, ...lanes]);
    fixture.runtime.laneService.getLaneWorktreePath.mockImplementation((laneId: string) =>
      laneId === "lane-primary" ? projectRoot : lanes.find((lane: { id: string }) => lane.id === laneId)?.worktreePath);
    fixture.runtime.sessionService.get.mockImplementation((sessionId: string) =>
      sessionId === "chat-p" ? { id: "chat-p", laneId: "lane-primary", chatSessionId: "chat-p" } : null);
    const list = vi.fn(async (args?: { sessionId?: string }) => [
      { provider: "qwen", id: "root-qwen", cwd: path.join(projectRoot, "apps"), title: "Root", preview: "root" },
      // Tracked by an ADE terminal: only an exact lookup returns it.
      ...(args?.sessionId === "tracked-qwen"
        ? [{ provider: "qwen", id: "tracked-qwen", cwd: path.join(projectRoot, "apps"), title: "Tracked", preview: "tracked" }]
        : []),
      { provider: "qwen", id: "child-qwen", cwd: lane1Cwd, title: "Child", preview: "child" },
      { provider: "qwen", id: "removed-qwen", cwd: path.join(projectRoot, ".ade", "worktrees", "gone"), title: "Gone", preview: "gone" },
    ]);
    const getDetail = vi.fn(async () => ({ provider: "qwen", id: "root-qwen", events: [], messages: [] }));
    const importExternalSession = vi.fn(async () => ({ kind: "chat", chatSessionId: "chat-copy", laneId: "lane-primary" }));
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession, getDetail };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-p", role: "agent", chatSessionId: "chat-p" });

    const listed = await callTool(handler, "run_ade_action", { domain: "external-sessions", action: "list", args: {} });
    expect(JSON.stringify(listed)).toContain("root-qwen");
    expect(JSON.stringify(listed)).not.toContain("child-qwen");
    expect(JSON.stringify(listed)).not.toContain("removed-qwen");
    for (const sessionId of ["child-qwen", "removed-qwen"]) {
      const denied = await callTool(handler, "run_ade_action", {
        domain: "external-sessions",
        action: "getDetail",
        args: { provider: "qwen", sessionId },
      });
      expect(denied.isError).toBe(true);
    }
    const own = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "getDetail",
      args: { provider: "qwen", sessionId: "root-qwen" },
    });
    expect(own?.isError).toBeUndefined();
    expect(getDetail).toHaveBeenCalledTimes(1);
    // A chat copy moves the transcript into this lane; it needs ownership too.
    const copied = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: { provider: "qwen", sessionId: "child-qwen", target: "chat", mode: "fork" },
    });
    expect(copied.isError).toBe(true);
    expect(importExternalSession).not.toHaveBeenCalled();
    const tracked = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: { provider: "qwen", sessionId: "tracked-qwen", target: "cli", mode: "resume" },
    });
    expect(tracked?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledTimes(1);
  });

  it("allows CTO callers to use unscoped external-sessions ADE actions", async () => {
    const fixture = createRuntime();
    const list = vi.fn(async () => [
      { provider: "claude", id: "outside-session", cwd: "/tmp/outside", title: "Outside", preview: "outside" },
    ]);
    const importExternalSession = vi.fn(async (args: { laneId: string }) => ({
      kind: "cli",
      sessionId: "terminal-import",
      ptyId: "pty-import",
      laneId: args.laneId,
    }));
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "cto-1", role: "cto" });

    const listed = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "list",
      args: { scope: "all", limit: 10 },
    });
    expect(listed?.isError).toBeUndefined();
    expect(list).toHaveBeenCalledWith({ scope: "all", limit: 10 });
    expect(listed.structuredContent.result).toEqual([
      { provider: "claude", id: "outside-session", cwd: "/tmp/outside", title: "Outside", preview: "outside" },
    ]);

    const imported = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "outside-session",
        laneId: "lane-2",
        target: "cli",
        mode: "resume",
      },
    });
    expect(imported?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "claude",
      sessionId: "outside-session",
      laneId: "lane-2",
      target: "cli",
      mode: "resume",
    });

    const importedChat = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "claude",
        sessionId: "outside-session",
        laneId: "lane-2",
        target: "chat",
        mode: "resume",
      },
    });
    expect(importedChat?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenLastCalledWith({
      provider: "claude",
      sessionId: "outside-session",
      laneId: "lane-2",
      target: "chat",
      mode: "resume",
    });
  });

  // Discovery for a provider whose CLI is missing now throws instead of
  // returning [], and `ade actions run external-sessions.list` is the only way
  // an agent reaches it. The message has to survive to the CLI's stderr as a
  // normal action failure, because the alternative an agent sees is a stack
  // trace it cannot act on.
  it("reports a failed external-session discovery as a readable action error", async () => {
    const fixture = createRuntime();
    const list = vi.fn(async () => {
      throw new Error("OpenCode CLI not found: install `opencode` to import its sessions.");
    });
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession: vi.fn() };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "cto-1", role: "cto" });

    const listed = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "list",
      args: { providers: ["opencode"], scope: "all" },
    });

    expect(listed.isError).toBe(true);
    expect(listed.error.message).toBe(
      "OpenCode CLI not found: install `opencode` to import its sessions.",
    );
  });

  it("allows the unbound ade CLI to use explicit-lane external-session actions", async () => {
    const fixture = createRuntime();
    const persistedSession = {
      id: "terminal-import",
      ptyId: "pty-import",
      laneId: "lane-2",
      title: "Imported Codex session",
    };
    const list = vi.fn(async () => [
      { provider: "codex", id: "outside-session", cwd: "/tmp/outside", title: "Outside", preview: "outside" },
    ]);
    const importExternalSession = vi.fn(async (args: { laneId: string }) => ({
      kind: "cli" as const,
      sessionId: persistedSession.id,
      ptyId: persistedSession.ptyId,
      laneId: args.laneId,
      session: persistedSession,
    }));
    (fixture.runtime as any).externalSessionsService = { list, importExternalSession };
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "ade-cli:4242", role: "agent" });

    const listed = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "list",
      args: { scope: "all", limit: 10 },
    });
    expect(listed?.isError).toBeUndefined();
    expect(list).toHaveBeenCalledWith({ scope: "all", limit: 10 });

    const imported = await callTool(handler, "run_ade_action", {
      domain: "external-sessions",
      action: "import",
      args: {
        provider: "codex",
        sessionId: "outside-session",
        laneId: "lane-2",
        target: "cli",
        mode: "resume",
      },
    });
    expect(imported?.isError).toBeUndefined();
    expect(importExternalSession).toHaveBeenCalledWith({
      provider: "codex",
      sessionId: "outside-session",
      laneId: "lane-2",
      target: "cli",
      mode: "resume",
    });
    expect(imported.structuredContent.result).toEqual({
      kind: "cli",
      sessionId: "terminal-import",
      ptyId: "pty-import",
      laneId: "lane-2",
      session: persistedSession,
    });
  });

  it("keeps explicit chat ADE actions available to unbound external CLI callers", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "external-cli", role: "external" });

    const read = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "readTranscript",
      args: { sessionId: "chat-2", limit: 10 },
    });
    expect(read?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.getChatTranscript).toHaveBeenCalledWith({
      sessionId: "chat-2",
      limit: 10,
      maxChars: 8_000,
    });

    const send = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "sendMessage",
      args: { sessionId: "chat-2", text: "external write" },
    });
    expect(send?.isError).toBeUndefined();
    expect(fixture.runtime.agentChatService.sendMessage).toHaveBeenCalledWith({
      sessionId: "chat-2",
      text: "external write",
    });

    const scheduledWorkList = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "listScheduledWork",
      args: { sessionId: "chat-2", includeTerminal: true },
    });
    expect(scheduledWorkList.isError).toBe(true);
    expect(fixture.runtime.agentChatService.listScheduledWork).not.toHaveBeenCalled();

    const scheduledWorkCreate = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "createScheduledWork",
      args: { sessionId: "chat-2", cron: "0 * * * *", prompt: "Check CI." },
    });
    expect(scheduledWorkCreate.isError).toBe(true);
    expect(fixture.runtime.agentChatService.createScheduledWork).not.toHaveBeenCalled();

    const scheduledWorkState = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getScheduledWorkState",
      args: { sessionId: "chat-2" },
    });
    expect(scheduledWorkState.isError).toBe(true);
    expect(fixture.runtime.agentChatService.getScheduledWorkState).not.toHaveBeenCalled();

    const scheduledWorkPause = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "setScheduledWorkPaused",
      args: { sessionId: "chat-2", paused: true },
    });
    expect(scheduledWorkPause.isError).toBe(true);
    expect(fixture.runtime.agentChatService.setScheduledWorkPaused).not.toHaveBeenCalled();

    const scheduledWorkCancel = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "cancelScheduledWork",
      args: { sessionId: "chat-2", scheduleId: "wake-2" },
    });
    expect(scheduledWorkCancel.isError).toBe(true);
    expect(fixture.runtime.agentChatService.cancelScheduledWork).not.toHaveBeenCalled();
  });

  it("keeps explicit raw chat history available to unbound ade CLI callers", async () => {
    const fixture = createRuntime();
    const getChatEventHistoryPage = vi.fn(async (
      sessionId: string,
      options: { beforeOffset: number },
    ) => ({
      sessionId,
      events: [],
      startOffset: options.beforeOffset,
      hasMore: options.beforeOffset > 0,
      sessionFound: true,
    }));
    (fixture.runtime.agentChatService as any).getChatEventHistoryPage = getChatEventHistoryPage;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "ade-cli:4242", role: "agent" });

    const historyPage = await callTool(handler, "run_ade_action", {
      domain: "chat",
      action: "getChatEventHistoryPage",
      args: { sessionId: "chat-2", beforeOffset: 4_096, maxBytes: 65_536 },
    });

    expect(historyPage?.isError).toBeUndefined();
    expect(getChatEventHistoryPage).toHaveBeenCalledWith("chat-2", {
      beforeOffset: 4_096,
      maxBytes: 65_536,
    });
  });

  it("rejects run_ade_action when the action is not a callable on the domain service", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "git",
      action: "nonexistent_action",
      args: { laneId: "lane-1" },
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
      "Action 'git.nonexistent_action' is not callable.",
    );
  });

  it("rejects run_ade_action for the removed review domain without crashing", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "review",
      action: "startRun",
      args: { target: { mode: "lane_diff", laneId: "lane-1" } },
    });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.error ?? response.structuredContent ?? {})).toContain(
      "Domain 'review' is unavailable in this runtime.",
    );
  });

  it("reads ADE action status snapshots across operation/test/chat/pr", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "get_ade_action_status", {
      operationId: "op-1",
      testRunId: "test-run-1",
      chatSessionId: "chat-1",
      prId: "pr-1",
    });
    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.operation.id).toBe("op-1");
    expect(response.structuredContent.testRun.id).toBe("test-run-1");
    expect(response.structuredContent.chatSession.sessionId).toBe("chat-1");
    expect(response.structuredContent.pr.health.prId).toBe("pr-1");
    expect(typeof response.structuredContent.hash).toBe("string");
    expect(response.structuredContent.changed).toBe(true);

    const unchanged = await callTool(handler, "get_ade_action_status", {
      operationId: "op-1",
      testRunId: "test-run-1",
      chatSessionId: "chat-1",
      prId: "pr-1",
      previousHash: response.structuredContent.hash,
      waitForMs: 0,
    });
    expect(unchanged?.isError).toBeUndefined();
    expect(unchanged.structuredContent.changed).toBe(false);
  });

  it("lets agent callers stash lane changes", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "stash_push", {
      laneId: "lane-1",
      message: "pre-rebase",
      includeUntracked: true,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.stashPush).toHaveBeenCalledWith({
      laneId: "lane-1",
      message: "pre-rebase",
      includeUntracked: true,
    });
    expect(fixture.runtime.gitService.listStashes).toHaveBeenCalledWith({ laneId: "lane-1" });
    expect(response.structuredContent.latest.ref).toBe("stash@{0}");
  });

  it("lists lane stashes for agent callers", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const response = await callTool(handler, "list_stashes", {
      laneId: "lane-1",
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.listStashes).toHaveBeenCalledWith({ laneId: "lane-1" });
    expect(response.structuredContent.count).toBe(1);
  });

  it("passes stash oid through destructive stash tools", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "agent-1", role: "agent" });

    const pop = await callTool(handler, "stash_pop", {
      laneId: "lane-1",
      stashRef: "stash@{0}",
      stashOid: "oid-0",
    });
    const drop = await callTool(handler, "stash_drop", {
      laneId: "lane-1",
      stashRef: "stash@{0}",
      stashOid: "oid-0",
    });

    expect(pop?.isError).toBeUndefined();
    expect(drop?.isError).toBeUndefined();
    expect(fixture.runtime.gitService.stashPop).toHaveBeenCalledWith({
      laneId: "lane-1",
      stashRef: "stash@{0}",
      stashOid: "oid-0",
    });
    expect(fixture.runtime.gitService.stashDrop).toHaveBeenCalledWith({
      laneId: "lane-1",
      stashRef: "stash@{0}",
      stashOid: "oid-0",
    });
  });

  it("returns resources for lane status/conflicts", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const result = (await handler({ jsonrpc: "2.0", id: 4, method: "ade/resources/list", params: {} })) as any;
    const uris = (result.resources ?? []).map((entry: any) => entry.uri);

    expect(uris).toContain("ade://lane/lane-1/status");
    expect(uris).toContain("ade://lane/lane-1/conflicts");
    expect(uris.some((u: string) => u.startsWith("ade://pack/"))).toBe(false);
  });

  it("reads lane/status resource with the correct URI parser semantics", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const result = (await handler({
      jsonrpc: "2.0",
      id: 5,
      method: "ade/resources/read",
      params: { uri: "ade://lane/lane-1/status" }
    })) as any;

    const payload = JSON.parse(result.contents[0].text);
    expect(payload.lane.id).toBe("lane-1");
    expect(payload.rebaseStatus).toBe("idle");
  });

  it("does not record operation metadata for read-only action calls", async () => {
    const { runtime, operationStart, operationFinish } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "list_lanes", {});

    expect(response.isError).toBeUndefined();
    expect(operationStart).not.toHaveBeenCalled();
    expect(operationFinish).not.toHaveBeenCalled();
  });

  // ---------- Rate limit tests ----------

  afterEach(() => {
    _resetGlobalAskUserRateLimit();
  });

  it("enforces global ask_user rate limit across sessions", async () => {
    _resetGlobalAskUserRateLimit();

    // Create two independent sessions (simulating session recycling)
    const fixture1 = createRuntime();
    const handler1 = createAdeRpcRequestHandler({ runtime: fixture1.runtime, serverVersion: "test" });
    await initialize(handler1, { callerId: "chat-1", role: "agent", chatSessionId: "chat-1" });

    const fixture2 = createRuntime();
    const handler2 = createAdeRpcRequestHandler({ runtime: fixture2.runtime, serverVersion: "test" });
    await initialize(handler2, { callerId: "chat-2", role: "agent", chatSessionId: "chat-2" });

    // Fire 6 calls from session 1 (per-session limit)
    for (let i = 0; i < 6; i++) {
      const r = await callTool(handler1, "ask_user", {
        title: `Question ${i}`,
        body: `Body ${i}`
      });
      expect(r?.isError).toBeUndefined();
    }

    // Session 1 should be rate-limited (per-session: 6/min)
    const overLimit = await callTool(handler1, "ask_user", {
      title: "Over limit",
      body: "Should fail"
    });
    expect(overLimit.isError).toBe(true);
    expect(JSON.stringify(overLimit.structuredContent ?? {})).toContain("rate limit");

    // Session 2 can still fire up to its per-session limit (6)
    // but global limit is 20, so with 6 from session 1, session 2 can do 6 more
    for (let i = 0; i < 6; i++) {
      const r = await callTool(handler2, "ask_user", {
        title: `S2 Question ${i}`,
        body: `S2 Body ${i}`
      });
      expect(r?.isError).toBeUndefined();
    }
  });

  // ---------- Issue 3: Coverage for previously untested tools ----------

  it("routes get_lane_status and returns lane/diff/conflict info", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "get_lane_status", { laneId: "lane-1" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.lane.id).toBe("lane-1");
    expect(response.structuredContent.diff).toBeDefined();
    expect(response.structuredContent.rebaseStatus).toBe("idle");
    expect(fixture.runtime.diffService.getChanges).toHaveBeenCalledWith("lane-1", { includeNumstat: false });
    expect(fixture.runtime.conflictService.getLaneStatus).toHaveBeenCalledWith({ laneId: "lane-1" });
  });

  it("projects projectless Linear lane issues and link rows instead of dropping them", async () => {
    const fixture = createRuntime();
    const projectlessIssue = {
      id: "issue-69",
      identifier: "ADE-69",
      title: "Projectless issue linked to a lane",
      description: null,
      url: "https://linear.app/ade-linear/issue/ADE-69/projectless",
      projectId: "",
      projectSlug: "",
      projectName: null,
      teamId: "team-ade",
      teamKey: "ADE",
      teamName: "ADE",
      stateId: "state-backlog",
      stateName: "Backlog",
      stateType: "backlog",
      priority: 2,
      priorityLabel: "high",
      labels: ["bug"],
      assigneeId: null,
      assigneeName: null,
      creatorId: null,
      creatorName: null,
      dueDate: null,
      estimate: null,
      branchName: "ade-69-projectless",
      createdAt: "2026-05-31T08:32:17.115Z",
      updatedAt: "2026-05-31T08:32:17.115Z",
    };
    (fixture.runtime.laneService.list as any).mockResolvedValueOnce([
      {
        id: "lane-1",
        name: "ADE-69 Projectless issue linked to a lane",
        laneType: "worktree",
        parentLaneId: null,
        baseRef: "main",
        branchRef: "ade-69-projectless",
        worktreePath: "/tmp/project/.ade/worktrees/ade-69",
        archivedAt: null,
        stackDepth: 0,
        linearIssue: projectlessIssue,
        linearIssueLinks: [
          {
            id: "link-69",
            laneId: "lane-1",
            issue: projectlessIssue,
            role: "primary",
            source: "lane_create",
            includeInPr: true,
            closeOnMerge: false,
            evidence: null,
            createdAt: "2026-05-31T08:32:17.115Z",
            updatedAt: "2026-05-31T08:32:17.115Z",
          },
        ],
        status: { dirty: false, ahead: 0, behind: 0 },
      },
    ]);
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "get_lane_status", { laneId: "lane-1" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.lane.linearIssue).toMatchObject({
      id: "issue-69",
      identifier: "ADE-69",
      projectId: "",
      projectSlug: "",
    });
    expect(response.structuredContent.lane.linearIssueLinks).toEqual([
      expect.objectContaining({
        id: "link-69",
        role: "primary",
        source: "lane_create",
        issue: expect.objectContaining({ identifier: "ADE-69", projectId: "" }),
      }),
    ]);
  });

  it("routes check_conflicts with a single laneId", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "check_conflicts", { laneId: "lane-1" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.assessment).toBeDefined();
    expect(fixture.runtime.conflictService.runPrediction).toHaveBeenCalledWith(
      expect.objectContaining({ laneId: "lane-1" })
    );
  });

  it("routes create_lane with authorization and returns lane summary", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "create_lane", { name: "new-feature" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.lane.id).toBe("lane-new");
    expect(response.structuredContent.lane.name).toBe("new-feature");
    expect(fixture.runtime.laneService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "new-feature" })
    );
  });

  it("create_lane refuses an unknown template before any lane exists, and returns a failed setup with the lane", async () => {
    const fixture = createRuntime();
    (fixture.runtime as any).laneTemplateService = {
      getTemplate: vi.fn((templateId: string) => (templateId === "web" ? { id: "web", name: "Web" } : null)),
      getDefaultTemplateId: vi.fn(() => "web"),
    };
    (fixture.runtime as any).laneEnvironmentService = {};
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "coord-1", role: "agent" });

    // A typo must not leave a lane behind: the check runs before creation.
    const refused = await callTool(handler, "create_lane", { name: "typo", templateId: "nope" });
    expect(refused?.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("nope");
    expect(fixture.runtime.laneService.create).not.toHaveBeenCalled();

    // The default template is used, and a setup that fails is reported next to
    // the lane rather than thrown, so the caller still learns the lane's id.
    const created = await callTool(handler, "create_lane", { name: "new-feature" });
    expect(created?.isError).toBeUndefined();
    expect(created.structuredContent.lane.id).toBe("lane-new");
    expect(created.structuredContent.setup.templateId).toBe("web");
    expect(typeof created.structuredContent.setup.error).toBe("string");

    const plain = await callTool(handler, "create_lane", { name: "plain", templateId: "nope", skipSetup: true });
    expect(plain?.isError).toBeUndefined();
    expect(plain.structuredContent.setup).toBeUndefined();
  });

  it("records usage for run_ade_action lane.create", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "run_ade_action", {
      domain: "lane",
      action: "create",
      args: { name: "action-lane" },
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "action-lane" })
    );
    expect(fixture.runtime.db.run).toHaveBeenCalledWith(
      expect.stringContaining("insert into usage_events"),
      expect.arrayContaining(["lanes.create"]),
    );
  });

  it("passes a lane start through create_lane and refuses an invalid one before creating", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const invalid = await callTool(handler, "create_lane", { name: "bad", start: { from: "branch", on: "local" } });
    expect(invalid?.isError).toBe(true);
    expect(fixture.runtime.laneService.create).not.toHaveBeenCalled();

    const response = await callTool(handler, "create_lane", {
      name: "from-develop",
      start: { from: "branch", branch: "origin/develop", on: "local" },
    });
    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "from-develop", start: { from: "branch", branch: "develop", on: "local" } }),
    );
  });

  it("passes branch and Linear issue data through create_lane", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    const linearIssue = {
      id: "issue-1",
      identifier: "ADE-123",
      title: "Create linked lane",
      description: null,
      url: "https://linear.app/ade/issue/ADE-123/create-linked-lane",
      projectId: "project-1",
      projectSlug: "ade",
      projectName: "ADE",
      teamId: "team-1",
      teamKey: "ADE",
      teamName: "ADE",
      stateId: "state-1",
      stateName: "Todo",
      stateType: "unstarted",
      priority: 2,
      priorityLabel: "high",
      labels: ["desktop"],
      assigneeId: null,
      assigneeName: null,
      creatorId: null,
      creatorName: null,
      dueDate: null,
      estimate: null,
      branchName: "ade-123-create-linked-lane",
      createdAt: "2026-05-08T00:00:00.000Z",
      updatedAt: "2026-05-08T00:00:00.000Z",
      secretToken: "do-not-forward",
    };

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "create_lane", {
      name: "new-feature",
      branchName: "ade-123-create-linked-lane",
      linearIssue,
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "new-feature",
        branchName: "ade-123-create-linked-lane",
        linearIssue: expect.objectContaining({
          id: "issue-1",
          identifier: "ADE-123",
          title: "Create linked lane",
          projectId: "project-1",
          priorityLabel: "high",
        }),
      })
    );
    expect((fixture.runtime.laneService.create as any).mock.calls[0][0].linearIssue).not.toHaveProperty("secretToken");
  });

  it("accepts projectless Linear issue data when creating a linked lane", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "create_lane", {
      name: "projectless-linear-lane",
      linearIssue: {
        id: "issue-projectless",
        identifier: "ADE-69",
        title: "Projectless Linear issue",
        description: null,
        url: null,
        projectId: "",
        projectSlug: "",
        projectName: null,
        teamId: "team-ade",
        teamKey: "ADE",
        teamName: "ADE",
        stateId: "state-backlog",
        stateName: "Backlog",
        stateType: "backlog",
        priority: 2,
        priorityLabel: "high",
        labels: [],
        assigneeId: null,
        assigneeName: null,
        creatorId: null,
        creatorName: null,
        dueDate: null,
        estimate: null,
        createdAt: "2026-05-31T08:32:17.115Z",
        updatedAt: "2026-05-31T08:32:17.115Z",
      },
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.laneService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        linearIssue: expect.objectContaining({
          identifier: "ADE-69",
          projectId: "",
          projectSlug: "",
        }),
      }),
    );
  });

  it("routes rebase_lane with authorization", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "rebase_lane", {
      laneId: "lane-1",
    });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.conflictService.rebaseLane).toHaveBeenCalledWith({ laneId: "lane-1" });
  });

  it("suggests stash or commit tools when rebase_lane is blocked by a dirty worktree", async () => {
    const fixture = createRuntime();
    fixture.runtime.conflictService.rebaseLane = vi.fn(async () => ({
      laneId: "lane-1",
      success: false,
      conflictingFiles: [],
      error: "Worktree has uncommitted changes. Commit or stash before rebasing.",
    }));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "rebase_lane", {
      laneId: "lane-1",
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      success: false,
      suggestedNextAction: "stash_or_commit_dirty_worktree",
      suggestedTools: ["stash_push", "commit_changes"],
    });
  });

  it("routes get_pr_health as a read-only tool", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "get_pr_health", { prId: "pr-123" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.prId).toBe("pr-123");
    expect(fixture.runtime.prService.getPrHealth).toHaveBeenCalledWith("pr-123");
  });

  it("routes pr_get_checks as a read-only tool", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "pr_get_checks", { prId: "pr-123" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent).toEqual(
      expect.objectContaining({
        success: true,
        prId: "pr-123",
      }),
    );
    expect(response.structuredContent.checks[0]).toEqual(
      expect.objectContaining({
        name: "ci / unit",
        status: "completed",
        conclusion: "success",
      }),
    );
    expect(fixture.runtime.prService.getChecks).toHaveBeenCalledWith("pr-123");
  });

  it("routes pr_get_review_comments with actionable review context", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "pr_get_review_comments", { prId: "pr-123" });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.summary).toEqual(
      expect.objectContaining({
        totalComments: 1,
        actionableComments: 2,
        actionableReviewThreadCount: 1,
        reviewsRequiringChanges: 1,
        checksStatus: "passing",
      }),
    );
    expect(response.structuredContent.comments[0]).toEqual(
      expect.objectContaining({
        author: "reviewer",
        body: "Please fix the loading state.",
      }),
    );
    expect(response.structuredContent.reviewThreads[0]).toEqual(
      expect.objectContaining({
        id: "thread-1",
        path: "src/index.ts",
        line: 12,
      }),
    );
    expect(fixture.runtime.prService.getComments).toHaveBeenCalledWith("pr-123");
    expect(fixture.runtime.prService.getReviews).toHaveBeenCalledWith("pr-123");
    expect(fixture.runtime.prService.getChecks).toHaveBeenCalledWith("pr-123");
    expect(fixture.runtime.prService.getReviewThreads).toHaveBeenCalledWith("pr-123");
  });

  it("routes pr_rerun_failed_checks, pr_reply_to_review_thread, and pr_resolve_review_thread", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);

    const rerunResponse = await callTool(handler, "pr_rerun_failed_checks", { prId: "pr-123" });
    expect(rerunResponse?.isError).toBeUndefined();
    expect(fixture.runtime.prService.rerunChecks).toHaveBeenCalledWith({ prId: "pr-123" });

    const replyResponse = await callTool(handler, "pr_reply_to_review_thread", {
      prId: "pr-123",
      threadId: "thread-1",
      body: "Fixed.",
    });
    expect(replyResponse?.isError).toBeUndefined();
    expect(replyResponse.structuredContent.comment).toEqual(
      expect.objectContaining({
        body: "Reply to thread-1",
      }),
    );
    expect(fixture.runtime.prService.replyToReviewThread).toHaveBeenCalledWith({
      prId: "pr-123",
      threadId: "thread-1",
      body: "Fixed.",
    });

    const resolveResponse = await callTool(handler, "pr_resolve_review_thread", {
      prId: "pr-123",
      threadId: "thread-1",
    });
    expect(resolveResponse?.isError).toBeUndefined();
    expect(resolveResponse.structuredContent).toEqual(
      expect.objectContaining({
        success: true,
        prId: "pr-123",
        threadId: "thread-1",
      }),
    );
    expect(fixture.runtime.prService.resolveReviewThread).toHaveBeenCalledWith({
      prId: "pr-123",
      threadId: "thread-1",
    });
  });

  it("get_lane_status returns error for unknown lane", async () => {
    const fixture = createRuntime();
    fixture.runtime.laneService.list = vi.fn(async () => []);
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler);
    const response = await callTool(handler, "get_lane_status", { laneId: "nonexistent" });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.structuredContent ?? {})).toContain("Lane not found");
  });

  it("run_tests requires either suiteId or command", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { callerId: "coord-1", role: "agent" });
    const response = await callTool(handler, "run_tests", { laneId: "lane-1" });

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.structuredContent ?? {})).toContain("suiteId or command");
  });

  // ---------- Observation Tools ----------



  it("routes stream_events to eventBuffer.drain", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", { cursor: 0, limit: 50 });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.events).toHaveLength(1);
    expect(response.structuredContent.nextCursor).toBe(1);
    expect(response.structuredContent.hasMore).toBe(false);
    expect(fixture.runtime.eventBuffer.drain).toHaveBeenCalledWith(0, 50);
  });








  // ---------- Evaluation Tools ----------






  // ---------- Event Streaming Tests ----------

  it("stream_events returns events after cursor", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", { cursor: 5, limit: 100 });

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.eventBuffer.drain).toHaveBeenCalledWith(5, 100);
    // The drain mock returns cursor + 1 as the event id
    expect(response.structuredContent.events[0].id).toBe(6);
    expect(response.structuredContent.nextCursor).toBe(6);
  });

  it("stream_events with empty drain returns same cursor", async () => {
    const fixture = createRuntime();
    // Override drain to return empty events
    fixture.runtime.eventBuffer.drain = vi.fn((cursor: number) => ({
      events: [],
      nextCursor: cursor,
      hasMore: false
    }));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", { cursor: 10 });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.events).toHaveLength(0);
    expect(response.structuredContent.nextCursor).toBe(10);
    expect(response.structuredContent.hasMore).toBe(false);
  });

  it("stream_events respects category filter", async () => {
    const fixture = createRuntime();
    // Return events with different categories
    fixture.runtime.eventBuffer.drain = vi.fn((cursor: number, _limit?: number, options?: EventBufferDrainOptions) => applyDrainFilter(options, {
      events: [
        { id: cursor + 1, timestamp: new Date().toISOString(), category: "orchestrator", payload: { type: "step_started" } },
        { id: cursor + 2, timestamp: new Date().toISOString(), category: "runtime", payload: { type: "terminal_session_changed" } },
        { id: cursor + 3, timestamp: new Date().toISOString(), category: "orchestrator", payload: { type: "step_completed" } }
      ],
      nextCursor: cursor + 3,
      hasMore: false
    }));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", {
      cursor: 0,
      limit: 100,
      category: "orchestrator"
    });

    expect(response?.isError).toBeUndefined();
    // Should only return orchestrator events (2 out of 3)
    expect(response.structuredContent.events).toHaveLength(2);
    expect(response.structuredContent.events.every((e: any) => e.category === "orchestrator")).toBe(true);
  });

  it("stream_events supports the PTY category", async () => {
    const fixture = createRuntime();
    fixture.runtime.eventBuffer.drain = vi.fn((cursor: number, _limit?: number, options?: EventBufferDrainOptions) => applyDrainFilter(options, {
      events: [
        { id: cursor + 1, timestamp: new Date().toISOString(), category: "runtime", payload: { type: "terminal_session_changed" } },
        { id: cursor + 2, timestamp: new Date().toISOString(), category: "pty", payload: { type: "pty_data", event: { sessionId: "session-1", data: "hi" } } },
        { id: cursor + 3, timestamp: new Date().toISOString(), category: "pty", payload: { type: "pty_exit", event: { sessionId: "session-1", exitCode: 0 } } },
      ],
      nextCursor: cursor + 3,
      hasMore: false,
    }));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", {
      cursor: 0,
      limit: 100,
      category: "pty",
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.events).toHaveLength(2);
    expect(response.structuredContent.events.every((event: any) => event.category === "pty")).toBe(true);
    expect(response.structuredContent.nextCursor).toBe(3);
  });

  it("stream_events returns runtime validation contract events when requested", async () => {
    const fixture = createRuntime();
    fixture.runtime.eventBuffer.drain = vi.fn((cursor: number, _limit?: number, options?: EventBufferDrainOptions) => applyDrainFilter(options, {
      events: [
        {
          id: cursor + 1,
          timestamp: new Date().toISOString(),
          category: "runtime",
          payload: {
            type: "validation_contract_unfulfilled",
            runId: "run-1",
            stepId: "step-1"
          }
        },
        {
          id: cursor + 2,
          timestamp: new Date().toISOString(),
          category: "runtime",
          payload: {
            type: "validation_self_check_reminder",
            runId: "run-1",
            stepId: "step-2"
          }
        },
        {
          id: cursor + 3,
          timestamp: new Date().toISOString(),
          category: "runtime",
          payload: {
            type: "validation_gate_blocked",
            runId: "run-1",
            stepId: null
          }
        },
        {
          id: cursor + 4,
          timestamp: new Date().toISOString(),
          category: "pty",
          payload: { type: "pty_exit" }
        }
      ],
      nextCursor: cursor + 4,
      hasMore: false
    }));
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", {
      cursor: 0,
      limit: 100,
      category: "runtime"
    });

    expect(response?.isError).toBeUndefined();
    expect(response.structuredContent.events).toHaveLength(3);
    expect(response.structuredContent.events.every((e: any) => e.category === "runtime")).toBe(true);
    const eventTypes = response.structuredContent.events.map((event: any) => event.payload?.type);
    expect(eventTypes).toContain("validation_contract_unfulfilled");
    expect(eventTypes).toContain("validation_self_check_reminder");
    expect(eventTypes).toContain("validation_gate_blocked");
  });

  it("stream_events defaults cursor to 0 and limit to 100", async () => {
    const fixture = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });

    await initialize(handler, { role: "external" });
    const response = await callTool(handler, "stream_events", {});

    expect(response?.isError).toBeUndefined();
    expect(fixture.runtime.eventBuffer.drain).toHaveBeenCalledWith(0, 100);
  });

  describe("resolveComputerUseOwners explicit ownerKind/ownerId", () => {
    function makeSession(): any {
      return {
        initialized: true,
        protocolVersion: "2025-06-18",
        identity: {
          callerId: "caller-1",
          role: "external",
          chatSessionId: null,
          standaloneChatSession: false,
          runId: null,
          stepId: null,
          attemptId: null,
          ownerId: null,
        },
        askUserEvents: [],
        askUserRateLimit: { maxCalls: 1, windowMs: 1000 },
      };
    }

    it("includes an explicit lane owner", () => {
      const owners = resolveComputerUseOwners(makeSession(), { ownerKind: "lane", ownerId: "lane-1" });
      expect(owners).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "lane", id: "lane-1", relation: "attached_to" }),
        ]),
      );
      // Explicit owner is prepended.
      expect(owners[0]).toEqual(expect.objectContaining({ kind: "lane", id: "lane-1" }));
    });

    it("normalizes alias 'chat' to 'chat_session'", () => {
      const owners = resolveComputerUseOwners(makeSession(), { ownerKind: "chat", ownerId: "c1" });
      expect(owners[0]).toEqual(expect.objectContaining({ kind: "chat_session", id: "c1" }));
      expect(owners.some((o) => (o as any).kind === "chat")).toBe(false);
    });

    it("normalizes alias 'pr' to 'github_pr'", () => {
      const owners = resolveComputerUseOwners(makeSession(), { ownerKind: "pr", ownerId: "p1" });
      expect(owners[0]).toEqual(expect.objectContaining({ kind: "github_pr", id: "p1" }));
    });

    it("throws JsonRpcError with invalidParams for an unsupported ownerKind", () => {
      let caught: unknown = null;
      try {
        resolveComputerUseOwners(makeSession(), { ownerKind: "bogus", ownerId: "x" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(JsonRpcError);
      expect((caught as JsonRpcError).code).toBe(JsonRpcErrorCode.invalidParams);
    });

    it("rejects when ownerKind is provided without ownerId", () => {
      let caught: unknown = null;
      try {
        resolveComputerUseOwners(makeSession(), { ownerKind: "lane" });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(JsonRpcError);
      expect((caught as JsonRpcError).code).toBe(JsonRpcErrorCode.invalidParams);
    });

    it("rejects when ownerId is provided without ownerKind", () => {
      let caught: unknown = null;
      try {
        resolveComputerUseOwners(makeSession(), { ownerId: "lane-123" });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(JsonRpcError);
      expect((caught as JsonRpcError).code).toBe(JsonRpcErrorCode.invalidParams);
    });

    it("never owns proof by a synthetic <client>:<pid> caller id", () => {
      // The shape of a real incident. An agent whose shell carried no chat
      // session filed two screenshots; the only owner written was
      // `chat_session: ade-cli:56056`, so no lane resolved and no drawer could
      // scope to it. The images were on disk and reachable by nobody.
      const session = makeSession();
      session.identity.callerId = "ade-cli:56056";
      session.identity.role = "agent";

      const owners = resolveComputerUseOwners(session, { laneId: "lane-1" });

      expect(owners).toEqual([
        expect.objectContaining({ kind: "lane", id: "lane-1" }),
      ]);
      expect(owners.some((owner) => owner.id.includes(":"))).toBe(false);
    });

    it("still owns proof by a real chat session id that merely arrived as the caller id", () => {
      const session = makeSession();
      session.identity.callerId = "824b0410-b015-4aa5-82c9-125d5d7e6f15";
      session.identity.role = "agent";

      const owners = resolveComputerUseOwners(session, {});

      expect(owners).toEqual([
        expect.objectContaining({ kind: "chat_session", id: "824b0410-b015-4aa5-82c9-125d5d7e6f15" }),
      ]);
    });
  });
});

describe("CTO remote action policy", () => {
  it("prevents the CTO caller from changing the desktop-owned machine access switch", async () => {
    const { runtime } = createRuntime();
    const updateIdentity = runtime.ctoStateService.updateIdentity as ReturnType<typeof vi.fn>;
    const getSecret = vi.fn(() => "must stay on the user runtime");
    (runtime as any).accountVaultStore = { get: getSecret };
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "cto-1", role: "cto" }, { clientName: "ade-cto-remote" });

    const denied = await callTool(handler, "run_ade_action", {
      domain: "cto_state",
      action: "updateIdentity",
      args: { name: "Changed", crossMachineEnabled: false },
    });

    expect(denied.error).toBeDefined();
    expect(JSON.stringify(denied.error)).toMatch(/Only the user can change whether the CTO reaches other machines/);
    expect(updateIdentity).not.toHaveBeenCalled();

    const secretDenied = await callTool(handler, "run_ade_action", {
      domain: "account_vault",
      action: "get",
      argsList: ["all", "provider_api_key", "openai"],
    });
    expect(secretDenied.error).toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    expect(getSecret).not.toHaveBeenCalled();
  });
});

describe("run_ade_action search scope", () => {
  const searchServiceMock = () => ({
    query: vi.fn(async (args: unknown) => ({ results: [], totalByKind: {}, nextCursor: null, receivedArgs: args })),
    indexStatus: vi.fn(() => ({ ready: true })),
    rebuildIndex: vi.fn(() => ({ started: true })),
  });

  it("removes caller-supplied scope for a session-bound agent", async () => {
    const fixture = createRuntime();
    const search = searchServiceMock();
    (fixture.runtime as Record<string, unknown>).searchService = search;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-1", role: "agent", chatSessionId: "session-1" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "search",
      action: "query",
      args: { query: "kind:chat secrets", callerScope: { chatSessionId: "someone-else" } },
    });
    expect(response?.isError).toBeUndefined();
    expect(search.query).toHaveBeenCalledTimes(1);
    const args = search.query.mock.calls[0]![0] as { query: string; callerScope?: Record<string, unknown> };
    expect(args.query).toBe("kind:chat secrets");
    expect(args.callerScope).toBeUndefined();
  });

  it("keeps an unbound agent-role caller unscoped (plain `ade` CLI defaults to role agent)", async () => {
    const fixture = createRuntime();
    const search = searchServiceMock();
    (fixture.runtime as Record<string, unknown>).searchService = search;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-2", role: "agent" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "search",
      action: "query",
      args: { query: "aws secret" },
    });
    expect(response?.isError).toBeUndefined();
    const args = search.query.mock.calls[0]![0] as { callerScope?: Record<string, unknown> };
    expect(args.callerScope).toBeUndefined();
  });

  it("denies unbound agent CLI activity writes to arbitrary sessions", async () => {
    const { runtime } = createRuntime();
    const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "ade-cli:4242", role: "agent" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "session",
      action: "setSessionActivity",
      args: { sessionId: "another-session", value: "testing" },
    });

    expect(response?.isError).toBe(true);
    expect(runtime.sessionService.setSessionActivity).not.toHaveBeenCalled();
  });

  it("leaves an unbound external caller unscoped", async () => {
    const fixture = createRuntime();
    const search = searchServiceMock();
    (fixture.runtime as Record<string, unknown>).searchService = search;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "human-cli", role: "external" });

    const response = await callTool(handler, "run_ade_action", {
      domain: "search",
      action: "query",
      args: { query: "whole project" },
    });
    expect(response?.isError).toBeUndefined();
    const args = search.query.mock.calls[0]![0] as { query: string; callerScope?: Record<string, unknown> };
    expect(args.query).toBe("whole project");
    expect(args.callerScope).toBeUndefined();
  });

  it("gates rebuildIndex to CTO role while allowing indexStatus for agents", async () => {
    const fixture = createRuntime();
    const search = searchServiceMock();
    (fixture.runtime as Record<string, unknown>).searchService = search;
    const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
    await initialize(handler, { callerId: "agent-3", role: "agent" });

    const denied = await callTool(handler, "run_ade_action", {
      domain: "search",
      action: "rebuildIndex",
      args: {},
    });
    expect(denied?.isError).toBe(true);
    expect(search.rebuildIndex).not.toHaveBeenCalled();

    const status = await callTool(handler, "run_ade_action", {
      domain: "search",
      action: "indexStatus",
      args: {},
    });
    expect(status?.isError).toBeUndefined();
    expect(search.indexStatus).toHaveBeenCalledTimes(1);
  });
});

describe("run_ade_action automations caller scoping", () => {
  function automationsFixture() {
    const fixture = createRuntime();
    const webhooks = {
      sendTest: vi.fn(async (_args?: Record<string, unknown>) => ({
        ok: true,
        status: 202,
        responseBody: "queued",
        deliveryId: "test-1",
      })),
      createEndpoint: vi.fn(async (_args?: { label?: string | null }) => ({
        hookId: "hook-new",
        url: "https://relay.test/hooks/hook-new",
        route: "relay",
        ownedHere: true,
        setupError: null,
      })),
      getEndpoint: vi.fn(async () => ({
        hookId: "hook-new",
        url: "https://relay.test/hooks/hook-new",
        route: "relay",
        ownedHere: true,
        setupError: null,
      })),
      retireEndpoint: vi.fn(async () => true),
    };
    (fixture.runtime as Record<string, unknown>).automationService = {
      list: vi.fn(() => [{ id: "rule-1", name: "Deploy", enabled: true }]),
    };
    (fixture.runtime as Record<string, unknown>).automationIngressService = { webhooks };
    (fixture.runtime as Record<string, unknown>).projectSecretService = {
      list: vi.fn(() => ({ secrets: [] })),
    };
    (fixture.runtime.productAnalyticsService as Record<string, unknown>).captureInternal = vi.fn(() => ({ accepted: false }));
    return { fixture, webhooks };
  }

  it("drops an agent's webhookSendTest config draft but passes a user client's config through", async () => {
    await withEnv({ ADE_ENABLE_AUTOMATIONS: "1" }, async () => {
      const { fixture, webhooks } = automationsFixture();
      const agentHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      const userHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(agentHandler, { callerId: "agent-1", role: "agent", chatSessionId: "chat-agent" });
      await initialize(userHandler, { callerId: "user-1", role: "agent" });

      const draft = { preset: "github", secretName: "DEPLOY_SECRET" };
      const agentCall = await callTool(agentHandler, "run_ade_action", {
        domain: "automations",
        action: "webhookSendTest",
        args: { hookId: "hook-1", body: "{}", config: draft },
      });
      const userCall = await callTool(userHandler, "run_ade_action", {
        domain: "automations",
        action: "webhookSendTest",
        args: { hookId: "hook-2", body: "{}", config: draft },
      });

      expect(agentCall?.isError).toBeUndefined();
      expect(userCall?.isError).toBeUndefined();
      expect(webhooks.sendTest).toHaveBeenCalledTimes(2);
      const agentArgs = webhooks.sendTest.mock.calls[0]![0] as Record<string, unknown>;
      const userArgs = webhooks.sendTest.mock.calls[1]![0] as Record<string, unknown>;
      expect(agentArgs).not.toHaveProperty("config");
      expect(agentArgs).toEqual(expect.objectContaining({ hookId: "hook-1" }));
      expect(userArgs).toEqual(expect.objectContaining({ hookId: "hook-2", config: draft }));
    });
  });

  it("refuses webhookCreateAutomation from an agent naming a chat it does not own", async () => {
    await withEnv({ ADE_ENABLE_AUTOMATIONS: "1" }, async () => {
      const { fixture, webhooks } = automationsFixture();
      const unboundHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      const boundHandler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(unboundHandler, { callerId: "agent-unbound", role: "agent", runId: "run-1" });
      await initialize(boundHandler, { callerId: "agent-bound", role: "agent", chatSessionId: "chat-X" });

      const unboundDenied = await callTool(unboundHandler, "run_ade_action", {
        domain: "automations",
        action: "webhookCreateAutomation",
        args: { name: "Deploy", chatSessionId: "chat-other" },
      });
      const boundDenied = await callTool(boundHandler, "run_ade_action", {
        domain: "automations",
        action: "webhookCreateAutomation",
        args: { name: "Deploy", chatSessionId: "chat-Y" },
      });

      expect(unboundDenied?.isError).toBe(true);
      expect(unboundDenied.error).toMatchObject({ code: JsonRpcErrorCode.policyDenied });
      expect(boundDenied?.isError).toBe(true);
      expect(boundDenied.error).toMatchObject({ code: JsonRpcErrorCode.policyDenied });
      expect(webhooks.createEndpoint).not.toHaveBeenCalled();
    });
  });

  it("resolves chatSessionId 'this' to the bound agent's own chat", async () => {
    await withEnv({ ADE_ENABLE_AUTOMATIONS: "1" }, async () => {
      const { fixture, webhooks } = automationsFixture();
      const saveDraft = vi.fn(({ draft }: { draft: Record<string, any> }) => ({
        rule: {
          id: "rule-1",
          name: draft.name,
          enabled: true,
          triggers: [{ type: "webhook", webhook: { hookId: "hook-new", preset: "generic" } }],
        },
        rules: [],
      }));
      (fixture.runtime.automationPlannerService as Record<string, unknown>).saveDraft = saveDraft;
      const handler = createAdeRpcRequestHandler({ runtime: fixture.runtime, serverVersion: "test" });
      await initialize(handler, { callerId: "agent-bound", role: "agent", chatSessionId: "chat-X" });

      const response = await callTool(handler, "run_ade_action", {
        domain: "automations",
        action: "webhookCreateAutomation",
        args: { name: "Deploy", chatSessionId: "this", preset: "generic" },
      });

      expect(response?.isError).toBeUndefined();
      expect(response.structuredContent.result.hookId).toBe("hook-new");
      expect(webhooks.createEndpoint).toHaveBeenCalledTimes(1);
      expect(saveDraft).toHaveBeenCalledTimes(1);
      const savedDraft = saveDraft.mock.calls[0]![0].draft;
      expect(savedDraft.execution.session.chatSessionId).toBe("chat-X");
      expect(savedDraft.origin).toBe("chat-menu");
      expect(savedDraft.scope.sessionId).toBe("chat-X");
    });
  });
});

describe("ADE Cloud actions over the brain", () => {
  const box = { id: "inst0000", name: "box", status: "running", type: "default", resources: { cpu: 2, memory: 4, disk: 4 }, metadata: {}, publicPorts: [] };
  const account = { rules: "free", hours: { includedMilli: 50_000, usedMilli: 0, leftMilli: 50_000, percentUsed: 0, state: "none" }, computers: { total: 1, awake: 1, limit: 3 }, disk: { usedGb: 4, limitGb: null }, extraHours: { available: false, enabled: false, usedMilli: 0 } };

  it.each([
    // A caller's own word for who approved never counts: only who is connected.
    ["a forged person approval from an agent is an agent's", true, { role: "agent" }, {}, { approval: { by: "person" } }, /no chat to ask/, false],
    ["the person at the desktop is the one who may say yes", true, { role: "cto" }, { clientInfo: { name: "ade-desktop-local", version: "t" } }, {}, null, true],
    ["an account off the list sees no cloud domain", false, { role: "cto" }, { clientInfo: { name: "ade-desktop-local", version: "t" } }, {}, /Domain 'cloud' is unavailable/, false],
  ] as const)("%s", async (label, enabled, identity, params, extraArgs, refused, reachesServer) => {
    const { runtime } = createRuntime();
    // A fresh account per row: the access answer is cached per account.
    (runtime as any).accountAuthService = { getStatus: () => ({ signedIn: true, userId: `user-${label}` }), getAccessToken: vi.fn(async () => "account-token") };
    const fetchStub = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/cloud/access") return reply({ enabled });
      if (path === "/cloud/account") return reply(account);
      if (path === "/cloud/instances" && (init?.method ?? "GET") === "GET") return reply({ data: [box] });
      if (path === "/cloud/instances/inst0000/update") return reply({ status: "updating", templateVersion: "ade@1" });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchStub);
    try {
      await withEnv({ ADE_ACCOUNT_DIRECTORY_URL: "https://directory.test" }, async () => {
        const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
        await initialize(handler, identity, params);

        const result = await callTool(handler, "run_ade_action", { domain: "cloud", action: "update", args: { machine: "inst0000", ...extraArgs } });

        if (refused) {
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.error)).toMatch(refused);
        } else {
          expect(result.isError ?? false).toBe(false);
        }
        const updated = fetchStub.mock.calls.some(([url]) => String(url).endsWith("/inst0000/update"));
        expect(updated).toBe(reachesServer);
        if (!enabled) expect(fetchStub.mock.calls.every(([url]) => String(url).endsWith("/cloud/access"))).toBe(true);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The CTO thread speaks for the person on spends and deletes, but a computer
  // that is no new lane's is never its call: it is an agent there, with nobody to ask here.
  it("the CTO thread makes no computer as the person", async () => {
    const { runtime } = createRuntime();
    (runtime as any).accountAuthService = { getStatus: () => ({ signedIn: true, userId: "user-cto-make" }), getAccessToken: vi.fn(async () => "account-token") };
    const create = vi.fn(async () => ({ instanceId: "inst_new" }));
    (runtime as any).getCloudDesktop = () => ({ create, copy: create, move: create });
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/cloud/access") return reply({ enabled: true });
      if (path === "/cloud/account") return reply(account);
      if (path === "/cloud/instances" && (init?.method ?? "GET") === "GET") return reply({ data: [box] });
      return new Response("{}", { status: 404 });
    }));
    try {
      // A brain's role ceiling is the CTO's (the desktop's own brain).
      await withEnv({ ADE_ACCOUNT_DIRECTORY_URL: "https://directory.test", ADE_DEFAULT_ROLE: "cto" }, async () => {
        // The CTO's generic action tool on its home machine (`runMachineAction`).
        const callAsCto = await createCtoActionCaller({ runtime, serverVersion: "test" });

        const response = await callAsCto("run_ade_action", { domain: "cloud", action: "create", args: { kind: "vm", shape: "4x8" } });

        expect(JSON.stringify(response)).toMatch(/Agents don't make DAEX Cloud computers/);
        expect(create).not.toHaveBeenCalled();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the CTO thread cannot grant or widen alwaysAllow via set_limits", async () => {
    const { runtime } = createRuntime();
    (runtime as any).accountAuthService = { getStatus: () => ({ signedIn: true, userId: "user-cto-limits" }), getAccessToken: vi.fn(async () => "account-token") };
    const putSeen = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/cloud/access") return reply({ enabled: true });
      if (path === "/cloud/limits" && (init?.method ?? "GET") === "GET") {
        return reply({
          limits: { unattendedSpend: false, machinesPerDay: 2, maxShape: "4x8", allowMacStart: false, alwaysAllow: [] },
          today: { day: "2026-12-04", started: 0 },
        });
      }
      if (path === "/cloud/limits" && init?.method === "PUT") {
        putSeen();
        return reply({ ok: true });
      }
      return new Response("{}", { status: 404 });
    }));
    try {
      await withEnv({ ADE_ACCOUNT_DIRECTORY_URL: "https://directory.test", ADE_DEFAULT_ROLE: "cto" }, async () => {
        const callAsCto = await createCtoActionCaller({ runtime, serverVersion: "test" });

        const response = await callAsCto("run_ade_action", {
          domain: "cloud",
          action: "set_limits",
          args: { approval: { by: "person" }, alwaysAllow: [{ scope: "all", os: "linux" }] },
        });

        expect(JSON.stringify(response)).toMatch(/Only your own click in DAEX can save an always-allow rule/);
        expect(putSeen).not.toHaveBeenCalled();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scout/CTO cloud.wake, resize, and delete do not bypass approval, and trusted chatSessionId posts one card in that chat", async () => {
    const { runtime } = createRuntime();
    (runtime as any).accountAuthService = { getStatus: () => ({ signedIn: true, userId: "user-cto-wake" }), getAccessToken: vi.fn(async () => "account-token") };
    (runtime as any).accountVaultStore = {
      get: vi.fn(() => JSON.stringify({
        v: 3,
        agents: { unattendedSpend: false, machinesPerDay: 2, maxShape: "4x8", allowMacStart: false, alwaysAllow: [] },
      })),
      set: vi.fn(),
    };
    const cards: Array<{ chatSessionId: string; title: string }> = [];
    runtime.agentChatService = {
      ...runtime.agentChatService,
      getSessionSummary: vi.fn(async (id: string) => ({ id, identityKey: "cto", botId: "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Ops Scout" })),
      getPermissionCeiling: vi.fn(() => "full-auto"),
      requestChatInput: vi.fn(async (input: { chatSessionId: string; title: string }) => {
        cards.push({ chatSessionId: input.chatSessionId, title: input.title });
        return { decision: "decline", answers: {} };
      }),
      queueAgentNote: vi.fn(),
      recordSystemNotice: vi.fn(),
    } as any;
    const asleepBox = { ...box, status: "stopped" };
    const fetchStub = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/cloud/access") return reply({ enabled: true });
      if (path === "/cloud/account") return reply(account);
      if (path === "/cloud/limits") return reply({ limits: { unattendedSpend: false, machinesPerDay: 2, maxShape: "4x8", allowMacStart: false, alwaysAllow: [] }, today: { day: "2026-12-04", started: 0 } });
      if (path === "/cloud/instances" && (init?.method ?? "GET") === "GET") return reply({ data: [asleepBox] });
      if (path === "/cloud/instances/inst0000" && (init?.method ?? "GET") === "GET") return reply({ data: asleepBox });
      if (path.endsWith("/wake") || path.endsWith("/resize") || init?.method === "DELETE") return reply({ ok: true });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchStub);
    try {
      await withEnv({ ADE_ACCOUNT_DIRECTORY_URL: "https://directory.test", ADE_DEFAULT_ROLE: "cto" }, async () => {
        // 1. In-process CTO action caller with the scout's chatSessionId: posts the approval card instead of bypassing.
        const callAsCto = await createCtoActionCaller({ runtime, serverVersion: "test" });
        const wakeRes = await callAsCto("run_ade_action", { domain: "cloud", action: "wake", args: { machine: "inst0000" } }, { chatSessionId: "scout-chat-1" });
        const resizeRes = await callAsCto("run_ade_action", { domain: "cloud", action: "resize", args: { machine: "inst0000", shape: "4x8" } }, { chatSessionId: "scout-chat-1" });
        const deleteRes = await callAsCto("run_ade_action", { domain: "cloud", action: "delete", args: { machine: "inst0000" } }, { chatSessionId: "scout-chat-1" });

        expect((wakeRes as any)?.error?.message ?? JSON.stringify(wakeRes)).toMatch(/person said no/);
        expect((resizeRes as any)?.error?.message ?? JSON.stringify(resizeRes)).toMatch(/person said no/);
        expect((deleteRes as any)?.error?.message ?? JSON.stringify(deleteRes)).toMatch(/person said no/);
        expect(cards).toEqual([
          { chatSessionId: "scout-chat-1", title: 'Wake "box" on DAEX Cloud' },
          { chatSessionId: "scout-chat-1", title: 'Resize "box" to Medium' },
          { chatSessionId: "scout-chat-1", title: 'Delete "box"' },
        ]);

        // 2. A CTO/scout CLI session over RPC also goes through approval rather than bypassing as person.
        const handler = createAdeRpcRequestHandler({ runtime, serverVersion: "test" });
        await initialize(handler, { role: "cto", chatSessionId: "scout-chat-1" }, { clientInfo: { name: "ade-cli", version: "t" } });
        const cliWake = await callTool(handler, "run_ade_action", { domain: "cloud", action: "wake", args: { machine: "inst0000" } });
        expect(cliWake.isError).toBe(true);
        expect(cards).toHaveLength(4);
        expect(fetchStub.mock.calls.some(([url]) => String(url).endsWith("/wake"))).toBe(false);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
