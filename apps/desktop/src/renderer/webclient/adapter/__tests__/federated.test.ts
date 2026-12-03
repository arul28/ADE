/* @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding } from "../../../../shared/types";
import type { BrowserAccountClient } from "../../account/client";
import type { AdeSyncClient } from "../../sync";
import type { WebMachineSessionManager } from "../../workspace/WebMachineSessionManager";
import { createFederatedWebAdapter } from "../federated";
import { createReconnectHold } from "../reconnectHold";
import type * as WebCloudMachines from "../../workspace/webCloudMachines";
import { noteCloudLaneMachines } from "../../../state/adeCloudLaneIndex";
import type { CloudMachine } from "../../../../shared/adeCloud";
import { ADE_CLOUD_MACHINE_ID } from "../../../../shared/adeCloud/binding";

const adapters = vi.hoisted(() => new Map<object, {
  ade: Window["ade"];
  bindProject: ReturnType<typeof vi.fn>;
  replaceProject: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}>());

vi.mock("../index", () => ({
  // A client no test registered (an account-answered stand-in) gets a fresh fake.
  createAdeWebAdapter: (client: object) => adapters.get(client) ?? fakeAdapter("account-answered").adapter,
}));

// The wake goes through a connected computer's sync client; a test holds it open.
const cloudWake = vi.hoisted(() => ({ wake: vi.fn((): Promise<void> => Promise.resolve()) }));
vi.mock("../../workspace/webCloudMachines", async (importOriginal) => ({
  ...(await importOriginal<typeof WebCloudMachines>()),
  wakeWebCloudMachine: cloudWake.wake,
}));

function fakeAdapter(label: string) {
  const createDraft = vi.fn(async () => ({ id: label }));
  const onAgentChatEvent = vi.fn(() => () => {});
  // A realistic subscription: it delivers to live listeners and stops when the
  // unsubscribe it handed back is called.
  const laneListeners = new Set<(event: unknown) => void>();
  const laneDetach = vi.fn();
  const onLanesChanged = vi.fn((listener: (event: unknown) => void) => {
    laneListeners.add(listener);
    return () => {
      laneDetach();
      laneListeners.delete(listener);
    };
  });
  const navigationListeners = new Set<(request: unknown) => void>();
  const onNavigate = vi.fn((listener: (request: unknown) => void) => {
    navigationListeners.add(listener);
    return () => navigationListeners.delete(listener);
  });
  const stageFile = vi.fn(async () => ({ operationId: label, preHeadSha: null, postHeadSha: null }));
  const getChanges = vi.fn(async () => ({ files: [] }));
  const terminalList = vi.fn(async () => []);
  const adapter = {
    ade: {
      app: { onNavigate },
      project: {},
      remoteRuntime: {},
      lanes: { onChanged: onLanesChanged },
      git: { stageFile },
      diff: { getChanges },
      terminal: { list: terminalList },
      agentChat: {
        onEvent: onAgentChatEvent,
        drafts: {
          create: createDraft,
          delete: vi.fn(async () => true),
          list: vi.fn(async () => []),
        },
      },
    } as unknown as Window["ade"],
    bindProject: vi.fn(),
    replaceProject: vi.fn(),
    dispose: vi.fn(),
  };
  return {
    adapter,
    createDraft,
    stageFile,
    getChanges,
    terminalList,
    onAgentChatEvent,
    onNavigate,
    onLanesChanged,
    laneDetach,
    laneListenerCount: () => laneListeners.size,
    emitLaneChange(event: unknown) {
      for (const listener of laneListeners) listener(event);
    },
    emitNavigate(request: unknown) {
      for (const listener of navigationListeners) listener(request);
    },
  };
}

function binding(targetId: string): Extract<OpenProjectBinding, { kind: "remote" }> {
  return {
    kind: "remote",
    key: `remote:${targetId}:project-${targetId}`,
    targetId,
    runtimeName: targetId,
    projectId: `project-${targetId}`,
    rootPath: `/repos/${targetId}`,
    displayName: targetId,
  };
}

function managerFixture() {
  const fallbackClient = {} as AdeSyncClient;
  const clientA = {} as AdeSyncClient;
  const clientB = {} as AdeSyncClient;
  const fallback = fakeAdapter("fallback");
  const targetA = fakeAdapter("machine-a");
  const targetB = fakeAdapter("machine-b");
  adapters.set(fallbackClient, fallback.adapter);
  adapters.set(clientA, targetA.adapter);
  adapters.set(clientB, targetB.adapter);
  const clients = new Map([
    ["machine-a", clientA],
    ["machine-b", clientB],
  ]);
  const sessions = ["machine-a", "machine-b"].map((targetId) => ({
    targetId,
    environment: {
      envId: targetId,
      machineName: targetId,
      addressCandidates: [],
    },
    state: "live" as const,
    projects: [{
      id: `project-${targetId}`,
      displayName: targetId,
      rootPath: `/repos/${targetId}` as string | null,
      defaultBaseRef: "main",
      lastOpenedAt: null,
      laneCount: 0,
      isAvailable: true,
      isCached: true,
      isOpen: true,
    }],
    activeProjectId: `project-${targetId}`,
  }));
  const listeners = new Set<(snapshot: { sessions: typeof sessions }) => void>();
  const invalidationListeners = new Set<(event: {
    targetId: string;
    reason: "auth_failed";
  }) => void | Promise<void>>();
  const manager = {
    subscribe: vi.fn((listener: (snapshot: { sessions: typeof sessions }) => void) => {
      listeners.add(listener);
      listener({ sessions });
      return () => listeners.delete(listener);
    }),
    getConnectionSnapshot: vi.fn(() => ({
      connections: [],
      connectedCount: 0,
      updatedAt: 0,
    })),
    getClient: vi.fn((targetId: string) => clients.get(targetId) ?? null),
    getCatalog: vi.fn((targetId: string) => (
      sessions.find((entry) => entry.targetId === targetId)?.projects ?? []
    )),
    getSnapshot: vi.fn(() => ({ sessions })),
    getSession: vi.fn((targetId: string) => sessions.find((entry) => entry.targetId === targetId) ?? null),
    connectEnvironment: vi.fn(async (targetId: string) => (
      sessions.find((entry) => entry.targetId === targetId)
    )),
    openProject: vi.fn(async (targetId: string, projectId: string) => {
      const session = sessions.find((entry) => entry.targetId === targetId)!;
      const project = session.projects.find((entry) => entry.id === projectId);
      if (!project) throw new Error("Project not found");
      // The host opens the project, so its session reports it as active and
      // broadcasts a snapshot — exactly what the real manager does.
      session.activeProjectId = projectId;
      for (const listener of listeners) listener({ sessions });
      return { session, project };
    }),
    park: vi.fn(async () => undefined),
    forgetEnvironment: vi.fn(async () => undefined),
    setProtectedTargetId: vi.fn(),
    subscribeEnvironmentInvalidation: vi.fn((listener: (event: {
      targetId: string;
      reason: "auth_failed";
    }) => void | Promise<void>) => {
      invalidationListeners.add(listener);
      return () => invalidationListeners.delete(listener);
    }),
    listEnvironments: vi.fn(() => []),
  } as unknown as WebMachineSessionManager;
  return {
    manager,
    fallbackClient,
    fallback,
    clientA,
    targetA,
    targetB,
    sessions,
    emitSnapshot() {
      for (const listener of listeners) listener({ sessions });
    },
    /**
     * What a reconnect looks like from the federated adapter's side: the
     * manager hands out a brand-new client object for the same machine, so
     * every adapter built on the old one is stale. Returns the fresh machine's
     * fake adapter so a test can assert what re-attached to it.
     */
    reconnect(targetId: string) {
      const client = {} as AdeSyncClient;
      const replacement = fakeAdapter(`${targetId}-reconnected`);
      adapters.set(client, replacement.adapter);
      clients.set(targetId, client);
      for (const listener of listeners) listener({ sessions });
      return replacement;
    },
    /** Drops a machine's client entirely, as an offline machine would. */
    disconnect(targetId: string) {
      clients.delete(targetId);
      for (const listener of listeners) listener({ sessions });
    },
    async emitInvalidation(targetId: string) {
      await Promise.all([...invalidationListeners].map((listener) => listener({
        targetId,
        reason: "auth_failed",
      })));
    },
  };
}

