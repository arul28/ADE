import { describe, expect, it, vi } from "vitest";
import type { AgentChatSessionSummary, TerminalSessionSummary } from "../../../shared/types";
import type { SessionToolUse } from "../../../shared/sessionToolUse";
import {
  listSessionsWithChatProjection,
  projectChatOntoSession,
  projectChatSummariesOntoSessions,
} from "./chatSessionProjection";
import { createSessionToolUseRecord, type SessionToolHold } from "./sessionToolUseRecord";

function session(): TerminalSessionSummary {
  return {
    id: "chat-1",
    laneId: "lane-1",
    laneName: "Planning state",
    ptyId: null,
    tracked: true,
    pinned: false,
    goal: null,
    toolType: "codex-chat",
    title: "Planning state",
    status: "running",
    startedAt: "2026-08-01T10:00:00.000Z",
    endedAt: null,
    exitCode: null,
    transcriptPath: "/tmp/chat-1.jsonl",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: null,
    summary: null,
    runtimeState: "idle",
    resumeCommand: null,
  };
}

function chat(overrides: Partial<AgentChatSessionSummary> = {}): AgentChatSessionSummary {
  return {
    sessionId: "chat-1",
    laneId: "lane-1",
    provider: "codex",
    model: "openai/gpt-5.6-sol",
    status: "idle",
    startedAt: "2026-08-01T10:00:00.000Z",
    endedAt: null,
    lastActivityAt: "2026-08-01T10:01:00.000Z",
    lastOutputPreview: null,
    summary: null,
    nextWakeAt: null,
    ...overrides,
  };
}

