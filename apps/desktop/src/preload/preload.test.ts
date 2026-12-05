import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../shared/ipc";
import {
  LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS,
  REMOTE_RUNTIME_EVENT_IDLE_POLL_MS,
  REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS,
} from "./pinnedRuntimeEvents";
import { BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT } from "../shared/types/builtInBrowserRemote";

describe("preload Activity bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("routes every Activity call to its own IPC channel", async () => {
    const invoke = vi.fn(async () => undefined);
    const on = vi.fn();
    const removeListener = vi.fn();
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    const item = { id: "agent-1" };
    await bridge.attention.getSnapshot(7, "account-stream");
    await bridge.attention.acknowledge({
      itemIds: ["agent-1"],
      seenAt: "2026-07-28T12:01:00.000Z",
    });
    const presence = { deviceId: "desktop-1", platform: "macOS" };
    await bridge.attention.reportPresence(presence);
    await bridge.attention.getPreferences("account-a");
    const preferences = { account: { hideDetails: true } };
    await bridge.attention.putPreferences("account-a", preferences);
    await bridge.attention.openItem(item);

    expect(invoke).toHaveBeenCalledWith(IPC.attentionGetSnapshot, {
      since: 7,
      streamId: "account-stream",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.attentionAcknowledge, {
      itemIds: ["agent-1"],
      seenAt: "2026-07-28T12:01:00.000Z",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.attentionReportPresence, presence);
    expect(invoke).toHaveBeenCalledWith(IPC.attentionGetPreferences, {
      accountOwnerId: "account-a",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.attentionPutPreferences, {
      accountOwnerId: "account-a",
      preferences,
    });
    expect(invoke).toHaveBeenCalledWith(IPC.attentionOpenItem, item);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );

  });
});

describe("preload update preferences bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("routes preference reads and writes through their typed IPC channels", async () => {
    const savedPreferences = {
      automaticInstall: true,
      onlyWhenIdle: false,
    };
    const invoke = vi.fn(async (channel: string, value?: unknown) => {
      if (channel === IPC.updateGetPreferences) {
        return { automaticInstall: false, onlyWhenIdle: true };
      }
      if (channel === IPC.updateSetPreferences) return value;
      return undefined;
    });
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    await expect(bridge.updateGetPreferences()).resolves.toEqual({
      automaticInstall: false,
      onlyWhenIdle: true,
    });
    await expect(bridge.updateSetPreferences(savedPreferences)).resolves.toEqual(
      savedPreferences,
    );
    expect(invoke).toHaveBeenCalledWith(IPC.updateGetPreferences);
    expect(invoke).toHaveBeenCalledWith(
      IPC.updateSetPreferences,
      savedPreferences,
    );
  });
});

describe("preload OAuth bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("exposes OAuth IPC methods and cleans up listeners", async () => {
    const invoke = vi.fn(async () => undefined);
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    expect((globalThis as any).__bridgeName).toBe("ade");
    expect(bridge.lanes).toBeTruthy();

    await bridge.lanes.oauthGetStatus();
    await bridge.lanes.oauthUpdateConfig({ enabled: true });
    await bridge.lanes.oauthGenerateRedirectUris({ provider: "google" });
    await bridge.lanes.oauthEncodeState({
      laneId: "lane-1",
      originalState: "state-1",
    });
    await bridge.lanes.oauthDecodeState({ encodedState: "ade:encoded" });
    await bridge.lanes.oauthListSessions();

    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthGetStatus);
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthUpdateConfig, {
      enabled: true,
    });
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthGenerateRedirectUris, {
      provider: "google",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthEncodeState, {
      laneId: "lane-1",
      originalState: "state-1",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthDecodeState, {
      encodedState: "ade:encoded",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOAuthListSessions);

    const callback = vi.fn();
    const unsubscribe = bridge.lanes.onOAuthEvent(callback);
    expect(on).toHaveBeenCalledWith(IPC.lanesOAuthEvent, expect.any(Function));

    const listener = on.mock.calls.at(-1)?.[1];
    expect(typeof listener).toBe("function");
    listener({}, { type: "oauth-config-changed" });
    expect(callback).toHaveBeenCalledWith({ type: "oauth-config-changed" });

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(IPC.lanesOAuthEvent, listener);
  });

  it("exposes local account identity and machine removal IPC", async () => {
    const invoke = vi.fn(async () => undefined);
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    await bridge.account.getLocalMachineIdentity();
    await bridge.account.removeMachine("machine-a");
    const progressCallback = vi.fn();
    const unsubscribe = bridge.account.onPairMachineProgress(progressCallback);

    expect(invoke).toHaveBeenCalledWith(IPC.accountGetLocalMachineIdentity);
    expect(invoke).toHaveBeenCalledWith(IPC.accountRemoveMachine, {
      machineKey: "machine-a",
    });
    expect(on).toHaveBeenCalledWith(
      IPC.accountPairMachineProgress,
      expect.any(Function),
    );
    const listener = on.mock.calls.at(-1)?.[1];
    listener({}, {
      machineKey: "machine-a",
      stage: "relay",
      label: "Connecting through ADE relay…",
    });
    expect(progressCallback).toHaveBeenCalledWith({
      machineKey: "machine-a",
      stage: "relay",
      label: "Connecting through ADE relay…",
    });
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(
      IPC.accountPairMachineProgress,
      listener,
    );
  });

  it("exposes per-window project tab session IPC", async () => {
    const project = { rootPath: "/repo/a", displayName: "A", baseRef: "main" };
    const openProjectTabs = [
      project,
      { rootPath: "/repo/b", displayName: "B", baseRef: "main" },
    ];
    const welcomeVideoState = {
      videoId: "64E0pViEiB8",
      version: 1,
      completedAt: null,
      dismissedAt: null,
    };
    const invoke = vi.fn(async (channel: string, _payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 7, project, binding: null, openProjectTabs };
      }
      if (channel === IPC.appSetWindowProjectTabs) {
        return { openProjectTabs: [openProjectTabs[1]] };
      }
      if (channel === IPC.appGetWelcomeVideoState) {
        return welcomeVideoState;
      }
      if (channel === IPC.appMarkWelcomeVideoSeen) {
        return { ...welcomeVideoState, completedAt: "2026-06-28T12:00:00.000Z" };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.app.getWindowSession()).resolves.toEqual({
      windowId: 7,
      project,
      binding: null,
      openProjectTabs,
    });
    await expect(bridge.app.setWindowProjectTabs(["/repo/b"])).resolves.toEqual({
      openProjectTabs: [openProjectTabs[1]],
    });
    await expect(bridge.app.getWelcomeVideoState()).resolves.toEqual(welcomeVideoState);
    await expect(bridge.app.markWelcomeVideoSeen("completed")).resolves.toMatchObject({
      completedAt: "2026-06-28T12:00:00.000Z",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.appSetWindowProjectTabs, { rootPaths: ["/repo/b"] });
    expect(invoke).toHaveBeenCalledWith(IPC.appGetWelcomeVideoState);
    expect(invoke).toHaveBeenCalledWith(IPC.appMarkWelcomeVideoSeen, { reason: "completed" });
  });

  it("preserves exact lookup and launch overrides in the external-session IPC fallback", async () => {
    const imported = {
      kind: "cli",
      sessionId: "terminal-1",
      ptyId: "pty-1",
      laneId: "lane-1",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 7, project: null, binding: null };
      }
      if (channel === IPC.externalSessionsList) return [];
      if (channel === IPC.externalSessionsImport) return imported;
      if (channel === IPC.externalSessionsGetDetail) {
        return { provider: "codex", id: "native-session-1", messages: [], watchable: false };
      }
      return undefined;
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    const listArgs = {
      providers: ["codex"],
      sessionId: "native-session-1",
      limit: 1,
    };
    const importArgs = {
      provider: "codex",
      sessionId: "native-session-1",
      laneId: "lane-1",
      target: "cli",
      mode: "resume",
      reasoningEffort: "high",
      fastMode: true,
    };

    await expect(bridge.externalSessions.list(listArgs)).resolves.toEqual([]);
    await expect(bridge.externalSessions.import(importArgs)).resolves.toEqual(imported);
    await expect(bridge.externalSessions.getDetail({
      provider: "codex",
      sessionId: "native-session-1",
    })).resolves.toMatchObject({ id: "native-session-1" });

    expect(invoke).toHaveBeenCalledWith(IPC.externalSessionsList, listArgs);
    expect(invoke).toHaveBeenCalledWith(IPC.externalSessionsImport, importArgs);
    expect(invoke).toHaveBeenCalledWith(IPC.externalSessionsGetDetail, {
      provider: "codex",
      sessionId: "native-session-1",
    });
  });

  /**
   * The window-capture bridge is GONE, not inert.
   *
   * `getSimulatorWindowState`, `listSimulatorWindowSources`,
   * `retainWindowParking`, `releaseWindowParking`, `revealSimulator` and
   * `openSystemSettings` described a picture of Simulator.app — which window,
   * whether it was minimized, which macOS privacy grant was missing. The
   * helper reads the framebuffer, so there is no window and no grant. The
   * three tests that lived here pinned the inert shims' return values; this
   * one pins their absence, which is the invariant that is left.
   */

