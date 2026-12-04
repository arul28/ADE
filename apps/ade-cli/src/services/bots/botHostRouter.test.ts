import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotHostRouter, type BotHostRouterDeps } from "./botHostRouter";
import { projectCtoBotId } from "./botMigration";
import type { BotHome, BotId } from "../../../../desktop/src/shared/types/bots";

const HERE = "device-here";
const THERE = "device-there";
const SCOUT = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa" as BotId;
const ORIGIN = "git@github.com:acme/app.git";
const CTO = projectCtoBotId({ origin: ORIGIN, deviceId: HERE, projectId: "project-app" })!;
const at = "2026-12-03T00:00:00.000Z";

const machineHome = (deviceId: string): BotHome => ({ kind: "machine", deviceId, name: deviceId === HERE ? "Studio" : "Mac mini", chosenAt: at });
const cloudHome = (ids: { instanceId: string | null; deviceId: string | null; machineKey: string | null }): BotHome =>
  ({ kind: "cloud", ...ids, name: "DAEX Cloud", chosenAt: at }) as BotHome;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type ChatFake = Record<string, (...args: never[]) => unknown>;

function setup(
  rows: { id: BotId; kind?: "bot" | "cto"; home: BotHome | null; deleted?: boolean; createdBy?: { kind: "person" } | { kind: "bot"; botId: BotId }; status?: { sessionId: string } }[],
  chat: ChatFake | null = null,
  options: { cloudApi?: unknown; stateDir?: string; projects?: BotHostRouterDeps["projects"] } = {},
) {
  const bots = new Map(rows.filter((row) => !row.deleted).map((row) => [row.id, {
    id: row.id,
    kind: row.kind ?? (row.id.startsWith("cto_") ? "cto" : "bot"),
    name: row.id.startsWith("cto_") ? "App CTO" : "Atlas",
    home: row.home,
    project: row.id.startsWith("cto_") ? { origin: ORIGIN, name: "app" } : null,
    createdAt: at,
    createdBy: row.createdBy ?? { kind: "person" },
    status: row.status ?? null,
  }]));
  const deleted = new Set(rows.filter((row) => row.deleted).map((row) => row.id));
  const registry = {
    available: () => true,
    get: (id: BotId) => bots.get(id) ?? null,
    isDeleted: (id: BotId) => deleted.has(id),
    canonicalId: (id: BotId) => id,
    read: () => ({ bots: [...bots.values()], deleted: [], skipped: [] }),
    onChange: () => () => {},
  };
  const bridgeCall = vi.fn(async (input: { machine: string; params?: Record<string, unknown> }) => ({ result: { from: input.machine } }));
  const scopesGet = vi.fn(async () => { throw new Error("no project runtime in this test"); });
  const hostScout = vi.fn(async () => {
    if (!chat) throw new Error("no bots scope runtime in this test");
    return { runtime: { agentChatService: chat }, set: {} };
  });
  const stateDir = options.stateDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "ade-bot-router-"));
  dirs.push(stateDir);
  const router = createBotHostRouter({
    registry: registry as unknown as BotHostRouterDeps["registry"],
    // This machine has the app's checkout.
    projects: options.projects ?? { list: () => [{ projectId: "project-app", rootPath: "/p/app", displayName: "app", gitOriginUrl: ORIGIN, lastOpenedAt: 1 }] },
    scopes: { get: scopesGet as never, getIfBooted: () => null },
    botsScope: () => ({ hostScout, laneId: async () => "lane-1" }) as never,
    localDeviceId: () => HERE,
    localMachineKey: () => "machine-here",
    cloudInstanceId: () => null,
    crossScopeChats: () => null,
    machineBridge: async () => ({
      call: bridgeCall as never,
      listAccountMachines: async () => [
        { machineKey: "machine-there", deviceId: THERE, name: "Mac mini", online: true },
        { machineKey: "machine-cloud", deviceId: "device-cloud", name: "DAEX Cloud", online: false },
      ],
    }),
    cloudApi: async () => (options.cloudApi ?? null) as never,
    serverVersion: "test",
    stateDir,
    logger: { info: () => {}, warn: () => {} } as never,
  });
  return { router, bridgeCall, scopesGet, hostScout, stateDir };
}

