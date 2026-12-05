import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { CLOUD_WAKE_START_MS } from "../../../../desktop/src/shared/wokenMachine";

// The network boundary only: the account directory, the account token, and
// opening a paired connection, which here is an in-memory pipe into a target
// that records what it was sent.
const target = vi.hoisted(() => ({
  received: [] as Array<{ method: string; params: Record<string, unknown> }>,
  externalWakeNotices: false,
  /** "Studio" (two checkouts of the repository): which hold the asking chat's work copy, or "refuse" (an older ADE). */
  copyRoots: {} as Record<string, string[] | "refuse">,
  /** Actions (`domain.action`) whose next call drops the connection mid-call, as a restart does; the redial then answers. */
  dropOnce: [] as string[],
  /** Every `run_ade_action` that reached a target, dropped or answered. */
  ran: [] as string[],
  /** The cloud computers' starts: when one was started (`wokeAt`), and how long it then takes to show online (null: never). */
  cloud: { wokeAt: {} as Record<string, number>, upAfterMs: {} as Record<string, number | null> },
}));

vi.mock("./sharedAccountAuthService", async (importActual) => ({
  ...(await importActual<typeof import("./sharedAccountAuthService")>()),
  getSharedAccountAuthService: () => ({
    getStatus: () => ({ signedIn: true, userId: "user-1", source: "loopback" }),
    getAccessToken: async () => "token",
  }),
  getSharedAccountDirectoryBaseUrl: () => "https://directory.invalid",
}));

vi.mock("./accountAuthService", async (importActual) => ({
  ...(await importActual<typeof import("./accountAuthService")>()),
  getSignedInAccountAccessToken: async () => "token",
}));

vi.mock("./accountMachineDirectoryService", async (importActual) => ({
  ...(await importActual<typeof import("./accountMachineDirectoryService")>()),
  AccountMachineDirectoryService: class {
    async listMachines() {
      return {
        state: "ok",
        machines: [
          {
            machineKey: "machine-b",
            deviceId: "device-b",
            name: "Mac mini",
            online: true,
            platform: "darwin",
            lastSeenAt: Date.now(),
          },
          {
            machineKey: "machine-new",
            deviceId: "device-new",
            name: "New brain",
            online: true,
            platform: "darwin",
            lastSeenAt: Date.now(),
          },
          {
            machineKey: "machine-old",
            deviceId: "device-old",
            name: "Old brain",
            online: true,
            platform: "darwin",
            lastSeenAt: Date.now(),
          },
          {
            machineKey: "machine-restarting",
            deviceId: "device-restarting",
            name: "Restarting box",
            online: true,
            platform: "linux",
            lastSeenAt: Date.now(),
          },
          {
            machineKey: "machine-studio",
            deviceId: "device-studio",
            name: "Studio",
            online: true,
            platform: "darwin",
            lastSeenAt: Date.now(),
          },
          // Sleeping cloud computers: online once started and up (`target.cloud`).
          ...([["machine-cloud", "Cloud box", "linux"], ["machine-cloud-mac", "Cloud Mac", "darwin"]] as const).map(([machineKey, name, platform]) => {
            const wokeAt = target.cloud.wokeAt[machineKey];
            const upAfter = target.cloud.upAfterMs[machineKey];
            return {
              machineKey,
              deviceId: `device-${machineKey}`,
              name,
              online: wokeAt != null && upAfter != null && Date.now() - wokeAt >= upAfter,
              platform,
              lastSeenAt: Date.now() - 3_600_000,
            };
          }),
        ],
      };
    }
    async pairListedMachine() {}
  },
}));

