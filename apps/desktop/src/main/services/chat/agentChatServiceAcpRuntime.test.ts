import {
  AcpHostModule,
  AcpSession,
  AcpSessionUpdate,
  AgentChatEventEnvelope,
  MockAcpAgent,
  createAcpRuntime,
  createAcpSessionPool,
  createMockAcpAgent,
  createService,
  flushAllQueuedTranscriptWrites,
  fs,
  getDynamicAcpModelDescriptors,
  getModelById,
  installRealTranscriptParser,
  path,
  readPersistedChatState,
  respondWithSession,
  spawn,
  startup,
  tmpRoot,
  waitFor,
  writePersistedChatState,
  writeTestTranscriptEnvelopes,
} from "./agentChatService.testHarness";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { createDraft } from "./draftService";
import { noteProviderModelsChanged } from "../ai/providerLoginChanged";


// ---------------------------------------------------------------------------
// ACP providers (qwen, kimi, grok, devin)
// ---------------------------------------------------------------------------
//
// These drive the real ACP host: the scripted agent is a fake child process, so
// the framing, the request correlation and the permission round-trip under test
// are the production ones. Only the operating system process is replaced.

/** Emit an `available_commands_update` for a scripted agent. */
function agentEmitCommands(
  agent: MockAcpAgent,
  sessionId: string,
  availableCommands: Array<{ name: string; description: string }>,
): void {
  agent.emitUpdate(sessionId, { sessionUpdate: "available_commands_update", availableCommands });
}