describe("chatSessionProjection", () => {
  it("filters and limits open work using live terminal and chat status", async () => {
    const archived = {
      ...session(),
      id: "archived-chat",
      archivedAt: "2026-08-01T11:00:00Z",
      startedAt: "2026-08-01T10:30:00Z",
    };
    const liveTerminal = {
      ...session(),
      id: "live-terminal",
      toolType: "shell" as const,
      startedAt: "2026-08-01T10:45:00Z",
    };
    const normal = session();
    const services = {
      sessionService: {
        list: (args?: { status?: string }) => !args?.status || args.status === normal.status ? [normal] : [],
        get: () => null,
      },
      agentChatService: {
        listSessions: async () => [chat()],
        getSessionSummary: async () => null,
        getSessionIdentityKey: async () => null,
        getSessionSideChatParentId: async () => null,
        listArchivedWorkingChats: () => [archived],
      },
      ptyService: {
        enrichSessions: <T extends ReturnType<typeof session>>(rows: T[]) => rows,
        listAdditionalLiveSessionsForLane: () => [liveTerminal],
      },
      logger: { warn: () => undefined },
    };
    const args = { laneId: "lane-1", openOnly: true, includeArchived: false } as const;

    expect((await listSessionsWithChatProjection(services, { ...args, limit: null })).map(({ id }) => id))
      .toEqual([normal.id, liveTerminal.id, archived.id]);
    expect((await listSessionsWithChatProjection(services, { ...args, status: "running", limit: 2 })).map(({ id }) => id))
      .toEqual([liveTerminal.id, archived.id]);
    expect(await listSessionsWithChatProjection(services, { ...args, status: "detached", limit: 1 })).toEqual([]);
  });

  it("still hides the CTO thread and side chats when the chat summary read fails", async () => {
    const rows = [
      { ...session(), id: "work-chat" },
      { ...session(), id: "cto-thread" },
      { ...session(), id: "side-chat" },
      { ...session(), id: "unknown-chat" },
      { ...session(), id: "shell", toolType: "shell" as const },
    ];
    const services = {
      sessionService: { list: () => rows, get: () => null },
      agentChatService: {
        listSessions: async (): Promise<AgentChatSessionSummary[]> => {
          throw new Error("chat folder unreadable");
        },
        getSessionSummary: async () => null,
        getSessionIdentityKey: async (id: string) => {
          if (id === "unknown-chat") throw new Error("state unreadable");
          return id === "cto-thread" ? "cto" as const : null;
        },
        getSessionSideChatParentId: async (id: string) => (id === "side-chat" ? "work-chat" : null),
      },
      logger: { warn: () => undefined },
    };

    expect((await listSessionsWithChatProjection(services, {})).map(({ id }) => id))
      .toEqual(["work-chat", "unknown-chat", "shell"]);
  });

  const studio = { key: "mk-studio", name: "Studio", platform: "darwin" };
  it.each([
    { name: "a turn's use while the chat's turn runs", chatStatus: "active" as const, marks: ["browser"] },
    { name: "no turn's use once the chat is idle", chatStatus: "idle" as const, marks: [] },
    // Apps older than the record badge the other machines from `remoteWorkActiveMachineKeys`.
    { name: "a device on another machine, named for older apps", chatStatus: "active" as const, tool: "android-emulator" as const, machine: studio, marks: ["android-emulator"], olderAppsMachines: ["mk-studio"] },
    { name: "a shell on another machine, named for older apps", chatStatus: "active" as const, tool: "machine" as const, machine: studio, marks: ["machine"], olderAppsMachines: ["mk-studio"] },
  ])("lists the session's tool marks judged on the chat's own turn: $name", async ({ chatStatus, tool, machine, marks, olderAppsMachines }) => {
    // The stored row reads idle; only the chat says whether a turn runs.
    const row = session();
    const sessionToolUse = createSessionToolUseRecord({ now: () => Date.parse("2026-08-01T10:02:00.000Z") });
    sessionToolUse.noteUse({ sessionId: row.id, tool: tool ?? "browser", ...(machine ? { machine } : {}) });
    const services = {
      sessionService: { list: () => [row], get: () => null },
      agentChatService: {
        listSessions: async () => [chat({ status: chatStatus, currentTurnStartedAt: "2026-08-01T10:01:30.000Z" })],
        getSessionSummary: async () => null,
        getSessionIdentityKey: async () => null,
        getSessionSideChatParentId: async () => null,
      },
      sessionToolUse,
      logger: { warn: () => undefined },
    };
    const [listed] = await listSessionsWithChatProjection(services, { laneId: "lane-1" });
    expect((listed?.toolUse ?? []).map((use) => use.tool)).toEqual(marks);
    expect(listed?.remoteWorkActiveMachineKeys).toEqual(olderAppsMachines);
  });

  it("carries the chat's provider account onto the terminal row", () => {
    expect(projectChatOntoSession(session(), chat({ instanceId: "acct-work" })).instanceId)
      .toBe("acct-work");
  });

  it("leaves the account absent when the chat is on the provider default", () => {
    expect(projectChatOntoSession(session(), chat()).instanceId).toBeUndefined();
    expect(projectChatOntoSession(session(), chat({ instanceId: "   " })).instanceId).toBeUndefined();
  });

  it("stamps provider_structured only when it can name the card", () => {
    const projected = projectChatOntoSession(session(), chat({ awaitingInput: true, pendingInputItemId: "item-7" }));
    expect(projected.pendingInputItemId).toBe("item-7");
    expect(projected.attentionSource).toBe("provider_structured");
  });

  it("never manufactures a Needs you with a null pending item id", () => {
    // `canonicalSessionState` treats `provider_structured` as a needs-you
    // trigger in its own right, so stamping it with no item id creates a card
    // that names nothing: there is no request to answer, and answering the one
    // that just settled cannot clear it. That is the stuck "Needs you".
    const projected = projectChatOntoSession(session(), chat({ awaitingInput: true }));
    expect(projected.pendingInputItemId).toBeNull();
    expect(projected.attentionSource).toBeUndefined();
  });

  it("leaves a non-structured attention source alone when there is no item id", () => {
    // An `ade chat ask` escalation is a different source and a different claim;
    // the projection must not overwrite it just because awaitingInput is set.
    const row = { ...session(), attentionSource: "agent_explicit" as const };
    const projected = projectChatOntoSession(row, chat({ awaitingInput: true }));
    expect(projected.attentionSource).toBe("agent_explicit");
  });

  it("projects current plan mode without changing idle chat lifecycle", () => {
    const projected = projectChatOntoSession(session(), chat({
      provider: "claude",
      interactionMode: "plan",
      permissionMode: "plan",
    }));

    expect(projected.chatActivityMode).toBe("planning");
    expect(projected.runtimeState).toBe("idle");
    expect(projected.activeBackgroundTaskCount).toBe(0);
  });

  it("projects Planning from exact provider-reported current modes", () => {
    const planningChats: Array<Partial<AgentChatSessionSummary>> = [
      { provider: "claude", interactionMode: "plan" },
      { provider: "codex", codexEffectiveCollaborationMode: "plan" },
      { provider: "cursor", cursorModeId: "plan" },
      { provider: "cursor", cursorModeId: "plan", cursorModeSnapshot: { currentModeId: "agent", availableModeIds: ["agent", "plan"] } },
      { provider: "cursor", cursorModeSnapshot: {
        currentModeId: "plan",
        availableModeIds: ["agent", "plan"],
      } },
      { provider: "droid", interactionMode: "plan" },
      { provider: "opencode", opencodePermissionMode: "plan" },
      { provider: "qwen", acpConfigSnapshot: { currentModeId: "plan" } },
      { provider: "kimi", acpConfigSnapshot: {
        configOptions: [{
          id: "mode",
          name: "Mode",
          type: "select",
          currentValue: "plan",
          options: [{ value: "default", label: "Default" }, { value: "plan", label: "Plan" }],
        }],
      } },
      { provider: "copilot", acpConfigSnapshot: {
        currentModeId: "https://agentclientprotocol.com/protocol/session-modes#plan",
      } },
    ];

    for (const currentMode of planningChats) {
      expect(projectChatOntoSession(session(), chat(currentMode)).chatActivityMode)
        .toBe("planning");
    }
  });

  it("does not infer Planning from legacy permission labels, available modes, or Grok", () => {
    const nonPlanningChats: Array<Partial<AgentChatSessionSummary>> = [
      { provider: "codex", permissionMode: "plan", interactionMode: "plan" },
      { provider: "codex", codexEffectiveCollaborationMode: "default", permissionMode: "plan" },
      {
        provider: "codex",
        codexConfigSource: "flags",
        codexApprovalPolicy: "on-request",
        codexSandbox: "read-only",
      },
      {
        provider: "codex",
        codexConfigSource: "config-toml",
        codexApprovalPolicy: "on-request",
        codexSandbox: "read-only",
      },
      { provider: "cursor", cursorModeId: "agent", interactionMode: "plan" },
      { provider: "cursor", cursorModeId: "agent", cursorModeSnapshot: { currentModeId: "plan", availableModeIds: ["agent", "plan"] } },
      { provider: "cursor", cursorModeId: null, cursorModeSnapshot: { currentModeId: "plan", availableModeIds: ["agent", "plan"] } },
      { provider: "cursor", cursorModeIdWasCleared: true, cursorModeSnapshot: { currentModeId: "plan", availableModeIds: ["agent", "plan"] } },
      { provider: "droid", droidPermissionMode: "read-only" },
      { provider: "droid", permissionMode: "plan" },
      { provider: "opencode", permissionMode: "plan", interactionMode: "plan" },
      { provider: "qwen", acpConfigSnapshot: {
        currentModeId: "default",
        availableModeIds: ["default", "plan"],
      } },
      { provider: "kimi", acpConfigSnapshot: {
        configOptions: [{ id: "mode", name: "Mode", type: "boolean", currentValue: true }],
      } },
      { provider: "grok", acpConfigSnapshot: { currentModeId: "plan" } },
    ];

    for (const currentMode of nonPlanningChats) {
      expect(projectChatOntoSession(session(), chat(currentMode)).chatActivityMode)
        .toBeNull();
    }
  });

  it("projects authoritative background count and the next armed wake", () => {
    const projected = projectChatOntoSession(session(), chat({
      activeBackgroundTaskCount: 2,
      nextWakeAt: "2026-08-01T12:00:00.000Z",
    }));

    expect(projected.activeBackgroundTaskCount).toBe(2);
    expect(projected.nextWakeAt).toBe("2026-08-01T12:00:00.000Z");
    expect(projected.runtimeState).toBe("idle");
  });

  it("clears stale presentation metadata when the chat reports normal mode and no tasks", () => {
    const projected = projectChatOntoSession({
      ...session(),
      chatActivityMode: "planning",
      activeBackgroundTaskCount: 3,
    }, chat({
      interactionMode: "default",
      permissionMode: "default",
      activeBackgroundTaskCount: 0,
    }));

    expect(projected.chatActivityMode).toBeNull();
    expect(projected.activeBackgroundTaskCount).toBe(0);
    expect(projected.nextWakeAt).toBeNull();
  });

  it("does not mistake a read-only legacy permission projection for plan interaction mode", () => {
    const projected = projectChatOntoSession(session(), chat({
      interactionMode: "default",
      permissionMode: "plan",
    }));

    expect(projected.chatActivityMode).toBeNull();
    expect(projected.runtimeState).toBe("idle");
    expect(projected.activeBackgroundTaskCount).toBe(0);
  });

  it("copies chat lastActivityAt, cursorCloudAgentId, and cursorRuntime onto the Work row", () => {
    const projected = projectChatOntoSession(session(), chat({
      lastActivityAt: "2026-08-13T20:26:10.000Z",
      cursorCloudAgentId: "bc-cloud-agent",
      cursorRuntime: "local",
    }));

    expect(projected.lastActivityAt).toBe("2026-08-13T20:26:10.000Z");
    expect(projected.cursorCloudAgentId).toBe("bc-cloud-agent");
    expect(projected.cursorRuntime).toBe("local");
  });

  it("clears the parked deadline when the chat has none", () => {
    const projected = projectChatOntoSession({
      ...session(),
      usageLimitParkedUntil: "2026-08-17T12:47:00.000Z",
    }, chat({
      usageLimitParkedUntil: null,
    }));

    expect(projected.usageLimitParkedUntil ?? null).toBeNull();
  });

  it("keeps Codex steering live on an active chat without Needs you", () => {
    const projected = projectChatOntoSession(session(), chat({
      status: "active",
      awaitingInput: false,
      steeringInput: true,
    }));

    expect(projected.runtimeState).toBe("running");
    expect(projected.pendingInputItemId).toBeNull();
    expect(projected.steeringInput).toBe(true);
  });

  it("reads a sent chat whose turn has not started yet as running from the acceptance", () => {
    const projected = projectChatOntoSession(session(), chat({
      status: "idle",
      turnAcceptedAt: "2026-08-01T10:00:30.000Z",
    }));

    expect(projected.runtimeState).toBe("running");
    expect(projected.currentTurnStartedAt).toBe("2026-08-01T10:00:30.000Z");
  });

  it("projects model handoff history onto the Work row", () => {
    const projected = projectChatOntoSession(session(), chat({
      modelHandoffHistory: [{
        fromProvider: "claude",
        toProvider: "codex",
        fromModelId: "anthropic/claude-sonnet-5",
        toModelId: "openai/gpt-5.4",
      }],
    }));

    expect(projected.modelHandoffHistory).toEqual([{
      fromProvider: "claude",
      toProvider: "codex",
      fromModelId: "anthropic/claude-sonnet-5",
      toModelId: "openai/gpt-5.4",
    }]);
  });
});