vi.mock("./pairedRemoteConnector", async () => {
  const { startJsonRpcServer } = await import("../../jsonrpc");
  return {
    openPairedCandidate: async (args: {
      target: { pairedMachine?: { machineKey?: string } | null };
      acceptTransport: (transport: unknown) => Promise<unknown>;
    }) => {
      const toServer = new PassThrough();
      const toClient = new PassThrough();
      const studio = args.target.pairedMachine?.machineKey === "machine-studio";
      const closeListeners: Array<(info?: { detail?: string }) => void> = [];
      // "Old brain" predates the check of `expectedRepository`; the others run a call only in a checkout they prove.
      const olderBrain = args.target.pairedMachine?.machineKey === "machine-old";
      startJsonRpcServer(async (request) => {
        const method = String(request.method ?? "");
        const params = (request.params ?? {}) as Record<string, unknown>;
        if (method === "ade/initialize") {
          return {
            runtimeInfo: { multiProject: true },
            capabilities: {
              projects: true,
              agentRemoteCallers: true,
              ...(target.externalWakeNotices ? { externalWakeNotices: true } : {}),
              ...(olderBrain ? {} : { expectedRepositoryCheck: true }),
            },
          };
        }
        if (method === "ade/initialized") return null;
        target.received.push({ method, params });
        const dropLookup = method === "projects.list" ? target.dropOnce.indexOf(method) : -1;
        if (dropLookup >= 0) {
          target.dropOnce.splice(dropLookup, 1);
          for (const listener of closeListeners) listener({ detail: "WebSocket disconnected without sending Close frame" });
          return await new Promise(() => {});
        }
        if (method === "machines.deliverWake") return "delivered";
        if (method === "projects.list") {
          if (studio) {
            return [
              { projectId: "project-main", rootPath: "/srv/repo", displayName: "repo", gitOriginUrl: "https://github.com/example/repo.git", lastOpenedAt: 2 },
              { projectId: "project-sandbox", rootPath: "/srv/sandbox/repo", displayName: "repo", gitOriginUrl: "https://github.com/example/repo.git", lastOpenedAt: 1 },
            ];
          }
          return [{ projectId: "project-b", rootPath: "/srv/repo", displayName: "repo", gitOriginUrl: "https://github.com/example/repo.git" }];
        }
        if (method === "ade/actions/call" && params.name === "run_ade_action") {
          const call = params.arguments as { domain?: string; action?: string } | undefined;
          const key = `${call?.domain}.${call?.action}`;
          target.ran.push(key);
          const drop = target.dropOnce.indexOf(key);
          if (drop >= 0) {
            target.dropOnce.splice(drop, 1);
            // The machine restarts mid-call: the connection goes, and this call never answers.
            for (const listener of closeListeners) listener({ detail: "WebSocket disconnected without sending Close frame" });
            return await new Promise(() => {});
          }
        }
        if (method === "ade/actions/call" && params.name === "find_remote_work_copy") {
          const chat = (params.remoteCaller as { chatSessionId?: string } | undefined)?.chatSessionId ?? "";
          const roots = target.copyRoots[chat] ?? [];
          if (roots === "refuse") throw new Error("Unknown ADE action: find_remote_work_copy");
          return { projectRoots: roots };
        }
        return { domain: "chat", action: "createSession", result: { id: "child-1" } };
      }, {
        onData: (cb) => toServer.on("data", cb),
        write: (data) => { toClient.write(data); },
        close: () => { toClient.end(); },
      });
      return {
        value: await args.acceptTransport({
          onData: (cb: (chunk: Buffer) => void) => toClient.on("data", cb),
          write: (data: string) => { toServer.write(data); },
          close: () => { toServer.end(); },
          onClose: (cb: (info?: { detail?: string }) => void) => { closeListeners.push(cb); },
        }),
      };
    },
  };
});

