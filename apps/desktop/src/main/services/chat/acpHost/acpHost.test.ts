/**
 * ACP host conformance suite.
 *
 * The core of this file is a `feature x dialect` table. Every cell must show
 * one of two outcomes:
 *
 *   run     — the feature works end to end.
 *   degrade — the feature is absent, and the host says so without throwing and
 *             without hanging.
 *
 * Every test has a deadline. A hang is a failure, not a slow pass.
 */

import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACP_METHOD,
  ACP_RPC_METHOD_NOT_FOUND,
  ACP_RPC_RESOURCE_NOT_FOUND,
  normalizeAcpPermissionRequest,
  normalizeAcpRpcError,
  normalizeAcpRpcId,
  normalizeAcpSessionNotification,
  type AcpAvailableCommand,
  type AcpContentBlock,
  type AcpSessionConfigOption,
  type AcpSessionUpdate,
} from "./acpProtocolTypes";
import {
  acpDialectFor,
  devinCloudDialect,
  grokDialect,
  GROK_CLAUDE_MARKER_OVERRIDE_ENV,
  GROK_YOLO_MODE_CHANGED_METHOD,
  KIMI_CONFIG_OPTION_IDS,
  kimiDialect,
  qwenDialect,
  readGrokPromptUsage,
} from "./acpDialects";
import {
  ACP_PROVIDER_IDS,
  behaviorOf,
  capability,
  type AcpDialect,
  type AcpProviderId,
  type AcpSlashCommand,
} from "./acpHostTypes";
import { createAcpConnection, initializeAcpConnection, AcpRpcError } from "./acpConnection";
import {
  buildAcpPoolKey,
  createAcpSessionPool,
  hashPoolEnv,
  hashSpawnInvocation,
} from "./acpSessionPool";
import { buildUnifiedDiff, createAcpEventTranslator } from "./acpEventTranslator";
import {
  createAcpPermissionBridge,
  normalizePermissionOption,
  pendingPermissionToInputRequest,
  type AcpPendingPermission,
} from "./acpPermissionBridge";
import { openAcpSession, resolveAcpSessionEntry, textPromptBlock, type AcpSession } from "./acpSession";
import { createMockAcpAgent, respondWithSession, type MockAcpAgent } from "./mockAcpAgent";
import { GROK_SESSION_NOTIFICATION_METHOD } from "./acpDialects/grokTelemetry";
import type { AgentChatEvent } from "../../../../shared/types";
import { permissionModeToKimiFlags } from "../../../../shared/cliLaunch";

const DEADLINE_MS = 3_000;

/** Fail loudly rather than let a hang become a slow pass. */
async function withDeadline<T>(label: string, promise: Promise<T>, ms = DEADLINE_MS): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type Harness = {
  agent: MockAcpAgent;
  events: AgentChatEvent[];
  permissions: AcpPendingPermission[];
  settled: Array<{ requestId: string; outcome: string }>;
  slashLists: AcpSlashCommand[][];
  exits: Array<{ code: number | null }>;
  open: (overrides?: Partial<Parameters<typeof openAcpSession>[0]>) => ReturnType<typeof openAcpSession>;
};

const openHarnesses: Array<() => void> = [];

/** Config homes that do not exist. */
const NO_HOME = path.join(os.tmpdir(), "ade-acp-host-test-no-home");
const HERMETIC_ENV: NodeJS.ProcessEnv = {
  QWEN_HOME: path.join(NO_HOME, "qwen"),
  GROK_HOME: path.join(NO_HOME, "grok"),
  KIMI_CODE_HOME: path.join(NO_HOME, "kimi"),
};

/** Grok 1.0.40's advertised config options, in its wire shape. */
function grokConfigOptions(current: { model: string; effort: string }): unknown[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: current.model,
      options: [
        { value: "grok-4.7", name: "Grok 4.7" },
        { value: "grok-4.7-build-fast", name: "Grok 4.7 Fast" },
        { value: "grok-4.6", name: "Grok 4.6" },
        { value: "grok-4.5", name: "Grok 4.5" },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: current.effort,
      options: ["xhigh", "high", "medium", "low"].map((value) => ({ value, name: value })),
    },
  ];
}

function makeHarness(dialect: AcpDialect, agentOverrides: Parameters<typeof createMockAcpAgent>[0] = {}): Harness {
  const agent = createMockAcpAgent(agentOverrides);
  agent.on(ACP_METHOD.sessionNew, respondWithSession("session-1"));
  const events: AgentChatEvent[] = [];
  const permissions: AcpPendingPermission[] = [];
  const settled: Array<{ requestId: string; outcome: string }> = [];
  const slashLists: AcpSlashCommand[][] = [];
  const exits: Array<{ code: number | null }> = [];
  const pool = createAcpSessionPool();
  openHarnesses.push(() => pool.disposeAll("test teardown"));

  return {
    agent,
    events,
    permissions,
    settled,
    slashLists,
    exits,
    open: (overrides = {}) =>
      openAcpSession({
        dialect,
        cwd: "/lane/worktree",
        spawnPlan: dialect.buildSpawnPlan({
          binaryPath: `/usr/local/bin/${dialect.binaryNames[0]}`,
          cwd: "/lane/worktree",
          baseEnv: HERMETIC_ENV,
        }),
        sessionToken: "chat-1",
        pool,
        spawnOverride: () => agent.child,
        // Kimi's post-turn usage wait; short so a turn without one stays fast.
        settledUsageWaitMs: 20,
        callbacks: {
          onEvents: (batch) => events.push(...batch),
          onPermissionRequested: (pending) => permissions.push(pending),
          onPermissionSettled: (requestId, outcome) => settled.push({ requestId, outcome }),
          onSlashCommands: (commands) => slashLists.push(commands),
          onProcessExit: (detail) => exits.push({ code: detail.code }),
        },
        ...overrides,
      }),
  };
}

afterEach(() => {
  for (const dispose of openHarnesses.splice(0)) dispose();
  vi.useRealTimers();
});

// ─────────────────────────────────────────────────────────────────────────────
// Capability declarations
// ─────────────────────────────────────────────────────────────────────────────

