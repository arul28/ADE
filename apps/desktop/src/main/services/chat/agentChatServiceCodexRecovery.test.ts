import {
  AgentChatEventEnvelope,
  createAgentChatService,
  createService,
  fs,
  installRealTranscriptParser,
  mapPermissionToCodex,
  mockState,
  path,
  query,
  readPersistedChatState,
  spawn,
  startup,
  tmpRoot,
  waitFor,
  waitForEvent,
  waitForFakeTimerCondition,
  waitForFakeTimers,
  writePersistedChatState,
  writeTestTranscriptEnvelopes,
} from "./agentChatService.testHarness";
import { describe, expect, it, test, vi } from "vitest";

describe("createAgentChatService", () => {
  describe("Codex turn recovery", () => {
    it("re-arms a stalled Codex turn when recovery chooses Wait", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
        const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.6-sol" });
        await service.sendMessage({ sessionId: session.id, text: "Keep working." }, { awaitDispatch: true });

        const result = await service.recoverCodexTurn({
          sessionId: session.id,
          turnId: "turn-1",
          action: "wait",
        });

        expect(result).toEqual({ action: "wait", turnId: "turn-1", status: "waiting" });
        expect(events.some((event) => event.event.type === "system_notice"
          && event.event.message === "Continuing to wait for Codex output.")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/interrupt")).toBe(false);

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) => event.event.type === "codex_turn_stalled"
            && event.event.turnId === "turn-1")).toBe(true);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends a same-turn Codex status nudge from recovery", async () => {
      const { service } = createService();
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.6-sol" });
      await service.sendMessage({ sessionId: session.id, text: "Keep working." }, { awaitDispatch: true });

      const result = await service.recoverCodexTurn({ sessionId: session.id, turnId: "turn-1", action: "steer" });

      expect(result.status).toBe("nudged");
      const steerRequest = mockState.codexRequestPayloads.find((payload) => payload.method === "turn/steer");
      expect(steerRequest?.params).toMatchObject({ threadId: "thread-1", expectedTurnId: "turn-1" });
      expect(JSON.stringify(steerRequest?.params)).toContain("briefly report your current progress");
    });

    it("finalizes the adopted Codex turn before retrying recovery", async () => {
      const { service } = createService();
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.6-sol" });
      await service.sendMessage({ sessionId: session.id, text: "Keep working." }, { awaitDispatch: true });
      mockState.codexResponseOverrides.set("turn/interrupt", (payload) => {
        const params = payload.params as Record<string, unknown>;
        return params.turnId === "turn-1"
          ? { error: { code: -32000, message: "expected active turn id turn-1 but found turn-real" } }
          : {};
      });

      const result = await service.recoverCodexTurn({
        sessionId: session.id,
        turnId: "turn-1",
        action: "interrupt_retry_same_thread",
      });

      expect(result.status).toBe("retrying");
      const interrupts = mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/interrupt");
      expect(interrupts.map((payload) => (payload.params as Record<string, unknown>).turnId)).toEqual([
        "turn-1",
        "turn-real",
      ]);
      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(2);
      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/start")).toHaveLength(1);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume")).toBe(false);
    });

    it("restarts app-server, resumes the Codex thread, and retries stalled work", async () => {
      mockState.codexInitializeResult = { userAgent: "codex_app_server/0.162.1" };
      const { service } = createService();
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.6-sol" });
      await service.sendMessage({ sessionId: session.id, text: "Keep working." }, { awaitDispatch: true });

      const result = await service.recoverCodexTurn({
        sessionId: session.id,
        turnId: "turn-1",
        action: "restart_resume_thread",
      });

      expect(result.status).toBe("resumed");
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/interrupt")).toBe(true);
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/resume"
        && (payload.params as any)?.threadId === "thread-1")).toBe(true);
      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(2);
      // The queued follow-ups wait for the resumed turn; Restart does not start them.
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/queue/start")).toBe(false);
    });

    it("posts the restart card for a silent first attempt and never restarts, resends or starts the queue on its own", async () => {
      vi.useFakeTimers();
      try {
        // A server new enough to own a queue, so starting it is possible.
        mockState.codexInitializeResult = { userAgent: "codex_app_server/0.162.1" };
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });

        // Optional MCP startup trouble is a diagnostic, not output: it must
        // neither raise a notice nor hold the watchdog off.
        for (let index = 0; index < 2; index += 1) {
          mockState.emitCodexPayload({
            method: "mcpServer/startupStatus/updated",
            params: {
              serverName: "local-tools",
              status: "failed",
              message: "http/request failed: error sending request",
            },
          });
        }
        await Promise.resolve();
        expect(events.some((event) =>
          event.event.type === "system_notice"
          && event.event.message.includes("Codex MCP server 'local-tools' is unavailable")
        )).toBe(false);
        expect(events.filter((event) =>
          event.event.type === "turn_diagnostics"
          && event.event.optionalIntegrationFailures?.some((failure) =>
            failure.integration === "local-tools"
          )
        )).toHaveLength(1);
        const requestsBeforeWatchdog = mockState.codexRequestPayloads.length;

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) => event.event.type === "turn_health"
            && event.event.turnId === "turn-1")).toBe(true);
        });
        const card = events.find((event) => event.event.type === "turn_health")?.event;
        expect(card).toMatchObject({
          state: "stalled",
          supportedActions: ["wait", "restart_resume"],
          automaticRecoveryAttempted: false,
        });
        expect(card?.type === "turn_health" ? card.message : "").toContain("2 minutes");

        // Only the read-only state probe ran: no interrupt, restart, resend or queue start.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        const after = mockState.codexRequestPayloads.slice(requestsBeforeWatchdog).map((payload) => payload.method);
        expect(after.filter((method) => method !== "thread/read" && method !== "thread/turns/list")).toEqual([]);
        expect(events.some((event) => event.event.type === "user_message"
          && event.event.metadata?.hostContinuation)).toBe(false);
        expect(events.some((event) => event.event.type === "turn_recovery" || event.event.type === "codex_turn_recovery")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("waits on open work, then warns without killing a Codex turn after ten silent minutes", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        // The app-server's own record of the turn: the same call the live
        // stream showed. A stall probe reading it back is not progress.
        let serverCallStatus = "inProgress";
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [{
            id: "turn-1",
            status: "inProgress",
            items: [
              { id: "msg-1", type: "agentMessage", text: "Starting a subagent." },
              { id: "ask-1", type: "agentMessage", delivery: "async", questions: [{ title: "Keep going?", options: ["Yes"] }] },
              { id: "collab-1", type: "collabAgentToolCall", tool: "spawn_agent", prompt: "Inspect one bounded area.", status: serverCallStatus },
            ],
          }],
          nextCursor: null,
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });
        await service.sendMessage({ sessionId: session.id, text: "Run the task." }, { awaitDispatch: true });

        // An answer the live stream showed in full: a read-back must not show it twice.
        mockState.emitCodexPayload({ method: "item/agentMessage/delta", params: { turnId: "turn-1", itemId: "msg-1", delta: "Starting a subagent." } });
        mockState.emitCodexPayload({ method: "item/completed", params: { turnId: "turn-1", item: { id: "msg-1", type: "agentMessage", text: "Starting a subagent." } } });
        // An async question has no text deltas: its live completion shows its
        // card. A read-back must not raise it again once the user dismissed it.
        mockState.emitCodexPayload({ method: "item/completed", params: { turnId: "turn-1", item: { id: "ask-1", type: "agentMessage", delivery: "async", questions: [{ title: "Keep going?", options: ["Yes"] }] } } });
        await Promise.resolve();
        await service.dismissPendingInput({ sessionId: session.id, itemId: "ask-1" });
        mockState.emitCodexPayload({
          method: "item/started",
          params: {
            turnId: "turn-1",
            item: {
              id: "collab-1",
              type: "collabAgentToolCall",
              tool: "spawn_agent",
              prompt: "Inspect one bounded area.",
              status: "inProgress",
            },
          },
        });
        await Promise.resolve();
        // A running subagent call is open work: the turn is waiting on it, so
        // ten silent minutes are not a stall.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);

        // Once the work ends (here the spawn fails, which ends the subagent),
        // a turn that stays silent is still caught.
        serverCallStatus = "failed";
        mockState.emitCodexPayload({
          method: "item/completed",
          params: {
            turnId: "turn-1",
            item: {
              id: "collab-1",
              type: "collabAgentToolCall",
              tool: "spawn_agent",
              prompt: "Inspect one bounded area.",
              status: "failed",
            },
          },
        });
        await Promise.resolve();
        expect(events.some((event) => event.event.type === "subagent_result")).toBe(true);
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/interrupt")).toBe(false);
        expect(events.filter((event) =>
          event.event.type === "text" && event.event.text.includes("Starting a subagent.")).length).toBe(1);
        expect(events.filter((event) =>
          event.event.type === "approval_request" && event.event.itemId === "ask-1")).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("tracks accepted Codex follow-ups until the app-server proves they were processed", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service, sessionService } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });

      sessionService.clearTurnStartMarkers.mockClear();
      const first = await service.steerUserMessage({
        sessionId: session.id,
        text: "First follow-up.",
      });
      expect(sessionService.clearTurnStartMarkers).toHaveBeenCalledWith(session.id);
      expect(events.some((event) =>
        event.event.type === "user_message"
        && event.event.steerId === first.steerId
        && event.event.deliveryState === "accepted"
        && event.event.processed === false
      )).toBe(true);

      sessionService.clearTurnStartMarkers.mockClear();
      mockState.codexResponseOverrides.set("turn/steer", {
        error: { code: -32603, message: "provider rejected steer" },
      });
      await expect(service.sendMessage({
        sessionId: session.id,
        text: "Rejected follow-up.",
      }, {
        routeActiveToSteer: true,
      })).rejects.toThrow("provider rejected steer");
      expect(sessionService.clearTurnStartMarkers).not.toHaveBeenCalled();
      mockState.codexResponseOverrides.delete("turn/steer");

      await service.steerUserMessage({
        sessionId: session.id,
        text: "   ",
      });
      expect(sessionService.clearTurnStartMarkers).not.toHaveBeenCalled();

      await service.steer({
        sessionId: session.id,
        text: "Agent-originated follow-up.",
      });
      expect(sessionService.clearTurnStartMarkers).not.toHaveBeenCalled();

      mockState.emitCodexPayload({
        method: "item/started",
        params: {
          turnId: "turn-1",
          item: {
            id: "user-followup-1",
            type: "userMessage",
            content: [{ type: "text", text: "First follow-up." }],
          },
        },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "user_message"
          && event.event.steerId === first.steerId
          && event.event.deliveryState === "processed"
          && event.event.processed === true
        )).toBe(true);
      });

      sessionService.clearTurnStartMarkers.mockClear();
      const second = await service.steer({ sessionId: session.id, text: "Second follow-up." });
      expect(sessionService.clearTurnStartMarkers).not.toHaveBeenCalled();
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "user_message"
          && event.event.steerId === second.steerId
          && event.event.deliveryState === "unprocessed"
          && event.event.processed === false
        )).toBe(true);
      });
    });

    // Stop can end a Codex turn before Codex records the message that opened
    // it. Only an item, output or request of the turn proves it was read;
    // without one the bubble comes back unprocessed, on the turn's own id.
    it.each([
      { name: "a Stop before Codex read the message", stop: true, frames: [], end: "interrupted", restored: true },
      { name: "an abort before Codex read the message", stop: true, frames: [], end: "aborted", restored: true },
      {
        name: "a Stop after Codex read the message (its item lands after the Stop)",
        stop: true,
        frames: [{ method: "item/started", params: { item: { id: "opening-user", type: "userMessage", content: [{ type: "text", text: "Open the turn." }] } } }],
        end: "interrupted",
        restored: false,
      },
      {
        name: "a Stop after output",
        stop: false,
        frames: [{ method: "item/agentMessage/delta", params: { itemId: "reply-1", delta: "Looking" } }],
        end: "interrupted",
        restored: false,
      },
      { name: "a completed turn with no items", stop: false, frames: [], end: "completed", restored: false },
      { name: "a failed turn with no items", stop: false, frames: [], end: "failed", restored: false },
    ])("gives the opening message back only after $name", async ({ stop, frames, end, restored }) => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "Open the turn." }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "status" && event.event.turnId === "turn-1")).toBe(true);
      });

      if (stop) await service.interrupt({ sessionId: session.id });
      for (const frame of frames) {
        mockState.emitCodexPayload({ method: frame.method, params: { ...frame.params, turnId: "turn-1" } });
      }
      mockState.emitCodexPayload(end === "aborted"
        ? { method: "turn/aborted", params: { turnId: "turn-1" } }
        : { method: "turn/completed", params: { turn: { id: "turn-1", status: end } } });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "done" && event.event.turnId === "turn-1")).toBe(true);
      });

      const restoredMessages = events.filter((event) =>
        event.event.type === "user_message" && event.event.deliveryState === "unprocessed");
      if (!restored) {
        expect(restoredMessages).toEqual([]);
        return;
      }
      expect(restoredMessages.map((event) => event.event)).toEqual([expect.objectContaining({
        type: "user_message",
        text: "Open the turn.",
        turnId: "turn-1",
        steerId: "turn-1",
        deliveryState: "unprocessed",
      })]);
      // It comes back before the turn's end, so it shows with that turn.
      const restoredIndex = events.indexOf(restoredMessages[0]!);
      const doneIndex = events.findIndex((event) => event.event.type === "done" && event.event.turnId === "turn-1");
      expect(restoredIndex).toBeLessThan(doneIndex);
    });

    // While the next `turn/start` is in flight its turn has no id yet. A late
    // event of the turn before, or one with no turn, is not proof Codex read
    // the new message, so a Stop before the new turn's own items gives it back.
    it("gives the next opening message back when only the turn before's late events arrived", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "First." }, { awaitDispatch: true });
      mockState.emitCodexPayload({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "done" && event.event.turnId === "turn-1")).toBe(true);
      });

      mockState.delayedCodexMethods.add("turn/start");
      const sent = service.sendMessage({ sessionId: session.id, text: "Second." }, { awaitDispatch: true });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(2);
      });
      mockState.emitCodexPayload({
        method: "item/completed",
        params: { turnId: "turn-1", item: { id: "late-reply", type: "agentMessage", text: "Done." } },
      });
      mockState.emitCodexPayload({
        method: "thread/tokenUsage/updated",
        params: { threadId: session.threadId ?? "thread-1", turnId: "turn-1", tokenUsage: {} },
      });
      mockState.emitCodexPayload({ method: "thread/tokenUsage/updated", params: { tokenUsage: {} } });
      mockState.delayedCodexMethods.delete("turn/start");
      for (const respond of mockState.pendingCodexResponses.splice(0)) respond();
      await sent;

      await service.interrupt({ sessionId: session.id });
      mockState.emitCodexPayload({ method: "turn/completed", params: { turn: { id: "turn-2", status: "interrupted" } } });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "done" && event.event.turnId === "turn-2")).toBe(true);
      });

      expect(events
        .filter((event) => event.event.type === "user_message" && event.event.deliveryState === "unprocessed")
        .map((event) => event.event)).toEqual([expect.objectContaining({ text: "Second.", turnId: "turn-2" })]);
    });

    // A queued message opens its own turn under the id its bubble already
    // has. Given back on that id, desktop and iOS update the bubble in place
    // instead of showing the message twice.
    it("gives a queued message that opened a turn back on its own steer id", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });
      // A scheduled wake waits for the turn boundary instead of steering in.
      await service.messageSession({
        sessionId: session.id,
        text: "Queued next.",
        kind: "wake",
        metadata: {
          scheduledWake: { scheduleId: "wake-1", kind: "wakeup", firedAt: "2026-07-09T09:00:00.000Z", reason: "Next" },
        },
      });
      const queuedSteerId = events.find((event) =>
        event.event.type === "user_message" && event.event.deliveryState === "queued")?.event;
      expect(queuedSteerId).toMatchObject({ steerId: expect.any(String) });
      mockState.emitCodexPayload({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(2);
      });

      await service.interrupt({ sessionId: session.id });
      mockState.emitCodexPayload({ method: "turn/completed", params: { turn: { id: "turn-2", status: "interrupted" } } });
      await vi.waitFor(() => {
        expect(events.some((event) => event.event.type === "done" && event.event.turnId === "turn-2")).toBe(true);
      });

      expect(events
        .filter((event) => event.event.type === "user_message" && event.event.deliveryState === "unprocessed")
        .map((event) => event.event)).toEqual([expect.objectContaining({
        text: "Queued next.",
        turnId: "turn-2",
        steerId: (queuedSteerId as { steerId: string }).steerId,
      })]);
    });

    // The bug: a message a PERSON sent through `chat.messageSession` (the CLI's
    // `ade chat send`, the phone, the hosted web client, drafts) reached the
    // chat but never took the "Needs you" hand down, because the clear lived
    // only in `steerUserMessage` — the composer's wrapper. A row then said
    // "Needs you" for the rest of a 40-minute run about a question the person
    // had already answered.
    it("clears the lifecycle markers when a person's message arrives through messageSession", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });

      sessionService.clearTurnStartMarkers.mockClear();
      await service.messageSession({
        sessionId: session.id,
        text: "Keep working, you are doing great.",
        kind: "auto",
      });
      expect(sessionService.clearTurnStartMarkers).toHaveBeenCalledWith(session.id);
    });

    // `ade chat ask --clear`: the retraction takes down ONLY the marker this
    // chat raised. A hand the person raised is theirs to drop, and clearing it
    // here would silently erase a question the agent never asked.
    it("takes down an agent ask, and never a hand the person raised", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      const row = mockState.sessions.get(session.id);
      const raised = (source: string) => {
        row.attentionRequestedAt = "2026-10-26T12:45:51.379Z";
        row.attentionMessage = "Want me to do it in this lane?";
        row.attentionSource = source;
      };

      raised("agent_explicit");
      expect(service.clearAsk(session.id)).toEqual({ cleared: true });
      expect(mockState.sessions.get(session.id)?.attentionRequestedAt).toBeNull();
      expect(mockState.sessions.get(session.id)?.attentionSource).toBeNull();

      raised("user");
      expect(service.clearAsk(session.id)).toEqual({ cleared: false });
      expect(mockState.sessions.get(session.id)?.attentionRequestedAt)
        .toBe("2026-10-26T12:45:51.379Z");
    });

    // The other half of the same rule: a delivery another agent (or the
    // scheduler) wrote is NOT the person engaging, so it must not wipe a hand
    // the person has not seen yet. A subagent reporting in used to be the
    // classic way a real question went quiet.
    it("leaves the hand up when a host-authored delivery steers the same chat", async () => {
      const { service, sessionService } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });

      sessionService.clearTurnStartMarkers.mockClear();
      await service.messageSession({
        sessionId: session.id,
        text: "Your child finished.",
        kind: "auto",
        metadata: { agentRelay: { fromSessionId: "parent-1" } },
      });
      expect(sessionService.clearTurnStartMarkers).not.toHaveBeenCalled();
    });

    it("correlates combined Codex user-message content without consuming another accepted steer", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });

      const first = await service.steer({ sessionId: session.id, text: "First follow-up." });
      const second = await service.steer({ sessionId: session.id, text: "Second follow-up." });

      mockState.emitCodexPayload({
        method: "item/started",
        params: {
          turnId: "turn-1",
          item: {
            id: "unmatched-user-followup",
            type: "userMessage",
            content: [{ type: "text", text: "A provider message unrelated to either steer." }],
          },
        },
      });
      mockState.emitCodexPayload({
        method: "item/started",
        params: {
          turnId: "turn-1",
          item: {
            id: "combined-user-followup",
            type: "userMessage",
            content: [
              { type: "text", text: "System context supplied by ADE." },
              { type: "text", text: "Second follow-up." },
            ],
          },
        },
      });

      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "user_message"
          && event.event.steerId === second.steerId
          && event.event.deliveryState === "processed"
        )).toBe(true);
      });
      expect(events.some((event) =>
        event.event.type === "user_message"
        && event.event.steerId === first.steerId
        && event.event.deliveryState === "processed"
      )).toBe(false);

      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "user_message"
          && event.event.steerId === first.steerId
          && event.event.deliveryState === "unprocessed"
        )).toBe(true);
      });
      expect(events.some((event) =>
        event.event.type === "user_message"
        && event.event.steerId === second.steerId
        && event.event.deliveryState === "unprocessed"
      )).toBe(false);
    });

    it("restores accepted Codex follow-ups from durable history after a runtime restart", async () => {
      installRealTranscriptParser();
      const first = createService();
      const session = await first.service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      const transcriptPath = first.sessionService.get(session.id)?.transcriptPath;
      expect(transcriptPath).toBeTruthy();
      first.service.forceDisposeAll();
      fs.mkdirSync(path.dirname(String(transcriptPath)), { recursive: true });
      fs.writeFileSync(String(transcriptPath), [
        JSON.stringify({
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:00.000Z",
          sequence: 1,
          event: {
            type: "user_message",
            text: "Persist this follow-up.",
            displayText: "Persist this follow-up.",
            steerId: "steer-restart-1",
            turnId: "turn-old",
            deliveryState: "accepted",
            processed: false,
          },
        }),
        JSON.stringify({
          sessionId: session.id,
          timestamp: "2026-07-25T05:21:00.000Z",
          sequence: 2,
          event: {
            type: "done",
            status: "interrupted",
            turnId: "turn-old",
          },
        }),
      ].join("\n") + "\n", "utf8");

      const events: AgentChatEventEnvelope[] = [];
      const second = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      await second.service.resumeSession({ sessionId: session.id });

      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === "steer-restart-1"
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });
    });

    // A Cursor / OpenCode / Pi row reads `accepted` only while this process
    // awaits the provider. A crash in that window leaves it "Steering…" for
    // good unless the next load fails it.
    it.each([
      { label: "fails a Cursor steer a crash left accepted", provider: "cursor", swept: true },
      { label: "leaves a Codex accepted steer to its own hydration", provider: "codex", swept: false },
      { label: "leaves a Cursor steer that is still on the restored queue", provider: "cursor", swept: false, onQueue: true },
      { label: "leaves a Cursor steer another ADE home's brain owns", provider: "cursor", swept: false, foreignOwner: true },
    ] as const)("on load, $label", async ({ provider, swept, ...fixture }) => {
      installRealTranscriptParser();
      process.env.CURSOR_API_KEY = "cursor-test-key";
      const first = createService();
      const session = await first.service.createSession({
        laneId: "lane-1",
        provider,
        model: provider === "codex" ? "gpt-5.5" : "composer-2",
        ...(provider === "cursor" ? { modelId: "cursor/composer-2" } : {}),
      });
      const transcriptPath = String(first.sessionService.get(session.id)?.transcriptPath);
      first.service.forceDisposeAll();
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
      fs.writeFileSync(transcriptPath, `${JSON.stringify({
        sessionId: session.id,
        timestamp: "2026-09-24T05:20:00.000Z",
        sequence: 1,
        event: {
          type: "user_message",
          text: "Steered right before the crash.",
          steerId: "steer-orphan",
          turnId: "turn-old",
          deliveryState: "accepted",
        },
      })}\n`, "utf8");
      const fireAt = Date.now() + 30 * 60_000;
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        // Armed by a usage limit: failing the row is not the chat doing work,
        // so it must not clear this.
        usageLimitResume: {
          state: "armed",
          provider,
          fireAt: new Date(fireAt).toISOString(),
          resetAt: new Date(fireAt - 90_000).toISOString(),
          scheduleId: `auto-resume:${session.id}`,
          attempts: 1,
          providerDetail: "100% utilized",
          turnId: "turn-old",
          updatedAt: new Date().toISOString(),
        },
        ...("onQueue" in fixture ? { pendingSteers: [{ steerId: "steer-orphan", text: "Steered right before the crash." }] } : {}),
        ...("foreignOwner" in fixture
          ? { runtimeOwner: { brainId: "other-brain", pid: 4242, startedAt: null, adeHome: "/elsewhere/.ade" } }
          : {}),
      });

      const events: AgentChatEventEnvelope[] = [];
      const second = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      await second.service.resumeSession({ sessionId: session.id });

      const failed = events.filter((entry) =>
        entry.event.type === "user_message"
        && entry.event.steerId === "steer-orphan"
        && entry.event.deliveryState === "failed");
      expect(failed).toHaveLength(swept ? 1 : 0);
      if (swept) {
        expect(failed[0]!.event).toMatchObject({ text: "Steered right before the crash.", turnId: "turn-old" });
        expect((await second.service.getSessionSummary(session.id))?.usageLimitResume ?? null).not.toBeNull();
      }
      second.service.forceDisposeAll();
    });

    it("runs an unprocessed Codex follow-up once and records an idempotent durable resolution", async () => {
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });
      const followUp = await service.steer({ sessionId: session.id, text: "Run this exactly once." });
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === followUp.steerId
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });
      const turnStartsBefore = mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start").length;

      const first = await service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      });
      const second = await service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      });

      expect(first).toMatchObject({
        steerId: followUp.steerId,
        action: "run_next",
        status: "completed",
        replacementMessageId: expect.any(String),
      });
      expect(second).toEqual({
        ...first,
        status: "already_completed",
      });
      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(turnStartsBefore + 1);
      expect(events.filter((entry) =>
        entry.event.type === "user_message"
        && entry.event.metadata?.replayedFromUnprocessedSteer?.sourceSteerId === followUp.steerId
      )).toHaveLength(1);
      expect(events.filter((entry) =>
        entry.event.type === "user_message_resolution"
        && entry.event.steerId === followUp.steerId
        && entry.event.action === "run_next"
      )).toHaveLength(1);
    });

    it("does not treat optimistic replay rows as a durable backend dispatch after restart", async () => {
      installRealTranscriptParser();
      const first = createService();
      const session = await first.service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      first.service.forceDisposeAll();

      const sourceSteerId = "steer-restart-1";
      const optimisticReplacementMessageId = "replacement-before-backend-ack";
      writeTestTranscriptEnvelopes(session.id, [
        {
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:00.000Z",
          sequence: 1,
          event: {
            type: "user_message",
            text: "Run this after the current turn.",
            steerId: sourceSteerId,
            deliveryState: "unprocessed",
            processed: false,
            turnId: "turn-old",
          },
        },
        {
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:01.000Z",
          sequence: 2,
          event: {
            type: "user_message",
            text: "Run this after the current turn.",
            turnId: "optimistic-turn",
            metadata: {
              replayedFromUnprocessedSteer: {
                sourceSteerId,
                action: "run_next",
                replacementMessageId: optimisticReplacementMessageId,
              },
            },
          },
        },
        {
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:01.001Z",
          sequence: 3,
          event: {
            type: "status",
            turnStatus: "started",
            turnId: "optimistic-turn",
          },
        },
      ]);

      const emitted: AgentChatEventEnvelope[] = [];
      const second = createService({
        onEvent: (event: AgentChatEventEnvelope) => emitted.push(event),
      });
      const turnStartsBefore = mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start").length;
      const retried = await second.service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: sourceSteerId,
        action: "run_next",
      });

      expect(retried).toMatchObject({
        steerId: sourceSteerId,
        action: "run_next",
        status: "completed",
        replacementMessageId: expect.any(String),
      });
      expect(retried.replacementMessageId).not.toBe(optimisticReplacementMessageId);
      expect(emitted.some((entry) =>
        entry.event.type === "user_message_resolution"
        && entry.event.steerId === sourceSteerId
        && entry.event.action === "run_next"
      )).toBe(true);
      expect(emitted.some((entry) =>
        entry.event.type === "user_message_resolution"
        && entry.event.replacementMessageId === retried.replacementMessageId
      )).toBe(true);
      expect(mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start")).toHaveLength(turnStartsBefore + 1);
    });

    it("reconstructs a missing replay resolution from the durable backend dispatch receipt", async () => {
      installRealTranscriptParser();
      const firstEvents: AgentChatEventEnvelope[] = [];
      const first = createService({
        onEvent: (event: AgentChatEventEnvelope) => firstEvents.push(event),
      });
      const session = await first.service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await first.service.sendMessage(
        { sessionId: session.id, text: "Start." },
        { awaitDispatch: true },
      );
      const followUp = await first.service.steer({
        sessionId: session.id,
        text: "Run this once after restart.",
      });
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(firstEvents.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === followUp.steerId
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });

      const dispatched = await first.service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      });
      const persistedReceipt = readPersistedChatState(session.id)
        .unprocessedMessageResolutionReceipts
        ?.find((receipt: Record<string, unknown>) => receipt.steerId === followUp.steerId);
      expect(persistedReceipt).toMatchObject({
        steerId: followUp.steerId,
        action: "run_next",
        state: "completed",
        replacementMessageId: dispatched.replacementMessageId,
      });

      first.service.forceDisposeAll();
      await new Promise((resolve) => setTimeout(resolve, 250));
      writeTestTranscriptEnvelopes(session.id, [
        {
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:00.000Z",
          sequence: 1,
          event: {
            type: "user_message",
            text: "Run this once after restart.",
            steerId: followUp.steerId,
            deliveryState: "unprocessed",
            processed: false,
            turnId: "turn-old",
          },
        },
        {
          sessionId: session.id,
          timestamp: "2026-07-25T05:20:01.000Z",
          sequence: 2,
          event: {
            type: "user_message",
            text: "Run this once after restart.",
            metadata: {
              replayedFromUnprocessedSteer: {
                sourceSteerId: followUp.steerId,
                action: "run_next",
                replacementMessageId: dispatched.replacementMessageId!,
              },
            },
          },
        },
      ]);

      const restartedEvents: AgentChatEventEnvelope[] = [];
      const restarted = createService({
        onEvent: (event: AgentChatEventEnvelope) => restartedEvents.push(event),
      });
      const turnStartsBeforeRetry = mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start").length;
      const retried = await restarted.service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      });

      expect(retried).toEqual({
        steerId: followUp.steerId,
        action: "run_next",
        status: "already_completed",
        replacementMessageId: dispatched.replacementMessageId,
      });
      expect(mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start")).toHaveLength(turnStartsBeforeRetry);
      expect(restartedEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({
          event: expect.objectContaining({
            type: "user_message_resolution",
            steerId: followUp.steerId,
            action: "run_next",
            replacementMessageId: dispatched.replacementMessageId,
          }),
        }),
      ]));
    });

    it("allows Run next to retry when the optimistic replacement never reached the provider", async () => {
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage(
        { sessionId: session.id, text: "Start." },
        { awaitDispatch: true },
      );
      const followUp = await service.steer({
        sessionId: session.id,
        text: "Retry me if the provider rejects the dispatch.",
      });
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === followUp.steerId
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });

      mockState.codexResponseOverrides.set("turn/start", {
        error: { code: -32_000, message: "replay start exploded" },
      });
      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      })).rejects.toThrow(/replay start exploded/i);
      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "done"
          && entry.event.status === "failed"
        )).toBe(true);
      });

      mockState.codexResponseOverrides.delete("turn/start");
      const turnStartsBeforeRetry = mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start").length;
      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      })).resolves.toMatchObject({
        steerId: followUp.steerId,
        action: "run_next",
        status: "completed",
        replacementMessageId: expect.any(String),
      });
      expect(mockState.codexRequestPayloads
        .filter((payload) => payload.method === "turn/start")).toHaveLength(turnStartsBeforeRetry + 1);
    });

    it("keeps Run next retryable when storage pressure prevents backend dispatch", async () => {
      installRealTranscriptParser();
      let allowTurns = true;
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        diskPressureMonitor: {
          canPerform: vi.fn(() => allowTurns
            ? { allowed: true, state: "normal" }
            : {
                allowed: false,
                state: "exhausted",
                code: "disk_full",
                message: "Your computer is almost out of storage.",
              }),
        },
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage(
        { sessionId: session.id, text: "Start." },
        { awaitDispatch: true },
      );
      const followUp = await service.steer({
        sessionId: session.id,
        text: "Run this when storage is ready.",
      });
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === followUp.steerId
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });

      allowTurns = false;
      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      })).rejects.toThrow(/provider did not accept/i);
      expect(events.some((entry) =>
        entry.event.type === "user_message_resolution"
        && entry.event.steerId === followUp.steerId
      )).toBe(false);

      allowTurns = true;
      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "run_next",
      })).resolves.toMatchObject({
        steerId: followUp.steerId,
        action: "run_next",
        status: "completed",
      });
    });

    it("dismisses an unprocessed Codex follow-up idempotently without starting a turn", async () => {
      installRealTranscriptParser();
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Start." }, { awaitDispatch: true });
      const followUp = await service.steer({ sessionId: session.id, text: "Dismiss me." });
      mockState.emitCodexPayload({
        method: "turn/aborted",
        params: { turnId: "turn-1" },
      });
      await vi.waitFor(() => {
        expect(events.some((entry) =>
          entry.event.type === "user_message"
          && entry.event.steerId === followUp.steerId
          && entry.event.deliveryState === "unprocessed"
        )).toBe(true);
      });
      const turnStartsBefore = mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start").length;

      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "dismiss",
      })).resolves.toMatchObject({ status: "completed", action: "dismiss" });
      await expect(service.resolveUnprocessedMessage({
        sessionId: session.id,
        steerId: followUp.steerId,
        action: "dismiss",
      })).resolves.toMatchObject({ status: "already_completed", action: "dismiss" });

      expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/start")).toHaveLength(turnStartsBefore);
      expect(events.filter((entry) =>
        entry.event.type === "user_message_resolution"
        && entry.event.steerId === followUp.steerId
        && entry.event.action === "dismiss"
      )).toHaveLength(1);
    });

    it("maps the provider-neutral recovery contract onto Codex recovery", async () => {
      const { service } = createService();
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.6-sol",
      });
      await service.sendMessage({ sessionId: session.id, text: "Keep working." }, { awaitDispatch: true });

      await expect(service.recoverTurn({
        sessionId: session.id,
        turnId: "turn-1",
        action: "nudge",
      })).resolves.toEqual({
        action: "nudge",
        turnId: "turn-1",
        status: "nudged",
      });
      expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/steer")).toBe(true);
    });

    it("re-arms the Codex watchdog after the user answers a suspended approval", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });
        await service.sendMessage(
          { sessionId: session.id, text: "Keep working." },
          { awaitDispatch: true },
        );
        mockState.emitCodexPayload({
          id: "approval-rearm-1",
          method: "item/commandExecution/requestApproval",
          params: {
            itemId: "cmd-rearm-1",
            turnId: "turn-1",
            command: "npm test",
            cwd: ".",
            reason: "Run tests",
          },
        });
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "approval_request"
            && event.event.itemId === "cmd-rearm-1"
          )).toBe(true);
        });

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);
        // Let the suspended reconcile finish and drop its in-flight lock
        // before the answer re-arms the timer. Otherwise the second 10-minute
        // advance can no-op while that first reconcile is still awaiting a
        // thread/read microtask.
        for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();

        await service.respondToInput({
          sessionId: session.id,
          itemId: "cmd-rearm-1",
          decision: "accept",
        });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.turnId === "turn-1"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("re-arms the Codex watchdog after full-auto resolves a suspended approval", async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(mapPermissionToCodex).mockImplementation((mode) => {
          if (mode === "full-auto") {
            return { approvalPolicy: "never", sandbox: "danger-full-access" };
          }
          return { approvalPolicy: "on-request", sandbox: "workspace-write" };
        });
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
          permissionMode: "edit",
        });
        await service.sendMessage(
          { sessionId: session.id, text: "Keep working." },
          { awaitDispatch: true },
        );
        mockState.emitCodexPayload({
          id: "auto-resolved-approval-1",
          method: "item/commandExecution/requestApproval",
          params: {
            itemId: "cmd-auto-resolved-1",
            turnId: "turn-1",
            command: "npm test",
            cwd: tmpRoot,
            reason: "Run tests",
          },
        });
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "approval_request"
            && event.event.itemId === "cmd-auto-resolved-1"
          )).toBe(true);
        });

        await service.updateSession({
          sessionId: session.id,
          permissionMode: "full-auto",
        });
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "pending_input_resolved"
            && event.event.itemId === "cmd-auto-resolved-1"
            && event.event.resolution === "accepted"
          )).toBe(true);
        });

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.turnId === "turn-1"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("re-arms the Codex watchdog when the app server resolves a suspended approval", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });
        await service.sendMessage(
          { sessionId: session.id, text: "Keep working." },
          { awaitDispatch: true },
        );
        mockState.emitCodexPayload({
          id: "server-resolved-approval-1",
          method: "item/commandExecution/requestApproval",
          params: {
            itemId: "cmd-server-resolved-1",
            turnId: "turn-1",
            command: "npm test",
            cwd: ".",
            reason: "Run tests",
          },
        });
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "approval_request"
            && event.event.itemId === "cmd-server-resolved-1"
          )).toBe(true);
        });

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);

        mockState.emitCodexPayload({
          jsonrpc: "2.0",
          method: "serverRequest/resolved",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            requestId: "server-resolved-approval-1",
          },
        });
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "pending_input_resolved"
            && event.event.itemId === "cmd-server-resolved-1"
          )).toBe(true);
        });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.turnId === "turn-1"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("trusts the app-server's open items over ADE's own record when it answers", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        // The server reports the turn still running with no open item: the
        // subagent call ADE saw start is not open there any more.
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [{ id: "turn-1", status: "inProgress", items: [] }],
          nextCursor: null,
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
        await service.sendMessage({ sessionId: session.id, text: "Run the task." }, { awaitDispatch: true });
        mockState.emitCodexPayload({
          method: "item/started",
          params: {
            turnId: "turn-1",
            item: { id: "collab-1", type: "collabAgentToolCall", tool: "spawn_agent", prompt: "Look.", status: "inProgress" },
          },
        });
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/turns/list")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/interrupt")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("reconciles a completed silent Codex turn from app-server state before reporting a stall", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [
            {
              id: "turn-1",
              status: "completed",
              usage: { inputTokens: 7, outputTokens: 3 },
              items: [
                {
                  id: "msg-1",
                  type: "agentMessage",
                  text: "Recovered assistant output.",
                },
              ],
            },
          ],
          nextCursor: null,
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });
        // The answer's completion arrives live but its text deltas were lost:
        // the read-back must still restore the text.
        mockState.emitCodexPayload({
          method: "item/completed",
          params: { turnId: "turn-1", item: { id: "msg-1", type: "agentMessage", text: "Recovered assistant output." } },
        });

        // A turn that showed progress gets the ten-minute quiet budget.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "done"
            && event.event.turnId === "turn-1"
            && event.event.status === "completed"
          )).toBe(true);
        });

        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/read")).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/turns/list")).toBe(true);
        expect(events.some((event) =>
          event.event.type === "text"
          && event.event.text.includes("Recovered assistant output.")
        )).toBe(true);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not replay what it already showed live when it reconciles a quiet turn, and posts the restart card on the first pass", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const commands = ["npm test", "npm run lint", "npm run build"];
        const commandItem = (index: number, status: string) => ({
          id: `cmd-${index}`,
          type: "commandExecution",
          command: commands[index],
          cwd: "/tmp",
          status,
          exitCode: status === "completed" ? 0 : null,
          aggregatedOutput: "ok",
        });
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [{
            id: "turn-1",
            status: "inProgress",
            items: [
              { id: "msg-1", type: "agentMessage", text: "Already streamed." },
              ...commands.map((_, index) => commandItem(index, "completed")),
            ],
          }],
          nextCursor: null,
        }));
        const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
        const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
        await service.sendMessage({ sessionId: session.id, text: "Run the task." }, { awaitDispatch: true });

        mockState.emitCodexPayload({ method: "item/started", params: { turnId: "turn-1", item: { id: "msg-1", type: "agentMessage" } } });
        mockState.emitCodexPayload({ method: "item/agentMessage/delta", params: { turnId: "turn-1", itemId: "msg-1", delta: "Already streamed." } });
        mockState.emitCodexPayload({ method: "item/completed", params: { turnId: "turn-1", item: { id: "msg-1", type: "agentMessage", text: "Already streamed." } } });
        commands.forEach((_, index) => {
          mockState.emitCodexPayload({ method: "item/started", params: { turnId: "turn-1", item: commandItem(index, "inProgress") } });
          mockState.emitCodexPayload({ method: "item/completed", params: { turnId: "turn-1", item: commandItem(index, "completed") } });
        });
        await vi.advanceTimersByTimeAsync(1_000);

        // A finished command leaves the bar on the turn's own activity.
        const activities = events.filter((event) => event.event.type === "activity");
        expect(activities.at(-1)?.event).not.toMatchObject({ activity: "running_command" });
        const before = {
          commands: events.filter((event) => event.event.type === "command").length,
          terminalLists: mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/backgroundTerminals/list").length,
        };

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) => event.event.type === "codex_turn_stalled" && event.event.reason === "no_progress")).toBe(true);
        });

        const texts = events.filter((event) => event.event.type === "text").map((event) => event.event.type === "text" ? event.event.text : "");
        expect(texts.filter((text) => text.includes("Already streamed."))).toHaveLength(1);
        expect(events.filter((event) => event.event.type === "command")).toHaveLength(before.commands);
        expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "thread/backgroundTerminals/list")).toHaveLength(before.terminalLists);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not replay the items saved before a restart when a live item arrives before the first reconcile", async () => {
      installRealTranscriptParser();
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const commandItem = (id: string, command: string, status: string) => ({
          id,
          type: "commandExecution",
          command,
          cwd: "/tmp",
          status,
          exitCode: status === "completed" ? 0 : null,
          aggregatedOutput: "ok",
        });
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [{
            id: "turn-1",
            status: "inProgress",
            items: [
              { id: "msg-0", type: "agentMessage", text: "Shown before the restart." },
              commandItem("cmd-0", "npm test", "completed"),
              commandItem("cmd-1", "npm run lint", "completed"),
            ],
          }],
          nextCursor: null,
        }));
        const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
        const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.5" });
        await service.sendMessage({ sessionId: session.id, text: "Run the task." }, { awaitDispatch: true });

        // The transcript a brain restart leaves: items this runtime never saw live.
        writeTestTranscriptEnvelopes(session.id, [
          { sessionId: session.id, timestamp: "2026-12-02T10:00:00.000Z", sequence: 1, event: { type: "text", text: "Shown before ", itemId: "msg-0", turnId: "turn-1" } },
          { sessionId: session.id, timestamp: "2026-12-02T10:00:00.001Z", sequence: 2, event: { type: "text", text: "the restart.", itemId: "msg-0", turnId: "turn-1" } },
          { sessionId: session.id, timestamp: "2026-12-02T10:00:01.000Z", sequence: 3, event: { type: "command", command: "npm test", cwd: "/tmp", output: "ok", itemId: "cmd-0", turnId: "turn-1", status: "completed", exitCode: 0, durationMs: null } },
        ] as AgentChatEventEnvelope[]);
        // One live item after the resume, before the first reconcile pass.
        mockState.emitCodexPayload({ method: "item/started", params: { turnId: "turn-1", item: commandItem("cmd-1", "npm run lint", "inProgress") } });
        mockState.emitCodexPayload({ method: "item/completed", params: { turnId: "turn-1", item: commandItem("cmd-1", "npm run lint", "completed") } });
        await vi.advanceTimersByTimeAsync(1_000);
        const commandsBefore = events.filter((event) => event.event.type === "command").length;

        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) => event.event.type === "codex_turn_stalled" && event.event.reason === "no_progress")).toBe(true);
        });

        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/turns/list")).toBe(true);
        expect(events.filter((event) => event.event.type === "text")).toHaveLength(0);
        expect(events.filter((event) => event.event.type === "command")).toHaveLength(commandsBefore);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not complete a reconciled MCP tool call while app-server still reports it running", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [
            {
              id: "turn-1",
              status: "inProgress",
              items: [
                {
                  id: "mcp-1",
                  type: "mcpToolCall",
                  server: "local-tools",
                  tool: "probe",
                  pluginId: "local-plugin",
                  appContext: {
                    connectorId: "local",
                    appName: "Local tools",
                    actionName: "Probe file",
                    resourceUri: "ui://local/probe",
                  },
                  status: "running",
                  arguments: { path: "README.md" },
                },
              ],
            },
          ],
          nextCursor: null,
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "tool_call"
            && event.event.itemId === "mcp-1"
            && event.event.mcp?.pluginId === "local-plugin"
            && event.event.mcp?.appContext?.appName === "Local tools"
          )).toBe(true);
        }, { steps: 200, realYield: true });

        expect(events.some((event) =>
          event.event.type === "tool_result"
          && event.event.itemId === "mcp-1"
        )).toBe(false);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("preserves the Codex imageGeneration lifecycle and local output path", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.5",
      });
      await service.sendMessage({ sessionId: session.id, text: "Generate a tiny moon icon." }, { awaitDispatch: true });

      const item = {
        id: "image-1",
        type: "imageGeneration",
        status: "inProgress",
        prompt: "A tiny moon icon",
      };
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: { turnId: "turn-1", item },
      });
      const started = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: Extract<AgentChatEventEnvelope["event"], { type: "codex_image_generation" }> } =>
          event.event.type === "codex_image_generation" && event.event.itemId === "image-1",
      );
      expect(started.event).toMatchObject({
        prompt: "A tiny moon icon",
        status: "running",
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/completed",
        params: {
          turnId: "turn-1",
          item: {
            ...item,
            status: "completed",
            revisedPrompt: "A crisp crescent moon icon",
            result: "/tmp/generated-moon.png",
          },
        },
      });
      await vi.waitFor(() => {
        expect(events.some((event) =>
          event.event.type === "codex_image_generation"
          && event.event.itemId === "image-1"
          && event.event.status === "completed"
          && event.event.savedPath === "/tmp/generated-moon.png"
        )).toBe(true);
      });
    });

    it("preserves live Codex MCP app metadata for Sources aggregation", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.6-sol",
        modelId: "openai/gpt-5.6-sol",
      });
      await service.sendMessage({ sessionId: session.id, text: "Use the docs connector." }, { awaitDispatch: true });

      const item = {
        id: "mcp-live-1",
        type: "mcpToolCall",
        server: "openaiDeveloperDocs",
        tool: "search",
        status: "inProgress",
        arguments: { query: "GPT-5.6" },
        pluginId: "openai-docs",
        appContext: {
          connectorId: "openai-docs",
          linkId: "docs-link",
          resourceUri: "ui://openai-docs/search",
          appName: "OpenAI Docs",
          templateId: "search-results",
          actionName: "Search documentation",
        },
      };
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/started",
        params: { turnId: "turn-1", item },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: Extract<AgentChatEventEnvelope["event"], { type: "tool_call" }> } =>
          event.event.type === "tool_call" && event.event.itemId === "mcp-live-1",
      );

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "item/completed",
        params: {
          turnId: "turn-1",
          item: {
            ...item,
            status: "completed",
            result: { title: "GPT-5.6", url: "https://developers.openai.com/api/docs/models" },
          },
        },
      });
      const completed = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & { event: Extract<AgentChatEventEnvelope["event"], { type: "tool_result" }> } =>
          event.event.type === "tool_result" && event.event.itemId === "mcp-live-1",
      );

      expect(completed.event).toMatchObject({
        tool: "openaiDeveloperDocs:search",
        status: "completed",
        mcp: {
          server: "openaiDeveloperDocs",
          tool: "search",
          pluginId: "openai-docs",
          resourceUri: "ui://openai-docs/search",
          appContext: {
            connectorId: "openai-docs",
            appName: "OpenAI Docs",
            actionName: "Search documentation",
          },
        },
      });
    });

    it("re-arms the Codex watchdog after partial same-thread recovery", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        let turnsListCalls = 0;
        mockState.codexResponseOverrides.set("thread/turns/list", () => {
          turnsListCalls += 1;
          return {
            data: [
              {
                id: "turn-1",
                status: "inProgress",
                items: [
                  {
                    id: "reasoning-1",
                    type: "reasoning",
                    summary: ["Recovered partial reasoning."],
                  },
                ],
              },
            ],
            nextCursor: null,
          };
        });
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "reasoning"
            && event.event.text.includes("Recovered partial reasoning.")
          )).toBe(true);
        });
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);

        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.event.type === "codex_turn_stalled"
            && event.event.reason === "no_progress"
          )).toBe(true);
        });
        expect(events.filter((event) =>
          event.event.type === "reasoning"
          && event.event.text.includes("Recovered partial reasoning.")
        )).toHaveLength(1);
        expect(turnsListCalls).toBeGreaterThanOrEqual(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not double-finalize when a normal Codex completion wins the silent-turn reconciliation race", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        mockState.delayedCodexMethods.add("thread/turns/list");
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          data: [
            {
              id: "turn-1",
              status: "completed",
              usage: { inputTokens: 7, outputTokens: 3 },
              items: [
                {
                  id: "msg-after-complete",
                  type: "agentMessage",
                  text: "Recovered after the normal completion.",
                },
              ],
            },
          ],
          nextCursor: null,
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(mockState.pendingCodexResponses).toHaveLength(1);
        });

        mockState.emitCodexPayload({
          method: "turn/completed",
          params: {
            turn: {
              id: "turn-1",
              status: "completed",
              usage: { inputTokens: 11, outputTokens: 5 },
            },
          },
        });
        await waitForEvent(
          events,
          (event): event is AgentChatEventEnvelope =>
            event.event.type === "done"
            && event.event.turnId === "turn-1"
            && event.event.status === "completed",
        );

        mockState.flushCodexResponses();
        await Promise.resolve();

        const doneEvents = events.filter((event) =>
          event.event.type === "done"
          && event.event.turnId === "turn-1"
          && event.event.status === "completed"
        );
        expect(doneEvents).toHaveLength(1);
        expect(events.some((event) =>
          event.event.type === "text"
          && event.event.text.includes("Recovered after the normal completion.")
        )).toBe(false);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not emit a stale stall when a normal Codex completion wins after turns-list fails", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        mockState.delayedCodexMethods.add("thread/turns/list");
        mockState.codexResponseOverrides.set("thread/turns/list", () => ({
          error: { code: -32000, message: "thread state unavailable" },
        }));
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });

        await service.sendMessage({
          sessionId: session.id,
          text: "Keep working.",
        }, { awaitDispatch: true });

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(mockState.pendingCodexResponses).toHaveLength(1);
        });

        mockState.emitCodexPayload({
          method: "turn/completed",
          params: {
            turn: {
              id: "turn-1",
              status: "completed",
              usage: { inputTokens: 11, outputTokens: 5 },
            },
          },
        });
        await waitForEvent(
          events,
          (event): event is AgentChatEventEnvelope =>
            event.event.type === "done"
            && event.event.turnId === "turn-1"
            && event.event.status === "completed",
        );

        mockState.flushCodexResponses();
        await Promise.resolve();

        expect(events.filter((event) =>
          event.event.type === "done"
          && event.event.turnId === "turn-1"
          && event.event.status === "completed"
        )).toHaveLength(1);
        expect(events.some((event) => event.event.type === "codex_turn_stalled")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("routes structured Codex stall notices to a spawn parent without auto-handoff", async () => {
      vi.useFakeTimers();
      try {
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const parent = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
        });
        const child = await service.createSession({
          laneId: "lane-1",
          provider: "codex",
          model: "gpt-5.5",
          orchestrationParentSessionId: parent.id,
          spawnKind: "subagent",
        });

        await service.sendMessage({
          sessionId: child.id,
          text: "Keep working.",
        }, { awaitDispatch: true });
        await service.recoverCodexTurn({
          sessionId: child.id,
          turnId: "turn-1",
          action: "wait",
        });

        await vi.advanceTimersByTimeAsync(120_000);
        await waitForFakeTimers(() => {
          expect(events.some((event) =>
            event.sessionId === parent.id
            && event.event.type === "codex_turn_stalled"
            && event.event.sourceSessionId === child.id
          )).toBe(true);
        });

        expect(events.some((event) =>
          event.sessionId === child.id
          && event.event.type === "codex_turn_stalled"
          && event.event.reason === "no_output"
        )).toBe(true);
        expect(events.some((event) =>
          event.sessionId === parent.id
          && event.event.type === "turn_health"
          && event.event.sourceSessionId === child.id
        )).toBe(true);
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "thread/start")).toBe(true);
        expect(mockState.codexRequestPayloads.filter((payload) => payload.method === "turn/interrupt")).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });

  });
});
