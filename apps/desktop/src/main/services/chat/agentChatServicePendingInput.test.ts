import {
  AgentChatEventEnvelope,
  claudeSdkCreateSessionCompat,
  createAgentChatService,
  createService,
  flushAllQueuedTranscriptWrites,
  installRealTranscriptParser,
  mockState,
  path,
  readPersistedChatState,
  waitForEvent,
  writePersistedChatState,
} from "./agentChatService.testHarness";
import { describe, expect, it, test, vi } from "vitest";
import { answerProjectSecretRequestWithSaved, requestProjectSecretFromUser } from "../secrets/projectSecretRequest";
import { PROJECT_SECRET_VALUE_QUESTION_ID } from "../../../shared/projectSecretRequest";
import {
  LIVE_QUESTION_DECLINED_MODEL_MESSAGE,
  QUESTION_DECLINED_MODEL_MESSAGE,
} from "../../../shared/pendingInputAnswers";

describe("createAgentChatService", () => {
  describe("pending input", () => {
    // The answer Claude receives is what it acts on: picks verbatim, a typed
    // reply marked as the user talking back, and a decline as "stop and ask",
    // never as licence to pick for them.
    it.each([
      {
        name: "picks",
        response: { decision: "accept" as const, answers: { question_1: "Keep both, improve summary", question_2: "Yes, pin while active" } },
        typedQuestion: null,
      },
      {
        name: "a typed reply instead of a pick",
        response: { decision: "accept" as const, answers: { question_1: "eli5 please", question_2: "Yes, pin while active" } },
        typedQuestion: "What should we do about the two task list views?",
      },
      {
        name: "a decline",
        response: { decision: "decline" as const },
        typedQuestion: null,
      },
    ])("bridges Claude AskUserQuestion through ADE's question UI: $name", async ({ response, typedQuestion }) => {
      const events: AgentChatEventEnvelope[] = [];
      const setPermissionMode = vi.fn().mockResolvedValue(undefined);
      const send = vi.fn().mockResolvedValue(undefined);
      let streamCall = 0;
      let permissionResult: Record<string, unknown> | null = null;

      const askInput = {
        questions: [
          {
            question: "What should we do about the two task list views?",
            header: "Task views",
            options: [
              {
                label: "Remove the TurnSummaryCard tasks",
                description: "Keep only the inline task list.",
                preview: "<div><strong>Inline only</strong><p>Compact stream, no bottom summary card.</p></div>",
              },
              {
                label: "Keep both, improve summary",
                description: "Keep both task views, but make the summary less intrusive.",
                preview: "<div><strong>Hybrid</strong><p>Inline progress plus a compact summary card.</p></div>",
              },
            ],
            multiSelect: false,
          },
          {
            question: "Should the inline task list pin while tasks are active?",
            header: "Inline pinning",
            options: [
              { label: "Yes, pin while active" },
              { label: "No, let it scroll" },
            ],
            multiSelect: false,
          },
        ],
      };

      const stream = vi.fn(() => (async function* () {
        streamCall += 1;
        if (streamCall === 1) {
          yield {
            type: "system",
            subtype: "init",
            session_id: "sdk-session-ask-user",
            slash_commands: [],
          };
          return;
        }

        const sessionOpts = vi.mocked(claudeSdkCreateSessionCompat).mock.calls.at(-1)?.[0] as any;
        permissionResult = await sessionOpts.canUseTool("AskUserQuestion", askInput, {
          signal: new AbortController().signal,
          toolUseID: "tool-ask-user-1",
        });

        yield {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Thanks, I can continue now." }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        };
        yield {
          type: "result",
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      })());

      vi.mocked(claudeSdkCreateSessionCompat).mockReturnValue({
        send,
        stream,
        close: vi.fn(),
        sessionId: "sdk-session-ask-user",
        setPermissionMode,
      } as any);

      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "claude",
        model: "claude-sonnet-5",
        modelId: "anthropic/claude-sonnet-5",
        permissionMode: "plan",
      });

      const sendPromise = service.sendMessage({
        sessionId: session.id,
        text: "Figure out the task list UX and ask any clarifying questions you need.",
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } =>
          event.event.type === "approval_request"
          && typeof (event.event.detail as { request?: { providerMetadata?: { tool?: string } } } | undefined)?.request?.providerMetadata?.tool === "string"
          && ((event.event.detail as { request?: { providerMetadata?: { tool?: string } } }).request?.providerMetadata?.tool === "AskUserQuestion"),
      );

      const request = (approvalEvent.event.detail as {
        request: {
          kind: string;
          questions: Array<{
            id: string;
            question: string;
            options?: Array<{ preview?: string; previewFormat?: string }>;
          }>;
        };
      }).request;
      expect(request.kind).toBe("structured_question");
      expect(request.questions.map((question) => question.question)).toEqual([
        "What should we do about the two task list views?",
        "Should the inline task list pin while tasks are active?",
      ]);
      expect(request.questions[0]?.options?.[0]).toMatchObject({
        preview: "<div><strong>Inline only</strong><p>Compact stream, no bottom summary card.</p></div>",
        previewFormat: "markdown",
      });

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        ...response,
      });

      await sendPromise;

      if (response.decision === "decline") {
        expect(permissionResult).toEqual({ behavior: "deny", message: QUESTION_DECLINED_MODEL_MESSAGE });
      } else {
        const sent = (permissionResult as unknown as { behavior: string; updatedInput: { answers: Record<string, string> } });
        expect(sent.behavior).toBe("allow");
        expect(sent.updatedInput.answers["Should the inline task list pin while tasks are active?"]).toBe("Yes, pin while active");
        const first = sent.updatedInput.answers["What should we do about the two task list views?"];
        if (typedQuestion) {
          expect(first).toContain("eli5 please");
          expect(first).not.toBe("eli5 please");
        } else {
          expect(first).toBe("Keep both, improve summary");
        }
      }
      // What the model is told never becomes the user's recorded answer.
      const resolved = events.find((event) => event.event.type === "pending_input_resolved");
      expect(resolved, "pending_input_resolved emitted").toBeTruthy();
      const recordedAnswers = (resolved?.event as { answers?: Record<string, string | string[]> }).answers ?? {};
      const userSent = new Set<string>("answers" in response && response.answers ? Object.values(response.answers) : []);
      expect(Object.values(recordedAnswers).flat().every((value) => userSent.has(value))).toBe(true);
      expect(JSON.stringify(resolved?.event)).not.toContain(QUESTION_DECLINED_MODEL_MESSAGE);
    });

    it("keeps standalone ask_user declines explicit without emitting a fake cleanup tool_result", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Planning question",
        body: "Which part of the planning UI should we test first?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "Which part of the planning UI should we test first?",
          options: [
            { label: "Question flow", value: "question_flow" },
            { label: "Plan updates", value: "plan_updates" },
          ],
          allowsFreeform: true,
        }],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Planning question";
        },
      );

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "decline",
      });

      const result = await requestPromise;
      expect(result.decision).toBe("decline");
      expect(events.filter((event) => event.event.type === "tool_result")).toHaveLength(0);
    });

    it("saves a requested project secret before the card closes, keeps it open when the save fails, and never records the value", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      const stored = new Map<string, string>();
      let failNextSave = true;
      const projectSecrets = {
        listFresh: async () => ({ secrets: [...stored.keys()].map((name) => ({ name })) }) as never,
        set: async ({ name, value }: { name: string; value: string }) => {
          if (failNextSave) {
            failNextSave = false;
            throw new Error("the secrets store is locked");
          }
          stored.set(name, value);
          return { name } as never;
        },
      };

      const resultPromise = requestProjectSecretFromUser(
        { requestChatInput: service.requestChatInput, projectSecrets },
        { chatSessionId: session.id, name: "STRIPE_KEY", reason: "Verifies Stripe deliveries" },
      );
      const card = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => event.event.type === "approval_request",
      );
      const answer = {
        sessionId: session.id,
        itemId: card.event.itemId,
        decision: "accept" as const,
        answers: { [PROJECT_SECRET_VALUE_QUESTION_ID]: ["  whsec_kept_exactly  "] },
      };

      // The first save fails: the answer is refused and the card stays open.
      await expect(service.respondToInput(answer)).rejects.toThrow(/could not save STRIPE_KEY/);
      expect(stored.has("STRIPE_KEY")).toBe(false);
      expect(events.some((event) => event.event.type === "pending_input_resolved")).toBe(false);

      // Answering again saves the value untrimmed and resolves the request.
      await service.respondToInput(answer);
      await expect(resultPromise).resolves.toEqual({ name: "STRIPE_KEY", saved: true, replaced: false });
      expect(stored.get("STRIPE_KEY")).toBe("  whsec_kept_exactly  ");
      expect(JSON.stringify(events)).not.toContain("whsec_kept_exactly");
    });

    it.each(["chat", "terminal CLI"] as const)("answers the secret card in a %s with a saved secret through the card's own save, keeping a this-computer-only secret on this computer", async (kind) => {
      const { service, sessionService } = createService();
      Object.assign(sessionService, { requestAttention: vi.fn(), clearAttentionRequest: vi.fn() });
      const sessionId = kind === "chat"
        ? (await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" })).id
        : "cli-saved-pick";
      if (kind === "terminal CLI") sessionService.create({ sessionId, laneId: "lane-1", ptyId: "pty-cli", toolType: "claude" });
      const saves: Array<{ name: string; value: string; storage?: string }> = [];
      const projectSecrets = {
        listFresh: async () => ({ secrets: [] }) as never,
        set: async (args: { name: string; value: string; storage?: string }) => {
          saves.push(args);
          return { name: args.name } as never;
        },
      };
      // The chat's computer's vault: one secret kept on this computer only, and a website login.
      const vault = { dev_local: "sk_local_only", login_1: "website-password" };
      const summary = (id: string, kind: "secret" | "login", deviceOnly: boolean) => ({
        id, kind, title: id, sites: [], username: null, hasPassword: kind === "login", hasTotp: false, projectScope: null, deviceOnly, updatedAt: "",
      });
      const passwords = {
        listSummaries: async () => [summary("dev_local", "secret", true), summary("login_1", "login", false)],
        revealValue: async ({ itemId }: { itemId: string }) => vault[itemId as keyof typeof vault] ?? null,
        recordUse: vi.fn(async () => undefined),
      };
      const pickDeps = {
        listPendingInputs: service.listPendingInputs,
        respondToDaexCard: service.respondToDaexCard,
        passwords,
        logger: { warn: vi.fn() },
      };
      const outcome = requestProjectSecretFromUser(
        { requestChatInput: service.requestChatInput, projectSecrets },
        { chatSessionId: sessionId, name: "STRIPE_KEY", reason: "Verifies Stripe deliveries" },
      );
      await vi.waitFor(() => expect(service.listPendingInputs({ sessionId }).requests).toHaveLength(1));
      const card = service.listPendingInputs({ sessionId }).requests[0]!;
      const pick = (savedItemId: string) => answerProjectSecretRequestWithSaved(pickDeps, { sessionId, itemId: card.itemId ?? card.requestId, savedItemId });

      // A website password never becomes a project secret the agent can use.
      await expect(pick("login_1")).rejects.toThrow(/isn't in Passwords & Secrets/);
      expect(service.listPendingInputs({ sessionId }).requests).toHaveLength(1);

      await expect(pick("dev_local")).resolves.toEqual({ name: "STRIPE_KEY" });
      await expect(outcome).resolves.toEqual({ name: "STRIPE_KEY", saved: true, replaced: false });
      expect(saves).toEqual([{ name: "STRIPE_KEY", value: "sk_local_only", storage: "device" }]);
      expect(service.listPendingInputs({ sessionId }).requests).toHaveLength(0);

      // The card is gone: a late pick is refused, never sent on as some other answer.
      await expect(pick("dev_local")).rejects.toThrow(/already answered or closed/);
      await expect(service.respondToDaexCard({ sessionId, itemId: card.itemId ?? card.requestId, decision: "accept", answers: {} }))
        .rejects.toThrow(/already answered or closed/);
      expect(saves).toHaveLength(1);
    });

    it.each(["chat", "terminal CLI"] as const)("closes a card only the person can answer when the %s is archived, so the agent stops waiting", async (kind) => {
      const { service, sessionService } = createService();
      // A terminal CLI's card marks the row for attention in the sessions table.
      Object.assign(sessionService, { requestAttention: vi.fn(), clearAttentionRequest: vi.fn() });
      const sessionId = kind === "chat"
        ? (await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" })).id
        : "cli-archived";
      if (kind === "terminal CLI") sessionService.create({ sessionId, laneId: "lane-1", ptyId: "pty-cli", toolType: "claude" });
      const saved: string[] = [];
      const projectSecrets = {
        listFresh: async () => ({ secrets: [] }) as never,
        set: async ({ name }: { name: string }) => {
          saved.push(name);
          return { name } as never;
        },
      };
      const outcome = requestProjectSecretFromUser(
        { requestChatInput: service.requestChatInput, projectSecrets },
        { chatSessionId: sessionId, name: "STRIPE_KEY", reason: "Verifies Stripe deliveries" },
      );
      await vi.waitFor(() => expect(service.listPendingInputs({ sessionId }).requests).toHaveLength(1));

      await service.archiveSession({ sessionId });

      await expect(outcome).resolves.toMatchObject({ saved: false, declined: true });
      expect(saved).toEqual([]);
      expect(service.listPendingInputs({ sessionId }).requests).toHaveLength(0);
    });

    it("keeps a tracked CLI's consent card for the person: the user-only rule covers CLI cards", async () => {
      const { service, sessionService } = createService();
      // A Claude Code CLI running in a terminal asks for a secret from its shell.
      sessionService.create({ sessionId: "cli-asking", laneId: "lane-1", ptyId: "pty-cli", toolType: "claude" });
      const projectSecrets = { listFresh: async () => ({ secrets: [] }) as never, set: async () => ({ name: "STRIPE_KEY" }) as never };
      void requestProjectSecretFromUser(
        { requestChatInput: service.requestChatInput, projectSecrets },
        { chatSessionId: "cli-asking", name: "STRIPE_KEY", reason: "Verifies Stripe deliveries" },
      ).catch(() => undefined);
      await vi.waitFor(() => expect(service.listPendingInputs({ sessionId: "cli-asking" }).requests).toHaveLength(1));
      const card = service.listPendingInputs({ sessionId: "cli-asking" }).requests[0]!;

      // The RPC server refuses an agent's answer when this says true.
      expect(service.isUserOnlyPendingInput({ sessionId: "cli-asking", itemId: card.itemId ?? card.requestId })).toBe(true);
      expect(service.isUserOnlyPendingInput({ sessionId: "cli-asking", itemId: "not-a-card" })).toBe(false);
    });

    it("replaces blank question text with the body rather than publishing an empty prompt", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      // OpenCode and Droid hand over an EMPTY question rather than omitting it,
      // which every caller's `??` fallback misses — and `questions` outranks
      // `body` here, so the card rendered with no prompt on it and a blank
      // description underneath.
      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Blank question",
        body: "Which database should the worker read from?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "   ",
          allowsFreeform: true,
        }],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Blank question";
        },
      );

      const request = (approvalEvent.event.detail as {
        request: { description?: string; questions: Array<{ question: string }> };
      }).request;
      expect(request.questions[0]?.question).toBe("Which database should the worker read from?");
      expect(request.description).toBe("Which database should the worker read from?");

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "decline",
      });
      await requestPromise;
    });

    it("persists awaitingInput while chat input is pending and clears it after resolution", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Pending question",
        body: "Which path should we take?",
        questions: [{
          id: "__proto__",
          header: "Question 1",
          question: "Which path should we take?",
          allowsFreeform: true,
        }],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Pending question";
        },
      );

      expect(readPersistedChatState(session.id).awaitingInput).toBe(true);
      await expect(service.getSessionSummary(session.id)).resolves.toMatchObject({
        awaitingInput: true,
        pendingInputItemId: approvalEvent.event.itemId,
      });

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "accept",
        responseText: "Take the safe path.",
      });

      const result = await requestPromise;
      expect(result).toMatchObject({
        decision: "accept",
        responseText: "Take the safe path.",
      });
      expect(Object.prototype.hasOwnProperty.call(result.answers, "__proto__")).toBe(true);
      expect(result.answers.__proto__).toEqual(["Take the safe path."]);
      const resolutionEvent = events.find((event) =>
        event.sessionId === session.id
        && event.event.type === "pending_input_resolved"
        && event.event.itemId === approvalEvent.event.itemId,
      );
      expect(resolutionEvent?.event).toMatchObject({
        type: "pending_input_resolved",
        itemId: approvalEvent.event.itemId,
        resolution: "accepted",
      });
      const recorded = resolutionEvent?.event.type === "pending_input_resolved"
        ? resolutionEvent.event.answers
        : undefined;
      expect(Object.prototype.hasOwnProperty.call(recorded, "__proto__")).toBe(true);
      expect(recorded?.__proto__).toBe("Take the safe path.");
      expect(readPersistedChatState(session.id).awaitingInput).toBeUndefined();
    });

    it.each([
      ["claude", "sonnet", undefined],
      ["codex", "gpt-5.4", undefined],
      ["opencode", "", "opencode/anthropic/claude-sonnet-5"],
      ["cursor", "composer-2", "cursor/composer-2"],
      ["droid", "claude-opus-4-6", "droid/claude-opus-4-6"],
    ] as const)(
      "clears pending input and persisted awaitingInput when a %s session is settled",
      async (provider, model, modelId) => {
        const events: AgentChatEventEnvelope[] = [];
        const { service } = createService({
          onEvent: (event: AgentChatEventEnvelope) => events.push(event),
        });
        const session = await service.createSession({
          laneId: "lane-1",
          provider,
          model,
          ...(modelId ? { modelId } : {}),
        });
        const requestPromise = service.requestChatInput({
          chatSessionId: session.id,
          title: "Pending settlement question",
          body: "Should this session remain open?",
          questions: [{
            id: "answer",
            header: "Question",
            question: "Should this session remain open?",
            allowsFreeform: true,
          }],
        });
        const approvalEvent = await waitForEvent(
          events,
          (event): event is AgentChatEventEnvelope & {
            event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
          } =>
            event.event.type === "approval_request"
            && ((event.event.detail as { request?: { title?: string } } | undefined)?.request?.title === "Pending settlement question"),
        );

        expect(readPersistedChatState(session.id).awaitingInput).toBe(true);
        await service.dismissPendingInputForSettlement({ sessionId: session.id });

        await expect(requestPromise).resolves.toMatchObject({ decision: "cancel" });
        expect(readPersistedChatState(session.id).awaitingInput).toBeUndefined();
        await expect(service.getSessionSummary(session.id)).resolves.not.toMatchObject({
          awaitingInput: true,
          pendingInputItemId: approvalEvent.event.itemId,
        });
      },
    );

    it.each([
      ["claude", "sonnet", undefined],
      ["codex", "gpt-5.4", undefined],
      ["opencode", "", "opencode/anthropic/claude-sonnet-5"],
      ["cursor", "composer-2", "cursor/composer-2"],
      ["droid", "claude-opus-4-6", "droid/claude-opus-4-6"],
    ] as const)(
      "clears a restored stale awaitingInput marker for %s without a live provider waiter",
      async (provider, model, modelId) => {
        const { service } = createService();
        const session = await service.createSession({
          laneId: "lane-1",
          provider,
          model,
          ...(modelId ? { modelId } : {}),
        });
        writePersistedChatState(session.id, {
          ...readPersistedChatState(session.id),
          awaitingInput: true,
        });

        await service.dismissPendingInputForSettlement({ sessionId: session.id });

        expect(readPersistedChatState(session.id).awaitingInput).toBeUndefined();
        await expect(service.getSessionSummary(session.id)).resolves.not.toMatchObject({
          awaitingInput: true,
        });
      },
    );

    // The card outlives the process, its waiter does not: a DAEX Cloud Mac stops
    // while an approval waits, and a brain can crash on any computer.
    it.each([
      { decision: "accept" as const, resolution: "accepted" },
      { decision: "decline" as const, resolution: "declined" },
    ])("continues a chat whose card a restart cut off, once, on $decision", async ({ decision, resolution }) => {
      const events: AgentChatEventEnvelope[] = [];
      const first = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await first.service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      await first.service.sendMessage({ sessionId: session.id, text: "Run the checks." }, { awaitDispatch: true });
      await waitForEvent(events, (event): event is AgentChatEventEnvelope =>
        event.event.type === "status" && event.event.turnStatus === "started" && event.event.turnId === "turn-1");
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cut-off-approval",
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cut-off-approval", turnId: "turn-1", command: "npm test" },
      });
      await waitForEvent(events, (event): event is AgentChatEventEnvelope => event.event.type === "approval_request");
      await flushAllQueuedTranscriptWrites();
      installRealTranscriptParser();

      // A second service over the same files, with no clean shutdown of the first.
      const after: AgentChatEventEnvelope[] = [];
      const restarted = createService({
        laneService: first.laneService,
        sessionService: first.sessionService,
        onEvent: (event: AgentChatEventEnvelope) => after.push(event),
      }).service;
      const sent = () => after.filter((event) => event.event.type === "user_message");
      const answer = () => restarted.respondToInput({
        sessionId: session.id,
        itemId: "cut-off-approval",
        decision,
      });
      await answer();
      expect(sent()).toHaveLength(1);
      expect(after).toContainEqual(expect.objectContaining({
        event: expect.objectContaining({ type: "pending_input_resolved", itemId: "cut-off-approval", resolution }),
      }));
      await answer();
      expect(sent()).toHaveLength(1);
      restarted.forceDisposeAll();
      first.service.forceDisposeAll();
    });

    // The busy list decides whether a DAEX Cloud computer may sleep: a working
    // agent counted as waiting is cut off in the middle of its turn.
    it("counts an agent that works on past its open card as busy, not waiting", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
      const session = await service.createSession({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
      await service.sendMessage({ sessionId: session.id, text: "Run the checks." }, { awaitDispatch: true });
      await waitForEvent(events, (event): event is AgentChatEventEnvelope =>
        event.event.type === "status" && event.event.turnStatus === "started" && event.event.turnId === "turn-1");
      const clock = vi.spyOn(Date, "now");
      const start = Date.now();
      const agentRuns = async (itemId: string, at: number) => {
        clock.mockReturnValue(at);
        mockState.emitCodexPayload({
          jsonrpc: "2.0",
          method: "item/started",
          params: { turnId: "turn-1", item: { id: itemId, type: "commandExecution", command: "npm test", cwd: "/tmp", status: "inProgress" } },
        });
        await waitForEvent(events, (event): event is AgentChatEventEnvelope => event.event.type === "command" && event.event.itemId === itemId);
      };
      try {
        clock.mockReturnValue(start);
        const asked = service.requestChatInput({ chatSessionId: session.id, title: "Secret needed", body: "To run the checks." });
        await waitForEvent(events, (event): event is AgentChatEventEnvelope => event.event.type === "approval_request");
        await agentRuns("same-step", start + 1_000);
        expect(service.listBusyFacts()).toMatchObject([{ waitingOnPerson: true }]);
        await agentRuns("next-step", start + 60_000);
        expect(service.listBusyFacts()).toMatchObject([{ waitingOnPerson: false }]);
        service.forceDisposeAll();
        await asked.catch(() => undefined);
      } finally {
        clock.mockRestore();
      }
    });

    it("rejects normal chat sends while a pending input request is waiting", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Pending question",
        body: "Which path should we take?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "Which path should we take?",
          allowsFreeform: true,
        }],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Pending question";
        },
      );

      await expect(service.sendMessage({
        sessionId: session.id,
        text: "Treat this as the answer even though it came through chat.send.",
      })).rejects.toThrow("Answer or decline the pending request before sending another message.");

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "decline",
      });

      await expect(requestPromise).resolves.toMatchObject({ decision: "decline" });
    });

    it("maps freeform replies to the single pending question when only one answer is needed", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Single question",
        body: "Which area should we test first?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "Which area should we test first?",
          allowsFreeform: true,
        }],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Single question";
        },
      );

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "accept",
        responseText: "Question flow",
      });

      await expect(requestPromise).resolves.toMatchObject({
        decision: "accept",
        answers: { answer: ["Question flow"] },
        responseText: "Question flow",
      });
    });

    // The reply must not be copied into every question — that is the fan-out this
    // test was written for. It must also not land under a synthetic "response"
    // key, which is where it used to go: Claude's `question.reply` takes one
    // answer array per ASKED question, so that key matched nothing and the user's
    // reply never reached the model. It answers the first question, and only the
    // first, which is what the desktop composer produces for the same input.
    it("lands a single freeform reply on one question rather than fanning it out", async () => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
      });

      const requestPromise = service.requestChatInput({
        chatSessionId: session.id,
        title: "Multiple questions",
        body: "Tell me which plan we should use and whether to pin tasks.",
        questions: [
          {
            id: "plan_focus",
            header: "Plan focus",
            question: "What kind of planning scenario should I use?",
            allowsFreeform: true,
          },
          {
            id: "task_pinning",
            header: "Task pinning",
            question: "Should the inline task list stay pinned?",
            allowsFreeform: true,
          },
        ],
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } => {
          const detail = event.event.type === "approval_request"
            ? (event.event.detail as { request?: { title?: string } } | undefined)
            : undefined;
          return event.event.type === "approval_request" && detail?.request?.title === "Multiple questions";
        },
      );

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision: "accept",
        responseText: "Start with the UI planning case.",
      });

      const resolved = await requestPromise;
      expect(resolved).toMatchObject({
        decision: "accept",
        answers: { plan_focus: ["Start with the UI planning case."] },
        responseText: "Start with the UI planning case.",
      });
      expect(Object.keys(resolved.answers ?? {})).toEqual(["plan_focus"]);
    });

    // A blocking question is told to stop and ask in plain text; a live one
    // (isBlocking: false) never paused the turn, so it is told to keep working.
    // Neither interrupts the turn, and an empty map (which reads as "no
    // preference") is never sent.
    it.each([
      { name: "blocking", isBlocking: undefined, expected: QUESTION_DECLINED_MODEL_MESSAGE, decision: "cancel" as const },
      { name: "live", isBlocking: false, expected: LIVE_QUESTION_DECLINED_MODEL_MESSAGE, decision: "decline" as const },
    ])("answers a declined $name Codex requestUserInput without interrupting the turn", async ({ isBlocking, expected, decision }) => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });

      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        codexApprovalPolicy: "untrusted",
        codexSandbox: "read-only",
        codexConfigSource: "flags",
      });

      await service.sendMessage({
        sessionId: session.id,
        text: "Ask one planning question before coding.",
      }, { awaitDispatch: true });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "native-request-1",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-question-1",
          threadId: "thread-1",
          turnId: "turn-1",
          ...(isBlocking === false ? { isBlocking: false } : {}),
          questions: [
            {
              id: "plan_focus",
              header: "Plan focus",
              question: "What kind of planning scenario should I use?",
              isOther: true,
              options: [
                { label: "UI planning" },
                { label: "Bug fix planning" },
              ],
            },
          ],
        },
      });

      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } =>
          event.event.type === "approval_request"
          && event.event.itemId === "codex-question-1",
      );

      await service.respondToInput({
        sessionId: session.id,
        itemId: approvalEvent.event.itemId,
        decision,
      });

      expect(
        mockState.codexRequestPayloads.some((payload) => payload.method === "turn/interrupt"),
      ).toBe(false);
      expect(
        mockState.codexRequestPayloads.find((payload) => payload.id === "native-request-1"),
      ).toEqual({
        id: "native-request-1",
        result: {
          answers: { plan_focus: { answers: [expected] } },
        },
      });
      expect((await service.getSessionSummary(session.id))?.awaitingInput).toBeUndefined();
    });

    // An automation's own turn has nobody behind it, so a card would hold the
    // run forever. A Linear delegator and a person in the chat can answer.
    it.each([
      {
        name: "an automation's own turn",
        metadata: { automationRun: { automationId: "rule-1", runId: "run-1", name: "Rule" } },
        refused: true,
      },
      {
        name: "a Linear run, whose delegator answers",
        metadata: { automationRun: { automationId: "rule-1", runId: "run-1", name: "Rule", attended: true as const } },
        refused: false,
      },
      { name: "a person's turn", metadata: undefined, refused: false },
    ])("settles a Codex approval correctly during $name", async ({ metadata, refused }) => {
      const events: AgentChatEventEnvelope[] = [];
      const { service } = createService({
        onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      });
      const session = await service.createSession({
        laneId: "lane-1",
        provider: "codex",
        model: "gpt-5.4",
        codexApprovalPolicy: "on-request",
        codexSandbox: "workspace-write",
        codexConfigSource: "flags",
      });

      const turn = service.runSessionTurn({
        sessionId: session.id,
        text: "Run the tests.",
        ...(metadata ? { metadata } : {}),
      });
      await vi.waitFor(() => {
        expect(mockState.codexRequestPayloads.some((payload) => payload.method === "turn/start")).toBe(true);
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/started",
        params: { turn: { id: "turn-1", status: "inProgress" } },
      });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "cmd-1",
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd-1", turnId: "turn-1", command: "npm test", reason: "Run tests" },
      });

      if (refused) {
        await vi.waitFor(() => expect(events.some((event) => event.event.type === "pending_input_resolved" && event.event.itemId === "cmd-1")).toBe(true));
        await vi.waitFor(() => expect(events.some((event) => event.event.type === "system_notice" && event.event.message.includes("nobody can answer"))).toBe(true));
      } else {
        await vi.waitFor(() => expect(events.some((event) => event.event.type === "approval_request" && event.event.itemId === "cmd-1")).toBe(true));
        await service.respondToInput({ sessionId: session.id, itemId: "cmd-1", decision: "accept" });
      }
      expect(mockState.codexRequestPayloads.find((payload) => payload.id === "cmd-1")).toMatchObject({
        result: { decision: refused ? "decline" : "accept" },
      });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { id: "turn-1", status: "completed" } },
      });
      await turn;
    });

    it("keeps Codex isBlocking:false as live steering instead of awaiting you", async () => {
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
        text: "Keep going while I answer.",
      }, { awaitDispatch: true });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "steering-request-1",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-steer-1",
          threadId: "thread-1",
          turnId: "turn-1",
          isBlocking: false,
          questions: [{
            id: "steer",
            header: "Steer",
            question: "Want a tighter plan?",
            isOther: true,
            options: [{ label: "Yes" }, { label: "No" }],
          }],
        },
      });
      const approvalEvent = await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope & {
          event: Extract<AgentChatEventEnvelope["event"], { type: "approval_request" }>;
        } =>
          event.event.type === "approval_request"
          && event.event.itemId === "codex-steer-1",
      );
      expect((approvalEvent.event.detail as { request?: { blocking?: boolean } } | undefined)?.request?.blocking)
        .toBe(false);

      await service.sendMessage({
        sessionId: session.id,
        text: "Keep coding; I'll answer in the card.",
      }, { awaitDispatch: true, routeActiveToSteer: true });

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.awaitingInput).toBeUndefined();
      expect(summary?.pendingInputItemId).toBeUndefined();
      expect(summary?.steeringInput).toBe(true);
      expect(readPersistedChatState(session.id).awaitingInput).toBeUndefined();
      expect(readPersistedChatState(session.id).steeringInput).toBeUndefined();
    });

    it("points pendingInputItemId at a blocking Codex request when a steering card is already live", async () => {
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
        text: "Keep going.",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "steer-then-block-1",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-steer-first",
          isBlocking: false,
          questions: [{ id: "steer", question: "Want more tests?", options: [{ label: "Yes" }] }],
        },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "approval_request" && event.event.itemId === "codex-steer-first",
      );
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "steer-then-block-2",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-block-second",
          questions: [{ id: "block", question: "Approve this command?", options: [{ label: "Allow" }] }],
        },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "approval_request" && event.event.itemId === "codex-block-second",
      );

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.awaitingInput).toBe(true);
      expect(summary?.pendingInputItemId).toBe("codex-block-second");
      expect(summary?.steeringInput).toBe(true);
    });

    it("still blocks Codex requestUserInput when isBlocking is omitted", async () => {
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
        text: "Ask before coding.",
      }, { awaitDispatch: true });

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "blocking-request-1",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-block-1",
          questions: [{
            id: "plan",
            header: "Plan",
            question: "Which plan?",
            options: [{ label: "A" }],
          }],
        },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "approval_request"
          && event.event.itemId === "codex-block-1",
      );

      await expect(service.sendMessage({
        sessionId: session.id,
        text: "Treat this as the answer.",
      })).rejects.toThrow("Answer or decline the pending request before sending another message.");

      const summary = await service.getSessionSummary(session.id);
      expect(summary?.awaitingInput).toBe(true);
      expect(summary?.pendingInputItemId).toBe("codex-block-1");
      expect(summary?.steeringInput).toBeUndefined();
    });

    it("cancels a Codex steering card when the turn completes", async () => {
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
        text: "Keep going.",
      }, { awaitDispatch: true });
      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        id: "steering-request-done",
        method: "item/tool/requestUserInput",
        params: {
          itemId: "codex-steer-done",
          isBlocking: false,
          questions: [{ id: "steer", question: "Want more tests?", options: [{ label: "Yes" }] }],
        },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "approval_request" && event.event.itemId === "codex-steer-done",
      );

      mockState.emitCodexPayload({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: { turn: { id: "turn-1", status: "completed" } },
      });
      await waitForEvent(
        events,
        (event): event is AgentChatEventEnvelope =>
          event.event.type === "pending_input_resolved"
          && event.event.itemId === "codex-steer-done",
      );
      const summary = await service.getSessionSummary(session.id);
      expect(summary?.steeringInput).not.toBe(true);
      expect(summary?.awaitingInput).not.toBe(true);
    });
  });
});