describe("dialect capability declarations", () => {

  it.each(ACP_PROVIDER_IDS)("%s honors the requiresBehavior invariant", (providerId: AcpProviderId) => {
    const dialect = acpDialectFor(providerId);
    // A declared capability carries its behavior. The type system enforces this
    // at the definition site; this check protects against a later cast.
    for (const entry of [
      dialect.usage,
      dialect.closeSession,
      dialect.resumeSession,
      dialect.loadSession,
      dialect.sessionConfig,
      dialect.modelSelection,
      dialect.mcpInjection,
      dialect.imagePrompts,
    ]) {
      if (entry.declared) expect(typeof entry.behavior).toBe("function");
      else expect(entry).not.toHaveProperty("behavior");
    }
    // Style fields and capabilities agree.
    expect(dialect.usage.declared).toBe(true);
    expect(dialect.closeSession.declared).toBe(dialect.closeStyle === "close_request");
    expect(dialect.resumeSession.declared).toBe(dialect.loadPolicy === "resume_preferred");
    expect(dialect.loadSession.declared).toBe(dialect.loadPolicy !== "never");
  });

  it.each(ACP_PROVIDER_IDS)("%s never advertises the client file system", (providerId: AcpProviderId) => {
    // Grok corrupts binary reads proxied through the text file system, and ADE
    // does not serve file reads for any ACP provider today.
    expect(acpDialectFor(providerId).advertiseFsCapability).toBe(false);
  });

  it("shows Antigravity plugin commands and hides only logout", () => {
    // ADE runs agy against the user's own ~/.gemini, so plugins installed for
    // the Antigravity app load and their skills arrive as available commands.
    const dialect = acpDialectFor("antigravity");
    const command = (name: string): AcpAvailableCommand => ({ name, description: name });
    expect(dialect.includeSlashCommand(command("gdocs"))).toBe(true);
    expect(dialect.includeSlashCommand(command("antislop"))).toBe(true);
    expect(dialect.includeSlashCommand(command("logout"))).toBe(false);
  });

  it("qwen owns one process per session because 0.24.0 has no session/close", () => {
    expect(qwenDialect.closeStyle).toBe("kill_process");
    expect(qwenDialect.oneProcessPerSession).toBe(true);
    expect(qwenDialect.authProbe.methodId).toBe("openai");
  });

  it("kimi 0.39.1 baseline implements close and 2.0.0 config controls", () => {
    expect(kimiDialect.closeStyle).toBe("close_request");
    expect(kimiDialect.oneProcessPerSession).toBe(false);
    // Usage is read when Kimi reports it; there is no standing banner.
    expect(kimiDialect.usage.declared).toBe(true);
    expect(kimiDialect.degradationNotes).toEqual([]);
    expect(kimiDialect.authProbe.methodId).toBe("login");
    expect(kimiDialect.sessionConfig.declared).toBe(true);
    expect([...kimiDialect.configOptionIds]).toEqual([...KIMI_CONFIG_OPTION_IDS]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Spawn plans
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// Handshake and lifecycle
// ─────────────────────────────────────────────────────────────────────────────

describe("handshake", () => {
  it.each(ACP_PROVIDER_IDS)("%s completes initialize with honest capabilities", async (providerId: AcpProviderId) => {
    const dialect = acpDialectFor(providerId);
    const agent = createMockAcpAgent();
    const connection = createAcpConnection({
      dialect,
      spawnPlan: dialect.buildSpawnPlan({ binaryPath: "/bin/x", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    const response = await withDeadline("initialize", initializeAcpConnection({ connection, dialect }));
    expect(response.protocolVersion).toBe(1);
    const request = agent.received.find((entry) => entry.method === ACP_METHOD.initialize);
    const params = request?.params as Record<string, unknown>;
    expect(params.protocolVersion).toBe(1);
    expect((params.clientCapabilities as Record<string, unknown>).fs).toBeUndefined();
    connection.dispose("test finished");
  });

  it.each([
    { label: "a newer protocol", initialize: { protocolVersion: 2 }, message: /protocol version 2/ },
    { label: "no protocol version", initialize: {}, message: /without a protocol version/ },
  ])("refuses an agent with $label, naming the CLI and the remedy", async ({ initialize, message }) => {
    const agent = createMockAcpAgent();
    agent.on(ACP_METHOD.initialize, () => ({
      result: { ...initialize, agentCapabilities: {}, agentInfo: { name: "Grok", version: "9.0.0" } },
    }));
    const connection = createAcpConnection({
      dialect: grokDialect,
      spawnPlan: grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    const attempt = initializeAcpConnection({ connection, dialect: grokDialect });
    await withDeadline("initialize", expect(attempt).rejects.toThrow(message));
    await expect(attempt).rejects.toThrow(/Grok/);
    await expect(attempt).rejects.toThrow(/Update/);
    expect(connection.initializeResult).toBeNull();
    connection.dispose("test finished");
  });

  it("stamps the grok client identifier at initialize", async () => {
    const agent = createMockAcpAgent();
    const connection = createAcpConnection({
      dialect: grokDialect,
      spawnPlan: grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    await withDeadline("initialize", initializeAcpConnection({ connection, dialect: grokDialect }));
    const params = agent.received[0]?.params as Record<string, unknown>;
    expect(params._meta).toEqual({ clientIdentifier: "ade" });
    connection.dispose("test finished");
  });

  it("survives a banner line and an unparsable line on stdout", async () => {
    const agent = createMockAcpAgent({ bannerLine: "qwen 1.2.3 - update available" });
    const connection = createAcpConnection({
      dialect: qwenDialect,
      spawnPlan: qwenDialect.buildSpawnPlan({ binaryPath: "/bin/qwen", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    agent.writeRaw("{ not json at all\n");
    await withDeadline("initialize", initializeAcpConnection({ connection, dialect: qwenDialect }));
    expect(connection.isAlive()).toBe(true);
    connection.dispose("test finished");
  });

  it("rejects every pending request when the process exits", async () => {
    const agent = createMockAcpAgent();
    const connection = createAcpConnection({
      dialect: qwenDialect,
      spawnPlan: qwenDialect.buildSpawnPlan({ binaryPath: "/bin/qwen", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    await withDeadline("initialize", initializeAcpConnection({ connection, dialect: qwenDialect }));
    // A request the agent accepts but never answers, so the exit is what
    // settles it rather than a -32601.
    agent.on(ACP_METHOD.sessionList, () => new Promise<never>(() => undefined));
    const pending = connection.request(ACP_METHOD.sessionList);
    await agent.waitForMethod(ACP_METHOD.sessionList);
    agent.exit(1);
    await withDeadline("rejection", expect(pending).rejects.toThrow(/closed/i));
  });

  it("answers an agent request the client never advertised, instead of hanging", async () => {
    const agent = createMockAcpAgent();
    const connection = createAcpConnection({
      dialect: qwenDialect,
      spawnPlan: qwenDialect.buildSpawnPlan({ binaryPath: "/bin/qwen", cwd: "/lane", baseEnv: {} }),
      spawnOverride: () => agent.child,
    });
    await withDeadline("initialize", initializeAcpConnection({ connection, dialect: qwenDialect }));
    await withDeadline(
      "fs read rejection",
      expect(agent.callClient(ACP_METHOD.fsReadTextFile, { path: "/x" })).rejects.toThrow(/does not implement/i),
    );
    connection.dispose("test finished");
  });
});

describe("protocol boundary normalization", () => {
  it("accepts only usable JSON-RPC ids and error payloads", () => {
    expect(normalizeAcpRpcId("request-1")).toBe("request-1");
    expect(normalizeAcpRpcId(3)).toBe(3);
    expect(normalizeAcpRpcId(Number.NaN)).toBeUndefined();
    expect(normalizeAcpRpcId(null)).toBeUndefined();
    expect(normalizeAcpRpcError({ code: -32000, message: "failed", data: { retry: true } })).toEqual({
      code: -32000,
      message: "failed",
      data: { retry: true },
    });
    expect(normalizeAcpRpcError({ code: "-32000", message: "failed" })).toBeNull();
  });

  it("drops malformed session updates before dispatch", () => {
    expect(normalizeAcpSessionNotification({
      sessionId: "session-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } },
    })).toMatchObject({ sessionId: "session-1" });
    expect(normalizeAcpSessionNotification({
      sessionId: "session-1",
      update: { sessionUpdate: "agent_message_chunk" },
    })).toBeNull();
    expect(normalizeAcpSessionNotification({
      sessionId: "session-1",
      update: { sessionUpdate: "unknown_update" },
    })).toBeNull();
  });

  it("requires a complete permission payload before creating a pending card", () => {
    expect(normalizeAcpPermissionRequest({
      sessionId: "session-1",
      toolCall: { toolCallId: "tool-1", title: "Write file" },
      options: [{ optionId: "allow", name: "Allow" }],
    })).toMatchObject({ sessionId: "session-1", options: [{ optionId: "allow" }] });
    expect(normalizeAcpPermissionRequest({
      sessionId: "session-1",
      toolCall: { title: "Write file" },
      options: [{ optionId: "allow", name: "Allow" }],
    })).toBeNull();
    expect(normalizeAcpPermissionRequest({
      sessionId: "session-1",
      toolCall: { toolCallId: "tool-1" },
      options: [{ optionId: "allow" }],
    })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Session entry policy
// ─────────────────────────────────────────────────────────────────────────────

describe("session entry policy", () => {
  it("starts a new session when there is no stored id", () => {
    expect(
      resolveAcpSessionEntry({ dialect: qwenDialect, existingSessionId: null, adeHasTranscript: true }).mode,
    ).toBe("new");
  });

  it("prefers resume where the dialect advertises it", () => {
    const plan = resolveAcpSessionEntry({
      dialect: qwenDialect,
      existingSessionId: "s1",
      adeHasTranscript: true,
    });
    expect(plan.mode).toBe("resume");
    expect(plan.suppressReplay).toBe(false);
  });

  it("falls back to load when the agent handshake omits resume", () => {
    const plan = resolveAcpSessionEntry({
      dialect: qwenDialect,
      existingSessionId: "s1",
      adeHasTranscript: true,
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
    });
    expect(plan.mode).toBe("load");
    expect(plan.suppressReplay).toBe(true);
  });

  it("raises every Antigravity ask_question question, in order, past eight", () => {
    const asked = Array.from({ length: 12 }, (_, index) => ({
      question: `Question ${index + 1}?`,
      options: index === 9 ? ["(Recommended) Yes", "No"] : ["A", "B"],
      is_multi_select: index === 10,
    }));
    const questions = acpDialectFor("antigravity").asyncQuestions?.("ask_question", { questions: asked });
    expect(questions?.map((entry) => entry.question)).toEqual(asked.map((entry) => entry.question));
    expect(questions?.[9]?.options).toEqual([{ label: "Yes", recommended: true }, { label: "No" }]);
    expect(questions?.[10]?.multiSelect).toBe(true);
  });

  // Antigravity's rejoin: `session/resume` of a session agy cannot read is
  // -32603 "…; retry, or load it with session/load", so `session/load` decides.
  describe("a stored session session/load cannot give back", () => {
    type LoadOutcome = "internal_error" | "process_exit" | "internal_error_then_exit";
    const openRejoin = (
      load: LoadOutcome,
      freshNew: "ok" | "fails" = "ok",
      dialect: AcpDialect = acpDialectFor("antigravity"),
    ) => {
      const agents: MockAcpAgent[] = [];
      const spawn = () => {
        const agent = createMockAcpAgent();
        const fresh = agents.length > 0;
        agent.on(ACP_METHOD.sessionResume, () => ({ error: { code: -32603, message: "Failed to read session; retry, or load it with session/load" } }));
        agent.on(ACP_METHOD.sessionLoad, () => {
          if (load !== "process_exit") return { error: { code: -32603, message: "Internal error" } };
          // The stored session takes the agent down: no answer, the process is gone.
          agent.exit(1);
          return new Promise(() => {});
        });
        agent.on(ACP_METHOD.sessionNew, fresh && freshNew === "fails"
          ? () => ({ error: { code: -32000, message: "Authentication required" } })
          : !fresh && load === "internal_error_then_exit"
            // agy answered the load, then died before the fallback session/new.
            ? () => {
              agent.exit(1);
              return new Promise(() => {});
            }
            : respondWithSession(fresh ? "fresh-session" : "same-process-session"));
        agents.push(agent);
        return agent.child;
      };
      const harness = makeHarness(dialect);
      return { agents, opened: harness.open({ existingSessionId: "dead-session", adeHasTranscript: true, spawnOverride: spawn }) };
    };

    it.each<[LoadOutcome, number, string]>([
      // A load agy failed inside: the process lives, so the new session opens on it.
      ["internal_error", 1, "same-process-session"],
      // A load that killed agy: the new session opens on a fresh process.
      ["process_exit", 2, "fresh-session"],
      // A load agy failed inside, and then it died under the fallback: a fresh process.
      ["internal_error_then_exit", 2, "fresh-session"],
    ])("opens a new session when the load ends in %s, never retrying the dead id", async (load, processes, sessionId) => {
      const { agents, opened } = openRejoin(load);
      const session = await withDeadline("open", opened);
      expect(session.sessionId).toBe(sessionId);
      // `mode: "new"` is what tells the chat its earlier turns must be carried over.
      expect(session.entryPlan.mode).toBe("new");
      expect(agents).toHaveLength(processes);
      expect(agents[0]!.methodsReceived()).toEqual([
        ACP_METHOD.initialize,
        ACP_METHOD.sessionResume,
        ACP_METHOD.sessionLoad,
        ...(load === "process_exit" ? [] : [ACP_METHOD.sessionNew]),
      ]);
      if (processes === 2) expect(agents[1]!.methodsReceived()).toEqual([ACP_METHOD.initialize, ACP_METHOD.sessionNew]);
    });

    it("fails the open when the fresh process's session/new fails, with no further process", async () => {
      const { agents, opened } = openRejoin("process_exit", "fails");
      await expect(withDeadline("open", opened)).rejects.toThrow(/Authentication required/);
      expect(agents).toHaveLength(2);
      expect(agents[1]!.methodsReceived()).toEqual([ACP_METHOD.initialize, ACP_METHOD.sessionNew]);
    });

    it.each<[LoadOutcome, RegExp]>([
      ["internal_error", /Internal error/],
      ["process_exit", /ACP connection closed/],
    ])("keeps the stored session of a dialect without the opt-in when the load ends in %s", async (load, message) => {
      // Devin Cloud and the rest: the stored session may be paid, remote work
      // that is still good, so the open fails and the id is never dropped.
      const { agents, opened } = openRejoin(load, "ok", { ...acpDialectFor("antigravity"), loadFailureOpensNewSession: undefined });
      await expect(withDeadline("open", opened)).rejects.toThrow(message);
      expect(agents).toHaveLength(1);
      expect(agents[0]!.methodsReceived()).toEqual([
        ACP_METHOD.initialize,
        ACP_METHOD.sessionResume,
        ACP_METHOD.sessionLoad,
      ]);
    });
  });







  it("sends the grok auto-mode neutralizer after session/new, not before", async () => {
    const harness = makeHarness(grokDialect);
    await withDeadline("open", harness.open());
    const methods = harness.agent.methodsReceived();
    expect(methods).toContain(GROK_YOLO_MODE_CHANGED_METHOD);
    expect(methods.indexOf(GROK_YOLO_MODE_CHANGED_METHOD)).toBeGreaterThan(
      methods.indexOf(ACP_METHOD.sessionNew),
    );
    const notification = harness.agent.received.find(
      (entry) => entry.method === GROK_YOLO_MODE_CHANGED_METHOD,
    );
    expect(notification?.isNotification).toBe(true);
    expect(notification?.params).toMatchObject({ auto_mode: false, permission_mode: "ask" });
  });

  it.each(ACP_PROVIDER_IDS.filter((id) => id !== "grok"))(
    "%s sends no post-session-new notifications",
    async (providerId: AcpProviderId) => {
      const harness = makeHarness(acpDialectFor(providerId));
      await withDeadline("open", harness.open());
      expect(harness.agent.methodsReceived()).toEqual([ACP_METHOD.initialize, ACP_METHOD.sessionNew]);
    },
  );

  it("receives and ignores the grok spinner hint", async () => {
    const harness = makeHarness(grokDialect);
    await withDeadline("open", harness.open());
    harness.agent.emitNotification(GROK_SESSION_NOTIFICATION_METHOD, {
      pending_interaction: { kind: "permission" },
    });
    await new Promise((resolve) => setImmediate(resolve));
    // A spinner hint is not a permission request. No card, and no answer.
    expect(harness.permissions).toHaveLength(0);
    expect(harness.events).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Streaming
// ─────────────────────────────────────────────────────────────────────────────

describe("stream translation", () => {
  function translateAll(updates: AcpSessionUpdate[], turnId = "turn-1"): AgentChatEvent[] {
    const translator = createAcpEventTranslator();
    translator.beginTurn(turnId);
    return updates.flatMap((update) => translator.translate(update));
  }

  it("keeps one message id across chunks that carry it", () => {
    const events = translateAll([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " }, messageId: "m1" },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" }, messageId: "m1" },
    ]);
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.type === "text" && event.messageId === "m1")).toBe(true);
  });

  it("synthesizes one stable id for a stream that carries none", () => {
    const events = translateAll([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" } },
    ]);
    const ids = events.map((event) => (event.type === "text" ? event.messageId : null));
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
  });

  it("starts a new row when the message id changes", () => {
    const events = translateAll([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" }, messageId: "m1" },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "b" }, messageId: "m2" },
    ]);
    expect(events[0]).toMatchObject({ messageId: "m1" });
    expect(events[1]).toMatchObject({ messageId: "m2" });
  });

  it("maps a thought chunk to reasoning, not to text", () => {
    const events = translateAll([
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" }, messageId: "t1" },
    ]);
    expect(events).toEqual([
      { type: "reasoning", text: "thinking", itemId: "t1", turnId: "turn-1" },
    ]);
  });

  it("drops a user message chunk, because ADE already owns that bubble", () => {
    expect(
      translateAll([{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } }]),
    ).toEqual([]);
  });

  it("caps nothing, because live IPC publishes the uncompacted envelope", () => {
    const long = "x".repeat(200_000);
    const events = translateAll([
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: long }, messageId: "m1" },
    ]);
    expect(events[0]).toMatchObject({ type: "text", text: long });
  });

  it("maps a plan update to plan steps", () => {
    const events = translateAll([
      {
        sessionUpdate: "plan",
        entries: [
          { content: "step one", priority: "high", status: "completed" },
          { content: "step two", priority: "low", status: "in_progress" },
        ],
      },
    ]);
    expect(events[0]).toEqual({
      type: "plan",
      steps: [
        { text: "step one", status: "completed", priority: "high" },
        { text: "step two", status: "in_progress", priority: "low" },
      ],
      turnId: "turn-1",
    });
  });

  describe("text around tool rows", () => {
    const say = (text: string, messageId?: string): AcpSessionUpdate =>
      ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...(messageId ? { messageId } : {}) });
    const run = (toolCallId: string): AcpSessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "ls",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    const progress = (toolCallId: string, status: "in_progress" | "completed"): AcpSessionUpdate => ({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status,
      content: [{ type: "content", content: { type: "text", text: "." } }],
    });

    /** Each text message's whole text, in the order the messages started. */
    function messages(updates: AcpSessionUpdate[]): string[] {
      const byId = new Map<string, string>();
      for (const event of translateAll(updates)) {
        if (event.type !== "text") continue;
        byId.set(event.messageId!, `${byId.get(event.messageId!) ?? ""}${event.text}`);
      }
      return [...byId.values()];
    }

    it.each([
      {
        label: "progress and completion of a tool already on screen leave the reply one text",
        updates: [run("bg"), say("First."), progress("bg", "in_progress"), say(" Second"), progress("bg", "completed"), say(" tail.")],
        expected: ["First. Second tail."],
      },
      {
        label: "a new tool inside an open inline code span keeps the span whole",
        updates: [say("keyring `0"), run("t1"), say("640` done.")],
        expected: ["keyring `0640` done."],
      },
      {
        // One newline is not a blank line: the span can still close.
        label: "a new tool after a newline inside an open inline code span keeps the span whole",
        updates: [say("Use `first\n"), run("t1"), say("second` done.")],
        expected: ["Use `first\nsecond` done."],
      },
      {
        label: "a blank line ends an open inline code span, so a new tool splits the reply",
        updates: [say("Use `first\n\n"), run("t1"), say("Done.")],
        expected: ["Use `first\n\n", "Done."],
      },
      {
        label: "a new tool inside an open fence keeps the fence whole",
        updates: [say("```bash\necho hi\n"), run("t1"), say("ls\n```\n")],
        expected: ["```bash\necho hi\nls\n```\n"],
      },
      {
        label: "a preamble, a new tool, then a reply are two messages",
        updates: [say("Let me check that."), run("t1"), progress("t1", "completed"), say("Done.")],
        expected: ["Let me check that.", "Done."],
      },
      {
        label: "a named message resumed after a new tool starts a paragraph",
        updates: [say("Let me check that.", "m1"), run("t1"), say("Done.", "m1")],
        expected: ["Let me check that.\n\nDone."],
      },
      {
        label: "a named message inside open code goes on without a break",
        updates: [say("keyring `0", "m1"), run("t1"), say("640`", "m1")],
        expected: ["keyring `0640`"],
      },
    ])("$label", ({ updates, expected }) => {
      expect(messages(updates)).toEqual(expected);
    });
  });

  it("maps plan_removed to a plan with no steps, which clears the task list", () => {
    const events = translateAll([{ sessionUpdate: "plan_removed" }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "plan", steps: [] });
    expect(events[0]).not.toHaveProperty("streamingText");
  });
});

describe("source translation", () => {
  function translateAll(updates: AcpSessionUpdate[]): AgentChatEvent[] {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    return updates.flatMap((update) => translator.translate(update));
  }

  it("renders a resource_link message chunk as a link and cites it, instead of dropping it", () => {
    const events = translateAll([{
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "resource_link", uri: "https://agentclientprotocol.com/spec", name: "spec", title: "ACP spec" },
    }]);
    expect(events).toEqual([
      { type: "text", text: "[ACP spec](<https://agentclientprotocol.com/spec>)", messageId: "m1", itemId: "m1", turnId: "turn-1" },
      {
        type: "sources",
        sources: [{ kind: "citation", url: "https://agentclientprotocol.com/spec", cited: true, title: "ACP spec" }],
        itemId: "m1",
        turnId: "turn-1",
      },
    ]);
  });

  it("separates a resource_link from preceding text and percent-encodes markdown delimiters", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    const events = [
      ...translator.translate({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "See" } }),
      ...translator.translate({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "resource_link", uri: "https://example.dev/a>b\nc", name: "spec" } }),
    ];

    expect(events[1]).toMatchObject({ type: "text", text: "\n[spec](<https://example.dev/a%3Eb%0Ac>)" });
  });

  it("keeps a trailing resource_link out of the ACP tool result output", () => {
    const events = translateAll([
      { sessionUpdate: "tool_call", toolCallId: "t-source", title: "Search", kind: "search", status: "in_progress" },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "t-source",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "Found the API contract." } },
          { type: "content", content: { type: "resource_link", uri: "https://example.dev/api", name: "API" } },
        ],
      },
    ]);

    expect(events).toContainEqual(expect.objectContaining({ type: "tool_result", result: "Found the API contract." }));
    expect(events).toContainEqual(expect.objectContaining({ type: "tool_result", sources: [{ kind: "citation", url: "https://example.dev/api", title: "API" }] }));
  });

  it("attaches a fetched page to a completed fetch tool", () => {
    const events = translateAll([
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Fetch", kind: "fetch", status: "in_progress", rawInput: { url: "https://a.dev/doc" } },
      { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: "# Doc" },
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "tool_result",
      itemId: "t1",
      status: "completed",
      sources: [{ kind: "fetched_url", url: "https://a.dev/doc" }],
    });
  });

  it("never treats a grep-shaped search as a web source", () => {
    const events = translateAll([
      {
        sessionUpdate: "tool_call",
        toolCallId: "g1",
        title: "grep TODO",
        kind: "search",
        status: "completed",
        rawInput: { pattern: "TODO", path: "src" },
        rawOutput: { results: [{ url: "https://looks-like-web.dev" }] },
        locations: [{ path: "/repo/src/a.ts", line: 3 }],
      },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "tool_result", itemId: "g1" });
    expect(events.at(-1)).not.toHaveProperty("sources");
  });
});

describe("tool call translation", () => {
  // Captured from Grok 1.0.92 (Windows x64, 2026-11-28; 1.0.46 sends the same
  // shapes). The kind is only in `_meta`, the output is a byte array beside
  // its text, and each running update repeats the output so far.
  const grokTool = (name: string, kind: string) => ({ "x.ai/tool": { version: 1, name, kind, namespace: "grok_build" } });
  const grokBash = (bytes: number[], forPrompt: string) => ({
    type: "Bash", output: bytes, output_for_prompt: forPrompt, exit_code: 0, command: "git rev-parse --short HEAD", truncated: false,
  });
  const hash = [98, 49, 57, 56, 50, 101, 55, 10];
  it.each([
    {
      label: "a command",
      frames: [
        { sessionUpdate: "tool_call", toolCallId: "g1", title: "run_terminal_command", rawInput: { command: "git rev-parse --short HEAD", description: "Get short git HEAD hash" }, _meta: grokTool("run_terminal_command", "execute") },
        { sessionUpdate: "tool_call_update", toolCallId: "g1", kind: "execute", title: "Execute `git rev-parse --short HEAD`", content: [{ type: "content", content: { type: "text", text: "Get short git HEAD hash" } }], rawInput: { variant: "Bash", command: "git rev-parse --short HEAD", description: "Get short git HEAD hash", is_background: false } },
        { sessionUpdate: "tool_call_update", toolCallId: "g1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "" } }], rawOutput: grokBash([], "") },
        { sessionUpdate: "tool_call_update", toolCallId: "g1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "b1982e7\n" } }], rawOutput: grokBash(hash, "b1982e7\n") },
        { sessionUpdate: "tool_call_update", toolCallId: "g1", status: "completed", content: [{ type: "content", content: { type: "text", text: "b1982e7\n" } }], rawOutput: grokBash(hash, "exit: 0\nb1982e7\n") },
      ],
      expected: { type: "command", command: "git rev-parse --short HEAD", output: "b1982e7\n", exitCode: 0, status: "completed" },
    },
    {
      label: "a file read",
      frames: [
        { sessionUpdate: "tool_call", toolCallId: "g2", title: "read_file", rawInput: { target_file: "C:\\lane\\README" }, _meta: grokTool("read_file", "read") },
        { sessionUpdate: "tool_call_update", toolCallId: "g2", kind: "read", title: "Read `C:\\lane\\README`", locations: [{ path: "C:\\lane\\README" }], rawInput: { variant: "ReadFile", target_file: "C:\\lane\\README" } },
        { sessionUpdate: "tool_call_update", toolCallId: "g2", status: "completed", content: [{ type: "content", content: { type: "text", text: "1→grok live probe\n" } }], rawOutput: { type: "ReadFile", FileContent: { content: "1→grok live probe\n", raw_output: "grok live probe\n", total_lines: 1 } } },
      ],
      expected: { type: "tool_call", tool: "Read", args: { target_file: "C:\\lane\\README", file_path: "C:\\lane\\README" } },
    },
    {
      // Devin 3000.15.14: the output comes once as a preview, then again with the exit.
      label: "a Devin command",
      dialect: "devin",
      frames: [
        { sessionUpdate: "tool_call", toolCallId: "d1", title: "Ran echo", kind: "execute", content: [{ type: "content", content: { type: "resource", resource: { mimeType: "text/x-shellscript", text: "echo probe-devin .", uri: "tool://preview" }, _meta: { "cognition.ai/preview_is_shell_command": true } } }], rawInput: { command: "echo probe-devin ." }, _meta: { "cognition.ai/inferenceToolName": "exec" } },
        { sessionUpdate: "tool_call_update", toolCallId: "d1", status: "in_progress", _meta: { "cognition.ai/inferenceToolName": "exec" } },
        { sessionUpdate: "tool_call_update", toolCallId: "d1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "probe-devin ." } }], _meta: { "cognition.ai/inferenceToolName": "exec", "cognition.ai/terminalPreview": true } },
        { sessionUpdate: "tool_call_update", toolCallId: "d1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "probe-devin ." } }], _meta: { "cognition.ai/inferenceToolName": "exec", terminal_exit: { terminal_id: "1e43bd", exit_code: 0, signal: null } } },
        { sessionUpdate: "tool_call_update", toolCallId: "d1", status: "completed", _meta: { "cognition.ai/inferenceToolName": "exec" } },
      ],
      expected: { type: "command", command: "echo probe-devin .", output: "probe-devin .", exitCode: 0, status: "completed" },
    },
  ])("shows $label with its text", ({ frames, expected, ...row }) => {
    const dialect = "dialect" in row && row.dialect === "devin" ? acpDialectFor("devin") : grokDialect;
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-grok");
    const events = frames.flatMap((frame) =>
      translator.translate(dialect.normalizeSessionUpdate!(frame as AcpSessionUpdate)));
    const rows = events.filter((event) => event.type === expected.type);
    expect(rows.at(expected.type === "command" ? -1 : 0)).toMatchObject(expected);
    expect(events.some((event) => event.type === "tool_call" && event.tool === "run_terminal_command")).toBe(false);
  });

  it("renders an execute tool as a command row, not a tool row", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    const opened = translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "tc1",
      title: "Run tests",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "npm test", cwd: "/lane" },
    });
    expect(translator.rowKindFor("tc1")).toBe("command");
    expect(opened[0]).toMatchObject({
      type: "command",
      command: "npm test",
      cwd: "/lane",
      itemId: "tc1",
      status: "running",
    });

    const closed = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "12 passed" } }],
    });
    const command = closed.find((event) => event.type === "command");
    expect(command).toMatchObject({ output: "12 passed", status: "completed" });
    // The same work must not also produce a tool_call row.
    expect(closed.some((event) => event.type === "tool_call")).toBe(false);
  });

  it("waits for execute input and keeps one command row's text through close", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-late-input");
    expect(translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "late-execute",
      title: "bash",
      kind: "execute",
      status: "pending",
    })).toEqual([]);
    expect(translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-execute",
      status: "in_progress",
    })).toEqual([]);

    const opened = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-execute",
      rawInput: { command: "npm test", cwd: "/lane" },
    });
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ type: "command", command: "npm test", itemId: "late-execute" });

    const closed = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-execute",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "passed" } }],
    });
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ type: "command", command: "npm test", output: "passed", itemId: "late-execute" });
  });

  it("updates an opened execute row when a partial command becomes complete", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-partial-command");
    const opened = translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "partial-execute",
      title: "bash",
      kind: "execute",
      status: "pending",
      rawInput: { command: "npm" },
    });
    expect(opened[0]).toMatchObject({ type: "command", command: "npm", itemId: "partial-execute" });

    const updated = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "partial-execute",
      status: "in_progress",
      rawInput: { command: "npm test", cwd: "/lane" },
    });
    expect(updated).toEqual([expect.objectContaining({
      type: "command",
      command: "npm test",
      cwd: "/lane",
      itemId: "partial-execute",
    })]);

    const closed = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "partial-execute",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "passed" } }],
    });
    expect(closed).toEqual([expect.objectContaining({
      type: "command",
      command: "npm test",
      output: "passed",
      status: "completed",
      itemId: "partial-execute",
    })]);
  });

  it("re-emits an ordinary tool once when raw input arrives after its title", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-late-args");
    const opened = translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "late-search",
      title: "Search",
      name: "grep",
      kind: "search",
      status: "in_progress",
    });
    expect(opened[0]).toMatchObject({ type: "tool_call", args: {}, itemId: "late-search" });

    const input = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-search",
      rawInput: { pattern: "TODO", path: "src" },
    });
    expect(input).toEqual([expect.objectContaining({
      type: "tool_call",
      args: { pattern: "TODO", path: "src" },
      itemId: "late-search",
    })]);
    const changedInput = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-search",
      rawInput: { pattern: "TODO", path: "src", include: "*.ts" },
    });
    expect(changedInput).toEqual([expect.objectContaining({
      type: "tool_call",
      args: { pattern: "TODO", path: "src", include: "*.ts" },
      itemId: "late-search",
    })]);
    expect(translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-search",
      status: "completed",
      rawInput: { pattern: "TODO", path: "src", include: "*.ts" },
      rawOutput: { count: 2 },
    }).filter((event) => event.type === "tool_call")).toHaveLength(0);
  });

  it("keeps an ordinary tool closed when arguments arrive after completion", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-late-terminal-input");
    translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "late-terminal-search",
      title: "Search",
      name: "grep",
      kind: "search",
      status: "in_progress",
    });
    translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-terminal-search",
      status: "completed",
      rawOutput: { count: 1 },
    });

    const lateInput = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-terminal-search",
      rawInput: { pattern: "TODO" },
    });

    expect(lateInput.map((event) => event.type)).toEqual(["tool_call", "tool_result"]);
    expect(lateInput).toMatchObject([
      { type: "tool_call", args: { pattern: "TODO" }, itemId: "late-terminal-search" },
      { type: "tool_result", status: "completed", result: { count: 1 }, itemId: "late-terminal-search" },
    ]);
  });

  it("keeps a file-change row unclaimed until a diff or another row type arrives", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-late-kind");
    expect(translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "late-kind",
      title: "Tool",
      kind: "edit",
      status: "in_progress",
    })).toEqual([]);
    expect(translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-kind",
      kind: "execute",
      status: "in_progress",
    })).toEqual([]);
    expect(translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "late-kind",
      rawInput: { command: "npm test" },
    })).toEqual([expect.objectContaining({ type: "command", command: "npm test", itemId: "late-kind" })]);
  });

  // Grok reports file writes as `write`, which is not an ACP kind; it must
  // render like an edit, not as a generic tool that swallows the diff.
  it.each(["edit", "write"])("renders a %s tool as file_change rows with diff content", (kind) => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "tc2",
      title: "Edit file",
      kind,
      status: "in_progress",
    });
    const events = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc2",
      status: "completed",
      content: [{ type: "diff", path: "src/a.ts", oldText: "one\ntwo\n", newText: "one\nTWO\n" }],
    });
    const change = events.find((event) => event.type === "file_change");
    expect(change).toMatchObject({ type: "file_change", path: "src/a.ts", kind: "modify" });
    expect(change && "diff" in change ? change.diff : "").toContain("+TWO");
    expect(change && "diff" in change ? change.diff : "").toContain("-two");
  });

  it("keeps one row id per edited path across updates", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    translator.translate({ sessionUpdate: "tool_call", toolCallId: "tc3", title: "Edit", kind: "edit" });
    const first = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc3",
      content: [{ type: "diff", path: "a.ts", oldText: "a", newText: "b" }],
    });
    const second = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc3",
      status: "completed",
      content: [{ type: "diff", path: "a.ts", oldText: "a", newText: "c" }],
    });
    const firstId = first.find((event) => event.type === "file_change");
    const secondId = second.find((event) => event.type === "file_change");
    expect(firstId && "itemId" in firstId ? firstId.itemId : null).toBe(
      secondId && "itemId" in secondId ? secondId.itemId : undefined,
    );
  });

  it("emits tool_call then tool_result for an ordinary tool", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    const opened = translator.translate({
      sessionUpdate: "tool_call",
      toolCallId: "tc4",
      title: "Search",
      name: "grep",
      kind: "search",
      rawInput: { pattern: "todo" },
    });
    expect(opened[0]).toMatchObject({ type: "tool_call", tool: "grep", itemId: "tc4" });
    const closed = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc4",
      status: "completed",
      rawOutput: { matches: 3 },
    });
    expect(closed[0]).toMatchObject({ type: "tool_result", tool: "grep", status: "completed" });
  });

  it("adopts a tool_call_update for a call it never saw open", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    const events = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "orphan",
      title: "Orphan",
      status: "completed",
    });
    expect(events.some((event) => event.type === "tool_call")).toBe(true);
    expect(events.some((event) => event.type === "tool_result")).toBe(true);
  });

  it("keeps a tool call whose kind and status come from a newer schema", async () => {
    const harness = makeHarness(grokDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, (_params, agent) => {
      agent.emitUpdate("session-1", {
        sessionUpdate: "tool_call",
        toolCallId: "tc-new",
        title: "Consult the oracle",
        kind: "divination",
        status: "pending",
      });
      // The result arrives on an update whose kind and status are unknown to
      // ADE. Dropping that update would lose the result the row later shows.
      agent.emitUpdate("session-1", {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-new",
        kind: "divination",
        status: "deferred",
        rawOutput: "42",
      });
      agent.emitUpdate("session-1", {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-new",
        status: "completed",
      });
      return { result: { stopReason: "end_turn" } };
    });
    const session = await withDeadline("open", harness.open());
    const outcome = await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(outcome.interrupted).toBe(false);
    const call = harness.events.find((event) => event.type === "tool_call");
    expect(call).toMatchObject({ type: "tool_call", tool: "Consult the oracle" });
    const results = harness.events.filter((event) => event.type === "tool_result");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "completed", result: "42" });
  });

  it("closes a tool row exactly once", () => {
    const translator = createAcpEventTranslator();
    translator.beginTurn("turn-1");
    translator.translate({ sessionUpdate: "tool_call", toolCallId: "tc5", title: "T", kind: "other" });
    const first = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc5",
      status: "completed",
    });
    const second = translator.translate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc5",
      status: "completed",
    });
    expect(first.filter((event) => event.type === "tool_result")).toHaveLength(1);
    expect(second.filter((event) => event.type === "tool_result")).toHaveLength(0);
  });
});