describe("preload Apple device input routing", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
  });

  const mountBridge = async (invoke: ReturnType<typeof vi.fn>) => {
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    return (globalThis as any).__adeBridge;
  };

  it("stamps every input this window sends as a person's", async () => {
    // Round 3, A2. Agents never come through the preload, so this is where a
    // human's tap stops looking like an agent's verification run — and stops
    // silently starting an MP4 nobody asked for.
    const actions: Array<{ action?: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/repo", displayName: "Repo", baseRef: "main" },
          binding: { kind: "local", key: "local:/repo", rootPath: "/repo", displayName: "Repo" },
        };
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = (arg as { request?: { action?: string; args?: Record<string, unknown> } }).request;
        actions.push({ action: request?.action, args: request?.args });
        return { result: { ok: true } };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const bridge = await mountBridge(invoke);

    await bridge.iosSimulator.tap({ deviceUdid: "device-1", x: 10, y: 20 });
    await bridge.iosSimulator.typeText({ deviceUdid: "device-1", text: "hi" });
    await bridge.iosSimulator.drag({ deviceUdid: "device-1", startX: 1, startY: 2, endX: 3, endY: 4 });

    expect(actions.map((entry) => entry.action)).toEqual(["tap", "typeText", "drag"]);
    expect(actions.every((entry) => entry.args?.source === "user")).toBe(true);
  });

  it("says what to do instead of leaking the missing local service", async () => {
    // Round 3, A6: the dev app has no in-process simulator service, so every
    // poll before a project bound reached the log as a raw
    // `Error occurred in handler for 'ade.iosSimulator.getStatus'`.
    let ipcCalls = 0;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.iosSimulatorTap) {
        ipcCalls += 1;
        throw new Error("iOS Simulator service is not available.");
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const bridge = await mountBridge(invoke);

    await expect(bridge.iosSimulator.tap({ deviceUdid: "device-1", x: 1, y: 2 }))
      .rejects.toThrow(/needs an open project/i);
    // One refusal is enough to know: the second call does not go near IPC.
    await expect(bridge.iosSimulator.tap({ deviceUdid: "device-1", x: 1, y: 2 }))
      .rejects.toThrow(/needs an open project/i);
    expect(ipcCalls).toBe(1);
  });

  it.each([true, false])("guards binding-callback mutations until a project switch settles (success=%s)", async (success) => {
    const binding = { kind: "local", key: "local:/original", rootPath: "/original", displayName: "Original" };
    let finishSwitch!: (result: unknown) => void;
    let failSwitch!: (error: Error) => void;
    const switchResult = new Promise((resolve, reject) => { finishSwitch = resolve; failSwitch = reject; });
    const mutations: string[] = [];
    const invoke = vi.fn(async (channel: string, payload?: any) => {
      if (channel === IPC.appGetWindowSession) return { windowId: 1, binding };
      if (channel === IPC.projectSwitchToPath) return switchResult;
      if (channel === IPC.localRuntimeCallAction) {
        mutations.push(payload.rootPath);
        return { result: { released: true } };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const bridge = await mountBridge(invoke);
    await bridge.app.getWindowSession();
    const callbackResults: Promise<unknown>[] = [];
    const unsubscribe = bridge.app.onProjectBindingChanged(() => {
      callbackResults.push(bridge.iosSimulator.shutdown({ laneId: "lane-1" }).catch((error: unknown) => error));
    });
    const switching = bridge.project.switchToPath("/next").catch((error: unknown) => error);
    expect(callbackResults).toHaveLength(1);
    expect(await callbackResults[0]).toBeInstanceOf(Error);
    expect(mutations).toEqual([]);
    if (success) finishSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    else failSwitch(new Error("Open failed"));
    await switching;
    for (const result of callbackResults) expect(await result).toBeInstanceOf(Error);
    expect(mutations).toEqual([]);
    unsubscribe();
    // The guard is released after both a successful open and a rollback.
    await bridge.iosSimulator.shutdown({ laneId: "lane-1" });
    expect(mutations).toEqual([success ? "/next" : "/original"]);
  });

  it.each([
    ["local", "shutdown"], ["local", "recordStop"], ["local", "stopStream"],
    ["remote", "shutdown"], ["remote", "recordStop"], ["remote", "stopStream"],
  ])("finishes %s simulator %s on its original project during a tab switch", async (kind, action) => {
    const binding = kind === "local"
      ? { kind: "local", key: "local:/original", rootPath: "/original", displayName: "Original" }
      : { kind: "remote", key: "remote:mac:original", rootPath: "/original", displayName: "Original", targetId: "mac", projectId: "original" };
    let completeAction!: (result: unknown) => void;
    const actionResult = new Promise((resolve) => { completeAction = resolve; });
    let actionStarted!: () => void;
    const started = new Promise<void>((resolve) => { actionStarted = resolve; });
    let completeSwitch!: (result: unknown) => void;
    const switchResult = new Promise((resolve) => { completeSwitch = resolve; });
    const routedProjects: string[] = [];
    const invoke = vi.fn(async (channel: string, payload?: any) => {
      if (channel === IPC.appGetWindowSession) return { windowId: 1, binding };
      if (channel === IPC.projectSwitchToPath) return switchResult;
      if (channel === IPC.localRuntimeCallAction || channel === IPC.remoteRuntimeCallAction) {
        routedProjects.push(payload.rootPath ?? payload.projectId);
        actionStarted();
        return actionResult;
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const bridge = await mountBridge(invoke);
    await bridge.app.getWindowSession();
    const finishing = action === "stopStream"
      ? bridge.iosSimulator.stopStream(null, { laneId: "lane-1" })
      : bridge.iosSimulator[action]({ laneId: "lane-1" });
    await started;
    const switching = bridge.project.switchToPath("/next");
    // A new, unpinned mutation is still unsafe while the switch is in flight.
    await expect(bridge.iosSimulator.shutdown({ laneId: "lane-2" })).rejects.toThrow(/Project is switching/);
    completeAction({ result: { released: true } });
    await finishing;
    completeSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await switching;
    expect(routedProjects).toEqual([kind === "local" ? "/original" : "original"]);
  });
});


  it("routes local lane creation through the local runtime when a local project runtime is bound", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const result = { id: "lane-plain", name: "Plain lane" };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        return {
          domain: "lane",
          action: "create",
          result,
          statusHints: {},
        };
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(payload)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.lanes.create({ name: "Plain lane" })).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: {
        domain: "lane",
        action: "create",
        args: { name: "Plain lane" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesCreate, expect.anything());
  });

  it("clears the AI status bridge cache after API key verification", async () => {
    const status = {
      mode: "guest",
      availableProviders: {
        claude: {
          binary: { present: false, source: "missing", path: null },
          auth: { ready: false, mode: "none", detail: null },
        },
        codex: false,
        cursor: false,
        droid: false,
      },
      models: { claude: [], codex: [], cursor: [], droid: [] },
      features: [],
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.aiGetStatus) return status;
      if (channel === IPC.aiVerifyApiKey) {
        return {
          provider: "cursor",
          ok: true,
          message: "Verified",
          verifiedAt: "2026-03-17T19:00:00.000Z",
        };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.ai.getStatus();
    await bridge.ai.getStatus();
    expect(invoke.mock.calls.filter(([channel]) => channel === IPC.aiGetStatus)).toHaveLength(1);

    await bridge.ai.verifyApiKey("cursor");
    await bridge.ai.getStatus();

    expect(invoke).toHaveBeenCalledWith(IPC.aiVerifyApiKey, { provider: "cursor" });
    expect(invoke.mock.calls.filter(([channel]) => channel === IPC.aiGetStatus)).toHaveLength(2);
  });

  it("rejects lane folder opens for remote project bindings before local lane IPC", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.lanes.openFolder({ laneId: "lane-1" })).rejects.toThrow(/remote lane folders/i);

    expect(invoke).toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesOpenFolder, { laneId: "lane-1" });
  });

  it("rejects local desktop path actions for remote project bindings before local IPC", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.app.revealPath("/remote/project/file.txt")).rejects.toThrow(/remote project paths/i);
    await expect(bridge.app.openPath("/remote/project/file.txt")).rejects.toThrow(/remote project paths/i);
    await expect(bridge.app.getImageDataUrl("/remote/project/image.png")).rejects.toThrow(/remote project paths/i);
    await expect(bridge.app.writeClipboardImage("/remote/project/image.png")).rejects.toThrow(/remote project paths/i);
    await expect(
      bridge.app.openPathInEditor({
        rootPath: "/remote/project",
        relativePath: "file.txt",
        target: "cursor",
      }),
    ).rejects.toThrow(/remote project paths/i);

    expect(invoke).toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).not.toHaveBeenCalledWith(IPC.appRevealPath, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.appOpenPath, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.appGetImageDataUrl, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.appWriteClipboardImage, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.appOpenPathInEditor, expect.anything());
  });

  it("allows SSH remote editor opens and rejects paired remotes", async () => {
    const binding = {
      kind: "remote" as const,
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.appOpenPathInEditor) return undefined;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(
      bridge.app.openPathInEditor({
        rootPath: "/remote/project",
        target: "vscode",
        remote: { hostname: "dev.example", transport: "ssh" },
      }),
    ).resolves.toBeUndefined();
    await expect(
      bridge.app.openPathInEditor({
        rootPath: "/remote/project",
        target: "vscode",
        remote: { hostname: "dev.example", transport: "paired" },
      }),
    ).rejects.toThrow(/remote project paths/i);

    expect(invoke).toHaveBeenCalledWith(IPC.appOpenPathInEditor, {
      rootPath: "/remote/project",
      target: "vscode",
      remote: { hostname: "dev.example", transport: "ssh" },
    });
  });

  it("routes chat image preview reads through the bound or explicitly pinned runtime", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const chatRuntimePin = {
      kind: "remote",
      key: "remote:target-2:project-2",
      targetId: "target-2",
      runtimeName: "Remote chat",
      projectId: "project-2",
      rootPath: "/remote/chat-project",
      displayName: "Chat project",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        return {
          ok: true,
          domain: request?.domain,
          action: request?.action,
          result: { dataUrl: "data:image/png;base64,REMOTE" },
          statusHints: {},
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.getImageDataUrl(
      "/remote/project/.ade/attachments/image.png",
    )).resolves.toEqual({ dataUrl: "data:image/png;base64,REMOTE" });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "getImageDataUrl",
        args: { path: "/remote/project/.ade/attachments/image.png" },
      },
    });
    invoke.mockClear();

    await expect(bridge.agentChat.getImageDataUrl(
      "/remote/chat-project/.ade/attachments/image.png",
      chatRuntimePin,
    ))
      .resolves.toEqual({ dataUrl: "data:image/png;base64,REMOTE" });

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-2",
      projectId: "project-2",
      projectRootPath: "/remote/chat-project",
      request: {
        domain: "chat",
        action: "getImageDataUrl",
        args: { path: "/remote/chat-project/.ade/attachments/image.png" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.appGetImageDataUrl, expect.anything());
  });

  it("streams pasted attachment bytes to a paired machine that takes uploads, and keeps the command otherwise", async () => {
    const boundRemote = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Studio",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const pinnedRemote = { ...boundRemote, key: "remote:target-2:project-2", targetId: "target-2", projectId: "project-2" };
    const localPin = {
      kind: "local",
      key: "local:/local/project",
      rootPath: "/local/project",
      displayName: "Local",
    };
    const modeByTarget = new Map<string, unknown>([
      ["target-1", { mode: "upload", maxBytes: 50 * 1024 * 1024 }],
      ["target-2", { mode: "upload", maxBytes: 50 * 1024 * 1024 }],
    ]);
    let failUpload = false;
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: boundRemote };
      }
      if (channel === IPC.remoteRuntimeAttachmentUploadCapability) {
        return modeByTarget.get((payload as { id: string }).id) ?? null;
      }
      if (channel === IPC.remoteRuntimeUploadChatAttachment) {
        if (failUpload) throw new Error("Attachment upload failed (HTTP 502).");
        return { path: "/remote/uploaded.png" };
      }
      if (channel === IPC.remoteRuntimeCallAction || channel === IPC.localRuntimeCallAction) {
        return { ok: true, result: { path: "/via/command.png" }, statusHints: {} };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      await import("./preload");
      const bridge = (globalThis as any).__adeBridge;
      const args = { data: "iVBORw0KGgo=", filename: "clipboard.png" };

      // A file belongs to the desktop's disk even when the window is bound
      // elsewhere. Omitted pins must upload, never ask that host to copy it.
      const fileArgs = { sourcePath: "C:\\Pictures\\shot.png", filename: "shot.png" };
      for (const pin of [undefined, pinnedRemote, localPin]) {
        invoke.mockClear();
        const mode = await bridge.agentChat.getAttachmentStagingMode(pin);
        expect(mode.mode).toBe(pin === localPin ? "copy" : "upload");
        await bridge.agentChat.stageFileAttachment(fileArgs, pin);
        if (pin === localPin) {
          expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, expect.anything());
        } else {
          const target = pin === pinnedRemote ? pinnedRemote : boundRemote;
          expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, {
            id: target.targetId,
            projectId: target.projectId,
            ...fileArgs,
          });
          expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());
        }
      }
      invoke.mockClear();

      // An explicit remote pin streams to that machine, never through the command.
      await expect(bridge.agentChat.saveTempAttachment(args, pinnedRemote))
        .resolves.toEqual({ path: "/remote/uploaded.png" });
      // The machine's own route limit travels with the bytes.
      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, {
        id: "target-2",
        projectId: "project-2",
        data: args.data,
        filename: args.filename,
        maxBytes: 50 * 1024 * 1024,
      });
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());

      // No pin in a window bound to a paired machine streams to the bound machine.
      invoke.mockClear();
      await expect(bridge.agentChat.saveTempAttachment(args))
        .resolves.toEqual({ path: "/remote/uploaded.png" });
      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, expect.objectContaining({
        id: "target-1",
        projectId: "project-1",
      }));

      // A machine that only takes the command keeps the command.
      invoke.mockClear();
      modeByTarget.set("target-2", { mode: "base64", maxBytes: 10 * 1024 * 1024 });
      await expect(bridge.agentChat.saveTempAttachment(args, pinnedRemote))
        .resolves.toEqual({ path: "/via/command.png" });
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, expect.anything());
      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.objectContaining({
        id: "target-2",
        request: expect.objectContaining({ domain: "chat", action: "saveTempAttachment", args }),
      }));

      // Recovery belongs to the transport service; a final error propagates
      // without issuing another save through the window's current binding.
      invoke.mockClear();
      modeByTarget.set("target-2", { mode: "upload", maxBytes: 50 * 1024 * 1024 });
      failUpload = true;
      await expect(bridge.agentChat.saveTempAttachment(args, pinnedRemote))
        .rejects.toThrow("Attachment upload failed (HTTP 502).");
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());

      // A payload the command cannot carry is not resent through it. The
      // upload's own reason reaches the caller.
      invoke.mockClear();
      const oversized = { data: "A".repeat(Math.ceil((10 * 1024 * 1024) / 3) * 4 + 4), filename: "big.png" };
      await expect(bridge.agentChat.saveTempAttachment(oversized, pinnedRemote))
        .rejects.toThrow("Attachment upload failed (HTTP 502).");
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());

      // A local pin never probes a remote machine.
      invoke.mockClear();
      await bridge.agentChat.saveTempAttachment(args, localPin);
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeAttachmentUploadCapability, expect.anything());
      expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeUploadChatAttachment, expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  // The model catalog enumerates the SERVING machine's ollama/LM Studio
  // endpoints, its installed cursor-agent and its opencode inventory. A Work
  // tab unions chats from every machine, so a composer for a chat on another
  // machine has to read that machine's catalog — reading the bound machine's
  // is how the prompt box came to offer models the target could not run.
  it("routes the model catalog through the bound runtime, or an explicit chat pin", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const chatRuntimePin = {
      kind: "remote",
      key: "remote:target-2:project-2",
      targetId: "target-2",
      runtimeName: "Studio",
      projectId: "project-2",
      rootPath: "/remote/chat-project",
      displayName: "Chat project",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const id = (payload as { id?: string } | undefined)?.id;
        return {
          ok: true,
          result: {
            groups: [{ key: id === "target-2" ? "ollama" : "lmstudio", label: id, providers: [] }],
            fetchedAt: "2026-05-18T00:00:00.000Z",
          },
          statusHints: {},
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: { getZoomLevel: vi.fn(() => 0), setZoomLevel: vi.fn(), getZoomFactor: vi.fn(() => 1) },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    // No pin: unchanged behaviour — the window's bound runtime answers.
    await expect(bridge.agentChat.modelCatalog({ mode: "cached" }))
      .resolves.toMatchObject({ groups: [{ key: "lmstudio" }] });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "modelCatalog", args: { mode: "cached" } },
    });
    invoke.mockClear();

    // Pinned: the chat's own machine answers, and the bound one is not asked.
    await expect(bridge.agentChat.modelCatalog({ mode: "cached" }, chatRuntimePin))
      .resolves.toMatchObject({ groups: [{ key: "ollama" }] });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-2",
      projectId: "project-2",
      projectRootPath: "/remote/chat-project",
      request: { domain: "chat", action: "modelCatalog", args: { mode: "cached" } },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.objectContaining({ id: "target-1" }),
    );
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatModelCatalog, expect.anything());
  });

  it("pins an OpenCode-installed probe to the composer machine", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const studioPin = {
      kind: "remote",
      key: "remote:target-2:project-2",
      targetId: "target-2",
      runtimeName: "Studio",
      projectId: "project-2",
      rootPath: "/remote/chat-project",
      displayName: "Chat project",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const id = (payload as { id?: string } | undefined)?.id;
        return {
          ok: true,
          result: { installed: id === "target-2", source: id === "target-2" ? "user-installed" : "missing" },
          statusHints: {},
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: { getZoomLevel: vi.fn(() => 0), setZoomLevel: vi.fn(), getZoomFactor: vi.fn(() => 1) },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    await expect(bridge.ai.isOpenCodeInstalled(studioPin)).resolves.toEqual({
      installed: true,
      source: "user-installed",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-2",
      projectId: "project-2",
      projectRootPath: "/remote/chat-project",
      request: { domain: "ai", action: "isOpenCodeInstalled" },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.aiIsOpenCodeInstalled, expect.anything());
  });

  // Passwords & Secrets is the account's vault, read on the computer the
  // person is using: a window bound to another machine's project must not
  // send its reads, saves, imports or exports there.
  it("keeps Passwords & Secrets on this computer while a remote project is bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote Mac",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) return { windowId: 1, project: null, binding };
      if (channel === IPC.passwordsCall) return { action: (payload as { action: string }).action };
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: { getZoomLevel: vi.fn(() => 0), setZoomLevel: vi.fn(), getZoomFactor: vi.fn(() => 1) },
    }));

    await import("./preload");
    const passwords = (globalThis as any).__adeBridge.passwords;
    await passwords.list({});
    await passwords.saveSecret({ name: "API_KEY", value: "local-value", projectScope: null });
    await passwords.importSecrets({ projectScope: null, entries: [{ name: "API_KEY", value: "local-value" }] });
    await passwords.exportSecrets({ projectScope: null });

    expect(invoke.mock.calls.filter(([channel]) => channel === IPC.passwordsCall).map(([, payload]) => (payload as { action: string }).action))
      .toEqual(["list", "saveSecret", "importSecrets", "exportSecrets"]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());
  });

  it("allows local temp path actions while a remote project is bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.appGetImageDataUrl) return { dataUrl: "data:image/png;base64,AA==" };
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.app.revealPath("/tmp/local-file.txt")).resolves.toBeUndefined();
    await expect(bridge.app.openPath("/tmp/local-file.txt")).resolves.toBeUndefined();
    await expect(bridge.app.getImageDataUrl("/tmp/local-image.png")).resolves.toEqual({ dataUrl: "data:image/png;base64,AA==" });
    await expect(bridge.app.writeClipboardImage("/tmp/local-image.png")).resolves.toBeUndefined();
    await expect(
      bridge.app.openPathInEditor({
        rootPath: "/tmp/local-project",
        relativePath: "file.txt",
        target: "cursor",
      }),
    ).resolves.toBeUndefined();

    expect(invoke).toHaveBeenCalledWith(IPC.appRevealPath, { path: "/tmp/local-file.txt" });
    expect(invoke).toHaveBeenCalledWith(IPC.appOpenPath, { path: "/tmp/local-file.txt" });
    expect(invoke).toHaveBeenCalledWith(IPC.appGetImageDataUrl, { path: "/tmp/local-image.png" });
    expect(invoke).toHaveBeenCalledWith(IPC.appWriteClipboardImage, { path: "/tmp/local-image.png" });
    expect(invoke).toHaveBeenCalledWith(IPC.appOpenPathInEditor, {
      rootPath: "/tmp/local-project",
      relativePath: "file.txt",
      target: "cursor",
    });
  });

  it.each([["local", "git"], ["remote", "git"], ["local", "file"], ["remote", "file"]])("drops a late %s %s read after switching projects", async (kind, domain) => {
    const binding = kind === "local"
      ? { kind: "local", key: "local:/a", rootPath: "/a", displayName: "A" }
      : { kind: "remote", key: "remote:target:project-a", rootPath: "/a", displayName: "A", targetId: "target", projectId: "project-a", runtimeName: "Remote" };
    const actionChannel = kind === "local" ? IPC.localRuntimeCallAction : IPC.remoteRuntimeCallAction;
    let resolveRead!: (value: unknown) => void;
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => { readStarted = resolve; });
    const response = new Promise((resolve) => { resolveRead = resolve; });
    const invoke = vi.fn(async (channel: string, _args?: unknown) => {
      if (channel === IPC.appGetWindowSession) return { binding };
      if (channel === actionChannel) { readStarted(); return response; }
      return undefined;
    });
    const on = vi.fn();
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld: (_name: string, value: unknown) => { (globalThis as any).__adeBridge = value; } },
      ipcRenderer: { invoke, on, removeListener: vi.fn() },
      webFrame: { getZoomLevel: () => 0, setZoomLevel: vi.fn(), getZoomFactor: () => 1 },
    }));
    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    bridge.app.onProjectBindingChanged(vi.fn());
    const read = domain === "file"
      ? bridge.files.quickOpen({ query: "src" })
      : bridge.git.getSyncStatus({ laneId: "lane-a" });
    const rejected = expect(read).rejects.toThrow(/Project is switching/);
    await started;
    const bindingListener = on.mock.calls.find(([channel]) => channel === IPC.appProjectBindingChanged)?.[1];
    bindingListener({}, { kind: "local", key: "local:/b", rootPath: "/b", displayName: "B" });
    resolveRead({ result: { laneId: "lane-a" } });
    await rejected;
    expect(invoke.mock.calls.filter(([channel]) => channel === actionChannel).map(([, args]) => kind === "local" ? (args as any).rootPath : (args as any).projectId)).toEqual([kind === "local" ? "/a" : "project-a"]);
  });

  it("does not let stale window-session refreshes overwrite a newer project binding", async () => {
    const oldLocalBinding = {
      kind: "local",
      key: "local:/old",
      rootPath: "/old",
      displayName: "Old",
    };
    const newerRemoteBinding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    let resolveSession: (value: unknown) => void = () => {};
    const sessionPromise = new Promise((resolve) => {
      resolveSession = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) return sessionPromise;
      if (channel === IPC.lanesOpenFolder) throw new Error("stale local IPC should not run");
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    bridge.app.onProjectBindingChanged(vi.fn());
    const openFolder = bridge.lanes.openFolder({ laneId: "lane-1" });

    expect(invoke).toHaveBeenCalledWith(IPC.appGetWindowSession);

    const bindingListener = on.mock.calls.find(([channel]) => channel === IPC.appProjectBindingChanged)?.[1];
    expect(typeof bindingListener).toBe("function");
    bindingListener({}, newerRemoteBinding);
    resolveSession({ windowId: 1, project: { rootPath: "/old", displayName: "Old" }, binding: oldLocalBinding });

    await expect(openFolder).rejects.toThrow(/remote lane folders/i);
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesOpenFolder, { laneId: "lane-1" });
  });

  it("keeps lane folder opens on local project bindings routed to local lane IPC", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.lanes.openFolder({ laneId: "lane-1" });

    expect(invoke).toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOpenFolder, { laneId: "lane-1" });

    // A local pin for another project names that project, so main does not
    // look the lane up in the window's project.
    const otherProject = { kind: "local", key: "local:/other", rootPath: "/other", displayName: "Other" };
    await bridge.lanes.openFolder({ laneId: "lane-2" }, otherProject);
    expect(invoke).toHaveBeenCalledWith(IPC.lanesOpenFolder, { laneId: "lane-2", rootPath: "/other" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesOpenFolder, { laneId: "lane-2" });
  });

  it("surfaces local runtime action failures instead of falling back to in-process IPC", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        throw new Error(
          "Error invoking remote method 'ade.localRuntime.callAction': Error: IPC handler for 'ade.localRuntime.callAction' timed out after 30000ms (callId=286)",
        );
      }
      if (channel === IPC.lanesList) return [];
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.lanes.list()).rejects.toThrow(/timed out after 30000ms/);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "lane", action: "list", args: {} },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesList, {});
  });

  it("passes the lane record to the runtime reclaim preview on a bound project", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const risk = { laneId: "lane-1", reclaimableBytes: 42 };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) return { result: risk };
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.lanes.getReclaimRisk({ laneId: "lane-1" })).resolves.toEqual(risk);
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: {
        domain: "lane",
        action: "getReclaimRisk",
        args: { laneId: "lane-1" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesGetReclaimRisk, expect.anything());
  });

  it("does not fall back chat create when local runtime callAction times out", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const created = { id: "chat-1", laneId: "lane-1", provider: "cursor", model: "composer-2.5-fast", modelId: "cursor/composer-2.5-fast" };
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = (arg as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "chat" && request.action === "createSession") {
          throw new Error(
            "Error invoking remote method 'ade.localRuntime.callAction': Error: IPC handler for 'ade.localRuntime.callAction' timed out after 30000ms (callId=286)",
          );
        }
      }
      if (channel === IPC.agentChatCreate) return created;
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.create({
      laneId: "lane-1",
      provider: "cursor",
      model: "composer-2.5-fast",
      modelId: "cursor/composer-2.5-fast",
    })).rejects.toThrow(/timed out after 30000ms/);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: {
        domain: "chat",
        action: "createSession",
        args: expect.objectContaining({ laneId: "lane-1" }),
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatCreate, expect.objectContaining({
      laneId: "lane-1",
      provider: "cursor",
    }));
  });

  it("does not fall back when the local runtime does not expose a new action yet", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const catalog = {
      generatedAt: "2026-05-18T18:00:00.000Z",
      stale: false,
      availableModelIds: [],
      models: [],
      providers: [],
      groups: [],
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        throw new Error("Action 'chat.modelCatalog' is not callable.");
      }
      if (channel === IPC.agentChatModelCatalog) return catalog;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.modelCatalog({ mode: "cached" })).rejects.toThrow(/not callable/);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "chat", action: "modelCatalog", args: { mode: "cached" } },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatModelCatalog, { mode: "cached" });
  });

  it("routes local PR tab reads through the project runtime", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const detail = {
      prId: "pr-1",
      body: "Ready to merge",
      labels: [],
      assignees: [],
      requestedReviewers: [],
      author: null,
      isDraft: false,
      milestone: null,
      linkedIssues: [],
    };
    const prs = [
      {
        id: "pr-1",
        laneId: "lane-1",
        projectId: "project-1",
        repoOwner: "owner",
        repoName: "repo",
        githubPrNumber: 12,
        githubUrl: "https://github.com/owner/repo/pull/12",
        githubNodeId: null,
        title: "Fix detail load",
        state: "open",
        baseBranch: "main",
        headBranch: "lane/fix-detail-load",
        checksStatus: "none",
        reviewStatus: "none",
        additions: 0,
        deletions: 0,
        lastSyncedAt: null,
        createdAt: "2026-05-14T12:00:00.000Z",
        updatedAt: "2026-05-14T12:00:00.000Z",
        conflictAnalysis: null,
      },
    ];
    const snapshot = {
      repo: { owner: "owner", name: "repo" },
      viewerLogin: "arul",
      repoPullRequests: [],
      externalPullRequests: [],
      syncedAt: "2026-05-14T12:00:00.000Z",
    };
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = (arg as { request?: { action?: string } } | undefined)?.request;
        if (request?.action === "getDetail") return { result: detail };
        if (request?.action === "listWithConflicts") return { result: prs };
        if (request?.action === "getGithubSnapshot") return { result: snapshot };
        throw new Error(`unexpected local PR action: ${request?.action}`);
      }
      if (channel === IPC.prsGetDetail || channel === IPC.prsListWithConflicts || channel === IPC.prsGetGitHubSnapshot) {
        throw new Error("local runtime PR reads should not call desktop PR IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.prs.getDetail("pr-1")).resolves.toEqual(detail);
    await expect(bridge.prs.listWithConflicts()).resolves.toEqual(prs);
    await expect(bridge.prs.getGitHubSnapshot()).resolves.toEqual(snapshot);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "pr", action: "getDetail", arg: "pr-1" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "pr", action: "listWithConflicts", args: {} },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "pr", action: "getGithubSnapshot", args: {} },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetDetail, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsListWithConflicts, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetGitHubSnapshot, expect.anything());
  });

  it("does not fall through to in-process PR branch import IPC when a bound local runtime action is missing", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = (arg as { request?: { domain?: string; action?: string } } | undefined)?.request;
        throw new Error(`Action '${request?.domain}.${request?.action}' is not callable.`);
      }
      if (channel === IPC.prsPreflightCreateLaneFromPrBranch || channel === IPC.prsCreateLaneFromPrBranch) {
        throw new Error("runtime-bound PR branch import should not call desktop PR IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const args = { repoOwner: "owner", repoName: "repo", githubPrNumber: 12 };

    await expect(bridge.prs.preflightCreateLaneFromPrBranch(args)).rejects.toThrow("not callable");
    await expect(bridge.prs.createLaneFromPrBranch(args)).rejects.toThrow("not callable");

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "pr", action: "preflightCreateLaneFromPrBranch", args },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "pr", action: "createLaneFromPrBranch", args },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsPreflightCreateLaneFromPrBranch, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsCreateLaneFromPrBranch, expect.anything());
  });

  it("falls back to in-process PR branch import IPC when no runtime is bound", async () => {
    const args = { repoOwner: "owner", repoName: "repo", githubPrNumber: 12 };
    const preflightResult = {
      preflight: {
        repoOwner: "owner",
        repoName: "repo",
        githubPrNumber: 12,
        githubUrl: "https://github.com/owner/repo/pull/12",
        title: "Import branch",
        headBranch: "feature/import",
        headSha: "abc123",
        headRepoOwner: "owner",
        headRepoName: "repo",
        remoteBranch: "origin/feature/import",
        importBranchRef: "origin/feature/import",
        targetLaneName: "Import branch",
        baseBranch: "main",
        canCreate: true,
        status: "ready",
        blockingConflict: null,
        blockingConflicts: [],
      },
      lane: null,
      pr: null,
    };
    const createResult = {
      ...preflightResult,
      lane: { id: "lane-created" },
      pr: { id: "pr-created" },
    };
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding: null };
      }
      if (channel === IPC.prsPreflightCreateLaneFromPrBranch) return preflightResult;
      if (channel === IPC.prsCreateLaneFromPrBranch) return createResult;
      if (channel === IPC.localRuntimeCallAction || channel === IPC.remoteRuntimeCallAction) {
        throw new Error("unbound project should not call runtime IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.prs.preflightCreateLaneFromPrBranch(args)).resolves.toEqual(preflightResult);
    await expect(bridge.prs.createLaneFromPrBranch(args)).resolves.toEqual(createResult);

    expect(invoke).toHaveBeenCalledWith(IPC.prsPreflightCreateLaneFromPrBranch, args);
    expect(invoke).toHaveBeenCalledWith(IPC.prsCreateLaneFromPrBranch, args);
    expect(invoke).not.toHaveBeenCalledWith(IPC.localRuntimeCallAction, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());
  });

  it("keeps remote runtime routing for PR tab reads when the project is remote", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const detail = {
      prId: "pr-1",
      body: "Loaded remotely",
      labels: [],
      assignees: [],
      requestedReviewers: [],
      author: null,
      isDraft: false,
      milestone: null,
      linkedIssues: [],
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        return { ok: true, domain: request?.domain, action: request?.action, result: detail, statusHints: {} };
      }
      if (channel === IPC.prsGetDetail) {
        throw new Error("remote PR reads should not call desktop PR IPC");
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.prs.getDetail("pr-1")).resolves.toEqual(detail);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "pr", action: "getDetail", arg: "pr-1" },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetDetail, expect.anything());
  });

  it("routes ADE action registry listing through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const registry = [
      { domain: "chat", actions: [{ name: "launchCli" }] },
      { domain: "git", actions: [{ name: "status" }] },
    ];
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeListActionRegistry) {
        return registry;
      }
      if (channel === IPC.adeActionsListRegistry) {
        throw new Error("remote action registry should not use local IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(payload)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.actions.listRegistry()).resolves.toEqual(registry);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeListActionRegistry, {
      id: "target-1",
      projectId: "project-1",
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.adeActionsListRegistry);
  });

  it("routes ADE action registry listing through the local project runtime when bound", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const registry = [{ domain: "git", actions: [{ name: "status" }] }];
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeListActionRegistry) {
        return registry;
      }
      if (channel === IPC.remoteRuntimeListActionRegistry) {
        throw new Error("local action registry should not use remote IPC");
      }
      if (channel === IPC.adeActionsListRegistry) {
        throw new Error("bound local action registry should use ADE runtime");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(payload)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.actions.listRegistry()).resolves.toEqual(registry);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeListActionRegistry, {
      rootPath: "/repo",
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.adeActionsListRegistry);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeListActionRegistry,
      expect.anything(),
    );
  });

  it("uses the in-process ADE action registry when no project runtime is bound", async () => {
    const registry = [{ domain: "git", actions: [{ name: "status" }] }];
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.adeActionsListRegistry) {
        return registry;
      }
      if (channel === IPC.localRuntimeListActionRegistry || channel === IPC.remoteRuntimeListActionRegistry) {
        throw new Error("unbound action registry should not use a project runtime");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(payload)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.actions.listRegistry()).resolves.toEqual(registry);
    expect(invoke).toHaveBeenCalledWith(IPC.adeActionsListRegistry);
  });

  it("uses in-process file IPC when no local runtime binding exists", async () => {
    const workspaces = [{ id: "primary", label: "Primary", rootPath: "/repo" }];
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding: null };
      }
      if (channel === IPC.filesListWorkspaces) return workspaces;
      if (channel === IPC.filesWatchChanges) return undefined;
      if (channel === IPC.localRuntimeCallAction) {
        throw new Error("files should not call the local runtime daemon");
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.files.listWorkspaces()).resolves.toEqual(workspaces);
    await expect(bridge.files.watchChanges({ workspaceId: "primary" })).resolves.toBeUndefined();

    expect(invoke).toHaveBeenCalledWith(IPC.filesListWorkspaces, {});
    expect(invoke).toHaveBeenCalledWith(IPC.filesWatchChanges, { workspaceId: "primary" });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("routes local project file operations through the local runtime when bound", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const workspaces = [{ id: "primary", label: "Primary", rootPath: "/repo" }];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        return {
          domain: "file",
          action: "listWorkspaces",
          result: workspaces,
          statusHints: {},
        };
      }
      if (channel === IPC.filesListWorkspaces) {
        throw new Error("runtime-bound files should not use in-process IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.files.listWorkspaces()).resolves.toEqual(workspaces);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "file", action: "listWorkspaces", args: {} },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.filesListWorkspaces, expect.anything());
  });

  it("does not fall through to in-process file IPC when a bound local runtime file call fails", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const runtimeError = new Error(
      "Error invoking remote method 'ade.localRuntime.callAction': Error: IPC handler for 'ade.localRuntime.callAction' timed out after 30000ms",
    );
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        throw runtimeError;
      }
      if (channel === IPC.filesListWorkspaces) {
        throw new Error("runtime-bound files should not fall through to missing in-process IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.files.listWorkspaces()).rejects.toThrow("ade.localRuntime.callAction");

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "file", action: "listWorkspaces", args: {} },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.filesListWorkspaces, expect.anything());
  });

  it("routes local project diff reads through the local runtime when bound", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const patch = {
      path: "src/app.ts",
      mode: "working",
      patch: "diff --git a/src/app.ts b/src/app.ts\n",
    };
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        return {
          domain: "diff",
          action: "getFilePatch",
          result: patch,
          statusHints: {},
        };
      }
      if (channel === IPC.diffGetFilePatch) {
        throw new Error("runtime-bound diff reads should not use in-process IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(
      bridge.diff.getFilePatch({ laneId: "lane-1", path: "src/app.ts", mode: "working" }),
    ).resolves.toEqual(patch);

    expect(invoke).toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.objectContaining({
        rootPath: "/repo",
        request: expect.objectContaining({ domain: "diff", action: "getFilePatch" }),
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith(IPC.diffGetFilePatch, expect.anything());
  });

  it("keeps remote runtime routing for remote project file operations", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/repo",
      displayName: "Project",
    };
    const workspaces = [{ id: "primary", label: "Primary", rootPath: "/remote/repo" }];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return {
          domain: "file",
          action: "listWorkspaces",
          result: workspaces,
          statusHints: {},
        };
      }
      if (channel === IPC.filesListWorkspaces) {
        throw new Error("remote files should not use in-process IPC");
      }
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.files.listWorkspaces()).resolves.toEqual(workspaces);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "file", action: "listWorkspaces", args: {} },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.filesListWorkspaces, expect.anything());
  });

  it("drops an unknown-category event that arrives in a polled batch", async () => {
    // The polled path casts the batch rather than normalizing it, so the guard
    // on the PUSHED path does not cover it. Without the same filter here, the
    // poller simply walks around the door the push path closes.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-10T12:00:00.000Z"));
    try {
      const binding = {
        kind: "local",
        key: "local:/repo",
        rootPath: "/repo",
        displayName: "Project",
      };
      const conflictEvent = { type: "rebase-started", laneId: "lane-1", timestamp: "now" };
      const batch = {
        events: [
          {
            id: 1,
            timestamp: "2026-05-10T12:00:01.000Z",
            category: "not_a_category",
            payload: { type: "conflict_event", event: conflictEvent },
          },
          {
            id: 2,
            timestamp: "2026-05-10T12:00:02.000Z",
            category: "dag_mutation",
            payload: { type: "conflict_event", event: conflictEvent },
          },
        ],
        nextCursor: 2,
        hasMore: false,
        eventEpoch: "epoch-1",
      };
      let served = false;
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          if (served) return { ...batch, events: [] };
          served = true;
          return batch;
        }
        throw new Error(`unexpected IPC: ${channel}`);
      });
      const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
        (globalThis as any).__adeBridge = value;
      });
      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");
      const bridge = (globalThis as any).__adeBridge;
      const conflicts = vi.fn();
      const stopConflicts = bridge.conflicts.onEvent(conflicts);
      // Subscribing to project state is what starts the poller.
      const stopPolling = bridge.project.onStateEvent(vi.fn());
      await vi.advanceTimersByTimeAsync(2_000);

      // The `dag_mutation` twin proves the batch was processed at all; the
      // unknown one carries the identical payload and must not arrive.
      expect(conflicts).toHaveBeenCalledTimes(1);
      expect(conflicts).toHaveBeenCalledWith(conflictEvent);
      stopConflicts();
      stopPolling();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps polling local runtime events after a stream timeout", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const binding = {
        kind: "local",
        key: "local:/repo",
        rootPath: "/repo",
        displayName: "Project",
      };
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          throw new Error("Timed out waiting for remote ADE service method ade/actions/call.");
        }
        throw new Error(`unexpected IPC: ${channel}`);
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const unsubscribe = bridge.project.onStateEvent(vi.fn());
      await vi.advanceTimersByTimeAsync(0);

      const streamCallCount = () =>
        invoke.mock.calls.filter(([channel]) => channel === IPC.localRuntimeStreamEvents).length;
      expect(streamCallCount()).toBe(1);
      expect(warn).toHaveBeenCalledWith(
        "ADE runtime event polling failed",
        expect.any(Error),
      );

      await vi.advanceTimersByTimeAsync(2_000);
      expect(streamCallCount()).toBe(2);

      unsubscribe();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("switches event polling to the new runtime binding", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const localBinding = {
        kind: "local",
        key: "local:/repo",
        rootPath: "/repo",
        displayName: "Project",
      };
      const remoteBinding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/repo",
        displayName: "Project",
      };
      let binding: typeof localBinding | typeof remoteBinding = localBinding;
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          throw new Error("Timed out waiting for remote ADE service method ade/actions/call.");
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return { events: [], nextCursor: 0, hasMore: false };
        }
        if (channel === IPC.remoteRuntimeGetConnectionSnapshot) {
          return { connections: [], connectedCount: 0, updatedAt: 1 };
        }
        throw new Error(`unexpected IPC: ${channel}`);
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const unsubscribeState = bridge.project.onStateEvent(vi.fn());
      const unsubscribeBinding = bridge.app.onProjectBindingChanged(vi.fn());
      await vi.advanceTimersByTimeAsync(0);

      const localStreamCallCount = () =>
        invoke.mock.calls.filter(([channel]) => channel === IPC.localRuntimeStreamEvents).length;
      const remoteStreamCallCount = () =>
        invoke.mock.calls.filter(([channel]) => channel === IPC.remoteRuntimeStreamEvents).length;
      expect(localStreamCallCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(localStreamCallCount()).toBe(2);
      expect(remoteStreamCallCount()).toBe(0);

      const bindingListener = on.mock.calls.find(([channel]) => channel === IPC.appProjectBindingChanged)?.[1];
      expect(typeof bindingListener).toBe("function");
      binding = remoteBinding;
      bindingListener({}, remoteBinding);
      await vi.advanceTimersByTimeAsync(0);

      expect(remoteStreamCallCount()).toBe(1);

      unsubscribeBinding();
      unsubscribeState();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("ignores stale stream errors after switching event polling bindings", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const localBinding = {
        kind: "local",
        key: "local:/repo",
        rootPath: "/repo",
        displayName: "Project",
      };
      const remoteBinding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/repo",
        displayName: "Project",
      };
      let binding: typeof localBinding | typeof remoteBinding = localBinding;
      let rejectLocalStream = (_error: Error): void => {
        throw new Error("local stream was not started");
      };
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          return await new Promise((_resolve, reject) => {
            rejectLocalStream = reject;
          });
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return { events: [], nextCursor: 0, hasMore: false };
        }
        if (channel === IPC.remoteRuntimeGetConnectionSnapshot) {
          return { connections: [], connectedCount: 0, updatedAt: 1 };
        }
        throw new Error(`unexpected IPC: ${channel}`);
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const unsubscribeState = bridge.project.onStateEvent(vi.fn());
      const unsubscribeBinding = bridge.app.onProjectBindingChanged(vi.fn());
      await vi.advanceTimersByTimeAsync(0);

      const localStreamCallCount = () =>
        invoke.mock.calls.filter(([channel]) => channel === IPC.localRuntimeStreamEvents).length;
      const remoteStreamCallCount = () =>
        invoke.mock.calls.filter(([channel]) => channel === IPC.remoteRuntimeStreamEvents).length;
      expect(localStreamCallCount()).toBe(1);
      expect(remoteStreamCallCount()).toBe(0);

      const bindingListener = on.mock.calls.find(([channel]) => channel === IPC.appProjectBindingChanged)?.[1];
      expect(typeof bindingListener).toBe("function");
      binding = remoteBinding;
      bindingListener({}, remoteBinding);
      rejectLocalStream?.(new Error("Local runtime project is not available for this window."));
      await vi.advanceTimersByTimeAsync(0);

      expect(warn).not.toHaveBeenCalled();
      expect(remoteStreamCallCount()).toBe(1);

      unsubscribeBinding();
      unsubscribeState();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("routes local project usage reads through the shared project runtime when bound", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const snapshot = {
      windows: [],
      pacing: {
        status: "on-track",
        projectedWeeklyPercent: 0,
        weekElapsedPercent: 0,
        expectedPercent: 0,
        deltaPercent: 0,
        etaHours: null,
        willLastToReset: true,
        resetsInHours: 0,
      },
      pacingByProvider: {},
      costs: [],
      extraUsage: [],
      dailyUsage7d: {},
      lastPolledAt: "2026-05-14T14:00:00.000Z",
      errors: [],
    };
    const refreshed = { ...snapshot, lastPolledAt: "2026-05-14T14:01:00.000Z" };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain !== "usage") throw new Error("unexpected local runtime domain");
        return {
          ok: true,
          domain: request.domain,
          action: request.action,
          result: request.action === "forceRefresh" ? refreshed : snapshot,
          statusHints: {},
        };
      }
      if (
        channel === IPC.usageGetSnapshot
        || channel === IPC.usageRefresh
        || channel === IPC.usageRefreshHistory
        || channel === IPC.usageNoteDemand
      ) {
        throw new Error("local bound usage should not fall back to desktop usage IPC");
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.usage.getSnapshot()).resolves.toEqual(snapshot);
    await expect(bridge.usage.refresh()).resolves.toEqual(refreshed);
    await expect(bridge.usage.refreshHistory()).resolves.toEqual(snapshot);
    await expect(bridge.usage.noteDemand()).resolves.toEqual(snapshot);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "usage", action: "getUsageSnapshot" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "usage", action: "forceRefresh" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "usage", action: "refreshHistory" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "usage", action: "noteQuotaDemand" },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageGetSnapshot);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageRefresh);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageRefreshHistory);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageNoteDemand);
  });

  it("routes usage reads through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const snapshot = {
      windows: [],
      pacing: {
        status: "on-track",
        projectedWeeklyPercent: 0,
        weekElapsedPercent: 0,
        expectedPercent: 0,
        deltaPercent: 0,
        etaHours: null,
        willLastToReset: true,
        resetsInHours: 0,
      },
      pacingByProvider: {},
      costs: [],
      extraUsage: [],
      dailyUsage7d: {},
      lastPolledAt: "2026-05-14T14:00:00.000Z",
      errors: [],
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        return { ok: true, domain: request?.domain, action: request?.action, result: snapshot, statusHints: {} };
      }
      if (
        channel === IPC.usageGetSnapshot
        || channel === IPC.usageRefresh
        || channel === IPC.usageRefreshHistory
        || channel === IPC.usageNoteDemand
      ) {
        throw new Error("remote usage should not call desktop usage IPC");
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.usage.getSnapshot()).resolves.toEqual(snapshot);
    await expect(bridge.usage.refresh()).resolves.toEqual(snapshot);
    await expect(bridge.usage.refreshHistory()).resolves.toEqual(snapshot);
    await expect(bridge.usage.noteDemand()).resolves.toEqual(snapshot);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "usage", action: "getUsageSnapshot" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "usage", action: "forceRefresh" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "usage", action: "refreshHistory" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "usage", action: "noteQuotaDemand" },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageGetSnapshot);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageRefresh);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageRefreshHistory);
    expect(invoke).not.toHaveBeenCalledWith(IPC.usageNoteDemand);
  });

  it("routes project local-data cleanup through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const args = { packs: true, logs: true };
    const result = {
      deletedPaths: ["/remote/project/.ade/artifacts", "/remote/project/.ade/transcripts/logs"],
      clearedAt: "2026-05-10T12:00:00.000Z",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "ade_project", action: "clearLocalData", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.project.clearLocalData(args)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "ade_project",
        action: "clearLocalData",
        args,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.projectClearLocalData, args);
  });

  it("routes session deltas and artifact previews through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const delta = { sessionId: "session-1", filesChanged: 2 };
    const preview = "data:image/png;base64,AAAA";
    const drafts = [{
      id: "stash-1",
      text: "Fix the parser",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-07-28T12:00:00.000Z",
    }];
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "session" && request.action === "getDelta") {
          return { ok: true, domain: "session", action: "getDelta", result: delta, statusHints: {} };
        }
        if (request?.domain === "computer_use_artifacts" && request.action === "readArtifactPreview") {
          return {
            ok: true,
            domain: "computer_use_artifacts",
            action: "readArtifactPreview",
            result: preview,
            statusHints: {},
          };
        }
        if (request?.domain === "chat" && request.action === "listDrafts") {
          return {
            ok: true,
            domain: "chat",
            action: "listDrafts",
            result: drafts,
            statusHints: {},
          };
        }
        if (request?.domain === "chat" && request.action === "createDraft") {
          return {
            ok: true,
            domain: "chat",
            action: "createDraft",
            result: drafts[0],
            statusHints: {},
          };
        }
        if (request?.domain === "chat" && request.action === "deleteDraft") {
          return {
            ok: true,
            domain: "chat",
            action: "deleteDraft",
            result: true,
            statusHints: {},
          };
        }
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.sessions.getDelta("session-1")).resolves.toEqual(delta);
    await expect(bridge.computerUse.readArtifactPreview({ uri: ".ade/artifacts/proof.png" })).resolves.toBe(preview);
    await expect(bridge.agentChat.drafts.list()).resolves.toEqual(drafts);
    await expect(bridge.agentChat.drafts.create({
      text: "Fix the parser",
    })).resolves.toEqual(drafts[0]);
    await expect(bridge.agentChat.drafts.delete({
      id: "stash-1",
    })).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "session",
        action: "getDelta",
        args: { sessionId: "session-1" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "listDrafts",
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "createDraft",
        args: { text: "Fix the parser" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "deleteDraft",
        args: { id: "stash-1" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "computer_use_artifacts",
        action: "readArtifactPreview",
        args: { uri: ".ade/artifacts/proof.png" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.sessionsGetDelta, { sessionId: "session-1" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.computerUseReadArtifactPreview, { uri: ".ade/artifacts/proof.png" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsCreate, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsDelete, expect.anything());
  });

  it("routes drafts list, create, and delete through their explicit captured binding", async () => {
    const activeBinding = {
      kind: "local",
      key: "local:/active",
      rootPath: "/active",
      displayName: "Active",
    };
    const capturedBinding = {
      kind: "remote",
      key: "remote:stash-owner:stash-project",
      targetId: "stash-owner",
      runtimeName: "Stash owner",
      projectId: "stash-project",
      rootPath: "/remote/stash-project",
      displayName: "Stash project",
    };
    const created = {
      id: "stash-1",
      text: "Keep this owner",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-07-28T12:00:00.000Z",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: activeBinding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as {
          request?: { domain?: string; action?: string };
        } | undefined)?.request;
        if (request?.action === "listDrafts") return { result: [created] };
        if (request?.action === "createDraft") return { result: created };
        if (request?.action === "deleteDraft") return { result: true };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: {
        invoke,
        on: vi.fn(),
        removeListener: vi.fn(),
      },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.drafts.list(capturedBinding)).resolves.toEqual([created]);
    await expect(bridge.agentChat.drafts.create(
      { text: "Keep this owner" },
      capturedBinding,
    )).resolves.toEqual(created);
    await expect(bridge.agentChat.drafts.delete(
      { id: created.id },
      capturedBinding,
    )).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: capturedBinding.targetId,
      projectId: capturedBinding.projectId,
      projectRootPath: capturedBinding.rootPath,
      request: {
        domain: "chat",
        action: "listDrafts",
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: capturedBinding.targetId,
      projectId: capturedBinding.projectId,
      projectRootPath: capturedBinding.rootPath,
      request: {
        domain: "chat",
        action: "createDraft",
        args: { text: "Keep this owner" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: capturedBinding.targetId,
      projectId: capturedBinding.projectId,
      projectRootPath: capturedBinding.rootPath,
      request: {
        domain: "chat",
        action: "deleteDraft",
        args: { id: created.id },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsCreate, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsDelete, expect.anything());
  });

  // The action registry answers lifecycle mutations with an `{ ok, sessionId,
  // … }` envelope while the local IPC handlers answer with a bare boolean.
  // Callers get the boolean either way, so a runtime-bound window can't report
  // an applied snooze/wake as a no-op.
  it("normalizes runtime lifecycle envelopes to the local path's boolean", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const envelopes: Record<string, unknown> = {
      snoozeSession: { ok: true, sessionId: "session-1", snoozedUntil: "2026-03-17T04:00:00.000Z" },
      wakeSession: { ok: false, sessionId: "session-1", reason: "manual" },
      setSettleOverride: { ok: true, sessionId: "session-1", settleOverride: "active" },
      clearWokeMarker: { ok: true, sessionId: "session-1" },
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "session" && request.action && request.action in envelopes) {
          return {
            ok: true,
            domain: "session",
            action: request.action,
            result: envelopes[request.action],
            statusHints: {},
          };
        }
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.sessions.snoozeSession("session-1", "2026-03-17T04:00:00.000Z")).resolves.toBe(true);
    await expect(bridge.sessions.wakeSession("session-1")).resolves.toBe(false);
    await expect(bridge.sessions.setSettleOverride("session-1", "active")).resolves.toBe(true);
    await expect(bridge.sessions.clearWokeMarker("session-1")).resolves.toBe(true);

    expect(invoke).not.toHaveBeenCalledWith(IPC.sessionsSnooze, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.sessionsWake, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.sessionsSetSettleOverride, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.sessionsClearWokeMarker, expect.anything());
  });

  it("passes local lifecycle booleans through unchanged", async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.sessionsWake) return false;
      if (
        channel === IPC.sessionsSnooze
        || channel === IPC.sessionsSetSettleOverride
        || channel === IPC.sessionsClearWokeMarker
      ) {
        return true;
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.sessions.snoozeSession("session-1", "2026-03-17T04:00:00.000Z")).resolves.toBe(true);
    await expect(bridge.sessions.wakeSession("session-1")).resolves.toBe(false);
    await expect(bridge.sessions.setSettleOverride("session-1", "active")).resolves.toBe(true);
    await expect(bridge.sessions.clearWokeMarker("session-1")).resolves.toBe(true);
  });

  it("routes Linear CTO read-model calls through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const catalog = { users: [{ id: "user-1" }], labels: [{ id: "label-1" }], states: [{ id: "state-1" }] };
    const ingressStatus = { configured: true, webhookUrl: "https://linear.example/webhook" };
    const projects = [{ id: "project-1", name: "ADE" }];
    const picker = { projects, users: catalog.users, states: catalog.states };
    const search = { issues: [{ id: "issue-1", title: "Fix routing" }], pageInfo: { hasNextPage: false, endCursor: null } };
    const connection = { tokenStored: true, connected: true, viewerId: "user-1", viewerName: "Arul", checkedAt: "2026-05-10T00:00:00.000Z", message: null };
    const quickView = { connection, organization: { id: "org-1" }, viewer: { id: "user-1" }, projects, teams: [], assignedIssues: [], recentIssues: [], fetchedAt: "2026-05-10T00:00:00.000Z", sdk: { packageName: "@linear/sdk", surfaces: [] } };
    const route = { workflowId: "workflow-1", reason: "matched" };
    const oauthStart = { sessionId: "linear-oauth-1", authUrl: "https://linear.app/oauth/authorize", redirectUri: "http://127.0.0.1:19836/oauth/callback" };
    const oauthSession = { status: "completed", connection };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "linear_issue_tracker" && request.action === "getWorkflowCatalog") {
          return { ok: true, domain: request.domain, action: request.action, result: catalog, statusHints: {} };
        }
        if (
          request?.domain === "linear_credentials" &&
          (
            request.action === "setToken" ||
            request.action === "clearToken" ||
            request.action === "setOAuthClientCredentials" ||
            request.action === "clearOAuthClientCredentials"
          )
        ) {
          return { ok: true, domain: request.domain, action: request.action, result: undefined, statusHints: {} };
        }
        if (request?.domain === "linear_issue_tracker" && request.action === "getConnectionStatus") {
          return { ok: true, domain: request.domain, action: request.action, result: connection, statusHints: {} };
        }
        if (request?.domain === "linear_issue_tracker" && request.action === "getQuickView") {
          return { ok: true, domain: request.domain, action: request.action, result: quickView, statusHints: {} };
        }
        if (request?.domain === "linear_routing" && request.action === "simulateRoute") {
          return { ok: true, domain: request.domain, action: request.action, result: route, statusHints: {} };
        }
        if (request?.domain === "linear_oauth" && request.action === "startSession") {
          return { ok: true, domain: request.domain, action: request.action, result: oauthStart, statusHints: {} };
        }
        if (request?.domain === "linear_oauth" && request.action === "getSession") {
          return { ok: true, domain: request.domain, action: request.action, result: oauthSession, statusHints: {} };
        }
        if (request?.domain === "linear_ingress" && request.action === "ensureRelayWebhook") {
          return { ok: true, domain: request.domain, action: request.action, result: undefined, statusHints: {} };
        }
        if (request?.domain === "linear_ingress" && request.action === "getStatus") {
          return { ok: true, domain: request.domain, action: request.action, result: ingressStatus, statusHints: {} };
        }
        if (request?.domain === "linear_issue_tracker" && request.action === "listProjects") {
          return { ok: true, domain: request.domain, action: request.action, result: projects, statusHints: {} };
        }
        if (request?.domain === "linear_issue_tracker" && request.action === "getIssuePickerData") {
          return { ok: true, domain: request.domain, action: request.action, result: picker, statusHints: {} };
        }
        if (request?.domain === "linear_issue_tracker" && request.action === "searchIssues") {
          return { ok: true, domain: request.domain, action: request.action, result: search, statusHints: {} };
        }
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.cto.getLinearConnectionStatus()).resolves.toEqual(connection);
    await expect(bridge.cto.setLinearToken({ token: "lin-token" })).resolves.toEqual(connection);
    await expect(bridge.cto.clearLinearToken()).resolves.toEqual(connection);
    await expect(bridge.cto.setLinearOAuthClient({ clientId: "client-id", clientSecret: "secret" })).resolves.toEqual(connection);
    await expect(bridge.cto.clearLinearOAuthClient()).resolves.toEqual(connection);
    await expect(bridge.cto.getLinearQuickView()).resolves.toEqual(quickView);
    await expect(bridge.cto.startLinearOAuth()).resolves.toEqual(oauthStart);
    await expect(bridge.cto.getLinearOAuthSession({ sessionId: "linear-oauth-1" })).resolves.toEqual(oauthSession);
    await expect(bridge.cto.getLinearProjects()).resolves.toEqual(projects);
    await expect(bridge.cto.getLinearIssuePickerData()).resolves.toEqual(picker);
    await expect(bridge.cto.searchLinearIssues({ query: "routing" })).resolves.toEqual(search);

    const actions = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => (payload as { request: { domain: string; action: string; args?: unknown; arg?: unknown } }).request);
    expect(actions).toEqual([
      { domain: "linear_issue_tracker", action: "getConnectionStatus" },
      { domain: "linear_credentials", action: "setToken", arg: "lin-token" },
      { domain: "linear_issue_tracker", action: "getConnectionStatus" },
      { domain: "linear_credentials", action: "clearToken" },
      { domain: "linear_issue_tracker", action: "getConnectionStatus" },
      { domain: "linear_credentials", action: "setOAuthClientCredentials", args: { clientId: "client-id", clientSecret: "secret" } },
      { domain: "linear_issue_tracker", action: "getConnectionStatus" },
      { domain: "linear_credentials", action: "clearOAuthClientCredentials" },
      { domain: "linear_issue_tracker", action: "getConnectionStatus" },
      { domain: "linear_issue_tracker", action: "getQuickView" },
      { domain: "linear_oauth", action: "startSession" },
      { domain: "linear_oauth", action: "getSession", arg: "linear-oauth-1" },
      { domain: "linear_issue_tracker", action: "listProjects" },
      { domain: "linear_issue_tracker", action: "getIssuePickerData" },
      { domain: "linear_issue_tracker", action: "searchIssues", args: { query: "routing" } },
    ]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoGetLinearConnectionStatus);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoSetLinearToken, { token: "lin-token" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoClearLinearToken);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoSetLinearOAuthClient, { clientId: "client-id", clientSecret: "secret" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoClearLinearOAuthClient);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoGetLinearQuickView);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoStartLinearOAuth);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoGetLinearOAuthSession, { sessionId: "linear-oauth-1" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoGetLinearProjects);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoGetLinearIssuePickerData);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoSearchLinearIssues, { query: "routing" });
  });

  it("routes CTO identity session and project scan calls through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const ctoSession = { id: "session-cto", identityKey: "cto" };
    const scan = { detection: null };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "chat" && request.action === "ensureCtoSession") {
          return { ok: true, domain: request.domain, action: request.action, result: ctoSession, statusHints: {} };
        }
        if (request?.domain === "cto_state" && request.action === "runProjectScan") {
          return { ok: true, domain: request.domain, action: request.action, result: scan, statusHints: {} };
        }
      }
      return undefined;
    });
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.cto.ensureSession({ modelId: "claude-sonnet", reasoningEffort: "high" })).resolves.toEqual(ctoSession);
    await expect(bridge.cto.runProjectScan()).resolves.toEqual(scan);

    const actions = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => (payload as { request: { domain: string; action: string; args?: unknown } }).request);
    expect(actions).toEqual([
      { domain: "chat", action: "ensureCtoSession", args: { modelId: "claude-sonnet", reasoningEffort: "high" } },
      { domain: "cto_state", action: "runProjectScan" },
    ]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoEnsureSession, { modelId: "claude-sonnet", reasoningEffort: "high" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoRunProjectScan);
  });

  it("routes history list operations through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const operation = {
      id: "operation-1",
      kind: "git",
      status: "completed",
      startedAt: "2026-05-10T12:00:00.000Z",
      completedAt: "2026-05-10T12:00:01.000Z",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "operation", action: "list", result: [operation], statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.history.listOperations({ limit: 10 })).resolves.toEqual([operation]);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "operation",
        action: "list",
        args: { limit: 10 },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.historyListOperations, { limit: 10 });
  });

  it("guards git conflict actions against malformed lane args", async () => {
    const result = { success: true };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.gitRebaseContinue) return result;
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.git.rebaseContinue(null)).rejects.toThrow("laneId is required.");
    await expect(bridge.git.mergeAbort({})).rejects.toThrow("laneId is required.");
    await expect(bridge.git.rebaseContinue(" lane-1 ")).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.gitRebaseContinue, { laneId: "lane-1" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.gitMergeAbort, expect.anything());
  });

  it("exports history using rows from a bound remote project runtime", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Remote Project",
    };
    const operation = {
      id: "operation-1",
      laneId: "lane-1",
      laneName: "Lane 1",
      kind: "git_push",
      status: "succeeded",
      startedAt: "2026-05-10T12:00:00.000Z",
      endedAt: "2026-05-10T12:00:01.000Z",
      preHeadSha: "abc",
      postHeadSha: "def",
      metadataJson: "{}",
    };
    const exportResult = {
      cancelled: false,
      savedPath: "/tmp/ade-history.json",
      bytesWritten: 120,
      exportedAt: "2026-05-10T12:00:02.000Z",
      rowCount: 1,
      format: "json",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "operation", action: "list", result: [operation], statusHints: {} };
      }
      if (channel === IPC.historyExportOperations) {
        return exportResult;
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.history.exportOperations({
      format: "json",
      status: "succeeded",
      laneId: "lane-1",
      limit: 25,
    })).resolves.toEqual(exportResult);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "operation",
        action: "list",
        args: {
          laneId: "lane-1",
          status: "succeeded",
          limit: 25,
        },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.historyExportOperations, {
      format: "json",
      status: "succeeded",
      laneId: "lane-1",
      limit: 25,
      rows: [operation],
      project: {
        rootPath: "/remote/project",
        displayName: "Remote Project",
      },
    });
  });

  it("routes Phase 3 acceptance actions through a bound remote runtime", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { domain?: string; action?: string } } | undefined)?.request;
        return {
          ok: true,
          domain: request?.domain,
          action: request?.action,
          result: { ok: true },
          statusHints: {},
        };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.lanes.create({ name: "Remote lane" });
    await bridge.agentChat.create({ laneId: "lane-1", provider: "codex", model: "gpt-5.4" });
    await bridge.agentChat.send({ sessionId: "chat-1", text: "hello" });
    await bridge.git.commit({ laneId: "lane-1", message: "checkpoint" });
    await bridge.git.push({ laneId: "lane-1" });
    await bridge.prs.createFromLane({ laneId: "lane-1", title: "Remote PR", body: "Proof" });
    await bridge.prs.preflightCreateLaneFromPrBranch({
      repoOwner: "owner",
      repoName: "repo",
      githubPrNumber: 12,
    });
    await bridge.prs.createLaneFromPrBranch({
      repoOwner: "owner",
      repoName: "repo",
      githubPrNumber: 12,
    });

    const actions = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => (payload as { request: { domain: string; action: string } }).request);
    expect(actions.map((request) => `${request.domain}.${request.action}`)).toEqual([
      "lane.create",
      "chat.createSession",
      "chat.sendMessage",
      "git.commit",
      "git.push",
      "pr.createFromLane",
      "pr.preflightCreateLaneFromPrBranch",
      "pr.createLaneFromPrBranch",
    ]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesCreate, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatCreate, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.gitCommit, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.gitPush, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsCreateFromLane, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsPreflightCreateLaneFromPrBranch, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsCreateLaneFromPrBranch, expect.anything());
  });

  it("routes GitHub repo metadata through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const labels = [{ name: "bug", color: "d73a4a" }];
    const collaborators = [{ login: "octocat", avatarUrl: "https://example.test/octocat.png" }];
    const autolinks = [{ id: 1, keyPrefix: "ADE-", urlTemplate: "https://example.test/<num>", isAlphanumeric: false }];
    const createdAutolink = { id: 2, keyPrefix: "ADEPR-", urlTemplate: "https://ade-app.dev/open?number=<num>", isAlphanumeric: false };
    const remoteStatus = { repo: { owner: "acme", name: "repo" }, hasOrigin: true };
    const appInstallationStatus = {
      repo: { owner: "acme", name: "repo" },
      appName: "ADE",
      appSlug: "daex-for-github",
      installUrl: "https://github.com/apps/daex-for-github/installations/new",
      manageUrl: "https://github.com/settings/installations",
      relayConfigured: true,
      installed: true,
      state: "configured",
      installationId: 123,
      repositorySelection: "all",
      lastSeenAt: "2026-06-30T00:00:00.000Z",
      webhookEvents: ["installation", "installation_repositories", "pull_request"],
      missingWebhookEvents: [],
      webhookState: "active",
      webhookLastSeenAt: "2026-06-30T00:00:00.000Z",
      checkedAt: "2026-06-30T00:00:00.000Z",
      error: null,
    };
    const myRepos = {
      repos: [{
        owner: "acme",
        name: "repo",
        fullName: "acme/repo",
        isPrivate: false,
        pushedAt: null,
        defaultBranch: "main",
        htmlUrl: "https://github.com/acme/repo",
        cloneUrl: "https://github.com/acme/repo.git",
        sshUrl: "git@github.com:acme/repo.git",
      }],
    };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeListMyGitHubRepos) {
        return myRepos;
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { action?: string } } | undefined)?.request;
        if (request?.action === "listRepoLabels") {
          return { ok: true, domain: "github", action: "listRepoLabels", result: labels, statusHints: {} };
        }
        if (request?.action === "listRepoCollaborators") {
          return {
            ok: true,
            domain: "github",
            action: "listRepoCollaborators",
            result: collaborators,
            statusHints: {},
          };
        }
        if (request?.action === "listRepoAutolinks") {
          return {
            ok: true,
            domain: "github",
            action: "listRepoAutolinks",
            result: autolinks,
            statusHints: {},
          };
        }
        if (request?.action === "createRepoAutolink") {
          return {
            ok: true,
            domain: "github",
            action: "createRepoAutolink",
            result: createdAutolink,
            statusHints: {},
          };
        }
        if (request?.action === "getRemoteStatus") {
          return {
            ok: true,
            domain: "github",
            action: "getRemoteStatus",
            result: remoteStatus,
            statusHints: {},
          };
        }
        if (request?.action === "getAppInstallationStatus") {
          return {
            ok: true,
            domain: "github",
            action: "getAppInstallationStatus",
            result: appInstallationStatus,
            statusHints: {},
          };
        }
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.github.listRepoLabels({ owner: "acme", name: "repo" })).resolves.toEqual(labels);
    await expect(bridge.github.listRepoCollaborators({ owner: "acme", name: "repo" })).resolves.toEqual(collaborators);
    await expect(bridge.github.listRepoAutolinks({ owner: "acme", name: "repo" })).resolves.toEqual(autolinks);
    await expect(bridge.github.createRepoAutolink({
      owner: "acme",
      name: "repo",
      keyPrefix: "ADEPR-",
      urlTemplate: "https://ade-app.dev/open?number=<num>",
      isAlphanumeric: false,
    })).resolves.toEqual(createdAutolink);
    await expect(bridge.github.getRemoteStatus({ forceRefresh: true })).resolves.toEqual(remoteStatus);
    await expect(bridge.github.getAppInstallationStatus({ owner: "acme", name: "repo" })).resolves.toEqual(appInstallationStatus);
    await expect(bridge.github.getAppInstallationStatus({ owner: "acme", name: "repo", forceRefresh: true })).resolves.toEqual(appInstallationStatus);
    await expect(bridge.github.listMyRepos({ search: "repo" })).resolves.toEqual(myRepos);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "listRepoLabels",
        args: { owner: "acme", name: "repo" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "listRepoCollaborators",
        args: { owner: "acme", name: "repo" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "listRepoAutolinks",
        args: { owner: "acme", name: "repo" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "createRepoAutolink",
        args: {
          owner: "acme",
          name: "repo",
          keyPrefix: "ADEPR-",
          urlTemplate: "https://ade-app.dev/open?number=<num>",
          isAlphanumeric: false,
        },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "getRemoteStatus",
        args: { forceRefresh: true },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "getAppInstallationStatus",
        args: { owner: "acme", name: "repo" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "getAppInstallationStatus",
        args: { owner: "acme", name: "repo", forceRefresh: true },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeListMyGitHubRepos, {
      id: "target-1",
      input: { search: "repo" },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubListRepoLabels, { owner: "acme", name: "repo" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubListRepoCollaborators, { owner: "acme", name: "repo" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubListRepoAutolinks, { owner: "acme", name: "repo" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubCreateRepoAutolink, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubGetRemoteStatus, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubGetAppInstallationStatus, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubListMyRepos, expect.anything());
  });

  it("routes GitHub publish through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
	    const result = {
	      state: "pushed",
	      owner: "acme",
	      name: "repo",
	      fullName: "acme/repo",
	      htmlUrl: "https://github.com/acme/repo",
	    };
	    const input = { owner: "acme", name: "repo", isPrivate: true };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "github", action: "publishCurrentProject", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.github.publishCurrentProject(input)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "github",
        action: "publishCurrentProject",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubPublishCurrentProject, input);
  });

  it("does not fall back to local slash commands after a remote empty result", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const input = { laneId: "lane-1", provider: "codex" };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "chat", action: "getSlashCommands", result: [], statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.slashCommands(input)).resolves.toEqual([]);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "getSlashCommands",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatSlashCommands, input);
  });

  it("routes CLI agent launches through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const input = {
      laneId: "lane-1",
      provider: "codex",
      model: "gpt-5.5",
      kickoffPrompt: "Work this issue",
      linearIssues: [{ id: "issue-1" }],
    };
    const result = {
      sessionId: "term-1",
      ptyId: "pty-1",
      pid: 123,
      attachedLinearIssueIds: ["issue-1"],
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "chat", action: "launchCli", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.agentChat.launchCli(input)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "chat",
        action: "launchCli",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatLaunchCli, input);
  });

  it("does not fall back to a local PR lookup when remote open-in-GitHub misses", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "pr", action: "listAll", result: [], statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.prs.openInGitHub("pr-404")).rejects.toThrow(/Remote PR pr-404/);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "pr",
        action: "listAll",
        args: {},
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsOpenInGitHub, { prId: "pr-404" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.appOpenExternal, expect.anything());
  });

  it("routes PTY creation through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const input = {
      laneId: "lane-1",
      startupCommand: "codex login",
      tracked: true,
      toolType: "shell",
    };
    const result = { ptyId: "pty-1", sessionId: "session-1" };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "pty", action: "create", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.pty.create(input)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "pty",
        action: "create",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ptyCreate, input);
  });

  it("routes PTY sendToSession through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const input = {
      sessionId: "session-1",
      text: "keep going",
      cols: 100,
      rows: 30,
    };
    const result = {
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 123,
      session: null,
      resumed: true,
      reusedExistingRuntime: true,
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "pty", action: "sendToSession", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.pty.sendToSession(input)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "pty",
        action: "sendToSession",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ptySendToSession, input);
  });

  it("routes PTY sendToSession through an explicit project pin", async () => {
    const pin = {
      kind: "local",
      key: "local:/origin/project",
      rootPath: "/origin/project",
      displayName: "Origin",
    } as const;
    const input = {
      sessionId: "session-1",
      text: "keep going",
      cols: 100,
      rows: 30,
    };
    const result = {
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 123,
      session: null,
      resumed: true,
      reusedExistingRuntime: true,
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.localRuntimeCallAction) {
        return { ok: true, domain: "pty", action: "sendToSession", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.pty.sendToSession(input, pin)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/origin/project",
      request: {
        domain: "pty",
        action: "sendToSession",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).not.toHaveBeenCalledWith(IPC.ptySendToSession, input);
  });

  it("routes PTY resumeSession through a remote project runtime when bound", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const input = {
      sessionId: "session-1",
      cols: 100,
      rows: 30,
    };
    const result = {
      ptyId: "pty-1",
      sessionId: "session-1",
      pid: 123,
      session: null,
      resumed: true,
      reusedExistingRuntime: false,
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { ok: true, domain: "pty", action: "resumeSession", result, statusHints: {} };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.pty.resumeSession(input)).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "pty",
        action: "resumeSession",
        args: input,
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.ptyResumeSession, input);
  });

  it("routes App Control attachToTarget through the remote runtime as a lane args object", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const result = {
      id: "session-1",
      status: "connected",
      targetId: "target-2",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return {
          ok: true,
          domain: "app_control",
          action: "attachToTarget",
          result,
          statusHints: {},
        };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.appControl.attachToTarget({
      targetId: "target-2",
      laneId: "lane-1",
    })).resolves.toEqual(result);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "app_control",
        action: "attachToTarget",
        args: { targetId: "target-2", laneId: "lane-1" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.appControlAttachToTarget, expect.anything());
  });

  it("routes OpenCode diagnostics and Cursor Cloud stream subscriptions through a remote runtime", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const diagnostics = { version: 1, sessions: [] };
    const installed = { installed: true, source: "bundled" };
    const stream = { subscriptionId: "cursor-cloud-stream-agent-1-run-1" };
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (payload as { request?: { action?: string } }).request;
        if (request?.action === "getOpenCodeRuntimeDiagnostics") {
          return { ok: true, domain: "ai", action: request.action, result: diagnostics, statusHints: {} };
        }
        if (request?.action === "isOpenCodeInstalled") {
          return { ok: true, domain: "ai", action: request.action, result: installed, statusHints: {} };
        }
        if (request?.action === "cursorCloudStreamRun") {
          return { ok: true, domain: "ai", action: request.action, result: stream, statusHints: {} };
        }
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.ai.getOpenCodeRuntimeDiagnostics()).resolves.toEqual(diagnostics);
    await expect(bridge.ai.isOpenCodeInstalled()).resolves.toEqual(installed);
    await expect(bridge.ai.cursorCloudStreamRun({ agentId: "agent-1", runId: "run-1" })).resolves.toEqual(stream);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ai", action: "getOpenCodeRuntimeDiagnostics" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ai", action: "isOpenCodeInstalled" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-1",
      request: {
        domain: "ai",
        action: "cursorCloudStreamRun",
        args: { agentId: "agent-1", runId: "run-1" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.aiGetOpenCodeRuntimeDiagnostics);
    expect(invoke).not.toHaveBeenCalledWith(IPC.aiIsOpenCodeInstalled);
    expect(invoke).not.toHaveBeenCalledWith(IPC.aiCursorCloudStreamRun, expect.anything());
  });

  it("fans out remote PTY data notifications from the live runtime event stream", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const ptyEvent = {
      ptyId: "pty-1",
      sessionId: "session-1",
      data: "hello from studio",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    const unsubscribe = bridge.pty.onData(callback);

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:01.000Z",
        category: "pty",
        payload: { type: "pty_data", event: ptyEvent },
      },
    });
    expect(callback).toHaveBeenCalledWith(ptyEvent);

    unsubscribe();
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 2,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "pty",
        payload: { type: "pty_data", event: { ...ptyEvent, data: "later" } },
      },
    });
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("filters remote PTY data notifications to subscribed terminal ids", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    bridge.pty.onData(callback);
    await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-visible"] });

    expect(invoke).toHaveBeenCalledWith(IPC.ptyDataSubscriptions, {
      ptyIds: ["pty-visible"],
    });

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:01.000Z",
        category: "pty",
        payload: {
          type: "pty_data",
          event: { ptyId: "pty-hidden", sessionId: "session-hidden", data: "hidden" },
        },
      },
    });
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 2,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "pty",
        payload: {
          type: "pty_data",
          event: { ptyId: "pty-visible", sessionId: "session-visible", data: "visible" },
        },
      },
    });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({
      ptyId: "pty-visible",
      sessionId: "session-visible",
      data: "visible",
    });
  });

  it("dispatches live runtime notifications when event ids repeat after an epoch change", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo/project",
      rootPath: "/repo/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.localRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    bridge.pty.onData(callback);

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      eventEpoch: "epoch-before-restart",
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:01.000Z",
        category: "pty",
        payload: {
          type: "pty_data",
          event: { ptyId: "pty-1", sessionId: "session-1", data: "before" },
        },
      },
    });
    runtimeListener({}, {
      bindingKey: binding.key,
      eventEpoch: "epoch-after-restart",
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "pty",
        payload: {
          type: "pty_data",
          event: { ptyId: "pty-1", sessionId: "session-1", data: "after" },
        },
      },
    });

    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenNthCalledWith(1, {
      ptyId: "pty-1",
      sessionId: "session-1",
      data: "before",
    });
    expect(callback).toHaveBeenNthCalledWith(2, {
      ptyId: "pty-1",
      sessionId: "session-1",
      data: "after",
    });
  });

  it("fans out remote runtime events for routed project utility domains", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const usageUpdate = vi.fn();
    const automations = vi.fn();
    const conflicts = vi.fn();
    const rebase = vi.fn();
    const githubStatusChanged = vi.fn();
    const computerUse = vi.fn();
    const iosSimulator = vi.fn();
    const appControl = vi.fn();

    const unsubscribers = [
      bridge.usage.onUpdate(usageUpdate),
      bridge.automations.onEvent(automations),
      bridge.conflicts.onEvent(conflicts),
      bridge.rebase.onEvent(rebase),
      bridge.github.onStatusChanged(githubStatusChanged),
      bridge.computerUse.onEvent(computerUse),
      bridge.iosSimulator.onEvent(iosSimulator),
      bridge.appControl.onEvent(appControl),
    ];

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    const emit = (
      id: number,
      payload: Record<string, unknown>,
      category = "runtime",
    ) => {
      runtimeListener({}, {
        bindingKey: binding.key,
        event: {
          id,
          timestamp: `2026-05-10T12:00:${String(id).padStart(2, "0")}.000Z`,
          category,
          payload,
        },
      });
    };

    const usageSnapshot = { windows: [], pacing: {}, costs: [], extraUsage: [], lastPolledAt: "now", errors: [] };
    const automationEvent = { type: "runs-updated", automationId: "auto-1" };
    const conflictEvent = { type: "rebase-started", laneId: "lane-1", timestamp: "now" };
    const githubStatus = {
      tokenStored: true,
      patTokenStored: true,
      tokenDecryptionFailed: false,
      storageScope: "app",
      authSource: "pat",
      tokenType: "classic",
      repo: { owner: "acme", name: "repo" },
      hasOrigin: true,
      userLogin: "octocat",
      scopes: ["repo"],
      ghCliPath: null,
      ghAuthError: null,
      checkedAt: "now",
      repoAccessOk: true,
      repoAccessError: null,
      connected: true,
    };
    const computerUseEvent = { type: "artifact-ingested", artifactId: "artifact-1", at: "now" };
    const iosEvent = { type: "session-updated", session: null };
    const appControlEvent = { type: "session-updated", session: null };

    emit(1, { type: "usage", snapshot: usageSnapshot });
    emit(3, { ...automationEvent, source: "automations" });
    emit(4, { type: "conflict_event", event: conflictEvent }, "dag_mutation");
    emit(5, { type: "github_status_changed", event: githubStatus });
    emit(8, { type: "computer_use_event", event: computerUseEvent });
    emit(9, { type: "ios_simulator_event", event: iosEvent });
    emit(10, { type: "app_control_event", event: appControlEvent });

    expect(usageUpdate).toHaveBeenCalledWith(usageSnapshot);
    expect(automations).toHaveBeenCalledWith(automationEvent);
    expect(conflicts).toHaveBeenCalledWith(conflictEvent);
    expect(rebase).toHaveBeenCalledWith(conflictEvent);
    expect(githubStatusChanged).toHaveBeenCalledWith(githubStatus);
    expect(computerUse).toHaveBeenCalledWith(computerUseEvent);
    expect(iosSimulator).toHaveBeenCalledWith(iosEvent);
    expect(appControl).toHaveBeenCalledWith(appControlEvent);

    // A category this build does not know is dropped entire: the dispatch is
    // category-agnostic, so the guard is the whole enforcement.
    conflicts.mockClear();
    emit(12, { type: "conflict_event", event: conflictEvent }, "not_a_category");
    expect(conflicts).not.toHaveBeenCalled();

    const localUsageListener = on.mock.calls.find(([channel]) => channel === IPC.usageEvent)?.[1];
    expect(typeof localUsageListener).toBe("function");
    localUsageListener({}, { ...usageSnapshot, lastPolledAt: "newer-local-snapshot" });
    expect(usageUpdate).toHaveBeenCalledTimes(1);

    for (const unsubscribe of unsubscribers) unsubscribe();
    emit(11, { type: "usage", snapshot: { ...usageSnapshot, lastPolledAt: "later" } });
    expect(usageUpdate).toHaveBeenCalledTimes(1);
  });

  it("starts remote runtime event subscriptions without replaying buffered history", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-10T12:00:00.000Z"));
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const projectEvent = {
        type: "config-changed",
        at: "2026-05-10T11:55:00.000Z",
        filePath: "/remote/project/.ade/ade.yaml",
      };
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
          };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const callback = vi.fn();
      const unsubscribe = bridge.project.onStateEvent(callback);

      await vi.advanceTimersByTimeAsync(0);

      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeStreamEvents, {
        id: "target-1",
        projectId: "project-1",
        request: { cursor: 0, limit: 100, replay: false },
      });
      expect(callback).not.toHaveBeenCalledWith(projectEvent);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
	  });

  /**
   * Every rebind performed in here — the lazy session read, a project switch, a
   * remote open, a disconnect — used to mutate the module's binding silently.
   * That binding decides which usage feed this window accepts and which runtime
   * answers its reads, so a renderer that was never told kept rendering the
   * previous runtime's answer until main happened to push a binding of its own,
   * which it does not do for the bindings established in here. It is published
   * once per logical rebind: main's push for the binding we already adopted is
   * not a second one.
   */
  it("publishes an in-preload rebind once and does not repeat it for main's push", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Project" }, binding };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const bindingChanged = vi.fn();
    const unsubscribeBinding = bridge.app.onProjectBindingChanged(bindingChanged);

    // The lazy in-preload path: nothing in main pushed anything, the window
    // simply read its own session.
    await bridge.app.getWindowSession();
    expect(bindingChanged).toHaveBeenCalledTimes(1);
    expect(bindingChanged).toHaveBeenCalledWith(binding);

    // Main publishes the same binding for the same rebind: already adopted.
    const bindingListener = on.mock.calls.find(
      ([channel]) => channel === IPC.appProjectBindingChanged,
    )?.[1];
    expect(typeof bindingListener).toBe("function");
    bindingListener({}, { ...binding });
    expect(bindingChanged).toHaveBeenCalledTimes(1);

    // A binding that really is different still gets through, exactly once.
    bindingListener({}, null);
    expect(bindingChanged).toHaveBeenCalledTimes(2);
    expect(bindingChanged).toHaveBeenLastCalledWith(null);

    unsubscribeBinding();
  });

  it("does not notify project binding listeners for same-binding event polling gaps", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 42,
            hasMore: false,
            gap: true,
            eventEpoch: "epoch-a",
          };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const bindingChanged = vi.fn();
      const unsubscribeBinding = bridge.app.onProjectBindingChanged(bindingChanged);
      const unsubscribeEvents = bridge.project.onStateEvent(vi.fn());

      await vi.advanceTimersByTimeAsync(0);

      // The lazy session read discovers the binding this window was opened on,
      // and that IS a change from "unbound" — it is published exactly once.
      // What must not produce a second notification is the polling gap below:
      // the binding never moved, only the event cursor did.
      expect(bindingChanged).toHaveBeenCalledTimes(1);
      expect(bindingChanged).toHaveBeenCalledWith(binding);
      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeStreamEvents, {
        id: "target-1",
        projectId: "project-1",
        request: { cursor: 0, limit: 100, replay: false },
      });

      await vi.advanceTimersByTimeAsync(10_000);
      expect(bindingChanged).toHaveBeenCalledTimes(1);

      unsubscribeEvents();
      unsubscribeBinding();
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off idle remote runtime event polling after empty batches", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const streamRequests: unknown[] = [];
      const invoke = vi.fn(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(arg);
          return {
            events: [],
            nextCursor: 12,
            hasMore: false,
            eventEpoch: "epoch-a",
          };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const unsubscribe = bridge.project.onStateEvent(vi.fn());

      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(1);
      expect(streamRequests[0]).toMatchObject({
        request: { cursor: 0, limit: 100, replay: false },
      });

      await vi.advanceTimersByTimeAsync(2_499);
      expect(streamRequests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(streamRequests).toHaveLength(2);
      expect(streamRequests[1]).toMatchObject({
        request: { cursor: 12, limit: 100 },
      });
      expect((streamRequests[1] as { request?: { replay?: boolean } }).request?.replay).toBeUndefined();

      await vi.advanceTimersByTimeAsync(4_999);
      expect(streamRequests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(streamRequests).toHaveLength(3);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops remote event polling after disconnecting the active remote target", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const streamRequests: unknown[] = [];
      const invoke = vi.fn(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(arg);
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "epoch-a",
          };
        }
        if (channel === IPC.remoteRuntimeDisconnect) {
          return { disconnected: true };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const unsubscribe = bridge.project.onStateEvent(vi.fn());

      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(1);

      await expect(bridge.remoteRuntime.disconnect("target-1")).resolves.toEqual({
        disconnected: true,
      });
      expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeDisconnect, {
        id: "target-1",
        manual: true,
      });

      await vi.advanceTimersByTimeAsync(20_000);
      expect(streamRequests).toHaveLength(1);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends nothing to a machine main reports as disconnected, and resumes when it connects", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const snapshot = (disconnected: boolean, updatedAt: number) => ({
        connections: [{ target: { id: "target-1" }, reconnectBlocked: disconnected ? "disconnected" : null }],
        connectedCount: 0,
        updatedAt,
      });
      const invoke = vi.fn(async (channel: string) => {
        if (channel === IPC.appGetWindowSession) return { windowId: 1, project: null, binding };
        if (channel === IPC.remoteRuntimeGetConnectionSnapshot) return snapshot(true, 1);
        if (channel === IPC.remoteRuntimeStreamEvents) return { events: [], nextCursor: 0, hasMore: false };
        if (channel === IPC.remoteRuntimeCallAction) return { result: "ok" };
        return undefined;
      });
      const on = vi.fn();
      vi.doMock("electron", () => ({
        contextBridge: {
          exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
            (globalThis as any).__adeBridge = value;
          }),
        },
        ipcRenderer: { invoke, on, removeListener: vi.fn() },
        webFrame: { getZoomLevel: vi.fn(() => 0), setZoomLevel: vi.fn(), getZoomFactor: vi.fn(() => 1) },
      }));

      await import("./preload");
      const bridge = (globalThis as any).__adeBridge;
      const remoteCalls = () => invoke.mock.calls.filter(([channel]) =>
        channel === IPC.remoteRuntimeStreamEvents || channel === IPC.remoteRuntimeCallAction).length;
      const unsubscribe = bridge.project.onStateEvent(vi.fn());
      await vi.advanceTimersByTimeAsync(20_000);

      // Disconnected: the bound pump parks and a direct call is refused in
      // main's own words, without reaching main.
      await expect(
        bridge.remoteRuntime.callAction("target-1", "project-1", { domain: "project_config", action: "get" }),
      ).rejects.toThrow(
        "Error invoking remote method 'ade.remoteRuntime.callAction': Error: Remote machine was manually disconnected.",
      );
      expect(remoteCalls()).toBe(0);

      const pushSnapshot = on.mock.calls.find(([channel]) => channel === IPC.remoteRuntimeConnectionSnapshotChanged)?.[1];
      expect(typeof pushSnapshot).toBe("function");
      pushSnapshot({}, snapshot(false, 2));
      await vi.advanceTimersByTimeAsync(0);
      expect(invoke.mock.calls.some(([channel]) => channel === IPC.remoteRuntimeStreamEvents)).toBe(true);

      // An older snapshot that arrives late does not undo the newer one.
      pushSnapshot({}, snapshot(true, 1));
      await expect(
        bridge.remoteRuntime.callAction("target-1", "project-1", { domain: "project_config", action: "get" }),
      ).resolves.toEqual({ result: "ok" });

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops stale remote runtime catch-up when the project binding changes mid-poll", async () => {
    vi.useFakeTimers();
    try {
      const firstBinding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const secondBinding = {
        kind: "remote",
        key: "remote:target-2:project-2",
        targetId: "target-2",
        runtimeName: "Studio",
        projectId: "project-2",
        rootPath: "/studio/project",
        displayName: "Studio project",
      };
      let binding = firstBinding;
      let resolveFirstStream!: (value: {
        events: unknown[];
        nextCursor: number;
        hasMore: boolean;
        eventEpoch: string;
      }) => void;
      const firstStream = new Promise<{
        events: unknown[];
        nextCursor: number;
        hasMore: boolean;
        eventEpoch: string;
      }>((resolve) => {
        resolveFirstStream = resolve;
      });
      const projectEvent = {
        type: "config-changed",
        at: "2026-05-10T11:55:00.000Z",
        filePath: "/remote/project/.ade/ade.yaml",
      };
      const streamRequests: unknown[] = [];
      const invoke = vi.fn(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(arg);
          if (streamRequests.length === 1) return firstStream;
          return { events: [], nextCursor: 0, hasMore: false, eventEpoch: "epoch-2" };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const callback = vi.fn();
      const unsubscribe = bridge.project.onStateEvent(callback);
      const unsubscribeBinding = bridge.app.onProjectBindingChanged(vi.fn());
      await vi.advanceTimersByTimeAsync(0);

      expect(streamRequests).toHaveLength(1);
      const bindingListener = on.mock.calls.find(
        ([channel]) => channel === IPC.appProjectBindingChanged,
      )?.[1];
      expect(typeof bindingListener).toBe("function");
      binding = secondBinding;
      bindingListener({}, secondBinding);
      resolveFirstStream({
        events: [
          {
            id: 1,
            timestamp: "2026-05-10T11:55:00.000Z",
            category: "runtime",
            payload: { type: "project_state_event", event: projectEvent },
          },
        ],
        nextCursor: 1,
        hasMore: false,
        eventEpoch: "epoch-1",
      });
      await vi.runOnlyPendingTimersAsync();

      expect(callback).not.toHaveBeenCalled();
      expect(streamRequests).toHaveLength(2);
      expect(streamRequests[1]).toEqual({
        id: "target-2",
        projectId: "project-2",
        request: { cursor: 0, limit: 100, replay: false },
      });

      unsubscribeBinding();
      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets the remote runtime event cursor when the runtime event epoch changes", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const oldEvent = {
        type: "config-changed",
        at: "2026-05-10T11:55:00.000Z",
        filePath: "/remote/project/.ade/ade.yaml",
      };
      const newEvent = {
        type: "config-changed",
        at: "2026-05-10T12:05:00.000Z",
        filePath: "/remote/project/.ade/local.yaml",
      };
      const streamRequests: unknown[] = [];
      const invoke = vi.fn(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(arg);
          if (streamRequests.length === 1) {
            return {
              events: [
                {
                  id: 12,
                  timestamp: "2026-05-10T11:55:00.000Z",
                  category: "runtime",
                  payload: { type: "project_state_event", event: oldEvent },
                },
              ],
              nextCursor: 12,
              hasMore: false,
              eventEpoch: "epoch-a",
            };
          }
          if (streamRequests.length === 2) {
            return {
              events: [],
              nextCursor: 12,
              hasMore: false,
              eventEpoch: "epoch-b",
            };
          }
          return {
            events: [
              {
                id: 1,
                timestamp: "2026-05-10T12:05:00.000Z",
                category: "runtime",
                payload: { type: "project_state_event", event: newEvent },
              },
            ],
            nextCursor: 1,
            hasMore: false,
            eventEpoch: "epoch-b",
          };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const callback = vi.fn();
      const unsubscribe = bridge.project.onStateEvent(callback);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(750);
      await vi.runOnlyPendingTimersAsync();

      expect(streamRequests).toEqual([
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 0, limit: 100, replay: false },
        },
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 12, limit: 100 },
        },
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 0, limit: 100, replay: false },
        },
      ]);
      expect(callback).toHaveBeenCalledWith(oldEvent);
      expect(callback).toHaveBeenCalledWith(newEvent);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets a stale nonzero cursor when a runtime first reports an event epoch", async () => {
    vi.useFakeTimers();
    try {
      const binding = {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        runtimeName: "Remote",
        projectId: "project-1",
        rootPath: "/remote/project",
        displayName: "Project",
      };
      const oldEvent = {
        type: "config-changed",
        at: "2026-05-10T11:55:00.000Z",
        filePath: "/remote/project/.ade/ade.yaml",
      };
      const newEvent = {
        type: "config-changed",
        at: "2026-05-10T12:05:00.000Z",
        filePath: "/remote/project/.ade/local.yaml",
      };
      const streamRequests: unknown[] = [];
      const invoke = vi.fn(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return { windowId: 1, project: null, binding };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(arg);
          if (streamRequests.length === 1) {
            return {
              events: [
                {
                  id: 12,
                  timestamp: "2026-05-10T11:55:00.000Z",
                  category: "runtime",
                  payload: { type: "project_state_event", event: oldEvent },
                },
              ],
              nextCursor: 12,
              hasMore: false,
            };
          }
          if (streamRequests.length === 2) {
            return {
              events: [],
              nextCursor: 12,
              hasMore: false,
              eventEpoch: "epoch-a",
            };
          }
          return {
            events: [
              {
                id: 1,
                timestamp: "2026-05-10T12:05:00.000Z",
                category: "runtime",
                payload: { type: "project_state_event", event: newEvent },
              },
            ],
            nextCursor: 1,
            hasMore: false,
            eventEpoch: "epoch-a",
          };
        }
        return undefined;
      });
      const on = vi.fn();
      const removeListener = vi.fn();
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });

      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on, removeListener },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");

      const bridge = (globalThis as any).__adeBridge;
      const callback = vi.fn();
      const unsubscribe = bridge.project.onStateEvent(callback);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(750);
      await vi.runOnlyPendingTimersAsync();

      expect(streamRequests).toEqual([
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 0, limit: 100, replay: false },
        },
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 12, limit: 100 },
        },
        {
          id: "target-1",
          projectId: "project-1",
          request: { cursor: 0, limit: 100, replay: false },
        },
      ]);
      expect(callback).toHaveBeenCalledWith(oldEvent);
      expect(callback).toHaveBeenCalledWith(newEvent);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fans out project state events from local IPC and remote runtime events", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const projectEvent = {
      type: "config-changed",
      at: "2026-05-10T12:00:00.000Z",
      filePath: "/remote/project/.ade/ade.yaml",
      snapshot: {
        rootPath: "/remote/project",
        adeDir: "/remote/project/.ade",
        lastCheckedAt: "2026-05-10T12:00:00.000Z",
        entries: [],
        health: [],
        cleanup: { changed: false, actions: [] },
        config: {
          sharedPath: "/remote/project/.ade/ade.yaml",
          localPath: "/remote/project/.ade/local.yaml",
          secretPath: "/remote/project/.ade/local.secret.yaml",
          trust: {
            sharedHash: "shared",
            localHash: "local",
            approvedSharedHash: null,
            requiresSharedTrust: false,
          },
        },
      },
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    const unsubscribe = bridge.project.onStateEvent(callback);

    const projectStateListener = on.mock.calls.find(([channel]) => channel === IPC.projectStateEvent)?.[1];
    expect(typeof projectStateListener).toBe("function");
    projectStateListener({}, projectEvent);
    expect(callback).toHaveBeenCalledWith(projectEvent);

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:01.000Z",
        category: "runtime",
        payload: { type: "project_state_event", event: projectEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(IPC.projectStateEvent, projectStateListener);

    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 2,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "runtime",
        payload: { type: "project_state_event", event: projectEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("fans out PR events from local IPC and remote runtime events", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const prEvent = {
      type: "prs-updated",
      polledAt: "2026-05-10T12:00:00.000Z",
      prs: [],
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    const unsubscribe = bridge.prs.onEvent(callback);

    const prListener = on.mock.calls.find(([channel]) => channel === IPC.prsEvent)?.[1];
    expect(typeof prListener).toBe("function");
    prListener({}, prEvent);
    expect(callback).toHaveBeenCalledWith(prEvent);

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 1,
        timestamp: "2026-05-10T12:00:01.000Z",
        category: "runtime",
        payload: { type: "pr_event", event: prEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(IPC.prsEvent, prListener);

    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 2,
        timestamp: "2026-05-10T12:00:02.000Z",
        category: "runtime",
        payload: { type: "pr_event", event: prEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("fans out lane lifecycle events from local IPC and remote runtime events", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const laneEvent = {
      type: "lane-created",
      laneId: "lane-new",
      laneName: "new lane",
      color: "#22c55e",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeStreamEvents) {
        return { events: [], nextCursor: 0, hasMore: false };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const callback = vi.fn();
    const unsubscribe = bridge.lanes.onLifecycleEvent(callback);

    const lifecycleListener = on.mock.calls.find(([channel]) => channel === IPC.lanesLifecycleEvent)?.[1];
    expect(typeof lifecycleListener).toBe("function");
    lifecycleListener({}, laneEvent);
    expect(callback).toHaveBeenCalledWith(laneEvent);

    const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
    expect(typeof runtimeListener).toBe("function");
    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 1,
        timestamp: "2026-07-06T12:00:01.000Z",
        category: "runtime",
        payload: { type: "lane_lifecycle_event", event: laneEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(IPC.lanesLifecycleEvent, lifecycleListener);

    runtimeListener({}, {
      bindingKey: binding.key,
      event: {
        id: 2,
        timestamp: "2026-07-06T12:00:02.000Z",
        category: "runtime",
        payload: { type: "lane_lifecycle_event", event: laneEvent },
      },
    });
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it("multiplexes local session and PR event subscriptions through one IPC listener", async () => {
    const sessionEvent = {
      sessionId: "session-1",
      reason: "meta-updated",
    };
    const sessionDelta = {
      sessionId: "session-1",
      laneId: "lane-1",
      startedAt: "2026-05-10T12:00:00.000Z",
      endedAt: null,
      headShaStart: null,
      headShaEnd: null,
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      touchedFiles: [],
      failureLines: [],
      computedAt: "2026-05-10T12:00:00.000Z",
    };
    const prEvent = {
      type: "prs-updated",
      polledAt: "2026-05-10T12:00:00.000Z",
      prs: [],
    };
    const invoke = vi.fn(async (channel: string, arg?: { sessionId?: string }) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.sessionsGetDelta) {
        return { ...sessionDelta, computedAt: `${sessionDelta.computedAt}:${arg?.sessionId ?? "unknown"}` };
      }
      return undefined;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const sessionCallbackA = vi.fn();
    const sessionCallbackB = vi.fn();
    const prCallbackA = vi.fn();
    const prCallbackB = vi.fn();

    const unsubscribeSessionA = bridge.sessions.onChanged(sessionCallbackA);
    const unsubscribeSessionB = bridge.sessions.onChanged(sessionCallbackB);
    const unsubscribePrA = bridge.prs.onEvent(prCallbackA);
    const unsubscribePrB = bridge.prs.onEvent(prCallbackB);
    const cachedDelta = await bridge.sessions.getDelta("session-1");
    expect(cachedDelta.computedAt).toBe("2026-05-10T12:00:00.000Z:session-1");
    invoke.mockClear();

    const sessionListeners = on.mock.calls.filter(([channel]) => channel === IPC.sessionsChanged);
    const prListeners = on.mock.calls.filter(([channel]) => channel === IPC.prsEvent);
    expect(sessionListeners).toHaveLength(1);
    expect(prListeners).toHaveLength(1);

    const sessionListener = sessionListeners[0]![1];
    const prListener = prListeners[0]![1];
    sessionListener({}, sessionEvent);
    prListener({}, prEvent);
    await bridge.sessions.getDelta("session-1");

    expect(sessionCallbackA).toHaveBeenCalledWith(sessionEvent);
    expect(sessionCallbackB).toHaveBeenCalledWith(sessionEvent);
    expect(prCallbackA).toHaveBeenCalledWith(prEvent);
    expect(prCallbackB).toHaveBeenCalledWith(prEvent);
    expect(invoke).toHaveBeenCalledWith(IPC.sessionsGetDelta, { sessionId: "session-1" });

    unsubscribeSessionA();
    unsubscribePrA();
    expect(removeListener).not.toHaveBeenCalledWith(IPC.sessionsChanged, sessionListener);
    expect(removeListener).not.toHaveBeenCalledWith(IPC.prsEvent, prListener);

    sessionListener({}, sessionEvent);
    prListener({}, prEvent);
    expect(sessionCallbackA).toHaveBeenCalledTimes(1);
    expect(sessionCallbackB).toHaveBeenCalledTimes(2);
    expect(prCallbackA).toHaveBeenCalledTimes(1);
    expect(prCallbackB).toHaveBeenCalledTimes(2);

    unsubscribeSessionB();
    unsubscribePrB();
    expect(removeListener).toHaveBeenCalledWith(IPC.sessionsChanged, sessionListener);
    expect(removeListener).toHaveBeenCalledWith(IPC.prsEvent, prListener);
  });

  it("blocks chat actions while a project switch is in flight", async () => {
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.projectSwitchToPath) {
        return switchPromise;
      }
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/old", displayName: "Old", baseRef: "main" },
          binding: {
            kind: "local",
            key: "local:/old",
            rootPath: "/old",
            displayName: "Old",
          },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");
    await expect(
      bridge.agentChat.send({ sessionId: "session-1", text: "hello" }),
    ).rejects.toThrow(/Project is switching/i);
    await expect(
      bridge.agentChat.createScheduledWork({
        sessionId: "session-1",
        prompt: "Post the status update",
        cron: "0 9 * * 1-5",
      }),
    ).rejects.toThrow(/Project is switching/i);
    await expect(
      bridge.agentChat.setScheduledWorkPaused({
        sessionId: "session-1",
        paused: true,
      }),
    ).rejects.toThrow(/Project is switching/i);
    await expect(
      bridge.agentChat.restoreCancelledQueue({
        sessionId: "session-1",
        recoveryId: "recovery-1",
      }),
    ).rejects.toThrow(/Project is switching/i);

    expect(invoke).toHaveBeenCalledWith(IPC.projectSwitchToPath, { rootPath: "/next" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.appGetWindowSession);
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatSend, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatCreateScheduledWork, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatSetScheduledWorkPaused, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatRestoreCancelledQueue, expect.anything());

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
  });

  it("reports chat history as unavailable instead of asking the local service for a remote session", async () => {
    const remoteBinding = {
      kind: "remote",
      key: "remote:target-1:project-2",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-2",
      rootPath: "/remote/repo",
      displayName: "Remote Project",
    };
    let resolveOpen!: (binding: unknown) => void;
    const openPromise = new Promise((resolve) => {
      resolveOpen = resolve;
    });
    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.remoteRuntimeOpenProject) return openPromise;
      if (channel === IPC.projectCloseCurrent) return closePromise;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;

    // Switching TO a remote project: the binding is transiently null, so the
    // in-flight remote open is what identifies the runtime as remote.
    const pendingOpen = bridge.remoteRuntime.openProject("target-1", "project-2");
    await expect(
      bridge.agentChat.getEventHistory({ sessionId: "remote-session" }),
    ).resolves.toEqual({
      sessionId: "remote-session",
      events: [],
      truncated: false,
      transcriptTruncated: false,
      windowTruncated: false,
      sessionFound: false,
      hasOlderHistory: false,
      unavailable: true,
    });
    await expect(
      bridge.agentChat.getEventHistoryPage({
        sessionId: "remote-session",
        beforeOffset: 4_096,
      }),
    ).resolves.toEqual({
      sessionId: "remote-session",
      events: [],
      startOffset: 4_096,
      hasMore: false,
      sessionFound: false,
      unavailable: true,
    });

    resolveOpen(remoteBinding);
    await pendingOpen;

    // Switching AWAY from a remote project: the binding is nulled before the
    // transition starts, so the remembered binding kind is the only signal.
    const pendingClose = bridge.project.closeCurrent();
    const snapshot = await bridge.agentChat.getEventHistory({
      sessionId: "remote-session",
    });
    expect(snapshot.unavailable).toBe(true);
    expect(snapshot.sessionFound).toBe(false);

    expect(invoke).not.toHaveBeenCalledWith(
      IPC.agentChatGetEventHistory,
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.agentChatGetEventHistoryPage,
      expect.anything(),
    );

    resolveClose();
    await pendingClose;
  });

  it("stops reporting chat history as unavailable once the remote project has been closed", async () => {
    // Regression: the remembered runtime kind used to be sticky to the last
    // NON-NULL binding, so a window that had closed a remote project kept
    // answering "remote" forever. Every later local transition then reported
    // `unavailable: true` for projectless/machine-tab chats the local service
    // can legitimately serve.
    const remoteBinding = {
      kind: "remote",
      key: "remote:target-1:project-2",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-2",
      rootPath: "/remote/repo",
      displayName: "Remote Project",
    };
    const localSnapshot = {
      sessionId: "local-session",
      events: [],
      truncated: false,
      sessionFound: false,
    };
    let resolveOpenRepo!: (project: unknown) => void;
    const openRepoPromise = new Promise((resolve) => {
      resolveOpenRepo = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.remoteRuntimeOpenProject) return remoteBinding;
      if (channel === IPC.projectCloseCurrent) return undefined;
      if (channel === IPC.projectOpenRepo) return openRepoPromise;
      if (channel === IPC.agentChatGetEventHistory) return localSnapshot;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await bridge.remoteRuntime.openProject("target-1", "project-2");
    await bridge.project.closeCurrent();

    // The window is projectless now. Opening a LOCAL repo must not inherit the
    // closed remote runtime: the local service is the right answer here.
    const pendingOpenRepo = bridge.project.openRepo({ rootPath: "/local/repo" });
    await expect(
      bridge.agentChat.getEventHistory({ sessionId: "local-session" }),
    ).resolves.toEqual(localSnapshot);
    expect(invoke).toHaveBeenCalledWith(IPC.agentChatGetEventHistory, {
      sessionId: "local-session",
    });

    resolveOpenRepo({ rootPath: "/local/repo", displayName: "Repo", baseRef: "main" });
    await pendingOpenRepo;
  });

  it("still falls back to the local chat history service during a local project switch", async () => {
    const localSnapshot = {
      sessionId: "local-session",
      events: [],
      truncated: false,
      sessionFound: false,
    };
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.projectSwitchToPath) return switchPromise;
      if (channel === IPC.agentChatGetEventHistory) return localSnapshot;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");
    await expect(
      bridge.agentChat.getEventHistory({ sessionId: "local-session" }),
    ).resolves.toEqual(localSnapshot);
    expect(invoke).toHaveBeenCalledWith(IPC.agentChatGetEventHistory, {
      sessionId: "local-session",
    });

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
  });

  it("keeps model catalogs on the runtime during a project switch", async () => {
    const runtimeCatalog = {
      groups: [{ key: "opencode", displayName: "OpenCode", providers: [] }],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    };
    const staticCatalog = {
      groups: [{ key: "static", displayName: "Static", providers: [] }],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    };
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/repo", displayName: "Repo" },
          binding: {
            kind: "local",
            key: "local:/repo",
            rootPath: "/repo",
            displayName: "Repo",
          },
        };
      }
      if (channel === IPC.projectSwitchToPath) return switchPromise;
      if (channel === IPC.localRuntimeCallAction) {
        const request = (arg as { request?: { domain?: string; action?: string } } | undefined)?.request;
        if (request?.domain === "chat" && request.action === "modelCatalog") {
          return { result: runtimeCatalog };
        }
      }
      if (channel === IPC.agentChatModelCatalog) return staticCatalog;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");

    await expect(bridge.agentChat.modelCatalog({ mode: "cached" }))
      .resolves.toMatchObject({ groups: [{ key: "opencode" }] });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo",
      request: { domain: "chat", action: "modelCatalog", args: { mode: "cached" } },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatModelCatalog, expect.anything());

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
  });

  it("blocks mutating local file actions while a project switch is in flight", async () => {
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.projectSwitchToPath) {
        return switchPromise;
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");

    await expect(
      bridge.files.writeText({ workspaceId: "primary", path: "src/app.ts", text: "next" }),
    ).rejects.toThrow(/Project is switching/i);

    expect(invoke).toHaveBeenCalledWith(IPC.projectSwitchToPath, { rootPath: "/next" });
    expect(invoke).not.toHaveBeenCalledWith(IPC.filesWriteText, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.localRuntimeCallAction, expect.anything());

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
  });

  it("holds a private drafts read until a project switch ends, and refuses draft writes during it", async () => {
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const runtimeCalls: Array<{ rootPath?: string; action?: string }> = [];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.projectSwitchToPath) return switchPromise;
      if (channel === IPC.localRuntimeCallAction) {
        const request = arg as { rootPath?: string; request?: { action?: string } };
        runtimeCalls.push({ rootPath: request.rootPath, action: request.request?.action });
        return { result: [] };
      }
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/next", displayName: "Next", baseRef: "main" },
          binding: { kind: "local", key: "local:/next", rootPath: "/next", displayName: "Next" },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");

    let listSettled = false;
    const pendingList = bridge.agentChat.drafts.list().finally(() => {
      listSettled = true;
    });
    await expect(bridge.agentChat.drafts.create({ text: "Keep this private" })).rejects.toThrow(/Project is switching/i);
    await expect(bridge.agentChat.drafts.delete({ id: "stash-1" })).rejects.toThrow(/Project is switching/i);
    expect(listSettled).toBe(false);
    expect(runtimeCalls).toEqual([]);
    // Never the window's own process database: drafts belong to the chat's host.
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsCreate, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsDelete, expect.anything());

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
    await expect(pendingList).resolves.toEqual([]);
    expect(runtimeCalls).toEqual([{ rootPath: "/next", action: "listDrafts" }]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
  });

  it("fails a private drafts read with the switching error when a project switch never ends", async () => {
    vi.useFakeTimers();
    try {
      const invoke = vi.fn(async (channel: string) => {
        // A switch that hangs: the read must not wait on it forever.
        if (channel === IPC.projectSwitchToPath) return new Promise(() => {});
        throw new Error(`unexpected IPC: ${channel}`);
      });
      const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
        (globalThis as any).__bridgeName = name;
        (globalThis as any).__adeBridge = value;
      });
      vi.doMock("electron", () => ({
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
        webFrame: {
          getZoomLevel: vi.fn(() => 0),
          setZoomLevel: vi.fn(),
          getZoomFactor: vi.fn(() => 1),
        },
      }));

      await import("./preload");
      const bridge = (globalThis as any).__adeBridge;
      void bridge.project.switchToPath("/next");

      const pendingList = bridge.agentChat.drafts.list();
      const outcome = expect(pendingList).rejects.toThrow(/Project is switching.*reading project state/i);
      await vi.advanceTimersByTimeAsync(59_000);
      let settled = false;
      void pendingList.then(() => { settled = true; }, () => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await outcome;
      expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes local runtime reads to the target project while a project switch is in flight", async () => {
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const localRuntimeRoots: string[] = [];
    const localRuntimeRequests: Array<{ domain?: string; action?: string }> = [];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.projectSwitchToPath) {
        return switchPromise;
      }
      if (channel === IPC.localRuntimeCallAction) {
        const request = arg as {
          rootPath?: string;
          request?: { domain?: string; action?: string };
        };
        localRuntimeRoots.push(request.rootPath ?? "");
        localRuntimeRequests.push({
          domain: request.request?.domain,
          action: request.request?.action,
        });
        return { result: [] };
      }
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/old", displayName: "Old", baseRef: "main" },
          binding: {
            kind: "local",
            key: "local:/old",
            rootPath: "/old",
            displayName: "Old",
          },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");

    await expect(bridge.lanes.list()).resolves.toEqual([]);
    await expect(bridge.iosSimulator.resolvePreviewMatch({ projectRoot: "/next" })).resolves.toEqual([]);
    // A read whose name says nothing about reading: the simulator picker's list.
    await expect(bridge.iosSimulator.deviceList({ installed: true })).resolves.toEqual([]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.lanesList, expect.anything());
    expect(localRuntimeRoots).toEqual(["/next", "/next", "/next"]);
    expect(localRuntimeRequests).toEqual([
      { domain: "lane", action: "list" },
      { domain: "ios_simulator", action: "resolvePreviewMatch" },
      { domain: "ios_simulator", action: "deviceList" },
    ]);

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;

    await expect(bridge.lanes.list()).resolves.toEqual([]);
    expect(localRuntimeRoots).toEqual(["/next", "/next", "/next", "/next"]);
  });

  it("rejects empty project switch paths before updating local runtime binding", async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/old", displayName: "Old", baseRef: "main" },
          binding: {
            kind: "local",
            key: "local:/old",
            rootPath: "/old",
            displayName: "Old",
          },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.project.switchToPath("   ")).rejects.toThrow(/required/i);

    expect(invoke).not.toHaveBeenCalledWith(IPC.projectSwitchToPath, expect.anything());
  });

  it("falls through read-only chat actions to IPC while a project switch is in flight", async () => {
    let resolveSwitch!: (project: unknown) => void;
    const switchPromise = new Promise((resolve) => {
      resolveSwitch = resolve;
    });
    const listResult = [{ id: "summary-1" }];
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.projectSwitchToPath) {
        return switchPromise;
      }
      if (channel === IPC.agentChatList) {
        return listResult;
      }
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/old", displayName: "Old", baseRef: "main" },
          binding: {
            kind: "local",
            key: "local:/old",
            rootPath: "/old",
            displayName: "Old",
          },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((name: string, value: unknown) => {
      (globalThis as any).__bridgeName = name;
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");

    const bridge = (globalThis as any).__adeBridge;
    const pendingSwitch = bridge.project.switchToPath("/next");
    // Read-only chat call must fall through to the IPC-backed read API
    // instead of rejecting because a project transition is in flight.
    await expect(
      bridge.agentChat.list({ laneId: "lane-1" }),
    ).resolves.toEqual(listResult);

    expect(invoke).toHaveBeenCalledWith(IPC.agentChatList, { laneId: "lane-1" });

    resolveSwitch({ rootPath: "/next", displayName: "Next", baseRef: "main" });
    await pendingSwitch;
  });
});