describe("chatSessionProjection — identity lineage (U8)", () => {
  /** A terminal row for a spawned chat. Lineage lives on the CHAT summary, not
   *  here — the terminal row is what the projection writes onto. */
  function child(id: string): TerminalSessionSummary {
    return { ...session(), id, title: id };
  }

  it("stamps parentIdentityKey on a child whose spawn parent is the CTO", () => {
    const sessions = [
      { ...session(), id: "cto-session", title: "CTO" },
      child("child-of-cto"),
      child("child-of-chat"),
      { ...session(), id: "plain-chat", title: "Plain chat" },
    ];
    const chats: AgentChatSessionSummary[] = [
      chat({ sessionId: "cto-session", identityKey: "cto" }),
      chat({ sessionId: "plain-chat" }),
      chat({ sessionId: "child-of-cto", orchestrationParentSessionId: "cto-session", spawnKind: "subagent" }),
      chat({ sessionId: "child-of-chat", orchestrationParentSessionId: "plain-chat", spawnKind: "subagent" }),
    ];

    const projected = projectChatSummariesOntoSessions(sessions, chats);
    const byId = new Map(projected.map((s) => [s.id, s]));

    // The identity row itself is still filtered out of the roster — that is
    // precisely why the child has to be told who its parent is.
    expect(byId.has("cto-session")).toBe(false);
    expect(byId.get("child-of-cto")?.parentIdentityKey).toBe("cto");
    // An ordinary chat parent stamps nothing: absent is the single no-op value.
    expect("parentIdentityKey" in (byId.get("child-of-chat") ?? {})).toBe(false);
    expect("parentIdentityKey" in (byId.get("plain-chat") ?? {})).toBe(false);
  });

  it("stamps nothing when the parent is not in the projected chat set", () => {
    // A reparented or deleted parent must not leave a stale CTO claim behind.
    const projected = projectChatSummariesOntoSessions(
      [child("orphan")],
      [chat({ sessionId: "orphan", orchestrationParentSessionId: "gone" })],
    );
    expect("parentIdentityKey" in (projected[0] ?? {})).toBe(false);
  });

  it("never stamps the key without a parent id", () => {
    // The field is a claim ABOUT a parent; the two travel together or not at all.
    const projected = projectChatOntoSession(session(), chat(), "cto");
    expect("parentIdentityKey" in projected).toBe(false);
  });
});