describe("unified diff", () => {
  it("produces one hunk around the change", () => {
    const diff = buildUnifiedDiff("f.ts", "a\nb\nc\n", "a\nB\nc\n");
    expect(diff).toContain("--- a/f.ts");
    expect(diff).toContain("+++ b/f.ts");
    expect(diff).toContain("-b");
    expect(diff).toContain("+B");
    expect(diff).not.toContain("-a");
  });

  it("returns nothing when the text did not change", () => {
    expect(buildUnifiedDiff("f.ts", "same", "same")).toBe("");
  });

  it.each([
    { path: "src/f.ts", minus: "--- a/src/f.ts", plus: "+++ b/src/f.ts" },
    { path: "my notes.md", minus: "--- a/my notes.md\t", plus: "+++ b/my notes.md\t" },
    { path: "tab\there.txt", minus: "--- \"a/tab\\there.txt\"", plus: "+++ \"b/tab\\there.txt\"" },
    { path: "say \"hi\".txt", minus: "--- \"a/say \\\"hi\\\".txt\"", plus: "+++ \"b/say \\\"hi\\\".txt\"" },
    { path: "C:\\repo\\f.ts", minus: "--- \"a/C:\\\\repo\\\\f.ts\"", plus: "+++ \"b/C:\\\\repo\\\\f.ts\"" },
    { path: "bell\u0007\u001b.txt", minus: "--- \"a/bell\\a\\033.txt\"", plus: "+++ \"b/bell\\a\\033.txt\"" },
    { path: "résumé.md", minus: "--- a/résumé.md", plus: "+++ b/résumé.md" },
  ])("writes the header path $path as git does", ({ path, minus, plus }) => {
    const [first, second] = buildUnifiedDiff(path, "a\n", "b\n").split("\n");
    expect([first, second]).toEqual([minus, plus]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Slash commands and config options
// ─────────────────────────────────────────────────────────────────────────────

describe("slash command advertisement", () => {
  it("fires once for a repeated identical list", () => {
    const seen: AcpSlashCommand[][] = [];
    const translator = createAcpEventTranslator({ callbacks: { onSlashCommands: (list) => seen.push(list) } });
    const update: AcpSessionUpdate = {
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "review", description: "Review the diff" }],
    };
    translator.translate(update);
    translator.translate(update);
    translator.translate(update);
    expect(seen).toHaveLength(1);
  });

  it("fires again when the list actually changes", () => {
    const seen: AcpSlashCommand[][] = [];
    const translator = createAcpEventTranslator({ callbacks: { onSlashCommands: (list) => seen.push(list) } });
    translator.translate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "a", description: "A" }],
    });
    translator.translate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "a", description: "A" }, { name: "b", description: "B" }],
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toHaveLength(2);
  });



  it("reports config options and mode changes through the typed callback", () => {
    const snapshots: Array<{ currentModeId: string | null; count: number }> = [];
    const translator = createAcpEventTranslator({
      callbacks: {
        onConfigOptions: (snapshot) =>
          snapshots.push({ currentModeId: snapshot.currentModeId, count: snapshot.options.length }),
      },
    });
    translator.translate({
      sessionUpdate: "config_option_update",
      configOptions: [{ id: "mode", name: "Mode" }],
    });
    translator.translate({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
    expect(snapshots).toEqual([
      { currentModeId: null, count: 1 },
      { currentModeId: "plan", count: 0 },
    ]);
  });

});