describe("preload openRepo binding", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("restores the previous binding when openRepo is cancelled", async () => {
    const remoteRuntimeProjects: string[] = [];
    const invoke = vi.fn(async (channel: string, arg?: unknown) => {
      if (channel === IPC.projectOpenRepo) {
        return null;
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        const request = (arg as { projectId?: string; request?: { domain?: string; action?: string } }).request;
        remoteRuntimeProjects.push((arg as { projectId?: string }).projectId ?? "");
        return {
          ok: true,
          domain: request?.domain,
          action: request?.action,
          result: [],
          statusHints: {},
        };
      }
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: null,
          binding: {
            kind: "remote",
            key: "remote:target-1:project-1",
            targetId: "target-1",
            runtimeName: "Remote",
            projectId: "project-1",
            rootPath: "/remote/project",
            displayName: "Project",
          },
        };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    await expect(bridge.lanes.list()).resolves.toEqual([]);
    await expect(bridge.project.openRepo()).resolves.toBeNull();
    await expect(bridge.lanes.list()).resolves.toEqual([]);
    expect(remoteRuntimeProjects).toEqual(["project-1", "project-1"]);
  });
});

describe("preload remote project binding", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("keeps the latest remote project binding when openProject calls overlap", async () => {
    const bindingA = {
      kind: "remote",
      key: "remote:target-1:project-a",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-a",
      rootPath: "/remote/a",
      displayName: "Project A",
    };
    const bindingB = {
      kind: "remote",
      key: "remote:target-1:project-b",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-b",
      rootPath: "/remote/b",
      displayName: "Project B",
    };
    let resolveSlowOpen: (value: typeof bindingA) => void = () => {};
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        const projectId = (payload as { projectId?: string } | undefined)?.projectId;
        if (projectId === "project-a") {
          return await new Promise<typeof bindingA>((resolve) => {
            resolveSlowOpen = resolve as (value: typeof bindingA) => void;
          });
        }
        if (projectId === "project-b") {
          return bindingB;
        }
      }
      if (channel === IPC.remoteRuntimeCallSync) {
        return { ok: true };
      }
      if (channel === IPC.syncGetLocalStatus) {
        return { machine: "local" };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        return { result: [{ id: "lane-b" }] };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    const slowOpen = bridge.remoteRuntime.openProject("target-1", "project-a");
    await bridge.remoteRuntime.openProject("target-1", "project-b");
    await expect(bridge.lanes.list()).resolves.toEqual([{ id: "lane-b" }]);
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-1",
      projectId: "project-b",
      request: { domain: "lane", action: "list", args: {} },
    });
    resolveSlowOpen(bindingA);
    await slowOpen;

    await bridge.sync.getStatus();
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallSync, {
      id: "target-1",
      projectId: "project-b",
      method: "sync.getStatus",
      params: {},
    });
    await expect(bridge.sync.getLocalStatus({ includeTransferReadiness: true }))
      .resolves.toEqual({ machine: "local" });
    expect(invoke).toHaveBeenCalledWith(IPC.syncGetLocalStatus, {
      includeTransferReadiness: true,
    });
  });

  it("waits for remote project open before routing read-only project calls", async () => {
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    let resolveOpen: (value: typeof binding) => void = () => {};
    const remoteRuntimeProjects: string[] = [];
    const invoke = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: null };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        return await new Promise<typeof binding>((resolve) => {
          resolveOpen = resolve as (value: typeof binding) => void;
        });
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        remoteRuntimeProjects.push(
          (payload as { projectId?: string } | undefined)?.projectId ?? "",
        );
        return { result: [{ id: "lane-remote" }] };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    const pendingOpen = bridge.remoteRuntime.openProject("target-1", "project-1");
    const pendingLaneList = bridge.lanes.list();
    await Promise.resolve();

    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
    expect(invoke.mock.calls.some(([channel]) => channel === IPC.lanesList))
      .toBe(false);

    resolveOpen(binding);
    await pendingOpen;
    await expect(pendingLaneList).resolves.toEqual([{ id: "lane-remote" }]);
    expect(remoteRuntimeProjects).toEqual(["project-1"]);
  });

  it("falls back to main IPC when a local isolated runtime has no sync service", async () => {
    const binding = {
      kind: "local",
      key: "local:/repo",
      rootPath: "/repo",
      displayName: "Repo",
    };
    const status = { mode: "standalone", role: "brain" };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: { rootPath: "/repo", displayName: "Repo" }, binding };
      }
      if (channel === IPC.localRuntimeCallSync) {
        throw new Error("Sync service is not available.");
      }
      if (channel === IPC.syncGetStatus) return status;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    await expect(bridge.sync.getStatus()).resolves.toBe(status);
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallSync, {
      rootPath: "/repo",
      method: "sync.getStatus",
      params: {},
    });
    expect(invoke).toHaveBeenCalledWith(IPC.syncGetStatus, undefined);

    // A pin on this computer keeps the same fallback.
    invoke.mockClear();
    await expect(bridge.sync.getStatus(undefined, binding)).resolves.toBe(status);
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallSync, {
      rootPath: "/repo",
      method: "sync.getStatus",
      params: {},
    });
    expect(invoke).toHaveBeenCalledWith(IPC.syncGetStatus, undefined);
  });

  it("blocks mutating sync calls while a remote project switch is in flight", async () => {
    let resolveOpen: (value: unknown) => void = () => {};
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        return await new Promise((resolve) => {
          resolveOpen = resolve as (value: unknown) => void;
        });
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    const pendingOpen = bridge.remoteRuntime.openProject("target-1", "project-2");
    await expect(bridge.sync.setPin({ pin: "123456" })).rejects.toThrow(
      /Project is switching/i,
    );
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallSync,
      expect.objectContaining({ method: "sync.setPin" }),
    );

    resolveOpen(binding);
    await pendingOpen;
  });

  it("blocks file mutations while a remote project switch is in flight", async () => {
    let resolveOpen: (value: unknown) => void = () => {};
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        return await new Promise((resolve) => {
          resolveOpen = resolve as (value: unknown) => void;
        });
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    const pendingOpen = bridge.remoteRuntime.openProject("target-1", "project-2");
    await expect(
      bridge.files.writeText({
        workspaceId: "workspace-1",
        path: "README.md",
        text: "updated",
      }),
    ).rejects.toThrow(/Project is switching/i);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.objectContaining({
        request: expect.objectContaining({
          domain: "file",
          action: "writeWorkspaceText",
        }),
      }),
    );

    resolveOpen(binding);
    await pendingOpen;
  });

  it("blocks lane port lease allocation while a remote project switch is in flight", async () => {
    let resolveOpen: (value: unknown) => void = () => {};
    const binding = {
      kind: "remote",
      key: "remote:target-1:project-1",
      targetId: "target-1",
      runtimeName: "Remote",
      projectId: "project-1",
      rootPath: "/remote/project",
      displayName: "Project",
    };
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        return await new Promise((resolve) => {
          resolveOpen = resolve as (value: unknown) => void;
        });
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });

    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));

    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    const pendingOpen = bridge.remoteRuntime.openProject("target-1", "project-2");
    await expect(bridge.lanes.portGetLease({ laneId: "lane-1", port: 5173 }))
      .rejects.toThrow(/Project is switching/i);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.objectContaining({
        request: expect.objectContaining({
          domain: "lane",
          action: "portGetLease",
        }),
      }),
    );

    resolveOpen(binding);
    await pendingOpen;
  });
});