describe("chatSessionProjection — model", () => {
  it("projects the model and canonical id onto the terminal row", () => {
    const projected = projectChatOntoSession(session(), chat({
      model: "openai/gpt-5.6-sol",
      modelId: "openai/gpt-5.6-sol",
    }));
    expect(projected.model).toBe("openai/gpt-5.6-sol");
    expect(projected.modelId).toBe("openai/gpt-5.6-sol");
  });

  it("leaves both absent when the provider reported nothing usable", () => {
    // "We do not know" and "no model" have to be the SAME value on the row, or
    // every display site has to re-test for an empty string.
    const blank = projectChatOntoSession(session(), chat({ model: "   " }));
    expect("model" in blank).toBe(false);
    expect("modelId" in blank).toBe(false);
  });

  it("trims a padded model ref rather than passing the padding on", () => {
    const projected = projectChatOntoSession(session(), chat({ model: "  claude-opus-5  " }));
    expect(projected.model).toBe("claude-opus-5");
  });
});

const TURN_START = "2026-12-01T10:00:00.000Z";
const BEFORE_TURN = Date.parse("2026-12-01T09:59:00.000Z");
const IN_TURN = Date.parse("2026-12-01T10:00:30.000Z");

/** A record whose clock and holds the test moves. */
function harness() {
  let now = IN_TURN;
  let holds: SessionToolHold[] = [];
  const changed = vi.fn<[string[]], void>();
  const record = createSessionToolUseRecord({ now: () => now, onChanged: changed });
  record.setHoldSource("leases", () => holds);
  return {
    record,
    changed,
    at(ms: number) { now = ms; },
    hold(next: SessionToolHold[]) { holds = next; },
  };
}