describe("where a scout's calls go", () => {
  it.each([
    ["a scout homed on this machine", SCOUT, machineHome(HERE), { kind: "local", host: "bots" }],
    ["a scout homed on another machine", SCOUT, machineHome(THERE), { kind: "machine" }],
    ["a scout with no home", SCOUT, null, { kind: "no_home" }],
    ["a scout on a pending cloud computer (no ids yet)", SCOUT, cloudHome({ instanceId: "i-1", deviceId: null, machineKey: null }), { kind: "cloud" }],
    ["a scout on a cloud computer that is another machine", SCOUT, cloudHome({ instanceId: "i-1", deviceId: "device-cloud", machineKey: "machine-cloud" }), { kind: "cloud" }],
    ["a scout on a cloud computer this machine is (by machine key)", SCOUT, cloudHome({ instanceId: "i-9", deviceId: null, machineKey: "machine-here" }), { kind: "local", host: "bots" }],
    // A project's CTO homed elsewhere goes to its home, even with a checkout here.
    ["a project CTO homed on another machine", CTO, machineHome(THERE), { kind: "machine" }],
    ["a project CTO homed here", CTO, machineHome(HERE), { kind: "local", host: "project", projectId: "project-app" }],
    ["a project CTO with no home and a checkout here", CTO, null, { kind: "local", host: "project", projectId: "project-app" }],
  ])("%s", (_label, id, home, expected) => {
    const { router } = setup([{ id, home }]);
    expect(router.resolve(id)).toMatchObject(expected);
  });

  it("refuses a deleted or unknown scout, even a project CTO whose checkout is here", () => {
    const { router } = setup([{ id: CTO, home: null, deleted: true }]);
    expect(router.resolve(CTO)).toMatchObject({ kind: "deleted" });
    expect(router.resolve("bot_zzzzzzzzzzzzzzzzzzzzzzzzzz" as BotId)).toMatchObject({ kind: "unknown" });
  });

  it("runs a call for a scout homed elsewhere only on its home, never here", async () => {
    const { router, bridgeCall, scopesGet, hostScout } = setup([
      { id: SCOUT, home: machineHome(THERE) },
      { id: CTO, home: machineHome(THERE) },
    ]);
    for (const botId of [SCOUT, CTO]) {
      await expect(router.port.call({ botId, method: "getState" })).resolves.toEqual({ from: "machine-there" });
      // A client's call to this brain is refused, so it goes to the home itself.
      await expect(router.call({ botId, method: "getState" }, { role: "cto", userClient: true, remoteBrain: false }))
        .rejects.toMatchObject({ code: "bot_not_hosted_here" });
    }
    expect(bridgeCall.mock.calls.map(([input]) => [input.machine, input.params?.botId])).toEqual([["machine-there", SCOUT], ["machine-there", CTO]]);
    expect(scopesGet).not.toHaveBeenCalled();
    expect(hostScout).not.toHaveBeenCalled();
  });

  it("sends nothing to an offline home and never falls back to this machine", async () => {
    const { router, bridgeCall, scopesGet, hostScout } = setup([{ id: SCOUT, home: cloudHome({ instanceId: "i-1", deviceId: "device-cloud", machineKey: "machine-cloud" }) }]);
    // A read never wakes a resting cloud computer; this machine never answers for it.
    await router.port.call({ botId: SCOUT, method: "getState" });
    expect(bridgeCall).toHaveBeenCalledWith(expect.objectContaining({ machine: "machine-cloud", wake: false }));
    const offline = setup([{ id: SCOUT, home: { ...machineHome(THERE), deviceId: "device-gone" } }]);
    await expect(offline.router.port.call({ botId: SCOUT, method: "getState" })).rejects.toMatchObject({ code: "home_offline" });
    expect(offline.bridgeCall).not.toHaveBeenCalled();
    expect([scopesGet, hostScout, offline.scopesGet, offline.hostScout].every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });
});

// A repository renamed on GitHub and cloned again: two folders, and one CTO
// whose saved notes a second CTO would overwrite.
describe("a repository with two folders here has one CTO", () => {
  it.each([
    { lives: "in the main folder", main: "old", notes: ["old", "new"], expected: "old" },
    { lives: "in the only folder whose CTO has notes, though another is main", main: "new", notes: ["old"], expected: "old" },
    { lives: "where it was, after another folder became main", main: "new", holds: "old", notes: ["old", "new"], expected: "old" },
    { lives: "in the folder that is left, after its own was deleted", main: "old", holds: "old", notes: ["old"], gone: "old", expected: "new" },
  ])("it lives $lives", async ({ main, notes, holds, gone, expected }) => {
    for (const order of [["old", "new"], ["new", "old"]]) {
      const folders = ["old", "new"].map((id, index) => ({
        projectId: id, rootPath: `/p/${id}`, displayName: id, gitOriginUrl: ORIGIN, lastOpenedAt: index,
        isMain: id === main, holdsCto: id === holds,
      }));
      const { router } = setup([{ id: CTO, home: machineHome(HERE) }], null, {
        projects: {
          list: () => folders,
          setHoldsCto: (links) => {
            for (const link of links) folders.find((folder) => folder.projectId === link.projectId)!.holdsCto = link.holdsCto;
          },
          folderGone: async (folder) => folder.rootPath === `/p/${gone}`,
          hasCtoNotes: (folder) => notes.some((id) => folder.rootPath === `/p/${id}`),
        },
      });
      for (const id of order) if (id !== gone) await router.claimCtoFolder(CTO, id);

      expect(router.resolve(CTO)).toMatchObject({ kind: "local", projectId: expected });
      expect(router.ctoInOtherFolder(CTO, expected)).toBeNull();
      expect(router.ctoInOtherFolder(CTO, expected === "old" ? "new" : "old")).toEqual({ rootPath: `/p/${expected}` });
    }
  });
});

describe("a new scout's first message", () => {
  /** A scout chat on this machine: what lands in it, and who it says sent it (an ask carries its asker as `sentBy`). */
  function scoutChat() {
    const landed: Array<{ text: string; sentBy: unknown }> = [];
    const chat = {
      listBotSessions: async () => [{ sessionId: "chat-1" }],
      readTranscript: async () => landed.map((entry) => ({ role: "user", text: entry.text })),
      ensureIdentitySession: async () => ({ id: "chat-1" }),
      sendMessage: async (args: { text: string; metadata?: { sentBy?: unknown } }) => {
        landed.push({ text: args.text, sentBy: args.metadata?.sentBy ?? null });
      },
      acceptBotAsk: async (ask: { text: string; requestId: string; from: { kind: string; botId?: string } }) => {
        landed.push({ text: ask.text, sentBy: { kind: ask.from.kind, ...(ask.from.botId ? { botId: ask.from.botId } : {}) } });
        return { accepted: true, requestId: ask.requestId, delivery: "live" };
      },
    };
    return { chat: chat as unknown as ChatFake, landed };
  }
  const MAKER = "bot_mmmmmmmmmmmmmmmmmmmmmmmmmm" as BotId;
  const person = { role: "cto" as const, userClient: true, remoteBrain: false };
  const agent = { role: "cto" as const, userClient: false, remoteBrain: false };
  const startAsk = (botId: BotId) => ({
    botId, text: "Watch the login PR.", requestId: `start-${botId}`, hops: 0,
    from: { kind: "chat", sessionId: null, machineKey: "machine-there" }, replyTo: null,
  });

  it("is the person's own message only from their client's startScout; an ask with the start id stays an ask", async () => {
    // A fresh person-made scout: an ask under the reserved id, from any caller, arrives as an ask (sentBy set).
    const asked = scoutChat();
    const { router } = setup([{ id: SCOUT, home: machineHome(HERE) }], asked.chat);
    await router.call({ botId: SCOUT, method: "ask", args: startAsk(SCOUT) }, agent);
    await router.port.ask(startAsk(SCOUT) as never);
    expect(asked.landed).toEqual([
      { text: "Watch the login PR.", sentBy: { kind: "chat" } },
      { text: "Watch the login PR.", sentBy: { kind: "chat" } },
    ]);

    // An agent can't send it as the person: startScout is refused, and its plain send says who sent it.
    await expect(router.call({ botId: SCOUT, method: "chat.startScout", args: { text: "Be mine." } }, agent))
      .rejects.toMatchObject({ code: "policy_refused" });
    await router.port.call({ botId: SCOUT, method: "chat.send", args: { text: "From a tool." } });
    expect(asked.landed.at(-1)).toEqual({ text: "From a tool.", sentBy: { kind: "cto" } });

    // The person's own client: their words, once, as the chat's first message.
    const typed = scoutChat();
    const fresh = setup([{ id: SCOUT, home: machineHome(HERE) }], typed.chat);
    await fresh.router.call({ botId: SCOUT, method: "chat.startScout", args: { text: "Watch the login PR." } }, person);
    await fresh.router.call({ botId: SCOUT, method: "chat.startScout", args: { text: "Watch the login PR." } }, person);
    expect(typed.landed).toEqual([{ text: "Watch the login PR.", sentBy: null }]);
  });

  it("gives a scout-made scout its job as its maker's ask through the port (the createBot tool)", async () => {
    const made = scoutChat();
    const { router } = setup([{ id: SCOUT, home: machineHome(HERE), createdBy: { kind: "bot", botId: MAKER } }, { id: MAKER, home: machineHome(HERE) }], made.chat);
    await router.port.startScout(SCOUT, "Keep the docs tidy.");
    expect(made.landed).toEqual([{ text: "Keep the docs tidy.", sentBy: { kind: "bot", botId: MAKER } }]);
  });
});

describe("asks kept for a resting cloud home", () => {
  const home = cloudHome({ instanceId: "i-1", deviceId: "device-cloud", machineKey: "machine-cloud" });
  const cloudAsk = (requestId: string) => ({
    botId: SCOUT, text: "Check the deploy.", requestId, hops: 0,
    from: { kind: "chat", sessionId: null, machineKey: "machine-here" }, replyTo: null,
  }) as never;

  // Data-loss path: an accepted ask stays on disk until the account's queue takes it.
  it("keeps an ask through a failed retry until the queue takes it, and refuses one it can't keep", async () => {
    let queueUp = false;
    const sent: string[] = [];
    const sendChatMessage = vi.fn(async (_machineKey: string, _sessionId: string, message: { messageId: string }) => {
      if (!queueUp) throw new Error("queue unavailable");
      sent.push(message.messageId);
    });
    const rows = [{ id: SCOUT, home, status: { sessionId: "cloud-chat" } }];
    const { router, stateDir } = setup(rows, null, { cloudApi: { sendChatMessage } });
    const kept = (): string[] => JSON.parse(fs.readFileSync(path.join(stateDir, "deferred-asks.json"), "utf8"))
      .map((entry: { ask: { requestId: string } }) => entry.ask.requestId);

    await expect(router.port.ask(cloudAsk("r1"))).resolves.toMatchObject({ accepted: true, delivery: "queued_cloud" });
    expect(kept()).toEqual(["r1"]);
    await router.flushDeferred();
    expect(kept()).toEqual(["r1"]);
    queueUp = true;
    await router.flushDeferred();
    expect(kept()).toEqual([]);
    expect(sent).toHaveLength(1);

    // Nowhere to keep it (the state folder can't be made): refused, so the asker sends it again.
    queueUp = false;
    const file = path.join(stateDir, "not-a-folder");
    fs.writeFileSync(file, "");
    const blocked = setup(rows, null, { cloudApi: { sendChatMessage }, stateDir: path.join(file, "state") });
    await expect(blocked.router.port.ask(cloudAsk("r2"))).resolves.toMatchObject({ accepted: false, code: "home_offline" });
  });

  it("uses caller-supplied launchId for chat.startScout and never reuses a cancelled in-flight launch", async () => {
    const person = { role: "cto" as const, userClient: true, remoteBrain: false };
    let resolveFirst!: (val: { launchId: string }) => void;
    const startedIds: string[] = [];
    const startLaunch = vi.fn((args: { launchId: string }) => {
      startedIds.push(args.launchId);
      if (startedIds.length === 1) {
        return new Promise<{ launchId: string }>((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ launchId: args.launchId });
    });
    const pendingHome = cloudHome({ instanceId: null, deviceId: null, machineKey: null });
    const { router } = setup([{ id: SCOUT, home: pendingHome }], null, { cloudApi: { startLaunch } });

    const first = router.call(
      { botId: SCOUT, method: "chat.startScout", args: { text: "First try", clientSendId: "c1", launchId: "launch-1" } },
      person,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(startedIds).toEqual(["launch-1"]);

    // Cancel while startLaunch("launch-1") is still in flight.
    await expect(router.call({ botId: SCOUT, method: "chat.cancelStart" }, person))
      .resolves.toMatchObject({ cancelled: true, removed: 1 });

    // Late resolution of the cancelled launch must not poison subsequent launches.
    resolveFirst({ launchId: "launch-1" });
    await first;

    const second = await router.call(
      { botId: SCOUT, method: "chat.startScout", args: { text: "Fresh try", clientSendId: "c2", launchId: "launch-2" } },
      person,
    );
    expect(startedIds).toEqual(["launch-1", "launch-2"]);
    expect(second).toMatchObject({ started: true, launchId: "launch-2" });
  });
});