// Which tab is in front after binding changes interleave: where the window's
// unpinned calls go, the failed front the renderer is told about, and what main
// holds. A wrong answer sends a tab's calls to another machine's copy.
describe("preload window binding interleavings", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  const local = (rootPath: string) => ({ kind: "local", key: `local:${rootPath}`, rootPath, displayName: rootPath });
  const remote = (projectId: string) => ({
    kind: "remote",
    key: `remote:mac:${projectId}`,
    targetId: "mac",
    runtimeName: "Mac",
    projectId,
    rootPath: `/remote/${projectId}`,
    displayName: projectId,
  });
  type Step =
    | ["open", string, "warm" | "cold"]
    | ["switch", string]
    | ["close"]
    | ["read"]
    | ["write"]
    | ["cancel"]
    // Main binds this open now; its answer is still on its way to the window.
    | ["mainBinds", string]
    | ["answer", string, "ok" | "fail"];

  // `calls`: where each read and write made during the steps went, in order; a refused write goes nowhere.
  it.each<{ name: string; steps: Step[]; front: string | null; failed: string | null; main: string | null; calls?: string[] }>([
    {
      name: "a warm tab whose open fails stays in front, failed",
      steps: [["open", "b", "warm"], ["answer", "open:b", "fail"]],
      front: "b", failed: "remote:mac:b", main: "local:/a",
    },
    {
      // Main still holds the first tab when x fails: a stale failure that took
      // main's binding would send the read in between there instead of to y.
      name: "a superseded open that fails while the newer one is on its way: reads wait for the newer one",
      steps: [["open", "x", "cold"], ["open", "y", "cold"], ["answer", "open:x", "fail"], ["read"], ["answer", "open:y", "ok"]],
      front: "y", failed: null, main: "remote:mac:y", calls: ["y"],
    },
    {
      // A press during a cold open to a stalled machine supersedes it: once
      // the newer open lands, the window's writes go through at once instead
      // of being refused until the stalled open gives up.
      name: "a press during a cold remote open supersedes it",
      steps: [["open", "x", "cold"], ["open", "y", "cold"], ["answer", "open:y", "ok"], ["write"], ["answer", "open:x", "fail"]],
      front: "y", failed: null, main: "remote:mac:y", calls: ["y"],
    },
    {
      // Main bound x just before y's request reached it, then y failed: main
      // keeps x, which the window abandoned, so the window takes main back to
      // the tab it shows.
      name: "an abandoned open main bound before a newer open that fails: the window takes main back",
      steps: [["open", "x", "cold"], ["open", "y", "cold"], ["mainBinds", "x"], ["answer", "open:x", "ok"], ["answer", "open:y", "fail"], ["answer", "switch:/a", "ok"]],
      front: "/a", failed: null, main: "local:/a",
    },
    {
      // The take-back from x waits for y; x pressed again lands before y
      // settles, so main holding x is what the window wants: no second open.
      name: "an abandoned open pressed again before the newer open settles: no extra open",
      steps: [["open", "x", "cold"], ["open", "y", "cold"], ["mainBinds", "x"], ["answer", "open:x", "ok"], ["open", "x", "cold"], ["answer", "open:x", "ok"], ["answer", "open:y", "fail"]],
      front: "x", failed: null, main: "remote:mac:x",
    },
    {
      // The take-back reopens the remote tab in front (a); a press of y during
      // that reopen supersedes it instead of waiting behind it.
      name: "a press during a take-back's reopen of a remote front is not held behind it",
      steps: [["open", "a", "cold"], ["answer", "open:a", "ok"], ["open", "x", "cold"], ["cancel"], ["answer", "open:x", "ok"], ["open", "y", "cold"], ["answer", "open:y", "ok"], ["answer", "open:a", "ok"]],
      front: "y", failed: null, main: "remote:mac:y",
    },
    {
      // Main keeps x after y fails; the take-back reopens a, whose machine is
      // down too: a stays the window's binding, as the failed front.
      name: "a take-back's reopen of a remote front that fails leaves that tab as the failed front",
      steps: [["open", "a", "cold"], ["answer", "open:a", "ok"], ["open", "x", "cold"], ["open", "y", "cold"], ["mainBinds", "x"], ["answer", "open:x", "ok"], ["answer", "open:y", "fail"], ["answer", "open:a", "fail"]],
      front: "a", failed: "remote:mac:a", main: "remote:mac:x",
    },
    {
      name: "a cancelled open that main binds later: the window takes main back",
      steps: [["open", "x", "cold"], ["cancel"], ["answer", "open:x", "ok"], ["answer", "switch:/a", "ok"]],
      front: "/a", failed: null, main: "local:/a",
    },
    {
      name: "a late success of a superseded open leaves the newer open in front",
      steps: [["open", "x", "cold"], ["open", "y", "cold"], ["answer", "open:y", "ok"], ["answer", "open:x", "ok"]],
      front: "y", failed: null, main: "remote:mac:y",
    },
    {
      name: "two folder switches that fail in order leave what main holds",
      steps: [["switch", "/p1"], ["switch", "/p2"], ["answer", "switch:/p1", "fail"], ["answer", "switch:/p2", "fail"]],
      front: "/a", failed: null, main: "local:/a",
    },
    {
      name: "a folder press during a hanging open that main binds later: the window takes main back",
      steps: [["open", "r", "cold"], ["switch", "/f"], ["answer", "switch:/f", "ok"], ["answer", "open:r", "ok"], ["answer", "switch:/f", "ok"]],
      front: "/f", failed: null, main: "local:/f",
    },
    {
      name: "a folder press during a hanging open that fails later",
      steps: [["open", "r", "cold"], ["switch", "/f"], ["answer", "switch:/f", "ok"], ["answer", "open:r", "fail"]],
      front: "/f", failed: null, main: "local:/f",
    },
    {
      name: "a close during a hanging open that main binds later: the window closes main again",
      steps: [["open", "r", "cold"], ["close"], ["answer", "open:r", "ok"]],
      front: null, failed: null, main: null,
    },
    {
      name: "warm B, then cold D that fails: B opens again and lands",
      steps: [["open", "b", "warm"], ["open", "d", "cold"], ["answer", "open:d", "fail"], ["answer", "open:b", "ok"], ["answer", "open:b", "ok"]],
      front: "b", failed: null, main: "remote:mac:b",
    },
    {
      name: "warm B, then cold D that fails: B opens again and fails, so B is the failed front",
      steps: [["open", "b", "warm"], ["open", "d", "cold"], ["answer", "open:d", "fail"], ["answer", "open:b", "fail"], ["answer", "open:b", "fail"]],
      front: "b", failed: "remote:mac:b", main: "local:/a",
    },
    {
      name: "a cold open over a failed front that fails keeps the failed front",
      steps: [["open", "b", "warm"], ["answer", "open:b", "fail"], ["open", "d", "cold"], ["answer", "open:d", "fail"]],
      front: "b", failed: "remote:mac:b", main: "local:/a",
    },
  ])("$name", async ({ steps, front, failed, main: mainKey, calls = [] }) => {
    // Main: binds the window to one copy, the last bind winning; of remote
    // opens only the newest binds. Each switch and open waits for the test.
    const main: { binding: Record<string, unknown> | null; newestOpen: number } = { binding: local("/a"), newestOpen: 0 };
    const waiting = new Map<string, Array<{ ok: () => void; fail: (error: Error) => void }>>();
    const answerFor = (key: string) => new Promise<void>((ok, fail) => {
      waiting.set(key, [...(waiting.get(key) ?? []), { ok, fail }]);
    });
    const routes: Array<string | null> = [];
    const invoke = vi.fn(async (channel: string, payload?: any) => {
      if (channel === IPC.appGetWindowSession) return { windowId: 1, project: null, binding: main.binding };
      if (channel === IPC.projectSwitchToPath) {
        await answerFor(`switch:${payload.rootPath}`);
        main.binding = local(payload.rootPath);
        return { rootPath: payload.rootPath, displayName: payload.rootPath, baseRef: "main" };
      }
      if (channel === IPC.remoteRuntimeOpenProject) {
        const seq = ++main.newestOpen;
        await answerFor(`open:${payload.projectId}`);
        if (seq === main.newestOpen) main.binding = remote(payload.projectId);
        return remote(payload.projectId);
      }
      if (channel === IPC.projectCloseCurrent) {
        main.binding = null;
        return undefined;
      }
      if (channel === IPC.localRuntimeCallAction) {
        routes.push(payload.rootPath);
        return { result: { released: true } };
      }
      if (channel === IPC.remoteRuntimeCallAction) {
        routes.push(payload.projectId);
        return { result: { released: true } };
      }
      // No binding: the call goes to main's own handler.
      if (channel === IPC.iosSimulatorShutdown) {
        routes.push("main");
        return { released: true };
      }
      throw new Error(`unexpected IPC: ${channel}`);
    });
    // Lets the preload finish what the answers started (a reopen it runs on its own).
    const settle = async () => {
      for (let turn = 0; turn < 20; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    };
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld: (_name: string, value: unknown) => { (globalThis as any).__adeBridge = value; } },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: { getZoomLevel: vi.fn(() => 0), setZoomLevel: vi.fn(), getZoomFactor: vi.fn(() => 1) },
    }));
    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;
    await bridge.app.getWindowSession();

    const presses: Promise<unknown>[] = [];
    for (const step of steps) {
      if (step[0] === "open") {
        const [, projectId, kind] = step;
        const options = kind === "warm" ? { frontOnFailure: remote(projectId) } : undefined;
        presses.push(bridge.remoteRuntime.openProject("mac", projectId, null, options).catch(() => undefined));
      } else if (step[0] === "switch") {
        presses.push(bridge.project.switchToPath(step[1]).catch(() => undefined));
      } else if (step[0] === "close") {
        presses.push(bridge.project.closeCurrent().catch(() => undefined));
      } else if (step[0] === "read") {
        // An unpinned read made now: it goes where the window's front is.
        presses.push(bridge.lanes.list().catch(() => undefined));
      } else if (step[0] === "cancel") {
        bridge.remoteRuntime.cancelOpen();
      } else if (step[0] === "mainBinds") {
        main.binding = remote(step[1]);
      } else if (step[0] === "write") {
        // An unpinned write made now: refused while a switch is on its way.
        await bridge.iosSimulator.shutdown({ laneId: "probe" }).catch(() => undefined);
      } else {
        const [, key, outcome] = step;
        // The request reaches main only after the changes queued before it.
        await vi.waitFor(() => expect(waiting.get(key)?.length ?? 0).toBeGreaterThan(0));
        const [first, ...rest] = waiting.get(key)!;
        waiting.set(key, rest);
        if (outcome === "ok") first!.ok();
        else first!.fail(new Error(`${key} failed`));
        await settle();
      }
    }
    await Promise.all(presses);
    await settle();
    const unanswered = [...waiting.entries()].filter(([, list]) => list.length > 0).map(([key]) => key);
    expect(unanswered, "every request main got was answered").toEqual([]);
    expect((main.binding as { key?: string } | null)?.key ?? null).toBe(mainKey);

    expect(bridge.remoteRuntime.failedFront()?.bindingKey ?? null).toBe(failed);
    await bridge.iosSimulator.shutdown({ laneId: "probe" });
    expect(routes).toEqual([...calls, front ?? "main"]);
  });
});