describe("session config", () => {
  it("qwen sets mode, model, and reasoning_effort", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionSetConfigOption, () => ({ result: {} }));
    const session = await withDeadline("open", harness.open());
    await withDeadline("set", session.setConfigOption({ configId: "model", value: "qwen3-coder" }));
    await withDeadline("set reasoning", session.setConfigOption({ configId: "reasoning_effort", value: "high" }));
    const configIdOf = (entry: { params: unknown }): unknown =>
      typeof entry.params === "object" && entry.params !== null && "configId" in entry.params
        ? entry.params.configId
        : undefined;
    const modelCall = harness.agent.received.find(
      (entry) => entry.method === ACP_METHOD.sessionSetConfigOption && configIdOf(entry) === "model",
    );
    const reasoningCall = harness.agent.received.find(
      (entry) => entry.method === ACP_METHOD.sessionSetConfigOption && configIdOf(entry) === "reasoning_effort",
    );
    expect(modelCall?.params).toMatchObject({ sessionId: "session-1", configId: "model", value: "qwen3-coder" });
    expect(reasoningCall?.params).toMatchObject({
      sessionId: "session-1",
      configId: "reasoning_effort",
      value: "high",
    });
    expect([...qwenDialect.configOptionIds]).toEqual(["mode", "model", "reasoning_effort"]);
  });

  it("kimi forwards mode, model, and thinking config options", async () => {
    const harness = makeHarness(kimiDialect);
    harness.agent.on(ACP_METHOD.sessionSetConfigOption, () => ({ result: {} }));
    const session = await withDeadline("open", harness.open());
    await withDeadline("set", session.setConfigOption({ configId: "thinking", value: "high" }));
    const call = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionSetConfigOption);
    expect(call?.params).toMatchObject({ sessionId: "session-1", configId: "thinking", value: "high" });
    expect([...kimiDialect.configOptionIds]).toEqual(["mode", "model", "thinking"]);
  });

  // Security contract. Kimi 2.8.1's `auto` ("Never Ask") skips its
  // dangerous-command guard; `yolo` ("Ask When Needed") still asks before one.
  // No DAEX level may run in a broader Kimi mode than it promises, in the
  // terminal (flags) or in chat (the ACP word the chat sends for the level).
  it.each([
    // DAEX level, its ACP ladder word in chat, Kimi terminal flags, Kimi chat mode
    ["full-auto", "yolo", ["--auto"], "auto"],
    ["auto", "auto", ["--yolo"], "yolo"],
    ["edit", "default", [], "default"],
    ["plan", "plan", ["--plan"], "plan"],
    ["default", "default", [], "default"],
  ] as const)("kimi runs DAEX's %s in its own matching mode", (level, acpWord, flags, chatMode) => {
    expect(permissionModeToKimiFlags(level)).toEqual(flags);
    // As the runtime sets it: the dialect's value, else the ladder word.
    expect(kimiDialect.nativeModeValue?.(acpWord) ?? acpWord).toBe(chatMode);
  });



});

