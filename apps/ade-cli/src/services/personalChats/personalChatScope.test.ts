import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdeRuntime } from "../../bootstrap";
import { createEventBuffer } from "../../eventBuffer";
import {
  isPersonalChatActionQueueable,
  isPersonalChatActionViewerAllowed,
} from "../../../../desktop/src/shared/types/personalChats";
import { PersonalChatScope } from "./personalChatScope";
import {
  validatePersonalAttachmentRoots,
  validatePersonalHostCwd,
} from "../../../../desktop/src/main/services/chat/personalHostPaths";
import {
  getApiCredentialKey,
  getApiCredentialSummary,
  initApiKeyStore,
} from "../../../../desktop/src/main/services/ai/apiKeyStore";

describe("PersonalChatScope", () => {
  let adeHome: string;
  let previousAdeHome: string | undefined;

  beforeEach(() => {
    previousAdeHome = process.env.ADE_HOME;
    adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-personal-chat-scope-"));
    process.env.ADE_HOME = adeHome;
  });

  afterEach(() => {
    if (previousAdeHome == null) delete process.env.ADE_HOME;
    else process.env.ADE_HOME = previousAdeHome;
    fs.rmSync(adeHome, { recursive: true, force: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function fixture(surface: "personal" | "work" = "personal") {
    const summary = {
      sessionId: "chat-1",
      laneId: "internal-lane",
      provider: "codex",
      model: "gpt-5",
      surface,
      status: "idle",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: null,
      lastActivityAt: "2026-01-01T00:00:00.000Z",
      lastOutputPreview: null,
      summary: null,
    } as const;
    const service = {
      listSessions: vi.fn(async () => [summary]),
      createSession: vi.fn(async (args) => ({
        id: "chat-1",
        ...args,
        status: "idle",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastActivityAt: "2026-01-01T00:00:00.000Z",
      })),
      getSessionSummary: vi.fn(async (sessionId: string) =>
        sessionId === summary.sessionId ? summary : null),
      sendMessage: vi.fn(async () => undefined),
      readTranscript: vi.fn(async () => []),
      steer: vi.fn(async () => undefined),
      interrupt: vi.fn(async ({ mode = "stop_and_clear" }: { mode?: string }) => ({
        mode,
        cancelledQueuedCount: mode === "stop_and_clear" ? 2 : 0,
      })),
      restoreCancelledQueue: vi.fn(async () => ({
        restored: true,
        restoredCount: 2,
      })),
      stopTask: vi.fn(async ({ sessionId, taskId }: { sessionId: string; taskId: string }) => ({
        sessionId,
        taskId,
        stopped: true,
      })),
      recoverTurn: vi.fn(async ({ turnId, action }) => ({
        turnId,
        action,
        status: action === "nudge" ? "nudged" : "waiting",
      })),
      resolveUnprocessedMessage: vi.fn(async ({ steerId, action }) => ({
        steerId,
        action,
        status: "completed",
      })),
      respondToInput: vi.fn(async () => undefined),
      approveToolUse: vi.fn(async () => undefined),
      listPendingInputs: vi.fn(({ sessionId }: { sessionId: string }) => ({
        requests: [{
          requestId: "req-1",
          itemId: "item-1",
          source: "claude",
          kind: "approval",
          description: `Allow Bash on ${sessionId}?`,
          questions: [],
          allowsFreeform: false,
          blocking: true,
          canProceedWithoutAnswer: false,
        }],
      })),
      createScheduledWork: vi.fn(async ({ sessionId, cron, runAt, prompt }: {
        sessionId: string;
        cron?: string;
        runAt?: string;
        prompt: string;
      }) => ({
        item: {
          id: "cron-created",
          sessionId,
          ...(cron ? { cron } : {}),
          ...(runAt ? { nextRunAt: runAt } : {}),
          prompt,
          status: "scheduled",
        },
        timeZone: "America/New_York",
      })),
      cancelScheduledWork: vi.fn(async ({ sessionId, scheduleId }: {
        sessionId: string;
        scheduleId: string;
      }) => ({
        schedule: { id: scheduleId, sessionId, status: "cancelled" },
        providerCancellationRequested: true,
        providerCancellationConfirmed: true,
      })),
      setScheduledWorkPaused: vi.fn(async ({ sessionId, paused }: {
        sessionId: string;
        paused: boolean;
      }) => ({ sessionId, paused, nextWakeAt: null })),
      resumeUsageLimitNow: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        ok: true,
        turnId: `turn-${sessionId}`,
      })),
      continueUsageLimitOnAlternate: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        ok: true,
        sessionId: `next-${sessionId}`,
      })),
      updateSession: vi.fn(async () => summary),
      ensureSessionSurface: vi.fn(),
      archiveSession: vi.fn(async () => undefined),
      unarchiveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
      getAvailableModels: vi.fn(async () => []),
      getModelCatalog: vi.fn(async () => ({ groups: [], fetchedAt: "now" })),
      getChatEventHistory: vi.fn(() => ({ sessionId: "chat-1", events: [], truncated: false, sessionFound: true })),
      getChatEventHistoryPage: vi.fn(() => ({ sessionId: "chat-1", events: [], startOffset: 0, hasMore: false, sessionFound: true })),
    };
    const runtime = {
      agentChatService: service,
      projectRoot: path.join(adeHome, "personal-chats", "state"),
      workspaceRoot: path.join(adeHome, "personal-chats", "workspaces"),
      laneService: {
        list: vi.fn(async () => [{ id: "internal-lane", laneType: "primary" }]),
      },
      ptyService: {
        create: vi.fn(async () => ({ ptyId: "pty-personal", sessionId: "terminal-personal", pid: 42 })),
        writeTerminal: vi.fn(async () => ({ ok: true as const })),
        resizeTerminal: vi.fn(() => ({ ok: true as const, cols: 100, rows: 30 })),
        dispose: vi.fn(() => ({ disposed: true, reason: "disposed" as const })),
      },
      sessionService: { get: vi.fn(() => ({ transcriptPath: "/tmp/chat-1.jsonl" })) },
      // A real buffer, not a drain stub: the push path needs subscribe/epoch/
      // latestCursor, and the epoch and cursor contract is the whole point of
      // the gap detection a client relies on.
      eventBuffer: createEventBuffer(),
      dispose: vi.fn(),
    } as unknown as AdeRuntime;
    const createRuntime = vi.fn(async (
      _args: Parameters<typeof import("../../bootstrap").createAdeRuntime>[0],
    ): Promise<AdeRuntime> => runtime);
    return { summary, service, runtime, createRuntime };
  }

  it("resolves a compressed durable personal transcript", async () => {
    const { runtime, createRuntime } = fixture();
    const durablePath = path.join(runtime.projectRoot, ".ade", "transcripts", "chat", "chat-1.jsonl");
    fs.mkdirSync(path.dirname(durablePath), { recursive: true });
    fs.writeFileSync(`${durablePath}.gz`, gzipSync("history\n"));
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.transcriptPath("chat-1")).resolves.toBe(`${durablePath}.gz`);
    await scope.dispose();
  });

  it("repairs legacy surface metadata for transcript and activity subscriptions", async () => {
    const { summary, service, runtime, createRuntime } = fixture("work");
    service.getSessionSummary.mockResolvedValue({
      ...summary,
      status: "active",
    } as never);
    const durablePath = path.join(runtime.projectRoot, ".ade", "transcripts", "chat", "chat-1.jsonl");
    fs.mkdirSync(path.dirname(durablePath), { recursive: true });
    fs.writeFileSync(durablePath, "history\n");
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.transcriptPath("chat-1")).resolves.toBe(durablePath);
    await expect(scope.isTurnActive("chat-1")).resolves.toBe(true);
    expect(service.ensureSessionSurface).toHaveBeenCalledWith("chat-1", "personal");
    await scope.dispose();
  });

  it("creates a hidden personal session and dispatches an optional kickoff", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    const response = await scope.call("create", {
      provider: "codex",
      model: "gpt-5",
      laneId: "attacker-lane",
      surface: "work",
      sessionProfile: "workflow",
      kickoffText: "hello",
    });

    expect(response.action).toBe("create");
    expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "internal-lane",
      surface: "personal",
      sessionProfile: "light",
      permissionMode: "default",
    }));
    // No host cwd was named, so the chat stays in the runtime's own scratch
    // workspace. This is the regression guard for every existing embedder:
    // adding the option must not move anyone's files.
    expect(service.createSession).not.toHaveBeenCalledWith(expect.objectContaining({ requestedCwd: expect.anything() }));
    expect(service.sendMessage).toHaveBeenCalledWith(
      { sessionId: "chat-1", text: "hello" },
      { awaitDispatch: false },
    );
    const runtimeArgs = createRuntime.mock.calls[0]?.[0];
    if (!runtimeArgs || typeof runtimeArgs === "string") throw new Error("Expected structured runtime args");
    expect(runtimeArgs?.projectRoot).toBe(path.join(adeHome, "personal-chats", "state"));
    expect(runtimeArgs?.primaryWorktreePath).toBe(path.join(adeHome, "personal-chats", "workspaces"));
    expect(runtimeArgs?.projectRoot).not.toBe(runtimeArgs?.primaryWorktreePath);
    expect(runtimeArgs.runtimeProfile).toBe("chat");
    expect(runtimeArgs.publishPushEvents).toBe(false);
  });

  it("keeps a host credential out of the session record and resolves it under its API vendor", async () => {
    const { service, createRuntime } = fixture();
    const credentialId = `sdk-host-${process.pid}-${Date.now()}`;
    const credentialSecret = `host-secret-${credentialId}`;
    initApiKeyStore(adeHome);
    const scope = new PersonalChatScope({ createRuntime, runtimeProfile: "embedded" });

    try {
      const response = await scope.call("create", {
        provider: "codex",
        model: "gpt-5",
        credentialId,
        credentialSecret,
      });
      const sessionArgs = service.createSession.mock.calls[0]?.[0];

      expect(sessionArgs).toMatchObject({ provider: "codex", credentialId });
      expect(sessionArgs).not.toHaveProperty("credentialSecret");
      expect(JSON.stringify(response)).not.toContain(credentialSecret);
      expect(getApiCredentialKey("openai", credentialId)).toBe(credentialSecret);
      expect(getApiCredentialSummary("openai", credentialId)).toMatchObject({ source: "host" });
      expect(getApiCredentialSummary("codex", credentialId)).toBeNull();
    } finally {
      await scope.dispose();
    }
  });

  it("validates a host cwd, creates it, and forwards it to the chat service", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    const hostCwd = path.join(os.tmpdir(), `ade-host-cwd-${process.pid}-${Date.now()}`, "Music");

    await scope.call("create", {
      provider: "claude",
      model: "sonnet",
      requestedCwd: hostCwd,
    });

    // The CANONICAL path is forwarded, not the caller's spelling. On macOS
    // `os.tmpdir()` sits under `/var`, which is itself a symlink, and the
    // guards below only mean anything when they run on the real directory.
    expect(fs.existsSync(hostCwd)).toBe(true);
    expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
      requestedCwd: fs.realpathSync.native(hostCwd),
    }));
    // 0755, not the runtime's own 0700: the point of a host cwd is a folder
    // the user can open, so the agent's files are somewhere they can find.
    // `existsSync` passes at any mode, so the mode is what has to be asserted.
    if (process.platform !== "win32") {
      expect(fs.statSync(hostCwd).mode & 0o777).toBe(0o755);
    }
    fs.rmSync(path.dirname(hostCwd), { recursive: true, force: true });
    await scope.dispose();
  });

  it.each([
    ["a relative path", "relative/folder"],
    ["a bare tilde", "~"],
    ["a tilde path", "~/Music"],
    ["the filesystem root", path.sep],
  ])("refuses %s as a host cwd, before any session row exists", async (_label, requestedCwd) => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("create", {
      provider: "claude",
      model: "sonnet",
      requestedCwd,
    })).rejects.toThrow(/^invalid_argument:/);
    expect(service.createSession).not.toHaveBeenCalled();
    await scope.dispose();
  });

  it("refuses a host cwd inside ADE's own state directory", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("create", {
      provider: "claude",
      model: "sonnet",
      requestedCwd: path.join(adeHome, "personal-chats", "state"),
    })).rejects.toThrow(/^invalid_argument:/);
    expect(service.createSession).not.toHaveBeenCalled();
    await scope.dispose();
  });

  it("refuses attachment roots whose resolved path escapes into ADE state", () => {
    const fsImpl = {
      realpathSync: (target: string) => target === "C:\\Allowed\\alias"
        ? "C:\\ADE\\secrets"
        : target,
    };

    expect(() => validatePersonalAttachmentRoots(["C:\\Allowed\\alias"], {
      platform: "win32",
      adeDir: "C:\\ADE",
      homeDir: "C:\\Users\\tester",
      fs: fsImpl,
    })).toThrow(/^invalid_argument: attachmentRoots\[0\] must not be inside DAEX's own state directory\./);
    expect(validatePersonalAttachmentRoots(["C:\\Projects\\notes"], {
      platform: "win32",
      adeDir: "C:\\ADE",
      homeDir: "C:\\Users\\tester",
      fs: fsImpl,
    })).toEqual(["C:\\Projects\\notes"]);
  });

  it("refuses the home directory itself but allows a folder inside it", () => {
    const home = os.homedir();
    expect(() => validatePersonalHostCwd(home, { adeDir: adeHome, homeDir: home }))
      .toThrow(/^invalid_argument:/);
    expect(validatePersonalHostCwd(path.join(home, "Music"), { adeDir: adeHome, homeDir: home }))
      .toBe(path.join(home, "Music"));
  });

  it("forwards caller-injected MCP servers and the strict flag to the chat service", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await scope.call("create", {
      provider: "claude",
      model: "sonnet",
      mcpServers: { embedder: { type: "http", url: "https://example.test/mcp" } },
      strictMcpConfig: true,
    });

    // These two fields are the ADE SDK's contract. The scope must not strip
    // them the way it strips requestedCwd, laneId, and surface.
    expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpServers: { embedder: { type: "http", url: "https://example.test/mcp" } },
      strictMcpConfig: true,
    }));
    await scope.dispose();
  });

  it("forwards an explicit strictMcpConfig: false rather than collapsing it to absent", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await scope.call("create", {
      provider: "claude",
      model: "sonnet",
      strictMcpConfig: false,
    });

    // Personal chats are created on the "light" session profile, which is
    // strict by default. Forwarding only `true` meant the SDK's
    // `loadUserMcpServers: true` reached the runtime as "no preference" and the
    // chat was silently isolated from the user's MCP config anyway.
    expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
      strictMcpConfig: false,
    }));
    await scope.dispose();
  });


  it("advertises push events and MCP injection in its capabilities", async () => {
    // The SDK reads these flags to choose push over polling and to know whether
    // its mcpServers argument will be honored rather than silently dropped.
    const scope = new PersonalChatScope();
    expect(scope.capabilities()).toMatchObject({ pushEvents: true, mcpServers: true });
  });

  it("builds the embedded runtime profile when asked, and 'chat' by default", async () => {
    const embedded = fixture();
    const scope = new PersonalChatScope({
      createRuntime: embedded.createRuntime,
      runtimeProfile: "embedded",
    });
    await scope.call("list", {});
    const args = embedded.createRuntime.mock.calls[0]?.[0];
    if (!args || typeof args === "string") throw new Error("Expected structured runtime args");
    expect(args.runtimeProfile).toBe("embedded");
    // Sync is off for the personal scope under every profile; the embedded
    // profile additionally forces it off inside the bootstrap itself.
    expect(args.syncRuntime).toEqual({ enabled: false });
    await scope.dispose();
  });

  it("pushes live events to a subscriber and replays the buffer first", async () => {
    const { runtime, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    // Buffered before anyone subscribed: a client that connects mid-conversation
    // must still receive it, or its transcript starts with a hole.
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:00.000Z",
      category: "runtime",
      payload: { type: "before_subscribe" },
    });

    const received: Array<Record<string, unknown>> = [];
    const subscribed = await scope.subscribeEvents({}, (event) => {
      received.push(event.payload);
    });

    expect(subscribed.replay.events.map((event) => event.payload)).toEqual([
      { type: "before_subscribe" },
    ]);
    expect(subscribed.replay.eventEpoch).toBeTruthy();
    expect(subscribed.replay.gap).toBe(false);

    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:01.000Z",
      category: "runtime",
      payload: { type: "after_subscribe" },
    });
    expect(received).toEqual([{ type: "after_subscribe" }]);

    // Unsubscribing has to actually detach, or a disconnected client keeps
    // costing the runtime a notification per event forever.
    subscribed.unsubscribe();
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:02.000Z",
      category: "runtime",
      payload: { type: "after_unsubscribe" },
    });
    expect(received).toEqual([{ type: "after_subscribe" }]);
    await scope.dispose();
  });

  it("filters a subscription by category and can skip replay", async () => {
    const { runtime, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:00.000Z",
      category: "runtime",
      payload: { type: "buffered" },
    });

    const received: Array<Record<string, unknown>> = [];
    const subscribed = await scope.subscribeEvents(
      { category: "pty", replay: false },
      (event) => {
        received.push(event.payload);
      },
    );
    // replay:false must still report a usable cursor, or a client that opts out
    // of history has no anchor to reconnect from.
    expect(subscribed.replay.events).toEqual([]);
    expect(subscribed.replay.nextCursor).toBe(runtime.eventBuffer.latestCursor());

    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:01.000Z",
      category: "runtime",
      payload: { type: "wrong_category" },
    });
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:02.000Z",
      category: "pty",
      payload: { type: "right_category" },
    });
    expect(received).toEqual([{ type: "right_category" }]);
    subscribed.unsubscribe();
    await scope.dispose();
  });

  it("applies the category filter to the replayed buffer, not just the live stream", async () => {
    const { runtime, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:00.000Z",
      category: "runtime",
      payload: { type: "wrong_category_buffered" },
    });
    runtime.eventBuffer.push({
      timestamp: "2026-01-01T00:00:01.000Z",
      category: "pty",
      payload: { type: "right_category_buffered" },
    });

    const subscribed = await scope.subscribeEvents({ category: "pty" }, () => {});
    // Filtering only the live stream meant a subscriber asking for one category
    // still received every buffered event of every other category on connect.
    expect(subscribed.replay.events.map((event) => event.payload)).toEqual([
      { type: "right_category_buffered" },
    ]);
    // Cursor still describes the raw page that was read, matching the project
    // path — otherwise a client would re-read filtered events forever.
    expect(subscribed.replay.nextCursor).toBe(runtime.eventBuffer.latestCursor());
    subscribed.unsubscribe();
    await scope.dispose();
  });

  it("repairs legacy surface metadata while listing the hidden scope", async () => {
    const personal = fixture("personal");
    const scope = new PersonalChatScope({ createRuntime: personal.createRuntime });
    await expect(scope.call("list", { includeArchived: false })).resolves.toMatchObject({
      action: "list",
      result: [{ sessionId: "chat-1", surface: "personal" }],
    });

    const work = fixture("work");
    const workScope = new PersonalChatScope({ createRuntime: work.createRuntime });
    await expect(workScope.call("list", {})).resolves.toMatchObject({
      result: [{ sessionId: "chat-1", surface: "personal" }],
    });
    expect(work.service.ensureSessionSurface).toHaveBeenCalledWith("chat-1", "personal");
    expect(personal.service.listSessions).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ includeArchived: false }),
    );
  });

  it("repairs legacy surface metadata before a session-scoped call", async () => {
    const { createRuntime, service } = fixture("work");
    const scope = new PersonalChatScope({ createRuntime });
    await expect(scope.call("send", { sessionId: "chat-1", text: "continue" }))
      .resolves.toMatchObject({ action: "send" });
    expect(service.getSessionSummary).toHaveBeenCalledWith("chat-1");
    expect(service.ensureSessionSurface).toHaveBeenCalledWith("chat-1", "personal");
    expect(service.sendMessage).toHaveBeenCalledWith(
      { sessionId: "chat-1", text: "continue" },
      // A busy chat takes the message into its running turn instead of refusing it.
      { routeActiveToSteer: true },
    );
  });

  it("strips host-authored metadata from an embedder send and steer", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    // `personalChats.call` is an untrusted edge: it does not pass through the
    // RPC's trusted-provenance stamp. `usageLimitResume` and `scheduledWake`
    // would exempt the message from the auto-resume cancel sweep and leave a
    // chat's resume armed to fire unattended; `spawnDispatch` /
    // `orchestrationOrigin` would let a caller manufacture mission ownership.
    await expect(scope.call("send", {
      sessionId: "chat-1",
      text: "continue",
      metadata: {
        requestId: "req-1",
        usageLimitResume: "manual",
        scheduledWake: { scheduleId: "auto-resume:chat-1", kind: "wakeup", firedAt: "x" },
        spawnDispatch: { parentSessionId: "chat-parent", dispatchedAt: "x" },
        orchestrationOrigin: { runId: "run-1" },
      },
    })).resolves.toMatchObject({ action: "send" });
    expect(service.sendMessage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      text: "continue",
      metadata: { requestId: "req-1" },
    }, expect.anything());

    await expect(scope.call("steer", {
      sessionId: "chat-1",
      text: "redirect",
      metadata: { usageLimitResume: "manual" },
    })).resolves.toMatchObject({ action: "steer" });
    // Nothing survived, so the message carries no metadata at all rather than
    // an empty object.
    expect(service.steer).toHaveBeenCalledWith({ sessionId: "chat-1", text: "redirect" });
  });

  it("routes recovery and durable message resolution only for personal sessions", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("recoverTurn", {
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "nudge",
    })).resolves.toMatchObject({
      action: "recoverTurn",
      result: { turnId: "turn-1", action: "nudge", status: "nudged" },
    });
    await expect(scope.call("resolveUnprocessedMessage", {
      sessionId: "chat-1",
      steerId: "steer-1",
      action: "run_next",
    })).resolves.toMatchObject({
      action: "resolveUnprocessedMessage",
      result: { steerId: "steer-1", action: "run_next", status: "completed" },
    });

    expect(service.recoverTurn).toHaveBeenCalledWith({
      sessionId: "chat-1",
      turnId: "turn-1",
      action: "nudge",
    });
    expect(service.resolveUnprocessedMessage).toHaveBeenCalledWith({
      sessionId: "chat-1",
      steerId: "steer-1",
      action: "run_next",
    });
  });

  it("rejects session-scoped calls when the session row is missing", async () => {
    const { createRuntime, service } = fixture();
    service.getSessionSummary.mockResolvedValueOnce(null as never);
    const scope = new PersonalChatScope({ createRuntime });
    await expect(scope.call("send", { sessionId: "missing", text: "nope" }))
      .rejects.toThrow("Personal chat session 'missing' was not found");
    expect(service.sendMessage).not.toHaveBeenCalled();
  });

  it("prewarms only when personal-chat state already exists", async () => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    await scope.warmExisting();
    expect(createRuntime).not.toHaveBeenCalled();

    const dbPath = path.join(adeHome, "personal-chats", "state", ".ade", "ade.db");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, "");

    await scope.warmExisting();
    expect(createRuntime).toHaveBeenCalledTimes(1);
  });

  it("cancels scheduled work only for an owned personal session", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("cancelScheduledWork", {
      sessionId: "chat-1",
      scheduleId: "cron-1",
    })).resolves.toMatchObject({
      action: "cancelScheduledWork",
      result: {
        schedule: { id: "cron-1", sessionId: "chat-1", status: "cancelled" },
        providerCancellationConfirmed: true,
      },
    });
    expect(service.cancelScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      scheduleId: "cron-1",
    });

    await expect(scope.call("cancelScheduledWork", {
      sessionId: "chat-1",
      scheduleId: " ",
    })).rejects.toThrow("scheduleId is required");
    expect(service.cancelScheduledWork).toHaveBeenCalledTimes(1);
  });

  it("resumes a usage limit only for an owned personal session, and owner-only", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("resumeUsageLimitNow", { sessionId: "chat-1" })).resolves.toMatchObject({
      action: "resumeUsageLimitNow",
      result: { ok: true, turnId: "turn-chat-1" },
    });
    expect(service.resumeUsageLimitNow).toHaveBeenCalledWith({ sessionId: "chat-1" });

    await expect(scope.call("resumeUsageLimitNow", { sessionId: " " }))
      .rejects.toThrow("sessionId is required");
    expect(service.resumeUsageLimitNow).toHaveBeenCalledTimes(1);

    // Spends a provider turn, so a paired viewer must not be able to fire it.
    expect(scope.capabilities().actions).toContain("resumeUsageLimitNow");
    expect(isPersonalChatActionViewerAllowed("resumeUsageLimitNow")).toBe(false);
    expect(isPersonalChatActionQueueable("resumeUsageLimitNow")).toBe(false);

    await expect(scope.call("continueUsageLimitOnAlternate", { sessionId: "chat-1" })).resolves.toMatchObject({
      action: "continueUsageLimitOnAlternate",
      result: { ok: true, sessionId: "next-chat-1" },
    });
    expect(service.continueUsageLimitOnAlternate).toHaveBeenCalledWith({ sessionId: "chat-1" });
    expect(isPersonalChatActionViewerAllowed("continueUsageLimitOnAlternate")).toBe(false);
    expect(isPersonalChatActionQueueable("continueUsageLimitOnAlternate")).toBe(false);
    await scope.dispose();
  });

  it("creates and pauses scheduled work only for an owned personal session", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("createScheduledWork", {
      sessionId: "chat-1",
      cron: "*/20 * * * *",
      prompt: "Check PR CI",
    })).resolves.toMatchObject({
      action: "createScheduledWork",
      result: { item: { id: "cron-created", sessionId: "chat-1", status: "scheduled" } },
    });
    expect(service.createScheduledWork).toHaveBeenCalledWith({
      sessionId: "chat-1",
      cron: "*/20 * * * *",
      prompt: "Check PR CI",
    });

    await expect(scope.call("createScheduledWork", {
      sessionId: "chat-1",
      delaySeconds: 720,
      prompt: "Check PR CI again",
    })).resolves.toMatchObject({
      action: "createScheduledWork",
      result: { item: { id: "cron-created", sessionId: "chat-1" } },
    });
    expect(service.createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      delaySeconds: 720,
      prompt: "Check PR CI again",
    });

    await expect(scope.call("createScheduledWork", {
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Check PR CI at the requested time",
    })).resolves.toMatchObject({
      action: "createScheduledWork",
      result: {
        item: {
          id: "cron-created",
          sessionId: "chat-1",
        },
      },
    });
    expect(service.createScheduledWork).toHaveBeenLastCalledWith({
      sessionId: "chat-1",
      runAt: "2026-07-23T01:05:00-04:00",
      prompt: "Check PR CI at the requested time",
    });

    await expect(scope.call("setScheduledWorkPaused", {
      sessionId: "chat-1",
      paused: true,
    })).resolves.toEqual({
      action: "setScheduledWorkPaused",
      result: { sessionId: "chat-1", paused: true, nextWakeAt: null },
    });
    expect(service.setScheduledWorkPaused).toHaveBeenCalledWith({
      sessionId: "chat-1",
      paused: true,
    });
    await expect(scope.call("setScheduledWorkPaused", {
      sessionId: "chat-1",
      paused: "yes",
    })).rejects.toThrow("paused must be a boolean");
    expect(service.setScheduledWorkPaused).toHaveBeenCalledTimes(1);
  });

  it("exposes only the hard allowlisted personal-chat actions", () => {
    const scope = new PersonalChatScope();
    const capabilities = scope.capabilities();
    expect(capabilities.version).toBe(1);
    expect(capabilities.actions).toEqual(expect.arrayContaining([
      "list",
      "create",
      "send",
      "interrupt",
      "interruptWithQueueMode",
      "restoreCancelledQueue",
      "recoverTurn",
      "resolveUnprocessedMessage",
      "createScheduledWork",
      "cancelScheduledWork",
      "setScheduledWorkPaused",
      "updateSession",
      "delete",
    ]));
    expect(capabilities.actions).not.toContain("projects.list");
  });

  it("forwards queue-aware stop and recovery only for an owned personal session", async () => {
    const { createRuntime, service } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("interruptWithQueueMode", {
      sessionId: "chat-1",
      mode: "stop_only",
    })).resolves.toEqual({
      action: "interruptWithQueueMode",
      result: { mode: "stop_only", cancelledQueuedCount: 0 },
    });
    expect(service.interrupt).toHaveBeenCalledWith({
      sessionId: "chat-1",
      mode: "stop_only",
    });

    await expect(scope.call("stopTask", {
      sessionId: "chat-1",
      taskId: "task-A",
    })).resolves.toEqual({
      action: "stopTask",
      result: { sessionId: "chat-1", taskId: "task-A", stopped: true },
    });
    expect(service.stopTask).toHaveBeenCalledWith({
      sessionId: "chat-1",
      taskId: "task-A",
    });
    await expect(scope.call("stopTask", { sessionId: "chat-1" })).rejects.toThrow("taskId is required.");
    expect(service.stopTask).toHaveBeenCalledTimes(1);

    await expect(scope.call("restoreCancelledQueue", {
      sessionId: "chat-1",
      recoveryId: "recovery-1",
    })).resolves.toEqual({
      action: "restoreCancelledQueue",
      result: { restored: true, restoredCount: 2 },
    });
    expect(service.restoreCancelledQueue).toHaveBeenCalledWith({
      sessionId: "chat-1",
      recoveryId: "recovery-1",
    });

    await expect(scope.call("restoreCancelledQueue", {
      sessionId: "foreign-chat",
      recoveryId: "recovery-1",
    })).rejects.toThrow(/was not found/);
    expect(service.restoreCancelledQueue).toHaveBeenCalledTimes(1);
  });

  it("owns terminal lifecycle inside the hidden workspace", async () => {
    const { createRuntime, runtime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("terminalCreate", {
      chatSessionId: "chat-1",
      cols: 100,
      rows: 30,
    })).resolves.toMatchObject({
      action: "terminalCreate",
      result: { ptyId: "pty-personal", sessionId: "terminal-personal", pid: 42 },
    });
    expect(runtime.ptyService.create).toHaveBeenCalledWith({
      laneId: "internal-lane",
      cwd: path.join(adeHome, "personal-chats", "workspaces"),
      chatSessionId: "chat-1",
      cols: 100,
      rows: 30,
      title: "Personal terminal",
      tracked: true,
      toolType: "shell",
    });

    await expect(scope.call("terminalWrite", { ptyId: "pty-personal", data: "pwd\n" }))
      .resolves.toMatchObject({ result: { ok: true } });
    expect(runtime.ptyService.writeTerminal).toHaveBeenCalledWith({
      ptyId: "pty-personal",
      data: "pwd\n",
    });
    await expect(scope.call("terminalResize", { ptyId: "pty-personal", cols: 100, rows: 30 }))
      .resolves.toMatchObject({ result: { ok: true, cols: 100, rows: 30 } });
    await expect(scope.call("terminalDispose", {
      ptyId: "pty-personal",
      sessionId: "terminal-personal",
    })).resolves.toMatchObject({ result: { disposed: true, reason: "disposed" } });

    await expect(scope.call("terminalWrite", { ptyId: "pty-personal", data: "nope" }))
      .rejects.toThrow("Personal terminal 'pty-personal' was not found");
  });

  it("lists the pending inputs of a personal session", async () => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("pendingInputs", { sessionId: "chat-1" })).resolves.toMatchObject({
      action: "pendingInputs",
      result: {
        requests: [{ itemId: "item-1", kind: "approval", blocking: true }],
      },
    });
    expect(service.listPendingInputs).toHaveBeenCalledWith({ sessionId: "chat-1" });
    // The same guard every other session-scoped action runs: a work-surface
    // session must not be readable through the machine scope.
    expect(service.getSessionSummary).toHaveBeenCalledWith("chat-1");
    await scope.dispose();
  });

  it("never answers a user-only consent card, and still answers an ordinary one", async () => {
    // `personalChats.call` is an untrusted edge: the Mac input-lease and the
    // Windows shared-seat cards are the user's own permission.
    const { service, createRuntime } = fixture();
    Object.assign(service, {
      isUserOnlyPendingInput: vi.fn(({ itemId }: { sessionId: string; itemId: string }) => itemId === "consent-card"),
    });
    const scope = new PersonalChatScope({ createRuntime });

    for (const action of ["respondToInput", "approve"] as const) {
      await expect(scope.call(action, { sessionId: "chat-1", itemId: " consent-card ", decision: "accept" }))
        .rejects.toThrow(/user/i);
    }
    expect(service.respondToInput).not.toHaveBeenCalled();
    expect(service.approveToolUse).not.toHaveBeenCalled();

    await scope.call("respondToInput", { sessionId: "chat-1", itemId: "item-1", decision: "accept" });
    await scope.call("approve", { sessionId: "chat-1", itemId: "item-1", decision: "accept" });
    expect(service.respondToInput).toHaveBeenCalledTimes(1);
    expect(service.approveToolUse).toHaveBeenCalledTimes(1);
    await scope.dispose();
  });

  it("refuses pendingInputs without a sessionId", async () => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("pendingInputs", {})).rejects.toThrow("sessionId is required");
    await scope.dispose();
  });

  it("advertises pendingInputs as a viewer-allowed, non-queueable action", async () => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });

    expect(scope.capabilities().actions).toContain("pendingInputs");
    expect(isPersonalChatActionViewerAllowed("pendingInputs")).toBe(true);
    expect(isPersonalChatActionQueueable("pendingInputs")).toBe(false);
    await scope.dispose();
  });

  it("saves validated image attachments only inside hidden state", async () => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    const response = await scope.call("saveTempAttachment", {
      filename: "photo.png",
      mimeType: "image/png",
      base64: "iVBORw0KGgo=",
    });
    expect(response).toMatchObject({
      action: "saveTempAttachment",
      result: { mimeType: "image/png", previewDataUrl: null },
    });
    const savedPath = (response.result as { path: string }).path;
    expect(savedPath.startsWith(path.join(adeHome, "personal-chats", "state", ".daex", "attachments")))
      .toBe(true);
    expect(fs.existsSync(savedPath)).toBe(true);

    await expect(scope.call("getImageDataUrl", { path: savedPath })).resolves.toMatchObject({
      action: "getImageDataUrl",
      result: { dataUrl: expect.stringMatching(/^data:image\/png;base64,/) },
    });
    await expect(scope.call("getImageDataUrl", { path: __filename }))
      .rejects.toThrow(/outside the attachment store/);
    // A picture the agent saved in its own workspace is the chat's too.
    const viewed = path.join(adeHome, "personal-chats", "workspaces", "chart.png");
    fs.mkdirSync(path.dirname(viewed), { recursive: true });
    fs.copyFileSync(savedPath, viewed);
    await expect(scope.call("getImageDataUrl", { path: viewed })).resolves.toMatchObject({
      result: { dataUrl: expect.stringMatching(/^data:image\/png;base64,/) },
    });

    await expect(scope.call("saveTempAttachment", {
      filename: "fake.png",
      mimeType: "image/png",
      base64: Buffer.from("not an image").toString("base64"),
    })).rejects.toThrow(/MIME type does not match/);
  });

  it("stages any non-image file as bytes under a fresh name in hidden state", async () => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    const attachmentsRoot = path.join(adeHome, "personal-chats", "state", ".daex", "attachments");
    const csv = "name,total\nada,3\n";

    const first = await scope.call("saveTempAttachment", {
      filename: "../../report.csv",
      mimeType: "text/csv",
      base64: Buffer.from(csv).toString("base64"),
    });
    const second = await scope.call("saveTempAttachment", {
      filename: "report.csv",
      base64: Buffer.from(csv).toString("base64"),
    });
    const firstPath = (first.result as { path: string }).path;
    const secondPath = (second.result as { path: string }).path;
    // The caller never picks the path: only the extension survives, under a
    // UUID name, so two saves of one name never overwrite each other.
    expect(path.dirname(firstPath)).toBe(attachmentsRoot);
    expect(path.basename(firstPath)).toMatch(/^[0-9a-f-]{36}\.csv$/);
    expect(secondPath).not.toBe(firstPath);
    expect(fs.readFileSync(firstPath, "utf8")).toBe(csv);
  });

  it.each([
    ["invalid base64", { filename: "notes.txt", base64: "not base64!!" }, /base64 is invalid/],
    ["an empty file", { filename: "notes.txt", base64: "" }, /base64 is invalid/],
    ["more than the attachment cap", {
      filename: "big.bin",
      base64: "A".repeat(Math.ceil((10 * 1024 * 1024 + 4) / 3) * 4),
    }, /10 MB|cap|too large|limit/i],
  ])("refuses a non-image attachment with %s", async (_label, args, error) => {
    const { createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime });
    await expect(scope.call("saveTempAttachment", args)).rejects.toThrow(error);
    const attachmentsRoot = path.join(adeHome, "personal-chats", "state", ".daex", "attachments");
    expect(fs.existsSync(attachmentsRoot) ? fs.readdirSync(attachmentsRoot) : []).toEqual([]);
  });

  it.each([
    // [runtime profile, requested personalProfile, stored profile, session profile]
    ["chat", "assistant", "assistant", "workflow"],
    ["chat", undefined, "embedded", "light"],
    ["chat", "embedded", "embedded", "light"],
    ["embedded", "assistant", "embedded", "light"],
  ] as const)("creates on a %s runtime asked for %s as %s", async (runtimeProfile, requested, stored, sessionProfile) => {
    const { service, createRuntime } = fixture();
    const scope = new PersonalChatScope({ createRuntime, runtimeProfile });
    await scope.call("create", {
      provider: "codex",
      model: "gpt-5",
      ...(requested ? { personalProfile: requested } : {}),
    });
    expect(service.createSession).toHaveBeenCalledWith(expect.objectContaining({
      surface: "personal",
      personalProfile: stored,
      sessionProfile,
    }));
    await scope.dispose();
  });

  it.each([
    // [runtime profile, action, assistant claim on the call, expect adoption]
    ["chat", "getSummary", true, true],
    ["chat", "send", true, true],
    ["chat", "steer", true, true],
    ["chat", "send", false, false],
    ["embedded", "send", true, false],
  ] as const)("on a %s runtime, %s with claim=%s adopts a legacy row: %s", async (runtimeProfile, action, claim, adopts) => {
    const { service, createRuntime } = fixture();
    const adopt = vi.fn(() => true);
    Object.assign(service, { adoptLegacyPersonalSessionAsAssistant: adopt });
    const scope = new PersonalChatScope({ createRuntime, runtimeProfile });

    await scope.call(action, {
      sessionId: "chat-1",
      ...(action === "getSummary" ? {} : { text: "hi" }),
      ...(claim ? { personalProfile: "assistant" } : {}),
    });

    expect(adopt.mock.calls).toEqual(adopts ? [["chat-1"]] : []);
    // The claim is the scope's business: no chat service method receives it.
    const forwarded = (action === "send" ? service.sendMessage.mock.calls
      : action === "steer" ? service.steer.mock.calls : []) as unknown as Array<[Record<string, unknown>]>;
    expect(forwarded).toHaveLength(action === "getSummary" ? 0 : 1);
    for (const [args] of forwarded) expect(args).not.toHaveProperty("personalProfile");
    await scope.dispose();
  });

  it.each([
    // [runtime profile, the row's stored profile, claim on the lookup, lane-only skills withheld]
    ["chat", "assistant", false, true],
    ["chat", undefined, true, true],
    ["chat", undefined, false, false],
    ["chat", "embedded", true, false],
    ["embedded", "assistant", true, false],
  ] as const)("on a %s runtime, a %s chat's / menu (claim=%s) withholds lane-only skills: %s", async (
    runtimeProfile,
    stored,
    claim,
    withheld,
  ) => {
    const { summary, service, createRuntime } = fixture();
    service.getSessionSummary.mockImplementation(async (sessionId: string) =>
      sessionId === summary.sessionId ? { ...summary, ...(stored ? { personalProfile: stored } : {}) } as never : null);
    const commands = [
      { name: "/ade-browser" },
      { name: "/ade-lanes-git" },
      { name: "/ade:ade-pr-workflows" },
      { name: "/review" },
    ];
    Object.assign(service, { getSlashCommands: vi.fn(() => commands) });
    const scope = new PersonalChatScope({ createRuntime, runtimeProfile });

    const response = await scope.call("slashCommands", {
      sessionId: "chat-1",
      ...(claim ? { personalProfile: "assistant" } : {}),
    });

    const names = (response.result as Array<{ name: string }>).map((command) => command.name);
    expect(names).toEqual(withheld ? ["/ade-browser", "/review"] : commands.map((command) => command.name));
    // The lookup reads the personal workspace, never a caller's project lane.
    expect((service as unknown as { getSlashCommands: ReturnType<typeof vi.fn> }).getSlashCommands)
      .toHaveBeenCalledWith(expect.objectContaining({ sessionId: "chat-1", laneId: "internal-lane" }));
    await scope.dispose();
  });

  it("reuses draft slash commands for 15 seconds but always refreshes a session lookup", async () => {
    vi.useFakeTimers();
    const { service, createRuntime } = fixture();
    const getSlashCommands = vi.fn(() => [{ name: "/review" }]);
    Object.assign(service, { getSlashCommands });
    const scope = new PersonalChatScope({ createRuntime });
    try {
      const draft = { provider: "codex", personalProfile: "assistant" };
      await scope.call("slashCommands", draft);
      vi.advanceTimersByTime(14_999);
      await scope.call("slashCommands", draft);
      expect(getSlashCommands).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      await scope.call("slashCommands", draft);
      expect(getSlashCommands).toHaveBeenCalledTimes(2);
      await scope.call("slashCommands", { sessionId: "chat-1" });
      await scope.call("slashCommands", { sessionId: "chat-1" });
      expect(getSlashCommands).toHaveBeenCalledTimes(4);
    } finally {
      await scope.dispose();
    }
  });

  it("pins a chat and reports the agent's own row state on the next list", async () => {
    const { runtime, createRuntime } = fixture();
    const row: Record<string, unknown> = { transcriptPath: "/tmp/chat-1.jsonl" };
    Object.assign(runtime.sessionService, {
      get: vi.fn(() => row),
      updateMeta: vi.fn(({ pinned }: { pinned: boolean }) => { row.pinned = pinned; }),
      setSessionActivity: vi.fn((_id: string, value: string | null) => { row.activityStatus = value; return true; }),
      setStatusNote: vi.fn((_id: string, note: string | null) => { row.statusNote = note; return true; }),
      requestAttention: vi.fn((_id: string, message: string) => {
        row.attentionRequestedAt = "2026-01-01T00:01:00.000Z";
        row.attentionMessage = message;
        return true;
      }),
    });
    const scope = new PersonalChatScope({ createRuntime });

    await expect(scope.call("setPinned", { sessionId: "chat-1", pinned: true }))
      .resolves.toMatchObject({ result: { sessionId: "chat-1", pinned: true } });
    await scope.call("setSessionActivity", { sessionId: "chat-1", value: "testing" });
    await scope.call("setSessionStatusNote", { sessionId: "chat-1", note: "Drafting" });
    await scope.call("requestSessionAttention", { sessionId: "chat-1", message: "Which file?" });

    const listed = await scope.call("list", {});
    expect(listed.result).toEqual([expect.objectContaining({
      sessionId: "chat-1",
      pinned: true,
      activityStatus: "testing",
      statusNote: "Drafting",
      attentionMessage: "Which file?",
    })]);

    // Every row action is refused for a chat that is not this scope's.
    await expect(scope.call("setPinned", { sessionId: "other", pinned: true })).rejects.toThrow();
    await expect(scope.call("setSessionStatusNote", { sessionId: "chat-1", note: 3 })).rejects.toThrow(/string `note`/);
    await expect(scope.call("requestSessionAttention", { sessionId: "chat-1" })).rejects.toThrow(/message/);
    await scope.dispose();
  });
});