describe("per-chat runtime routing", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllTimers();
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  const machineA = {
    kind: "local" as const,
    key: "local:/repo-a",
    rootPath: "/repo-a",
    displayName: "Machine A",
  };
  const machineB = {
    kind: "remote" as const,
    key: "remote:target-b:project-b",
    targetId: "target-b",
    runtimeName: "machine-b",
    projectId: "project-b",
    rootPath: "/repo-b",
    displayName: "Machine B",
  };

  async function mountBridge(
    activeBinding: typeof machineA | typeof machineB = machineA,
    runtimeAction?: (request: {
      domain?: string;
      action?: string;
      args?: unknown;
      arg?: unknown;
    }) => unknown | Promise<unknown>,
  ) {
    const invoke = vi.fn(async (channel: string, arg?: unknown): Promise<unknown> => {
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: activeBinding.rootPath, displayName: activeBinding.displayName },
          binding: activeBinding,
        };
      }
      if (channel === IPC.localRuntimeCallAction || channel === IPC.remoteRuntimeCallAction) {
        const request = (arg as {
          request?: { domain?: string; action?: string; args?: unknown; arg?: unknown };
        } | undefined)?.request;
        if (runtimeAction) return { result: await runtimeAction(request ?? {}) };
        if (request?.domain === "external-sessions" && request.action === "list") {
          return { result: [] };
        }
        if (request?.domain === "external-sessions" && request.action === "import") {
          return { result: { kind: "cli", sessionId: "imported", ptyId: "pty-1", laneId: "lane-1" } };
        }
        if (request?.domain === "external-sessions" && request.action === "getDetail") {
          return { result: { provider: "codex", id: "session-1", messages: [], watchable: false } };
        }
        return { result: undefined };
      }
      if (channel === IPC.externalSessionsList) return [];
      if (channel === IPC.externalSessionsImport) {
        return { kind: "cli", sessionId: "imported", ptyId: "pty-1", laneId: "lane-1" };
      }
      if (channel === IPC.externalSessionsGetDetail) {
        return { provider: "codex", id: "session-1", messages: [], watchable: false };
      }
      if (channel === IPC.agentChatDraftsList) return [];
      if (channel === IPC.agentChatDraftsCreate) {
        return {
          id: "stash-1",
          text: (arg as { text?: string } | undefined)?.text ?? "",
          createdAt: "2026-08-17T12:00:00.000Z",
        };
      }
      if (channel === IPC.agentChatDraftsDelete) return true;
      throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
    });
    const exposeInMainWorld = vi.fn((_name: string, value: unknown) => {
      (globalThis as any).__adeBridge = value;
    });
    const on = vi.fn();
    const removeListener = vi.fn();
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld },
      ipcRenderer: { invoke, on, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    return {
      bridge: (globalThis as any).__adeBridge,
      invoke,
      on,
      removeListener,
    };
  }

  it("routes a pinned chat to the pin's machine and leaves the window binding alone", async () => {
    const { bridge, invoke } = await mountBridge();

    // A chat whose lane lives on machine B, opened from a window bound to A.
    const foreignArgs = { sessionId: "chat-on-b", text: "hello" };
    await bridge.agentChat.send(foreignArgs, machineB);

    // Every send names this desktop, so "show this" requests can come back to
    // it; through a pin to another machine it is not that runtime's local desktop.
    const sentFrom = (local: boolean) => ({
      inputOrigin: { clientId: bridge.app.desktopClientId, local },
    });
    expect(bridge.app.desktopClientId).toEqual(expect.any(String));
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-b",
      projectId: "project-b",
      projectRootPath: "/repo-b",
      request: { domain: "chat", action: "sendMessage", args: { ...foreignArgs, ...sentFrom(false), clientSendId: expect.any(String) } },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.objectContaining({
        request: expect.objectContaining({ action: "sendMessage" }),
      }),
    );

    // The tab is still bound to A: the very next unpinned call goes to A,
    // which runs on this computer.
    const localArgs = { sessionId: "chat-on-a", text: "still here" };
    await bridge.agentChat.send(localArgs);
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: { domain: "chat", action: "sendMessage", args: { ...localArgs, ...sentFrom(true), clientSendId: expect.any(String) } },
    });
  });

  it("keeps PR detail reads on a legacy bound runtime through Electron IPC error wrapping", async () => {
    const detail = {
      status: { prId: "pr-1", isMergeable: true },
      checks: [{ id: "check-1" }],
      reviews: [{ id: "review-1" }],
      comments: [{ id: "comment-1" }],
    };
    const { bridge, invoke } = await mountBridge(machineB, async (request) => {
      if (request.action === "getDetailBundle") {
        throw new Error(
          `Error invoking remote method 'ade.remoteRuntime.callAction': Error: Action '${request.domain}.${request.action}' is not callable.`,
        );
      }
      if (request.domain === "pr" && request.action === "getStatus") return detail.status;
      if (request.domain === "pr" && request.action === "getChecks") return detail.checks;
      if (request.domain === "pr" && request.action === "getReviews") return detail.reviews;
      if (request.domain === "pr" && request.action === "getComments") return detail.comments;
      throw new Error(`unexpected legacy PR action: ${request.domain}.${request.action}`);
    });

    await expect(bridge.prs.getDetailBundle("pr-1")).resolves.toEqual(detail);
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetDetailBundle, expect.anything());
    expect(invoke.mock.calls.filter(([channel, payload]) =>
      channel === IPC.remoteRuntimeCallAction
      && ["getStatus", "getChecks", "getReviews", "getComments"].includes(
        (payload as { request?: { action?: string } })?.request?.action ?? "",
      )
    )).toHaveLength(4);
  });

  it("surfaces PR runtime outages instead of treating them as missing actions", async () => {
    const { bridge, invoke } = await mountBridge(machineB, async (request) => {
      if (request.action === "getDetailBundle") {
        throw new Error("Sync service is not available.");
      }
      throw new Error(`unexpected fallback action: ${request.domain}.${request.action}`);
    });

    await expect(bridge.prs.getDetailBundle("pr-1")).rejects.toThrow("Sync service is not available");

    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetStatus, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetChecks, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetReviews, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.prsGetComments, expect.anything());
  });

  it("keeps sync-status reads on a legacy bound runtime through Electron IPC error wrapping", async () => {
    const status = { hasUpstream: true, upstreamState: "tracking", ahead: 1, behind: 0 };
    const { bridge, invoke } = await mountBridge(machineB, async (request) => {
      if (request.action === "getSyncStatuses") {
        throw new Error(
          `Error invoking remote method 'ade.remoteRuntime.callAction': Error: Action '${request.domain}.${request.action}' is not callable.`,
        );
      }
      if (request.domain === "git" && request.action === "getSyncStatus") return status;
      throw new Error(`unexpected legacy git action: ${request.domain}.${request.action}`);
    });

    await expect(bridge.git.getSyncStatuses({ laneIds: ["lane-1", "lane-2"] })).resolves.toEqual({
      "lane-1": status,
      "lane-2": status,
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.gitGetSyncStatuses, expect.anything());
    expect(invoke.mock.calls.filter(([channel, payload]) =>
      channel === IPC.remoteRuntimeCallAction
      && (payload as { request?: { action?: string } })?.request?.action === "getSyncStatus",
    )).toHaveLength(2);
  });

  it("forwards skipRecommendation on a batch sync-status read", async () => {
    const status = { hasUpstream: true, upstreamState: "tracking", ahead: 1, behind: 1, diverged: true, recommendedAction: "pull" };
    const requests: Array<{ domain?: string; action?: string; args?: unknown }> = [];
    const { bridge } = await mountBridge(machineB, async (request) => {
      requests.push(request);
      if (request.domain === "git" && request.action === "getSyncStatuses") return { "lane-1": status };
      throw new Error(`unexpected git action: ${request.domain}.${request.action}`);
    });

    await bridge.git.getSyncStatuses({ laneIds: ["lane-1"], skipRecommendation: true });
    expect(requests.find((request) => request.action === "getSyncStatuses")?.args).toMatchObject({
      laneIds: ["lane-1"],
      skipRecommendation: true,
    });
  });

  it("surfaces sync-status runtime outages instead of treating them as missing actions", async () => {
    const { bridge, invoke } = await mountBridge(machineB, async (request) => {
      if (request.action === "getSyncStatuses") {
        throw new Error("Sync service is not available.");
      }
      throw new Error(`unexpected fallback action: ${request.domain}.${request.action}`);
    });

    await expect(bridge.git.getSyncStatuses({ laneIds: ["lane-1"] })).rejects.toThrow("Sync service is not available");
    expect(invoke).not.toHaveBeenCalledWith(IPC.gitGetSyncStatus, expect.anything());
  });

  it("routes pinned lane and session lists to This computer without rebinding the window", async () => {
    const { bridge, invoke } = await mountBridge();

    await bridge.lanes.list({ includeStatus: true }, machineA);
    await bridge.sessions.list({ limit: 60 }, machineA);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "lane",
        action: "list",
        args: { includeStatus: true },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "session",
        action: "list",
        args: { limit: 60 },
      },
    });
  });

  it("keeps external-session imports on the selected local runtime and pins remote scans", async () => {
    const localArgs = {
      providers: ["codex"],
      scope: "project" as const,
      laneId: "lane-1",
      limit: 20,
    };
    const importArgs = {
      provider: "codex" as const,
      sessionId: "session-1",
      laneId: "lane-1",
      target: "cli" as const,
      mode: "resume" as const,
    };
    const detailArgs = { provider: "codex" as const, sessionId: "session-1" };
    const localWindow = await mountBridge(machineA);
    await localWindow.bridge.app.getWindowSession();
    await localWindow.bridge.externalSessions.list(localArgs);
    await localWindow.bridge.externalSessions.import(importArgs);
    await localWindow.bridge.externalSessions.getDetail(detailArgs);

    expect(localWindow.invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "external-sessions", action: "list", args: localArgs },
    });
    expect(localWindow.invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "external-sessions", action: "import", args: importArgs },
    });
    expect(localWindow.invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "external-sessions", action: "getDetail", args: detailArgs },
    });

  });

  it("pins local and remote external-session scans to their runtimes", async () => {
    const localArgs = {
      providers: ["codex"],
      scope: "project" as const,
      laneId: "lane-1",
      limit: 20,
    };
    const remoteWindow = await mountBridge(machineB);
    await remoteWindow.bridge.app.getWindowSession();
    await remoteWindow.bridge.externalSessions.list(localArgs, machineA);
    await remoteWindow.bridge.externalSessions.list(localArgs, machineB);

    expect(remoteWindow.invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "external-sessions", action: "list", args: localArgs },
    });
    expect(remoteWindow.invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: machineB.targetId,
      projectId: machineB.projectId,
      projectRootPath: machineB.rootPath,
      request: { domain: "external-sessions", action: "list", args: localArgs },
    });
  });

  it("routes drafts operations through the selected project runtime", async () => {
    const { bridge, invoke } = await mountBridge(machineB);
    await bridge.agentChat.drafts.list(machineA);
    await bridge.agentChat.drafts.create({ text: "Keep this local" }, machineA);
    await bridge.agentChat.drafts.delete({ id: "stash-1" }, machineA);

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "chat", action: "listDrafts" },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "chat", action: "createDraft", args: { text: "Keep this local" } },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: machineA.rootPath,
      request: { domain: "chat", action: "deleteDraft", args: { id: "stash-1" } },
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.agentChatDraftsList);
  });

  it("routes pinned session-card mutations to the owning machine", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.sessions.updateMeta(
      { sessionId: "session-b", title: "Renamed", manuallyNamed: true },
      machineB,
    );
    await bridge.sessions.snoozeSession(
      "session-b",
      "2026-07-28T20:00:00.000Z",
      machineB,
    );
    await bridge.sessions.wakeSession("session-b", "manual", machineB);
    await bridge.sessions.settle("session-b", undefined, machineB);
    await bridge.sessions.unsettle("session-b", machineB);
    await bridge.sessions.setSettleOverride("session-b", "active", machineB);
    await bridge.sessions.clearWokeMarker("session-b", machineB);
    await bridge.sessions.delete({ sessionId: "session-b" }, machineB);

    const remoteActions = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => (
        payload as { request: { action: string } }
      ).request.action);
    expect(remoteActions).toEqual([
      "updateMeta",
      "snoozeSession",
      "wakeSession",
      "settleSession",
      "unsettleSession",
      "setSettleOverride",
      "clearWokeMarker",
      "deleteSession",
    ]);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.objectContaining({
        request: expect.objectContaining({
          args: expect.objectContaining({ sessionId: "session-b" }),
        }),
      }),
    );
  });

  it("routes machine-scoped Work helpers and lane management to the selected machine", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.ai.getStatus({}, machineB);
    await bridge.agentChat.models({ provider: "codex" }, machineB);
    await bridge.agentChat.parallelLaunchState.set(
      { scopeKey: "draft", state: { count: 2 } },
      machineB,
    );
    await bridge.files.quickOpen({ workspaceId: "workspace-b", query: "src" }, machineB);
    await bridge.computerUse.getOwnerSnapshot({ ownerId: "chat-b" }, machineB);
    await bridge.sessions.getDelta("session-b", machineB);
    await bridge.lanes.archive({ laneId: "lane-b" }, machineB);
    await bridge.lanes.getDeleteRisk({ laneId: "lane-b" }, machineB);

    const remoteRequests = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => (
        payload as { request: { domain: string; action: string } }
      ).request);
    expect(remoteRequests.map(({ domain, action }) => `${domain}.${action}`)).toEqual([
      "ai.getStatus",
      "chat.getAvailableModels",
      "chat.setParallelLaunchState",
      "file.quickOpen",
      "computer_use_artifacts.getOwnerSnapshot",
      "session.getDelta",
      "lane.archive",
      "lane.getDeleteRisk",
    ]);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("leaves unpinned file calls on the machine the tab is bound to", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.files.listWorkspaces();
    await bridge.files.listTree({ workspaceId: "workspace-a" });
    await bridge.files.readFile({ workspaceId: "workspace-a", path: "src/app.ts" });
    await bridge.files.writeText({
      workspaceId: "workspace-a",
      path: "src/app.ts",
      text: "next",
    });

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: { domain: "file", action: "listWorkspaces", args: {} },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "file",
        action: "writeWorkspaceText",
        args: { workspaceId: "workspace-a", path: "src/app.ts", text: "next" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
  });

  it("routes pinned file reads to the pinned machine without rebinding the window", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.files.listWorkspaces({}, machineB);
    await bridge.files.listTree({ workspaceId: "workspace-b" }, machineB);
    await bridge.files.listTreeChildren(
      { workspaceId: "workspace-b", parentPath: "src" },
      machineB,
    );
    await bridge.files.refreshGitDecorations({ workspaceId: "workspace-b" }, machineB);
    await bridge.files.readFile({ workspaceId: "workspace-b", path: "src/app.ts" }, machineB);
    await bridge.files.readFileRange(
      { workspaceId: "workspace-b", path: "src/app.ts", offset: 0 },
      machineB,
    );
    await bridge.files.gitBlame({ workspaceId: "workspace-b", path: "src/app.ts" }, machineB);
    await bridge.files.quickOpen({ workspaceId: "workspace-b", query: "src" }, machineB);
    await bridge.files.searchText({ workspaceId: "workspace-b", query: "todo" }, machineB);
    await bridge.files.watchChanges({ workspaceId: "workspace-b" }, machineB);
    await bridge.files.stopWatching({ workspaceId: "workspace-b" }, machineB);

    const remoteRequests = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => payload as {
        id: string;
        projectId: string;
        request: { domain: string; action: string };
      });
    expect(remoteRequests.map(({ request }) => `${request.domain}.${request.action}`)).toEqual([
      "file.listWorkspaces",
      "file.listTree",
      "file.listTreeChildren",
      "file.refreshGitDecorations",
      "file.readFile",
      "file.readFileRange",
      "file.blame",
      "file.quickOpen",
      "file.searchText",
      "file.watchWorkspace",
      "file.stopWatching",
    ]);
    for (const call of remoteRequests) {
      expect(call.id).toBe("target-b");
      expect(call.projectId).toBe("project-b");
    }
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("routes a machine's GitHub and Linear settings to that machine without rebinding the window", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.github.getStatus({ forceRefresh: true }, machineB);
    await bridge.github.setToken("ghp_test", machineB);
    await bridge.github.getAppUserAuthStatus(machineB);
    await bridge.github.getAppInstallationStatus({}, machineB);
    await bridge.cto.getLinearConnectionStatus(machineB);
    await bridge.cto.setLinearToken({ token: "lin_api_test" }, machineB);
    await bridge.cto.clearLinearToken(machineB);

    const remoteRequests = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => payload as {
        id: string;
        projectId: string;
        request: { domain: string; action: string };
      });
    expect(remoteRequests.map(({ request }) => `${request.domain}.${request.action}`)).toEqual([
      "github.getStatus",
      "github.setToken",
      "github.getAppUserAuthStatus",
      "github.getAppInstallationStatus",
      "linear_issue_tracker.getConnectionStatus",
      "linear_credentials.setToken",
      "linear_issue_tracker.getConnectionStatus",
      "linear_credentials.clearToken",
      "linear_issue_tracker.getConnectionStatus",
    ]);
    for (const call of remoteRequests) {
      expect(call.id).toBe("target-b");
      expect(call.projectId).toBe("project-b");
    }
    // Nothing reached the window's own machine or its plain IPC handlers.
    expect(invoke).not.toHaveBeenCalledWith(IPC.localRuntimeCallAction, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.githubGetStatus, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.ctoSetLinearToken, expect.anything());
  });

  it("routes pinned file writes to the machine that owns the bytes", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.files.writeText(
      { workspaceId: "workspace-b", path: "src/app.ts", text: "edited on B" },
      machineB,
    );
    await bridge.files.writeTextAtomic(
      { laneId: "lane-b", path: "src/app.ts", text: "atomic on B" },
      machineB,
    );
    await bridge.files.createFile({ workspaceId: "workspace-b", path: "src/new.ts" }, machineB);
    await bridge.files.createDirectory({ workspaceId: "workspace-b", path: "src/new" }, machineB);
    await bridge.files.rename(
      { workspaceId: "workspace-b", oldPath: "src/a.ts", newPath: "src/b.ts" },
      machineB,
    );
    await bridge.files.delete({ workspaceId: "workspace-b", path: "src/b.ts" }, machineB);

    const remoteRequests = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, payload]) => payload as {
        id: string;
        projectId: string;
        request: { domain: string; action: string; args: unknown };
      });
    expect(remoteRequests.map(({ request }) => `${request.domain}.${request.action}`)).toEqual([
      "file.writeWorkspaceText",
      "file.writeTextAtomic",
      "file.createFile",
      "file.createDirectory",
      "file.rename",
      "file.deletePath",
    ]);
    expect(remoteRequests[0]).toEqual({
      id: "target-b",
      projectId: "project-b",
      projectRootPath: "/repo-b",
      request: {
        domain: "file",
        action: "writeWorkspaceText",
        args: { workspaceId: "workspace-b", path: "src/app.ts", text: "edited on B" },
      },
    });
    // The write never leaks to the machine the tab happens to be bound to.
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("routes a pinned This computer file call to the local runtime while the tab is remote-bound", async () => {
    const { bridge, invoke } = await mountBridge(machineB);

    await bridge.files.readFile({ workspaceId: "workspace-a", path: "src/app.ts" }, machineA);
    await bridge.files.writeText(
      { workspaceId: "workspace-a", path: "src/app.ts", text: "edited on A" },
      machineA,
    );

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "file",
        action: "readFile",
        args: { workspaceId: "workspace-a", path: "src/app.ts" },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "file",
        action: "writeWorkspaceText",
        args: { workspaceId: "workspace-a", path: "src/app.ts", text: "edited on A" },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
  });

  it("keeps external-local workspaces on this machine even when a pin is supplied", async () => {
    const { bridge, invoke } = await mountBridge(machineA);
    invoke.mockImplementation(async (channel: string): Promise<unknown> => {
      if (channel === IPC.filesReadFile) {
        return {
          content: "local bytes",
          encoding: "utf-8",
          size: 11,
          languageId: "plaintext",
          isBinary: false,
        };
      }
      if (channel === IPC.filesWriteText) return undefined;
      if (channel === IPC.filesQuickOpen) return [];
      throw new Error(`unexpected IPC: ${channel}`);
    });

    const readArgs = { workspaceId: "external-local:abc123", path: "notes.md" };
    await expect(bridge.files.readFile(readArgs, machineB)).resolves.toMatchObject({
      content: "local bytes",
    });
    const writeArgs = {
      workspaceId: "external-local:abc123",
      path: "notes.md",
      text: "still local",
    };
    await bridge.files.writeText(writeArgs, machineB);
    await bridge.files.quickOpen(
      { workspaceId: "external-local:abc123", query: "notes" },
      machineB,
    );

    expect(invoke).toHaveBeenCalledWith(IPC.filesReadFile, readArgs);
    expect(invoke).toHaveBeenCalledWith(IPC.filesWriteText, writeArgs);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("streams a pinned This computer chat while the window is remote-bound", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T18:02:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineB);
      let streamAttempt = 0;
      const envelope = {
        sessionId: "chat-on-a",
        timestamp: "2026-07-27T18:02:00.000Z",
        event: { type: "text", text: "from This computer" },
      };
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.localRuntimeCallAction) {
          return { result: { sessionId: "chat-on-a", events: [envelope], sessionFound: true } };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          streamAttempt += 1;
          return {
            events: streamAttempt === 2
              ? [{
                  id: 1,
                  timestamp: envelope.timestamp,
                  category: "runtime",
                  payload: envelope,
                }]
              : [],
            nextCursor: streamAttempt >= 2 ? 1 : 0,
            hasMore: false,
            eventEpoch: "local-epoch-a",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      await bridge.agentChat.getEventHistory({
        sessionId: "chat-on-a",
        maxEvents: 5,
        maxBytes: 256 * 1024,
      }, machineA);
      await bridge.agentChat.getEventHistoryPage({
        sessionId: "chat-on-a",
        beforeOffset: 4_096,
        maxBytes: 128 * 1024,
      }, machineA);
      const callback = vi.fn();
      const unsubscribe = bridge.agentChat.onEvent(callback, machineA);
      await vi.advanceTimersByTimeAsync(0);
      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      expect(runtimeListener).toBeTypeOf("function");
      runtimeListener({}, {
        bindingKey: machineA.key,
        eventEpoch: "local-epoch-a",
        event: {
          id: 1,
          timestamp: envelope.timestamp,
          category: "runtime",
          payload: envelope,
        },
      });

      expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
        rootPath: "/repo-a",
        request: {
          domain: "chat",
          action: "getChatEventHistory",
          args: { sessionId: "chat-on-a", maxEvents: 5, maxBytes: 256 * 1024 },
        },
      });
      expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
        rootPath: "/repo-a",
        request: {
          domain: "chat",
          action: "getChatEventHistoryPage",
          args: {
            sessionId: "chat-on-a",
            beforeOffset: 4_096,
            maxBytes: 128 * 1024,
          },
        },
      });
      expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeStreamEvents, {
        rootPath: "/repo-a",
        request: { cursor: 0, limit: 200 },
      });
      expect(callback).toHaveBeenCalledWith(envelope);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(callback).toHaveBeenCalledTimes(1);

      unsubscribe();
      runtimeListener({}, {
        bindingKey: machineA.key,
        eventEpoch: "local-epoch-a",
        event: {
          id: 2,
          timestamp: envelope.timestamp,
          category: "runtime",
          payload: envelope,
        },
      });
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("force-pins a retained chat even when its binding is currently active", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T18:02:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      const envelope = {
        sessionId: "retained-chat-on-a",
        timestamp: "2026-07-27T18:02:00.500Z",
        event: { type: "text", text: "still from captured project" },
      };
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return {
            windowId: 1,
            project: { rootPath: machineA.rootPath, displayName: machineA.displayName },
            binding: machineA,
          };
        }
        if (channel === IPC.localRuntimeStreamEvents) {
          return {
            events: [{
              id: 1,
              timestamp: envelope.timestamp,
              category: "runtime",
              payload: envelope,
            }],
            nextCursor: 1,
            hasMore: false,
            eventEpoch: "local-epoch-a",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      await bridge.app.getWindowSession();
      const callback = vi.fn();
      const unsubscribe = bridge.agentChat.onEvent(
        callback,
        machineA,
        { forcePinned: true },
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeStreamEvents, {
        rootPath: "/repo-a",
        request: { cursor: 0, limit: 200 },
      });
      expect(callback).toHaveBeenCalledWith(envelope);
      expect(on.mock.calls.some(([channel]) => channel === IPC.agentChatEvent)).toBe(false);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off repeated pinned chat poll failures and resets after success", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { bridge, invoke } = await mountBridge(machineB);
      let streamAttempt = 0;
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel !== IPC.localRuntimeStreamEvents) {
          throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
        }
        streamAttempt += 1;
        if (streamAttempt <= 6 || streamAttempt === 8) {
          throw new Error(`offline ${streamAttempt}`);
        }
        return {
          events: [],
          nextCursor: 0,
          hasMore: false,
          eventEpoch: "local-epoch-a",
        };
      });

      const unsubscribe = bridge.agentChat.onEvent(vi.fn(), machineA);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamAttempt).toBe(1);

      for (const [delay, expectedAttempts] of [
        [2_000, 2],
        [4_000, 3],
        [8_000, 4],
        [16_000, 5],
        [30_000, 6],
        [30_000, 7],
      ] as const) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(streamAttempt).toBe(expectedAttempts - 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(streamAttempt).toBe(expectedAttempts);
      }

      // A healthy poll on this computer's runtime is a keep-alive now: the
      // events arrive by push, and the poll only renews main's subscription
      // (whose idle expiry is 180 s). A failure still backs off from the base.
      await vi.advanceTimersByTimeAsync(LOCAL_RUNTIME_EVENT_KEEPALIVE_POLL_MS - 1);
      expect(streamAttempt).toBe(7);
      await vi.advanceTimersByTimeAsync(1);
      expect(streamAttempt).toBe(8);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(streamAttempt).toBe(8);
      await vi.advanceTimersByTimeAsync(1);
      expect(streamAttempt).toBe(9);

      unsubscribe();
      await vi.runOnlyPendingTimersAsync();
      expect(streamAttempt).toBe(9);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("polls background remote browser subscriptions at passive keepalive cadence and wakes immediately for interactive listeners", async () => {
    vi.useFakeTimers();
    try {
      let remotePolls = 0;
      const { bridge, invoke } = await mountBridge();
      const baseInvoke = invoke.getMockImplementation();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.remoteRuntimeGetConnectionSnapshot) {
          return { connections: [], connectedCount: 0, updatedAt: 1 };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          remotePolls += 1;
          return { nextCursor: 1, events: [], hasMore: false, eventEpoch: "epoch-b" };
        }
        if (channel === IPC.runtimeEventsRelease) {
          return { ok: true };
        }
        return baseInvoke ? baseInvoke(channel, arg) : undefined;
      });

      const unsubBrowser = bridge.builtInBrowser.onRemoteCall(() => {}, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(remotePolls).toBe(1);

      // No active interactive listener: idle polls wait 45 s instead of 5 s.
      await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_EVENT_IDLE_POLL_MS);
      expect(remotePolls).toBe(1);
      await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_EVENT_PASSIVE_KEEPALIVE_POLL_MS - REMOTE_RUNTIME_EVENT_IDLE_POLL_MS - 1);
      expect(remotePolls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(remotePolls).toBe(2);

      // Joining an interactive listener on the same remote pin wakes the shared pump
      // immediately and resumes the 5 s active idle cadence.
      const unsubInteractive = bridge.agentChat.onEvent(() => {}, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(remotePolls).toBe(3);
      await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_EVENT_IDLE_POLL_MS - 1);
      expect(remotePolls).toBe(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(remotePolls).toBe(4);

      unsubInteractive();
      unsubBrowser();
      await vi.runOnlyPendingTimersAsync();
      expect(remotePolls).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes the complete selected-chat control class through an explicit pin", async () => {
    const { bridge, invoke } = await mountBridge();

    await bridge.agentChat.getSubagentTranscript({ sessionId: "chat-on-b", agentId: "agent-1" }, machineB);
    await bridge.agentChat.slashCommands({ sessionId: "chat-on-b" }, machineB);
    await bridge.agentChat.handoff({
      sourceSessionId: "chat-on-b",
      targetModelId: "openai/gpt-5.4-mini",
    }, machineB);
    await bridge.agentChat.createScheduledWork({
      sessionId: "chat-on-b",
      prompt: "continue",
      delaySeconds: 60,
    }, machineB);
    await bridge.agentChat.listScheduledWork({ sessionId: "chat-on-b" }, machineB);
    await bridge.agentChat.cancelScheduledWork({
      sessionId: "chat-on-b",
      scheduleId: "schedule-1",
    }, machineB);
    await bridge.agentChat.setScheduledWorkPaused({ sessionId: "chat-on-b", paused: true }, machineB);
    await bridge.agentChat.codex.getGoal({ sessionId: "chat-on-b" }, machineB);
    await bridge.agentChat.codex.setGoalStatus({ sessionId: "chat-on-b", status: "paused" }, machineB);
    await bridge.agentChat.goal.set({ sessionId: "chat-on-b", objective: "ship" }, machineB);
    await bridge.agentChat.goal.edit({ sessionId: "chat-on-b", objective: "ship it" }, machineB);
    await bridge.agentChat.goal.pause({ sessionId: "chat-on-b" }, machineB);
    await bridge.agentChat.goal.resume({ sessionId: "chat-on-b" }, machineB);
    await bridge.agentChat.goal.clear({ sessionId: "chat-on-b" }, machineB);

    const pinnedActions = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, arg]) => (arg as { request: { action: string } }).request.action);
    expect(pinnedActions).toEqual([
      "getSubagentTranscript",
      "getSlashCommands",
      "handoffSession",
      "createScheduledWork",
      "listScheduledWork",
      "cancelScheduledWork",
      "setScheduledWorkPaused",
      "getCodexGoal",
      "setCodexGoalStatus",
      "setGoal",
      "editGoal",
      "pauseGoal",
      "resumeGoal",
      "clearGoal",
    ]);
  });

  it("takes the unpinned bound path unchanged for a chat on the active binding", async () => {
    const { bridge, invoke } = await mountBridge();

    await bridge.agentChat.getEventHistory({ sessionId: "chat-on-a", maxEvents: 10 });
    await bridge.agentChat.interrupt({ sessionId: "chat-on-a" });

    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: {
        domain: "chat",
        action: "getChatEventHistory",
        args: { sessionId: "chat-on-a", maxEvents: 10 },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeCallAction, {
      rootPath: "/repo-a",
      request: { domain: "chat", action: "interrupt", args: { sessionId: "chat-on-a" } },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.anything(),
    );
  });

  it("pins the chat's transcript and pty reads to the same machine", async () => {
    const { bridge, invoke } = await mountBridge();

    await bridge.agentChat.getEventHistory({ sessionId: "chat-on-b", maxEvents: 5 }, machineB);
    await bridge.sessions.readTranscriptTail({ sessionId: "chat-on-b", maxBytes: 10 }, machineB);
    await bridge.pty.write({ ptyId: "pty-b", data: "ls\n" }, machineB);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-b",
      projectId: "project-b",
      projectRootPath: "/repo-b",
      request: {
        domain: "chat",
        action: "getChatEventHistory",
        args: { sessionId: "chat-on-b", maxEvents: 5 },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-b",
      projectId: "project-b",
      projectRootPath: "/repo-b",
      request: {
        domain: "session",
        action: "readTranscriptTail",
        args: { sessionId: "chat-on-b", maxBytes: 10 },
      },
    });
    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, {
      id: "target-b",
      projectId: "project-b",
      projectRootPath: "/repo-b",
      // An Enter is a message sent, so it names this desktop too.
      request: {
        domain: "pty",
        action: "write",
        args: { ptyId: "pty-b", data: "ls\n", inputOrigin: { clientId: bridge.app.desktopClientId, local: false } },
      },
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  it("routes every terminal session read through an explicit runtime pin", async () => {
    const { bridge, invoke } = await mountBridge(machineA);

    await bridge.terminal.preview(
      { terminalId: "session-b", maxBytes: 4_096 },
      machineB,
    );
    await bridge.sessions.get("session-b", machineB);
    await bridge.sessions.readTranscriptTail(
      { sessionId: "session-b", maxBytes: 8_192, raw: true },
      machineB,
    );
    await bridge.pty.resumeSession(
      { sessionId: "session-b", cols: 120, rows: 40 },
      machineB,
    );

    const requests = invoke.mock.calls
      .filter(([channel]) => channel === IPC.remoteRuntimeCallAction)
      .map(([, arg]) => (arg as { request: unknown }).request);
    expect(requests).toEqual([
      {
        domain: "terminal",
        action: "preview",
        args: { terminalId: "session-b", maxBytes: 4_096 },
      },
      { domain: "session", action: "get", arg: "session-b" },
      {
        domain: "session",
        action: "readTranscriptTail",
        args: { sessionId: "session-b", maxBytes: 8_192, raw: true },
      },
      {
        domain: "pty",
        action: "resumeSession",
        args: { sessionId: "session-b", cols: 120, rows: 40 },
      },
    ]);
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.localRuntimeCallAction,
      expect.anything(),
    );
  });

  // One shared pinned pump per copy (`pinnedRuntimeEvents.ts`) feeds every domain below.
  it.each([
    {
      domain: "file changes",
      subscribe: (bridge: any, cb: (event: unknown) => void, pin?: unknown) => bridge.files.onChange(cb, pin),
      wrappedType: "file_change",
      ipcChannel: IPC.filesChange,
      pinnedEvent: { workspaceId: "lane-on-a", type: "modified", path: "src/app.ts" },
      // A lane id on local IPC is this computer's lane, not the pinned machine's.
      boundIpcEvent: { workspaceId: "lane-on-a", type: "modified", path: "src/other.ts" },
      boundRuntimeEvent: { workspaceId: "lane-on-b", type: "modified", path: "src/b.ts" },
      // This process watches loose folders whatever the pin says, so their changes arrive on local IPC.
      pinnedIpcEvent: { workspaceId: "external-local:abc123", type: "modified", path: "notes.md" } as unknown,
    },
    {
      domain: "PR events",
      subscribe: (bridge: any, cb: (event: unknown) => void, pin?: unknown) => bridge.prs.onEvent(cb, pin),
      wrappedType: "pr_event",
      ipcChannel: IPC.prsEvent,
      pinnedEvent: { type: "pr-reconcile", state: "idle" },
      boundIpcEvent: { type: "pr-notification", laneId: "lane-b", prId: "pr-b" },
      boundRuntimeEvent: { type: "prs-updated", polledAt: "2026-07-28T12:00:02.000Z", prs: [] },
      pinnedIpcEvent: null as unknown,
    },
  ])("delivers a pinned machine's $domain to a pinned listener and the bound machine's to an unpinned one", async ({
    subscribe,
    wrappedType,
    ipcChannel,
    pinnedEvent,
    boundIpcEvent,
    boundRuntimeEvent,
    pinnedIpcEvent,
  }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T12:00:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineB);
      await bridge.app.getWindowSession();
      let pinnedPolls = 0;
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.localRuntimeStreamEvents) {
          pinnedPolls += 1;
          return {
            events: pinnedPolls === 1
              ? [{
                  id: 11,
                  timestamp: "2026-07-28T12:00:01.000Z",
                  category: "runtime",
                  payload: { type: wrappedType, event: pinnedEvent },
                }]
              : [],
            nextCursor: 11,
            hasMore: false,
            eventEpoch: "machine-a-epoch",
          };
        }
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return { events: [], nextCursor: 0, hasMore: false };
        }
        if (channel === IPC.remoteRuntimeGetConnectionSnapshot) {
          return { connections: [], connectedCount: 0, updatedAt: 1 };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const pinned = vi.fn();
      const unpinned = vi.fn();
      const boundCopyPinned = vi.fn();
      const removePinned = subscribe(bridge, pinned, machineA);
      const removeUnpinned = subscribe(bridge, unpinned);
      // A pin naming the tab's own copy takes the unpinned path.
      const removeBoundCopyPinned = subscribe(bridge, boundCopyPinned, machineB);
      await vi.advanceTimersByTimeAsync(0);

      const ipcListeners = on.mock.calls
        .filter(([channel]) => channel === ipcChannel)
        .map(([, listener]) => listener);
      const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
      expect(ipcListeners.length).toBeGreaterThan(0);
      expect(runtimeListener).toBeTypeOf("function");
      for (const listener of ipcListeners) {
        if (pinnedIpcEvent) listener({}, pinnedIpcEvent);
        listener({}, boundIpcEvent);
      }
      runtimeListener({}, {
        bindingKey: machineB.key,
        event: {
          id: 21,
          timestamp: "2026-07-28T12:00:02.000Z",
          category: "runtime",
          payload: { type: wrappedType, event: boundRuntimeEvent },
        },
      });

      expect(pinned.mock.calls).toEqual(pinnedIpcEvent ? [[pinnedEvent], [pinnedIpcEvent]] : [[pinnedEvent]]);
      for (const listener of [unpinned, boundCopyPinned]) {
        expect(listener).toHaveBeenCalledWith(boundIpcEvent);
        expect(listener).toHaveBeenCalledWith(boundRuntimeEvent);
        expect(listener).not.toHaveBeenCalledWith(pinnedEvent);
      }

      // The pinned pump stops with its last listener: no more polls of that machine.
      removePinned();
      const pollsAtRemove = pinnedPolls;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pinnedPolls).toBe(pollsAtRemove);
      removeUnpinned();
      removeBoundCopyPinned();
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers pinned PTY data and exit events without rebinding the active project", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T12:00:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineB);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.localRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 10,
            hasMore: false,
            eventEpoch: "machine-a-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const onData = vi.fn();
      const onExit = vi.fn();
      const removeData = bridge.pty.onData(onData, machineA);
      const removeExit = bridge.pty.onExit(onExit, machineA);
      await vi.advanceTimersByTimeAsync(0);

      expect(invoke).toHaveBeenCalledWith(IPC.localRuntimeStreamEvents, {
        rootPath: "/repo-a",
        request: {
          cursor: 0,
          limit: 200,
          category: "pty",
        },
      });
      expect(invoke).not.toHaveBeenCalledWith(
        IPC.remoteRuntimeStreamEvents,
        expect.anything(),
      );

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      expect(runtimeListener).toBeTypeOf("function");
      const dataEvent = {
        ptyId: "pty-a",
        sessionId: "session-a",
        data: "foreign output",
      };
      const exitEvent = {
        ptyId: "pty-a",
        sessionId: "session-a",
        exitCode: 0,
      };
      runtimeListener({}, {
        bindingKey: machineA.key,
        eventEpoch: "machine-a-epoch",
        event: {
          id: 11,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: { type: "pty_data", event: dataEvent },
        },
      });
      runtimeListener({}, {
        bindingKey: machineA.key,
        eventEpoch: "machine-a-epoch",
        event: {
          id: 12,
          timestamp: "2026-07-28T12:00:02.000Z",
          category: "pty",
          payload: { type: "pty_exit", event: exitEvent },
        },
      });

      expect(onData).toHaveBeenCalledWith(dataEvent);
      expect(onExit).toHaveBeenCalledWith(exitEvent);
      removeData();
      removeExit();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the duplicate copy when a binding is covered by two runtime event subscriptions", async () => {
    // Main holds one subscription per (sender, requestKey), so a window running
    // the active `*` pump and a pinned `pty` pump over the same binding receives
    // each event twice. Every consumer dedups on event.id, so it stays harmless.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T12:00:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.localRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "shared-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const onActive = vi.fn();
      const onPinned = vi.fn();
      const removeActive = bridge.pty.onData(onActive);
      const removePinned = bridge.pty.onData(onPinned, machineA);
      await vi.advanceTimersByTimeAsync(0);

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      const notification = {
        bindingKey: machineA.key,
        eventEpoch: "shared-epoch",
        event: {
          id: 21,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: {
            type: "pty_data",
            event: { ptyId: "pty-a", sessionId: "session-a", data: "once" },
          },
        },
      };
      runtimeListener({}, notification);
      runtimeListener({}, notification);

      expect(onPinned).toHaveBeenCalledTimes(1);
      expect(onActive).toHaveBeenCalledTimes(1);

      removeActive();
      removePinned();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a terminal on its own copy after the window binds to another copy", async () => {
    // A terminal opened on the tab's copy subscribes with that copy's pin, which
    // shares the active stream. The active stream follows the window, so after a
    // rebind the terminal must still hear its own copy, and not the new one.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T12:00:00.500Z"));
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      const base = invoke.getMockImplementation();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.ptyDataSubscriptions) return undefined;
        if (channel === IPC.localRuntimeStreamEvents || channel === IPC.remoteRuntimeStreamEvents) {
          return { events: [], nextCursor: 0, hasMore: false, eventEpoch: "epoch" };
        }
        return base?.(channel, arg);
      });

      // The renderer always follows the binding, as the app store does.
      const unsubscribeBinding = bridge.app.onProjectBindingChanged(vi.fn());
      const onData = vi.fn();
      const removeData = bridge.pty.onData(onData, machineA);
      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-a"] }, machineA);
      await vi.advanceTimersByTimeAsync(0);

      const bindingListener = on.mock.calls.find(
        ([channel]) => channel === IPC.appProjectBindingChanged,
      )?.[1];
      expect(bindingListener).toBeTypeOf("function");
      bindingListener({}, machineB);
      await vi.advanceTimersByTimeAsync(0);

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      const emitData = (bindingKey: string, id: number, data: string) => runtimeListener({}, {
        bindingKey,
        eventEpoch: "epoch",
        event: {
          id,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: { type: "pty_data", event: { ptyId: "pty-a", sessionId: "session-a", data } },
        },
      });
      emitData(machineB.key, 1, "the new copy's pty-a");
      emitData(machineA.key, 2, "its own copy");

      expect(onData).toHaveBeenCalledTimes(1);
      expect(onData).toHaveBeenCalledWith(expect.objectContaining({ data: "its own copy" }));
      expect(onData).not.toHaveBeenCalledWith(expect.objectContaining({ data: "the new copy's pty-a" }));
      removeData();
      unsubscribeBinding();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isolates PTY data filters per pin and updates the sender filter before polling", async () => {
    vi.useFakeTimers();
    try {
      const machineC = {
        kind: "remote" as const,
        key: "remote:target-c:project-c",
        targetId: "target-c",
        runtimeName: "machine-c",
        projectId: "project-c",
        rootPath: "/repo-c",
        displayName: "Machine C",
      };
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.ptyDataSubscriptions) return undefined;
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "pinned-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-a"] });
      const onDataB = vi.fn();
      const onDataC = vi.fn();
      const removeB = bridge.pty.onData(onDataB, machineB);
      const removeC = bridge.pty.onData(onDataC, machineC);

      // The active sender filter is already narrow, so merely subscribing must
      // not start a pump that would discard the first foreign PTY chunks.
      await vi.advanceTimersByTimeAsync(0);
      expect(invoke).not.toHaveBeenCalledWith(
        IPC.remoteRuntimeStreamEvents,
        expect.anything(),
      );

      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-b"] }, machineB);
      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-c"] }, machineC);
      expect(
        invoke.mock.calls
          .filter(([channel]) => channel === IPC.ptyDataSubscriptions)
          .map(([, arg]) => arg),
      ).toEqual([
        { ptyIds: ["pty-a"] },
        // A pin on another machine waits for that machine to take the list.
        { ptyIds: ["pty-a", "pty-b"], settleBindingKey: "remote:target-b:project-b" },
        { ptyIds: ["pty-a", "pty-b", "pty-c"], settleBindingKey: "remote:target-c:project-c" },
      ]);

      await vi.advanceTimersByTimeAsync(0);
      const streamTargets = invoke.mock.calls
        .filter(([channel]) => channel === IPC.remoteRuntimeStreamEvents)
        .map(([, arg]) => (arg as { id: string }).id)
        .sort();
      expect(streamTargets).toEqual(["target-b", "target-c"]);

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      expect(runtimeListener).toBeTypeOf("function");
      const emitData = (
        bindingKey: string,
        id: number,
        ptyId: string,
        data: string,
      ) => runtimeListener({}, {
        bindingKey,
        eventEpoch: "pinned-epoch",
        event: {
          id,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: {
            type: "pty_data",
            event: { ptyId, sessionId: `session-${ptyId}`, data },
          },
        },
      });
      // Reusing ids across runtimes also proves their dedup state is isolated.
      emitData(machineB.key, 1, "pty-c", "wrong for B");
      emitData(machineB.key, 2, "pty-b", "right for B");
      emitData(machineC.key, 1, "pty-b", "wrong for C");
      emitData(machineC.key, 2, "pty-c", "right for C");

      expect(onDataB).toHaveBeenCalledTimes(1);
      expect(onDataB).toHaveBeenCalledWith(
        expect.objectContaining({ ptyId: "pty-b", data: "right for B" }),
      );
      expect(onDataC).toHaveBeenCalledTimes(1);
      expect(onDataC).toHaveBeenCalledWith(
        expect.objectContaining({ ptyId: "pty-c", data: "right for C" }),
      );

      removeB();
      removeC();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the epoch rewind when a pinned PTY poll is in flight across it", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      const streamRequests: Array<Record<string, unknown>> = [];
      const pendingStreamPolls: Array<(batch: unknown) => void> = [];
      const releaseStream = (batch: unknown): void => {
        const resolve = pendingStreamPolls.shift();
        expect(resolve).toBeTypeOf("function");
        resolve?.(batch);
      };
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(
            (arg as { request: Record<string, unknown> }).request,
          );
          return await new Promise((resolve) => {
            pendingStreamPolls.push(resolve as (batch: unknown) => void);
          });
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const onData = vi.fn();
      const removeData = bridge.pty.onData(onData, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(1);
      releaseStream({
        events: [],
        nextCursor: 10,
        hasMore: false,
        eventEpoch: "epoch-1",
      });
      await vi.advanceTimersByTimeAsync(0);

      // Second poll leaves with the epoch-1 cursor and is still in flight when
      // the runtime restarts.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(streamRequests).toHaveLength(2);
      expect(streamRequests[1]).toMatchObject({ cursor: 10 });

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "epoch-2",
        event: {
          id: 3,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: {
            type: "pty_data",
            event: { ptyId: "pty-b", sessionId: "session-b", data: "reborn" },
          },
        },
      });
      // The push announced the new epoch, so it is replayed by the pump rather
      // than dispatched here.
      expect(onData).not.toHaveBeenCalled();

      // The in-flight batch predates the rewind: applying its cursor would skip
      // events 4..10 of the new epoch.
      releaseStream({
        events: [],
        nextCursor: 10,
        hasMore: false,
        eventEpoch: "epoch-2",
      });
      // The fixed pump re-polls immediately; without the guard it waits out the
      // idle delay and re-polls from the restored cursor 10.
      await vi.advanceTimersByTimeAsync(5_000);

      expect(streamRequests).toHaveLength(3);
      expect(streamRequests[2]).toMatchObject({ cursor: 0, replay: false });

      removeData();
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays a restarted pinned PTY epoch instead of dispatching the push that announced it", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      const ptyEvent = (id: number, data: string) => ({
        id,
        timestamp: `2026-07-28T12:00:0${id}.000Z`,
        category: "pty" as const,
        payload: {
          type: "pty_data",
          event: { ptyId: "pty-b", sessionId: "session-b", data },
        },
      });
      const streamRequests: Array<Record<string, unknown>> = [];
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.runtimeEventsRelease) return { released: 0 };
        if (channel === IPC.remoteRuntimeStreamEvents) {
          streamRequests.push(
            (arg as { request: Record<string, unknown> }).request,
          );
          if (streamRequests.length === 1) {
            return {
              events: [],
              nextCursor: 4,
              hasMore: false,
              eventEpoch: "epoch-1",
            };
          }
          return {
            events: [ptyEvent(1, "first of new epoch"), ptyEvent(2, "reborn")],
            nextCursor: 2,
            hasMore: false,
            eventEpoch: "epoch-2",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const onData = vi.fn();
      const removeData = bridge.pty.onData(onData, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(1);

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "epoch-2",
        event: ptyEvent(2, "reborn"),
      });

      // Dispatching the pushed event would drag the cursor to 2 and strand
      // event 1 of the restarted buffer, so the pump replays the epoch instead.
      expect(onData).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(2);
      expect(streamRequests[1]).toMatchObject({ cursor: 0, replay: false });
      expect(
        onData.mock.calls.map(([payload]) => (payload as { data: string }).data),
      ).toEqual(["first of new epoch", "reborn"]);

      // A push on the epoch the pump already tracks still dispatches directly.
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "epoch-2",
        event: ptyEvent(3, "live"),
      });
      expect(onData).toHaveBeenCalledTimes(3);
      expect(onData.mock.calls.at(-1)?.[0]).toMatchObject({ data: "live" });

      removeData();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a pinned pump's main-side subscription on teardown instead of waiting for idle expiry", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.runtimeEventsRelease) return { released: 1 };
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "machine-b-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const removeData = bridge.pty.onData(vi.fn(), machineB);
      const removeExit = bridge.pty.onExit(vi.fn(), machineB);
      const removeChat = bridge.agentChat.onEvent(vi.fn(), machineB);
      await vi.advanceTimersByTimeAsync(0);

      const releaseCalls = () =>
        invoke.mock.calls
          .filter(([channel]) => channel === IPC.runtimeEventsRelease)
          .map(([, payload]) => payload);
      expect(releaseCalls()).toEqual([]);

      // Both PTY listeners share one pump, so only the last one releases it.
      removeData();
      expect(releaseCalls()).toEqual([]);
      removeExit();
      await Promise.resolve();
      expect(releaseCalls()).toEqual([
        { id: "target-b", projectId: "project-b", category: "pty" },
      ]);

      removeChat();
      expect(releaseCalls()).toEqual([
        { id: "target-b", projectId: "project-b", category: "pty" },
        { id: "target-b", projectId: "project-b" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retain a pinned PTY subscription when its filter is set before any listener subscribes", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.ptyDataSubscriptions) return undefined;
        if (channel === IPC.runtimeEventsRelease) return { released: 1 };
        if (channel === IPC.remoteRuntimeStreamEvents) {
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "machine-b-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const releaseCalls = () =>
        invoke.mock.calls
          .filter(([channel]) => channel === IPC.runtimeEventsRelease)
          .map(([, payload]) => payload);

      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-b"] }, machineB);
      await Promise.resolve();
      expect(releaseCalls()).toEqual([
        { id: "target-b", projectId: "project-b", category: "pty" },
      ]);

      const removeData = bridge.pty.onData(vi.fn(), machineB);
      await vi.advanceTimersByTimeAsync(0);
      removeData();
      await Promise.resolve();

      // The filter-only state released its retain, so this real listener owns a
      // fresh ref and its teardown reaches main immediately as well.
      expect(releaseCalls()).toEqual([
        { id: "target-b", projectId: "project-b", category: "pty" },
        { id: "target-b", projectId: "project-b", category: "pty" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the previous binding's subscription when the active pump switches machines", async () => {
    vi.useFakeTimers();
    try {
      let activeBinding: typeof machineA | typeof machineB = machineA;
      const { bridge, invoke } = await mountBridge(machineA);
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.appGetWindowSession) {
          return {
            windowId: 1,
            project: {
              rootPath: activeBinding.rootPath,
              displayName: activeBinding.displayName,
            },
            binding: activeBinding,
          };
        }
        if (channel === IPC.runtimeEventsRelease) return { released: 1 };
        if (
          channel === IPC.localRuntimeStreamEvents ||
          channel === IPC.remoteRuntimeStreamEvents
        ) {
          return { events: [], nextCursor: 0, hasMore: false };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      const unsubscribe = bridge.automations.onEvent(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      const releaseCalls = () =>
        invoke.mock.calls
          .filter(([channel]) => channel === IPC.runtimeEventsRelease)
          .map(([, payload]) => payload);
      expect(releaseCalls()).toEqual([]);

      activeBinding = machineB;
      await bridge.app.getWindowSession();
      await vi.advanceTimersByTimeAsync(750);

      expect(releaseCalls()).toEqual([{ rootPath: "/repo-a" }]);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tears down a pinned PTY pump and frees its sender-filter state after the last listener", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke, on } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      let streamCalls = 0;
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.ptyDataSubscriptions) return undefined;
        if (channel === IPC.remoteRuntimeStreamEvents) {
          if ((arg as { id?: string } | undefined)?.id === machineB.targetId) streamCalls += 1;
          return {
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "machine-b-epoch",
          };
        }
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-a"] });
      const onData = vi.fn();
      const onExit = vi.fn();
      const removeData = bridge.pty.onData(onData, machineB);
      const removeExit = bridge.pty.onExit(onExit, machineB);
      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-b"] }, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamCalls).toBe(1);

      removeData();
      // The exit listener still owns the pump after the last data listener
      // leaves, so it must poll again.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(streamCalls).toBeGreaterThan(1);
      const callsBeforeLastListenerLeaves = streamCalls;
      removeExit();
      await Promise.resolve();
      // The last listener releases the pump. Its later timer ticks cannot
      // issue another read for this pinned runtime.
      expect(
        invoke.mock.calls
          .filter(([channel]) => channel === IPC.ptyDataSubscriptions)
          .at(-1)?.[1],
      ).toEqual({ ptyIds: ["pty-a"] });

      const runtimeListener = on.mock.calls.find(
        ([channel]) => channel === IPC.runtimeEvent,
      )?.[1];
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "machine-b-epoch",
        event: {
          id: 1,
          timestamp: "2026-07-28T12:00:01.000Z",
          category: "pty",
          payload: {
            type: "pty_data",
            event: { ptyId: "pty-b", sessionId: "session-b", data: "late" },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(onData).not.toHaveBeenCalled();
      expect(onExit).not.toHaveBeenCalled();
      expect(streamCalls).toBe(callsBeforeLastListenerLeaves);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the unpinned PTY fanout and subscription hot path unchanged", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke, on, removeListener } = await mountBridge(machineA);
      await bridge.app.getWindowSession();
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel === IPC.ptyDataSubscriptions) return undefined;
        throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
      });

      await bridge.pty.setDataSubscriptions({ ptyIds: ["pty-a"] });
      const onData = vi.fn();
      const onExit = vi.fn();
      const removeData = bridge.pty.onData(onData);
      const removeExit = bridge.pty.onExit(onExit);

      expect(
        invoke.mock.calls.filter(
          ([channel]) => channel === IPC.ptyDataSubscriptions,
        ),
      ).toEqual([[IPC.ptyDataSubscriptions, { ptyIds: ["pty-a"] }]]);
      expect(
        invoke.mock.calls.some(
          ([channel]) =>
            channel === IPC.localRuntimeStreamEvents ||
            channel === IPC.remoteRuntimeStreamEvents,
        ),
      ).toBe(false);

      const localDataListener = on.mock.calls.find(
        ([channel]) => channel === IPC.ptyData,
      )?.[1];
      const localExitListener = on.mock.calls.find(
        ([channel]) => channel === IPC.ptyExit,
      )?.[1];
      expect(localDataListener).toBeTypeOf("function");
      expect(localExitListener).toBeTypeOf("function");
      localDataListener({}, {
        ptyId: "pty-hidden",
        sessionId: "session-hidden",
        data: "hidden",
      });
      localDataListener({}, {
        ptyId: "pty-a",
        sessionId: "session-a",
        data: "visible",
      });
      localExitListener({}, {
        ptyId: "pty-a",
        sessionId: "session-a",
        exitCode: 0,
      });

      expect(onData).toHaveBeenCalledTimes(1);
      expect(onData).toHaveBeenCalledWith(
        expect.objectContaining({ ptyId: "pty-a", data: "visible" }),
      );
      expect(onExit).toHaveBeenCalledWith(
        expect.objectContaining({ ptyId: "pty-a", exitCode: 0 }),
      );

      removeData();
      removeExit();
      expect(removeListener).toHaveBeenCalledWith(IPC.ptyData, localDataListener);
      expect(removeListener).toHaveBeenCalledWith(IPC.ptyExit, localExitListener);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets a pinned chat event cursor when the remote runtime epoch changes", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke } = await mountBridge();
      const oldEnvelope = {
        sessionId: "chat-on-b",
        timestamp: "2026-07-27T18:00:00.000Z",
        event: { type: "text", text: "before restart" },
      };
      const newEnvelope = {
        sessionId: "chat-on-b",
        timestamp: "2026-07-27T18:01:00.000Z",
        event: { type: "text", text: "after restart" },
      };
      const streamRequests: unknown[] = [];
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel !== IPC.remoteRuntimeStreamEvents) {
          throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
        }
        streamRequests.push(arg);
        if (streamRequests.length === 1) {
          return {
            events: [{
              id: 12,
              timestamp: oldEnvelope.timestamp,
              category: "chat",
              payload: oldEnvelope,
            }],
            nextCursor: 12,
            hasMore: false,
            eventEpoch: "epoch-a",
          };
        }
        if (streamRequests.length === 2) {
          return {
            events: [],
            nextCursor: 12,
            hasMore: false,
            eventEpoch: "epoch-b",
          };
        }
        return {
          events: [{
            id: 1,
            timestamp: newEnvelope.timestamp,
            category: "chat",
            payload: newEnvelope,
          }],
          nextCursor: 1,
          hasMore: false,
          eventEpoch: "epoch-b",
        };
      });

      const callback = vi.fn();
      const unsubscribe = bridge.agentChat.onEvent(callback, machineB);
      await vi.advanceTimersByTimeAsync(750);
      await vi.runOnlyPendingTimersAsync();

      expect(streamRequests.slice(0, 3)).toEqual([
        {
          id: "target-b",
          projectId: "project-b",
          projectRootPath: "/repo-b",
          request: { cursor: 0, limit: 200, replay: false },
        },
        {
          id: "target-b",
          projectId: "project-b",
          projectRootPath: "/repo-b",
          request: { cursor: 12, limit: 200 },
        },
        {
          id: "target-b",
          projectId: "project-b",
          projectRootPath: "/repo-b",
          request: { cursor: 0, limit: 200, replay: false },
        },
      ]);
      expect(callback).toHaveBeenCalledWith(oldEnvelope);
      expect(callback).toHaveBeenCalledWith(newEnvelope);

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers a remote pinned chat's pushed events at once, once, and re-polls on a restarted runtime's push", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, invoke, on } = await mountBridge();
      const envelope = (text: string) => ({
        sessionId: "chat-on-b",
        timestamp: "2026-07-27T18:00:00.000Z",
        event: { type: "text", text },
      });
      const pushed = envelope("pushed");
      const streamRequests: Array<{ request: Record<string, unknown> }> = [];
      invoke.mockImplementation(async (channel: string, arg?: unknown) => {
        if (channel !== IPC.remoteRuntimeStreamEvents) {
          throw new Error(`unexpected IPC: ${channel} ${JSON.stringify(arg)}`);
        }
        streamRequests.push(arg as { request: Record<string, unknown> });
        if (streamRequests.length === 1) {
          return { events: [], nextCursor: 6, hasMore: false, eventEpoch: "epoch-a" };
        }
        if (streamRequests.length === 2) {
          // The poll returns the event the push already delivered.
          return {
            events: [{ id: 7, timestamp: pushed.timestamp, category: "runtime", payload: pushed }],
            nextCursor: 7,
            hasMore: false,
            eventEpoch: "epoch-a",
          };
        }
        return { events: [], nextCursor: 0, hasMore: false, eventEpoch: "epoch-b" };
      });

      const callback = vi.fn();
      const unsubscribe = bridge.agentChat.onEvent(callback, machineB);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests).toHaveLength(1);
      const runtimeListener = on.mock.calls.find(([channel]) => channel === IPC.runtimeEvent)?.[1];
      expect(runtimeListener).toBeTypeOf("function");

      // Pushed while the pump idles: delivered now, not at the next poll.
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "epoch-a",
        event: { id: 7, timestamp: pushed.timestamp, category: "runtime", payload: pushed },
      });
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(pushed);

      // The next poll brings the same event; it is not delivered twice.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(streamRequests).toHaveLength(2);
      expect(callback).toHaveBeenCalledTimes(1);

      // A push from a restarted runtime is not dispatched; the pump re-polls
      // at once to re-anchor instead of waiting out its idle delay.
      runtimeListener({}, {
        bindingKey: machineB.key,
        eventEpoch: "epoch-b",
        event: { id: 1, timestamp: pushed.timestamp, category: "runtime", payload: envelope("after restart") },
      });
      expect(callback).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamRequests.length).toBeGreaterThanOrEqual(3);
      expect(streamRequests[2].request).toEqual({ cursor: 7, limit: 200 });

      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("preload built-in browser loopback tunneling", () => {
  const REMOTE_PIN = {
    kind: "remote" as const,
    key: "remote:target-studio:project-a",
    targetId: "target-studio",
    runtimeName: "Mac Studio",
    projectId: "project-a",
    rootPath: "/remote/repo-a",
    displayName: "repo-a",
  };

  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  async function loadBridge(options: { holdForwards?: boolean } = {}) {
    let forwardCalls = 0;
    let localPort = 52413;
    const releaseForward: (() => void)[] = [];
    const listeners = new Map<string, ((event: unknown, payload: unknown) => void)[]>();
    const invoke = vi.fn(async (channel: string, arg: unknown) => {
      if (channel === IPC.remoteRuntimeEnsurePortForward) {
        forwardCalls += 1;
        const request = (arg as { request: { remotePort: number } }).request;
        const port = localPort;
        if (options.holdForwards) {
          await new Promise<void>((resolve) => releaseForward.push(resolve));
        }
        return {
          targetId: "target-studio",
          remoteHost: "127.0.0.1",
          remotePort: request.remotePort,
          localHost: "127.0.0.1",
          localPort: port,
          localUrl: `http://127.0.0.1:${port}`,
          label: null,
          createdAt: 0,
          lastUsedAt: 0,
        };
      }
      return { ok: true };
    });
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: {
        invoke,
        on: vi.fn((channel: string, listener: (event: unknown, payload: unknown) => void) => {
          const existing = listeners.get(channel) ?? [];
          existing.push(listener);
          listeners.set(channel, existing);
        }),
        removeListener: vi.fn(),
      },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    return {
      bridge: (globalThis as any).__adeBridge,
      invoke,
      forwardCalls: () => forwardCalls,
      setLocalPort: (port: number) => {
        localPort = port;
      },
      releaseForwards: () => {
        for (const resolve of releaseForward.splice(0)) resolve();
      },
      emitMain: (channel: string, payload: unknown) => {
        for (const listener of listeners.get(channel) ?? []) listener({}, payload);
      },
    };
  }

  it("navigates a remote-pinned chat through THIS desktop's browser, not the pinned one", async () => {
    const { bridge, invoke } = await loadBridge();

    await bridge.builtInBrowser.navigate({ url: "http://localhost:3000/app" }, REMOTE_PIN);

    // The browser is a WebContentsView owned by this main process, so the call
    // must land on local IPC — never `remoteRuntimeCallAction` against the
    // pinned machine, which has no browser to drive.
    expect(invoke).toHaveBeenCalledWith(IPC.builtInBrowserNavigate, {
      url: "http://127.0.0.1:52413/app",
    });
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.remoteRuntimeCallAction,
      expect.objectContaining({
        request: expect.objectContaining({ domain: "built_in_browser" }),
      }),
    );
  });

  it("shares one in-flight forward request between concurrent navigations", async () => {
    const { bridge, forwardCalls, releaseForwards } = await loadBridge({ holdForwards: true });

    const navigations = Promise.all([
      bridge.builtInBrowser.navigate({ url: "http://localhost:3000/a" }, REMOTE_PIN),
      bridge.builtInBrowser.navigate({ url: "http://127.0.0.1:3000/b" }, REMOTE_PIN),
      bridge.builtInBrowser.createTab({ url: "http://[::1]:3000/c" }, REMOTE_PIN),
    ]);
    await Promise.resolve();
    releaseForwards();
    await navigations;

    // Three simultaneous navigations must not race to create three forwards.
    expect(forwardCalls()).toBe(1);
  });

  it("re-asks main for a forward instead of reusing a resolved one", async () => {
    // The resolved forward used to be memoized for the life of the window with
    // no invalidation. A forward's local listener dies with its transport and
    // the OS re-assigns that port, so the cached entry either pointed at
    // nothing (ERR_CONNECTION_REFUSED after a reconnect) or at some unrelated
    // local server shown under a remote origin badge. Main is the authority
    // and answers from its own map, so asking every time is the validation.
    const { bridge, forwardCalls, setLocalPort } = await loadBridge();

    await bridge.builtInBrowser.navigate({ url: "http://localhost:3000/a" }, REMOTE_PIN);
    setLocalPort(52999);
    const localized = await bridge.builtInBrowser.localizeRemoteUrl(
      { url: "http://localhost:3000/a" },
      REMOTE_PIN,
    );

    expect(forwardCalls()).toBe(2);
    expect(localized.url).toBe("http://127.0.0.1:52999/a");
  });

  it("drops an in-flight forward when main reports the target's forwards torn down", async () => {
    const { bridge, forwardCalls, releaseForwards, emitMain } = await loadBridge({
      holdForwards: true,
    });

    const first = bridge.builtInBrowser.navigate({ url: "http://localhost:3000/a" }, REMOTE_PIN);
    await Promise.resolve();
    // The transport died while that request was in flight; it was issued
    // against a connection that no longer exists.
    emitMain(IPC.remoteRuntimePortForwardsInvalidated, { targetId: "target-studio" });
    const second = bridge.builtInBrowser.navigate({ url: "http://localhost:3000/b" }, REMOTE_PIN);
    await Promise.resolve();
    releaseForwards();
    await Promise.all([first, second]);

    expect(forwardCalls()).toBe(2);
  });

  it("keeps browser IPC local for local pins and leaves non-loopback URLs unchanged", async () => {
    const { bridge, invoke, forwardCalls } = await loadBridge();

    await bridge.builtInBrowser.navigate({ url: "https://example.test/" }, REMOTE_PIN);
    expect(invoke).toHaveBeenCalledWith(IPC.builtInBrowserNavigate, {
      url: "https://example.test/",
    });
    expect(forwardCalls()).toBe(0);

    // A local pin scopes the selected project collection; it never routes this
    // window-owned browser through the other checkout's agent RPC gate.
    await bridge.builtInBrowser.navigate(
      { url: "http://localhost:3000/" },
      { kind: "local", key: "local:/other", rootPath: "/other", displayName: "other" },
    );
    expect(invoke).toHaveBeenCalledWith(IPC.builtInBrowserNavigate, { url: "http://localhost:3000/" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(forwardCalls()).toBe(0);
  });

  it("reports the tunnel so the URL bar can show the remote origin", async () => {
    const { bridge } = await loadBridge();

    const localized = await bridge.builtInBrowser.localizeRemoteUrl(
      { url: "http://localhost:3000/app" },
      REMOTE_PIN,
    );

    expect(localized).toEqual({
      url: "http://127.0.0.1:52413/app",
      forward: {
        machineKey: "target-studio",
        machineLabel: "Mac Studio",
        remotePort: 3000,
        remoteOrigin: "http://localhost:3000",
        localPort: 52413,
        localOrigin: "http://127.0.0.1:52413",
      },
    });
  });

  it("reads an address on one of its own forwards as the remote port behind it", async () => {
    // The raw forward address reached the URL bar after the panel remounted,
    // and Enter on it asked the other machine for port 52413, where nothing
    // listens ("Nothing is answering on localhost:52413").
    const { bridge, forwardCalls } = await loadBridge();
    await bridge.builtInBrowser.navigate({ url: "http://localhost:3000/app" }, REMOTE_PIN);

    // A remounted panel describes the tab again without making a forward.
    const described = await bridge.builtInBrowser.describeOwnForward(
      { url: "http://127.0.0.1:52413/settings" },
      REMOTE_PIN,
    );
    expect(described).toMatchObject({ remotePort: 3000, remoteOrigin: "http://localhost:3000", localPort: 52413 });
    expect(forwardCalls()).toBe(1);

    // Enter on the raw address goes to the remote port behind it.
    const retyped = await bridge.builtInBrowser.localizeRemoteUrl({ url: "http://127.0.0.1:52413/settings" }, REMOTE_PIN);
    expect(retyped.forward?.remotePort).toBe(3000);
    expect(retyped.url).toBe("http://127.0.0.1:52413/settings");

    // An address that is none of ours is never described as one.
    expect(await bridge.builtInBrowser.describeOwnForward({ url: "http://127.0.0.1:54321/" }, REMOTE_PIN)).toBeNull();
  });
});

describe("preload built-in browser remote requests", () => {
  const REMOTE_PIN = {
    kind: "remote" as const,
    key: "remote:target-studio:project-a",
    targetId: "target-studio",
    runtimeName: "Mac Studio",
    projectId: "project-a",
    rootPath: "/remote/repo-a",
    displayName: "repo-a",
  };
  const REQUEST = {
    requestId: "bbr-1",
    url: "http://localhost:3000/app",
    laneId: "lane-1",
    chatSessionId: "chat-1",
    openPanel: true,
    requestedAt: "2026-09-08T00:00:00.000Z",
  };

  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  /** One batch containing the forwarded request, then nothing forever. */
  async function loadBridge(options: { binding?: unknown } = {}) {
    let served = false;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return { windowId: 1, project: null, binding: options.binding ?? null };
      }
      if (
        channel === IPC.remoteRuntimeStreamEvents
        || channel === IPC.localRuntimeStreamEvents
      ) {
        const events = served
          ? []
          : [{
            id: 1,
            timestamp: "2026-09-08T00:00:00.000Z",
            category: "runtime",
            payload: { type: BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT, event: REQUEST },
          }];
        served = true;
        return { events, nextCursor: 1, hasMore: false, eventEpoch: "epoch-a" };
      }
      return { ok: true };
    });
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    return { bridge: (globalThis as any).__adeBridge, invoke };
  }

  it("subscribes a remote pin to the pinned machine's stream and delivers the request", async () => {
    vi.useFakeTimers();
    const { bridge, invoke } = await loadBridge();
    const received: unknown[] = [];

    const unsubscribe = bridge.builtInBrowser.onRemoteRequest(
      (request: unknown) => received.push(request),
      REMOTE_PIN,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(invoke).toHaveBeenCalledWith(IPC.remoteRuntimeStreamEvents, expect.objectContaining({
      id: "target-studio",
      projectId: "project-a",
    }));
    expect(received).toEqual([REQUEST]);
    unsubscribe();
  });

  it("still subscribes when the pinned machine IS the window's active binding", async () => {
    // The regression: a remote project tab pins its own runtime, the shared
    // pump already polls it, and the pinned-pump helper answers null. Without a
    // fanout to fall back to, `ade browser open` over there reached nobody.
    vi.useFakeTimers();
    const { bridge } = await loadBridge({ binding: REMOTE_PIN });
    const received: unknown[] = [];

    // Adopt the window session binding the way the renderer does at startup.
    await bridge.app.getWindowSession();
    const unsubscribe = bridge.builtInBrowser.onRemoteRequest(
      (request: unknown) => received.push(request),
      REMOTE_PIN,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(received).toEqual([REQUEST]);
    unsubscribe();
  });

  it("never subscribes for a local pin", async () => {
    vi.useFakeTimers();
    const { bridge, invoke } = await loadBridge();
    const received: unknown[] = [];

    const unsubscribe = bridge.builtInBrowser.onRemoteRequest(
      (request: unknown) => received.push(request),
      { kind: "local", key: "local:/other", rootPath: "/other", displayName: "other" },
    );
    await vi.advanceTimersByTimeAsync(0);

    // A local runtime opens the browser through the desktop bridge socket
    // directly, so it never forwards — and must not open a stream to say so.
    expect(received).toEqual([]);
    expect(invoke).not.toHaveBeenCalledWith(IPC.localRuntimeStreamEvents, expect.anything());
    unsubscribe();
  });
});