describe("acp chat runtime", () => {
  type AcpHarness = Awaited<ReturnType<typeof openAcpHarness>>;

  const acpTeardown: Array<() => void> = [];

  afterEach(() => {
    for (const dispose of acpTeardown.splice(0)) dispose();
  });

  async function openAcpHarness(options: {
    provider: "qwen" | "kimi" | "grok";
    modelId: string;
    model: string;
    /** Extra `session/new` result fields, for config-option tests. */
    sessionExtra?: Record<string, unknown>;
    /** Seeded persisted state, for the resume test. */
    seedPersistedState?: Record<string, unknown>;
    sessionOverrides?: Record<string, unknown>;
    /** A real database, for the draft tests. */
    db?: unknown;
  }) {
    const agent = createMockAcpAgent();
    agent.on("session/new", respondWithSession("acp-session-1", options.sessionExtra ?? {}));
    agent.on("session/load", respondWithSession("acp-session-1", options.sessionExtra ?? {}));
    agent.on("session/resume", respondWithSession("acp-session-1", options.sessionExtra ?? {}));
    agent.on("session/close", () => ({ result: {} }));
    agent.on("session/set_config_option", () => ({ result: {} }));
    agent.on("session/cancel", () => ({ result: {} }));

    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));

    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
      ...(options.db ? { db: options.db } : {}),
    });
    const session = await harness.service.createSession({
      laneId: "lane-1",
      provider: options.provider,
      model: options.model,
      modelId: options.modelId,
      ...(options.sessionOverrides ?? {}),
    });
    if (options.seedPersistedState) {
      writePersistedChatState(session.id, {
        ...readPersistedChatState(session.id),
        ...options.seedPersistedState,
      });
    }
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    return { agent, events, session, ...harness };
  }

  /** Types of the events emitted for one turn, in order. */
  function eventTypes(harness: Pick<AcpHarness, "events">): string[] {
    return harness.events.map((envelope) => envelope.event.type);
  }

  function eventsOfType<T extends string>(
    harness: Pick<AcpHarness, "events">,
    type: T,
  ): Array<Record<string, any>> {
    return harness.events
      .map((envelope) => envelope.event as Record<string, any>)
      .filter((event) => event.type === type);
  }

  /** Script one prompt turn: stream `updates`, then answer with `result`. */
  function scriptPrompt(
    agent: MockAcpAgent,
    updates: AcpSessionUpdate[],
    result: Record<string, unknown> = { stopReason: "end_turn" },
  ): void {
    agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      for (const update of updates) agent.emitUpdate(sessionId, update);
      return { result };
    });
  }

  it("streams a turn as text then a terminal done, flushing text before the tool row", async () => {
    // The flush invariant: buffered assistant text must be committed before any
    // non-text event, or the tool row lands above the sentence that introduced
    // it and the transcript reads backwards.
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    scriptPrompt(harness.agent, [
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reading the file." } },
      {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Read src/index.ts",
        kind: "read",
        status: "completed",
        rawInput: { path: "src/index.ts" },
      },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " Done." } },
    ]);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "look at this" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const types = eventTypes(harness);
    const firstText = types.indexOf("text");
    const toolCall = types.indexOf("tool_call");
    expect(firstText).toBeGreaterThanOrEqual(0);
    expect(toolCall).toBeGreaterThan(firstText);
    expect(types.indexOf("done")).toBeGreaterThan(toolCall);

    const done = eventsOfType(harness, "done").at(-1);
    expect(done?.status).toBe("completed");
    const statuses = eventsOfType(harness, "status").map((event) => event.turnStatus);
    expect(statuses).toContain("started");
    expect(statuses).toContain("completed");
  });

  it("applies Qwen's selected model and reasoning effort at session startup", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
      sessionOverrides: { reasoningEffort: "high" },
    });
    scriptPrompt(harness.agent, []);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "use the selected effort" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const configCalls = harness.agent.received.filter((entry) => entry.method === "session/set_config_option");
    const configParams = configCalls.map((entry) => entry.params as { configId?: string; value?: unknown });
    expect(configParams.map((params) => params.configId)).toEqual(["mode", "model", "reasoning_effort"]);
    expect(configParams.at(-1)).toMatchObject({ configId: "reasoning_effort", value: "high" });
  });

  it("sends Qwen's default reasoning sentinel when no effort is selected", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
    });
    scriptPrompt(harness.agent, []);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "use the provider default" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const reasoningCalls = harness.agent.received
      .filter((entry) => entry.method === "session/set_config_option")
      .map((entry) => entry.params as { configId?: string; value?: unknown })
      .filter((params) => params.configId === "reasoning_effort");
    expect(reasoningCalls).toHaveLength(1);
    expect(reasoningCalls[0]).toMatchObject({ configId: "reasoning_effort", value: "default" });
  });

  it("does not mark Qwen ready after a transient startup effort failure", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
      sessionOverrides: { reasoningEffort: "high" },
    });
    let promptSeen = false;
    harness.agent.on("session/prompt", async () => {
      promptSeen = true;
      return { result: { stopReason: "end_turn" } };
    });
    harness.agent.on("session/set_config_option", (params) => {
      const config = params as { configId?: string; value?: unknown };
      if (config.configId === "reasoning_effort" && config.value === "high") {
        return { error: { code: -32001, message: "temporary Qwen ACP failure" } };
      }
      return { result: {} };
    });

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "start with high effort" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });

    expect(promptSeen).toBe(false);
    expect(eventsOfType(harness, "done")[0]?.status).toBe("failed");
    expect(readPersistedChatState(harness.session.id).acpSessionId).toBeUndefined();
  });

  it("updates Qwen's live reasoning effort when the ACP runtime is reused", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
      sessionOverrides: { reasoningEffort: "low" },
    });
    scriptPrompt(harness.agent, []);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "first turn" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    await harness.service.updateSession({ sessionId: harness.session.id, reasoningEffort: "high" });
    await harness.service.updateSession({ sessionId: harness.session.id, reasoningEffort: null });

    const configCalls = harness.agent.received.filter((entry) => entry.method === "session/set_config_option");
    const reasoningCalls = configCalls
      .map((entry) => entry.params as { configId?: string; value?: unknown })
      .filter((params) => params.configId === "reasoning_effort");
    expect(reasoningCalls.map((params) => params.value)).toEqual(["low", "high", "default"]);
    expect(harness.agent.methodsReceived().filter((method) => method === "session/new")).toHaveLength(1);
  });

  it("retries a transient Qwen effort update before recreating the runtime", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
      sessionOverrides: { reasoningEffort: "low" },
    });
    scriptPrompt(harness.agent, []);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "first turn" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    let rejectNextHigh = true;
    harness.agent.on("session/set_config_option", (params) => {
      const config = params as { configId?: string; value?: unknown };
      if (config.configId === "reasoning_effort" && config.value === "high" && rejectNextHigh) {
        rejectNextHigh = false;
        return { error: { code: -32001, message: "temporary Qwen ACP failure" } };
      }
      return { result: {} };
    });

    await harness.service.updateSession({ sessionId: harness.session.id, reasoningEffort: "high" });
    await harness.service.updateSession({ sessionId: harness.session.id, reasoningEffort: "high" });
    await harness.service.sendMessage({ sessionId: harness.session.id, text: "retry turn" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(2);
    });

    const reasoningCalls = harness.agent.received
      .filter((entry) => entry.method === "session/set_config_option")
      .map((entry) => entry.params as { configId?: string; value?: unknown })
      .filter((params) => params.configId === "reasoning_effort");
    expect(reasoningCalls.map((params) => params.value)).toEqual(["low", "high", "high"]);
    expect(harness.agent.methodsReceived().filter((method) => method === "session/new")).toHaveLength(1);
  });

  it("preserves a separate ACP invalidation when a live effort update succeeds", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3.7-plus",
      modelId: "qwen/qwen3.7-plus",
      sessionOverrides: { permissionMode: "plan", reasoningEffort: "low" },
    });
    let releaseFirstPrompt: (() => void) | null = null;
    let promptCount = 0;
    harness.agent.on("session/prompt", async () => {
      promptCount += 1;
      if (promptCount === 1) {
        await new Promise<void>((resolve) => { releaseFirstPrompt = resolve; });
      }
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "first turn" });
    await harness.agent.waitForMethod("session/prompt");

    // A permission-mode change during an active turn owns the invalidation;
    // the successful reasoning RPC must not erase it before finalization.
    await harness.service.updateSession({ sessionId: harness.session.id, permissionMode: "full-auto" });
    expect(harness.session.acpPermissionMode).toBe("yolo");
    await harness.service.updateSession({ sessionId: harness.session.id, reasoningEffort: "high" });
    releaseFirstPrompt!();
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });
    expect((harness.agent.child as unknown as { killed?: boolean }).killed).toBe(true);
  });

  it("forwards image URL attachments in the ACP prompt payload", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    let promptParams: Record<string, unknown> | null = null;
    harness.agent.on("session/prompt", async (params) => {
      promptParams = params as Record<string, unknown>;
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({
      sessionId: harness.session.id,
      text: "Review this image.",
      attachments: [{
        path: "https://example.test/review.webp",
        type: "image-url",
        url: "https://example.test/review.webp",
      }],
    });

    await vi.waitFor(() => {
      expect(promptParams).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const sentPrompt = promptParams as unknown as Record<string, unknown>;
    expect(sentPrompt.prompt).toEqual([
      { type: "text", text: expect.stringContaining("Review this image.") },
      // The `[Image #1]` label rides right before the image it names.
      { type: "text", text: "\n[Image #1]" },
      {
        type: "image",
        data: "",
        mimeType: "image/webp",
        uri: "https://example.test/review.webp",
      },
    ]);
  });

  it("raises a permission request as a card and forwards the chosen option", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    let permissionAnswer: any = null;
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      permissionAnswer = await harness.agent.callClient("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Write src/index.ts", kind: "edit" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "edit it" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "approval_request").length).toBe(1);
    });
    const card = eventsOfType(harness, "approval_request")[0]!;
    const request = card.detail?.request as { requestId: string; source: string };
    expect(request.source).toBe("acp");

    await harness.service.respondToInput({
      sessionId: harness.session.id,
      itemId: card.itemId,
      decision: "accept",
    });

    await vi.waitFor(() => {
      expect(permissionAnswer).not.toBeNull();
    });
    expect(permissionAnswer.outcome).toEqual({ outcome: "selected", optionId: "allow" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });
  });

  // `daex chat respond --deny --option 1` names the allow option beside the
  // decline; the decline still wins.
  it.each([
    ["a bare decline", {}],
    ["a decline with an allow pick", { answers: { decision: "allow" } }],
    ["a decline with an allow pick as a list", { answers: { decision: ["allow"] } }],
    ["a decline whose text names the allow option", { responseText: "allow" }],
  ] as const)("sends the reject option for %s, never a silent allow", async (_label, extra) => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    let permissionAnswer: any = null;
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      permissionAnswer = await harness.agent.callClient("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Run rm -rf", kind: "execute" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "clean up" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "approval_request").length).toBe(1);
    });
    await harness.service.respondToInput({
      sessionId: harness.session.id,
      itemId: eventsOfType(harness, "approval_request")[0]!.itemId,
      decision: "decline",
      ...extra,
    } as Parameters<typeof harness.service.respondToInput>[0]);

    await vi.waitFor(() => {
      expect(permissionAnswer).not.toBeNull();
    });
    expect(permissionAnswer.outcome).toEqual({ outcome: "selected", optionId: "reject" });
  });

  it("answers an open permission request when the turn is interrupted", async () => {
    // A card that outlives its turn blocks the agent behind something the user
    // can no longer see. The interrupt has to settle it.
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    let permissionAnswer: any = null;
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      permissionAnswer = await harness.agent.callClient("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Write a file", kind: "edit" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      return { result: { stopReason: "cancelled" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "edit it" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "approval_request").length).toBe(1);
    });

    await harness.service.interrupt({ sessionId: harness.session.id });

    await vi.waitFor(() => {
      expect(permissionAnswer).not.toBeNull();
    });
    expect(permissionAnswer.outcome).toEqual({ outcome: "cancelled" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done").length).toBe(1);
    });
    // The composer is released only by a terminal marker. An interrupted turn
    // must still reach one.
    expect(eventsOfType(harness, "done").at(-1)?.status).toBe("interrupted");
  });

  it("reports a cancelled turn as interrupted even when the agent says end_turn", async () => {
    // ADE's own cancel record is the deciding source, never the agent's
    // stopReason: an agent can answer a cancelled prompt with end_turn.
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    let releasePrompt: (() => void) | null = null;
    harness.agent.on("session/prompt", async () => {
      await new Promise<void>((resolve) => { releasePrompt = resolve; });
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "work" });
    await vi.waitFor(() => {
      expect(releasePrompt).not.toBeNull();
    });
    await harness.service.interrupt({ sessionId: harness.session.id });
    releasePrompt!();

    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done").length).toBe(1);
    });
    expect(eventsOfType(harness, "done").at(-1)?.status).toBe("interrupted");
  });

  /**
   * Opens a Qwen harness whose first turn the agent answers and then holds in
   * the host's usage wait, with `session.turnAnswered` true, as the real
   * session reports it, until the test releases the wait.
   */
  const openAnsweredWindowHarness = async () => {
    const { createAcpRuntime: actualCreateAcpRuntime } = await vi.importActual<typeof AcpHostModule>("./acpHost");
    let markAnswered!: () => void;
    const answered = new Promise<void>((resolve) => { markAnswered = resolve; });
    let releaseUsage!: () => void;
    const usageWait = new Promise<void>((resolve) => { releaseUsage = resolve; });
    let queue: Array<Record<string, unknown>> | null = null;
    vi.mocked(createAcpRuntime).mockImplementationOnce(async (runtimeArgs) => {
      const runtime = await actualCreateAcpRuntime(runtimeArgs);
      queue = runtime.pendingSteers as Array<Record<string, unknown>>;
      const realPrompt = runtime.session.prompt.bind(runtime.session);
      let inAnsweredWindow = false;
      const realAnswered = Object.getOwnPropertyDescriptor(runtime.session, "turnAnswered")?.get;
      Object.defineProperty(runtime.session, "turnAnswered", {
        configurable: true,
        get: () => inAnsweredWindow || (realAnswered?.call(runtime.session) ?? false),
      });
      let first = true;
      (runtime.session as { prompt: AcpSession["prompt"] }).prompt = async (promptArgs) => {
        if (!first) return realPrompt(promptArgs);
        first = false;
        const interrupted = promptArgs.isInterrupted?.() ?? false;
        inAnsweredWindow = true;
        markAnswered();
        await usageWait;
        inAnsweredWindow = false;
        return { stopReason: "end_turn", interrupted, usage: null, events: [], done: {} };
      };
      return runtime;
    });
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    scriptPrompt(harness.agent, []);
    void harness.service.sendMessage({ sessionId: harness.session.id, text: "first" });
    await answered;
    // What the user queued for after this turn.
    queue!.push({
      steerId: "steer-after",
      uuid: "steer-after-uuid",
      text: "then this",
      attachments: [],
      contextAttachments: [],
      resolvedAttachments: [],
    });
    return { harness, releaseUsage, queue: queue! };
  };

  it("keeps a turn the agent already answered, and its queued steer, when a keep-queue Stop lands during the usage wait", async () => {
    // The verdict is taken when `session/prompt` answers. The usage the host
    // folds afterwards must not give a late Stop a window to flip a finished
    // turn to interrupted or to drop what the user queued next.
    const { harness, releaseUsage } = await openAnsweredWindowHarness();
    await harness.service.interrupt({ sessionId: harness.session.id, mode: "stop_only" });
    releaseUsage();

    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(2);
    });
    // The finished turn stays finished, and the runtime runs the queued steer.
    expect(eventsOfType(harness, "error")).toEqual([]);
    expect(eventsOfType(harness, "done").map((event) => event.status)).toEqual(["completed", "completed"]);
    expect(eventsOfType(harness, "status").some((event) => event.turnStatus === "interrupted")).toBe(false);
    expect(harness.agent.received.some((entry) => entry.method === "session/cancel")).toBe(false);
    expect(JSON.stringify(harness.agent.received.filter((entry) => entry.method === "session/prompt").at(-1)?.params))
      .toContain("then this");
  });

  it("still clears the queue on a clearing Stop in the answered window, without flipping the turn or cancelling", async () => {
    const { harness, releaseUsage, queue } = await openAnsweredWindowHarness();
    await harness.service.interrupt({ sessionId: harness.session.id });
    expect(queue).toHaveLength(0);
    releaseUsage();

    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });
    expect(eventsOfType(harness, "done").map((event) => event.status)).toEqual(["completed"]);
    expect(eventsOfType(harness, "status").some((event) => event.turnStatus === "interrupted")).toBe(false);
    expect(harness.agent.received.some((entry) => entry.method === "session/cancel")).toBe(false);
    // The cleared steer never reaches the agent.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.agent.received.filter((entry) => entry.method === "session/prompt")).toHaveLength(0);
  });

  // The last row: a lane share guest wrote the draft and the owner sends it.
  // It keeps the guest author, but it is the owner's send, so the share check
  // for a guest's own queued message (here refusing) does not drop it.
  it.each([
    ["a steer (the composer's queue mode)", "steer"],
    ["a direct send (CLI, automations)", "sendMessage"],
    ["a guest's draft that the owner sends", "ownerSendsGuestDraft"],
  ] as const)("queues %s made while a Grok turn runs, and runs it next", async (_label, route) => {
    const db = route === "ownerSendsGuestDraft"
      ? await openFreshKvDb(path.join(tmpRoot, "guest-draft.db"), { debug() {}, info() {}, warn() {}, error() {} } as never)
      : null;
    const harness = await openAcpHarness({ provider: "grok", model: "grok-4.6", modelId: "xai/grok-4-6", ...(db ? { db } : {}) });
    if (db) acpTeardown.push(() => db.close());
    const guestGate = vi.fn(() => false);
    if (db) harness.service.installQueuedGuestSteerGate(guestGate);
    let releaseFirst: (() => void) | null = null;
    let prompts = 0;
    harness.agent.on("session/prompt", async () => {
      prompts += 1;
      if (prompts === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
      return { result: { stopReason: "end_turn" } };
    });
    void harness.service.sendMessage({ sessionId: harness.session.id, text: "first" });
    await vi.waitFor(() => { expect(releaseFirst).not.toBeNull(); });

    if (route === "steer") {
      const result = await harness.service.steer({ sessionId: harness.session.id, text: "second" });
      expect(result.queued).toBe(true);
    } else if (route === "sendMessage") {
      await harness.service.sendMessage({ sessionId: harness.session.id, text: "second" });
    } else {
      const draft = createDraft(db!, {
        text: "second",
        schedule: {
          scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
          targetKind: "existing",
          targetSessionId: harness.session.id,
        },
      }, { author: { kind: "guest", userId: "user_guest", name: "Guest" } });
      await expect(harness.service.sendDraftNow(draft.id)).resolves.toEqual({ ok: true });
    }
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "user_message").some((event) => event.deliveryState === "queued")).toBe(true);
    });
    // Still the first turn: nothing failed and nothing ended it.
    expect(eventsOfType(harness, "done")).toEqual([]);

    releaseFirst!();
    await vi.waitFor(() => { expect(eventsOfType(harness, "done")).toHaveLength(2); });
    expect(eventsOfType(harness, "done").map((event) => event.status)).toEqual(["completed", "completed"]);
    expect(eventsOfType(harness, "error")).toEqual([]);
    expect(JSON.stringify(harness.agent.received.filter((entry) => entry.method === "session/prompt").at(-1)?.params))
      .toContain("second");
  });

  it("reopens an ACP runtime when permission mode changes during a turn", async () => {
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
      sessionOverrides: { permissionMode: "full-auto" },
    });
    let releaseFirstPrompt: (() => void) | null = null;
    let promptCount = 0;
    harness.agent.on("session/prompt", async (params) => {
      promptCount += 1;
      const sessionId = (params as { sessionId: string }).sessionId;
      if (promptCount === 1) {
        await new Promise<void>((resolve) => { releaseFirstPrompt = resolve; });
        return { result: { stopReason: "end_turn" } };
      }
      await harness.agent.callClient("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Write src/index.ts", kind: "edit" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      return { result: { stopReason: "end_turn" } };
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "first" });
    await harness.agent.waitForMethod("session/prompt");
    expect(harness.session.acpPermissionMode).toBe("yolo");

    await harness.service.updateSession({ sessionId: harness.session.id, permissionMode: "plan" });
    expect(harness.session.acpPermissionMode).toBe("plan");
    releaseFirstPrompt!();
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });

    void harness.service.sendMessage({ sessionId: harness.session.id, text: "second" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "approval_request")).toHaveLength(1);
    });
    // The old full-auto runtime would auto-approve this request. A second
    // session entry proves the mode change rebuilt the provider boundary first;
    // the resumed entry may be `session/resume` rather than `session/new`.
    const sessionEntries = harness.agent.methodsReceived().filter((method) =>
      method === "session/new" || method === "session/load" || method === "session/resume",
    );
    expect(sessionEntries).toHaveLength(2);
    expect(harness.agent.methodsReceived()).toContain("session/close");
    // Answering the card is owned by "raises a permission request as a card
    // and forwards the chosen option"; here the card itself is the contract.
  });

  it("folds Grok's prompt-result usage into the turn", async () => {
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
    });
    scriptPrompt(harness.agent, [], {
      stopReason: "end_turn",
      _meta: {
        costUsdTicks: 2_500_000_000,
        cachedReadTokens: 40,
        modelUsage: { "grok-4.6": { inputTokens: 100, outputTokens: 20 } },
      },
    });

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const tokens = eventsOfType(harness, "tokens").at(-1);
    // Grok's `inputTokens` counts the cache read. ADE's usage rows carry
    // uncached input with the cache in its own field (the meter adds them
    // back), so the 100 on the wire lands as 60 uncached + 40 cached.
    expect(tokens?.inputTokens).toBe(60);
    expect(tokens?.outputTokens).toBe(20);
    expect(tokens?.cacheReadTokens).toBe(40);
  });

  /** Grok 1.0.40's `session/new` and `session/resume` config options, in its wire shape. */
  const grokSessionOptions = (model: string, effort: string) => ({
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: model,
        options: ["grok-4.7", "grok-4.7-build-fast", "grok-4.6", "grok-4.5"].map((value) => ({ value, name: value })),
      },
      {
        id: "reasoning_effort",
        name: "Reasoning Effort",
        category: "thought_level",
        type: "select",
        currentValue: effort,
        options: ["xhigh", "high", "medium", "low"].map((value) => ({ value, name: value })),
      },
    ],
  });

  const configCallsOf = (agent: MockAcpAgent) => agent.received
    .filter((entry) => entry.method === "session/set_config_option")
    .map((entry) => entry.params as { configId?: string; value?: unknown });

  it("applies Grok's selected model and effort through session/set_config_option, with no mode call", async () => {
    // Live 1.0.40: `-m` alone opened some ids on another model, and
    // `--reasoning-effort` never reached the session.
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
      sessionExtra: grokSessionOptions("grok-4.7", "medium"),
      sessionOverrides: { reasoningEffort: "low" },
    });
    scriptPrompt(harness.agent, []);

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    expect(configCallsOf(harness.agent)).toEqual([
      { sessionId: "acp-session-1", configId: "model", value: "grok-4.6" },
      { sessionId: "acp-session-1", configId: "reasoning_effort", value: "low" },
    ]);
  });

  it("gives Grok's live-only models the efforts the session advertises", async () => {
    // grok-4.7 and grok-4.7-build-fast are not curated; they reach the catalog
    // only through the session's `model` option, and their effort picker only
    // through its `reasoning_effort` option.
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
      sessionExtra: grokSessionOptions("grok-4.7", "medium"),
    });
    scriptPrompt(harness.agent, []);
    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const live = getDynamicAcpModelDescriptors("grok");
    for (const shortId of ["grok-4.7", "grok-4.7-build-fast"]) {
      expect(live.find((descriptor) => descriptor.shortId === shortId)?.reasoningTiers, shortId)
        .toEqual(["low", "medium", "high", "xhigh"]);
    }
    // A curated row keeps its researched tiers.
    expect(getModelById("xai/grok-4-5")?.reasoningTiers).toEqual(["low", "medium", "high"]);
  });

  it("moves a Grok chat to a newly picked model through session/set_config_option on the rejoined session", async () => {
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
      sessionExtra: grokSessionOptions("grok-4.6", "medium"),
    });
    scriptPrompt(harness.agent, []);
    await harness.service.sendMessage({ sessionId: harness.session.id, text: "first" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });

    await harness.service.updateSession({ sessionId: harness.session.id, modelId: "xai/grok-4-5" });
    await harness.service.sendMessage({ sessionId: harness.session.id, text: "second" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(2);
    });

    // `session/resume` brings back the model the session last ran, whatever
    // `-m` says, so the new model has to ride the config option.
    expect(harness.agent.methodsReceived()).toContain("session/resume");
    expect(configCallsOf(harness.agent).filter((params) => params.configId === "model")).toEqual([
      { sessionId: "acp-session-1", configId: "model", value: "grok-4.5" },
    ]);
  });

  it("still auto-approves Grok's permission requests in full auto, although Grok now takes session config", async () => {
    // Grok's posture rides spawn flags, not a `mode` config option, so ADE
    // answers for it when the user chose full auto.
    const harness = await openAcpHarness({
      provider: "grok",
      model: "grok-4.6",
      modelId: "xai/grok-4-6",
      sessionOverrides: { permissionMode: "full-auto" },
    });
    let permissionAnswer: unknown = null;
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      permissionAnswer = await harness.agent.callClient("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "tool-1", title: "Write src/index.ts", kind: "edit" },
        options: [
          { optionId: "allow-once", name: "Allow", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      });
      return { result: { stopReason: "end_turn" } };
    });

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "edit it" });
    await vi.waitFor(() => {
      expect(eventsOfType(harness, "done")).toHaveLength(1);
    });

    expect(harness.session.acpPermissionMode).toBe("yolo");
    expect(permissionAnswer).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
    // Answered without a card: Full access already says every call runs.
    expect(eventsOfType(harness, "approval_request")).toHaveLength(0);
    expect(configCallsOf(harness.agent).some((params) => params.configId === "mode")).toBe(false);
  });

  it("reads Kimi's usage when it reports it, and never shows a no-usage notice", async () => {
    // Kimi 0.39.1 pushes one `usage_update` after each settled turn, after the
    // prompt result, and the result may carry the ACP `usage` block. Both are
    // read when present; there is no standing "no usage" banner.
    const harness = await openAcpHarness({
      provider: "kimi",
      model: "kimi-code/k3",
      modelId: "moonshot/k3",
    });
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      harness.agent.emitUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
      setImmediate(() => harness.agent.emitUpdate(sessionId, { sessionUpdate: "usage_update", used: 12_000, size: 256_000 }));
      return {
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 1_000, outputTokens: 10, totalTokens: 1_010, cachedReadTokens: 400 },
        },
      };
    });

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const contextEvents = eventsOfType(harness, "context_usage");
    expect(contextEvents.at(-1)?.usage).toMatchObject({ totalTokens: 12_000, maxTokens: 256_000 });
    // The exact context sample owns the meter, so no prompt-result tokens row.
    expect(eventsOfType(harness, "tokens")).toHaveLength(0);
    const notices = eventsOfType(harness, "system_notice").map((event) => String(event.message));
    expect(notices.filter((message) => message.includes("token usage"))).toHaveLength(0);
  });

  it("persists the agent's session id and rejoins with it after a restart", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    scriptPrompt(harness.agent, []);
    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });
    expect(readPersistedChatState(harness.session.id).acpSessionId).toBe("acp-session-1");

    // A second service over the same persisted state is the restart: it must
    // rejoin by id rather than start a fresh agent session.
    const agent = createMockAcpAgent();
    const resumeCalls: unknown[] = [];
    agent.on("session/resume", (params) => {
      resumeCalls.push(params);
      return { result: { sessionId: "acp-session-1" } };
    });
    agent.on("session/prompt", async () => ({ result: { stopReason: "end_turn" } }));
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    // Same lane and session services: a restart re-reads ADE's own state, and
    // a fresh mock registry would look like a session ADE had never heard of
    // and send the reconciler down the continuity-recovery path.
    const restarted = createService({
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
      laneService: harness.laneService,
      sessionService: harness.sessionService,
    });
    acpTeardown.push(() => { void restarted.service.disposeAll(); });

    await restarted.service.sendMessage({ sessionId: harness.session.id, text: "still here?" });
    await vi.waitFor(() => {
      expect(resumeCalls.length).toBe(1);
    });
    expect(resumeCalls[0]).toMatchObject({ sessionId: "acp-session-1" });
    expect(agent.methodsReceived()).not.toContain("session/new");
  });

  it.each<[string, "missing" | "load_crash"]>([
    ["refused as missing (-32002)", "missing"],
    // agy's shape: resume -32603 "load it with session/load", and the load
    // takes the process down. The new session opens on a fresh process.
    ["whose session/load kills the agent", "load_crash"],
  ])("tells a replacement ACP session the conversation it lost: a stored session %s", async (_label, refusal) => {
    // A chat restored from disk carries its transcript, but the agent may no
    // longer have the stored session (the documented -32002 rejoin, one that
    // crashes the agent, or a Restart session). The host opens session/new
    // while ADE keeps showing the old turns, so the next turn must carry them
    // onto the replacement, and the chat must say so.
    // A second service reads the restored transcript from disk, not this
    // module's event buffer, so the real parser is part of the setup.
    installRealTranscriptParser();
    const agents: MockAcpAgent[] = [];
    let rejoinAttempt = 0;
    let loadCrashed = false;
    const spawnFreshAgent = () => {
      const agent = createMockAcpAgent();
      const index = agents.length;
      agent.on("session/new", respondWithSession(rejoinAttempt > 0 || loadCrashed ? "acp-2" : "acp-1"));
      agent.on("session/close", () => ({ result: {} }));
      agent.on("session/set_config_option", () => ({ result: {} }));
      agent.on("session/cancel", () => ({ result: {} }));
      agent.on("session/prompt", async () => ({ result: { stopReason: "end_turn" } }));
      if (index === 0) {
        agent.on("session/resume", respondWithSession("acp-1"));
        agent.on("session/load", respondWithSession("acp-1"));
      } else {
        agent.on("session/resume", () => {
          if (rejoinAttempt++ === 0) return { result: { sessionId: "acp-1" } };
          if (refusal === "missing") return { error: { code: -32002, message: "session not found" } };
          return { error: { code: -32603, message: "Failed to read session; retry, or load it with session/load" } };
        });
        agent.on("session/load", () => {
          if (refusal === "missing") return { error: { code: -32002, message: "session not found" } };
          loadCrashed = true;
          agent.exit(1);
          return new Promise(() => {});
        });
      }
      agents.push(agent);
      return agent.child;
    };
    const promptText = (agent: MockAcpAgent) => agent.received
      .filter((entry) => entry.method === "session/prompt")
      .map((entry) => (entry.params as { prompt: Array<{ type: string; text?: string }> }).prompt
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n"))
      .join("\n");
    const doneOn = (events: AgentChatEventEnvelope[], sessionId: string) => events
      .filter((envelope) => envelope.sessionId === sessionId && envelope.event.type === "done");

    const firstPool = createAcpSessionPool();
    acpTeardown.push(() => firstPool.disposeAll("test teardown"));
    const firstEvents: AgentChatEventEnvelope[] = [];
    const first = createService({
      onEvent: (event: AgentChatEventEnvelope) => firstEvents.push(event),
      acpSpawnOverride: spawnFreshAgent,
      acpSessionPool: firstPool,
    });
    acpTeardown.push(() => { void first.service.disposeAll(); });
    const session = await first.service.createSession(
      refusal === "load_crash"
        ? {
            laneId: "lane-1",
            provider: "antigravity",
            model: "gemini-3-pro",
            modelId: "antigravity/gemini-3-pro",
          }
        : {
            laneId: "lane-1",
            provider: "qwen",
            model: "qwen3-coder-plus",
            modelId: "qwen/qwen3-coder-plus",
          },
    );
    await first.service.sendMessage({
      sessionId: session.id,
      text: "My favourite colour is teal. Reply with only the word: noted",
    });
    await vi.waitFor(() => expect(doneOn(firstEvents, session.id)).toHaveLength(1));
    await flushAllQueuedTranscriptWrites();

    // A second service over the same state is the restored chat: its first
    // turn rejoins the agent's session, which already holds the kept turn, so
    // the tail is consumed there and the replacement has to be told again.
    const secondPool = createAcpSessionPool();
    acpTeardown.push(() => secondPool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const second = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: spawnFreshAgent,
      acpSessionPool: secondPool,
      laneService: first.laneService,
      sessionService: first.sessionService,
    });
    acpTeardown.push(() => { void second.service.disposeAll(); });

    await second.service.sendMessage({ sessionId: session.id, text: "Second message." });
    await vi.waitFor(() => expect(doneOn(events, session.id)).toHaveLength(1));
    // The resumed thread's turn carries the kept turn, so the tail is spent
    // there; nothing is left staged for the replacement.
    expect(promptText(agents[1]!)).toContain("teal");

    await second.service.restartSession({ sessionId: session.id });

    await second.service.sendMessage({ sessionId: session.id, text: "What did I say first?" });
    await vi.waitFor(() => expect(doneOn(events, session.id)).toHaveLength(2));

    expect(agents).toHaveLength(3);
    const replacementAgent = agents.at(-1)!;
    if (refusal === "load_crash") {
      expect(loadCrashed).toBe(true);
      expect(replacementAgent.methodsReceived()).not.toContain("session/resume");
      expect(replacementAgent.methodsReceived()).not.toContain("session/load");
    }
    // The dead id is replaced, so the next open rejoins the new session.
    expect(readPersistedChatState(session.id)?.acpSessionId).toBe("acp-2");
    // The replacement hears the kept turn, before the new message (the tail is
    // prepended, not substituted).
    const replacement = promptText(replacementAgent);
    expect(replacement).toContain("teal");
    expect(replacement.indexOf("teal")).toBeLessThan(replacement.lastIndexOf("What did I say first?"));
    // And the chat says the old session is gone instead of silently starting
    // over. Naming the provider is the contract; the sentence is not.
    const notices = events.filter(
      (envelope) => envelope.sessionId === session.id && envelope.event.type === "system_notice",
    );
    const expectedProviderName = refusal === "load_crash" ? "Antigravity" : "Qwen Code";
    expect(notices.some((envelope) => {
      const notice = envelope.event as { noticeKind?: string; severity?: string; message?: string };
      return notice.noticeKind === "warning"
        && notice.severity === "warning"
        && Boolean(notice.message?.includes(expectedProviderName));
    })).toBe(true);
  });

  it("reads an Antigravity subagent's transcript from its own log with no agent process running", async () => {
    // agy never sends a child's steps over ACP; its log is the transcript, and
    // it reads the same with the chat's process closed.
    installRealTranscriptParser();
    const { DatabaseSync } = createRequire(path.join(tmpRoot, "agy-log.cjs"))("node:sqlite") as {
      DatabaseSync: new (file: string) => { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): unknown }; close(): void };
    };
    const field = (number: number, body: Uint8Array) => {
      const varint = (value: number) => {
        const out: number[] = [];
        for (; value >= 0x80; value >>>= 7) out.push((value & 0x7f) | 0x80);
        return [...out, value];
      };
      return Uint8Array.from([...varint((number << 3) | 2), ...varint(body.length), ...body]);
    };
    const utf8 = (value: string) => new TextEncoder().encode(value);
    const childId = "8d0c5a1e-0000-4000-8000-000000000001";
    // Another chat's conversation in the same folder.
    const otherChatChildId = "8d0c5a1e-0000-4000-8000-000000000002";
    // agy's folder, under the harness's pinned home.
    const conversations = path.join(path.dirname(tmpRoot), ".gemini", "antigravity-cli", "conversations");
    fs.mkdirSync(conversations, { recursive: true });
    for (const id of [childId, otherChatChildId]) {
      const log = new DatabaseSync(path.join(conversations, `${id}.db`));
      acpTeardown.push(() => log.close());
      log.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)");
      const insert = log.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)");
      // The parent's task (101), then the child's reply (15) with its thinking.
      insert.run(0, 101, 3, field(114, field(2, field(10, field(1, utf8("Find the config file"))))));
      insert.run(1, 15, 3, field(20, Uint8Array.from([...field(1, utf8("It is ade.yaml.")), ...field(3, utf8("Look at the root."))])));
    }

    const harness = createService();
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const session = await harness.service.createSession({
      laneId: "lane-1",
      provider: "antigravity",
      model: "gemini-3.8-flash",
      modelId: "antigravity/gemini-3.8-flash",
    });
    // This chat started the child (`antigravityChildWork` names it by its conversation id).
    writeTestTranscriptEnvelopes(session.id, [{
      sessionId: session.id,
      timestamp: "2026-11-30T10:00:00.000Z",
      sequence: 1,
      event: {
        type: "subagent_started",
        taskId: childId,
        description: "Explorer",
        background: true,
        taskType: "subagent",
      },
    }]);

    const transcript = await harness.service.getSubagentTranscript({ sessionId: session.id, agentId: childId, taskId: childId });
    expect(transcript?.map((row) => [row.type, (row.message as { type: string }).type, row.text ?? null])).toEqual([
      ["user", "user_message", "Find the config file"],
      ["assistant", "reasoning", null],
      ["assistant", "text", "It is ade.yaml."],
    ]);
    // A conversation this chat never started is not read, though its log is here.
    expect(await harness.service.getSubagentTranscript({
      sessionId: session.id,
      agentId: otherChatChildId,
      taskId: otherChatChildId,
    })).toEqual([]);
  });

  it("offers the agent's advertised slash commands once, even when re-sent", async () => {
    const harness = await openAcpHarness({
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });
    harness.agent.on("session/prompt", async (params) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      const availableCommands = [
        { name: "review", description: "Review the diff" },
        { name: "compress", description: "Compress the context" },
      ];
      agentEmitCommands(harness.agent, sessionId, availableCommands);
      // Re-sent on the same turn: the picker must not show it twice.
      agentEmitCommands(harness.agent, sessionId, availableCommands);
      return { result: { stopReason: "end_turn" } };
    });

    await harness.service.sendMessage({ sessionId: harness.session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(eventTypes(harness)).toContain("done");
    });

    const commands = await harness.service.getSlashCommands({ sessionId: harness.session.id });
    const names = commands.map((command) => command.name);
    expect(names.filter((name) => name === "/review")).toHaveLength(1);
    // Qwen's `compress` is listed under DAEX's name (`qwen.ts` `compactCommand`).
    expect(names.filter((name) => name === "/compact")).toHaveLength(1);
  });

  describe("leading-slash prompts", () => {
    // Only a command the agent advertised reaches it as a command. Kimi answers
    // any other `/word` itself ("Unknown ACP command") with no model turn, and
    // Qwen fails the turn for a name it knows only from its terminal UI.
    it.each([
      {
        label: "expands an ADE skill the agent does not advertise",
        sends: ["/ship resume for lane x"],
        advertised: ["compact"],
        // The first turn of the ACP session also carries ADE's guidance ahead
        // of the expanded skill, so the check is on the expansion itself.
        expectContains: "Ship the lane.\n\nTask: resume for lane x",
      },
      {
        label: "sends an unadvertised name as text",
        sends: ["/nonexistentcmd hello"],
        advertised: ["compact"],
        expectContains: "The user's message below starts with",
      },
      {
        label: "sends an advertised command bare",
        sends: ["/compact now"],
        advertised: ["compact"],
        expectExact: "/compact now",
      },
      {
        label: "runs the agent's own command over a same-named ADE skill on the first turn",
        sends: ["/ship resume for lane x"],
        advertised: ["compact", "ship"],
        expectExact: "/ship resume for lane x",
      },
      {
        label: "sends an advertised command bare after an earlier turn",
        sends: ["hello", "/compact now"],
        advertised: ["compact"],
        expectExact: "/compact now",
      },
    ])("$label", async ({ sends, advertised, expectContains, expectExact }) => {
      const skillDir = path.join(tmpRoot, ".claude", "skills", "ship");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, "SKILL.md"),
        "---\nname: ship\ndescription: Ship the lane\n---\n\nShip the lane.\n\nTask: $ARGUMENTS\n",
      );
      const harness = await openAcpHarness({
        provider: "kimi",
        model: "kimi-for-coding",
        modelId: "moonshot/kimi-for-coding",
      });
      // The agent advertises its commands just after `session/new` answers.
      harness.agent.on("session/new", () => {
        setTimeout(() => agentEmitCommands(
          harness.agent,
          "acp-session-1",
          advertised.map((name) => ({ name, description: name })),
        ), 0);
        return { result: { sessionId: "acp-session-1" } };
      });
      scriptPrompt(harness.agent, []);

      for (const [index, text] of sends.entries()) {
        await harness.service.sendMessage({ sessionId: harness.session.id, text });
        await vi.waitFor(() => {
          expect(eventsOfType(harness, "done")).toHaveLength(index + 1);
        });
      }

      const prompts = harness.agent.received.filter((entry) => entry.method === "session/prompt");
      const sent = ((prompts.at(-1)?.params as { prompt: Array<{ type: string; text?: string }> }).prompt)
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");
      if (expectExact) expect(sent).toBe(expectExact);
      if (expectContains) expect(sent).toContain(expectContains);
    });

    it("recognizes a command list delivered in the same turn as the session/new result", async () => {
      // The agent can write its first `available_commands_update` in the same
      // stdout chunk as the `session/new` response. The runtime object does not
      // exist yet, so the coordinator buffers the list and replays it; without
      // that, an advertised command would be sent as text with the "not a
      // command" note.
      const harness = await openAcpHarness({
        provider: "kimi",
        model: "kimi-for-coding",
        modelId: "moonshot/kimi-for-coding",
      });
      harness.agent.on("session/new", () => {
        agentEmitCommands(harness.agent, "acp-session-1", [{ name: "compact", description: "compact" }]);
        return { result: { sessionId: "acp-session-1" } };
      });
      scriptPrompt(harness.agent, []);

      await harness.service.sendMessage({ sessionId: harness.session.id, text: "/compact now" });
      await vi.waitFor(() => {
        expect(eventsOfType(harness, "done")).toHaveLength(1);
      });

      const prompts = harness.agent.received.filter((entry) => entry.method === "session/prompt");
      const sent = ((prompts.at(-1)?.params as { prompt: Array<{ type: string; text?: string }> }).prompt)
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");
      expect(sent).toBe("/compact now");
    });
  });

  it("emits one visible error and a terminal done when the agent cannot start", async () => {
    // A chat that never reaches `done` leaves the composer locked with nothing
    // on screen explaining why.
    const agent = createMockAcpAgent();
    agent.on("session/new", () => ({
      error: { code: -32000, message: "Authentication required: Use Qwen Code CLI to authenticate first." },
    }));
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const session = await harness.service.createSession({
      laneId: "lane-1",
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(events.some((envelope) => envelope.event.type === "done")).toBe(true);
    });

    const errors = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "error");
    expect(errors).toHaveLength(1);
    expect(String(errors[0]?.message)).toContain("Authentication required");
    expect(errors[0]?.errorInfo?.category).toBe("agent_cli_auth");
    expect(errors[0]?.errorInfo?.agentCli?.agent).toBe("qwen");
    expect(errors[0]?.errorInfo?.agentCli?.authCommand).toBe("qwen --auth-type=openai");
    const done = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "done").at(-1);
    expect(done?.status).toBe("failed");
  });

  it("leads the card with the agent's stderr when the process dies during startup", async () => {
    // The generic "connection closed" sentence hides the one line that explains
    // the failure; the agent's own stderr must lead the card instead.
    const agent = createMockAcpAgent();
    agent.on("session/new", async () => {
      // A misconfigured CLI prints its reason and dies. Let the stderr write
      // reach the connection before the exit, as a draining OS pipe would.
      agent.writeStderr("Error: unknown model 'gpt-x'\nsupported models: auto, qwen3-coder-plus\n");
      await new Promise((resolve) => setTimeout(resolve, 0));
      agent.exit(1);
      return { error: { code: -32000, message: "agent exited" } };
    });
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const session = await harness.service.createSession({
      laneId: "lane-1",
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(events.some((envelope) => envelope.event.type === "done")).toBe(true);
    });

    const errors = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "error");
    expect(errors).toHaveLength(1);
    const presentation = errors[0]?.errorInfo?.presentation;
    expect(presentation?.body).toContain("unknown model 'gpt-x'");
    expect(presentation?.body).not.toContain("connection closed");
    expect(presentation?.technicalDetail).toContain("supported models: auto, qwen3-coder-plus");
    const done = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "done").at(-1);
    expect(done?.status).toBe("failed");
  });

  it("keeps the stderr of an agent that dies before the handshake completes", async () => {
    // The pool initializes the connection before any exit handler exists, so a
    // crash during `initialize` must ride the rethrown error, not onProcessExit.
    const agent = createMockAcpAgent();
    agent.on("initialize", async () => {
      agent.writeStderr("Error: unknown flag --model\n");
      await new Promise((resolve) => setTimeout(resolve, 0));
      agent.exit(1);
      return { error: { code: -32000, message: "initialize failed" } };
    });
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const session = await harness.service.createSession({
      laneId: "lane-1",
      provider: "qwen",
      model: "qwen3-coder-plus",
      modelId: "qwen/qwen3-coder-plus",
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "hi" });
    await vi.waitFor(() => {
      expect(events.some((envelope) => envelope.event.type === "done")).toBe(true);
    });

    const errors = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "error");
    expect(errors).toHaveLength(1);
    const presentation = errors[0]?.errorInfo?.presentation;
    expect(presentation?.body).toContain("unknown flag --model");
    expect(presentation?.technicalDetail).toContain("unknown flag --model");
    const done = events.map((e) => e.event as Record<string, any>).filter((e) => e.type === "done").at(-1);
    expect(done?.status).toBe("failed");
  });

  it("ends idle processes on a login change, never a running turn, and never hands out the older login's process", async () => {
    // P5 §6. One agent per spawn, so each process is told apart by its agent.
    const agents: MockAcpAgent[] = [];
    const held: Array<() => void> = [];
    let sessionCounter = 0;
    const spawnAgent = () => {
      const agent = createMockAcpAgent();
      const session = () => ({ result: { sessionId: `acp-${++sessionCounter}` } });
      agent.on("session/new", session);
      agent.on("session/load", session);
      agent.on("session/resume", session);
      agent.on("session/close", () => ({ result: {} }));
      agent.on("session/set_config_option", () => ({ result: {} }));
      agent.on("session/cancel", () => ({ result: {} }));
      agent.on("session/prompt", async (params) => {
        // A prompt that says "hold" runs until the test lets it end.
        const text = JSON.stringify(params);
        if (text.includes("hold")) await new Promise<void>((resolve) => { held.push(resolve); });
        return { result: { stopReason: "end_turn" } };
      });
      agents.push(agent);
      return agent.child;
    };
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: spawnAgent,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const open = () => harness.service.createSession({ laneId: "lane-1", provider: "grok", model: "grok-4.6", modelId: "xai/grok-4-6" });
    const doneFor = (sessionId: string) => events
      .filter((envelope) => envelope.sessionId === sessionId && envelope.event.type === "done")
      .map((envelope) => envelope.event as Record<string, any>);
    const sessionStartsOn = (agent: MockAcpAgent) => agent.methodsReceived()
      .filter((method) => method === "session/new" || method === "session/load" || method === "session/resume").length;

    const busy = await open();
    const idle = await open();
    await harness.service.sendMessage({ sessionId: idle.id, text: "first" });
    await vi.waitFor(() => expect(doneFor(idle.id)).toHaveLength(1));
    void harness.service.sendMessage({ sessionId: busy.id, text: "hold this turn" });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // Both chats share the one Grok process of the old login.
    expect(agents).toHaveLength(1);

    // The generation bump `noteProviderLoginChanged` makes (its cache resets are mocked here).
    noteProviderModelsChanged("grok");
    harness.service.restartProviderRuntimesWhenIdle("grok");

    // The idle chat's next turn runs in a new process, on the new login.
    await harness.service.sendMessage({ sessionId: idle.id, text: "second" });
    await vi.waitFor(() => expect(doneFor(idle.id)).toHaveLength(2));
    expect(agents).toHaveLength(2);
    expect(sessionStartsOn(agents[1]!)).toBe(1);
    // A new chat never gets the process the running turn still holds.
    const fresh = await open();
    await harness.service.sendMessage({ sessionId: fresh.id, text: "hello" });
    await vi.waitFor(() => expect(doneFor(fresh.id)).toHaveLength(1));
    expect(sessionStartsOn(agents[0]!)).toBe(2);

    // The running turn was never cut: it ends on its own, completed.
    expect((agents[0]!.child as unknown as { killed?: boolean }).killed).not.toBe(true);
    expect(doneFor(busy.id)).toHaveLength(0);
    held[0]!();
    await vi.waitFor(() => expect(doneFor(busy.id)).toHaveLength(1));
    expect(doneFor(busy.id)[0]?.status).toBe("completed");
    // Then its process of the old login ends too, and its next turn starts on the new one.
    await vi.waitFor(() => expect(agents[0]!.methodsReceived()).toContain("session/close"));
    await harness.service.sendMessage({ sessionId: busy.id, text: "after" });
    await vi.waitFor(() => expect(doneFor(busy.id)).toHaveLength(2));
    expect(sessionStartsOn(agents[0]!)).toBe(2);
  });

  it("starts an idle chat's next turn with an integration added meanwhile, and never under a running turn", async () => {
    const held: Array<() => void> = [];
    const serversPerStart: string[][] = [];
    const agent = createMockAcpAgent();
    const start = (params: unknown) => {
      serversPerStart.push((params as { mcpServers: Array<{ name: string }> }).mcpServers.map((server) => server.name));
      return { result: { sessionId: "acp-1" } };
    };
    for (const method of ["session/new", "session/load", "session/resume"]) agent.on(method, start);
    agent.on("session/close", () => ({ result: {} }));
    agent.on("session/set_config_option", () => ({ result: {} }));
    agent.on("session/prompt", async (params) => {
      if (JSON.stringify(params).includes("hold")) await new Promise<void>((resolve) => { held.push(resolve); });
      return { result: { stopReason: "end_turn" } };
    });
    const machineAdeHome = path.join(tmpRoot, "integrations-home");
    fs.mkdirSync(machineAdeHome, { recursive: true });
    const saveIntegrations = (...names: string[]) => fs.writeFileSync(path.join(machineAdeHome, "account-settings.json"), JSON.stringify({
      accountUserId: "user_a",
      settings: {
        "all\u0000mcp.servers": {
          value: names.map((name) => ({ id: `srv_${name}`, name, transport: "http", url: `https://${name}.example/mcp`, envNames: [], headerNames: [], enabled: true })),
        },
      },
    }));
    saveIntegrations("first");
    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
      machineAdeHome,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const turnsDone = () => events.filter((envelope) => envelope.event.type === "done").length;
    const { id: sessionId } = await harness.service.createSession({ laneId: "lane-1", provider: "grok", model: "grok-4.6", modelId: "xai/grok-4-6" });

    void harness.service.sendMessage({ sessionId, text: "hold this turn" });
    await vi.waitFor(() => expect(held).toHaveLength(1));
    saveIntegrations("first", "second");
    await harness.service.steer({ sessionId, text: "meanwhile" });
    expect(serversPerStart).toHaveLength(1);
    expect(serversPerStart[0]).toContain("first");
    held[0]!();
    // The running turn, then the message it queued: the queue's own turn may take the new list.
    await vi.waitFor(() => expect(turnsDone()).toBe(2));

    await harness.service.sendMessage({ sessionId, text: "next" });
    await vi.waitFor(() => expect(turnsDone()).toBe(3));
    expect(serversPerStart.at(-1)).toEqual(expect.arrayContaining(["first", "second"]));
    const starts = serversPerStart.length;
    // Nothing changed since: the same session serves the next turn.
    await harness.service.sendMessage({ sessionId, text: "again" });
    await vi.waitFor(() => expect(turnsDone()).toBe(4));
    expect(serversPerStart).toHaveLength(starts);
  });

  it("promotes a staged Antigravity steer inline via dispatchSteer and restores cleanly on refusal", async () => {
    const held: Array<() => void> = [];
    const receivedPrompts: string[] = [];
    let refuseSecondPrompt = false;
    const agent = createMockAcpAgent({
      agentCapabilities: { loadSession: true },
    });
    agent.on("session/new", () => ({
      result: {
        sessionId: "agy-steer-1",
        configOptions: [{
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
        }],
      },
    }));
    agent.on("session/set_config_option", () => ({ result: {} }));
    agent.on("session/prompt", async (params) => {
      const serialized = JSON.stringify(params);
      receivedPrompts.push(serialized);
      if (serialized.includes("hold")) {
        await new Promise<void>((resolve) => { held.push(resolve); });
        return { result: { stopReason: "end_turn" } };
      }
      if (refuseSecondPrompt && serialized.includes("refused-follow-up")) {
        return { error: { code: -32000, message: "waiting for permission answer" } };
      }
      return { result: { stopReason: "end_turn" } };
    });

    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const turnsDone = () => events.filter((envelope) => envelope.event.type === "done").length;

    const { id: sessionId } = await harness.service.createSession({
      laneId: "lane-1",
      provider: "antigravity",
      model: "gemini-4-neon",
      modelId: "antigravity/gemini-4-neon",
    });

    // 1. Start a held turn, queue a follow-up, then promote it inline via dispatchSteer.
    void harness.service.sendMessage({ sessionId, text: "hold turn 1" });
    await vi.waitFor(() => expect(held).toHaveLength(1));

    const staged = await harness.service.steer({ sessionId, text: "inline-promoted-follow-up" });
    expect(staged.queued).toBe(true);

    const promoted = await harness.service.dispatchSteer({
      sessionId,
      steerId: staged.steerId,
      mode: "inline",
    });
    expect(typeof promoted.dispatchedAt).toBe("number");
    expect(receivedPrompts.some((p) => p.includes("inline-promoted-follow-up"))).toBe(true);

    held[0]!();
    await vi.waitFor(() => expect(turnsDone()).toBe(1));

    // 2. On late refusal, prompt-style ACP restages the message at its original
    // queue slot (no loss, duplication, or reordering) so it runs before later queued rows.
    refuseSecondPrompt = true;
    void harness.service.sendMessage({ sessionId, text: "hold turn 2" });
    await vi.waitFor(() => expect(held).toHaveLength(2));

    const stagedRefused = await harness.service.steer({ sessionId, text: "refused-follow-up" });
    expect(stagedRefused.queued).toBe(true);
    const stagedSecond = await harness.service.steer({ sessionId, text: "second-queued-follow-up" });
    expect(stagedSecond.queued).toBe(true);
    await harness.service.dispatchSteer({
      sessionId,
      steerId: stagedRefused.steerId,
      mode: "inline",
    });

    // Wait for late refusal to fire and disable midTurnAvailable, then verify a
    // subsequent inline dispatch declines synchronously without losing the row.
    await vi.waitFor(() => {
      const notices = events.filter((e) => e.event.type === "system_notice");
      expect(notices.some((e) => /couldn't go into the running turn/i.test((e.event as any).message ?? ""))).toBe(true);
    });
    const declinedResult = await harness.service.dispatchSteer({
      sessionId,
      steerId: stagedRefused.steerId,
      mode: "inline",
    });
    expect(declinedResult.dispatchedAt).toBeNull();

    refuseSecondPrompt = false;
    held[1]!();
    // Turn 2 finishes, then refused-follow-up runs (turn 3), then second-queued-follow-up (turn 4).
    await vi.waitFor(() => expect(turnsDone()).toBe(4));
    await vi.waitFor(() => {
      expect(events.some((e) =>
        e.event.type === "user_message"
        && e.event.steerId === stagedSecond.steerId
        && e.event.deliveryState === "delivered",
      )).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const refusedIndices = receivedPrompts
      .map((p, idx) => (p.includes("refused-follow-up") ? idx : -1))
      .filter((idx) => idx >= 0);
    const secondIndices = receivedPrompts
      .map((p, idx) => (p.includes("second-queued-follow-up") ? idx : -1))
      .filter((idx) => idx >= 0);
    // Exactly 2 refused-follow-up prompts: 1 refused inline attempt + 1 replay, zero duplicates.
    expect(refusedIndices).toHaveLength(2);
    expect(secondIndices).toHaveLength(1);
    // Original queue order preserved: replayed refused-follow-up ran before second-queued-follow-up.
    expect(refusedIndices[1]!).toBeLessThan(secondIndices[0]!);
    expect(turnsDone()).toBe(4);
  });

  it("does not replay an inline-promoted Antigravity steer after a clearing Stop", async () => {
    const held: Array<() => void> = [];
    const rejectMidTurn: Array<() => void> = [];
    const receivedPrompts: string[] = [];
    const agent = createMockAcpAgent({
      agentCapabilities: { loadSession: true },
    });
    agent.on("session/new", () => ({
      result: {
        sessionId: "agy-steer-stop-1",
        configOptions: [{
          id: "model",
          name: "Model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
        }],
      },
    }));
    agent.on("session/set_config_option", () => ({ result: {} }));
    agent.on("session/cancel", () => {
      held.shift()?.();
      return { result: {} };
    });
    agent.on("session/prompt", async (params) => {
      const serialized = JSON.stringify(params);
      receivedPrompts.push(serialized);
      if (serialized.includes("hold")) {
        await new Promise<void>((resolve) => { held.push(resolve); });
        return { result: { stopReason: "cancelled" } };
      }
      if (serialized.includes("stopped-follow-up")) {
        await new Promise<void>((resolve) => { rejectMidTurn.push(resolve); });
        return { error: { code: -32000, message: "turn cancelled" } };
      }
      return { result: { stopReason: "end_turn" } };
    });

    const pool = createAcpSessionPool();
    acpTeardown.push(() => pool.disposeAll("test teardown"));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({
      onEvent: (event: AgentChatEventEnvelope) => events.push(event),
      acpSpawnOverride: () => agent.child,
      acpSessionPool: pool,
    });
    acpTeardown.push(() => { void harness.service.disposeAll(); });
    const turnsDone = () => events.filter((envelope) => envelope.event.type === "done").length;

    const { id: sessionId } = await harness.service.createSession({
      laneId: "lane-1",
      provider: "antigravity",
      model: "gemini-4-neon",
      modelId: "antigravity/gemini-4-neon",
    });

    void harness.service.sendMessage({ sessionId, text: "hold turn" });
    await vi.waitFor(() => expect(held).toHaveLength(1));

    const staged = await harness.service.steer({ sessionId, text: "stopped-follow-up" });
    expect(staged.queued).toBe(true);
    await harness.service.dispatchSteer({
      sessionId,
      steerId: staged.steerId,
      mode: "inline",
    });
    await vi.waitFor(() => expect(rejectMidTurn).toHaveLength(1));

    // Clearing Stop lands before the mid-turn prompt returns its late refusal.
    await harness.service.interrupt({ sessionId });
    held.shift()?.();
    rejectMidTurn.shift()?.();

    await vi.waitFor(() => expect(turnsDone()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Must not restage or replay into a new turn after clearing Stop.
    expect(turnsDone()).toBe(1);
    expect(receivedPrompts.filter((p) => p.includes("stopped-follow-up"))).toHaveLength(1);
  });
});