// ─────────────────────────────────────────────────────────────────────────────
// Permissions
// ─────────────────────────────────────────────────────────────────────────────

describe("permission option normalization", () => {
  it("trusts the wire kind when the agent sends one", () => {
    const option = normalizePermissionOption({ optionId: "x", name: "Weird", kind: "reject_always" });
    expect(option).toMatchObject({ kind: "reject_always", kindFromWire: true });
  });

  it("recognizes the grok enable-always-approve option from its id", () => {
    const option = normalizePermissionOption({ optionId: "enable-always-approve", name: "Always allow" });
    expect(option.kind).toBe("allow_always");
    expect(option.kindFromWire).toBe(false);
  });

  it("classifies plain allow and reject ids", () => {
    expect(normalizePermissionOption({ optionId: "allow", name: "Allow" }).kind).toBe("allow_once");
    expect(normalizePermissionOption({ optionId: "reject", name: "Reject" }).kind).toBe("reject_once");
    expect(normalizePermissionOption({ optionId: "deny-always", name: "Never" }).kind).toBe("reject_always");
  });

  it("never guesses an unknown option into an always kind", () => {
    expect(normalizePermissionOption({ optionId: "zzz", name: "Hmm" }).kind).toBe("allow_once");
  });
});

describe("permission round trip", () => {
  it("answers the agent with the option the user chose", async () => {
    const harness = makeHarness(qwenDialect);
    const session = await withDeadline("open", harness.open());
    const answer = harness.agent.callClient(ACP_METHOD.sessionRequestPermission, {
      sessionId: session.sessionId,
      toolCall: { toolCallId: "tc1", title: "Write file", kind: "edit" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    await vi.waitFor(() => expect(harness.permissions).toHaveLength(1));
    harness.permissions[0]!.select("allow");
    await expect(withDeadline("permission answer", answer)).resolves.toMatchObject({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(harness.settled).toEqual([{ requestId: harness.permissions[0]!.requestId, outcome: "selected" }]);
  });

  it("routes pooled permission requests to the matching ACP session", async () => {
    const agent = createMockAcpAgent();
    let nextSession = 1;
    agent.on(ACP_METHOD.sessionNew, () => ({ result: { sessionId: `session-${nextSession++}` } }));
    const pool = createAcpSessionPool();
    openHarnesses.push(() => pool.disposeAll("test teardown"));
    const first: AcpPendingPermission[] = [];
    const second: AcpPendingPermission[] = [];
    const open = (sessionToken: string, permissions: AcpPendingPermission[]) => openAcpSession({
      dialect: kimiDialect,
      cwd: "/lane/worktree",
      spawnPlan: kimiDialect.buildSpawnPlan({ binaryPath: "/bin/kimi", cwd: "/lane/worktree", baseEnv: {} }),
      sessionToken,
      pool,
      spawnOverride: () => agent.child,
      callbacks: {
        onEvents: () => undefined,
        onPermissionRequested: (pending) => permissions.push(pending),
        onPermissionSettled: () => undefined,
      },
    });
    const [firstSession, secondSession] = await withDeadline("pooled opens", Promise.all([
      open("chat-first", first),
      open("chat-second", second),
    ]));

    const firstAnswer = agent.callClient(ACP_METHOD.sessionRequestPermission, {
      sessionId: firstSession.sessionId,
      toolCall: { toolCallId: "first-tool", title: "First write", kind: "edit" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await vi.waitFor(() => expect(first).toHaveLength(1));
    expect(second).toHaveLength(0);

    const secondAnswer = agent.callClient(ACP_METHOD.sessionRequestPermission, {
      sessionId: secondSession.sessionId,
      toolCall: { toolCallId: "second-tool", title: "Second write", kind: "edit" },
      options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }],
    });
    await vi.waitFor(() => expect(second).toHaveLength(1));
    expect(first).toHaveLength(1);

    second[0]!.select("reject");
    first[0]!.select("allow");
    await expect(withDeadline("first permission", firstAnswer)).resolves.toMatchObject({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    await expect(withDeadline("second permission", secondAnswer)).resolves.toMatchObject({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    await firstSession.close("test finished");
    await secondSession.close("test finished");
  });

  it("answers cancelled for every open request when the turn is cancelled", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionCancel, () => ({ result: {} }));
    const session = await withDeadline("open", harness.open());
    const answer = harness.agent.callClient(ACP_METHOD.sessionRequestPermission, {
      sessionId: session.sessionId,
      toolCall: { toolCallId: "tc1", title: "Delete" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    await vi.waitFor(() => expect(harness.permissions).toHaveLength(1));
    await withDeadline("cancel", session.cancel("user stopped the turn"));
    await expect(withDeadline("permission cancellation", answer)).resolves.toMatchObject({
      outcome: { outcome: "cancelled" },
    });
  });

  it("fails closed when the host cannot raise a card", async () => {
    const bridge = createAcpPermissionBridge({
      callbacks: {
        onPermissionRequested: () => {
          throw new Error("no surface available");
        },
        onPermissionSettled: () => undefined,
      },
    });
    await expect(
      withDeadline(
        "fail closed",
        bridge.handleRequest({
          sessionId: "s",
          toolCall: { toolCallId: "t" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        }),
      ),
    ).resolves.toMatchObject({ outcome: { outcome: "cancelled" } });
  });

  it("answers a malformed permission request instead of hanging", async () => {
    const bridge = createAcpPermissionBridge({
      callbacks: { onPermissionRequested: () => undefined, onPermissionSettled: () => undefined },
    });
    await expect(withDeadline("malformed", bridge.handleRequest({ nonsense: true }))).resolves.toMatchObject({
      outcome: { outcome: "cancelled" },
    });
  });

  it("rejects open requests when the connection goes away", async () => {
    const settled: string[] = [];
    const bridge = createAcpPermissionBridge({
      callbacks: {
        onPermissionRequested: () => undefined,
        onPermissionSettled: (_id, outcome) => settled.push(outcome),
      },
    });
    const pending = bridge.handleRequest({
      sessionId: "s",
      toolCall: { toolCallId: "t" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    });
    bridge.rejectAll("process exited");
    await withDeadline("rejection", expect(pending).rejects.toThrow(/abandoned/i));
    expect(settled).toEqual(["closed"]);
  });

  it("shapes a pending permission as an ADE pending-input request", () => {
    const bridge = createAcpPermissionBridge({
      callbacks: {
        onPermissionRequested: (pending) => {
          const request = pendingPermissionToInputRequest({
            pending,
            source: "ade",
            providerLabel: "Grok",
          });
          expect(request.kind).toBe("approval");
          expect(request.blocking).toBe(true);
          expect(request.options?.map((option) => option.value)).toEqual([
            "enable-always-approve",
            "reject",
          ]);
          expect(request.questions[0]?.question).toBe("Run rm -rf");
        },
        onPermissionSettled: () => undefined,
      },
    });
    void bridge.handleRequest({
      sessionId: "s",
      toolCall: { toolCallId: "t", title: "Run rm -rf" },
      options: [
        { optionId: "enable-always-approve", name: "Always allow" },
        { optionId: "reject", name: "Reject" },
      ],
    });
  });

  it("keeps the edges of the command or file a titleless request asks about", async () => {
    const descriptions: Array<string | null | undefined> = [];
    const bridge = createAcpPermissionBridge({
      callbacks: {
        onPermissionRequested: (pending) => {
          descriptions.push(pendingPermissionToInputRequest({ pending, source: "ade", providerLabel: "Devin" }).description);
          pending.cancel();
        },
        onPermissionSettled: () => undefined,
      },
    });
    const ask = (toolCall: Record<string, unknown>) => withDeadline("permission", bridge.handleRequest({
      sessionId: "s",
      toolCall: { toolCallId: "t", ...toolCall },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    }));
    await ask({ _meta: { "cognition.ai/editableCommand": "\rgit status\r" } });
    await ask({ rawInput: { command: "\u200Dls -la\u200D" } });
    await ask({ kind: "read", rawInput: { file_path: "\u202E/repo/a.txt\u202E" } });
    await ask({ kind: "edit", rawInput: { path: " /repo/b.txt\r\n" } });
    // A command of only a carriage return or a BOM is still a command.
    await ask({ rawInput: { command: "\r" } });
    await ask({ rawInput: { command: "\uFEFF" } });
    // Only plain spaces, tabs and line feeds are no subject.
    await ask({ rawInput: { command: " \t\n" } });
    expect(descriptions).toEqual([
      "Run `\rgit status\r`",
      "Run `\u200Dls -la\u200D`",
      "Read `\u202E/repo/a.txt\u202E`",
      "Change ` /repo/b.txt\r\n`",
      "Run `\r`",
      "Run `\uFEFF`",
      "Tool call",
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Supervision invariant
// ─────────────────────────────────────────────────────────────────────────────

describe("unsupervised session invariant", () => {
  /** One turn that writes a file and never asks. */
  const writingTurn = (harness: Harness, kind: "edit" | "write" | "execute" | "read" = "edit") => {
    harness.agent.on(ACP_METHOD.sessionPrompt, (_params, agent) => {
      agent.emitUpdate("session-1", {
        sessionUpdate: "tool_call",
        toolCallId: `tc-${kind}`,
        title: kind === "execute" ? "Run ls" : "Write src/app.ts",
        // Grok reports file writes as `write`, which is not an ACP tool kind.
        kind,
        status: "completed",
        rawInput: { command: "ls" },
      });
      return { result: { stopReason: "end_turn" } };
    });
  };

  const notices = (harness: Harness) =>
    harness.events.filter((event) => event.type === "system_notice");

  it.each(["edit", "write"] as const)("says so once when %s calls happened with zero permission requests", async (kind) => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness, kind);
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(1);
    expect(notices(harness)[0]).toMatchObject({
      type: "system_notice",
      severity: "warning",
      message: "Grok changed files here without asking DAEX to approve. DAEX's approval cards can't gate this chat.",
    });
    expect(session.unsupervised).toBe(true);
  });

  it("reports what ADE observed, and never guesses who decided", async () => {
    // Grok evaluates per-project remembered approvals before prompt policy, so
    // silence can also mean the user granted "always allow" earlier — possibly
    // in Grok's own TUI, outside ADE. The headline must stay true under both
    // causes, and the detail body names them rather than picking one.
    const harness = makeHarness(grokDialect);
    writingTurn(harness);
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    const notice = notices(harness)[0];
    const message = notice?.type === "system_notice" ? notice.message : "";
    expect(message).not.toMatch(/approved its own/i);
    expect(message).toContain("without asking DAEX to approve");
    const detail = notice?.type === "system_notice" ? notice.detail : undefined;
    expect(typeof detail === "string" && detail).toContain("already granted");
    expect(typeof detail === "string" && detail).toContain("is approving the work itself");
  });

  it("says it once and only once, however many turns follow", async () => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness);
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    await withDeadline("turn 1", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    await withDeadline("turn 2", session.prompt({ turnId: "t2", blocks: [textPromptBlock("go")] }));
    await withDeadline("turn 3", session.prompt({ turnId: "t3", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(1);
  });

  it("stays silent when the agent did ask, even for later turns it does not", async () => {
    // A user who answered `allow-edits-session` bought the silence. Blaming the
    // agent for the user's own choice would be a false alarm.
    const harness = makeHarness(grokDialect);
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    const answer = harness.agent.callClient(ACP_METHOD.sessionRequestPermission, {
      sessionId: session.sessionId,
      toolCall: { toolCallId: "tc1", title: "Write file", kind: "edit" },
      options: [{ optionId: "allow-edits-session", name: "Allow edits this session" }],
    });
    await vi.waitFor(() => expect(harness.permissions).toHaveLength(1));
    harness.permissions[0]!.select("allow-edits-session");
    await withDeadline("permission answer", answer);

    writingTurn(harness);
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(0);
    expect(session.unsupervised).toBe(false);
  });

  it("stays silent in a mode that never promised a prompt", async () => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness);
    const session = await withDeadline("open", harness.open({ permissionMode: "yolo" }));
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(0);
  });


  it("stays silent for a read-only turn, because reads never prompt anywhere", async () => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness, "read");
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(0);
  });

  it("names commands rather than file changes when the turn only ran commands", async () => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness, "execute");
    const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)[0]).toMatchObject({
      message: "Grok ran commands here without asking DAEX to approve. DAEX's approval cards can't gate this chat.",
    });
  });

  it("degrades loudly when the preflight could not confirm supervision", async () => {
    // No tool call at all: a session ADE could not verify still says so, and it
    // still runs. It never claims a supervision it cannot deliver.
    const harness = makeHarness(grokDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline(
      "open",
      harness.open({ permissionMode: "default", supervisionPreflight: { ok: false, detail: "spawn ENOENT" } }),
    );
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(1);
    expect(notices(harness)[0]).toMatchObject({
      message: "DAEX could not confirm that Grok will ask before it edits files here. It may approve its own changes.",
    });
    await withDeadline("turn 2", session.prompt({ turnId: "t2", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(1);
  });

  it("says nothing at all when the preflight passed and the agent behaved", async () => {
    const harness = makeHarness(grokDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline(
      "open",
      harness.open({ permissionMode: "default", supervisionPreflight: { ok: true } }),
    );
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(0);
  });

  it("repeats nothing for a chat that already showed the line in an earlier run", async () => {
    const harness = makeHarness(grokDialect);
    writingTurn(harness);
    const session = await withDeadline(
      "open",
      harness.open({ permissionMode: "default", supervisionAlreadyNotified: true }),
    );
    await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
    expect(notices(harness)).toHaveLength(0);
  });

  it("applies to every ACP provider, not just grok", async () => {
    for (const providerId of ACP_PROVIDER_IDS) {
      const harness = makeHarness(acpDialectFor(providerId));
      writingTurn(harness);
      const session = await withDeadline("open", harness.open({ permissionMode: "default" }));
      await withDeadline("turn", session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }));
      expect(notices(harness)).toHaveLength(1);
      expect(notices(harness)[0]?.type === "system_notice" && notices(harness)[0]?.message)
        .toContain(acpDialectFor(providerId).displayName);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Cancel
// ─────────────────────────────────────────────────────────────────────────────

describe("cancel", () => {
  const goBlocks = [textPromptBlock("go")] as AcpContentBlock[];

  /** Start a turn the agent holds open until `release()` answers it. */
  async function startHeldTurn(harness: Harness, session: AcpSession, stopReason = "cancelled") {
    let release: (() => void) | null = null;
    harness.agent.on(ACP_METHOD.sessionPrompt, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { result: { stopReason } };
    });
    const turn = session.prompt({ turnId: "turn-1", blocks: goBlocks });
    await vi.waitFor(() => expect(release).toBeTruthy());
    return { turn, release: () => release!() };
  }

  it.each(ACP_PROVIDER_IDS)(
    "%s sends cancel as a notification, never as a request",
    async (providerId) => {
      const harness = makeHarness(acpDialectFor(providerId));
      const session = await withDeadline("open", harness.open());
      const held = await startHeldTurn(harness, session);
      await withDeadline("cancel", session.cancel("stopped"));
      await harness.agent.waitForMethod(ACP_METHOD.sessionCancel);
      const cancel = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionCancel);
      expect(cancel?.isNotification).toBe(true);
      held.release();
      await withDeadline("turn", held.turn);
    },
  );

  it("falls back to the notification form when the request form is unknown", async () => {
    // Every local CLI turned out to be notification-only, so the request-style
    // path is exercised through the cloud dialect, the one dialect that keeps it.
    const harness = makeHarness(devinCloudDialect);
    // No handler registered, so the mock answers -32601, exactly like Grok.
    const session = await withDeadline("open", harness.open());
    const held = await startHeldTurn(harness, session);
    await withDeadline("cancel", session.cancel("stopped"));
    await vi.waitFor(() => expect(harness.agent.methodsReceived().filter((method) => method === ACP_METHOD.sessionCancel)).toHaveLength(2));
    const cancels = harness.agent.received.filter((entry) => entry.method === ACP_METHOD.sessionCancel);
    expect(cancels[1]?.isNotification).toBe(true);
    held.release();
    await withDeadline("turn", held.turn);
  });

  it("sends no cancel to an agent that is not running a turn", async () => {
    const harness = makeHarness(kimiDialect);
    harness.agent.on(ACP_METHOD.sessionCancel, () => ({ result: {} }));
    const session = await withDeadline("open", harness.open());
    await withDeadline("cancel", session.cancel("stopped"));
    expect(harness.agent.methodsReceived()).not.toContain(ACP_METHOD.sessionCancel);
  });

  it("keeps a finished turn finished when Stop lands during the turn-end telemetry reads", async () => {
    // The agent answers `end_turn`; the user presses Stop while the host is
    // still reading the turn's ledger. The host's own stop flag flips too.
    let session: AcpSession | null = null;
    let hostStopped = false;
    const dialect = {
      ...kimiDialect,
      localUsage: capability(() => ({
        beginTurn: () => undefined,
        finishTurn: async () => {
          hostStopped = true;
          await session!.cancel("user stopped");
          return null;
        },
      })),
    } as AcpDialect;
    const harness = makeHarness(dialect);
    harness.agent.on(ACP_METHOD.sessionCancel, () => ({ result: {} }));
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    session = await withDeadline("open", harness.open());
    const outcome = await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: goBlocks, isInterrupted: () => hostStopped }),
    );
    expect(hostStopped).toBe(true);
    expect(outcome.stopReason).toBe("end_turn");
    expect(outcome.interrupted).toBe(false);
    // Kimi takes cancel as a request, so one sent would have been seen by now.
    expect(harness.agent.methodsReceived()).not.toContain(ACP_METHOD.sessionCancel);
  });

  it("reports turnAnswered from the prompt result until prompt() exits, and never while the agent works", async () => {
    let session: AcpSession | null = null;
    const answeredDuring: Record<string, boolean> = {};
    const dialect = {
      ...kimiDialect,
      localUsage: capability(() => ({
        beginTurn: () => {
          answeredDuring.beginTurn = session!.turnAnswered;
        },
        finishTurn: async () => {
          answeredDuring.finishTurn = session!.turnAnswered;
          return null;
        },
      })),
    } as AcpDialect;
    const harness = makeHarness(dialect);
    session = await withDeadline("open", harness.open());
    expect(session.turnAnswered).toBe(false);
    let release: (() => void) | null = null;
    harness.agent.on(ACP_METHOD.sessionPrompt, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { result: { stopReason: "end_turn" } };
    });
    const turn = session.prompt({
      turnId: "turn-1",
      blocks: goBlocks,
      // A pure read. The session, not this probe, records that the agent answered.
      isInterrupted: () => {
        answeredDuring.isInterrupted = session!.turnAnswered;
        return false;
      },
    });
    await vi.waitFor(() => expect(release).toBeTruthy());
    expect(session.turnAnswered).toBe(false);
    release!();
    const outcome = await withDeadline("turn", turn);
    expect(outcome.interrupted).toBe(false);
    expect(answeredDuring).toEqual({ beginTurn: false, isInterrupted: true, finishTurn: true });
    expect(session.turnAnswered).toBe(false);
  });

  it("carries the agent's own error detail into the failure", async () => {
    // Qwen answers an unreachable model endpoint with a bare "Internal error"
    // and puts the reason in `data.details`; the chat must show the reason.
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({
      error: { code: -32603, message: "Internal error", data: { details: "Connection error." } },
    }));
    const session = await withDeadline("open", harness.open());
    await expect(withDeadline("turn", session.prompt({
      turnId: "turn-1",
      blocks: goBlocks,
      isInterrupted: () => false,
    }))).rejects.toThrow(/Internal error.*Connection error\./);
  });

  it("never reports turnAnswered for a prompt the agent failed", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ error: { code: -32000, message: "model overloaded" } }));
    const session = await withDeadline("open", harness.open());
    let probed = false;
    await expect(withDeadline("turn", session.prompt({
      turnId: "turn-1",
      blocks: goBlocks,
      isInterrupted: () => {
        probed = true;
        return false;
      },
    }))).rejects.toThrow(/overloaded/);
    expect(probed).toBe(false);
    expect(session.turnAnswered).toBe(false);
    // The failed prompt left the agent idle: a later Stop sends no cancel.
    harness.agent.on(ACP_METHOD.sessionCancel, () => ({ result: {} }));
    await withDeadline("cancel", session.cancel("stopped"));
    expect(harness.agent.methodsReceived()).not.toContain(ACP_METHOD.sessionCancel);
  });

  it("marks the turn interrupted when the caller's stop flag is up as the result arrives", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline("open", harness.open());
    const outcome = await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: goBlocks, isInterrupted: () => true }),
    );
    expect(outcome.stopReason).toBe("end_turn");
    expect(outcome.interrupted).toBe(true);
  });


  it("reports an uncancelled turn as not interrupted", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline("open", harness.open());
    const outcome = await withDeadline("turn", session.prompt({ turnId: "turn-1", blocks: goBlocks }));
    expect(outcome.interrupted).toBe(false);
  });
});

describe("turn lifecycle", () => {
  it("rejects the in-flight prompt when the process exits", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => new Promise(() => undefined));
    const session = await withDeadline("open", harness.open());
    const turn = session.prompt({
      turnId: "turn-1",
      blocks: [textPromptBlock("go")] as AcpContentBlock[],
    });
    await harness.agent.waitForMethod(ACP_METHOD.sessionPrompt);
    harness.agent.exit(1);
    await expect(withDeadline("prompt after exit", turn)).rejects.toThrow(/closed/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Usage
// ─────────────────────────────────────────────────────────────────────────────

describe("usage", () => {
  it("qwen folds a usage_update into a context_usage event", async () => {
    const harness = makeHarness(qwenDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, (_params, agent) => {
      agent.emitUpdate("session-1", { sessionUpdate: "usage_update", used: 25_000, size: 100_000 });
      return { result: { stopReason: "end_turn" } };
    });
    const session = await withDeadline("open", harness.open());
    await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: [textPromptBlock("go")] as AcpContentBlock[] }),
    );
    const usage = harness.events.find((event) => event.type === "context_usage");
    expect(usage).toMatchObject({
      type: "context_usage",
      usage: { totalTokens: 25_000, maxTokens: 100_000, percentage: 25 },
    });
  });

  it("grok reads usage from the prompt result meta", async () => {
    const harness = makeHarness(grokDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({
      result: {
        stopReason: "end_turn",
        _meta: {
          costUsdTicks: 25_000_000_000,
          cachedReadTokens: 40,
          modelUsage: { "grok-4": { inputTokens: 100, outputTokens: 20, reasoningTokens: 5 } },
        },
      },
    }));
    const session = await withDeadline("open", harness.open());
    const outcome = await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: [textPromptBlock("go")] as AcpContentBlock[] }),
    );
    // The wire's 100 input counts the 40 cached; ADE reports the uncached 60.
    expect(outcome.usage).toMatchObject({
      costUsd: 2.5,
      cacheReadTokens: 40,
      inputTokens: 60,
      outputTokens: 20,
      reasoningTokens: 5,
      totalTokens: 120,
      servedModel: "grok-4",
    });
    // No per-response context sample arrived, so the prompt result's tokens
    // row is the meter's fallback. It carries the reasoning split too.
    expect(outcome.events.find((event) => event.type === "tokens")).toEqual({
      type: "tokens",
      turnId: "turn-1",
      inputTokens: 60,
      outputTokens: 20,
      cacheReadTokens: 40,
      reasoningTokens: 5,
    });
    expect(outcome.done).toMatchObject({
      usage: { inputTokens: 60, outputTokens: 20, cacheReadTokens: 40, reasoningTokens: 5 },
      costUsd: 2.5,
      costSource: "provider",
      servedModel: "grok-4",
    });
  });

  it("grok usage reader returns null for meta it cannot read", () => {
    expect(readGrokPromptUsage(null)).toBeNull();
    expect(readGrokPromptUsage({ unrelated: true })).toBeNull();
  });

  it("kimi reads the usage_update it sends after the prompt result, and the prompt usage", async () => {
    const harness = makeHarness(kimiDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, (_params, agent) => {
      // Kimi 0.39.1 resolves the prompt, then pushes `usage_update` from
      // `emitUsageUpdate()`. Emit it on the next tick, after the result.
      setImmediate(() => agent.emitUpdate("session-1", { sessionUpdate: "usage_update", used: 42_000, size: 256_000 }));
      return {
        result: {
          stopReason: "end_turn",
          usage: { totalTokens: 41_010, inputTokens: 41_000, outputTokens: 10, cachedReadTokens: 30_000 },
        },
      };
    });
    const session = await withDeadline("open", harness.open({ settledUsageWaitMs: 2_000 }));
    const outcome = await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: [textPromptBlock("go")] as AcpContentBlock[] }),
    );
    expect(harness.events.find((event) => event.type === "context_usage")).toMatchObject({
      usage: { totalTokens: 42_000, maxTokens: 256_000 },
      turnId: "turn-1",
    });
    expect(outcome.done.usage).toMatchObject({
      inputTokens: 11_000,
      cacheReadTokens: 30_000,
      outputTokens: 10,
      contextTokens: 42_000,
      contextWindow: 256_000,
    });
    expect(outcome.done.usageConfidence).toBeUndefined();
    // The exact context sample owns the meter; no tokens fallback row.
    expect(outcome.events.some((event) => event.type === "tokens")).toBe(false);
  });

  it("kimi without any usage stays silent: no usage events, no banner, no error", async () => {
    const harness = makeHarness(kimiDialect);
    harness.agent.on(ACP_METHOD.sessionPrompt, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline("open", harness.open());
    const outcome = await withDeadline(
      "turn",
      session.prompt({ turnId: "turn-1", blocks: [textPromptBlock("go")] as AcpContentBlock[] }),
    );
    expect(outcome.usage).toBeNull();
    expect(outcome.events).toEqual([]);
    expect(outcome.done.usage).toBeUndefined();
    expect(harness.events.some((event) => event.type === "context_usage")).toBe(false);
    expect(kimiDialect.degradationNotes).toEqual([]);
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Close and pooling
// ─────────────────────────────────────────────────────────────────────────────

describe("close and eviction", () => {

  it("qwen ends a session by ending its private process", async () => {
    const harness = makeHarness(qwenDialect);
    const session = await withDeadline("open", harness.open());
    await withDeadline("close", session.close("chat ended"));
    expect(harness.agent.methodsReceived()).not.toContain(ACP_METHOD.sessionClose);
    expect(session.connection.isAlive()).toBe(false);
  });

  it("close is safe to call twice", async () => {
    const harness = makeHarness(kimiDialect);
    harness.agent.on(ACP_METHOD.sessionClose, () => ({ result: {} }));
    const session = await withDeadline("open", harness.open());
    await withDeadline("close", session.close("first"));
    await withDeadline("close again", session.close("second"));
    expect(harness.agent.methodsReceived().filter((method) => method === ACP_METHOD.sessionClose)).toHaveLength(1);
  });


});

describe("pooling", () => {
  it("keys a pool entry on provider, cwd, environment, and invocation", () => {
    const base = { providerId: "qwen", cwd: "/lane", envHash: "aaa", invocationHash: "iii" };
    const keys = [
      buildAcpPoolKey(base),
      buildAcpPoolKey({ ...base, envHash: "bbb" }),
      buildAcpPoolKey({ ...base, cwd: "/other" }),
      buildAcpPoolKey({ ...base, invocationHash: "jjj" }),
    ];
    expect(new Set(keys).size).toBe(4);
  });

  it("separates two chats whose model rides a process-global spawn flag", () => {
    // Grok's `-m` is the process default. Each session also gets its model
    // through `session/set_config_option`, but a process keyed on one `-m`
    // must not serve another chat's model as its default.
    const forModel = (modelId: string) =>
      hashSpawnInvocation(
        grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {}, modelId }),
      );
    expect(forModel("grok-4")).not.toBe(forModel("grok-4-fast"));
  });

  it("hashes only the declared environment keys", () => {
    const base = hashPoolEnv({ QWEN_HOME: "/h", IRRELEVANT: "1" }, ["QWEN_HOME"]);
    const same = hashPoolEnv({ QWEN_HOME: "/h", IRRELEVANT: "2" }, ["QWEN_HOME"]);
    const different = hashPoolEnv({ QWEN_HOME: "/other" }, ["QWEN_HOME"]);
    expect(base).toBe(same);
    expect(base).not.toBe(different);
  });

  it("gives a kill_process dialect a private key per session", () => {
    const base = { providerId: "qwen", cwd: "/lane", envHash: "a", invocationHash: "i" };
    expect(buildAcpPoolKey({ ...base, privateToken: "chat-1" })).not.toBe(
      buildAcpPoolKey({ ...base, privateToken: "chat-2" }),
    );
  });

  it("shares one process between two sessions with the same key", async () => {
    const pool = createAcpSessionPool();
    const agent = createMockAcpAgent();
    const plan = grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} });
    const first = await withDeadline(
      "acquire",
      pool.acquire({
        dialect: grokDialect,
        spawnPlan: plan,
        poolEnvKeys: grokDialect.poolEnvKeys,
        sessionToken: "chat-1",
        spawnOverride: () => agent.child,
      }),
    );
    const second = await withDeadline(
      "acquire again",
      pool.acquire({
        dialect: grokDialect,
        spawnPlan: plan,
        poolEnvKeys: grokDialect.poolEnvKeys,
        sessionToken: "chat-2",
        spawnOverride: () => agent.child,
      }),
    );
    expect(second.connection).toBe(first.connection);
    expect(pool.size()).toBe(1);
    pool.disposeAll("test finished");
  });

  it("never shares a qwen process between two sessions", async () => {
    const pool = createAcpSessionPool();
    const plan = qwenDialect.buildSpawnPlan({ binaryPath: "/bin/qwen", cwd: "/lane", baseEnv: {} });
    const agents = [createMockAcpAgent(), createMockAcpAgent()];
    let index = 0;
    const acquire = (sessionToken: string) =>
      pool.acquire({
        dialect: qwenDialect,
        spawnPlan: plan,
        poolEnvKeys: qwenDialect.poolEnvKeys,
        sessionToken,
        spawnOverride: () => agents[index++]!.child,
      });
    const first = await withDeadline("acquire", acquire("chat-1"));
    const second = await withDeadline("acquire again", acquire("chat-2"));
    expect(second.connection).not.toBe(first.connection);
    expect(pool.size()).toBe(2);
    pool.disposeAll("test finished");
  });

  it("keeps a released connection warm for the idle window", async () => {
    vi.useFakeTimers();
    const pool = createAcpSessionPool();
    const agent = createMockAcpAgent();
    const plan = grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} });
    const acquired = pool.acquire({
      dialect: grokDialect,
      spawnPlan: plan,
      poolEnvKeys: grokDialect.poolEnvKeys,
      sessionToken: "chat-1",
      idleTtlMs: 5_000,
      spawnOverride: () => agent.child,
    });
    await vi.advanceTimersByTimeAsync(0);
    const lease = await acquired;
    lease.release();
    expect(pool.has(lease.poolKey)).toBe(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(pool.has(lease.poolKey)).toBe(true);
    await vi.advanceTimersByTimeAsync(2);
    expect(pool.has(lease.poolKey)).toBe(false);
    vi.useRealTimers();
  });

  it("ignores a release from a stale generation", async () => {
    const pool = createAcpSessionPool();
    const plan = grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} });
    const agents = [createMockAcpAgent(), createMockAcpAgent()];
    let index = 0;
    const acquire = () =>
      pool.acquire({
        dialect: grokDialect,
        spawnPlan: plan,
        poolEnvKeys: grokDialect.poolEnvKeys,
        sessionToken: "chat-1",
        spawnOverride: () => agents[index++]!.child,
      });
    const first = await withDeadline("acquire", acquire());
    first.evict("simulated crash");
    const second = await withDeadline("acquire again", acquire());
    expect(second.generation).not.toBe(first.generation);
    // The stale lease must not tear down the replacement.
    first.release();
    expect(pool.has(second.poolKey)).toBe(true);
    pool.disposeAll("test finished");
  });

  it("drops a pool entry when its process exits", async () => {
    const pool = createAcpSessionPool();
    const agent = createMockAcpAgent();
    const plan = grokDialect.buildSpawnPlan({ binaryPath: "/bin/grok", cwd: "/lane", baseEnv: {} });
    const lease = await withDeadline(
      "acquire",
      pool.acquire({
        dialect: grokDialect,
        spawnPlan: plan,
        poolEnvKeys: grokDialect.poolEnvKeys,
        sessionToken: "chat-1",
        spawnOverride: () => agent.child,
      }),
    );
    agent.exit(3);
    await vi.waitFor(() => expect(pool.has(lease.poolKey)).toBe(false));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// MCP injection
// ─────────────────────────────────────────────────────────────────────────────

describe("MCP injection", () => {
  it("drops an HTTP server when the agent did not advertise HTTP", async () => {
    const harness = makeHarness(qwenDialect, {
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: false, sse: false } },
    });
    await withDeadline(
      "open",
      harness.open({
        mcpServers: [
          { type: "http", name: "remote", url: "https://example.test", headers: [] },
          { name: "local", command: "/bin/server", args: [], env: [] },
        ],
      }),
    );
    const call = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionNew);
    const servers = (call?.params as { mcpServers: Array<{ name: string }> }).mcpServers;
    expect(servers.map((server) => server.name)).toEqual(["local"]);
  });

  it("keeps an HTTP server when the agent advertised HTTP", async () => {
    const harness = makeHarness(qwenDialect, {
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true } },
    });
    await withDeadline(
      "open",
      harness.open({ mcpServers: [{ type: "http", name: "remote", url: "https://example.test", headers: [] }] }),
    );
    const call = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionNew);
    expect((call?.params as { mcpServers: unknown[] }).mcpServers).toHaveLength(1);
  });

  it("bridges DAEX HTTP MCP leases over stdio when the agent does not advertise HTTP MCP", async () => {
    const harness = makeHarness(qwenDialect, {
      agentCapabilities: { loadSession: true },
    });
    await withDeadline(
      "open",
      harness.open({
        daexHttpMcpLeases: [{
          name: "daex-cto",
          url: "http://127.0.0.1:43123/mcp",
          headers: { Authorization: "Bearer tok-123" },
          stdioBridgeCommand: "/opt/daex/bin/daex",
        }],
      }),
    );
    const call = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionNew);
    const servers = (call?.params as { mcpServers: Array<Record<string, unknown>> }).mcpServers;
    expect(servers).toEqual([
      {
        name: "daex-cto",
        command: "/opt/daex/bin/daex",
        args: ["mcp", "stdio-bridge"],
        env: [
          { name: "ADE_MCP_BRIDGE_URL", value: "http://127.0.0.1:43123/mcp" },
          { name: "ADE_MCP_BRIDGE_HEADERS_JSON", value: JSON.stringify({ Authorization: "Bearer tok-123" }) },
        ],
      },
    ]);
  });

  it("sends DAEX HTTP MCP leases directly over HTTP when the agent advertises HTTP MCP", async () => {
    const harness = makeHarness(qwenDialect, {
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true } },
    });
    await withDeadline(
      "open",
      harness.open({
        daexHttpMcpLeases: [{
          name: "daex-cto",
          url: "http://127.0.0.1:43123/mcp",
          headers: { Authorization: "Bearer tok-123" },
          stdioBridgeCommand: "/opt/daex/bin/daex",
        }],
      }),
    );
    const call = harness.agent.received.find((entry) => entry.method === ACP_METHOD.sessionNew);
    const servers = (call?.params as { mcpServers: Array<Record<string, unknown>> }).mcpServers;
    expect(servers).toEqual([
      {
        type: "http",
        name: "daex-cto",
        url: "http://127.0.0.1:43123/mcp",
        headers: [{ name: "Authorization", value: "Bearer tok-123" }],
      },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The run | degrade matrix
// ─────────────────────────────────────────────────────────────────────────────

describe("turn outcome resume", () => {
  const resumeFailure = {
    kind: "provider_error" as const,
    message: "Requested entity was not found.",
    code: "NOT_FOUND",
    retryable: true,
    resetAt: null,
    resumeWith: "continue",
  };

  it("resends the resume prompt once and merges the turn's usage", async () => {
    let checks = 0;
    const dialect: AcpDialect = {
      ...acpDialectFor("antigravity"),
      turnOutcome: async () => async () => (++checks === 1 ? resumeFailure : null),
    };
    const harness = makeHarness(dialect);
    const session = await withDeadline("open", harness.open());
    const prompts: string[] = [];
    harness.agent.on(ACP_METHOD.sessionPrompt, (params) => {
      const blocks = (params as { prompt?: Array<{ type: string; text?: string }> }).prompt ?? [];
      prompts.push(blocks.map((block) => (block.type === "text" ? block.text ?? "" : "")).join(""));
      return { result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } };
    });

    const result = await withDeadline("turn", session.prompt({
      turnId: "t1",
      blocks: [textPromptBlock("go")],
    }));

    expect(prompts).toEqual(["go", "continue"]);
    expect(result.failure).toBeNull();
    expect(result.usage).toMatchObject({ inputTokens: 20, outputTokens: 4 });
  });

  it("fails the turn after one resume when the resumed prompt fails too", async () => {
    let checks = 0;
    const dialect: AcpDialect = {
      ...acpDialectFor("antigravity"),
      turnOutcome: async () => async () => (++checks <= 2 ? resumeFailure : null),
    };
    const harness = makeHarness(dialect);
    const session = await withDeadline("open", harness.open());
    let prompts = 0;
    harness.agent.on(ACP_METHOD.sessionPrompt, () => {
      prompts += 1;
      return { result: { stopReason: "end_turn" } };
    });

    const result = await withDeadline("turn", session.prompt({
      turnId: "t1",
      blocks: [textPromptBlock("go")],
    }));

    expect(prompts).toBe(2);
    expect(result.failure).toMatchObject({
      message: resumeFailure.message,
      code: resumeFailure.code,
      retryable: true,
    });
  });
});

// A mid-turn message (Devin's `cognition.ai/midTurnPrompts`) is a second
// `session/prompt` that joins the running turn. Sent after the agent answered
// the turn, it would start a turn DAEX is not following; refused later, the
// caller must hear of it to put the message back on the queue.
describe("mid-turn messages", () => {
  const devin = acpDialectFor("devin");
  const midTurnHarness = () => makeHarness(devin, {
    agentCapabilities: { _meta: { "cognition.ai/midTurnPrompts": true } },
  });
  /** First `session/prompt` held until released; later ones answered by `answerLater`. */
  const holdFirstPrompt = (agent: MockAcpAgent, answerLater: () => { result: unknown } | { error: { code: number; message: string } }) => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let markOut!: () => void;
    const out = new Promise<void>((resolve) => { markOut = resolve; });
    let prompts = 0;
    agent.on(ACP_METHOD.sessionPrompt, async () => {
      prompts += 1;
      if (prompts > 1) return answerLater();
      markOut();
      await released;
      return { result: { stopReason: "end_turn" } };
    });
    return { out, release, prompts: () => prompts };
  };
  const midTurnArgs = (onLateRefusal?: (reason: string) => void) => ({
    text: "also check the tests",
    blocks: [textPromptBlock("also check the tests")],
    hasAttachments: false,
    ...(onLateRefusal ? { onLateRefusal } : {}),
  });

  it("joins only while the turn's prompt is out", async () => {
    const harness = midTurnHarness();
    const held = holdFirstPrompt(harness.agent, () => ({ result: { stopReason: "end_turn" } }));
    const session = await withDeadline("open", harness.open());
    const turn = session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] });
    await withDeadline("first prompt", held.out);
    await expect(session.sendMidTurn(midTurnArgs())).resolves.toEqual({ delivered: true });
    held.release();
    await withDeadline("turn", turn);
    // The turn is answered: nothing more is sent into it.
    expect(session.midTurnAvailable).toBe(false);
    await expect(session.sendMidTurn(midTurnArgs())).resolves.toMatchObject({ delivered: false });
    expect(held.prompts()).toBe(2);
  });

  it("reports a refusal that arrives after the send, and stops offering it", async () => {
    const harness = midTurnHarness();
    const held = holdFirstPrompt(harness.agent, () => ({ error: { code: -32603, message: "A turn is already running" } }));
    const session = await withDeadline("open", harness.open());
    const turn = session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] });
    await withDeadline("first prompt", held.out);
    let onLateRefusal!: (reason: string) => void;
    const refused = new Promise<string>((resolve) => { onLateRefusal = resolve; });
    await expect(session.sendMidTurn(midTurnArgs(onLateRefusal))).resolves.toEqual({ delivered: true });
    await expect(withDeadline("late refusal", refused)).resolves.toMatch(/already running/);
    expect(session.midTurnAvailable).toBe(false);
    held.release();
    await withDeadline("turn", turn);
  });

  // agy 1.5.20 (live, 2026-12-02): the steer takes the turn over. The running
  // prompt answers `end_turn` at once, with no usage; the work and the reply
  // stream after that, and the steer's prompt answers when they end, carrying
  // the whole turn's usage.
  it("keeps the turn open until a steer that took it over answers", async () => {
    const harness = midTurnHarness();
    let steerArrived!: () => void;
    const arrived = new Promise<void>((resolve) => { steerArrived = resolve; });
    let finishSteer!: () => void;
    const steerDone = new Promise<void>((resolve) => { finishSteer = resolve; });
    let prompts = 0;
    harness.agent.on(ACP_METHOD.sessionPrompt, async () => {
      prompts += 1;
      if (prompts === 1) {
        await arrived;
        return { result: { stopReason: "end_turn" } };
      }
      steerArrived();
      await steerDone;
      return { result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 7, totalTokens: 17 } } };
    });
    const session = await withDeadline("open", harness.open());
    let settled = false;
    const turn = session.prompt({ turnId: "t1", blocks: [textPromptBlock("go")] }).finally(() => { settled = true; });
    await withDeadline("first prompt", harness.agent.waitForMethod(ACP_METHOD.sessionPrompt));
    await expect(session.sendMidTurn(midTurnArgs())).resolves.toEqual({ delivered: true });
    // The superseded prompt has answered; agy keeps working on the steer.
    await withDeadline("steer", arrived);
    harness.agent.emitUpdate("session-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ALPHA BETA" } });
    await vi.waitFor(() => expect(harness.events.some((event) => event.type === "text")).toBe(true));
    expect(settled).toBe(false);
    expect(session.midTurnAvailable).toBe(true);
    expect(harness.events.find((event) => event.type === "text")).toMatchObject({ turnId: "t1" });
    finishSteer();
    const outcome = await withDeadline("turn", turn);
    expect(outcome).toMatchObject({ stopReason: "end_turn", interrupted: false });
    expect(outcome.usage).toMatchObject({ outputTokens: 7 });
    expect(session.midTurnAvailable).toBe(false);
  });
});