describe("preload remote runtime event fanout table", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  /**
   * One representative payload per domain.
   *
   * Keyed by the fanout's own `eventType`, so a domain added to the table with
   * no sample here fails this suite rather than shipping unproven — which is
   * the point: the two hand-maintained lists this table replaced could drift
   * with nothing failing anywhere.
   */
  const SAMPLE_PAYLOADS: Record<string, Record<string, unknown>> = {
    agent_chat_event: {
      sessionId: "session-1",
      timestamp: "2026-09-08T00:00:00.000Z",
      event: { type: "assistant-delta" },
    },
    terminal_session_changed: {
      type: "terminal_session_changed",
      event: { sessionId: "session-1", reason: "created" },
    },
    opencodeOAuthStatus: {
      kind: "opencodeOAuthStatus",
      event: { providerId: "anthropic", state: "authorized" },
    },
    piAuthStatus: { kind: "piAuthStatus", event: { providerId: "pi", state: "authorized" } },
    cursorAuthStatus: {
      kind: "cursorAuthStatus",
      event: { providerId: "cursor", state: "authorized" },
    },
    pty_data: { type: "pty_data", event: { ptyId: "pty-1", data: "x" } },
    test_event: { type: "run", run: { id: "run-1", suiteId: "suite-1" } },
    "sync-status": { type: "sync-status", snapshot: { role: "host" } },
    usage: { type: "usage", snapshot: { windows: [] } },
    automations_event: { source: "automations", type: "runs-updated" },
  };

  it("delivers every listed domain to its own subscriber", async () => {
    vi.doMock("electron", () => ({
      contextBridge: { exposeInMainWorld: vi.fn() },
      ipcRenderer: { invoke: vi.fn(async () => undefined), on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    const { REMOTE_RUNTIME_FANOUTS } = await import("./preload");

    expect(REMOTE_RUNTIME_FANOUTS.length).toBeGreaterThan(0);
    const eventTypes = REMOTE_RUNTIME_FANOUTS.map((fanout) => fanout.eventType);
    // Two domains answering to one discriminator would deliver one event twice.
    expect(new Set(eventTypes).size).toBe(eventTypes.length);

    for (const entry of REMOTE_RUNTIME_FANOUTS) {
      // The table is type-erased so it can hold every domain's payload type;
      // a test that only pushes a value through does not need the real one.
      const fanout = entry as typeof entry & {
        subscribe: (cb: (payload: unknown) => void) => () => void;
      };
      const received: unknown[] = [];
      const unsubscribe = fanout.subscribe((payload) => received.push(payload));

      expect(fanout.hasSubscribers).toBe(true);
      const payload = SAMPLE_PAYLOADS[fanout.eventType]
        ?? { type: fanout.eventType, event: { wired: true } };
      expect(fanout.dispatch(payload)).toBe(true);
      expect(received).toHaveLength(1);

      unsubscribe();
      expect(fanout.hasSubscribers).toBe(false);
    }
  });
});

describe("preload native-menu command bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  async function loadBridge() {
    const on = vi.fn();
    const send = vi.fn();
    const removeListener = vi.fn();
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke: vi.fn(async () => undefined), on, send, removeListener },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    return { bridge: (globalThis as any).__adeBridge, on, send, removeListener };
  }

  it("listens on the unified channel only, and announces the subscriber to main", async () => {
    /*
      Two things at once, because they are the same fact.

      Main sends every menu command on one channel, so there is no second one to
      bridge — main and preload ship in the same bundle and cannot disagree. And
      main holds ⌘W back until it hears that a subscriber exists: a JS context
      is not a listener, and for the second between them ⌘W used to do nothing
      at all. Subscribing IS the announcement, so it cannot be forgotten.
    */
    const { bridge, on, send, removeListener } = await loadBridge();

    const unsubscribe = bridge.app.onMenuCommand(() => {});

    const channels = on.mock.calls.map(([channel]) => channel);
    expect(channels.filter((channel: string) => channel === IPC.appCommand)).toHaveLength(1);
    expect(channels).not.toContain("ade.app.menuCommand");
    expect(channels).not.toContain("ade.app.zoomCommand");
    expect(send).toHaveBeenCalledWith(IPC.appCommandsReady);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(IPC.appCommand, expect.any(Function));
  });

  it("delivers only the commands of the kind that was subscribed to", async () => {
    const { bridge, on } = await loadBridge();
    const menu: string[] = [];
    const zoom: string[] = [];
    bridge.app.onMenuCommand((command: string) => menu.push(command));
    bridge.zoom.onCommand((command: string) => zoom.push(command));

    const handlers = on.mock.calls
      .filter(([channel]) => channel === IPC.appCommand)
      .map(([, handler]) => handler as (event: unknown, payload: unknown) => void);
    for (const handler of handlers) {
      handler({}, { kind: "menu", command: "close-tab" });
      handler({}, { kind: "zoom", command: "in" });
    }

    expect(menu).toEqual(["close-tab"]);
    expect(zoom).toEqual(["in"]);
  });
});