describe("validatePersonalHostCwd", () => {
  // Both platforms are exercised on whichever machine runs the suite: the
  // Windows rules are not the same rules with different separators, and a
  // macOS-only run would never see the drive-root or UNC cases at all.
  // The filesystem is injected in every case below, so these assertions are
  // about the rules and not about whatever the machine running the suite has
  // on disk. (`/home` really is a symlink on macOS, which is exactly the class
  // of surprise the canonicalization exists to catch in production.)
  const noSymlinks = { realpathSync: (target: string) => target };

  describe("on posix", () => {
    const context = {
      adeDir: "/home/producer/.ade",
      homeDir: "/home/producer",
      platform: "linux" as const,
      fs: noSymlinks,
    };

    it("returns undefined when nothing was asked for", () => {
      expect(validatePersonalHostCwd(undefined, context)).toBeUndefined();
      expect(validatePersonalHostCwd(null, context)).toBeUndefined();
      expect(validatePersonalHostCwd("   ", context)).toBeUndefined();
    });

    it("accepts an absolute path and normalizes it", () => {
      expect(validatePersonalHostCwd("/home/producer/Music/", context)).toBe("/home/producer/Music");
      expect(validatePersonalHostCwd("/home/producer/Music/../Audio", context))
        .toBe("/home/producer/Audio");
    });

    it.each([
      ["the root", "/"],
      ["a relative path", "Music"],
      ["a dot-relative path", "./Music"],
      ["a bare tilde", "~"],
      ["a tilde path", "~/Music"],
      ["the home directory itself", "/home/producer"],
      ["the ADE state directory", "/home/producer/.ade"],
      ["a path inside the ADE state directory", "/home/producer/.ade/personal-chats/state"],
      ["a non-string", 42],
    ])("refuses %s", (_label, value) => {
      expect(() => validatePersonalHostCwd(value, context)).toThrow(/^invalid_argument:/);
    });
  });

  describe("on win32", () => {
    const context = {
      adeDir: "C:\\Users\\Producer\\.ade",
      homeDir: "C:\\Users\\Producer",
      platform: "win32" as const,
      fs: noSymlinks,
    };

    it("accepts a drive-absolute path", () => {
      expect(validatePersonalHostCwd("C:\\Users\\Producer\\Music", context))
        .toBe("C:\\Users\\Producer\\Music");
    });

    it("accepts a UNC path below the share root", () => {
      expect(validatePersonalHostCwd("\\\\studio\\audio\\Sessions", context))
        .toBe("\\\\studio\\audio\\Sessions");
    });

    // path.win32.parse reports a UNC root as "\\", so the share root needs its
    // own test or a whole file server passes as an ordinary folder.
    it.each([
      ["a drive root", "C:\\"],
      ["a drive root with a forward slash", "C:/"],
      ["a bare UNC share root", "\\\\studio\\audio"],
      ["a UNC share root with a trailing separator", "\\\\studio\\audio\\"],
      ["a relative path", "Music\\Sessions"],
      ["a tilde path", "~\\Music"],
      ["the home directory itself", "C:\\Users\\Producer"],
      ["the ADE state directory", "C:\\Users\\Producer\\.ade\\personal-chats"],
    ])("refuses %s", (_label, value) => {
      expect(() => validatePersonalHostCwd(value, context)).toThrow(/^invalid_argument:/);
    });

    // Windows paths are case-insensitive, so a differently-cased spelling of
    // the ADE directory is the same directory and must be refused too.
    it("refuses the ADE state directory under a different case", () => {
      expect(() => validatePersonalHostCwd("c:\\users\\producer\\.ADE\\state", context))
        .toThrow(/^invalid_argument:/);
    });

    // Codex records cwd as `\\?\C:\...`. Node treats that as UNC, so a lexical
    // home / ADE-state / share-root check against the unprefixed spelling
    // misses unless the prefix is stripped before the refusals.
    it("refuses a prefixed spelling of the home directory", () => {
      expect(() => validatePersonalHostCwd("\\\\?\\C:\\Users\\Producer", context))
        .toThrow(/must not be the home directory itself/);
    });

    it("refuses a prefixed spelling of a UNC share root", () => {
      expect(() => validatePersonalHostCwd("\\\\?\\UNC\\studio\\audio", context))
        .toThrow(/must not be a filesystem root/);
    });

    it("accepts a prefixed path below home and returns the unprefixed spelling", () => {
      expect(validatePersonalHostCwd("\\\\?\\C:\\Users\\Producer\\Music", context))
        .toBe("C:\\Users\\Producer\\Music");
    });
  });

  // macOS volumes are case-insensitive by default, so a differently-cased
  // spelling names the same directory there exactly as it does on Windows.
  // Folding only on win32 left the guard skipped while the OS opened the very
  // same folder.
  describe("on darwin", () => {
    const context = {
      adeDir: "/Users/producer/.ade",
      homeDir: "/Users/producer",
      platform: "darwin" as const,
      fs: noSymlinks,
    };

    it("refuses the ADE state directory spelled in a different case", () => {
      expect(() => validatePersonalHostCwd("/Users/producer/.ADE/state", context))
        .toThrow(/DAEX's own state directory/);
    });

    it("refuses the home directory spelled in a different case", () => {
      expect(() => validatePersonalHostCwd("/users/Producer", context))
        .toThrow(/must not be the home directory itself/);
    });

    it("still accepts an ordinary folder", () => {
      expect(validatePersonalHostCwd("/Users/producer/Music", context))
        .toBe("/Users/producer/Music");
    });
  });

  // A lexical check reads the symlink's own name and admits it; the agent then
  // runs with its working directory inside ADE's state, or at the filesystem
  // root. Canonicalizing the deepest existing ancestor is what closes it.
  describe("symlink canonicalization", () => {
    const links: Record<string, string> = {
      "/home/producer/work/ade-shortcut": "/home/producer/.ade",
      "/home/producer/work/root-shortcut": "/",
      "/home/producer/work/home-shortcut": "/home/producer",
    };
    const context = {
      adeDir: "/home/producer/.ade",
      homeDir: "/home/producer",
      platform: "linux" as const,
      fs: {
        realpathSync: (target: string): string => {
          if (target in links) return links[target] as string;
          const existing = ["/", "/home", "/home/producer", "/home/producer/.ade", "/home/producer/work"];
          if (existing.includes(target)) return target;
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
      },
    };

    it("refuses a symlink that points into ADE's state directory", () => {
      expect(() => validatePersonalHostCwd("/home/producer/work/ade-shortcut", context))
        .toThrow(/DAEX's own state directory/);
    });

    it("refuses a symlink whose target is inside ADE's state directory", () => {
      expect(() => validatePersonalHostCwd("/home/producer/work/ade-shortcut/state", context))
        .toThrow(/DAEX's own state directory/);
    });

    it("refuses a symlink to the filesystem root", () => {
      expect(() => validatePersonalHostCwd("/home/producer/work/root-shortcut", context))
        .toThrow(/must not be a filesystem root/);
    });

    it("refuses a symlink to the home directory itself", () => {
      expect(() => validatePersonalHostCwd("/home/producer/work/home-shortcut", context))
        .toThrow(/must not be the home directory itself/);
    });

    it("returns the canonical path for a directory that does not exist yet", () => {
      // The create path mkdirs the directory AFTER this returns, so the walk
      // must resolve the deepest existing ancestor and re-join the tail.
      expect(validatePersonalHostCwd("/home/producer/work/new-project/nested", context))
        .toBe("/home/producer/work/new-project/nested");
    });
  });
});