const running = { runtimeState: "running", currentTurnStartedAt: TURN_START } as const;
const idle = { runtimeState: "idle", currentTurnStartedAt: null } as const;
const waiting = { runtimeState: "waiting-input", currentTurnStartedAt: TURN_START } as const;

describe("sessionToolUseRecord: a session's marks", () => {
  it.each([
    { name: "a use in the running turn", useAt: IN_TURN, hold: false, row: running, ended: false, marks: ["browser:false"] },
    { name: "a use while the turn waits on the person", useAt: IN_TURN, hold: false, row: waiting, ended: false, marks: ["browser:false"] },
    { name: "a use of an earlier turn", useAt: BEFORE_TURN, hold: false, row: running, ended: false, marks: [] },
    { name: "a use once the turn ended", useAt: IN_TURN, hold: false, row: idle, ended: false, marks: [] },
    { name: "a use in a turn whose start is unknown", useAt: BEFORE_TURN, hold: false, row: { runtimeState: "running", currentTurnStartedAt: null }, ended: false, marks: ["browser:false"] },
    { name: "a hold past the turn", useAt: null, hold: true, row: idle, ended: false, marks: ["ios-simulator:true"] },
    { name: "a hold and a use of another tool", useAt: IN_TURN, hold: true, row: running, ended: false, marks: ["ios-simulator:true", "browser:false"] },
    { name: "a hold and a use of the same tool", useAt: IN_TURN, hold: true, row: running, ended: false, tool: "ios-simulator" as const, marks: ["ios-simulator:true"] },
    { name: "an ended session's hold", useAt: IN_TURN, hold: true, row: running, ended: true, marks: [] },
    // A read that guessed idle (a chat with no summary) must not erase the running turn's marks.
    { name: "a use read once as idle, then in its running turn", useAt: IN_TURN, hold: false, row: running, ended: false, readFirst: idle, marks: ["browser:false"] },
    // A shared agent process stamps every chat's calls with one chat's id: no mark beats a wrong one.
    { name: "a use and a hold of a chat whose calls may be another chat's", useAt: IN_TURN, hold: true, row: running, ended: false, ambiguous: true, marks: [] },
    // A guard that cannot answer (a chat service without one) hides nobody's marks.
    { name: "a use and a hold when the guard that tells chats apart throws", useAt: IN_TURN, hold: true, row: running, ended: false, guardThrows: true, marks: ["ios-simulator:true", "browser:false"] },
    // A call to another machine is noted when it reaches there; it counts for the turn it began in.
    { name: "a call that began before the turn, noted in it", useAt: IN_TURN, usedAt: BEFORE_TURN, hold: false, row: running, ended: false, marks: [] },
    { name: "a call that began in the turn, noted later in it", useAt: IN_TURN + 5_000, usedAt: IN_TURN, hold: false, row: running, ended: false, marks: ["browser:false"] },
    // Archiving hides; it does not end the turn's uses, so unarchiving mid-turn shows them again.
    { name: "a use read once as archived, then unarchived in its running turn", useAt: IN_TURN, hold: false, row: running, ended: false, readFirst: { ...running, hidden: true }, marks: ["browser:false"] },
  ])("$name", ({ useAt, usedAt, hold, row, ended, tool, readFirst, ambiguous, guardThrows, marks }) => {
    const h = harness();
    if (ambiguous) h.record.setCallerGuard((sessionId) => sessionId === "s1");
    if (guardThrows) h.record.setCallerGuard(() => { throw new TypeError("toolCallerIsAmbiguous is not a function"); });
    if (useAt != null) {
      h.at(useAt);
      h.record.noteUse({ sessionId: "s1", tool: tool ?? "browser", ...(usedAt != null ? { usedAt } : {}) });
    }
    if (hold) h.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    h.at(IN_TURN);
    if (readFirst) h.record.forSession({ id: "s1", ...readFirst });
    const shown = h.record.forSession({ id: "s1", ended, ...row }) ?? [];
    expect(shown.map((use) => `${use.tool}:${use.held}`)).toEqual(marks);
  });

  it("keeps each session's marks to itself, and one mark per tool and machine", () => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-a", name: "Studio", platform: "darwin" } });
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-a", name: "Studio", platform: "darwin" } });
    h.record.noteUse({ sessionId: "s1", tool: "machine", machine: { key: "mk-b", name: "Box", platform: "linux" } });
    h.hold([{ sessionId: "s2", tool: "desktop", desktopKind: "mac" }]);
    const rows = h.record.withToolUse<{ id: string; status: string; runtimeState: string; currentTurnStartedAt: string | null; toolUse?: SessionToolUse[] }>([
      { id: "s1", status: "running", ...running },
      { id: "s2", status: "running", ...idle },
      { id: "s3", status: "running", ...running },
    ]);
    expect(rows.map((row) => (row.toolUse ?? []).map((use) => `${use.tool}@${use.machineKey ?? "here"}`))).toEqual([
      ["machine@mk-b", "machine@mk-a"],
      ["desktop@here"],
      [],
    ]);
  });

  // A row's status can leave `running` while the chat's turn runs (a dispose by id).
  it.each([
    { name: "a row disposed while its turn runs keeps the turn's uses", first: { status: "disposed", runtimeState: "running" }, marks: ["browser"] },
    { name: "a row archived while its turn runs hides them, and keeps them", first: { status: "running", runtimeState: "running", archivedAt: TURN_START }, marks: ["browser"] },
    { name: "a row that ended forgets them", first: { status: "completed", runtimeState: "exited" }, marks: [] },
  ])("$name", ({ first, marks }) => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    type Row = { id: string; status: string; runtimeState: string; currentTurnStartedAt: string | null; archivedAt?: string | null; toolUse?: SessionToolUse[] };
    const [then] = h.record.withToolUse<Row>([{ id: "s1", currentTurnStartedAt: TURN_START, ...first }]);
    if (first.archivedAt) expect(then?.toolUse).toBeUndefined();
    const [now] = h.record.withToolUse<Row>([{ id: "s1", status: "running", ...running }]);
    expect((now?.toolUse ?? []).map((use) => use.tool)).toEqual(marks);
  });

  it("drops a released hold at the next read", () => {
    const h = harness();
    h.hold([{ sessionId: "s1", tool: "android-emulator" }]);
    expect(h.record.forSession({ id: "s1", ...idle })).not.toBeNull();
    h.hold([]);
    expect(h.record.forSession({ id: "s1", ...idle })).toBeNull();
  });

  it("after a brain restart shows the holds that survived and no use", () => {
    const before = harness();
    before.record.noteUse({ sessionId: "s1", tool: "browser" });
    before.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    // The new brain's record reads the same claim; the old record's uses are gone with it.
    const after = createSessionToolUseRecord({ now: () => IN_TURN });
    after.setHoldSource("leases", () => [{ sessionId: "s1", tool: "ios-simulator" }]);
    expect((after.forSession({ id: "s1", ...running }) ?? []).map((use) => use.tool)).toEqual(["ios-simulator"]);
  });
});