describe("preload provider API credential bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  const summary = {
    provider: "anthropic",
    credentialId: "default",
    label: "Anthropic",
    envVar: "ANTHROPIC_API_KEY",
    source: "store",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    maskedTail: "••••3c1x",
  };

  function mockElectron(invoke: ReturnType<typeof vi.fn>) {
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
  }

  it("routes every call at local IPC, and never at a remote runtime", async () => {
    // The store desktop main writes is THIS machine's Electron safeStorage, so
    // a key filed through a remote runtime would land on a computer the harness
    // does not run on.
    const invoke = vi.fn(async (channel: string) => {
      if (channel === IPC.appGetWindowSession) {
        return {
          windowId: 1,
          project: { rootPath: "/repo", displayName: "Project" },
          binding: { kind: "remote", key: "remote:host/repo", rootPath: "/repo", displayName: "Project" },
        };
      }
      if (channel === IPC.apiCredentialsList) return [summary];
      if (channel === IPC.apiCredentialsGet) return summary;
      if (channel === IPC.apiCredentialsStore) return summary;
      if (channel === IPC.apiCredentialsRemove) return undefined;
      throw new Error(`unexpected IPC: ${channel}`);
    });
    mockElectron(invoke);
    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    await expect(bridge.apiCredentials.list()).resolves.toEqual([summary]);
    await expect(bridge.apiCredentials.get({ provider: "anthropic" })).resolves.toEqual(summary);
    await expect(
      bridge.apiCredentials.store({ provider: "anthropic", label: "Anthropic", key: "sk-1" }),
    ).resolves.toEqual(summary);
    await expect(
      bridge.apiCredentials.remove({ provider: "anthropic", credentialId: "default" }),
    ).resolves.toBeUndefined();

    expect(invoke).toHaveBeenCalledWith(IPC.apiCredentialsList, {});
    expect(invoke).toHaveBeenCalledWith(IPC.apiCredentialsGet, { provider: "anthropic" });
    expect(invoke).toHaveBeenCalledWith(IPC.apiCredentialsStore, {
      provider: "anthropic",
      label: "Anthropic",
      key: "sk-1",
    });
    expect(invoke).toHaveBeenCalledWith(IPC.apiCredentialsRemove, {
      provider: "anthropic",
      credentialId: "default",
    });
    expect(invoke).not.toHaveBeenCalledWith(IPC.remoteRuntimeCallAction, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.localRuntimeCallAction, expect.anything());
  });
});

describe("preload proof media server base", () => {
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as any).__adeBridge;
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("electron");
    delete (globalThis as any).__adeBridge;
  });

  it("asks main once per launch, but asks again after main had none", async () => {
    const answers: Array<string | null> = [null, "http://127.0.0.1:5000/tok"];
    const invoke = vi.fn(async (channel: string) =>
      channel === IPC.computerUseMediaBaseUrl ? answers.shift() : undefined);
    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: vi.fn((_name: string, value: unknown) => {
          (globalThis as any).__adeBridge = value;
        }),
      },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
      webFrame: {
        getZoomLevel: vi.fn(() => 0),
        setZoomLevel: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
      },
    }));
    await import("./preload");
    const bridge = (globalThis as any).__adeBridge;

    expect(await bridge.computerUse.mediaBaseUrl()).toBeNull();
    expect(await bridge.computerUse.mediaBaseUrl()).toBe("http://127.0.0.1:5000/tok");
    expect(await bridge.computerUse.mediaBaseUrl()).toBe("http://127.0.0.1:5000/tok");
    const asks = invoke.mock.calls.filter(([channel]) => channel === IPC.computerUseMediaBaseUrl);
    expect(asks).toHaveLength(2);
  });
});
