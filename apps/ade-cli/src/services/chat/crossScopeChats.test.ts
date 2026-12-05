import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCrossScopeChats, type CrossScopeChatsDeps } from "./crossScopeChats";
import { MachineNotFoundError } from "../account/machineBridge";
import {
  configureExternalChatStore,
  rememberChildWakeToken,
  rememberExternalChat,
  type ExternalParentWake,
} from "../../../../desktop/src/main/services/chat/externalChats";
import { botAskChildSessionId, createBotAskRelay } from "../../../../desktop/src/main/services/chat/botAskRelay";
import { BOT_ASKS_PER_BOT_PER_DAY, BOT_ASK_MAX_HOPS, type BotAskArgs } from "../../../../desktop/src/shared/types/bots";

function fakeRuntime(ids: string[], deliver: () => Promise<string> = async () => "delivered") {
  const chats = {
    deliverExternalChildCompletion: vi.fn(deliver),
    noteExternalParentUnreachable: vi.fn(),
  };
  const runtime = {
    agentChatService: {
      permissionLevelOf: (id: string) => (ids.includes(id) ? "full-auto" : null),
      ...chats,
    },
  };
  return { runtime: runtime as never, chats };
}

function wake(parentSessionId: string, childTurnId = "turn-1", childSessionId = "child-1"): ExternalParentWake {
  return {
    parentSessionId,
    childSessionId,
    childTitle: "Child",
    childProvider: "claude",
    spawnKind: "subagent",
    resultStatus: "completed",
    summary: "done",
    spawnCompletion: { childSessionId, childTitle: "Child", spawnKind: "subagent", status: "completed", childTurnId },
    wakeText: "Your subagent finished",
    childProjectRoot: "/projects/b",
  };
}

const dirs: string[] = [];
afterEach(() => {
  configureExternalChatStore(null);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(options: {
  personal?: ReturnType<typeof fakeRuntime>;
  project?: ReturnType<typeof fakeRuntime>;
  bots?: ReturnType<typeof fakeRuntime>;
  deliverRemote?: CrossScopeChatsDeps["deliverRemote"];
  stateDir?: string;
  ownerId?: string;
}) {
  let clock = 1_000_000;
  const stateDir = options.stateDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "ade-cross-scope-"));
  if (!options.stateDir) dirs.push(stateDir);
  configureExternalChatStore(path.join(stateDir, "external-chats.json"));
  const scopeGet = vi.fn(async () => ({ runtime: options.project?.runtime ?? fakeRuntime([]).runtime }));
  const service = createCrossScopeChats({
    projectRegistry: { list: () => [{ projectId: "project-b", rootPath: "/projects/b" }] },
    scopeRegistry: {
      get: scopeGet,
      getIfBooted: () => (options.project ? Promise.resolve({ runtime: options.project.runtime }) : null),
      isOpenBlocked: () => false,
    },
    personalChatScope: options.personal
      ? {
          runtimeForDelivery: async () => options.personal!.runtime,
          peekRuntime: () => Promise.resolve(options.personal!.runtime),
        }
      : null,
    botsScope: options.bots
      ? {
          stateRoot: "/home/.daex/bots/state",
          runtimeForDelivery: async () => options.bots!.runtime,
          peekRuntime: () => Promise.resolve(options.bots!.runtime),
        }
      : null,
    deliverRemote: options.deliverRemote ?? null,
    stateDir,
    ...(options.ownerId ? { ownerId: options.ownerId } : {}),
    now: () => clock,
  });
  return { service, stateDir, scopeGet, advance: (ms: number) => { clock += ms; } };
}