describe("sessionToolUseRecord: pushes", () => {
  it("pushes a session once when a use adds a mark, not on every use", () => {
    const h = harness();
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    h.record.noteUse({ sessionId: "s1", tool: "browser" });
    h.record.noteUse({ sessionId: "s1", tool: "app-control" });
    expect(h.changed.mock.calls).toEqual([[["s1"]], [["s1"]]]);
  });

  it("pushes the sessions whose holds were taken or let go, and only those", () => {
    const h = harness();
    h.hold([{ sessionId: "s1", tool: "ios-simulator" }, { sessionId: "s2", tool: "desktop" }]);
    h.record.refreshHolds();
    expect(h.changed).toHaveBeenLastCalledWith(["s1", "s2"]);
    h.changed.mockClear();
    h.record.refreshHolds();
    expect(h.changed).not.toHaveBeenCalled();
    h.hold([{ sessionId: "s2", tool: "desktop" }]);
    h.record.refreshHolds();
    expect(h.changed.mock.calls).toEqual([[["s1"]]]);
  });

  it("takes back a failed call's use, but not when another call used the tool since", () => {
    const h = harness();
    const shown = () => (h.record.forSession({ id: "s1", ...running }) ?? []).map((use) => use.tool);
    // The first browser call of the turn shows its mark while it runs, then fails.
    const settleFailed = h.record.startUse({ sessionId: "s1", tool: "browser" });
    expect(shown()).toEqual(["browser"]);
    settleFailed(false);
    expect(shown()).toEqual([]);
    expect(h.changed.mock.calls).toEqual([[["s1"]], [["s1"]]]);
    // Two calls at once: the slow one fails after the fast one used the browser.
    const settleSlow = h.record.startUse({ sessionId: "s1", tool: "browser" });
    h.at(IN_TURN + 1_000);
    h.record.startUse({ sessionId: "s1", tool: "browser" })(true);
    settleSlow(false);
    expect(shown()).toEqual(["browser"]);
    // Two calls at once in a new turn, and both fail: the first to fail does not come back.
    const nextTurn = { runtimeState: "running", currentTurnStartedAt: new Date(IN_TURN + 10_000).toISOString() } as const;
    const shownNext = () => (h.record.forSession({ id: "s1", ...nextTurn }) ?? []).map((use) => use.tool);
    h.at(IN_TURN + 20_000);
    const settleFirst = h.record.startUse({ sessionId: "s1", tool: "browser" });
    h.at(IN_TURN + 21_000);
    const settleSecond = h.record.startUse({ sessionId: "s1", tool: "browser" });
    expect(shownNext()).toEqual(["browser"]);
    settleFirst(false);
    settleSecond(false);
    expect(shownNext()).toEqual([]);
  });

  // Overlapping calls of one tool: a call to another machine is noted when it
  // gets there, so calls start and end in any order, and one can begin in a
  // turn before the turn that runs now. Whatever the order, the mark shows in
  // a turn exactly while a call that began in it runs or after one worked;
  // a failed call leaves nothing (the record never copies one call's time
  // onto another). Every interleaving of two and of three calls, checked
  // after every step, read in each turn.
  const TURN_TWO = Date.parse("2026-12-01T10:01:00.000Z");
  const callStarts = (calls: number): Array<Array<{ call: number; start: boolean }>> => {
    const out: Array<Array<{ call: number; start: boolean }>> = [];
    const walk = (order: Array<{ call: number; start: boolean }>, started: Set<number>, settled: Set<number>) => {
      if (settled.size === calls) return void out.push(order);
      for (let call = 0; call < calls; call += 1) {
        if (!started.has(call)) walk([...order, { call, start: true }], new Set([...started, call]), settled);
        else if (!settled.has(call)) walk([...order, { call, start: false }], started, new Set([...settled, call]));
      }
    };
    walk([], new Set(), new Set());
    return out;
  };
  const callCases = [2, 3].flatMap((calls) => {
    const cases: Array<{ name: string; turns: Array<1 | 2>; worked: boolean[] }> = [];
    for (let mask = 0; mask < 1 << (2 * calls); mask += 1) {
      const turns = Array.from({ length: calls }, (_, call) => ((mask >> call) & 1 ? 2 : 1) as 1 | 2);
      const worked = Array.from({ length: calls }, (_, call) => ((mask >> (calls + call)) & 1) === 1);
      const name = turns.map((turn, call) => `turn ${turn} ${worked[call] ? "works" : "fails"}`).join(", ");
      cases.push({ name, turns, worked });
    }
    return cases;
  });
  it.each(callCases)("shows overlapping calls by their own turn and outcome, in every order: $name", ({ turns, worked }) => {
    const turnRow = (turn: 1 | 2) => ({ runtimeState: "running", currentTurnStartedAt: turn === 1 ? TURN_START : new Date(TURN_TWO).toISOString() }) as const;
    for (const order of callStarts(turns.length)) {
      const h = harness();
      // Every note arrives once both turns began; each call carries its own start.
      h.at(TURN_TWO + 60_000);
      const settle: Array<((ok: boolean) => void) | null> = turns.map(() => null);
      const state: Array<"idle" | "running" | "worked" | "failed"> = turns.map(() => "idle");
      const steps: string[] = [];
      for (const step of order) {
        if (step.start) {
          const began = (turns[step.call] === 1 ? IN_TURN : TURN_TWO + 30_000) + step.call * 1_000;
          settle[step.call] = h.record.startUse({ sessionId: "s1", tool: "browser", usedAt: began });
          state[step.call] = "running";
        } else {
          settle[step.call]?.(worked[step.call] ?? false);
          state[step.call] = worked[step.call] ? "worked" : "failed";
        }
        steps.push(`${step.start ? "start" : "end"} ${step.call}`);
        for (const turn of [1, 2] as const) {
          // Turn 1's read counts every call (each began in it or after); turn 2's only its own.
          const expected = state.some((callState, call) => (callState === "running" || callState === "worked") && (turn === 1 || turns[call] === 2));
          const shown = (h.record.forSession({ id: "s1", ...turnRow(turn) }) ?? []).length > 0;
          expect(shown, `${steps.join(", ")}: read in turn ${turn}`).toBe(expected);
        }
      }
    }
  });

  it("keeps reading the other holds when one source throws", () => {
    const h = harness();
    h.record.setHoldSource("broken", () => { throw new Error("gone"); });
    h.hold([{ sessionId: "s1", tool: "ios-simulator" }]);
    expect((h.record.forSession({ id: "s1", ...idle }) ?? []).map((use) => use.tool)).toEqual(["ios-simulator"]);
  });
});
