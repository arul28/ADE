import {
  AgentChatEventEnvelope,
  SCHEDULE_TEST_START,
  codexAppServerSpawns,
  createAgentChatService,
  expectProcessTreeSignalled,
  createScheduledWorkDb,
  createService,
  fs,
  installClaudeResponseFixture,
  installClaudeWakeupFixture,
  makeLaneLinearIssue,
  makeLinearIssueContextAttachment,
  mockState,
  path,
  query,
  readPersistedChatState,
  storedWakeup,
  streamText,
  tmpHomeRoot,
  tmpRoot,
  waitFor,
  waitForEvent,
  waitForFakeTimers,
  writePersistedChatState,
} from "./agentChatService.testHarness";
import { writeJsonWithPrevious } from "../state/durableFile";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import { symlinksSupported } from "../../../test/symlinks";
import { ChatRuntimeOwnedElsewhereError, resolveAdeHomeForOwnership } from "./chatRuntimeOwnership";
import type { SyncCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { createJiraCredentialService } from "../jira/jiraCredentialService";
import { createJiraService } from "../jira/jiraService";
import { createIssueTrackerService } from "../issueTrackers/issueTrackerService";

class MemoryJiraCredentialStore implements SyncCredentialStore {
  private values = new Map<string, string>();
  async get(key: string): Promise<string | null> { return this.getSync(key); }
  async set(key: string, value: string): Promise<void> { this.setSync(key, value); }
  async delete(key: string): Promise<void> { this.deleteSync(key); }
  getSync(key: string): string | null { return this.values.get(key) ?? null; }
  setSync(key: string, value: string): void { this.values.set(key, value); }
  deleteSync(key: string): void { this.values.delete(key); }
  updateSync(updater: (values: Record<string, string>) => boolean | void): void {
    const next = Object.fromEntries(this.values);
    if (updater(next) !== false) this.values = new Map(Object.entries(next));
  }
}

describe("createAgentChatService", () => {
  describe("hasRetainableSessions", () => {
    it("is true while any chat session is open and false after it is closed", async () => {
      const { service } = createService();
      expect(service.hasRetainableSessions()).toBe(false);

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      // Idle session (no active turn, no pending input) — hasActiveWorkloads
      // is narrow and returns false. hasRetainableSessions must still report
      // true so project-context rebalancing keeps the agent runtime alive
      // for an instant resume after a project switch.
      expect(service.hasActiveWorkloads()).toBe(false);
      expect(service.hasRetainableSessions()).toBe(true);

      await service.dispose({ sessionId: session.id });
      expect(service.hasRetainableSessions()).toBe(false);
    });
  });

  describe("releaseUnattendedRuntimes", () => {
    /**
     * The brain calls this with a 30 s window while no window, remote client or
     * paired device is connected. Each row puts one chat in the state a guard
     * exists for, ages its activity past that window, and asks for the release
     * at the exact moment the guard applies: only a finished chat may give its
     * process back. A teardown here ends the turn, the question or the send the
     * row set up, so a wrong answer loses work rather than time.
     *
     * The row owns the call, not the test body: the preparing row must release
     * in the same task as its send, before any await lets the send dispatch.
     */
    type ReleaseResult = { released: number; kept: number };
    type ReleaseContext = {
      /** Move the activity clock past the release window, without touching timers. */
      ageActivity: () => void;
      release: (idleMs?: number) => ReleaseResult;
    };
    type ReleaseRow = {
      name: string;
      expects: ReleaseResult;
      prepare: (
        service: ReturnType<typeof createService>["service"],
        sessionId: string,
        context: ReleaseContext,
      ) => Promise<{ result: ReleaseResult; cleanup: () => Promise<void> }>;
    };
    const RELEASE_WINDOW_MS = 30_000;

    /** A Claude turn held open after dispatch: its stream finishes when `open` runs. */
    function heldTurn() {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      vi.mocked(streamText).mockImplementation(() => ({
        fullStream: (async function* () {
          await gate;
          yield { type: "finish", totalUsage: { inputTokens: 1, outputTokens: 1 } };
        })(),
      }) as any);
      return { open };
    }

    it.each<ReleaseRow>([
      {
        name: "a finished chat",
        expects: { released: 1, kept: 0 },
        prepare: async (_service, _sessionId, { ageActivity, release }) => {
          ageActivity();
          return { result: release(), cleanup: async () => {} };
        },
      },
      {
        name: "a chat that has not been quiet long enough",
        expects: { released: 0, kept: 1 },
        prepare: async (_service, _sessionId, { ageActivity, release }) => {
          ageActivity();
          // The brain always asks for 30 s; a 60 s ask is how a longer quiet
          // window is expressed without waiting.
          return { result: release(60_000), cleanup: async () => {} };
        },
      },
      {
        name: "a chat with a question waiting on the person",
        expects: { released: 0, kept: 1 },
        prepare: async (service, sessionId, { ageActivity, release }) => {
          const controller = new AbortController();
          void service.requestChatInput({
            chatSessionId: sessionId,
            title: "Which one?",
            body: "Pick one.\n1. Alpha\n2. Beta",
            signal: controller.signal,
          }).catch(() => {});
          await vi.waitFor(() => {
            expect(service.listPendingInputs({ sessionId }).requests.length).toBeGreaterThan(0);
          });
          // The card is up and its own event is old, so only the pending-input
          // guard can keep this chat.
          ageActivity();
          return { result: release(), cleanup: async () => controller.abort() };
        },
      },
      {
        name: "a chat whose turn is running",
        expects: { released: 0, kept: 1 },
        prepare: async (service, sessionId, { ageActivity, release }) => {
          const { open } = heldTurn();
          const send = service.sendMessage(
            { sessionId, text: "Work while nobody is connected." },
            { awaitDispatch: true },
          );
          await send;
          // Dispatched and reading as active, not merely accepted: this row
          // must be kept by the running turn, not by the send's clock.
          const summary = await service.getSessionSummary(sessionId);
          expect(summary?.status).toBe("active");
          ageActivity();
          return {
            result: release(),
            cleanup: async () => {
              open();
              await send.catch(() => {});
            },
          };
        },
      },
      {
        name: "a chat whose send is still preparing its turn",
        expects: { released: 0, kept: 1 },
        prepare: async (service, sessionId, { ageActivity, release }) => {
          expect((await service.getSessionSummary(sessionId))?.status).toBe("idle");
          expect((await service.getSessionSummary(sessionId))?.turnAcceptedAt).toBeUndefined();
          const { open } = heldTurn();
          ageActivity();
          // Called and released in one task, with no await between: the send
          // has started and its pre-steps are still running, so the chat reads
          // idle with no accepted turn — the window that used to be released.
          const send = service.sendMessage({
            sessionId,
            text: "Send while nobody is connected.",
          }).catch(() => {});
          const result = release();
          return {
            result,
            cleanup: async () => {
              open();
              await send;
            },
          };
        },
      },
    ])("keeps the process for $name", async (row) => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      // Only the clock moves: the service's own timers stay real, and the held
      // stream above never needs one to finish.
      vi.useFakeTimers({ toFake: ["Date"] });
      let cleanup: () => Promise<void> = async () => {};
      try {
        const prepared = await row.prepare(service, session.id, {
          ageActivity: () => vi.setSystemTime(Date.now() + RELEASE_WINDOW_MS + 10_000),
          release: (idleMs = RELEASE_WINDOW_MS) => service.releaseUnattendedRuntimes(idleMs),
        });
        cleanup = prepared.cleanup;
        expect(prepared.result).toEqual(row.expects);
      } finally {
        vi.useRealTimers();
        await cleanup();
      }
    });
  });

  describe("dispose", () => {
    it("only writes the persisted chat summary when the session is explicitly disposed", async () => {
      vi.mocked(streamText).mockReturnValue({
        fullStream: (async function* () {
          yield { type: "finish", totalUsage: { inputTokens: 1, outputTokens: 1 } };
        })(),
      } as any);

      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      await service.runSessionTurn({
        sessionId: session.id,
        text: "Investigate the flaky login tests",
      });

      expect(sessionService.setSummary).not.toHaveBeenCalled();

      await service.dispose({ sessionId: session.id });

      expect(sessionService.setSummary).toHaveBeenCalledWith(
        session.id,
        expect.stringContaining("Session closed"),
      );
    });

    it("dispose quarantines durable provider schedules instead of hiding live provider work", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb();
      const events: AgentChatEventEnvelope[] = [];
      installClaudeWakeupFixture({
        sdkSessionId: "sdk-dispose-cancel",
        delaySeconds: 60,
      });
      const { service, sessionService } = createService({
        db: scheduledWork.db,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "Check CI again later.",
      });
      expect(scheduledWork.readState()?.schedules).toEqual([
        expect.objectContaining({ sessionId: session.id, status: "scheduled" }),
      ]);

      await service.dispose({ sessionId: session.id });

      expect(sessionService.get(session.id)).toEqual(expect.objectContaining({
        status: "disposed",
        endedAt: expect.any(String),
      }));
      expect(scheduledWork.readState()?.schedules).toEqual([
        expect.objectContaining({ sessionId: session.id, status: "paused", pausedFlag: true }),
      ]);
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({
          sessionId: session.id,
          event: expect.objectContaining({
            type: "scheduled_work_update",
            status: "paused",
          }),
        }),
      ]));
      service.forceDisposeAll();
    });

    it("a scheduled fire after dispose does not resume the session", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb();
      const events: AgentChatEventEnvelope[] = [];
      installClaudeWakeupFixture({
        sdkSessionId: "sdk-dispose-no-fire",
        delaySeconds: 1,
      });
      const { service, sessionService } = createService({
        db: scheduledWork.db,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "Wake once to check CI.",
      });
      await service.dispose({ sessionId: session.id });
      const startedTurnsBeforeAdvance = events.filter((event) =>
        event.sessionId === session.id
        && event.event.type === "status"
        && event.event.turnStatus === "started"
      ).length;

      await vi.advanceTimersByTimeAsync(65_000);

      expect(sessionService.get(session.id)).toEqual(expect.objectContaining({
        status: "disposed",
        endedAt: expect.any(String),
      }));
      expect(scheduledWork.readState()?.schedules[0]?.status).toBe("paused");
      expect(events.filter((event) =>
        event.sessionId === session.id
        && event.event.type === "status"
        && event.event.turnStatus === "started"
      )).toHaveLength(startedTurnsBeforeAdvance);
      expect(events.some((event) =>
        event.sessionId === session.id
        && event.event.type === "user_message"
        && event.event.metadata?.scheduledWake != null
      )).toBe(false);
      service.forceDisposeAll();
    });

    it("injects the overdue prompt when the live Claude native scheduler misses its tick", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb();
      const events: AgentChatEventEnvelope[] = [];
      const { send } = installClaudeWakeupFixture({
        sdkSessionId: "sdk-backstop-input",
        delaySeconds: 60,
        prompt: "Deliver the missed native wake through ADE.",
        // The provider never emits a native cron turn after the foreground
        // result. ADE must push a real user message into this live query.
        lingerAfterTurn: new Promise<void>(() => undefined),
      });
      const { service } = createService({
        db: scheduledWork.db,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      const foregroundTurn = service.runSessionTurn({
        sessionId: session.id,
        text: "Schedule a native wake.",
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await foregroundTurn;
      const sendsBeforeBackstop = send.mock.calls.length;
      await vi.advanceTimersByTimeAsync(149_000);
      expect(scheduledWork.readState()?.schedules[0]?.status).toBe("fired");
      expect(send).toHaveBeenCalledTimes(sendsBeforeBackstop + 1);
      expect(events.some((event) =>
        event.sessionId === session.id
        && event.event.type === "user_message"
        && event.event.metadata?.scheduledWake?.reason === "Check PR CI"
        && event.event.text === "Deliver the missed native wake through ADE."
      )).toBe(true);

      await service.dispose({ sessionId: session.id });
      service.forceDisposeAll();
    });

    it("evicts disposed chats from the live managed session cache", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      expect(await service.getSlashCommands({ sessionId: session.id })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "/clear" }),
        ]),
      );

      await service.dispose({ sessionId: session.id });

      expect(await service.getSlashCommands({ sessionId: session.id })).toEqual([]);
    });

    it("terminates the Codex runtime process tree when disposing a live Codex chat", async () => {
      const processKillSpy = vi.spyOn(process, "kill").mockImplementation(() => true as any);
      vi.useFakeTimers();
      try {
        const { service } = createService();
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.4",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Inspect the repo",
        }, { awaitDispatch: true });

        await service.dispose({ sessionId: session.id });

        // Its own process group on POSIX, so the group signal reaches the tree.
        const appServer = codexAppServerSpawns()[0]!;
        expect(appServer.options).toEqual(expect.objectContaining({ detached: process.platform !== "win32" }));
        await expectProcessTreeSignalled({ callIndex: appServer.callIndex, signal: "SIGTERM", processKill: processKillSpy });

        await vi.advanceTimersByTimeAsync(1500);
        await expectProcessTreeSignalled({ callIndex: appServer.callIndex, signal: "SIGKILL", processKill: processKillSpy });
      } finally {
        vi.useRealTimers();
      }
    });

    it("throws when disposing an unknown session", async () => {
      const { service } = createService();
      await expect(service.dispose({ sessionId: "no-such-session" })).rejects.toThrow(/not found/i);
    });

      });

  describe("disposeAll", () => {
    it("cancels the startup handoff sweep before the database closes", async () => {
      vi.useFakeTimers();
      let databaseOpen = true;
      const db = {
        getJson: vi.fn(() => null),
        setJson: vi.fn(),
        all: vi.fn(() => {
          if (!databaseOpen) throw new Error("database is not open");
          return [];
        }),
      };
      const transport = {
        listMachines: vi.fn(async () => []),
        callAction: vi.fn(async () => ({ machine: { machineKey: "machine", name: "Machine" }, result: null })),
      };
      const { service } = createService({
        db,
        crossMachineHandoffTransport: () => transport,
      });

      await service.disposeAll();
      databaseOpen = false;
      db.all.mockClear();
      await vi.advanceTimersByTimeAsync(5_001);

      expect(db.all).not.toHaveBeenCalled();
    });

    it("asks the Claude subprocess reaper to terminate remaining SDK children", async () => {
      const claudeSubprocessReaper = {
        register: vi.fn(),
        spawnClaudeCodeProcess: vi.fn(),
        reapForSession: vi.fn(),
        reapAll: vi.fn(),
        liveRecords: vi.fn(() => []),
      };
      const { service } = createService({ claudeSubprocessReaper });

      await expect(service.disposeAll()).resolves.toBeUndefined();

      expect(claudeSubprocessReaper.reapAll).toHaveBeenCalledWith("dispose_all");
    });

    it("disposeAll ends a chat at rest as completed and preserves its scheduled work", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb();
      installClaudeWakeupFixture({
        sdkSessionId: "sdk-dispose-all-detached",
        delaySeconds: 60,
      });
      const { service, sessionService } = createService({ db: scheduledWork.db });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "Schedule work across restart.",
      });
      // Loaded here, but its runtime is another brain's: not this process's to
      // end as completed, so it keeps the state a stop has always left it.
      const elsewhere = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      sessionService.setOwnerPid(elsewhere.id, 9_999, "2026-11-17T04:00:00.000Z");

      await service.disposeAll();

      // At rest, so the next start's restart recovery does not load it.
      expect(sessionService.get(session.id)).toEqual(expect.objectContaining({
        status: "completed",
        endedAt: expect.any(String),
      }));
      expect(sessionService.get(elsewhere.id)?.status).toBe("detached");
      expect(scheduledWork.readState()?.schedules.filter((row) => row.sessionId === session.id)).toEqual([
        expect.objectContaining({ sessionId: session.id, status: "scheduled" }),
      ]);
    });

    it("keeps a chat's work on another machine across a restart", async () => {
      // The tools pane finds the simulator a chat started on a Mac through
      // this record. A restart used to drop it, so the pane offered to boot a
      // simulator that was already running there.
      const db = createScheduledWorkDb().db;
      const first = createService({ db });
      const session = await first.service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
      first.service.noteRemoteWork({
        sessionId: session.id,
        machineKey: "mac-studio",
        machineName: "Mac Studio",
        machinePlatform: "darwin",
        projectId: "project-there",
        projectRootPath: "/Volumes/Dev/ADE",
        terminalId: null,
        workCopyLaneId: "remote-work-abc123",
        usesSimulator: true,
      });
      await first.service.disposeAll();

      const ended = vi.fn();
      const restarted = createService({ db, onRemoteWorkChatEnded: ended });
      const summary = await restarted.service.getSessionSummary(session.id);
      expect(summary?.remoteWork).toEqual([
        expect.objectContaining({ machineKey: "mac-studio", workCopyLaneId: "remote-work-abc123", usesSimulator: true }),
      ]);

      // A second brain that has the chat loaded and records work elsewhere:
      // a later save of any field in the first brain keeps it.
      const sibling = createService({ db });
      await sibling.service.updateSession({ sessionId: session.id, reasoningEffort: "high" });
      restarted.service.noteRemoteWork({
        sessionId: session.id,
        machineKey: "macbook",
        machineName: "MacBook Pro",
        machinePlatform: "darwin",
        projectId: "project-there",
        projectRootPath: "/Users/me/ADE",
        terminalId: "term-1",
        workCopyLaneId: "remote-work-def456",
        usesSimulator: false,
      });
      await sibling.service.updateSession({ sessionId: session.id, reasoningEffort: "low" });
      expect((await createService({ db }).service.getSessionSummary(session.id))?.remoteWork?.map((use) => use.machineKey))
        .toEqual(["mac-studio", "macbook"]);
      sibling.service.forceDisposeAll();

      // A clean while the chat is not loaded here is saved too.
      restarted.service.noteRemoteWorkCleaned({ sessionId: session.id, machineKey: "macbook" });
      expect((await createService({ db }).service.getSessionSummary(session.id))?.remoteWork)
        .toEqual(expect.arrayContaining([expect.objectContaining({ machineKey: "macbook", workCopyLaneId: null, terminalIds: [] })]));
      // Archiving the lane still cleans up on that machine.
      restarted.service.releaseRemoteWorkForLane("lane-1", "archived");
      expect(ended).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: session.id,
        uses: expect.arrayContaining([expect.objectContaining({ machineKey: "mac-studio" }), expect.objectContaining({ machineKey: "macbook" })]),
      }));
      restarted.service.forceDisposeAll();
    });

    it("scheduled fire into a chat a stop ended at rest still delivers by cold resume", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb();
      installClaudeWakeupFixture({
        sdkSessionId: "sdk-detached-cold-resume",
        delaySeconds: 60,
        prompt: "Deliver this wake after restart.",
      });
      const first = createService({ db: scheduledWork.db });
      const session = await first.service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await first.service.runSessionTurn({
        sessionId: session.id,
        text: "Schedule restart work.",
      });
      await first.service.disposeAll();
      expect(first.sessionService.get(session.id)?.status).toBe("completed");

      const events: AgentChatEventEnvelope[] = [];
      installClaudeResponseFixture({
        sdkSessionId: "sdk-detached-cold-resume",
        responseText: "Cold scheduled work delivered.",
      });
      const restarted = createService({
        db: scheduledWork.db,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      await restarted.service.refreshScheduledWork();

      await vi.advanceTimersByTimeAsync(150_000);
      await waitForFakeTimers(() => {
        expect(events.some((event) =>
          event.sessionId === session.id
          && event.event.type === "user_message"
          && event.event.metadata?.scheduledWake?.reason === "Check PR CI"
        )).toBe(true);
      });

      expect(restarted.sessionService.get(session.id)).toEqual(expect.objectContaining({
        status: "running",
        endedAt: null,
      }));
      expect(events.some((event) =>
        event.sessionId === session.id
        && event.event.type === "done"
        && event.event.status === "completed"
      )).toBe(true);
      expect(scheduledWork.readState()?.schedules[0]?.status).toBe("done");
      restarted.service.forceDisposeAll();
    });
  });

  describe("disposeForLane", () => {
    it("cancels schedules for lane sessions including unmanaged ones", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      mockState.sessions.set("unmanaged-lane-1", {
        id: "unmanaged-lane-1",
        laneId: "lane-1",
        toolType: "claude-chat",
        status: "running",
        startedAt: new Date().toISOString(),
        endedAt: null,
        archivedAt: null,
      });
      mockState.sessions.set("unmanaged-lane-2", {
        id: "unmanaged-lane-2",
        laneId: "lane-2",
        toolType: "claude-chat",
        status: "running",
        startedAt: new Date().toISOString(),
        endedAt: null,
        archivedAt: null,
      });
      const scheduledWork = createScheduledWorkDb({
        version: 1,
        schedules: [
          storedWakeup("unmanaged-lane-1"),
          storedWakeup("unmanaged-lane-2"),
          storedWakeup("missing-session"),
        ],
        pausedSessionIds: [],
      });
      const { service } = createService({ db: scheduledWork.db });

      await expect(service.disposeForLane("lane-1")).resolves.toBe(0);

      expect(scheduledWork.readState()?.schedules).toEqual([
        expect.objectContaining({ sessionId: "missing-session", status: "cancelled" }),
        expect.objectContaining({ sessionId: "unmanaged-lane-1", status: "cancelled" }),
        expect.objectContaining({ sessionId: "unmanaged-lane-2", status: "scheduled" }),
      ]);
      service.forceDisposeAll();
    });
  });

  describe("forceDisposeAll", () => {
    it("ends a chat at rest as completed and leaves a chat with a turn in flight for the host to detach", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const brain = { pid: 4_321, startedAt: "2026-11-17T05:00:00.000Z" };
      const { service, sessionService } = createService({
        processRegistry: { ...brain, isProcessIdentityLive: () => true },
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const resting = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      const working = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      // Loaded here, but its runtime is another brain's: never this brain's to end.
      const elsewhere = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      sessionService.setOwnerPid(elsewhere.id, 9_999, "2026-11-17T04:00:00.000Z");
      await service.sendMessage({ sessionId: working.id, text: "Start a turn that is still active during shutdown." }, { awaitDispatch: true });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.sessionId === working.id && event.event.type === "status" && event.event.turnStatus === "started",
      );

      service.forceDisposeAll();

      expect(sessionService.get(resting.id)?.status).toBe("completed");
      expect(sessionService.get(working.id)?.status).toBe("running");
      expect(sessionService.get(elsewhere.id)?.status).toBe("running");
      // The host's last step, as both hosts run it: the turn the stop cut off resumes at the next start.
      sessionService.endRunningSessionsOwnedBy([brain]);
      expect(sessionService.get(working.id)?.status).toBe("detached");
      expect(sessionService.get(elsewhere.id)?.status).toBe("running");
    });

    it("rejects active runSessionTurn calls during shutdown", async () => {
      let releaseStream!: () => void;
      const streamGate = new Promise<void>((resolve) => {
        releaseStream = () => resolve();
      });
      vi.mocked(streamText).mockReturnValue({
        fullStream: (async function* () {
          yield { type: "text-delta", textDelta: "Still working" };
          await streamGate;
        })(),
      } as any);

      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      const turn = service.runSessionTurn({
        sessionId: session.id,
        text: "Keep running",
        timeoutMs: null,
      });
      const turnExpectation = expect(turn).rejects.toThrow(/shutdown/i);

      try {
        service.forceDisposeAll();
        await turnExpectation;
      } finally {
        releaseStream();
      }
    });

    it("marks an active Codex app-server turn interrupted during shutdown", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Start a turn that is still active during shutdown.",
      }, { awaitDispatch: true });

      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "status"
          && event.event.turnStatus === "started"
          && event.event.turnId === "turn-1",
      );

      service.forceDisposeAll();

      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({
          event: expect.objectContaining({
            type: "system_notice",
            message: expect.stringMatching(/stopped this Codex turn/i),
            turnId: "turn-1",
          }),
        }),
        expect.objectContaining({
          event: expect.objectContaining({
            type: "status",
            turnStatus: "interrupted",
            turnId: "turn-1",
          }),
        }),
        expect.objectContaining({
          event: expect.objectContaining({
            type: "done",
            status: "interrupted",
            turnId: "turn-1",
          }),
        }),
      ]));
    });

    it("leaves the move store alone when a settled turn's callback runs after the database closes", async () => {
      // The turn-settled path defers the cross-machine check to a microtask,
      // and shutdown emits the interrupted `done` from inside the same
      // synchronous block that later closes the project database. So the
      // callback resumes against a closed handle unless it refuses to run for
      // a disposed service. A move waiting for this turn's end is the fixture:
      // unguarded, the callback reads it and writes it back after the close.
      const events: AgentChatEventEnvelope[] = [];
      let databaseOpen = true;
      let moveKey = "";
      const moveStoreAccessAfterClose: string[] = [];
      const db = {
        getJson: vi.fn((key: string) => {
          if (key !== moveKey) return null;
          if (!databaseOpen) moveStoreAccessAfterClose.push(`get ${key}`);
          return {
            record: {
              handoffId: "handoff-1",
              state: "pending",
              checkpoint: null,
              targetMachineKey: "machine-b",
              targetMachineName: "Machine B",
              mode: "brief",
              targetModelId: "gpt-5.4",
              includeChanges: false,
              requestedBy: "user",
              requestedAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              reason: null,
              targetLaneId: null,
              targetSessionId: null,
              continuedOn: null,
              resumedHere: false,
            },
            request: {
              machine: "machine-b",
              mode: "brief",
              continuationPrompt: null,
              includeChanges: false,
              clone: false,
              targetModelId: "gpt-5.4",
              queued: true,
            },
          };
        }),
        setJson: vi.fn((key: string) => {
          if (key === moveKey && !databaseOpen) moveStoreAccessAfterClose.push(`set ${key}`);
        }),
        all: vi.fn(() => []),
      };
      const { service } = createService({
        db,
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      moveKey = `agent-chat-cross-machine-move:v1:${session.id}`;
      await service.sendMessage({
        sessionId: session.id,
        text: "Start a turn that is still active during shutdown.",
      }, { awaitDispatch: true });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "status"
          && event.event.turnStatus === "started"
          && event.event.turnId === "turn-1",
      );

      service.forceDisposeAll();
      // The drain's last step, in the same synchronous block: the store closes.
      databaseOpen = false;
      await Promise.resolve();
      await Promise.resolve();

      // The shutdown did settle this turn, so the microtask really was queued;
      // it just found nothing it was allowed to do.
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({
          event: expect.objectContaining({
            type: "done",
            status: "interrupted",
            turnId: "turn-1",
          }),
        }),
      ]));
      expect(moveStoreAccessAfterClose).toEqual([]);
    });
  });

  describe("deleteSession", () => {
    it.each([
      { action: "delete" as const, warning: "agent_chat.scheduled_work_cancel_before_delete_failed" },
      { action: "archive" as const, warning: "agent_chat.scheduled_work_cancel_before_archive_failed" },
    ])("honors $action when provider schedule cancellation times out", async ({ action, warning }) => {
      vi.useFakeTimers();
      vi.setSystemTime(SCHEDULE_TEST_START);
      const scheduledWork = createScheduledWorkDb({
        version: 1,
        schedules: [storedWakeup("test-uuid-1", {
          provider: "claude",
          providerSessionId: "sdk-lifecycle-timeout",
          providerScheduleId: "provider-lifecycle-timeout",
          durable: true,
        })],
        pausedSessionIds: [],
      });
      installClaudeResponseFixture({
        sdkSessionId: "sdk-lifecycle-timeout",
        responseText: "I could not delete that schedule.",
      });
      const { service, sessionService, logger } = createService({ db: scheduledWork.db });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({
        sessionId: session.id,
        text: "Start the Claude session.",
      });

      const operation = action === "delete"
        ? service.deleteSession({ sessionId: session.id })
        : service.archiveSession({ sessionId: session.id });
      await vi.advanceTimersByTimeAsync(31_000);
      await expect(operation).resolves.toEqual(action === "delete" ? { recoverable: false } : undefined);

      expect(logger.warn).toHaveBeenCalledWith(
        warning,
        expect.objectContaining({ sessionId: session.id }),
      );
      if (action === "delete") {
        expect(sessionService.get(session.id)).toBeNull();
      } else {
        expect(sessionService.get(session.id)?.archivedAt).toEqual(expect.any(String));
      }
      expect(scheduledWork.readState()?.schedules).toEqual([
        expect.objectContaining({ status: "cancelled", terminalAt: expect.any(Number) }),
      ]);
      service.forceDisposeAll();
    });

    it("forgets the latest turn start of a deleted chat", async () => {
      installClaudeResponseFixture({
        sdkSessionId: "sdk-turn-start-delete",
        responseText: "Done.",
      });
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "sonnet",
      });
      await service.runSessionTurn({ sessionId: session.id, text: "Start the Claude session." });
      expect(service.getTurnStartedAt(session.id)).toEqual(expect.any(String));

      await service.deleteSession({ sessionId: session.id });

      expect(service.getTurnStartedAt(session.id)).toBeNull();
      service.forceDisposeAll();
    });

    it("removes persisted chat artifacts and the stored session row", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      const metadataPath = path.join(tmpRoot, ".ade", "cache", "chat-sessions", `${session.id}.json`);
      const dedicatedTranscriptPath = path.join(tmpRoot, ".ade", "transcripts", "chat", `${session.id}.jsonl`);
      const mainTranscriptPath = sessionService.get(session.id)?.transcriptPath ?? "";

      fs.writeFileSync(metadataPath, JSON.stringify({ sessionId: session.id }), "utf8");
      fs.mkdirSync(path.dirname(dedicatedTranscriptPath), { recursive: true });
      fs.writeFileSync(dedicatedTranscriptPath, "{\"event\":\"done\"}\n", "utf8");
      fs.mkdirSync(path.dirname(mainTranscriptPath), { recursive: true });
      fs.writeFileSync(mainTranscriptPath, "{\"event\":\"done\"}\n", "utf8");

      await service.dispose({ sessionId: session.id });
      await service.deleteSession({ sessionId: session.id });

      expect(sessionService.deleteSession).toHaveBeenCalledWith(session.id);
      expect(sessionService.get(session.id)).toBeNull();
      expect(fs.existsSync(metadataPath)).toBe(false);
      expect(fs.existsSync(dedicatedTranscriptPath)).toBe(false);
      expect(fs.existsSync(mainTranscriptPath)).toBe(false);
      await expect(service.getSessionSummary(session.id)).resolves.toBeNull();
    });

    it("leaves a recoverable chat's history in place when keeping it fails", async () => {
      const db = await openFreshKvDb(path.join(tmpRoot, "kept-chat.db"), { debug() {}, info() {}, warn() {}, error() {} } as never);
      try {
        const { service, sessionService } = createService({ db });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "opencode",
          model: "",
          modelId: "opencode/anthropic/claude-sonnet-5",
        });
        const metadataPath = path.join(tmpRoot, ".ade", "cache", "chat-sessions", `${session.id}.json`);
        const dedicatedTranscriptPath = path.join(tmpRoot, ".ade", "transcripts", "chat", `${session.id}.jsonl`);
        await service.dispose({ sessionId: session.id });
        // A chat that reached its agent (it names the agent's session), so Recently deleted keeps it.
        fs.writeFileSync(metadataPath, JSON.stringify({ sessionId: session.id, provider: "opencode", providerSessionId: "ses_kept1" }), "utf8");
        fs.mkdirSync(path.dirname(dedicatedTranscriptPath), { recursive: true });
        fs.writeFileSync(dedicatedTranscriptPath, "{\"event\":\"done\"}\n", "utf8");
        // A file where the kept folder goes: the move fails, as on a full disk.
        fs.writeFileSync(path.join(tmpRoot, ".ade", "cache", "deleted-chats"), "", "utf8");

        await service.deleteSession({ sessionId: session.id });

        expect(sessionService.get(session.id)).toBeNull();
        expect(db.get<{ id: string }>("select id from deleted_chats where id = ?", [session.id])?.id).toBe(session.id);
        expect(fs.readFileSync(dedicatedTranscriptPath, "utf8")).toBe("{\"event\":\"done\"}\n");
        expect(fs.existsSync(metadataPath)).toBe(true);
      } finally {
        db.close();
      }
    });

    it("disposes running chats before purging them", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      await service.deleteSession({ sessionId: session.id });

      expect(sessionService.end).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: session.id }),
      );
      expect(sessionService.deleteSession).toHaveBeenCalledWith(session.id);
    });

    it("terminates an automation Codex provider and cancels its open automation run", async () => {
      const processKillSpy = vi.spyOn(process, "kill").mockImplementation(() => true as any);
      const cancelRunForDeletedChat = vi.fn();
      vi.useFakeTimers();
      try {
        const { service, sessionService } = createService({
          getAutomationService: () => ({
            list: () => [],
            triggerManually: vi.fn(),
            listRuns: () => [],
            cancelRunForDeletedChat,
          }),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.4",
          surface: "automation",
          automationId: "release-ade",
          automationRunId: "run-release",
        });
        await service.sendMessage({
          sessionId: session.id,
          text: "Run the release.",
        }, { awaitDispatch: true });

        await service.deleteSession({ sessionId: session.id });

        const appServer = codexAppServerSpawns()[0]!;
        await expectProcessTreeSignalled({ callIndex: appServer.callIndex, signal: "SIGTERM", processKill: processKillSpy });
        expect(sessionService.get(session.id)).toBeNull();
        expect(cancelRunForDeletedChat).toHaveBeenCalledWith({
          sessionId: session.id,
          runId: "run-release",
        });

        await vi.advanceTimersByTimeAsync(1_500);
        await expectProcessTreeSignalled({ callIndex: appServer.callIndex, signal: "SIGKILL", processKill: processKillSpy });
      } finally {
        vi.useRealTimers();
      }
    });

    it("purges a running Codex chat even when app-server interrupt and archive requests hang", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service, sessionService } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Start a Codex turn.",
      }, { awaitDispatch: true });

      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "status"
          && event.event.turnStatus === "started"
          && event.event.turnId === "turn-1",
      );

      mockState.delayedCodexMethods.add("turn/interrupt");
      mockState.delayedCodexMethods.add("thread/archive");
      vi.useFakeTimers();
      try {
        const deleted = service.deleteSession({ sessionId: session.id });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(deleted).resolves.toEqual({ recoverable: false });
      } finally {
        vi.useRealTimers();
      }

      expect(sessionService.end).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: session.id, status: "disposed" }),
      );
      expect(sessionService.deleteSession).toHaveBeenCalledWith(session.id);
      expect(sessionService.get(session.id)).toBeNull();
    });

    it.skipIf(!symlinksSupported)("does not follow transcript symlinks outside ADE during purge", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      const mainTranscriptPath = sessionService.get(session.id)?.transcriptPath ?? "";
      const outsideTranscriptPath = path.join(tmpHomeRoot, "outside-transcript.jsonl");
      fs.writeFileSync(outsideTranscriptPath, "{\"event\":\"done\"}\n", "utf8");
      fs.mkdirSync(path.dirname(mainTranscriptPath), { recursive: true });
      fs.rmSync(mainTranscriptPath, { force: true });
      fs.symlinkSync(outsideTranscriptPath, mainTranscriptPath);

      await service.deleteSession({ sessionId: session.id });

      expect(fs.existsSync(outsideTranscriptPath)).toBe(true);
      expect(sessionService.deleteSession).toHaveBeenCalledWith(session.id);
    });
  });

  // --------------------------------------------------------------------------
  // cleanupStaleAttachments
  // --------------------------------------------------------------------------

  describe("cleanupStaleAttachments", () => {

    it("removes files older than 7 days", () => {
      const { service } = createService();
      const attachDir = path.join(tmpRoot, ".ade", "attachments");
      fs.mkdirSync(attachDir, { recursive: true });

      // Create an old file
      const oldFile = path.join(attachDir, "old-attachment.txt");
      fs.writeFileSync(oldFile, "old data");
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      fs.utimesSync(oldFile, eightDaysAgo, eightDaysAgo);

      // Create a recent file
      const recentFile = path.join(attachDir, "recent-attachment.txt");
      fs.writeFileSync(recentFile, "recent data");

      service.cleanupStaleAttachments();

      expect(fs.existsSync(oldFile)).toBe(false);
      expect(fs.existsSync(recentFile)).toBe(true);
    });

    it("preserves old image files still referenced by a prompt stash", () => {
      const attachDir = path.join(tmpRoot, ".ade", "attachments");
      fs.mkdirSync(attachDir, { recursive: true });
      const stashedImage = path.join(attachDir, "stashed-image.png");
      fs.writeFileSync(stashedImage, "image data");
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      fs.utimesSync(stashedImage, eightDaysAgo, eightDaysAgo);

      const { service } = createService({
        db: {
          getJson: vi.fn(),
          setJson: vi.fn(),
          run: vi.fn(),
          get: vi.fn().mockReturnValue({ site_id: "site-a" }),
          all: vi.fn().mockReturnValue([{
            attachments_json: JSON.stringify([{ path: stashedImage, type: "image" }]),
            attachment_origin_site_id: "site-a",
          }]),
        },
      });

      service.cleanupStaleAttachments();

      expect(fs.existsSync(stashedImage)).toBe(true);
    });
  });

  describe("turn-end linked Jira issue refresh", () => {
    it("skips Jira snapshots whose site differs from the connected site", async () => {
      installClaudeResponseFixture({ sdkSessionId: "sdk-linked-jira-site", responseText: "Done." });
      const jiraFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/myself")) throw new Error(`Unexpected Jira request: ${url.pathname}`);
        return new Response(JSON.stringify({ accountId: "jira-account", displayName: "Jira User" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
      const credentials = createJiraCredentialService({ credentialStore: new MemoryJiraCredentialStore() });
      const jiraService = createJiraService({ credentials, fetchImpl: jiraFetch });
      await jiraService.connect({
        siteUrl: "https://connected.atlassian.net",
        email: "user@example.test",
        apiToken: "jira-test-token",
      });
      const actualTrackerService = createIssueTrackerService({ jiraService });
      let resolveRead!: () => void;
      const readFinished = new Promise<void>((resolve) => { resolveRead = resolve; });
      let readFailure: unknown;
      const reference = {
        provider: "jira" as const,
        siteUrl: "https://other.atlassian.net",
        key: "OTHER-1",
        url: "https://other.atlassian.net/browse/OTHER-1",
      };
      const observedTrackerService = {
        isConnected: actualTrackerService.isConnected.bind(actualTrackerService),
        get: async (args: Parameters<typeof actualTrackerService.get>[0]) => {
          try {
            return await actualTrackerService.get(args);
          } catch (error) {
            readFailure = error;
            throw error;
          } finally {
            resolveRead();
          }
        },
      };
      const { service, laneService } = createService({
        issueTrackerService: observedTrackerService,
        jiraService,
      });
      const listReferences = vi.fn(() => ({ references: [reference], totalCount: 1, scanned: 1 }));
      const refreshSnapshot = vi.fn();
      laneService.listLinkedIssueSnapshotReferences = listReferences as any;
      laneService.refreshLinkedIssueSnapshot = refreshSnapshot as any;
      const session = await service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });

      try {
        await service.runSessionTurn({ sessionId: session.id, text: "Read the linked issue." });
        await readFinished;

        expect(listReferences).toHaveBeenCalledWith({ chatSessionId: session.id, offset: 0, limit: 12 });
        expect(readFailure).toMatchObject({ name: "IssueTrackerError", tracker: "jira", reason: "not-connected" });
        expect(jiraFetch).toHaveBeenCalledTimes(1);
        expect(refreshSnapshot).not.toHaveBeenCalled();
      } finally {
        service.forceDisposeAll();
      }
    });
  });

  describe("session lifecycle", () => {
    it("creates multiple sessions and lists them independently", async () => {
      const { service } = createService();

      const s1 = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      mockState.uuidCounter = 100;
      const s2 = await service.createSession({
        laneId: "lane-1",
        provider: "opencode",
        model: "",
        modelId: "opencode/anthropic/claude-sonnet-5",
      });

      expect(s1.id).not.toBe(s2.id);

      const sessions = await service.listSessions();
      expect(sessions.length).toBe(2);
    });

    it.each([
      ["rewritten in place by another writer", (filePath: string, state: Record<string, unknown>) => {
        fs.writeFileSync(filePath, JSON.stringify(state, null, 2));
      }],
      ["replaced by the atomic write the service uses", (filePath: string, state: Record<string, unknown>) => {
        writeJsonWithPrevious(filePath, state);
      }],
    ])("lists a chat from its file once it is %s", async (_how, writeState) => {
      // The chat list keeps a state file only once it has been still for a moment,
      // so the clock moves past that window. Timers stay real.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { service } = createService();
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "opencode",
          model: "",
          modelId: "opencode/anthropic/claude-sonnet-5",
        });
        const filePath = path.join(tmpRoot, ".ade", "cache", "chat-sessions", `${session.id}.json`);
        const listedIds = async (includeIdentity: boolean) =>
          (await service.listSessions(undefined, { includeIdentity })).map((listed) => listed.sessionId);
        vi.setSystemTime(Date.now() + 10_000);
        expect(await listedIds(false)).toContain(session.id);
        expect(await listedIds(false)).toContain(session.id);

        // Another brain marks the chat as its CTO identity; the default list hides it.
        writeState(filePath, { ...readPersistedChatState(session.id), identityKey: "cto" });
        expect(await listedIds(false)).not.toContain(session.id);
        expect(await listedIds(true)).toContain(session.id);

        const plain: Record<string, unknown> = { ...readPersistedChatState(session.id) };
        delete plain.identityKey;
        writeState(filePath, plain);
        expect(await listedIds(false)).toContain(session.id);
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects attachments outside the project root before dispatch", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const threadsBefore = mockState.codexThreadCounter;
      const turnsBefore = mockState.codexTurnCounter;
      const outsidePath = path.join(process.cwd(), `.ade-agent-chat-outside-${Date.now()}.txt`);
      fs.writeFileSync(outsidePath, "secret", "utf8");
      try {
        await expect(service.sendMessage({
          sessionId: session.id,
          text: "Review this file",
          attachments: [{ path: outsidePath, type: "file" }],
        })).rejects.toThrow(/project root/);
      } finally {
        fs.rmSync(outsidePath, { force: true });
      }
      expect(mockState.codexThreadCounter).toBe(threadsBefore);
      expect(mockState.codexTurnCounter).toBe(turnsBefore);
    });

    it("keeps public attachment paths trimmed without exposing resolved filesystem paths", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => {
          events.push(event);
        },
      });
      fs.writeFileSync(path.join(tmpRoot, "note.txt"), "hello", "utf8");

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const attachments = [{ path: " note.txt ", type: "file" as const }];
      await service.sendMessage({
        sessionId: session.id,
        text: "Review this file",
        attachments,
      });

      const userMessage = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: { type: "user_message"; attachments?: Array<{ path: string; type: "file" | "image" }> } } =>
          event.event.type === "user_message",
      );

      expect(attachments[0]?.path).toBe(" note.txt ");
      expect(userMessage.event.attachments).toEqual([{ path: "note.txt", type: "file" }]);
    });

    it("injects Linear issue context into Codex prompts and public user events", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => {
          events.push(event);
        },
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });
      const contextAttachment = makeLinearIssueContextAttachment(makeLaneLinearIssue(), "manual");

      await service.sendMessage({
        sessionId: session.id,
        text: "Plan the implementation.",
        contextAttachments: [contextAttachment],
      });

      const userMessage = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: { type: "user_message"; contextAttachments?: unknown[] } } =>
          event.event.type === "user_message",
      );
      expect(userMessage.event.contextAttachments).toHaveLength(1);
      expect(userMessage.event.contextAttachments?.[0]).toMatchObject({
        type: "linear_issue",
        issue: {
          id: "issue-1",
          identifier: "ADE-123",
          title: "Attach Linear context to chat",
        },
      });

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnParams = turnStartRequest?.params as { input?: Array<{ text?: unknown }> } | undefined;
      const textInput = turnParams?.input?.map((entry) => String(entry.text ?? "")).join("\n") ?? "";
      expect(textInput).toContain("Attached issue context");
      expect(textInput).toContain("- Identifier: ADE-123");
      expect(textInput).toContain("Attach Linear context to chat");
      expect(textInput).toContain("do not ask the user for a Linear API key");
      expect(textInput).toContain("Plan the implementation.");
    });

    it("dispatches context-only Linear issue sends with a fallback prompt", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => {
          events.push(event);
        },
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "",
        contextAttachments: [makeLinearIssueContextAttachment(makeLaneLinearIssue(), "manual")],
      });

      const userMessage = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: { type: "user_message"; text: string; contextAttachments?: unknown[] } } =>
          event.event.type === "user_message",
      );
      expect(userMessage.event.text).toBe("Use the attached issue context.");
      expect(userMessage.event.contextAttachments).toHaveLength(1);

      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      const turnStartRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/start");
      const turnParams = turnStartRequest?.params as { input?: Array<{ text?: unknown }> } | undefined;
      const textInput = turnParams?.input?.map((entry) => String(entry.text ?? "")).join("\n") ?? "";
      expect(textInput).toContain("Attached issue context");
      expect(textInput).toContain("Use the attached issue context.");
    });
  });

  describe("a chat another live brain runs", () => {
    // Two brains on one ADE home share the project database and each chat's
    // persisted state. The owner stamp is the only thing that tells the second
    // brain the chat already has a provider process; the OS process table (the
    // registry's liveness probe) is the boundary faked here.
    const OWNER = {
      brainId: "brain-other",
      pid: 4242,
      startedAt: "2026-10-09T03:00:00.000Z",
      socketPath: "/tmp/owner-brain.sock",
      claimedAt: "2026-10-09T03:00:00.000Z",
    };

    const secondBrainOnChat = async (ownerAlive: boolean, options: { ownerMadeTheRow?: boolean } = {}) => {
      // The row then names the owner too, as one made by that brain does.
      const first = options.ownerMadeTheRow
        ? createService({ processRegistry: { pid: OWNER.pid, startedAt: OWNER.startedAt, isProcessIdentityLive: () => true } })
        : createService();
      const session = await first.service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      first.service.forceDisposeAll();
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        runtimeOwner: { ...OWNER, adeHome: resolveAdeHomeForOwnership() },
      });
      const processRegistry = {
        pid: process.pid,
        startedAt: "2026-10-09T03:30:00.000Z",
        isProcessIdentityLive: (pid: number) => ownerAlive && pid === OWNER.pid,
      };
      const second = createService({ processRegistry, runtimeSocketPath: "/tmp/second-brain.sock" });
      return { service: second.service, sessionService: second.sessionService, sessionId: session.id };
    };

    it.each([
      ["send", (service: any, sessionId: string) => service.sendMessage({ sessionId, text: "continue" })],
      ["steer", (service: any, sessionId: string) => service.steer({ sessionId, text: "continue" })],
      ["message", (service: any, sessionId: string) => service.messageSession({ sessionId, text: "continue", kind: "auto" })],
      ["interrupt", (service: any, sessionId: string) => service.interrupt({ sessionId })],
      ["resume", (service: any, sessionId: string) => service.resumeSession({ sessionId })],
      // A CTO's in-place recovery forgets the saved provider pointers, which
      // are the owner's thread.
      ["recover", (service: any, sessionId: string) => {
        writePersistedChatState(sessionId, {
          ...readPersistedChatState(sessionId),
          identityKey: "cto",
          threadId: "owner-thread",
          continuityRecovery: { state: "required", reason: "unknown", provider: "codex", originalThreadId: "owner-thread", at: new Date().toISOString() },
        });
        return service.recoverContinuity({ sessionId, mode: "start_new_chat" });
      }],
    ])("refuses to %s it, starts no provider process, and keeps the owner's stamp", async (label, act) => {
      const { service, sessionId } = await secondBrainOnChat(true);
      const threadsBefore = mockState.codexThreadCounter;
      const turnsBefore = mockState.codexTurnCounter;

      const error = await act(service, sessionId).then(() => null, (caught: unknown) => caught);

      expect(error).toBeInstanceOf(ChatRuntimeOwnedElsewhereError);
      expect((error as ChatRuntimeOwnedElsewhereError).owner).toMatchObject({ pid: OWNER.pid, socketPath: OWNER.socketPath });
      expect(mockState.codexThreadCounter).toBe(threadsBefore);
      expect(mockState.codexTurnCounter).toBe(turnsBefore);
      expect(readPersistedChatState(sessionId).runtimeOwner).toMatchObject({ brainId: OWNER.brainId, pid: OWNER.pid });
      if (label === "recover") expect(readPersistedChatState(sessionId).threadId).toBe("owner-thread");
      service.forceDisposeAll();
    });

    it("reports the chat busy under its owner instead of idle", async () => {
      const { service, sessionId } = await secondBrainOnChat(true);

      const summary = await service.getSessionSummary(sessionId);
      const status = await service.getTurnStatus(sessionId);

      expect(summary?.runtimeOwnedElsewhere).toEqual({ pid: OWNER.pid, socketPath: OWNER.socketPath });
      expect(summary?.runtimeAlive).toBeUndefined();
      expect(status?.phase).toBe("running");
      expect(status?.ownedElsewhere).toEqual({ pid: OWNER.pid, socketPath: OWNER.socketPath });
      service.forceDisposeAll();
    });

    // A lane's test brain that picked the chat up must not lock the person out:
    // the machine brain asks it for the chat (over its socket, the boundary
    // faked here) and sends once it lets go.
    describe("taking it back from a lane's test brain", () => {
      const live: Array<{ forceDisposeAll: () => void }> = [];
      afterEach(() => {
        for (const service of live.splice(0)) service.forceDisposeAll();
      });
      const twoBrains = async (askTestBrain?: (sessionId: string) => Promise<unknown>) => {
        const testBrainRegistry = {
          pid: process.pid,
          startedAt: "2026-11-13T03:56:00.000Z",
          isProcessIdentityLive: () => true,
        };
        installClaudeResponseFixture({ sdkSessionId: "sdk-test-brain", responseText: "Done in the test brain." });
        const testBrain = createService({ processRegistry: testBrainRegistry, runtimeSocketPath: "/tmp/test-brain.sock" });
        const session = await testBrain.service.createSession({ laneId: "lane-1", provider: "claude", model: "sonnet" });
        await testBrain.service.runSessionTurn({ sessionId: session.id, text: "start", timeoutMs: 15_000 });
        expect(readPersistedChatState(session.id).runtimeOwner?.socketPath).toBe("/tmp/test-brain.sock");
        const machineBrain = createService({
          processRegistry: { pid: process.pid, startedAt: "2026-11-13T04:03:16.000Z", isProcessIdentityLive: () => true },
          runtimeSocketPath: "/tmp/machine-brain.sock",
          requestChatRuntimeRelease: ({ sessionId }: { sessionId: string }) =>
            askTestBrain ? askTestBrain(sessionId) : testBrain.service.releaseChatRuntime({ sessionId }),
        });
        live.push(testBrain.service, machineBrain.service);
        return { machineBrain: machineBrain.service, testBrain: testBrain.service, sessionId: session.id };
      };

      it("sends from the machine brain once the test brain hands the chat back, and keeps it there", async () => {
        const { machineBrain, testBrain, sessionId } = await twoBrains();
        const { send } = installClaudeResponseFixture({ sdkSessionId: "sdk-test-brain", responseText: "Continued here." });

        await machineBrain.runSessionTurn({ sessionId, text: "continue here", timeoutMs: 15_000 });

        expect(send).toHaveBeenCalledWith(expect.stringContaining("continue here"));
        expect(readPersistedChatState(sessionId).runtimeOwner?.socketPath).toBe("/tmp/machine-brain.sock");
        // The test brain still has the chat loaded; its next save must not
        // erase the machine brain's claim.
        await testBrain.updateSession({ sessionId, title: "Renamed in the test brain" });
        expect(readPersistedChatState(sessionId).runtimeOwner?.socketPath).toBe("/tmp/machine-brain.sock");
      });

      it("refuses in plain words, starting nothing, while the test brain is still working", async () => {
        const { machineBrain, sessionId } = await twoBrains(async () => ({ released: false, reason: "busy" }));
        const { send } = installClaudeResponseFixture({ sdkSessionId: "sdk-test-brain", responseText: "Must not run." });

        const error = await machineBrain.sendMessage({ sessionId, text: "continue here" }).then(() => null, (caught: unknown) => caught);

        expect(error).toBeInstanceOf(ChatRuntimeOwnedElsewhereError);
        expect((error as Error).message).toContain("still working in another copy of DAEX");
        expect(send).not.toHaveBeenCalled();
        expect(readPersistedChatState(sessionId).runtimeOwner?.socketPath).toBe("/tmp/test-brain.sock");
      });
    });

    it("adopts the chat once its owner is gone, and takes over its session row", async () => {
      const { service, sessionService, sessionId } = await secondBrainOnChat(false, { ownerMadeTheRow: true });
      // The restart's rescan closed the dead owner's row; the restart sweep
      // loads the chat (its recovery reopens the row), then a message arrives.
      sessionService.end({ sessionId, status: "detached" });
      await service.getChatTranscript({ sessionId });

      await service.sendMessage({ sessionId, text: "continue" }, { awaitDispatch: true });

      const summary = await service.getSessionSummary(sessionId);
      expect(summary?.runtimeOwnedElsewhere).toBeUndefined();
      await vi.waitFor(() => {
        const owner = readPersistedChatState(sessionId).runtimeOwner;
        expect(owner?.brainId).not.toBe(OWNER.brainId);
        expect(owner?.socketPath).toBe("/tmp/second-brain.sock");
      });
      // If this brain dies mid-turn (a restart), the next brain's registry
      // knows it, not the brain before it: the row must name this brain, or the
      // stale-row rescan keeps it `running` and the restart never continues it.
      expect(sessionService.get(sessionId)).toMatchObject({
        status: "running",
        ownerPid: process.pid,
        ownerProcessStartedAt: "2026-10-09T03:30:00.000Z",
      });
      service.forceDisposeAll();
    });
  });
});