describe("cross-scope chat wakes", () => {
  it("delivers to a recorded parent in another scope, and never routes or boots for an unrecorded one", async () => {
    const personal = fakeRuntime(["personal-parent"]);
    const project = fakeRuntime(["child-1"]);
    const { service, scopeGet } = setup({ personal, project });

    // A parent nobody recorded (deleted, or never a chat): the child keeps the
    // old immediate "parent gone" path, and no project is booted to look.
    expect(service.router.route(wake("deleted-parent"))).toBe(false);
    expect(scopeGet).not.toHaveBeenCalled();

    rememberExternalChat("personal-parent", {
      scope: { kind: "personal" },
      machineKey: null,
      machineName: null,
      permissionLevel: "full-auto",
    });
    expect(service.router.route(wake("personal-parent"))).toBe(true);
    await service.pump();

    expect(personal.chats.deliverExternalChildCompletion).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: "personal-parent", childSessionId: "child-1" }),
    );
    expect(scopeGet).not.toHaveBeenCalled();
  });

  it("retries a failed delivery with backoff, survives a restart, and delivers once", async () => {
    let answer = "failed";
    const personal = fakeRuntime(["personal-parent"], async () => answer);
    const first = setup({ personal });
    rememberExternalChat("personal-parent", { scope: { kind: "personal" }, machineKey: null, machineName: null, permissionLevel: null });
    first.service.router.route(wake("personal-parent"));
    await first.service.pump();

    // Not due yet: nothing is tried.
    await first.service.pump();
    expect(personal.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(1);

    // A new brain on the same state picks the queued completion up.
    answer = "delivered";
    const second = setup({ personal, stateDir: first.stateDir });
    second.advance(31_000);
    await second.service.pump();
    expect(personal.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(2);
    // Delivered once: a third brain on the same state has nothing left to send.
    const third = setup({ personal, stateDir: first.stateDir });
    third.advance(60 * 60_000);
    await third.service.pump();
    expect(personal.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(2);
  });

  it("keeps a same-scope report on disk until it lands, and another brain on the home never takes it", async () => {
    let answer = "failed";
    const project = fakeRuntime(["parent-p"], async () => answer);
    const brainA = setup({ project, ownerId: "\\\\.\\pipe\\brain-a" });

    // A report to a chat in the child's own project, queued by brain A. Its
    // first attempt fails (the brain is shutting down, the wake threw).
    expect(brainA.service.router.queueLocal!(wake("parent-p"))).toBe(true);
    await vi.waitFor(() => expect(project.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(1));

    // Brain B shares the home. It neither delivers A's report nor, by saving
    // its own outbox, erases it.
    answer = "delivered";
    const brainB = setup({ project, ownerId: "\\\\.\\pipe\\brain-b", stateDir: brainA.stateDir });
    brainB.advance(31_000);
    await brainB.service.pump();
    expect(brainB.service.router.queueLocal!(wake("parent-p", "turn-b", "child-b"))).toBe(true);
    await vi.waitFor(() => expect(project.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(2));
    expect(project.chats.deliverExternalChildCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({ childSessionId: "child-b" }),
    );

    // Brain A comes back on the same endpoint and delivers its report once.
    const brainA2 = setup({ project, ownerId: "\\\\.\\pipe\\brain-a", stateDir: brainA.stateDir });
    brainA2.advance(31_000);
    await brainA2.service.pump();
    expect(project.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(3);
    expect(project.chats.deliverExternalChildCompletion).toHaveBeenLastCalledWith(
      expect.objectContaining({ parentSessionId: "parent-p", childSessionId: "child-1" }),
    );
    const again = setup({ project, ownerId: "\\\\.\\pipe\\brain-a", stateDir: brainA.stateDir });
    again.advance(60 * 60_000);
    await again.service.pump();
    expect(project.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["the parent is gone", "parent_gone", 0, null, "parent_gone"],
    ["the parent's machine refuses it", "refused", 0, null, "refused"],
    ["a day of retries fails", "failed", 25 * 60 * 60_000, null, "gave_up"],
    // A day-old report (an outbox taken over from a stopped brain) is given
    // up, never delivered late, even when the parent would take it now.
    ["a report is a day old by the time the parent answers", "failed", 25 * 60 * 60_000, "delivered", "gave_up"],
  ] as const)("tells the child when %s", async (_label, answer, waitMs, laterAnswer, reason) => {
    const project = fakeRuntime(["child-1"]);
    let current: string = answer;
    const deliverRemote = vi.fn(async () => current as never);
    const { service, advance, stateDir } = setup({ project, deliverRemote });
    rememberExternalChat("remote:device-a:parent-a", { scope: null, machineKey: "machine-a", machineName: "Mac mini", permissionLevel: null });
    rememberChildWakeToken("child-1", "token");
    service.router.route(wake("remote:device-a:parent-a"));
    await service.pump();
    const attemptsBeforeWait = deliverRemote.mock.calls.length;
    if (waitMs) {
      advance(waitMs);
      if (laterAnswer) {
        current = laterAnswer;
        // A fresh report to the same machine, due in the same pass: the
        // expired one must not mark the machine dark and hold this one back.
        service.router.route(wake("remote:device-a:parent-a", "turn-fresh"));
      }
      await service.pump();
    }
    // The day-old report was never sent; only the fresh one was.
    if (laterAnswer) expect(deliverRemote).toHaveBeenCalledTimes(attemptsBeforeWait + 1);
    expect(project.chats.noteExternalParentUnreachable).toHaveBeenCalledWith(
      expect.objectContaining({ childSessionId: "child-1", reason, parentMachineName: "Mac mini" }),
    );
    // Dropped, not retried: a later brain on the same state sends nothing.
    const calls = deliverRemote.mock.calls.length;
    const later = setup({ project, deliverRemote, stateDir });
    later.advance(60 * 60_000);
    await later.service.pump();
    expect(deliverRemote).toHaveBeenCalledTimes(calls);
  });

  it("routes a remote parent with its token, waits for a token not yet stored, and keeps the machine reachable meanwhile", async () => {
    const deliverRemote = vi.fn(async () => "delivered" as const);
    const { service, advance } = setup({ deliverRemote });
    expect(service.router.route(wake("remote:device-a:unknown"))).toBe(false);

    rememberExternalChat("remote:device-a:chat-a", { scope: null, machineKey: "machine-a", machineName: "MacBook Pro", permissionLevel: null });
    rememberChildWakeToken("child-2", "token-2");
    // child-1's create has not returned here yet: no token. It waits, and
    // waiting must not mark the machine dark for child-2 in the same pass.
    service.router.route(wake("remote:device-a:chat-a", "turn-1", "child-1"));
    await service.pump();
    advance(31_000);
    service.router.route(wake("remote:device-a:chat-a", "turn-1", "child-2"));
    await service.pump();

    expect(deliverRemote).toHaveBeenCalledTimes(1);
    expect(deliverRemote).toHaveBeenCalledWith("machine-a", expect.objectContaining({
      parentChatSessionId: "chat-a",
      wakeToken: "token-2",
    }));
  });

  // Reaching a sleeping DAEX Cloud Mac can take minutes while it starts: the
  // reports for every other machine go meanwhile, those for that Mac in order.
  it("never holds one machine's reports behind another machine's slow delivery", async () => {
    let finishSlow: (() => void) | null = null;
    const delivered: string[] = [];
    const deliverRemote = vi.fn(async (machineKey: string, args: { wakeToken: string }) => {
      if (machineKey === "machine-slow" && !finishSlow) {
        await new Promise<void>((resolve) => { finishSlow = resolve; });
      }
      delivered.push(`${machineKey}:${args.wakeToken}`);
      return "delivered" as const;
    });
    const { service } = setup({ deliverRemote });
    rememberExternalChat("remote:device-s:parent-s", { scope: null, machineKey: "machine-slow", machineName: "Cloud Mac", permissionLevel: null });
    rememberExternalChat("remote:device-f:parent-f", { scope: null, machineKey: "machine-fast", machineName: "Laptop", permissionLevel: null });
    for (const child of ["child-s1", "child-s2", "child-f"]) rememberChildWakeToken(child, `token-${child}`);

    service.router.route(wake("remote:device-s:parent-s", "turn-1", "child-s1"));
    service.router.route(wake("remote:device-s:parent-s", "turn-1", "child-s2"));
    service.router.route(wake("remote:device-f:parent-f", "turn-1", "child-f"));
    await vi.waitFor(() => expect(delivered).toEqual(["machine-fast:token-child-f"]));

    finishSlow!();
    await service.pump();
    expect(delivered).toEqual([
      "machine-fast:token-child-f",
      "machine-slow:token-child-s1",
      "machine-slow:token-child-s2",
    ]);
  });

  it("accepts a wake from another machine only for its own child with that child's token", async () => {
    const personal = fakeRuntime(["parent-a"]);
    const { service } = setup({ personal });
    const payload = (token: string, parentChatSessionId = "parent-a") => ({
      parentChatSessionId,
      wakeToken: token,
      wake: (({ parentSessionId: _p, childProjectRoot: _r, ...rest }) => rest)(wake("parent-a")),
    });

    // Not recorded yet: its create may still be on its way back. Retry.
    await expect(service.acceptRemoteWake(payload("token-1"))).resolves.toBe("pending");

    service.recordRemoteChild({
      parentChatSessionId: "parent-a",
      parentScope: { kind: "personal" },
      childSessionId: "child-1",
      machineKey: "machine-b",
      machineName: "Mac mini",
      wakeToken: "token-1",
    });
    await expect(service.acceptRemoteWake(payload("forged"))).resolves.toBe("refused");
    // A known child claimed for another parent is refused, not left to retry.
    await expect(service.acceptRemoteWake(payload("token-1", "parent-b"))).resolves.toBe("refused");
    await expect(service.acceptRemoteWake({ ...payload("token-1"), wake: { childSessionId: "child-1" } })).resolves.toBe("refused");
    expect(personal.chats.deliverExternalChildCompletion).not.toHaveBeenCalled();

    await expect(service.acceptRemoteWake(payload("token-1"))).resolves.toBe("delivered");
    expect(personal.chats.deliverExternalChildCompletion).toHaveBeenCalledWith(expect.objectContaining({
      parentSessionId: "parent-a",
      wakeText: expect.stringContaining('daex chat read child-1 --machine "Mac mini"'),
      spawnCompletion: expect.objectContaining({ childMachineName: "Mac mini" }),
    }));
  });

  // DAEX Scouts: a scout's answer to an ask goes back through this outbox as
  // one child completion of a per-ask child id (`botAskRelay.ts`).
  it("takes each scout answer back to the chat on another machine that asked, once, across a restart", async () => {
    const scout = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const askers = fakeRuntime(["asker-1", "asker-2"]);
    const asking = setup({ personal: askers });
    // The asking brain records each ask before sending it, as for a child it starts.
    for (const n of [1, 2]) {
      asking.service.recordRemoteChild({
        parentChatSessionId: `asker-${n}`,
        parentScope: { kind: "personal" },
        childSessionId: botAskChildSessionId(scout, `req-${n}`),
        machineKey: "machine-home",
        machineName: "Studio",
        wakeToken: `token-${n}`,
      });
    }
    const home = setup({
      deliverRemote: async (machineKey, payload) => (machineKey === "machine-asker" ? await asking.service.acceptRemoteWake(payload) : "failed"),
    });
    const outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-bot-asks-"));
    dirs.push(outboxDir);
    const relayDeps = {
      outboxDir,
      thisMachineKey: () => "machine-home",
      router: () => home.service.router,
      hasLocalChat: () => false,
      deliverWake: vi.fn(async () => "delivered" as const),
      botName: () => "Atlas",
      projectRoot: "/bots",
      logger: { warn: () => {} },
    };
    const ask = (n: number, overrides: Partial<BotAskArgs> = {}): BotAskArgs => ({
      botId: scout,
      text: `question ${n}`,
      requestId: `req-${n}`,
      hops: 0,
      from: { kind: "chat", sessionId: `asker-${n}`, machineKey: "machine-asker" },
      replyTo: { machineKey: "machine-asker", sessionId: `asker-${n}`, wakeToken: `token-${n}` },
      ...overrides,
    });

    const relay = createBotAskRelay(relayDeps);
    for (const n of [1, 2]) {
      expect(relay.admit(ask(n))).toBeNull();
      relay.noteAsk("scout-chat", ask(n));
    }
    // The scout's home restarts before its turns settle.
    relay.dispose();
    const restarted = createBotAskRelay(relayDeps);
    restarted.onTurnSettled("scout-chat", "Answer two.", "answered", "req-2");
    restarted.onTurnSettled("scout-chat", "Answer one.", "answered", "req-1");
    await home.service.pump();

    const delivered = (askers.chats.deliverExternalChildCompletion.mock.calls as unknown as Array<[ExternalParentWake]>).map(([wake]) => wake);
    expect(delivered.map((wake) => [wake.parentSessionId, wake.childSessionId, wake.summary])).toEqual([
      ["asker-2", botAskChildSessionId(scout, "req-2"), "Answer two."],
      ["asker-1", botAskChildSessionId(scout, "req-1"), "Answer one."],
    ]);
    expect(delivered[0]).toMatchObject({ childTitle: "Atlas", resultStatus: "completed" });

    // Answered once: a repeat settle, or a later turn of the scout, sends nothing.
    restarted.onTurnSettled("scout-chat", "Answer one again.", "answered", "req-1");
    restarted.onTurnSettled("scout-chat", "Another turn.", "answered");
    home.advance(60 * 60_000);
    await home.service.pump();
    expect(askers.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(2);
    expect(restarted.pendingFor("scout-chat")).toEqual([]);
  });

  it("takes a scout's answer to the scout on another machine that asked, in the bots scope, after the asking brain restarts", async () => {
    const asked = "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb";
    const childSessionId = botAskChildSessionId(asked, "req-1");
    const bots = fakeRuntime(["asking-scout-chat"]);
    const before = setup({ bots });
    // Recorded before the ask leaves, with the bots scope as the parent's scope.
    before.service.recordRemoteChild({
      parentChatSessionId: "asking-scout-chat",
      parentScope: { kind: "bots" },
      childSessionId,
      machineKey: "machine-home",
      machineName: "Studio",
      wakeToken: "token-1",
    });
    const after = setup({ bots, stateDir: before.stateDir });
    const answer = (({ parentSessionId: _p, childProjectRoot: _r, ...rest }) => rest)(wake("asking-scout-chat", "turn-1", childSessionId));

    await expect(after.service.acceptRemoteWake({ parentChatSessionId: "asking-scout-chat", wakeToken: "token-1", wake: answer })).resolves.toBe("delivered");
    expect(bots.chats.deliverExternalChildCompletion).toHaveBeenCalledTimes(1);
    const [delivered] = bots.chats.deliverExternalChildCompletion.mock.calls[0] as unknown as [ExternalParentWake];
    expect(delivered).toMatchObject({ parentSessionId: "asking-scout-chat", childSessionId });
    // An answer is not a chat to read on the other machine.
    expect(delivered.wakeText).not.toContain("daex chat read");
    // Never routed to a project of that name.
    expect(after.scopeGet).not.toHaveBeenCalled();
  });

  it("refuses an ask to itself and one passed on too often, caps one scout's asks a day without counting a resend, and keeps no route it could not save", () => {
    const scout = "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb";
    const outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-bot-asks-"));
    dirs.push(outboxDir);
    const relay = createBotAskRelay({
      outboxDir,
      thisMachineKey: () => "machine-home",
      router: () => null,
      hasLocalChat: () => false,
      deliverWake: async () => "delivered",
      botName: () => "Atlas",
      projectRoot: "/bots",
      logger: { warn: () => {} },
      now: () => Date.parse("2026-12-02T10:00:00.000Z"),
    });
    const ask = (requestId: string, overrides: Partial<BotAskArgs> = {}): BotAskArgs => ({
      botId: scout,
      text: "q",
      requestId,
      hops: 1,
      from: { kind: "bot", sessionId: "other", machineKey: "machine-home", botId: "bot_cccccccccccccccccccccccccc" },
      replyTo: null,
      ...overrides,
    });
    expect(relay.admit(ask("self", { from: { kind: "bot", sessionId: "s", machineKey: "machine-home", botId: scout } }))?.code).toBe("self");
    expect(relay.admit(ask("deep", { hops: BOT_ASK_MAX_HOPS + 1 }))?.code).toBe("hops");
    expect(relay.admit(ask("edge", { hops: BOT_ASK_MAX_HOPS }))).toBeNull();
    for (let i = 1; i < BOT_ASKS_PER_BOT_PER_DAY; i += 1) expect(relay.admit(ask(`r-${i}`))).toBeNull();
    expect(relay.admit(ask("one-too-many"))?.code).toBe("rate_limited");
    // A resend of an ask already taken is taken again, never counted twice.
    expect(relay.admit(ask("r-1"))).toBeNull();

    // Data-loss path: an answer's way back that can't be saved is reported, so
    // the home refuses the ask (the asker sends it again) instead of taking it with no route.
    const notAFolder = path.join(outboxDir, "file");
    fs.writeFileSync(notAFolder, "");
    const unsaved = createBotAskRelay({
      outboxDir: path.join(notAFolder, "outbox"),
      thisMachineKey: () => "machine-home",
      router: () => null,
      hasLocalChat: () => false,
      deliverWake: async () => "delivered",
      botName: () => "Atlas",
      projectRoot: "/bots",
      logger: { warn: () => {} },
    });
    const routed = ask("routed", { replyTo: { machineKey: "machine-asker", sessionId: "asker", wakeToken: "t" } });
    expect(unsaved.admit(routed)).toBeNull();
    expect(unsaved.noteAsk("scout-chat", routed)).toBe(false);
    expect(unsaved.pendingFor("scout-chat")).toEqual([]);
    expect(relay.noteAsk("scout-chat", routed)).toBe(true);
    expect(relay.pendingFor("scout-chat").map((entry) => entry.requestId)).toEqual(["routed"]);
  });

  it("drops remote wakes permanently on MachineNotFoundError instead of retrying every minute", async () => {
    const project = fakeRuntime(["child-1"]);
    const deliverRemote = vi.fn(async () => {
      throw new MachineNotFoundError("deleted-box", 'No machine on your DAEX account matches "deleted-box".');
    });
    const { service, advance } = setup({ project, deliverRemote });
    rememberExternalChat("remote:deleted-box:parent-1", { machineKey: "deleted-box", machineName: "Old Box", permissionLevel: "full-auto" });
    rememberChildWakeToken("child-1", "tok-deleted");

    service.router.route(wake("remote:deleted-box:parent-1"));
    await service.pump();
    expect(deliverRemote).toHaveBeenCalledTimes(1);
    expect(project.chats.noteExternalParentUnreachable).toHaveBeenCalledWith(expect.objectContaining({
      childSessionId: "child-1",
      reason: "parent_gone",
    }));

    // Even hours later, the deleted-machine entry is gone and never retried.
    advance(10 * 60_000);
    await service.pump();
    expect(deliverRemote).toHaveBeenCalledTimes(1);
  });
});