// The adapter reads the account machines (their keys) and follows changes.
const accountClient = { getSnapshot: () => ({ machines: [] }), onMachinesChanged: () => () => {} } as unknown as BrowserAccountClient;

afterEach(() => {
  localStorage.clear();
  adapters.clear();
});

describe("createFederatedWebAdapter", () => {
  it("routes nested pinned operations to their bound machine after another tab activates", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "pinned-routing",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");

    await federated.ade.agentChat.drafts.create(
      { text: "keep this on A", attachments: [] },
      bindingA,
    );

    expect(fixture.targetA.createDraft).toHaveBeenCalledOnce();
    expect(fixture.targetB.createDraft).not.toHaveBeenCalled();
  });

  it("routes pinned git, diff and terminal calls to the pinned machine, not the displayed one", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "pinned-git-routing",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");

    await federated.ade.git.stageFile({ laneId: "lane-1", path: "a.ts" }, bindingA);
    await federated.ade.diff.getChanges({ laneId: "lane-1" }, bindingA);
    await federated.ade.terminal.list({ laneId: "lane-1" }, bindingA);

    expect(fixture.targetA.stageFile).toHaveBeenCalledOnce();
    expect(fixture.targetA.getChanges).toHaveBeenCalledOnce();
    expect(fixture.targetA.terminalList).toHaveBeenCalledOnce();
    expect(fixture.targetB.stageFile).not.toHaveBeenCalled();
    expect(fixture.targetB.getChanges).not.toHaveBeenCalled();
    expect(fixture.targetB.terminalList).not.toHaveBeenCalled();
  });

  // A desktop-local pin names a runtime no web adapter can reach, so the
  // federation must not guess a machine for it. It lands on the displayed
  // adapter, whose own guard (see runtimePinGuard.test.ts) refuses it loudly
  // rather than serving another machine's repository.
  it("never routes a desktop-local pin to a machine adapter", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "local-pin-routing",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");

    await federated.ade.git.stageFile({ laneId: "lane-1", path: "a.ts" }, {
      kind: "local",
      key: "local:/repos/machine-a",
      rootPath: "/repos/machine-a",
      displayName: "machine-a",
    } as OpenProjectBinding);

    expect(fixture.targetA.stageFile).not.toHaveBeenCalled();
    expect(fixture.targetB.stageFile).toHaveBeenCalledOnce();
  });

  it("keeps delayed pinned operations bound to their project on the same machine", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "same-machine-routing",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    fixture.sessions[0].projects.push({
      ...fixture.sessions[0].projects[0],
      id: "project-machine-a-next",
      displayName: "Next project",
      rootPath: "/repos/machine-a-next",
    });
    const nextProjectAdapter = fakeAdapter("machine-a-next");
    adapters.set(fixture.clientA, nextProjectAdapter.adapter);
    await federated.openProject("machine-a", "project-machine-a-next");

    await federated.ade.agentChat.drafts.create(
      { text: "keep this on the first project", attachments: [] },
      bindingA,
    );

    expect(fixture.targetA.createDraft).toHaveBeenCalledOnce();
    expect(nextProjectAdapter.createDraft).not.toHaveBeenCalled();
  });

  it("finds a pinned binding before trailing call options", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "second-last-binding",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");
    const listener = vi.fn();

    (federated.ade.agentChat.onEvent as unknown as (
      listener: () => void,
      binding: OpenProjectBinding,
      options: { forcePinned: boolean },
    ) => () => void)(listener, bindingA, { forcePinned: true });

    expect(fixture.targetA.onAgentChatEvent).toHaveBeenCalledWith(
      listener,
      bindingA,
      { forcePinned: true },
    );
    expect(fixture.targetB.onAgentChatEvent).not.toHaveBeenCalled();
  });

  it.each([
    ["usage", "getAdeStats"],
    ["cloudAccess", "read"],
    ["cloud", "listMachines"],
    ["cloud", "machineAction"],
  ] as const)("sends the account-wide %s.%s to a connected computer while the displayed one is down", async (namespace, member) => {
    const fixture = managerFixture();
    (fixture.fallbackClient as unknown as { getStatus: () => unknown }).getStatus = () => ({ state: "disconnected" });
    vi.mocked(fixture.manager.getConnectionSnapshot).mockReturnValue({
      connections: [{ state: "connected", target: { id: "machine-b" } }],
      connectedCount: 1,
      updatedAt: 0,
    } as unknown as ReturnType<WebMachineSessionManager["getConnectionSnapshot"]>);
    const onDown = vi.fn(async () => "from the computer that dropped");
    const onB = vi.fn(async () => "from machine-b");
    const surface = (adapter: { ade: Window["ade"] }, fn: typeof onDown) => {
      (adapter.ade as unknown as Record<string, unknown>)[namespace] = { [member]: fn };
    };
    surface(fixture.fallback.adapter, onDown);
    surface(fixture.targetB.adapter, onB);
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: `account-wide-${namespace}-${member}`,
      fallbackClient: fixture.fallbackClient,
    });

    const call = (federated.ade as unknown as Record<string, Record<string, () => Promise<unknown>>>)[namespace][member];
    await expect(call()).resolves.toBe("from machine-b");
    expect(onDown).not.toHaveBeenCalled();
  });

  it("invokes proxied subscription functions without resolving their apply member", () => {
    const fixture = managerFixture();
    const unsubscribe = vi.fn();
    const onUpdate = new Proxy(vi.fn(() => unsubscribe), {
      get(target, property, receiver) {
        if (property === "apply") return vi.fn(async () => null);
        return Reflect.get(target, property, receiver);
      },
    });
    fixture.targetA.adapter.ade.usage = {
      onUpdate,
    } as unknown as Window["ade"]["usage"];
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "proxied-subscription",
      fallbackClient: fixture.fallbackClient,
    });

    return federated.openProject("machine-a", "project-machine-a").then(() => {
      const result = federated.ade.usage.onUpdate(vi.fn());
      expect(onUpdate).toHaveBeenCalledOnce();
      // Unpinned subscriptions come back wrapped so they can follow the
      // displayed adapter, so this is the adapter's own unsubscribe reached
      // through that wrapper rather than the identical function object.
      expect(typeof result).toBe("function");
      (result as unknown as () => void)();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });
  });

  it("forwards navigation only from the displayed adapter across surface switches", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "active-navigation",
      fallbackClient: fixture.fallbackClient,
    });
    const listener = vi.fn();
    const dispose = federated.ade.app.onNavigate!(listener);

    await federated.openProject("machine-a", "project-machine-a");
    fixture.targetA.emitNavigate({ path: "/lanes" });
    federated.activateHub();
    fixture.targetA.emitNavigate({ path: "/files" });
    fixture.fallback.emitNavigate({ path: "/hub" });
    await federated.openProject("machine-b", "project-machine-b");
    fixture.fallback.emitNavigate({ path: "/settings" });
    fixture.targetB.emitNavigate({ path: "/work" });

    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenNthCalledWith(1, { path: "/lanes" });
    expect(listener).toHaveBeenNthCalledWith(2, { path: "/hub" });
    expect(listener).toHaveBeenNthCalledWith(3, { path: "/work" });
    expect(fixture.fallback.onNavigate).toHaveBeenCalledTimes(2);
    expect(fixture.targetA.onNavigate).toHaveBeenCalledOnce();
    expect(fixture.targetB.onNavigate).toHaveBeenCalledOnce();

    dispose();
    fixture.targetB.emitNavigate({ path: "/history" });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("reports lifecycle ownership from the displayed project or Chats adapter", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "displayed-target",
      fallbackClient: fixture.fallbackClient,
    });

    expect(federated.getDisplayedTargetId()).toBeNull();
    await federated.openProject("machine-a", "project-machine-a");
    expect(federated.getDisplayedTargetId()).toBe("machine-a");
    federated.activateHub();
    expect(federated.getDisplayedTargetId()).toBeNull();
    await federated.activateChats("machine-b");
    expect(federated.getDisplayedTargetId()).toBe("machine-b");
  });

  it("restores machine-scoped Chats without reopening the previous project", async () => {
    const fixture = managerFixture();
    const first = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "chats-restore",
      fallbackClient: fixture.fallbackClient,
    });
    await first.openProject("machine-a", "project-machine-a");
    await first.activateChats("machine-b");
    first.dispose();

    const restored = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "chats-restore",
      fallbackClient: fixture.fallbackClient,
    });

    await expect(restored.restore()).resolves.toBe("chats");
    expect(fixture.targetB.adapter.bindProject).toHaveBeenLastCalledWith(null);
    expect(restored.getActiveBinding()).toBeNull();
  });

  it("keeps the Hub as the foreground surface across reloads", async () => {
    const fixture = managerFixture();
    const first = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "hub-restore",
      fallbackClient: fixture.fallbackClient,
    });
    await first.openProject("machine-a", "project-machine-a");
    first.activateHub();
    first.dispose();

    const restored = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "hub-restore",
      fallbackClient: fixture.fallbackClient,
    });

    await expect(restored.restore()).resolves.toBeNull();
  });

  it("rebinds the active surface when its host changes project", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "host-boundary",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    const session = fixture.sessions[0];
    session.projects.push({
      ...session.projects[0],
      id: "project-machine-a-next",
      displayName: "Next project",
      rootPath: "/repos/machine-a-next",
    });
    session.activeProjectId = "project-machine-a-next";

    fixture.emitSnapshot();

    expect(fixture.targetA.adapter.bindProject).toHaveBeenLastCalledWith(
      {
        rootPath: "/repos/machine-a-next",
        displayName: "Next project",
        baseRef: "main",
      },
      "project-machine-a-next",
    );
    expect(federated.getActiveBinding()?.projectId).toBe("project-machine-a-next");
  });

  it("uses a stable remote identity when a project has no root path", async () => {
    const fixture = managerFixture();
    fixture.sessions[0].projects[0].rootPath = null;
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "rootless-project",
      fallbackClient: fixture.fallbackClient,
    });

    const opened = await federated.openProject("machine-a", "project-machine-a");

    expect(opened.rootPath).toBe("remote:project-machine-a");
    expect(fixture.targetA.adapter.bindProject).toHaveBeenLastCalledWith(
      {
        rootPath: "remote:project-machine-a",
        displayName: "machine-a",
        baseRef: "main",
      },
      "project-machine-a",
    );
  });

  it("disposes project adapters after their persisted binding closes", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "closed-binding-disposal",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    const bindingB = await federated.openProject("machine-b", "project-machine-b");

    await federated.ade.app.setWindowProjectBindings!([bindingB]);

    expect(fixture.targetA.adapter.dispose).toHaveBeenCalledOnce();
    expect(fixture.targetB.adapter.dispose).not.toHaveBeenCalled();
    expect(federated.getOpenBindings()).toEqual([bindingB]);

    federated.dispose();
    expect(fixture.targetA.adapter.dispose).toHaveBeenCalledOnce();
    expect(fixture.targetB.adapter.dispose).toHaveBeenCalledOnce();
  });

  it("forgets machine bindings and persists the Hub as the active surface", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "forgotten-machine",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    federated.setSelectedHubTargetId("machine-a");
    const bindingListener = vi.fn();
    federated.ade.app.onProjectBindingChanged!(bindingListener);

    await federated.forgetEnvironment("machine-a");

    expect(fixture.manager.forgetEnvironment).toHaveBeenCalledWith("machine-a");
    expect(federated.getOpenBindings()).toEqual([]);
    expect(federated.getActiveBinding()).toBeNull();
    expect(federated.getSelectedHubTargetId()).toBeNull();
    expect(bindingListener).toHaveBeenLastCalledWith(null);
    expect(fixture.targetA.adapter.dispose).toHaveBeenCalledOnce();

    const persisted = JSON.parse(
      localStorage.getItem("ade-web:workspace:v1:forgotten-machine") ?? "null",
    );
    expect(persisted).toMatchObject({
      openBindings: [],
      activeBindingKey: null,
      activeSurface: "hub",
      selectedHubTargetId: null,
    });

    federated.dispose();
    const restored = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "forgotten-machine",
      fallbackClient: fixture.fallbackClient,
    });
    await expect(restored.restore()).resolves.toBeNull();
    expect(restored.getOpenBindings()).toEqual([]);
  });

  it("routes authentication invalidation through federated binding cleanup", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "auth-invalidated-machine",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");

    await fixture.emitInvalidation("machine-a");

    expect(fixture.manager.forgetEnvironment).toHaveBeenCalledWith("machine-a");
    expect(federated.getOpenBindings()).toEqual([]);
    expect(federated.getActiveBinding()).toBeNull();
    expect(fixture.targetA.adapter.dispose).toHaveBeenCalledOnce();
  });

  it("leaves the other tab's machine binding untouched when a tab is activated", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "cross-tab-binding",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    const bindingB = await federated.openProject("machine-b", "project-machine-b");
    fixture.emitSnapshot();
    await federated.openProject("machine-a", "project-machine-a");
    fixture.emitSnapshot();

    expect(federated.getOpenBindings()).toEqual([bindingA, bindingB]);
    expect(federated.getActiveBinding()).toEqual(bindingA);
    expect(
      JSON.parse(localStorage.getItem("ade-web:workspace:v1:cross-tab-binding") ?? "null"),
    ).toMatchObject({
      openBindings: [
        { key: bindingA.key, targetId: "machine-a", projectId: "project-machine-a" },
        { key: bindingB.key, targetId: "machine-b", projectId: "project-machine-b" },
      ],
      activeBindingKey: bindingA.key,
    });
  });

  it("resolves a shared checkout path to the machine its open tab is bound to", async () => {
    const fixture = managerFixture();
    // The same path exists on both machines, and machine-b is the most recently
    // used one, so a path-only lookup would hand tab A to machine-b.
    fixture.sessions[1].projects.push({
      ...fixture.sessions[1].projects[0],
      id: "project-machine-b-clone",
      displayName: "Clone",
      rootPath: "/repos/machine-a",
    });
    fixture.sessions.reverse();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "path-machine-pinning",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");

    await federated.ade.project.switchToPath("/repos/machine-a");

    expect(fixture.manager.openProject).toHaveBeenLastCalledWith(
      "machine-a",
      "project-machine-a",
    );
    expect(federated.getActiveBinding()).toEqual(bindingA);
  });

  it("ignores a host project report that lands while another tab is activating", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "activation-race",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    // Machine A's host moves on to another project just as the user activates
    // the tab living on machine B.
    fixture.sessions[0].projects.push({
      ...fixture.sessions[0].projects[0],
      id: "project-machine-a-next",
      displayName: "Next project",
      rootPath: "/repos/machine-a-next",
    });
    (fixture.manager.openProject as unknown as {
      mockImplementationOnce: (impl: (targetId: string, projectId: string) => Promise<unknown>) => void;
    }).mockImplementationOnce(async (targetId: string, projectId: string) => {
      fixture.sessions[0].activeProjectId = "project-machine-a-next";
      fixture.emitSnapshot();
      const session = fixture.sessions.find((entry) => entry.targetId === targetId)!;
      session.activeProjectId = projectId;
      return { session, project: session.projects.find((entry) => entry.id === projectId) };
    });

    const bindingB = await federated.openProject("machine-b", "project-machine-b");

    expect(federated.getActiveBinding()).toEqual(bindingB);
    expect(federated.getOpenBindings().map((entry) => entry.key)).toEqual([
      "remote:machine-a:project-machine-a",
      bindingB.key,
    ]);
  });

  it("routes non-overridden project members to the displayed machine, not the fallback", async () => {
    const fixture = managerFixture();
    const fallbackOpenRepo = vi.fn(async () => null);
    const openRepoA = vi.fn(async () => null);
    const openRepoB = vi.fn(async () => null);
    (fixture.fallback.adapter.ade.project as Record<string, unknown>).openRepo = fallbackOpenRepo;
    (fixture.targetA.adapter.ade.project as Record<string, unknown>).openRepo = openRepoA;
    (fixture.targetB.adapter.ade.project as Record<string, unknown>).openRepo = openRepoB;
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "namespace-routing",
      fallbackClient: fixture.fallbackClient,
    });

    await federated.openProject("machine-a", "project-machine-a");
    await federated.openProject("machine-b", "project-machine-b");
    await (federated.ade.project as unknown as {
      openRepo: (args: { rootPath: string }) => Promise<unknown>;
    }).openRepo({ rootPath: "/repos/machine-b" });

    // The fallback adapter shares `fallbackClient` with the first machine that
    // connects, so a fallback-routed project switch lands on that machine.
    expect(fallbackOpenRepo).not.toHaveBeenCalled();
    expect(openRepoA).not.toHaveBeenCalled();
    expect(openRepoB).toHaveBeenCalledOnce();
  });

  it("sends no command to the machine being left when another tab is activated", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "no-departing-command",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    (fixture.manager.openProject as unknown as { mockClear: () => void }).mockClear();

    await federated.openProject("machine-b", "project-machine-b");
    fixture.emitSnapshot();

    expect(fixture.manager.openProject).toHaveBeenCalledOnce();
    expect(fixture.manager.openProject).toHaveBeenCalledWith(
      "machine-b",
      "project-machine-b",
    );
    expect(fixture.sessions[0].activeProjectId).toBe("project-machine-a");
    expect(
      federated.getOpenBindings().find((entry) => entry.targetId === "machine-a"),
    ).toEqual(bindingA);
  });

  it("moves an unpinned subscription to the newly displayed adapter on a tab switch", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "durable-subscriptions",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    const events: string[] = [];
    const unsubscribe = (federated.ade as unknown as {
      lanes: { onChanged: (listener: (event: string) => void) => () => void };
    }).lanes.onChanged((event) => events.push(event));

    fixture.targetA.emitLaneChange("from-a");
    await federated.openProject("machine-b", "project-machine-b");
    // A is left behind: detached there, attached on B, and the caller's own
    // unsubscribe still works against whichever adapter currently holds it.
    fixture.targetA.emitLaneChange("stale-a");
    fixture.targetB.emitLaneChange("from-b");

    expect(events).toEqual(["from-a", "from-b"]);
    expect(fixture.targetA.laneListenerCount()).toBe(0);
    expect(fixture.targetB.laneListenerCount()).toBe(1);

    unsubscribe();
    fixture.targetB.emitLaneChange("after-unsubscribe");
    expect(events).toEqual(["from-a", "from-b"]);
    expect(fixture.targetB.laneListenerCount()).toBe(0);
  });

  it("re-attaches the displayed project to its own machine after that machine reconnects", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "reconnect-restore",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    const events: string[] = [];
    (federated.ade as unknown as {
      lanes: { onChanged: (listener: (event: string) => void) => () => void };
    }).lanes.onChanged((event) => events.push(event));

    const reconnected = fixture.reconnect("machine-a");

    // The tab still belongs to machine-a, so it must follow that machine's new
    // client — not strand itself on the fallback (the first-connected machine).
    expect(federated.getDisplayedTargetId()).toBe("machine-a");
    expect(reconnected.laneListenerCount()).toBe(1);
    expect(fixture.fallback.laneListenerCount()).toBe(0);
    reconnected.emitLaneChange("after-reconnect");
    expect(events).toEqual(["after-reconnect"]);
  });

  it("restores the displayed project on the later snapshot that brings its machine back", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "offline-restore",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");

    fixture.disconnect("machine-a");
    expect(federated.getDisplayedTargetId()).toBe(null);

    const reconnected = fixture.reconnect("machine-a");
    expect(federated.getDisplayedTargetId()).toBe("machine-a");
    expect(reconnected.adapter.bindProject).toHaveBeenCalled();
  });

  it("never moves a subscription pinned to a binding", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "pinned-subscriptions-stay",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    const listener = vi.fn();
    (federated.ade.agentChat.onEvent as unknown as (
      listener: () => void,
      binding: typeof bindingA,
    ) => () => void)(listener, bindingA);

    await federated.openProject("machine-b", "project-machine-b");

    expect(fixture.targetA.onAgentChatEvent).toHaveBeenCalledOnce();
    expect(fixture.targetB.onAgentChatEvent).not.toHaveBeenCalled();
  });

  it("keeps a pinned subscription on its own machine across reconnects, once, until it is unsubscribed", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "pinned-subscriptions-reconnect",
      fallbackClient: fixture.fallbackClient,
    });
    const bindingA = await federated.openProject("machine-a", "project-machine-a");
    const listener = vi.fn();
    const unsubscribe = (federated.ade.agentChat.onEvent as unknown as (
      listener: () => void,
      binding: typeof bindingA,
    ) => () => void)(listener, bindingA);
    expect(fixture.targetA.onAgentChatEvent).toHaveBeenCalledOnce();

    // The machine's client is replaced: the feed attaches to the new one, once,
    // and more snapshots of the same client attach nothing more.
    const second = fixture.reconnect("machine-a");
    fixture.emitSnapshot();
    expect(second.onAgentChatEvent).toHaveBeenCalledOnce();
    expect((second.onAgentChatEvent.mock.calls[0] as unknown[])[0]).toBe(listener);

    // Gone, then back: it waits detached and attaches to the client that arrives.
    fixture.disconnect("machine-a");
    const third = fixture.reconnect("machine-a");
    expect(third.onAgentChatEvent).toHaveBeenCalledOnce();
    expect(second.onAgentChatEvent).toHaveBeenCalledOnce();

    unsubscribe();
    const fourth = fixture.reconnect("machine-a");
    expect(fourth.onAgentChatEvent).not.toHaveBeenCalled();
  });

  it("releases every durable subscription when the workspace is disposed", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "durable-disposal",
      fallbackClient: fixture.fallbackClient,
    });
    await federated.openProject("machine-a", "project-machine-a");
    (federated.ade as unknown as {
      lanes: { onChanged: (listener: () => void) => () => void };
    }).lanes.onChanged(vi.fn());

    federated.dispose();

    expect(fixture.targetA.laneListenerCount()).toBe(0);
  });

  it("protects the federated project target from automatic session parking", async () => {
    const fixture = managerFixture();
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient,
      accountKey: "protected-active-project",
      fallbackClient: fixture.fallbackClient,
    });

    await federated.openProject("machine-a", "project-machine-a");
    federated.activateHub();

    expect(fixture.manager.setProtectedTargetId).toHaveBeenLastCalledWith("machine-a");
  });

  it.each([
    { name: "a Disconnect during a wake that works stops the connect", wake: "succeeds", disconnectDuringWake: true, dials: 0, ok: false },
    { name: "a Disconnect during a wake that fails stops the fallback connect", wake: "fails", disconnectDuringWake: true, dials: 0, ok: false },
    { name: "a Disconnect from before the click does not stop the connect", wake: "succeeds", disconnectDuringWake: false, dials: 1, ok: true },
  ])("connecting a sleeping computer: $name", async ({ wake, disconnectDuringWake, dials, ok }) => {
    const fixture = managerFixture();
    const machine = { machineKey: "cloud-1", name: "Cloud", online: false, sleepState: null, sleepStateAt: null, lastSeenAt: Date.now() - 1_000 };
    const environment = { envId: "env-cloud", machineName: "Cloud", addressCandidates: [] };
    // The person disconnected it earlier; their Connect click clears that.
    const disconnected = new Set([environment.envId]);
    const connectAccountMachine = vi.fn(async () => ({ targetId: environment.envId, environment }));
    Object.assign(fixture.manager, {
      findAccountMachineEnvironment: vi.fn(() => environment),
      acceptUserConnect: vi.fn((targetId: string) => disconnected.delete(targetId)),
      connectAccountMachine,
      getConnectionSnapshot: vi.fn(() => ({
        connections: [{ target: { id: environment.envId }, reconnectBlocked: disconnected.has(environment.envId) ? "disconnected" : null }],
        connectedCount: 0,
        updatedAt: 0,
      })),
    });
    let finishWake!: () => void;
    cloudWake.wake.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finishWake = wake === "succeeds" ? resolve : () => reject(new Error("no computer can wake it"));
    }));
    const federated = createFederatedWebAdapter({
      manager: fixture.manager,
      accountClient: {
        getSnapshot: () => ({ machines: [machine] }),
        // A person's connect to a computer whose saved connection is down reads the account list first.
        loadMachines: async () => ({ machines: [machine] }),
        cloudApi: () => null,
        onMachinesChanged: () => () => {},
      } as unknown as BrowserAccountClient,
      accountKey: `wake-disconnect-${wake}-${disconnectDuringWake}`,
      fallbackClient: fixture.fallbackClient,
    });

    const connecting = federated.ade.machines.connect("cloud-1");
    // This case's own wake has started (the mock is shared by the cases).
    await vi.waitFor(() => expect(typeof finishWake).toBe("function"));
    if (disconnectDuringWake) disconnected.add(environment.envId);
    finishWake();
    const result = await connecting;

    expect(result.ok).toBe(ok);
    if (!result.ok) expect(result.reason).toBe("declined");
    expect(connectAccountMachine).toHaveBeenCalledTimes(dials);
  });

  // Reading never wakes an ADE Cloud computer: a reload of a tab whose cloud
  // computer went to sleep shows the repository from the account instead.
  it("a reload of a tab on a sleeping ADE Cloud computer opens it from the account and never wakes it", async () => {
    const actualCloudMachines = await vi.importActual<typeof WebCloudMachines>("../../workspace/webCloudMachines");
    cloudWake.wake.mockClear();
    cloudWake.wake.mockImplementation(actualCloudMachines.wakeWebCloudMachine as unknown as () => Promise<void>);
    try {
      const fixture = managerFixture();
      Object.assign(fixture.sessions[0]!.projects[0]!, { repoOwner: "acme", repoName: "app" });
      // machine-a is the account's ADE Cloud computer; machine-b an own computer that cannot wake it.
      Object.assign(fixture.manager.getClient("machine-b")!, { getCommandDescriptors: () => [] });
      noteCloudLaneMachines([{ instanceId: "box-1", machineKey: "cloud-1" } as CloudMachine]);
      const machine = { deviceId: "dev-cloud", machineKey: "cloud-1", name: "Cloud", online: true, sleepState: "asleep", sleepStateAt: Date.now(), lastSeenAt: Date.now() - 60_000 };
      const environment = { envId: "machine-a", machineName: "Cloud", hostDeviceId: "dev-cloud", addressCandidates: [] };
      Object.assign(fixture.manager, {
        listEnvironments: vi.fn(() => [environment]),
        findAccountMachineEnvironment: vi.fn(() => environment),
        acceptUserConnect: vi.fn(),
        connectAccountMachine: vi.fn(async () => ({ targetId: environment.envId, environment })),
      });
      let status = "running";
      const cloudApi = {
        listComputers: vi.fn(async () => [{ id: "box-1", status, metadata: { ade_machine_key: "cloud-1" } }]),
        wake: vi.fn(async () => undefined),
      };
      const cloudAccount = {
        getSnapshot: () => ({ machines: [machine] }),
        loadMachines: async () => ({ machines: [machine] }),
        onMachinesChanged: () => () => {},
        cloudApi: () => cloudApi,
      } as unknown as BrowserAccountClient;
      const options = { manager: fixture.manager, accountClient: cloudAccount, accountKey: "sleeping-cloud-restore", fallbackClient: fixture.fallbackClient };

      // The tab was open while the computer was awake.
      const awake = createFederatedWebAdapter(options);
      await awake.openProject("machine-a", "project-machine-a");
      awake.dispose();

      // It went to sleep; the page reloads.
      status = "sleeping";
      fixture.sessions[0]!.state = "idle" as "live";
      fixture.disconnect("machine-a");
      fixture.manager.openProject = vi.fn(fixture.manager.openProject);
      const reloaded = createFederatedWebAdapter(options);

      const restored = await reloaded.restore();
      expect(cloudApi.wake).not.toHaveBeenCalled();
      expect(cloudWake.wake).not.toHaveBeenCalled();
      expect(reloaded.takeRestoreFailure()?.message ?? null).toBeNull();
      expect(restored).toBe("project");
      expect(fixture.manager.openProject).not.toHaveBeenCalled();
      expect(reloaded.getActiveBinding()).toMatchObject({ targetId: ADE_CLOUD_MACHINE_ID, gitOriginUrl: "https://github.com/acme/app" });
      reloaded.dispose();
    } finally {
      cloudWake.wake.mockReset();
      cloudWake.wake.mockImplementation(() => Promise.resolve());
    }
  });

  // A scout's chat lives on its home only: a call names that machine and goes
  // nowhere else, whichever machine the tab shows. A DAEX Cloud home that
  // rests takes a plain send through the account's queue: never "offline",
  // never a command to another machine, no wake.
  it("sends a scout call only to its home, streams its chat live from that home only, and queues a plain send to a resting cloud home", async () => {
    const fixture = managerFixture();
    const sent = new Map<string, Array<{ action: string; args: unknown }>>();
    const liveChats = new Map<string, { payload: Record<string, unknown>; handlers: { snapshot?: (p: unknown) => void; event?: (p: unknown) => void } }>();
    const machineClient = (targetId: string) => ({
      getStatus: () => ({ state: "connected", readiness: "ready" }),
      getCommandDescriptors: () => [{ action: "bots.call" }],
      sendCommand: vi.fn(async (action: string, args: { method?: string }) => {
        sent.set(targetId, [...(sent.get(targetId) ?? []), { action, args }]);
        if (args.method === "chat.getSummary") return { sessionId: `chat-${targetId}` };
        if (args.method === "chat.streamEvents") return { events: [], nextCursor: 0, hasMore: false };
        return { from: targetId };
      }),
      subscribeChat: vi.fn((sessionId: string, payload: Record<string, unknown>, handlers: { snapshot?: (p: unknown) => void; event?: (p: unknown) => void }) => {
        liveChats.set(targetId, { payload: { ...payload, sessionId }, handlers });
        return () => liveChats.delete(targetId);
      }),
    });
    Object.assign(fixture.manager.getClient("machine-a")!, machineClient("machine-a"));
    Object.assign(fixture.manager.getClient("machine-b")!, machineClient("machine-b"));
    // machine-c: the scout's DAEX Cloud computer, saved here but resting (no client).
    const environments = ["machine-a", "machine-b", "machine-c"].map((envId) => ({ envId, machineName: envId, addressCandidates: [] }));
    Object.assign(fixture.manager, {
      listEnvironments: vi.fn(() => environments),
      getConnectionSnapshot: vi.fn(() => ({
        connections: [{ state: "disconnected", target: { id: "machine-c", name: "Cloud", pairedMachine: { machineKey: "cloud-key", hostIdentity: "dev-c" } } }],
        connectedCount: 0,
        updatedAt: 0,
      })),
    });
    const cloudApi = {
      sendChatMessage: vi.fn(async (_machineKey: string, _chatId: string, message: { messageId: string }) => ({
        message: { messageId: message.messageId },
        wake: { state: "waking", launchId: null },
      })),
    };
    const scoutAccount = {
      getSnapshot: () => ({ machines: [], state: "signed_in" }),
      onMachinesChanged: () => () => {},
      cloudApi: () => cloudApi,
    } as unknown as BrowserAccountClient;
    const federated = createFederatedWebAdapter({ manager: fixture.manager, accountClient: scoutAccount, accountKey: "scout-routing", fallbackClient: fixture.fallbackClient });
    await federated.openProject("machine-b", "project-machine-b");
    const botId = `bot_${"a".repeat(26)}`;

    await expect(federated.ade.bots.call({ botId, method: "getState" }, { machineId: "machine-a" })).resolves.toEqual({ from: "machine-a" });
    expect(sent.get("machine-a")).toEqual([{ action: "bots.call", args: { botId, method: "getState" } }]);
    expect(sent.get("machine-b")).toBeUndefined();

    const queued = await federated.ade.bots.call(
      { botId, method: "chat.send", args: { sessionId: "chat-1", text: "hello" } },
      { machineId: "machine-c", cloudInstanceId: "box-1" },
    );
    expect(queued).toMatchObject({ queued: true, wake: { state: "waking" } });
    expect(cloudApi.sendChatMessage).toHaveBeenCalledWith("cloud-key", "chat-1", expect.objectContaining({ text: "hello" }));
    expect(fixture.manager.connectEnvironment).not.toHaveBeenCalledWith("machine-c", expect.anything());
    expect(sent.get("machine-b")).toBeUndefined();

    // Live chat: the scout's chat is followed on its home's own connection, and its events reach the pane once.
    await federated.ade.bots.call({ botId, method: "chat.getSummary" }, { machineId: "machine-a" });
    const stream = (cursor: number) => federated.ade.bots.call<{ events: Array<{ id: number; payload: unknown }>; nextCursor: number }>(
      { botId, method: "chat.streamEvents", args: { cursor, limit: 200 } },
      { machineId: "machine-a" },
    );
    await stream(0);
    expect(liveChats.get("machine-a")?.payload).toMatchObject({ sessionId: "chat-machine-a", chatScope: "bot", botId });
    expect(liveChats.has("machine-b")).toBe(false);
    const event = { sessionId: "chat-machine-a", timestamp: "2026-12-03T00:00:00.000Z", event: { type: "text", text: "hi" }, seq: 7 };
    liveChats.get("machine-a")!.handlers.event?.(event);
    liveChats.get("machine-a")!.handlers.event?.({ ...event, seq: undefined });
    const read = await stream(0);
    expect(read.events.map((entry) => entry.payload)).toEqual([event]);
    expect((await stream(read.nextCursor)).events).toEqual([]);
    expect(sent.get("machine-b")).toBeUndefined();
    federated.dispose();
    expect(liveChats.size).toBe(0);
  });
});

