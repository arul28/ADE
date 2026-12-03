import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventBuffer, type BufferedEvent } from "./eventBuffer";
import {
  PROVIDER_STATUS_CACHE_TTL_MS,
  createMultiProjectRpcRequestHandler,
  createPersonalChatScope,
  createProviderStatusService,
  decorateProjectListWithIcons,
  readMachineActivePrWatches,
  readMachineNextScheduledWakeAt,
  readMachineRuntimeActivitySummary,
  readMachineUpdateImpact,
  rearmMachineTimersAfterWake,
} from "./multiProjectRpcServer";
import * as gitModule from "../../desktop/src/main/services/git/git";
import { ProjectRegistry } from "./services/projects/projectRegistry";
import { ProjectScopeRegistry } from "./services/projects/projectScope";
import { openSearchIndexDb } from "../../desktop/src/main/services/search/searchIndexDb";
import { resolveAdeLayout } from "../../desktop/src/shared/adeLayout";
import { buildProjectlessSyncSnapshot } from "./services/sync/projectlessSyncSnapshot";
import {
  createProjectlessSyncControls,
  resetBrainMachineSyncStoresForTests,
  resolveBrainMachineSyncStores,
} from "./services/sync/brainMachineSyncStores";
import { createSyncCloudRelayStore } from "./services/sync/syncCloudRelayStore";
import { createSyncPinStore } from "./services/sync/syncPinStore";
const CLOUD_PROVIDER_VAULT_ITEM = "agent37";
import { SyncHostSingletonConflictError } from "./services/sync/syncHostSingleton";
import {
  createSyncAccountDirectoryHealth,
  type SyncRoleSnapshot,
} from "../../desktop/src/shared/types";
import { RUNTIME_COMPAT_LEVEL } from "../../desktop/src/shared/adeRuntimeProtocol";
import { PersonalChatScope } from "./services/personalChats/personalChatScope";
import type { ProviderStatusReport } from "../../desktop/src/main/services/ai/providerStatusProbe";
import { JsonRpcErrorCode } from "./jsonrpc";
import { MACHINE_SCOPE_PROJECT_ID } from "../../desktop/src/shared/machineScope";
import { BOTS_SCOPE_PROJECT_ID } from "./services/bots/botsScopeRouting";
import { AGENT_REMOTE_CLIENT_NAME, CTO_REMOTE_CLIENT_NAME } from "../../desktop/src/shared/runtimeClientNames";
import { buildMachineAccountDomainServices } from "../../desktop/src/main/services/adeActions/registry";

const originalAdeHome = process.env.ADE_HOME;
let isolatedAdeHome = "";

beforeEach(() => {
  isolatedAdeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-multi-project-runtime-"));
  process.env.ADE_HOME = isolatedAdeHome;
  // No test here may ask this computer's `gh` (or its hosts file) for a token:
  // that read can take seconds and time a test out.
  vi.stubEnv("ADE_DISABLE_GH_AUTH_FALLBACK", "1");
});

afterEach(() => {
  // Spies and env go back here, not in a test's `finally`: a test that timed
  // out runs its `finally` late, inside the next test, and would undo that
  // test's mock and env.
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (originalAdeHome === undefined) delete process.env.ADE_HOME;
  else process.env.ADE_HOME = originalAdeHome;
  fs.rmSync(isolatedAdeHome, { recursive: true, force: true });
});

function createRegistry() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-multi-project-rpc-"));
  const rawProjectRoot = path.join(root, "project");
  fs.mkdirSync(rawProjectRoot, { recursive: true });
  const projectRoot = fs.realpathSync.native(rawProjectRoot);
  const expectedProjectRoot = projectRoot;
  const registry = new ProjectRegistry({
    adeDir: path.join(root, "home"),
    projectsPath: path.join(root, "home", "projects.json"),
    secretsDir: path.join(root, "home", "secrets"),
    sockDir: path.join(root, "home", "sock"),
    socketPath: path.join(root, "home", "sock", "ade.sock"),
    desktopBridgeSocketPath: path.join(root, "home", "sock", "desktop-bridge.sock"),
    binDir: path.join(root, "home", "bin"),
    runtimeDir: path.join(root, "home", "runtime"),
  });
  return { root, projectRoot, expectedProjectRoot, registry };
}

function makeAccountAuthServiceMock() {
  return {
    startLogin: vi.fn(async () => ({
      sessionId: "test-session",
      authorizeUrl: "https://accounts.example/authorize",
      expiresAt: "2026-05-10T00:05:00.000Z",
    })),
    pollLogin: vi.fn(async () => ({
      status: "pending" as const,
      message: null,
      authStatus: {
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
      },
    })),
    startDeviceLogin: vi.fn(async () => ({
      sessionId: "device-session",
      userCode: "ABCD-EFGH",
      verificationUri: "https://accounts.example/device",
      verificationUriComplete: "https://accounts.example/device?user_code=ABCD-EFGH",
      expiresAt: "2026-05-10T00:10:00.000Z",
      intervalSec: 5,
    })),
    pollDeviceLogin: vi.fn(async () => ({
      status: "pending" as const,
      message: null,
      intervalSec: 5,
      authStatus: {
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
      },
    })),
    getStatus: vi.fn(() => ({
      signedIn: false,
      userId: null,
      email: null,
      name: null,
      expiresAt: null,
    })),
    getSessionReadState: vi.fn(() => "missing" as const),
    getSessionReadFailureReason: vi.fn(() => null),
    getAccessToken: vi.fn(async () => "test-access-token"),
    createToken: vi.fn(async () => ({
      token: "test-refresh-token",
      source: "refresh_token" as const,
      guidance: "Set ADE_ACCOUNT_TOKEN.",
    })),
    cancelLogin: vi.fn(),
    signOut: vi.fn(() => ({
      signedIn: false,
      userId: null,
      email: null,
      name: null,
      expiresAt: null,
    })),
    onSignedIn: vi.fn(() => () => {}),
    consumePairingGrant: vi.fn(() => null),
    dispose: vi.fn(),
  };
}