describe("agent machine bridge", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-agent-bridge-"));
  const previousHome = process.env.ADE_HOME;
  beforeAll(() => { process.env.ADE_HOME = home; });
  afterAll(() => {
    if (previousHome == null) delete process.env.ADE_HOME;
    else process.env.ADE_HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ["a child-creating request carries the wake token", "wake-token-1"],
    ["a caller that sends no token forwards none", null],
  ] as const)("forwards the caller's claim to the target: %s", async (_label, wakeToken) => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [] });
    target.received.length = 0;

    const answer = await bridge.call({
      machine: "Mac mini",
      scope: { kind: "repo", originUrl: "git@github.com:example/repo.git" },
      method: "ade/actions/call",
      params: { name: "run_ade_action", arguments: { domain: "chat", action: "createSession", args: {} } },
      caller: { chatSessionId: "chat-a", permissionLevel: "full-auto", ...(wakeToken ? { wakeToken } : {}) },
    });

    const forwarded = target.received.find((entry) => entry.method === "ade/actions/call");
    expect(forwarded?.params.projectId).toBe("project-b");
    expect(forwarded?.params.remoteCaller).toMatchObject({ chatSessionId: "chat-a", permissionLevel: "full-auto" });
    if (wakeToken) expect(forwarded?.params.remoteCaller).toMatchObject({ wakeToken });
    else expect(forwarded?.params.remoteCaller).not.toHaveProperty("wakeToken");
    expect(answer.machine).toEqual({ machineKey: "machine-b", name: "Mac mini", platform: "darwin" });
  });

  // `daex chat send <session> --machine "Mac mini"` from a checkout whose origin reads the
  // renamed address, while the Mac's checkout still reads the old one.
  it.each([
    { label: "the renamed address finds the Mac's checkout of the old one, and names the repository it means", machine: "Mac mini", originUrl: "git@github.com:example/renamed.git", found: true },
    { label: "an older brain that can't prove it gets no checkout under another address", machine: "Old brain", originUrl: "git@github.com:example/renamed.git", found: false },
    { label: "a fork with the same name does not", machine: "Mac mini", originUrl: "git@github.com:someone/repo.git", found: false },
  ])("finds a machine's copy of a renamed repository: $label", async ({ machine, originUrl, found }) => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const renamed: AccountProjectView = {
      id: "ap_1", host: "github.com", repoId: 42, repoKey: "repo:github.com/example/renamed", owner: "example", name: "renamed",
      defaultBranch: null, addedAt: 0, removedAt: null, mergedInto: null,
      aliases: ["repo:github.com/example/repo", "repo:github.com/example/renamed"], copies: [],
    };
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [], accountProjects: () => [renamed] });
    target.received.length = 0;
    const call = bridge.call({
      machine,
      scope: { kind: "repo", originUrl },
      method: "ade/actions/call",
      params: { name: "run_ade_action", arguments: { domain: "chat", action: "sendMessage", args: {} } },
      caller: { chatSessionId: "chat-a", permissionLevel: "full-auto" },
    });
    if (found) {
      await call;
      const sent = target.received.find((entry) => entry.method === "ade/actions/call")?.params;
      expect(sent?.projectId).toBe("project-b");
      // The Mac runs it only if its own proof says that checkout is this repository.
      expect(sent?.expectedRepository).toBe("repo:github.com/example/renamed");
    } else {
      await expect(call).rejects.toThrow(/doesn't have this repository/);
      expect(target.received.some((entry) => entry.method === "ade/actions/call")).toBe(false);
    }
  });

  // A cloud computer restarts for a disk grow (about 15 s) while another
  // machine's agent reads from it. A read runs again once the machine is back;
  // a write may or may not have run there, so it is never sent twice.
  it.each([
    ["a read runs again on a new connection and answers", "Mac mini", "terminal.read", "terminal", "read", 2, null],
    // A machine only this row calls, so its project lookup goes out on this connection.
    ["a read whose connection drops in the project lookup, before it is sent, answers", "Restarting box", "projects.list", "terminal", "read", 1, null],
    ["a write is not sent twice, and says it may or may not have run", "Mac mini", "chat.sendMessage", "chat", "sendMessage", 1, /may or may not have run there/],
  ] as const)("when the connection drops mid-call, %s", async (_label, machine, dropAt, domain, action, runs, refusal) => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [] });
    target.ran.length = 0;
    target.dropOnce = [dropAt];
    const call = bridge.call({
      machine,
      scope: { kind: "repo", originUrl: "git@github.com:example/repo.git" },
      method: "ade/actions/call",
      params: { name: "run_ade_action", arguments: { domain, action, args: {} } },
      caller: { chatSessionId: "chat-a" },
    });
    if (refusal) await expect(call).rejects.toThrow(refusal);
    else await expect(call).resolves.toMatchObject({ machine: { name: machine } });
    expect(target.ran.filter((key) => key === `${domain}.${action}`)).toHaveLength(runs);
    expect(target.dropOnce).toEqual([]);
  });

  // A sleeping cloud computer starts for work asked of it, and only for that: a start bills from its
  // first minute, so a read, a status poll, a background write or a turn's cleanup says it is asleep.
  it.each<[string, { method: string; scope?: "machine" | "personal"; params: Record<string, unknown>; wake?: boolean }, "machine_asleep" | "wakes"]>([
    ["daex chat list", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "chat", action: "listSessions", args: {} } } }, "machine_asleep"],
    ["daex chat read", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "chat", action: "readTranscript", args: {} } } }, "machine_asleep"],
    ["daex chat wait", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "chat", action: "waitFor", args: {} } } }, "machine_asleep"],
    ["daex terminal read", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "terminal", action: "read", args: {} } } }, "machine_asleep"],
    ["a read tool by name (listChats)", { method: "ade/actions/call", params: { name: "listChats", arguments: {} } }, "machine_asleep"],
    ["daex projects list", { method: "projects.list", scope: "machine", params: {} }, "machine_asleep"],
    ["a chat lookup", { method: "chats.locate", scope: "machine", params: { sessionId: "chat-x" } }, "machine_asleep"],
    ["a personal chat read", { method: "personalChats.call", scope: "personal", params: { action: "list", args: {} } }, "machine_asleep"],
    ["a composer keystroke (typing)", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "chat", action: "warmupModel", args: { sdkOnly: true } } } }, "machine_asleep"],
    ["a tool watched", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "work_tools", action: "noteWatching", args: { tool: "desktop" } } } }, "machine_asleep"],
    ["a tool watched, by the phone's name", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "workTools", action: "noteWatching", args: {} } } }, "machine_asleep"],
    ["a turn's device release", { method: "ade/actions/call", params: { name: "release_remote_work_devices", arguments: {} } }, "machine_asleep"],
    ["a shell start with --no-wake", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "pty", action: "create", args: {} } }, wake: false }, "machine_asleep"],
    ["a lane lookup on its own (list_lanes)", { method: "ade/actions/call", params: { name: "list_lanes", arguments: {} } }, "machine_asleep"],
    ["the defaults read on its own", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "lane", action: "getNewLaneDefaults", args: {} } } }, "machine_asleep"],
    // A do-command's own lookups carry its start (`commandStartsComputer` in the CLI), or the lookup fails it.
    ["daex chat create's lane lookup", { method: "ade/actions/call", params: { name: "list_lanes", arguments: {} }, wake: true }, "wakes"],
    ["daex lanes create --from's defaults read", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "lane", action: "getNewLaneDefaults", args: {} } }, wake: true }, "wakes"],
    ["daex chat message", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "chat", action: "sendMessage", args: {} } } }, "wakes"],
    ["daex shell start", { method: "ade/actions/call", params: { name: "run_ade_action", arguments: { domain: "pty", action: "create", args: {} } } }, "wakes"],
    ["a write tool by name (start_cli_session)", { method: "ade/actions/call", params: { name: "start_cli_session", arguments: {} } }, "wakes"],
    ["a personal chat send", { method: "personalChats.call", scope: "personal", params: { action: "send", args: {} } }, "wakes"],
  ])("a call to a sleeping cloud computer: %s", async (_label, request, expected) => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    // Not started here (the start's own wait has its own test): the call then fails as offline.
    const wakeForUse = vi.fn(async () => false);
    const asleepForUse = vi.fn(async () => true);
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [], wakeForUse, asleepForUse });
    const call = bridge.call({
      machine: "Cloud box",
      scope: request.scope === "machine" ? { kind: "machine" } : request.scope === "personal" ? { kind: "personal" } : { kind: "repo", originUrl: "git@github.com:example/repo.git" },
      method: request.method,
      params: request.params,
      caller: { chatSessionId: "chat-a" },
      ...(request.wake !== undefined ? { wake: request.wake } : {}),
    });
    if (expected === "wakes") {
      await expect(call).rejects.toMatchObject({ code: "machine_offline" });
      expect(wakeForUse).toHaveBeenCalledTimes(1);
    } else {
      await expect(call).rejects.toMatchObject({ code: "machine_asleep", message: expect.stringMatching(/is asleep.*nothing was run there/) });
      expect(wakeForUse).not.toHaveBeenCalled();
    }
  });

  // A call that starts a sleeping cloud computer waits for it as long as its kind takes to start (a Mac
  // takes minutes), says so as it waits, and when it never comes up says it was started and nothing ran.
  // Its caller (the CLI) waits the budget the bridge names for such a call, so it hears that answer.
  // The last column is how long the start request itself takes before the wait begins.
  it.each<[string, string, string, number | null, "answers" | RegExp, number]>([
    ["a Linux computer up in 30 s answers", "Cloud box", "machine-cloud", 30_000, "answers", 0],
    ["a Mac up in 3 minutes answers", "Cloud Mac", "machine-cloud-mac", 3 * 60_000, "answers", 0],
    ["a Mac that never comes up says it was started, and that nothing ran", "Cloud Mac", "machine-cloud-mac", null, /started Cloud Mac, but it didn't come online within 6 minutes, so nothing was run there/, 0],
    ["a Linux computer that never comes up says the same in its own budget", "Cloud box", "machine-cloud", null, /started Cloud box, but it didn't come online within a minute, so nothing was run there/, 0],
    ["a Mac whose start request takes its whole time, then never comes up, still answers before its caller gives up", "Cloud Mac", "machine-cloud-mac", null, /started Cloud Mac, but it didn't come online within 6 minutes, so nothing was run there/, CLOUD_WAKE_START_MS],
  ])("a call that starts a sleeping cloud computer: %s", async (_label, machine, machineKey, upAfterMs, expected, startTakesMs) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    try {
      const { createAgentMachineBridge, machineCallOuterBudgetMs } = await import("./agentMachineBridge");
      target.cloud.upAfterMs[machineKey] = upAfterMs;
      delete target.cloud.wokeAt[machineKey];
      const wakeForUse = vi.fn(async () => {
        if (startTakesMs > 0) await new Promise((resolve) => setTimeout(resolve, startTakesMs));
        target.cloud.wokeAt[machineKey] = Date.now();
        return true;
      });
      const progress: Array<{ state: string; mac: boolean }> = [];
      const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [], wakeForUse, asleepForUse: async () => true });
      let outcome: { ok: true } | { ok: false; error: Error } | null = null;
      const startedAt = Date.now();
      let answeredAt = 0;
      void bridge.call({
        machine,
        scope: { kind: "repo", originUrl: "git@github.com:example/repo.git" },
        method: "ade/actions/call",
        params: { name: "run_ade_action", arguments: { domain: "pty", action: "create", args: {} } },
        caller: { chatSessionId: "chat-a" },
        onWakeProgress: ({ state, mac }) => progress.push({ state, mac }),
      }).then(() => { outcome = { ok: true }; }, (error: Error) => { outcome = { ok: false, error }; }).finally(() => { answeredAt = Date.now(); });
      // The clock moves a second at a time; the paired pipe answers on the real event loop in between.
      for (let step = 0; step < 20 * 60 && !outcome; step += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(wakeForUse).toHaveBeenCalledTimes(1);
      expect(answeredAt - startedAt).toBeLessThan(machineCallOuterBudgetMs({ mayWake: true }));
      expect(progress[0]).toEqual({ state: "starting", mac: machine === "Cloud Mac" });
      if (expected === "answers") {
        expect(outcome).toEqual({ ok: true });
        expect(progress.at(-1)?.state).toBe("online");
      } else {
        expect(outcome).toMatchObject({ ok: false, error: { code: "machine_wake_timeout", message: expect.stringMatching(expected) } });
        expect((outcome as unknown as { error: Error }).error.message).not.toMatch(/Nothing was sent/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a secret-bearing action before anything is sent", async () => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [] });
    target.received.length = 0;
    await expect(bridge.call({
      machine: "Mac mini",
      scope: { kind: "repo", originUrl: "git@github.com:example/repo.git" },
      method: "ade/actions/call",
      params: { name: "run_ade_action", arguments: { domain: "account_vault", action: "get", args: {} } },
      caller: { chatSessionId: "chat-a" },
    })).rejects.toThrow(/returns secrets/);
    expect(target.received).toHaveLength(0);
  });

  // A notice ("the child waits on the user") is not a finished turn: a brain
  // older than the field would file it as one and close the parent's card. A
  // target advertises the capability in its handshake; an older one gets
  // nothing at all, and the sender still counts it delivered so the outbox
  // does not retry a notice that can never be understood.
  it("sends an awaiting-user notice only to a brain that advertises it", async () => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [] });
    const notice = {
      parentChatSessionId: "chat-a",
      wakeToken: "wake-token-1",
      wake: { childSessionId: "child-1", notice: "awaiting_user" },
    };
    const delivered = () => target.received.filter((entry) => entry.method === "machines.deliverWake");
    target.received.length = 0;

    target.externalWakeNotices = true;
    expect(await bridge.deliverWake("machine-new", notice)).toBe("delivered");
    expect(delivered()).toHaveLength(1);

    // A different machine key, so this is its own handshake and not the one
    // connection above (the pool keeps one connection per machine).
    target.externalWakeNotices = false;
    expect(await bridge.deliverWake("machine-old", notice)).toBe("delivered");
    expect(delivered()).toHaveLength(1);

    // A deleted/removed machine confirmed absent from the account returns
    // `parent_gone` immediately instead of throwing and retrying every minute.
    expect(await bridge.deliverWake("machine-deleted-forever", notice)).toBe("parent_gone");
  });

  // A subagent's report is what its parent waits on: a parent on a sleeping
  // cloud computer is started for it, as a send would be. An offline laptop is
  // not a computer to start, and a start the account refuses is no crash: both
  // are "failed", and the outbox tries again later.
  it.each<[string, string, string, "starts" | "not_cloud" | "refused", string]>([
    ["a sleeping Linux parent is started, and gets the report", "machine-cloud", "linux", "starts", "delivered"],
    ["a sleeping Mac parent is started (minutes), and gets the report", "machine-cloud-mac", "mac", "starts", "delivered"],
    ["an offline machine that is no cloud computer is left alone", "machine-cloud", "linux", "not_cloud", "failed"],
    ["a start the account refuses (credits, the cap) fails the try", "machine-cloud-mac", "mac", "refused", "failed"],
  ])("a report to a parent on an offline machine: %s", async (_label, machineKey, kind, wake, expected) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    try {
      const { createAgentMachineBridge } = await import("./agentMachineBridge");
      target.cloud.upAfterMs[machineKey] = kind === "mac" ? 3 * 60_000 : 30_000;
      delete target.cloud.wokeAt[machineKey];
      const wakeForUse = vi.fn(async () => {
        if (wake === "refused") throw new Error("Out of credits.");
        if (wake === "not_cloud") return false;
        target.cloud.wokeAt[machineKey] = Date.now();
        return true;
      });
      const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [], wakeForUse });
      target.received.length = 0;
      let outcome: string | null = null;
      void bridge.deliverWake(machineKey, { parentChatSessionId: "chat-a", wakeToken: "wake-token-1", wake: { childSessionId: "child-1" } })
        .then((result) => { outcome = result; }, (error: Error) => { outcome = `threw ${error.message}`; });
      for (let step = 0; step < 10 * 60 && !outcome; step += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(outcome).toBe(expected);
      expect(wakeForUse).toHaveBeenCalledTimes(1);
      expect(target.received.filter((entry) => entry.method === "machines.deliverWake")).toHaveLength(expected === "delivered" ? 1 : 0);
    } finally {
      vi.useRealTimers();
    }
  });

  // A machine with two checkouts of the repository (`~/ADE` and a sandbox
  // clone): a chat's calls land in the one holding its work copy there, and
  // stay there, so the pick never moves with "last opened" and splits the
  // chat's work into a second copy.
  it("lands a chat's calls in the checkout holding its work copy, and keeps that pick", async () => {
    const { createAgentMachineBridge } = await import("./agentMachineBridge");
    const bridge = createAgentMachineBridge({ appVersion: "test", projectRoots: () => [] });
    const callFrom = async (chatSessionId: string) => {
      target.received.length = 0;
      await bridge.call({
        machine: "Studio",
        scope: { kind: "repo", originUrl: "git@github.com:example/repo.git" },
        method: "ade/actions/call",
        params: { name: "run_ade_action", arguments: { domain: "lane", action: "list", args: {} } },
        caller: { chatSessionId },
      });
      const calls = target.received.filter((entry) => entry.method === "ade/actions/call");
      return {
        landedIn: calls.find((entry) => entry.params.name === "run_ade_action")?.params.projectId,
        asked: calls.filter((entry) => entry.params.name === "find_remote_work_copy").length,
      };
    };

    // Its copy is in the sandbox, not the checkout opened last.
    target.copyRoots["chat-copy"] = ["/srv/sandbox/repo"];
    expect(await callFrom("chat-copy")).toEqual({ landedIn: "project-sandbox", asked: 1 });
    // Kept: not asked again, even once the other checkout holds a copy too.
    target.copyRoots["chat-copy"] = ["/srv/repo", "/srv/sandbox/repo"];
    expect(await callFrom("chat-copy")).toEqual({ landedIn: "project-sandbox", asked: 0 });

    // An older ADE there has no such lookup: the usual pick, kept from then on.
    target.copyRoots["chat-old"] = "refuse";
    expect(await callFrom("chat-old")).toEqual({ landedIn: "project-main", asked: 1 });
    expect(await callFrom("chat-old")).toEqual({ landedIn: "project-main", asked: 0 });
  });
});