describe("createReconnectHold", () => {
  const snapshotOf = (states: Record<string, "connected" | "connecting" | "error" | "parked">) => ({
    connections: Object.entries(states).map(([id, state]) => ({ target: { id }, state })),
    connectedCount: Object.values(states).filter((state) => state === "connected").length,
    updatedAt: 0,
  }) as unknown as Parameters<ReturnType<typeof createReconnectHold>["apply"]>[0];
  const stateOf = (snapshot: { connections: Array<{ target: { id: string }; state: string }> }, id: string) =>
    snapshot.connections.find((connection) => connection.target.id === id)?.state;

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("holds a reconnecting machine for 30 s in front, then lets it go until it connects again", () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    const clientStates: Record<string, string> = { a: "reconnecting", fresh: "connecting", refused: "error" };
    const onExpire = vi.fn();
    const hold = createReconnectHold((id) => clientStates[id] ?? null, onExpire);

    hold.apply(snapshotOf({ a: "connected", fresh: "connecting", refused: "connected" }));
    const dropped = hold.apply(snapshotOf({ a: "connecting", fresh: "connecting", refused: "error" }));
    // Only a reconnect is held: never a first connect, never a refusal.
    expect(stateOf(dropped, "a")).toBe("connected");
    expect(stateOf(dropped, "fresh")).toBe("connecting");
    expect(stateOf(dropped, "refused")).toBe("error");
    expect(dropped.connectedCount).toBe(1);

    // Time in the background does not count.
    vi.advanceTimersByTime(20_000);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(60_000);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(stateOf(hold.apply(snapshotOf({ a: "connecting" })), "a")).toBe("connected");

    onExpire.mockClear();
    vi.advanceTimersByTime(10_100);
    expect(onExpire).toHaveBeenCalled();
    expect(stateOf(hold.apply(snapshotOf({ a: "connecting" })), "a")).toBe("connecting");
    // A spent hold does not start again on the next change or return to the page.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(stateOf(hold.apply(snapshotOf({ a: "connecting" })), "a")).toBe("connecting");

    // Connected again, the next drop is held again.
    hold.apply(snapshotOf({ a: "connected" }));
    expect(stateOf(hold.apply(snapshotOf({ a: "connecting" })), "a")).toBe("connected");
    hold.dispose();
  });
});