function restoreEnvVar(key: string, previous: string | undefined) {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

function makeRuntime(label: string) {
  return {
    operationService: {
      start: vi.fn(() => ({ operationId: `${label}-operation`, startedAt: "2026-05-10T00:00:00.000Z" })),
      finish: vi.fn(),
    },
    laneService: {
      list: vi.fn(async () => [{ id: `${label}-lane`, name: label }]),
    },
    sessionService: {
      get: vi.fn(() => null),
    },
    syncService: {
      getStatus: vi.fn(async () => ({ role: "brain", label })),
      disconnectFromBrain: vi.fn(async () => ({ disconnected: true })),
      listDevices: vi.fn(async () => [{ deviceId: `${label}-device` }]),
    },
    eventBuffer: createEventBuffer(),
    dispose: vi.fn(),
  };
}

describe("multi-project RPC server", () => {
  it("refuses an unscoped disconnect, even with a failing project, and disconnects nothing", async () => {
    const { root, registry, projectRoot } = createRegistry();
    const projectA = registry.add(projectRoot);
    const projectBRoot = path.join(root, "project-b");
    fs.mkdirSync(projectBRoot, { recursive: true });
    const projectB = registry.add(projectBRoot);
    const runtimeA = makeRuntime("most-recently-opened-a");
    const runtimeB = makeRuntime("failing-b");
    const scopeA = { registryProjectId: projectA.projectId, record: projectA, runtime: runtimeA, dispose: vi.fn() };
    const scopeB = { registryProjectId: projectB.projectId, record: projectB, runtime: runtimeB, dispose: vi.fn() };
    const scopeRegistry = {
      getActiveSyncHostProjectId: vi.fn(() => projectA.projectId),
      getMostRecentFailingSyncHostProjectId: vi.fn(() => projectB.projectId),
      getIfReady: vi.fn((id: string) => id === projectA.projectId ? scopeA : scopeB),
      resolveActiveSyncHost: vi.fn(async () => {
        throw new Error("Sync host activation timed out");
      }),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    await expect(handler({ jsonrpc: "2.0", id: 3, method: "sync.disconnectFromBrain", params: {} }))
      .rejects.toThrow("sync.disconnectFromBrain needs a projectId");
    expect(runtimeA.syncService.disconnectFromBrain).not.toHaveBeenCalled();
    expect(runtimeB.syncService.disconnectFromBrain).not.toHaveBeenCalled();
    expect(scopeRegistry.resolveActiveSyncHost).not.toHaveBeenCalled();
    handler.dispose();
  });

  it.each<[string, (project: { projectId: string; rootPath: string }) => Record<string, string>]>([
    ["by projectId", ({ projectId }) => ({ projectId })],
    ["by projectRoot, as the CLI sends it", ({ rootPath }) => ({ projectRoot: rootPath })],
  ])("disconnects the project a disconnect names %s, and only that one", async (_how, named) => {
    const { root, registry, projectRoot } = createRegistry();
    const projectA = registry.add(projectRoot);
    const projectBRoot = path.join(root, "project-b");
    fs.mkdirSync(projectBRoot, { recursive: true });
    const projectB = registry.add(projectBRoot);
    const runtimeA = makeRuntime("active-a");
    const runtimeB = makeRuntime("named-b");
    const scopes = new Map([
      [projectA.projectId, { registryProjectId: projectA.projectId, record: projectA, runtime: runtimeA, dispose: vi.fn() }],
      [projectB.projectId, { registryProjectId: projectB.projectId, record: projectB, runtime: runtimeB, dispose: vi.fn() }],
    ]);
    const scopeRegistry = {
      getActiveSyncHostProjectId: vi.fn(() => projectA.projectId),
      getMostRecentFailingSyncHostProjectId: vi.fn(() => null),
      getIfReady: vi.fn((id: string) => scopes.get(id) ?? null),
      resolveActiveSyncHost: vi.fn(async () => scopes.get(projectA.projectId)),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry, scopeRegistry });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    await expect(handler({ jsonrpc: "2.0", id: 2, method: "sync.disconnectFromBrain", params: named(projectB) }))
      .resolves.toEqual({ disconnected: true });
    expect(runtimeA.syncService.disconnectFromBrain).not.toHaveBeenCalled();
    expect(runtimeB.syncService.disconnectFromBrain).toHaveBeenCalledOnce();
    handler.dispose();
  });

  it.each<[string, string, (projectId: string) => Record<string, string>]>([
    ["projects.list", "projects.list", () => ({})],
    ["projects.touch", "projects.touch", (projectId) => ({ projectId })],
  ])("answers %s without another account's project link when no account is signed in here", async (_label, method, paramsFor) => {
    const { registry, projectRoot } = createRegistry();
    const project = registry.add(projectRoot);
    registry.setAccountLinks([{
      projectId: project.projectId,
      githubRepoId: null,
      accountProjectId: "ap_0123456789abcdef0123456789abcdef",
      accountProjectUserId: "account-a",
    }]);
    const scopeRegistry = {
      getActiveSyncHostProjectId: vi.fn(() => null),
      getMostRecentFailingSyncHostProjectId: vi.fn(() => null),
      getIfReady: vi.fn(() => null),
      resolveActiveSyncHost: vi.fn(async () => null),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry, scopeRegistry });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const answer = await handler({ jsonrpc: "2.0", id: 2, method, params: paramsFor(project.projectId) });
    const text = JSON.stringify(answer);

    expect(text).toContain(project.projectId);
    expect(text).not.toContain("ap_0123456789abcdef0123456789abcdef");
    expect(text).not.toContain("account-a");
    handler.dispose();
  });

  it("answers sync status from the ready active host without activating a host", async () => {
    const { registry, projectRoot } = createRegistry();
    const record = registry.add(projectRoot);
    const runtime = makeRuntime("healthy-active");
    const readyScope = { registryProjectId: record.projectId, record, runtime, dispose: vi.fn() };
    const scopeRegistry = {
      getActiveSyncHostProjectId: vi.fn(() => record.projectId),
      getMostRecentFailingSyncHostProjectId: vi.fn(() => null),
      getIfReady: vi.fn((id: string) => id === record.projectId ? readyScope : null),
      resolveActiveSyncHost: vi.fn(async () => readyScope),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry, scopeRegistry });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });
    await expect(handler({ jsonrpc: "2.0", id: 2, method: "sync.getStatus", params: {} }))
      .resolves.toEqual({ role: "brain", label: "healthy-active" });
    expect(scopeRegistry.resolveActiveSyncHost).not.toHaveBeenCalled();
    handler.dispose();
  });

  it("serves account Attention from the machine scope without a project id", async () => {
    const runtime = makeRuntime("attention") as ReturnType<typeof makeRuntime> & {
      pushPublisherService: Record<string, ReturnType<typeof vi.fn>>;
    };
    runtime.pushPublisherService = {
      getAttentionSnapshot: vi.fn(async () => ({
        contractVersion: 1,
        streamId: "account-stream",
        revision: 8,
        generatedAt: "2026-07-28T12:00:00.000Z",
        items: [],
        tombstones: [],
      })),
      getMachineAttentionSnapshot: vi.fn(async () => ({
        contractVersion: 1,
        scope: "machine",
        streamId: "machine:local",
        revision: 3,
        generatedAt: "2026-07-28T12:00:00.000Z",
        items: [],
        tombstones: [],
      })),
      acknowledgeAttention: vi.fn(async () => undefined),
      acknowledgeMachineAttention: vi.fn(async () => undefined),
      reportAttentionPresence: vi.fn(async () => undefined),
      getAttentionPreferences: vi.fn(async () => ({ account: { hideDetails: true } })),
      putAttentionPreferences: vi.fn(async () => undefined),
    };
    const scopeRegistry = {
      resolveActiveSyncHost: vi.fn(async () => ({ runtime })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const accountAuthService = makeAccountAuthServiceMock();
    (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
      signedIn: true,
      userId: "account-a",
      email: null,
      name: null,
      expiresAt: null,
    });
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        scopeRegistry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "attention.call",
        params: {
          action: "getSnapshot",
          args: { since: 7, streamId: "account-stream" },
        },
      });
      expect(result).toMatchObject({
        streamId: "account-stream",
        revision: 8,
      });
      expect(runtime.pushPublisherService.getAttentionSnapshot)
        .toHaveBeenCalledWith(7, "account-stream");
      const machineResult = await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "attention.call",
        params: {
          action: "getMachineSnapshot",
          args: {},
        },
      });
      expect(machineResult).toMatchObject({
        scope: "machine",
        streamId: "machine:local",
      });
      await handler({
        jsonrpc: "2.0",
        id: 4,
        method: "attention.call",
        params: {
          action: "acknowledge",
          args: {
            scope: "machine",
            itemIds: ["machine-item"],
            sourceRevisions: { "machine-item": 3 },
            expectedAccountOwnerId: "account-a",
            seenAt: "2026-07-28T12:01:00.000Z",
          },
        },
      });
      expect(runtime.pushPublisherService.acknowledgeMachineAttention)
        .toHaveBeenCalledWith({
          itemIds: ["machine-item"],
          sourceRevisions: { "machine-item": 3 },
          expectedAccountOwnerId: "account-a",
          seenAt: "2026-07-28T12:01:00.000Z",
        });
      expect(runtime.pushPublisherService.acknowledgeAttention).not.toHaveBeenCalled();
      await handler({
        jsonrpc: "2.0",
        id: 5,
        method: "attention.call",
        params: {
          action: "getPreferences",
          args: { accountOwnerId: "account-a" },
        },
      });
      await handler({
        jsonrpc: "2.0",
        id: 6,
        method: "attention.call",
        params: {
          action: "putPreferences",
          args: {
            accountOwnerId: "account-a",
            preferences: { account: { hideDetails: true } },
          },
        },
      });
      expect(runtime.pushPublisherService.getAttentionPreferences)
        .toHaveBeenCalledWith("account-a");
      expect(runtime.pushPublisherService.putAttentionPreferences)
        .toHaveBeenCalledWith(
          "account-a",
          { account: { hideDetails: true } },
        );
      (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
        signedIn: true,
        userId: "account-b",
        email: null,
        name: null,
        expiresAt: null,
      });
      await expect(handler({
        jsonrpc: "2.0",
        id: 7,
        method: "attention.call",
        params: {
          action: "putPreferences",
          args: {
            accountOwnerId: "account-a",
            preferences: { account: { hideDetails: false } },
          },
        },
      })).rejects.toThrow(/account changed/i);

      (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
      });
      await expect(handler({
        jsonrpc: "2.0",
        id: 8,
        method: "attention.call",
        params: {
          action: "getMachineSnapshot",
          args: {},
        },
      })).resolves.toMatchObject({
        scope: "machine",
        streamId: "machine:local",
      });
      await handler({
        jsonrpc: "2.0",
        id: 9,
        method: "attention.call",
        params: {
          action: "acknowledge",
          args: {
            scope: "machine",
            itemIds: ["machine-item"],
            sourceRevisions: { "machine-item": 3 },
            expectedAccountOwnerId: null,
            dismissedAt: "2026-07-28T12:02:00.000Z",
          },
        },
      });
      expect(runtime.pushPublisherService.acknowledgeMachineAttention)
        .toHaveBeenLastCalledWith({
          itemIds: ["machine-item"],
          sourceRevisions: { "machine-item": 3 },
          expectedAccountOwnerId: null,
          dismissedAt: "2026-07-28T12:02:00.000Z",
        });
      handler.dispose();

      const agentHandler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        scopeRegistry,
        accountAuthService,
      });
      await agentHandler({
        jsonrpc: "2.0",
        id: 3,
        method: "ade/initialize",
        params: { identity: { role: "agent" } },
      });
      await expect(agentHandler({
        jsonrpc: "2.0",
        id: 4,
        method: "attention.call",
        params: { action: "getSnapshot", args: {} },
      })).rejects.toThrow(/requires the cto role/i);
      agentHandler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousRole);
    }
  });

  /**
   * `ade notify` runs machine-wide: an agent may send, it never needs the
   * caller's folder to be a project, and it works with sync off. A chat or PR
   * link names the caller's project only when that folder is a registered one.
   */
  it("sends ade notify for an agent from any folder, naming only a registered project", async () => {
    const sendCustomNotification = vi.fn(async () => ({
      devices: 1, delivered: 1, skipped: 0, failed: 0, remaining: 59,
    }));
    const accountAuthService = makeAccountAuthServiceMock();
    (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
      signedIn: true, userId: "account-a", email: null, name: null, expiresAt: null,
    });
    const runtime = {
      projectRoot: "/repo/ade",
      accountAuthService,
      productAnalyticsService: null,
      pushPublisherService: { sendCustomNotification },
    };
    const scopeRegistry = {
      // Sync is off: there is no sync host to borrow.
      resolveActiveSyncHost: vi.fn(async () => null),
      get: vi.fn(async () => ({ runtime })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const record = { projectId: "p1", rootPath: "/repo/ade" };
    const projectRegistry = {
      list: () => [record],
      findByRootPath: (root: string) => (root === record.rootPath ? record : null),
      add: vi.fn(),
    };
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        scopeRegistry,
        accountAuthService,
        projectRegistry: projectRegistry as never,
      });
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity: { role: "agent" } } });

      const fromProject = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "notify.send",
        params: { args: { title: "Deploy finished", open: "ade://session/abc" }, projectRoot: "/repo/ade" },
      });
      expect(fromProject).toMatchObject({ sent: true, delivered: 1, remaining: 59 });
      expect(sendCustomNotification).toHaveBeenLastCalledWith(expect.objectContaining({
        title: "Deploy finished",
        deepLink: "daex://session/abc",
        projectId: expect.stringMatching(/^project_/),
      }));

      await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "notify.send",
        params: { args: { title: "From home", open: "ade://session/abc" }, projectRoot: "/Users/me" },
      });
      expect(sendCustomNotification).toHaveBeenLastCalledWith(expect.objectContaining({
        title: "From home",
        projectId: null,
      }));
      // Neither call registered a folder as a project.
      expect(projectRegistry.add).not.toHaveBeenCalled();

      await expect(handler({
        jsonrpc: "2.0",
        id: 4,
        method: "notify.send",
        params: { args: { title: "" } },
      })).rejects.toThrow(/needs a title/);
      handler.dispose();

      const external = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        scopeRegistry,
        accountAuthService,
        projectRegistry: projectRegistry as never,
      });
      await external({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity: { role: "external" } } });
      await expect(external({
        jsonrpc: "2.0",
        id: 2,
        method: "notify.send",
        params: { args: { title: "Hi" } },
      })).rejects.toThrow(/requires the agent role/);
      expect(sendCustomNotification).toHaveBeenCalledTimes(2);
      external.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousRole);
    }
  });

  /**
   * Keep-awake is this machine's power policy: Settings reaches it with no
   * project registered, an agent cannot change it, and a brain that does not
   * own it says "not found" so the desktop uses its own service instead.
   */
  it("serves keep-awake machine-wide, for the cto role only", async () => {
    const snapshot = { preferences: { level: "while-away" } };
    const keepAwakeService = {
      getSnapshot: vi.fn(async () => snapshot),
      setLevel: vi.fn(async () => snapshot),
      migrateLegacyPreference: vi.fn(async () => ({ snapshot, handled: true })),
      fixSystemSleep: vi.fn(async () => ({ ok: true })),
    };
    const projectRegistry = { list: () => [], findByRootPath: () => null, add: vi.fn() };
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const connect = async (role: string, service: typeof keepAwakeService | null) => {
        const handler = createMultiProjectRpcRequestHandler({
          serverVersion: "test",
          projectRegistry: projectRegistry as never,
          keepAwakeService: service as never,
        });
        await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity: { role } } });
        return handler;
      };
      const desktop = await connect("cto", keepAwakeService);
      await expect(desktop({ jsonrpc: "2.0", id: 2, method: "keepAwake.call", params: { action: "getSnapshot" } }))
        .resolves.toBe(snapshot);
      await desktop({ jsonrpc: "2.0", id: 3, method: "keepAwake.call", params: { action: "setLevel", args: { level: "while-away" } } });
      expect(keepAwakeService.setLevel).toHaveBeenCalledWith("while-away");
      await expect(desktop({ jsonrpc: "2.0", id: 4, method: "keepAwake.call", params: { action: "dispose" } }))
        .rejects.toThrow(/Unknown keep-awake action/);
      expect(projectRegistry.add).not.toHaveBeenCalled();
      desktop.dispose();

      const agent = await connect("agent", keepAwakeService);
      await expect(agent({ jsonrpc: "2.0", id: 2, method: "keepAwake.call", params: { action: "setLevel", args: { level: "never" } } }))
        .rejects.toThrow(/require the cto role/);
      expect(keepAwakeService.setLevel).toHaveBeenCalledTimes(1);
      agent.dispose();

      const unmanaged = await connect("cto", null);
      await expect(unmanaged({ jsonrpc: "2.0", id: 2, method: "keepAwake.call", params: { action: "getSnapshot" } }))
        .rejects.toThrow(/^action_not_callable: This runtime does not manage keep-awake/);
      unmanaged.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousRole);
    }
  });

  describe("ADE Cloud and the account vault with no project", () => {
    const desktop = { clientInfo: { name: "ade-desktop-local", version: "t" }, identity: { role: "cto" } };
    const terminal = { clientInfo: { name: "ade-cli:42", version: "t" }, identity: { role: "cto" } };
    const agent = { clientInfo: { name: "ade-cli:42", version: "t" }, identity: { role: "agent", chatSessionId: "chat-1" } };
    const remoteDesktop = { clientInfo: { name: "ade-desktop-remote", version: "t" }, identity: { role: "cto" } };

    /** One connection to a brain whose machine domains are `domains`; nothing is registered as a project. */
    const connect = async (
      init: Record<string, unknown>,
      domains: Record<string, Record<string, unknown> | null>,
      peerDeviceId: string | null = null,
    ) => {
      const projectRegistry = { list: () => [], findByRootPath: () => null, add: vi.fn() };
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: projectRegistry as never,
        peerDeviceId,
        machineAccountDomains: async () => domains,
      });
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { protocolVersion: "2025-06-18", ...init } });
      return { handler, projectRegistry };
    };

    let previousRole: string | undefined;
    beforeEach(() => {
      previousRole = process.env.ADE_DEFAULT_ROLE;
      process.env.ADE_DEFAULT_ROLE = "cto";
    });
    afterEach(() => restoreEnvVar("ADE_DEFAULT_ROLE", previousRole));

    it.each([
      ["the desktop lists machines", desktop, null, "cloud.call", "list", null],
      ["the desktop saves a cloud sign-in", desktop, null, "cloud.call", "cloud_sign_in_save_key", null],
      ["a terminal lists machines", terminal, null, "cloud.call", "list", null],
      ["an agent lists machines", agent, null, "cloud.call", "list", null],
      ["an account off the list lists machines", desktop, null, "cloud.call", "list", /unavailable in this runtime/],
      ["a costly verb stays with a project", desktop, null, "cloud.call", "create", /runs in a project/],
      ["a terminal saves a cloud sign-in", terminal, null, "cloud.call", "cloud_sign_in_save_key", /limited to the DAEX desktop app on this computer/],
      ["an agent saves a cloud sign-in", agent, null, "cloud.call", "cloud_sign_in_save_key", /Only the user can change this setting .*ade:\/\/settings\//],
      ["a terminal reads the vault", terminal, null, "accountVault.call", "get", /only for the DAEX desktop app on this computer/],
      ["an agent reads the vault", agent, null, "accountVault.call", "get", /requires elevated role/],
      ["another machine's desktop reads the vault", remoteDesktop, null, "accountVault.call", "get", /only for the DAEX desktop app on this computer/],
      ["a paired device lists machines", desktop, "peer-device-1", "cloud.call", "list", /only this computer's own connections/],
      ["a paired device reads the vault", desktop, "peer-device-1", "accountVault.call", "get", /only this computer's own connections/],
      // Settings › MCP servers in a window with no project on this computer.
      ["the desktop reads an account setting", desktop, null, "accountSettings.call", "get", null],
      ["a paired device reads an account setting", desktop, "peer-device-1", "accountSettings.call", "get", /only this computer's own connections/],
      // DAEX Scouts from any folder (`daex scouts …`, and DAEX MCP through it):
      // anyone lists, the person's own terminal edits, only the desktop deletes.
      ["a terminal lists scouts", terminal, null, "botsRegistry.call", "list", null],
      ["an agent lists scouts", agent, null, "botsRegistry.call", "list", null],
      ["a terminal renames a scout", terminal, null, "botsRegistry.call", "registryWrite", null],
      ["an agent renames a scout", agent, null, "botsRegistry.call", "registryWrite", /requires elevated role/],
      ["the desktop deletes a scout", desktop, null, "botsRegistry.call", "deleteBot", null],
      ["a terminal deletes a scout", terminal, null, "botsRegistry.call", "deleteBot", /limited to the DAEX desktop app on this computer/],
      ["an agent deletes a scout", agent, null, "botsRegistry.call", "deleteBot", /limited to the DAEX desktop app on this computer/],
      ["another machine's desktop deletes a scout", remoteDesktop, null, "botsRegistry.call", "deleteBot", /limited to the DAEX desktop app on this computer/],
    ] as const)("%s", async (_label, init, peerDeviceId, method, action, refused) => {
      const service = {
        list: vi.fn(async () => ["box"]),
        create: vi.fn(async () => ({ id: "made" })),
        cloud_sign_in_save_key: vi.fn(async () => ({ saved: true })),
        get: vi.fn(() => "the-key"),
        access: vi.fn(async () => ({ enabled: !_label.includes("off the list") })),
        registryWrite: vi.fn(async () => true),
        deleteBot: vi.fn(async () => true),
      };
      const { handler, projectRegistry } = await connect(init, { cloud: service, account_vault: service, account_settings: service, bots: service }, peerDeviceId);
      const call = handler({ jsonrpc: "2.0", id: 2, method, params: { action, argsList: ["all", "integration", CLOUD_PROVIDER_VAULT_ITEM] } });
      if (refused) {
        await expect(call).rejects.toThrow(refused);
        expect(service[action]).not.toHaveBeenCalled();
      } else {
        const domain = { "cloud.call": "cloud", "accountVault.call": "account_vault", "accountSettings.call": "account_settings", "botsRegistry.call": "bots" }[method];
        await expect(call).resolves.toMatchObject({ domain, action });
        expect(service[action]).toHaveBeenCalledTimes(1);
      }
      // No call through these methods turns the caller's folder into a project.
      expect(projectRegistry.add).not.toHaveBeenCalled();
      handler.dispose();
    });

    it.each([
      // The server holds the provider's key now: no brain reaches that item any more.
      ["the old provider credential", "get", ["all", "integration", CLOUD_PROVIDER_VAULT_ITEM], /reaches only the DAEX Cloud items/],
      ["the agent limits", "set", ["all", "integration", "cloud-budget", "{\"capUsd\":5}"], null],
      ["a saved cloud sign-in", "get", ["all", "integration", "cloud-claude-token"], null],
      ["a write to a cloud sign-in", "set", ["all", "integration", "cloud-claude-token", "stolen"], /reaches only the DAEX Cloud items/],
      ["another integration's secret", "get", ["all", "integration", "github"], /reaches only the DAEX Cloud items/],
      ["the credential in a project's scope", "get", ["project:abc", "integration", CLOUD_PROVIDER_VAULT_ITEM], /reaches only the DAEX Cloud items/],
      ["the credential under another kind", "remove", ["all", "secret", CLOUD_PROVIDER_VAULT_ITEM], /reaches only the DAEX Cloud items/],
      ["every row", "list", [], /Choose the account scope/],
    ] as const)("the vault with no project opens only ADE Cloud's items: %s", async (_label, action, argsList, refused) => {
      const rows = new Map<string, string>([
        [`all|integration|${CLOUD_PROVIDER_VAULT_ITEM}`, "the-key"],
        ["all|integration|cloud-claude-token", "claude-token"],
        ["all|integration|github", "github-token"],
        [`project:abc|integration|${CLOUD_PROVIDER_VAULT_ITEM}`, "project-key"],
        [`all|secret|${CLOUD_PROVIDER_VAULT_ITEM}`, "other-kind"],
      ]);
      const store = {
        get: vi.fn((scope: string, kind: string, key: string) => rows.get(`${scope}|${kind}|${key}`) ?? null),
        trySet: vi.fn((scope: string, kind: string, key: string, value: string) => {
          rows.set(`${scope}|${kind}|${key}`, value);
          return "queued" as const;
        }),
        tryRemove: vi.fn((scope: string, kind: string, key: string) => (rows.delete(`${scope}|${kind}|${key}`) ? "queued" as const : "refused" as const)),
        list: vi.fn(() => []),
        sync: vi.fn(),
        pendingKeys: vi.fn(() => []),
      };
      const before = new Map(rows);
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const domains = buildMachineAccountDomainServices({ logger: logger as never, accountVaultStore: store as never });
      const { handler } = await connect(desktop, domains);
      const call = handler({ jsonrpc: "2.0", id: 2, method: "accountVault.call", params: { action, argsList } });
      if (refused) {
        await expect(call).rejects.toThrow(refused);
        expect(store.get).not.toHaveBeenCalled();
        expect(rows).toEqual(before);
      } else {
        const answer = await call as { result: unknown };
        expect(action === "get" ? store.get : store.trySet).toHaveBeenCalledTimes(1);
        expect(answer.result).toBe(action === "get" ? before.get(argsList.slice(0, 3).join("|")) : true);
        if (action === "set") expect(rows.get("all|integration|cloud-budget")).toBe("{\"capUsd\":5}");
      }
      handler.dispose();
    });
  });

  it("prewarms the production shared personal-chat scope only at creation", () => {
    const warmExisting = vi.spyOn(PersonalChatScope.prototype, "warmExisting")
      .mockResolvedValue();
    try {
      const personalChatScope = createPersonalChatScope();
      const firstHandler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        personalChatScope,
      });
      const secondHandler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        personalChatScope,
      });

      expect(warmExisting).toHaveBeenCalledTimes(1);

      firstHandler.dispose();
      secondHandler.dispose();
      expect(warmExisting).toHaveBeenCalledTimes(1);
    } finally {
      warmExisting.mockRestore();
    }
  });

  it("names what an update would stop across booted projects and personal chats, without booting any", async () => {
    const getIfBooted = vi.fn((projectId: string) =>
      projectId === "project-open"
        ? Promise.resolve({
            runtime: {
              agentChatService: {
                listInterruptedChats: async () => ({ chats: [{ sessionId: "chat-1", title: "Fix login" }] }),
              },
              ptyService: {
                list: () => [
                  { toolType: "claude", runtimeState: "running" },
                  { toolType: "codex", runtimeState: "idle" },
                  { toolType: "shell", runtimeState: "idle" },
                  { toolType: "claude-chat", runtimeState: "running" },
                ],
              },
            },
          })
        : null);
    const impact = await readMachineUpdateImpact({
      projectRegistry: {
        list: () => [
          { projectId: "project-open", displayName: "ADE", rootPath: "/code/ADE" },
          { projectId: "project-closed", displayName: "Site", rootPath: "/code/site" },
        ],
      } as never,
      scopeRegistry: { getIfBooted } as never,
      personalChatScope: {
        updateImpact: async () => ({
          chats: [{ sessionId: "chat-2", title: "Trip notes", projectName: "Personal chats", projectRoot: null, resumable: false }],
          cliSessions: 0,
          terminals: 1,
        }),
      },
    });

    expect(impact.chats).toEqual([
      { sessionId: "chat-1", title: "Fix login", projectName: "ADE", projectRoot: "/code/ADE" },
      { sessionId: "chat-2", title: "Trip notes", projectName: "Personal chats", projectRoot: null, resumable: false },
    ]);
    // A quiet CLI session or shell still closes on restart, so it counts; the
    // chat's own row is already named above and is not counted again.
    expect(impact.cliSessions).toBe(2);
    expect(impact.terminals).toBe(2);
    expect(getIfBooted).toHaveBeenCalledWith("project-closed");
  });

  it("summarizes booted project and personal-chat work independently of client sockets", async () => {
    const summary = await readMachineRuntimeActivitySummary({
      projectRegistry: {
        list: () => [{ projectId: "project-1" }],
      } as never,
      scopeRegistry: {
        getIfBooted: () => Promise.resolve({
          runtime: {
            agentChatService: { hasActiveWorkloads: () => true },
            ptyService: {
              list: () => [
                { runtimeState: "running" },
                { runtimeState: "exited" },
              ],
            },
          },
        }),
      } as never,
      personalChatScope: {
        activitySummary: async () => ({
          activeAgentTurns: 0,
          activeWorkSessions: 1,
        }),
      },
    });

    expect(summary).toEqual({
      idle: false,
      activeAgentTurns: 1,
      activeWorkSessions: 2,
    });
  });

  it("sends a cloud computer's soonest pending timer across open projects and personal chats, never booting a project", async () => {
    // What the keep-awake sends the account server as the computer's next
    // wake (`PUT /cloud/wake`): a dropped timer runs a check hours late, and a
    // finished one wakes a paid computer for nothing.
    const runtimeWith = (
      items: Array<{ status: string; nextRunAt: string | null }>,
      rules: Array<{ enabled?: boolean; nextRunAt?: string | null }> = [],
    ) => ({
      agentChatService: { listScheduledWork: async () => items },
      automationService: { list: () => rules },
    });
    const project = runtimeWith(
      [
        { status: "scheduled", nextRunAt: "2026-11-26T10:00:00.000Z" },
        { status: "paused", nextRunAt: "2026-11-26T08:00:00.000Z" },
        { status: "scheduled", nextRunAt: null },
      ],
      [
        { enabled: false, nextRunAt: "2026-11-26T08:30:00.000Z" },
        { enabled: true, nextRunAt: "2026-11-26T09:30:00.000Z" },
      ],
    );
    const personal = runtimeWith([
      { status: "scheduled", nextRunAt: "2026-11-26T09:00:00.000Z" },
      { status: "completed", nextRunAt: "2026-11-26T07:00:00.000Z" },
    ]);
    const getIfBooted = vi.fn((projectId: string) => (projectId === "project-open" ? Promise.resolve({ runtime: project }) : null));
    const sources = {
      projectRegistry: { list: () => [{ projectId: "project-open" }, { projectId: "project-closed" }] } as never,
      scopeRegistry: { getIfBooted } as never,
    };
    const read = (bootedRuntime: () => Promise<unknown>) =>
      readMachineNextScheduledWakeAt({ ...sources, personalChatScope: { bootedRuntime: bootedRuntime as never } });

    expect(await read(async () => personal)).toBe(Date.parse("2026-11-26T09:00:00.000Z"));
    // Personal chats not open: the project's enabled automation is sooner than its chat timer.
    expect(await read(async () => null)).toBe(Date.parse("2026-11-26T09:30:00.000Z"));
    expect(getIfBooted).toHaveBeenCalledWith("project-closed");
    getIfBooted.mockImplementation(() => null);
    expect(await read(async () => null)).toBeNull();
  });

  it("counts every brain timer for the next wake (scheduled sends, chat wait deadlines, notify webhook retries, PR watch deadlines), a broken read hiding none", async () => {
    // Each fires on this computer: one the server doesn't hold sleeps through its time.
    const at = (iso: string) => Date.parse(iso);
    const chat = (timers: {
      draft?: () => number | null;
      wait?: () => number | null;
      webhook?: () => number | null;
      prWatch?: () => number | null;
    }) => ({
      runtime: {
        agentChatService: {
          listScheduledWork: async () => [{ status: "scheduled", nextRunAt: "2026-11-26T12:00:00.000Z" }],
          nextScheduledDraftAt: timers.draft,
          nextChatWaitExpiryAt: timers.wait,
          nextChatWebhookWakeAt: timers.webhook,
        },
        prWatchService: { nextDeadlineAt: timers.prWatch },
      },
    });
    const read = (scope: unknown) => readMachineNextScheduledWakeAt({
      projectRegistry: { list: () => [{ projectId: "p" }] } as never,
      scopeRegistry: { getIfBooted: () => Promise.resolve(scope) } as never,
      personalChatScope: {},
    });
    const broken = () => {
      throw new Error("store closed");
    };
    expect(await read(chat({ draft: () => at("2026-11-26T11:00:00.000Z"), wait: () => null, webhook: () => Number.NaN })))
      .toBe(at("2026-11-26T11:00:00.000Z"));
    expect(await read(chat({ draft: broken, wait: () => at("2026-11-26T10:30:00.000Z"), webhook: () => at("2026-11-26T10:45:00.000Z") })))
      .toBe(at("2026-11-26T10:30:00.000Z"));
    expect(await read(chat({ draft: broken, wait: broken, webhook: () => at("2026-11-26T10:15:00.000Z") })))
      .toBe(at("2026-11-26T10:15:00.000Z"));
    // Ship's review-bot grace or a merge notice to retry: the server can't see either.
    expect(await read(chat({ draft: broken, webhook: () => at("2026-11-26T10:15:00.000Z"), prWatch: () => at("2026-11-26T10:05:00.000Z") })))
      .toBe(at("2026-11-26T10:05:00.000Z"));
    expect(await read(chat({ webhook: () => at("2026-11-26T10:15:00.000Z"), prWatch: broken })))
      .toBe(at("2026-11-26T10:15:00.000Z"));
    // An overdue timer before minAt never hides later work; minAt is forwarded to each single-min source.
    const seenMinAt: Array<number | undefined> = [];
    const minAt = at("2026-11-26T10:00:00.000Z");
    expect(await readMachineNextScheduledWakeAt({
      projectRegistry: { list: () => [{ projectId: "p" }] } as never,
      scopeRegistry: {
        getIfBooted: () => Promise.resolve({
          runtime: {
            agentChatService: {
              listScheduledWork: async () => [
                { status: "scheduled", nextRunAt: "2026-11-26T09:00:00.000Z" },
                { status: "scheduled", nextRunAt: "2026-11-26T12:00:00.000Z" },
              ],
              // A send just before minAt would hide the later one due after it.
              nextScheduledDraftAt: (cutoff?: number) => {
                seenMinAt.push(cutoff);
                return cutoff == null ? at("2026-11-26T09:50:00.000Z") : at("2026-11-26T10:20:00.000Z");
              },
              nextChatWaitExpiryAt: (cutoff?: number) => {
                seenMinAt.push(cutoff);
                return cutoff != null && at("2026-11-26T09:30:00.000Z") < cutoff ? null : at("2026-11-26T09:30:00.000Z");
              },
              nextChatWebhookWakeAt: (cutoff?: number) => {
                seenMinAt.push(cutoff);
                return at("2026-11-26T10:45:00.000Z");
              },
            },
            prWatchService: {
              nextDeadlineAt: (cutoff?: number) => {
                seenMinAt.push(cutoff);
                return at("2026-11-26T09:15:00.000Z");
              },
            },
          },
        }),
      } as never,
      personalChatScope: {},
      minAt,
    })).toBe(at("2026-11-26T10:20:00.000Z"));
    expect(seenMinAt).toEqual([minAt, minAt, minAt, minAt]);
  });

  it("re-arms every service's timers and reads watched PRs after a wake, one failure holding back none", async () => {
    // Timers count the monotonic clock, which stops while the computer sleeps:
    // without this a check due after the timed wake fires late by the whole sleep.
    const calls: string[] = [];
    const runtime = (name: string, failing: boolean) => ({
      agentChatService: {
        rearmScheduledWorkAfterFreeze: async () => {
          calls.push(`${name}:chat`);
          if (failing) throw new Error("chat");
        },
      },
      automationService: {
        rearmSchedulesAfterFreeze: () => {
          calls.push(`${name}:automations`);
          if (failing) throw new Error("automations");
        },
      },
      prWatchService: {
        evaluate: async (options?: { force?: boolean }) => {
          calls.push(`${name}:prs force=${options?.force === true}`);
        },
        listActiveWatchSnapshots: () => {
          if (failing) throw new Error("prs");
          return [{ repoName: `${name}-repo`, githubPrNumber: 7 }];
        },
      },
    });
    const runtimes: Record<string, unknown> = { a: runtime("a", true), b: runtime("b", false) };
    const sources = {
      projectRegistry: { list: () => [{ projectId: "a" }, { projectId: "b" }] } as never,
      scopeRegistry: { getIfBooted: (id: string) => Promise.resolve({ runtime: runtimes[id] }) } as never,
    };
    await rearmMachineTimersAfterWake({
      ...sources,
      personalChatScope: { bootedRuntime: async () => runtime("personal", false) as never },
    });
    expect(calls.sort()).toEqual([
      "a:automations", "a:chat", "a:prs force=true",
      "b:automations", "b:chat", "b:prs force=true",
      "personal:automations", "personal:chat", "personal:prs force=true",
    ]);
    // The watches a resting computer hands the server: a project that can't list them hides no other's.
    // The failure is reported, so the computer keeps its own wake for what it couldn't read.
    expect(await readMachineActivePrWatches(sources)).toEqual({ watches: [{ repoName: "b-repo", githubPrNumber: 7 }], failed: true });
  });

  it("keeps the complete inline icon catalog below its hard wire budget", async () => {
    const records = Array.from({ length: 8 }, (_, index) => ({
      rootPath: `/project-${index}`,
      lastOpenedAt: index,
    }));
    const iconPayload = `data:image/png;base64,${"a".repeat(100 * 1024)}`;

    const decorated = await decorateProjectListWithIcons(records, (rootPath) => ({
      dataUrl: iconPayload,
      sourcePath: `${rootPath}/icon.png`,
      mimeType: "image/png",
    }));

    const iconBytes = decorated.reduce(
      (total, record) => total + Buffer.byteLength(record.icon.dataUrl ?? "", "utf8"),
      0,
    );
    expect(iconBytes).toBeLessThanOrEqual(512 * 1024);
    expect(decorated.filter((record) => record.icon.dataUrl).length).toBe(5);
  });

  it("drops an individually oversized icon before it reaches the catalog", async () => {
    const [decorated] = await decorateProjectListWithIcons(
      [{ rootPath: "/project", lastOpenedAt: 1 }],
      () => ({
        dataUrl: `data:image/png;base64,${"a".repeat(129 * 1024)}`,
        sourcePath: "/project/icon.png",
        mimeType: "image/png",
      }),
    );

    expect(decorated.icon).toEqual({
      dataUrl: null,
      sourcePath: null,
      mimeType: null,
    });
  });

  it("returns at the wall-clock icon budget when a resolver stalls", async () => {
    const startedAt = performance.now();
    let eventLoopTicked = false;
    const eventLoopProbe = setTimeout(() => {
      eventLoopTicked = true;
    }, 5);
    const decorated = await decorateProjectListWithIcons(
      [{ rootPath: "/slow-project", lastOpenedAt: 1 }],
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return {
          dataUrl: "data:image/png;base64,YQ==",
          sourcePath: "/slow-project/icon.png",
          mimeType: "image/png",
        };
      },
      40,
    );
    const elapsedMs = performance.now() - startedAt;
    clearTimeout(eventLoopProbe);

    expect(elapsedMs).toBeLessThan(150);
    expect(eventLoopTicked).toBe(true);
    expect(decorated[0]?.icon).toEqual({
      dataUrl: null,
      sourcePath: null,
      mimeType: null,
    });
  });

  it("reconciles account-owned client trust on sign-out and account switch", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const productAnalyticsService = {
      identifyAccount: vi.fn(),
      resetAccountIdentity: vi.fn(),
    };
    const reconcileAccountOwnership = vi.fn();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
        productAnalyticsService,
        reconcileAccountOwnership,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });

      await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "account.call",
        params: { action: "signOut", args: {} },
      });
      expect(reconcileAccountOwnership).toHaveBeenLastCalledWith(null);
      expect(productAnalyticsService.resetAccountIdentity).toHaveBeenCalledTimes(1);

      (accountAuthService.pollLogin as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        status: "signed_in",
        message: null,
        authStatus: {
          signedIn: true,
          userId: "account-b",
          email: null,
          name: null,
          expiresAt: "2026-07-15T22:00:00.000Z",
        },
      });
      await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "account.call",
        params: { action: "pollLogin", args: { sessionId: "test-session" } },
      });
      expect(reconcileAccountOwnership).toHaveBeenLastCalledWith("account-b");
      expect(productAnalyticsService.identifyAccount).toHaveBeenCalledWith("account-b");

      (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
        signedIn: true,
        userId: "account-b",
        email: null,
        name: null,
        expiresAt: "2026-07-15T22:00:00.000Z",
      });
      (accountAuthService.getAccessToken as ReturnType<typeof vi.fn>)
        .mockRejectedValueOnce(new Error("ADE account session expired."));
      await handler({
        jsonrpc: "2.0",
        id: 4,
        method: "account.call",
        params: { action: "listMachines", args: {} },
      });
      expect(reconcileAccountOwnership).toHaveBeenLastCalledWith(null);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("re-pairs a removed machine on request and automatically after an interactive sign-in", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const repairMachinePairing = vi.fn(async () => ({
      repaired: true,
      wasRevoked: true,
      published: true,
      pushRestored: true,
      state: "published" as const,
      reason: null,
    }));
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
        repairMachinePairing,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });

      // The explicit affordance the desktop's "reconnect this machine" button
      // and `ade machines reconnect` both call.
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "account.call",
        params: { action: "repairMachinePairing", args: {} },
      });
      expect(result).toMatchObject({
        domain: "account",
        action: "repairMachinePairing",
        result: { repaired: true, pushRestored: true },
      });
      expect(repairMachinePairing).toHaveBeenLastCalledWith();

      // Completing an interactive sign-in is a deliberate, user-initiated link,
      // so it repairs a gated machine without the user knowing the command —
      // but only when something is actually gated.
      (accountAuthService.pollLogin as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        status: "signed_in",
        message: null,
        authStatus: {
          signedIn: true,
          userId: "account-b",
          email: null,
          name: null,
          expiresAt: "2026-07-15T22:00:00.000Z",
        },
      });
      await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "account.call",
        params: { action: "pollLogin", args: { sessionId: "test-session" } },
      });
      expect(repairMachinePairing).toHaveBeenLastCalledWith({ onlyIfRevoked: true });
      expect(repairMachinePairing).toHaveBeenCalledTimes(2);

      // A login that has not completed is not a pairing signal.
      await handler({
        jsonrpc: "2.0",
        id: 4,
        method: "account.call",
        params: { action: "pollLogin", args: { sessionId: "test-session" } },
      });
      expect(repairMachinePairing).toHaveBeenCalledTimes(2);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("exposes the machine account action domain without a project id", async () => {
    const { registry } = createRegistry();
    const accountAuthService = {
      startLogin: vi.fn(),
      pollLogin: vi.fn(),
      startDeviceLogin: vi.fn(),
      pollDeviceLogin: vi.fn(),
      getStatus: vi.fn(() => ({
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
      })),
      getSessionReadState: vi.fn(() => "missing" as const),
      getSessionReadFailureReason: vi.fn(() => null),
      getAccessToken: vi.fn(),
      createToken: vi.fn(),
      cancelLogin: vi.fn(),
      signOut: vi.fn(),
      onSignedIn: vi.fn(() => () => {}),
      consumePairingGrant: vi.fn(() => null),
      dispose: vi.fn(),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      accountAuthService,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    const result = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "account.call",
      params: { action: "status" },
    });

    expect(result).toEqual({
      domain: "account",
      action: "status",
      result: {
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
      },
      statusHints: {},
    });
    expect(accountAuthService.getStatus).toHaveBeenCalledTimes(1);
    expect(registry.list()).toHaveLength(0);
    handler.dispose();
  });

  it("allows the open account.status action for a non-cto caller", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
      signedIn: true,
      userId: "user_123",
      email: "person@example.com",
      name: "Person",
      expiresAt: "2026-07-15T10:00:00.000Z",
      source: "env-token",
    });
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "agent";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "agent" } },
      });
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "account.call",
        params: { action: "status" },
      });
      expect(result).toEqual({
        domain: "account",
        action: "status",
        result: {
          signedIn: true,
          userId: null,
          email: null,
          name: null,
          expiresAt: "2026-07-15T10:00:00.000Z",
          source: "env-token",
        },
        statusHints: {},
      });
      expect(accountAuthService.getStatus).toHaveBeenCalledTimes(1);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("rejects cto-only account actions for a non-cto caller", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "agent";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "agent" } },
      });
      for (const action of [
        "getToken",
        "createToken",
        "startLogin",
        "startDeviceLogin",
        "pollDeviceLogin",
        "cancelLogin",
        "signOut",
        "listMachines",
        "pairMachine",
        "renameMachine",
        "deleteMachine",
        "repairMachinePairing",
      ]) {
        await expect(
          handler({
            jsonrpc: "2.0",
            id: 2,
            method: "account.call",
            params: { action },
          }),
        ).rejects.toThrow(/requires the cto role/);
      }
      expect(accountAuthService.getAccessToken).not.toHaveBeenCalled();
      expect(accountAuthService.createToken).not.toHaveBeenCalled();
      expect(accountAuthService.startLogin).not.toHaveBeenCalled();
      expect(accountAuthService.startDeviceLogin).not.toHaveBeenCalled();
      expect(accountAuthService.pollDeviceLogin).not.toHaveBeenCalled();
      expect(accountAuthService.cancelLogin).not.toHaveBeenCalled();
      expect(accountAuthService.signOut).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("rejects cto-only account actions for a session-bound caller under a cto runtime", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {
          identity: {
            callerId: "chat-1",
            role: "cto",
            chatSessionId: "chat-1",
          },
        },
      });
      await expect(
        handler({
          jsonrpc: "2.0",
          id: 2,
          method: "account.call",
          params: { action: "getToken" },
        }),
      ).rejects.toThrow(/requires the cto role/);
      expect(accountAuthService.getAccessToken).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("rejects cto-only account actions when the caller sends no identity", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    delete process.env.ADE_DEFAULT_ROLE;
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {},
      });
      await expect(
        handler({
          jsonrpc: "2.0",
          id: 2,
          method: "account.call",
          params: { action: "getToken" },
        }),
      ).rejects.toThrow(/requires the cto role/);
      expect(accountAuthService.getAccessToken).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("allows cto-only account actions for a cto caller", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "account.call",
        params: { action: "getToken" },
      });
      expect(result).toMatchObject({
        domain: "account",
        action: "getToken",
        result: "test-access-token",
      });
      expect(accountAuthService.getAccessToken).toHaveBeenCalledTimes(1);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("rejects a machine rename without an explicit string-or-null custom name", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      await expect(
        handler({
          jsonrpc: "2.0",
          id: 2,
          method: "account.call",
          params: { action: "renameMachine", args: { machine: "mk_studio" } },
        }),
      ).rejects.toThrow(/customName to be a string or null/);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  // Removal is the destructive half of the machine lifecycle the desktop
  // Account page owns, and it reaches the brain through this action. Routed to
  // the machine directory rather than to the account auth service, which would
  // answer "account.deleteMachine is not callable" and leave `ade machines
  // remove` with nothing behind it.
  it("routes machine removal to the account machine directory", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      // The directory service's own guard, reached before any network call.
      await expect(
        handler({
          jsonrpc: "2.0",
          id: 2,
          method: "account.call",
          params: { action: "deleteMachine", args: { machine: "  ", confirmation: "REMOVE" } },
        }),
      ).rejects.toThrow(/Machine key is required/);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  // A CTO-role agent reaches this action with no dialog in between, so the
  // action itself must ask for the same token `ade machines remove` does.
  it("refuses machine removal without the explicit confirmation token", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      for (const [id, args] of [
        [2, { machine: "mk_studio" }],
        [3, { machine: "mk_studio", confirmation: "remove" }],
        [4, { machine: "mk_studio", confirmation: true }],
      ] as const) {
        await expect(
          handler({
            jsonrpc: "2.0",
            id,
            method: "account.call",
            params: { action: "deleteMachine", args },
          }),
        ).rejects.toThrow(/requires confirmation: "REMOVE"/);
      }
      // With the token it passes the gate and reaches the directory service,
      // whose own key check is the next thing to answer.
      await expect(
        handler({
          jsonrpc: "2.0",
          id: 5,
          method: "account.call",
          params: { action: "deleteMachine", args: { machine: " ", confirmation: "REMOVE" } },
        }),
      ).rejects.toThrow(/Machine key is required/);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  // An agent could pass the token itself, so the token never put a person in
  // the loop. Removal is for people only.
  it("refuses machine removal from an agent even with the confirmation token", async () => {
    const { registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      // A chat caller is already demoted to the agent role, so the role check
      // refuses it first. Orchestrator identities keep the CTO role, and the
      // agent check is what refuses them.
      for (const [identity, refusal] of [
        [{ role: "cto", chatSessionId: "chat-1" }, /requires the cto role|not available to agents/],
        [{ role: "cto", runId: "run-1" }, /not available to agents/],
        [{ role: "cto", attemptId: "attempt-1" }, /not available to agents/],
      ] as const) {
        const handler = createMultiProjectRpcRequestHandler({
          serverVersion: "test",
          projectRegistry: registry,
          accountAuthService,
        });
        await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity } });
        await expect(
          handler({
            jsonrpc: "2.0",
            id: 2,
            method: "account.call",
            params: { action: "deleteMachine", args: { machine: "mk_studio", confirmation: "REMOVE" } },
          }),
        ).rejects.toThrow(refusal);
        handler.dispose();
      }

      // Signing out removes this machine from the account the same way, so an
      // agent's sign-out signs out but never reaches the directory; a person's does.
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
      (accountAuthService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue({
        signedIn: true,
        userId: "account-a",
        email: null,
        name: null,
        expiresAt: "2026-07-15T22:00:00.000Z",
      });
      for (const [identity, removes] of [
        [{ role: "cto", runId: "run-1" }, false],
        [{ role: "cto", attemptId: "attempt-1" }, false],
        [{ role: "cto" }, true],
      ] as const) {
        const getAccessToken = accountAuthService.getAccessToken as ReturnType<typeof vi.fn>;
        const signOut = accountAuthService.signOut as ReturnType<typeof vi.fn>;
        getAccessToken.mockClear();
        signOut.mockClear();
        const handler = createMultiProjectRpcRequestHandler({
          serverVersion: "test",
          projectRegistry: registry,
          accountAuthService,
        });
        await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity } });
        await handler({ jsonrpc: "2.0", id: 2, method: "account.call", params: { action: "signOut", args: {} } });
        expect(signOut).toHaveBeenCalledTimes(1);
        // The directory removal is the only thing on this path that asks for a token.
        expect(getAccessToken.mock.calls.length > 0).toBe(removes);
        handler.dispose();
      }
    } finally {
      vi.unstubAllGlobals();
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("prioritizes the invoking project config root for durable token creation", async () => {
    const { projectRoot, registry } = createRegistry();
    const accountAuthService = makeAccountAuthServiceMock();
    const registerAccountConfigRoot = vi.fn();
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        accountAuthService,
        registerAccountConfigRoot,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "account.call",
        params: {
          action: "createToken",
          args: { projectRoot },
        },
      });

      expect(registerAccountConfigRoot).toHaveBeenCalledWith(projectRoot, undefined, {
        prioritize: true,
      });
      expect(accountAuthService.createToken).toHaveBeenCalledTimes(1);
      expect(registry.list()).toEqual([]);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("reports a build hash for manually-started CLI entrypoints", async () => {
    const { registry, root } = createRegistry();
    const cliPath = path.join(root, "manual-cli.cjs");
    fs.writeFileSync(cliPath, "console.log('manual runtime');\n");
    const expectedHash = createHash("sha256").update(fs.readFileSync(cliPath)).digest("hex");
    const originalArgv = process.argv;
    const originalBuildHash = process.env.ADE_RUNTIME_BUILD_HASH;
    process.argv = [originalArgv[0] ?? "node", cliPath];
    delete process.env.ADE_RUNTIME_BUILD_HASH;
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
      });

      const init = await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {},
      });

      expect(init).toMatchObject({
        runtimeInfo: {
          buildHash: expectedHash,
          minCompatibleProtocol: RUNTIME_COMPAT_LEVEL,
          protocolVersion: RUNTIME_COMPAT_LEVEL,
          multiProject: true,
        },
      });
      handler.dispose();
    } finally {
      process.argv = originalArgv;
      if (originalBuildHash === undefined) {
        delete process.env.ADE_RUNTIME_BUILD_HASH;
      } else {
        process.env.ADE_RUNTIME_BUILD_HASH = originalBuildHash;
      }
    }
  });

  it("advertises machine recovery health in runtimeInfo", async () => {
    const { registry } = createRegistry();
    const getRuntimeStatus = vi.fn(() => ({
      syncPort: 8789,
      publishHealth: {
        state: "http_timeout" as const,
        failingSinceMs: 120_000,
        lastLegDurations: { snapshot: 10, token: 20, http: 9_200 },
      },
      lastWedge: {
        lastCommand: "chat.send",
        blockedMs: 16_500,
        ts: "2026-07-23T12:00:00.000Z",
      },
    }));
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      getRuntimeStatus,
    });

    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    expect(initialized).toMatchObject({
      runtimeInfo: {
        pid: process.pid,
        uptimeMs: expect.any(Number),
        syncPort: 8789,
        publishHealth: {
          state: "http_timeout",
          failingSinceMs: 120_000,
          lastLegDurations: { snapshot: 10, token: 20, http: 9_200 },
        },
        lastWedge: {
          lastCommand: "chat.send",
          blockedMs: 16_500,
          ts: "2026-07-23T12:00:00.000Z",
        },
      },
    });
    expect(getRuntimeStatus).toHaveBeenCalledTimes(1);
    handler.dispose();
  });

  it("answers providers.status on the machine scope and advertises the capability", async () => {
    const { registry } = createRegistry();
    // A marker value, not a faithful `ProviderStatusReport`. The RPC server
    // does not read this object, it hands it back, so a sixteen-field fixture
    // asserted with `toEqual` proved only that pass-through works while adding
    // fifteen fields that drift whenever the record type changes. What this
    // test is actually about is the two `toHaveBeenLastCalledWith` assertions
    // below: the method reaches the machine scope, and `refresh` is forwarded.
    const report = { checkedAt: "2026-09-02T00:00:00.000Z", providers: {} } as ProviderStatusReport;
    const providerStatus = {
      capabilities: vi.fn(() => ({ status: true as const, capabilities: true as const, cacheTtlMs: PROVIDER_STATUS_CACHE_TTL_MS })),
      status: vi.fn(async () => report),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      providerStatus,
    });

    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    expect(initialized).toMatchObject({
      capabilities: { providers: { status: true, capabilities: true, cacheTtlMs: PROVIDER_STATUS_CACHE_TTL_MS } },
    });

    // No `params.projectId`: the method belongs to the machine scope, so it
    // must not fall through to the per-project dispatch.
    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "providers.status",
      params: {},
    })).resolves.toEqual(report);
    expect(providerStatus.status).toHaveBeenLastCalledWith({ refresh: false });

    await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "providers.status",
      params: { refresh: true },
    });
    expect(providerStatus.status).toHaveBeenLastCalledWith({ refresh: true });

    handler.dispose();
  });

  it("answers a computer's own settings on the machine scope, and nothing a project owns", async () => {
    // The desktop's brain allows the CTO role, as it does for keep awake on a
    // project; a run from inside a chat must not clamp it to that chat's.
    vi.stubEnv("ADE_DEFAULT_ROLE", "cto");
    vi.stubEnv("ADE_CHAT_SESSION_ID", "");
    const { registry } = createRegistry();
    const machineRuntime = makeRuntime("machine");
    const scopeRegistry = {
      get: vi.fn(async () => { throw new Error("a machine-scope call must not open a project"); }),
      getIfBooted: vi.fn(async () => null),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const personalChatScope = {
      capabilities: vi.fn(() => ({ version: 1 as const, actions: [] })),
      call: vi.fn(async () => { throw new Error("not a personal chat call"); }),
      streamEvents: vi.fn(async () => ({ events: [], nextCursor: 0, hasMore: false, eventEpoch: "e", gap: false, oldestCursor: null })),
      dispose: vi.fn(async () => undefined),
      runtimeForDelivery: vi.fn(async () => machineRuntime as never),
    };
    // The brain's own services the machine scope is lent: keep awake, the
    // account's Passwords, and the computer's Android settings.
    const keepAwakeService = {
      getSnapshot: vi.fn(async () => ({ level: "off" })),
      setLevel: vi.fn(async () => ({ level: "off" })),
      migrateLegacyPreference: vi.fn(async () => ({ level: "off" })),
      fixSystemSleep: vi.fn(async () => ({ level: "off" })),
    };
    const passwords = { listSummaries: vi.fn(async () => [{ id: "login-1" }]) };
    const android = {
      getStatus: vi.fn(async () => ({ platformSupported: true, lane: null })),
      dispose: vi.fn(),
    };
    const makeHandler = async (clientName: string) => {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        scopeRegistry,
        personalChatScope,
        keepAwakeService: keepAwakeService as never,
        machineScopeAccountStores: () => ({ settings: {} as never, passwords: passwords as never }),
        machineScopeAndroid: async () => () => android as never,
      });
      const init = await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { clientInfo: { name: clientName }, identity: { role: "cto" } } });
      return { handler, init };
    };
    const action = (domain: string, name: string) => ({
      jsonrpc: "2.0" as const,
      id: 2,
      method: "ade/actions/call",
      params: { projectId: MACHINE_SCOPE_PROJECT_ID, name: "run_ade_action", arguments: { domain, action: name, args: {} } },
    });

    const { handler, init } = await makeHandler("ade-desktop");
    // An app reads which later domains this brain answers before it calls one.
    expect(init).toMatchObject({ capabilities: { machineScope: true } });
    expect((init as { capabilities: { machineScopeDomains: string[] } }).capabilities.machineScopeDomains)
      .toEqual(expect.arrayContaining(["keep_awake", "android_emulator", "passwords"]));
    await expect(handler(action("lane", "list"))).resolves.toMatchObject({ result: [{ id: "machine-lane" }] });
    expect(machineRuntime.laneService.list).toHaveBeenCalledTimes(1);
    await expect(handler(action("keep_awake", "getSnapshot"))).resolves.toMatchObject({ result: { level: "off" } });
    await expect(handler(action("passwords", "list"))).resolves.toMatchObject({ result: [{ id: "login-1" }] });
    await expect(handler(action("android_emulator", "getStatus"))).resolves.toMatchObject({ result: { lane: null } });
    expect(keepAwakeService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(passwords.listSummaries).toHaveBeenCalledTimes(1);
    expect(android.getStatus).toHaveBeenCalledTimes(1);

    // A lane's devices are a project's, and no secret leaves through the settings route.
    for (const [domain, name] of [
      ["lane", "create"], ["ai", "updateConfig"], ["chat", "send"], ["git", "status"],
      ["android_emulator", "listDevices"], ["passwords", "revealValue"], ["passwords", "resolveForFill"],
    ] as const) {
      await expect(handler(action(domain, name))).rejects.toMatchObject({ code: JsonRpcErrorCode.methodNotFound });
    }
    await expect(handler({
      jsonrpc: "2.0",
      id: 3,
      method: "ade/actions/call",
      params: { projectId: MACHINE_SCOPE_PROJECT_ID, name: "list_lanes", arguments: {} },
    })).rejects.toMatchObject({ code: JsonRpcErrorCode.methodNotFound });

    // Another machine's agents act through a project they were given, never
    // through this computer's settings.
    const agent = await makeHandler(AGENT_REMOTE_CLIENT_NAME);
    for (const [domain, name] of [["lane", "list"], ["keep_awake", "setLevel"], ["passwords", "list"], ["android_emulator", "getStatus"]] as const) {
      await expect(agent.handler(action(domain, name))).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidRequest });
    }

    expect(machineRuntime.laneService.list).toHaveBeenCalledTimes(1);
    expect(keepAwakeService.setLevel).not.toHaveBeenCalled();
    expect(passwords.listSummaries).toHaveBeenCalledTimes(1);
    expect(scopeRegistry.get).not.toHaveBeenCalled();
    handler.dispose();
    agent.handler.dispose();
  });

  it("routes a scout's own commands to the bots scope that is up, and no one else's", async () => {
    // A scout's chat carries the bots scope's folder as its project root. That
    // folder must never become a project, and its id must not open the scope
    // to any caller that is not a chat living there.
    vi.stubEnv("ADE_DEFAULT_ROLE", "agent");
    vi.stubEnv("ADE_CHAT_SESSION_ID", "");
    const { root, registry } = createRegistry();
    const botsRoot = path.join(root, "home", "bots", "state");
    fs.mkdirSync(botsRoot, { recursive: true });
    const alias = path.join(root, "bots-alias");
    fs.symlinkSync(botsRoot, alias);
    const botsRuntime = makeRuntime("bots");
    botsRuntime.sessionService.get.mockImplementation(((id: string) => (id === "scout-chat" ? { id, laneId: "bots-lane" } : null)) as never);
    const getStatus = vi.fn(async () => ({ supported: true }));
    const startStream = vi.fn(async (args: { laneId: string }) => ({ laneId: args.laneId, running: true }));
    const start = vi.fn(async () => ({ supported: true }));
    (botsRuntime as Record<string, unknown>).macDesktopService = { getStatus, startStream, start };
    let booted: unknown = botsRuntime;
    const hostedScout = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const botsScopeRuntime = {
      stateRoot: botsRoot,
      bootedRuntime: vi.fn(async () => booted as never),
      hostsScout: (botId: string) => botId === hostedScout,
    };
    const scopeRegistry = {
      get: vi.fn(async () => { throw new Error("a bots scope call must not open a project"); }),
      getIfBooted: vi.fn(async () => null),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const connect = async (identity: Record<string, unknown>, clientName = "ade-cli", peerDeviceId: string | null = null) => {
      const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry, scopeRegistry, botsScopeRuntime, peerDeviceId });
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { clientInfo: { name: clientName }, identity } });
      return handler;
    };
    const action = (domain: string, name: string, args: Record<string, unknown> = {}) => ({
      jsonrpc: "2.0" as const,
      id: 2,
      method: "ade/actions/call",
      params: { projectId: BOTS_SCOPE_PROJECT_ID, name: "run_ade_action", arguments: { domain, action: name, args } },
    });

    const scout = await connect({ callerId: "scout-chat", role: "agent", chatSessionId: "scout-chat" });
    // Its folder, however it is spelled, answers the scope's id and registers nothing.
    for (const rootPath of [botsRoot, `${botsRoot}/`, alias, path.join(botsRoot, "..", "state")]) {
      await expect(scout({ jsonrpc: "2.0", id: 3, method: "projects.add", params: { rootPath } }))
        .resolves.toMatchObject({ projectId: BOTS_SCOPE_PROJECT_ID });
    }
    expect(registry.list()).toEqual([]);

    // The scout's chat reaches the scope's runtime; project commands are refused there.
    await expect(scout(action("mac_desktop", "getStatus"))).resolves.toBeTruthy();
    expect(getStatus).toHaveBeenCalledTimes(1);
    await expect(scout(action("lane", "list"))).rejects.toMatchObject({ code: JsonRpcErrorCode.methodNotFound });
    expect(botsRuntime.laneService.list).not.toHaveBeenCalled();

    // A chat that does not live there, a chatless agent shell and another machine's agents are refused.
    const outsider = await connect({ callerId: "project-chat", role: "agent", chatSessionId: "project-chat" });
    await expect(outsider(action("mac_desktop", "getStatus"))).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    const shell = await connect({ callerId: "ade-cli:1", role: "agent" });
    await expect(shell(action("mac_desktop", "getStatus"))).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    const remote = await connect({ callerId: "scout-chat", role: "agent", chatSessionId: "scout-chat" }, AGENT_REMOTE_CLIENT_NAME);
    await expect(remote(action("mac_desktop", "getStatus"))).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidRequest });
    expect(getStatus).toHaveBeenCalledTimes(1);

    // The person's own client may watch a scout's screen and stop it, and nothing else there.
    vi.stubEnv("ADE_DEFAULT_ROLE", "cto");
    const person = await connect({ callerId: "desktop", role: "cto" }, "ade-desktop");
    await expect(person(action("mac_desktop", "getStatus"))).resolves.toBeTruthy();
    expect(getStatus).toHaveBeenCalledTimes(2);
    await expect(person(action("chat", "listSessions"))).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    await expect(person(action("mac_desktop", "startStream", { laneId: hostedScout }))).resolves.toMatchObject({ result: { laneId: hostedScout } });
    // Not a screen of a scout living here, not the scout's own acts, and never a remote brain.
    await expect(person(action("mac_desktop", "startStream", { laneId: "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb" })))
      .rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    await expect(person(action("mac_desktop", "start", { laneId: hostedScout }))).rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });
    // The person's DAEX on another of their computers, over its paired link, watches the same way.
    const laptop = await connect({ callerId: "desktop", role: "cto" }, "ade-desktop", "laptop-device");
    await expect(laptop(action("mac_desktop", "startStream", { laneId: hostedScout }))).resolves.toMatchObject({ result: { laneId: hostedScout } });
    expect(startStream).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
    const brain = await connect({ callerId: "desktop", role: "cto" }, CTO_REMOTE_CLIENT_NAME);
    await expect(brain(action("mac_desktop", "startStream", { laneId: hostedScout }))).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidRequest });

    // The person's event feed through the scope's pin carries its screens' events, never its chats'.
    const notifications: Array<{ method: string; params: unknown }> = [];
    person.setNotifier((method, params) => notifications.push({ method, params }));
    await expect(person({ jsonrpc: "2.0", id: 4, method: "runtimeEvents.subscribe", params: { projectId: BOTS_SCOPE_PROJECT_ID } }))
      .resolves.toMatchObject({ hasMore: false });
    botsRuntime.eventBuffer.push({ timestamp: "t", category: "runtime", payload: { type: "chat_event", sessionId: "scout-chat" } } as never);
    botsRuntime.eventBuffer.push({ timestamp: "t", category: "runtime", payload: { type: "mac_desktop_event", event: { laneId: hostedScout } } } as never);
    expect(notifications.map((entry) => ((entry.params as { event: { payload: { type: string } } }).event.payload.type))).toEqual(["mac_desktop_event"]);
    await expect(scout({ jsonrpc: "2.0", id: 5, method: "runtimeEvents.subscribe", params: { projectId: BOTS_SCOPE_PROJECT_ID } }))
      .rejects.toMatchObject({ code: JsonRpcErrorCode.policyDenied });

    // With no scout here the scope is not booted for the call.
    booted = null;
    await expect(scout(action("mac_desktop", "getStatus"))).rejects.toThrow(/lives on this computer/);
    expect(scopeRegistry.get).not.toHaveBeenCalled();
    for (const handler of [scout, outsider, shell, remote, person, brain, laptop]) handler.dispose();
  });

  it("exposes machine personal chats without a project id", async () => {
    const { registry } = createRegistry();
    const personalChatScope = {
      capabilities: vi.fn(() => ({ version: 1 as const, actions: ["list" as const, "send" as const] })),
      call: vi.fn(async (action: unknown, args: unknown) => ({ action: action as "list", result: args })),
      streamEvents: vi.fn(async () => ({
        events: [],
        nextCursor: 0,
        hasMore: false,
        eventEpoch: "epoch",
        gap: false,
        oldestCursor: null,
      })),
      transcriptPath: vi.fn(async () => null),
      isTurnActive: vi.fn(async () => false),
      dispose: vi.fn(async () => undefined),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      personalChatScope,
    });

    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    expect(initialized).toMatchObject({
      capabilities: { personalChats: { version: 1, actions: ["list", "send"] } },
    });
    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "personalChats.call",
      params: { action: "send", args: { sessionId: "personal-1", text: "hello" } },
    })).resolves.toEqual({
      action: "send",
      result: { sessionId: "personal-1", text: "hello" },
    });
    expect(personalChatScope.call).toHaveBeenCalledWith("send", {
      sessionId: "personal-1",
      text: "hello",
    });
    handler.dispose();
    expect(personalChatScope.dispose).not.toHaveBeenCalled();
  });

  it.each([
    ["providerAccounts.call", "providerAccountsCall"],
    ["credentials.call", "credentialsCall"],
    ["presets.call", "presetsCall"],
  ] as const)("limits %s to the connection with the embedded host token", async (method, callName) => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const calls = {
        providerAccountsCall: vi.fn(async (action: unknown, args: unknown) => ({ action, args })),
        credentialsCall: vi.fn(async (action: unknown, args: unknown) => ({ action, args })),
        presetsCall: vi.fn(async (action: unknown, args: unknown) => ({ action, args })),
      };
      const makeHandler = () => createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        runtimeProfile: "embedded",
        embeddedHostToken: "spawn-secret",
        personalChatScope: {
          capabilities: () => ({ version: 1 as const, actions: [] }),
          call: async () => ({ action: "list", result: {} }),
          streamEvents: async () => ({
            events: [],
            nextCursor: 0,
            hasMore: false,
            eventEpoch: "epoch",
            gap: false,
            oldestCursor: null,
          }),
          dispose: vi.fn(async () => undefined),
          ...calls,
        },
      });
      const initialize = async (
        handler: ReturnType<typeof createMultiProjectRpcRequestHandler>,
        embeddedHostToken?: string,
      ) => handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {
          identity: { role: "cto" },
          ...(embeddedHostToken === undefined ? {} : { embeddedHostToken }),
        },
      });
      const invoke = (handler: ReturnType<typeof createMultiProjectRpcRequestHandler>) => handler({
        jsonrpc: "2.0",
        id: 2,
        method,
        params: { action: "list", args: { owner: "sdk-host" } },
      });

      for (const offeredToken of [undefined, "another-runtime-secret"]) {
        const guest = makeHandler();
        try {
          await initialize(guest, offeredToken);
          await expect(invoke(guest)).rejects.toThrow(/only for the app that started this runtime/);
          expect(calls[callName]).not.toHaveBeenCalled();
        } finally {
          guest.dispose();
        }
      }

      const host = makeHandler();
      try {
        await initialize(host, "spawn-secret");
        await expect(invoke(host)).resolves.toEqual({
          action: "list",
          args: { owner: "sdk-host" },
        });
        expect(calls[callName]).toHaveBeenCalledTimes(1);
      } finally {
        host.dispose();
      }
    } finally {
      if (previousDefaultRole === undefined) delete process.env.ADE_DEFAULT_ROLE;
      else process.env.ADE_DEFAULT_ROLE = previousDefaultRole;
    }
  });

  it("pushes machine personal chat events over the connection and unsubscribes", async () => {
    const { registry } = createRegistry();
    const buffer = createEventBuffer();
    const personalChatScope = {
      capabilities: vi.fn(() => ({
        version: 1 as const,
        actions: ["list" as const],
        pushEvents: true,
      })),
      call: vi.fn(async () => ({ action: "list" as const, result: [] })),
      streamEvents: vi.fn(async () => buffer.drain(0)),
      subscribeEvents: vi.fn(async (
        _args: unknown,
        listener: (event: BufferedEvent, eventEpoch: string) => void,
      ) => {
        const epoch = buffer.epoch();
        const unsubscribe = buffer.subscribe((event) => listener(event, epoch));
        return { unsubscribe, replay: buffer.drain(0), eventEpoch: epoch };
      }),
      transcriptPath: vi.fn(async () => null),
      isTurnActive: vi.fn(async () => false),
      dispose: vi.fn(async () => undefined),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      personalChatScope,
    });
    const notifications: Array<{ method: string; params: unknown }> = [];
    handler.setNotifier((method, params) => {
      notifications.push({ method, params });
    });

    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    // The flag is how an SDK client decides to push instead of poll.
    expect(initialized).toMatchObject({
      capabilities: { personalChats: { pushEvents: true } },
    });

    const subscribed = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "personalChats.subscribeEvents",
      params: {},
    }) as { subscriptionId: string; eventEpoch: string };
    expect(subscribed.subscriptionId).toMatch(/^personal-chat-events-/);

    buffer.push({
      timestamp: "2026-01-01T00:00:00.000Z",
      category: "runtime",
      payload: { type: "chat_event" },
    });

    expect(notifications).toEqual([{
      method: "runtime/event",
      params: {
        subscriptionId: subscribed.subscriptionId,
        // Personal chats have no project. `scope` is the discriminator so a
        // client never has to infer meaning from a missing projectId.
        projectId: null,
        scope: "personal",
        event: expect.objectContaining({ payload: { type: "chat_event" } }),
        eventEpoch: subscribed.eventEpoch,
      },
    }]);

    await expect(handler({
      jsonrpc: "2.0",
      id: 3,
      method: "personalChats.unsubscribeEvents",
      params: { subscriptionId: subscribed.subscriptionId },
    })).resolves.toEqual({ removed: true });

    notifications.length = 0;
    buffer.push({
      timestamp: "2026-01-01T00:00:01.000Z",
      category: "runtime",
      payload: { type: "after_unsubscribe" },
    });
    expect(notifications).toEqual([]);
    handler.dispose();
  });

  it("refuses machine update on a runtime built without update controls", async () => {
    // What the embedded profile relies on. `runServe` omits
    // machineUpdateControls for that profile, so updating and restarting the
    // MACHINE's ADE from inside somebody else's process is unreachable rather
    // than merely discouraged by the caller's role default.
    const { registry } = createRegistry();
    // A role that CAN request the update, so the assertion below is about the
    // missing controls and not about the role gate rejecting first.
    const previousRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: { identity: { role: "cto" } },
      });
      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: {},
      })).rejects.toThrow(/cannot update itself/);
      handler.dispose();
    } finally {
      if (previousRole == null) delete process.env.ADE_DEFAULT_ROLE;
      else process.env.ADE_DEFAULT_ROLE = previousRole;
    }
  });

  it("does not register a subscription for a connection that closed mid-setup", async () => {
    const { registry } = createRegistry();
    const buffer = createEventBuffer();
    let unsubscribed = 0;
    let releaseSubscribe: (() => void) | null = null;
    const personalChatScope = {
      capabilities: vi.fn(() => ({ version: 1 as const, actions: ["list" as const], pushEvents: true })),
      call: vi.fn(async () => ({ action: "list" as const, result: [] })),
      streamEvents: vi.fn(async () => buffer.drain(0)),
      subscribeEvents: vi.fn(async (
        _args: unknown,
        listener: (event: BufferedEvent, eventEpoch: string) => void,
      ) => {
        // Hold the await open so the test can dispose the handler mid-flight —
        // the exact window where the subscription map has already been drained.
        await new Promise<void>((resolve) => {
          releaseSubscribe = resolve;
        });
        const epoch = buffer.epoch();
        const inner = buffer.subscribe((event) => listener(event, epoch));
        return {
          unsubscribe: () => {
            unsubscribed += 1;
            inner();
          },
          replay: buffer.drain(0),
        };
      }),
      transcriptPath: vi.fn(async () => null),
      isTurnActive: vi.fn(async () => false),
      dispose: vi.fn(async () => undefined),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      personalChatScope,
    });
    const notifications: unknown[] = [];
    handler.setNotifier((method, params) => notifications.push({ method, params }));
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const pending = handler({
      jsonrpc: "2.0",
      id: 2,
      method: "personalChats.subscribeEvents",
      params: {},
    });
    await vi.waitFor(() => expect(releaseSubscribe).not.toBeNull());
    handler.dispose();
    releaseSubscribe!();

    await expect(pending).rejects.toThrow(/connection closed/i);
    // Registering it now would leak a listener nothing will ever unsubscribe:
    // it would keep emitting into a dead notifier for the life of the process.
    expect(unsubscribed).toBe(1);
    notifications.length = 0;
    buffer.push({
      timestamp: "2026-01-01T00:00:00.000Z",
      category: "runtime",
      payload: { type: "after_dispose" },
    });
    expect(notifications).toEqual([]);
  });

  it("refuses personal chat push on a runtime that does not implement it", async () => {
    // The drain API is the documented fallback, so the refusal has to name it
    // rather than failing as an unknown method.
    const { registry } = createRegistry();
    const personalChatScope = {
      capabilities: vi.fn(() => ({ version: 1 as const, actions: ["list" as const] })),
      call: vi.fn(async () => ({ action: "list" as const, result: [] })),
      streamEvents: vi.fn(async () => ({
        events: [],
        nextCursor: 0,
        hasMore: false,
        eventEpoch: "epoch",
        gap: false,
        oldestCursor: null,
      })),
      transcriptPath: vi.fn(async () => null),
      isTurnActive: vi.fn(async () => false),
      dispose: vi.fn(async () => undefined),
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      personalChatScope,
    });

    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });
    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "personalChats.subscribeEvents",
      params: {},
    })).rejects.toThrow(/personalChats\.streamEvents/);
    handler.dispose();
  });

  it("prunes only projects whose folder is gone when the prune runs", async () => {
    const { projectRoot, registry } = createRegistry();
    const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { protocolVersion: "test" } });
    const added = await handler({ jsonrpc: "2.0", id: 2, method: "projects.add", params: { rootPath: projectRoot } }) as { projectId: string };

    // The list sees the folder gone, then it comes back (a re-clone) before the prune.
    fs.rmSync(projectRoot, { recursive: true, force: true });
    const listed = await handler({ jsonrpc: "2.0", id: 3, method: "projects.list", params: {} }) as Array<{ exists?: boolean }>;
    expect(listed[0]?.exists).toBe(false);
    fs.mkdirSync(projectRoot, { recursive: true });

    expect(await handler({ jsonrpc: "2.0", id: 4, method: "projects.pruneMissing", params: {} }))
      .toMatchObject({ removed: [], kept: 1 });
    expect(registry.list().map((project) => project.projectId)).toEqual([added.projectId]);

    fs.rmSync(projectRoot, { recursive: true, force: true });
    expect(await handler({ jsonrpc: "2.0", id: 5, method: "projects.pruneMissing", params: {} }))
      .toMatchObject({ removed: [{ projectId: added.projectId }], kept: 0 });
    expect(registry.list()).toEqual([]);
  });

  it("exposes runtime-scoped project registry methods", async () => {
    const { projectRoot, expectedProjectRoot, registry } = createRegistry();
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: { protocolVersion: "test" },
    });

    const added = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "projects.add",
      params: {
        rootPath: projectRoot,
        catalogVisibility: "system",
        registrationSource: "test",
      },
    });
    expect(added).toMatchObject({
      rootPath: expectedProjectRoot,
      displayName: "project",
      gitOriginUrl: null,
      catalogVisibility: "system",
      registrationSource: "test",
    });

    const listed = await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "projects.list",
      params: {},
    });
    // Both projects.add and projects.list stamp the host-resolved icon; the
    // temp project root has no icon file, so each yields the same all-null icon.
    // The list also says whether each project's folder is on this machine.
    expect(listed).toEqual([{ ...(added as Record<string, unknown>), exists: true }]);

    const projectId = (added as { projectId: string }).projectId;
    const touched = await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "projects.touch",
      params: { projectId },
    });
    expect((touched as { projectId: string }).projectId).toBe(projectId);

    await handler({
      jsonrpc: "2.0",
      id: 5,
      method: "projects.remove",
      params: { projectId },
    });
    expect(await handler({ jsonrpc: "2.0", id: 6, method: "projects.list", params: {} })).toEqual([]);

    // projects.inspectPath routes to the shared desktop inspector: a plain
    // directory (not a git checkout) classifies as not-git with no parent.
    expect(await handler({
      jsonrpc: "2.0",
      id: 7,
      method: "projects.inspectPath",
      params: { path: projectRoot },
    })).toMatchObject({
      kind: "not-git",
      worktreeRoot: null,
      parent: null,
    });
    await expect(handler({
      jsonrpc: "2.0",
      id: 8,
      method: "projects.inspectPath",
      params: {},
    })).rejects.toThrow("projects.inspectPath requires path.");

    handler.dispose();
  });

  it("preflights destination storage without creating the clone folder", async () => {
    const { root, registry } = createRegistry();
    const parentDir = path.join(root, "projects");
    fs.mkdirSync(parentDir, { recursive: true });
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
    });

    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    expect(initialized).toMatchObject({
      capabilities: {
        machineProjects: { handoffStoragePreflight: true },
      },
    });

    const preflight = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "projects.getHandoffStoragePreflight",
      params: { parentDir, repoName: "ade-handoff" },
    }) as {
      targetPath: string;
      requiredBytes: number;
      freeBytes: number;
      targetExists: boolean;
      blockingErrors: string[];
    };

    expect(preflight.targetPath).toBe(path.join(parentDir, "ade-handoff"));
    expect(preflight.requiredBytes).toBeGreaterThanOrEqual(1024 * 1024 * 1024);
    expect(preflight.freeBytes).toBeGreaterThan(0);
    expect(preflight.targetExists).toBe(false);
    expect(preflight.blockingErrors).toEqual([]);
    expect(fs.existsSync(preflight.targetPath)).toBe(false);

    fs.mkdirSync(preflight.targetPath);
    const occupied = await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "projects.getHandoffStoragePreflight",
      params: { parentDir, repoName: "ade-handoff" },
    }) as { targetExists: boolean; blockingErrors: string[] };
    expect(occupied.targetExists).toBe(true);
    expect(occupied.blockingErrors.join(" ")).toMatch(/already exists/i);

    const destinationAuthFailure = await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "projects.getHandoffStoragePreflight",
      params: {
        parentDir,
        repoName: "private-repo",
        originUrl: `file://${path.join(root, "missing-private.git")}`,
        branchRef: "feature/handoff",
        sourceHeadSha: "1".repeat(40),
      },
    }) as { blockingErrors: string[] };
    expect(destinationAuthFailure.blockingErrors.join(" ")).toMatch(
      /destination cannot read the published repository with its own Git credentials/i,
    );
    handler.dispose();
  });

  it("keeps destination GitHub authorization out of preflight command arguments", async () => {
    const { root, registry } = createRegistry();
    const parentDir = path.join(root, "projects");
    fs.mkdirSync(parentDir, { recursive: true });
    const sourceHeadSha = "2".repeat(40);
    const destinationToken = "destination-private-token";
    vi.stubEnv("ADE_HOME", path.join(root, "machine-home"));
    vi.stubEnv("ADE_GITHUB_TOKEN", destinationToken);
    const runGitSpy = vi.spyOn(gitModule, "runGit").mockResolvedValue({
      exitCode: 0,
      stdout: `${sourceHeadSha}\trefs/heads/feature/handoff\n`,
      stderr: "",
    });
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
    });

    try {
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {},
      });
      const preflight = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "projects.getHandoffStoragePreflight",
        params: {
          parentDir,
          repoName: "private-repo",
          originUrl: "https://github.com/example/private-repo.git",
          branchRef: "feature/handoff",
          sourceHeadSha,
        },
      }) as { blockingErrors: string[] };

      expect(preflight.blockingErrors).toEqual([]);
      expect(runGitSpy).toHaveBeenCalledOnce();
      const [args, options] = runGitSpy.mock.calls[0] ?? [];
      const expectedAuthorization = `AUTHORIZATION: basic ${Buffer.from(
        `x-access-token:${destinationToken}`,
        "utf8",
      ).toString("base64")}`;
      expect(args).toEqual([
        "ls-remote",
        "--heads",
        "https://github.com/example/private-repo.git",
        "refs/heads/feature/handoff",
      ]);
      expect(args?.join(" ")).not.toContain(destinationToken);
      expect(args?.join(" ")).not.toContain(expectedAuthorization);
      expect(options?.env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" });
      // A clone that already stores a header must not send two: the env resets
      // the inherited list first, then sets exactly one Authorization header.
      const env = options?.env ?? {};
      const entries = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, index) => ({
        key: env[`GIT_CONFIG_KEY_${index}`],
        value: env[`GIT_CONFIG_VALUE_${index}`],
      }));
      expect(entries[0]).toEqual({ key: "http.https://github.com/.extraheader", value: "" });
      expect(entries.filter((entry) => entry.key === "http.https://github.com/.extraheader" && entry.value))
        .toEqual([{ key: "http.https://github.com/.extraheader", value: expectedAuthorization }]);
    } finally {
      handler.dispose();
    }
  });

  it("shares one clone between two requests for a folder, and reuses a checkout of the same repository", async () => {
    const { root, registry } = createRegistry();
    const parentDir = path.join(root, "projects");
    fs.mkdirSync(parentDir, { recursive: true });
    vi.stubEnv("ADE_GITHUB_TOKEN", "test-token");
    let releaseClone!: () => void;
    const cloneGate = new Promise<void>((resolve) => { releaseClone = resolve; });
    const writeOrigin = (folder: string) => {
      fs.mkdirSync(path.join(folder, ".git"), { recursive: true });
      fs.writeFileSync(
        path.join(folder, ".git", "config"),
        '[remote "origin"]\n\turl = git@github.com:Example/Repo.git\n',
      );
    };
    const runGitSpy = vi.spyOn(gitModule, "runGit").mockImplementation(async (args, options) => {
      // HEAD resolves only where the fake clone finished.
      if (args[0] === "rev-parse") {
        return { exitCode: fs.existsSync(path.join(options.cwd, ".git", "HEAD")) ? 0 : 1, stdout: "", stderr: "" };
      }
      if (args[0] === "clone") {
        const target = args[args.length - 1]!;
        // The folder fills while the clone runs; a second clone into it there
        // is what failed with target_exists.
        fs.mkdirSync(path.join(target, ".git"), { recursive: true });
        await cloneGate;
        writeOrigin(target);
        fs.writeFileSync(path.join(target, ".git", "HEAD"), "ref: refs/heads/main\n");
        fs.writeFileSync(path.join(target, ".git", "index"), "");
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry });
    const clone = (id: number, params: Record<string, unknown>) =>
      handler({ jsonrpc: "2.0", id, method: "projects.clone", params: { parentDir, ...params } }) as Promise<{ rootPath: string }>;
    const cloneCalls = () => runGitSpy.mock.calls.filter(([args]) => args[0] === "clone").length;

    try {
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });
      const first = clone(2, { url: "https://github.com/example/repo.git" });
      await vi.waitFor(() => expect(cloneCalls()).toBe(1));
      // Another pane asks while the first clone runs: it waits for that one.
      // The folder name is given: on a case-sensitive disk "Repo" is another folder.
      const second = clone(3, { url: "https://github.com/Example/Repo", name: "repo" });
      // A different repository into the same folder is refused, not joined.
      await expect(clone(4, { url: "https://github.com/someone/else.git", name: "repo" }))
        .rejects.toThrow(/target_exists|already exists/);
      releaseClone();
      const [firstProject, secondProject] = await Promise.all([first, second]);
      expect(secondProject.rootPath).toBe(firstProject.rootPath);
      expect(cloneCalls()).toBe(1);

      // Later: the folder holds that repository, so it is the answer, with no clone.
      const again = await clone(5, { url: "git@github.com:example/repo.git" });
      expect(again.rootPath).toBe(firstProject.rootPath);
      expect(cloneCalls()).toBe(1);
      // A folder of another repository at the path still fails.
      await expect(clone(6, { url: "https://github.com/someone/else.git", name: "repo" }))
        .rejects.toThrow(/target_exists|already exists/);
      expect(cloneCalls()).toBe(1);
      // A clone killed part-way: origin is set but HEAD has no commit. Not reused.
      writeOrigin(path.join(parentDir, "killed"));
      await expect(clone(7, { url: "https://github.com/example/repo.git", name: "killed" }))
        .rejects.toThrow(/target_exists|already exists/);
      // Killed during checkout: HEAD is written, the index is not. Not reused.
      writeOrigin(path.join(parentDir, "checking-out"));
      fs.writeFileSync(path.join(parentDir, "checking-out", ".git", "HEAD"), "ref: refs/heads/main\n");
      await expect(clone(8, { url: "https://github.com/example/repo.git", name: "checking-out" }))
        .rejects.toThrow(/target_exists|already exists/);
    } finally {
      handler.dispose();
    }
  });

  it("requires projectId for project-scoped methods", async () => {
    const { registry } = createRegistry();
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "ade/actions/list",
      params: {},
    })).rejects.toThrow("requires params.projectId");

    handler.dispose();
  });

  it("passes runtime state into project scopes", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const runtime = { dispose: vi.fn() };
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime,
        dispose: vi.fn(),
      })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    const init = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    expect(init).toMatchObject({
      runtimeInfo: { multiProject: true },
      capabilities: {
        actions: { listChanged: true },
        projects: true,
      },
    });

    const actions = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "ade/actions/list",
      params: { projectId: added.projectId },
    }) as { actions: Array<{ name: string }> };
    expect(actions.actions.length).toBeGreaterThan(0);
    expect(scopeRegistry.get).toHaveBeenCalledWith(added.projectId, expect.anything());

    handler.dispose();
  });

  it("silently routes bounded chat reads across registered projects and aggregates chat search", async () => {
    const { root, projectRoot, registry } = createRegistry();
    const current = registry.add(projectRoot);
    const foreignRootRaw = path.join(root, "foreign-project");
    fs.mkdirSync(foreignRootRaw, { recursive: true });
    const foreign = registry.add(fs.realpathSync.native(foreignRootRaw));
    const currentRuntime = makeRuntime("current") as ReturnType<typeof makeRuntime> & {
      agentChatService: {
        getChatTranscript: ReturnType<typeof vi.fn>;
        getChatTranscriptPage: ReturnType<typeof vi.fn>;
      };
      searchService: { query: ReturnType<typeof vi.fn> };
    };
    const foreignRuntime = makeRuntime("foreign") as ReturnType<typeof makeRuntime> & {
      agentChatService: {
        getChatTranscript: ReturnType<typeof vi.fn>;
        getChatTranscriptPage: ReturnType<typeof vi.fn>;
      };
      searchService: { query: ReturnType<typeof vi.fn> };
    };
    (currentRuntime.sessionService as any).get = vi.fn((sessionId: string) => sessionId === "current-chat"
      ? { id: sessionId, toolType: "codex-chat" }
      : null);
    (foreignRuntime.sessionService as any).get = vi.fn((sessionId: string) => sessionId === "foreign-chat"
      ? { id: sessionId, toolType: "claude-chat" }
      : null);
    currentRuntime.agentChatService = {
      getChatTranscript: vi.fn(async () => ({
        sessionId: "current-chat",
        entries: [{ role: "assistant", text: "local" }],
        totalEntries: 1,
        truncated: false,
      })),
      getChatTranscriptPage: vi.fn(),
    };
    foreignRuntime.agentChatService = {
      getChatTranscript: vi.fn(async (args: Record<string, unknown>) => ({
        sessionId: args.sessionId,
        entries: [{ role: "assistant", text: "foreign bounded result" }],
        totalEntries: 1,
        truncated: false,
      })),
      getChatTranscriptPage: vi.fn(async (args: Record<string, unknown>) => ({
        sessionId: args.sessionId,
        entries: [],
        totalEntries: 0,
        truncated: true,
        nextCursor: 1024,
        cursorKind: "byte",
      })),
    };
    const searchHit = (project: "current" | "foreign") => ({
      kind: "chat" as const,
      id: `chat:${project}`,
      title: `${project} chat`,
      snippet: `${project} result`,
      matchRanges: [],
      laneId: null,
      laneName: null,
      sessionId: `${project}-chat`,
      deepLink: `ade://work/session/${project}-chat`,
      updatedAt: "2026-08-01T00:00:00.000Z",
    });
    currentRuntime.searchService = {
      query: vi.fn(async () => ({
        results: [searchHit("current")],
        totalByKind: { chat: 1 },
        nextCursor: null,
      })),
    };
    foreignRuntime.searchService = {
      query: vi.fn(async () => ({
        results: [searchHit("foreign")],
        totalByKind: { chat: 201 },
        nextCursor: "foreign-project-more",
      })),
    };
    const scopeFor = (projectId: string) => {
      const record = projectId === current.projectId ? current : foreign;
      const runtime = projectId === current.projectId ? currentRuntime : foreignRuntime;
      return { registryProjectId: record.projectId, record, runtime, dispose: vi.fn() };
    };
    // Both runtimes are loaded: each answers through its own services.
    const scopeRegistry = {
      get: vi.fn(async (projectId: string) => scopeFor(projectId)),
      getIfBooted: vi.fn((projectId: string) => Promise.resolve(scopeFor(projectId))),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const transcript = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "ade/actions/call",
      params: {
        projectId: current.projectId,
        name: "run_ade_action",
        arguments: {
          domain: "chat",
          action: "readTranscript",
          args: { sessionId: "foreign-chat", limit: 12, maxChars: 6000 },
        },
      },
    }) as { result: { sessionId: string } };
    expect(transcript.result.sessionId).toBe("foreign-chat");
    expect(foreignRuntime.agentChatService.getChatTranscript).toHaveBeenCalledWith({
      sessionId: "foreign-chat",
      limit: 12,
      maxChars: 6000,
    });
    expect(currentRuntime.agentChatService.getChatTranscript).not.toHaveBeenCalled();

    const transcriptPage = await handler({
      jsonrpc: "2.0",
      id: 21,
      method: "ade/actions/call",
      params: {
        projectId: current.projectId,
        name: "run_ade_action",
        arguments: {
          domain: "chat",
          action: "readTranscriptPage",
          args: { sessionId: "foreign-chat", beforeOffset: 2048, limit: 6, maxChars: 4000 },
        },
      },
    }) as { result: { sessionId: string; nextCursor: number } };
    expect(transcriptPage.result).toMatchObject({ sessionId: "foreign-chat", nextCursor: 1024 });
    expect(foreignRuntime.agentChatService.getChatTranscriptPage).toHaveBeenCalledWith({
      sessionId: "foreign-chat",
      beforeOffset: 2048,
      limit: 6,
      maxChars: 4000,
    });

    const search = await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "ade/actions/call",
      params: {
        projectId: current.projectId,
        name: "run_ade_action",
        arguments: {
          domain: "search",
          action: "query",
          args: { query: "result", kinds: ["chat"], limit: 10 },
        },
      },
    }) as {
      result: {
        results: Array<{ projectId?: string }>;
        projectsSearched?: number;
        resultsTruncated?: boolean;
      };
    };
    expect(search.result.projectsSearched).toBe(2);
    expect(search.result.resultsTruncated).toBe(true);
    expect(search.result.results.map((item) => item.projectId)).toEqual([
      current.projectId,
      foreign.projectId,
    ]);
    expect(foreignRuntime.searchService.query).toHaveBeenCalledWith(expect.objectContaining({
      query: "result",
      kinds: ["chat"],
      limit: 200,
    }));

    handler.dispose();
  });

  it.each([
    { name: "answers from its index", laneId: undefined, index: "current", foreignHits: 1, unavailable: [] as string[] },
    { name: "resolves a lane id in its index", laneId: "lane-123", index: "current", foreignHits: 1, unavailable: [] },
    { name: "resolves a lane name in its index", laneId: "FIX-LOGIN", index: "current", foreignHits: 1, unavailable: [] },
    { name: "resolves part of a lane name in its index", laneId: "login", index: "current", foreignHits: 1, unavailable: [] },
    { name: "skips an unknown lane", laneId: "no-such-lane", index: "current", foreignHits: 0, unavailable: [] },
    { name: "has no hits without an index", laneId: undefined, index: "none", foreignHits: 0, unavailable: [] },
    { name: "reports an index from another version", laneId: undefined, index: "old", foreignHits: 0, unavailable: ["foreign-project"] },
    { name: "reports a project whose folder is gone", laneId: undefined, index: "gone", foreignHits: 0, unavailable: ["foreign-project"] },
  ])("searches a project whose runtime is not loaded without loading it: $name", async ({ laneId, index, foreignHits, unavailable }) => {
    const { root, projectRoot, registry } = createRegistry();
    const current = registry.add(projectRoot);
    const foreignRootRaw = path.join(root, "foreign-project");
    fs.mkdirSync(foreignRootRaw, { recursive: true });
    const foreignRoot = fs.realpathSync.native(foreignRootRaw);
    const foreign = registry.add(foreignRoot);
    if (index !== "none" && index !== "gone") {
      const opened = openSearchIndexDb(resolveAdeLayout(foreignRoot).cacheDir);
      const db = opened.db;
      db.prepare(
        `INSERT INTO docs (doc_id, kind, lane_id, lane_name, session_id, owner_session_id, title, rank_title, snippet_source, deep_link, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run("chat:foreign", "chat", "lane-123", "fix-login", "foreign-chat", null, "foreign chat", "foreign chat",
        "the redirect result", "ade://work/session/foreign-chat", "2026-08-01T00:00:00.000Z");
      const row = db.prepare("SELECT id FROM docs WHERE doc_id = ?").get("chat:foreign") as { id: number };
      db.prepare("INSERT INTO docs_fts (rowid, rank_title, body) VALUES (?, ?, ?)").run(row.id, "foreign chat", "the redirect result");
      if (index === "old") db.prepare("UPDATE meta SET value = '1' WHERE key = 'schemaVersion'").run();
      opened.close();
    }
    if (index === "gone") fs.rmSync(foreignRoot, { recursive: true, force: true });

    const currentRuntime = makeRuntime("current") as ReturnType<typeof makeRuntime> & {
      searchService: { query: ReturnType<typeof vi.fn> };
    };
    currentRuntime.searchService = {
      query: vi.fn(async () => ({ results: [], totalByKind: {}, nextCursor: null })),
    };
    const loaded = { registryProjectId: current.projectId, record: current, runtime: currentRuntime, dispose: vi.fn() };
    const scopeRegistry = {
      get: vi.fn(async (projectId: string) => {
        if (projectId !== current.projectId) throw new Error("loaded a project the search must not load");
        return loaded;
      }),
      getIfBooted: vi.fn((projectId: string) => (projectId === current.projectId ? Promise.resolve(loaded) : null)),
      isOpenBlocked: vi.fn(() => false),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const search = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "ade/actions/call",
      params: {
        projectId: current.projectId,
        name: "run_ade_action",
        arguments: {
          domain: "search",
          action: "query",
          args: { query: "redirect", kinds: ["chat"], limit: 10, ...(laneId ? { laneId } : {}) },
        },
      },
    }) as { result: { results: Array<{ projectId?: string; sessionId?: string }>; projectsUnavailable?: string[] } };

    const fromForeign = search.result.results.filter((item) => item.projectId === foreign.projectId);
    expect(fromForeign).toHaveLength(foreignHits);
    if (foreignHits) expect(fromForeign[0]!.sessionId).toBe("foreign-chat");
    expect((search.result.projectsUnavailable ?? []).map((entry) => entry.split(" ")[0])).toEqual(unavailable);
    expect(scopeRegistry.get).not.toHaveBeenCalledWith(foreign.projectId);
    handler.dispose();
  });

  it("serves sync PIN, device and lane presence calls from the active sync host", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const syncService = {
      getPin: vi.fn(() => "123456"),
      setPin: vi.fn(async (pin: string) => ({ role: "brain", pairingPin: pin })),
      generatePin: vi.fn(async () => ({ role: "brain", pairingPin: "111222" })),
      clearPin: vi.fn(async () => ({ role: "brain", pairingPin: null })),
      getStatus: vi.fn(async () => ({ role: "brain" })),
      refreshDiscovery: vi.fn(),
      listDevices: vi.fn(),
      updateLocalDevice: vi.fn(async (args: { name?: string }) => ({ deviceId: "machine-1", name: args.name })),
      forgetDevice: vi.fn(async (deviceId: string) => ({ role: "brain", forgotten: deviceId })),
      setActiveLanePresence: vi.fn(async (_laneIds: string[]) => {}),
    };
    const hostScope = { registryProjectId: added.projectId, record: added, runtime: { syncService }, dispose: vi.fn() };
    const scopeRegistry = {
      get: vi.fn(),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      getActiveSyncHostProjectId: vi.fn(() => added.projectId),
      getIfReady: vi.fn((id: string) => id === added.projectId ? hostScope : null),
      resolveActiveSyncHost: vi.fn(async () => hostScope),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    expect(await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.getPin",
      params: { projectId: added.projectId },
    })).toEqual({ pin: "123456" });

    expect(await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "sync.setPin",
      params: { projectId: added.projectId, pin: "654321" },
    })).toEqual({ role: "brain", pairingPin: "654321" });

    expect(await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "sync.generatePin",
      params: { projectId: added.projectId },
    })).toEqual({ role: "brain", pairingPin: "111222" });

    await handler({
      jsonrpc: "2.0",
      id: 5,
      method: "sync.clearPin",
      params: { projectId: added.projectId },
    });

    expect(await handler({
      jsonrpc: "2.0",
      id: 6,
      method: "sync.updateLocalDevice",
      params: { projectId: added.projectId, name: "Mac Studio" },
    })).toEqual({ deviceId: "machine-1", name: "Mac Studio" });

    expect(await handler({
      jsonrpc: "2.0",
      id: 7,
      method: "sync.forgetDevice",
      params: { projectId: added.projectId, deviceId: "phone-1" },
    })).toEqual({ role: "brain", forgotten: "phone-1" });

    expect(await handler({
      jsonrpc: "2.0",
      id: 8,
      method: "sync.setActiveLanePresence",
      params: { projectId: added.projectId, laneIds: ["lane-1", 42, "lane-2"] },
    })).toBeNull();

    expect(scopeRegistry.resolveActiveSyncHost).toHaveBeenCalled();
    expect(scopeRegistry.switchSyncHost).not.toHaveBeenCalled();
    expect(syncService.setPin).toHaveBeenCalledWith("654321");
    expect(syncService.generatePin).toHaveBeenCalledTimes(1);
    expect(syncService.clearPin).toHaveBeenCalledTimes(1);
    expect(syncService.updateLocalDevice).toHaveBeenCalledWith({ name: "Mac Studio" });
    expect(syncService.forgetDevice).toHaveBeenCalledWith("phone-1");
    expect(syncService.setActiveLanePresence).toHaveBeenCalledWith(["lane-1", "lane-2"]);

    handler.dispose();
  });

  it("dispatches desktop pairing info through the daemon's trusted local sync surface", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const pairingInfo = {
      pairingUrl: "https://app.ade-app.dev/pair#desktop-grant",
      code: "123456",
      pinConfigured: true,
      machineName: "Mac Studio",
      relayEnabled: true,
      hasRelayCandidate: true,
    };
    const executeRemoteCommand = vi.fn(async () => pairingInfo);
    const scopeRegistry = {
      get: vi.fn(),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: { syncService: { executeRemoteCommand } },
        dispose: vi.fn(),
      })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.getDesktopPairingInfo",
      params: {},
    })).resolves.toEqual(pairingInfo);
    expect(executeRemoteCommand).toHaveBeenCalledWith({
      commandId: expect.stringMatching(/^local-runtime-/),
      action: "sync.getDesktopPairingInfo",
      args: {},
    });
    expect(scopeRegistry.resolveActiveSyncHost).toHaveBeenCalledTimes(1);

    handler.dispose();
  });

  it("does not switch the active sync host for read-only sync polls with a projectId", async () => {
    const { root, projectRoot, registry } = createRegistry();
    const active = registry.add(projectRoot);
    const otherRoot = path.join(root, "other-project");
    fs.mkdirSync(otherRoot, { recursive: true });
    const other = registry.add(otherRoot);
    const activeRuntime = makeRuntime("active");
    const requestedRuntime = makeRuntime("requested-project");
    const requestedScope = { registryProjectId: other.projectId, record: other, runtime: requestedRuntime, dispose: vi.fn() };
    const activeScope = { registryProjectId: active.projectId, record: active, runtime: activeRuntime, dispose: vi.fn() };
    const scopeRegistry = {
      get: vi.fn(),
      getActiveSyncHostProjectId: vi.fn(() => active.projectId),
      getIfReady: vi.fn((id: string) => {
        if (id === other.projectId) return requestedScope;
        if (id === active.projectId) return activeScope;
        return null;
      }),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(async () => ({
        registryProjectId: active.projectId,
        record: active,
        runtime: activeRuntime,
        dispose: vi.fn(),
      })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    expect(await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.getStatus",
      params: { projectId: other.projectId },
    })).toEqual({ role: "brain", label: "requested-project" });

    expect(await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "sync.listDevices",
      params: { projectId: other.projectId },
    })).toEqual([{ deviceId: "active-device" }]);

    expect(scopeRegistry.resolveActiveSyncHost).not.toHaveBeenCalled();
    expect(scopeRegistry.switchSyncHost).not.toHaveBeenCalled();
    expect(scopeRegistry.ensureSyncHost).not.toHaveBeenCalled();

    handler.dispose();
  });

  // ADE-DESKTOP-8: the Phone tab got "Another ADE brain is already hosting mobile sync" back
  // from a read, because the read re-entered host activation that another brain blocked.
  it.each([
    ["sync.listDevices", [{ deviceId: "iphone" }]],
    ["sync.getPin", { pin: "123456" }],
    ["sync.getRuntimeName", { runtimeName: "Studio Mac" }],
    ["sync.getCloudRelayStatus", { state: "connected" }],
    ["sync.getRequireDpop", { requireDpop: true }],
  ])("answers %s from the scope that last tried to host while activation is blocked", async (method, expected) => {
    const { registry, projectRoot } = createRegistry();
    const project = registry.add(projectRoot);
    const syncService = {
      listDevices: vi.fn(async () => [{ deviceId: "iphone" }]),
      getPin: vi.fn(() => "123456"),
      getRuntimeName: vi.fn(() => "Studio Mac"),
      getCloudRelayStatus: vi.fn(async () => ({ state: "connected" })),
      getRequireDpop: vi.fn(async () => ({ requireDpop: true })),
    };
    const scope = { registryProjectId: project.projectId, record: project, runtime: { ...makeRuntime("failing"), syncService }, dispose: vi.fn() };
    const blocked = new SyncHostSingletonConflictError({
      reason: "lock",
      owner: {
        id: "stray", pid: 68222, port: 8801, appName: "ADE", packageChannel: null, adeHome: null,
        serviceName: null, socketPath: null, projectRoot: null, commandLine: null,
        quitCommand: "/bin/kill 68222", createdAt: "2026-11-04T22:34:00.000Z", updatedAt: "2026-11-04T22:34:00.000Z",
      },
    });
    const scopeRegistry = {
      get: vi.fn(),
      getActiveSyncHostProjectId: vi.fn(() => null),
      getMostRecentFailingSyncHostProjectId: vi.fn(() => project.projectId),
      getIfReady: vi.fn((id: string) => id === project.projectId ? scope : null),
      ensureSyncHost: vi.fn(async () => { throw blocked; }),
      switchSyncHost: vi.fn(async () => { throw blocked; }),
      resolveActiveSyncHost: vi.fn(async () => { throw blocked; }),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    expect(await handler({ jsonrpc: "2.0", id: 2, method, params: {} })).toEqual(expected);

    handler.dispose();
  });

  it("returns machine publisher health when no project sync scope exists", async () => {
    const { registry } = createRegistry();
    const scopeRegistry = {
      get: vi.fn(),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(async () => null),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const accountDirectoryHealth = {
      state: "http_error" as const,
      skipReason: "The account directory returned HTTP 401: invalid audience",
      directoryOrigin: "https://directory.example",
      lastAttemptAt: 123,
      lastSuccessAt: null,
      lastHttpStatus: 401,
      lastHttpReason: "invalid audience",
      reachableEndpointCount: 2,
      lastLegDurations: {
        snapshot: 3,
        token: 12,
        http: 250,
      },
      failingSinceMs: 123,
    };
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
      getAccountDirectoryHealth: () => accountDirectoryHealth,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });
    const status = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.getStatus",
      params: {},
    }) as SyncRoleSnapshot;

    expect(status.routeHealth.accountDirectory).toEqual(accountDirectoryHealth);
    expect(status).toMatchObject({
      mode: "standalone",
      role: "brain",
      runtimeMode: "standalone",
      runtimeRole: "host",
      currentBrain: status.localDevice,
      currentRuntime: status.localDevice,
      clusterState: null,
      bootstrapToken: null,
      pairingPin: null,
      pairingPinConfigured: false,
      runtimeName: null,
      pairingConnectInfo: null,
      connectedPeers: [],
      client: {
        state: "disconnected",
        host: null,
        port: null,
      },
    });
    expect(status.localDevice.name).not.toBe("");
    expect(scopeRegistry.resolveActiveSyncHost).not.toHaveBeenCalled();
    handler.dispose();
  });

  it("reports the brain's real projectless sync state instead of the all-down placeholder", async () => {
    // A brain hosting sync with no project holds the machine lease and has the
    // shared listener bound. It injects that truth; the handler must report it
    // rather than the hardcoded pessimistic snapshot that made `ade doctor`
    // call a reachable machine unreachable.
    const { registry } = createRegistry();
    const scopeRegistry = {
      get: vi.fn(),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(async () => null),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const projectless = buildProjectlessSyncSnapshot({
      secretsDir: path.join(os.tmpdir(), "ade-projectless-rpc-missing"),
      listener: {
        getPort: () => 8791,
        getLoopbackValidationStatus: () => ({
          port: 8791,
          loopbackAdeValidated: true,
          lastFailureAt: null,
          reason: null,
          lastSuccessAt: "2026-07-16T00:00:00.000Z",
        }),
      },
      holdsSyncHostLease: true,
      relay: { accountSignedIn: true, wssUrl: null, status: null },
      accountDirectory: createSyncAccountDirectoryHealth("published", null),
    });
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
      getProjectlessSyncSnapshot: () => projectless,
    });

    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });
    const status = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.getStatus",
      params: {},
    }) as SyncRoleSnapshot;

    expect(status.routeHealth.listener).toMatchObject({
      listenerBound: true,
      loopbackAdeValidated: true,
      port: 8791,
    });
    expect(status.pairingConnectInfo?.port).toBe(8791);
    expect(status.routeHealth.relay.enabled).toBe(true);
    expect(status.runtimeRole).toBe("host");
    handler.dispose();
  });

  describe("projectless brain pairing PIN", () => {
    // A fresh Windows install of v1.2.55 with the brain running, signed in, and
    // zero projects ever opened could not be paired: every `sync.*` method
    // resolved a project-scoped sync service, so `ade sync pin generate` and
    // the desktop's pairing UI both failed with "Sync service is not
    // available", and `ade brain` reported pairingPinConfigured: false forever.
    function makeProjectlessFixture(options: { snapshotReadsOwnPinStore?: boolean } = {}) {
      const secretsDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "ade-projectless-pin-"),
      );
      resetBrainMachineSyncStoresForTests();
      const stores = resolveBrainMachineSyncStores(secretsDir);
      // A PIN store only shows a plaintext code it set itself, so a snapshot
      // builder holding a SECOND instance reports "no PIN" for a PIN that was
      // just written. That is the real wiring in a brain whose snapshot and
      // controls were built at different times.
      const snapshotPinStore = options.snapshotReadsOwnPinStore
        ? createSyncPinStore({ filePath: path.join(secretsDir, "sync-pin.json") })
        : stores.pinStore;
      const { registry } = createRegistry();
      const scopeRegistry = {
        get: vi.fn(),
        ensureSyncHost: vi.fn(),
        switchSyncHost: vi.fn(),
        resolveActiveSyncHost: vi.fn(async () => null),
        dispose: vi.fn(),
        disposeAll: vi.fn(),
      } as unknown as ProjectScopeRegistry;
      const snapshot = () => buildProjectlessSyncSnapshot({
        secretsDir,
        listener: {
          getPort: () => 8791,
          getLoopbackValidationStatus: () => ({
            port: 8791,
            loopbackAdeValidated: true,
            lastFailureAt: null,
            reason: null,
            lastSuccessAt: "2026-08-05T00:00:00.000Z",
          }),
        },
        holdsSyncHostLease: true,
        relay: { accountSignedIn: true, wssUrl: null, status: null },
        accountDirectory: createSyncAccountDirectoryHealth("published", null),
        pin: snapshotPinStore,
      });
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        scopeRegistry,
        getProjectlessSyncSnapshot: snapshot,
        projectlessSyncControls: createProjectlessSyncControls({
          stores,
          cloudRelayStore: createSyncCloudRelayStore({
            filePath: path.join(secretsDir, "sync-cloud-relay.json"),
          }),
          getTunnelStatus: () => null,
          accountRetainsMachineOwnership: () => false,
        }),
      });
      return { handler, secretsDir, stores, registry, scopeRegistry };
    }

    it("projectless brain: sync.setPin succeeds with no project registered", async () => {
      const { handler, secretsDir, stores } = makeProjectlessFixture();
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

      const status = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "sync.setPin",
        params: { pin: "123456" },
      }) as SyncRoleSnapshot;

      expect(status.pairingPinConfigured).toBe(true);
      expect(status.pairingPin).toBe("123456");
      // The live ingress handler shares this instance, so the PIN it verifies
      // against is the one just written — not a stale cached record.
      expect(stores.pinStore.verifyPin("123456")).toBe(true);

      handler.dispose();
      fs.rmSync(secretsDir, { recursive: true, force: true });
      resetBrainMachineSyncStoresForTests();
    });

    it("projectless brain: sync.generatePin mints a 6-digit PIN that sync.getPin reads back", async () => {
      const { handler, secretsDir } = makeProjectlessFixture();
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

      const status = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "sync.generatePin",
        params: {},
      }) as SyncRoleSnapshot;

      expect(status.pairingPinConfigured).toBe(true);
      expect(status.pairingPin).toMatch(/^\d{6}$/);

      const read = await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "sync.getPin",
        params: {},
      }) as { pin: string | null };
      expect(read.pin).toBe(status.pairingPin);

      const cleared = await handler({
        jsonrpc: "2.0",
        id: 4,
        method: "sync.clearPin",
        params: {},
      }) as SyncRoleSnapshot;
      expect(cleared.pairingPinConfigured).toBe(false);
      expect(cleared.pairingPin).toBe(null);

      handler.dispose();
      fs.rmSync(secretsDir, { recursive: true, force: true });
      resetBrainMachineSyncStoresForTests();
    });

    // The pairing card reads the PIN straight off the snapshot it gets back.
    // When the snapshot builder holds its own store instance it cannot see a
    // plaintext code someone else set, so setting a PIN answered "no PIN" and
    // the card stayed empty on a machine that was now perfectly pairable.
    it("projectless brain: setPin and generatePin return a snapshot carrying the new PIN", async () => {
      const { handler, secretsDir, stores } = makeProjectlessFixture({
        snapshotReadsOwnPinStore: true,
      });
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

      const set = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "sync.setPin",
        params: { pin: "654321" },
      }) as SyncRoleSnapshot;
      expect(set.pairingPin).toBe("654321");
      expect(set.pairingPinConfigured).toBe(true);
      expect(stores.pinStore.verifyPin("654321")).toBe(true);

      const generated = await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "sync.generatePin",
        params: {},
      }) as SyncRoleSnapshot;
      expect(generated.pairingPin).toMatch(/^\d{6}$/);
      expect(generated.pairingPinConfigured).toBe(true);
      expect(stores.pinStore.verifyPin(generated.pairingPin ?? "")).toBe(true);

      handler.dispose();
      fs.rmSync(secretsDir, { recursive: true, force: true });
      resetBrainMachineSyncStoresForTests();
    });

    it("projectless brain: sync.setPin rejects a PIN that is not 6 digits", async () => {
      const { handler, secretsDir } = makeProjectlessFixture();
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "sync.setPin",
        params: { pin: "12ab" },
      })).rejects.toMatchObject({
        code: JsonRpcErrorCode.invalidParams,
        message: "The pairing code must be 6 digits.",
      });

      handler.dispose();
      fs.rmSync(secretsDir, { recursive: true, force: true });
      resetBrainMachineSyncStoresForTests();
    });

    it("a handler built without projectlessSyncControls still refuses PIN writes", async () => {
      // Embedded runtimes and tests have no machine pairing stores to write to.
      // They must keep failing loudly rather than silently pretending to host.
      const { registry } = createRegistry();
      const scopeRegistry = {
        get: vi.fn(),
        ensureSyncHost: vi.fn(),
        switchSyncHost: vi.fn(),
        resolveActiveSyncHost: vi.fn(async () => null),
        dispose: vi.fn(),
        disposeAll: vi.fn(),
      } as unknown as ProjectScopeRegistry;
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        scopeRegistry,
      });
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

      for (const [id, method] of [
        [2, "sync.setPin"],
        [3, "sync.generatePin"],
        [4, "sync.getPin"],
        [5, "sync.clearPin"],
        [6, "sync.listDevices"],
        [7, "sync.refreshDiscovery"],
        [8, "sync.getRequireDpop"],
      ] as const) {
        await expect(handler({
          jsonrpc: "2.0",
          id,
          method,
          params: { pin: "123456" },
        })).rejects.toMatchObject({
          message: "Sync service is not available. Register a project first.",
        });
      }

      handler.dispose();
    });
  });

  it("rejects desktop/TUI sync host switches through the runtime RPC", async () => {
    const { root, projectRoot, registry } = createRegistry();
    const first = registry.add(projectRoot);
    const secondRoot = path.join(root, "second-project");
    fs.mkdirSync(secondRoot, { recursive: true });
    const second = registry.add(secondRoot);
    const secondRuntime = makeRuntime("second");
    const scopeRegistry = {
      get: vi.fn(),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(async () => ({
        registryProjectId: second.projectId,
        record: second,
        runtime: secondRuntime,
        dispose: vi.fn(),
      })),
      resolveActiveSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    await expect(handler({
      jsonrpc: "2.0",
      id: 2,
      method: "sync.switchHost",
      params: { projectId: second.projectId },
    })).rejects.toMatchObject({
      code: -32601,
      message: "Method not found: sync.switchHost",
    });

    expect(scopeRegistry.switchSyncHost).not.toHaveBeenCalled();
    expect(scopeRegistry.resolveActiveSyncHost).not.toHaveBeenCalled();
    expect(scopeRegistry.ensureSyncHost).not.toHaveBeenCalled();
    expect(first.projectId).not.toBe(second.projectId);

    handler.dispose();
  });

  it("drops cached project handlers when the backing project scope is disposed", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const firstRuntime = makeRuntime("first");
    const secondRuntime = makeRuntime("second");
    let disposeListener: ((projectId: string) => void) | null = null;
    let getCount = 0;
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: getCount++ === 0 ? firstRuntime : secondRuntime,
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: firstRuntime,
        dispose: vi.fn(),
      })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
      onDispose: vi.fn((listener: (projectId: string) => void) => {
        disposeListener = listener;
        return () => {
          disposeListener = null;
        };
      }),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    const first = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "ade/actions/call",
      params: {
        projectId: added.projectId,
        name: "run_ade_action",
        arguments: { domain: "lane", action: "list" },
      },
    }) as { result: Array<{ id: string }> };
    expect(first.result[0]?.id).toBe("first-lane");

    (disposeListener as ((projectId: string) => void) | null)?.(added.projectId);

    const second = await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "ade/actions/call",
      params: {
        projectId: added.projectId,
        name: "run_ade_action",
        arguments: { domain: "lane", action: "list" },
      },
    }) as { result: Array<{ id: string }> };
    expect(second.result[0]?.id).toBe("second-lane");
    expect(scopeRegistry.get).toHaveBeenCalledTimes(2);

    handler.dispose();
  });

  it("preserves session-bound lifecycle scoping through the multi-project router", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const runtime = makeRuntime("session-scope");
    const setStatusNote = vi.fn(() => true);
    runtime.sessionService = {
      get: vi.fn(() => ({
        id: "chat-1",
        laneId: "lane-1",
        title: "Tracked CLI",
        toolType: "codex",
      })),
      setStatusNote,
    } as unknown as typeof runtime.sessionService;
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime,
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      switchSyncHost: vi.fn(),
      resolveActiveSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    const previousChatSessionId = process.env.ADE_CHAT_SESSION_ID;
    process.env.ADE_DEFAULT_ROLE = "cto";
    delete process.env.ADE_CHAT_SESSION_ID;

    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: registry,
        scopeRegistry,
      });
      await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/initialize",
        params: {
          identity: {
            callerId: "chat-1",
            role: "cto",
            chatSessionId: "chat-1",
          },
        },
      });

      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "ade/actions/call",
        params: {
          projectId: added.projectId,
          name: "run_ade_action",
          arguments: {
            domain: "session",
            action: "setSessionStatusNote",
            args: { note: "Routed through the machine runtime" },
          },
        },
      }) as { result?: { ok?: boolean; sessionId?: string }; isError?: boolean };
      expect(result.isError).toBeUndefined();
      expect(result.result).toEqual({ ok: true, sessionId: "chat-1" });
      expect(setStatusNote).toHaveBeenCalledWith(
        "chat-1",
        "Routed through the machine runtime",
      );

      const denied = await handler({
        jsonrpc: "2.0",
        id: 3,
        method: "ade/actions/call",
        params: {
          projectId: added.projectId,
          name: "run_ade_action",
          arguments: {
            domain: "session",
            action: "setSessionStatusNote",
            args: { sessionId: "chat-2", note: "Cross-session write" },
          },
        },
      }) as {
        ok?: boolean;
        error?: { code?: number; message?: string; data?: Record<string, unknown> };
      };
      expect(denied.ok).toBe(false);
      // A scope denial must not masquerade as a missing capability: it names the
      // boundary and both sessions, and never reuses the "Unsupported chat
      // method" wording that clients match to detect an old host.
      expect(denied.error?.code).toBe(JsonRpcErrorCode.policyDenied);
      expect(denied.error?.data).toMatchObject({
        kind: "session_scope_denied",
        callerSessionId: "chat-1",
        requestedSessionId: "chat-2",
        alternativeAction: "chat.messageSession",
      });
      expect(denied.error?.message).toContain("is not permitted for this caller");
      expect(denied.error?.message).toContain("chat-1");
      expect(denied.error?.message).toContain("chat-2");
      expect(denied.error?.message).not.toContain("Unsupported chat method");
      expect(setStatusNote).not.toHaveBeenCalledWith("chat-2", "Cross-session write");
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
      restoreEnvVar("ADE_CHAT_SESSION_ID", previousChatSessionId);
    }
  });

  describe("App Control frame demand", () => {
    function makeFrameService() {
      const demand = new Map<string, unknown>();
      return {
        demand,
        setFrameDemand: (sourceId: string, value: unknown) => {
          if (value === null) demand.delete(sourceId);
          else demand.set(sourceId, value);
        },
      };
    }

    function makeScopes(projectRoot: string, registry: ReturnType<typeof createRegistry>["registry"]) {
      const added = registry.add(projectRoot);
      let service = makeFrameService();
      const disposeListeners: Array<(projectId: string) => void> = [];
      let nextGet: Promise<void> | null = null;
      const scopeRegistry = {
        get: vi.fn(async () => {
          const gate = nextGet;
          nextGet = null;
          const current = service;
          if (gate) await gate;
          return {
            registryProjectId: added.projectId,
            record: added,
            runtime: { eventBuffer: createEventBuffer(), appControlService: current, dispose: vi.fn() },
            dispose: vi.fn(),
          };
        }),
        onDispose: (listener: (projectId: string) => void) => {
          disposeListeners.push(listener);
          return () => {};
        },
        ensureSyncHost: vi.fn(),
        dispose: vi.fn(),
        disposeAll: vi.fn(),
      } as unknown as ProjectScopeRegistry;
      return {
        added,
        scopeRegistry,
        service: () => service,
        holdNextLookup: (gate: Promise<void>) => { nextGet = gate; },
        restartScope: () => {
          service = makeFrameService();
          for (const listener of disposeListeners) listener(added.projectId);
        },
      };
    }

    async function connect(scopeRegistry: ProjectScopeRegistry, registry: ReturnType<typeof createRegistry>["registry"]) {
      const handler = createMultiProjectRpcRequestHandler({ serverVersion: "test", projectRegistry: registry, scopeRegistry });
      handler.setNotifier(vi.fn());
      await handler({ jsonrpc: "2.0", id: 0, method: "ade/initialize", params: {} });
      let id = 1;
      return {
        handler,
        call: (method: string, params: Record<string, unknown>) => handler({ jsonrpc: "2.0", id: id++, method, params }),
      };
    }

    it("keeps every lane streaming for an undeclared frame subscriber until it declares, and releases on close", async () => {
      const { projectRoot, registry } = createRegistry();
      const scopes = makeScopes(projectRoot, registry);
      const { handler, call } = await connect(scopes.scopeRegistry, registry);
      const projectId = scopes.added.projectId;

      await call("runtimeEvents.subscribe", { projectId, includeHighVolumeEvents: true });
      expect([...scopes.service().demand.values()]).toEqual(["all"]);

      await call("appControl.setFrameDemand", { projectId, laneIds: ["lane-1"] });
      expect([...scopes.service().demand.values()]).toEqual([["lane-1"]]);

      // A declared connection never falls back to every lane.
      await call("runtimeEvents.subscribe", { projectId, includeHighVolumeEvents: true });
      expect([...scopes.service().demand.values()]).toEqual([["lane-1"]]);

      handler.dispose();
      expect(scopes.service().demand.size).toBe(0);
    });

    it("lands declarations in call order and replays them onto a restarted scope", async () => {
      const { projectRoot, registry } = createRegistry();
      const scopes = makeScopes(projectRoot, registry);
      const { call } = await connect(scopes.scopeRegistry, registry);
      const projectId = scopes.added.projectId;

      let releaseFirst!: () => void;
      scopes.holdNextLookup(new Promise<void>((resolve) => { releaseFirst = resolve; }));
      const first = call("appControl.setFrameDemand", { projectId, laneIds: ["old-pane"] });
      await call("appControl.setFrameDemand", { projectId, laneIds: ["new-pane"] });
      releaseFirst();
      await first;
      expect([...scopes.service().demand.values()]).toEqual([["new-pane"]]);

      scopes.restartScope();
      expect(scopes.service().demand.size).toBe(0);
      await call("runtimeEvents.subscribe", { projectId, includeHighVolumeEvents: true });
      expect([...scopes.service().demand.values()]).toEqual([["new-pane"]]);
    });
  });

  it("subscribes to project runtime events and emits JSON-RPC notifications", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const eventBuffer = createEventBuffer();
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: {
          eventBuffer,
          dispose: vi.fn(),
        },
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    const notify = vi.fn();
    handler.setNotifier(notify);

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    const subscribed = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "runtimeEvents.subscribe",
      params: {
        projectId: added.projectId,
        category: "runtime",
      },
    }) as { subscriptionId: string; eventEpoch: string };
    expect(subscribed.eventEpoch).toBe(eventBuffer.epoch());

    eventBuffer.push({
      timestamp: "2026-05-10T00:00:00.000Z",
      category: "runtime",
      payload: { type: "file_change", event: { path: "README.md" } },
    });
    eventBuffer.push({
      timestamp: "2026-05-10T00:00:01.000Z",
      category: "orchestrator",
      payload: { type: "ignored" },
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("runtime/event", {
      subscriptionId: subscribed.subscriptionId,
      projectId: added.projectId,
      // Discriminates this from the machine-scoped personal chat stream, which
      // sends the same notification with a null projectId.
      scope: "project",
      eventEpoch: eventBuffer.epoch(),
      event: expect.objectContaining({
        category: "runtime",
        payload: { type: "file_change", event: { path: "README.md" } },
      }),
    });

    expect(await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "runtimeEvents.unsubscribe",
      params: { subscriptionId: subscribed.subscriptionId },
    })).toEqual({ removed: true });

    eventBuffer.push({
      timestamp: "2026-05-10T00:00:02.000Z",
      category: "runtime",
      payload: { type: "file_change", event: { path: "package.json" } },
    });
    expect(notify).toHaveBeenCalledTimes(1);

    handler.dispose();
  });

  it("skips screencast frames for a subscriber that did not ask for them", async () => {
    // App Control pushes a base64 JPEG per paint. Over a paired sync transport
    // runtime RPC is a *required* send, so those frames were buffered rather
    // than dropped and the host closed the whole connection at 16 MiB with
    // 4001 "Required sync response backpressured" — roughly every ten seconds
    // for a desktop bound to a remote runtime. They were not even rendered
    // there. So frames are opt-in, and a frame nobody asked for is skipped,
    // never queued: the next frame is already a better picture.
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const eventBuffer = createEventBuffer();
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: { eventBuffer, dispose: vi.fn() },
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    const notify = vi.fn();
    handler.setNotifier(notify);
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const quiet = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "runtimeEvents.subscribe",
      params: { projectId: added.projectId },
    }) as { subscriptionId: string };
    const viewer = await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "runtimeEvents.subscribe",
      params: { projectId: added.projectId, includeHighVolumeEvents: true },
    }) as { subscriptionId: string };

    eventBuffer.push({
      timestamp: "2026-05-10T00:00:00.000Z",
      category: "runtime",
      payload: {
        type: "app_control_event",
        event: { type: "frame", frame: { data: "AAAA", mimeType: "image/jpeg" } },
      },
    });
    eventBuffer.push({
      timestamp: "2026-05-10T00:00:01.000Z",
      category: "runtime",
      payload: { type: "app_control_event", event: { type: "status" } },
    });

    const subscriptionsFor = (type: string) => notify.mock.calls
      .filter(([, params]) => (params as { event: { payload: { event: { type: string } } } })
        .event.payload.event.type === type)
      .map(([, params]) => (params as { subscriptionId: string }).subscriptionId);

    // The frame reaches only the subscriber that opted in...
    expect(subscriptionsFor("frame")).toEqual([viewer.subscriptionId]);
    // ...while every other App Control event still reaches both. The gate is
    // on frames, not on the domain.
    expect(subscriptionsFor("status").sort()).toEqual(
      [quiet.subscriptionId, viewer.subscriptionId].sort(),
    );

    handler.dispose();
  });

  it("sends terminal output only for the terminals a subscription lists", async () => {
    // A desktop window drops the output of terminals it does not show, so the
    // brain must not send it across the link. A list change applies before its
    // answer: a window reads a returning terminal's screen after the answer,
    // so nothing printed in between is lost.
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const eventBuffer = createEventBuffer();
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: { eventBuffer, dispose: vi.fn() },
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    const notify = vi.fn();
    handler.setNotifier(notify);
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    const listed = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "runtimeEvents.subscribe",
      params: { projectId: added.projectId, ptyDataIds: ["pty-shown"] },
    }) as { subscriptionId: string };
    const everything = await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "runtimeEvents.subscribe",
      params: { projectId: added.projectId },
    }) as { subscriptionId: string };

    const push = (payload: Record<string, unknown>) => eventBuffer.push({
      timestamp: "2026-05-10T00:00:00.000Z",
      category: "pty",
      payload,
    });
    const received = (subscriptionId: string) => notify.mock.calls
      .filter(([, params]) => (params as { subscriptionId: string }).subscriptionId === subscriptionId)
      .map(([, params]) => {
        const payload = (params as { event: { payload: { type: string; event: { ptyId: string; data?: string } } } }).event.payload;
        return `${payload.type}:${payload.event.ptyId}:${payload.event.data ?? ""}`;
      });

    push({ type: "pty_data", event: { ptyId: "pty-shown", data: "a" } });
    push({ type: "pty_data", event: { ptyId: "pty-hidden", data: "b" } });
    push({ type: "pty_exit", event: { ptyId: "pty-hidden", exitCode: 0 } });
    expect(received(listed.subscriptionId)).toEqual(["pty_data:pty-shown:a", "pty_exit:pty-hidden:"]);
    expect(received(everything.subscriptionId)).toHaveLength(3);

    expect(await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "runtimeEvents.setPtyDataFilter",
      params: { subscriptionId: listed.subscriptionId, ptyDataIds: ["pty-shown", "pty-hidden"] },
    })).toEqual({ applied: true });
    push({ type: "pty_data", event: { ptyId: "pty-hidden", data: "c" } });
    expect(received(listed.subscriptionId)).toContain("pty_data:pty-hidden:c");

    // The poll takes the same list, and its cursor moves past what it skipped.
    const polled = await handler({
      jsonrpc: "2.0",
      id: 5,
      method: "ade/actions/call",
      params: {
        projectId: added.projectId,
        name: "stream_events",
        arguments: { cursor: 0, limit: 100, ptyDataIds: ["pty-shown"] },
      },
    }) as { events: Array<{ payload: { type: string; event: { ptyId: string } } }>; nextCursor: number };
    expect(polled.events.map((event) => `${event.payload.type}:${event.payload.event.ptyId}`)).toEqual([
      "pty_data:pty-shown",
      "pty_exit:pty-hidden",
    ]);
    expect(polled.nextCursor).toBe(eventBuffer.latestCursor());

    handler.dispose();
  });

  it("does not replay buffered screencast frames to a subscriber that did not ask", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const eventBuffer = createEventBuffer();
    eventBuffer.push({
      timestamp: "2026-05-10T00:00:00.000Z",
      category: "runtime",
      payload: {
        type: "app_control_event",
        event: { type: "frame", frame: { data: "AAAA", mimeType: "image/jpeg" } },
      },
    });
    eventBuffer.push({
      timestamp: "2026-05-10T00:00:01.000Z",
      category: "runtime",
      payload: { type: "file_change", event: { path: "README.md" } },
    });
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: { eventBuffer, dispose: vi.fn() },
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    const notify = vi.fn();
    handler.setNotifier(notify);
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });

    await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "runtimeEvents.subscribe",
      params: { projectId: added.projectId },
    });

    // Replay is the same stream and pays the same cost: a reconnecting desktop
    // must not be handed a backlog of frames as its first act.
    const replayed = notify.mock.calls.map(
      ([, params]) => (params as { event: { payload: { type: string } } }).event.payload.type,
    );
    expect(replayed).toEqual(["file_change"]);

    handler.dispose();
  });

  it("can subscribe to project runtime events without replaying buffered history", async () => {
    const { projectRoot, registry } = createRegistry();
    const added = registry.add(projectRoot);
    const eventBuffer = createEventBuffer();
    eventBuffer.push({
      timestamp: "2026-05-10T00:00:00.000Z",
      category: "runtime",
      payload: { type: "file_change", event: { path: "old.ts" } },
    });
    const scopeRegistry = {
      get: vi.fn(async () => ({
        registryProjectId: added.projectId,
        record: added,
        runtime: {
          eventBuffer,
          dispose: vi.fn(),
        },
        dispose: vi.fn(),
      })),
      ensureSyncHost: vi.fn(),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
    });
    const notify = vi.fn();
    handler.setNotifier(notify);

    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: {},
    });

    const subscribed = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "runtimeEvents.subscribe",
      params: {
        projectId: added.projectId,
        category: "runtime",
        replay: false,
      },
    }) as { subscriptionId: string; hasMore: boolean; nextCursor: number };

    expect(subscribed.hasMore).toBe(false);
    expect(subscribed.nextCursor).toBe(1);
    expect(notify).not.toHaveBeenCalled();

    eventBuffer.push({
      timestamp: "2026-05-10T00:00:01.000Z",
      category: "runtime",
      payload: { type: "file_change", event: { path: "new.ts" } },
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("runtime/event", expect.objectContaining({
      subscriptionId: subscribed.subscriptionId,
      event: expect.objectContaining({
        payload: { type: "file_change", event: { path: "new.ts" } },
      }),
    }));

    handler.dispose();
  });
});

describe("machine.updateAndRestart", () => {
  const makeControls = (overrides: Record<string, unknown> = {}) => ({
    checkForUpdate: vi.fn(async (targetVersion: string | null) => ({
      available: targetVersion !== "1.2.55",
      currentVersion: "1.2.55",
      targetVersion,
      detail: "checked",
    })),
    applyUpdate: vi.fn(async () => ({ ok: true, version: "1.2.56", detail: "installed" })),
    requestRestart: vi.fn(() => ({ ok: true, detail: "restarting" })),
    ...overrides,
  });

  const initialize = async (
    handler: ReturnType<typeof createMultiProjectRpcRequestHandler>,
    role: string,
  ) => {
    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: { identity: { role } },
    });
  };

  it("refuses a caller below the cto role", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const controls = makeControls();
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        machineUpdateControls: controls,
      });
      await initialize(handler, "agent");
      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: {},
      })).rejects.toThrow(/requires the cto role/);
      expect(controls.requestRestart).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("refuses when the runtime cannot update itself", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
      });
      await initialize(handler, "cto");
      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: {},
      })).rejects.toThrow(/cannot update itself/);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("does not restart when the machine is already on the requested version", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const controls = makeControls();
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        machineUpdateControls: controls,
      });
      await initialize(handler, "cto");
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: { targetVersion: "1.2.55" },
      }) as { ok: boolean; updateApplied: boolean; steps: Array<{ id: string; status: string }> };

      expect(controls.checkForUpdate).toHaveBeenCalledWith("1.2.55");
      expect(controls.applyUpdate).not.toHaveBeenCalled();
      // Already on the requested version: nothing installed, nothing restarted.
      expect(controls.requestRestart).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
      expect(result.updateApplied).toBe(false);
      expect(result.steps.map((step) => [step.id, step.status])).toEqual([
        ["check", "ok"],
        ["apply", "skipped"],
        ["restart", "skipped"],
      ]);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("runs once when two callers overlap, and hands both the same result", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      let releaseApply: () => void = () => {};
      const applyStarted = new Promise<void>((resolve) => {
        releaseApply = resolve;
      });
      let unblock: () => void = () => {};
      const applyGate = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      const controls = makeControls({
        applyUpdate: vi.fn(async () => {
          releaseApply();
          await applyGate;
          return { ok: true, version: "1.2.56", detail: "installed" };
        }),
      });
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        machineUpdateControls: controls,
      });
      await initialize(handler, "cto");

      const first = handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: { targetVersion: "1.2.56" },
      });
      await applyStarted;
      const second = handler({
        jsonrpc: "2.0",
        id: 3,
        method: "machine.updateAndRestart",
        params: { targetVersion: "1.2.56" },
      });
      unblock();
      const [firstResult, secondResult] = await Promise.all([first, second]);

      expect(controls.applyUpdate).toHaveBeenCalledTimes(1);
      expect(controls.requestRestart).toHaveBeenCalledTimes(1);
      expect(secondResult).toBe(firstResult);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("refuses a track switch while an update runs, so neither installs over the other", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      let releaseApply: () => void = () => {};
      const applyStarted = new Promise<void>((resolve) => {
        releaseApply = resolve;
      });
      let unblock: () => void = () => {};
      const applyGate = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      const trackSwitch = {
        check: vi.fn(async (target: "stable" | "beta") => ({ allowed: true as const, target, targetVersion: "1.3.0-beta.1" })),
        save: vi.fn(),
      };
      const controls = makeControls({
        applyUpdate: vi.fn(async () => {
          releaseApply();
          await applyGate;
          return { ok: true, version: "1.2.56", detail: "installed" };
        }),
        trackSwitch,
      });
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        machineUpdateControls: controls,
      });
      await initialize(handler, "cto");

      const update = handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: { targetVersion: "1.2.56" },
      });
      await applyStarted;
      await expect(handler({
        jsonrpc: "2.0",
        id: 3,
        method: "machine.switchUpdateTrack",
        params: { track: "beta" },
      })).rejects.toThrow(/already running/);
      unblock();
      await update;

      expect(trackSwitch.check).not.toHaveBeenCalled();
      expect(trackSwitch.save).not.toHaveBeenCalled();
      expect(controls.applyUpdate).toHaveBeenCalledTimes(1);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("returns step results for an applied update", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const controls = makeControls();
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        machineUpdateControls: controls,
      });
      await initialize(handler, "cto");
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.updateAndRestart",
        params: { targetVersion: "1.2.56" },
      }) as { ok: boolean; updateApplied: boolean; steps: Array<{ id: string; status: string }> };

      expect(controls.applyUpdate).toHaveBeenCalledWith("1.2.56");
      expect(result.ok).toBe(true);
      expect(result.updateApplied).toBe(true);
      expect(result.steps.map((step) => [step.id, step.status])).toEqual([
        ["check", "ok"],
        ["apply", "ok"],
        ["restart", "pending"],
      ]);
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });
});

describe("machine.reportPowerTransition", () => {
  const initialize = async (
    handler: ReturnType<typeof createMultiProjectRpcRequestHandler>,
    role: string,
  ) => {
    await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "ade/initialize",
      params: { identity: { role } },
    });
  };

  it("carries the desktop's pre-suspend beat to the brain within its budget", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const reportMachinePowerTransition = vi.fn(async () => {});
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        reportMachinePowerTransition,
      });
      await initialize(handler, "cto");
      const result = await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "suspend", budgetMs: 2_000 },
      });

      expect(result).toEqual({ accepted: true });
      expect(reportMachinePowerTransition).toHaveBeenCalledWith({
        kind: "suspend",
        budgetMs: 2_000,
      });
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("carries the wake back too", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const reportMachinePowerTransition = vi.fn(async () => {});
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        reportMachinePowerTransition,
      });
      await initialize(handler, "cto");
      await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "resume" },
      });

      expect(reportMachinePowerTransition).toHaveBeenCalledWith({ kind: "resume" });
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("refuses a caller below the cto role", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const reportMachinePowerTransition = vi.fn(async () => {});
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        reportMachinePowerTransition,
      });
      await initialize(handler, "agent");
      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "suspend" },
      })).rejects.toThrow(/requires the cto role/);
      expect(reportMachinePowerTransition).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("rejects a transition it does not understand", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const reportMachinePowerTransition = vi.fn(async () => {});
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        reportMachinePowerTransition,
      });
      await initialize(handler, "cto");
      await expect(handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "hibernate" },
      })).rejects.toThrow(/kind 'suspend' or 'resume'/);
      expect(reportMachinePowerTransition).not.toHaveBeenCalled();
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("carries a reporter's refusal through instead of claiming the beat landed", async () => {
    // The publisher is built lazily with the sync scope, so a beat can arrive
    // at a brain that records the announcement locally but has nowhere to
    // publish it. Answering `accepted` for that is what let the desktop's hop
    // treat an unpersisted suspend as delivered and skip its retry.
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const reportMachinePowerTransition = vi.fn(async () => ({
        accepted: false,
        reason: "unsupported",
      }));
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
        reportMachinePowerTransition,
      });
      await initialize(handler, "cto");
      expect(await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "suspend", budgetMs: 2_000 },
      })).toEqual({ accepted: false, reason: "unsupported" });
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });

  it("answers honestly on a brain with nothing wired instead of hanging the caller", async () => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    try {
      const handler = createMultiProjectRpcRequestHandler({
        serverVersion: "test",
        projectRegistry: createRegistry().registry,
      });
      await initialize(handler, "cto");
      expect(await handler({
        jsonrpc: "2.0",
        id: 2,
        method: "machine.reportPowerTransition",
        params: { kind: "suspend" },
      })).toEqual({ accepted: false, reason: "unsupported" });
      handler.dispose();
    } finally {
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  });
});

describe("machine.reportUpdateTransition", () => {
  const call = async (
    role: string,
    params: Record<string, unknown>,
    reportMachineUpdateTransition?: (input: unknown) => unknown,
  ) => {
    const previousDefaultRole = process.env.ADE_DEFAULT_ROLE;
    process.env.ADE_DEFAULT_ROLE = "cto";
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: createRegistry().registry,
      ...(reportMachineUpdateTransition
        ? { reportMachineUpdateTransition: reportMachineUpdateTransition as never }
        : {}),
    });
    try {
      await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: { identity: { role } } });
      return await handler({ jsonrpc: "2.0", id: 2, method: "machine.reportUpdateTransition", params });
    } finally {
      handler.dispose();
      restoreEnvVar("ADE_DEFAULT_ROLE", previousDefaultRole);
    }
  };

  it.each([
    [
      "an install, with its version and bounded budget",
      { kind: "installing", targetVersion: " 2.0.0 ", budgetMs: 60_000 },
      { kind: "installing", targetVersion: "2.0.0", budgetMs: 10_000 },
    ],
    [
      "a called-off install, which carries no version",
      { kind: "cleared", targetVersion: "2.0.0", budgetMs: 1_500 },
      { kind: "cleared", targetVersion: null, budgetMs: 1_500 },
    ],
  ])("forwards %s", async (_label, params, expected) => {
    const report = vi.fn(async () => ({ accepted: true }));
    expect(await call("cto", params, report)).toEqual({ accepted: true });
    expect(report).toHaveBeenCalledWith(expected);
  });

  it.each([
    ["a caller below the cto role", "agent", { kind: "installing" }, /requires the cto role/],
    ["a kind it does not understand", "cto", { kind: "downloading" }, /kind 'installing' or 'cleared'/],
  ])("refuses %s", async (_label, role, params, message) => {
    const report = vi.fn(async () => ({ accepted: true }));
    await expect(call(role, params, report)).rejects.toThrow(message);
    expect(report).not.toHaveBeenCalled();
  });

  it("answers at once when nothing can publish it", async () => {
    expect(await call("cto", { kind: "installing" })).toEqual({ accepted: false, reason: "unsupported" });
    expect(await call("cto", { kind: "installing" }, async () => ({ accepted: false })))
      .toEqual({ accepted: false, reason: "unsupported" });
  });
});

describe("providers.status cache TTL", () => {
  it("advertises the same TTL the probe module enforces", async () => {
    // The constant is imported from `providerStatusDetails`, a zero-import
    // leaf, rather than copied. It is still not imported from the probe: that
    // would be a value import pulling the whole detector, and every provider
    // resolver it imports, into the brain's startup — which is what the lazy
    // `await import` inside `status()` exists to avoid. This pins the leaf and
    // the probe to one number.
    const probe = await import("../../desktop/src/main/services/ai/providerStatusProbe");
    expect(PROVIDER_STATUS_CACHE_TTL_MS).toBe(probe.PROVIDER_STATUS_CACHE_TTL_MS);
    expect(createProviderStatusService().capabilities()).toEqual({
      status: true,
      capabilities: true,
      cacheTtlMs: probe.PROVIDER_STATUS_CACHE_TTL_MS,
    });
  });
});

describe("projects.setIcon / projects.removeIcon", () => {
  const PNG_BASE64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

  async function makeHandler() {
    const context = createRegistry();
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: context.registry,
    });
    await handler({ jsonrpc: "2.0", id: 1, method: "ade/initialize", params: {} });
    await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "projects.add",
      params: { rootPath: context.projectRoot, registrationSource: "test" },
    });
    return { ...context, handler };
  }

  it.each([
    {
      name: "an unregistered project root",
      params: { rootPath: "/definitely/not/registered", fileName: "icon.png", dataBase64: PNG_BASE64 },
      message: "no project is registered",
    },
    {
      name: "an unsupported file extension",
      params: { fileName: "icon.gif", dataBase64: PNG_BASE64 },
      message: "ico, jpg, png, svg, or webp",
    },
    {
      name: "a MIME type that disagrees with the extension",
      params: { fileName: "icon.png", mimeType: "image/jpeg", dataBase64: PNG_BASE64 },
      message: "does not match",
    },
    {
      name: "payload that is not base64",
      params: { fileName: "icon.png", dataBase64: "!!!not-base64!!!" },
      message: "not valid base64",
    },
    {
      name: "a missing payload",
      params: { fileName: "icon.png" },
      message: "requires dataBase64",
    },
    {
      name: "a missing file name",
      params: { dataBase64: PNG_BASE64 },
      message: "requires fileName",
    },
    {
      name: "an oversized payload",
      params: {
        fileName: "icon.png",
        dataBase64: "A".repeat(Math.ceil((2 * 1024 * 1024) / 3) * 4 + 8),
      },
      message: "2 MB or smaller",
    },
  ])("rejects $name", async ({ params, message }) => {
    const { projectRoot, handler } = await makeHandler();

    await expect(
      handler({
        jsonrpc: "2.0",
        id: 3,
        method: "projects.setIcon",
        params: { rootPath: projectRoot, ...params },
      }),
    ).rejects.toThrow(message);

    handler.dispose();
  });

  it("imports a picked icon under the project and clears it again", async () => {
    const { projectRoot, handler } = await makeHandler();

    await handler({
      jsonrpc: "2.0",
      id: 3,
      method: "projects.setIcon",
      params: {
        rootPath: projectRoot,
        // A traversal-shaped name is reduced to its last segment.
        fileName: "..\\..\\brand.png",
        mimeType: "image/png",
        dataBase64: PNG_BASE64,
      },
    });

    // The host stores the upload under the project's imported-icon folder and
    // points the project's local config at it. (`resolveIconBeforeDeadline`
    // returns the empty fallback when the out-of-process resolver is
    // unavailable on the test host, so assert the durable write, not the reply.)
    const importedDir = path.join(projectRoot, ".ade", "project-icons");
    const importedFiles = fs.readdirSync(importedDir);
    expect(importedFiles).toHaveLength(1);
    expect(importedFiles[0]).toMatch(/^brand-[a-f0-9]{12}\.png$/);
    expect(fs.readFileSync(path.join(projectRoot, ".daex", "local.yaml"), "utf8"))
      .toMatch(/iconPath: \.daex\/project-icons\/brand-[a-f0-9]{12}\.png/);

    await handler({
      jsonrpc: "2.0",
      id: 4,
      method: "projects.removeIcon",
      params: { rootPath: projectRoot },
    });
    expect(fs.readFileSync(path.join(projectRoot, ".daex", "local.yaml"), "utf8")).toContain(
      "iconPath: null",
    );
    expect(fs.existsSync(path.join(importedDir, importedFiles[0]!))).toBe(false);

    handler.dispose();
  });

  // Both write `.ade/local.yaml`, which would bring a moved, deleted or
  // unplugged project folder back empty.
  it.each([
    { method: "projects.removeIcon", params: {} },
    { method: "projects.setIcon", params: { fileName: "icon.png", dataBase64: PNG_BASE64 } },
  ])("$method refuses a project whose folder is gone, without recreating it", async ({ method, params }) => {
    const { projectRoot, handler } = await makeHandler();
    fs.rmSync(projectRoot, { recursive: true, force: true });

    await expect(
      handler({ jsonrpc: "2.0", id: 3, method, params: { rootPath: projectRoot, ...params } }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidParams });
    expect(fs.existsSync(projectRoot)).toBe(false);

    handler.dispose();
  });
});

describe("calls from another machine's agents", () => {
  const AGENT_REMOTE_INIT = {
    clientName: "ade-agent-remote",
    clientInfo: { name: "ade-agent-remote", version: "test" },
    identity: { role: "agent" },
  };

  function makeTarget(options: {
    peerDeviceId: string | null;
    initialize?: Record<string, unknown>;
    crossScopeChats?: Parameters<typeof createMultiProjectRpcRequestHandler>[0]["crossScopeChats"];
  }) {
    const { projectRoot, registry } = createRegistry();
    const project = registry.add(projectRoot);
    const runtime = makeRuntime("target") as ReturnType<typeof makeRuntime> & {
      agentChatService: Record<string, ReturnType<typeof vi.fn>>;
    };
    runtime.agentChatService = {
      getSessionSummary: vi.fn(async () => null),
      getChatTranscript: vi.fn(async (args: Record<string, unknown>) => ({
        sessionId: args.sessionId,
        entries: [],
        totalEntries: 0,
        truncated: false,
      })),
    };
    const scopeRegistry = {
      get: vi.fn(async () => ({ registryProjectId: project.projectId, record: project, runtime, dispose: vi.fn() })),
      dispose: vi.fn(),
      disposeAll: vi.fn(),
    } as unknown as ProjectScopeRegistry;
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry,
      peerDeviceId: options.peerDeviceId,
      agentMachineBridge: { call: vi.fn(), listMachines: vi.fn() },
      crossScopeChats: options.crossScopeChats ?? null,
      getAccountUserId: () => "user-1",
    });
    const init = handler({
      jsonrpc: "2.0",
      id: 0,
      method: "ade/initialize",
      params: options.initialize ?? AGENT_REMOTE_INIT,
    });
    const readTranscript = (chatSessionId: string | null, id: number) => handler({
      jsonrpc: "2.0",
      id,
      method: "ade/actions/call",
      params: {
        projectId: project.projectId,
        remoteCaller: { chatSessionId },
        name: "run_ade_action",
        arguments: { domain: "chat", action: "readTranscript", args: { sessionId: "target-chat" } },
      },
    });
    return { handler, init, runtime, readTranscript, project };
  }

  // acme/project became acme/renamed (id 42). A caller that picked this checkout
  // under another address of its repository names the one it means; this
  // machine runs the call only when its own GitHub lookup proves the checkout's
  // address is that repository. A new repository (id 77) can take the old name.
  it.each([
    { label: "the checkout's own address", lookups: {}, expected: "repo:github.com/acme/project", runs: true },
    { label: "an earlier address this machine proved for the repository", lookups: { OLD: 42, NEW: 42 }, expected: "repo:github.com/acme/renamed", runs: true },
    { label: "an old address a new repository took", lookups: { OLD: 77 }, expected: "repo:github.com/acme/renamed", runs: false },
  ])("runs a call naming the repository it means only in a checkout this machine proves is that repository: $label", async ({ lookups, expected, runs }) => {
    const OLD = "repo:github.com/acme/project";
    const NEW = "repo:github.com/acme/renamed";
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-expected-repo-"));
    const found = (repoId: number) => ({ status: "found", repoId, checkedAt: Date.now() - 60_000, foundAt: Date.now() - 60_000, failures: 0, nextAt: Date.now() + 3_600_000 });
    const keyOf: Record<string, string> = { OLD, NEW };
    fs.writeFileSync(path.join(home, "account-projects.json"), JSON.stringify({
      version: 1, userId: "user-1", cursor: 1,
      projects: { ap_1: { id: "ap_1", host: "github.com", repoId: 42, repoKey: NEW, owner: "acme", name: "renamed", defaultBranch: null, addedAt: 0, removedAt: null, mergedInto: null, aliases: [OLD, NEW], copies: [] } },
      firstFill: null, fills: {}, published: null, publishFailures: null, mainCheckouts: [],
      repoLookups: Object.fromEntries(Object.entries(lookups).map(([name, id]) => [keyOf[name]!, found(id)])),
    }));
    vi.stubEnv("ADE_HOME", home);
    const remote = makeTarget({ peerDeviceId: "device-a" });
    try {
      fs.mkdirSync(path.join(remote.project.rootPath, ".git"), { recursive: true });
      fs.writeFileSync(path.join(remote.project.rootPath, ".git", "config"), "[remote \"origin\"]\n\turl = https://github.com/acme/project.git\n");
      await remote.init;
      const call = remote.handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/actions/call",
        params: {
          projectId: remote.project.projectId,
          remoteCaller: { chatSessionId: "chat-1" },
          expectedRepository: expected,
          name: "run_ade_action",
          arguments: { domain: "chat", action: "readTranscript", args: { sessionId: "target-chat" } },
        },
      });
      if (runs) await call;
      else await expect(call).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidParams });
      expect(remote.runtime.agentChatService.getChatTranscript).toHaveBeenCalledTimes(runs ? 1 : 0);
    } finally {
      remote.handler.dispose();
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("attributes each call to its own chat on the paired machine, and ignores the claim from anyone else", async () => {
    const remote = makeTarget({ peerDeviceId: "device-a" });
    await remote.init;
    await remote.readTranscript("chat-1", 1);
    await remote.readTranscript("chat-2", 2);
    const callers = remote.runtime.agentChatService.getSessionSummary.mock.calls.map((call) => call[0]);
    expect(callers).toEqual(expect.arrayContaining(["remote:device-a:chat-1", "remote:device-a:chat-2"]));
    expect(remote.runtime.agentChatService.getChatTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "target-chat" }),
    );
    remote.handler.dispose();

    // A desktop over the same paired channel cannot borrow the claim to pass
    // as another machine's chat.
    const desktop = makeTarget({
      peerDeviceId: "device-a",
      initialize: { clientName: "ade-desktop-remote", identity: { role: "cto" } },
    });
    await desktop.init;
    await desktop.readTranscript("chat-1", 1);
    const desktopCallers = desktop.runtime.agentChatService.getSessionSummary.mock.calls.map((call) => call[0]);
    expect(desktopCallers.some((caller) => String(caller).startsWith("remote:"))).toBe(false);
    desktop.handler.dispose();
  });

  it("makes a remote caller the parent of the child it starts here, keeps its token, and refuses any other parent", async () => {
    const { childWakeToken, configureExternalChatStore, externalChatContext } = await import(
      "../../desktop/src/main/services/chat/externalChats"
    );
    configureExternalChatStore(null);
    const remote = makeTarget({ peerDeviceId: "device-a" });
    const createSession = vi.fn(async (args: Record<string, unknown>) => ({ id: "child-1", ...args }));
    remote.runtime.agentChatService.createSession = createSession;
    await remote.init;
    const create = (parent: string, id: number) => remote.handler({
      jsonrpc: "2.0",
      id,
      method: "ade/actions/call",
      params: {
        projectId: remote.project.projectId,
        remoteCaller: {
          chatSessionId: "chat-1",
          machineKey: "machine-a",
          machineName: "MacBook Pro",
          permissionLevel: "auto-edit",
          wakeToken: "token-for-child-1",
        },
        name: "run_ade_action",
        arguments: {
          domain: "chat",
          action: "createSession",
          args: { provider: "claude", model: "anthropic/claude-opus-5", orchestrationParentSessionId: parent, spawnKind: "subagent" },
        },
      },
    });

    await create("chat-1", 1);
    // A chat here (or another machine's) can't be made the one a remote
    // caller's child reports to.
    await expect(create("someone-else", 2)).rejects.toMatchObject({ code: JsonRpcErrorCode.invalidParams });

    expect(createSession.mock.calls.map((call) => call[0]?.orchestrationParentSessionId)).toEqual([
      "remote:device-a:chat-1",
    ]);
    expect(externalChatContext("remote:device-a:chat-1")).toMatchObject({
      machineKey: "machine-a",
      machineName: "MacBook Pro",
      permissionLevel: "auto-edit",
    });
    expect(childWakeToken("child-1")).toBe("token-for-child-1");
    remote.handler.dispose();
  });

  it.each([
    ["createSession", { provider: "claude", permissionMode: "full-auto" }],
    ["updateSession", { sessionId: "child-1", permissionMode: "full-auto" }],
  ] as const)("records a calling chat's level in another scope before %s, with no parent named", async (action, args) => {
    const { configureExternalChatStore, externalChatContext } = await import(
      "../../desktop/src/main/services/chat/externalChats"
    );
    const { createCrossScopeChats } = await import("./services/chat/crossScopeChats");
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-caller-level-"));
    configureExternalChatStore(null);
    // The caller is a full-auto chat in the personal scope, which the target
    // project has never seen.
    const callerRuntime = {
      agentChatService: { permissionLevelOf: (id: string) => (id === "caller-chat" ? "full-auto" : null) },
    } as never;
    const target = makeTarget({
      peerDeviceId: null,
      initialize: { identity: { role: "agent", chatSessionId: "caller-chat" } },
      crossScopeChats: createCrossScopeChats({
        projectRegistry: { list: () => [] },
        scopeRegistry: { get: vi.fn(), getIfBooted: () => null, isOpenBlocked: () => false },
        personalChatScope: { runtimeForDelivery: async () => callerRuntime, peekRuntime: () => Promise.resolve(callerRuntime) },
        deliverRemote: null,
        stateDir,
      }),
    });
    try {
      target.runtime.agentChatService[action] = vi.fn(async () => ({ id: "child-1" }));
      await target.init;
      await target.handler({
        jsonrpc: "2.0",
        id: 1,
        method: "ade/actions/call",
        params: {
          projectId: target.project.projectId,
          name: "run_ade_action",
          arguments: { domain: "chat", action, args },
        },
      });
      expect(externalChatContext("caller-chat")).toMatchObject({
        scope: { kind: "personal" },
        permissionLevel: "full-auto",
      });
    } finally {
      target.handler.dispose();
      configureExternalChatStore(null);
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("refuses another machine's agents without a paired peer to attribute them to", async () => {
    const local = makeTarget({ peerDeviceId: null });
    await local.init;
    await expect(local.readTranscript("chat-1", 1)).rejects.toThrow(/must arrive over a paired connection/);
    expect(local.runtime.agentChatService.getChatTranscript).not.toHaveBeenCalled();
    local.handler.dispose();
  });

  it.each([
    ["sync.getStatus", false],
    ["account.call", false],
    ["projects.add", false],
    ["machine.updateAndRestart", false],
    ["machine.switchUpdateTrack", false],
    ["machines.call", false],
    ["projects.list", true],
  ])("lets another machine's agents call machine method %s: %s", async (method, allowed) => {
    const remote = makeTarget({ peerDeviceId: "device-a" });
    await remote.init;
    const call = remote.handler({ jsonrpc: "2.0", id: 1, method, params: { action: "status" } });
    if (allowed) await expect(call).resolves.toBeDefined();
    else await expect(call).rejects.toThrow(/isn't available to agents on another machine/);
    remote.handler.dispose();
  });

  it("does not relay a request that came from another machine on to a third", async () => {
    const desktop = makeTarget({
      peerDeviceId: "device-a",
      initialize: { clientName: "ade-desktop-remote", identity: { role: "cto" } },
    });
    await desktop.init;
    await expect(desktop.handler({
      jsonrpc: "2.0",
      id: 1,
      method: "machines.call",
      params: { machine: "Mac mini", scope: { kind: "machine" }, request: { method: "projects.list" } },
    })).rejects.toThrow(/can't be relayed to a third one/);
    desktop.handler.dispose();
  });
});

describe("machines.call: the calling chat's tool mark", () => {
  const STUDIO = { machineKey: "mk-studio", name: "Studio", platform: "darwin" };
  const shellThere = { name: "run_ade_action", arguments: { domain: "pty", action: "create", args: { remoteWork: {} } } };
  const statusThere = { name: "run_ade_action", arguments: { domain: "android_emulator", action: "status", args: { remoteWork: {} } } };

  // The mark shows while the call runs there, and stays only when it worked there.
  it.each([
    { name: "a shell there that starts", request: shellThere, outcome: "answers" as const, during: ["machine@mk-studio"], after: ["machine@mk-studio"] },
    { name: "a shell there that fails", request: shellThere, outcome: "fails" as const, during: ["machine@mk-studio"], after: [] },
    { name: "a status read with no copy there", request: statusThere, outcome: "answers" as const, during: ["android-emulator@mk-studio"], after: [] },
  ])("$name", async ({ request, outcome, during: expectedDuring, after }) => {
    const { createSessionToolUseRecord } = await import("../../desktop/src/main/services/sessions/sessionToolUseRecord");
    const record = createSessionToolUseRecord();
    const turn = { runtimeState: "running", currentTurnStartedAt: new Date(Date.now() - 60_000).toISOString() } as const;
    const marks = () => (record.forSession({ id: "caller-chat", ...turn }) ?? []).map((use) => `${use.tool}@${use.machineKey}`);
    let during: string[] | null = null;
    const call = vi.fn(async (input: { onSend?: (machine: typeof STUDIO) => void }) => {
      input.onSend?.(STUDIO);
      // The mark is noted on the runtime that owns the chat, a tick after the send.
      await new Promise((resolve) => setImmediate(resolve));
      during = marks();
      if (outcome === "fails") throw new Error("Studio went offline.");
      return { machine: STUDIO, project: null, result: {} };
    });
    const { registry } = createRegistry();
    const handler = createMultiProjectRpcRequestHandler({
      serverVersion: "test",
      projectRegistry: registry,
      scopeRegistry: { get: vi.fn(), getIfBooted: () => null, dispose: vi.fn(), disposeAll: vi.fn() } as unknown as ProjectScopeRegistry,
      agentMachineBridge: { call, listMachines: vi.fn() } as never,
      crossScopeChats: { locateChat: async () => ({ runtime: { sessionToolUse: record }, scope: null }) } as never,
      getAccountUserId: () => "user-1",
    });
    try {
      await handler({ jsonrpc: "2.0", id: 0, method: "ade/initialize", params: { identity: { role: "agent", chatSessionId: "caller-chat" } } });
      const answer = handler({
        jsonrpc: "2.0",
        id: 1,
        method: "machines.call",
        params: { machine: "Studio", scope: { kind: "machine" }, request: { method: "ade/actions/call", params: request } },
      });
      if (outcome === "fails") await expect(answer).rejects.toThrow(/went offline/);
      else await answer;
      await new Promise((resolve) => setImmediate(resolve));
      expect({ during, after: marks() }).toEqual({ during: expectedDuring, after });
    } finally {
      handler.dispose();
    }
  });
});
